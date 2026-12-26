from __future__ import annotations

from pathlib import Path

from services.account_service import account_service
from utils.log import logger


def public_result(value):
    secrets = account_service.secrets()

    def clean(item):
        if isinstance(item, dict):
            return {key: clean(value) for key, value in item.items() if key.lower() not in {
                "access_token", "refresh_token", "id_token", "password", "firefly_cookie", "cookie",
                "x_arp_session_id", "x-arp-session-id", "x_arp_sessions", "arp_pool", "authorization",
                "result_url", "presignedurl",
            }}
        if isinstance(item, list):
            return [clean(value) for value in item]
        if isinstance(item, str):
            for secret in secrets:
                item = item.replace(secret, "<redacted>")
        return logger._sanitize(item)

    return clean(value)


def resolve_web_asset(requested_path: str) -> Path | None:
    root = Path(__file__).resolve().parents[2] / "web/dist"
    path = (root / (requested_path.strip("/") or "index.html")).resolve()
    if path.is_relative_to(root.resolve()) and path.is_file():
        return path
    return None
