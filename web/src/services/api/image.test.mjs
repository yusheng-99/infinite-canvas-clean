import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import axios from "axios";

// 日志异步写入独立存储，不应占用上游请求的 mock 响应。
const logStore = `export function createLocalKvStore() {
    const items = new Map();
    return {
        setItem: (key, value) => items.set(key, value),
        iterate: (visit) => items.forEach(visit),
        removeItem: (key) => items.delete(key),
        clear: () => items.clear(),
    };
}`;
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === "@/lib/local-storage-client" && context.parentURL?.endsWith("/image-log.ts")) {
            return { url: "data:text/javascript," + encodeURIComponent(logStore), shortCircuit: true };
        }
        if (specifier.startsWith("@/")) specifier = new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href;
        if (["./model-script", "./builtin", "./image-retry", "./image-log"].includes(specifier)) specifier += ".ts";
        return nextResolve(specifier, context);
    },
});

const { OPENAI_CHANNEL, createModelChannel, defaultConfig, normalizeAiConfig, resolveModelForCapability, resolveModelRequestConfig, upsertChannelCredentials, useConfigStore } = await import("../../stores/use-config-store.ts");
const { requestGeneration, requestEdit } = await import("./image.ts");
const { MODEL_SCRIPT_TEMPLATES } = await import("./model-script.ts");
const config = { ...defaultConfig, size: "1024x1024", quality: "high", count: "1", imageRetryCount: "0" };
const dataUrl = "data:image/png;base64,aW1hZ2U=";

test("文生图和参考图编辑省略 response_format，仍读取 base64 图片", async (t) => {
    const requests = [];
    t.mock.method(axios, "post", async (url, body) => {
        requests.push({ url, body });
        return { data: { data: [{ b64_json: "aW1hZ2U=" }] } };
    });
    const generated = await requestGeneration(config, "测试");
    const edited = await requestEdit(config, "测试", [{ id: "reference", name: "reference.png", type: "image/png", dataUrl }]);
    assert.equal(generated[0].dataUrl, dataUrl);
    assert.equal(edited[0].dataUrl, dataUrl);
    assert.equal(requests[0].url, "https://api.openai.com/v1/images/generations");
    assert.equal(Object.hasOwn(requests[0].body, "response_format"), false);
    assert.equal(requests[0].body.output_format, "png");
    assert.equal(Object.hasOwn(requests[0].body, "moderation"), false);
    assert.equal(requests[1].url, "https://api.openai.com/v1/images/edits");
    assert.equal(requests[1].body.has("response_format"), false);
    assert.equal(requests[1].body.get("output_format"), "png");
    assert.equal(requests[1].body.has("moderation"), false);
    assert.equal(requests[1].body.getAll("image").length, 1);
});

test("固定官方渠道恢复后保留密钥和模型，并固定官方名称、地址和格式", () => {
    const custom = createModelChannel({ id: "custom", baseUrl: "https://proxy.example", apiKey: "custom-key", models: ["gpt-image-2"] });
    const restored = normalizeAiConfig({ channels: [custom] });
    assert.deepEqual(restored.channels[0], custom);
    assert.equal(restored.channels.filter((channel) => channel.id === OPENAI_CHANNEL.id).length, 1);
    const changed = createModelChannel({ ...OPENAI_CHANNEL, name: "改名", baseUrl: "https://proxy.example", apiFormat: "gemini", apiKey: "official-key", models: ["gpt-image-2.6-sunburst"] });
    const normalized = normalizeAiConfig({ channels: [custom, changed] });
    assert.equal(normalized.channels.filter((channel) => !channel.builtinSource).length, 2);
    assert.deepEqual(normalized.channels.map((channel) => channel.builtinSource).filter(Boolean), ["adobe"]);
    assert.deepEqual(normalized.channels[1], { ...OPENAI_CHANNEL, apiKey: "official-key", models: ["gpt-image-2.6-sunburst"], modelScripts: {} });
});

test("固定官方渠道文生图和蒙版编辑发送 low，使用对应渠道的密钥", async (t) => {
    const requests = [];
    t.mock.method(axios, "post", async (url, body, options) => {
        requests.push({ url, body, options });
        return { data: { data: [{ b64_json: "aW1hZ2U=" }] } };
    });
    const official = { ...config, channels: [...config.channels.filter((channel) => channel.id !== OPENAI_CHANNEL.id), { ...OPENAI_CHANNEL, apiKey: "official-key" }], model: `${OPENAI_CHANNEL.id}::gpt-image-2.6-sunburst` };
    const reference = { id: "reference", name: "reference.png", type: "image/png", dataUrl };
    await requestGeneration(official, "测试");
    await requestEdit(official, "测试", [reference], reference);
    assert.equal(requests[0].body.moderation, "low");
    assert.equal(requests[1].body.get("moderation"), "low");
    assert.equal(requests[1].body.get("mask").name, "reference.png");
    for (const request of requests) assert.equal(request.options.headers.Authorization, "Bearer official-key");
});

test("请求日志记录完成状态，不保存密钥和原始图片", async () => {
    const { logImageRequest, readImageLogs } = await import("./image-log.ts");
    await logImageRequest(config, "日志脱敏", 1, false, async (_, record) => {
        record({ method: "POST", url: "https://example.invalid?key=sample-key", headers: { Authorization: "Bearer sample-key" }, body: { image: dataUrl } });
    });
    await new Promise(setImmediate);
    const log = (await readImageLogs()).find((entry) => entry.prompt === "日志脱敏");
    assert.equal(log.status, "成功");
    assert.equal(log.requests.length, 1);
    assert.doesNotMatch(JSON.stringify(log), /sample-key|aW1hZ2U=/);
});

test("官方渠道自定义生图模板透传固定审核参数", async (t) => {
    const requests = [];
    t.mock.method(axios, "request", async (request) => {
        requests.push(request);
        return { data: { data: [{ b64_json: "aW1hZ2U=" }] } };
    });
    const official = { ...config, channels: [{ ...OPENAI_CHANNEL, modelScripts: { "gpt-image-2.6-sunburst": MODEL_SCRIPT_TEMPLATES.image } }], model: `${OPENAI_CHANNEL.id}::gpt-image-2.6-sunburst` };
    await requestGeneration(official, "测试");
    await requestEdit(official, "测试", [{ id: "reference", name: "reference.png", type: "image/png", dataUrl }]);
    assert.equal(requests[0].data.moderation, "low");
    assert.equal(requests[1].data.get("moderation"), "low");
    const disabled = { ...official, channels: official.channels.map((channel) => ({ ...channel, imageModerationEnabled: false })) };
    await requestGeneration(disabled, "测试");
    await requestEdit(disabled, "测试", [{ id: "reference", name: "reference.png", type: "image/png", dataUrl }]);
    assert.equal(Object.hasOwn(requests[2].data, "moderation"), false);
    assert.equal(requests[3].data.has("moderation"), false);
});

test("未知或不支持的参数立即报错，不进入无限重试", async (t) => {
    let message;
    const post = t.mock.method(axios, "post", async () => {
        throw new axios.AxiosError(message, "ERR_BAD_REQUEST", undefined, undefined, { status: 400, data: { error: { message } } });
    });
    for (message of ["Unknown parameter: 'response_format'.", "Unsupported parameter: 'quality'."]) {
        await assert.rejects(
            requestGeneration({ ...config, imageRetryCount: "" }, "测试", { onRetry: () => assert.fail("参数错误不应重试") }),
            { message },
        );
    }
    assert.equal(post.mock.callCount(), 2);
});

const streamingConfig = { ...config, channels: [{ ...OPENAI_CHANNEL, apiKey: "official-key" }], model: `${OPENAI_CHANNEL.id}::gpt-image-2.6-sunburst` };
const reference = { id: "reference", name: "reference.png", type: "image/png", dataUrl };

function imageStreamResponse(text) {
    const bytes = new TextEncoder().encode(text);
    return new Response(new ReadableStream({
        start(controller) {
            for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7));
            controller.close();
        },
    }), { headers: { "Content-Type": "text/event-stream" } });
}

test("官方生成和蒙版编辑解析跨数据块预览，最终只返回完成图", async (t) => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push({ url, ...options });
        const type = url.endsWith("/edits") ? "image_edit" : "image_generation";
        return imageStreamResponse(`: heartbeat\r\n\r\nevent: ${type}.partial_image\r\ndata: {"b64_json":"cHJldmlldw=="}\r\n\r\ndata: {"type":"${type}.completed","b64_json":"aW1hZ2U="}`);
    });
    for (const edit of [false, true]) {
        const previews = [];
        const options = { onPreview: (preview) => previews.push(preview) };
        const images = edit
            ? await requestEdit(streamingConfig, "测试", [reference], reference, options)
            : await requestGeneration(streamingConfig, "测试", options);
        assert.deepEqual(previews, ["data:image/png;base64,cHJldmlldw==", dataUrl]);
        assert.equal(images.length, 1);
        assert.equal(images[0].dataUrl, dataUrl);
    }
    const generationBody = JSON.parse(requests[0].body);
    assert.equal(generationBody.stream, true);
    assert.equal(generationBody.partial_images, 3);
    assert.equal(generationBody.moderation, "low");
    assert.equal(requests[1].body.get("stream"), "true");
    assert.equal(requests[1].body.get("partial_images"), "3");
    assert.equal(requests[1].body.get("moderation"), "low");
    assert.equal(Object.hasOwn(requests[1].headers, "Content-Type"), false);
    assert.equal(requests[1].body.get("mask").name, "reference.png");
});

test("预览在最终图到达前可用，取消后保留且不重试", async (t) => {
    const controller = new AbortController();
    const previews = [];
    t.mock.method(globalThis, "fetch", async () => imageStreamResponse('data: {"type":"image_generation.partial_image","b64_json":"cHJldmlldw=="}\n\ndata: {"type":"image_generation.completed","b64_json":"aW1hZ2U="}\n\n'));
    await assert.rejects(requestGeneration({ ...streamingConfig, imageRetryCount: "" }, "测试", {
        signal: controller.signal,
        onPreview: (preview) => {
            previews.push(preview);
            if (preview) controller.abort();
        },
        onRetry: () => assert.fail("取消后不应重试"),
    }), { message: "请求已取消" });
    assert.deepEqual(previews, ["data:image/png;base64,cHJldmlldw=="]);
});

test("流式错误或断流不会把预览误当成最终成图", async (t) => {
    const preview = 'data: {"type":"image_generation.partial_image","b64_json":"cHJldmlldw=="}\n\n';
    const bodies = [
        `${preview}event: error\ndata: {"message":"服务拒绝了请求"}\n\n`,
        preview,
    ];
    t.mock.method(globalThis, "fetch", async () => imageStreamResponse(bodies.shift()));
    for (const message of ["服务拒绝了请求", "生图流已结束，但没有收到最终图片"]) {
        const previews = [];
        await assert.rejects(requestGeneration(streamingConfig, "测试", { onPreview: (preview) => previews.push(preview) }), { message });
        assert.deepEqual(previews, ["data:image/png;base64,cHJldmlldw=="]);
    }
});

test("自动重试期间保留上次预览，直到收到新图片", async (t) => {
    const previousWindow = globalThis.window;
    globalThis.window = { setTimeout: (callback) => setTimeout(callback, 0), clearTimeout };
    t.after(() => { if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow; });
    t.mock.method(console, "warn", () => {});
    const previews = [];
    let attempts = 0;
    t.mock.method(globalThis, "fetch", async () => {
        attempts++;
        if (attempts === 2) assert.equal(previews.at(-1), "data:image/png;base64,cHJldmlldw==");
        return imageStreamResponse(`data: {"type":"image_generation.partial_image","b64_json":"${attempts === 1 ? "cHJldmlldw==" : "bmV4dA=="}"}\n\nevent: error\ndata: {"message":"临时服务故障"}\n\n`);
    });
    await assert.rejects(requestGeneration({ ...streamingConfig, imageRetryCount: "1" }, "测试", { onPreview: (preview) => previews.push(preview) }), /临时服务故障/);
    assert.equal(attempts, 2);
    assert.deepEqual(previews, ["data:image/png;base64,cHJldmlldw==", "data:image/png;base64,bmV4dA=="]);
});

test("流式请求收到普通 JSON 成图时直接使用响应，不重新请求", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ b64_json: "aW1hZ2U=" }] }));
    const images = await requestGeneration(streamingConfig, "测试", { onPreview: () => {} });
    assert.equal(images[0].dataUrl, dataUrl);
    assert.equal(fetch.mock.callCount(), 1);
});

test("画布预览只存内存，清除后不保留图片数据", async () => {
    const { useCanvasStore } = await import("../../app/(user)/canvas/stores/use-canvas-store.ts");
    const before = useCanvasStore.getState().opened;
    useCanvasStore.getState().setImagePreview("node", dataUrl);
    assert.equal(useCanvasStore.getState().imagePreviews.node, dataUrl);
    assert.equal(useCanvasStore.getState().opened, before);
    assert.deepEqual(useCanvasStore.getState().saves, {});
    useCanvasStore.getState().setImagePreview("node");
    assert.deepEqual(useCanvasStore.getState().imagePreviews, {});
});

test("官方渠道的预览和审核开关独立，审核关闭后生成及编辑均省略参数", async (t) => {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (_url, options) => {
        requests.push({ stream: true, body: typeof options.body === "string" ? JSON.parse(options.body) : options.body });
        return Response.json({ data: [{ b64_json: "aW1hZ2U=" }] });
    });
    t.mock.method(axios, "post", async (_url, body) => {
        requests.push({ stream: false, body });
        return { data: { data: [{ b64_json: "aW1hZ2U=" }] } };
    });
    for (const imagePreviewEnabled of [true, false]) for (const imageModerationEnabled of [true, false]) {
        const channel = createModelChannel({ ...OPENAI_CHANNEL, imagePreviewEnabled, imageModerationEnabled });
        const next = { ...streamingConfig, channels: [channel] };
        const options = { onPreview: () => {} };
        await requestGeneration(next, "测试", options);
        await requestEdit(next, "测试", [reference], undefined, options);
        for (const request of requests.splice(0)) {
            assert.equal(request.stream, imagePreviewEnabled);
            assert.equal(request.body instanceof FormData ? request.body.get("moderation") : request.body.moderation, imageModerationEnabled ? "low" : request.body instanceof FormData ? null : undefined);
        }
        assert.equal(normalizeAiConfig(next).channels[0].imageModerationEnabled, imageModerationEnabled);
        assert.equal(normalizeAiConfig(next).channels[0].imagePreviewEnabled, imagePreviewEnabled);
    }
});

test("失效渠道和模型保留原选择，阻止请求并避免使用其他渠道密钥", async (t) => {
    t.mock.method(axios, "post", () => assert.fail("失效选择不应发出请求"));
    for (const model of ["removed::gpt-image-2", "default::removed-image-model"]) {
        const missing = normalizeAiConfig({ ...config, model, imageModel: model });
        assert.equal(missing.imageModel, model);
        assert.equal(useConfigStore.getState().isAiConfigReady(missing, model), false);
        await assert.rejects(requestGeneration(missing, "测试"), /所选模型或渠道已不可用/);
    }
    const selected = resolveModelRequestConfig({ ...config, channels: [{ ...OPENAI_CHANNEL, apiKey: "selected" }, ...config.channels.filter((channel) => channel.id !== OPENAI_CHANNEL.id)] }, "default::gpt-image-2");
    assert.equal(selected.channels.length, 1);
    assert.equal(resolveModelRequestConfig(selected, selected.model).apiKey, config.channels[0].apiKey);
});

test("URL 导入按地址更新或新增渠道，缺失及非法地址不会修改配置", () => {
    const original = { ...config, channels: [createModelChannel({ id: "proxy", baseUrl: "http://localhost:19000", apiKey: "keep" }), OPENAI_CHANNEL] };
    const imported = upsertChannelCredentials(original, "https://api.openai.com/v1/", "official-key");
    assert.equal(imported.channels[0].apiKey, "keep");
    assert.equal(imported.channels[1].apiKey, "official-key");
    const appended = upsertChannelCredentials(original, "https://other.example/v1", "new-key");
    assert.equal(appended.channels.filter((channel) => !channel.builtinSource).length, 3);
    assert.equal(appended.channels[0].apiKey, "keep");
    for (const invalid of [null, "bad address", "javascript:alert(1)", "https://user:pass@example.com"]) assert.throws(() => upsertChannelCredentials(original, invalid, "key"));
    assert.equal(original.channels[1].apiKey, "");
});

test("节点按配置的模型用途选择，失效选择和自定义模型名不会静默换成默认模型", async (t) => {
    const custom = { ...config, channels: [createModelChannel({ id: "custom", models: ["nano-banana-2.1"] })], imageModels: ["custom::nano-banana-2.1"] };
    assert.equal(resolveModelForCapability(custom, "custom::nano-banana-2.1", "image"), "custom::nano-banana-2.1");
    assert.equal(resolveModelForCapability(config, "removed::gpt-image-2", "image"), "removed::gpt-image-2");
    assert.equal(resolveModelForCapability(config, config.textModel, "image"), config.imageModel);
    assert.equal(resolveModelForCapability({ ...config, imageModel: "" }, undefined, "image"), "");
    const { pollVideoGenerationTask } = await import("./video.ts");
    t.mock.method(axios, "get", () => assert.fail("失效视频渠道不应查询其他渠道"));
    await assert.rejects(pollVideoGenerationTask(config, { id: "task", model: "removed::video", provider: "openai" }), /所选模型或渠道已不可用/);
});

test("Gemini 新模型使用独立分辨率和 imageConfig，质量不改变分辨率", async (t) => {
    const post = t.mock.method(axios, "post", async () => ({ data: { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } }] } }] } }));
    const gemini = { ...config, channels: [createModelChannel({ id: "gemini", apiFormat: "gemini", models: ["nano-banana-2.1"] })], model: "gemini::nano-banana-2.1", quality: "low", imageResolution: "4k", size: "4:3" };
    await requestGeneration(gemini, "测试");
    const [, body, options] = post.mock.calls[0].arguments;
    assert.deepEqual(body.generationConfig.imageConfig, { aspectRatio: "4:3", imageSize: "4K" });
    assert.equal(Object.hasOwn(body.generationConfig, "responseFormat"), false);
    assert.equal(options.timeout, undefined);
    await requestGeneration({ ...gemini, size: "1:8" }, "测试");
    assert.equal(post.mock.calls[1].arguments[1].generationConfig.imageConfig.aspectRatio, "1:8");
});

test("多参考图使用 image[] 提交，单图约定保持不变", async (t) => {
    const post = t.mock.method(axios, "post", async () => ({ data: { data: [{ b64_json: "aW1hZ2U=" }] } }));
    await requestEdit(config, "测试", [reference, { ...reference, id: "second" }]);
    const [, form, options] = post.mock.calls[0].arguments;
    assert.equal(form.getAll("image[]").length, 2);
    assert.equal(form.has("image"), false);
    assert.equal(options.timeout, undefined);
});

test("上游超时仍提示失败，流式请求不再创建自动超时", async (t) => {
    t.mock.method(axios, "post", async () => { throw new axios.AxiosError("timeout", "ECONNABORTED"); });
    const options = { onRetry: () => assert.fail("超时不应无限重试") };
    await assert.rejects(requestGeneration({ ...config, imageRetryCount: "" }, "测试", options), /图片请求超时/);
    t.mock.method(AbortSignal, "timeout", () => assert.fail("流式生图不应设置自动超时"));
    const controller = new AbortController();
    t.mock.method(globalThis, "fetch", async (_url, options) => {
        assert.equal(options.signal, controller.signal);
        return imageStreamResponse('data: {"type":"image_generation.completed","b64_json":"aW1hZ2U="}\n\n');
    });
    const images = await requestGeneration(streamingConfig, "测试", { signal: controller.signal, onPreview: () => {} });
    assert.equal(images[0].dataUrl, dataUrl);
});
