from __future__ import annotations

import hashlib
import uuid
from pathlib import Path

from services.account_service import account_service
from services.config import DATA_DIR
from services.firefly_backend_api import FireflyAccessTokenError, FireflyArpSessionError, FireflyBackendAPI, FIREFLY_CREDENTIALS_EXPIRED_MESSAGE

VIDEO_DIR = DATA_DIR / "videos"


def save_video(content: bytes) -> dict:
    VIDEO_DIR.mkdir(parents=True, exist_ok=True)
    filename = uuid.uuid4().hex + (".webm" if content.startswith(b"\x1aE\xdf\xa3") else ".mp4")
    (VIDEO_DIR / filename).write_bytes(content)
    return {"data": [{"url": "/api/internal/videos/" + filename}]}


def video_path(filename: str) -> Path:
    path = (VIDEO_DIR / filename).resolve()
    if path.parent != VIDEO_DIR.resolve() or not path.is_file():
        from fastapi import HTTPException
        raise HTTPException(404, "视频文件不存在")
    return path


def generate_video(payload: dict) -> dict:
    token = account_service.get_available_access_token(source_type="adobe_firefly", firefly_prompt_fingerprint=hashlib.sha256(payload["prompt"].strip().encode()).hexdigest())
    backend, success, status, retry_after = None, False, None, None
    arp = ""
    try:
        account = account_service.get_account(token) or {}
        arp = account_service.acquire_firefly_arp(token)
        backend = FireflyBackendAPI(token, account, arp_session_id=arp, reuse_session=True)
        if payload.get("task_callback"):
            backend.task_callback = lambda update: payload["task_callback"]({"provider": "adobe", "access_token": token, "account_ref": str(account.get("user_id") or account.get("email") or ""), "arp_session_id": backend.arp_session_id, "browser_context": backend.browser_context, **update})
        content, _ = backend.generate_video(payload["prompt"], payload["model"], payload["seconds"], payload["aspect_ratio"], payload.get("images", []), payload["resolution"], payload.get("generate_audio", True))
        result = save_video(content)
        result["_account_email"] = str(account.get("email") or "")
        success = True
        return result
    except FireflyArpSessionError as exc:
        status = 408
        exc.status_code = 408
        raise
    except FireflyAccessTokenError as exc:
        status = 401
        if backend:
            backend.invalidate_session()
        account_service.mark_firefly_credentials_expired(token, "video_generation", str(exc))
        exc.status_code = 401
        exc.args = (FIREFLY_CREDENTIALS_EXPIRED_MESSAGE,)
        raise
    except Exception as exc:
        status = getattr(exc, "status_code", None)
        retry_after = getattr(exc, "retry_after", None)
        raise
    finally:
        if backend:
            backend.close()
        account_service.mark_image_result(token, success, upstream_status=status, retry_after=retry_after)
