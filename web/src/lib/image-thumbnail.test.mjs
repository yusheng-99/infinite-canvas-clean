import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";
import { thumbnailDimensions } from "./image-thumbnail.ts";

registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) specifier = new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href;
    return nextResolve(specifier, context);
} });
const { resolveImageThumbnail, getImageBlob, setImageBlob, deleteStoredImages } = await import("../services/image-storage.ts");

test("缩略图保持比例、不放大小图，相同键复用后端缩略图地址", async (t) => {
    assert.deepEqual(thumbnailDimensions(3840, 2160), { width: 768, height: 432 });
    assert.deepEqual(thumbnailDimensions(400, 600), { width: 400, height: 600 });
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("original", { headers: { "Content-Type": "image/png" } }));
    const results = await Promise.all([resolveImageThumbnail("image:test", "original-url"), resolveImageThumbnail("image:test", "other")]);
    assert.equal(results[0], results[1]);
    assert.equal(results[0], "/api/internal/storage/thumbnail/image%3Atest");
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(await (await getImageBlob("image:test")).text(), "original");
    assert.equal(fetch.mock.calls[0].arguments[0], "/api/internal/storage/media/image%3Atest");
});

test("替换原图使原图和缩略图缓存同时失效，删除按媒体键去重", async (t) => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push({ url, ...options });
        return Response.json({ saved: true });
    });
    const originalThumb = await resolveImageThumbnail("image:replace", "");
    const replacement = new Blob(["replacement"], { type: "image/png" });
    const url = await setImageBlob("image:replace", replacement);
    assert.equal(requests[0].url, "/api/internal/storage/media");
    assert.equal(requests[0].body.get("storage_key"), "image:replace");
    assert.equal(requests[0].body.get("overwrite"), "true");
    assert.equal(await requests[0].body.get("file").text(), "replacement");
    assert.match(url, /media\/image%3Areplace\?v=\d+$/);
    assert.equal(await resolveImageThumbnail("image:replace", url), originalThumb + url.slice(url.indexOf("?")));
    await deleteStoredImages(["image:replace", "image:replace", ""]);
    assert.equal(requests[1].url, "/api/internal/storage/media/delete");
    assert.deepEqual(JSON.parse(requests[1].body), { keys: ["image:replace"] });
});

test("缺失媒体不留下失效的原图，错误响应不当作图片读取", async (t) => {
    assert.equal(await resolveImageThumbnail(undefined, "fallback"), "fallback");
    const responses = [new Response(null, { status: 404 }), Response.json({ error: "not an image" })];
    t.mock.method(globalThis, "fetch", async () => responses.shift());
    assert.equal(await getImageBlob("image:missing"), null);
    await assert.rejects(getImageBlob("image:bad"), /读取图片失败/);
});
