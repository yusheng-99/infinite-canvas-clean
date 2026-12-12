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

    def test_retired_builtin_routes_are_no_longer_registered(self):
        routes = {(route.path, method) for route in self.client.app.routes for method in (getattr(route, "methods", None) or [])}
        for route in (
            ("/api/internal/accounts/firefly-cookie", "POST"),
            ("/api/internal/accounts/firefly-context", "POST"),
            ("/api/internal/accounts/firefly-rotation-status", "GET"),
            ("/api/internal/accounts/firefly-rotation-candidate", "POST"),
            ("/api/internal/firefly/token-helper.user.js", "GET"),
            ("/api/internal/firefly/cookie-exporter.zip", "GET"),
            ("/api/internal/firefly/sherlock/refresh", "POST"),
            ("/api/internal/videos", "POST"),
        ):
            self.assertNotIn(route, routes)
        self.assertIn(("/api/internal/videos/{filename}", "GET"), routes)

    def test_account_results_and_logs_never_return_credentials(self):
        item = {"access_token": "secret-access", "refresh_token": "secret-refresh", "password": "secret-password", "source_type": "web", "status": "正常", "quota": 12}
        with patch.object(account_service, "list_accounts", return_value=[item]):
            result = self.client.get("/api/internal/accounts", headers=self.auth)
        self.assertEqual(account_id("secret-access"), result.json()["items"][0]["id"])
        for value in ("secret-access", "secret-refresh", "secret-password"):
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
            result = self.client.post("/api/internal/images/generations", json={"client_task_id": "batch", "source": "gpt", "model": "gpt-image-2", "prompt": "cat", "n": 15, "size": "3840x2160"}, headers=self.auth)
        self.assertEqual(200, result.status_code, result.text)
        self.assertEqual(15, submit.call_count)
        self.assertEqual(15, len(result.json()["items"]))
        self.assertEqual("3840x2160", submit.call_args.kwargs["size"])
        self.assertNotIn("n", submit.call_args.kwargs)
        result = self.client.post("/api/internal/images/generations", json={"client_task_id": "batch", "source": "gpt", "model": "gpt-image-2", "prompt": "cat", "n": 16}, headers=self.auth)
        self.assertEqual(422, result.status_code)

    def test_wrong_model_and_retired_source_reject_before_selection(self):
        payload = {"client_task_id": "bad", "source": "gpt", "model": "codex-gpt-image-2", "prompt": "cat"}
        with patch("api.internal.image_task_service.submit_generation") as submit:
            self.assertEqual(400, self.client.post("/api/internal/images/generations", json=payload).status_code)
            self.assertEqual(422, self.client.post("/api/internal/images/generations", json={**payload, "source": "adobe"}).status_code)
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
        item = {"access_token": "private", "source_type": "web", "refresh_token": "token-present", "quota": 1}
        with patch.object(account_service, "list_accounts", return_value=[item]):
            result = self.client.get("/api/internal/accounts", headers=self.auth).json()["items"][0]
        self.assertIs(result["has_refresh_token"], True)
        self.assertIs(result["has_password"], False)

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
        codex = {"access_token": "codex", "source_type": "codex", "type": "Plus", "status": "正常", "quota": 5}
        for pool, expected in (([], set()), ([gpt], {"gpt"}), ([codex], {"codex"}), ([gpt, codex], {"gpt", "codex"}), ([{**gpt, "status": "异常"}], set())):
            with self.subTest(expected=expected), patch.object(account_service, "list_accounts", return_value=pool):
                models = list_models()
                self.assertEqual({"gpt", "codex"}, {item["source"] for item in models["sources"]})
                self.assertEqual(expected, {item["source"] for item in models["sources"] if item["image_models"]})
                self.assertTrue(all(not item["video_models"] for item in models["sources"]))
        with patch.object(account_service, "list_accounts", return_value=[gpt, codex]), patch("services.canvas_models.OpenAIBackendAPI") as backend:
            backend.return_value.list_models.side_effect = RuntimeError("offline")
            source = next(item for item in list_models(refresh=True)["sources"] if item["source"] == "gpt")
            self.assertEqual(["auto"], source["text_models"])

    def test_retired_account_records_stay_out_of_pools_but_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            storage = JSONStorageBackend(Path(directory) / "accounts.json")
            archived = {"access_token": "archived-fixture", "source_type": "adobe_firefly", "status": "正常", "quota": 5}
            storage.save_accounts([archived])
            service = AccountService(storage)
            self.assertEqual([], service.list_accounts())
            self.assertEqual([], service.list_normal_tokens())
            self.assertIsNone(service.fetch_remote_info("archived-fixture"))
            with patch.object(service, "_save_cumulative_total"):
                service.add_accounts(["active-fixture"])
            self.assertIn(archived, storage.load_accounts())
            self.assertEqual(["active-fixture"], service.list_tokens())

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
                payload["task_callback"]({"provider": "gpt", "access_token": "secret", "conversation_id": "existing"})
                return {"data": [{"url": "/api/internal/images/result.png"}]}
            service = ImageTaskService(Path(directory) / "tasks.json", generation_handler=generate)
            arguments = dict(client_task_id="same", prompt="cat", model="gpt-image-2", size="auto")
            for _ in range(2):
                service.submit_generation({"id": "admin"}, **arguments)
            service.stop()
            self.assertEqual(1, len(calls))
            public = service.list_tasks({"id": "admin"}, ["same"])
            self.assertNotIn("secret", json.dumps(public))
            self.assertNotIn("upstream", json.dumps(public))
            with self.assertRaises(ValueError):
                service._stop_event.clear()
                service.submit_generation({"id": "admin"}, **{**arguments, "prompt": "different"})

    def test_restart_resumes_original_job_without_generation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tasks.json"
            path.write_text(json.dumps({"tasks": [{"id": "paid", "owner_id": "admin", "status": "running", "mode": "generate", "model": "gpt-image-2", "upstream": {"provider": "gpt", "access_token": "private", "conversation_id": "existing"}}]}))
            generate = Mock()
            service = ImageTaskService(path, generation_handler=generate)
            self.assertEqual("interrupted", service.list_tasks({"id": "admin"}, ["paid"])["items"][0]["status"])
            resumed = threading.Event()
            with patch.object(service, "_run_resume_poll", side_effect=lambda *args: resumed.set()):
                service.start()
                self.assertTrue(resumed.wait(1))
            service.stop()
            generate.assert_not_called()
            self.assertEqual("existing", service._tasks["admin:paid"]["upstream"]["conversation_id"])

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

    def test_upstream_rate_limit_is_recorded_without_blind_retry(self):
        fake_backend = Mock()
        def stream(backend, request, index, total):
            backend.task_callback({"phase": "submitting"})
            raise UpstreamHTTPError("upstream", 429, {"error": "rate limited"})
            yield
        with patch.object(account_service, "get_available_access_token", return_value="one") as select, patch.object(account_service, "get_account", return_value={"source_type": "web"}), patch.object(account_service, "mark_image_result") as mark, patch("services.protocol.conversation.OpenAIBackendAPI", return_value=fake_backend), patch("services.protocol.conversation.stream_image_outputs", side_effect=stream):
            with self.assertRaises(ImageGenerationError) as error:
                _generate_single_image(ConversationRequest(prompt="cat", model="gpt-image-2", task_callback=lambda update: None), 1, 1)
        self.assertEqual(error.exception.status_code, 429)
        self.assertEqual(select.call_count, 1)
        self.assertEqual(mark.call_args.kwargs["upstream_status"], 429)

    def test_accepted_task_can_resume_after_account_token_rotates(self):
        with tempfile.TemporaryDirectory() as directory:
            service = ImageTaskService(Path(directory) / "tasks.json")
            service._tasks["admin:paid"] = {"id": "paid", "owner_id": "admin", "status": "running", "mode": "generate", "model": "gpt-image-2", "upstream": {"provider": "gpt", "access_token": "old", "account_ref": "user-one", "conversation_id": "existing"}}
            backend = Mock()
            backend._poll_image_results.return_value = (["file"], [])
            backend.resolve_conversation_image_urls.return_value = ["https://example.invalid/result.png"]
            backend.download_image_bytes.return_value = [PNG]
            new_account = {"source_type": "web", "user_id": "user-one", "access_token": "new"}
            with patch.object(account_service, "resolve_access_token", return_value="old"), patch.object(account_service, "get_account", return_value=None), patch.object(account_service, "list_accounts", return_value=[new_account]), patch("services.openai_backend_api.OpenAIBackendAPI", return_value=backend) as create:
                service._run_resume_poll("admin:paid", dict(service._tasks["admin:paid"]), 30)
            self.assertEqual("new", create.call_args.args[0])
            result = service.list_tasks({"id": "admin"}, ["paid"])["items"][0]
            self.assertEqual("success", result["status"])
            self.assertTrue(result["data"][0]["url"].startswith("/api/internal/images/"))
            backend.close.assert_called_once()

    def test_policy_rejection_is_terminal_but_accepted_timeout_is_not(self):
        with tempfile.TemporaryDirectory() as directory:
            def generate(payload):
                payload["task_callback"]({"phase": "accepted", "provider": "gpt", "conversation_id": "existing"})
                if payload["prompt"] == "rejected":
                    raise ImageGenerationError("image_unsafe", status_code=400, code="content_policy_violation", definitive=True)
                raise TimeoutError("poll timed out")
            service = ImageTaskService(Path(directory) / "tasks.json", generation_handler=generate)
            for prompt in ("rejected", "timeout"):
                service.submit_generation({"id": "admin"}, client_task_id=prompt, prompt=prompt, model="gpt-image-2", size=None)
            service.stop()
            rejected, timeout = service.list_tasks({"id": "admin"}, ["rejected", "timeout"])["items"]
            self.assertEqual(("error", "content_policy_violation", 400), (rejected["status"], rejected["error_code"], rejected["error_status"]))
            self.assertEqual("interrupted", timeout["status"])

    def test_retired_tasks_preserve_success_and_do_not_resume_unfinished_work(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tasks.json"
            identity = {"id": "admin"}
            legacy = {"owner_id": "admin", "mode": "video", "model": "firefly-veo31", "updated_at": "2099-01-01 00:00:00", "upstream": {"provider": "adobe"}}
            url = "/api/internal/videos/old.mp4"
            original = json.dumps({"tasks": [
                {**legacy, "id": "unfinished", "status": "interrupted"},
                {**legacy, "id": "finished", "status": "success", "data": [{"url": url}]},
            ]})
            path.write_text(original, encoding="utf-8")
            service = ImageTaskService(path)
            with patch.object(service, "_run_resume_poll") as poll:
                service.start()
                with self.assertRaisesRegex(ValueError, "已移除"):
                    service.resume_poll(identity, "unfinished")
                service.stop()
            poll.assert_not_called()
            unfinished, finished = service.list_tasks(identity, ["unfinished", "finished"])["items"]
            self.assertEqual(("error", "builtin_source_removed", False), (unfinished["status"], unfinished["error_code"], unfinished["resumable"]))
            self.assertEqual([{"url": url}], finished["data"])
            self.assertEqual(original, path.read_text(encoding="utf-8"))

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
