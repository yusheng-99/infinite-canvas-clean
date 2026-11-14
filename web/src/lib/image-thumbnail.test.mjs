import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { registerHooks } from "node:module";
import localforage from "localforage";
import { thumbnailDimensions } from "./image-thumbnail.ts";

registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) specifier = new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href;
    return nextResolve(specifier, context);
} });
const databases = new Map();
mock.method(localforage, "createInstance", ({ storeName }) => {
    const data = new Map();
    databases.set(storeName, data);
    return {
        getItem: async (key) => data.get(key) ?? null,
        setItem: async (key, value) => { data.set(key, value); return value; },
        removeItem: async (key) => { data.delete(key); },
        iterate: async (callback) => { for (const [key, value] of data) callback(value, key); },
    };
});
const oldBitmap = globalThis.createImageBitmap;
const oldDocument = globalThis.document;
let decodes = 0;
let closed = 0;
const dimensions = new Map();
globalThis.createImageBitmap = async (blob) => { decodes++; return { ...dimensions.get(blob), close: () => closed++ }; };
globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (callback, type) => callback(new Blob(["thumbnail"], { type })) }) };
const { resolveImageThumbnail, getImageBlob, setImageBlob, deleteStoredImages } = await import("../services/image-storage.ts");
after(() => {
    mock.restoreAll();
    if (oldBitmap) globalThis.createImageBitmap = oldBitmap; else delete globalThis.createImageBitmap;
    if (oldDocument) globalThis.document = oldDocument; else delete globalThis.document;
});

test("缩略图保持比例、不放大小图，并复用同一文件的并发请求", async () => {
    assert.deepEqual(thumbnailDimensions(3840, 2160), { width: 768, height: 432 });
    assert.deepEqual(thumbnailDimensions(400, 600), { width: 400, height: 600 });
    const original = new Blob(["original"], { type: "image/png" });
    dimensions.set(original, { width: 3840, height: 2160 });
    databases.get("image_files").set("image:test", original);
    const results = await Promise.all([resolveImageThumbnail("image:test", "original-url"), resolveImageThumbnail("image:test", "original-url")]);
    assert.equal(results[0], results[1]);
    assert.equal(decodes, 1);
    assert.equal(closed, 1);
    assert.equal(databases.get("image_thumbnails").get("image:test").blob.type, "image/webp");
    assert.equal(await getImageBlob("image:test"), original);
});

test("替换原图时清除旧缩略图，小图片直接显示原图，删除时一起清理", async () => {
    const replacement = new Blob(["replacement"], { type: "image/png" });
    dimensions.set(replacement, { width: 400, height: 600 });
    const url = await setImageBlob("image:test", replacement);
    assert.equal(await resolveImageThumbnail("image:test", url), url);
    assert.equal(databases.get("image_thumbnails").get("image:test").blob, null);
    assert.equal(await getImageBlob("image:test"), replacement);
    await deleteStoredImages(["image:test"]);
    assert.equal(databases.get("image_files").has("image:test"), false);
    assert.equal(databases.get("image_thumbnails").has("image:test"), false);
});

test("删除正在生成缩略图的图片后，异步结果不会重新写入缓存", async (t) => {
    const original = new Blob(["pending"], { type: "image/png" });
    databases.get("image_files").set("image:pending", original);
    let finishDecode;
    t.mock.method(globalThis, "createImageBitmap", () => new Promise((resolve) => { finishDecode = resolve; }));
    const pending = resolveImageThumbnail("image:pending", "fallback");
    await new Promise(setImmediate);
    await deleteStoredImages(["image:pending"]);
    finishDecode({ width: 3840, height: 2160, close() {} });
    assert.equal(await pending, "fallback");
    assert.equal(databases.get("image_thumbnails").has("image:pending"), false);
});
