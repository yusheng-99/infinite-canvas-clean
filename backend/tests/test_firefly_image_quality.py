from __future__ import annotations

import unittest

from services.firefly_backend_api import FireflyBackendAPI
from utils.helper import FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL, FIREFLY_GPT_IMAGE_26_MODELS


class FireflyImageQualityTests(unittest.TestCase):
    def test_gpt_image_quality_maps_to_extended_detail_levels(self):
        expected_levels = {
            "auto": 3,
            "low": 1,
            "medium": 3,
            "high": 5,
            "xhigh": 7,
            "max": 9,
        }

        for quality, expected in expected_levels.items():
            with self.subTest(quality=quality):
                body = FireflyBackendAPI._gpt_body("cat", [], (1024, 1024), quality)
                self.assertEqual(expected, body["generationSettings"]["detailLevel"])

    def test_gpt_image_quality_is_case_insensitive(self):
        body = FireflyBackendAPI._gpt_body("cat", [], (1024, 1024), " XHIGH ")
        self.assertEqual(7, body["generationSettings"]["detailLevel"])

    def test_gpt_image_26_quality_respects_adobe_level_five_limit(self):
        for model in FIREFLY_GPT_IMAGE_26_MODELS:
            for quality, expected in (("auto", 5), ("low", 1), ("medium", 3), ("high", 5), ("xhigh", 5), ("max", 5)):
                with self.subTest(model=model, quality=quality):
                    body = FireflyBackendAPI._gpt_image_version_body(model, "cat", [], None, quality)
                    self.assertEqual(expected, body["generationSettings"]["detailLevel"])

    def test_gpt_image_25_clamps_max_quality_to_supported_detail_level(self):
        body = FireflyBackendAPI._gpt_image_version_body(
            FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL,
            "cat",
            [],
            None,
            "max",
        )

        self.assertEqual(7, body["generationSettings"]["detailLevel"])


if __name__ == "__main__":
    unittest.main()
