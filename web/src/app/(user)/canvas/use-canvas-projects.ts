import { useCallback, useRef } from "react";
import { App } from "antd";
import { useNavigate } from "react-router-dom";

import { createCanvasProjects, getCanvasForExport, useCanvasStore, type CanvasSummary } from "./stores/use-canvas-store";
import { exportCanvasProjects } from "./utils/canvas-export";
import type { CanvasNodeData } from "./types";

export function useCreateCanvas() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const creating = useRef(false);
    return useCallback(async (title?: string, nodes?: CanvasNodeData[]) => {
        if (creating.current) return;
        creating.current = true;
        try {
            const [saved] = await createCanvasProjects([{ title: title || `无限画布 ${useCanvasStore.getState().projects.length + 1}`, nodes }]);
            navigate(`/canvas/${saved.id}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "新建画布失败，请检查本地服务");
        } finally {
            creating.current = false;
        }
    }, [navigate, message]);
}

export function useExportCanvas() {
    const { message } = App.useApp();
    return async (targets: CanvasSummary[]) => {
        const key = "canvas-export";
        message.loading({ content: "正在核对并导出画布…", key, duration: 0 });
        try {
            const projects = await Promise.all(targets.map((item) => getCanvasForExport(item.id)));
            await exportCanvasProjects(projects, projects.length === 1 ? projects[0].title : `无限画布-${projects.length}个项目`);
            message.success({ content: "画布已导出", key });
        } catch (error) {
            message.error({ content: error instanceof Error ? error.message : "导出失败", key });
        }
    };
}
