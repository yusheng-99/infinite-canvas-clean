from __future__ import annotations

import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

# Every check uses isolated data and fake upstream calls.
DATA = tempfile.TemporaryDirectory()
os.environ["CANVAS_DATA_DIR"] = DATA.name
os.environ["STORAGE_BACKEND"] = "json"
from fastapi.testclient import TestClient
from PIL import Image
from main import create_app
from api.support import account_id
from services.account_service import AccountService, account_service
from services.canvas_models import list_models
from services.config import DATA_DIR, config
from services.image_task_service import ImageTaskService
from services.firefly_backend_api import FireflyAccessTokenError, FireflyBackendAPI, FireflyJobFailed
from services.openai_backend_api import ImageContentPolicyError
from services.protocol.conversation import ConversationRequest, ImageGenerationError, _generate_single_image
from utils.helper import UpstreamHTTPError
from services.storage.json_storage import JSONStorageBackend

buffer = io.BytesIO()
Image.new("RGBA", (2, 2)).save(buffer, format="PNG")
PNG = buffer.getvalue()
IMAGE = "data:image/png;base64," + base64.b64encode(PNG).decode()


class InternalAPITests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(create_app(background=False), base_url="http://localhost:3000")
        self.client.__enter__()
        self.auth = {}
        self.filter = patch("api.internal.check_request")
        self.filter.start()

    def tearDown(self):
        self.filter.stop()
        self.client.__exit__(None, None, None)

    def test_local_access_and_cross_origin_rejection(self):
        self.assertEqual(200, self.client.get("/api/internal/accounts").status_code)
        self.assertEqual(403, self.client.post("/api/internal/settings", headers={"Origin": "https://other.test"}, json={}).status_code)
        self.assertEqual(403, self.client.get("/api/internal/accounts", headers={"Sec-Fetch-Site": "cross-site"}).status_code)
        self.assertEqual(400, self.client.get("/api/internal/accounts", headers={"Host": "other.test"}).status_code)
        self.assertEqual(404, self.client.get("/api/internal/session").status_code)
        self.assertEqual(404, self.client.get("/api/internal/firefly/helper-key").status_code)

    def test_helper_has_only_adobe_sync_access_and_new_origin(self):
        headers = {"Origin": "https://firefly.adobe.com"}
        self.assertEqual(403, self.client.get("/api/internal/accounts", headers=headers).status_code)
        self.assertEqual(200, self.client.get("/api/internal/accounts/firefly-rotation-status", headers=headers).status_code)
        response = self.client.options("/api/internal/accounts/firefly-context", headers={"Origin": "https://firefly.adobe.com", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
        self.assertEqual("https://firefly.adobe.com", response.headers["access-control-allow-origin"])
        extension_origin = "chrome-extension://" + "a" * 32
        response = self.client.options("/api/internal/accounts/firefly-context", headers={"Origin": extension_origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
        self.assertEqual(extension_origin, response.headers["access-control-allow-origin"])
        self.assertEqual(403, self.client.get("/api/internal/accounts/firefly-rotation-status", headers={"Origin": "null"}).status_code)
        helper = self.client.get("/api/internal/firefly/token-helper.user.js").text
        self.assertIn('const API_BASE = "http://localhost:3000"', helper)
        self.assertIn("http://localhost:3000/api/internal/firefly/token-helper.user.js", helper)
        self.assertIn("/api/internal/accounts/firefly-context", helper)
        self.assertNotIn("DEFAULT_ADMIN_KEY", helper)
        self.assertNotIn("getAdminKey", helper)
        self.assertNotIn("19000", helper)
        self.assertEqual(200, self.client.get("/api/internal/firefly/cookie-exporter.zip", headers=self.auth).status_code)

    def test_account_results_and_logs_never_return_credentials(self):
        item = {"access_token": "secret-access", "refresh_token": "secret-refresh", "password": "secret-password", "firefly_cookie": "secret-cookie", "x_arp_session_id": "secret-arp", "source_type": "adobe_firefly", "status": "正常", "quota": 12}
        with patch.object(account_service, "list_accounts", return_value=[item]):
            result = self.client.get("/api/internal/accounts", headers=self.auth)
        self.assertEqual(account_id("secret-access"), result.json()["items"][0]["id"])
        for value in ("secret-access", "secret-refresh", "secret-password", "secret-cookie", "secret-arp"):
            self.assertNotIn(value, result.text)

    def test_account_actions_resolve_ids_only_on_server(self):
        item = {"access_token": "private", "source_type": "web", "quota": 1}
        with patch.object(account_service, "list_accounts", return_value=[item]), patch.object(account_service, "update_account", return_value=item) as update:
            response = self.client.post("/api/internal/accounts/update", json={"access_token": account_id("private"), "status": "禁用"}, headers=self.auth)
            self.assertEqual(200, response.status_code)
            update.assert_called_once_with("private", {"status": "禁用"})
        self.assertNotIn("private", response.text)

    def test_batch_15_is_split_into_single_image_tasks(self):
        with patch("api.internal.image_task_service.submit_generation", side_effect=lambda identity, **kw: {"id": kw["client_task_id"], "status": "queued"}) as submit:
            result = self.client.post("/api/internal/images/generations", json={"client_task_id": "batch", "source": "adobe", "model": "firefly-gpt-image-2", "prompt": "cat", "n": 15, "size": "3840x2160"}, headers=self.auth)
        self.assertEqual(200, result.status_code, result.text)
        self.assertEqual(15, submit.call_count)
        self.assertEqual(15, len(result.json()["items"]))
        self.assertEqual("3840x2160", submit.call_args.kwargs["size"])
        self.assertNotIn("n", submit.call_args.kwargs)
        result = self.client.post("/api/internal/images/generations", json={"client_task_id": "batch", "source": "gpt", "model": "gpt-image-2", "prompt": "cat", "n": 16}, headers=self.auth)
        self.assertEqual(422, result.status_code)

    def test_invalid_dimensions_and_wrong_source_reject_before_selection(self):
        with patch("api.internal.image_task_service.submit_generation") as submit:
            for size in ("4096x2048", "3840x3840"):
                result = self.client.post("/api/internal/images/generations", json={"client_task_id": "bad", "source": "adobe", "model": "firefly-gpt-image-2.5-sunburst", "prompt": "cat", "size": size}, headers=self.auth)
                self.assertEqual(400, result.status_code)
                self.assertEqual("invalid_image_size", result.json()["error"]["code"])
            result = self.client.post("/api/internal/images/generations", json={"client_task_id": "bad", "source": "gpt", "model": "firefly-gpt-image-2", "prompt": "cat"}, headers=self.auth)
            self.assertEqual(400, result.status_code)
            submit.assert_not_called()

    def test_reference_edit_mask_and_limits(self):
        payload = {"client_task_id": "edit", "source": "gpt", "model": "gpt-image-2", "prompt": "cat", "images": [IMAGE], "mask": IMAGE}
        with patch("api.internal.image_task_service.submit_edit", return_value={"id": "edit-0", "status": "queued"}) as submit:
            response = self.client.post("/api/internal/images/edits", json=payload, headers=self.auth)
            self.assertEqual(200, response.status_code, response.text)
            self.assertEqual(PNG, submit.call_args.kwargs["images"][0][0])
            self.assertEqual(PNG, submit.call_args.kwargs["masks"][0][0])
        for values in ({"images": [IMAGE] * 11, "mask": None}, {"images": [IMAGE] * 2}):
            response = self.client.post("/api/internal/images/edits", json={**payload, **values}, headers=self.auth)
            self.assertEqual(400, response.status_code)

    def test_gpt_26_internal_generation_and_edit_use_adobe_channel(self):
        with patch("api.internal.image_task_service.submit_generation", return_value={"id": "image-0", "status": "queued"}) as generate, patch("api.internal.image_task_service.submit_edit", return_value={"id": "edit-0", "status": "queued"}) as edit:
            for model in ("firefly-gpt-image-2.6-flare", "firefly-gpt-image-2.6-sunburst"):
                payload = {"client_task_id": "image", "source": "adobe", "model": model, "prompt": "cat", "size": "3312x2480"}
                self.assertEqual(200, self.client.post("/api/internal/images/generations", json=payload).status_code)
                self.assertEqual(model, generate.call_args.kwargs["model"])
                self.assertEqual(200, self.client.post("/api/internal/images/edits", json={**payload, "images": [IMAGE]}).status_code)
                self.assertEqual(model, edit.call_args.kwargs["model"])
                self.assertEqual(400, self.client.post("/api/internal/images/generations", json={**payload, "size": "900x1400"}).status_code)
                self.assertEqual(400, self.client.post("/api/internal/images/generations", json={**payload, "source": "gpt"}).status_code)

    def test_video_validation_and_task_submission(self):
        payload = {"client_task_id": "video", "prompt": "cat", "model": "firefly-veo31", "seconds": 6, "images": [IMAGE]}
        with patch("api.internal.image_task_service.submit_video", return_value={"id": "video", "status": "queued"}) as submit:
            response = self.client.post("/api/internal/videos", json=payload, headers=self.auth)
            self.assertEqual(200, response.status_code, response.text)
            self.assertEqual(base64.b64encode(PNG).decode(), submit.call_args.kwargs["payload"]["images"][0])
        self.assertEqual(400, self.client.post("/api/internal/videos", json={**payload, "seconds": 5}, headers=self.auth).status_code)
        self.assertEqual(422, self.client.post("/api/internal/videos", json={**payload, "images": [IMAGE] * 3}, headers=self.auth).status_code)

    def test_text_reuses_response_handler_and_no_account_never_goes_anonymous(self):
        with patch("api.internal.openai_v1_response.handle", return_value={"output_text": "hello"}) as handler:
            result = self.client.post("/api/internal/text", json={"source": "gpt", "model": "auto", "input": "hello", "stream": False}, headers=self.auth)
            self.assertEqual("hello", result.json()["output_text"])
            self.assertNotIn("source", handler.call_args.args[0])
        from services.protocol.conversation import text_backend
        with patch.object(account_service, "get_text_access_token", return_value=""):
            with self.assertRaisesRegex(RuntimeError, "没有可用"):
                text_backend()

    def test_task_query_hides_upstream_and_result_files_reject_cross_origin(self):
        path = Path(DATA.name) / "videos/test.mp4"
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(b"fake-video")
        self.assertEqual(403, self.client.get("/api/internal/videos/test.mp4", headers={"Origin": "https://other.test"}).status_code)
        self.assertEqual(b"fake-video", self.client.get("/api/internal/videos/test.mp4", headers=self.auth).content)
        self.assertEqual(404, self.client.get("/api/internal/videos/unknown.mp4", headers=self.auth).status_code)
        result = self.client.get("/api/internal/tasks?ids=unknown", headers=self.auth)
        self.assertEqual(["unknown"], result.json()["missing_ids"])
        self.assertNotIn("access_token", result.text)

    def test_new_image_and_thumbnail_are_readable_through_internal_origin(self):
        from services.image_storage_service import image_storage_service
        stored = image_storage_service.save(PNG, "/api/internal")
        response = self.client.get(stored.url, headers=self.auth)
        self.assertEqual(200, response.status_code)
        self.assertEqual(PNG, response.content)
        thumbnail = self.client.get(stored.url.replace("/images/", "/image-thumbnails/"), headers=self.auth)
        self.assertEqual(200, thumbnail.status_code)
        self.assertTrue(thumbnail.headers["content-type"].startswith("image/"))

    def test_task_errors_and_old_logs_redact_known_credentials(self):
        private = {"access_token": "secret-access-token-value", "firefly_cookie": "private-cookie-value", "source_type": "adobe_firefly"}
        task = {"id": "1", "status": "error", "error": "bad secret-access-token-value and private-cookie-value"}
        with patch.object(account_service, "list_accounts", return_value=[private]), patch("api.internal.image_task_service.list_tasks", return_value={"items": [task], "missing_ids": []}), patch("api.internal.log_service.list", return_value=[{"detail": {"error": "bad secret-access-token-value and private-cookie-value"}}]):
            for path in ("/api/internal/tasks?ids=1", "/api/internal/logs"):
                text = self.client.get(path, headers=self.auth).text
                self.assertNotIn("secret-access-token-value", text)
                self.assertNotIn("private-cookie-value", text)

    def test_false_capability_flags_remain_boolean(self):
        item = {"access_token": "private", "source_type": "adobe_firefly", "refresh_token": "token-present", "quota": 1}
        with patch.object(account_service, "list_accounts", return_value=[item]):
            result = self.client.get("/api/internal/accounts", headers=self.auth).json()["items"][0]
        self.assertIs(result["has_refresh_token"], True)
        self.assertIs(result["has_firefly_cookie"], False)

    def test_unknown_api_never_serves_canvas_html_and_no_external_api(self):
        for path in ("/v1/models", "/v1/images/generations", "/api/unknown", "/api/internal/auth/users"):
            result = self.client.get(path, headers=self.auth)
            self.assertEqual(404, result.status_code)
            self.assertIn("application/json", result.headers["content-type"])
        self.assertTrue(DATA_DIR.is_relative_to(Path(DATA.name)))

    def test_unexpected_internal_error_returns_json_without_exposing_details(self):
        with patch("api.internal.list_models", side_effect=RuntimeError("sensitive upstream detail")):
            response = self.client.get("/api/internal/models", headers=self.auth)
        self.assertEqual(500, response.status_code)
        self.assertEqual("application/json", response.headers["content-type"])
        self.assertNotIn("sensitive upstream detail", response.text)


class ModelPoolTests(unittest.TestCase):
    def test_each_source_combination_is_independent(self):
        gpt = {"access_token": "gpt", "source_type": "web", "status": "正常", "quota": 5}
        adobe = {"access_token": "adobe", "source_type": "adobe_firefly", "status": "正常", "image_quota_unknown": True}
        for pool, expected in (([], set()), ([gpt], {"gpt"}), ([adobe], {"adobe"}), ([gpt, adobe], {"gpt", "adobe"}), ([{**gpt, "status": "异常"}], set())):
            with self.subTest(expected=expected), patch.object(account_service, "list_accounts", return_value=pool):
                models = list_models()
                self.assertEqual(expected, {item["source"] for item in models["sources"] if item["image_models"]})
        with patch.object(account_service, "list_accounts", return_value=[gpt, adobe]), patch("services.canvas_models.OpenAIBackendAPI.list_models", side_effect=RuntimeError("offline")):
            models = list_models(refresh=True)
            adobe_models = next(item for item in models["sources"] if item["source"] == "adobe")
            self.assertTrue(adobe_models["video_models"])
            self.assertTrue({"firefly-gpt-image-2.6-flare", "firefly-gpt-image-2.6-sunburst"}.issubset(adobe_models["image_models"]))

    def test_codex_and_gpt_pools_are_separate(self):
        codex = {"source_type": "codex", "type": "Plus", "status": "正常", "quota": 5}
        self.assertFalse(AccountService._account_matches_source_type(codex, "chatgpt"))
        self.assertTrue(AccountService._account_matches_source_type(codex, "codex"))
        with patch.object(account_service, "list_accounts", return_value=[codex]):
            source = next(item for item in list_models()["sources"] if item["source"] == "codex")
            self.assertIn("codex-gpt-image-2", source["image_models"])

    def test_real_pool_excludes_rejected_account_and_persists_429_cooldown(self):
        with tempfile.TemporaryDirectory() as directory:
            storage = JSONStorageBackend(Path(directory) / "accounts.json")
            storage.save_accounts([
                {"access_token": "token-a", "source_type": "web", "type": "Plus", "status": "正常", "quota": 5},
                {"access_token": "token-b", "source_type": "web", "type": "Plus", "status": "正常", "quota": 5},
            ])
            service = AccountService(storage)
            with patch.object(service, "fetch_remote_info", side_effect=lambda token, event: service.get_account(token)):
                token = service.get_available_access_token(source_type="chatgpt", excluded_tokens={"token-a"})
                self.assertEqual("token-b", token)
                service.mark_image_result(token, False, upstream_status=429, retry_after=45)
                self.assertGreater(service.get_account(token)["image_cooldown_until"], time.time())
                service.mark_image_result(token, True)
                self.assertGreater(service.get_account(token)["image_cooldown_until"], time.time())
                self.assertEqual("token-a", service.get_available_access_token(source_type="chatgpt"))
                service.release_image_slot("token-a")
                service.mark_image_result("token-a", False, upstream_status=429, retry_after=0)
                self.assertEqual(0, service._image_cooldown_seconds(service.get_account("token-a")))
            restarted = AccountService(storage)
            cooldown = next(item for item in restarted.list_accounts() if item["access_token"] == "token-b")
            self.assertGreater(cooldown["image_cooldown_seconds"], 0)
            with self.assertRaisesRegex(RuntimeError, "限流"):
                restarted.get_available_access_token(source_type="chatgpt", excluded_tokens={"token-a"})


class DurableTaskTests(unittest.TestCase):
    def test_dedupe_fingerprint_and_public_results(self):
        with tempfile.TemporaryDirectory() as directory:
            calls = []
            def generate(payload):
                calls.append(payload)
                payload["task_callback"]({"provider": "adobe", "access_token": "secret", "result_url": "https://adobe.test/job"})
                return {"data": [{"url": "/api/internal/images/result.png"}]}
            service = ImageTaskService(Path(directory) / "tasks.json", generation_handler=generate)
            arguments = dict(client_task_id="same", prompt="cat", model="firefly-gpt-image-2", size="auto")
            for _ in range(2):
                service.submit_generation({"id": "admin"}, **arguments)
            service.stop()
            self.assertEqual(1, len(calls))
            public = service.list_tasks({"id": "admin"}, ["same"])
            self.assertNotIn("secret", json.dumps(public))
            self.assertNotIn("result_url", json.dumps(public))
            with self.assertRaises(ValueError):
                service._stop_event.clear()
                service.submit_generation({"id": "admin"}, **{**arguments, "prompt": "different"})

    def test_restart_resumes_original_job_without_generation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tasks.json"
            path.write_text(json.dumps({"tasks": [{"id": "paid", "owner_id": "admin", "status": "running", "mode": "video", "model": "firefly-veo31", "upstream": {"provider": "adobe", "access_token": "private", "result_url": "https://adobe.test/job"}}]}))
            generate = Mock()
            service = ImageTaskService(path, generation_handler=generate)
            self.assertEqual("interrupted", service.list_tasks({"id": "admin"}, ["paid"])["items"][0]["status"])
            resumed = threading.Event()
            with patch.object(service, "_run_resume_poll", side_effect=lambda *args: resumed.set()):
                service.start()
                self.assertTrue(resumed.wait(1))
            service.stop()
            generate.assert_not_called()
            self.assertEqual("https://adobe.test/job", service._tasks["admin:paid"]["upstream"]["result_url"])

    def test_unknown_submission_never_auto_recreates_task(self):
        with tempfile.TemporaryDirectory() as directory:
            def generate(payload):
                payload["task_callback"]({"phase": "submitting", "provider": "codex", "access_token": "secret"})
                raise TimeoutError("connection timeout")
            handler = Mock(side_effect=generate)
            service = ImageTaskService(Path(directory) / "tasks.json", generation_handler=handler)
            service.submit_generation({"id": "admin"}, client_task_id="unknown", prompt="cat", model="codex-gpt-image-2", size=None)
            service.stop()
            self.assertEqual("interrupted", service._tasks["admin:unknown"]["status"])
            with self.assertRaisesRegex(ValueError, "不会自动重新生成"):
                service.resume_poll({"id": "admin"}, "unknown")
            self.assertEqual(1, handler.call_count)

    def test_accepted_credential_expiry_never_switches_accounts(self):
        fake_backend = Mock()
        account = {"access_token": "one", "user_id": "adobe-user", "source_type": "adobe_firefly"}
        def stream(backend, request, index, total):
            backend.task_callback({"phase": "accepted", "result_url": "https://adobe.test/job"})
            raise FireflyAccessTokenError("expired")
            yield
        with patch.object(account_service, "get_available_access_token", return_value="one") as select, patch.object(account_service, "get_account", return_value=account), patch.object(account_service, "acquire_firefly_arp", return_value="arp"), patch.object(account_service, "mark_firefly_credentials_expired"), patch.object(account_service, "mark_image_result"), patch("services.firefly_backend_api.FireflyBackendAPI", return_value=fake_backend), patch("services.protocol.conversation.stream_firefly_image_outputs", side_effect=stream):
            with self.assertRaises(ImageGenerationError):
                _generate_single_image(ConversationRequest(prompt="cat", model="firefly-gpt-image-2", task_callback=lambda update: None), 1, 1)
        self.assertEqual(select.call_count, 1)

    def test_upstream_rate_limit_is_recorded_without_blind_retry(self):
        fake_backend = Mock()
        def stream(backend, request, index, total):
            backend.task_callback({"phase": "submitting"})
            raise UpstreamHTTPError("upstream", 429, {"error": "rate limited"})
            yield
        with patch.object(account_service, "get_available_access_token", return_value="one") as select, patch.object(account_service, "get_account", return_value={"source_type": "adobe_firefly"}), patch.object(account_service, "acquire_firefly_arp", return_value="arp"), patch.object(account_service, "mark_image_result") as mark, patch("services.firefly_backend_api.FireflyBackendAPI", return_value=fake_backend), patch("services.protocol.conversation.stream_firefly_image_outputs", side_effect=stream):
            with self.assertRaises(ImageGenerationError) as error:
                _generate_single_image(ConversationRequest(prompt="cat", model="firefly-gpt-image-2", task_callback=lambda update: None), 1, 1)
        self.assertEqual(error.exception.status_code, 429)
        self.assertEqual(select.call_count, 1)
        self.assertEqual(mark.call_args.kwargs["upstream_status"], 429)

    def test_accepted_task_can_resume_after_account_token_rotates(self):
        with tempfile.TemporaryDirectory() as directory:
            service = ImageTaskService(Path(directory) / "tasks.json")
            service._tasks["admin:paid"] = {"id": "paid", "owner_id": "admin", "status": "running", "mode": "generate", "model": "firefly-gpt-image-2", "upstream": {"provider": "adobe", "access_token": "old", "account_ref": "user-one", "result_url": "https://adobe.test/job", "arp_session_id": "arp"}}
            backend = Mock()
            backend._poll_result.return_value = [PNG]
            new_account = {"source_type": "adobe_firefly", "user_id": "user-one", "access_token": "new"}
            with patch.object(account_service, "resolve_access_token", return_value="old"), patch.object(account_service, "get_account", return_value=None), patch.object(account_service, "list_accounts", return_value=[new_account]), patch("services.firefly_backend_api.FireflyBackendAPI", return_value=backend) as create:
                service._run_resume_poll("admin:paid", dict(service._tasks["admin:paid"]), 30)
            self.assertEqual("new", create.call_args.args[0])
            result = service.list_tasks({"id": "admin"}, ["paid"])["items"][0]
            self.assertEqual("success", result["status"])
            self.assertTrue(result["data"][0]["url"].startswith("/api/internal/images/"))
            backend.close.assert_called_once()

    def test_definitive_upstream_failure_is_not_reported_as_uncertain(self):
        with tempfile.TemporaryDirectory() as directory:
            def generate(payload):
                payload["task_callback"]({"phase": "accepted", "provider": "adobe", "result_url": "https://adobe.test/job"})
                raise FireflyJobFailed("job failed")
            service = ImageTaskService(Path(directory) / "tasks.json", generation_handler=generate)
            service.submit_generation({"id": "admin"}, client_task_id="failed", prompt="cat", model="firefly-gpt-image-2", size=None)
            service.stop()
            self.assertEqual("error", service.list_tasks({"id": "admin"}, ["failed"])["items"][0]["status"])

    def test_adobe_policy_rejection_is_terminal_but_accepted_timeout_is_not(self):
        with tempfile.TemporaryDirectory() as directory:
            def generate(payload):
                payload["task_callback"]({"phase": "accepted", "provider": "adobe", "result_url": "https://adobe.test/job"})
                if payload["prompt"] == "rejected":
                    raise ImageGenerationError("image_unsafe", status_code=400, code="content_policy_violation", definitive=True)
                raise TimeoutError("poll timed out")
            service = ImageTaskService(Path(directory) / "tasks.json", generation_handler=generate)
            for prompt in ("rejected", "timeout"):
                service.submit_generation({"id": "admin"}, client_task_id=prompt, prompt=prompt, model="firefly-gpt-image-2", size=None)
            service.stop()
            rejected, timeout = service.list_tasks({"id": "admin"}, ["rejected", "timeout"])["items"]
            self.assertEqual(("error", "content_policy_violation", 400), (rejected["status"], rejected["error_code"], rejected["error_status"]))
            self.assertEqual("interrupted", timeout["status"])

    def test_adobe_poll_rejection_stays_terminal_through_generation_and_resume(self):
        backend = object.__new__(FireflyBackendAPI)
        backend._request = Mock(return_value=Mock(status_code=451, json=Mock(return_value={"error_code": "image_unsafe"})))
        backend._debug_context = Mock(return_value={})
        with patch("services.firefly_backend_api.time.sleep"), patch("services.firefly_backend_api._debug_firefly_event"):
            with self.assertRaises(ImageContentPolicyError) as raised:
                backend._poll_result("https://adobe.test/job", "cat")
        self.assertTrue(raised.exception.definitive)
        def stream(backend, request, index, total):
            backend.task_callback({"phase": "accepted", "result_url": "https://adobe.test/job"})
            raise raised.exception
            yield
        account = {"access_token": "one", "source_type": "adobe_firefly"}
        with patch.object(account_service, "get_available_access_token", return_value="one"), patch.object(account_service, "get_account", return_value=account), patch.object(account_service, "acquire_firefly_arp", return_value="arp"), patch.object(account_service, "mark_image_result"), patch("services.firefly_backend_api.FireflyBackendAPI", return_value=Mock()), patch("services.protocol.conversation.stream_firefly_image_outputs", side_effect=stream):
            with self.assertRaises(ImageGenerationError) as wrapped:
                _generate_single_image(ConversationRequest(prompt="cat", model="firefly-gpt-image-2", task_callback=lambda update: None), 1, 1)
        self.assertTrue(wrapped.exception.definitive)
        with tempfile.TemporaryDirectory() as directory:
            service = ImageTaskService(Path(directory) / "tasks.json")
            service._tasks["admin:paid"] = {"id": "paid", "owner_id": "admin", "status": "interrupted", "mode": "generate", "model": "firefly-gpt-image-2", "upstream": {"provider": "adobe", "access_token": "one", "result_url": "https://adobe.test/job"}}
            resumed_backend = Mock()
            resumed_backend._poll_result.side_effect = raised.exception
            with patch.object(account_service, "resolve_access_token", return_value="one"), patch.object(account_service, "get_account", return_value=account), patch("services.firefly_backend_api.FireflyBackendAPI", return_value=resumed_backend):
                service._run_resume_poll("admin:paid", dict(service._tasks["admin:paid"]), 30)
            result = service.list_tasks({"id": "admin"}, ["paid"])["items"][0]
            self.assertEqual(("error", "content_policy_violation", 451), (result["status"], result["error_code"], result["error_status"]))
            resumed_backend.close.assert_called_once()

    def test_adobe_image_limit_sends_once_while_video_keeps_its_retry(self):
        backend = object.__new__(FireflyBackendAPI)
        response = Mock(status_code=429, headers={})
        response.json.return_value = {"error": "rate limited"}
        backend._request = Mock(return_value=response)
        backend._headers = Mock(return_value={})
        backend._debug_context = Mock(return_value={})
        backend.progress_callback = None
        with patch("services.firefly_backend_api._debug_firefly_event"), patch("services.firefly_backend_api.time.sleep"):
            with self.assertRaises(UpstreamHTTPError):
                backend.generate_image("cat", model="firefly-gpt-image-2")
            self.assertEqual(1, backend._request.call_count)
            backend._request.reset_mock()
            with self.assertRaises(UpstreamHTTPError):
                backend._post_json("https://adobe.test/video", {}, "cat")
            self.assertEqual(3, backend._request.call_count)

    def test_one_time_import_backs_up_without_modifying_source(self):
        spec = importlib.util.spec_from_file_location("legacy_import", Path(__file__).resolve().parents[2] / "scripts/import-legacy.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            old = root / "old"
            (old / "data").mkdir(parents=True)
            (old / "config.json").write_text('{"auth-key":"private","base_url":"http://127.0.0.1:19000"}')
            (old / "data/accounts.json").write_text('[{"access_token":"secret"}]')
            result = module.import_legacy(old, root / "canvas", root / "backups")
            self.assertTrue(Path(result["backup"]).is_file())
            self.assertIn("19000", (old / "config.json").read_text())
            self.assertNotIn("19000", (root / "canvas/config.json").read_text())
            with self.assertRaises(ValueError):
                module.import_legacy(old, root / "canvas", root / "backups")

    def test_import_preserves_webdav_and_retargets_old_public_images(self):
        spec = importlib.util.spec_from_file_location("legacy_import_remote", Path(__file__).resolve().parents[2] / "scripts/import-legacy.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            old = root / "old"
            (old / "data").mkdir(parents=True)
            (old / "config.json").write_text(json.dumps({"auth-key": "private", "image_storage": {"enabled": True, "mode": "webdav", "webdav_url": "https://dav.example", "webdav_password": "private", "public_base_url": "https://cdn.example/media"}}))
            (old / "data/accounts.json").write_text("[]")
            (old / "data/image_tasks.json").write_text(json.dumps({"tasks": [{"id": "one", "owner_id": "old", "status": "success", "data": [{"url": "https://cdn.example/media/image.png"}]}]}))
            module.import_legacy(old, root / "canvas", root / "backups")
            storage = json.loads((root / "canvas/config.json").read_text())["image_storage"]
            self.assertEqual("webdav", storage["mode"])
            self.assertEqual("private", storage["webdav_password"])
            self.assertEqual("", storage["public_base_url"])
            task = json.loads((root / "canvas/image_tasks.json").read_text())["tasks"][0]
            self.assertEqual("/api/internal/images/image.png", task["data"][0]["url"])


if __name__ == "__main__":
    unittest.main()
