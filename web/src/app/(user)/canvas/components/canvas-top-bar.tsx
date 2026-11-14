"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Dropdown, Modal } from "antd";
import { BookOpen, Download, Eraser, Home, Images, Menu, Plus, Redo2, Trash2, Undo2, Upload } from "lucide-react";

import { UserStatusActions } from "@/components/layout/user-status-actions";
import { PromptSelectDialog } from "@/components/prompts/prompt-select-dialog";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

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
    canUndo: boolean;
    canRedo: boolean;
    onHome: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onClear: () => void;
    onDeleteProject: () => void;
    onImportImage: () => void;
    onExportProject: () => void;
    onUndo: () => void;
    onRedo: () => void;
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
    canUndo,
    canRedo,
    onHome,
    onProjects,
    onCreateProject,
    onClear,
    onDeleteProject,
    onImportImage,
    onExportProject,
    onUndo,
    onRedo,
    onPromptSelect,
}: CanvasTopBarProps) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const titleRef = useRef<HTMLDivElement>(null);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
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
                className="pointer-events-none absolute left-0 right-0 top-0 z-50 flex h-14 items-center justify-between px-3 sm:px-5"
                style={{ "--canvas-hover": theme.toolbar.itemHover } as CSSProperties}
            >
                <div className="pointer-events-auto flex min-w-0 items-center gap-2">
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                { key: "home", icon: <Home className="size-4" />, label: "主页", onClick: onHome },
                                { key: "projects", icon: <Images className="size-4" />, label: "我的画布", onClick: onProjects },
                                { type: "divider" },
                                { key: "new", icon: <Plus className="size-4" />, label: "新建画布", onClick: onCreateProject },
                                { key: "import", icon: <Upload className="size-4" />, label: "导入素材", onClick: onImportImage },
                                { key: "export", icon: <Download className="size-4" />, label: "导出当前画布", onClick: onExportProject },
                                { type: "divider" },
                                { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text="撤销" shortcut="⌘ Z" />, onClick: onUndo },
                                { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text="重做" shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                                { type: "divider" },
                                { key: "clear", disabled: nodeCount === 0 && connectionCount === 0, icon: <Eraser className="size-4" />, label: "清空画布", onClick: onClear },
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: "删除当前画布", onClick: onDeleteProject },
                            ],
                        }}
                    >
                        <button
                            type="button"
                            className="grid size-9 place-items-center rounded-lg transition-colors hover:bg-[var(--canvas-hover)]"
                            style={{ color: theme.node.text }}
                            aria-label="打开画布菜单"
                        >
                            <Menu className="size-4" />
                        </button>
                    </Dropdown>

                    <div ref={titleRef} className="flex min-w-0 flex-col items-start">
                        {isTitleEditing ? (
                            <input
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="max-w-[260px] bg-transparent p-0 text-left text-sm font-semibold tracking-tight outline-none"
                                style={{ color: theme.node.text }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="max-w-[260px] truncate border-b border-dashed border-transparent text-left text-sm font-semibold tracking-tight transition hover:border-current"
                                style={{ color: theme.node.text }}
                                onDoubleClick={onStartTitleEditing}
                                title="双击修改画布名称"
                            >
                                {title}
                            </button>
                        )}
                        <span className="text-[11px] tabular-nums" style={{ color: theme.node.muted }}>
                            {nodeCount} 节点 · {connectionCount} 连线
                        </span>
                    </div>
                </div>

                <div className="pointer-events-auto flex items-center gap-1">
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
                    <UserStatusActions variant="canvas" onOpenShortcuts={() => setShortcutsOpen(true)} />
                </div>
            </div>

            <PromptSelectDialog open={promptLibraryOpen} onOpenChange={setPromptLibraryOpen} onSelect={onPromptSelect} />

            <Modal title="快捷键" open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-1.5 border-t pt-4 text-sm" style={{ borderColor: theme.node.stroke }}>
                    <Shortcut theme={theme} keys={["拖动画布"]} value="平移视图" />
                    <Shortcut theme={theme} keys={["滚轮"]} value="缩放画布" />
                    <Shortcut theme={theme} keys={["缩放滑杆"]} value="精确调整缩放" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "拖动"]} value="框选多个节点" />
                    <Shortcut theme={theme} keys={["Shift / Ctrl / Cmd", "点击"]} value="追加选择节点" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "A"]} value="全选节点" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "C / V"]} value="复制 / 粘贴节点，或粘贴剪切板文本/图片" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "Z"]} value="撤销" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "Shift", "Z"]} value="重做" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "Y"]} value="重做" />
                    <Shortcut theme={theme} keys={["Delete / Backspace"]} value="删除选中" />
                    <Shortcut theme={theme} keys={["Esc"]} value="取消选择并关闭浮层" />
                    <Shortcut theme={theme} keys={["拖入图片/视频/音频"]} value="上传到画布" />
                </div>
            </Modal>
        </>
    );
}

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="font-mono text-xs opacity-50">{shortcut}</span>
        </span>
    );
}

function Shortcut({ theme, keys, value }: { theme: CanvasTheme; keys: string[]; value: string }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_132px] items-center gap-6 rounded-lg px-1 py-1.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {keys.map((key, index) => (
                    <span key={`${key}-${index}`} className="flex items-center gap-1.5">
                        {index ? <span className="text-xs opacity-40">+</span> : null}
                        <kbd
                            className="min-w-8 rounded-md border px-2 py-1 text-center font-mono text-xs font-medium leading-none"
                            style={{ borderColor: theme.node.stroke, background: theme.node.fill, color: theme.node.text }}
                        >
                            {key}
                        </kbd>
                    </span>
                ))}
            </span>
            <span className="text-right text-xs" style={{ color: theme.node.muted }}>
                {value}
            </span>
        </div>
    );
}
