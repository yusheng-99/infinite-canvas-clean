"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ImageIcon, List, Music2, Settings2, Video, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type Position } from "../types";

export type CreatableNodeType = CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio;

const nodeOptions = [
    { type: CanvasNodeType.Text, icon: List, title: "文本生成" },
    { type: CanvasNodeType.Image, icon: ImageIcon, title: "图片生成" },
    { type: CanvasNodeType.Video, icon: Video, title: "视频生成" },
    { type: CanvasNodeType.Audio, icon: Music2, title: "音频参考" },
    { type: CanvasNodeType.Config, icon: Settings2, title: "配置节点" },
] as const;

export function CanvasRefreshShell() {
    return (
        <main className="dot-surface grid h-full place-items-center bg-background text-sm text-muted-foreground">
            正在打开画布…
        </main>
    );
}

export function CanvasCreateMenu({ position, containerSize, connected = false, onCreate, onClose }: { position: Position; containerSize: { width: number; height: number }; connected?: boolean; onCreate: (type: CreatableNodeType) => void; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const menuRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: position.x, top: position.y });

    useLayoutEffect(() => {
        if (!connected) menuRef.current?.querySelector<HTMLButtonElement>("[data-node-choice]")?.focus({ preventScroll: true });
    }, [connected]);

    useLayoutEffect(() => {
        const el = menuRef.current;
        const w = el?.offsetWidth || 272;
        const h = el?.offsetHeight || 320;
        const pad = 12;
        const maxLeft = Math.max(pad, containerSize.width - w - pad);
        const maxTop = Math.max(64, containerSize.height - h - 80);
        setPos({
            left: Math.min(Math.max(position.x, pad), maxLeft),
            top: Math.min(Math.max(position.y, 64), maxTop),
        });
    }, [containerSize.height, containerSize.width, position.x, position.y]);

    return (
        <div
            ref={menuRef}
            className="canvas-viewport-floating absolute z-[120] thin-scrollbar max-h-[calc(100%-148px)] w-[252px] overflow-y-auto rounded-2xl border p-2 shadow-[var(--shadow)] backdrop-blur-lg"
            data-connection-create-menu
            data-canvas-no-zoom
            onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
                if (event.key === "Escape") {
                    event.preventDefault();
                    onClose();
                    return;
                }
                if (connected) return;
                const option = nodeOptions[Number(event.key) - 1];
                if (option && !event.repeat) {
                    event.preventDefault();
                    onCreate(option.type);
                } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-node-choice]"));
                    const current = choices.findIndex((button) => button === document.activeElement);
                    const delta = event.key === "ArrowDown" ? 1 : -1;
                    choices[(current + delta + choices.length) % choices.length]?.focus();
                }
            }}
            style={{ left: pos.left, top: pos.top, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="mb-1.5 flex items-center justify-between px-1.5 py-0.5">
                <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                    {connected ? "引用该节点生成" : "在此处创建节点"}
                </span>
                <button
                    type="button"
                    className="grid size-6 place-items-center rounded-md opacity-60 transition hover:opacity-100"
                    style={{ color: theme.node.muted }}
                    onClick={onClose}
                    aria-label="关闭"
                >
                    <X className="size-3.5" />
                </button>
            </div>
            <div className="grid gap-1">
                {nodeOptions.map(({ type, icon: Icon, title }, index) => (
                    <button
                        key={type}
                        type="button"
                        data-node-choice={index}
                        className="flex h-10 w-full items-center gap-3 rounded-lg px-2.5 text-left transition-colors hover:bg-secondary focus-visible:bg-accent"
                        style={{ color: theme.node.text }}
                        onClick={() => onCreate(type)}
                    >
                        <span className="grid size-6 shrink-0 place-items-center text-primary"><Icon className="size-4" /></span>
                        <span className="min-w-0 flex-1 text-sm font-medium leading-5">{title}</span>
                        {!connected && <kbd aria-hidden="true" className="hidden text-xs tabular-nums text-muted-foreground md:block">{index + 1}</kbd>}
                    </button>
                ))}
            </div>
        </div>
    );
}
