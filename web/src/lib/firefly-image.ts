import { modelOptionName, resolveModelChannel, type AiConfig } from "@/stores/use-config-store";
import { matchesImageRatio, resolveDimensions } from "@/lib/image-resolution";

const geminiRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"];

export function fireflyImageSettings(config: AiConfig) {
    if (config.builtinSource !== "adobe" && resolveModelChannel(config, config.model)?.builtinSource !== "adobe") return;
    const model = modelOptionName(config.model);
    const gpt = model.startsWith("firefly-gpt-image");
    const align = model.startsWith("firefly-gpt-image-2.6");
    const nano = model.startsWith("firefly-nano-banana");
    const qualities = gpt ? ["low", "medium", "high", "xhigh", "max"] : [];
    const quality = qualities.includes(config.quality) ? config.quality : gpt ? "medium" : "auto";
    const resolution = (config.imageResolution || "1k").toUpperCase();
    const size = config.size.includes(":") ? resolveDimensions(config.imageResolution, config.size) : config.size;
    let error = "";
    if (size && size !== "auto") {
        const [width, height] = size.split("x").map(Number);
        const short = Math.min(width, height);
        const long = Math.max(width, height);
        if (gpt && (short < 64 || long > 3840 || width * height > 8_294_400)) {
            error = "每边需为 64～3840 像素，总像素不超过 8,294,400";
        } else if (align && (short < 480 || long > 3 * short || width % 16 || height % 16 || width * height < 655_360)) {
            error = "宽高需为 16 的倍数，短边至少 480，总像素至少 655,360，长短边比不超过 3:1";
        } else if (!gpt && (short < 64 || long > 4096)) {
            error = "每边需为 64～4096 像素";
        } else if (nano && !geminiRatios.some((ratio) => matchesImageRatio(width, height, ratio))) {
            error = "Nano Banana 不支持该宽高比，请重新选择比例";
        }
    }
    return { size, resolution, quality, qualities, align, ratios: nano ? geminiRatios : undefined, error };
}
