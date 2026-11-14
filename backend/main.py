from __future__ import annotations

import json
import os
from pathlib import Path
import re
from contextlib import asynccontextmanager
from threading import Event
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from api import accounts, internal
from api.support import HELPER_PATHS, public_result, resolve_web_asset, start_limited_account_watcher
from services.config import CONFIG_FILE, DATA_DIR, config
from services.image_service import start_image_cleanup_scheduler
from services.image_task_service import image_task_service
from services.firefly_sherlock import sherlock_service, start_sherlock_refresh

PREFIX = "/api/internal"
SCRIPT_DIR = Path(__file__).resolve().parent / "scripts"
ADOBE_ORIGINS = ["https://firefly.adobe.com", "https://auth.services.adobe.com", "https://account.adobe.com"]
HELPER_ORIGIN = r"^(?:chrome-extension://[a-p]{32}|moz-extension://[0-9a-fA-F-]{36})$"


def create_app(*, background: bool = True) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app):
        stop = Event()
        threads = []
        if background:
            threads = [start_limited_account_watcher(stop), start_image_cleanup_scheduler(stop), start_sherlock_refresh(stop)]
            image_task_service.start()
        try:
            yield
        finally:
            stop.set()
            sherlock_service.close()
            if background:
                image_task_service.stop()
            for thread in threads:
                thread.join(timeout=1)
            from services.firefly_backend_api import close_firefly_sessions
            close_firefly_sessions()

    app = FastAPI(title="无限画布内部服务", version=config.app_version, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    allowed_hosts = ["localhost", "127.0.0.1", "[::1]", *[value.strip() for value in os.getenv("CANVAS_ALLOWED_HOSTS", "").split(",") if value.strip()]]
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)
    app.add_middleware(CORSMiddleware, allow_origins=ADOBE_ORIGINS, allow_origin_regex=HELPER_ORIGIN, allow_methods=["GET", "POST", "OPTIONS"], allow_headers=["authorization", "content-type"], allow_credentials=False)

    @app.middleware("http")
    async def internal_access(request: Request, call_next):
        if not request.url.path.startswith(PREFIX):
            return await call_next(request)
        if not str(request.headers.get("content-length") or "0").isdigit():
            return JSONResponse({"error": {"message": "无效的请求长度"}}, 400)
        if int(request.headers.get("content-length") or "0") > 200 * 1024 * 1024:
            return JSONResponse({"error": {"message": "请求文件总大小超过 200MB"}}, 413)
        received = 0
        receive = request.receive
        async def limited_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > 200 * 1024 * 1024:
                raise HTTPException(413, "请求文件总大小超过 200MB")
            return message
        request._receive = limited_receive
        origin = request.headers.get("origin")
        same_origin = not origin or (urlsplit(origin).scheme, urlsplit(origin).netloc) == (request.url.scheme, request.headers.get("host"))
        helper_origin = origin in ADOBE_ORIGINS or bool(origin and re.fullmatch(HELPER_ORIGIN, origin))
        helper_request = helper_origin and request.url.path in HELPER_PATHS | {PREFIX + "/firefly/token-helper.user.js"}
        cross_site = request.headers.get("sec-fetch-site", "").lower() in {"cross-site", "same-site"}
        if (not same_origin or cross_site) and not helper_request:
            return JSONResponse({"error": {"message": "不接受此来源的内部接口请求"}}, 403)
        try:
            response = await call_next(request)
        except Exception as exc:
            from utils.log import logger
            logger.error({"event": "internal_request_failed", "path": request.url.path, "error": str(exc)})
            return JSONResponse({"error": {"message": "内置后端处理失败，请查看运行日志"}}, 500)
        response.headers["cache-control"] = "no-store"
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
        return {"status": "ok", "version": config.app_version, "data_dir": str(DATA_DIR), "config_file": str(CONFIG_FILE), "storage": config.get_storage_backend().get_backend_info(), "firefly_sherlock": sherlock_service.status()}

    @app.post(PREFIX + "/firefly/sherlock/refresh")
    async def refresh_sherlock():
        await run_in_threadpool(sherlock_service.get, refresh=True)
        return sherlock_service.status()

    @app.get(PREFIX + "/firefly/token-helper.user.js")
    async def helper_script(request: Request):
        origin = os.getenv("CANVAS_PUBLIC_ORIGIN") or str(request.base_url).rstrip("/")
        parsed = urlsplit(origin)
        if parsed.scheme not in {"http", "https"} or parsed.path or parsed.query or parsed.fragment:
            raise HTTPException(400, "统一访问地址配置错误")
        script = (SCRIPT_DIR / "firefly-token-helper.user.js").read_text(encoding="utf-8").replace("__CANVAS_ORIGIN__", origin)
        script = script.replace("// @connect      localhost", "// @connect      localhost\n// @connect      " + str(parsed.hostname))
        return Response(script, media_type="application/javascript")

    @app.get(PREFIX + "/firefly/cookie-exporter.zip")
    async def cookie_exporter():
        import io
        import zipfile
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as output:
            for path in (SCRIPT_DIR / "firefly-cookie-exporter").iterdir():
                if path.is_file():
                    output.write(path, path.name)
        return Response(archive.getvalue(), media_type="application/zip", headers={"content-disposition": 'attachment; filename="firefly-cookie-exporter.zip"'})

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
