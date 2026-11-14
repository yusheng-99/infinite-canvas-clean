from __future__ import annotations

import base64
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile
from threading import Event, Lock, Thread
import time

from playwright.sync_api import sync_playwright

from services.config import DATA_DIR
from services.log_service import LOG_TYPE_ACCOUNT, log_service
from services.proxy_service import normalize_proxy_url, proxy_settings

REFRESH_SECONDS = 5 * 60
TTL_SECONDS = 30 * 60


def firefly_proxy(account: dict | None = None) -> str:
    override = os.environ.get("FP_CHROME_PROXY", "").strip()
    if override:
        return normalize_proxy_url(override)
    return proxy_settings.get_profile(account=account, upstream=True).proxy_url


def chrome_binary() -> Path:
    configured = os.environ.get("FP_CHROME_BIN", "").strip()
    if configured:
        return Path(configured)
    folder = DATA_DIR / "fingerprint-chromium"
    return next(folder.rglob("chrome.exe" if os.name == "nt" else "chrome"), folder / "chrome.exe")


class FireflySherlock:
    def __init__(self) -> None:
        self._lock = Lock()
        self._value: dict = {}
        self._updated_at = 0.0
        self._rejected = ""
        self._error = ""
        self._refreshing = False
        self._close_browser = None

    def close(self) -> None:
        if self._close_browser is not None:
            self._close_browser()

    def status(self) -> dict:
        token = self._value.get("token", "")
        remaining = max(0, int(self._updated_at + TTL_SECONDS - time.time()))
        proxy = firefly_proxy()
        proxy_fingerprint = hashlib.sha256(proxy.encode()).hexdigest()[:12]
        return {
            "configured": chrome_binary().is_file(),
            "ready": bool(token and token != self._rejected and remaining and self._value.get("environment", {}).get("proxy_fingerprint") == proxy_fingerprint),
            "refreshing": self._refreshing,
            "expires_in_seconds": remaining,
            "refresh_interval_seconds": REFRESH_SECONDS,
            "token_fingerprint": hashlib.sha256(token.encode()).hexdigest()[:12] if token else "",
            "last_error": self._error,
            "proxy_configured": bool(proxy),
            "proxy_fingerprint": proxy_fingerprint,
            "browser_environment": self._value.get("environment", {}),
        }

    def reject(self, token: str) -> None:
        if token == self._value.get("token"):
            self._rejected = token

    def get(self, *, rejected_token: str = "", refresh: bool = False) -> dict:
        with self._lock:
            token = self._value.get("token", "")
            valid = token and token != self._rejected and time.time() < self._updated_at + TTL_SECONDS
            valid = valid and self._value.get("environment", {}).get("proxy_fingerprint") == hashlib.sha256(firefly_proxy().encode()).hexdigest()[:12]
            if valid and token != rejected_token and (not refresh or rejected_token):
                return self._value
            if rejected_token:
                self.reject(rejected_token)
            self._refreshing = True
            try:
                value = self._mint()
                decoded = json.loads(base64.b64decode(value["token"], validate=True))
                assert isinstance(decoded, dict) and all(isinstance(decoded.get(key), str) and decoded[key] for key in ("sid", "ftr", "ark", "bfp")), "Sherlock token 缺少完整的浏览器验证字段"
                self._value = value
                self._updated_at = time.time()
                self._error = ""
                log_service.add(LOG_TYPE_ACCOUNT, "Firefly Sherlock 会话已刷新", self.status())
                return value
            except Exception as exc:
                self._error = str(exc).splitlines()[0][:300]
                raise RuntimeError(f"Firefly Sherlock 会话获取失败：{self._error}") from exc
            finally:
                self._refreshing = False

    @contextmanager
    def _browser_process(self, args):
        if os.name == "nt":
            import win32api
            import win32con
            import win32event
            import win32process
            import win32service

            desktop = win32service.CreateDesktop("CanvasFireflySherlock", 0, 0x00C7, None)
            try:
                startup = win32process.STARTUPINFO()
                startup.lpDesktop = "CanvasFireflySherlock"
                process, thread, _, _ = win32process.CreateProcess(None, subprocess.list2cmdline(args), None, None, False, win32con.CREATE_NO_WINDOW, None, None, startup)
                thread.Close()
                exited = lambda: win32process.GetExitCodeProcess(process) != win32con.STILL_ACTIVE
                def terminate():
                    if not exited():
                        win32api.TerminateProcess(process, 1)
                self._close_browser = terminate
                try:
                    yield exited
                finally:
                    self._close_browser = None
                    terminate()
                    win32event.WaitForSingleObject(process, 5000)
                    process.Close()
            finally:
                desktop.CloseDesktop()
            return
        process = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self._close_browser = lambda: process.terminate() if process.poll() is None else None
        try:
            yield lambda: process.poll() is not None
        finally:
            self._close_browser = None
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()

    def _mint(self) -> dict:
        executable = chrome_binary()
        if not executable.is_file():
            raise RuntimeError("未安装 fingerprint-chromium，请重新运行 python start.py，或设置 FP_CHROME_BIN")
        # Follow adobe2api-plus: a fresh headed browser lets Adobe's SDK issue the token.
        with tempfile.TemporaryDirectory(prefix="firefly-sherlock-", ignore_cleanup_errors=True) as profile:
            args = [
                str(executable), f"--user-data-dir={profile}", "--remote-debugging-port=0",
                "--remote-debugging-address=127.0.0.1", f"--fingerprint={random.randrange(10000, 100000)}",
                "--fingerprint-platform=windows", "--fingerprint-brand=Chrome",
                "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
                "--disable-component-update", "--disable-sync", "--no-pings",
                "--lang=en-US", "--accept-lang=en-US,en;q=0.9", "--window-size=1366,768",
            ]
            proxy = firefly_proxy()
            if proxy:
                args.append(f"--proxy-server={proxy.replace('socks5h://', 'socks5://', 1)}")
            else:
                args.append("--no-proxy-server")
            with self._browser_process(args) as exited:
                port_file = Path(profile) / "DevToolsActivePort"
                deadline = time.monotonic() + 30
                while not port_file.is_file():
                    if exited() or time.monotonic() >= deadline:
                        raise RuntimeError("fingerprint-chromium 未能启动有头浏览器")
                    time.sleep(.1)
                port = port_file.read_text().splitlines()[0]
                with sync_playwright() as playwright:
                    browser = playwright.chromium.connect_over_cdp(f"http://127.0.0.1:{port}", timeout=15000)
                    try:
                        page = browser.contexts[0].pages[0] if browser.contexts[0].pages else browser.contexts[0].new_page()
                        page.goto("https://firefly.adobe.com/generate/image", wait_until="domcontentloaded", timeout=60000)
                        page.add_script_tag(url="https://commerce.adobe.com/amsterdam/sdk/sherlock.min.js")
                        token = page.evaluate("""() => new Promise((resolve, reject) => {
                            const timer = setTimeout(() => reject(new Error('Sherlock SDK 获取会话超时')), 90000);
                            window.SherlockSdk.initAsync({
                                clientId: 'clio-playground-web', prodEnv: true,
                                sessionId: crypto.randomUUID(), logging: false,
                                tokenCallback: token => {
                                    try {
                                        const value = JSON.parse(atob(token));
                                        if (['sid', 'ftr', 'ark', 'bfp'].every(key => typeof value[key] === 'string' && value[key])) {
                                            clearTimeout(timer); resolve(token);
                                        }
                                    } catch {}
                                },
                                errorCallback: () => {},
                            });
                        })""")
                        context = page.evaluate("""() => ({
                            firefly_browser_user_agent: navigator.userAgent,
                            firefly_browser_brands: navigator.userAgentData.brands,
                            firefly_browser_mobile: navigator.userAgentData.mobile,
                            firefly_browser_platform: navigator.userAgentData.platform,
                            firefly_browser_language: navigator.language,
                            firefly_browser_languages: navigator.languages,
                        })""")
                        environment = page.evaluate("""() => {
                            const gl = document.createElement('canvas').getContext('webgl');
                            const debug = gl?.getExtension('WEBGL_debug_renderer_info');
                            return {
                                webdriver: navigator.webdriver,
                                visibility: document.visibilityState, focused: document.hasFocus(),
                                screen: {width: screen.width, height: screen.height, color_depth: screen.colorDepth},
                                viewport: {width: innerWidth, height: innerHeight, pixel_ratio: devicePixelRatio},
                                webgl: gl ? {
                                    vendor: gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
                                    renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
                                } : null,
                            };
                        }""")
                        environment.update(user_agent=context["firefly_browser_user_agent"], proxy_configured=bool(proxy), proxy_fingerprint=hashlib.sha256(proxy.encode()).hexdigest()[:12])
                        return {"token": token, "browser_context": context, "environment": environment}
                    finally:
                        browser.close()


sherlock_service = FireflySherlock()


def start_sherlock_refresh(stop: Event) -> Thread:
    def run():
        from services.account_service import account_service
        while not stop.is_set():
            delay = REFRESH_SECONDS
            if any(item.get("source_type") == "adobe_firefly" for item in account_service.list_accounts()):
                try:
                    sherlock_service.get(refresh=True)
                except Exception:
                    log_service.add(LOG_TYPE_ACCOUNT, "Firefly Sherlock 会话刷新失败", sherlock_service.status())
                    delay = 60
            stop.wait(delay)
    thread = Thread(target=run, name="firefly-sherlock", daemon=True)
    thread.start()
    return thread
