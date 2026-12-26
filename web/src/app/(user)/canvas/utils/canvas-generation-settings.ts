import type { PresetSettings } from "@/lib/generation-presets";
import { defaultConfig, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "../types";

export function textGenerationCount(value?: number | string) {
    return Math.max(1, Math.min(15, Math.floor(Number(value) || 1)));
}

export function reuseGenerationNode(node: CanvasNodeData | undefined, mode: CanvasGenerationMode, behavior: string) {
    return node?.type === mode && (!node.metadata?.content || behavior === "overwrite");
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasGenerationMode): AiConfig {
    const model = resolveModelForCapability(config, node?.metadata?.model, mode);
    return {
        ...config,
        model,
        textCount: String(textGenerationCount(node?.metadata?.textCount ?? config.textCount)),
        quality: node?.metadata?.quality || config.quality || defaultConfig.quality,
        size: node?.metadata?.size || config.size || defaultConfig.size,
        imageResolution: node?.metadata?.imageResolution || config.imageResolution,
        background: node?.metadata?.background ?? config.background ?? defaultConfig.background,
        videoSeconds: node?.metadata?.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        vquality: node?.metadata?.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
    };
}

export function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    return { [key]: value };
}

export function nodePresetPatch(settings: PresetSettings): CanvasNodeMetadata {
    const { model, size, quality, imageResolution, background, count, vquality, videoSeconds, videoGenerateAudio, videoWatermark } = settings;
    return count ? { model, size, quality, imageResolution, background, count: Number(count) }
        : { model, size, vquality, seconds: videoSeconds, generateAudio: videoGenerateAudio, watermark: videoWatermark };
}
