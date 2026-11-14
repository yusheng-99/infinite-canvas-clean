import localforage from "localforage";

import { CanvasNodeType } from "@/app/(user)/canvas/types";
import type { CanvasProject } from "@/app/(user)/canvas/stores/use-canvas-store";
import { resolveImageUrl } from "@/services/image-storage";

export type GeneratedSource = "workbench" | "canvas";

export type GeneratedImageItem = {
    id: string;
    title: string;
    prompt: string;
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

const imageLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_generation_logs" });

export async function readGeneratedImages(projects: CanvasProject[]) {
    const [workbench, canvas] = await Promise.all([readWorkbenchImages().catch(() => []), readCanvasImages(projects).catch(() => [])]);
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
    const items = await Promise.all(
        logs.flatMap((log) =>
            (log.images || []).map(async (image, index): Promise<GeneratedImageItem | null> => {
                const url = await resolveImageUrl(image.storageKey, image.dataUrl || "");
                if (!url) return null;
                const prompt = log.prompt || log.title || "生成图片";
                return {
                    id: `workbench:${log.id || log.createdAt || 0}:${image.id || index}`,
                    title: prompt.slice(0, 32),
                    prompt,
                    url,
                    storageKey: image.storageKey,
                    width: image.width || 0,
                    height: image.height || 0,
                    bytes: image.bytes || 0,
                    mimeType: image.mimeType || "image/png",
                    model: log.model || "",
                    source: "workbench",
                    sourceLabel: "生图工作台",
                    createdAt: log.createdAt || 0,
                };
            }),
        ),
    );
    return items.filter((item): item is GeneratedImageItem => Boolean(item));
}

async function readCanvasImages(projects: CanvasProject[]): Promise<GeneratedImageItem[]> {
    const items = await Promise.all(
        projects.flatMap((project) =>
            project.nodes
                .filter((node) => node.type === CanvasNodeType.Image && node.metadata?.content && (node.metadata.generationType || node.metadata.model))
                .map(async (node): Promise<GeneratedImageItem | null> => {
                    const url = await resolveImageUrl(node.metadata?.storageKey, node.metadata?.content || "");
                    if (!url) return null;
                    const prompt = node.metadata?.prompt || node.title || "画布生成图片";
                    return {
                        id: `canvas:${project.id}:${node.id}`,
                        title: prompt.slice(0, 32),
                        prompt,
                        url,
                        storageKey: node.metadata?.storageKey,
                        width: node.metadata?.naturalWidth || node.width,
                        height: node.metadata?.naturalHeight || node.height,
                        bytes: node.metadata?.bytes || 0,
                        mimeType: node.metadata?.mimeType || "image/png",
                        model: node.metadata?.model || "",
                        source: "canvas",
                        sourceLabel: `画布 · ${project.title}`,
                        projectId: project.id,
                        createdAt: Date.parse(project.updatedAt) || 0,
                    };
                }),
        ),
    );
    return items.filter((item): item is GeneratedImageItem => Boolean(item));
}
