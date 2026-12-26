import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) specifier = new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href;
    return next(specifier, context);
} });
const { readLocalStorageUsage } = await import("./local-storage-usage.ts");

test("HTTP 环境缺少存储配额 API 或配额查询失败时仍合并工作区与旧 IndexedDB 用量", async (t) => {
    const previous = Object.fromEntries(["window", "indexedDB", "navigator"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    t.mock.method(globalThis, "fetch", async (url) => {
        assert.equal(url, "/api/internal/storage/usage");
        return Response.json({ workspace_dir: "workspace", total_bytes: 200, disk_free: 800, disk_total: 1000, stores: [{ name: "images", records: 2 }] });
    });
    function success(result) {
        const request = { result };
        queueMicrotask(() => request.onsuccess());
        return request;
    }
    const indexedDB = { open: () => success({
        objectStoreNames: Object.assign(["image_files", "image_thumbnails"], { contains: Array.prototype.includes }),
        transaction: () => ({ objectStore: () => ({ count: () => success(3) }) }),
        close() {},
    }) };
    try {
        Object.defineProperty(globalThis, "window", { configurable: true, value: { indexedDB } });
        Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDB });
        for (const navigator of [{}, { storage: { estimate: async () => { throw new Error("unavailable"); } } }]) {
            Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigator });
            const usage = await readLocalStorageUsage();
            assert.equal(usage.workspaceDir, "workspace");
            assert.equal(usage.totalBytes, 200);
            assert.equal(usage.diskFree, 800);
            assert.equal(usage.diskTotal, 1000);
            assert.equal(usage.stores[0].records, 2);
            assert.deepEqual(usage.legacy, { exists: true, records: 3, stores: [{ name: "image_files", records: 3 }] });
        }
    } finally {
        for (const [key, descriptor] of Object.entries(previous)) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
        }
    }
});

test("工作区返回异常时不把占用显示为零", async (t) => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ error: { message: "读取失败" } }, { status: 503 }));
    await assert.rejects(readLocalStorageUsage(), /读取失败/);
});
