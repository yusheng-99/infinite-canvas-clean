import { Alert, App, Button, Progress, Space, Spin } from "antd";
import { Database, FolderInput, HardDrive, Layers3, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { clearLegacyIndexedDbCache, importBrowserIndexedDbToLocal } from "@/lib/local-storage-client";
import { readLocalStorageUsage, type LocalStorageUsage } from "@/services/local-storage-usage";

export function ConfigLocalStorage({ active }: { active: boolean }) {
    const { message, modal } = App.useApp();
    const [usage, setUsage] = useState<LocalStorageUsage | null>(null);
    const [loading, setLoading] = useState(false);
    const [migrating, setMigrating] = useState(false);
    const [error, setError] = useState("");

    const refresh = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            setUsage(await readLocalStorageUsage());
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "读取本地存储失败");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (active && !usage) void refresh();
    }, [active, refresh, usage]);

    const handleImportLegacy = async () => {
        setMigrating(true);
        try {
            const result = await importBrowserIndexedDbToLocal({ mergeOnly: true });
            if (result.failedMediaCount > 0) {
                message.warning(`已导入 ${result.mediaCount} 个媒体文件，仍有 ${result.failedMediaCount} 个失败${result.error ? `（${result.error}）` : ""}`);
                await refresh();
                return;
            }
            if (!result.imported) {
                message.info("当前浏览器里没有可导入的旧缓存数据");
                await refresh();
                return;
            }
            message.success(`已导入 ${result.mediaCount} 个媒体文件、${result.stateCount} 份工作区数据与 ${result.recordCount} 条记录，正在刷新页面`);
            window.setTimeout(() => window.location.reload(), 600);
        } catch (reason) {
            message.error(reason instanceof Error ? reason.message : "导入旧缓存失败");
        } finally {
            setMigrating(false);
        }
    };

    const handleClearLegacy = () => {
        modal.confirm({
            title: "清理浏览器旧缓存",
            content: "确认已经检查本地目录里的画布与媒体数据完整后，再清理当前浏览器的旧 IndexedDB 缓存。清理后无法从浏览器恢复。",
            okText: "确认清理",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: async () => {
                await clearLegacyIndexedDbCache();
                message.success("浏览器旧缓存已清理");
                await refresh();
            },
        });
    };

    const diskUsed = usage?.diskTotal ? Math.max(0, usage.diskTotal - usage.diskFree) : 0;
    const percent = usage?.diskTotal ? Math.min(100, (diskUsed / usage.diskTotal) * 100) : 0;

    return (
        <div className="space-y-3">
            <section className="rounded-xl bg-background p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2 text-sm font-semibold"><Database className="size-4" />本地工作区存储</div>
                        <div className="mt-1 text-xs text-muted-foreground">画布、素材、生成记录与图片/视频已统一保存在项目本地目录。</div>
                    </div>
                    <Button icon={<RefreshCw className="size-4" />} loading={loading} onClick={() => void refresh()}>重新读取</Button>
                </div>
                {error ? <Alert className="mt-4" type="error" showIcon title="读取失败" description={error} /> : null}
                {!usage && loading ? (
                    <div className="flex min-h-48 items-center justify-center"><Spin /></div>
                ) : usage ? (
                    <>
                        <div className="mt-4 grid gap-3 sm:grid-cols-3">
                            <StorageMetric icon={<Database className="size-4" />} label="工作区占用" value={formatStorageBytes(usage.totalBytes)} hint="当前目录内全部文件" />
                            <StorageMetric icon={<HardDrive className="size-4" />} label="磁盘剩余空间" value={formatStorageBytes(usage.diskFree)} hint="工作区所在磁盘分区" />
                            <StorageMetric icon={<Layers3 className="size-4" />} label="磁盘总容量" value={usage.diskTotal ? formatStorageBytes(usage.diskTotal) : "未知"} hint="系统分区容量" />
                        </div>
                        {usage.diskTotal > 0 ? <div className="mt-4">
                            <div className="mb-1 flex justify-between text-xs text-muted-foreground"><span>磁盘分区使用率</span><span className="tabular-nums">{percent.toFixed(1)}%</span></div>
                            <Progress percent={percent} showInfo={false} size="small" />
                        </div> : null}
                    </>
                ) : null}
            </section>
            {usage?.legacy.exists ? (
                <section className="rounded-xl border border-border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <div className="text-sm font-semibold">检测到当前浏览器存在旧 IndexedDB 缓存</div>
                            <div className="mt-1 text-xs text-muted-foreground">共 {usage.legacy.records} 条旧记录；可合并导入到本地目录，确认无误后再清理。</div>
                        </div>
                        <Space wrap>
                            <Button icon={<FolderInput className="size-4" />} loading={migrating} onClick={() => void handleImportLegacy()}>合并导入到本地</Button>
                            <Button danger icon={<Trash2 className="size-4" />} onClick={handleClearLegacy}>清理浏览器旧缓存</Button>
                        </Space>
                    </div>
                </section>
            ) : null}
            {usage ? (
                <section className="overflow-hidden rounded-xl border border-border">
                    <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                        <div className="min-w-0"><div className="truncate text-sm font-semibold">目录明细</div><div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{usage.workspaceDir}</div></div>
                        <div className="shrink-0 text-sm font-medium tabular-nums">{formatStorageBytes(usage.totalBytes)}</div>
                    </div>
                    <div className="divide-y divide-border">
                        {usage.stores.map((store) => (
                            <div key={store.name} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-3 sm:gap-4 sm:px-4 py-3 text-sm">
                                <div className="min-w-0"><div className="truncate font-medium">{store.label}</div><div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{store.name}</div></div>
                                <div className="text-right text-xs text-muted-foreground tabular-nums">{store.records} 条</div>
                                <div className="w-20 text-right font-medium tabular-nums">{formatStorageBytes(store.bytes)}</div>
                            </div>
                        ))}
                    </div>
                </section>
            ) : null}
        </div>
    );
}

function StorageMetric({ icon, label, value, hint }: { icon: ReactNode; label: string; value: string; hint: string }) {
    return <div className="rounded-xl border border-border bg-card p-3"><div className="flex items-center gap-2 text-xs text-muted-foreground">{icon}{label}</div><div className="mt-2 text-xl font-semibold tabular-nums">{value}</div><div className="mt-1 text-[11px] text-muted-foreground">{hint}</div></div>;
}

function formatStorageBytes(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
