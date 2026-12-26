import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../../../../backend/scripts/firefly-web.user.js", import.meta.url), "utf8");
const job = {
    id: "first", prompt: "一朵花", images: [], parameters: {}, limit: 3,
    model: "firefly-gpt-image-2.6-sunburst", family: "gpt-image", version: "gpt-image-2.6-aurora",
};
const target = job.family + "@" + job.version;
const name = "GPT Image 2.6 Sunburst";

// 运行实际接单脚本。页面与消息均为本地替身，发出的请求只进入下面的 fetch 计数器。
async function firstImage(scenario) {
    const finished = Promise.withResolvers();
    const calls = { choices: 0, starts: 0, clicks: 0, sent: 0 };
    let now = 0, reply, claimed = false, expanded = false;
    let value = ["cold", "stuck", "disabled"].includes(scenario) ? "gpt-image@2" : target;
    const browser = {
        addEventListener(_, handler) { reply = handler; },
        postMessage({ id, action, data, definitive, retryable, ready, login_required }) {
            if (action === "poll" && ["loading", "login", "login-link"].includes(scenario)) {
                finished.resolve({ ready, login_required });
                return;
            }
            if (action === "poll" && claimed) return;
            claimed = true;
            if (action === "start") calls.starts++;
            if (action === "result" || action === "error") finished.resolve({ action, data, calls, definitive, retryable });
            reply({ data: { id, status: 200, response: action === "poll" ? job : {} } });
        },
    };
    const window = {
        chrome: { webview: browser }, addEventListener() {},
        XMLHttpRequest: class {
            open() {}
            abort() {}
            send() { calls.sent++; }
        },
        async fetch() {
            calls.sent++;
            if (scenario === "disconnected") throw new TypeError("连接中断");
            return Response.json({ outputs: [{ image: { presignedUrl: "https://pre-signed-firefly-prod.s3-accelerate.amazonaws.com/test" } }] });
        },
    };
    window.top = window;

    const control = (innerText) => ({
        innerText, getClientRects: () => [1], querySelectorAll: () => [],
        getAttribute(key) { return this[key] ?? null; }, hasAttribute: () => false,
    });
    const summary = control(name + " · Auto");
    summary.click = () => { expanded = !expanded; };
    const picker = {
        ...control(name), localName: "sp-picker", click() { picker.open = true; },
        get value() { return value; }, set value(next) { if (scenario !== "stuck") value = next; },
        dispatchEvent() {},
    };
    const option = {
        ...control(name), id: target, disabled: scenario === "disabled", matches: () => true, scrollIntoView() {},
        click() { calls.choices++; picker.value = target; picker.open = false; summary.innerText = name + " · Auto"; },
    };
    const editor = control("");
    editor.focus = () => {
        if (scenario === "reset") {
            value = "gpt-image@2";
            summary.innerText = "GPT Image 2 · Auto";
        }
    };
    const generate = control("生成");
    generate.click = () => {
        calls.clicks++;
        if (scenario === "unknown") return;
        const url = "https://firefly-3p.ff.adobe.io/v2/3p-images/generate-async";
        const body = JSON.stringify({
            prompt: scenario === "prompt" ? "旧提示词" : job.prompt,
            modelId: job.family,
            modelVersion: ["payload", "xhr"].includes(scenario) ? "2" : value.split("@")[1],
            referenceBlobs: scenario === "references" ? [{}] : [],
        });
        if (scenario === "xhr") {
            const request = new window.XMLHttpRequest();
            request.open("POST", url);
            request.send(body);
        } else {
            void window.fetch(url, { method: "POST", body }).catch(() => {});
        }
    };
    const document = {
        execCommand(command, _, text) {
            if (command === "insertText" && scenario === "write") return false;
            if (command === "insertText") editor.innerText = text;
            return true;
        },
        querySelectorAll(selector) {
            if (scenario === "loading") return [];
            if (selector.startsWith("button,")) {
                if (scenario === "login") return [summary, generate, control("登录")];
                if (scenario === "login-link" && selector.includes("a[href]")) return [control("Sign in")];
                summary["aria-expanded"] = String(expanded);
                return [summary, generate];
            }
            if (selector.startsWith("sp-picker,")) return expanded ? [picker] : [];
            if (selector.startsWith("sp-menu-item,")) return picker.open ? [option] : [];
            if (selector.includes("contenteditable")) return [editor];
            return [];
        },
    };
    runInNewContext(script, {
        window, document, crypto, URL, URLSearchParams, Event, navigator: { onLine: true },
        location: { origin: "https://firefly.adobe.com", pathname: "/image-generate" },
        getComputedStyle: () => ({ visibility: "visible" }), Date: { now: () => now },
        setTimeout(fn, ms) {
            if (ms < 10000 || (scenario === "unknown" && ms === 45000)) {
                now += ms;
                queueMicrotask(fn);
            }
        },
        clearTimeout() {}, setInterval() {}, clearInterval() {},
    });
    return finished.promise;
}

test("内置 Firefly 只在有明确登录入口时报登录，不把加载中的空页面当作掉线", async () => {
    assert.deepEqual(await firstImage("loading"), { ready: false, login_required: false });
    for (const scenario of ["login", "login-link"]) {
        assert.deepEqual(await firstImage(scenario), { ready: false, login_required: true });
    }
});

test("Firefly 首张以展开后的实际选值为准，填写提示词后回退也只提交一次", async () => {
    for (const scenario of ["cold", "reset", "ready"]) {
        const { action, calls } = await firstImage(scenario);
        assert.equal(action, "result", scenario);
        assert.deepEqual(calls, { choices: scenario === "ready" ? 0 : 1, starts: 1, clicks: 1, sent: 1 });
    }
});

test("Firefly 明确未发出的选模、提示词和参考图错误允许画布补试，原任务不二次点击", async () => {
    for (const scenario of ["stuck", "write", "payload", "xhr", "prompt", "references"]) {
        const { action, data, definitive, retryable, calls } = await firstImage(scenario);
        assert.equal(action, "error", scenario);
        assert.equal(definitive, true, scenario);
        assert.equal(retryable, true, scenario);
        if (scenario === "payload") assert.match(data, /网页模型与画布不一致/);
        const clicks = ["stuck", "write"].includes(scenario) ? 0 : 1;
        assert.deepEqual([calls.starts, calls.clicks, calls.sent], [clicks, clicks, 0], scenario);
    }
});

test("Firefly 模型不可用、点击后未观察到请求或发送后断连都不自动补试", async () => {
    for (const scenario of ["disabled", "unknown", "disconnected"]) {
        const { action, definitive, retryable, calls } = await firstImage(scenario);
        assert.equal(action, "error", scenario);
        assert.equal(definitive, scenario === "disabled", scenario);
        assert.equal(retryable, false, scenario);
        assert.equal(calls.sent, scenario === "disconnected" ? 1 : 0, scenario);
    }
});
