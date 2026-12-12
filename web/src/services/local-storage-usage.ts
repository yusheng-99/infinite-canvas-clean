import { WORKSPACE_STORAGE_BASE, readLegacyIndexedDbSummary, type LegacyIndexedDbSummary } from "@/lib/local-storage-client";

export type WorkspaceStoreUsage = { name: string; label: string; records: number; bytes: number };
export type LocalStorageUsage = {
    workspaceDir: string;
    totalBytes: number;
    diskFree: number;
    diskTotal: number;
    stores: WorkspaceStoreUsage[];
    legacy: LegacyIndexedDbSummary;
};

export async function readLocalStorageUsage(): Promise<LocalStorageUsage> {
    const [response, legacy] = await Promise.all([
        fetch(`${WORKSPACE_STORAGE_BASE}/usage`, { credentials: "same-origin" }),
        readLegacyIndexedDbSummary(),
    ]);
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) {
        throw new Error(payload?.error?.message || `读取本地存储占用失败：${response.status}`);
    }
    return {
        workspaceDir: String(payload.workspace_dir || ""),
        totalBytes: Number(payload.total_bytes || 0),
        diskFree: Number(payload.disk_free || 0),
        diskTotal: Number(payload.disk_total || 0),
        stores: Array.isArray(payload.stores) ? payload.stores : [],
        legacy,
    };
}
