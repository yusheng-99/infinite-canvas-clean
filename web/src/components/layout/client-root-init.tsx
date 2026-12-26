"use client";

import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Progress } from "antd";
import { X } from "lucide-react";

import { formatBytes } from "@/lib/image-utils";
import {
    getWorkspaceMigrationProgress,
    retryWorkspaceMediaMigration,
    subscribeWorkspaceMigration,
    type WorkspaceMigrationProgress,
} from "@/lib/local-storage-client";
import { useConfigStore } from "@/stores/use-config-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { useGalleryStore } from "@/stores/use-gallery-store";
import { flushPendingCanvases, hasUnsavedCanvases, loadCanvasIndex, useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { syncLoginReminder, useBuiltinStore } from "@/stores/use-builtin-store";

export function ClientRootInit({ children }: { children: ReactNode }) {
    const { message } = App.useApp();
    const handledConfigParams = useRef(false);
    const cleanedFiles = useRef(false);
    const sawMediaMigration = useRef(false);
    const importChannelCredentials = useConfigStore((state) => state.importChannelCredentials);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const configOpen = useConfigStore((state) => state.isConfigOpen);
    const webMode = useBuiltinStore((state) => state.web?.enabled);
    const webPending = useBuiltinStore((state) => state.webPending);
    const watchLogin = useBuiltinStore((state) => state.web?.browser?.enabled && state.loginReminder === "on");
    const showLoginReminder = useBuiltinStore(({ reachable, web, loginReminder }) =>
        reachable && loginReminder === "on" && web?.browser?.supported && web.browser.login_required && !web.browser.visible);
    const [openingLogin, setOpeningLogin] = useState(false);
    const assetHydrated = useAssetStore((state) => state.hydrated);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const galleryHydrated = useGalleryStore((state) => state.hydrated);
    const canvasError = useCanvasStore((state) => state.loadError);
    const assetError = useAssetStore((state) => state.loadError);
    const galleryError = useGalleryStore((state) => state.loadError);
    const loadError = canvasError || assetError || galleryError;
    const cleanupImages = useAssetStore((state) => state.cleanupImages);
    const [migration, setMigration] = useState<WorkspaceMigrationProgress>(getWorkspaceMigrationProgress);
    const [dismissedError, setDismissedError] = useState(false);

    useEffect(() => {
        void useBuiltinStore.getState().check();
        void loadCanvasIndex();
        const flush = () => {
            if (document.visibilityState === "hidden") void flushPendingCanvases().catch(() => {});
            else if (useBuiltinStore.getState().web?.enabled) void useBuiltinStore.getState().refreshWeb().catch(() => {});
        };
        const warn = (event: BeforeUnloadEvent) => {
            if (!hasUnsavedCanvases()) return;
            void flushPendingCanvases().catch(() => {});
            event.preventDefault();
            event.returnValue = true;
        };
        const error = (event: Event) => message.error({ key: "workspace-save-error", content: (event as CustomEvent<string>).detail, duration: 8 });
        document.addEventListener("visibilitychange", flush);
        window.addEventListener("beforeunload", warn);
        window.addEventListener("storage", syncLoginReminder);
        window.addEventListener("workspace-save-error", error);
        return () => {
            document.removeEventListener("visibilitychange", flush);
            window.removeEventListener("beforeunload", warn);
            window.removeEventListener("storage", syncLoginReminder);
            window.removeEventListener("workspace-save-error", error);
        };
    }, [message]);

    useEffect(() => {
        if (!webMode) return;
        const timer = window.setInterval(() => {
            if (!document.hidden) void useBuiltinStore.getState().refreshWeb().catch(() => {});
        }, configOpen || webPending ? 4000 : watchLogin ? 10000 : 30000);
        return () => window.clearInterval(timer);
    }, [configOpen, webMode, webPending, watchLogin]);

    useEffect(() => {
        return subscribeWorkspaceMigration((next) => {
            if (next.active) setDismissedError(false);
            if (next.active && next.phase === "media" && next.total > 0) sawMediaMigration.current = true;
            setMigration(next);
            if (sawMediaMigration.current && !next.active && next.phase === "done" && next.failed === 0) {
                sawMediaMigration.current = false;
                message.success("浏览器历史媒体已迁入本地目录，正在刷新显示");
                window.setTimeout(() => window.location.reload(), 800);
            } else if (sawMediaMigration.current && !next.active && next.phase === "error") {
                sawMediaMigration.current = false;
            }
        });
    }, [message]);

    useEffect(() => {
        if (cleanedFiles.current || !assetHydrated || !canvasHydrated || !galleryHydrated || migration.active || migration.phase === "error") return;
        cleanedFiles.current = true;
        cleanupImages();
    }, [assetHydrated, canvasHydrated, galleryHydrated, migration.active, migration.phase, cleanupImages]);

    useEffect(() => {
        if (handledConfigParams.current) return;
        const searchParams = new URLSearchParams(window.location.search);
        const baseUrl = searchParams.get("baseUrl") || searchParams.get("baseurl");
        const apiKey = searchParams.get("apiKey") || searchParams.get("apikey");
        if (!baseUrl && !apiKey) return;
        handledConfigParams.current = true;
        searchParams.delete("baseUrl");
        searchParams.delete("baseurl");
        searchParams.delete("apiKey");
        searchParams.delete("apikey");
        window.history.replaceState(null, "", `${window.location.pathname}${searchParams.size ? `?${searchParams}` : ""}${window.location.hash}`);
        try {
            importChannelCredentials(baseUrl, apiKey);
            openConfigDialog(false);
            message.success("已导入对应渠道的配置");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导入渠道失败");
        }
    }, [importChannelCredentials, message, openConfigDialog]);

    async function openLogin() {
        setOpeningLogin(true);
        try {
            await useBuiltinStore.getState().refreshWeb("show");
            const { web, loginReminder, setLoginReminder } = useBuiltinStore.getState();
            if (web?.browser?.visible && loginReminder === "on" && !web.ready) setLoginReminder("dismissed");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "打开登录窗口失败");
        } finally {
            setOpeningLogin(false);
        }
    }

    if (loadError) {
        return (
            <main className="flex h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center text-foreground">
                <h1 className="text-lg font-semibold">工作区未能完整读取</h1>
                <p role="alert" className="max-w-md text-sm text-muted-foreground">{loadError}。已暂停保存和媒体清理，请检查本地服务后重试。</p>
                <Button type="primary" onClick={() => window.location.reload()}>重新读取</Button>
            </main>
        );
    }
    if (!assetHydrated || !canvasHydrated || !galleryHydrated) {
        return <div role="status" className="grid h-dvh place-items-center bg-background text-sm text-muted-foreground">正在打开工作区…</div>;
    }

    const migrationPercent = migration.total > 0 ? Math.min(100, Math.round((migration.done / migration.total) * 100)) : 0;

    return (
        <>
            {children}
            {showLoginReminder && !configOpen && (
                <div className="fixed right-3 top-16 z-[100] max-w-[calc(100vw-1.5rem)] sm:right-5" data-canvas-no-zoom>
                    <Alert
                        type="warning" showIcon title="Firefly 需要重新登录"
                        styles={{ actions: { marginInlineStart: 12 }, close: { marginInlineStart: 12 } }}
                        action={<Button type="primary" size="small" loading={openingLogin} onClick={openLogin}>去登录</Button>}
                        closable={{
                            "aria-label": "关闭本次提醒",
                            closeIcon: <X className="size-4" />,
                            onClose: () => useBuiltinStore.getState().setLoginReminder("dismissed"),
                        }}
                    />
                </div>
            )}
            {migration.active && migration.phase === "media" && migration.total > 0 ? (
                <div className="fixed right-4 bottom-4 z-50 w-80 rounded-xl border border-border bg-card/95 p-3.5 shadow-xl backdrop-blur">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                        <span>正在迁入历史图片与视频到本地</span>
                        <span className="tabular-nums text-muted-foreground">{migration.done}/{migration.total}</span>
                    </div>
                    <Progress className="mt-2" percent={migrationPercent} size="small" showInfo={false} />
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                        <span>已迁移 {formatBytes(migration.bytes)}</span>
                        <span>{migration.failed ? `失败 ${migration.failed}` : `${migrationPercent}%`}</span>
                    </div>
                </div>
            ) : !migration.active && migration.phase === "error" && !dismissedError ? (
                <div className="fixed right-4 bottom-4 z-50 w-80 rounded-xl border border-destructive/40 bg-card/95 p-3.5 shadow-xl backdrop-blur">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                        <span>部分媒体迁入失败{migration.failed ? `（${migration.failed} 个）` : ""}</span>
                        <div className="flex items-center gap-1">
                            <Button size="small" type="primary" onClick={() => void retryWorkspaceMediaMigration()}>重试</Button>
                            <Button size="small" type="text" onClick={() => setDismissedError(true)}>关闭</Button>
                        </div>
                    </div>
                    {migration.error ? <div className="mt-1.5 break-all text-[11px] text-muted-foreground">{migration.error}</div> : null}
                </div>
            ) : null}
        </>
    );
}
