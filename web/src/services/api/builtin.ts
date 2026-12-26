import { nanoid } from "nanoid";
import { createLocalKvStore } from "@/lib/local-storage-client";
import { FIREFLY_CHANNEL, RETIRED_BUILTIN_SOURCE_MESSAGE, isRetiredBuiltinModel, modelOptionsFromChannels, useConfigStore, type AiConfig, type BuiltinSource } from "@/stores/use-config-store";
import { fireflyImageSettings } from "@/lib/firefly-image";
import { imageToDataUrl } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import type { VideoGenerationTask } from "./video";
import type { ImageRequestDetails } from "./image-log";
import { imageRetryDelayMs, resolveImageRetryLimit } from "./image-retry";

export const INTERNAL_BASE = "/api/internal";
export type BuiltinImageTask = { id: string; ids: string[]; source: BuiltinSource; model: string };
export type BuiltinTaskState = { id: string; status: "queued" | "running" | "success" | "error" | "interrupted"; model: string; mode?: string; error?: string; error_code?: string; error_status?: number; resumable?: boolean; retryable?: boolean; retry_after?: number; data?: Array<{ url?: string; b64_json?: string }> };
export type BuiltinSourceModels = { source: BuiltinSource; name: string; account_count: number; available_accounts: number; image_models: string[]; text_models: string[]; video_models: string[]; warning?: string };
export type BuiltinAccount = { id: string; email?: string; status: string; image_inflight: number };
export type FireflyMode = "browser" | "web" | "api";
export type FireflyBrowserAction = "show" | "hide" | "reload";
export type FireflyWebStatus = {
    enabled: boolean;
    connected: boolean;
    ready: boolean;
    busy: boolean;
    browser: { enabled: boolean; supported: boolean; running: boolean; visible: boolean; login_required: boolean; error: string };
};

export function fireflyWebStatus() {
    return internalRequest<FireflyWebStatus>("/firefly/web/status");
}

export function setFireflyMode(mode: FireflyMode) {
    return internalRequest("/settings", {
        method: "POST",
        body: JSON.stringify({ firefly_web: mode !== "api", firefly_browser: mode === "browser" }),
    });
}

export function controlFireflyBrowser(action: FireflyBrowserAction) {
    return internalRequest<FireflyWebStatus>("/firefly/browser", { method: "POST", body: JSON.stringify({ action }) });
}

export class BuiltinRequestError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code; }
}

const taskJournal = createLocalKvStore("builtin_task_references");
export async function canvasTaskReferences(projectId: string) {
    const images = new Map<string, BuiltinImageTask>();
    const videos = new Map<string, VideoGenerationTask>();
    const prefix = `${projectId}:`;
    await taskJournal.iterate<BuiltinImageTask | VideoGenerationTask, void>((task, key) => {
        if (key.startsWith(prefix)) images.set(key.slice(prefix.length), task as BuiltinImageTask);
        if (key.startsWith("video:" + prefix)) videos.set(key.slice(prefix.length + 6), task as VideoGenerationTask);
    });
    return { images, videos };
}
export const clearSavedBuiltinTask = (key: string) => taskJournal.removeItem(key);

export async function internalRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await fetch(INTERNAL_BASE + path, { ...options, credentials: "same-origin", headers: { ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...options.headers } });
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) throw new BuiltinRequestError("内置后端未启动或代理配置错误，请使用仓库根目录的统一启动命令", response.status);
    const payload = await response.json();
    if (!response.ok || (payload.error && typeof payload.error === "object" && ("message" in payload.error || "code" in payload.error))) {
        const fields = payload.error?.fields?.map((item: { field: string; message: string }) => `${item.field}：${item.message}`).join("；");
        throw new BuiltinRequestError(fields || (typeof payload.error === "string" ? payload.error : payload.error?.message) || payload.detail?.error || `内部请求失败：${response.status}`, response.ok ? 503 : response.status, payload.error?.code);
    }
    return payload as T;
}

export async function syncBuiltinModels() {
    const payload = await internalRequest<{ sources: BuiltinSourceModels[] }>("/models");
    const source = payload.sources.find((item) => item.source === FIREFLY_CHANNEL.builtinSource);
    const firefly = { ...FIREFLY_CHANNEL, models: source?.image_models || [] };
    const store = useConfigStore.getState();
    const config = store.config;
    const channels = [...config.channels.filter((channel) => !channel.builtinSource), firefly];
    const patch: Partial<AiConfig> = { channels, models: modelOptionsFromChannels(channels) };
    const next = { ...config, channels };
    for (const capability of ["image", "video", "text", "audio"] as const) {
        const key = `${capability}Models` as const;
        const models = config[key].filter((model) => !isRetiredBuiltinModel(model) && !model.startsWith(firefly.id + "::"));
        if (capability === "image") models.push(...modelOptionsFromChannels([firefly]));
        patch[key] = models;
        const selected = `${capability}Model` as const;
        if (!models.includes(config[selected]) || (capability === "image" && !store.isAiConfigReady(next, config[selected]))) {
            patch[selected] = models.find((model) => store.isAiConfigReady(next, model)) || models[0] || "";
        }
    }
    store.updateConfigPatch(patch);
    return firefly.models;
}

export async function builtinTaskStates(ids: string[], signal?: AbortSignal) {
    return internalRequest<{ items: BuiltinTaskState[]; missing_ids: string[] }>(`/tasks?ids=${encodeURIComponent(ids.join(","))}`, { signal });
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted();
        const abort = () => { clearTimeout(timer); reject(new DOMException("已停止等待，后台任务保留", "AbortError")); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
        signal?.addEventListener("abort", abort, { once: true });
    });
}

type WaitOptions = { signal?: AbortSignal; resume?: boolean };

async function pollBuiltinTasks(task: BuiltinImageTask, options: WaitOptions) {
    const resumed = new Set<string>();
    let disconnectedAt = 0;
    for (;;) {
        options.signal?.throwIfAborted();
        let state;
        try {
            state = await builtinTaskStates(task.ids, options.signal);
            disconnectedAt = 0;
        } catch (error) {
            const transient = error instanceof TypeError || (error instanceof BuiltinRequestError && (error.status >= 500 || [408, 429].includes(error.status)));
            disconnectedAt ||= Date.now();
            if (!transient || Date.now() - disconnectedAt >= 120000) throw error;
            await delay(3000, options.signal);
            continue;
        }
        const complete = !state.missing_ids.length && state.items.length === task.ids.length && state.items.every((item, index) => item.id === task.ids[index]);
        if (task.source !== "adobe" && !(complete && state.items.every((item) => item.status === "success"))) throw new BuiltinRequestError(RETIRED_BUILTIN_SOURCE_MESSAGE, 410, "builtin_source_removed");
        if (!complete) throw new BuiltinRequestError("原任务提交结果尚未确认", 404, "submission_uncertain");
        for (const item of state.items) {
            if (item.status === "interrupted" && item.resumable && options.resume && !resumed.has(item.id)) {
                await internalRequest(`/tasks/${encodeURIComponent(item.id)}/resume`, { method: "POST", signal: options.signal });
                resumed.add(item.id);
                item.status = "running";
            }
        }
        const interrupted = state.items.find((item) => item.status === "interrupted");
        if (interrupted) throw new BuiltinRequestError(interrupted.error || "原任务结果尚未确认", interrupted.error_status || 409, interrupted.error_code || "submission_uncertain");
        if (state.items.every((item) => item.status === "success" || item.status === "error")) return state.items;
        await delay(2000, options.signal);
    }
}

function imagesFromTasks(items: BuiltinTaskState[], retries = 0) {
    const failed = items.find((item) => item.status === "error");
    if (failed) {
        const message = failed.error || "生成失败";
        const summary = items.length === 1 && retries ? `${message}，已重试 ${retries} 次` : message;
        throw new BuiltinRequestError(summary, failed.error_status || 409, "task_failed");
    }
    return items.flatMap((item) => item.data || []).map((item) => ({
        id: nanoid(), dataUrl: item.b64_json ? `data:image/png;base64,${item.b64_json}` : item.url || "",
    }));
}

// 打开历史、刷新页面和手动续查都只认已有编号。
export async function waitBuiltinImages(task: BuiltinImageTask, options: WaitOptions = {}) {
    return imagesFromTasks(await pollBuiltinTasks(task, options));
}

export type BuiltinImageOptions = { signal?: AbortSignal; task?: BuiltinImageTask; taskKey?: string; onTask?: (task: BuiltinImageTask | undefined) => void | Promise<void>; onRetry?: (event: { retryCount: number; message: string; nextDelayMs: number }) => void; onRequest?: (request: ImageRequestDetails) => void };

export async function requestBuiltinImages(config: AiConfig, prompt: string, references: ReferenceImage[], mask: ReferenceImage | undefined, options: BuiltinImageOptions = {}) {
    const remember = async (task?: BuiltinImageTask) => {
        if (options.taskKey) {
            if (task) await taskJournal.setItem(options.taskKey, task);
            else await clearSavedBuiltinTask(options.taskKey);
        }
        await options.onTask?.(task);
    };
    const finish = async (items: BuiltinTaskState[], retries = 0) => {
        if (items.length === 1 && items[0].status === "error") await remember();
        return imagesFromTasks(items, retries);
    };
    if (options.task) return finish(await pollBuiltinTasks(options.task, { signal: options.signal, resume: true }));
    const source = config.builtinSource;
    const settings = fireflyImageSettings(config);
    if (source !== "adobe" || !settings) throw new Error("请选择可用的 Firefly 图片模型");
    if (settings.error) throw new BuiltinRequestError(settings.error, 400);
    if (mask) throw new BuiltinRequestError("Firefly 不支持蒙版编辑，请使用外部图片渠道", 400);
    if (references.length > 10) throw new BuiltinRequestError("参考图最多 10 张", 400);
    if (references.length && config.model === "firefly-image-4") throw new BuiltinRequestError("Firefly Image 4 仅支持文生图，请换用支持参考图的模型", 400);
    const count = Math.max(1, Math.min(15, Math.floor(Number(config.count) || 1)));
    const { size, resolution, quality } = settings;
    const images = references.length ? await Promise.all(references.map(imageToDataUrl)) : [];
    const params = { source, model: config.model, prompt, size: size === "auto" ? undefined : size, resolution, quality, ...(images.length ? { images } : {}) };
    const path = `/images/${images.length ? "edits" : "generations"}`;
    const retryLimit = resolveImageRetryLimit(config);
    const reviewRetries = Array<number>(count).fill(0);
    let slots = Array.from({ length: count }, (_, index) => index);
    let previous: BuiltinImageTask | undefined;
    for (let attempt = 0; ; attempt++) {
        options.signal?.throwIfAborted();
        // 仅替换明确失败的位置，保留成功图的编号与顺序。提交前先保存新编号。
        const id = nanoid();
        const ids = previous?.ids.slice() || [];
        slots.forEach((slot, index) => { ids[slot] = `${id}-${index}`; });
        const task: BuiltinImageTask = { id: previous?.id || id, ids, source, model: config.model };
        const body = { ...params, client_task_id: id, n: slots.length };
        await remember(task);
        if (options.signal?.aborted) {
            await remember(count > 1 ? previous : undefined);
            options.signal.throwIfAborted();
        }
        try {
            options.onRequest?.({ method: "POST", url: INTERNAL_BASE + path, body, headers: { "Content-Type": "application/json" } });
            await internalRequest(path, { method: "POST", body: JSON.stringify(body), signal: options.signal });
        } catch (error) {
            if (error instanceof BuiltinRequestError && [400, 401, 403, 413, 415, 422].includes(error.status)) {
                await remember(count > 1 ? previous : undefined);
                throw error;
            }
            if (options.signal?.aborted) throw error;
            // 提交响应丢失也只查询刚保存的编号，不根据网络异常再次生成。
        }
        const items = await pollBuiltinTasks(task, { signal: options.signal });
        if (attempt >= retryLimit) return finish(items, attempt);
        slots = [];
        for (const [slot, item] of items.entries()) {
            if (item.status !== "error" || !item.retryable) continue;
            // 留空时仅限制 451，每张图单独计数，限流等待和续查不消耗这三个名额。
            if (item.error_status === 451 && !Number.isFinite(retryLimit)) {
                if (reviewRetries[slot] >= 3) continue;
                reviewRetries[slot]++;
            }
            slots.push(slot);
        }
        if (!slots.length) return finish(items, attempt);
        const retryCount = attempt + 1;
        const nextDelayMs = Math.max(imageRetryDelayMs(retryCount), ...slots.map((slot) => (items[slot].retry_after || 0) * 1000));
        options.onRetry?.({ retryCount, message: items[slots[0]].error || "生成失败", nextDelayMs });
        try {
            await delay(nextDelayMs, options.signal);
        } catch (error) {
            // 暂停发生在两次提交之间：上一张已明确失败，没有在途任务需要恢复。
            if (count === 1) await remember();
            throw error;
        }
        previous = task;
    }
}
