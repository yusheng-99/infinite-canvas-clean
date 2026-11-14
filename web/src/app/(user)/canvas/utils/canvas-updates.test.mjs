import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) specifier = new URL(`../../../../${specifier.slice(2)}.ts`, import.meta.url).href;
    if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) specifier += ".ts";
    return next(specifier, context);
} });
const { groupCanvasSelection, ungroupCanvasNodes, createCanvasNodeGroup, instantiateCanvasNodeGroup } = await import("./canvas-node-group.ts");
const { buildConnectedReferences, getGenerationResourceNodes } = await import("./canvas-resource-references.ts");
const { textGenerationCount, reuseGenerationNode } = await import("./canvas-generation-settings.ts");
const { captureVideoFrame } = await import("./canvas-video-frame.ts");
const { normalizeAiConfig } = await import("../../../../stores/use-config-store.ts");
const { buildNodeGenerationContext } = await import("../components/canvas-node-generation.ts");
const node = (id, type = "image", metadata = {}) => ({ id, type, title: id, position: { x: 100, y: 80 }, width: 200, height: 100, metadata: { content: `${id}-content`, ...metadata } });

test("文本次数独立于生图张数；原地生成只复用相同类型的节点", () => {
    const config = normalizeAiConfig({ count: "15", canvasImageCount: "12" });
    assert.equal(textGenerationCount(config.textCount), 1);
    assert.deepEqual([undefined, 0, -2, 2.8, 99].map(textGenerationCount), [1, 1, 1, 2, 15]);
    assert.equal(reuseGenerationNode(node("i"), "image", "new"), false);
    assert.equal(reuseGenerationNode(node("i"), "image", "overwrite"), true);
    assert.equal(reuseGenerationNode(node("i", "image", { content: "" }), "image", "new"), true);
    assert.equal(reuseGenerationNode(node("i", "config"), "image", "overwrite"), false);
});

test("打组、整组引用、移除整组和解散保留资源及有效连线", () => {
    const original = [node("image"), node("text", "text"), node("video", "video"), node("target", "config", { content: "" })];
    const grouped = groupCanvasSelection(original, new Set(["image", "text", "video"]), "group");
    assert.equal(original[0].metadata.groupId, undefined);
    assert.ok(grouped[0].position.x < original[0].position.x);
    const edges = [{ id: "group-ref", fromNodeId: "group", toNodeId: "target" }, { id: "direct", fromNodeId: "image", toNodeId: "target" }];
    assert.deepEqual(getGenerationResourceNodes("target", grouped, edges).map((n) => n.id), ["image", "text", "video"]);
    const context = buildNodeGenerationContext("target", grouped, edges, "描述");
    assert.equal(context.imageCount, 1);
    assert.equal(context.videoCount, 1);
    assert.match(context.prompt, /text-content/);
    const references = buildConnectedReferences("target", grouped, edges);
    assert.equal(references.filter((r) => r.sourceNodeId === "group").length, 3);
    assert.equal(buildConnectedReferences("target", grouped, edges.filter((e) => e.fromNodeId !== "group")).length, 1);
    const configReferences = buildConnectedReferences("image", grouped, edges);
    assert.ok(configReferences.every((reference) => reference.nodeId !== "image" && reference.targetNodeId === "target"));
    const restored = ungroupCanvasNodes(grouped, edges, "group");
    assert.equal(restored.nodes.length, original.length);
    assert.equal(restored.nodes.some((n) => n.metadata?.groupId), false);
    assert.equal(restored.connections.length, 3);
    assert.deepEqual(getGenerationResourceNodes("target", restored.nodes, restored.connections).map((n) => n.id), ["image", "text", "video"]);
    assert.throws(() => groupCanvasSelection(grouped, new Set(["group", "image"]), "nested"), /普通节点/);
});

test("复制组包含子节点并重写组 ID，不复制正在查询的视频任务", () => {
    const grouped = groupCanvasSelection([node("i"), node("v", "video", { videoTask: { id: "paid-task" } })], new Set(["i", "v"]), "group");
    const copied = instantiateCanvasNodeGroup(createCanvasNodeGroup(grouped, [], ["group"]), { x: 800, y: 800 });
    assert.equal(copied.nodes.length, 3);
    const group = copied.nodes.find((n) => n.type === "group");
    assert.equal(copied.nodes.filter((n) => n.metadata?.groupId === group.id).length, 2);
    assert.equal(copied.nodes.find((n) => n.type === "video").metadata.videoTask, undefined);
});

test("视频首帧、尾帧和当前帧按原尺寸截取，读取失败释放媒体", async (t) => {
    const players = [];
    class Video extends EventTarget {
        videoWidth = 1920; videoHeight = 1080; duration = 10; readyState = 2; time = 0;
        set currentTime(value) { this.time = value; queueMicrotask(() => this.dispatchEvent(new Event("seeked"))); }
        load() { if (this.src) queueMicrotask(() => this.dispatchEvent(new Event(this.src === "bad" ? "error" : "loadedmetadata"))); }
        removeAttribute() { this.src = ""; }
    }
    t.after(() => { delete globalThis.document; });
    globalThis.document = { createElement(type) {
        if (type === "video") { const player = new Video(); players.push(player); return player; }
        return { width: 0, height: 0, getContext() { return { drawImage: () => { assert.equal(this.width, 1920); assert.equal(this.height, 1080); } }; }, toBlob(done, type) { done(new Blob(["frame"], { type })); } };
    } };
    for (const [position, time] of [["first", 0], ["last", 9.999], ["current", 3]]) {
        assert.equal((await captureVideoFrame("video", position, 3)).type, "image/png");
        assert.equal(players.at(-1).time, time);
        assert.equal(players.at(-1).src, "");
    }
    await assert.rejects(captureVideoFrame("bad", "first"), /读取视频帧失败/);
    assert.equal(players.at(-1).src, "");
});
