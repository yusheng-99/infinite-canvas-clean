import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) specifier = new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href;
    if (["./model-script", "./builtin", "./image-retry", "./image-log"].includes(specifier)) specifier += ".ts";
    return next(specifier, context);
} });

const { FIREFLY_CHANNEL, defaultConfig, modelMatchesCapability, normalizeAiConfig, resolveModelRequestConfig } = await import("../../stores/use-config-store.ts");
const { requestBuiltinImages, waitBuiltinImages } = await import("./builtin.ts");
const { internalRequest } = await import("./builtin.ts");
const { requestImageQuestion } = await import("./image.ts");
const { createVideoGenerationTask, waitForVideoGenerationTask } = await import("./video.ts");
const { storeGeneratedVideo } = await import("./video.ts");
const { uploadImage } = await import("../image-storage.ts");
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const model = "firefly-gpt-image-2";
const option = FIREFLY_CHANNEL.id + "::" + model;
const config = { ...defaultConfig, channels: [{ ...FIREFLY_CHANNEL, models: [model] }], model: option, imageResolution: "4k", size: "3840x2160", quality: "high", count: "15" };
const image = "data:image/png;base64,aW1hZ2U=";

test("登录提醒只在内置浏览器恢复后重置，关闭开关不会被轮询覆盖", async (t) => {
    const { useBuiltinStore } = await import("../../stores/use-builtin-store.ts");
    const { refreshWeb, setLoginReminder } = useBuiltinStore.getState();
    const status = { enabled: true, ready: false, browser: { enabled: true, login_required: true } };
    t.mock.method(globalThis, "fetch", async () => json(status));
    setLoginReminder("dismissed");
    await refreshWeb();
    status.browser.login_required = false;
    await refreshWeb();
    assert.equal(useBuiltinStore.getState().loginReminder, "dismissed");
    status.ready = true;
    status.browser.enabled = false;
    await refreshWeb();
    assert.equal(useBuiltinStore.getState().loginReminder, "dismissed");
    status.browser.enabled = true;
    await refreshWeb();
    assert.equal(useBuiltinStore.getState().loginReminder, "on");
    setLoginReminder("off");
    await refreshWeb();
    assert.equal(useBuiltinStore.getState().loginReminder, "off");
});

test("内置批量文生图提交 15 个任务，保留尺寸并查询结果", async (t) => {
    let submitted, saved, calls = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        calls++;
        if (options.method === "POST") {
            submitted = JSON.parse(options.body);
            assert.equal(saved.id, submitted.client_task_id);
            return json({ items: [] });
        }
        return json({ items: saved.ids.map((id) => ({ id, status: "success", data: [{ url: `/api/internal/images/${id}.png` }] })), missing_ids: [] });
    });
    const result = await requestBuiltinImages(resolveModelRequestConfig(config, option), "猫", [], undefined, { onTask: (task) => { saved = task; } });
    assert.equal(submitted.n, 15);
    assert.equal(submitted.model, model);
    assert.equal(submitted.resolution, "4K");
    assert.equal(submitted.quality, "high");
    assert.equal(saved.source, "adobe");
    assert.equal(submitted.size, "3840x2160");
    assert.equal(submitted.source, "adobe");
    assert.equal(result.length, 15);
    assert.equal(calls, 2);
});

test("Firefly 拒绝蒙版，参考图传给编辑接口，auto 不指定尺寸", async (t) => {
    let submitted, task;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { assert.match(url, /images\/edits$/); submitted = JSON.parse(options.body); return json({ items: [] }); }
        return json({ items: task.ids.map((id) => ({ id, status: "success", data: [{ b64_json: "aW1hZ2U=" }] })), missing_ids: [] });
    });
    const reference = { id: "ref", name: "ref.png", type: "image/png", dataUrl: image };
    const request = resolveModelRequestConfig({ ...config, count: "1", size: "auto" }, option);
    await assert.rejects(requestBuiltinImages(request, "猫", [reference], reference), /不支持蒙版/);
    assert.equal(submitted, undefined);
    const result = await requestBuiltinImages(request, "猫", [reference], undefined, { onTask: (value) => { task = value; } });
    assert.deepEqual(submitted.images, [image]);
    assert.equal(Object.hasOwn(submitted, "mask"), false);
    assert.equal(submitted.source, "adobe");
    assert.equal(Object.hasOwn(submitted, "size"), false);
    assert.equal(result[0].dataUrl, image);
});

test("丢失提交确认后只查询原编号，缺失时保留任务", async (t) => {
    let posts = 0, queries = 0, task;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { posts++; throw new TypeError("网络中断"); }
        queries++;
        return json({ items: [], missing_ids: task.ids });
    });
    const request = resolveModelRequestConfig({ ...config, count: "1" }, option);
    await assert.rejects(requestBuiltinImages(request, "猫", [], undefined, { onTask: (value) => { task = value; } }), { code: "submission_uncertain" });
    assert.equal(posts, 1);
    assert.equal(queries, 1);
    assert.ok(task?.ids[0]);
    await assert.rejects(requestBuiltinImages(request, "猫", [], undefined, { task }), { code: "submission_uncertain" });
    assert.equal(posts, 1);
});

test("参数校验失败清除待提交任务，不启动查询或重试", async (t) => {
    const saved = [];
    const fetch = t.mock.method(globalThis, "fetch", async () => json({ error: { message: "尺寸非法", code: "invalid_image_size" } }, 400));
    const invalid = resolveModelRequestConfig({ ...config, count: "1", size: "4096x4096" }, option);
    await assert.rejects(requestBuiltinImages(invalid, "猫", [], undefined, { onTask: (task) => saved.push(task) }), /总像素/);
    assert.deepEqual(saved, []);
    assert.equal(fetch.mock.callCount(), 0);
    const request = resolveModelRequestConfig({ ...config, count: "1" }, option);
    await assert.rejects(requestBuiltinImages(request, "猫", [], undefined, { onTask: (task) => saved.push(task) }), { code: "invalid_image_size" });
    assert.ok(saved[0]);
    assert.equal(saved[1], undefined);
    assert.equal(fetch.mock.callCount(), 1);
});

test("提交前被拦截时只补失败的位置，重用原参数并换新编号", async (t) => {
    const posts = [], retries = [];
    const timeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => timeout(fn, 0));
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") {
            posts.push(JSON.parse(options.body));
            return json({ items: [] });
        }
        const [first, second] = new URL(url, "http://localhost").searchParams.get("ids").split(",");
        return json({ missing_ids: [], items: [
            posts.length === 1
                ? { id: first, status: "error", error: "网页模型与画布不一致，已取消提交", retryable: true }
                : { id: first, status: "success", data: [{ url: "/first" }] },
            { id: second, status: "success", data: [{ url: "/second" }] },
        ] });
    });
    const request = resolveModelRequestConfig({ ...config, count: "2", imageRetryCount: "" }, option);
    const tasks = [];
    const result = await requestBuiltinImages(request, "猫", [], undefined, {
        onTask: (task) => { tasks.push(task); }, onRetry: (event) => retries.push(event),
    });
    assert.deepEqual(posts.map((p) => p.n), [2, 1]);
    assert.deepEqual(posts[1], { ...posts[0], n: 1, client_task_id: posts[1].client_task_id });
    assert.notEqual(tasks[1].ids[0], tasks[0].ids[0]);
    assert.equal(tasks[1].ids[1], tasks[0].ids[1]);
    assert.deepEqual(retries.map((event) => [event.retryCount, event.nextDelayMs]), [[1, 1000]]);
    assert.deepEqual(result.map((image) => image.dataUrl), ["/first", "/second"]);
});

test("提交前补试遵守次数设置，暂停和恢复旧记录都不额外提交", async (t) => {
    let posts = 0, task;
    const timeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => timeout(fn, 0));
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") {
            posts++;
            return json({ items: [] });
        }
        const id = new URL(url, "http://localhost").searchParams.get("ids");
        return json({ missing_ids: [], items: [{ id, status: "error", error: "尚未提交", retryable: true }] });
    });
    const request = resolveModelRequestConfig({ ...config, count: "1", imageRetryCount: "2" }, option);
    const onTask = (next) => { task = next; };
    await assert.rejects(requestBuiltinImages({ ...request, imageRetryCount: "0" }, "猫", [], undefined), /尚未提交/);
    assert.equal(posts, 1);
    await assert.rejects(requestBuiltinImages(request, "猫", [], undefined), /已重试 2 次/);
    assert.equal(posts, 4);
    const controller = new AbortController();
    await assert.rejects(requestBuiltinImages(request, "猫", [], undefined, {
        onTask, signal: controller.signal, onRetry: () => controller.abort(),
    }), { name: "AbortError" });
    assert.equal(task, undefined);
    await assert.rejects(waitBuiltinImages({ id: "old", ids: ["old-0"], source: "adobe", model }), /尚未提交/);
    assert.equal(posts, 5);
});

test("批量存在结果未确认的任务时不自动重试其他失败任务", async (t) => {
    let task, posts = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { posts++; return json({ items: [] }); }
        return json({ items: [{ id: task.ids[0], status: "error", error: "failed", retryable: true }, { id: task.ids[1], status: "interrupted", error_code: "submission_uncertain" }], missing_ids: [] });
    });
    const selected = resolveModelRequestConfig({ ...config, count: "2", imageRetryCount: "1" }, option);
    await assert.rejects(requestBuiltinImages(selected, "猫", [], undefined, { onTask: (value) => { task = value; } }), { code: "submission_uncertain" });
    assert.equal(posts, 1);
    assert.equal(task.ids.length, 2);
});

test("恢复图片任务只请求续查接口，绝不再次创建", async (t) => {
    const calls = [];
    let queries = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        calls.push([url, options.method || "GET"]);
        if (options.method === "POST") return json({ id: "old-0", status: "running" });
        queries++;
        return json({ items: queries === 1 ? [{ id: "old-0", status: "interrupted", resumable: true }] : [{ id: "old-0", status: "success", data: [{ url: "/api/internal/images/old.png" }] }], missing_ids: [] });
    });
    const oldSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => oldSetTimeout(fn, 0));
    const result = await waitBuiltinImages({ id: "old", ids: ["old-0"], source: "adobe", model }, { resume: true });
    assert.equal(result[0].dataUrl, "/api/internal/images/old.png");
    assert.equal(calls.filter(([, method]) => method === "POST").length, 1);
    assert.match(calls.find(([, method]) => method === "POST")[0], /\/tasks\/old-0\/resume$/);
});

test("移除已退役渠道，Firefly 仅用于图片，同名外部视频模型保持可用", async () => {
    const oldOption = "builtin-gpt::firefly-veo31";
    const external = { ...defaultConfig.channels[0], id: "my-external", models: ["firefly-veo31"] };
    const legacy = { ...external, id: "builtin-gpt", builtinSource: "gpt" };
    const effective = normalizeAiConfig({ ...defaultConfig, channels: [external, legacy], videoModels: [oldOption, "my-external::firefly-veo31"], videoModel: oldOption });
    assert.ok(!effective.channels.some((channel) => channel.id === "builtin-gpt"));
    assert.equal(modelMatchesCapability(option, "video"), false);
    await assert.rejects(createVideoGenerationTask(config, "猫"), /不支持视频/);
    assert.deepEqual(effective.videoModels, ["my-external::firefly-veo31"]);
    assert.equal(effective.videoModel, "");
    assert.equal(resolveModelRequestConfig(effective, "my-external::firefly-veo31").model, "firefly-veo31");
    await assert.rejects(createVideoGenerationTask({ ...effective, model: oldOption }, "猫"), /已移除/);
});

test("旧内置视频和图片任务只读取历史状态，不发送续查或新提交", async (t) => {
    let finished = true;
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.method || "GET", "GET");
        assert.match(url, /\/tasks\?ids=old/);
        return json({ items: [{ id: "old", status: finished ? "success" : "interrupted", resumable: !finished, data: [{ url: "/api/internal/videos/example.mp4" }] }], missing_ids: [] });
    });
    const videoTask = { id: "old", provider: "builtin", model: "builtin-adobe::firefly-veo31" };
    const imageTask = { id: "old", ids: ["old"], source: "gpt", model: "gpt-image-2" };
    const result = await waitForVideoGenerationTask(defaultConfig, videoTask);
    assert.equal(result.url, "/api/internal/videos/example.mp4");
    finished = false;
    await assert.rejects(waitForVideoGenerationTask(defaultConfig, videoTask), /仅支持读取已完成/);
    await assert.rejects(waitBuiltinImages(imageTask, { resume: true }), { code: "builtin_source_removed" });
    assert.equal(fetch.mock.callCount(), 3);
});

test("结果文件读取失败时不把错误页面保存为素材", async (t) => {
    t.mock.method(globalThis, "fetch", async () => json({ error: { message: "读取失败" } }, 401));
    await assert.rejects(uploadImage("/api/internal/images/test.png"), /读取图片失败：401/);
    await assert.rejects(storeGeneratedVideo({ url: "/api/internal/videos/test.mp4" }), /检查服务后继续查询原任务/);
});

test("静态托管回退返回 JSON 错误，客户端不误认连接成功", async (t) => {
    t.mock.method(globalThis, "fetch", async () => json({ error: { message: "静态部署没有内置后端" } }));
    await assert.rejects(internalRequest("/health"), { status: 503, message: "静态部署没有内置后端" });
});

test("内置图片渠道拒绝文本请求，外部文本渠道仍流式输出", async (t) => {
    await assert.rejects(requestImageQuestion(config, [], () => {}), /仅支持图片/);
    let payload, headers;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(url, "https://api.openai.com/v1/responses");
        payload = JSON.parse(options.body);
        headers = options.headers;
        return new Response('data: {"type":"response.output_text.delta","delta":"你好"}\n\ndata: {"type":"response.completed","response":{"output":[]}}\n\n', { headers: { "content-type": "text/event-stream" } });
    });
    let streamed = "";
    const selected = { ...defaultConfig, model: defaultConfig.textModel };
    const answer = await requestImageQuestion(selected, [{ role: "user", content: "你好" }], (value) => { streamed = value; });
    assert.equal(Object.hasOwn(payload, "source"), false);
    assert.equal(payload.model, "gpt-5.5");
    assert.equal(payload.stream, true);
    assert.equal(headers.Accept, "text/event-stream");
    assert.equal(answer, "你好");
    assert.equal(streamed, "你好");
});
