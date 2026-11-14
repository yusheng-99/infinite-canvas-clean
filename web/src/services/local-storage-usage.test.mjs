import assert from "node:assert/strict";
import { test } from "node:test";
import { readLocalStorageUsage } from "./local-storage-usage.ts";

test("HTTP 环境缺少存储配额 API 或配额查询失败时仍读取 IndexedDB", async () => {
    const previous = Object.fromEntries(["window", "indexedDB", "navigator"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const indexedDB = { open: () => {
        const request = { result: { name: "infinite-canvas", version: 1, objectStoreNames: [], close() {} } };
        queueMicrotask(() => request.onsuccess());
        return request;
    } };
    try {
        Object.defineProperty(globalThis, "window", { configurable: true, value: { indexedDB } });
        Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDB });
        for (const navigator of [{}, { storage: { estimate: async () => { throw new Error("unavailable"); } } }]) {
            Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigator });
            const usage = await readLocalStorageUsage();
            assert.equal(usage.quota, 0);
            assert.equal(usage.databases[0].name, "infinite-canvas");
        }
    } finally {
        for (const [key, descriptor] of Object.entries(previous)) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
        }
    }
});
