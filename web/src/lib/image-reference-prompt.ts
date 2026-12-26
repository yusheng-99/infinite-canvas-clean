import type { ReferenceImage } from "@/types/image";

export function imageReferenceLabel(index: number) {
    return `图片${index + 1}`;
}

export function buildImageReferencePromptText(prompt: string, references: ReferenceImage[]) {
    const text = prompt.trim();
    if (!references.length) return text;
    const labels = references.map((_, index) => imageReferenceLabel(index));
    const poses = labels.filter((_, index) => references[index].role === "pose");
    const instructions = poses.length
        ? `\n${poses.join("、")}仅用于参考人物姿势与构图，不复制白模造型、材质或深度图色彩。人物外貌、服饰和画风遵循提示词和其他参考图。`
        : "";
    return `参考图片编号：${labels.join("、")}。请按这些编号理解提示词中的图片引用。${instructions}\n\n${text}`;
}
