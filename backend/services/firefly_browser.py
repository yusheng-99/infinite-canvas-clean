from __future__ import annotations

import json
import secrets
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from importlib.util import find_spec
from typing import Literal
from urllib.parse import urlsplit

from curl_cffi import requests
from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError

from services.config import BASE_DIR, DATA_DIR, MAX_WEB_CONCURRENCY, config
from services.firefly_web import firefly_web
from services.proxy_service import proxy_settings

HOME_URL = "https://firefly.adobe.com/image-generate"
IMAGE_PREFIX = "https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/"
LOGIN_CONFIRM_SECONDS = 12
LOGIN_SIGNAL_TTL = 75
UNAVAILABLE = "内置浏览器仅支持安装了 WebView2 的 Windows 本机服务，请使用外部网页或凭据反代"
START_FAILED = "内置浏览器启动失败，请检查 WebView2 运行时或切换到外部网页"


def generator_page(url: str) -> bool:
    path = url.partition("?")[0].partition("#")[0]
    return path == HOME_URL or path.startswith(HOME_URL + "/")


def download_original(url: str) -> bytes:
    if not url.startswith(IMAGE_PREFIX):
        raise HTTPException(400, "原图来源无效")
    try:
        response = requests.get(url, allow_redirects=False, timeout=30,
                                **proxy_settings.build_session_kwargs(upstream=True, resource=True))
    except requests.RequestsError:
        raise HTTPException(503, "原图下载中断") from None
    if response.status_code == 200 and response.content:
        return response.content
    retry = response.status_code in {200, 408, 429} or response.status_code >= 500
    raise HTTPException(503 if retry else 400, "原图下载失败")


class WorkerMessage(BaseModel, extra="forbid", strict=True):
    id: str = Field(min_length=1, max_length=64)
    key: str = Field(max_length=64, repr=False)
    action: Literal["poll", "start", "accepted", "defer", "heartbeat", "result", "error"]
    job: str = Field(default="", max_length=64)
    data: str = Field(default="", max_length=32768, repr=False)
    ready: bool = False
    login_required: bool = False
    receipt: str = Field(default="", max_length=64)
    definitive: bool = False
    retryable: bool = False
    retry_after: int = Field(default=0, ge=0, le=31536000)
    error_status: int = Field(default=0, ge=0, le=599)

    def reply(self, client: str) -> str:
        try:
            if self.action == "poll":
                result = firefly_web.poll(client, self.ready, browser=True)
            elif self.action == "result":
                result = firefly_web.receive_original(client, self.job, self.receipt, lambda: download_original(self.data))
            else:
                result = firefly_web.report(client, self.job, self.action, self.data.encode(), browser=True,
                                            receipt=self.receipt, definitive=self.definitive, retryable=self.retryable,
                                            retry_after=self.retry_after, error_status=self.error_status)
            return json.dumps({"id": self.id, "status": 200, "response": result})
        except HTTPException as exc:
            return json.dumps({"id": self.id, "status": exc.status_code})
        except Exception:
            return json.dumps({"id": self.id, "status": 503})


class FireflyBrowser:
    def __init__(self):
        self.supported = sys.platform == "win32" and find_spec("WebView2") is not None
        self.visible = False
        self.error = ""
        self._login_since: float | None = None
        self._login_last_seen: float | None = None
        self._thread = None
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._reload = threading.Event()

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.IsAlive

    def _observe_login(self, required: bool, *, redirect: bool = False):
        if not required:
            self._login_since = self._login_last_seen = None
            return
        now = time.monotonic()
        last = self._login_last_seen
        if self._login_since is None or (last is not None and now - last >= LOGIN_SIGNAL_TTL):
            self._login_since = now
        # 登录页没有接单脚本；离开该页时由导航事件清空状态。
        self._login_last_seen = None if redirect else now

    def status(self) -> dict:
        enabled = config.firefly_browser
        running = self.running
        since, seen = self._login_since, self._login_last_seen
        now = time.monotonic()
        if seen is None:
            seen = now
        # 生成页须持续看到登录入口，不能凭一次闪现或失联判定掉线。
        confirmed = since is not None and seen - since >= LOGIN_CONFIRM_SECONDS and now - seen < LOGIN_SIGNAL_TTL
        return {"supported": self.supported, "enabled": enabled, "running": running,
                "login_required": enabled and running and not self.error and confirmed,
                "visible": self.visible, "error": self.error if enabled else ""}

    def _start(self):
        if not self.supported:
            self.error = UNAVAILABLE
            return
        if self.running:
            return
        self._stop.clear()
        self._reload.clear()
        self.error = ""
        try:
            import WebView2  # 注册 WebView2 .NET 程序集，仅在本机选择内置模式时加载。
            from System.Threading import ApartmentState, Thread, ThreadStart
            self._thread = Thread(ThreadStart(self._run))
            self._thread.SetApartmentState(ApartmentState.STA)
            self._thread.IsBackground = True
            self._thread.Start()
        except Exception:
            self.error = START_FAILED
            self.visible = False

    def stop(self):
        with self._lock:
            if self.running:
                self._stop.set()
                self._thread.Join(3000)

    def sync(self):
        with self._lock:
            if config.firefly_browser:
                self._start()
            else:
                self.stop()

    def control(self, action: str):
        with self._lock:
            if not config.firefly_browser:
                raise HTTPException(409, "请先切换到内置浏览器")
            if not self.supported:
                raise HTTPException(503, UNAVAILABLE)
            if action == "reload":
                with firefly_web.condition:
                    if firefly_web.status()["busy"]:
                        raise HTTPException(409, "生成中，请等任务完成再重新加载")
                    firefly_web.change_page()
                    self._reload.set()
            else:
                self.visible = action == "show"
            if action != "hide":
                self._start()
                if not self.running and self.error:
                    raise HTTPException(503, self.error)

    def _run(self):
        workers = ThreadPoolExecutor(max_workers=MAX_WEB_CONCURRENCY + 2)
        try:
            self._window(workers)
        except Exception:
            self.error = START_FAILED
        finally:
            self.visible = False
            self._observe_login(False)
            with firefly_web.condition:
                if firefly_web.browser_client:
                    firefly_web.change_page()
            workers.shutdown(wait=False, cancel_futures=True)

    def _window(self, workers: ThreadPoolExecutor):
        import clr
        clr.AddReference("System.Windows.Forms")
        clr.AddReference("System.Drawing")
        from Microsoft.Web.WebView2.WinForms import CoreWebView2CreationProperties, WebView2
        from System.Drawing import Size
        from System.Windows.Forms import Application, DockStyle, Form, Timer

        key = secrets.token_urlsafe(32)
        script = (BASE_DIR / "scripts/firefly-web.user.js").read_text(encoding="utf-8").replace("__LOCAL_BRIDGE_KEY__", key)
        form = Form()
        form.Text = "无限画布 · Firefly（关闭窗口后转入后台）"
        form.ClientSize = Size(1280, 800)
        view = WebView2()
        properties = CoreWebView2CreationProperties()
        properties.UserDataFolder = str(DATA_DIR / "firefly-browser")
        view.CreationProperties = properties
        view.Dock = DockStyle.Fill
        form.Controls.Add(view)
        timer = Timer()
        timer.Interval = 150
        injection = None
        pending = {}
        client = ""

        # Python 异常不能越过 WinForms 回调边界，否则会使整个后端退出。
        def guarded(callback):
            def handle(sender, args):
                try:
                    callback(sender, args)
                except Exception:
                    self.error = "内置浏览器运行异常，请重新加载"
                    Application.ExitThread()
            return handle

        def closing(sender, args):
            if str(args.CloseReason) == "UserClosing":
                args.Cancel = True
                self.visible = False
                form.Hide()

        def new_document(core, args):
            nonlocal client
            self._observe_login(False)
            with firefly_web.condition:
                if not config.firefly_browser:
                    return
                client = secrets.token_urlsafe(18) if generator_page(core.Source) else ""
                firefly_web.change_page(client)
            host = urlsplit(core.Source).hostname or "Firefly"
            form.Text = f"无限画布 · {host}（关闭窗口后转入后台）"

        def page_changed(core, args):
            # 同址刷新只触发 ContentLoading；站内前端路由只触发 SourceChanged。
            if not args.IsNewDocument and generator_page(core.Source) != bool(client):
                new_document(core, args)

        def navigated(core, args):
            if not args.IsSuccess and str(args.WebErrorStatus) != "OperationCanceled":
                self.error = "网页加载失败，请检查网络后重新加载"
                firefly_web.change_page()
            elif args.IsSuccess:
                self.error = ""
                if not client:
                    page = urlsplit(core.Source)
                    self._observe_login(page.scheme == "https" and page.netloc == "auth.services.adobe.com", redirect=True)

        def received(core, args):
            if not client or not generator_page(args.Source) or not generator_page(core.Source):
                return
            raw = args.WebMessageAsJson
            if len(raw) > 65536 or len(pending) >= 64:
                return
            try:
                message = WorkerMessage.model_validate_json(raw)
            except ValidationError:
                return
            if message.key.isascii() and secrets.compare_digest(message.key, key):
                if message.action in {"poll", "heartbeat"}:
                    self._observe_login(message.login_required and not message.ready)
                pending[workers.submit(message.reply, client)] = client

        def new_window(core, args):
            if not self.visible or not args.IsUserInitiated:
                args.Handled = True

        def failed(core, args):
            if str(args.ProcessFailedKind) in {"BrowserProcessExited", "RenderProcessExited"}:
                self.error = "内置浏览器已中断，请重新加载并核对原任务"
                Application.ExitThread()

        def initialized(sender, args):
            nonlocal injection
            if not args.IsSuccess:
                self.error = START_FAILED
                Application.ExitThread()
                return
            core = view.CoreWebView2
            core.Settings.AreHostObjectsAllowed = False
            core.Settings.IsPasswordAutosaveEnabled = False
            core.Settings.IsGeneralAutofillEnabled = False
            core.ContentLoading += guarded(new_document)
            core.SourceChanged += guarded(page_changed)
            core.NavigationCompleted += guarded(navigated)
            core.WebMessageReceived += guarded(received)
            core.NewWindowRequested += guarded(new_window)
            core.ProcessFailed += guarded(failed)
            injection = core.AddScriptToExecuteOnDocumentCreatedAsync(script)

        def tick(sender, args):
            nonlocal injection
            if self._stop.is_set():
                Application.ExitThread()
                return
            if self.visible != form.Visible:
                if self.visible:
                    form.Show()
                    form.Activate()
                else:
                    form.Hide()
            core = view.CoreWebView2
            if not core:
                return
            if injection is not None:
                if not injection.IsCompleted:
                    return
                if injection.IsFaulted or injection.IsCanceled:
                    self.error = START_FAILED
                    Application.ExitThread()
                    return
                injection = None
                self._reload.set()
            if self._reload.is_set():
                self._reload.clear()
                self.error = ""
                self._observe_login(False)
                core.Navigate(HOME_URL)
            # 轮询和取图不能占用窗口线程；切页后丢弃旧文档的回复。
            for future in list(pending):
                if future.done() and pending.pop(future) == client and generator_page(core.Source):
                    core.PostWebMessageAsJson(future.result())

        try:
            form.FormClosing += guarded(closing)
            view.CoreWebView2InitializationCompleted += guarded(initialized)
            _ = form.Handle, view.Handle
            timer.Tick += guarded(tick)
            timer.Start()
            view.EnsureCoreWebView2Async(None)
            Application.Run()
        finally:
            timer.Dispose()
            form.Dispose()


firefly_browser = FireflyBrowser()
