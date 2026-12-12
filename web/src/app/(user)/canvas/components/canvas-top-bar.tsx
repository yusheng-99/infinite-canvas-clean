"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Dropdown } from "antd";
import { BookOpen, Download, Eraser, FolderOpen, Home, Images, Menu, PanelLeftClose, PanelLeftOpen, Plus, Search, Trash2, Upload } from "lucide-react";

import { UserStatusActions } from "@/components/layout/user-status-actions";
import { PromptSelectDialog } from "@/components/prompts/prompt-select-dialog";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasUiStore } from "../stores/use-canvas-ui-store";

type CanvasTopBarProps = {
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    nodeCount: number;
    connectionCount: number;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    onFindNode: () => void;
    onHome: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onClear: () => void;
    onDeleteProject: () => void;
    onOpenAssets: () => void;
    onImportImage: () => void;
    onExportProject: () => void;
    onPromptSelect: (prompt: string) => void;
};

export function CanvasTopBar({
    title,
    titleDraft,
    isTitleEditing,
    nodeCount,
    connectionCount,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    onFindNode,
    onHome,
    onProjects,
    onCreateProject,
    onClear,
    onDeleteProject,
    onOpenAssets,
    onImportImage,
    onExportProject,
    onPromptSelect,
}: CanvasTopBarProps) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const desktopSidebarHidden = useCanvasUiStore((state) => state.desktopSidebarHidden);
    const toggleDesktopSidebar = useCanvasUiStore((state) => state.toggleDesktopSidebar);
    const setMobileNavOpen = useCanvasUiStore((state) => state.setMobileNavOpen);
    const sidebarLabel = desktopSidebarHidden ? "展开左侧栏" : "隐藏左侧栏";
    const titleRef = useRef<HTMLDivElement>(null);
    const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) onFinishTitleEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    return (
        <>
            <div
                data-canvas-no-zoom
                className="pointer-events-none absolute left-0 right-0 top-0 z-50 flex h-16 items-center justify-between gap-2 px-2 sm:px-4"
                style={{ "--canvas-hover": theme.toolbar.itemHover } as CSSProperties}
            >
                <div className="pointer-events-auto flex min-w-0 items-center gap-1 sm:gap-2">
                    <button
                        type="button"
                        aria-label="打开导航"
                        onClick={() => setMobileNavOpen(true)}
                        className="grid size-9 shrink-0 place-items-center rounded-lg hover:bg-[var(--canvas-hover)] md:hidden"
                        style={{ color: theme.node.text }}
                    >
                        <PanelLeftOpen className="size-4" />
                    </button>
                    <button
                        type="button"
                        className="hidden size-9 shrink-0 place-items-center rounded-lg transition-colors hover:bg-[var(--canvas-hover)] md:grid"
                        style={{ color: theme.node.text }}
                        aria-label={sidebarLabel}
                        aria-controls="app-desktop-sidebar"
                        aria-expanded={!desktopSidebarHidden}
                        title={sidebarLabel}
                        onClick={toggleDesktopSidebar}
                    >
                        {desktopSidebarHidden ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
                    </button>
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                { key: "home", icon: <Home className="size-4" />, label: "主页", onClick: onHome },
                                { key: "projects", icon: <Images className="size-4" />, label: "画布列表", onClick: onProjects },
                                { type: "divider" },
                                { key: "new", icon: <Plus className="size-4" />, label: "新建画布", onClick: onCreateProject },
                                { key: "assets", icon: <FolderOpen className="size-4" />, label: "我的素材", onClick: onOpenAssets },
                                { key: "import", icon: <Upload className="size-4" />, label: "导入素材", onClick: onImportImage },
                                { key: "export", icon: <Download className="size-4" />, label: "导出当前画布", onClick: onExportProject },
                                { type: "divider" },
                                { key: "clear", disabled: nodeCount === 0 && connectionCount === 0, icon: <Eraser className="size-4" />, label: "清空画布", onClick: onClear },
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: "删除当前画布", onClick: onDeleteProject },
                            ],
                        }}
                    >
                        <button
                            type="button"
                            className="grid size-9 shrink-0 place-items-center rounded-lg transition-colors hover:bg-[var(--canvas-hover)]"
                            style={{ color: theme.node.text }}
                            aria-label="打开画布菜单"
                        >
                            <Menu className="size-4" />
                        </button>
                    </Dropdown>

                    <div ref={titleRef} className="flex min-w-0 flex-col items-start gap-0.5 lg:flex-row lg:items-center lg:gap-3">
                        {isTitleEditing ? (
                            <input
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (event.nativeEvent.isComposing) return;
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="w-full max-w-[260px] bg-transparent p-0 text-left text-sm font-semibold tracking-tight outline-none"
                                style={{ color: theme.node.text }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="max-w-full truncate border-b lg:max-w-[260px] border-dashed border-transparent text-left text-sm font-semibold tracking-tight transition hover:border-current"
                                style={{ color: theme.node.text }}
                                onClick={onStartTitleEditing}
                                title="点击修改画布名称"
                            >
                                {title}
                            </button>
                        )}
                        <span className="max-w-full truncate text-[11px] tabular-nums lg:text-xs" style={{ color: theme.node.muted }}>
                            {nodeCount} 节点 · {connectionCount} 连线
                        </span>
                    </div>
                </div>

                <div className="pointer-events-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
                    <button
                        type="button"
                        className="grid size-9 place-items-center rounded-lg transition-colors hover:bg-[var(--canvas-hover)]"
                        style={{ color: theme.node.text }}
                        aria-label="查找画布节点"
                        title="查找画布节点（Ctrl / ⌘ F）"
                        onClick={onFindNode}
                    >
                        <Search className="size-4" />
                    </button>
                    <button
                        type="button"
                        className="hidden h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm transition-colors hover:bg-[var(--canvas-hover)] sm:flex"
                        style={{ color: theme.node.text }}
                        onClick={onOpenAssets}
                    >
                        <FolderOpen className="size-4" />我的素材
                    </button>
                    <button
                        type="button"
                        className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm transition-colors hover:bg-[var(--canvas-hover)]"
                        style={{ color: theme.node.text }}
                        onClick={() => setPromptLibraryOpen(true)}
                        aria-label="提示词广场"
                    >
                        <BookOpen className="size-4" />
                        <span className="hidden sm:inline">提示词广场</span>
                    </button>
                    <UserStatusActions />
                </div>
            </div>

            <PromptSelectDialog open={promptLibraryOpen} onOpenChange={setPromptLibraryOpen} onSelect={onPromptSelect} />
        </>
    );
}
