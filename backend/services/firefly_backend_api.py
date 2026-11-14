from __future__ import annotations

import base64
import hashlib
import json
import random
import re
import threading
import time
from contextlib import nullcontext
from datetime import datetime
from typing import Any

from curl_cffi import requests

from services.config import DATA_DIR, config
from services.firefly_sherlock import firefly_proxy, sherlock_service
from services.openai_backend_api import ImageContentPolicyError, ImagePollTimeoutError
from utils.helper import (
    FIREFLY_GPT_IMAGE_25_FLARE_MODEL,
    FIREFLY_GPT_IMAGE_25_MODELS,
    FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL,
    FIREFLY_GPT_IMAGE_26_FLARE_MODEL,
    FIREFLY_GPT_IMAGE_26_MODELS,
    FIREFLY_GPT_IMAGE_26_SUNBURST_MODEL,
    ensure_ok,
    retry_after_seconds,
)


FIREFLY_GPT_BASE_URL = "https://firefly-3p.ff.adobe.io"
FIREFLY_IMAGE4_BASE_URL = "https://image-v4.ff.adobe.io"
FIREFLY_GPT_IMAGE_MODEL = "firefly-gpt-image-2"
FIREFLY_IMAGE4_MODEL = "firefly-image-4"
FIREFLY_REFRESH_URL = "https://adobeid-na1.services.adobe.com/ims/check/v6/token?jslVersion=v2-v0.48.0-1-g1e322cb"
FIREFLY_PROFILE_URL = "https://ims-na1.adobelogin.com/ims/profile/v1"
FIREFLY_CLIENT_ID = "clio-playground-web"
FIREFLY_REFRESH_SCOPE = "AdobeID,firefly_api,openid,pps.read,pps.write,additional_info.projectedProductContext,additional_info.ownerOrg,uds_read,uds_write,ab.manage,read_organizations,additional_info.roles,account_cluster.read,creative_production,tk_platform,tk_platform_sync,profile"
FIREFLY_ORIGIN = "https://firefly.adobe.com"
FIREFLY_REFERER = f"{FIREFLY_ORIGIN}/"
_FIREFLY_IMPERSONATE = "chrome146"
FIREFLY_CREDENTIALS_EXPIRED_MESSAGE = (
    "Firefly credentials expired. Open Firefly in the logged-in browser and "
    "generate once to sync fresh credentials, then retry."
)
_GPT_IMAGE_SIZES = {
    "1K": {"21x9": (1584, 672), "16x9": (1376, 768), "3x2": (1264, 848), "4x3": (1200, 896), "5x4": (1152, 928), "1x1": (1024, 1024), "4x5": (928, 1152), "3x4": (896, 1200), "2x3": (848, 1264), "9x16": (768, 1376)},
    "2K": {"21x9": (3168, 1344), "16x9": (2752, 1536), "3x2": (2528, 1696), "4x3": (2400, 1792), "5x4": (2304, 1856), "1x1": (2048, 2048), "4x5": (1856, 2304), "3x4": (1792, 2400), "2x3": (1696, 2528), "9x16": (1536, 2752)},
    "4K": {"21x9": (3840, 1648), "16x9": (3840, 2160), "3x2": (3504, 2336), "4x3": (3312, 2480), "5x4": (3200, 2560), "1x1": (2880, 2880), "4x5": (2560, 3200), "3x4": (2480, 3312), "2x3": (2336, 3504), "9x16": (2160, 3840)},
}
_GPT_IMAGE_MODEL_VERSIONS = {
    FIREFLY_GPT_IMAGE_25_FLARE_MODEL: "gpt-image-2.5-flare",
    FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL: "gpt-image-2.5-prism",
    FIREFLY_GPT_IMAGE_26_FLARE_MODEL: "gpt-image-2.6-star-swirl",
    FIREFLY_GPT_IMAGE_26_SUNBURST_MODEL: "gpt-image-2.6-aurora",
}
_GPT_IMAGE_MAX_EDGE = 3840
_GPT_IMAGE_MAX_PIXELS = 8_294_400
_GPT_IMAGE_25_MAX_DETAIL_LEVEL = 7
_GPT_IMAGE_DETAIL_LEVELS = {"low": 1, "medium": 3, "high": 5, "xhigh": 7, "max": 9}
_SEEDANCE_SIZES = {
    "480p": {"21:9": (1120, 480), "16:9": (854, 480), "4:3": (640, 480), "1:1": (480, 480), "3:4": (480, 640), "9:16": (480, 854)},
    "720p": {"21:9": (1680, 720), "16:9": (1280, 720), "4:3": (960, 720), "1:1": (720, 720), "3:4": (720, 960), "9:16": (720, 1280)},
    "1080p": {"21:9": (2520, 1080), "16:9": (1920, 1080), "4:3": (1440, 1080), "1:1": (1080, 1080), "3:4": (1080, 1440), "9:16": (1080, 1920)},
}
_SEEDANCE_MODEL_VERSIONS = {"firefly-seedance2": "seedance_2.0", "firefly-seedance2-fast": "seedance_2.0_fast"}
_KLING_MODEL_VERSIONS = {
    "firefly-kling3": {"t2v": "kling_v3_standard_t2v", "i2v": "kling_v3_standard_i2v"},
    "firefly-kling-o3": {"t2v": "kling_o3_pro_t2v", "i2v": "kling_o3_pro_reference_to_video"},
}
_RAY314_SIZES = {
    "720p": {"21:9": (1680, 720), "16:9": (1280, 720), "4:3": (960, 720), "1:1": (720, 720), "3:4": (720, 960), "9:16": (720, 1280), "9:21": (720, 1680)},
    "1080p": {"21:9": (2520, 1080), "16:9": (1920, 1080), "4:3": (1440, 1080), "1:1": (1080, 1080), "3:4": (1080, 1440), "9:16": (1080, 1920), "9:21": (1080, 2520)},
    "4k": {"21:9": (5040, 2160), "16:9": (3840, 2160), "4:3": (2880, 2160), "1:1": (2160, 2160), "3:4": (2160, 2880), "9:16": (2160, 3840), "9:21": (2160, 5040)},
}


class FireflyAccessTokenError(RuntimeError):
    pass


class FireflyArpSessionError(RuntimeError):
    definitive = True


class FireflyImageSizeError(ValueError):
    pass


class _FireflySharedSession:
    def __init__(self, session: requests.Session) -> None:
        self.session = session
        self.lock = threading.Lock()
        self.last_used = time.monotonic()
        self.next_submit_at = 0.0
        self.invalidated = False


_FIREFLY_SESSION_POOL_LOCK = threading.Lock()
_FIREFLY_SESSION_POOL: dict[str, _FireflySharedSession] = {}
_FIREFLY_SESSION_IDLE_SECONDS = 30 * 60
_FIREFLY_SHARED_SUBMIT_INTERVAL_SECONDS = 2.0


def _new_firefly_session(account: dict[str, Any]) -> requests.Session:
    return requests.Session(
        proxies={"all": firefly_proxy(account)},
        trust_env=False,
        impersonate=_FIREFLY_IMPERSONATE,
        verify=True,
    )


def _single_line(value: object, maximum: int) -> str:
    text = str(value or "").strip()
    if not text or "\r" in text or "\n" in text:
        return ""
    return text[:maximum]


def _client_hint_quote(value: object, maximum: int = 120) -> str:
    return _single_line(value, maximum).replace("\\", "\\\\").replace('"', '\\"')


def _firefly_browser_headers(account: dict[str, Any]) -> dict[str, str]:
    """Recreate the low-entropy browser headers captured by the helper."""
    headers: dict[str, str] = {}
    user_agent = _single_line(account.get("firefly_browser_user_agent"), 512)
    if user_agent:
        headers["User-Agent"] = user_agent

    brands: list[str] = []
    raw_brands = account.get("firefly_browser_brands")
    if isinstance(raw_brands, list):
        for item in raw_brands[:8]:
            if not isinstance(item, dict):
                continue
            brand = _client_hint_quote(item.get("brand"), 80)
            version = _client_hint_quote(item.get("version"), 32)
            if brand and version:
                brands.append(f'"{brand}";v="{version}"')
    if brands:
        headers["sec-ch-ua"] = ", ".join(brands)

    if "firefly_browser_mobile" in account:
        headers["sec-ch-ua-mobile"] = "?1" if bool(account.get("firefly_browser_mobile")) else "?0"

    platform = _client_hint_quote(account.get("firefly_browser_platform"), 80)
    if platform:
        headers["sec-ch-ua-platform"] = f'"{platform}"'

    primary_language = _single_line(account.get("firefly_browser_language"), 64)
    raw_languages = account.get("firefly_browser_languages")
    languages: list[str] = []
    if isinstance(raw_languages, list):
        for value in raw_languages[:10]:
            language = _single_line(value, 64)
            if language and language.lower() not in {item.lower() for item in languages}:
                languages.append(language)
    if primary_language and primary_language.lower() not in {item.lower() for item in languages}:
        languages.insert(0, primary_language)
    if languages:
        weighted = [languages[0]]
        for index, language in enumerate(languages[1:], start=1):
            quality = max(0.1, 1.0 - index * 0.1)
            weighted.append(f"{language};q={quality:.1f}")
        headers["Accept-Language"] = ",".join(weighted)
    return headers


def _firefly_common_headers(access_token: str, client_id: str, account: dict[str, Any]) -> dict[str, str]:
    headers = {
        "Authorization": f"Bearer {access_token}",
        "X-api-key": client_id,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Origin": FIREFLY_ORIGIN,
        "Referer": FIREFLY_REFERER,
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "cross-site",
    }
    headers.update(_firefly_browser_headers(account))
    return headers


def _firefly_session_key(access_token: str, arp_session_id: str, account: dict[str, Any]) -> str:
    material = "\0".join((
        str(access_token or ""),
        str(arp_session_id or ""),
        firefly_proxy(account),
        json.dumps(_firefly_browser_headers(account), ensure_ascii=False, sort_keys=True),
    ))
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def _shared_firefly_session(
    access_token: str,
    arp_session_id: str,
    account: dict[str, Any],
) -> tuple[str, _FireflySharedSession]:
    key = _firefly_session_key(access_token, arp_session_id, account)
    now = time.monotonic()
    stale: list[_FireflySharedSession] = []
    with _FIREFLY_SESSION_POOL_LOCK:
        for candidate_key, candidate in list(_FIREFLY_SESSION_POOL.items()):
            if now - candidate.last_used < _FIREFLY_SESSION_IDLE_SECONDS:
                continue
            if candidate.lock.acquire(blocking=False):
                candidate.invalidated = True
                _FIREFLY_SESSION_POOL.pop(candidate_key, None)
                stale.append(candidate)
        entry = _FIREFLY_SESSION_POOL.get(key)
        if entry is None:
            entry = _FireflySharedSession(_new_firefly_session(account))
            _FIREFLY_SESSION_POOL[key] = entry
    for candidate in stale:
        try:
            candidate.session.close()
        finally:
            candidate.lock.release()
    return key, entry


def _invalidate_shared_firefly_session(key: str, entry: _FireflySharedSession) -> None:
    with _FIREFLY_SESSION_POOL_LOCK:
        should_close = not entry.invalidated
        entry.invalidated = True
        if _FIREFLY_SESSION_POOL.get(key) is entry:
            _FIREFLY_SESSION_POOL.pop(key, None)
    if should_close:
        with entry.lock:
            entry.session.close()


def close_firefly_sessions() -> None:
    with _FIREFLY_SESSION_POOL_LOCK:
        entries = list(_FIREFLY_SESSION_POOL.values())
        _FIREFLY_SESSION_POOL.clear()
    for entry in entries:
        if entry.lock.acquire(blocking=False):
            try:
                entry.invalidated = True
                entry.session.close()
            finally:
                entry.lock.release()


def _jwt_payload(token: str) -> dict[str, Any]:
    try:
        encoded = str(token or "").split(".")[1]
        encoded += "=" * (-len(encoded) % 4)
        payload = json.loads(base64.urlsafe_b64decode(encoded))
        return payload if isinstance(payload, dict) else {}
    except Exception:
        return {}


def _firefly_arp_session_id(account: dict[str, Any]) -> str:
    """Use the ARP token captured from Firefly's UniversalNav request context."""
    return str(account.get("x_arp_session_id") or "").strip()


def _image_resolution(size: tuple[int, int]) -> str:
    pixels = size[0] * size[1]
    return "1K" if pixels <= 2_000_000 else "2K" if pixels <= 8_000_000 else "4K"


def _gpt_image_resolution(size: tuple[int, int]) -> str:
    longest = max(size)
    return "1K" if longest <= 1536 else "2K" if longest <= 2560 else "4K"


def _gpt_image_size(size: tuple[int, int]) -> tuple[int, int]:
    width, height = size
    if min(size) < 64 or max(size) > _GPT_IMAGE_MAX_EDGE or width * height > _GPT_IMAGE_MAX_PIXELS:
        raise FireflyImageSizeError(
            f"Invalid Firefly GPT image size {width}x{height}: each edge must be at least 64px, "
            f"longest edge must not exceed {_GPT_IMAGE_MAX_EDGE}px; "
            f"total pixels must not exceed {_GPT_IMAGE_MAX_PIXELS:,}"
        )
    return size


def _parse_size(size: object, model: str = "") -> tuple[int, int] | None:
    raw = str(size or "").strip().lower().replace(" ", "")
    if raw in {"", "auto"}:
        return None
    match = re.fullmatch(r"(\d{2,4})x(\d{2,4})", raw)
    if not match:
        raise FireflyImageSizeError("invalid image size")
    width, height = (int(part) for part in match.groups())
    model = str(model).strip().lower()
    if model in FIREFLY_GPT_IMAGE_26_MODELS:
        if (min(width, height) < 480 or max(width, height) > _GPT_IMAGE_MAX_EDGE or width % 16 or height % 16
                or not 655_360 <= width * height <= _GPT_IMAGE_MAX_PIXELS or max(width, height) > 3 * min(width, height)):
            raise FireflyImageSizeError("Adobe GPT Image 2.6 尺寸无效：宽高需为 16 的倍数、每边 480～3840px、总像素 655,360～8,294,400，宽高比不超过 3:1")
        return width, height
    if model in {FIREFLY_GPT_IMAGE_MODEL, *FIREFLY_GPT_IMAGE_25_MODELS}:
        return _gpt_image_size((width, height))
    if not 64 <= width <= 4096 or not 64 <= height <= 4096:
        raise FireflyImageSizeError("image size must be between 64x64 and 4096x4096")
    return width, height


def _firefly_variant(model: str, size: tuple[int, int]) -> str:
    """Keep public model names short; select Adobe's ratio/resolution variant internally."""
    family = str(model or "").removeprefix("firefly-")
    if family not in {"gpt-image", "nano-banana", "nano-banana-pro", "nano-banana2"}:
        return model
    width, height = size
    ratios = ("1x1", "5x4", "9x16", "21x9", "16x9", "3x2", "4x3", "4x5", "3x4", "2x3") if family == "gpt-image" else ("1x1", "16x9", "9x16", "4x3", "3x4", "1x8", "1x4", "4x1", "8x1")
    ratio = min(ratios, key=lambda value: abs(width / height - int(value.split("x")[0]) / int(value.split("x")[1])))
    resolution = _image_resolution(size).lower()
    return f"firefly-{family}-{resolution}-{ratio}"


def _image_mime_type(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/png"


def _firefly_x_nonce(user: str | dict[str, Any], prompt: str) -> str:
    if isinstance(user, dict):
        user = str(user.get("user_id") or user.get("aa_id") or "")
    user_id = str(user or "").strip()
    return hashlib.sha256(f"{user_id}-{str(prompt or '')[:256]}".encode("utf-8")).hexdigest() if user_id else ""


def _extract_result_url(payload: object) -> str:
    if not isinstance(payload, dict):
        return ""
    links = payload.get("links")
    if isinstance(links, dict):
        result = links.get("result")
        if isinstance(result, dict) and isinstance(result.get("href"), str):
            return result["href"]
    result = payload.get("result")
    return str(result.get("href") or "") if isinstance(result, dict) else ""


def _extract_image_urls(payload: object) -> list[str]:
    if not isinstance(payload, dict):
        return []
    urls: list[str] = []
    for item in payload.get("outputs") or []:
        image = item.get("image") if isinstance(item, dict) else None
        url = image.get("presignedUrl") if isinstance(image, dict) else ""
        if isinstance(url, str) and url and url not in urls:
            urls.append(url)
    return urls


def _extract_video_urls(payload: object) -> list[str]:
    if not isinstance(payload, dict):
        return []
    urls: list[str] = []
    for item in payload.get("outputs") or []:
        media = (item.get("video") or item.get("asset")) if isinstance(item, dict) else None
        url = media.get("presignedUrl") if isinstance(media, dict) else ""
        if isinstance(url, str) and url and url not in urls:
            urls.append(url)
    return urls


def _response_json(response: requests.Response) -> dict[str, Any]:
    try:
        data = response.json()
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _error_message(payload: object) -> str:
    if isinstance(payload, dict):
        error = payload.get("error") or payload
        if isinstance(error, dict):
            return str(error.get("message") or error.get("error_code") or error.get("code") or "")
    return str(payload or "")


def _is_policy_error(payload: object, status_code: int) -> bool:
    text = _error_message(payload).lower()
    return status_code == 451 or any(item in text for item in ("unsafe", "prompt_unsafe", "image_unsafe", "content_policy"))


def _debug_request_summary(request_body: Any) -> Any:
    if not isinstance(request_body, dict):
        return request_body
    summary = {
        key: request_body[key]
        for key in (
            "filename",
            "mime_type",
            "bytes",
            "modelId",
            "modelVersion",
            "n",
            "size",
            "outputResolution",
            "generationSettings",
            "generationMetadata",
            "caiClaimVersion",
            "duration",
            "fps",
            "generateAudio",
        )
        if key in request_body
    }
    prompt = str(request_body.get("prompt") or "")
    if prompt:
        summary["prompt_length"] = len(prompt)
        summary["prompt_fingerprint"] = hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:12]
    if request_body.get("seeds"):
        summary["seeds"] = request_body["seeds"]
    if isinstance(request_body.get("referenceBlobs"), list):
        summary["reference_count"] = len(request_body["referenceBlobs"])
    return summary


def _debug_response_summary(response: requests.Response) -> Any:
    payload = _response_json(response)
    if not payload:
        return "<non-json>" if response.text else ""
    summary: dict[str, Any] = {}
    for key in ("status", "error_code", "message", "validation_errors"):
        if key in payload:
            summary[key] = payload[key]
    error = payload.get("error")
    if isinstance(error, dict):
        summary["error"] = {
            key: error[key]
            for key in ("code", "error_code", "message", "type")
            if key in error
        }
    elif error:
        summary["error"] = str(error)
    outputs = payload.get("outputs")
    if isinstance(outputs, list):
        summary["output_count"] = len(outputs)
    result_url = _extract_result_url(payload)
    if result_url:
        summary["result_fingerprint"] = hashlib.sha256(result_url.encode("utf-8")).hexdigest()[:12]
    return summary or {"json": True}


def _debug_firefly_event(
    kind: str,
    url: str,
    request_body: Any,
    response: requests.Response,
    context: dict[str, Any] | None = None,
) -> None:
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        debug_url = str(url or "").split("?", 1)[0]
        if kind in {"job_result", "job_result_retry", "video_job_result", "video_job_result_retry"} and "/" in debug_url:
            debug_url = debug_url.rsplit("/", 1)[0] + "/<job>"
        event = {
            "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "kind": kind,
            "url": debug_url,
            "url_fingerprint": hashlib.sha256(str(url or "").encode("utf-8")).hexdigest()[:12],
            "request": _debug_request_summary(request_body),
            "status_code": response.status_code,
            "response_headers": {key: response.headers[key] for key in ("Retry-After", "X-Access-Error") if key in response.headers},
            "response": "<redacted>" if kind == "token_refresh" else _debug_response_summary(response),
        }
        if context:
            event["context"] = context
        with (DATA_DIR / "firefly_debug.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")
    except Exception:
        pass


def _debug_firefly_note(
    kind: str,
    url: str,
    context: dict[str, Any] | None = None,
) -> None:
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        debug_url = str(url or "").split("?", 1)[0]
        if kind.startswith("job_result") and "/" in debug_url:
            debug_url = debug_url.rsplit("/", 1)[0] + "/<job>"
        event: dict[str, Any] = {
            "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "kind": kind,
            "url": debug_url,
            "url_fingerprint": hashlib.sha256(str(url or "").encode("utf-8")).hexdigest()[:12],
        }
        if context:
            event["context"] = context
        with (DATA_DIR / "firefly_debug.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")
    except Exception:
        pass


def firefly_account_info(access_token: str, current: dict[str, Any] | None = None) -> dict[str, Any]:
    current = dict(current or {})
    payload = _jwt_payload(access_token)
    current_status = str(current.get("status") or "").strip()
    return {
        "access_token": access_token,
        "source_type": "adobe_firefly",
        "type": str(current.get("type") or "firefly"),
        "status": current_status if current_status in {"禁用", "异常", "限流"} else "正常",
        "quota": max(0, int(current.get("quota") or 0)),
        "image_quota_unknown": True,
        "user_id": current.get("user_id") or payload.get("user_id") or payload.get("aa_id"),
        "client_id": payload.get("client_id") or current.get("client_id") or FIREFLY_CLIENT_ID,
        "firefly_cookie": str(current.get("firefly_cookie") or current.get("cookie") or "").strip() or None,
        "x_arp_session_id": str(current.get("x_arp_session_id") or "").strip() or None,
        "last_invalid_at": current.get("last_invalid_at") or None,
        "last_refresh_error": current.get("last_refresh_error") or None,
        "last_refresh_error_at": current.get("last_refresh_error_at") or None,
        "invalid_count": int(current.get("invalid_count") or 0),
    }


def refresh_firefly_access_token(account: dict[str, Any]) -> str:
    """Explicitly mint a Firefly token for the cookie-import endpoint."""
    cookie = str(account.get("firefly_cookie") or account.get("cookie") or "").strip()
    if not cookie:
        raise ValueError("Firefly cookie import requires firefly_cookie")
    session = _new_firefly_session(account)
    try:
        session.headers.update(_firefly_browser_headers(account))
        response = session.post(
            FIREFLY_REFRESH_URL,
            data={"client_id": FIREFLY_CLIENT_ID, "guest_allowed": "true", "scope": FIREFLY_REFRESH_SCOPE},
            headers={"Cookie": cookie, "Origin": FIREFLY_ORIGIN, "Referer": FIREFLY_REFERER},
            timeout=30,
        )
        _debug_firefly_event("token_refresh", FIREFLY_REFRESH_URL, {"cookie": "<redacted>"}, response)
        ensure_ok(response, "firefly_token_refresh")
        token = str(_response_json(response).get("access_token") or "").strip()
        if not token:
            raise RuntimeError("Firefly refresh response missing access_token")
        return token
    finally:
        session.close()


def validate_video_parameters(model: str, duration: int, aspect_ratio: str, resolution: str) -> tuple[int, int, str]:
    model = str(model or "").strip().lower()
    if model not in {"firefly-sora2", "firefly-seedance2", "firefly-seedance2-fast", "firefly-veo31", "firefly-veo31-fast", "firefly-kling-o3", "firefly-kling3", "firefly-ray314"}:
        raise ValueError("unsupported Firefly video model")
    seedance = model.startswith("firefly-seedance2")
    kling = model.startswith("firefly-kling")
    ray314 = model == "firefly-ray314"
    resolution = str(resolution or "720p").strip().lower()
    if resolution in {"2160", "2160p", "4k"}:
        resolution = "4k"
    elif resolution.isdecimal():
        resolution = f"{resolution}p"
    if aspect_ratio not in ({"16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"} if seedance else (set(_RAY314_SIZES["720p"]) if ray314 else ({"16:9", "9:16", "1:1"} if model == "firefly-kling3" else {"16:9", "9:16"}))):
        raise ValueError("unsupported video aspect ratio")
    allowed_durations = {"firefly-sora2": {4, 8, 12}, "firefly-seedance2": set(range(4, 16)), "firefly-seedance2-fast": set(range(4, 16)), "firefly-veo31": {4, 6, 8}, "firefly-veo31-fast": {4, 6, 8}, "firefly-kling-o3": {5, 15}, "firefly-kling3": set(range(3, 16)), "firefly-ray314": {5, 10}}
    if int(duration) not in allowed_durations[model]:
        raise ValueError(f"{model} supports {sorted(allowed_durations[model])} second videos")
    if ray314:
        if resolution not in _RAY314_SIZES:
            raise ValueError("Ray3.14 resolution must be 720p, 1080p or 4k")
        width, height = _RAY314_SIZES[resolution][aspect_ratio]
    elif seedance:
        if resolution not in {"480p", "720p", "1080p"}:
            raise ValueError("Seedance resolution must be 480p, 720p or 1080p")
        if model.endswith("-fast") and resolution == "1080p":
            resolution = "720p"
        width, height = _SEEDANCE_SIZES[resolution]["16:9" if aspect_ratio == "adaptive" else aspect_ratio]
    else:
        if resolution not in {"720p", "1080p"}:
            raise ValueError("resolution must be 720p or 1080p")
        base = (1920, 1080) if resolution == "1080p" else (1280, 720)
        width, height = base if aspect_ratio == "16:9" else ((min(base), min(base)) if aspect_ratio == "1:1" else base[::-1])
    return width, height, resolution


class FireflyJobFailed(RuntimeError):
    definitive = True


class FireflyBackendAPI:
    def __init__(
        self,
        access_token: str,
        account: dict[str, Any] | None = None,
        arp_session_id: str | None = None,
        reuse_session: bool = False,
    ) -> None:
        self.access_token = str(access_token or "")
        self.account = dict(account or {})
        self.browser_context = {key: value for key, value in self.account.items() if key.startswith("firefly_browser_")}
        payload = _jwt_payload(self.access_token)
        self.user_id = str(self.account.get("user_id") or payload.get("user_id") or payload.get("aa_id") or "")
        self.client_id = str(payload.get("client_id") or self.account.get("client_id") or FIREFLY_CLIENT_ID)
        self.progress_callback = None
        self.task_callback = None
        self._closed = False
        self._rate_limit_until = 0.0
        self._rate_limit_wait_seconds = 0.0
        self.arp_session_id = str(arp_session_id or _firefly_arp_session_id(self.account)).strip()
        self._common_headers = _firefly_common_headers(self.access_token, self.client_id, self.account)
        self._shared_session_key = ""
        self._shared_session: _FireflySharedSession | None = None
        if reuse_session:
            self._shared_session_key, self._shared_session = _shared_firefly_session(
                self.access_token,
                self.arp_session_id,
                self.account,
            )
            self.session = self._shared_session.session
        else:
            self.session = _new_firefly_session(self.account)
        if self._shared_session is not None:
            with self._shared_session.lock:
                self.session.headers.update(self._common_headers)
                self._shared_session.last_used = time.monotonic()
        else:
            self.session.headers.update(self._common_headers)

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._shared_session is not None:
            self._shared_session.last_used = time.monotonic()
            return
        self.session.close()

    def invalidate_session(self) -> None:
        shared_session = getattr(self, "_shared_session", None)
        shared_session_key = str(getattr(self, "_shared_session_key", "") or "")
        if shared_session is None or not shared_session_key:
            return
        _invalidate_shared_firefly_session(shared_session_key, shared_session)
        self._shared_session = None
        self._shared_session_key = ""
        self._closed = True

    def _request(self, method: str, url: str, *, pace_submit: bool = False, **kwargs: Any) -> requests.Response:
        from services.account_service import account_service

        while True:
            if method == "post":
                account_service.wait_image_cooldown(self.access_token)
            remaining = self._rate_limit_until - time.time()
            if remaining > 0:
                started = time.monotonic()
                time.sleep(min(remaining, 30))
                self._rate_limit_wait_seconds += time.monotonic() - started
                continue
            entry = self._shared_session
            with (entry.lock if entry is not None else nullcontext()):
                if entry is not None and entry.invalidated:
                    raise FireflyAccessTokenError("Firefly OAuth session is no longer valid")
                if pace_submit and entry is not None:
                    wait_seconds = max(0.0, entry.next_submit_at - time.monotonic())
                    if wait_seconds:
                        time.sleep(wait_seconds)
                if method == "post" and account_service.image_cooldown_seconds(self.access_token):
                    continue
                response = getattr(self.session, method)(url, **kwargs)
                if entry is not None:
                    entry.last_used = time.monotonic()
                    if pace_submit:
                        entry.next_submit_at = entry.last_used + _FIREFLY_SHARED_SUBMIT_INTERVAL_SECONDS
                if response.status_code == 429:
                    self._rate_limit_until = account_service.pause_image_generation(self.access_token, retry_after_seconds(response.headers.get("Retry-After")))
                    _debug_firefly_event("job_result" if method == "get" else "rate_limited", url, kwargs.get("json", {}), response, self._debug_context())
                    if self.progress_callback:
                        self.progress_callback("rate_limited")
                    if not pace_submit:
                        continue
                return response

    def _use_sherlock(self, rejected_token: str = "") -> None:
        try:
            value = sherlock_service.get(rejected_token=rejected_token)
        except RuntimeError as exc:
            raise FireflyArpSessionError(str(exc)) from exc
        self.arp_session_id = value["token"]
        self.browser_context = value["browser_context"]
        self.account.update(self.browser_context)
        self._common_headers = _firefly_common_headers(self.access_token, self.client_id, self.account)
        if self._shared_session is not None:
            # Keep older sessions alive for jobs already accepted by Adobe.
            self._shared_session_key, self._shared_session = _shared_firefly_session(self.access_token, self.arp_session_id, self.account)
            self.session = self._shared_session.session
            with self._shared_session.lock:
                self.session.headers.update(self._common_headers)
        else:
            self.session.headers.update(self._common_headers)

    def _headers(self, prompt: str = "", content_type: str = "", submit: bool = False) -> dict[str, str]:
        headers: dict[str, str] = {}
        if submit:
            nonce = _firefly_x_nonce(self.user_id, prompt)
            if nonce:
                headers["x-nonce"] = nonce
            if self.arp_session_id:
                headers["x-arp-session-id"] = self.arp_session_id
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _debug_context(self, prompt: str = "") -> dict[str, Any]:
        token = str(getattr(self, "access_token", "") or "")
        arp = str(getattr(self, "arp_session_id", "") or "")
        session_key = str(getattr(self, "_shared_session_key", "") or "")
        nonce = _firefly_x_nonce(str(getattr(self, "user_id", "") or ""), prompt)
        return {
            "token_fingerprint": hashlib.sha256(token.encode("utf-8")).hexdigest()[:12] if token else "",
            "arp_fingerprint": hashlib.sha256(arp.encode("utf-8")).hexdigest()[:12] if arp else "",
            "nonce_fingerprint": nonce[:12],
            "shared_session": bool(session_key),
            "session_fingerprint": session_key[:12],
            "proxy_fingerprint": hashlib.sha256(firefly_proxy(self.account).encode()).hexdigest()[:12],
        }

    def _new_isolated_session(self, *, common_headers: bool = True) -> requests.Session:
        session = _new_firefly_session(self.account)
        if common_headers:
            session.headers.update(self._common_headers)
        else:
            session.headers.update(_firefly_browser_headers(self.account))
        return session

    def probe_access_token(self, prompt: str = "") -> str:
        """Return valid/invalid/unknown without mutating the browser session."""
        session = self._new_isolated_session(common_headers=False)
        try:
            response = session.get(
                FIREFLY_PROFILE_URL,
                headers={
                    "Authorization": f"Bearer {self.access_token}",
                    "Accept": "application/json",
                },
                timeout=30,
            )
            context = self._debug_context(prompt)
            context["probe_outcome"] = (
                "valid" if 200 <= response.status_code < 300
                else "invalid" if response.status_code == 401
                else "unknown"
            )
            _debug_firefly_event("job_result_auth_probe", FIREFLY_PROFILE_URL, {}, response, context)
            if 200 <= response.status_code < 300:
                return "valid"
            if response.status_code == 401:
                return "invalid"
            return "unknown"
        except Exception as exc:
            context = self._debug_context(prompt)
            context["error_type"] = type(exc).__name__
            _debug_firefly_note("job_result_auth_probe_error", FIREFLY_PROFILE_URL, context)
            return "unknown"
        finally:
            session.close()

    def _retry_job_result_after_401(
        self,
        result_url: str,
        prompt: str,
        first_response: requests.Response,
    ) -> requests.Response:
        retry_session = self._new_isolated_session()
        try:
            try:
                response = retry_session.get(result_url, timeout=90)
            except Exception as exc:
                context = self._debug_context(prompt)
                context["first_status"] = first_response.status_code
                context["error_type"] = type(exc).__name__
                _debug_firefly_note("job_result_retry_error", result_url, context)
                raise RuntimeError(
                    "Firefly job result returned HTTP 401 and the fresh-connection retry failed; "
                    "the shared credentials were kept active"
                ) from exc
            context = self._debug_context(prompt)
            context["first_status"] = first_response.status_code
            _debug_firefly_event("job_result_retry", result_url, {}, response, context)
        finally:
            retry_session.close()

        if response.status_code != 401:
            return response

        token_state = self.probe_access_token(prompt)
        if token_state == "invalid":
            payload = _response_json(response)
            raise FireflyAccessTokenError(
                _error_message(payload) or "Firefly OAuth token was rejected by both the job and profile endpoints"
            )
        if token_state == "valid":
            raise RuntimeError(
                "Firefly rejected this job result with HTTP 401 while the access token remains valid; "
                "only this job was failed"
            )
        raise RuntimeError(
            "Firefly job result returned HTTP 401 but token validity could not be confirmed; "
            "the shared credentials were kept active"
        )

    @staticmethod
    def _raise_for_response(response: requests.Response, context: str) -> None:
        payload = _response_json(response)
        if _is_policy_error(payload, response.status_code):
            raise ImageContentPolicyError(_error_message(payload) or "Image generation was rejected by Firefly.")
        if response.status_code == 401:
            raise FireflyAccessTokenError(_error_message(payload) or "Firefly OAuth token is not valid")
        ensure_ok(response, context)

    def _post_json(self, url: str, body: dict[str, Any], prompt: str, max_attempts: int = 3) -> requests.Response:
        from services.account_service import account_service

        attempt = 0
        while attempt < max_attempts:
            account_service.wait_image_cooldown(self.access_token)
            self._use_sherlock()
            response = self._request(
                "post",
                url,
                pace_submit=True,
                json=body,
                headers=self._headers(prompt, "application/json", submit=True),
                timeout=90,
            )
            _debug_firefly_event("generate_async", url, body, response, self._debug_context(prompt))
            if response.status_code == 429:
                continue
            if response.status_code == 408 and _response_json(response).get("error_code") == "timeout_error":
                sherlock_service.reject(self.arp_session_id)
                _debug_firefly_note("sherlock_remint", url, {**self._debug_context(prompt), "attempt": attempt + 1})
                if attempt == max_attempts - 1:
                    raise FireflyArpSessionError(f"Firefly 提交连续 {max_attempts} 次返回 408，Sherlock 会话重试已用尽")
                self._use_sherlock(rejected_token=self.arp_session_id)
                attempt += 1
                continue
            self._raise_for_response(response, f"firefly_generate_async {url}")
            return response
        raise RuntimeError("Firefly generation failed")

    def _upload_references(self, images: list[str], prompt: str) -> list[dict[str, str]]:
        refs: list[dict[str, str]] = []
        url = f"{FIREFLY_GPT_BASE_URL}/v2/storage/image"
        for index, encoded in enumerate(images, start=1):
            data = base64.b64decode(encoded)
            mime_type = _image_mime_type(data)
            request_info = {"filename": f"reference-{index}.png", "mime_type": mime_type, "bytes": len(data)}
            response = self._request("post", url, data=data, headers=self._headers(content_type=mime_type), timeout=120)
            _debug_firefly_event("reference_upload", url, request_info, response, self._debug_context(prompt))
            self._raise_for_response(response, "firefly_reference_upload")
            uploaded = _response_json(response).get("images") or []
            image_id = uploaded[0].get("id") if uploaded and isinstance(uploaded[0], dict) else ""
            if not image_id:
                raise RuntimeError("Firefly did not return a reference image id")
            refs.append({"id": str(image_id), "usage": "subject"})
        return refs

    @staticmethod
    def _gpt_body(prompt: str, references: list[dict[str, str]], size: tuple[int, int] | None, quality: str) -> dict[str, Any]:
        detail = _GPT_IMAGE_DETAIL_LEVELS.get(str(quality or "").strip().lower(), 3)
        width, height = _gpt_image_size(size or (1024, 1024))
        resolution = _gpt_image_resolution((width, height))
        body: dict[str, Any] = {
            "n": 1,
            "seeds": [random.randint(1, 2**31 - 1)],
            "output": {"storeInputs": True},
            "prompt": prompt,
            "referenceBlobs": references,
            "modelId": "gpt-image",
            "modelVersion": "2",
            "modelSpecificPayload": {},
            "generationMetadata": {"module": "text2image", "submodule": "ff-image-generate"},
            "generationSettings": {"detailLevel": detail},
        }
        if resolution != "1K":
            body["outputResolution"] = resolution
        body["size"] = {"width": width, "height": height}
        return body

    @staticmethod
    def _gpt_image_version_body(
        model: str,
        prompt: str,
        references: list[dict[str, str]],
        size: tuple[int, int] | None,
        quality: str = "auto",
    ) -> dict[str, Any]:
        model_version = _GPT_IMAGE_MODEL_VERSIONS.get(model)
        if not model_version:
            raise ValueError("unsupported Firefly GPT Image model")
        quality_name = str(quality or "auto").strip().lower()
        requested_detail = 5 if quality_name == "auto" else _GPT_IMAGE_DETAIL_LEVELS.get(quality_name, 5)
        detail = min(requested_detail, 5 if model in FIREFLY_GPT_IMAGE_26_MODELS else _GPT_IMAGE_25_MAX_DETAIL_LEVEL)
        body: dict[str, Any] = {
            "n": 1,
            "seeds": [random.randint(1, 2**31 - 1)],
            "output": {"storeInputs": True},
            "prompt": prompt,
            "referenceBlobs": references,
            "modelId": "gpt-image",
            "modelVersion": model_version,
            "modelSpecificPayload": {},
            "caiClaimVersion": 2,
            "generationMetadata": {"module": "text2image", "submodule": "ff-image-generate"},
            "generationSettings": {"detailLevel": detail},
        }
        if size is not None:
            width, height = _gpt_image_size(size)
            resolution = _gpt_image_resolution(size)
            body["size"] = {"width": width, "height": height}
            if resolution != "1K":
                body["outputResolution"] = resolution
        return body

    @staticmethod
    def _image4_body(prompt: str, size: tuple[int, int] | None) -> dict[str, Any]:
        width, height = size or (1024, 1024)
        return {
            "seeds": [random.randint(1, 2**31 - 1)],
            "size": {"width": width, "height": height},
            "prompt": prompt,
            "detailLevel": "standard",
            "modelVersion": "image4_standard",
            "output": {"storeInputs": True},
            "negativePrompt": "",
            "contentClass": "photo",
            "visualIntensity": 6,
            "styles": {"presets": []},
            "locale": "zh-CN",
            "generationMetadata": {"module": "text2image", "submodule": "generate"},
        }

    @staticmethod
    def _third_party_body(model: str, prompt: str, references: list[dict[str, str]], size: tuple[int, int]) -> dict[str, Any]:
        match = re.fullmatch(r"firefly-(gpt-image|nano-banana|nano-banana-pro|nano-banana2)-(1k|2k|4k)-(\d+x\d+)", model)
        if not match:
            raise ValueError("unsupported Firefly image model")
        family, resolution, ratio = match.groups()
        if family == "gpt-image":
            width, height = _gpt_image_size(_GPT_IMAGE_SIZES[resolution.upper()][ratio])
            return {
                "modelId": "gpt-image", "modelVersion": "2", "n": 1, "prompt": prompt,
                "seeds": [random.randint(1, 2**31 - 1)], "output": {"storeInputs": True},
                "referenceBlobs": references, "size": {"width": width, "height": height}, "outputResolution": resolution.upper(),
                "generationMetadata": {"module": "image2image" if references else "text2image", "submodule": "ff-image-generate"},
                "generationSettings": {"detailLevel": 3}, "modelSpecificPayload": {},
            }
        version = {"nano-banana": "nano-banana-2", "nano-banana-pro": "nano-banana-2", "nano-banana2": "nano-banana-3"}[family]
        return {
            "modelId": "gemini-flash", "modelVersion": version, "n": 1, "prompt": prompt,
            "seeds": [random.randint(1, 2**31 - 1)], "output": {"storeInputs": True},
            "referenceBlobs": [{**reference, "usage": "general"} for reference in references],
            "size": {"width": size[0], "height": size[1]},
            "generationMetadata": {"module": "image2image" if references else "text2image", "submodule": "ff-image-generate"},
            "modelSpecificPayload": {"aspectRatio": ratio.replace("x", ":"), "parameters": {"addWatermark": False}},
        }

    def _poll_result(self, result_url: str, prompt: str) -> list[bytes]:
        deadline = time.monotonic() + config.image_poll_timeout_secs
        initial_wait = config.image_poll_initial_wait_secs
        if initial_wait:
            time.sleep(initial_wait)
        while time.monotonic() < deadline:
            waited = self._rate_limit_wait_seconds
            response = self._request("get", result_url, timeout=90)
            deadline += self._rate_limit_wait_seconds - waited
            _debug_firefly_event("job_result", result_url, {}, response, self._debug_context(prompt))
            if response.status_code == 401:
                response = self._retry_job_result_after_401(result_url, prompt, response)
            try:
                self._raise_for_response(response, "firefly_job_result")
            except ImageContentPolicyError as exc:
                exc.definitive = True
                raise
            result = _response_json(response)
            urls = _extract_image_urls(result)
            if urls:
                if self.progress_callback:
                    self.progress_callback("receiving_image")
                return self._download_images(urls)
            if result.get("error") or str(result.get("status") or "").upper() in {"FAILED", "CANCELLED", "ERROR"}:
                raise FireflyJobFailed(_error_message(result) or "Firefly image generation failed")
            time.sleep(config.image_poll_interval_secs)
        raise ImagePollTimeoutError("Firefly image generation timed out")

    def _download_images(self, urls: list[str]) -> list[bytes]:
        session = _new_firefly_session(self.account)
        try:
            session.headers.update(_firefly_browser_headers(self.account))
            images: list[bytes] = []
            for url in urls:
                response = session.get(
                    url,
                    headers={"Accept": "image/avif,image/webp,image/*,*/*;q=0.8"},
                    timeout=120,
                )
                self._raise_for_response(response, "firefly_image_download")
                if response.content and response.content not in images:
                    images.append(response.content)
            return images
        finally:
            session.close()

    def generate_video(self, prompt: str, model: str, duration: int = 5, aspect_ratio: str = "16:9", images: list[str] | None = None, resolution: str = "720p", generate_audio: bool = True) -> tuple[bytes, str]:
        width, height, resolution = validate_video_parameters(model, duration, aspect_ratio, resolution)
        seedance = model.startswith("firefly-seedance2")
        kling = model.startswith("firefly-kling")
        ray314 = model == "firefly-ray314"
        references = self._upload_references(images or [], str(prompt or ""))
        payload = {
            "n": 1, "seeds": [random.randint(1, 2**31 - 1)],
            "output": {"storeInputs": True}, "prompt": str(prompt or "").strip(),
            "size": {"width": width, "height": height}, "generateAudio": bool(generate_audio),
            "referenceBlobs": references, "generationMetadata": {"module": "text2video" if seedance or kling or not references else "image2video"},
        }
        if model == "firefly-sora2":
            payload.update({"modelId": "sora", "modelVersion": "sora-2", "duration": int(duration), "fps": 24, "model": "openai:firefly:colligo:sora2-pro", "prompt": json.dumps({"id": 1, "duration_sec": int(duration), "prompt_text": payload["prompt"]}, ensure_ascii=False), "generateLoop": False, "transparentBackground": False, "seed": str(payload["seeds"][0])})
        elif model.startswith("firefly-seedance2"):
            payload.update({"modelId": "seedance", "modelVersion": _SEEDANCE_MODEL_VERSIONS[model], "duration": int(duration), "generationSettings": {"aspectRatio": aspect_ratio}})
        elif model.startswith("firefly-veo31"):
            payload.update({"modelId": "veo", "modelVersion": "3.1-fast-generate" if model.endswith("-fast") else "3.1-generate", "modelSpecificPayload": {"parameters": {"durationSeconds": int(duration), "aspectRatio": aspect_ratio, "addWaterMark": False}}})
        elif ray314:
            payload.update({"modelId": "luma", "modelVersion": "3.14-ray", "modelSpecificPayload": {"duration": f"{int(duration)}s", "resolution": resolution, "aspect_ratio": aspect_ratio, "loop": False}})
            payload.pop("generateAudio", None)
        else:
            payload.update({"modelId": "kling", "modelVersion": _KLING_MODEL_VERSIONS[model]["i2v" if references else "t2v"], "duration": int(duration), "modelSpecificPayload": {"aspect_ratio": aspect_ratio}, "generationMetadata": {"module": "text2video", "submodule": "ff-video-generate"}})
        if references:
            payload["referenceBlobs"] = [
                {**reference, "usage": "frame" if model.startswith(("firefly-kling", "firefly-seedance2")) else ("asset" if model == "firefly-veo31" else "general"), **({"order": index} if model.startswith(("firefly-kling", "firefly-seedance2")) else {}), **({"promptReference": index} if model.endswith("-fast") and not seedance else {})}
                for index, reference in enumerate(references[:9 if seedance else 2], start=1)
            ]
        if not payload["prompt"]:
            raise ValueError("prompt is required")
        if getattr(self, "task_callback", None):
            self.task_callback({"phase": "submitting"})
        response = self._post_json(f"{FIREFLY_GPT_BASE_URL}/v2/3p-videos/generate-async", payload, payload["prompt"])
        result_url = str(response.headers.get("x-override-status-link") or _extract_result_url(_response_json(response)))
        if not result_url:
            raise RuntimeError("Firefly did not return a video job result url")
        if getattr(self, "task_callback", None):
            self.task_callback({"phase": "accepted", "result_url": result_url, "prompt": payload["prompt"]})
        return self.poll_video_result(result_url, payload["prompt"])

    def poll_video_result(self, result_url: str, prompt: str) -> tuple[bytes, str]:
        deadline = time.monotonic() + max(config.image_poll_timeout_secs, 600)
        while result_url and time.monotonic() < deadline:
            waited = self._rate_limit_wait_seconds
            result = self._request("get", result_url, timeout=90)
            deadline += self._rate_limit_wait_seconds - waited
            _debug_firefly_event("video_job_result", result_url, {}, result, self._debug_context(prompt))
            self._raise_for_response(result, "firefly_video_job_result")
            result_data = _response_json(result)
            urls = _extract_video_urls(result_data)
            if urls:
                media = self._download_images(urls)[0]
                content_type = str(result.headers.get("content-type") or "video/mp4")
                return media, content_type
            if result_data.get("error") or str(result_data.get("status") or "").upper() in {"FAILED", "CANCELLED", "ERROR"}:
                raise FireflyJobFailed(_error_message(result_data) or "Firefly video generation failed")
            time.sleep(max(config.image_poll_interval_secs, 2))
        raise ImagePollTimeoutError("Firefly video generation timed out")

    def generate_image(
        self,
        prompt: str,
        images: list[str] | None = None,
        size: str | None = None,
        quality: str = "auto",
        model: str = FIREFLY_GPT_IMAGE_MODEL,
    ) -> list[bytes]:
        images = images or []
        model = str(model or FIREFLY_GPT_IMAGE_MODEL).strip().lower()
        parsed_size = _parse_size(size, model)
        effective_size = parsed_size or (1024, 1024)
        if model in {"firefly-nano-banana", "firefly-nano-banana-pro", "firefly-nano-banana2"}:
            model = _firefly_variant(model, effective_size)
        third_party = bool(re.fullmatch(r"firefly-(gpt-image|nano-banana|nano-banana-pro|nano-banana2)-(1k|2k|4k)-(\d+x\d+)", model))
        gpt_image_version = model in _GPT_IMAGE_MODEL_VERSIONS
        if model not in {FIREFLY_GPT_IMAGE_MODEL, FIREFLY_IMAGE4_MODEL} and not gpt_image_version and not third_party:
            raise ValueError("unsupported Firefly image model")
        if model == FIREFLY_IMAGE4_MODEL and images:
            raise ValueError("firefly-image-4 does not support image edits")
        prompt = str(prompt or "").strip()
        if not prompt:
            raise ValueError("prompt is required")
        if images:
            labels = "、".join(f"图片{index}" for index in range(1, len(images) + 1))
            prompt = f"参考图片编号：{labels}。请按这些编号理解提示词中的图片引用。\n\n{prompt}"
        references = self._upload_references(images, prompt)
        if model == FIREFLY_IMAGE4_MODEL:
            url = f"{FIREFLY_IMAGE4_BASE_URL}/v2/images/generate-async"
            body = self._image4_body(prompt, parsed_size)
        elif gpt_image_version:
            url = f"{FIREFLY_GPT_BASE_URL}/v2/3p-images/generate-async"
            body = self._gpt_image_version_body(
                model,
                prompt,
                references,
                parsed_size,
                quality,
            )
        elif third_party:
            url = f"{FIREFLY_GPT_BASE_URL}/v2/3p-images/generate-async"
            body = self._third_party_body(model, prompt, references, effective_size)
        else:
            url = f"{FIREFLY_GPT_BASE_URL}/v2/3p-images/generate-async"
            body = self._gpt_body(prompt, references, parsed_size, quality)
        if self.progress_callback:
            self.progress_callback("submitting_image")
        if getattr(self, "task_callback", None):
            self.task_callback({"phase": "submitting"})
        response = self._post_json(url, body, prompt)
        result = _response_json(response)
        urls = _extract_image_urls(result)
        if urls:
            return self._download_images(urls)
        result_url = str(response.headers.get("x-override-status-link") or _extract_result_url(result))
        if not result_url:
            raise RuntimeError(_error_message(result) or "Firefly did not return a job result url")
        if getattr(self, "task_callback", None):
            self.task_callback({"phase": "accepted", "result_url": result_url, "prompt": prompt})
        return self._poll_result(result_url, prompt)


if __name__ == "__main__":
    assert _parse_size("1264x1264") == (1264, 1264)
    assert _firefly_x_nonce({"user_id": "user"}, "prompt") == hashlib.sha256(b"user-prompt").hexdigest()
    assert _extract_result_url({"links": {"result": {"href": "https://example.test/jobs/result/1"}}}).endswith("/1")
    assert FireflyBackendAPI._gpt_body("prompt", [], (1024, 1024), "high")["modelId"] == "gpt-image"
    assert FireflyBackendAPI._gpt_image_version_body(FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL, "prompt", [], (1024, 1536))["modelVersion"] == "gpt-image-2.5-prism"
    assert FireflyBackendAPI._third_party_body("firefly-nano-banana2-2k-16x9", "prompt", [], (2560, 1440))["size"] == {"width": 2560, "height": 1440}
    assert _SEEDANCE_MODEL_VERSIONS["firefly-seedance2-fast"] == "seedance_2.0_fast"
    assert _SEEDANCE_SIZES["720p"]["21:9"] == (1680, 720)
    assert _KLING_MODEL_VERSIONS["firefly-kling3"] == {"t2v": "kling_v3_standard_t2v", "i2v": "kling_v3_standard_i2v"}
    print("firefly backend self-check passed")
