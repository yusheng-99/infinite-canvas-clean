"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Camera, Frame, Images, Video, Plus, RefreshCw, Trash2, Ungroup } from "lucide-react";

import { useSendToStudio, type StudioImage } from "@/hooks/use-send-to-studio";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ContextMenuState } from "../types";
import type { VideoFramePosition } from "../utils/canvas-video-frame";

export function CanvasNodeContextMenu({ menu, image, onClose, onDuplicate, onDelete, onUngroup, onCaptureFrame, onResumeTask }: { menu: ContextMenuState; image?: StudioImage; onClose: () => void; onDuplicate: () => void; onDelete: () => void; onUngroup?: () => void; onCaptureFrame?: (position: VideoFramePosition) => void; onResumeTask?: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const send = useSendToStudio();
    const menuRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: menu.x, top: menu.y });

    useLayoutEffect(() => {
        const el = menuRef.current;
        if (!el) return;
        const pad = 8;
        const maxLeft = Math.max(pad, window.innerWidth - el.offsetWidth - pad);
        const maxTop = Math.max(pad, window.innerHeight - el.offsetHeight - pad);
        setPos({
            left: Math.min(Math.max(menu.x, pad), maxLeft),
            top: Math.min(Math.max(menu.y, pad), maxTop),
        });
    }, [menu.x, menu.y, onUngroup, onCaptureFrame, onResumeTask]);

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".ant-popover")) return;
            onClose();
        };
        window.addEventListener("pointerdown", close);
        return () => window.removeEventListener("pointerdown", close);
    }, [onClose]);

    return (
        <div
            ref={menuRef}
            className="fixed z-[80] min-w-44 overflow-hidden rounded-xl border p-1 shadow-2xl backdrop-blur-md"
            style={{ left: pos.left, top: pos.top, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, "--canvas-hover": theme.toolbar.itemHover } as CSSProperties}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {menu.type === "node" ? <MenuButton icon={<Plus className="size-4" />} label="创建副本" onClick={onDuplicate} /> : null}
            {onUngroup ? <MenuButton icon={<Ungroup className="size-4" />} label="解散组" onClick={onUngroup} /> : null}
            {onResumeTask ? <MenuButton icon={<RefreshCw className="size-4" />} label="获取视频任务状态" onClick={onResumeTask} /> : null}
            {image && <>
                <MenuButton icon={<Images className="size-4" />} label="用作生图参考图" onClick={() => { onClose(); void send(image, "image"); }} />
                <MenuButton icon={<Frame className="size-4" />} label="用作视频首帧" onClick={() => { onClose(); void send(image, "first"); }} />
                <MenuButton icon={<Video className="size-4" />} label="用作视频参考图" onClick={() => { onClose(); void send(image, "video"); }} />
            </>}
            {onCaptureFrame ? ([['first', '首帧'], ['last', '尾帧'], ['current', '当前帧']] as const).map(([position, label]) => <MenuButton key={position} icon={<Camera className="size-4" />} label={`截取${label}`} onClick={() => onCaptureFrame(position)} />) : null}
            <MenuButton icon={<Trash2 className="size-4" />} label="删除" onClick={onDelete} danger />
        </div>
    );
}

function MenuButton({ icon, label, onClick, danger = false }: { icon: ReactNode; label: string; onClick?: () => void; danger?: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button
            type="button"
            className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[var(--canvas-hover)] ${danger ? "text-destructive" : ""}`}
            style={!danger ? { color: theme.node.text } : undefined}
            onClick={onClick}
        >
            {icon}
            <span>{label}</span>
        </button>
    );
}
