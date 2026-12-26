import io
import json
from concurrent.futures import ThreadPoolExecutor
import tempfile
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch

from fastapi import HTTPException
from PIL import Image

from services import workspace_db as db, workspace_storage as storage


def project(key):
    return {"id": key, "title": key, "createdAt": "2026-01-01", "updatedAt": "2026-01-02",
            "nodes": [{"id": "a", "type": "image", "metadata": {"storageKey": "image:a", "content": "a", "model": "test", "references": ["image:ref"]}}],
            "connections": []}


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        state = root / "state"
        state.mkdir()
        self.enterContext(patch.multiple(db, STATE_DIR=state, DATABASE=state / "workspace.sqlite3"))
        self.enterContext(patch.multiple(storage, STATE_DIR=state, META_FILE=state / "_workspace_meta.json",
                                        IMAGES_DIR=root / "images", RECYCLE_DIR=root / "recycle",
                                        THUMBNAILS_DIR=root / "thumbnails", VIDEOS_DIR=root / "videos",
                                        FILES_DIR=root / "files", AUDIO_DIR=root / "audio"))
        self.source = state / "canvas_store.json"
        self.source.write_text(json.dumps({"state": {"projects": [project("first")], "deletedProjects": []}}))

    def test_thumbnail_lazy_read_replacement_and_deletion(self):
        def upload(size):
            data = io.BytesIO()
            Image.new("RGB", size).save(data, format="PNG")
            return storage.save_media("image:preview", data.getvalue(), "image/png")

        saved = upload((1536, 864))
        self.assertEqual((saved["width"], saved["height"]), (1536, 864))
        path, mime = storage.get_thumbnail_path("image:preview")
        self.assertEqual(mime, "image/webp")
        with Image.open(path) as preview:
            self.assertEqual(preview.size, (768, 432))
        path.unlink()
        with patch.object(storage, "_image_meta_and_thumbnail", wraps=storage._image_meta_and_thumbnail) as render:
            with ThreadPoolExecutor(4) as pool:
                paths = list(pool.map(storage.get_thumbnail_path, ["image:preview"] * 4))
            self.assertEqual(paths, [(path, mime)] * 4)
            render.assert_called_once()
        upload((400, 600))
        self.assertFalse(path.exists())
        self.assertEqual(storage.get_thumbnail_path("image:preview"), storage.get_media_path("image:preview"))
        upload((900, 450))
        self.assertEqual(storage.delete_media(["image:preview"]), 1)
        self.assertFalse(path.exists())
        with self.assertRaises(HTTPException) as error:
            storage.get_thumbnail_path("image:preview")
        self.assertEqual(error.exception.status_code, 404)

    def test_delete_during_lazy_thumbnail_cannot_leave_an_orphan(self):
        data = io.BytesIO()
        Image.new("RGB", (900, 600)).save(data, format="PNG")
        storage.save_media("image:race", data.getvalue(), "image/png")
        thumbnail, _ = storage.get_thumbnail_path("image:race")
        thumbnail.unlink()
        rendering = Event()
        deleting = Event()
        render = storage._image_meta_and_thumbnail

        def pause(content):
            rendering.set()
            self.assertTrue(deleting.wait(3))
            return render(content)

        def remove():
            deleting.set()
            return storage.delete_media(["image:race"])

        with patch.object(storage, "_image_meta_and_thumbnail", side_effect=pause), ThreadPoolExecutor(2) as pool:
            pending = pool.submit(storage.get_thumbnail_path, "image:race")
            self.assertTrue(rendering.wait(3))
            removed = pool.submit(remove)
            pending.result(timeout=5)
            self.assertEqual(removed.result(timeout=5), 1)
        self.assertFalse(thumbnail.exists())

    def test_import_is_atomic_and_once(self):
        source_bytes = self.source.read_bytes()
        history = db.STATE_DIR / "video_generation_logs.json"
        history.write_text("{")
        with self.assertRaises(HTTPException):
            db.list_canvases()
        history.write_text('{"items":{"v":{"id":"v"}}}')
        self.assertEqual(len(db.list_canvases()["projects"]), 1)
        self.assertTrue(db.history_item(db.VIDEOS, "v")["exists"])
        db.remove_history(db.VIDEOS, ["v"])
        self.assertFalse(db.history_item(db.VIDEOS, "v")["exists"])
        self.assertEqual(self.source.read_bytes(), source_bytes)

    def test_writes_do_not_replace_siblings_or_revive_deleted_projects(self):
        first = db.get_canvas("first")
        revision = first["summary"]["revision"]
        db.write_canvases([{"project": project("second"), "expected_revision": None}])
        saved = {**first["project"], "title": "new", "updatedAt": "2026-02-01"}
        db.write_canvases([{"project": saved, "expected_revision": revision}])
        self.assertEqual(db.generated_images(6)["items"][0]["createdAt"], db._millis("2026-01-02"))
        self.assertEqual(len(db.list_canvases()["projects"]), 2)
        with self.assertRaises(HTTPException) as conflict:
            db.write_canvases([{"project": project("rollback"), "expected_revision": None},
                               {"project": first["project"], "expected_revision": revision}])
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual(len(db.list_canvases()["projects"]), 2)
        latest = db.get_canvas("first")["summary"]["revision"]
        db.write_canvases([{"project": {"id": "first", "deletedAt": "2026-03-01"}, "expected_revision": latest}])
        with self.assertRaises(HTTPException):
            db.write_canvases([{"project": saved, "expected_revision": latest}])

    def test_task_index_tracks_partial_results_and_only_real_canvas_tasks(self):
        task = {"source": "adobe", "ids": ["old-task"]}
        image = {"id": "img", "createdAt": 200, "images": [{"id": "one", "storageKey": "image:a"}],
                 "imageCount": 2, "tasks": {"1": task}, "status": "成功", "config": {"apiKey": "fake-secret"}}
        db.save_history(db.IMAGES, "img", image, None)
        db.save_history(db.VIDEOS, "clip", {"id": "clip", "createdAt": 300, "status": "成功", "task": {"id": "done"}}, None)
        canvas = project("running")
        canvas["nodes"].extend([
            {"id": "run", "type": "image", "metadata": {"status": "loading", "imageTask": task}},
            {"id": "root", "type": "image", "metadata": {"status": "loading", "model": "test", "isBatchRoot": True}},
            {"id": "upload", "type": "image", "metadata": {"status": "success", "content": "image:a"}},
        ])
        db.write_canvases([{"project": canvas, "expected_revision": None}])
        result = db.task_page(1, 1, "")
        self.assertEqual({"failed": 1, "success": 1, "running": 1}, result["counts"])
        self.assertEqual("run", result["items"][0]["nodeId"])
        self.assertEqual({"running": 1}, db.task_page(1, 10, "", " RunnING ")["counts"])
        self.assertEqual({}, db.task_page(1, 10, "", "fake-secret")["counts"])
        self.assertFalse(db.task_page(2, 1, "")["items"][0]["canQuery"])
        failed, = db.task_page(1, 10, "failed")["items"]
        self.assertEqual((1, 2, True), (failed["completed"], failed["total"], failed["canQuery"]))
        self.assertNotIn("fake-secret", json.dumps(failed))
        db.remove_history(db.IMAGES, ["img"])
        revision = db.get_canvas("running")["summary"]["revision"]
        db.write_canvases([{"project": {"id": "running", "deletedAt": "2026-02-01"}, "expected_revision": revision}])
        self.assertEqual({"success": 1}, db.task_page(1, 10, "")["counts"])

    def test_adding_task_index_does_not_reimport_or_change_records(self):
        db.save_history(db.VIDEOS, "clip", {"id": "clip", "status": "失败", "task": {"id": "pending"}}, None)
        first = db.get_canvas("first")
        with db.connection(write=True) as connection:
            connection.execute("DROP TABLE generation_tasks")
            connection.execute("PRAGMA user_version=1")
        self.source.write_text("not read again")
        found, = db.task_page(1, 10, "")["items"]
        self.assertEqual("clip", found["id"])
        self.assertTrue(found["canQuery"])
        self.assertEqual(first, db.get_canvas("first"))

    def test_pan_is_independent_and_cannot_revive_a_project(self):
        first = db.get_canvas("first")
        revision = first["summary"]["revision"]
        move = {"id": "first", "viewport": {"x": -100, "y": 120, "k": 0.35}}
        db.write_canvases([move])
        result = db.get_canvas("first")
        self.assertEqual(result["project"]["viewport"], move["viewport"])
        self.assertEqual(first["summary"], result["summary"])
        self.assertEqual(first["project"]["nodes"], result["project"]["nodes"])
        db.write_canvases([{"project": {"id": "first", "deletedAt": "2026-03-01"}, "expected_revision": revision}])
        with self.assertRaises(HTTPException):
            db.write_canvases([move])

    def test_stale_sync_does_not_replace_current_edits(self):
        snapshot = db.canvas_snapshot()
        first = db.get_canvas("first")
        db.replace_canvases(snapshot["value"], snapshot["revision"])
        self.assertEqual(first, db.get_canvas("first"))
        db.write_canvases([{"project": project("added"), "expected_revision": None}])
        with self.assertRaises(HTTPException):
            db.replace_canvases(snapshot["value"], snapshot["revision"])
        self.assertEqual(len(db.list_canvases()["projects"]), 2)

    def test_media_conflict_and_stale_asset_list_do_not_overwrite_existing_files(self):
        storage.save_media("file:test", b"first", overwrite=False)
        with self.assertRaises(HTTPException):
            storage.save_media("file:test", b"after", overwrite=False)
        self.assertEqual(storage.get_media_path("file:test")[0].read_bytes(), b"first")
        storage.set_state("asset_store", '{"state":{"assets":[{"id":"a"}]}}', "")
        with self.assertRaises(HTTPException):
            storage.set_state("asset_store", '{"state":{"assets":[]}}', "")
        self.assertEqual(json.loads(storage.get_state("asset_store")["value"])["state"]["assets"], [{"id": "a"}])

    def test_history_paging_revision_and_protection(self):
        for index in range(35):
            key = str(index)
            db.save_history(db.IMAGES, key, {"id": key, "prompt": "Photo", "createdAt": index, "revision": "1",
                                             "images": [{"storageKey": "image:b"}]}, None)
        result = db.history_page(db.IMAGES, 2, 30, "phO", False, False)
        self.assertEqual(result["total"], 35)
        self.assertEqual([v["id"] for v in result["items"]], ["4", "3", "2", "1", "0"])
        with self.assertRaises(HTTPException):
            db.save_history(db.IMAGES, "1", {"id": "1"}, "stale")
        db.remove_history(db.IMAGES, [str(i) for i in range(35)])
        with db.connection() as conn:
            self.assertEqual(conn.execute("SELECT key FROM kept_media").fetchall(), [("image:b",)])

    def test_recovery_does_not_depend_on_one_tab(self):
        import os
        storage.mark_migrated()
        storage.IMAGES_DIR.mkdir()
        for key in ("a", "ref", "unused"):
            file = storage.IMAGES_DIR / f"{key}.png"
            file.write_bytes(b"example")
            os.utime(file, (1, 1))
        assets = db.STATE_DIR / "asset_store.json"
        assets.write_text("{")
        with self.assertRaises(HTTPException):
            storage.cleanup_media("image", [])
        self.assertEqual(len(list(storage.IMAGES_DIR.iterdir())), 3)
        assets.write_text('{"state":{"assets":[]}}')
        self.assertEqual(storage.cleanup_media("image", []), 1)
        self.assertEqual(storage.get_media_path("image:unused")[0].read_bytes(), b"example")
