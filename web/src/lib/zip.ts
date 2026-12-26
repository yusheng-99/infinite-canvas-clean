import { unzipSync, zipSync } from "fflate";
import { collectReferencedMediaKeys, uploadWorkspaceMedia } from "@/lib/local-storage-client";

type ZipFile = {
    name: string;
    data: BlobPart;
};

export async function createZip(files: ZipFile[]) {
    const entries = await Promise.all(
        files.map(async (file) => {
            const data = new Uint8Array(await new Blob([file.data]).arrayBuffer());
            return [file.name, data] as const;
        }),
    );
    return new Blob([zipSync(Object.fromEntries(entries), { level: 0 })], { type: "application/zip" });
}

export async function readZip(file: Blob) {
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    return new Map(Object.entries(entries).map(([name, data]) => [name, new Blob([data])]));
}

type MediaFile = { storageKey: string; path: string; bytes: number; mimeType: string };

export async function restorePackageMedia(zip: Map<string, Blob>, files: MediaFile[], data: unknown) {
    const byKey = new Map(files.map((item) => [item.storageKey, item]));
    const media = [...collectReferencedMediaKeys(data)].map((key) => {
        const item = byKey.get(key);
        const blob = item && zip.get(item.path);
        if (!item || !blob?.size || blob.size !== item.bytes) throw new Error(`压缩包缺少完整媒体：${key}`);
        return { key, blob: blob.slice(0, blob.size, item.mimeType) };
    });
    // 先核对所有引用，再写入。失败时重试不能覆盖工作区已有的同名原件。
    for (const { key, blob } of media) {
        const saved = await uploadWorkspaceMedia(key, blob, false);
        if (saved.bytes !== blob.size) throw new Error(`本地媒体与备份不一致：${key}`);
    }
}
