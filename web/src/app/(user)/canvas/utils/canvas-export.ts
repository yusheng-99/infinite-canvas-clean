import { saveAs } from "file-saver";

import { createZip, readZip, restorePackageMedia } from "@/lib/zip";
import { collectReferencedMediaKeys } from "@/lib/local-storage-client";
import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import type { CanvasExportAsset, CanvasExportFile } from "../export-types";
import type { CanvasProject } from "../stores/use-canvas-store";

export async function exportCanvasProjects(projects: CanvasProject[], fileName = "无限画布") {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const media = new Map<string, CanvasExportAsset>();
    const exportedProjects = [];
    for (const project of projects) {
        const files: CanvasExportAsset[] = [];
        for (const storageKey of collectReferencedMediaKeys(project)) {
            let entry = media.get(storageKey);
            if (!entry) {
                const blob = storageKey.startsWith("image:") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                if (!blob?.size) throw new Error(`「${project.title}」缺少媒体 ${storageKey}，导出已停止`);
                const path = `files/${media.size}-${safeFileName(storageKey)}.${fileExtension(blob.type, storageKey)}`;
                entry = { storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size };
                media.set(storageKey, entry);
                zipFiles.push({ name: path, data: blob });
            }
            files.push(entry);
        }
        exportedProjects.push({ project, files });
    }

    const data: CanvasExportFile = { app: "infinite-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
    const zip = await createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
}

export async function readCanvasPackage(file: File) {
    const zip = await readZip(file);
    const manifest = zip.get("projects.json");
    if (!manifest) throw new Error("缺少画布清单 projects.json");
    const data = JSON.parse(await manifest.text()) as CanvasExportFile;
    if (data.app !== "infinite-canvas" || data.version !== 3 || !Array.isArray(data.projects) || !data.projects.length ||
        data.projects.some(({ project, files }) => !Array.isArray(files) || !Array.isArray(project?.nodes) || !Array.isArray(project?.connections))) {
        throw new Error("画布清单格式不正确");
    }
    const projects = data.projects.map((entry) => entry.project);
    await restorePackageMedia(zip, data.projects.flatMap((entry) => entry.files), projects);
    return projects;
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, storageKey: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    return storageKey.startsWith("image:") ? "png" : "bin";
}
