import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

DATA = tempfile.TemporaryDirectory()
with patch.dict(os.environ, CANVAS_DATA_DIR=DATA.name, STORAGE_BACKEND="json"):
    from main import create_app
    from services import pose_library

URL = "/api/internal/poses"
FRONT = {"id": "full_P001_front", "体系": "全身单人・标准系", "姿势编号": "P001", "姿势名称": "站立", "角度": "正面", "分类": "站姿"}


class PoseLibraryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(pose_library, "LIBRARY", self.root))
        self.client = self.enterContext(TestClient(create_app(background=False), base_url="http://localhost:3000"))

    def index(self, rows):
        path = self.root / "data" / "pose-zh.json"
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(rows), encoding="utf-8")

    def test_series_numbers_are_independent_and_only_real_angles_appear(self):
        self.index([{**FRONT, "id": "full_P001_high", "角度": "俯视"}, FRONT,
                    {**FRONT, "id": "half_P001_front", "体系": "上半身单人"}])
        groups = self.client.get(URL).json()["items"]
        self.assertEqual([group["id"] for group in groups], ["full_P001", "half_P001"])
        self.assertEqual([v["angle"] for v in groups[0]["views"]], ["正面", "俯视"])
        self.assertEqual(len(groups[1]["views"]), 1)
        self.assertEqual(self.client.get(URL, headers={"Origin": "https://elsewhere.example"}).status_code, 403)

    def test_files_require_indexed_id_and_known_variant(self):
        self.index([FRONT])
        for variant, folder, ext, mime in [
            ("preview", "thumbs", "jpg", "image/jpeg"), ("original", "img", "png", "image/png"),
            ("depth-preview", "thumbs/depth", "webp", "image/webp"), ("depth", "img/depth", "webp", "image/webp"),
        ]:
            url = f"{URL}/full_P001_front/{variant}"
            self.assertEqual(self.client.get(url).status_code, 404)
            path = self.root / folder / f"full_P001_front.{ext}"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(variant.encode())
            result = self.client.get(url)
            self.assertEqual(result.content, variant.encode())
            self.assertEqual(result.headers["content-type"], mime)
            self.assertEqual(result.headers["cache-control"], "private, no-cache")
            self.assertEqual(self.client.get(url, headers={"If-None-Match": result.headers["etag"]}).status_code, 304)
        (self.root / "img" / "other.png").write_bytes(b"other")
        self.assertEqual(self.client.get(f"{URL}/other/original").status_code, 404)
        self.assertEqual(self.client.get(f"{URL}/full_P001_front/unknown").status_code, 404)
        self.assertEqual(self.client.get(f"{URL}/full_P001_front/depth", headers={"Sec-Fetch-Site": "cross-site"}).status_code, 403)

    def test_missing_and_invalid_catalog_do_not_expose_paths(self):
        self.assertEqual(self.client.get(URL).status_code, 404)
        for rows in [[{**FRONT, "id": "../other"}], [FRONT, FRONT], [{**FRONT, "姿势名称": None}], []]:
            self.index(rows)
            response = self.client.get(URL)
            self.assertEqual(response.status_code, 503)
            self.assertNotIn(str(self.root), response.json()["error"]["message"])
