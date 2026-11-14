import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) specifier = new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href;
    if (["./model-script", "./builtin", "./image-retry", "./image-log"].includes(specifier)) specifier += ".ts";
    return next(specifier, context);
} });

const { BUILTIN_CHANNELS, defaultConfig, resolveModelRequestConfig } = await import("../../stores/use-config-store.ts");
const { requestBuiltinImages, waitBuiltinImages } = await import("./builtin.ts");
const { internalRequest } = await import("./builtin.ts");
const { requestGeneration, requestEdit, requestImageQuestion } = await import("./image.ts");
const { createVideoGenerationTask, waitForVideoGenerationTask } = await import("./video.ts");
const { storeGeneratedVideo } = await import("./video.ts");
const { uploadImage } = await import("../image-storage.ts");
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const channel = (source, models) => ({ ...BUILTIN_CHANNELS.find((item) => item.builtinSource === source), models });
const config = (source, model) => ({ ...defaultConfig, channels: [channel(source, [model])], model: `builtin-${source}::${model}`, imageResolution: "4k", size: "3840x2160", quality: "high", count: "15" });
const image = "data:image/png;base64,aW1hZ2U=";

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
    const result = await requestBuiltinImages(resolveModelRequestConfig(config("adobe", "firefly-gpt-image-2"), "builtin-adobe::firefly-gpt-image-2"), "猫", [], undefined, { onTask: (task) => { saved = task; } });
    assert.equal(submitted.n, 15);
    assert.equal(submitted.size, "3840x2160");
    assert.equal(submitted.source, "adobe");
    assert.equal(result.length, 15);
    assert.equal(calls, 2);
});

test("参考图和蒙版传给编辑接口，auto 不发送指定尺寸", async (t) => {
    let submitted, task;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { assert.match(url, /images\/edits$/); submitted = JSON.parse(options.body); return json({ items: [] }); }
        return json({ items: task.ids.map((id) => ({ id, status: "success", data: [{ b64_json: "aW1hZ2U=" }] })), missing_ids: [] });
    });
    const reference = { id: "ref", name: "ref.png", type: "image/png", dataUrl: image };
    const request = resolveModelRequestConfig({ ...config("gpt", "gpt-image-2"), count: "1", size: "auto" }, "builtin-gpt::gpt-image-2");
    const result = await requestBuiltinImages(request, "猫", [reference], reference, { onTask: (value) => { task = value; } });
    assert.deepEqual(submitted.images, [image]);
    assert.equal(submitted.mask, image);
    assert.equal(submitted.source, "gpt");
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
    const request = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "1" }, "builtin-adobe::firefly-gpt-image-2");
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
    const request = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "1", size: "4096x4096" }, "builtin-adobe::firefly-gpt-image-2");
    await assert.rejects(requestBuiltinImages(request, "猫", [], undefined, { onTask: (task) => saved.push(task) }), { code: "invalid_image_size" });
    assert.ok(saved[0]);
    assert.equal(saved[1], undefined);
    assert.equal(fetch.mock.callCount(), 1);
});

test("Adobe 明确失败后按设置重试，文生图和参考图编辑保留参数", async (t) => {
    const oldSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => oldSetTimeout(fn, 0));
    let task, posts, events;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") {
            const body = JSON.parse(options.body);
            assert.equal(task.ids[0], `${body.client_task_id}-0`);
            posts.push({ url, body });
            return json({ items: [] });
        }
        return json({ items: [{ id: task.ids[0], status: posts.length === 1 ? "error" : "success", error: "image_unsafe", error_code: "content_policy_violation", error_status: 400, data: [{ url: "/api/internal/images/result.png" }] }], missing_ids: [] });
    });
    const selected = { ...config("adobe", "firefly-gpt-image-2"), count: "1", imageRetryCount: "1" };
    const reference = { id: "ref", name: "ref.png", type: "image/png", dataUrl: image };
    for (const edit of [false, true]) {
        posts = []; events = []; task = undefined;
        const options = { onTask: (value) => { task = value; }, onRetry: (event) => events.push(event) };
        const result = edit ? await requestEdit(selected, "猫", [reference], reference, options) : await requestGeneration(selected, "猫", options);
        assert.equal(result[0].dataUrl, "/api/internal/images/result.png");
        assert.equal(posts.length, 2);
        assert.notEqual(posts[0].body.client_task_id, posts[1].body.client_task_id);
        assert.deepEqual({ ...posts[1].body, client_task_id: posts[0].body.client_task_id }, posts[0].body);
        assert.match(posts[1].url, edit ? /images\/edits$/ : /images\/generations$/);
        if (edit) { assert.deepEqual(posts[1].body.images, [image]); assert.equal(posts[1].body.mask, image); }
        assert.equal(events[0].retryCount, 1);
        assert.equal(events[0].nextDelayMs, 1000);
    }
});

test("批量只重新提交明确失败的图片，保留其他原任务", async (t) => {
    const oldSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => oldSetTimeout(fn, 0));
    let task;
    const posts = [], snapshots = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") {
            const body = JSON.parse(options.body);
            assert.ok(task.ids.includes(`${body.client_task_id}-0`));
            posts.push(body);
            return json({ items: [] });
        }
        return json({ items: task.ids.map((id, i) => ({ id, status: posts.length === 1 && i === 1 ? "error" : "success", error: "job failed", data: [{ url: `/api/internal/images/${id}.png` }] })), missing_ids: [] });
    });
    const selected = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "3", imageRetryCount: "1" }, "builtin-adobe::firefly-gpt-image-2");
    const result = await requestBuiltinImages(selected, "猫", [], undefined, { onTask: (value) => { task = value; snapshots.push([...value.ids]); } });
    assert.equal(result.length, 3);
    assert.deepEqual(posts.map((body) => body.n), [3, 1]);
    assert.equal(snapshots[0][0], snapshots[1][0]);
    assert.equal(snapshots[0][2], snapshots[1][2]);
    assert.notEqual(snapshots[0][1], snapshots[1][1]);
});

test("达到重试次数、非法参数和过期凭据时停止重试", async (t) => {
    const oldSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => oldSetTimeout(fn, 0));
    let task, posts = 0, failure;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { posts++; return json({ items: [] }); }
        return json({ items: [{ id: task.ids[0], status: "error", ...failure }], missing_ids: [] });
    });
    const base = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "1" }, "builtin-adobe::firefly-gpt-image-2");
    for (const [limit, error, expectedPosts] of [["0", { error: "job failed" }, 1], ["1", { error: "job failed" }, 2], ["", { error: "尺寸非法", error_code: "invalid_image_size", error_status: 400 }, 1], ["", { error: "凭据失效", error_code: "firefly_credentials_expired", error_status: 503 }, 1], ["", { error: "bad request", error_status: 422 }, 1]]) {
        posts = 0; failure = error;
        await assert.rejects(requestBuiltinImages({ ...base, imageRetryCount: limit }, "猫", [], undefined, { onTask: (value) => { task = value; } }), { code: "task_failed" });
        assert.equal(posts, expectedPosts);
    }
});

test("结果未确认或取消时不自动重新提交", async (t) => {
    let task, posts = 0, interrupted = true;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { posts++; return json({ items: [] }); }
        return json({ items: [{ id: task.ids[0], status: interrupted ? "interrupted" : "error", error: "待确认", error_code: "submission_uncertain" }], missing_ids: [] });
    });
    const selected = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "1", imageRetryCount: "1" }, "builtin-adobe::firefly-gpt-image-2");
    await assert.rejects(requestBuiltinImages(selected, "猫", [], undefined, { onTask: (value) => { task = value; } }), { code: "submission_uncertain" });
    assert.equal(posts, 1);
    interrupted = false;
    const controller = new AbortController();
    await assert.rejects(requestBuiltinImages(selected, "猫", [], undefined, { signal: controller.signal, onTask: (value) => { task = value; }, onRetry: () => controller.abort() }), { name: "AbortError" });
    assert.equal(posts, 2);
});

test("限流按次数重试，重试提交的确认丢失后只查询新编号", async (t) => {
    const oldSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => oldSetTimeout(fn, 0));
    let task, posts = 0;
    const saved = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") {
            const body = JSON.parse(options.body);
            assert.equal(task.ids[0], `${body.client_task_id}-0`);
            if (++posts === 2) throw new TypeError("提交确认丢失");
            return json({ items: [] });
        }
        if (posts === 1) return json({ items: [{ id: task.ids[0], status: "error", error: "rate limited", error_status: 429 }], missing_ids: [] });
        return json({ items: [], missing_ids: task.ids });
    });
    const selected = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "1", imageRetryCount: "5" }, "builtin-adobe::firefly-gpt-image-2");
    await assert.rejects(requestBuiltinImages(selected, "猫", [], undefined, { onTask: (value) => { task = value; saved.push(value.ids[0]); } }), { code: "submission_uncertain" });
    assert.equal(posts, 2);
    assert.notEqual(saved[0], saved[1]);
    assert.equal(task.ids[0], saved[1]);
});

test("批量存在结果未确认的任务时不自动重试其他失败任务", async (t) => {
    let task, posts = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { posts++; return json({ items: [] }); }
        return json({ items: [{ id: task.ids[0], status: "error", error: "failed" }, { id: task.ids[1], status: "interrupted", error_code: "submission_uncertain" }], missing_ids: [] });
    });
    const selected = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "2", imageRetryCount: "1" }, "builtin-adobe::firefly-gpt-image-2");
    await assert.rejects(requestBuiltinImages(selected, "猫", [], undefined, { onTask: (value) => { task = value; } }), { code: "submission_uncertain" });
    assert.equal(posts, 1);
    assert.equal(task.ids.length, 2);
});

test("批量重试因参数拒绝时保留原任务编号", async (t) => {
    const oldSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn) => oldSetTimeout(fn, 0));
    let task, posts = 0;
    const saved = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") return ++posts === 1 ? json({ items: [] }) : json({ error: { message: "参数无效", code: "invalid_request" } }, 400);
        return json({ items: [{ id: task.ids[0], status: "error", error: "failed" }, { id: task.ids[1], status: "running" }], missing_ids: [] });
    });
    const selected = resolveModelRequestConfig({ ...config("adobe", "firefly-gpt-image-2"), count: "2", imageRetryCount: "1" }, "builtin-adobe::firefly-gpt-image-2");
    await assert.rejects(requestBuiltinImages(selected, "猫", [], undefined, { onTask: (value) => { task = value; saved.push([...value.ids]); } }), { code: "invalid_request" });
    assert.equal(posts, 2);
    assert.notEqual(saved[0][0], saved[1][0]);
    assert.deepEqual(saved[2], saved[0]);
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
    const result = await waitBuiltinImages({ id: "old", ids: ["old-0"], source: "adobe", model: "firefly-gpt-image-2" }, { resume: true });
    assert.equal(result[0].dataUrl, "/api/internal/images/old.png");
    assert.equal(calls.filter(([, method]) => method === "POST").length, 1);
    assert.match(calls.find(([, method]) => method === "POST")[0], /\/tasks\/old-0\/resume$/);
});

test("Ray 视频先持久化编号，尺寸映射后只轮询该编号", async (t) => {
    let task, submitted, posts = 0;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "POST") { posts++; submitted = JSON.parse(options.body); assert.equal(task.id, submitted.client_task_id); return json({ id: task.id, status: "queued" }); }
        return json({ items: [{ id: task.id, status: "success", data: [{ url: "/api/internal/videos/example.mp4" }] }], missing_ids: [] });
    });
    const selected = { ...config("adobe", "firefly-ray314"), size: "1680x720", videoSeconds: "6", vquality: "2160" };
    task = await createVideoGenerationTask(selected, "猫", [], [], [], { onTask: (value) => { task = value; } });
    assert.equal(submitted.aspect_ratio, "21:9");
    assert.equal(submitted.seconds, 5);
    assert.equal(submitted.resolution, "2160p");
    const result = await waitForVideoGenerationTask(selected, task);
    assert.equal(result.url, "/api/internal/videos/example.mp4");
    assert.equal(posts, 1);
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

test("内置文本请求保持流式输出且不向前端发送账号凭据", async (t) => {
    let payload, headers;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(url, "/api/internal/text");
        payload = JSON.parse(options.body);
        headers = options.headers;
        return new Response('data: {"type":"response.output_text.delta","delta":"你好"}\n\ndata: {"type":"response.completed","response":{"output":[]}}\n\n', { headers: { "content-type": "text/event-stream" } });
    });
    let streamed = "";
    const selected = { ...config("gpt", "auto"), count: "1" };
    const answer = await requestImageQuestion(selected, [{ role: "user", content: "你好" }], (value) => { streamed = value; });
    assert.equal(payload.source, "gpt");
    assert.equal(payload.model, "auto");
    assert.equal(headers.Authorization, undefined);
    assert.equal(answer, "你好");
    assert.equal(streamed, "你好");
});
