"use client";

import { nanoid } from "nanoid";

export const WORKSPACE_STORAGE_BASE = "/api/internal/storage";
const LEGACY_DB_NAME = "infinite-canvas";
const MEDIA_CONCURRENCY = 4;
const MISSING_BATCH_SIZE = 1000;
const MAX_MEDIA_UPLOAD_ATTEMPTS = 3;
const KV_STORES = ["image_generation_logs", "video_generation_logs", "image_request_logs", "builtin_task_references", "prompt_cache"] as const;
const ALL_LEGACY_STORES = ["app_state", "image_files", "media_files", ...KV_STORES] as const;
const MEDIA_KEY_PATTERN = /^(?:image|video|audio|file|video-reference|audio-reference):[\w.:-]+$/;

const writeQueues = new Map<string, Promise<unknown>>();
let migrationPromise: Promise<void> | null = null;
let mediaMigrationPromise: Promise<LegacyMigrationResult> | null = null;
const migrationListeners = new Set<(progress: WorkspaceMigrationProgress) => void>();
let migrationProgress: WorkspaceMigrationProgress = { active: false, phase: "idle", done: 0, total: 0, failed: 0, bytes: 0 };

export type UploadedWorkspaceMedia = {
    storageKey: string;
    url: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

export type LegacyIndexedDbSummary = {
    exists: boolean;
    records: number;
    stores: Array<{ name: string; records: number }>;
};

export type LegacyMigrationResult = {
    imported: boolean;
    mediaCount: number;
    stateCount: number;
    recordCount: number;
    failedMediaCount: number;
    error?: string;
};

export type WorkspaceMigrationProgress = {
    active: boolean;
    phase: "idle" | "state" | "media" | "done" | "error";
    done: number;
    total: number;
    failed: number;
    bytes: number;
    error?: string;
};

function setMigrationProgress(patch: Partial<WorkspaceMigrationProgress>) {
    migrationProgress = { ...migrationProgress, ...patch };
    migrationListeners.forEach((listener) => listener(migrationProgress));
}

export function getWorkspaceMigrationProgress(): WorkspaceMigrationProgress {
    return migrationProgress;
}

export function subscribeWorkspaceMigration(listener: (progress: WorkspaceMigrationProgress) => void) {
    migrationListeners.add(listener);
    listener(migrationProgress);
    return () => {
        migrationListeners.delete(listener);
    };
}

export function isWorkspaceMediaMigrating() {
    return Boolean(mediaMigrationPromise && migrationProgress.active);
}

export function enqueueLocalWrite<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
    const prev = writeQueues.get(queueKey) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const settled = next.finally(() => {
        if (writeQueues.get(queueKey) === settled) writeQueues.delete(queueKey);
    });
    writeQueues.set(queueKey, settled);
    return settled;
}

export async function waitPendingLocalWrite(queueKey: string): Promise<void> {
    const pending = writeQueues.get(queueKey);
    if (pending) await pending.catch(() => undefined);
}

export class StorageError extends Error {
    readonly status: number;
    constructor(message: string, status: number) { super(message); this.status = status; }
}

export async function storageJson<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await fetch(`${WORKSPACE_STORAGE_BASE}${path}`, {
        ...options,
        credentials: "same-origin",
        headers: {
            ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
            ...options.headers,
        },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || typeof payload !== "object" || payload.error) {
        const message = payload?.error?.message || payload?.detail || `本地存储请求失败：${response.status}`;
        throw new StorageError(message, response.status);
    }
    return payload as T;
}

export async function uploadWorkspaceMedia(storageKey: string, blob: Blob, overwrite = true): Promise<UploadedWorkspaceMedia> {
    const form = new FormData();
    form.append("storage_key", storageKey);
    form.append("overwrite", overwrite ? "true" : "false");
    form.append("file", blob, storageKey.replace(/[:/\\]/g, "_"));
    return storageJson<UploadedWorkspaceMedia>("/media", { method: "POST", body: form });
}

export async function deleteWorkspaceMedia(keys: Iterable<string>): Promise<void> {
    const unique = [...new Set(keys)].filter(Boolean);
    if (!unique.length) return;
    await storageJson("/media/delete", { method: "POST", body: JSON.stringify({ keys: unique }) });
}

export async function cleanupWorkspaceMedia(kind: "image" | "media", keepKeys: Iterable<string>): Promise<void> {
    await storageJson("/media/cleanup", { method: "POST", body: JSON.stringify({ kind, keep_keys: [...new Set(keepKeys)].filter(Boolean) }) });
}

export async function getWorkspaceStateSnapshot(name: string, withRevision = false) {
    await ensureWorkspaceMigrated();
    await waitPendingLocalWrite(`state:${name}`);
    return storageJson<{ exists: boolean; value: string | null; revision?: string }>(`/state/${encodeURIComponent(name)}${withRevision ? "?with_revision=true" : ""}`, { cache: "no-store" });
}

const revisions = new Map<string, string>();

export async function getWorkspaceStateItem(name: string): Promise<string | null> {
    const result = await getWorkspaceStateSnapshot(name, true);
    if (typeof result.exists !== "boolean" || typeof result.revision !== "string" || (result.exists && typeof result.value !== "string")) {
        throw new Error("工作区状态不完整，已暂停保存");
    }
    revisions.set(name, result.revision);
    return result.value;
}

export function setWorkspaceStateItem(name: string, value: string, expectedRevision?: string): Promise<void> {
    return enqueueLocalWrite(`state:${name}`, async () => {
        const revision = expectedRevision ?? revisions.get(name);
        if (revision === undefined) throw new Error("工作区尚未完成读取，未写入数据");
        const result = await storageJson<{ saved: boolean; revision: string }>(`/state/${encodeURIComponent(name)}`, {
            method: "POST", body: JSON.stringify({ value, expected_revision: revision }),
        });
        if (result.saved !== true || !result.revision) throw new Error("无法确认工作区是否已保存");
        revisions.set(name, result.revision);
    });
}

export function removeWorkspaceStateItem(name: string): Promise<void> {
    return enqueueLocalWrite(`state:${name}`, async () => {
        await storageJson(`/state/${encodeURIComponent(name)}/remove`, { method: "POST" });
    });
}

export type HistoryStore = "image_generation_logs" | "video_generation_logs";

async function withHistoryWrite<T>(store: string, write: () => Promise<T>): Promise<T> {
    if ((store === "image_generation_logs" || store === "video_generation_logs") && typeof navigator !== "undefined" && navigator.locks) {
        return await navigator.locks.request(`infinite-canvas:${store}`, write);
    }
    return write();
}

// 付费请求前先抢占这次操作的版本。避免旧标签重复提交、过期结果回写或复活已删记录。
export function writeGenerationLog(store: HistoryStore, log: { id: string; revision?: string }, expected: string | null | undefined) {
    return enqueueLocalWrite(`kv:${store}`, () => withHistoryWrite(store, async () => {
        const result = await storageJson<{ saved: boolean }>(`/kv/${store}/set`, { method: "POST", body: JSON.stringify({ key: log.id, value: log, expected_revision: expected === null ? undefined : expected ?? "" }) });
        if (result?.saved !== true) throw new Error("未能保存生成记录");
    }));
}

async function checkHistoryStorage() {
    await ensureWorkspaceMigrated();
    const status = await storageJson<{ migrated: boolean }>("/status", { cache: "no-store" });
    if (status?.migrated !== true || migrationProgress.active || migrationProgress.phase === "error") {
        throw new Error("工作区迁移尚未完成，请稍后再试");
    }
}

export async function generationMediaAvailable(keys: string[]) {
    if (!keys.length) return true;
    await checkHistoryStorage();
    const result = await storageJson<{ missing: string[] }>("/media/missing", { method: "POST", body: JSON.stringify({ keys }) });
    return Array.isArray(result?.missing) && result.missing.length === 0;
}

export async function removeGenerationLogs(store: HistoryStore, ids: string[]) {
    if (!ids.length) return;
    await checkHistoryStorage();
    return enqueueLocalWrite(`kv:${store}`, () => withHistoryWrite(store, async () => {
        const result = await storageJson<{ removed: boolean }>(`/kv/${store}/remove`, { method: "POST", body: JSON.stringify({ keys: ids }) });
        if (!result.removed) throw new Error("无法确认记录已删除，请刷新后再试");
    }));
}

export function createLocalKvStore(storeName: string) {
    const queueKey = `kv:${storeName}`;
    const encodedStore = encodeURIComponent(storeName);
    let revision: string | undefined;
    return {
        async getItem<T>(key: string): Promise<T | null> {
            await ensureWorkspaceMigrated();
            await waitPendingLocalWrite(queueKey);
            const result = await storageJson<{ exists: boolean; value: T | null }>(`/kv/${encodedStore}/item?key=${encodeURIComponent(key)}`);
            return result.exists ? result.value : null;
        },
        setItem<T>(key: string, value: T): Promise<T> {
            return enqueueLocalWrite(queueKey, () => withHistoryWrite(storeName, async () => {
                await storageJson(`/kv/${encodedStore}/set`, { method: "POST", body: JSON.stringify({ key, value }) });
                return value;
            }));
        },
        removeItem(key: string): Promise<void> {
            return enqueueLocalWrite(queueKey, async () => {
                await storageJson(`/kv/${encodedStore}/remove`, { method: "POST", body: JSON.stringify({ keys: [key] }) });
            });
        },
        clear(): Promise<void> {
            return enqueueLocalWrite(queueKey, async () => {
                await storageJson(`/kv/${encodedStore}/clear`, { method: "POST" });
            });
        },
        async iterate<T, U>(callback: (value: T, key: string, iterationNumber: number) => U): Promise<U | undefined> {
            await ensureWorkspaceMigrated();
            await waitPendingLocalWrite(queueKey);
            const result = await storageJson<{ items: Record<string, T>; revision?: string }>(`/kv/${encodedStore}`);
            revision = result.revision;
            if (!result.items || Array.isArray(result.items) || typeof result.items !== "object") throw new Error("本地记录格式异常");
            let index = 1;
            for (const [key, value] of Object.entries(result.items)) {
                const output = callback(value, key, index++);
                if (output !== undefined) return output;
            }
            return undefined;
        },
        replaceAll<T>(items: Record<string, T>): Promise<void> {
            return enqueueLocalWrite(queueKey, async () => {
                await storageJson(`/kv/${encodedStore}/replace`, { method: "POST", body: JSON.stringify({ items, expected_revision: revision }) });
            });
        },
    };
}

export function ensureWorkspaceMigrated(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    if (!migrationPromise) {
        migrationPromise = runInitialMigration().catch((error) => {
            setMigrationProgress({ active: false, phase: "error", error: error instanceof Error ? error.message : "工作区加载失败" });
            migrationPromise = null;
            throw error;
        });
    }
    return migrationPromise;
}

export function retryWorkspaceMediaMigration(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    if (!mediaMigrationPromise) {
        migrationPromise = null;
    }
    return ensureWorkspaceMigrated();
}

async function markMigrationStatus(migrated: boolean, stateMigrated = true): Promise<void> {
    await storageJson("/migrated", {
        method: "POST",
        body: JSON.stringify({ migrated, state_migrated: stateMigrated }),
    });
}

async function runInitialMigration(): Promise<void> {
    const status = await storageJson<{ has_data: boolean; migrated: boolean; state_migrated?: boolean }>("/status");
    if (status.migrated) return;
    const db = await openExistingLegacyDb();
    if (!db) {
        await markMigrationStatus(true, true);
        return;
    }
    let stateAndKvResult: { stateCount: number; recordCount: number; mediaTargets: Array<{ storeName: "image_files" | "media_files"; key: string }> } | null = null;
    try {
        stateAndKvResult = await migrateLegacyJsonAndCollectMedia(db, {
            mergeOnly: status.has_data,
            skipStateWrite: Boolean(status.state_migrated),
        });
    } finally {
        db.close();
    }
    if (!stateAndKvResult) {
        await markMigrationStatus(true, true);
        return;
    }
    if (!stateAndKvResult.mediaTargets.length) {
        await markMigrationStatus(true, true);
        return;
    }
    await markMigrationStatus(false, true);
    startBackgroundMediaMigration(stateAndKvResult.mediaTargets, stateAndKvResult.stateCount, stateAndKvResult.recordCount);
}

function startBackgroundMediaMigration(
    mediaTargets: Array<{ storeName: "image_files" | "media_files"; key: string }>,
    stateCount: number,
    recordCount: number,
) {
    if (mediaMigrationPromise) return mediaMigrationPromise;
    mediaMigrationPromise = (async (): Promise<LegacyMigrationResult> => {
        const db = await openExistingLegacyDb();
        if (!db) {
            await markMigrationStatus(true, true);
            setMigrationProgress({ active: false, phase: "done" });
            return { imported: Boolean(stateCount || recordCount), mediaCount: 0, stateCount, recordCount, failedMediaCount: 0 };
        }
        try {
            const result = await uploadMissingMediaTargets(db, mediaTargets);
            if (result.failed > 0) {
                setMigrationProgress({ active: false, phase: "error", error: result.error || `${result.failed} 个媒体迁入失败` });
            } else {
                await markMigrationStatus(true, true);
                setMigrationProgress({ active: false, phase: "done", error: undefined });
            }
            return {
                imported: Boolean(result.uploaded || stateCount || recordCount),
                mediaCount: result.uploaded,
                stateCount,
                recordCount,
                failedMediaCount: result.failed,
                error: result.error,
            };
        } catch (error) {
            setMigrationProgress({ active: false, phase: "error", error: error instanceof Error ? error.message : "媒体迁移失败" });
            return { imported: Boolean(stateCount || recordCount), mediaCount: 0, stateCount, recordCount, failedMediaCount: mediaTargets.length };
        } finally {
            db.close();
            mediaMigrationPromise = null;
        }
    })();
    return mediaMigrationPromise;
}

export async function readLegacyIndexedDbSummary(): Promise<LegacyIndexedDbSummary> {
    if (typeof window === "undefined" || !window.indexedDB) {
        return { exists: false, records: 0, stores: [] };
    }
    if (typeof indexedDB.databases === "function") {
        const dbs = await indexedDB.databases().catch(() => null);
        if (dbs && !dbs.some((item) => item.name === LEGACY_DB_NAME)) {
            return { exists: false, records: 0, stores: [] };
        }
    }
    const db = await openExistingLegacyDb();
    if (!db) return { exists: false, records: 0, stores: [] };
    try {
        const storeNames = Array.from(db.objectStoreNames).filter((name) => name !== "image_thumbnails");
        const stores = await Promise.all(
            storeNames.map(async (name) => {
                const records = await countStoreEntries(db, name);
                return { name, records };
            }),
        );
        const records = stores.reduce((sum, item) => sum + item.records, 0);
        return { exists: records > 0, records, stores };
    } finally {
        db.close();
    }
}

export async function clearLegacyIndexedDbCache(): Promise<void> {
    if (typeof window === "undefined" || !window.indexedDB) return;
    await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(LEGACY_DB_NAME);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error || new Error("清理浏览器旧缓存失败"));
        request.onblocked = () => resolve();
    });
}

export async function importBrowserIndexedDbToLocal({ mergeOnly = true }: { mergeOnly?: boolean } = {}): Promise<LegacyMigrationResult> {
    if (mediaMigrationPromise) return mediaMigrationPromise;
    const db = await openExistingLegacyDb();
    if (!db) return { imported: false, mediaCount: 0, stateCount: 0, recordCount: 0, failedMediaCount: 0 };
    try {
        const migrated = await migrateLegacyJsonAndCollectMedia(db, { mergeOnly });
        if (!migrated) return { imported: false, mediaCount: 0, stateCount: 0, recordCount: 0, failedMediaCount: 0 };
        const mediaResult = await uploadMissingMediaTargets(db, migrated.mediaTargets);
        if (mediaResult.failed > 0) {
            await markMigrationStatus(false, true);
            setMigrationProgress({ active: false, phase: "error", error: mediaResult.error || `${mediaResult.failed} 个媒体迁入失败` });
        } else {
            await markMigrationStatus(true, true);
            setMigrationProgress({ active: false, phase: "done", error: undefined });
        }
        return {
            imported: Boolean(migrated.stateCount || migrated.recordCount || mediaResult.uploaded),
            mediaCount: mediaResult.uploaded,
            stateCount: migrated.stateCount,
            recordCount: migrated.recordCount,
            failedMediaCount: mediaResult.failed,
            error: mediaResult.error,
        };
    } finally {
        db.close();
    }
}

async function migrateLegacyJsonAndCollectMedia(db: IDBDatabase, { mergeOnly, skipStateWrite = false }: { mergeOnly: boolean; skipStateWrite?: boolean }) {
    setMigrationProgress({ active: true, phase: "state", done: 0, total: 0, failed: 0, bytes: 0, error: undefined });
    const availableStores = new Set(Array.from(db.objectStoreNames));
    const readEntries = async (name: string) => (availableStores.has(name) ? readStoreEntries(db, name) : []);

    const [stateEntries, imageKeys, mediaKeys] = await Promise.all([
        readEntries("app_state"),
        availableStores.has("image_files") ? readStoreKeys(db, "image_files") : Promise.resolve([]),
        availableStores.has("media_files") ? readStoreKeys(db, "media_files") : Promise.resolve([]),
    ]);
    const kvEntriesList = await Promise.all(KV_STORES.map(async (name) => [name, await readEntries(name)] as const));

    const totalRecords =
        imageKeys.length +
        mediaKeys.length +
        stateEntries.length +
        kvEntriesList.reduce((sum, [, items]) => sum + items.length, 0);
    if (!totalRecords) {
        setMigrationProgress({ active: false, phase: "idle" });
        return null;
    }

    const referencedKeys = new Set<string>();
    let stateCount = 0;
    for (const [key, raw] of stateEntries) {
        const text = typeof raw === "string" ? raw : raw ? JSON.stringify(raw) : "";
        if (!text) continue;
        try {
            collectReferencedMediaKeys(JSON.parse(text), referencedKeys);
        } catch {
            collectReferencedMediaKeys(text, referencedKeys);
        }
        if (skipStateWrite) continue;
        if (!mergeOnly) {
            await storageJson(`/state/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ value: text, expected_revision: "" }) });
        } else {
            await mergeStateEntry(key, text);
        }
        stateCount += 1;
    }

    let recordCount = 0;
    for (const [storeName, entries] of kvEntriesList) {
        if (!entries.length) continue;
        const incoming = Object.fromEntries(entries.filter(([key]) => Boolean(key)));
        if (storeName === "image_generation_logs" || storeName === "video_generation_logs" || storeName === "builtin_task_references") {
            collectReferencedMediaKeys(incoming, referencedKeys);
        }
        if (skipStateWrite) continue;
        if (!mergeOnly) {
            await storageJson(`/kv/${encodeURIComponent(storeName)}/replace`, { method: "POST", body: JSON.stringify({ items: incoming, expected_revision: "" }) });
        } else {
            const current = await storageJson<{ items: Record<string, unknown>; revision?: string }>(`/kv/${encodeURIComponent(storeName)}`);
            await storageJson(`/kv/${encodeURIComponent(storeName)}/replace`, {
                method: "POST",
                body: JSON.stringify({ items: { ...incoming, ...(current.items || {}) }, expected_revision: current.revision }),
            });
        }
        recordCount += entries.length;
    }

    const allTargets: Array<{ storeName: "image_files" | "media_files"; key: string }> = [
        ...imageKeys.map((key) => ({ storeName: "image_files" as const, key })),
        ...mediaKeys.map((key) => ({ storeName: "media_files" as const, key })),
    ];
    const mediaTargets = referencedKeys.size > 0
        ? allTargets.filter((item) => referencedKeys.has(item.key))
        : allTargets;
    return { stateCount, recordCount, mediaTargets };
}

async function uploadMissingMediaTargets(db: IDBDatabase, targets: Array<{ storeName: "image_files" | "media_files"; key: string }>) {
    if (!targets.length) return { uploaded: 0, failed: 0, error: undefined };
    const missingSet = new Set<string>();
    for (let i = 0; i < targets.length; i += MISSING_BATCH_SIZE) {
        const chunk = targets.slice(i, i + MISSING_BATCH_SIZE).map((item) => item.key);
        const res = await storageJson<{ missing: string[] }>("/media/missing", { method: "POST", body: JSON.stringify({ keys: chunk }) });
        for (const key of res.missing || []) missingSet.add(key);
    }
    const pending = targets.filter((item) => missingSet.has(item.key));
    if (!pending.length) return { uploaded: 0, failed: 0, error: undefined };

    let done = 0;
    let uploaded = 0;
    let failed = 0;
    let bytes = 0;
    let firstError: string | undefined;
    setMigrationProgress({ active: true, phase: "media", done: 0, total: pending.length, failed: 0, bytes: 0, error: undefined });

    await runWithConcurrency(pending, MEDIA_CONCURRENCY, async ({ storeName, key }) => {
        let lastError: unknown;
        try {
            for (let attempt = 1; attempt <= MAX_MEDIA_UPLOAD_ATTEMPTS; attempt += 1) {
                try {
                    const raw = await readStoreItem(db, storeName, key);
                    const blob = toBlob(raw);
                    if (!blob || blob.size === 0) return;
                    await uploadWorkspaceMedia(key, blob, false);
                    uploaded += 1;
                    bytes += blob.size;
                    return;
                } catch (error) {
                    lastError = error;
                    if (attempt < MAX_MEDIA_UPLOAD_ATTEMPTS) {
                        await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
                    }
                }
            }
            failed += 1;
            const reason = lastError instanceof Error ? lastError.message : String(lastError || "未知错误");
            if (!firstError) firstError = `${key}: ${reason}`;
            console.warn("[workspace-migration] upload failed:", key, lastError);
        } finally {
            done += 1;
            setMigrationProgress({ active: true, phase: "media", done, total: pending.length, failed, bytes, error: firstError });
        }
    });
    return { uploaded, failed, error: firstError };
}

export function collectReferencedMediaKeys(value: unknown, keys = new Set<string>(), reference = false): Set<string> {
    if (typeof value === "string") {
        const local = value.match(/^\/api\/internal\/storage\/(?:media|thumbnail)\/([^?#]+)/);
        if (local) keys.add(decodeURIComponent(local[1]));
        else if (reference && MEDIA_KEY_PATTERN.test(value)) keys.add(value);
        return keys;
    }
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey) {
        keys.add(value.storageKey);
    }
    if (Array.isArray(value)) {
        for (const child of value) collectReferencedMediaKeys(child, keys, reference);
    } else {
        for (const [name, child] of Object.entries(value)) collectReferencedMediaKeys(child, keys, name === "references");
    }
    return keys;
}

async function mergeStateEntry(key: string, incomingRaw: string) {
    const existingResult = await storageJson<{ exists: boolean; value: string | null; revision: string }>(`/state/${encodeURIComponent(key)}?with_revision=true`);
    if (!existingResult.exists || !existingResult.value) {
        await storageJson(`/state/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ value: incomingRaw, expected_revision: existingResult.revision }) });
        return;
    }
    try {
        const current = JSON.parse(existingResult.value) as { state?: Record<string, unknown>; version?: number };
        const incoming = JSON.parse(incomingRaw) as { state?: Record<string, unknown>; version?: number };
        const cs = current.state || {};
        const is = incoming.state || {};
        if (key === "infinite-canvas:canvas_store") {
            const { mergeCanvasData } = await import("@/services/app-sync");
            const { projects, deleted } = mergeCanvasData(
                { projects: cs.projects || [], deleted: cs.deletedProjects || [] } as Parameters<typeof mergeCanvasData>[0],
                { projects: is.projects || [], deleted: is.deletedProjects || [] } as Parameters<typeof mergeCanvasData>[0],
            );
            const merged = JSON.stringify({ ...current, state: { ...cs, projects, deletedProjects: deleted } });
            await storageJson(`/state/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ value: merged, expected_revision: existingResult.revision }) });
            return;
        }
        if (key === "infinite-canvas:asset_store") {
            const assets = mergeById((cs.assets as Array<Record<string, unknown>>) || [], (is.assets as Array<Record<string, unknown>>) || [], "updatedAt");
            const merged = JSON.stringify({ ...current, state: { ...cs, assets } });
            await storageJson(`/state/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ value: merged, expected_revision: existingResult.revision }) });
            return;
        }
        if (key === "infinite-canvas:gallery_store") {
            const items = mergeById((cs.items as Array<Record<string, unknown>>) || [], (is.items as Array<Record<string, unknown>>) || [], "createdAt");
            const merged = JSON.stringify({ ...current, state: { ...cs, items } });
            await storageJson(`/state/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ value: merged, expected_revision: existingResult.revision }) });
            return;
        }
        if (key === "infinite-canvas:prompt_store") {
            const favorites = Array.from(new Set([...((cs.favorites as string[]) || []), ...((is.favorites as string[]) || [])]));
            const merged = JSON.stringify({ ...current, state: { ...cs, favorites } });
            await storageJson(`/state/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ value: merged, expected_revision: existingResult.revision }) });
        }
    } catch (error) {
        throw new Error("本地数据合并失败，未标记迁移完成", { cause: error });
    }
}

function mergeById<T extends Record<string, unknown>>(primary: T[], secondary: T[], timeField: string): T[] {
    const map = new Map<string, T>();
    for (const item of secondary) {
        const id = typeof item.id === "string" ? item.id : "";
        if (id) map.set(id, item);
    }
    for (const item of primary) {
        const id = typeof item.id === "string" ? item.id : "";
        if (!id) continue;
        const prev = map.get(id);
        if (!prev || parseTime(item[timeField]) >= parseTime(prev[timeField])) map.set(id, item);
    }
    return Array.from(map.values());
}

function parseTime(value: unknown): number {
    if (typeof value === "number") return value;
    if (typeof value === "string") return Date.parse(value) || 0;
    return 0;
}

async function openExistingLegacyDb(): Promise<IDBDatabase | null> {
    if (typeof window === "undefined" || !window.indexedDB) return null;
    if (typeof indexedDB.databases === "function") {
        const dbs = await indexedDB.databases().catch(() => null);
        if (dbs && !dbs.some((item) => item.name === LEGACY_DB_NAME)) return null;
    }
    return new Promise<IDBDatabase | null>((resolve) => {
        let createdEmpty = false;
        const request = indexedDB.open(LEGACY_DB_NAME);
        request.onupgradeneeded = () => {
            createdEmpty = true;
        };
        request.onerror = () => resolve(null);
        request.onsuccess = () => {
            const db = request.result;
            const hasKnownStore = ALL_LEGACY_STORES.some((name) => db.objectStoreNames.contains(name));
            if (createdEmpty || !db.objectStoreNames.length || !hasKnownStore) {
                db.close();
                if (createdEmpty || !db.objectStoreNames.length) indexedDB.deleteDatabase(LEGACY_DB_NAME);
                resolve(null);
                return;
            }
            resolve(db);
        };
    });
}

function countStoreEntries(db: IDBDatabase, storeName: string): Promise<number> {
    return new Promise((resolve) => {
        const tx = db.transaction(storeName, "readonly");
        const request = tx.objectStore(storeName).count();
        request.onerror = () => resolve(0);
        request.onsuccess = () => resolve(request.result || 0);
    });
}

function readStoreKeys(db: IDBDatabase, storeName: string): Promise<string[]> {
    return new Promise((resolve) => {
        const store = db.transaction(storeName, "readonly").objectStore(storeName);
        if (typeof store.getAllKeys === "function") {
            const request = store.getAllKeys();
            request.onerror = () => resolve([]);
            request.onsuccess = () => resolve((request.result || []).map((key) => String(key)));
            return;
        }
        const keys: string[] = [];
        const request = store.openKeyCursor();
        request.onerror = () => resolve([]);
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve(keys);
                return;
            }
            keys.push(String(cursor.key));
            cursor.continue();
        };
    });
}

function readStoreItem(db: IDBDatabase, storeName: string, key: string): Promise<unknown> {
    return new Promise((resolve) => {
        const request = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
        request.onerror = () => resolve(null);
        request.onsuccess = () => resolve(request.result ?? null);
    });
}

function readStoreEntries(db: IDBDatabase, storeName: string): Promise<Array<[string, unknown]>> {
    return new Promise((resolve) => {
        const entries: Array<[string, unknown]> = [];
        const tx = db.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);
        const request = store.openCursor();
        request.onerror = () => resolve([]);
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve(entries);
                return;
            }
            entries.push([String(cursor.key), cursor.value]);
            cursor.continue();
        };
    });
}

function toBlob(value: unknown): Blob | null {
    if (value instanceof Blob) return value;
    if (value && typeof value === "object" && "blob" in value && value.blob instanceof Blob) return value.blob;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return new Blob([value as BlobPart]);
    return null;
}

async function runWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
    let cursor = 0;
    await Promise.all(
        Array.from({ length: Math.min(concurrency, items.length) }, async () => {
            while (cursor < items.length) {
                const index = cursor++;
                await worker(items[index]);
            }
        }),
    );
}
