from __future__ import annotations

import os
from pathlib import Path
from contextlib import asynccontextmanager
from threading import Event
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from api import accounts, internal
from api.support import public_result, resolve_web_asset
from services.config import CONFIG_FILE, DATA_DIR, config
from services.firefly_browser import firefly_browser
from services.firefly_web import firefly_web
from services.image_service import start_image_cleanup_scheduler
from services.image_task_service import image_task_service

PREFIX = "/api/internal"


def create_app(*, background: bool = True) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app):
        stop = Event()
        threads = []
        if background:
            threads = [start_image_cleanup_scheduler(stop)]
            firefly_browser.sync()
            image_task_service.start()
        try:
            yield
        finally:
            stop.set()
            if background:
                image_task_service.stop()
                firefly_browser.stop()
            for thread in threads:
                thread.join(timeout=1)

    app = FastAPI(title="无限画布内部服务", version=config.app_version, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    allowed_hosts = ["localhost", "127.0.0.1", "[::1]", *[value.strip() for value in os.getenv("CANVAS_ALLOWED_HOSTS", "").split(",") if value.strip()]]
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)

    @app.middleware("http")
    async def internal_access(request: Request, call_next):
        if not request.url.path.startswith(PREFIX):
            return await call_next(request)
        if not str(request.headers.get("content-length") or "0").isdigit():
            return JSONResponse({"error": {"message": "无效的请求长度"}}, 400)
        max_body_bytes = 2 * 1024 * 1024 * 1024 if request.url.path == PREFIX + "/storage/media" else 200 * 1024 * 1024
        if int(request.headers.get("content-length") or "0") > max_body_bytes:
            return JSONResponse({"error": {"message": "请求文件总大小超过限制"}}, 413)
        received = 0
        receive = request.receive
        async def limited_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > max_body_bytes:
                raise HTTPException(413, "请求文件总大小超过限制")
            return message
        request._receive = limited_receive
        origin = request.headers.get("origin")
        same_origin = not origin or (urlsplit(origin).scheme, urlsplit(origin).netloc) == (request.url.scheme, request.headers.get("host"))
        cross_site = request.headers.get("sec-fetch-site", "").lower() in {"cross-site", "same-site"}
        # 只有专用的本机脚本回传入口接受跨站请求，且必须携带本实例签发的配对码。
        if request.url.path == PREFIX + "/firefly/web/worker" and request.method == "POST":
            script_origin = origin in {None, "null", "https://firefly.adobe.com"} or urlsplit(origin).scheme in {"chrome-extension", "moz-extension"}
            if request.url.hostname not in {"localhost", "127.0.0.1", "::1"} or not (same_origin or script_origin) or not firefly_web.authorized(request.headers.get("x-canvas-bridge", "")):
                return JSONResponse({"error": {"message": "Firefly 网页脚本未配对，请从本机画布重新安装"}}, 403)
        elif not same_origin or cross_site:
            return JSONResponse({"error": {"message": "不接受此来源的内部接口请求"}}, 403)
        try:
            response = await call_next(request)
        except Exception as exc:
            from utils.log import logger
            logger.error({"event": "internal_request_failed", "path": request.url.path, "error": str(exc)})
            return JSONResponse({"error": {"message": "内置后端处理失败，请查看运行日志"}}, 500)
        is_storage_file_read = request.method in {"GET", "HEAD"} and (
            request.url.path.startswith(PREFIX + "/storage/media/")
            or request.url.path.startswith(PREFIX + "/storage/thumbnail/")
            or request.url.path.startswith(PREFIX + "/poses/")
        )
        response.headers["cache-control"] = "private, no-cache" if is_storage_file_read else "no-store"
        return response

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request, exc):
        detail = public_result(exc.detail)
        return JSONResponse({"error": {"message": detail.get("message") or detail.get("error") or str(detail), "code": detail.get("code")} if isinstance(detail, dict) else {"message": str(detail)}}, exc.status_code)

    @app.exception_handler(RequestValidationError)
    @app.exception_handler(ValidationError)
    async def validation_error(request, exc):
        # Validation input may contain credentials; expose only location and reason.
        errors = [{"field": ".".join(map(str, item["loc"])), "message": item["msg"]} for item in exc.errors()]
        return JSONResponse({"error": {"message": "参数校验失败", "code": "invalid_parameters", "fields": errors}}, 422)

    @app.exception_handler(ValueError)
    async def value_error(request, exc):
        return JSONResponse({"error": {"message": str(exc)}}, 400)

    @app.get(PREFIX + "/health")
    async def health():
        return {"status": "ok", "version": config.app_version}

    @app.get(PREFIX + "/status")
    async def status():
        return {"status": "ok", "version": config.app_version, "data_dir": str(DATA_DIR), "config_file": str(CONFIG_FILE), "storage": config.get_storage_backend().get_backend_info()}

    app.include_router(accounts.create_router(), prefix=PREFIX)
    app.include_router(internal.create_router(), prefix=PREFIX)

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def web(path: str):
        if path.split("/", 1)[0] in {"api", "v1", "images", "videos", "image-thumbnails"}:
            raise HTTPException(404, "内部接口不存在")
        asset = resolve_web_asset(path)
        if asset is None and not Path(path).suffix:
            asset = resolve_web_asset("")
        if asset is None:
            raise HTTPException(404, "页面资源不存在；开发环境请使用 http://localhost:3000")
        return FileResponse(asset)

    return app


app = create_app()
