import type { AiConfig } from "@/stores/use-config-store";

export function resolveImageRetryLimit(config: AiConfig) {
    const value = config.imageRetryCount.trim();
    if (!value) return Number.POSITIVE_INFINITY;
    return Math.max(0, Math.floor(Math.abs(Number(value)) || 0));
}

export function isNonRetryableImageError(message: string, retryTimeout = false) {
    const value = message.toLowerCase();
    return (
        value.includes("鉴权失败") ||
        value.includes("api key") ||
        (!retryTimeout && value.includes("请求超时")) ||
        value.includes("unknown parameter") ||
        value.includes("unsupported parameter") ||
        value.includes("unsupported image model") ||
        value.includes("unsupported model") ||
        value.includes("模型不支持") ||
        value.includes("暂不支持蒙版") ||
        value.includes("格式") ||
        value.includes("尺寸")
    );
}

export function isImagePoolQuotaExhaustedError(message: string) {
    const value = message.toLowerCase();
    return (
        value.includes("no available image quota") ||
        value.includes("no available plus image quota") ||
        value.includes("no available pro image quota") ||
        value.includes("no available team image quota") ||
        value.includes("no available codex image quota") ||
        value.includes("no account in the pool could generate images") ||
        value.includes("号池中没有可用账号") ||
        value.includes("账号池没有可用账号") ||
        value.includes("账号池额度")
    );
}

export function imageRetryDelayMs(attempt: number) {
    return Math.min(30000, 1000 * 2 ** Math.min(attempt - 1, 5));
}
