from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from api.image_inputs import parse_image_edit_request, read_image_sources
from api.support import public_result
from services.canvas_models import list_models, validate_model
from services.canvas_video import video_path
from services.config import config
from services.content_filter import check_request, request_text
from services.image_service import get_image_response, get_thumbnail_response
from services.image_task_service import image_task_service
from services.log_service import LoggedCall, log_service
from services import workspace_storage
from services.protocol import openai_v1_response
from services.proxy_service import proxy_settings, test_clearance, test_proxy


class ImageRequest(BaseModel):
    client_task_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    source: Literal["gpt", "codex"]
    prompt: str = Field(min_length=1)
    model: str
    n: int = Field(default=1, ge=1, le=15)
    size: str | None = None
    quality: str = "auto"


class TextRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    source: Literal["gpt", "codex"] = "gpt"
    model: str = "auto"
    input: list | str
    stream: bool = True


LOCAL_IDENTITY = {"id": "admin", "name": "本机管理", "role": "admin"}


def _cached_file_response(request: Request, path, mime_type: str):
    stat = path.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})
    return FileResponse(path, media_type=mime_type, stat_result=stat, headers={"ETag": etag})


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
        validate_model(body.source, body.model, "image")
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
        validate_model(body.source, body.model, "image")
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
            raise HTTPException(400, "内置文本入口不执行工具；请使用图片生成入口")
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
        return FileResponse(video_path(filename))

    @router.get("/storage/status")
    async def storage_status():
        return await run_in_threadpool(workspace_storage.workspace_status)

    @router.post("/storage/migrated")
    async def storage_migrated(request: Request):
        body: dict = {}
        if int(request.headers.get("content-length") or 0) > 0:
            parsed = await request.json()
            if isinstance(parsed, dict):
                body = parsed
        migrated = bool(body.get("migrated", True))
        state_migrated = bool(body.get("state_migrated", True))
        return await run_in_threadpool(workspace_storage.mark_migrated, migrated, state_migrated)

    @router.get("/storage/usage")
    async def storage_usage():
        return await run_in_threadpool(workspace_storage.workspace_usage)

    @router.post("/storage/media")
    async def storage_upload_media(storage_key: str = Form(...), overwrite: bool = Form(True), file: UploadFile = File(...)):
        content = await file.read()
        return await run_in_threadpool(workspace_storage.save_media, storage_key, content, file.content_type or "", overwrite)

    @router.post("/storage/media/delete")
    async def storage_delete_media(body: dict):
        keys = body.get("keys")
        if not isinstance(keys, list):
            raise HTTPException(400, "缺少要删除的媒体标识列表")
        return {"removed": await run_in_threadpool(workspace_storage.delete_media, [str(item) for item in keys if item])}

    @router.post("/storage/media/missing")
    async def storage_missing_media(body: dict):
        keys = body.get("keys")
        if not isinstance(keys, list):
            raise HTTPException(400, "缺少媒体标识列表")
        return {"missing": await run_in_threadpool(workspace_storage.missing_media_keys, [str(item) for item in keys if item])}

    @router.post("/storage/media/cleanup")
    async def storage_cleanup_media(body: dict):
        kind = str(body.get("kind") or "")
        keep_keys = body.get("keep_keys")
        if kind not in {"image", "media"} or not isinstance(keep_keys, list):
            raise HTTPException(400, "无效的媒体清理参数")
        return {"removed": await run_in_threadpool(workspace_storage.cleanup_media, kind, [str(item) for item in keep_keys if item])}

    @router.get("/storage/media/{storage_key}", include_in_schema=False)
    async def storage_get_media(request: Request, storage_key: str):
        path, mime_type = await run_in_threadpool(workspace_storage.get_media_path, storage_key)
        return _cached_file_response(request, path, mime_type)

    @router.get("/storage/thumbnail/{storage_key}", include_in_schema=False)
    async def storage_get_thumbnail(request: Request, storage_key: str):
        path, mime_type = await run_in_threadpool(workspace_storage.get_thumbnail_path, storage_key)
        return _cached_file_response(request, path, mime_type)

    @router.get("/storage/state/{name}")
    async def storage_get_state(name: str):
        return await run_in_threadpool(workspace_storage.get_state, name)

    @router.post("/storage/state/{name}")
    async def storage_set_state(name: str, body: dict):
        value = body.get("value")
        if not isinstance(value, str):
            raise HTTPException(400, "缺少有效的状态内容")
        return await run_in_threadpool(workspace_storage.set_state, name, value)

    @router.post("/storage/state/{name}/remove")
    async def storage_remove_state(name: str):
        return await run_in_threadpool(workspace_storage.remove_state, name)

    @router.get("/storage/kv/{store}")
    async def storage_kv_all(store: str):
        return await run_in_threadpool(workspace_storage.kv_get_all, store)

    @router.get("/storage/kv/{store}/item")
    async def storage_kv_item(store: str, key: str):
        return await run_in_threadpool(workspace_storage.kv_get_item, store, key)

    @router.post("/storage/kv/{store}/set")
    async def storage_kv_set(store: str, body: dict):
        key = body.get("key")
        if not isinstance(key, str) or not key:
            raise HTTPException(400, "缺少记录键")
        return await run_in_threadpool(workspace_storage.kv_set_item, store, key, body.get("value"))

    @router.post("/storage/kv/{store}/remove")
    async def storage_kv_remove(store: str, body: dict):
        keys = body.get("keys")
        if not isinstance(keys, list):
            raise HTTPException(400, "缺少要删除的记录键")
        return await run_in_threadpool(workspace_storage.kv_remove_items, store, [str(item) for item in keys if item])

    @router.post("/storage/kv/{store}/clear")
    async def storage_kv_clear(store: str):
        return await run_in_threadpool(workspace_storage.kv_clear, store)

    @router.post("/storage/kv/{store}/replace")
    async def storage_kv_replace(store: str, body: dict):
        items = body.get("items")
        if not isinstance(items, dict):
            raise HTTPException(400, "缺少有效的记录映射")
        return await run_in_threadpool(workspace_storage.kv_replace, store, items)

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
