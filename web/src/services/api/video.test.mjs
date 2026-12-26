import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import axios from "axios";

registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) specifier = new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href;
    if (["./model-script", "./builtin", "./image-retry"].includes(specifier)) specifier += ".ts";
    return next(specifier, context);
} });
const { defaultConfig, createModelChannel } = await import("../../stores/use-config-store.ts");
const { createVideoGenerationTask, requestVideoGeneration, pollVideoGenerationTask, waitForVideoGenerationTask } = await import("./video.ts");
const channel = createModelChannel({ id: "video", baseUrl: "https://video.example", apiKey: "test-key", models: ["sora-2"] });
const config = { ...defaultConfig, channels: [channel], model: "video::sora-2", videoModel: "video::sora-2" };

test("视频首帧和普通参考图区分提交，不混用素材也不向不支持的模型降级", async (t) => {
    const seedance = { ...config, model: "video::seedance-2.0", channels: [{ ...channel, models: ["seedance-2.0"] }] };
    const image = { dataUrl: "data:image/png;base64,YQ==" };
    const first = { ...image, role: "first_frame" };
    const post = t.mock.method(axios, "post", async () => ({ data: { id: "mock" } }));
    await assert.rejects(createVideoGenerationTask(config, "雨", Array(8).fill(image)), /最多支持 7 张/);
    await assert.rejects(createVideoGenerationTask(config, "雨", [first]), /不支持指定首帧/);
    await assert.rejects(createVideoGenerationTask(seedance, "雨", [first, image]), /单张/);
    await assert.rejects(createVideoGenerationTask(seedance, "雨", [first], [{}]), /单张/);
    assert.equal(post.mock.callCount(), 0);
    await createVideoGenerationTask(seedance, "雨", [first]);
    await createVideoGenerationTask(seedance, "雨", [image]);
    const payload = post.mock.calls[0].arguments[1];
    assert.equal(payload.content[0].text, "雨");
    assert.equal(payload.content[1].role, "first_frame");
    assert.equal(payload.ratio, "adaptive");
    assert.equal(post.mock.calls[1].arguments[1].content[1].role, "reference_image");
});

test("任务先交给画布保存，刷新后只查询原 ID，不重复创建", async (t) => {
    let creates = 0, queries = 0, saved;
    t.mock.method(axios, "post", async () => { creates++; return { data: { id: "task/1" } }; });
    t.mock.method(axios, "get", async (url) => {
        queries++;
        assert.match(url, /task%2F1/);
        return { data: url.endsWith("/content") ? new Blob(["video"], { type: "video/mp4" }) : { id: "task/1", status: "completed" } };
    });
    await requestVideoGeneration(config, "视频", [], [], [], { onTask(task) { assert.equal(queries, 0); saved = JSON.parse(JSON.stringify(task)); } });
    assert.equal(saved.id, "task/1");
    assert.equal(JSON.stringify(saved).includes("test-key"), false);
    assert.ok((await waitForVideoGenerationTask(config, saved)).blob);
    assert.equal(creates, 1);
    assert.equal(queries, 4);
});

test("原渠道改变、模型移除或取消查询时，不切换渠道和重提任务", async (t) => {
    t.mock.method(axios, "get", () => { throw new Error("不应发请求"); });
    const task = { id: "paid", provider: "openai", model: config.model, baseUrl: channel.baseUrl };
    await assert.rejects(pollVideoGenerationTask({ ...config, channels: [{ ...channel, baseUrl: "https://other.example" }] }, task), /渠道地址已改变/);
    await assert.rejects(pollVideoGenerationTask({ ...config, channels: [{ ...channel, models: [] }] }, task), /不可用/);
    await assert.rejects(waitForVideoGenerationTask(config, task, { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("自定义脚本接收参考视频音频，并用持久化任务 ID 查询状态", async () => {
    const script = `if (params.taskId) return { status: "completed", url: "https://media.example/" + params.taskId + ".mp4" };
if (videos[0] !== "data:video/mp4;base64,dg==" || audios[0] !== "https://media.example/ref.mp3") throw Error("参考素材错误");
return { id: "script-paid" };`;
    const scripted = { ...config, channels: [{ ...channel, modelScripts: { "sora-2": script } }] };
    const task = await createVideoGenerationTask(scripted, "测试", [], [{ url: "data:video/mp4;base64,dg==" }], [{ url: "https://media.example/ref.mp3" }]);
    assert.equal(task.remote, true);
    const resumed = await pollVideoGenerationTask(scripted, JSON.parse(JSON.stringify(task)));
    assert.equal(resumed.status, "completed");
    assert.equal(resumed.result.url, "https://media.example/script-paid.mp4");
    const failed = { ...scripted, channels: [{ ...channel, modelScripts: { "sora-2": 'return { status: "failed", error: { message: "额度不足" } };' } }] };
    assert.deepEqual(await pollVideoGenerationTask(failed, task), { status: "failed", error: "额度不足" });
    await assert.rejects(waitForVideoGenerationTask(failed, task), { message: "额度不足", cause: "video_task_failed" });
    const immediate = { ...scripted, channels: [{ ...channel, modelScripts: { "sora-2": 'return { id: "done", url: "data:video/mp4;base64,dg==" };' } }] };
    assert.equal((await requestVideoGeneration(immediate, "测试")).url, "data:video/mp4;base64,dg==");
});
