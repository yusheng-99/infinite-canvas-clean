// ==UserScript==
// @name         无限画布 · Firefly 网页生成
// @namespace    infinite-canvas.local
// @version      1.4.3
// @description  仅在画布打开的专用生成页接收本机图片任务。普通 Firefly 标签页不参与。
// @match        https://firefly.adobe.com/*
// @run-at       document-start
// @noframes
// @grant        unsafeWindow
// @grant        GM.xmlHttpRequest
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @connect      pre-signed-firefly-prod.s3-accelerate.amazonaws.com
// @updateURL    none
// @downloadURL  none
// ==/UserScript==

(() => {
    "use strict";
    if (window !== window.top || location.origin !== "https://firefly.adobe.com") return;
    const browser = typeof unsafeWindow === "undefined" ? window.chrome?.webview : null;
    const page = browser ? window : unsafeWindow;
    if (!browser) {
        const marker = "infinite-canvas:firefly-worker";
        if (location.hash === "#infinite-canvas") sessionStorage.setItem(marker, "on");
        if (sessionStorage.getItem(marker) !== "on") {
            GM_registerMenuCommand("用此页接收画布任务", () => {
                sessionStorage.setItem(marker, "on");
                location.reload();
            });
            return;
        }
    }

    const key = "__LOCAL_BRIDGE_KEY__";
    const client = crypto.randomUUID();
    const local = "http://127.0.0.1:3000/api/internal/firefly/web/worker";
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const clean = (value) => String(value || "").replace(/[\u200b-\u200f\ufeff]/g, "").trim();
    const compact = (value) => clean(value).replace(/\s+/g, "").toLowerCase();
    const models = {
        "firefly-gpt-image-2.6-sunburst": "GPT Image 2.6 Sunburst",
        "firefly-gpt-image-2.6-flare": "GPT Image 2.6 Flare",
        "firefly-gpt-image-2.5-sunburst": "GPT Image 2.5 Sunburst",
        "firefly-gpt-image-2.5-flare": "GPT Image 2.5 Flare",
        "firefly-gpt-image-2": "GPT Image 2",
        "firefly-image-4": "Firefly Image 4",
        "firefly-nano-banana-pro": "Nano Banana Pro",
        "firefly-nano-banana2": "Nano Banana 2",
    };

    class UserMessage extends Error {}
    class RetryableSetupError extends UserMessage {}

    // 输入框只交给正在提交的那一张，回图只按网页确认的编号分派。
    let submitting = null;
    const waiting = new Map();
    let paused = false;
    let retryAt = 0;
    let status;
    function show(text) {
        if (!document.body) return;
        if (!status) {
            status = document.createElement("button");
            status.type = "button";
            status.title = "点击暂停或继续接收任务，当前任务不受影响";
            status.style.cssText = "position:fixed;right:16px;top:68px;z-index:2147483647;color-scheme:light dark;background:Canvas;color:CanvasText;border:1px solid ButtonBorder;border-radius:8px;padding:7px 12px;font:13px system-ui;cursor:pointer";
            status.onclick = () => {
                paused = !paused;
                show(paused ? "已暂停接单" : "连接中");
            };
            document.body.append(status);
        }
        status.textContent = "无限画布 · " + (paused ? "已暂停接单" : text);
    }

    // 仅重试可重复传输的数据，不重试网页提交或点击生成。
    async function retryTransfer(transfer) {
        for (let attempt = 0; ; attempt++) {
            try { return await transfer(); }
            catch (error) {
                if (error instanceof UserMessage || attempt >= 5) throw error;
                await sleep(1000 * 2 ** attempt);
            }
        }
    }

    // 内置页直接与宿主通信，不安装扩展，也不使用外部脚本的本机配对码。
    const post = browser?.postMessage.bind(browser);
    const pending = new Map();
    browser?.addEventListener("message", ({ data }) => pending.get(data.id)?.(data));

    function nativeRequest(message) {
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("内置浏览器连接超时")), 60000);
            pending.set(id, response => {
                clearTimeout(timer);
                resolve(response);
            });
            post({ id, key, ...message });
        }).finally(() => pending.delete(id));
    }

    async function bridge(action, job = "", data, ready = false, extra = {}) {
        const query = new URLSearchParams({ action, client, job, ready: String(ready), ...extra });
        const response = browser ? await nativeRequest({ action, job, data, ready, ...extra }) : await GM.xmlHttpRequest({
            method: "POST", url: local + "?" + query, anonymous: true, timeout: 60000,
            headers: { "X-Canvas-Bridge": key, "Content-Type": data instanceof Blob ? data.type : "text/plain" },
            data, responseType: "json",
        });
        if (response.status === 403 && !browser) throw new UserMessage("请从画布重新安装脚本");
        if (browser && action === "result" && response.status === 400) throw new UserMessage("网页原图下载失败，请查看生成记录");
        if (!response.status || response.status === 408 || response.status >= 500) throw new Error("本机连接中断");
        if (response.status !== 200) throw new UserMessage("画布连接失败或任务已结束");
        return response.response;
    }

    // Firefly 的输入框和选择器使用多层开放的 Shadow DOM。
    function all(selector, root = document) {
        const items = [...root.querySelectorAll(selector)];
        for (const el of root.querySelectorAll("*")) {
            if (el.shadowRoot) items.push(...all(selector, el.shadowRoot));
        }
        return items;
    }

    function visible(el) {
        return el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
    }

    function labels(el) {
        const slots = [...el.querySelectorAll("slot")].flatMap(slot => slot.assignedNodes({ flatten: true }));
        return [el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("label"), el.innerText,
            el.textContent, slots.map(node => node.textContent).join(" ")]
            .filter(Boolean).map(compact);
    }

    const buttons = "button,[role=button],sp-button,sp-action-button";

    function button(pattern, exclude) {
        return all(buttons).find(el => {
            if (!visible(el)) return false;
            const names = labels(el);
            return names.some(text => pattern.test(text)) && (!exclude || !names.some(text => exclude.test(text)));
        });
    }

    function editor() {
        const fields = all('[contenteditable="true"],[contenteditable="plaintext-only"],textarea').filter(visible);
        return fields.find(el => /描述|提示|describe|prompt/i.test([el.getAttribute("aria-label"), el.placeholder, el.getAttribute("data-placeholder")].join(" ")))
            || (fields.length === 1 ? fields[0] : null);
    }

    async function waitFor(read, message, timeout = 8000) {
        const deadline = Date.now() + timeout;
        do {
            const value = read();
            if (value) return value;
            await sleep(250);
        } while (Date.now() < deadline);
        if (message) throw new UserMessage(message);
        return null;
    }

    function setPrompt(field, prompt) {
        field.focus();
        if (field.tagName === "TEXTAREA") {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
            setter.call(field, prompt);
            field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: prompt }));
        } else {
            document.execCommand("selectAll", false);
            if (!document.execCommand("insertText", false, prompt)) throw new RetryableSetupError("无法填写 Firefly 提示词");
        }
    }

    // 底栏的「模型 · Auto」只打开设置，面板内的控件才打开模型列表。
    const settings = /^(?:生成式设置|生成设置|generativesettings|generationsettings|[^·•]+[·•](?:auto|自动|\d+:\d+))$/i;
    const modelName = /^(?:gptimage|fireflyimage|gemini|flux|imagen|seedream|nanobanana)[^·•]*$/i;

    function modelControls() {
        const summary = button(settings);
        const expanded = summary?.getAttribute("aria-expanded");
        const picker = all("sp-picker,[role=combobox],[aria-haspopup=listbox]").find(el => {
            if (!visible(el)) return false;
            const names = labels(el.shadowRoot?.querySelector("button") || el);
            return !names.some(text => settings.test(text)) &&
                (String(el.value || el.getAttribute("value")).includes("@") || names.some(text => modelName.test(text)));
        });
        return { summary, expanded, picker: picker || (expanded !== "false" && button(modelName, settings)) };
    }

    function openPicker(picker) {
        const trigger = picker.shadowRoot?.querySelector("button") || picker;
        trigger.click();
    }

    async function selectQuality(job) {
        const detail = job.parameters.generationSettings?.detailLevel;
        if (!detail) return;
        const names = { 1: ["低", "low"], 3: ["中", "medium"], 5: ["高", "high"], 7: ["超高", "veryhigh", "extrahigh"], 9: ["最高", "maximum", "max"] };
        const control = all("#quality").find(visible);
        if (!control) return;
        const matches = el => labels(el).some(text => names[detail].some(name => text === name || text === name + name));
        const trigger = all("button,sp-picker", control.shadowRoot || control).find(visible) || control;
        if (matches(trigger)) return;
        openPicker(trigger);
        const option = await waitFor(() => all('sp-menu-item,[role=option],[role=menuitemradio]')
            .find(el => visible(el) && (matches(el) || el.getAttribute("value") === String(detail))),
            "网页上找不到所选画质，请检查 Firefly 的画质选项");
        option.click();
        await sleep(350);
    }

    function matchesModel(el, job) {
        if (!el) return false;
        const id = job.family + "@" + job.version;
        const value = el.value || el.getAttribute("value");
        // 初次加载时显示名和选值可能分属两次渲染，明确的模型编号优先。
        if (String(value).includes("@")) return value === id;
        if (el.id?.includes("@")) return el.id === id;
        const target = compact(models[job.model]);
        const trigger = el.shadowRoot?.querySelector("button");
        const names = [compact(el.itemText), ...labels(el), ...(trigger ? labels(trigger) : [])];
        return names.some(text => text.split(/[·•]/, 1)[0] === target ||
            (target.startsWith("nanobanana") && text.includes(target) && !text.includes("nanobanana2.1")));
    }

    async function selectModel(job, attempt) {
        const rows = "sp-menu-item,[role=option],[role=menuitem],[role=menuitemradio]";
        const before = modelControls();
        if (before.summary && !before.picker && before.expanded !== "true") {
            before.summary.click();
            await sleep(350);
        }
        // 不沿用展开前的底栏结果，面板重绘后只认当前选择器。
        let value;
        const selected = ({ summary, picker, expanded }) => picker
            ? matchesModel(picker, job) || (value && picker.value === value)
            : expanded !== "true" && matchesModel(summary, job);
        try {
            let opened;
            const choice = await waitFor(() => {
                const controls = modelControls();
                if (selected(controls)) return true;
                const items = all(rows + ',[id*="@"]');
                const option = items.find(el => el.matches(rows) && visible(el) && matchesModel(el, job)) ||
                    items.find(el => el.id.includes("@") && visible(el) && matchesModel(el, job));
                if (option) return option;
                const { picker } = controls;
                if (picker && picker !== opened) {
                    opened = picker;
                    if (!attempt && picker.localName === "sp-picker") picker.open = true;
                    else if (!picker.open && picker.getAttribute("aria-expanded") !== "true") openPicker(picker);
                }
            }, null, 4000);
            if (!choice) return false;
            if (choice !== true) {
                if (choice.disabled || choice.getAttribute("aria-disabled") === "true") {
                    throw new UserMessage(models[job.model] + " 在当前网页不可选");
                }
                value = choice.value || choice.getAttribute("value") || (choice.id?.includes("@") ? choice.id : "");
                choice.scrollIntoView({ block: "nearest" });
                choice.click();
                await sleep(350);
                const current = modelControls();
                if (current.picker?.localName === "sp-picker" && value && !selected(current)) {
                    current.picker.value = value;
                    current.picker.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
                }
                if (!await waitFor(() => selected(modelControls()), null, 3000)) return false;
            }
            const { picker } = modelControls();
            if (picker?.open) picker.open = false;
            await selectQuality(job);
            return selected(modelControls());
        } finally {
            const { summary, picker, expanded } = modelControls();
            if (picker?.open) picker.open = false;
            if (expanded === "true" || (picker && expanded !== "false")) summary?.click();
            await sleep(350);
        }
    }

    async function fillReferences(images) {
        if (!images.length) return;
        const transfer = new DataTransfer();
        for (const [index, url] of images.entries()) {
            const blob = await (await fetch(url)).blob();
            transfer.items.add(new File([blob], "image-" + (index + 1) + "." + blob.type.split("/")[1], { type: blob.type }));
        }
        const inputs = all('input[type=file]').filter(el => el.accept.includes("image") && (el.multiple || images.length === 1));
        if (inputs.length === 1) {
            const input = inputs[0];
            input.files = transfer.files;
            input.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        } else {
            editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, composed: true, cancelable: true }));
        }
        await sleep(1600);
    }

    async function prepare(job) {
        if (!location.pathname.startsWith("/image-generate")) throw new UserMessage("请打开 Firefly 图像生成页");
        const clear = button(/^(清除所有|clearall)$/);
        if (clear && !clear.disabled && !clear.hasAttribute("disabled")) {
            clear.click();
            await sleep(400);
        }
        let inputsFilled = false;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) show("重新核对模型");
            if (!await selectModel(job, attempt)) continue;
            if (!inputsFilled) await fillReferences(job.images);
            const field = await waitFor(editor, "请登录 Firefly 并打开提示词输入框");
            if (!inputsFilled || clean(field.value ?? field.innerText) !== clean(job.prompt)) {
                setPrompt(field, job.prompt);
                await sleep(400);
            }
            inputsFilled = true;
            const submit = await waitFor(() => {
                const buttonEl = button(/^(生成|generate)$/);
                return buttonEl && !buttonEl.disabled && !buttonEl.hasAttribute("disabled") && buttonEl.getAttribute("aria-disabled") !== "true" && buttonEl;
            }, "网页生成按钮不可用，请核对登录、参考图或网页提示", 90000);
            // 首次填入提示词或参考图可能重置模型；只在点击生成前重新选一次。
            const { summary, picker, expanded } = modelControls();
            if (!picker && (!summary || expanded === "true")) continue;
            if (picker && !matchesModel(picker, job)) continue;
            const named = summary && labels(summary).some(text => modelName.test(text) || /[·•]/.test(text));
            if (named && !matchesModel(summary, job)) continue;
            return submit;
        }
        throw new RetryableSetupError("两次核对仍未确认 " + models[job.model] + "，本张尚未提交，请检查专用页");
    }

    // 只处理本次点击对应的图片任务。登录、会话和请求头均由 Firefly 自己管理。
    const submitUrls = new Set([
        "https://firefly-3p.ff.adobe.io/v2/3p-images/generate-async",
        "https://image-v4.ff.adobe.io/v2/images/generate-async",
    ]);

    function resultRef(url, base) {
        try {
            const target = new URL(url, base);
            if (target.protocol !== "https:" || !target.hostname.endsWith(".adobe.io") ||
                target.username || target.password || target.port) return null;
            const match = /^\/(?:v2\/)?jobs\/(?:result|status)\/([^/]+)\/?$/.exec(target.pathname);
            if (!match) return null;
            const id = decodeURIComponent(match[1]);
            if (!/^[\w.~:+=-]+$/.test(id) || /^\.+$/.test(id)) return null;
            return { id, origin: target.origin, url: target.href };
        } catch {
            return null;
        }
    }

    function route(url, method) {
        const verb = String(method || "GET").toUpperCase();
        const base = String(url).split(/[?#]/)[0];
        if (verb === "POST" && submitting && submitUrls.has(base)) {
            return { kind: "submit", job: submitting, base };
        }
        if (verb !== "GET" || !waiting.size) return;
        const ref = resultRef(url);
        const job = ref && waiting.get(ref.id);
        // 只认本次受理回执明确列出的来源，不能单凭编号接收其他域的同名结果。
        if (job?.origins.has(ref.origin)) return { kind: "result", job, base, url: ref.url };
    }

    async function accepted(job) {
        // 编号只在本页匹配，本机只收到不可逆摘要，不传查询网址或请求头。
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(job.resultId));
        job.receipt = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
        try {
            await retryTransfer(() => bridge("accepted", job.id, undefined, false, { receipt: job.receipt }));
        } catch (error) {
            // 原图也可能先到。即使已收到原图，没有回执确认也不能当作已成功交付。
            if (error instanceof UserMessage && error.message === "请从画布重新安装脚本") throw error;
            throw new UserMessage("画布未能确认此任务的回执，请核对生成记录，勿重复生成");
        }
        if (!job.finished && submitting === job) {
            job.confirmed = true;
            submitting = null;
            job.advance();
            scheduleCheck(job);
        }
    }

    function applySettings(job, raw) {
        const body = JSON.parse(raw);
        if (job !== submitting || job.finished || job.sent) throw new UserMessage("已提交过本次任务，请核对网页生成记录");
        if (compact(body.prompt) !== compact(job.prompt)) throw new RetryableSetupError("网页提示词与画布不一致，已取消提交");
        if (body.modelVersion !== job.version || (body.modelId && body.modelId !== job.family)) {
            throw new RetryableSetupError("网页模型与画布不一致，已取消提交");
        }
        if ((body.referenceBlobs?.length || 0) !== job.images.length) {
            throw new RetryableSetupError("网页参考图数量与画布不一致，已取消提交");
        }
        // 保留网页生成的项目、参考图和其余元数据，按画布请求覆盖本次图片参数。
        const params = job.parameters;
        if (params.size) body.size = params.size;
        else delete body.size;
        if (params.outputResolution) body.outputResolution = params.outputResolution;
        else delete body.outputResolution;
        if (params.generationSettings) {
            body.generationSettings = { ...body.generationSettings, ...params.generationSettings };
        }
        if (job.family === "gemini-flash") {
            body.modelSpecificPayload = { ...body.modelSpecificPayload, ...params.modelSpecificPayload };
            if (!params.size) delete body.modelSpecificPayload.aspectRatio;
        }
        if (body.n) body.n = 1;
        if (body.seeds) body.seeds = body.seeds.slice(0, 1);
        job.sent = true;
        return JSON.stringify(body);
    }

    function receive(job, kind, statusCode, result, override, retryAfter, base) {
        if (job.finished) return;
        if (statusCode === 429 || (statusCode >= 400 && retryAfter)) {
            const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) : Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000);
            const seconds = Math.min(31536000, Math.max(30, delay || 0));
            retryAt = Math.max(retryAt, Date.now() + seconds * 1000);
            if (kind === "submit") job.retryAfter = seconds;
            else void bridge("heartbeat", job.id, undefined, false, { retry_after: seconds }).catch(() => {});
        }
        const link = result?.links?.result;
        const refs = [override, typeof link === "string" ? link : link?.href]
            .filter(Boolean).map(url => resultRef(url, base));
        if (kind === "result") {
            if (statusCode === 401 || statusCode === 403) {
                // 等网页重新登录、发起新的查询，不反复尝试已被拒绝的请求。
                clearTimeout(job.checkTimer);
                job.query = null;
                show("等待网页恢复登录或续查");
                return;
            }
            if (!statusCode || statusCode === 408 || statusCode === 429 || statusCode >= 500 ||
                (statusCode >= 200 && statusCode < 300 && !result)) {
                retryCheck(job);
                return;
            }
            if (refs.some(ref => !ref || ref.id !== job.resultId || !job.origins.has(ref.origin))) {
                job.reject(new UserMessage("回图编号与原任务不一致，请核对网页记录"));
                return;
            }
        }
        const state = clean(result?.status).toUpperCase();
        const cancelled = state === "CANCELLED" || state === "CANCELED";
        const failed = state === "FAILED" || state === "ERROR";
        const ok = statusCode >= 200 && statusCode < 300;
        if (!ok || result?.error || failed || cancelled) {
            const detail = [result?.error_code, result?.error?.code, result?.error?.error_code, result?.error?.message,
                typeof result?.error === "string" ? result.error : ""].join(" ");
            const policy = statusCode === 451 || /unsafe|content_policy|moderation/i.test(detail);
            const limited = kind === "submit" && statusCode === 429;
            const rejected = kind === "submit" && statusCode >= 400 && statusCode < 500 && statusCode !== 408;
            // 只上报可补图的明确失败。页面不自行重复点击，次数和新任务编号由画布统一管理。
            job.failed = policy || cancelled || rejected || (ok && failed);
            job.retryable = !policy && !cancelled && (limited || (ok && failed && !/invalid|unsupported|unauthorized|forbidden/i.test(detail)));
            job.errorStatus = statusCode >= 400 ? statusCode : 0;
            if (kind === "submit" && (statusCode === 401 || statusCode === 403 || statusCode >= 500)) job.retryAfter ||= 30;
            const reason = policy ? "Firefly 未通过内容审核" : cancelled ? "Firefly 任务已取消" :
                limited ? "Firefly 请求受限" : statusCode === 401 || statusCode === 403 ? "请核对 Firefly 登录状态和账号权限" :
                job.failed ? "Firefly 生成失败" : "未确认 Firefly 是否生成，请核对网页记录";
            job.reject(new UserMessage(reason + (job.errorStatus ? "（" + statusCode + "）" : "")));
            return;
        }
        const image = result?.outputs?.[0]?.image;
        if (image?.presignedUrl) {
            job.finished = true;
            job.resolve(image.presignedUrl);
        } else if (kind === "submit") {
            const id = refs[0]?.id;
            const reason = !refs.length ? "网页未返回任务链接" :
                refs.some(ref => !ref) ? "无法识别网页任务链接" :
                refs.some(ref => ref.id !== id) ? "网页返回的两个任务编号不一致" :
                waiting.has(id) ? "网页任务编号重复" : "";
            if (reason) {
                const error = new UserMessage(reason + "。请核对这张图的生成记录，勿重复生成");
                for (const ref of refs) waiting.get(ref?.id)?.reject(error);
                job.reject(error);
                return;
            }
            job.resultId = id;
            job.origins = new Set(refs.map(ref => ref.origin));
            job.query = refs[0].url;
            waiting.set(id, job);
            if (job.limit) {
                job.acceptance = accepted(job);
                job.acceptance.catch(job.reject);
            }
            show("生成中 · " + waiting.size + " 张");
        } else {
            job.backoff = 0;
            scheduleCheck(job);
        }
    }

    // 网页正常轮询时只旁听。超过 15 秒没有进展，才单独补查这个已确认的编号。
    function scheduleCheck(job, delay = 15000) {
        clearTimeout(job.checkTimer);
        if (!job.confirmed || job.finished || !job.query || waiting.get(job.resultId) !== job) return;
        job.checkTimer = setTimeout(() => checkResult(job), delay);
    }

    function retryCheck(job) {
        job.backoff = Math.min((job.backoff || 1500) * 2, 30000);
        scheduleCheck(job, job.backoff);
    }

    async function checkResult(job) {
        if (job.finished || !job.query || waiting.get(job.resultId) !== job) return;
        if (!navigator.onLine || Date.now() < retryAt || job.checking) {
            scheduleCheck(job, 3000);
            return;
        }
        const query = job.query;
        const ref = resultRef(query.url || query);
        if (ref?.id !== job.resultId || !job.origins.has(ref.origin)) return;
        const controller = new page.AbortController();
        job.checking = controller;
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
            show("核对原任务结果");
            const response = await originalFetch.call(page, query, {
                method: "GET", redirect: "error", cache: "no-store", signal: controller.signal,
            });
            const result = await response.json().catch(() => null);
            if (job.query !== query || job.finished) return;
            receive(job, "result", response.status, result, response.headers.get("x-override-status-link"),
                response.headers.get("retry-after"), ref.url);
        } catch {
            if (job.query === query && !job.finished) retryCheck(job);
        } finally {
            clearTimeout(timeout);
            job.checking = null;
        }
    }

    page.addEventListener("online", () => {
        for (const job of waiting.values()) scheduleCheck(job, 1000);
    });

    const originalFetch = page.fetch;
    page.fetch = async function (input, init) {
        const match = route(input?.url || input, init?.method || input?.method);
        if (!match) return originalFetch.call(this, input, init);
        const { kind, job } = match;
        try {
            if (kind === "submit") {
                const raw = init?.body ?? await input.clone().text();
                init = { ...init, body: applySettings(job, raw) };
            } else {
                // 只在当前页复用已匹配的 GET，不读取请求头，不继承已中止的信号。
                try { job.query = new page.Request(input, { ...init, method: "GET", signal: null }); }
                catch { job.query = match.url; }
                scheduleCheck(job);
            }
            const response = await originalFetch.call(this, input, init);
            const result = await response.clone().json().catch(() => null);
            receive(job, kind, response.status, result, response.headers.get("x-override-status-link"), response.headers.get("retry-after"), match.base);
            return response;
        } catch (error) {
            if (kind === "result") retryCheck(job);
            else {
                if (!job.sent) job.failed = true;
                job.reject(error);
            }
            throw error;
        }
    };

    const xhr = page.XMLHttpRequest.prototype;
    const originalOpen = xhr.open;
    const originalSend = xhr.send;
    const routes = new WeakMap();
    xhr.open = function (method, url, ...args) {
        routes.set(this, route(url, method));
        return originalOpen.call(this, method, url, ...args);
    };
    xhr.send = function (body) {
        const match = routes.get(this);
        if (!match) return originalSend.call(this, body);
        const { kind, job } = match;
        if (kind === "submit") {
            try { body = applySettings(job, body); }
            catch (error) {
                if (!job.sent) job.failed = true;
                job.reject(error);
                this.abort();
                throw error;
            }
        }
        const onEnd = () => {
            let result;
            try { result = this.responseType === "json" ? this.response : JSON.parse(this.responseText); }
            catch { result = null; }
            receive(job, kind, this.status, result, this.getResponseHeader("x-override-status-link"), this.getResponseHeader("retry-after"), match.base);
        };
        if (kind === "result") {
            job.query = match.url;
            scheduleCheck(job);
        }
        this.addEventListener("loadend", onEnd, { once: true });
        try { return originalSend.call(this, body); }
        catch (error) {
            this.removeEventListener("loadend", onEnd);
            if (kind === "result") retryCheck(job);
            else job.reject(error);
            throw error;
        }
    };

    async function download(url) {
        const target = new URL(url);
        if (target.protocol !== "https:" || target.hostname !== "pre-signed-firefly-prod.s3-accelerate.amazonaws.com") {
            throw new UserMessage("Firefly 原图地址已变化，请从网页生成记录查看");
        }
        if (browser) return target.href;
        return retryTransfer(async () => {
            const response = await GM.xmlHttpRequest({ method: "GET", url, anonymous: true, responseType: "blob", timeout: 30000 });
            if (response.status === 200 && response.response?.size) return response.response;
            if (!response.status || response.status === 408 || response.status >= 500) throw new Error("原图下载中断");
            throw new UserMessage("网页原图下载失败，请查看生成记录");
        });
    }

    async function run(job, advance) {
        const heartbeat = setInterval(() => {
            const state = browser ? { login_required: navigator.onLine && loginVisible() } : {};
            void bridge("heartbeat", job.id, undefined, false, state).catch(() => {});
        }, 15000);
        let timeout;
        let startup;
        try {
            show("设置参数");
            const submit = !paused && await prepare(job);
            if (!submit || paused || Date.now() < retryAt || !navigator.onLine) {
                if (job.limit) return await bridge("defer", job.id);
                throw new UserMessage("接单已暂停，任务未提交");
            }
            job.startRequested = true;
            await bridge("start", job.id);
            job.started = true;
            const url = await new Promise((resolve, reject) => {
                submitting = job;
                job.advance = advance;
                job.resolve = resolve;
                job.reject = error => {
                    if (job.finished) return;
                    job.finished = true;
                    reject(error);
                };
                timeout = setTimeout(() => job.reject(new UserMessage("等待网页生成超时，请核对网页记录")), 11 * 60 * 1000);
                startup = setTimeout(() => {
                    if (!job.sent) job.reject(new UserMessage("未确认网页是否提交，请检查网页提示或生成记录"));
                }, 45000);
                submit.click();
            });
            // 即使图片先于本机确认返回，也须核对完编号再回传。
            await job.acceptance;
            show("回传原图");
            const image = await download(url);
            await retryTransfer(() => bridge("result", job.id, image, false, { receipt: job.receipt || "" }));
        } catch (error) {
            job.finished = true;
            const message = error instanceof UserMessage ? error.message : "网页连接中断，请核对这张图的生成记录";
            const definitive = Boolean(job.failed || !job.started);
            const startLost = job.startRequested && !job.started && !(error instanceof UserMessage);
            // 只让画布补试明确拦下的请求；点击后没观察到请求，不代表未提交。
            const blocked = error instanceof RetryableSetupError && !job.sent;
            await retryTransfer(() => bridge("error", job.id, message, false, {
                definitive, retryable: Boolean(job.retryable || startLost || blocked),
                error_status: job.errorStatus || 0, retry_after: job.retryAfter || 0,
            })).catch(() => {});
            show(message);
        } finally {
            if (submitting === job) submitting = null;
            if (waiting.get(job.resultId) === job) waiting.delete(job.resultId);
            clearTimeout(startup);
            clearTimeout(timeout);
            clearTimeout(job.checkTimer);
            job.checking?.abort();
            job.query = null;
            clearInterval(heartbeat);
            advance();
        }
    }

    function loginVisible() {
        const login = /^(登录|登入|立即登录|登录以继续|signin|login|signintocontinue)$/;
        return all(buttons + ",a[href],[role=link],sp-link").some(el => visible(el) && labels(el).some(text => login.test(text)));
    }

    async function listen() {
        while (true) {
            if (browser && !location.pathname.startsWith("/image-generate")) {
                await sleep(3000);
                continue;
            }
            const remaining = Math.ceil((retryAt - Date.now()) / 1000);
            if (paused || remaining > 0 || !navigator.onLine || !location.pathname.startsWith("/image-generate")) {
                if (remaining > 0) show("网站繁忙，等待 " + remaining + " 秒");
                else show(!navigator.onLine ? "等待网络恢复" : "请切换到图像生成");
                await bridge("poll").catch(() => {});
                await sleep(3000);
                continue;
            }
            try {
                const loginRequired = loginVisible();
                const ready = !loginRequired && Boolean(editor() && button(/^(生成|generate)$/));
                show(ready ? waiting.size ? "生成中 · " + waiting.size + " 张" : "等待任务" : loginRequired ? "请登录 Firefly" : "等待加载");
                const job = await bridge("poll", "", undefined, ready, browser ? { login_required: loginRequired } : {});
                if (job.retryAfter) {
                    retryAt = Math.max(retryAt, Date.now() + job.retryAfter * 1000);
                    show("网站繁忙，等待 " + job.retryAfter + " 秒");
                    await sleep(3000);
                } else if (job.id) {
                    // 受理确认或本次处理结束后才领取下一张；完成顺序不影响任务归属。
                    await new Promise(advance => void run({ ...job }, advance));
                } else if (!job.enabled || !ready) {
                    if (!job.enabled) show("画布未启用网页生成");
                    await sleep(4000);
                }
            } catch (error) {
                show(error.message === "请从画布重新安装脚本" ? error.message : "等待本机画布");
                await sleep(5000);
            }
        }
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", listen, { once: true });
    else listen();
})();
