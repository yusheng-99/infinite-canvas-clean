from __future__ import annotations

from fastapi import HTTPException

from services.account_service import account_service
from services.config import config

# 展示名和 Firefly 网页的 modelId / modelVersion 并不总是一致。
IMAGE_MODELS = {
    "firefly-gpt-image-2.6-sunburst": ("gpt-image", "gpt-image-2.6-aurora"),
    "firefly-gpt-image-2.6-flare": ("gpt-image", "gpt-image-2.6-star-swirl"),
    "firefly-gpt-image-2.5-sunburst": ("gpt-image", "gpt-image-2.5-prism"),
    "firefly-gpt-image-2.5-flare": ("gpt-image", "gpt-image-2.5-flare"),
    "firefly-gpt-image-2": ("gpt-image", "2"),
    "firefly-image-4": ("firefly-image", "image4_standard"),
    "firefly-nano-banana-pro": ("gemini-flash", "nano-banana-2"),
    "firefly-nano-banana2": ("gemini-flash", "nano-banana-3"),
}

DETAIL_LEVELS = {"auto": 3, "low": 1, "medium": 3, "high": 5, "xhigh": 7, "max": 9}
GEMINI_RATIOS = [(1, 1), (16, 9), (9, 16), (4, 3), (3, 4), (3, 2), (2, 3), (4, 5), (5, 4), (21, 9)]


def list_models() -> dict:
    accounts = account_service.list_accounts()
    available = sum(item["status"] == "正常" for item in accounts)
    return {"sources": [{
        "source": "adobe",
        "name": "Adobe Firefly",
        "account_count": len(accounts),
        "available_accounts": available,
        "image_models": list(IMAGE_MODELS) if config.firefly_web or available else [],
        "video_models": [],
        "text_models": [],
    }]}


def validate_model(model: str, *, editing: bool = False) -> None:
    if model not in IMAGE_MODELS:
        raise HTTPException(400, "请选择 Adobe Firefly 图片模型")
    if editing and model == "firefly-image-4":
        raise HTTPException(400, "Firefly Image 4 仅支持文生图，请换用支持参考图的模型")


def image_parameters(model: str, size: str | None, resolution: str | None, quality: str) -> dict:
    family, version = IMAGE_MODELS[model]
    gpt26 = version.startswith("gpt-image-2.6")
    params = {}
    if family == "gpt-image":
        detail = DETAIL_LEVELS.get(quality)
        if detail is None:
            raise HTTPException(400, "当前 Firefly 模型不支持该画质，请重新选择")
        params["generationSettings"] = {"detailLevel": detail}

    if size and size != "auto":
        width, height = map(int, size.lower().split("x"))
        short, long = sorted((width, height))
        pixels = width * height
        if family == "gpt-image":
            if short < 64 or long > 3840 or pixels > 8_294_400:
                raise HTTPException(400, "GPT Image 每边需为 64～3840 像素，总像素不能超过 8,294,400")
            if gpt26 and (short < 480 or long > 3 * short or width % 16 or height % 16 or pixels < 655_360):
                raise HTTPException(400, "GPT Image 2.6 宽高需为 16 的倍数，短边至少 480，总像素至少 655,360，长短边比不超过 3:1")
        elif short < 64 or long > 4096:
            raise HTTPException(400, "Firefly 图片宽高需为 64～4096 像素")
        params["size"] = {"width": width, "height": height}
        if not resolution:
            resolution = "1K" if long <= 1536 else "2K" if long <= 2560 else "4K"
        if family == "gemini-flash":
            # 允许预设的 16 像素取整误差，但不要把不支持的比例改成另一种比例。
            ratio = next((f"{w}:{h}" for w, h in GEMINI_RATIOS if abs(width * h / (height * w) - 1) < 0.01), None)
            if not ratio:
                raise HTTPException(400, "Nano Banana 不支持该宽高比，请选择可用预设")
            params["modelSpecificPayload"] = {"aspectRatio": ratio}

    if family == "firefly-image":
        edge = {"2K": 2048, "4K": 2880}.get(resolution, 1024)
        params.setdefault("size", {"width": edge, "height": edge})
    elif resolution in {"2K", "4K"}:
        params["outputResolution"] = resolution
    return params
