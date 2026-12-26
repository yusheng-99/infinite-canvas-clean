import type { ReactNode } from "react";
import { Button, Dropdown, Popover, Segmented, Switch, Tooltip } from "antd";
import { Columns2, CircleDot, Ellipsis, FolderOpen, FolderPlus, Grid2x2, Group, Hand, Image as ImageIcon, MousePointer2, Music2, Palette, Plus, Redo2, Sparkles, Square, Trash2, Type, Undo2, Upload, Video } from "lucide-react";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasLayoutAction } from "../utils/canvas-layout";

export function CanvasToolbar({
    selectedCount,
    nodeCount,
    interactionMode,
    canUndo,
    canRedo,
    backgroundMode,
    showImageInfo,
    onInteractionModeChange,
    onAddImage,
    onAddVideo,
    onAddAudio,
    onAddText,
    onAddConfig,
    onAddGroup,
    onGroupSelection,
    onCompare,
    onUndo,
    onRedo,
    onUpload,
    onSaveNodeGroup,
    onAutoLayout,
    onAlign,
    onDelete,
    onDeselect,
    onBackgroundModeChange,
    onShowImageInfoChange,
    onOpenMyAssets,
}: {
    selectedCount: number;
    nodeCount: number;
    interactionMode: "select" | "pan";
    canUndo: boolean;
    canRedo: boolean;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    onInteractionModeChange: (mode: "select" | "pan") => void;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddText: () => void;
    onAddConfig: () => void;
    onAddGroup: () => void;
    onGroupSelection: () => void;
    onCompare?: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onSaveNodeGroup: () => void;
    onAutoLayout: (scope: "selected" | "all") => void;
    onAlign: (action: CanvasLayoutAction) => void;
    onDelete: () => void;
    onDeselect: () => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
    onShowImageInfoChange: (show: boolean) => void;
    onOpenMyAssets: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const createTools = [
        { key: "text", label: "文本", icon: <Type className="size-4" />, onClick: onAddText },
        { key: "image", label: "图片", icon: <ImageIcon className="size-4" />, onClick: onAddImage },
        { key: "video", label: "视频", icon: <Video className="size-4" />, onClick: onAddVideo },
        { key: "audio", label: "音频", icon: <Music2 className="size-4" />, onClick: onAddAudio },
        { key: "config", label: "生成配置", icon: <Sparkles className="size-4" />, onClick: onAddConfig },
        { key: "group", label: "组", icon: <Group className="size-4" />, onClick: onAddGroup },
    ];

    const appearanceContent = (
        <div className="flex flex-col gap-3 p-1 min-w-[200px]">
            <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">背景纹理</span>
                <Segmented
                    size="small"
                    value={backgroundMode}
                    options={[
                        { label: "点阵", value: "dots", icon: <CircleDot className="size-3.5 inline mr-1" /> },
                        { label: "网格", value: "lines", icon: <Grid2x2 className="size-3.5 inline mr-1" /> },
                        { label: "纯色", value: "blank", icon: <Square className="size-3.5 inline mr-1" /> },
                    ]}
                    onChange={(val) => onBackgroundModeChange(val as CanvasBackgroundMode)}
                />
            </div>
            <div className="flex items-center justify-between border-t border-border/40 pt-2 text-xs">
                <span>显示节点尺寸与元数据</span>
                <Switch size="small" checked={showImageInfo} onChange={onShowImageInfoChange} />
            </div>
        </div>
    );

    const layoutContent = (
        <div className="flex flex-col gap-2 p-1 min-w-[180px]">
            <span className="text-xs text-muted-foreground">自动整理</span>
            <div className="flex gap-2">
                <Button size="small" className="flex-1 text-xs" disabled={!nodeCount} onClick={() => onAutoLayout("all")}>
                    全部节点
                </Button>
                {selectedCount > 1 ? (
                    <Button size="small" className="flex-1 text-xs" onClick={() => onAutoLayout("selected")}>
                        选中节点
                    </Button>
                ) : null}
            </div>
            {selectedCount > 1 ? (
                <div className="flex flex-col gap-1.5 border-t border-border/40 pt-2">
                    <span className="text-xs text-muted-foreground">对齐选中节点</span>
                    <div className="grid grid-cols-3 gap-1">
                        <Button size="small" onClick={() => onAlign("left")}>左对齐</Button>
                        <Button size="small" onClick={() => onAlign("center-x")}>水平居中</Button>
                        <Button size="small" onClick={() => onAlign("right")}>右对齐</Button>
                        <Button size="small" onClick={() => onAlign("top")}>顶对齐</Button>
                        <Button size="small" onClick={() => onAlign("center-y")}>垂直居中</Button>
                        <Button size="small" onClick={() => onAlign("bottom")}>底对齐</Button>
                    </div>
                </div>
            ) : null}
        </div>
    );

    return (
        <div className="@container flex w-full min-w-0 justify-center">
            <div
                data-canvas-no-zoom
                className="thin-scrollbar pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-2xl border p-1.5 shadow-[var(--shadow)] backdrop-blur-lg [&>*]:shrink-0"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}
            >
                <Tool label="框选 / 选择 (V)" active={interactionMode === "select"} onClick={() => interactionMode === "select" ? onDeselect() : onInteractionModeChange("select")}>
                    <MousePointer2 className="size-4" />
                </Tool>
                <Tool label="抓手平移 (H / 空格)" active={interactionMode === "pan"} onClick={() => onInteractionModeChange(interactionMode === "pan" ? "select" : "pan")}>
                    <Hand className="size-4" />
                </Tool>
                <Tool label="撤销" disabled={!canUndo} onClick={onUndo}><Undo2 className="size-4" /></Tool>
                <Tool label="重做" disabled={!canRedo} onClick={onRedo}><Redo2 className="size-4" /></Tool>
                <span className="mx-1 h-5 w-px bg-border" />
                <div className="hidden items-center gap-0.5 @min-[720px]:flex">
                    {createTools.map((tool) => (
                        <Tool key={tool.key} label={`添加${tool.label}`} onClick={tool.onClick}>{tool.icon}</Tool>
                    ))}
                </div>
                <Dropdown trigger={["click"]} placement="top" menu={{ items: createTools }}>
                    <button type="button" aria-label="添加节点" className="icon-button bg-primary text-primary-foreground hover:bg-primary/85 hover:text-primary-foreground @min-[720px]:hidden">
                        <Plus className="size-5" />
                    </button>
                </Dropdown>
                {onCompare && <Tool label="对比选中图片" onClick={onCompare}><Columns2 className="size-4" /></Tool>}
                <Tool label="上传本地素材" onClick={onUpload}><Upload className="size-4" /></Tool>
                <div className="hidden items-center gap-0.5 @min-[510px]:flex">
                    <Tool label="我的素材" onClick={onOpenMyAssets}><FolderOpen className="size-4" /></Tool>
                    <span className="mx-1 h-5 w-px bg-border" />
                    <Popover content={layoutContent} trigger="click" placement="top">
                        <button type="button" className="icon-button text-current" title="整理布局" aria-label="整理布局"><Grid2x2 className="size-4" /></button>
                    </Popover>
                    <Popover content={appearanceContent} trigger="click" placement="top">
                        <button type="button" className="icon-button text-current" title="画布外观" aria-label="画布外观"><Palette className="size-4" /></button>
                    </Popover>
                    {selectedCount > 1 && <Tool label="选中节点打组" onClick={onGroupSelection}><Group className="size-4" /></Tool>}
                    <Tool label="存为节点组" disabled={!selectedCount} onClick={onSaveNodeGroup}><FolderPlus className="size-4" /></Tool>
                    <Tool label={selectedCount ? `删除 ${selectedCount} 个节点` : "删除选中"} disabled={!selectedCount} onClick={onDelete}>
                        <Trash2 className={selectedCount ? "size-4 text-destructive" : "size-4"} />
                    </Tool>
                </div>
                <Popover
                    trigger="click"
                    placement="topRight"
                    content={
                        <div data-canvas-no-zoom className="thin-scrollbar grid max-h-[60dvh] w-[min(264px,80vw)] gap-3 overflow-y-auto">
                            <Button icon={<FolderOpen className="size-4" />} onClick={onOpenMyAssets}>我的素材</Button>
                            {layoutContent}
                            {appearanceContent}
                            {selectedCount > 0 && (
                                <div className="grid gap-2 border-t border-border pt-3">
                                    {selectedCount > 1 && <Button onClick={onGroupSelection}>选中节点打组</Button>}
                                    <Button onClick={onSaveNodeGroup}>存为节点组</Button>
                                    <Button danger onClick={onDelete}>删除 {selectedCount} 个节点</Button>
                                </div>
                            )}
                        </div>
                    }
                >
                    <button type="button" className="icon-button text-current @min-[510px]:hidden" aria-label="更多画布工具">
                        <Ellipsis className="size-5" />
                    </button>
                </Popover>
            </div>
        </div>
    );
}

function Tool({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <Tooltip title={label} mouseEnterDelay={0.35}>
            <button
                type="button"
                className="grid size-9 place-items-center rounded-lg transition-colors enabled:hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-30 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                aria-label={label}
                aria-pressed={active}
                disabled={disabled}
                onClick={onClick}
            >
                {children}
            </button>
        </Tooltip>
    );
}
