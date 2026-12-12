import { nanoid } from "nanoid";
import { createLocalKvStore } from "@/lib/local-storage-client";
import { BUILTIN_CHANNELS, RETIRED_BUILTIN_SOURCE_MESSAGE, encodeChannelModel, isRetiredBuiltinModel, modelOptionsFromChannels, useConfigStore, type AiConfig, type BuiltinSource } from "@/stores/use-config-store";
import { resolveDimensions } from "@/lib/image-resolution";
import { imageToDataUrl } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import type { VideoGenerationTask } from "./video";
import type { ImageRequestDetails } from "./image-log";

export const INTERNAL_BASE = "/api/internal";
// Old task journals can still refer to the retired provider, but cannot submit new work.
export type BuiltinImageTask = { id: string; ids: string[]; source: BuiltinSource | "adobe"; model: string };
export type BuiltinTaskState = { id: string; status: "queued" | "running" | "success" | "error" | "interrupted"; model: string; mode?: string; error?: string; error_code?: string; error_status?: number; resumable?: boolean; data?: Array<{ url?: string; b64_json?: string }> };
export type BuiltinSourceModels = { source: BuiltinSource; name: string; account_count: number; available_accounts: number; image_models: string[]; text_models: string[]; video_models: string[]; warning?: string };
export type BuiltinAccount = { id: string; email?: string; source_type: string; type?: string; status?: string; quota?: number; image_quota_unknown?: boolean; image_inflight?: number; image_cooldown_seconds?: number; last_refresh_error?: string; last_used_at?: string; has_refresh_token?: boolean; has_password?: boolean };
export class BuiltinRequestError extends Error {
    status: number;
    code?: string;
    constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code; }
}

const taskJournal = createLocalKvStore("builtin_task_references");
export const savedBuiltinTask = (key: string) => taskJournal.getItem<BuiltinImageTask>(key);
export const clearSavedBuiltinTask = (key: string) => taskJournal.removeItem(key);
export const savedBuiltinVideoTask = (key: string) => taskJournal.getItem<VideoGenerationTask>(`video:${key}`);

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

export async function syncBuiltinModels(refresh = false) {
    const payload = await internalRequest<{ sources: BuiltinSourceModels[] }>(`/models?refresh=${refresh}`);
    const sources = payload.sources.filter((item) => BUILTIN_CHANNELS.some((channel) => channel.builtinSource === item.source));
    const store = useConfigStore.getState();
    const config = store.config;
    const channels = [...config.channels.filter((channel) => !channel.builtinSource && !isRetiredBuiltinModel(encodeChannelModel(channel.id, ""))), ...BUILTIN_CHANNELS.map((channel) => {
        const models = sources.find((item) => item.source === channel.builtinSource);
        return { ...channel, models: models ? [...models.image_models, ...models.video_models, ...models.text_models] : [] };
    })];
    const patch: Partial<AiConfig> = { channels, models: modelOptionsFromChannels(channels) };
    for (const capability of ["image", "video", "text"] as const) {
        const key = `${capability}Models` as const;
        patch[key] = [...config[key].filter((model) => !isRetiredBuiltinModel(model) && !BUILTIN_CHANNELS.some((channel) => model.startsWith(channel.id + "::"))), ...sources.flatMap((source) => source[`${capability}_models`].map((model) => encodeChannelModel(`builtin-${source.source}`, model)))];
        const selected = `${capability}Model` as const;
        if (!store.isAiConfigReady(config, config[selected])) patch[selected] = patch[key]!.find((model) => store.isAiConfigReady({ ...config, channels }, model)) || config[selected];
    }
    store.updateConfigPatch(patch);
    return sources;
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

export async function waitBuiltinImages(task: BuiltinImageTask, options: { signal?: AbortSignal; resume?: boolean } = {}) {
    const resumed = new Set<string>();
    for (;;) {
        options.signal?.throwIfAborted();
        const state = await builtinTaskStates(task.ids, options.signal);
        if (state.items.length === task.ids.length && state.items.every((item) => item.status === "success")) return state.items.flatMap((item) => item.data || []).map((item) => ({ id: nanoid(), dataUrl: item.b64_json ? `data:image/png;base64,${item.b64_json}` : item.url || "" }));
        if (task.source === "adobe") throw new BuiltinRequestError(RETIRED_BUILTIN_SOURCE_MESSAGE, 410, "builtin_source_removed");
        if (state.missing_ids.length) throw new BuiltinRequestError("原任务提交结果尚未确认", 404, "submission_uncertain");
        for (const item of state.items) {
            if (item.status === "interrupted" && item.resumable && options.resume && !resumed.has(item.id)) {
                await internalRequest(`/tasks/${encodeURIComponent(item.id)}/resume`, { method: "POST", signal: options.signal });
                resumed.add(item.id);
                item.status = "running";
            }
        }
        const failed = state.items.find((item) => item.status === "interrupted") || state.items.find((item) => item.status === "error");
        if (failed) throw new BuiltinRequestError(failed.error || "生成失败", 409, failed.status === "error" ? "task_failed" : failed.error_code);
        await delay(2000, options.signal);
    }
}

export type BuiltinImageOptions = { signal?: AbortSignal; task?: BuiltinImageTask; taskKey?: string; onTask?: (task: BuiltinImageTask | undefined) => void | Promise<void>; onRetry?: (event: { retryCount: number; message: string; nextDelayMs: number }) => void; onRequest?: (request: ImageRequestDetails) => void };

export async function requestBuiltinImages(config: AiConfig, prompt: string, references: ReferenceImage[], mask: ReferenceImage | undefined, options: BuiltinImageOptions = {}) {
    const wait = async (task: BuiltinImageTask, resume = false) => {
        try { return await waitBuiltinImages(task, { signal: options.signal, resume }); }
        catch (error) {
            if (task.ids.length === 1 && error instanceof BuiltinRequestError && ["task_failed", "task_missing"].includes(error.code || "")) {
                if (options.taskKey) await taskJournal.removeItem(options.taskKey);
                await options.onTask?.(undefined);
            }
            throw error;
        }
    };
    if (options.task) return wait(options.task, true);
    const source = config.builtinSource;
    if (source !== "gpt" && source !== "codex") throw new Error("请选择可用的内置图片渠道");
    const count = Math.max(1, Math.min(15, Math.floor(Number(config.count) || 1)));
    const id = nanoid();
    const task: BuiltinImageTask = { id, ids: Array.from({ length: count }, (_, index) => `${id}-${index}`), source, model: config.model };
    const size = !config.size || config.size === "auto" ? undefined : config.size.includes(":") ? resolveDimensions(config.imageResolution, config.size) : config.size;
    if (references.length > 10 || (mask && references.length !== 1)) throw new Error("参考图最多 10 张，蒙版编辑需要恰好 1 张参考图");
    const images = references.length ? await Promise.all(references.map(imageToDataUrl)) : [];
    const maskUrl = mask ? await imageToDataUrl(mask) : undefined;
    const body = { client_task_id: id, source: task.source, model: config.model, prompt, n: count, size, quality: config.quality || "auto", ...(images.length ? { images } : {}), ...(maskUrl ? { mask: maskUrl } : {}) };
    if (options.taskKey) await taskJournal.setItem(options.taskKey, task);
    await options.onTask?.(task);
    const path = `/images/${images.length ? "edits" : "generations"}`;
    try {
        options.onRequest?.({ method: "POST", url: INTERNAL_BASE + path, body, headers: { "Content-Type": "application/json" } });
        await internalRequest(path, { method: "POST", body: JSON.stringify(body), signal: options.signal });
    } catch (error) {
        if (error instanceof BuiltinRequestError && [400, 401, 403, 413, 422].includes(error.status)) {
            if (options.taskKey) await taskJournal.removeItem(options.taskKey);
            await options.onTask?.(undefined);
            throw error;
        }
        if (options.signal?.aborted) throw error;
    }
    return wait(task);
}
