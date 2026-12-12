import { createLocalKvStore } from "@/lib/local-storage-client";
import { CanvasNodeType } from "@/app/(user)/canvas/types";
import type { CanvasProject } from "@/app/(user)/canvas/stores/use-canvas-store";
import { getImageMediaUrl } from "@/services/image-storage";

export type GeneratedSource = "workbench" | "canvas";

export type GeneratedImageItem = {
    id: string;
    title: string;
    prompt: string;
    searchText: string;
    url: string;
    storageKey: string | undefined;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
    model: string;
    source: GeneratedSource;
    sourceLabel: string;
    projectId?: string;
    createdAt: number;
};

type StoredImage = { id?: string; dataUrl?: string; storageKey?: string; width?: number; height?: number; bytes?: number; mimeType?: string };
type StoredGenerationLog = { id?: string; createdAt?: number; title?: string; prompt?: string; model?: string; images?: StoredImage[] };

const imageLogStore = createLocalKvStore("image_generation_logs");

export async function readGeneratedImages(projects: CanvasProject[]) {
    const workbench = await readWorkbenchImages().catch(() => []);
    const canvas = readCanvasImages(projects);
    const seen = new Set<string>();
    return [...workbench, ...canvas]
        .filter((item) => {
            const key = item.storageKey || item.url;
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .sort((a, b) => b.createdAt - a.createdAt);
}

async function readWorkbenchImages(): Promise<GeneratedImageItem[]> {
    const logs: StoredGenerationLog[] = [];
    await imageLogStore.iterate<StoredGenerationLog, void>((log) => {
        logs.push(log);
    });
    const items: GeneratedImageItem[] = [];
    for (const log of logs) {
        const prompt = log.prompt || log.title || "生成图片";
        const title = prompt.slice(0, 32);
        const model = log.model || "";
        const createdAt = log.createdAt || 0;
        const searchText = `${title} ${prompt} ${model} 生图工作台`.toLowerCase();
        for (const [index, image] of (log.images || []).entries()) {
            const url = image.storageKey ? getImageMediaUrl(image.storageKey) : image.dataUrl || "";
            if (!url) continue;
            items.push({
                id: `workbench:${log.id || createdAt}:${image.id || index}`,
                title,
                prompt,
                searchText,
                url,
                storageKey: image.storageKey,
                width: image.width || 0,
                height: image.height || 0,
                bytes: image.bytes || 0,
                mimeType: image.mimeType || "image/png",
                model,
                source: "workbench",
                sourceLabel: "生图工作台",
                createdAt,
            });
        }
    }
    return items;
}

function readCanvasImages(projects: CanvasProject[]): GeneratedImageItem[] {
    const items: GeneratedImageItem[] = [];
    for (const project of projects) {
        const sourceLabel = `画布 · ${project.title}`;
        const createdAt = Date.parse(project.updatedAt) || 0;
        for (const node of project.nodes) {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) continue;
            if (!node.metadata.generationType && !node.metadata.model) continue;
            const url = node.metadata.storageKey ? getImageMediaUrl(node.metadata.storageKey) : node.metadata.content;
            if (!url) continue;
            const prompt = node.metadata.prompt || node.title || "画布生成图片";
            const title = prompt.slice(0, 32);
            const model = node.metadata.model || "";
            items.push({
                id: `canvas:${project.id}:${node.id}`,
                title,
                prompt,
                searchText: `${title} ${prompt} ${model} ${sourceLabel}`.toLowerCase(),
                url,
                storageKey: node.metadata.storageKey,
                width: node.metadata.naturalWidth || node.width,
                height: node.metadata.naturalHeight || node.height,
                bytes: node.metadata.bytes || 0,
                mimeType: node.metadata.mimeType || "image/png",
                model,
                source: "canvas",
                sourceLabel,
                projectId: project.id,
                createdAt,
            });
        }
    }
    return items;
}
