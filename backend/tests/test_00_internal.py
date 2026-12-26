from __future__ import annotations

import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
from contextlib import nullcontext
import unittest
from unittest.mock import Mock, patch

# Every check uses isolated data and fake upstream calls.
DATA = tempfile.TemporaryDirectory()
os.environ["CANVAS_DATA_DIR"] = DATA.name
os.environ["STORAGE_BACKEND"] = "json"
from fastapi.testclient import TestClient
from PIL import Image
from main import create_app
from services.account_service import AccountService, account_service
from services.canvas_models import list_models
from services.config import DATA_DIR, config
from services.image_task_service import ImageTaskService
from services.firefly_backend_api import FireflyError

MODEL = "firefly-gpt-image-2"
REQUEST = {"client_task_id": "batch", "source": "adobe", "model": MODEL, "prompt": "cat"}
ACCOUNT = {"source_type": "adobe_firefly", "user_id": "user1", "access_token": "fake-access", "x_arp_session_id": "fake-session"}


def accounts(*rows):
    return AccountService(Mock(load_accounts=Mock(return_value=list(rows))))


buffer = io.BytesIO()
Image.new("RGBA", (2, 2)).save(buffer, format="PNG")
PNG = buffer.getvalue()
IMAGE = "data:image/png;base64," + base64.b64encode(PNG).decode()


class InternalAPITests(unittest.TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(create_app(background=False), base_url="http://localhost:3000"))
        self.enterContext(patch("api.internal.check_request"))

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
        pool = accounts({**ACCOUNT, "password": "fake-password"})
        with patch("api.accounts.account_service", pool):
            result = self.client.get("/api/internal/accounts")
        item = result.json()["items"][0]
        self.assertTrue(item["id"].startswith("account_"))
        self.assertEqual(set(item), {"id", "email", "status", "image_inflight"})
        self.assertNotIn("fake-", result.text)

    def test_account_actions_resolve_ids_only_on_server(self):
        pool = accounts(ACCOUNT)
        with patch("api.accounts.account_service", pool):
            key = self.client.get("/api/internal/accounts").json()["items"][0]["id"]
            response = self.client.request("DELETE", "/api/internal/accounts", json={"ids": [key]})
        self.assertEqual({"items": []}, response.json())
        pool.storage.save_accounts.assert_called_once_with([])

    def test_batch_15_is_split_into_single_image_tasks(self):
        def queued(identity, key, payload):
            return {"id": key, "status": "queued"}

        with patch("api.internal.image_task_service.submit_image", side_effect=queued) as submit:
            request = {**REQUEST, "n": 15, "size": "3840x2160"}
            result = self.client.post("/api/internal/images/generations", json=request)
            self.assertEqual(200, result.status_code, result.text)
            self.assertEqual([f"batch-{i}" for i in range(15)], [item["id"] for item in result.json()["items"]])
            payload = submit.call_args.args[2]
            self.assertEqual("3840x2160", payload["size"])
            self.assertNotIn("n", payload)
            result = self.client.post("/api/internal/images/generations", json={**request, "n": 16})
            self.assertEqual(422, result.status_code)
            self.assertEqual(15, submit.call_count)

    def test_wrong_model_and_retired_source_reject_before_selection(self):
        with patch("api.internal.image_task_service.submit_image") as submit:
            for override, expected in (({"model": "other"}, 400), ({"source": "gpt"}, 422), ({"size": "4096x4096"}, 400)):
                result = self.client.post("/api/internal/images/generations", json={**REQUEST, **override})
                self.assertEqual(expected, result.status_code)
            submit.assert_not_called()

    def test_reference_edit_mask_and_limits(self):
        payload = {**REQUEST, "images": [IMAGE]}
        with patch("api.internal.image_task_service.submit_image", return_value={"id": "edit-0", "status": "queued"}) as submit:
            response = self.client.post("/api/internal/images/edits", json=payload)
            self.assertEqual(200, response.status_code, response.text)
            self.assertEqual(PNG, submit.call_args.args[2]["images"][0][0])
            for values in ({"images": [IMAGE] * 11}, {"mask": IMAGE}, {"model": "firefly-image-4"}):
                response = self.client.post("/api/internal/images/edits", json={**payload, **values})
                self.assertEqual(400, response.status_code)
            submit.assert_called_once()

    def test_no_internal_text_generation_or_anonymous_fallback(self):
        result = self.client.post("/api/internal/text", json={"source": "gpt", "input": "hello"})
        self.assertEqual(405, result.status_code)
        with self.assertRaisesRegex(ValueError, "可用的 Firefly"):
            with accounts().image_slot():
                self.fail("没有账号时不应启动生成")

    def test_task_query_hides_upstream_and_result_files_reject_cross_origin(self):
        path = Path(DATA.name) / "videos/test.mp4"
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(b"fake-video")
        self.assertEqual(403, self.client.get("/api/internal/videos/test.mp4", headers={"Origin": "https://other.test"}).status_code)
        self.assertEqual(b"fake-video", self.client.get("/api/internal/videos/test.mp4").content)
        self.assertEqual(404, self.client.get("/api/internal/videos/unknown.mp4").status_code)
        result = self.client.get("/api/internal/tasks?ids=unknown")
        self.assertEqual(["unknown"], result.json()["missing_ids"])
        self.assertNotIn("access_token", result.text)

    def test_new_image_and_thumbnail_are_readable_through_internal_origin(self):
        from services.image_storage_service import image_storage_service
        stored = image_storage_service.save(PNG, "/api/internal")
        response = self.client.get(stored.url)
        self.assertEqual(200, response.status_code)
        self.assertEqual(PNG, response.content)
        thumbnail = self.client.get(stored.url.replace("/images/", "/image-thumbnails/"))
        self.assertEqual(200, thumbnail.status_code)
        self.assertTrue(thumbnail.headers["content-type"].startswith("image/"))

    def test_task_errors_and_old_logs_redact_known_credentials(self):
        private = {"access_token": "secret-access-token-value", "firefly_cookie": "private-cookie-value", "source_type": "adobe_firefly"}
        task = {"id": "1", "status": "error", "error": "bad secret-access-token-value and private-cookie-value"}
        with patch.object(account_service, "secrets", return_value=accounts(private).secrets()), patch("api.internal.image_task_service.list_tasks", return_value={"items": [task], "missing_ids": []}), patch("api.internal.log_service.list", return_value=[{"detail": {"error": "bad secret-access-token-value and private-cookie-value"}}]):
            for path in ("/api/internal/tasks?ids=1", "/api/internal/logs"):
                text = self.client.get(path).text
                self.assertNotIn("secret-access-token-value", text)
                self.assertNotIn("private-cookie-value", text)

    def test_task_center_is_read_only_paged_and_redacted(self):
        from services import workspace_db
        log = {"id": "partial", "status": "失败", "title": "Marker", "imageCount": 1, "images": [],
               "tasks": {"0": {"source": "adobe", "ids": ["private-id"]}},
               "config": {"apiKey": "private-value"}}
        workspace_db.save_history(workspace_db.IMAGES, log["id"], log, None)
        self.addCleanup(workspace_db.remove_history, workspace_db.IMAGES, [log["id"]])
        state = {"id": "private-id", "status": "interrupted", "error": "查询异常 fake-access", "data": [{"url": "private-url"}]}
        with patch.object(account_service, "secrets", return_value={"fake-access"}), patch(
            "api.internal.image_task_service.list_tasks", return_value={"items": [state]}
        ) as lookup, patch("api.internal.image_task_service.resume_poll") as resume:
            endpoint = "/api/internal/storage/tasks"
            response = self.client.get(endpoint, params={"q": "marker", "status": "failed", "size": 1})
            self.assertEqual(200, response.status_code, response.text)
            task, = response.json()["items"]
            self.assertTrue(task["canQuery"])
            self.assertIn("查询异常", task["error"])
            self.assertNotIn("private-", response.text)
            self.assertNotIn("fake-access", response.text)
            lookup.assert_called_once()
            resume.assert_not_called()
            self.assertEqual(422, self.client.get(endpoint + "?size=51").status_code)
            self.assertEqual(422, self.client.get(endpoint + "?status=other").status_code)
            self.assertEqual(403, self.client.get(endpoint, headers={"Origin": "https://other.test"}).status_code)

    def test_task_flags_remain_boolean(self):
        task = {"id": "example", "status": "error", "resumable": False}
        with patch("api.internal.image_task_service.list_tasks", return_value={"items": [task]}):
            result = self.client.get("/api/internal/tasks?ids=example").json()["items"][0]
        self.assertIs(result["resumable"], False)

    def test_unknown_api_never_serves_canvas_html_and_no_external_api(self):
        for path in ("/v1/models", "/v1/images/generations", "/api/unknown", "/api/internal/auth/users"):
            result = self.client.get(path)
            self.assertEqual(404, result.status_code)
            self.assertIn("application/json", result.headers["content-type"])
        self.assertTrue(DATA_DIR.is_relative_to(Path(DATA.name)))

    def test_unexpected_internal_error_returns_json_without_exposing_details(self):
        with patch("api.internal.list_models", side_effect=RuntimeError("sensitive upstream detail")), patch("utils.log.logger.error") as log:
            response = self.client.get("/api/internal/models")
        log.assert_called_once()
        self.assertEqual(500, response.status_code)
        self.assertEqual("application/json", response.headers["content-type"])
        self.assertNotIn("sensitive upstream detail", response.text)


class ModelPoolTests(unittest.TestCase):
    def test_models_depend_on_available_firefly_accounts_or_web_mode(self):
        for web, ready in ((False, False), (True, False), (False, True)):
            with self.subTest(web=web, ready=ready), patch.dict(config.data, firefly_web=web), patch.object(
                account_service, "list_accounts", return_value=[{"status": "正常" if ready else "需更新凭据"}]
            ):
                source, = list_models()["sources"]
                self.assertEqual("adobe", source["source"])
                self.assertEqual(web or ready, MODEL in source["image_models"])
                self.assertEqual(int(ready), source["available_accounts"])
                self.assertEqual([], source["video_models"])
                self.assertEqual([], source["text_models"])

    def test_retired_account_records_stay_out_of_pools_but_preserved(self):
        retired = {"source_type": "web", "user_id": "old", "access_token": "dummy"}
        pool = accounts(retired, ACCOUNT)
        item, = pool.list_accounts()
        pool.delete_accounts([item["id"]])
        pool.storage.save_accounts.assert_called_once_with([retired])

    def test_pool_excludes_unavailable_accounts_and_tracks_inflight(self):
        pool = accounts(ACCOUNT, {**ACCOUNT, "user_id": "other", "x_arp_session_id": ""})
        with pool.image_slot() as (key, _):
            self.assertEqual([key], [item["id"] for item in pool.list_accounts() if item["image_inflight"] == 1])
        self.assertFalse(any(item["image_inflight"] for item in pool.list_accounts()))

    def test_invalid_account_does_not_fall_back_to_another_account(self):
        pool = accounts(ACCOUNT)
        with self.assertRaisesRegex(ValueError, "原 Firefly"):
            with pool.image_slot("unknown"):
                self.fail("查询原结果不能换用其他账号")


class DurableTaskTests(unittest.TestCase):
    identity = {"id": "admin"}
    payload = {"prompt": "cat", "model": MODEL, "images": []}

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = root / "tasks.json"
        self.enterContext(patch.dict(config.data, firefly_web=False))
        self.slot = self.enterContext(patch.object(account_service, "image_slot", return_value=nullcontext(("account", {}))))
        self.generate = self.enterContext(patch("services.image_task_service.generate_image", return_value=[{"url": "/ok.png"}]))
        self.enterContext(patch.object(ImageTaskService, "_log_call"))
        self.enterContext(patch.object(ImageTaskService, "_start_worker", lambda _, target, args, name: target(*args)))
        self.service = ImageTaskService(self.path)

    def test_dedupe_fingerprint_and_public_results(self):
        result = self.service.submit_image(self.identity, "once", self.payload)
        self.assertEqual("success", result["status"])
        self.assertNotIn("upstream", result)
        self.assertNotIn("fingerprint", result)
        self.assertEqual(result, self.service.submit_image(self.identity, "once", self.payload))
        with self.assertRaisesRegex(ValueError, "参数不同"):
            self.service.submit_image(self.identity, "once", {**self.payload, "prompt": "dog"})
        self.generate.assert_called_once()
        self.assertEqual(["once"], self.service.list_tasks({"id": "other"}, ["once"])["missing_ids"])

    def interrupt(self, accepted):
        def timeout(key, account, payload, url, update, stop):
            update({"phase": "poll" if accepted else "submitting", "account_ref": "account",
                    "result_url": "https://example.invalid/result" if accepted else ""})
            raise FireflyError("timeout", retryable=True)

        self.generate.side_effect = timeout
        result = self.service.submit_image(self.identity, "original", self.payload)
        self.assertEqual(("interrupted", accepted), (result["status"], result["resumable"]))
        self.assertFalse(result.get("retryable"))
        self.generate.side_effect = None

    def test_restart_resumes_original_job_without_generation(self):
        self.interrupt(True)
        service = ImageTaskService(self.path)
        service.start()
        service.start()
        self.assertEqual(2, self.generate.call_count)
        self.assertEqual(({}, "https://example.invalid/result"), self.generate.call_args.args[2:4])
        self.assertEqual("success", service.list_tasks(self.identity, ["original"])["items"][0]["status"])

    def test_unknown_submission_never_auto_recreates_task(self):
        self.interrupt(False)
        service = ImageTaskService(self.path)
        service.start()
        with self.assertRaisesRegex(ValueError, "没有可查询"):
            service.resume_poll(self.identity, "original")
        service.submit_image(self.identity, "original", self.payload)
        self.generate.assert_called_once()

    def test_upstream_rate_limit_is_recorded_without_blind_retry(self):
        self.generate.side_effect = FireflyError("limited", status=429, retryable=True, retry_after=15)
        result = self.service.submit_image(self.identity, "limit", self.payload)
        self.assertEqual(("error", 429, True, 15), tuple(result[k] for k in ("status", "error_status", "retryable", "retry_after")))
        self.generate.assert_called_once()

    def test_resume_uses_original_account_reference(self):
        self.interrupt(True)
        result = self.service.resume_poll(self.identity, "original")
        self.slot.assert_called_with("account")
        self.assertEqual("success", result["status"])
        self.assertNotIn("example.invalid", json.dumps(result))

    def test_policy_rejection_is_terminal_but_accepted_timeout_is_not(self):
        self.generate.side_effect = FireflyError("rejected", status=451, definitive=True)
        result = self.service.submit_image(self.identity, "blocked", self.payload)
        self.assertEqual(("error", 451, False), (result["status"], result["error_status"], result["resumable"]))
        self.interrupt(True)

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
            with patch.object(service, "_run_task") as poll:
                service.start()
                with self.assertRaisesRegex(ValueError, "没有可查询"):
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
