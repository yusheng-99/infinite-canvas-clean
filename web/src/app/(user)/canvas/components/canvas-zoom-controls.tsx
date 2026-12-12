import { Compass, FileText, Focus, HelpCircle } from "lucide-react";
import { useState } from "react";
import { Button, Modal, Tooltip } from "antd";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

type CanvasZoomControlsProps = {
    scale: number;
    onScaleChange: (scale: number) => void;
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
    onOpenImageLogs: () => void;
};

export function CanvasZoomControls({ scale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap, onOpenImageLogs }: CanvasZoomControlsProps) {
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: "var(--shadow)" };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };

    return (
        <div data-canvas-no-zoom className="relative shrink-0" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <div className="flex h-11 items-center gap-0.5 rounded-2xl border px-1.5 backdrop-blur-lg sm:h-[50px]" style={dockStyle}>
                <Tooltip title={isMiniMapOpen ? "关闭小地图" : "打开小地图"}>
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 !p-0"
                        style={isMiniMapOpen ? activeStyle : { color: theme.toolbar.item }}
                        icon={<Compass className="size-4" />}
                        onClick={onToggleMiniMap}
                        aria-label={isMiniMapOpen ? "关闭小地图" : "打开小地图"}
                    />
                </Tooltip>
                <Tooltip title="适配全部节点 (F)">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={{ color: theme.toolbar.item }} icon={<Focus className="size-4" />} onClick={onReset} aria-label="适配全部节点" />
                </Tooltip>
                <Tooltip title="放大/缩小画布">
                    <input
                        type="range"
                        min="5"
                        max="500"
                        step="1"
                        value={Math.round(scale * 100)}
                        className="w-14 cursor-pointer sm:w-[76px]"
                        style={{ accentColor: theme.node.activeStroke }}
                        onChange={(event) => onScaleChange(Number(event.target.value) / 100)}
                        aria-label="放大/缩小画布"
                    />
                </Tooltip>
                <Tooltip title="重置为 100%">
                    <button
                        type="button"
                        className="w-11 cursor-pointer rounded-lg px-1 py-1 text-right font-mono text-xs tabular-nums transition-opacity hover:opacity-80"
                        style={{ color: theme.node.muted }}
                        onClick={() => onScaleChange(1)}
                    >
                        {Math.round(scale * 100)}%
                    </button>
                </Tooltip>
                <Tooltip title="快捷键">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={shortcutsOpen ? activeStyle : { color: theme.toolbar.item }} icon={<HelpCircle className="size-4" />} onClick={() => setShortcutsOpen(true)} aria-label="快捷键" />
                </Tooltip>
                <Tooltip title="生图日志">
                    <Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={{ color: theme.toolbar.item }} icon={<FileText className="size-4" />} onClick={onOpenImageLogs} aria-label="生图日志" />
                </Tooltip>
            </div>
            <Modal title="快捷键" open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-1.5 border-t pt-4 text-sm" style={{ borderColor: theme.node.stroke }}>
                    <Shortcut theme={theme} keys={["左键拖空白"]} value="框选多个节点" />
                    <Shortcut theme={theme} keys={["Shift", "拖动 / 点击"]} value="追加选择节点" />
                    <Shortcut theme={theme} keys={["中键拖动"]} value="平移视图" />
                    <Shortcut theme={theme} keys={["Space", "左键拖动"]} value="临时抓手平移" />
                    <Shortcut theme={theme} keys={["V / H"]} value="切换框选 / 抓手模式" />
                    <Shortcut theme={theme} keys={["滚轮"]} value="缩放画布" />
                    <Shortcut theme={theme} keys={["N", "1–5"]} value="创建文本、图片、视频、音频或配置节点" />
                    <Shortcut theme={theme} keys={["F"]} value="适配全部节点" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "F"]} value="查找并定位节点" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "K"]} value="切换画布与工作区" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "A"]} value="全选节点" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "C / V"]} value="复制 / 粘贴节点或剪贴板" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "Z"]} value="撤销" />
                    <Shortcut theme={theme} keys={["Ctrl / Cmd", "Shift", "Z / Y"]} value="重做" />
                    <Shortcut theme={theme} keys={["Delete / Backspace"]} value="删除选中" />
                    <Shortcut theme={theme} keys={["Esc"]} value="取消选择并关闭浮层" />
                    <Shortcut theme={theme} keys={["拖入文件"]} value="上传图片 / 视频 / 音频" />
                </div>
            </Modal>
        </div>
    );
}

function Shortcut({ theme, keys, value }: { theme: CanvasTheme; keys: string[]; value: string }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_148px] items-center gap-6 rounded-lg px-1 py-1">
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
