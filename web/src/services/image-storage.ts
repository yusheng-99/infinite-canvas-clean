"use client";

import localforage from "localforage";

import { nanoid } from "nanoid";
import { readImageMeta } from "@/lib/image-utils";
import { createImageThumbnail } from "@/lib/image-thumbnail";

export type UploadedImage = {
    url: string;
    storageKey: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

const store = localforage.createInstance({ name: "infinite-canvas", storeName: "image_files" });
const objectUrls = new Map<string, string>();
const thumbnailStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_thumbnails" });
const thumbnailUrls = new Map<string, string>();
const thumbnailRequests = new Map<string, Promise<string>>();
let thumbnailQueue: Promise<unknown> = Promise.resolve();

export async function uploadImage(input: string | Blob): Promise<UploadedImage> {
    let blob: Blob;
    if (typeof input === "string") {
        const response = await fetch(input);
        if (!response.ok) throw new Error(`读取图片失败：${response.status}`);
        blob = await response.blob();
        if (/^(text\/html|application\/json)/i.test(blob.type)) throw new Error("图片接口返回了错误内容");
    } else blob = input;
    const storageKey = `image:${nanoid()}`;
    await store.setItem(storageKey, blob);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    const meta = await readImageMeta(url);
    await resolveImageThumbnail(storageKey, url);
    return { url, storageKey, width: meta.width, height: meta.height, bytes: blob.size, mimeType: blob.type || meta.mimeType };
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await store.getItem<Blob>(storageKey);
    if (!blob) return fallback;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    await resolveImageThumbnail(storageKey, url);
    return url;
}

export function resolveImageThumbnail(storageKey: string | undefined, fallback: string): Promise<string> {
    if (!storageKey) return Promise.resolve(fallback);
    const cached = thumbnailUrls.get(storageKey);
    if (cached) return Promise.resolve(cached);
    const pending = thumbnailRequests.get(storageKey);
    if (pending) return pending;
    const task: Promise<string> = thumbnailQueue.then(async () => {
        const saved = await thumbnailStore.getItem<{ blob: Blob | null }>(storageKey);
        const original = saved ? null : await store.getItem<Blob>(storageKey);
        const thumbnail = saved ? saved.blob : original ? await createImageThumbnail(original) : null;
        if (thumbnailRequests.get(storageKey) !== task) return fallback;
        if (!saved && original) await thumbnailStore.setItem(storageKey, { blob: thumbnail });
        if (!thumbnail || thumbnailRequests.get(storageKey) !== task) return fallback;
        const url = URL.createObjectURL(thumbnail);
        thumbnailUrls.set(storageKey, url);
        return url;
    }).catch(() => fallback).finally(() => {
        if (thumbnailRequests.get(storageKey) === task) thumbnailRequests.delete(storageKey);
    });
    thumbnailRequests.set(storageKey, task);
    thumbnailQueue = task;
    return task;
}

async function deleteImageThumbnail(storageKey: string) {
    thumbnailRequests.delete(storageKey);
    const url = thumbnailUrls.get(storageKey);
    if (url) URL.revokeObjectURL(url);
    thumbnailUrls.delete(storageKey);
    await thumbnailStore.removeItem(storageKey).catch(() => undefined);
}

export async function getImageBlob(storageKey: string) {
    return store.getItem<Blob>(storageKey);
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    await deleteImageThumbnail(storageKey);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    await resolveImageThumbnail(storageKey, url);
    return url;
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string }) {
    const url = image.dataUrl || (await resolveImageUrl(image.storageKey, image.url || ""));
    if (!url || url.startsWith("data:")) return url;
    return blobToDataUrl(await (await fetch(url)).blob());
}

export async function deleteStoredImages(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await deleteImageThumbnail(key);
            await store.removeItem(key);
        }),
    );
}

export async function cleanupUnusedImages(usedData: unknown) {
    const usedKeys = collectImageStorageKeys(usedData);
    const unused: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unused.push(key);
    });
    await deleteStoredImages(unused);
    const orphanThumbnails: string[] = [];
    await thumbnailStore.iterate((_value, key) => { if (!usedKeys.has(key)) orphanThumbnails.push(key); });
    await Promise.all(orphanThumbnails.map(deleteImageThumbnail));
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
