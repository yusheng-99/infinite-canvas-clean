import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) specifier = new URL(`../../../${specifier.slice(2)}.ts`, import.meta.url).href;
    if (context.parentURL?.endsWith(".ts") && specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) specifier += ".ts";
    return next(specifier, context);
} });

const { defaultConfig, FIREFLY_CHANNEL, encodeChannelModel } = await import("../../../stores/use-config-store.ts");
const { executeImageSlots, imageSlots, requestHash, retrySlots } = await import("./generation-slots.ts");
const task = { id: "existing", ids: ["existing-0"], source: "adobe", model: "firefly-gpt-image-2" };
const group = {
    id: "batch", revision: "revision", requestHash: "saved", prompt: "山", model: "builtin-adobe::firefly-gpt-image-2",
    config: {}, durationMs: 0, imageCount: 4, status: "成功", references: [], images: [{ id: "done", slot: 0 }],
    tasks: { 1: task }, failures: { 2: "failed", 3: "unknown" },
};

test("工作台重试会检查仅参考动作选项，普通参考图保持原参数", async () => {
    const image = { id: "one", name: "图", type: "image/png", storageKey: "image:one" };
    const config = { ...defaultConfig, channels: [{ ...FIREFLY_CHANNEL, models: [task.model] }] };
    const model = encodeChannelModel(FIREFLY_CHANNEL.id, task.model);
    const hash = (ref) => requestHash({ ...group, model, references: [ref] }, config);
    const normal = await hash(image);
    assert.ok(normal);
    assert.equal(await hash({ ...image, role: undefined }), normal);
    assert.notEqual(await hash({ ...image, role: "pose" }), normal);
});

test("部分成功时仅明确失败的位置可重提，未确认、已成功和原编号不参与", () => {
    assert.deepEqual(retrySlots(group), [2]);
    assert.deepEqual(retrySlots({ ...group, status: "生成中" }), []);
    assert.deepEqual(retrySlots({ ...group, imageCount: 5 }), []);
    assert.deepEqual(retrySlots({ ...group, requestHash: undefined }), []);
    assert.deepEqual(retrySlots({ ...group, images: [{ id: "duplicate", slot: 2 }] }), []);
    assert.deepEqual(imageSlots(group).map((slot) => slot.slot), [0, 1, 2, 3]);
});

test("任务中心续查只按旧编号取回缺图，已有结果和失败位置保持不变", async (t) => {
    const paths = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        paths.push([options?.method || "GET", url]);
        if (url === "/api/internal/tasks?ids=existing-0") {
            return Response.json({ items: [{ id: "existing-0", status: "success", data: [{ url: "/image.png" }] }], missing_ids: [] });
        }
        if (url === "/image.png") return new Response(new Blob(["image"], { type: "image/png" }));
        if (url === "/api/internal/storage/media") return Response.json({ url: "/stored", storageKey: "image:stored" });
        throw new Error("不应创建新任务");
    });
    const saves = [];
    const result = await executeImageSlots({ ...group, pending: [1] }, defaultConfig, "query", async (entry) => saves.push(entry));
    assert.deepEqual(paths, [["GET", "/api/internal/tasks?ids=existing-0"], ["GET", "/image.png"], ["POST", "/api/internal/storage/media"]]);
    assert.deepEqual(result.images.map((item) => item.slot), [0, 1]);
    assert.deepEqual(result.tasks, {});
    assert.deepEqual(result.failures, group.failures);
    assert.equal(result.images[0].id, "done");
    assert.equal(saves.at(-1), result);
});

test("续查遇到缺号或缺失任务时不发起新生成", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ items: [], missing_ids: ["existing-0"] }));
    const result = await executeImageSlots({ ...group, pending: [1, 3] }, defaultConfig, "query", async () => {});
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(fetch.mock.calls[0].arguments[0], "/api/internal/tasks?ids=existing-0");
    assert.deepEqual(result.tasks, group.tasks);
    assert.deepEqual(result.images, group.images);
    assert.equal(result.failures[3], "unknown");
});
