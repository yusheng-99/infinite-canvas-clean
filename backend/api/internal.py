from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from api.image_inputs import ImageInput, parse_image_edit_request, read_image_sources
from api.support import public_result
from services.canvas_models import image_parameters, list_models, validate_model
from services.canvas_video import video_path
from services.config import BASE_DIR, MAX_WEB_CONCURRENCY, config
from services.content_filter import check_request
from services.firefly_browser import UNAVAILABLE, firefly_browser
from services.firefly_web import firefly_web
from services.image_service import get_image_response, get_thumbnail_response
from services.image_task_service import image_task_service
from services.log_service import log_service
from services import pose_library, workspace_db, workspace_storage
from services.proxy_service import test_proxy


class BrowserControl(BaseModel, extra="forbid"):
    action: Literal["show", "hide", "reload"]


def _local_desktop(request: Request) -> bool:
    local = {"localhost", "127.0.0.1", "::1"}
    return request.url.hostname in local and request.client is not None and request.client.host in local


class ImageRequest(BaseModel):
    client_task_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    source: Literal["adobe"]
    prompt: str = Field(min_length=1)
    model: str
    n: int = Field(default=1, ge=1, le=15)
    size: str | None = Field(default=None, pattern=r"^(auto|[1-9]\d{1,3}[xX][1-9]\d{1,3})$")
    resolution: Literal["1K", "2K", "4K"] | None = None
    quality: str = "auto"


LOCAL_IDENTITY = {"id": "admin", "name": "本机管理", "role": "admin"}


def _submit_images(body: ImageRequest, images: list[ImageInput]) -> dict:
    parameters = image_parameters(body.model, body.size, body.resolution, body.quality)
    check_request(body.prompt)
    payload = {
        "prompt": body.prompt, "model": body.model, "size": body.size, "resolution": body.resolution,
        "quality": body.quality, "images": images, "parameters": parameters,
    }
    return {"items": [
        image_task_service.submit_image(LOCAL_IDENTITY, f"{body.client_task_id}-{index}", payload)
        for index in range(body.n)
    ]}


def _cached_file_response(request: Request, path, mime_type: str):
    stat = path.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})
    return FileResponse(path, media_type=mime_type, stat_result=stat, headers={"ETag": etag})


def create_router() -> APIRouter:
    router = APIRouter()

    @router.get("/firefly/bridge.user.js")
    def bridge_script(request: Request):
        if request.url.hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise HTTPException(403, "请从本机画布安装脚本")
        source = (BASE_DIR / "scripts/firefly-web.user.js").read_text(encoding="utf-8")
        return Response(source.replace("__LOCAL_BRIDGE_KEY__", firefly_web.install_key()),
                        media_type="application/javascript", headers={"Cross-Origin-Resource-Policy": "same-origin"})

    @router.get("/firefly/web/status")
    def web_status(request: Request):
        browser = firefly_browser.status()
        browser["supported"] = browser["supported"] and _local_desktop(request)
        status = firefly_web.status()
        if browser["login_required"]:
            status["ready"] = False
        return {**status, "enabled": config.firefly_web, "browser": browser}

    @router.post("/firefly/browser")
    def control_browser(request: Request, body: BrowserControl):
        if not _local_desktop(request):
            raise HTTPException(403, "请在本机画布操作内置浏览器")
        firefly_browser.control(body.action)
        return web_status(request)

    @router.post("/firefly/web/worker")
    async def web_worker(request: Request,
                         action: Literal["poll", "start", "accepted", "defer", "heartbeat", "result", "error"],
                         client: str = Query(min_length=1), job: str = "", ready: bool = False,
                         receipt: str = Query(default="", max_length=64), definitive: bool = False,
                         retryable: bool = False, error_status: int = Query(default=0, ge=0, le=599),
                         retry_after: int = Query(default=0, ge=0, le=31536000)):
        if action == "poll":
            return await run_in_threadpool(firefly_web.poll, client, ready)
        data = await request.body()
        return await run_in_threadpool(firefly_web.report, client, job, action, data, receipt=receipt,
                                       definitive=definitive, retryable=retryable, error_status=error_status,
                                       retry_after=retry_after)

    @router.get("/poses")
    def poses():
        groups, _ = pose_library.pose_index()
        return {"items": groups}

    @router.get("/poses/{pose_id}/{variant}")
    def pose_image(request: Request, pose_id: str, variant: str):
        path, mime = pose_library.pose_file(pose_id, variant)
        return _cached_file_response(request, path, mime)

    @router.get("/models")
    async def models():
        return list_models()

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
    def images(body: ImageRequest):
        validate_model(body.model)
        return _submit_images(body, [])

    @router.post("/images/edits")
    async def edits(request: Request):
        payload, images, masks = await parse_image_edit_request(request)
        body = ImageRequest.model_validate(payload)
        validate_model(body.model, editing=True)
        if not 1 <= len(images) <= 10:
            raise HTTPException(400, "参考图需要 1～10 张")
        if masks:
            raise HTTPException(400, "Firefly 不支持蒙版编辑，请使用外部图片渠道")
        return await run_in_threadpool(_submit_images, body, await read_image_sources(images))

    @router.post("/tasks/{task_id}/resume")
    async def resume(task_id: str):
        identity = LOCAL_IDENTITY
        return await run_in_threadpool(image_task_service.resume_poll, identity, task_id)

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

    @router.get("/storage/canvases")
    async def canvas_list():
        return await run_in_threadpool(workspace_db.list_canvases)

    @router.get("/storage/canvases/{key}")
    async def canvas_item(key: str):
        return await run_in_threadpool(workspace_db.get_canvas, key)

    @router.post("/storage/canvases")
    async def canvas_changes(body: dict):
        return await run_in_threadpool(workspace_db.write_canvases, body.get("changes"))

    @router.get("/storage/history/{store}")
    async def history_page(store: str, page: int = Query(1, ge=1), size: int = Query(30, ge=1, le=100),
                           q: str = "", pending: bool = False, ids_only: bool = False):
        return await run_in_threadpool(workspace_db.history_page, store, page, size, q, pending, ids_only)

    @router.get("/storage/tasks")
    def workspace_tasks(page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=50),
                        status: Literal["", "running", "success", "failed"] = "", q: str = Query("", max_length=120)):
        result = workspace_db.task_page(page, size, status, q)
        ids = {key for row in result["items"] for key in row["imageIds"]}
        states = {}
        if ids:
            states = {task["id"]: task for task in image_task_service.list_tasks(LOCAL_IDENTITY, list(ids))["items"]}
        for row in result["items"]:
            saved = row.pop("imageIds")
            tasks = [states[key] for key in saved if key in states]
            if not tasks:
                continue
            error = next((task.get("error") for task in tasks if task.get("error")), "")
            if error:
                row["error"] = str(error)[:300]
            if len(tasks) == len(saved) and all(task["status"] == "success" for task in tasks):
                row["ready"] = True
            elif any(task["status"] == "queued" for task in tasks):
                row["queued"] = True
        return public_result(result)

    @router.get("/storage/generated")
    async def generated_images(limit: int | None = Query(None, ge=1, le=100)):
        return await run_in_threadpool(workspace_db.generated_images, limit)

    @router.get("/storage/state/{name}")
    async def storage_get_state(name: str, with_revision: bool = False):
        return await run_in_threadpool(workspace_storage.get_state, name, with_revision)

    @router.post("/storage/state/{name}")
    async def storage_set_state(name: str, body: dict):
        value = body.get("value")
        if not isinstance(value, str):
            raise HTTPException(400, "缺少有效的状态内容")
        return await run_in_threadpool(workspace_storage.set_state, name, value, body.get("expected_revision"))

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
        return await run_in_threadpool(workspace_storage.kv_set_item, store, key, body.get("value"), body.get("expected_revision"))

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
        return await run_in_threadpool(workspace_storage.kv_replace, store, items, body.get("expected_revision"))

    @router.get("/logs")
    async def logs(type: str = ""):
        return public_result({"items": await run_in_threadpool(log_service.list, type=type, limit=100)})

    @router.get("/settings")
    async def settings():
        return {
            "firefly_web": config.firefly_web, "firefly_browser": config.firefly_browser,
            "firefly_web_concurrency": config.firefly_web_concurrency,
            "proxy": config.get_proxy_settings(), "proxy_runtime": config.get_public_proxy_runtime_settings(),
            "image_retention_days": config.image_retention_days, "image_account_concurrency": config.image_account_concurrency,
        }

    @router.post("/settings")
    async def update_settings(request: Request, body: dict):
        allowed = {"firefly_web", "firefly_browser", "firefly_web_concurrency", "proxy", "proxy_runtime", "image_retention_days", "image_account_concurrency"}
        if body.keys() - allowed:
            raise HTTPException(400, "包含不支持的设置")
        if any(not isinstance(body[key], bool) for key in {"firefly_web", "firefly_browser"} & body.keys()):
            raise HTTPException(400, "网页生成开关无效")
        if "firefly_web_concurrency" in body:
            limit = body["firefly_web_concurrency"]
            if type(limit) is not int or not 1 <= limit <= MAX_WEB_CONCURRENCY:
                raise HTTPException(400, f"网页并发上限需为 1～{MAX_WEB_CONCURRENCY} 的整数")
        for key in ("image_retention_days", "image_account_concurrency"):
            if key in body and (not isinstance(body[key], int) or not 1 <= body[key] <= 365):
                raise HTTPException(400, "保留天数和并发数需为 1～365 的整数")
        def save():
            # 与领单同步：调高时立即唤醒等待者，调低时不撤回已领取的任务。
            with firefly_web.condition:
                web = body.get("firefly_web", config.firefly_web)
                browser = body.get("firefly_browser", web and config.firefly_browser)
                changed = (web, browser) != (config.firefly_web, config.firefly_browser)
                if browser and not web:
                    raise HTTPException(400, "内置浏览器需要开启网页生成")
                if changed and (browser or config.firefly_browser):
                    if not _local_desktop(request):
                        raise HTTPException(403, "请在本机画布切换内置浏览器")
                    if browser and not firefly_browser.supported:
                        raise HTTPException(400, UNAVAILABLE)
                if changed and firefly_web.status()["busy"]:
                    raise HTTPException(409, "请等网页任务结束后再切换生成方式")
                if changed:
                    body["firefly_browser"] = browser
                config.update(body)
                if changed:
                    firefly_web.change_page()
                else:
                    firefly_web.condition.notify_all()
            if changed:
                firefly_browser.sync()

        await run_in_threadpool(save)
        return {"saved": True}

    @router.post("/proxy/test")
    async def proxy_test(body: dict):
        return public_result(await run_in_threadpool(test_proxy, str(body.get("url") or "")))

    return router
