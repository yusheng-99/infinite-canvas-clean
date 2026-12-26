import type { AiConfig } from "@/stores/use-config-store";

export type PresetKind = "image" | "video";
const fields = {
    image: ["model", "size", "quality", "imageResolution", "count", "background"],
    video: ["model", "size", "vquality", "videoSeconds", "videoGenerateAudio", "videoWatermark"],
} as const;
export type PresetSettings = Pick<AiConfig, "model" | "size"> & Partial<Pick<AiConfig, typeof fields[PresetKind][number]>>;

// 读写都按白名单取值，预设不包含渠道密钥、脚本、提示词或参考素材。
export function presetSettings(kind: PresetKind, config: PresetSettings) {
    const values = {} as PresetSettings;
    for (const key of fields[kind]) {
        const value = config[key];
        if (typeof value !== "string") throw new Error("预设参数不完整");
        values[key] = value;
    }
    if (!values.model.trim()) throw new Error("请先选择模型");
    if (kind === "image" && !/^(?:[1-9]|1[0-5])$/.test(values.count || "")) throw new Error("预设张数无效");
    return values;
}
