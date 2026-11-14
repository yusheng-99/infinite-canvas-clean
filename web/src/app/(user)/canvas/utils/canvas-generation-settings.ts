import type { CanvasGenerationMode, CanvasNodeData } from "../types";

export function textGenerationCount(value?: number | string) {
    return Math.max(1, Math.min(15, Math.floor(Number(value) || 1)));
}

export function reuseGenerationNode(node: CanvasNodeData | undefined, mode: CanvasGenerationMode, behavior: string) {
    return node?.type === mode && (!node.metadata?.content || behavior === "overwrite");
}
