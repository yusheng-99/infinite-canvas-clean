import { BuiltinRequestError, waitBuiltinImages, type BuiltinImageTask } from "@/services/api/builtin";
import { ImageSubmissionRejected, requestEdit, requestGeneration, type ImageRetryEvent } from "@/services/api/image";
import { uploadImage } from "@/services/image-storage";
import { resolveModelChannel, resolveModelScript, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { RunMode } from "../use-generation-records";

export type GeneratedImage = {
    id: string;
    slot?: number;
    dataUrl: string;
    storageKey?: string;
    durationMs: number;
    width: number;
    height: number;
    bytes: number;
    mimeType?: string;
};

export type GenerationLog = {
    id: string;
    revision?: string;
    requestHash?: string;
    pending?: number[];
    failures?: Record<number, Failure>;
    taskMessages?: Record<number, string>;
    createdAt: number;
    title: string;
    prompt: string;
    time: string;
    model: string;
    config: GenerationLogConfig;
    references: ReferenceImage[];
    durationMs: number;
    successCount: number;
    failCount: number;
    imageCount: number;
    size: string;
    quality: string;
    status: "成功" | "失败" | "生成中";
    tasks?: Record<number, BuiltinImageTask>;
    images: GeneratedImage[];
    thumbnails: string[];
};

export type GenerationLogConfig = Pick<AiConfig, "model" | "imageModel" | "quality" | "size" | "imageResolution" | "count"> & { background?: string };
export type RetryProgress = { count: number; message: string; pause: () => void };

export const imageFailureReasons = {
    failed: "原任务失败，可按原参数重试",
    auth: "渠道鉴权失败，请核对原渠道的凭据和模型权限",
    quota: "渠道限流或额度不足，请稍后再试",
    rejected: "渠道拒绝了本次请求，请核对模型参数或参考图",
    storage: "渠道已返回图片，但未能保存，请先核对原任务，勿重复提交",
    unknown: "无法确认渠道是否已处理，不会重复提交，请先核对渠道记录",
};
type Failure = keyof typeof imageFailureReasons;
type Slot = { slot: number; image?: GeneratedImage; task?: BuiltinImageTask; pending?: boolean; error?: string };
const confirmed = (value: Failure) => ["failed", "auth", "quota", "rejected"].includes(value);

function classify(error: unknown, storing: boolean, task?: BuiltinImageTask): Failure {
    if (storing) return "storage";
    if (error instanceof BuiltinRequestError && error.code === "task_failed") return "failed";
    if (!task && (error instanceof ImageSubmissionRejected || error instanceof BuiltinRequestError)) {
        if (error.status === 401 || error.status === 403) return "auth";
        if (error.status === 429) return "quota";
        if ([400, 413, 415, 422].includes(error.status)) return "rejected";
    }
    return "unknown";
}

// 只保存参数和指纹，不把渠道地址、脚本、系统提示词或鉴权信息复制进历史。
export async function requestHash(log: GenerationLog, config: AiConfig) {
    const channel = resolveModelChannel(config, log.model);
    if (!channel || !crypto.subtle) return undefined;
    const text = JSON.stringify([
        log.id, log.model, log.prompt, log.imageCount, log.config.size, log.config.quality, log.config.imageResolution, log.config.background,
        log.references.map((item) => [item.id, item.name, item.type, item.storageKey || item.dataUrl, ...(item.role === "pose" ? ["pose"] : [])]),
        channel.id, channel.baseUrl, channel.apiFormat, channel.builtinSource, channel.imageModerationEnabled, channel.imagePreviewEnabled,
        config.systemPrompt, resolveModelScript(config, log.model),
    ]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// 旧记录可能只有失败总数，没有原始顺序。必须能唯一还原所有位置才开放付费重提。
export function retrySlots(log?: GenerationLog): number[] {
    if (!log?.requestHash || !log.revision || log.status === "生成中" || !log.failures || !log.prompt.trim()) return [];
    const tasks = Object.keys(log.tasks || {});
    const failed = Object.entries(log.failures);
    const slots = [...log.images.map((image) => image.slot), ...tasks.map(Number), ...failed.map(([key]) => Number(key))];
    if (log.imageCount < 1 || log.imageCount > 10 || slots.length !== log.imageCount || new Set(slots).size !== slots.length
        || slots.some((slot) => slot === undefined || !Number.isInteger(slot) || slot < 0 || slot >= log.imageCount)) return [];
    return failed.filter(([, value]) => confirmed(value)).map(([index]) => Number(index));
}

export function imageSlots(log?: GenerationLog) {
    if (!log) return [];
    const slots = new Map<number, Slot>();
    for (const [key, task] of Object.entries(log.tasks || {})) {
        const slot = Number(key);
        slots.set(slot, { slot, task, error: log.taskMessages?.[slot] || "可继续处理原任务，不会新建任务" });
    }
    for (const [key, failure] of Object.entries(log.failures || {})) {
        const slot = Number(key);
        if (!slots.has(slot)) slots.set(slot, { slot, error: log.taskMessages?.[slot] || imageFailureReasons[failure] || imageFailureReasons.unknown });
    }
    log.images.forEach((image, index) => {
        let slot = image.slot !== undefined && Number.isSafeInteger(image.slot) && image.slot >= 0 && image.slot < 10 ? image.slot : index;
        while (slots.has(slot)) slot++;
        slots.set(slot, { slot, image });
    });
    for (const slot of log.pending || []) {
        if (!slots.get(slot)?.image) slots.set(slot, { slot, pending: true });
    }
    return Array.from(slots.values()).sort((a, b) => a.slot - b.slot);
}

export async function executeImageSlots(
    log: GenerationLog, config: AiConfig, mode: RunMode,
    save: (next: GenerationLog) => Promise<void>, preview: (slot: number, url: string) => void,
    retry: (slot: number, progress: RetryProgress) => void,
) {
    const started = performance.now();
    const tasks = { ...log.tasks };
    const failures = { ...log.failures };
    const taskMessages = { ...log.taskMessages };
    const images = [...log.images];
    const pending = new Set(log.pending);
    const snapshot = () => ({
        ...log, tasks: { ...tasks }, failures: { ...failures }, taskMessages: { ...taskMessages }, pending: [...pending],
        images: [...images].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)),
        successCount: images.length, failCount: Object.values(failures).filter(confirmed).length,
        durationMs: log.durationMs + performance.now() - started,
        thumbnails: images.map((image) => image.dataUrl).filter(Boolean),
    });
    // 主动补图时，Firefly 仍按设置重试明确失败；外部渠道维持单次补图。
    const firefly = resolveModelChannel(config, log.model)?.builtinSource === "adobe";
    const autoRetry = mode === "new" || (firefly && mode === "retry");
    const request = { ...config, ...log.config, model: log.model, imageModel: log.model, count: "1", imageRetryCount: autoRetry ? config.imageRetryCount : "0" };
    const attempt = async (slot: number) => {
        delete taskMessages[slot];
        let task: BuiltinImageTask | undefined = tasks[slot];
        let storing = false;
        const controller = new AbortController();
        const options = {
            signal: firefly ? controller.signal : undefined,
            guardSubmission: true,
            onTask: async (next?: BuiltinImageTask) => {
                task = next;
                if (!next) {
                    delete tasks[slot];
                    return;
                }
                tasks[slot] = next;
                await save(snapshot());
            },
            onRetry: ({ retryCount, message }: ImageRetryEvent) => {
                if (task) retry(slot, { count: retryCount, message, pause: () => controller.abort() });
            },
            onPreview: (url: string) => preview(slot, url),
        };
        try {
            // 恢复只能查询已有编号。不要在渠道缺失、网络超时或打开历史时重新提交。
            if ((mode === "resume" || mode === "query") && (!task || !Array.isArray(task.ids) || !task.ids.length)) throw new Error("缺少原任务编号");
            const result = task ? await waitBuiltinImages(task, { resume: mode === "query" })
                : log.references.length ? await requestEdit(request, log.prompt, log.references, undefined, options)
                : await requestGeneration(request, log.prompt, options);
            const image = result[0];
            if (!image) throw new Error("未收到图片");
            storing = true;
            const stored = await uploadImage(image.dataUrl);
            images.push({ slot, id: image.id, dataUrl: stored.url, storageKey: stored.storageKey, durationMs: performance.now() - started, width: stored.width, height: stored.height, bytes: stored.bytes, mimeType: stored.mimeType });
            delete tasks[slot];
            delete failures[slot];
        } catch (error) {
            const paused = controller.signal.aborted;
            if (paused) taskMessages[slot] = task ? "已暂停等待，可继续查询已提交的任务" : "已停止自动重试";
            else if (error instanceof BuiltinRequestError) taskMessages[slot] = error.message;
            const reason = paused && !task ? "failed" : classify(error, storing, task);
            if (task && !confirmed(reason)) tasks[slot] = task;
            else {
                delete tasks[slot];
                failures[slot] = reason;
            }
        }
        pending.delete(slot);
        const next = snapshot();
        await save(next);
    };
    await Promise.allSettled([...pending].map(attempt));
    const finished: GenerationLog = { ...snapshot(), status: images.length ? "成功" : "失败" };
    await save(finished);
    return finished;
}
