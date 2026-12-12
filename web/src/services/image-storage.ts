"use client";

import { nanoid } from "nanoid";
import { cleanupWorkspaceMedia, deleteWorkspaceMedia, uploadWorkspaceMedia, WORKSPACE_STORAGE_BASE } from "@/lib/local-storage-client";
import { readImageMeta } from "@/lib/image-utils";

export type UploadedImage = {
    url: string;
    storageKey: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

const mediaVersions = new Map<string, number>();

function versionQuery(storageKey: string) {
    const version = mediaVersions.get(storageKey);
    return version ? `?v=${version}` : "";
}

export function getImageMediaUrl(storageKey: string) {
    return `${WORKSPACE_STORAGE_BASE}/media/${encodeURIComponent(storageKey)}${versionQuery(storageKey)}`;
}

export function getImageThumbnailUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    return `${WORKSPACE_STORAGE_BASE}/thumbnail/${encodeURIComponent(storageKey)}${versionQuery(storageKey)}`;
}

export async function uploadImage(input: string | Blob): Promise<UploadedImage> {
    let blob: Blob;
    if (typeof input === "string") {
        const response = await fetch(input);
        if (!response.ok) throw new Error(`读取图片失败：${response.status}`);
        blob = await response.blob();
        if (/^(text\/html|application\/json)/i.test(blob.type)) throw new Error("图片接口返回了错误内容");
    } else blob = input;
    const storageKey = `image:${nanoid()}`;
    const uploaded = await uploadWorkspaceMedia(storageKey, blob, true);
    if ((!uploaded.width || !uploaded.height) && typeof document !== "undefined") {
        const meta = await readImageMeta(uploaded.url).catch(() => ({ width: 0, height: 0, mimeType: uploaded.mimeType }));
        return { ...uploaded, width: uploaded.width || meta.width, height: uploaded.height || meta.height, mimeType: uploaded.mimeType || meta.mimeType };
    }
    return uploaded;
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    return getImageMediaUrl(storageKey);
}

export function resolveImageThumbnail(storageKey: string | undefined, fallback: string): Promise<string> {
    return Promise.resolve(getImageThumbnailUrl(storageKey, fallback));
}

export async function getImageBlob(storageKey: string) {
    const response = await fetch(getImageMediaUrl(storageKey), { credentials: "same-origin" });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`读取图片失败：${response.status}`);
    return response.blob();
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    await uploadWorkspaceMedia(storageKey, blob, true);
    mediaVersions.set(storageKey, Date.now());
    return getImageMediaUrl(storageKey);
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string }) {
    if (image.dataUrl?.startsWith("data:")) return image.dataUrl;
    const url = image.storageKey ? await resolveImageUrl(image.storageKey, image.dataUrl || image.url || "") : (image.dataUrl || image.url || "");
    if (!url || url.startsWith("data:")) return url;
    return blobToDataUrl(await (await fetch(url)).blob());
}

export async function deleteStoredImages(keys: Iterable<string>) {
    await deleteWorkspaceMedia(keys);
}

export async function cleanupUnusedImages(usedData: unknown) {
    await cleanupWorkspaceMedia("image", collectImageStorageKeys(usedData));
}

export function collectImageStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.startsWith("image:")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectImageStorageKeys(child, keys)) : collectImageStorageKeys(item, keys)));
    return keys;
}

function blobToDataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(blob);
    });
}
