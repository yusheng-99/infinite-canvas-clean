from __future__ import annotations

import base64
import hashlib
import json
from collections import Counter, OrderedDict
from contextlib import contextmanager
from threading import Condition

from curl_cffi import requests
from fastapi import HTTPException

from services.config import config
from services.proxy_service import proxy_settings
from services.storage.base import StorageBackend


def _decode_jwt_payload(token: str) -> dict:
    try:
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        return claims if isinstance(claims, dict) else {}
    except (ValueError, IndexError):
        return {}


def _firefly_account(credentials: dict) -> dict:
    token = credentials["access_token"].strip().removeprefix("Bearer ").strip()
    session_id = credentials["x_arp_session_id"].strip()
    if not token or not session_id:
        raise HTTPException(400, "请填写 Firefly 的 Authorization 和 x-arp-session-id")
    try:
        response = requests.get(
            "https://ims-na1.adobelogin.com/ims/profile/v1",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            timeout=30, allow_redirects=False, **proxy_settings.build_session_kwargs(upstream=True),
        )
    except requests.RequestsError:
        raise HTTPException(502, "无法连接 Adobe，请检查代理设置") from None
    if response.status_code != 200:
        raise HTTPException(400, f"Adobe 账号验证失败（HTTP {response.status_code}），请更新登录凭据")
    profile = response.json()
    claims = _decode_jwt_payload(token)
    user_id = claims.get("user_id") or claims.get("aa_id") or profile.get("userId")
    if not user_id:
        raise HTTPException(400, "Adobe 未返回账号标识，请使用 Firefly 网页的登录凭据")
    return {
        "source_type": "adobe_firefly", "user_id": user_id, "email": profile.get("email"),
        "access_token": token, "x_arp_session_id": session_id, "status": "正常",
        "client_id": credentials.get("client_id") or claims.get("client_id") or "clio-playground-web",
        "project_id": credentials.get("project_id", ""),
    }


def _account_id(account: dict) -> str:
    return "account_" + hashlib.sha256(account["user_id"].encode()).hexdigest()[:24]


class AccountService:
    def __init__(self, storage_backend: StorageBackend):
        self.storage = storage_backend
        self._slots = Condition()
        self._inflight = Counter()
        self._accounts = OrderedDict()
        self._inactive = []
        for item in self.storage.load_accounts():
            if item.get("source_type") == "adobe_firefly" and item.get("user_id") and item.get("access_token"):
                self._accounts[_account_id(item)] = item
            else:
                self._inactive.append(item)

    def _save(self, accounts: dict) -> None:
        self.storage.save_accounts([*accounts.values(), *self._inactive])
        self._accounts = OrderedDict(accounts)
        self._slots.notify_all()

    @staticmethod
    def _status(item: dict) -> str:
        if not item.get("x_arp_session_id"):
            return "需更新凭据"
        return item.get("status") or "正常"

    def list_accounts(self) -> list[dict]:
        with self._slots:
            return [
                {"id": key, "email": item.get("email"), "status": self._status(item), "image_inflight": self._inflight[key]}
                for key, item in self._accounts.items()
            ]

    def secrets(self) -> set[str]:
        with self._slots:
            secrets = set()
            for account in [*self._accounts.values(), *self._inactive]:
                for key, value in account.items():
                    if key.endswith("_token") or key in {"token", "cookie", "firefly_cookie", "password", "x_arp_session_id", "x_arp_sessions", "arp_pool"}:
                        values = value if isinstance(value, list) else [value]
                        secrets.update(v for v in values if isinstance(v, str) and len(v) >= 6)
            return secrets

    def add_account_items(self, items: list[dict]) -> None:
        # 全部验证通过再写入；同一账号换新凭据不改变任务归属。
        accounts = [_firefly_account(item) for item in items]
        with self._slots:
            self._save({**self._accounts, **{_account_id(item): item for item in accounts}})

    def delete_accounts(self, ids: list[str]) -> None:
        with self._slots:
            self._save({key: item for key, item in self._accounts.items() if key not in ids})

    def mark_expired(self, key: str, item: dict) -> None:
        with self._slots:
            if self._accounts.get(key) is item:
                self._save({**self._accounts, key: {**item, "status": "需更新凭据"}})

    @contextmanager
    def image_slot(self, account_id: str = ""):
        with self._slots:
            while True:
                ready = [key for key, account in self._accounts.items()
                         if (not account_id or key == account_id) and self._status(account) == "正常"]
                if not ready:
                    raise ValueError("请在「内置反代」添加或更新原 Firefly 账号" if account_id else "请在「内置反代」添加可用的 Firefly 账号")
                key = min(ready, key=self._inflight.__getitem__)
                if self._inflight[key] < config.image_account_concurrency:
                    break
                self._slots.wait(timeout=1)
            item = self._accounts[key]
            self._accounts.move_to_end(key)
            self._inflight[key] += 1
        try:
            yield key, item
        finally:
            with self._slots:
                self._inflight[key] -= 1
                self._slots.notify_all()


account_service = AccountService(config.get_storage_backend())
