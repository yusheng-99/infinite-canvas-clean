"use client";

import { nanoid } from "nanoid";
import { cleanupWorkspaceMedia, deleteWorkspaceMedia, uploadWorkspaceMedia, WORKSPACE_STORAGE_BASE } from "@/lib/local-storage-client";

export type UploadedFile = { url: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number };

const mediaVersions = new Map<string, number>();

export function getMediaFileUrl(storageKey: string) {
    const version = mediaVersions.get(storageKey);
    return `${WORKSPACE_STORAGE_BASE}/media/${encodeURIComponent(storageKey)}${version ? `?v=${version}` : ""}`;
}

export async function uploadMediaFile(input: string | Blob, prefix = "file"): Promise<UploadedFile> {
    let blob: Blob;
    if (typeof input === "string") {
        const response = await fetch(input);
        if (!response.ok) throw new Error(`读取文件失败：${response.status}`);
        blob = await response.blob();
        if (/^(text\/html|application\/json)/i.test(blob.type)) throw new Error("文件接口返回了错误内容");
    } else blob = input;
    const storageKey = `${prefix}:${nanoid()}`;
    const uploaded = await uploadWorkspaceMedia(storageKey, blob, true);
    let meta: { width?: number; height?: number; durationMs?: number } = {};
    if (typeof document !== "undefined" && (blob.type.startsWith("video/") || blob.type.startsWith("audio/"))) {
        const tempUrl = URL.createObjectURL(blob);
        try {
            meta = blob.type.startsWith("video/") ? await readVideoMeta(tempUrl) : await readAudioMeta(tempUrl);
        } finally {
            URL.revokeObjectURL(tempUrl);
        }
    }
    return {
        url: uploaded.url,
        storageKey: uploaded.storageKey,
        bytes: uploaded.bytes,
        mimeType: uploaded.mimeType || blob.type || "application/octet-stream",
        ...meta,
    };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    return getMediaFileUrl(storageKey);
}

export async function getMediaBlob(storageKey: string) {
    const response = await fetch(getMediaFileUrl(storageKey), { credentials: "same-origin" });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`读取文件失败：${response.status}`);
    return response.blob();
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    await uploadWorkspaceMedia(storageKey, blob, true);
    mediaVersions.set(storageKey, Date.now());
    return getMediaFileUrl(storageKey);
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    await deleteWorkspaceMedia(keys);
}

export async function cleanupUnusedMedia(usedData: unknown) {
    await cleanupWorkspaceMedia("media", collectMediaStorageKeys(usedData));
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectMediaStorageKeys(child, keys)) : collectMediaStorageKeys(item, keys)));
    return keys;
}

function readVideoMeta(url: string) {
    return new Promise<{ width: number; height: number; durationMs?: number }>((resolve) => {
        const video = document.createElement("video");
        const done = () => resolve({ width: video.videoWidth || 1280, height: video.videoHeight || 720, durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : undefined });
        video.onloadedmetadata = done;
        video.onerror = done;
        video.src = url;
    });
}

function readAudioMeta(url: string) {
    return new Promise<{ durationMs?: number }>((resolve) => {
        const audio = document.createElement("audio");
        const done = () => resolve({ durationMs: Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : undefined });
        audio.onloadedmetadata = done;
        audio.onerror = done;
        audio.src = url;
    });
}
