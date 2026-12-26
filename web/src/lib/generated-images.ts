import { readGeneratedImages } from "@/services/api/workspace";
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

export async function getGeneratedImages(limit?: number) {
    const { items, total } = await readGeneratedImages(limit);
    return {
        total,
        items: items.map((item) => ({
            ...item,
            title: item.prompt.slice(0, 32),
            searchText: `${item.prompt} ${item.model} ${item.sourceLabel}`.toLowerCase(),
            url: item.storageKey ? getImageMediaUrl(item.storageKey) : item.url,
        })),
    };
}
