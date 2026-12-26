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
const { appendCanvasNode, useCanvasStore } = await import("../stores/use-canvas-store.ts");
const { toggleComparison, useImageCompare } = await import("../../../../stores/use-image-compare.ts");
const { presetSettings } = await import("../../../../lib/generation-presets.ts");
const { textGenerationCount, reuseGenerationNode, buildGenerationConfig, nodePresetPatch } = await import("./canvas-generation-settings.ts");
const { captureVideoFrame } = await import("./canvas-video-frame.ts");
const { normalizeAiConfig } = await import("../../../../stores/use-config-store.ts");
const { buildNodeGenerationContext } = await import("../components/canvas-node-generation.ts");
const node = (id, type = "image", metadata = {}) => ({ id, type, title: id, position: { x: 100, y: 80 }, width: 200, height: 100, metadata: { content: `${id}-content`, ...metadata } });

test("画布保活传输异常只用同一正文再试一次，版本冲突绝不重写", async (t) => {
    const { writeCanvases } = await import("../../../../services/api/workspace.ts");
    const change = { expected_revision: "revision", project: { id: "project", title: "草稿" } };
    const requests = [];
    t.mock.method(globalThis, "fetch", async (_url, init) => {
        requests.push(init);
        if (requests.length === 1) throw new TypeError("Failed to fetch");
        if (requests.length === 2) return Response.json({ saved: true, projects: [{ id: "project" }] });
        return Response.json({ error: { message: "画布冲突" } }, { status: 409 });
    });
    assert.equal((await writeCanvases([change]))[0].id, "project");
    assert.deepEqual(requests.map((request) => request.keepalive), [true, false]);
    assert.equal(requests[0].body, requests[1].body);
    await assert.rejects(writeCanvases([change]), { status: 409 });
    assert.equal(requests.length, 3);
});

test("转送到已有画布使用最新版本，不覆盖原节点、不重复追加同次操作", async (t) => {
    const original = node("original");
    let project = { id: "ab", nodes: [original], connections: [], title: "目标画布" };
    let summary = { id: project.id, revision: "one" };
    const writes = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method !== "POST") {
            assert.equal(url, "/api/internal/storage/canvases/ab");
            return Response.json({ project, summary });
        }
        const [change] = JSON.parse(options.body).changes;
        writes.push(change);
        project = change.project;
        summary = { ...summary, revision: "two" };
        return Response.json({ saved: true, projects: [summary] });
    });
    const entry = node("transfer", "image", { storageKey: "image:original" });
    await appendCanvasNode("ab", entry);
    await appendCanvasNode("ab", entry);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].expected_revision, "one");
    assert.deepEqual(project.nodes[0], original);
    assert.equal(project.nodes[1].metadata.storageKey, "image:original");
    assert.ok(project.nodes[1].position.x > original.position.x + original.width);
    assert.equal(useCanvasStore.getState().projects[0].revision, "two");
});

test("图库和画布的图片选择按媒体键去重，最多同时对比两张", () => {
    const sample = { url: "/first", storageKey: "image:1", title: "原图", prompt: "不应保留" };
    toggleComparison(sample);
    assert.equal("prompt" in useImageCompare.getState().images[0], false);
    toggleComparison({ ...sample, url: "/first?v=2" });
    assert.equal(useImageCompare.getState().images.length, 0);
    toggleComparison(sample);
    toggleComparison({ url: "/second", title: "对照" });
    toggleComparison({ url: "/third", title: "第三张" });
    assert.equal(useImageCompare.getState().open, true);
    assert.deepEqual(useImageCompare.getState().images.map((image) => image.title), ["原图", "对照"]);
});

test("参数预设只包含生成选项，工作台和画布映射一致且不携带凭据", () => {
    const config = { ...normalizeAiConfig(), count: "4", size: "1600x900", quality: "high", background: "transparent",
        apiKey: "private", systemPrompt: "private", videoSeconds: "10", videoWatermark: "true", videoGenerateAudio: "false" };
    for (const kind of ["image", "video"]) {
        const source = { ...config, model: kind === "image" ? config.imageModel : config.videoModel };
        const settings = presetSettings(kind, source);
        assert.doesNotMatch(JSON.stringify(settings), /private|apiKey|systemPrompt|channels|baseUrl/);
        assert.equal("count" in settings, kind === "image");
        const restored = buildGenerationConfig(normalizeAiConfig(), node("created", kind, nodePresetPatch(settings)), kind);
        assert.deepEqual(presetSettings(kind, restored), settings);
        assert.deepEqual(presetSettings(kind, { ...settings, channels: ["unknown"] }), settings);
    }
    assert.throws(() => presetSettings("image", { ...config, count: "16" }), /张数/);
});

test("文本次数独立于生图张数；原地生成只复用相同类型的节点", () => {
    const config = normalizeAiConfig({ count: "15", canvasImageCount: "12" });
    assert.equal(textGenerationCount(config.textCount), 1);
    assert.deepEqual([undefined, 0, -2, 2.8, 99].map(textGenerationCount), [1, 1, 1, 2, 15]);
    assert.equal(reuseGenerationNode(node("i"), "image", "new"), false);
    assert.equal(reuseGenerationNode(node("i"), "image", "overwrite"), true);
    assert.equal(reuseGenerationNode(node("i", "image", { content: "" }), "image", "new"), true);
    assert.equal(reuseGenerationNode(node("i", "config"), "image", "overwrite"), false);
});

test("画布动作参考按实际顺序编号，生成重试保留用途，普通图不附带动作指令", async () => {
    const { buildImageReferencePromptText } = await import("../../../../lib/image-reference-prompt.ts");
    const { buildImageGenerationMetadata, resolveMetadataReferences } = await import("./canvas-generation-tasks.ts");
    const nodes = [node("other"), node("pose", "image", { poseOnly: true, storageKey: "image:pose" }), node("target", "config")];
    const edges = ["other", "pose"].map((id) => ({ id, fromNodeId: id, toNodeId: "target" }));
    const { referenceImages } = buildNodeGenerationContext("target", nodes, edges, "描述");
    assert.match(buildImageReferencePromptText("描述", referenceImages), /图片2仅用于参考人物姿势/);
    const metadata = buildImageGenerationMetadata("edit", {}, 2, referenceImages);
    assert.deepEqual(metadata.poseReferenceIndexes, [1]);
    const restored = await resolveMetadataReferences(metadata);
    assert.match(buildImageReferencePromptText("描述", restored.slice(1)), /图片1仅用于参考人物姿势/);
    assert.equal(buildImageReferencePromptText("描述", restored.slice(0, 1)), "参考图片编号：图片1。请按这些编号理解提示词中的图片引用。\n\n描述");
    assert.equal(buildImageReferencePromptText("描述", []), "描述");
});

test("拖入动作只接受本地编号和明确的图像类型", async () => {
    const { poseImageUrl, readPoseDrop } = await import("../../../../services/api/poses.ts");
    const pose = { id: "full_P001_side", title: "站立", poseOnly: true, depth: true };
    assert.deepEqual(readPoseDrop(JSON.stringify(pose)), pose);
    assert.equal(poseImageUrl(pose.id, pose.depth), "/api/internal/poses/full_P001_side/depth");
    assert.throws(() => readPoseDrop(JSON.stringify({ ...pose, id: "../unrelated" })));
    assert.throws(() => readPoseDrop(JSON.stringify({ ...pose, depth: "true" })));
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
