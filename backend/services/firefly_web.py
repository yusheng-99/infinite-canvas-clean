from __future__ import annotations

import base64
import io
import math
import re
import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from fastapi import HTTPException
from PIL import Image

from services.canvas_models import IMAGE_MODELS
from services.config import DATA_DIR, config
from services.firefly_backend_api import FireflyError
from services.image_storage_service import image_storage_service


@dataclass
class WebJob:
    payload: dict
    on_start: Callable[[], None]
    id: str = field(default_factory=lambda: secrets.token_urlsafe(18))
    client: str = ""
    claimed_at: float = 0
    last_contact: float = 0
    started: bool = False
    receipt: str = ""
    image: bytes = b""
    error: FireflyError | None = None
    done: threading.Event = field(default_factory=threading.Event)


class FireflyWeb:
    def __init__(self):
        self.condition = threading.Condition()
        self.jobs: dict[str, WebJob] = {}
        self.receipts: dict[str, float] = {}
        self.delivered: dict[tuple[str, str, str], float] = {}
        self.retry_at = 0.0
        self.last_ready = 0.0
        self.last_seen = 0.0
        self.browser_client = ""
        self.key_file = DATA_DIR / "firefly-web.key"
        self.key = self.key_file.read_text().strip() if self.key_file.exists() else ""

    def install_key(self) -> str:
        with self.condition:
            if not self.key:
                value = secrets.token_urlsafe(32)
                self.key_file.write_text(value, encoding="ascii")
                self.key = value
            return self.key

    def authorized(self, key: str) -> bool:
        return bool(self.key and key.isascii() and secrets.compare_digest(key, self.key))

    def change_page(self, client: str = "") -> None:
        with self.condition:
            previous = self.browser_client
            self.browser_client = client
            self.last_seen = self.last_ready = 0.0
            if previous:
                for job in self.jobs.values():
                    if job.client not in ("", previous) or job.done.is_set():
                        continue
                    message = "内置浏览器已离开生成页，请核对原任务，勿重复生成" if job.started else "内置浏览器已离开生成页，尚未提交"
                    job.error = FireflyError(message, definitive=not job.started)
                    job.done.set()
            self.condition.notify_all()

    def _enabled(self, client: str, browser: bool) -> bool:
        if not config.firefly_web or config.firefly_browser != browser:
            return False
        return not browser or bool(client and client == self.browser_client)

    def status(self) -> dict:
        with self.condition:
            now = time.monotonic()
            return {
                "connected": bool(self.last_seen and now - self.last_seen < 75),
                "ready": bool(self.last_ready and now - self.last_ready < 75),
                "busy": any(not job.done.is_set() for job in self.jobs.values()),
            }

    def _next(self) -> WebJob | None:
        # 只有一个任务可以操作网页输入框。已确认受理的任务只等自己对应的原图。
        active = [job for job in self.jobs.values() if job.client and not job.done.is_set()]
        if len(active) >= config.firefly_web_concurrency or any(not job.receipt for job in active):
            return None
        return next((job for job in self.jobs.values() if not job.client and not job.done.is_set()), None)

    def poll(self, client: str, ready: bool, *, browser: bool = False) -> dict:
        with self.condition:
            if not self._enabled(client, browser):
                return {"enabled": False}
            self.last_seen = time.monotonic()
            if not ready:
                if self.retry_at > self.last_seen and self.last_ready:
                    # 限流等待中的专用页仍在轮询，不能把它当成已断开。
                    self.last_ready = self.last_seen
                elif not self.jobs:
                    self.last_ready = 0.0
                return {"enabled": config.firefly_web}
            self.last_ready = self.last_seen
            self.condition.wait_for(
                lambda: not self._enabled(client, browser) or self.retry_at > time.monotonic() or self._next() is not None,
                timeout=15,
            )
            if not self._enabled(client, browser):
                return {"enabled": False}
            remaining = self.retry_at - time.monotonic()
            if remaining > 0:
                return {"enabled": True, "retryAfter": math.ceil(remaining)}
            job = self._next()
            if not job:
                return {"enabled": True}
            job.client = client
            job.claimed_at = time.monotonic()
            job.last_contact = job.claimed_at
            payload = job.payload
            limit = config.firefly_web_concurrency
        family, version = IMAGE_MODELS[payload["model"]]
        return {
            "id": job.id, "prompt": payload["prompt"], "model": payload["model"], "limit": limit,
            "family": family, "version": version, "parameters": payload["parameters"],
            "images": [f"data:{mime};base64,{base64.b64encode(data).decode()}" for data, _, mime in payload["images"]],
        }

    def receive_original(self, client: str, job_id: str, receipt: str, download: Callable[[], bytes]) -> dict:
        # 网页可能直接返回原图，此时双方回执均为空。下载不持有队列锁，交付时再次核对。
        with self.condition:
            if self.delivered.get((client, job_id, receipt), 0) > time.monotonic():
                return {"ok": True}
            job = self.jobs.get(job_id)
            if not (self._enabled(client, True) and job and not job.done.is_set() and job.client == client
                    and job.started and receipt == job.receipt):
                raise HTTPException(409, "原图与内置浏览器任务不匹配")
        return self.report(client, job_id, "result", download(), receipt=receipt, browser=True)

    def report(self, client: str, job_id: str, action: str, data: bytes,
               receipt: str = "", definitive: bool = False, retry_after: int = 0,
               retryable: bool = False, error_status: int = 0, *, browser: bool = False) -> dict:
        with self.condition:
            if not self._enabled(client, browser):
                raise HTTPException(409, "当前生成页已断开")
            now = time.monotonic()
            delivery = (client, job_id, receipt)
            # 回传成功但应答丢失时，重试仅确认同一份交付，不重复保存图片。
            if action == "result" and self.delivered.get(delivery, 0) > now:
                return {"ok": True}
            job = self.jobs.get(job_id)
            if not job or job.client != client or job.done.is_set():
                raise HTTPException(409, "网页任务已结束或不属于当前标签页")
            self.last_seen = self.last_ready = job.last_contact = now
            if action in {"start", "defer"}:
                if job.started or not config.firefly_web:
                    raise HTTPException(409, "网页任务已提交或网页模式已关闭")
                if action == "defer" or self.retry_at > now:
                    # 只允许交还从未点击过的任务。已发出的请求永不再次派发。
                    job.client = ""
                    self.condition.notify_all()
                    if action == "start":
                        raise HTTPException(409, "队列已暂停，请稍后继续")
                    return {"ok": True}
                job.on_start()
                job.started = True
            elif action == "accepted":
                if not job.started or not re.fullmatch(r"[a-f0-9]{64}", receipt):
                    raise HTTPException(409, "未能核对网页任务编号")
                if job.receipt == receipt:
                    return {"ok": True}
                if job.receipt:
                    raise HTTPException(409, "网页任务编号发生变化")
                self.receipts = {key: at for key, at in self.receipts.items() if now - at < 1800}
                if receipt in self.receipts:
                    message = "网页任务编号重复，请核对生成记录"
                    for other in self.jobs.values():
                        if (other is job or other.receipt == receipt) and not other.done.is_set():
                            other.error = FireflyError(message)
                            other.done.set()
                    self.condition.notify_all()
                    raise HTTPException(409, message)
                job.receipt = receipt
                self.receipts[receipt] = now
            elif action == "result":
                if not job.started or not data or receipt != job.receipt:
                    raise HTTPException(409, "原图与网页任务不匹配")
                job.image = data
                self.delivered = {key: until for key, until in self.delivered.items() if until > now}
                self.delivered[delivery] = now + 180
                job.done.set()
            elif action in {"error", "heartbeat"}:
                if retry_after:
                    self.retry_at = max(self.retry_at, now + retry_after)
                if action == "error":
                    message = data[:600].decode("utf-8", errors="ignore") or "Firefly 网页生成失败"
                    # 当前已打开的 1.2.0 专用页只在这条明确失败的提示中带状态码。
                    if definitive and not error_status and message == "Firefly 未通过内容审核（451），请查看网页提示":
                        error_status = 451
                    job.error = FireflyError(message, status=error_status or None, definitive=definitive,
                                             retryable=definitive and retryable, retry_after=retry_after)
                    job.done.set()
            self.condition.notify_all()
            return {"ok": True}

    def generate(self, payload: dict, stop: threading.Event, on_start: Callable[[], None]) -> list[dict]:
        job = WebJob(payload, on_start)
        with self.condition:
            if stop.is_set() or not config.firefly_web:
                raise ValueError("网页生成已停止，未提交任务")
            if not self.status()["ready"]:
                if config.firefly_browser:
                    raise ValueError("内置浏览器尚未就绪，请到「内置反代」打开窗口确认登录")
                raise ValueError("请从「内置反代」打开 Firefly 专用生成页，登录并等待连接")
            self.jobs[job.id] = job
            self.condition.notify_all()
        try:
            while not job.done.wait(1):
                with self.condition:
                    if job.done.is_set():
                        break
                    if stop.is_set() or (not job.started and not config.firefly_web):
                        raise ValueError("网页任务已中断，请核对 Firefly 生成记录")
                    now = time.monotonic()
                    if not job.client:
                        if now - self.last_seen > 150:
                            raise ValueError("Firefly 连接中断，请到「内置反代」检查登录和生成页")
                    elif now - job.claimed_at > 900 or now - job.last_contact > 150:
                        if not job.started:
                            raise FireflyError("网页接单后连接中断，尚未提交生图", retryable=True)
                        raise ValueError("Firefly 网页连接中断或等待超时，请核对网页生成记录")
            if job.error:
                raise job.error
        finally:
            with self.condition:
                self.jobs.pop(job.id, None)
                self.condition.notify_all()
        with Image.open(io.BytesIO(job.image)) as image:
            image.verify()
        stored = image_storage_service.save(job.image, "/api/internal")
        return [{"url": stored.url}]


firefly_web = FireflyWeb()
