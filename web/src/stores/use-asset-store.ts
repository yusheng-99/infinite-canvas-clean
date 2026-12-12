"use client";

import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import { useStudioDraftStore } from "@/stores/use-studio-draft";
import { createLocalKvStore, isWorkspaceMediaMigrating } from "@/lib/local-storage-client";
import { localForageStorage } from "@/lib/localforage-storage";
import { cleanupUnusedImages, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { cleanupUnusedMedia, resolveMediaUrl } from "@/services/file-storage";
import { CanvasNodeType, type CanvasNodeGroupData } from "@/app/(user)/canvas/types";

export type AssetKind = "text" | "image" | "video" | "node-group";
export type TextAsset = AssetBase<"text"> & { data: { content: string } };
export type ImageAsset = AssetBase<"image"> & { data: { dataUrl: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string } };
export type VideoAsset = AssetBase<"video"> & { data: { url: string; storageKey?: string; width: number; height: number; bytes: number; mimeType: string } };
export type NodeGroupAsset = AssetBase<"node-group"> & { data: CanvasNodeGroupData };
export type Asset = TextAsset | ImageAsset | VideoAsset | NodeGroupAsset;

type AssetBase<T extends AssetKind> = {
    id: string;
    kind: T;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    createdAt: string;
    updatedAt: string;
    metadata?: Record<string, unknown>;
};

type AssetStore = {
    hydrated: boolean;
    assets: Asset[];
    addAsset: (asset: Omit<Asset, "id" | "createdAt" | "updatedAt">) => string;
    updateAsset: (id: string, patch: Partial<Omit<Asset, "id" | "createdAt">>) => void;
    removeAsset: (id: string) => void;
    replaceAssets: (assets: Asset[]) => void;
    cleanupImages: (extra?: unknown) => void;
};

const ASSET_STORE_KEY = "infinite-canvas:asset_store";
const imageLogStore = createLocalKvStore("image_generation_logs");
const videoLogStore = createLocalKvStore("video_generation_logs");

const assetStorage: PersistStorage<AssetStore> = {
    getItem: async (name) => {
        const value = await localForageStorage.getItem(name);
        if (!value) return null;
        const parsed = JSON.parse(value) as StorageValue<AssetStore>;
        parsed.state.assets = await Promise.all(
            parsed.state.assets.map(async (asset) => {
                if (asset.kind === "video" && asset.data.storageKey) return { ...asset, data: { ...asset.data, url: await resolveMediaUrl(asset.data.storageKey, asset.data.url) } };
                if (asset.kind === "node-group")
                    return {
                        ...asset,
                        data: {
                            ...asset.data,
                            nodes: await Promise.all(
                                asset.data.nodes.map(async (node) => {
                                    const storageKey = node.metadata?.storageKey;
                                    if (!storageKey) return node;
                                    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) return node;
                                    const content = await (node.type === CanvasNodeType.Image ? resolveImageUrl(storageKey, node.metadata?.content) : resolveMediaUrl(storageKey, node.metadata?.content));
                                    return { ...node, metadata: { ...node.metadata, content } };
                                }),
                            ),
                        },
                    };
                if (asset.kind !== "image") return asset;
                if (asset.data.storageKey)
                    return {
                        ...asset,
                        coverUrl: asset.coverUrl.startsWith("blob:") ? await resolveImageUrl(asset.data.storageKey, asset.coverUrl) : asset.coverUrl,
                        data: { ...asset.data, dataUrl: await resolveImageUrl(asset.data.storageKey, asset.data.dataUrl) },
                    };
                if (!asset.data.dataUrl.startsWith("data:image/")) return asset;
                const image = await uploadImage(asset.data.dataUrl);
                return { ...asset, coverUrl: asset.coverUrl.startsWith("data:image/") ? image.url : asset.coverUrl, data: { ...asset.data, dataUrl: image.url, storageKey: image.storageKey, bytes: image.bytes, mimeType: image.mimeType } };
            }),
        );
        return parsed;
    },
    setItem: (name, value) => localForageStorage.setItem(name, JSON.stringify(value)),
    removeItem: (name) => localForageStorage.removeItem(name),
};

export const useAssetStore = create<AssetStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            assets: [],
            addAsset: (asset) => {
                const now = new Date().toISOString();
                const id = nanoid();
                set((state) => ({ assets: [{ ...asset, id, createdAt: now, updatedAt: now } as Asset, ...state.assets] }));
                return id;
            },
            updateAsset: (id, patch) =>
                set((state) => ({
                    assets: state.assets.map((asset) => (asset.id === id ? ({ ...asset, ...patch, updatedAt: new Date().toISOString() } as Asset) : asset)),
                })),
            removeAsset: (id) =>
                set((state) => {
                    const assets = state.assets.filter((asset) => asset.id !== id);
                    get().cleanupImages({ assets });
                    return { assets };
                }),
            replaceAssets: (assets) => set({ assets }),
            cleanupImages: (extra) => {
                window.setTimeout(async () => {
                    if (isWorkspaceMediaMigrating()) return;
                    const { useCanvasStore } = await import("@/app/(user)/canvas/stores/use-canvas-store");
                    const { useGalleryStore } = await import("@/stores/use-gallery-store");
                    if (!get().hydrated || !useCanvasStore.getState().hydrated || !useGalleryStore.getState().hydrated) return;
                    const imageLogs: unknown[] = [];
                    const videoLogs: unknown[] = [];
                    await imageLogStore.iterate((log) => {
                        imageLogs.push(log);
                    });
                    await videoLogStore.iterate((log) => {
                        videoLogs.push(log);
                    });
                    const canvasState = useCanvasStore.getState();
                    const usedData = { drafts: useStudioDraftStore.getState(), assets: get().assets, projects: canvasState.projects, deletedProjects: canvasState.deletedProjects, imageLogs, videoLogs, gallery: useGalleryStore.getState().items, extra };
                    await cleanupUnusedImages(usedData);
                    await cleanupUnusedMedia(usedData);
                }, 0);
            },
        }),
        {
            name: ASSET_STORE_KEY,
            storage: assetStorage,
            partialize: (state) => ({ assets: state.assets }) as StorageValue<AssetStore>["state"],
            onRehydrateStorage: () => () => {
                useAssetStore.setState({ hydrated: true });
            },
        },
    ),
);
