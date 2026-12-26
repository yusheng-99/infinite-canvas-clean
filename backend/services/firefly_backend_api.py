from __future__ import annotations

import hashlib
import math
import random
import time
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit
from uuid import uuid4

from curl_cffi import requests

from services.account_service import account_service
from services.canvas_models import IMAGE_MODELS
from services.config import config
from services.image_storage_service import image_storage_service
from services.proxy_service import proxy_settings

PARTNER_API = "https://firefly-3p.ff.adobe.io"
IMAGE4_API = "https://image-v4.ff.adobe.io"


class FireflyError(RuntimeError):
    def __init__(self, message: str, *, status: int | None = None, definitive: bool = False,
                 retryable: bool = False, retry_after: int = 0):
        super().__init__(message)
        self.status_code = status
        self.definitive = definitive
        self.retryable = retryable
        self.retry_after = retry_after


def _retry_after(value: str) -> int:
    if value.isdigit():
        return int(value)
    try:
        return max(0, math.ceil(parsedate_to_datetime(value).timestamp() - time.time()))
    except (TypeError, ValueError, OverflowError):
        return 0


def _image_body(payload: dict, project_id: str) -> dict:
    family, version = IMAGE_MODELS[payload["model"]]
    metadata = {"module": "firefly-studio", "submodule": "firefly-studio-combined-generations"}
    if project_id:
        metadata["creativeCloudOriginProjectId"] = project_id
    body = {
        "modelVersion": version, "prompt": payload["prompt"], "output": {"storeInputs": True},
        "generationMetadata": metadata, **payload["parameters"],
    }
    if family == "firefly-image":
        body.update(seeds=[random.randint(1, 2**31 - 1)], detailLevel="standard", contentClass="photo",
                    visualIntensity=6, negativePrompt="", styles={"presets": []}, locale="zh-CN")
        return body

    body.update(modelId=family, caiClaimVersion=2)
    return body


class FireflyBackendAPI:
    def __init__(self, session: requests.Session, key: str, account: dict):
        self.session = session
        self.key = key
        self.account = account

    def _request(self, method: str, url: str, *, prompt: str = "", **kwargs):
        headers = {
            "Authorization": f"Bearer {self.account['access_token']}",
            "Referer": "https://firefly.adobe.com/",
            "Origin": "https://firefly.adobe.com",
        }
        if method == "POST":
            headers["x-api-key"] = self.account.get("client_id") or "clio-playground-web"
            headers["x-request-id"] = str(uuid4())
        if prompt:
            headers["x-arp-session-id"] = self.account["x_arp_session_id"]
            headers["x-nonce"] = hashlib.sha256(f"{self.account['user_id']}-{prompt[:256]}".encode()).hexdigest()
        headers.update(kwargs.pop("headers", {}))
        try:
            response = self.session.request(method, url, headers=headers, timeout=120, allow_redirects=False, **kwargs)
        except requests.RequestsError:
            # 参考图上传和原任务查询可以重做，生图 POST 未收到回执时不能重发。
            raise FireflyError("Firefly 请求中断，请检查代理或网络", retryable=not prompt) from None
        status = response.status_code
        if 200 <= status < 300:
            return response
        if status == 401 or (prompt and status == 408):
            account_service.mark_expired(self.key, self.account)
        message = {
            401: "Adobe 登录已过期，请更新 Firefly 凭据",
            403: "Firefly 拒绝访问，请检查账号权限和会话",
            408: "Firefly 会话超时，请更新凭据并核对网页生成记录",
            429: "Firefly 请求受限，请稍后再试",
            451: "Firefly 未通过内容审核",
        }.get(status, "Firefly 请求失败")
        retry_after = _retry_after(response.headers.get("Retry-After", ""))
        raise FireflyError(f"{message}（HTTP {status}）", status=status,
                           definitive=status == 451 or (method == "POST" and 400 <= status < 500 and status != 408),
                           retryable=status == 429 or (not prompt and (status == 408 or status >= 500)),
                           retry_after=max(30, retry_after) if status == 429 else retry_after)

    def submit(self, payload: dict, update) -> str:
        body = _image_body(payload, self.account.get("project_id", ""))
        if payload.get("images"):
            usage = "general" if body["modelId"] == "gemini-flash" else "subject"
            refs = []
            for data, _, mime_type in payload["images"]:
                response = self._request("POST", f"{PARTNER_API}/v2/storage/image", data=data, headers={"Content-Type": mime_type})
                images = response.json().get("images")
                if not images or not images[0].get("id"):
                    raise FireflyError("Firefly 未返回参考图编号")
                refs.append({"id": images[0]["id"], "usage": usage})
            body["referenceBlobs"] = refs

        endpoint = f"{IMAGE4_API}/v2/images" if payload["model"] == "firefly-image-4" else f"{PARTNER_API}/v2/3p-images"
        update({"provider": "firefly", "account_ref": self.key, "phase": "submitting"})
        response = self._request("POST", f"{endpoint}/generate-async", prompt=body["prompt"], json=body)
        url = response.headers.get("x-override-status-link") or response.json().get("links", {}).get("result", {}).get("href")
        if not url:
            raise FireflyError("Firefly 未返回查询地址，请核对网页生成记录")
        update({"phase": "accepted", "result_url": url})
        return url

    def poll(self, url: str, stop) -> list[dict]:
        target = urlsplit(url)
        if target.scheme != "https" or not (target.hostname or "").endswith(".adobe.io"):
            raise FireflyError("无效的 Firefly 任务地址", definitive=True)
        deadline = time.monotonic() + config.image_poll_timeout_secs
        while not stop.is_set():
            delay = config.image_poll_interval_secs
            try:
                result = self._request("GET", url).json()
                if result.get("outputs"):
                    return [self._save_image(output["image"]["presignedUrl"]) for output in result["outputs"]]
            except FireflyError as exc:
                # 已有结果地址时，网络波动只重查原图，不占用生图重试次数。
                delay = max(delay, exc.retry_after)
                if not exc.retryable or time.monotonic() + delay > deadline:
                    raise
                stop.wait(delay)
                continue
            state = str(result.get("status") or "").upper()
            if state in {"CANCELLED", "CANCELED"}:
                raise FireflyError("Firefly 任务已取消", definitive=True)
            if result.get("error") or state in {"FAILED", "ERROR"}:
                reason = str(result.get("error") or result.get("error_code") or "").lower()
                if any(code in reason for code in ("unsafe", "content_policy", "moderation")):
                    raise FireflyError("Firefly 未通过内容审核", definitive=True)
                raise FireflyError("Firefly 生成失败，请在网页查看原因", definitive=True,
                                   retryable=state in {"FAILED", "ERROR"} and not any(
                                       code in reason for code in ("invalid", "unsupported", "unauthorized", "forbidden")))
            if time.monotonic() >= deadline:
                raise FireflyError("Firefly 仍在生成，请稍后继续查询原任务")
            stop.wait(delay)
        raise FireflyError("服务已停止，可继续查询原任务")

    @staticmethod
    def _save_image(url: str) -> dict:
        # 下载临时原图时不转发 Adobe 凭据，也不把带签名的链接写入任务或日志。
        try:
            response = requests.get(url, timeout=120, **proxy_settings.build_session_kwargs(upstream=True, resource=True))
        except requests.RequestsError:
            raise FireflyError("Firefly 原图下载中断，请继续查询原任务", retryable=True) from None
        if response.status_code != 200 or not response.content:
            raise FireflyError("Firefly 原图下载失败，请继续查询原任务",
                               retryable=response.status_code in {200, 408, 429} or response.status_code >= 500,
                               retry_after=_retry_after(response.headers.get("Retry-After", "")))
        image = image_storage_service.save(response.content, "/api/internal")
        return {"url": image.url}


def generate_image(key: str, account: dict, payload: dict, result_url: str | None, update, stop) -> list[dict]:
    with requests.Session(**proxy_settings.build_session_kwargs(upstream=True)) as session:
        api = FireflyBackendAPI(session, key, account)
        return api.poll(result_url or api.submit(payload, update), stop)
