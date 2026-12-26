import type { AiConfig } from "@/stores/use-config-store";
import { resolveImageUrl } from "@/services/image-storage";
import type { CanvasImageAngleParams } from "../components/canvas-node-angle-dialog";
import { CanvasNodeType, type CanvasConnection, type CanvasImageGenerationType, type CanvasNodeData, type CanvasNodeMetadata } from "../types";
import type { ReferenceImage } from "@/types/image";

export function buildImageGenerationMetadata(type: CanvasImageGenerationType, config: AiConfig, count: number, references: ReferenceImage[]): CanvasNodeMetadata {
    const urls: string[] = [];
    const poseReferenceIndexes: number[] = [];
    for (const reference of references) {
        const url = referenceUrl(reference);
        if (!url) continue;
        if (reference.role === "pose") poseReferenceIndexes.push(urls.length);
        urls.push(url);
    }
    return {
        generationType: type,
        generationStartedAt: Date.now(),
        model: config.model,
        size: config.size,
        imageResolution: config.imageResolution,
        quality: config.quality,
        ...(config.background ? { background: config.background } : {}),
        count,
        references: urls,
        poseReferenceIndexes: poseReferenceIndexes.length ? poseReferenceIndexes : undefined,
    };
}

export function buildAudioGenerationMetadata(config: AiConfig): CanvasNodeMetadata {
    return {
        model: config.model,
        audioVoice: config.audioVoice,
        audioFormat: config.audioFormat,
        audioSpeed: config.audioSpeed,
        audioInstructions: config.audioInstructions,
    };
}

function referenceUrl(image: ReferenceImage) {
    return image.storageKey || image.url || (!image.dataUrl.startsWith("data:") ? image.dataUrl : undefined);
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? {
                id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined,
                role: metadata.poseReferenceIndexes?.includes(index) ? "pose" : undefined,
            } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

export function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export function clearGenerationRetryState(metadata: CanvasNodeData["metadata"]) {
    return { ...metadata, isRetrying: undefined, retryMessage: undefined };
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[]) {
    return nodes.map((node) => {
        return node.metadata?.status === "loading" && !node.metadata.imageTask && !(node.type === CanvasNodeType.Video && node.metadata.videoTask) && !(node.metadata.isBatchRoot && node.metadata.batchChildIds?.some((id) => nodes.some((item) => item.id === id && item.metadata?.imageTask))) ? { ...node, metadata: { ...clearGenerationRetryState(node.metadata), status: "error" as const, errorDetails: "页面刷新后生成已中断，请重新生成。" } } : node;
    });
}

// 每批第一张立即发起；下一张从上一张获准发起时再独立等待 1–5 秒，不等出图。
export function createBatchGate() {
    let previous: Promise<void> | undefined;
    return (signal: AbortSignal) => {
        const current = previous ? previous.then(() => waitForBatchSlot(signal)) : Promise.resolve();
        previous = current.catch(() => undefined);
        return current.then(() => {
            if (signal.aborted) throw createAbortError();
        });
    };
}

function waitForBatchSlot(signal: AbortSignal) {
    if (signal.aborted) return Promise.reject(createAbortError());
    const delay = 1000 + Math.floor(Math.random() * 4001);
    return new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, delay);
        const abort = () => {
            window.clearTimeout(timer);
            reject(createAbortError());
        };
        signal.addEventListener("abort", abort, { once: true });
    });
}

function createAbortError() {
    const error = new Error("请求已取消");
    error.name = "AbortError";
    return error;
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === "请求已取消" || error.name === "AbortError");
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function findIncomingBatchRoot(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const sourceIds = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    return nodes.find((node) => sourceIds.includes(node.id) && node.type === CanvasNodeType.Image && node.metadata?.isBatchRoot) || null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null): ReferenceImage[] {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.${node.metadata.mimeType === "image/webp" ? "webp" : "png"}`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
            role: node.metadata.poseOnly ? "pose" : undefined,
        },
    ];
}

export function findBatchRootForChild(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    const rootId = node.metadata?.batchRootId;
    if (rootId) return nodes.find((item) => item.id === rootId) || null;
    return nodes.find((item) => item.id !== node.id && item.type === CanvasNodeType.Image && Boolean(item.metadata?.isBatchRoot) && Boolean(item.metadata?.batchChildIds?.includes(node.id))) || null;
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? "正面视角" : params.horizontalAngle > 0 ? `向右旋转 ${params.horizontalAngle} 度` : `向左旋转 ${Math.abs(params.horizontalAngle)} 度`;
    const pitch = params.pitchAngle === 0 ? "水平视角" : params.pitchAngle > 0 ? `俯视 ${params.pitchAngle} 度` : `仰视 ${Math.abs(params.pitchAngle)} 度`;
    return `AI 多角度：${horizontal}，${pitch}，镜头距离 ${params.cameraDistance.toFixed(1)}，${params.wideAngle ? "广角" : "标准"}镜头`;
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return `基于参考图重新生成同一主体的新视角，保持主体、颜色、材质和画面风格一致，不要只做透视变形。${buildAngleLabel(params)}。`;
}
