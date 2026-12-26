import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import Mock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

DATA = tempfile.TemporaryDirectory()
with patch.dict(os.environ, CANVAS_DATA_DIR=DATA.name, STORAGE_BACKEND="json"):
    from main import create_app
    from services.config import config
    from services.firefly_browser import FireflyBrowser, HOME_URL, IMAGE_PREFIX, WorkerMessage, download_original, generator_page
    from services.firefly_web import FireflyWeb, WebJob

SETTINGS = "/api/internal/settings"
CONTROL = "/api/internal/firefly/browser"


class BrowserTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(config, "data", {"firefly_web": True, "firefly_browser": True}))
        self.enterContext(patch.object(config, "_save"))
        self.web = FireflyWeb()
        self.web.change_page("native")
        self.enterContext(patch("services.firefly_browser.firefly_web", self.web))
        self.enterContext(patch("api.internal.firefly_web", self.web))
        self.browser = FireflyBrowser()
        self.browser.supported = True
        self.browser.sync = Mock()
        self.enterContext(patch("api.internal.firefly_browser", self.browser))

    def client(self, host="127.0.0.1"):
        return self.enterContext(TestClient(create_app(background=False), base_url="http://localhost:3000", client=(host, 1234)))

    def claim(self):
        job = WebJob({"model": "firefly-gpt-image-2", "prompt": "test", "images": [], "parameters": {}}, Mock())
        self.web.jobs[job.id] = job
        self.assertEqual(job.id, self.web.poll("native", True, browser=True)["id"])
        return job

    def test_only_local_controls_and_fixed_actions(self):
        remote = self.client("192.0.2.1")
        self.assertEqual(403, remote.post(CONTROL, json={"action": "show"}).status_code)
        self.assertEqual(403, remote.post(SETTINGS, json={"firefly_browser": False}).status_code)
        client = self.client()
        self.assertEqual(403, client.post(CONTROL, headers={"Origin": "https://other.test"}, json={"action": "hide"}).status_code)
        for body in ({"action": "navigate"}, {"action": "show", "url": "https://other.test"}):
            self.assertEqual(422, client.post(CONTROL, json=body).status_code)
        with patch.object(self.browser, "_start"):
            for action, visible in (("show", True), ("hide", False)):
                result = client.post(CONTROL, json={"action": action}).json()
                self.assertEqual(visible, result["browser"]["visible"])

    def test_login_notice_requires_a_persistent_login_prompt_and_clears_on_recovery(self):
        self.browser._thread = Mock(IsAlive=True)
        with patch("services.firefly_browser.time") as clock:
            clock.monotonic.return_value = 20
            self.assertFalse(self.browser.status()["login_required"])
            self.browser._observe_login(True)
            clock.monotonic.return_value = 27
            self.assertFalse(self.browser.status()["login_required"])
            self.browser._observe_login(False)
            clock.monotonic.return_value = 50
            self.assertFalse(self.browser.status()["login_required"])
            self.browser._observe_login(True)
            clock.monotonic.return_value = 63
            self.assertFalse(self.browser.status()["login_required"])
            self.browser._observe_login(True)
            self.assertTrue(self.browser.status()["login_required"])
            clock.monotonic.return_value = 150
            self.assertFalse(self.browser.status()["login_required"])
            self.browser._observe_login(True)
            self.assertFalse(self.browser.status()["login_required"])
            self.browser._observe_login(False)
            self.browser._observe_login(True, redirect=True)
            clock.monotonic.return_value = 163
            self.assertTrue(self.browser.status()["login_required"])
            self.browser.error = "网页加载失败"
            self.assertFalse(self.browser.status()["login_required"])
            self.browser.error = ""
            self.browser._observe_login(False)
            self.assertFalse(self.browser.status()["login_required"])

    def test_mode_switch_and_unavailable_runtime(self):
        client = self.client()
        self.assertFalse(self.web.poll("external", True)["enabled"])
        self.assertFalse(self.web.status()["connected"])
        self.assertEqual(200, client.post(SETTINGS, json={"firefly_web": False}).status_code)
        self.assertFalse(client.get(SETTINGS).json()["firefly_browser"])
        self.assertEqual(409, client.post(CONTROL, json={"action": "show"}).status_code)
        self.browser.supported = False
        for settings in ({"firefly_browser": "on"}, {"firefly_browser": True}, {"firefly_web": True, "firefly_browser": True}):
            self.assertEqual(400, client.post(SETTINGS, json=settings).status_code)
        self.assertEqual(200, client.post(SETTINGS, json={"firefly_web": True}).status_code)
        self.assertTrue(self.web.poll("external", False)["enabled"])
        self.assertFalse(self.web.poll("native", True, browser=True)["enabled"])

    def test_waiting_poll_released_when_switching_to_browser(self):
        config.data["firefly_browser"] = False
        waiting = Event()
        with ThreadPoolExecutor() as pool, patch.object(self.web, "_next", side_effect=lambda: waiting.set()):
            poll = pool.submit(self.web.poll, "external", True)
            self.assertTrue(waiting.wait(2))
            self.assertEqual(200, self.client().post(SETTINGS, json={"firefly_browser": True}).status_code)
            self.assertEqual({"enabled": False}, poll.result(timeout=2))
        self.assertFalse(self.web.status()["ready"])
        self.browser.sync.assert_called_once()

    def test_busy_guard_and_navigation_do_not_reissue_started_jobs(self):
        job = self.claim()
        client = self.client()
        self.assertEqual(409, client.post(SETTINGS, json={"firefly_browser": False}).status_code)
        self.assertEqual(409, client.post(CONTROL, json={"action": "reload"}).status_code)
        self.assertEqual(200, client.post(CONTROL, json={"action": "hide"}).status_code)
        self.web.report("native", job.id, "start", b"", browser=True)
        self.web.change_page("new")
        self.assertTrue(job.done.is_set())
        self.assertFalse(job.error.definitive)
        self.assertIsNone(self.web._next())
        self.assertFalse(self.web.poll("native", True, browser=True)["enabled"])
        job.on_start.assert_called_once()

    def test_native_results_match_page_job_and_receipt(self):
        for receipt in ("", "a" * 64):
            job = self.claim()
            message = WorkerMessage(id="reply", key="test", job=job.id, action="result", data=IMAGE_PREFIX + "image", receipt=receipt)
            with patch("services.firefly_browser.download_original", return_value=b"data") as fetch:
                self.assertEqual(409, json.loads(message.reply("native"))["status"])
                self.web.report("native", job.id, "start", b"", browser=True)
                if receipt:
                    self.assertEqual(409, json.loads(message.reply("native"))["status"])
                    self.web.report("native", job.id, "accepted", b"", receipt=receipt, browser=True)
                self.assertEqual(409, json.loads(message.reply("other"))["status"])
                fetch.assert_not_called()
                for _ in range(2):
                    self.assertEqual(200, json.loads(message.reply("native"))["status"])
                fetch.assert_called_once_with(message.data)
                self.assertEqual(b"data", job.image)

    def test_download_is_discarded_if_page_changes(self):
        job = self.claim()
        self.web.report("native", job.id, "start", b"", browser=True)
        def download():
            self.web.change_page("other")
            return b"late"
        with self.assertRaises(HTTPException):
            self.web.receive_original("native", job.id, "", download)
        self.assertFalse(job.image)

    def test_generator_and_download_are_pinned_to_their_origins(self):
        self.assertTrue(generator_page(HOME_URL + "?view=grid#start"))
        for url in (HOME_URL + "-other", HOME_URL.replace(".com", ".com.evil.test"), HOME_URL.replace("https:", "http:")):
            self.assertFalse(generator_page(url))
        with patch("services.firefly_browser.requests.get", return_value=Mock(status_code=302)) as fetch:
            with self.assertRaises(HTTPException):
                download_original(IMAGE_PREFIX.rstrip("/") + ".other.test/image")
            fetch.assert_not_called()
            with self.assertRaises(HTTPException):
                download_original(IMAGE_PREFIX + "image")
            self.assertFalse(fetch.call_args.kwargs["allow_redirects"])
