export const resolutionOptions = [
    { value: "1k", label: "1K", base: 1024 },
    { value: "2k", label: "2K", base: 2048 },
    { value: "4k", label: "4K", base: 2880 },
];

export function resolveDimensions(resolution: string, ratio: string) {
    const [width, height] = ratio.split(":").map(Number);
    const base = resolutionOptions.find((item) => item.value === resolution)?.base || 1024;
    const longRatio = Math.max(width, height) / Math.min(width, height);
    const maxLongSide = resolution === "4k" ? 3840 : resolution === "2k" ? 2560 : 1536;
    let shortSide = resolution === "4k" ? Math.sqrt(base * base / longRatio) : base;
    let longSide: number;
    if (shortSide * longRatio > maxLongSide) {
        longSide = maxLongSide;
        shortSide = Math.floor(longSide / longRatio / 16) * 16;
    } else {
        if (resolution === "4k") shortSide = Math.floor(shortSide / 16) * 16;
        longSide = (resolution === "4k" ? Math.floor(shortSide * longRatio / 16) : Math.round(shortSide * longRatio / 16)) * 16;
    }
    return width >= height ? `${longSide}x${shortSide}` : `${shortSide}x${longSide}`;
}

export function findResolution(dimensions: { width: number; height: number }) {
    const base = Math.sqrt(dimensions.width * dimensions.height);
    return resolutionOptions.reduce((best, item) => Math.abs(item.base - base) < Math.abs(best.base - base) ? item : best).value;
}

export function matchesImageRatio(width: number, height: number, ratio: string) {
    if (ratio === "auto") return false;
    const [w, h] = ratio.split(":").map(Number);
    // 以比例本身为基准，容纳超宽、竖图预设对齐到 16 像素的误差。
    return Math.abs(width * h / (height * w) - 1) < 0.01;
}
