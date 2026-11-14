from __future__ import annotations

import json
from services.account_service import account_service
from services.openai_backend_api import OpenAIBackendAPI
from utils.helper import ensure_ok, iter_sse_payloads


def codex_text(body: dict):
    token = account_service.get_text_access_token(source_type="codex")
    if not token:
        from fastapi import HTTPException
        raise HTTPException(409, "Codex 账号池没有可用账号")

    def events():
        backend = OpenAIBackendAPI(token)
        response = None
        try:
            backend._ensure_codex_source_account()
            response = backend.session.post(backend.base_url + "/backend-api/codex/responses", headers=backend._codex_responses_headers(), json={**body, "store": False, "stream": True, "instructions": str(body.get("instructions") or "")}, stream=True, timeout=600)
            ensure_ok(response, "codex_text")
            for payload in iter_sse_payloads(response):
                if payload and payload != "[DONE]":
                    yield json.loads(payload)
            account_service.mark_text_used(token)
        finally:
            if response is not None:
                response.close()
            backend.close()

    if body.get("stream", True):
        return events()
    output = list(events())
    for event in reversed(output):
        if event.get("type") == "response.completed":
            return event["response"]
    raise RuntimeError("Codex 没有返回完整文本结果")
