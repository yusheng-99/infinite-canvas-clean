from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field


from api.support import AccountRoute, account_token, account_tokens
from services.account_service import account_service
from services.oauth_login_service import OAuthLoginError, oauth_login_service
from utils.log import logger



class AccountCreateRequest(BaseModel):
    tokens: list[str] = Field(default_factory=list)
    accounts: list[dict[str, Any]] = Field(default_factory=list)


class FireflyCookieImportRequest(BaseModel):
    cookie: str = ""
    x_arp_session_id: str = ""


class FireflyContextUpdateRequest(BaseModel):
    user_id: str = ""
    x_arp_session_id: str = ""
    x_arp_sessions: list[str] = Field(default_factory=list)
    access_token: str = ""
    browser_user_agent: str = ""
    browser_user_agent_data: dict[str, Any] = Field(default_factory=dict)
    browser_language: str = ""
    browser_languages: list[str] = Field(default_factory=list)
    browser_generation_verified: bool = False
    browser_generation_status: int = Field(default=0, ge=0, le=599)
    browser_request_diagnostic: dict[str, Any] = Field(default_factory=dict)
    allow_account_create: bool = False
    account_switch: bool = False
    helper_version: str = ""


class FireflyRotationCandidateRequest(BaseModel):
    user_id: str = ""
    access_token: str = ""
    helper_version: str = ""


def _sanitize_firefly_request_diagnostic(value: object) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}

    def text(key: str, maximum: int) -> str:
        return str(value.get(key) or "").strip()[:maximum]

    def names(key: str) -> list[str]:
        raw = value.get(key)
        if not isinstance(raw, list):
            return []
        return [str(item or "").strip().lower()[:80] for item in raw[:40] if str(item or "").strip()]

    def non_negative_int(key: str) -> int:
        try:
            return max(0, int(value.get(key) or 0))
        except (TypeError, ValueError):
            return 0

    diagnostic = {
        "request_host": text("request_host", 160),
        "request_path": text("request_path", 240),
        "status_code": min(599, non_negative_int("status_code")),
        "request_header_names": names("request_header_names"),
        "x_api_key": text("x_api_key", 160),
        "native_x_nonce": text("native_x_nonce", 160),
        "computed_x_nonce": text("computed_x_nonce", 160),
        "nonce_matches": bool(value.get("nonce_matches")),
        "access_fp": text("access_fp", 24),
        "arp_fp": text("arp_fp", 24),
        "body_top_level_fields": names("body_top_level_fields"),
        "model_id": text("model_id", 120),
        "model_version": text("model_version", 120),
        "prompt_sha256": text("prompt_sha256", 160),
        "prompt_length": min(1_000_000, non_negative_int("prompt_length")),
        "credentials_match_current": bool(value.get("credentials_match_current")),
    }
    return diagnostic if diagnostic["request_host"] or diagnostic["request_path"] else {}


def _sanitize_firefly_browser_context(body: FireflyContextUpdateRequest) -> dict[str, Any]:
    def single_line(value: object, maximum: int) -> str:
        text = str(value or "").strip()
        if not text or "\r" in text or "\n" in text:
            return ""
        return text[:maximum]

    updates: dict[str, Any] = {}
    user_agent = single_line(body.browser_user_agent, 512)
    if user_agent:
        updates["firefly_browser_user_agent"] = user_agent

    user_agent_data = body.browser_user_agent_data
    if isinstance(user_agent_data, dict):
        raw_brands = user_agent_data.get("brands")
        brands: list[dict[str, str]] = []
        if isinstance(raw_brands, list):
            for item in raw_brands[:8]:
                if not isinstance(item, dict):
                    continue
                brand = single_line(item.get("brand"), 80)
                version = single_line(item.get("version"), 32)
                if brand and version:
                    brands.append({"brand": brand, "version": version})
        if brands:
            updates["firefly_browser_brands"] = brands
        if "mobile" in user_agent_data:
            updates["firefly_browser_mobile"] = bool(user_agent_data.get("mobile"))
        platform = single_line(user_agent_data.get("platform"), 80)
        if platform:
            updates["firefly_browser_platform"] = platform

    primary_language = single_line(body.browser_language, 64)
    if primary_language:
        updates["firefly_browser_language"] = primary_language
    languages: list[str] = []
    for item in body.browser_languages[:10]:
        language = single_line(item, 64)
        if language and language.lower() not in {value.lower() for value in languages}:
            languages.append(language)
    if primary_language and primary_language.lower() not in {value.lower() for value in languages}:
        languages.insert(0, primary_language)
    if languages:
        updates["firefly_browser_languages"] = languages
    return updates


def _firefly_helper_version_at_least(raw_version: str, major: int, minor: int) -> bool:
    try:
        parts = tuple(int(part) for part in str(raw_version or "").strip().split("."))
    except (TypeError, ValueError):
        return False
    return (parts + (0, 0))[:2] >= (major, minor)


def _supported_firefly_helper_version(raw_version: str) -> bool:
    return _firefly_helper_version_at_least(raw_version, 3, 7)


class AccountDeleteRequest(BaseModel):
    tokens: list[str] = Field(default_factory=list)


class AccountRefreshRequest(BaseModel):
    access_tokens: list[str] = Field(default_factory=list)


class AccountUpdateRequest(BaseModel):
    access_token: str = ""
    type: str | None = None
    status: str | None = None
    quota: int | None = None
    proxy: str | None = None


class OAuthLoginStartRequest(BaseModel):
    """起始 OAuth 桥。email_hint 可选，仅用于让 OpenAI 登录页预填邮箱。"""
    email_hint: str = ""


class OAuthLoginFinishRequest(BaseModel):
    """提交 callback。callback 既可以是完整 URL 也可以只填 code。"""
    session_id: str = ""
    callback: str = ""


def _account_payload_token(item: dict[str, Any]) -> str:
    return str(item.get("access_token") or item.get("accessToken") or "").strip()


def _unique_tokens(tokens: list[str]) -> list[str]:
    return list(dict.fromkeys(str(token or "").strip() for token in tokens if str(token or "").strip()))


def create_router() -> APIRouter:
    router = APIRouter(route_class=AccountRoute)

    @router.get("/accounts")
    async def get_accounts():
        return {"items": account_service.list_accounts()}

    @router.post("/accounts")
    async def create_accounts(body: AccountCreateRequest):
        account_payloads = [item for item in body.accounts if isinstance(item, dict)]
        payload_tokens = [_account_payload_token(item) for item in account_payloads]
        tokens = _unique_tokens([*body.tokens, *payload_tokens])
        if not tokens:
            raise HTTPException(status_code=400, detail={"error": "tokens is required"})
        if account_payloads:
            result = account_service.add_account_items(account_payloads)
            payload_token_set = set(_unique_tokens(payload_tokens))
            extra_tokens = [token for token in tokens if token not in payload_token_set]
            if extra_tokens:
                extra_result = account_service.add_accounts(extra_tokens)
                result["added"] = int(result.get("added") or 0) + int(extra_result.get("added") or 0)
                result["skipped"] = int(result.get("skipped") or 0) + int(extra_result.get("skipped") or 0)
        else:
            result = account_service.add_accounts(tokens)
        refresh_result = account_service.refresh_accounts(tokens)
        return {
            **result,
            "refreshed": refresh_result.get("refreshed", 0),
            "errors": refresh_result.get("errors", []),
            "items": refresh_result.get("items", result.get("items", [])),
        }

    @router.post("/accounts/firefly-cookie")
    async def import_firefly_cookie(body: FireflyCookieImportRequest):
        from services.firefly_backend_api import firefly_account_info, refresh_firefly_access_token

        cookie = body.cookie.strip()
        if not cookie:
            raise HTTPException(status_code=400, detail={"error": "cookie is required"})
        try:
            token = await run_in_threadpool(refresh_firefly_access_token, {"firefly_cookie": cookie})
        except Exception as exc:
            raise HTTPException(status_code=400, detail={"error": f"Firefly cookie refresh failed: {exc}"}) from exc
        item = firefly_account_info(token, {"firefly_cookie": cookie, "x_arp_session_id": body.x_arp_session_id})
        result = account_service.add_account_items([item])
        refreshed = account_service.refresh_accounts([token])
        return {**result, "refreshed": refreshed.get("refreshed", 0), "errors": refreshed.get("errors", []), "items": refreshed.get("items", result.get("items", []))}

    @router.get("/accounts/firefly-rotation-status")
    async def get_firefly_rotation_status(
            user_id: str = "",
    ):
        user_id = user_id.strip()
        if user_id:
            result = account_service.get_firefly_rotation_status(user_id)
            if not int(result.get("matched") or 0):
                raise HTTPException(status_code=404, detail={"error": "Firefly account not found"})
            return result

        user_ids: list[str] = []
        for item in account_service.list_accounts():
            if item.get("source_type") != "adobe_firefly":
                continue
            candidate = str(item.get("user_id") or "").strip()
            if candidate and candidate not in user_ids:
                user_ids.append(candidate)
        accounts = [
            {
                "user_id": candidate,
                **account_service.get_firefly_rotation_status(candidate),
            }
            for candidate in user_ids
        ]
        return {
            **account_service.get_firefly_rotation_status(""),
            "accounts": accounts,
        }

    @router.post("/accounts/firefly-rotation-candidate")
    async def report_firefly_rotation_candidate(body: FireflyRotationCandidateRequest):
        return await update_firefly_context(FireflyContextUpdateRequest(**body.model_dump()))

    @router.post("/accounts/firefly-context")
    async def update_firefly_context(body: FireflyContextUpdateRequest):
        if not _firefly_helper_version_at_least(body.helper_version, 5, 33):
            raise HTTPException(426, "请更新 Credential Helper 至 5.33 或更新版本，脚本不再通过生图续期")
        from services.firefly_backend_api import FIREFLY_CLIENT_ID, FireflyBackendAPI, _jwt_payload, firefly_account_info
        from services.log_service import LOG_TYPE_ACCOUNT, log_service

        token = body.access_token.strip()
        claims = _jwt_payload(token)
        user_id = str(claims.get("user_id") or claims.get("aa_id") or "").strip()
        if not token or not user_id or claims.get("client_id") != FIREFLY_CLIENT_ID:
            raise HTTPException(400, "请同步当前 Firefly 登录会话的 Token")
        if body.user_id and body.user_id.strip() != user_id:
            raise HTTPException(400, "Firefly Token 与请求账号不一致")
        matches = [item for item in account_service.list_accounts()
                   if item.get("source_type") == "adobe_firefly" and str(item.get("user_id") or "") == user_id]
        if not matches and not body.allow_account_create:
            raise HTTPException(404, "Firefly 账号不存在")
        current = next((item for item in matches if item.get("access_token") == token), None) or next(iter(matches), {})
        browser_context = _sanitize_firefly_browser_context(body)
        backend = FireflyBackendAPI(token, {**current, **browser_context})
        try:
            state = await run_in_threadpool(backend.probe_access_token)
        finally:
            backend.close()
        if state == "invalid":
            if current.get("access_token") == token and current.get("status") != "异常":
                account_service.mark_firefly_credentials_expired(token, "login_token_sync", "Adobe 登录 Token 已失效")
            raise HTTPException(401, "Adobe 已拒绝当前登录 Token，请在 Firefly 重新登录后同步；脚本不会自动生图")
        if state != "valid":
            raise HTTPException(503, "暂时无法连接 Adobe 验证登录 Token，请稍后同步")

        current = next((item for item in account_service.list_accounts()
                        if item.get("source_type") == "adobe_firefly" and str(item.get("user_id") or "") == user_id), {})

        def issued_at(value):
            payload = _jwt_payload(value)
            stamp = float(payload.get("created_at") or payload.get("iat") or 0)
            return stamp / 1000 if stamp >= 10_000_000_000 else stamp

        if current and issued_at(token) < issued_at(current["access_token"]):
            raise HTTPException(409, "浏览器提供了较旧的 Token，请刷新 Firefly 登录会话后同步")
        now = datetime.now(timezone.utc).isoformat()
        updates = {
            "access_token": token, "source_type": "adobe_firefly", "user_id": user_id,
            "client_id": FIREFLY_CLIENT_ID, "image_quota_unknown": True,
            "status": current.get("status") if current.get("status") in {"禁用", "限流"} else "正常",
            "invalid_count": 0, "last_invalid_at": None,
            "last_refresh_error": None, "last_refresh_error_at": None,
            "last_token_refresh_at": now, "last_token_refresh_error": None,
            "last_token_refresh_error_at": None, "firefly_rotation_pending": False,
            "firefly_arp_refresh_pending": False, "firefly_rotation_requested_at": None,
            "firefly_candidate_pending": False, "firefly_candidate_fingerprint": None,
            "firefly_candidate_detected_at": None, **browser_context,
        }
        created = 0
        if current:
            account_service.update_account(current["access_token"], updates, quiet=True)
        else:
            result = account_service.add_account_items([{**firefly_account_info(token), **updates}])
            created = int(result.get("added") or 0)
        log_service.add(LOG_TYPE_ACCOUNT, "Firefly 登录 Token 已验证并同步", {
            "account_created": bool(created),
            "token_fingerprint": hashlib.sha256(token.encode()).hexdigest()[:12],
        })
        return {"matched": len(matches) or created, "updated": 1, "verified": 1,
                "account_created": created, "rotated": int(bool(current and current["access_token"] != token)),
                "refresh_mode": "server_sherlock"}

    @router.delete("/accounts")
    async def delete_accounts(body: AccountDeleteRequest):
        tokens = account_tokens(body.tokens)
        if not tokens:
            raise HTTPException(status_code=400, detail={"error": "tokens is required"})
        return account_service.delete_accounts(tokens)

    @router.post("/accounts/refresh")
    async def refresh_accounts(body: AccountRefreshRequest):
        access_tokens = account_tokens(body.access_tokens)
        if not access_tokens:
            access_tokens = account_service.list_tokens()
        if not access_tokens:
            raise HTTPException(status_code=400, detail={"error": "access_tokens is required"})

        progress_id = str(uuid.uuid4())

        async def _do_refresh():
            try:
                await run_in_threadpool(account_service.refresh_accounts, access_tokens, progress_id, False)
            except Exception as e:
                account_service.finish_refresh_progress(progress_id, error=str(e))

        asyncio.create_task(_do_refresh())

        return {"progress_id": progress_id}

    @router.get("/accounts/refresh/progress/{progress_id}")
    async def get_refresh_progress(progress_id: str):
        progress = account_service.get_refresh_progress(progress_id)
        if progress is None:
            raise HTTPException(status_code=404, detail={"error": "progress not found"})
        return progress

    @router.post("/accounts/re-login")
    async def re_login_accounts(body: AccountRefreshRequest):
        """对选中账号执行密码重新登录流程（密码登录→验证码登录→刷新token）。"""
        access_tokens = account_tokens(body.access_tokens)
        if not access_tokens:
            raise HTTPException(status_code=400, detail={"error": "access_tokens is required"})

        progress_id = str(uuid.uuid4())

        async def _do_relogin():
            try:
                await run_in_threadpool(account_service.re_login_accounts, access_tokens, progress_id)
            except Exception as e:
                account_service.finish_relogin_progress(progress_id, error=str(e))

        asyncio.create_task(_do_relogin())

        return {"progress_id": progress_id}

    @router.get("/accounts/re-login/progress/{progress_id}")
    async def get_relogin_progress(progress_id: str):
        progress = account_service.get_relogin_progress(progress_id)
        if progress is None:
            raise HTTPException(status_code=404, detail={"error": "progress not found"})
        return progress

    @router.post("/accounts/update")
    async def update_account(body: AccountUpdateRequest):
        access_token = account_token(body.access_token)
        if not access_token:
            raise HTTPException(status_code=400, detail={"error": "access_token is required"})
        updates = {key: value for key, value in {"type": body.type, "status": body.status, "quota": body.quota, "proxy": body.proxy}.items() if value is not None}
        if not updates:
            raise HTTPException(status_code=400, detail={"error": "还没有检测到改动，请修改后再保存"})
        account = account_service.update_account(access_token, updates)
        if account is None:
            raise HTTPException(status_code=404, detail={"error": "account not found"})
        return {"item": account, "items": account_service.list_accounts()}

    @router.post("/accounts/oauth/start")
    async def start_oauth_login(
            body: OAuthLoginStartRequest,
    ):
        """登记一次 PKCE 会话，返回可让用户浏览器打开的 authorize URL。"""
        try:
            return await run_in_threadpool(oauth_login_service.start, body.email_hint)
        except OAuthLoginError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.post("/accounts/oauth/finish")
    async def finish_oauth_login(
            body: OAuthLoginFinishRequest,
    ):
        """收用户从浏览器抓回的 callback URL / code，换出 token 三件套并落盘。"""
        try:
            tokens = await run_in_threadpool(oauth_login_service.finish, body.session_id, body.callback)
        except OAuthLoginError as exc:
            print(f"[oauth-login] finish rejected: {exc}", flush=True)
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

        payload = {
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "id_token": tokens["id_token"],
            "source_type": "oauth_login",
        }
        add_result = await run_in_threadpool(account_service.add_account_items, [payload])
        refresh_result = await run_in_threadpool(
            account_service.refresh_accounts, [tokens["access_token"]]
        )
        return {
            **add_result,
            "refreshed": refresh_result.get("refreshed", 0),
            "errors": refresh_result.get("errors", []),
            "items": refresh_result.get("items", add_result.get("items", [])),
        }

    return router
