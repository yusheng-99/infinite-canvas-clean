from __future__ import annotations

import base64
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

from api.image_inputs import parse_image_edit_request, read_image_sources
from api.support import public_result
from services.canvas_models import list_models, validate_model
from services.canvas_video import video_path
from services.config import config
from services.content_filter import check_request, request_text
from services.firefly_backend_api import FireflyImageSizeError, _parse_size as parse_firefly_image_size, validate_video_parameters
from services.image_service import get_image_response, get_thumbnail_response
from services.image_task_service import image_task_service
from services.log_service import LoggedCall, log_service
from services.protocol import openai_v1_response
from services.proxy_service import proxy_settings, test_clearance, test_proxy
from utils.helper import is_firefly_image_model, is_supported_image_model


class ImageRequest(BaseModel):
    client_task_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    source: Literal["gpt", "codex", "adobe"]
    prompt: str = Field(min_length=1)
    model: str
    n: int = Field(default=1, ge=1, le=15)
    size: str | None = None
    quality: str = "auto"


class VideoRequest(BaseModel):
    client_task_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    source: Literal["adobe"] = "adobe"
    prompt: str = Field(min_length=1)
    model: str
    seconds: int = Field(ge=3, le=15)
    aspect_ratio: str = "16:9"
    resolution: str = "720p"
    generate_audio: bool = True
    images: list[str] = Field(default_factory=list, max_length=2)


class TextRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    source: Literal["gpt", "codex"] = "gpt"
    model: str = "auto"
    input: list | str
    stream: bool = True


def validate_image(body: ImageRequest, mode: str) -> None:
    validate_model(body.source, body.model, "image")
    if not is_supported_image_model(body.model):
        raise HTTPException(400, "不支持的图片模型")
    if is_firefly_image_model(body.model):
        try:
            parse_firefly_image_size(body.size, body.model)
        except FireflyImageSizeError as exc:
            raise HTTPException(400, {"message": str(exc), "code": "invalid_image_size"}) from exc
        if mode == "edit" and body.model == "firefly-image-4":
            raise HTTPException(400, "Firefly Image 4 不支持参考图编辑")


LOCAL_IDENTITY = {"id": "admin", "name": "本机管理", "role": "admin"}


def create_router() -> APIRouter:
    router = APIRouter()

    @router.get("/models")
    async def models(refresh: bool = False):
        return await run_in_threadpool(list_models, refresh)

    @router.get("/tasks")
    async def tasks(ids: str = ""):
        identity = LOCAL_IDENTITY
        task_ids = [value for value in ids.split(",") if value]
        if len(task_ids) > 100:
            raise HTTPException(400, "一次最多查询 100 个任务")
        result = await run_in_threadpool(image_task_service.list_tasks, identity, task_ids)
        for item in result["items"]:
            if item.get("error"):
                item["error"] = public_result(item["error"])
        return result

    @router.post("/images/generations")
    async def images(body: ImageRequest):
        identity = LOCAL_IDENTITY
        validate_image(body, "generate")
        await run_in_threadpool(check_request, body.prompt)
        items = []
        for index in range(body.n):
            items.append(await run_in_threadpool(image_task_service.submit_generation, identity, client_task_id=f"{body.client_task_id}-{index}", prompt=body.prompt, model=body.model, size=body.size, quality=body.quality, base_url="/api/internal"))
        return {"items": items}

    @router.post("/images/edits")
    async def edits(request: Request):
        identity = LOCAL_IDENTITY
        payload, images, masks = await parse_image_edit_request(request)
        # Source is a channel property, never inferred from an untrusted model name.
        source = (await request.json()).get("source") if request.headers.get("content-type", "").startswith("application/json") else (await request.form()).get("source")
        body = ImageRequest.model_validate({**payload, "source": source})
        validate_image(body, "edit")
        if not 1 <= len(images) <= 10 or len(masks) > 1:
            raise HTTPException(400, "参考图需要 1～10 张，蒙版最多 1 张")
        if masks and len(images) != 1:
            raise HTTPException(400, "蒙版编辑需要恰好 1 张参考图")
        await run_in_threadpool(check_request, body.prompt)
        image_bytes = await read_image_sources(images)
        mask_bytes = await read_image_sources(masks) if masks else []
        items = []
        for index in range(body.n):
            items.append(await run_in_threadpool(image_task_service.submit_edit, identity, client_task_id=f"{body.client_task_id}-{index}", prompt=body.prompt, model=body.model, size=body.size, quality=body.quality, base_url="/api/internal", images=image_bytes, masks=mask_bytes))
        return {"items": items}

    @router.post("/videos")
    async def videos(body: VideoRequest):
        identity = LOCAL_IDENTITY
        validate_model(body.source, body.model, "video")
        validate_video_parameters(body.model, body.seconds, body.aspect_ratio, body.resolution)
        if body.images:
            images = await read_image_sources(body.images)
            if any(len(data) > 10 * 1024 * 1024 for data, _, _ in images):
                raise HTTPException(400, "视频参考图每张最多 10MB")
            encoded = [base64.b64encode(data).decode() for data, _, _ in images]
        else:
            encoded = []
        await run_in_threadpool(check_request, body.prompt)
        payload = {**body.model_dump(exclude={"client_task_id", "source"}), "images": encoded}
        return await run_in_threadpool(image_task_service.submit_video, identity, client_task_id=body.client_task_id, payload=payload)

    @router.post("/tasks/{task_id}/resume")
    async def resume(task_id: str):
        identity = LOCAL_IDENTITY
        return await run_in_threadpool(image_task_service.resume_poll, identity, task_id)

    @router.post("/text")
    async def text(body: TextRequest):
        identity = LOCAL_IDENTITY
        validate_model(body.source, body.model, "text")
        payload = body.model_dump(exclude={"source"})
        if payload.get("tools"):
            raise HTTPException(400, "内置文本入口不执行工具；请使用图片或视频生成入口")
        call = LoggedCall(identity, "/api/internal/text", body.model, "文本生成", request_text=request_text(body.input))
        await run_in_threadpool(check_request, request_text(body.input))
        if body.source == "codex":
            from services.canvas_text import codex_text
            return await call.run(codex_text, payload)
        return await call.run(openai_v1_response.handle, payload)

    @router.get("/images/{path:path}", include_in_schema=False)
    async def image_file(path: str):
        return await run_in_threadpool(get_image_response, path)

    @router.get("/image-thumbnails/{path:path}", include_in_schema=False)
    async def thumbnail(path: str):
        return await run_in_threadpool(get_thumbnail_response, path)

    @router.get("/videos/{filename}", include_in_schema=False)
    async def video_file(filename: str):
        from fastapi.responses import FileResponse
        return FileResponse(video_path(filename))

    @router.get("/logs")
    async def logs(type: str = ""):
        return public_result({"items": await run_in_threadpool(log_service.list, type=type, limit=100)})

    @router.get("/settings")
    async def settings():
        return {"proxy": config.get_proxy_settings(), "proxy_runtime": config.get_public_proxy_runtime_settings(), "image_retention_days": config.image_retention_days, "image_account_concurrency": config.image_account_concurrency, "refresh_account_interval_minute": config.refresh_account_interval_minute}

    @router.post("/settings")
    async def update_settings(body: dict):
        allowed = {"proxy", "proxy_runtime", "image_retention_days", "image_account_concurrency", "refresh_account_interval_minute"}
        if body.keys() - allowed:
            raise HTTPException(400, "包含不支持的设置")
        for key in ("image_retention_days", "image_account_concurrency", "refresh_account_interval_minute"):
            if key in body and (not isinstance(body[key], int) or not 1 <= body[key] <= 365):
                raise HTTPException(400, "间隔、保留天数和并发数需为 1～365 的整数")
        await run_in_threadpool(config.update, body)
        return {"saved": True, "restart_required": "refresh_account_interval_minute" in body}

    @router.post("/proxy/test")
    async def proxy_test(body: dict):
        return public_result(await run_in_threadpool(test_proxy, str(body.get("url") or "")))

    @router.post("/proxy/clearance/test")
    async def clearance_test():
        return public_result(await run_in_threadpool(test_clearance))

    return router
