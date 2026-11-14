from __future__ import annotations

import hashlib
from services.account_service import account_service
from services.openai_backend_api import CODEX_RESPONSES_MODEL, OpenAIBackendAPI
from utils.helper import CODEX_IMAGE_MODEL, FIREFLY_IMAGE_MODELS, FIREFLY_VIDEO_MODELS, split_image_model

_gpt_text_models: list[str] = []
_gpt_pool_fingerprint = ""


def account_source(account: dict) -> str:
    source = account_service._normalize_source_type(account.get("source_type"))
    return "adobe" if source == "adobe_firefly" else "codex" if source == "codex" else "gpt"


def list_models(refresh: bool = False) -> dict:
    global _gpt_text_models, _gpt_pool_fingerprint
    accounts = account_service.list_accounts()
    groups = []
    for source, name in (("gpt", "内置 GPT"), ("codex", "内置 Codex"), ("adobe", "内置 Adobe")):
        pool = [item for item in accounts if account_source(item) == source]
        healthy = [item for item in pool if item.get("status") not in {"禁用", "异常", "限流"}]
        image_accounts = [item for item in healthy if account_service._is_image_account_available(item) and (source != "adobe" or not account_service._is_firefly_rotation_needed(item))]
        image_models, video_models, text_models = [], [], []
        warning = ""
        if source == "adobe" and image_accounts:
            image_models, video_models = sorted(FIREFLY_IMAGE_MODELS), sorted(FIREFLY_VIDEO_MODELS)
        elif source == "codex" and healthy:
            text_models = [CODEX_RESPONSES_MODEL]
            plans = {account_service._normalize_account_type(item.get("type")) for item in image_accounts}
            if plans & {"Plus", "Pro", "Team"}:
                image_models = [CODEX_IMAGE_MODEL, *(f"{plan.lower()}-{CODEX_IMAGE_MODEL}" for plan in sorted(plans & {"Plus", "Pro", "Team"}))]
        elif source == "gpt" and healthy:
            fingerprint = hashlib.sha256("\0".join(sorted(str(item.get("access_token") or "") for item in healthy)).encode()).hexdigest()
            if fingerprint != _gpt_pool_fingerprint:
                _gpt_text_models = []
                _gpt_pool_fingerprint = fingerprint
            text_models = _gpt_text_models or ["auto"]
            if image_accounts:
                image_models = ["gpt-image-2"]
            if refresh:
                backend = OpenAIBackendAPI(str(healthy[0].get("access_token") or ""))
                try:
                    _gpt_text_models = [item["id"] for item in backend.list_models().get("data", []) if item.get("id")]
                    text_models = _gpt_text_models or ["auto"]
                except Exception:
                    warning = "GPT 上游模型列表暂不可读，保留 auto 和已有图片模型"
                finally:
                    backend.close()
        groups.append({"source": source, "name": name, "account_count": len(pool), "available_accounts": len(image_accounts if source == "adobe" else healthy), "image_models": image_models, "video_models": video_models, "text_models": text_models, "warning": warning})
    return {"sources": groups}


def validate_model(source: str, model: str, capability: str) -> None:
    _, image_model = split_image_model(model)
    supported = (
        source == "adobe" and capability in {"image", "video"} and model in (FIREFLY_VIDEO_MODELS if capability == "video" else FIREFLY_IMAGE_MODELS)
        or source == "codex" and (image_model == CODEX_IMAGE_MODEL if capability == "image" else capability == "text" and model == CODEX_RESPONSES_MODEL)
        or source == "gpt" and (image_model == "gpt-image-2" if capability == "image" else capability == "text" and bool(model))
    )
    if not supported:
        from fastapi import HTTPException
        raise HTTPException(400, "所选模型不属于该内置渠道，或不支持当前生成类型")
