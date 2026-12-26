import type { CanvasDeletedProject, CanvasProject, CanvasSummary } from "@/app/(user)/canvas/stores/use-canvas-store";
import { ensureWorkspaceMigrated, storageJson, waitPendingLocalWrite, type HistoryStore } from "@/lib/local-storage-client";
import type { GeneratedImageItem } from "@/lib/generated-images";

export async function listCanvases() {
    await ensureWorkspaceMigrated();
    const { projects } = await storageJson<{ projects: CanvasSummary[] }>("/canvases");
    if (!Array.isArray(projects)) throw new Error("画布清单不完整，已暂停保存");
    return projects;
}

export function readCanvas(id: string) {
    return storageJson<{ project: CanvasProject; summary: CanvasSummary }>(`/canvases/${encodeURIComponent(id)}`);
}

type CanvasChange = { project: CanvasProject | CanvasDeletedProject; expected_revision: string | null } | Pick<CanvasProject, "id" | "viewport">;

export async function writeCanvases(changes: CanvasChange[]) {
    const body = JSON.stringify({ changes });
    const request = (keepalive: boolean) => storageJson<{ saved: boolean; projects: CanvasSummary[] }>("/canvases", {
        method: "POST", body, keepalive,
    });
    const keepalive = body.length < 60_000 && new Blob([body]).size < 60_000;
    const result = await request(keepalive).catch((error) => {
        // 浏览器限制同时保活的请求体总量。只重试传输异常，沿用原版本与内容，不重试冲突或生成。
        if (!keepalive || !(error instanceof TypeError)) throw error;
        return request(false);
    });
    if (!result.saved || !Array.isArray(result.projects)) throw new Error("无法确认画布是否已保存");
    return result.projects;
}

export function readGeneratedImages(limit?: number) {
    return storageJson<{ total: number; items: Omit<GeneratedImageItem, "title" | "searchText">[] }>(`/generated${limit ? "?limit=" + limit : ""}`);
}

export type TaskStatus = "running" | "failed" | "success";
export type GenerationTask = {
    id: string;
    nodeId?: string;
    source: "canvas" | "image" | "video";
    kind: "image" | "video" | "text" | "audio";
    title: string;
    projectTitle: string;
    model: string;
    createdAt: number;
    status: TaskStatus;
    completed: number;
    total: number;
    canQuery: boolean;
    error: string;
    failure: string;
    queued?: boolean;
    ready?: boolean;
};

export const TASK_PAGE_SIZE = 20;

export async function taskPage(status: TaskStatus | "", page: number, keyword: string, signal?: AbortSignal) {
    await ensureWorkspaceMigrated();
    return storageJson<{ items: GenerationTask[]; counts: Partial<Record<TaskStatus, number>> }>(
        `/tasks?status=${status}&page=${page}&size=${TASK_PAGE_SIZE}&q=${encodeURIComponent(keyword)}`, { signal, cache: "no-store" },
    );
}

export const HISTORY_PAGE_SIZE = 30;

export async function historyPage<T>(store: HistoryStore, page: number, query: string, pending = false) {
    await ensureWorkspaceMigrated();
    await waitPendingLocalWrite(`kv:${store}`);
    const params = new URLSearchParams({ page: String(page), size: String(HISTORY_PAGE_SIZE), q: query, pending: String(pending) });
    return storageJson<{ items: T[]; total: number }>(`/history/${store}?${params}`);
}

export async function historyIds(store: HistoryStore, query: string) {
    const result = await storageJson<{ ids: string[] }>(`/history/${store}?ids_only=true&q=${encodeURIComponent(query)}`);
    return result.ids;
}
