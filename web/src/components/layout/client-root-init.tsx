"use client";

import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { App } from "antd";

import { useConfigStore } from "@/stores/use-config-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { useBuiltinStore } from "@/stores/use-builtin-store";

export function ClientRootInit({ children }: { children: ReactNode }) {
    const { message } = App.useApp();
    const handledConfigParams = useRef(false);
    const cleanedFiles = useRef(false);
    const importChannelCredentials = useConfigStore((state) => state.importChannelCredentials);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const assetHydrated = useAssetStore((state) => state.hydrated);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const cleanupImages = useAssetStore((state) => state.cleanupImages);

    useEffect(() => { void useBuiltinStore.getState().check(); }, []);

    useEffect(() => {
        if (cleanedFiles.current || !assetHydrated || !canvasHydrated) return;
        cleanedFiles.current = true;
        cleanupImages();
    }, [assetHydrated, canvasHydrated, cleanupImages]);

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

    return <>{children}</>;
}
