import assert from "node:assert/strict";
import { test } from "node:test";
import { request } from "node:http";
import sharp from "sharp";

const base = "http://127.0.0.1:8766";

test("catalog, thumbnails, previews and original downloads are readable", async () => {
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /本地图片/);
    const response = await fetch(`${base}/api/images`);
    assert.equal(response.status, 200);
    const catalog = await response.json();
    assert.ok(catalog.images.length > 0);
    assert.equal(catalog.images.length + catalog.skipped, catalog.scanned);
    const item = catalog.images[0];
    const query = new URLSearchParams({ id: item.id });
    for (const [route, max] of [["thumbnail", 420], ["preview", 2400]]) {
        const image = await fetch(`${base}/${route}?${query}`);
        assert.equal(image.status, 200);
        assert.equal(image.headers.get("content-type"), "image/webp");
        const info = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
        assert.ok(info.width > 0 && info.width <= max && info.height > 0 && info.height <= max);
    }
    const original = await fetch(`${base}/original?${query}&download=1`);
    assert.match(original.headers.get("content-disposition"), /^attachment;/);
    assert.equal((await original.arrayBuffer()).byteLength, item.bytes);
});

test("arbitrary paths, writes and requests from other websites are refused", async () => {
    assert.equal((await fetch(`${base}/original?id=../../package.json`)).status, 404);
    assert.equal((await fetch(`${base}/package.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/images`, { method: "POST" })).status, 405);
    for (const headers of [{ Host: "outside.example" }, { "Sec-Fetch-Site": "cross-site" }]) {
        const status = await new Promise((resolve, reject) => {
            const req = request(`${base}/api/images`, { headers }, (res) => { res.resume(); resolve(res.statusCode); });
            req.on("error", reject);
            req.end();
        });
        assert.equal(status, 403);
    }
});
