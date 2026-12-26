"use client";

import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import { useStudioDraftStore } from "@/stores/use-studio-draft";
import { cleanupWorkspaceMedia, collectReferencedMediaKeys, isWorkspaceMediaMigrating } from "@/lib/local-storage-client";
import { localForageStorage } from "@/lib/localforage-storage";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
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
    loadError: string;
    assets: Asset[];
    addAsset: (asset: Omit<Asset, "id" | "createdAt" | "updatedAt">) => string;
    updateAsset: (id: string, patch: Partial<Omit<Asset, "id" | "createdAt">>) => void;
    removeAsset: (id: string) => void;
    replaceAssets: (assets: Asset[]) => void;
    cleanupImages: (extra?: unknown) => void;
};

const ASSET_STORE_KEY = "infinite-canvas:asset_store";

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
    setItem: (name, value) => useAssetStore.getState().hydrated ? localForageStorage.setItem(name, JSON.stringify(value)) : undefined,
    removeItem: (name) => localForageStorage.removeItem(name),
};

export const useAssetStore = create<AssetStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            loadError: "",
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
                    const canvas = useCanvasStore.getState();
                    if (Object.values(canvas.saves).some(Boolean)) return;
                    const keys = collectReferencedMediaKeys([useStudioDraftStore.getState(), get().assets, canvas.opened, useGalleryStore.getState().items, extra]);
                    try {
                        await cleanupWorkspaceMedia("image", keys);
                        await cleanupWorkspaceMedia("media", keys);
                    } catch {
                        // 无法确认引用时保留媒体，下次加载再试。
                    }
                }, 0);
            },
        }),
        {
            name: ASSET_STORE_KEY,
            storage: assetStorage,
            partialize: (state) => ({ assets: state.assets }) as StorageValue<AssetStore>["state"],
            merge: (saved, current) => ({ ...current, ...(saved as Pick<AssetStore, "assets">), hydrated: true }),
            onRehydrateStorage: () => (_, error) => {
                if (error) useAssetStore.setState({ loadError: "素材加载失败" });
            },
        },
    ),
);
