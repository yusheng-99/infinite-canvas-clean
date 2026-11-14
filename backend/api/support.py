from __future__ import annotations

import hashlib
import hmac
import json
from pathlib import Path
from threading import Event, Thread

from fastapi import HTTPException, Request
from fastapi.routing import APIRoute
from services.config import config

HELPER_PATHS = {"/api/internal/accounts/firefly-context", "/api/internal/accounts/firefly-rotation-status", "/api/internal/accounts/firefly-rotation-candidate"}


def account_id(token: str) -> str:
    return "account_" + hashlib.sha256(("account:" + token).encode()).hexdigest()[:24]


def account_token(value: str) -> str:
    from services.account_service import account_service
    for item in account_service.list_accounts():
        token = str(item.get("access_token") or "")
        if hmac.compare_digest(account_id(token), value):
            return token
    raise HTTPException(404, "账号已更新或被删除，请刷新列表")


def account_tokens(values: list[str]) -> list[str]:
    return [account_token(value) for value in values]


PUBLIC_ACCOUNT_FIELDS = {"email", "source_type", "type", "status", "quota", "image_quota_unknown", "user_id", "account_id", "image_inflight", "image_cooldown_seconds", "last_used_at", "last_refresh_at", "last_refresh_error", "last_refresh_error_at", "last_token_refresh_at", "last_token_refresh_error", "last_token_refresh_error_at", "last_invalid_at", "invalid_count", "expires_at", "firefly_credentials_expired", "firefly_browser_verified_at", "firefly_browser_generation_status", "firefly_rotation_pending_reason", "firefly_arp_refresh_required"}


def public_account(item: dict) -> dict:
    result = {key: value for key, value in item.items() if key in PUBLIC_ACCOUNT_FIELDS}
    result["id"] = account_id(str(item.get("access_token") or ""))
    result["last_refresh_error"] = item.get("last_refresh_error") or item.get("last_token_refresh_error")
    for key in ("refresh_token", "password", "firefly_cookie", "x_arp_session_id"):
        result["has_" + key] = bool(item.get(key))
    return result


def public_result(value):
    from utils.log import logger
    from services.account_service import account_service
    secrets = set()
    for account in account_service.list_accounts():
        for key, item in account.items():
            if key.lower().endswith("_token") or key.lower() in {"token", "cookie", "firefly_cookie", "password", "x_arp_session_id", "x_arp_sessions", "arp_pool"}:
                if isinstance(item, str) and len(item) >= 6:
                    secrets.add(item)
                elif isinstance(item, list):
                    secrets.update(entry for entry in item if isinstance(entry, str) and len(entry) >= 6)

    def clean(item):
        if isinstance(item, dict):
            if item.get("access_token") and ("source_type" in item or "quota" in item):
                item = public_account(item)
            return {key: clean(value) for key, value in item.items() if key not in {"access_token", "refresh_token", "id_token", "password", "firefly_cookie", "cookie", "x_arp_session_id", "x_arp_sessions", "authorization"}}
        if isinstance(item, list):
            return [clean(value) for value in item]
        if isinstance(item, str):
            for secret in secrets:
                if secret:
                    item = item.replace(secret, "<redacted>")
        return logger._sanitize(item)

    return clean(value)


class AccountRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def sanitized(request: Request):
            response = await handler(request)
            if response.headers.get("content-type", "").startswith("application/json"):
                response.body = json.dumps(public_result(json.loads(response.body)), ensure_ascii=False).encode()
                response.headers["content-length"] = str(len(response.body))
                response.headers["cache-control"] = "no-store"
            return response

        return sanitized


def resolve_image_base_url(request: Request) -> str:
    # Root-relative URLs survive localhost/127.0.0.1 and deployment origin changes.
    return "/api/internal"


def start_limited_account_watcher(stop_event: Event) -> Thread:
    from services.account_service import account_service
    from utils.log import logger

    def worker():
        # Wait before the first check; startup and mock health checks never log in upstream.
        while not stop_event.wait(max(1, config.refresh_account_interval_minute) * 60):
            try:
                tokens = list(dict.fromkeys([*account_service.list_limited_tokens(), *account_service.list_normal_tokens(), *account_service.list_expiring_access_tokens()]))
                if tokens:
                    account_service.refresh_accounts(tokens)
                keepalive = account_service.list_refresh_token_keepalive_tokens()
                if keepalive:
                    account_service.keepalive_refresh_tokens(keepalive)
            except Exception as exc:
                logger.warning({"event": "account_watcher_failed", "error": str(exc)})

    thread = Thread(target=worker, name="account-watcher", daemon=True)
    thread.start()
    return thread


def resolve_web_asset(requested_path: str) -> Path | None:
    root = Path(__file__).resolve().parents[2] / "web/dist"
    path = (root / (requested_path.strip("/") or "index.html")).resolve()
    if path.is_relative_to(root.resolve()) and path.is_file():
        return path
    return None
