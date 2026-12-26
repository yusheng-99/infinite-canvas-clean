import { motion, useReducedMotion } from "motion/react";
import { App, Button } from "antd";
import { useLocation, useNavigate, useOutlet } from "react-router-dom";

import { copyUnsavedCanvas, flushCanvas, useCanvasStore } from "./canvas/stores/use-canvas-store";
import { CanvasDeleteProjectsDialog } from "./canvas/components/canvas-delete-projects-dialog";
import { ImageComparison } from "@/components/image-comparison";
import { AppTopNav } from "@/components/layout/app-top-nav";

export default function UserLayout() {
    const { pathname } = useLocation();
    const outlet = useOutlet();
    const navigate = useNavigate();
    const { message } = App.useApp();
    const failedId = useCanvasStore((state) => Object.keys(state.saves).find((id) => state.saves[id] === "failed" || state.saves[id] === "conflict"));
    const conflict = useCanvasStore((state) => failedId && state.saves[failedId] === "conflict");
    const title = useCanvasStore((state) => failedId && state.projects.find((project) => project.id === failedId)?.title);
    const recover = async () => {
        if (!failedId) return;
        try {
            if (!conflict) return await flushCanvas(failedId);
            const id = await copyUnsavedCanvas(failedId);
            if (id) navigate(`/canvas/${id}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存失败");
        }
    };
    const fullBleed = /^\/canvas\/[^/]+/.test(pathname);
    const reduceMotion = useReducedMotion();

    return (
        <div className="grid h-dvh grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground">
            <AppTopNav />
            <CanvasDeleteProjectsDialog />
            <ImageComparison />
            {failedId && (
                <div role="alert" className="fixed inset-x-3 top-16 z-[990] mx-auto flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-3 rounded-xl border border-border bg-card p-3 text-sm shadow-lg">
                    <span className="max-w-md break-all">「{title}」{conflict ? "已在其他窗口修改，未覆盖原画布。" : "保存失败，请检查本地服务，暂勿关闭页面。"}</span>
                    <Button type="primary" size="small" onClick={() => void recover()}>{conflict ? "另存副本" : "重试保存"}</Button>
                </div>
            )}
            <motion.div
                key={pathname}
                className={fullBleed ? "col-start-2 row-span-2 row-start-1 overflow-hidden" : "col-start-2 row-start-2 overflow-hidden"}
                initial={reduceMotion ? false : { opacity: 0, y: fullBleed ? 0 : 5 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
            >
                {outlet}
            </motion.div>
        </div>
    );
}
