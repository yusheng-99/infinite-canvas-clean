import { useState } from "react";
import { Check, Download, Ellipsis, Pencil, Trash2, Workflow, X } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { App, Dropdown, Input } from "antd";

import { cn } from "@/lib/utils";
import { getImageThumbnailUrl } from "@/services/image-storage";
import { getMediaFileUrl } from "@/services/file-storage";
import { useCanvasStore, type CanvasSummary } from "../stores/use-canvas-store";
import { useCanvasUiStore } from "../stores/use-canvas-ui-store";
import { CanvasNodeType } from "../types";
import { useExportCanvas } from "../use-canvas-projects";

function ProjectCover({ project, compact }: { project: CanvasSummary; compact: boolean }) {
    const [missing, setMissing] = useState<string[]>([]);
    const urls: string[] = [];
    for (const node of project.covers) {
        if (node.type !== CanvasNodeType.Image) continue;
        const url = getImageThumbnailUrl(node.metadata?.storageKey, node.metadata?.content);
        if (url && !urls.includes(url) && !missing.includes(url)) urls.push(url);
        if (urls.length === (compact ? 1 : 3)) break;
    }

    if (urls.length) {
        return (
            <div className={cn("grid size-full gap-0.5", urls.length === 2 && "grid-cols-2", urls.length === 3 && "grid-cols-[1.65fr_1fr] grid-rows-2")}>
                {urls.map((url, index) => (
                    <img
                        key={url}
                        src={url}
                        alt=""
                        className={cn("size-full min-h-0 min-w-0 object-cover", !index && urls.length === 3 && "row-span-2")}
                        loading="lazy"
                        decoding="async"
                        onError={() => setMissing((items) => [...items, url])}
                    />
                ))}
            </div>
        );
    }

    const video = project.covers.find((node) => node.type === CanvasNodeType.Video && (node.metadata?.storageKey || node.metadata?.content))?.metadata;
    if (video) {
        return <video src={video.storageKey ? getMediaFileUrl(video.storageKey) : video.content} muted preload="metadata" className="size-full object-cover" />;
    }
    const text = project.covers.find((node) => node.type === CanvasNodeType.Text && node.metadata?.content)?.metadata?.content;
    return (
        <div className="dot-surface flex size-full items-center justify-center bg-accent/55">
            {text && !compact ? (
                <div className="relative w-[73%] -rotate-3 rounded-lg border border-border bg-card px-4 py-3 shadow-[var(--paper-shadow)]">
                    <span aria-hidden="true" className="absolute -top-1.5 left-1/2 h-3 w-12 -translate-x-1/2 rotate-6 bg-[#edb456]/60" />
                    <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{text}</p>
                </div>
            ) : <Workflow className={cn("fill-accent text-accent-foreground", compact ? "size-5" : "size-14 -rotate-6 rounded-xl border border-border bg-card p-3 shadow-[var(--paper-shadow)]")} strokeWidth={1.8} />}
        </div>
    );
}

export function CanvasProjectCard({ project, viewMode = "grid" }: { project: CanvasSummary; viewMode?: "grid" | "list" | "recent" }) {
    const { search } = useLocation();
    const { message } = App.useApp();
    const exportCanvas = useExportCanvas();
    const renameProject = useCanvasStore((state) => state.renameProject);
    const selected = useCanvasUiStore((state) => viewMode !== "recent" && state.selectedProjectIds.includes(project.id));
    const editing = useCanvasUiStore((state) => state.editingProjectId === project.id);
    const title = useCanvasUiStore((state) => state.editingProjectId === project.id ? state.editingProjectTitle : "");
    const startEditing = useCanvasUiStore((state) => state.startEditingProject);
    const setTitle = useCanvasUiStore((state) => state.setEditingProjectTitle);
    const stopEditing = useCanvasUiStore((state) => state.stopEditingProject);
    const toggleSelected = useCanvasUiStore((state) => state.toggleSelectedProjectId);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const list = viewMode === "list";
    const save = () => {
        void renameProject(project.id, title).then(stopEditing).catch((error) => message.error(error instanceof Error ? error.message : "重命名失败"));
    };

    return (
        <article className={cn("studio-card-hover group relative flex min-w-0 overflow-hidden", list ? "items-center gap-3 px-3 py-2.5" : "flex-col p-1.5", selected && "border-primary bg-accent/40")}>
            {viewMode !== "recent" && (
                <input
                    type="checkbox"
                    checked={selected}
                    onChange={(event) => toggleSelected(project.id, event.target.checked)}
                    className={cn("z-10 size-4 shrink-0 cursor-pointer accent-primary", !list && "absolute left-3 top-3 transition-opacity focus-visible:opacity-100 group-hover:opacity-100", !list && !selected && "pointer-fine:opacity-0")}
                    aria-label={`选择 ${project.title}`}
                />
            )}
            <div className={cn("shrink-0 overflow-hidden bg-secondary", list ? "size-12 rounded-lg" : "aspect-[1.85] w-full rounded-xl")}>
                <ProjectCover project={project} compact={list} />
            </div>
            <div className={cn("flex min-w-0 flex-1 items-center gap-2", !list && "px-2 pt-2.5 pb-1.5")}>
                <div className="min-w-0 flex-1 self-start">
                    {editing ? (
                        <Input
                            size="small"
                            value={title}
                            aria-label="画布名称"
                            onChange={(event) => setTitle(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.nativeEvent.isComposing) return;
                                if (event.key === "Enter") save();
                                if (event.key === "Escape") stopEditing();
                            }}
                            autoFocus
                        />
                    ) : (
                        <h3 className="truncate text-[15px] font-semibold">
                            <Link className="text-foreground transition-colors after:absolute after:inset-0 hover:text-primary" to={`/canvas/${project.id}${search}`}>{project.title}</Link>
                        </h3>
                    )}
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                        <span>{project.nodeCount} 节点 · {project.connectionCount} 连线</span>
                        <time dateTime={project.updatedAt} title="最后更新">{new Date(project.updatedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</time>
                    </div>
                </div>
                {editing ? (
                    <div className="flex shrink-0">
                        <button type="button" className="icon-button size-7 text-primary" onClick={save} aria-label="保存名称"><Check className="size-4" /></button>
                        <button type="button" className="icon-button size-7" onClick={stopEditing} aria-label="取消重命名"><X className="size-4" /></button>
                    </div>
                ) : (
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                { key: "rename", label: "重命名", icon: <Pencil className="size-4" />, onClick: () => startEditing(project.id, project.title) },
                                { key: "export", label: "导出画布", icon: <Download className="size-4" />, onClick: () => void exportCanvas([project]) },
                                { type: "divider" },
                                { key: "delete", label: "删除画布", danger: true, icon: <Trash2 className="size-4" />, onClick: () => setDeleteIds([project.id]) },
                            ],
                        }}
                    >
                        <button type="button" className="icon-button relative size-8" aria-label={`${project.title} 的更多操作`}><Ellipsis className="size-5" /></button>
                    </Dropdown>
                )}
            </div>
        </article>
    );
}
