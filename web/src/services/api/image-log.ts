import { nanoid } from "nanoid";
import { createLocalKvStore } from "@/lib/local-storage-client";
import { fireflyImageSettings } from "@/lib/firefly-image";
import { resolveModelChannel, type AiConfig } from "@/stores/use-config-store";

export type ImageRequestDetails = { method: string; url: string; body?: unknown; headers?: unknown; params?: unknown };
export type ImageLog = { id: string; time: number; model: string; channel: string; mode: string; prompt: string; size: string; resolution: string; quality: string; count: string; references: number; mask: boolean; status: string; duration?: number; requests?: Array<ImageRequestDetails & { time: number }>; retries: Array<{ time: number; message: string }>; error?: string };
const logs = createLocalKvStore("image_request_logs");
export async function readImageLogs() {
    const items: ImageLog[] = [];
    await logs.iterate<ImageLog, void>((item) => { items.push(item); });
    return items.sort((a, b) => b.time - a.time);
}
export async function clearImageLogs() { await logs.clear(); }
export async function logImageRequest<T>(config: AiConfig, prompt: string, references: number, mask: boolean, action: (onRetry: (event: { retryCount: number; message: string; nextDelayMs: number }) => void, onRequest: (request: ImageRequestDetails) => void) => Promise<T>, onRetry?: (event: { retryCount: number; message: string; nextDelayMs: number }) => void) {
    const channel = resolveModelChannel(config, config.model || config.imageModel);
    const clean = (text: string) => (channel?.apiKey ? text.split(channel.apiKey).join("[已隐藏]") : text).replace(/(bearer\s+)[^\s,]+/gi, "$1[已隐藏]").replace(/((?:api[_-]?key|token|cookie|authorization|arp)["'=:\s]+)[^\s,;&"}]+/gi, "$1[已隐藏]");
    const quality = fireflyImageSettings(config)?.quality || config.quality;
    const item: ImageLog = { id: nanoid(), time: Date.now(), model: config.model || config.imageModel, channel: channel?.name || "未知渠道", mode: references ? "参考图编辑" : "文生图", prompt, size: config.size, resolution: config.imageResolution, quality, count: config.count, references, mask, status: "生成中", requests: [], retries: [] };
    let pending = Promise.resolve();
    const save = () => { const snapshot = structuredClone(item); pending = pending.then(async () => { await logs.setItem(item.id, snapshot); await Promise.all((await readImageLogs()).slice(200).map((old) => logs.removeItem(old.id))); }).catch(() => {}); };
    save();
    try {
        const sanitize = (value: unknown, key = ""): unknown => {
            if (/authorization|cookie|api[_-]?key|credential|signature|(?:^|[_-])(?:access[_-]?|refresh[_-]?|id[_-]?|session[_-]?|auth[_-]?)?token(?:$|[_-])|password|secret|(?:^|[_-])arp(?:$|[_-])/i.test(key)) return "[已隐藏]";
            if (value instanceof Blob) return { name: value instanceof File ? value.name : undefined, type: value.type, size: value.size };
            if (value instanceof FormData) {
                const entries: Record<string, unknown> = {};
                value.forEach((entry, name) => { const next = sanitize(entry, name); entries[name] = name in entries ? (Array.isArray(entries[name]) ? [...entries[name] as unknown[], next] : [entries[name], next]) : next; });
                return entries;
            }
            if (Array.isArray(value)) return value.map((entry) => sanitize(entry, key));
            if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, sanitize(entry, name)]));
            if (typeof value === "string") {
                if (/^data:[^,]*;base64,/i.test(value) || (/^(data|b64_json)$/i.test(key) && value.length > 1024)) return `[图片数据已省略，${value.length} 字符]`;
                if (!key && /^[\s]*[\[{]/.test(value)) { try { return sanitize(JSON.parse(value), key); } catch { /* 保留普通文本 */ } }
                return clean(value).replace(/(https?:\/\/)[^/@\s]+@/gi, "$1[已隐藏]@").replace(/([?&][^=&#]*(?:key|token|signature|credential|sig|auth|password|secret|cookie|arp)[^=&#]*=)[^&#]*/gi, "$1[已隐藏]");
            }
            return value;
        };
        const result = await action((event) => { item.retries.push({ time: Date.now(), message: clean(event.message) }); save(); onRetry?.(event); }, (request) => {
            try { item.requests!.push({ time: Date.now(), method: request.method, url: sanitize(request.url) as string, headers: sanitize(request.headers), params: sanitize(request.params), body: sanitize(request.body) }); save(); } catch { /* 日志不能影响生成 */ }
        });
        item.status = "成功";
        return result;
    } catch (error) {
        item.status = error instanceof Error && error.name === "AbortError" ? "已暂停" : "失败";
        item.error = clean(error instanceof Error ? error.message : String(error));
        throw error;
    } finally { item.duration = Date.now() - item.time; save(); }
}
