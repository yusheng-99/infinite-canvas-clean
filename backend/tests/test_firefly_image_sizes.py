import unittest
from unittest.mock import Mock, patch

from services.firefly_backend_api import (
    FIREFLY_GPT_IMAGE_MODEL,
    FIREFLY_IMAGE4_MODEL,
    FireflyBackendAPI,
    FireflyImageSizeError,
    _GPT_IMAGE_SIZES,
    _parse_size,
)
from services.protocol.conversation import (
    ConversationRequest,
    ImageGenerationError,
    stream_image_outputs_with_pool,
)
from utils.helper import FIREFLY_GPT_IMAGE_25_FLARE_MODEL, FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL, FIREFLY_GPT_IMAGE_26_FLARE_MODEL, FIREFLY_GPT_IMAGE_26_SUNBURST_MODEL


GPT_MODELS = (FIREFLY_GPT_IMAGE_MODEL, FIREFLY_GPT_IMAGE_25_FLARE_MODEL, FIREFLY_GPT_IMAGE_25_SUNBURST_MODEL)
GPT_26_MODELS = (FIREFLY_GPT_IMAGE_26_FLARE_MODEL, FIREFLY_GPT_IMAGE_26_SUNBURST_MODEL)


class FireflyImageSizeTests(unittest.TestCase):
    def test_explicit_sizes_reach_both_generation_and_edit_payloads_unchanged(self):
        sizes = (
            (1024, 1024), (1536, 1024), (900, 1400), (2048, 2048),
            (2720, 1536), (3072, 2048), (2048, 3072),
            (3312, 2480), (2480, 3312),
            (3840, 2160), (2160, 3840), (2880, 2880), (3840, 1024),
        )
        for model in GPT_MODELS:
            for width, height in sizes:
                for refs in ([], [{"id": "ref-1", "usage": "subject"}]):
                    with self.subTest(model=model, size=(width, height), edit=bool(refs)):
                        if model == FIREFLY_GPT_IMAGE_MODEL:
                            body = FireflyBackendAPI._gpt_body("cat", refs, (width, height), "medium")
                        else:
                            body = FireflyBackendAPI._gpt_image_version_body(model, "cat", refs, (width, height))
                        self.assertEqual({"width": width, "height": height}, body["size"])
                        self.assertEqual(refs, body["referenceBlobs"])

    def test_every_legacy_gpt_preset_stays_within_adobe_limits(self):
        for tier, ratios in _GPT_IMAGE_SIZES.items():
            for ratio, expected in ratios.items():
                with self.subTest(tier=tier, ratio=ratio):
                    body = FireflyBackendAPI._third_party_body(
                        f"firefly-gpt-image-{tier.lower()}-{ratio}", "cat", [], (1024, 1024),
                    )
                    width, height = body["size"]["width"], body["size"]["height"]
                    self.assertEqual(expected, (width, height))
                    self.assertLessEqual(max(width, height), 3840)
                    self.assertLessEqual(width * height, 8_294_400)
                    self.assertEqual(0, width % 16)
                    self.assertEqual(0, height % 16)

    def test_gpt_limits_reject_edge_and_area_overflow_independently(self):
        for model in GPT_MODELS:
            for size in ("3856x1024", "1024x3856", "3072x3072", "4096x4096", "6144x4096"):
                with self.subTest(model=model, size=size):
                    with self.assertRaisesRegex(FireflyImageSizeError, "3840px.*8,294,400"):
                        _parse_size(size, model)
            for size in ("3840x2160", "2160x3840", "2880x2880"):
                self.assertEqual(tuple(map(int, size.split("x"))), _parse_size(size, model))

    def test_invalid_edit_size_fails_before_upload_or_submission(self):
        backend = object.__new__(FireflyBackendAPI)
        backend._upload_references = Mock()
        backend._post_json = Mock()
        for model in GPT_MODELS:
            with self.subTest(model=model):
                with self.assertRaises(FireflyImageSizeError):
                    backend.generate_image("cat", images=["reference"], size="3072x3072", model=model)
        backend._upload_references.assert_not_called()
        backend._post_json.assert_not_called()

    def test_custom_size_is_preserved_through_generation_entry_point(self):
        backend = object.__new__(FireflyBackendAPI)
        backend.progress_callback = None
        backend._upload_references = Mock(return_value=[{"id": "ref-1", "usage": "subject"}])
        response = Mock(headers={})
        response.json.return_value = {"outputs": [{"image": {"presignedUrl": "https://test.invalid/image.png"}}]}
        backend._post_json = Mock(return_value=response)
        backend._download_images = Mock(return_value=[b"image"])
        for model in GPT_MODELS:
            with self.subTest(model=model):
                self.assertEqual([b"image"], backend.generate_image(
                    "cat", images=["reference"], size="3312x2480", model=model,
                ))
                body = backend._post_json.call_args.args[1]
                self.assertEqual({"width": 3312, "height": 2480}, body["size"])
                self.assertEqual("4K", body["outputResolution"])

    def test_invalid_size_returns_400_before_reserving_an_account_for_single_or_parallel_jobs(self):
        with patch("services.protocol.conversation.account_service.get_available_access_token") as get_token:
            for model in GPT_MODELS:
                for count in (1, 3):
                    with self.subTest(model=model, count=count):
                        request = ConversationRequest(model=model, prompt="cat", size="3072x3072", n=count)
                        with self.assertRaises(ImageGenerationError) as raised:
                            list(stream_image_outputs_with_pool(request))
                        self.assertEqual(400, raised.exception.status_code)
                        self.assertEqual("invalid_image_size", raised.exception.code)
                        self.assertEqual("size", raised.exception.param)
            get_token.assert_not_called()

    def test_non_gpt_models_keep_their_existing_size_rules(self):
        self.assertEqual((4096, 4096), _parse_size("4096x4096", "firefly-nano-banana2"))
        self.assertEqual((4096, 4096), _parse_size("4096x4096", FIREFLY_IMAGE4_MODEL))
        body = FireflyBackendAPI._third_party_body(
            "firefly-nano-banana2-4k-16x9", "cat", [], (3840, 2160),
        )
        self.assertEqual({"width": 3840, "height": 2160}, body["size"])
        self.assertEqual("nano-banana-3", body["modelVersion"])
        self.assertEqual({"width": 4096, "height": 4096}, FireflyBackendAPI._image4_body("cat", (4096, 4096))["size"])

    def test_auto_size_still_omits_gpt_25_dimensions(self):
        for model in GPT_MODELS[1:]:
            self.assertIsNone(_parse_size("auto", model))
            body = FireflyBackendAPI._gpt_image_version_body(model, "cat", [], None)
            self.assertNotIn("size", body)
            self.assertNotIn("outputResolution", body)

    def test_gpt_26_validates_adobe_limits_without_resizing(self):
        for model in GPT_26_MODELS:
            for size in ("480x1376", "1376x480", "2048x2048", "3312x2480", "3840x2160", "2160x3840", "2880x2880"):
                with self.subTest(model=model, size=size):
                    self.assertEqual(tuple(map(int, size.split("x"))), _parse_size(size, model))
            for size in ("464x1536", "512x1024", "900x1400", "480x1504", "3840x1024", "3072x3072", "3856x1024"):
                with self.subTest(model=model, size=size), self.assertRaises(FireflyImageSizeError):
                    _parse_size(size, model)
            self.assertIsNone(_parse_size("auto", model))

    def test_gpt_26_generation_and_reference_edit_use_discovered_model_versions(self):
        backend = object.__new__(FireflyBackendAPI)
        backend.progress_callback = None
        backend._upload_references = Mock(side_effect=lambda images, prompt: [{"id": "ref-1", "usage": "subject"}] if images else [])
        response = Mock(headers={})
        response.json.return_value = {"outputs": [{"image": {"presignedUrl": "https://test.invalid/image.png"}}]}
        backend._post_json = Mock(return_value=response)
        backend._download_images = Mock(return_value=[b"image"])
        for model, version in ((GPT_26_MODELS[0], "gpt-image-2.6-star-swirl"), (GPT_26_MODELS[1], "gpt-image-2.6-aurora")):
            for images in ([], ["reference"]):
                with self.subTest(model=model, edit=bool(images)):
                    self.assertEqual([b"image"], backend.generate_image("cat", images=images, size="3312x2480", quality="max", model=model))
                    url, body = backend._post_json.call_args.args[:2]
                    self.assertTrue(url.endswith("/v2/3p-images/generate-async"))
                    self.assertEqual(("gpt-image", version), (body["modelId"], body["modelVersion"]))
                    self.assertEqual({"width": 3312, "height": 2480}, body["size"])
                    self.assertEqual(5, body["generationSettings"]["detailLevel"])
                    self.assertEqual(bool(images), bool(body["referenceBlobs"]))
            body = backend._gpt_image_version_body(model, "cat", [], None)
            self.assertNotIn("size", body)
            self.assertNotIn("outputResolution", body)

    def test_gpt_26_rejects_invalid_size_before_reference_upload(self):
        backend = object.__new__(FireflyBackendAPI)
        backend._upload_references = Mock()
        backend._post_json = Mock()
        for model in GPT_26_MODELS:
            with self.assertRaises(FireflyImageSizeError):
                backend.generate_image("cat", images=["reference"], size="480x1504", model=model)
        backend._upload_references.assert_not_called()
        backend._post_json.assert_not_called()


if __name__ == "__main__":
    unittest.main()
