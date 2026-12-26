import { saveAs } from "file-saver";

import { createZip, readZip, restorePackageMedia } from "@/lib/zip";
import { collectReferencedMediaKeys } from "@/lib/local-storage-client";
import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import type { Asset } from "@/stores/use-asset-store";

type AssetExportFile = {
    app: "infinite-canvas";
    version: 1;
    exportedAt: string;
    assets: Asset[];
    files: AssetExportItem[];
};

type AssetExportItem = {
    storageKey: string;
    path: string;
    mimeType: string;
    bytes: number;
};

export async function exportAssets(assets: Asset[]) {
    const files: AssetExportItem[] = [];
    const zipFiles: { name: string; data: BlobPart }[] = [];

    await Promise.all(
        [...collectReferencedMediaKeys(assets)].map(async (storageKey) => {
            const isImage = storageKey.startsWith("image:");
            const blob = isImage ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
            if (!blob?.size) throw new Error(`缺少媒体 ${storageKey}，导出已停止`);
            const mimeType = blob.type || "application/octet-stream";
            const path = `files/${safeFileName(storageKey)}.${fileExtension(mimeType, isImage)}`;
            files.push({ storageKey, path, mimeType, bytes: blob.size });
            zipFiles.push({ name: path, data: blob });
        }),
    );

    const data: AssetExportFile = { app: "infinite-canvas", version: 1, exportedAt: new Date().toISOString(), assets, files };
    const zip = await createZip([{ name: "assets.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    saveAs(zip, "我的素材.zip");
}

export async function readAssetPackage(file: File) {
    const zip = await readZip(file);
    const assetFile = zip.get("assets.json");
    if (!assetFile) throw new Error("missing assets.json");
    const data = JSON.parse(await assetFile.text()) as AssetExportFile;
    if (data.app !== "infinite-canvas" || !Array.isArray(data.assets) || !Array.isArray(data.files)) throw new Error("素材清单格式不正确");
    await restorePackageMedia(zip, data.files, data.assets);
    return data.assets;
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, isImage: boolean) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    return isImage ? "png" : "bin";
}
