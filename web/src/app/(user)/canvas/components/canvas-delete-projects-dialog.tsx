"use client";

import { useEffect, useState } from "react";
import { App, Button, Modal } from "antd";
import { nanoid } from "nanoid";
import { useLocation, useMatch, useNavigate } from "react-router-dom";

import { useAssetStore } from "@/stores/use-asset-store";
import { commitCanvasDeletion } from "../stores/use-canvas-store";
import { useCanvasUiStore, useVisibleCanvasProjects, type PendingCanvasDeletion } from "../stores/use-canvas-ui-store";

const UNDO_MS = 10_000;

function release(batch: PendingCanvasDeletion) {
    useCanvasUiStore.setState((state) => ({ pendingDeletions: state.pendingDeletions.filter((item) => item !== batch) }));
}

function UndoDeletion({ batch }: { batch: PendingCanvasDeletion }) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const [seconds, setSeconds] = useState(UNDO_MS / 1000);
    const undo = () => {
        if (batch.expires <= Date.now()) return;
        release(batch);
        if (batch.editorId && pathname === "/canvas") navigate(`/canvas/${batch.editorId}`);
        else message.success(`已恢复 ${batch.projects.length} 个画布`);
    };

    useEffect(() => {
        const current = () => useCanvasUiStore.getState().pendingDeletions.includes(batch);
        const timer = window.setInterval(() => {
            const remaining = batch.expires - Date.now();
            setSeconds(Math.max(0, Math.ceil(remaining / 1000)));
            if (remaining > 0) return;
            window.clearInterval(timer);
            if (!current()) return;
            void commitCanvasDeletion(batch.projects, current).then(() => {
                if (current()) useAssetStore.getState().cleanupImages();
            }).catch((error) => {
                message.error(error instanceof Error && error.message.startsWith("画布已有变化") ? error.message : "无法确认删除结果，请刷新核对。未执行文件清理");
            }).finally(() => release(batch));
        }, 200);
        return () => window.clearInterval(timer);
    }, [batch, message]);

    return (
        <div className="pointer-events-auto flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground shadow-lg">
            <span role="status" className="min-w-0 flex-1 truncate">{batch.projects.length === 1 ? `已移除「${batch.projects[0].title}」` : `已移除 ${batch.projects.length} 个画布`}</span>
            <Button type="primary" size="small" disabled={!seconds} onClick={undo}>{seconds ? `撤销 (${seconds}s)` : "提交中…"}</Button>
        </div>
    );
}

export function CanvasDeleteProjectsDialog() {
    const navigate = useNavigate();
    const editorId = useMatch("/canvas/:id")?.params.id;
    const ids = useCanvasUiStore((state) => state.deleteProjectIds);
    const batches = useCanvasUiStore((state) => state.pendingDeletions);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const projects = useVisibleCanvasProjects();
    const pending = new Set(ids);

    useEffect(() => {
        const cancel = () => useCanvasUiStore.setState({ pendingDeletions: [], deleteProjectIds: [] });
        window.addEventListener("pagehide", cancel);
        return () => window.removeEventListener("pagehide", cancel);
    }, []);

    const confirm = () => {
        if (useCanvasUiStore.getState().deleteProjectIds !== ids) return;
        const targets = projects.filter((project) => pending.has(project.id));
        if (targets.length !== ids.length || !ids.length) return setDeleteIds([]);
        const batch = { id: nanoid(), projects: targets, editorId: editorId && pending.has(editorId) ? editorId : undefined, expires: Date.now() + UNDO_MS };
        useCanvasUiStore.setState((state) => ({
            deleteProjectIds: [],
            selectedProjectIds: state.selectedProjectIds.filter((id) => !pending.has(id)),
            pendingDeletions: [...state.pendingDeletions, batch],
        }));
        if (batch.editorId) navigate("/canvas", { replace: true });
    };

    return (
        <>
            {batches.length > 0 && (
                <div data-canvas-no-zoom className="pointer-events-none fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-[950] grid max-h-[42dvh] w-[min(26rem,94vw)] -translate-x-1/2 gap-2 overflow-y-auto p-1">
                    {batches.map((batch) => <UndoDeletion key={batch.id} batch={batch} />)}
                </div>
            )}
            <Modal
                title="删除画布？"
                open={ids.length > 0}
                centered
                onCancel={() => setDeleteIds([])}
                footer={
                    <>
                        <Button onClick={() => setDeleteIds([])}>取消</Button>
                        <Button danger type="primary" onClick={confirm}>
                            删除
                        </Button>
                    </>
                }
            >
                <p className="text-sm text-muted-foreground">将删除以下 {ids.length} 个画布，包括其中的节点和连线。确认后 10 秒内可撤销，倒计时内刷新或关闭页面会取消删除。</p>
                <ul className="thin-scrollbar mt-3 max-h-[36dvh] divide-y divide-border overflow-y-auto rounded-xl bg-secondary px-3">
                    {projects.filter((project) => pending.has(project.id)).map((project) => (
                        <li key={project.id} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                            <span className="min-w-0 break-all font-medium">{project.title}</span>
                            <span className="shrink-0 text-xs text-muted-foreground">{project.nodeCount} 个节点</span>
                        </li>
                    ))}
                </ul>
            </Modal>
        </>
    );
}
