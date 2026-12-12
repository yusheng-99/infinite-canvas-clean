"use client";

import { useCallback, useEffect, useState, type WheelEvent as ReactWheelEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";

const MIN_SCALE = 0.25;
const MAX_SCALE = 6;

function clamp(scale: number) {
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function ImagePreviewModal({
    open,
    src,
    title,
    onClose,
    onPrev,
    onNext,
    counter,
}: {
    open: boolean;
    src?: string;
    title?: string;
    onClose: () => void;
    onPrev?: () => void;
    onNext?: () => void;
    counter?: string;
}) {
    const [scale, setScale] = useState(1);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const [drag, setDrag] = useState<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);

    useEffect(() => {
        setScale(1);
        setOffset({ x: 0, y: 0 });
        setDrag(null);
    }, [open, src]);

    useEffect(() => {
        if (!open) return;
        const prev = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowLeft") onPrev?.();
            if (e.key === "ArrowRight") onNext?.();
        };
        window.addEventListener("keydown", onKey);
        return () => {
            document.body.style.overflow = prev;
            window.removeEventListener("keydown", onKey);
        };
    }, [onClose, onPrev, onNext, open]);

    const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        setScale((cur) => {
            const next = clamp(cur * (e.deltaY < 0 ? 1.14 : 1 / 1.14));
            setOffset((off) => {
                if (next <= 1) return { x: 0, y: 0 };
                const ox = e.clientX - rect.left - rect.width / 2 - off.x;
                const oy = e.clientY - rect.top - rect.height / 2 - off.y;
                const r = next / cur;
                return { x: off.x - ox * (r - 1), y: off.y - oy * (r - 1) };
            });
            return next;
        });
    }, []);

    const handlePointerDown = useCallback(
        (e: ReactPointerEvent<HTMLDivElement>) => {
            if (e.button !== 0 || scale <= 1) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDrag({ pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, originX: offset.x, originY: offset.y });
        },
        [offset.x, offset.y, scale],
    );

    const handlePointerMove = useCallback(
        (e: ReactPointerEvent<HTMLDivElement>) => {
            if (!drag || drag.pointerId !== e.pointerId) return;
            e.preventDefault();
            setOffset({ x: drag.originX + e.clientX - drag.startX, y: drag.originY + e.clientY - drag.startY });
        },
        [drag],
    );

    const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
        setDrag((cur) => (cur?.pointerId === e.pointerId ? null : cur));
    }, []);

    if (!open || !src) return null;

    const zoom = (next: number) => {
        setScale(clamp(next));
        setOffset({ x: 0, y: 0 });
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[1000] flex touch-none select-none items-center justify-center overflow-hidden"
            data-canvas-no-zoom
            role="dialog"
            aria-modal="true"
            aria-label="图片预览"
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={onClose}
            style={{
                cursor: scale > 1 ? (drag ? "grabbing" : "grab") : "zoom-in",
                background: "#090a10",
            }}
        >
            <img src={src} alt={title || "图片"} draggable={false} className="relative max-h-[92dvh] max-w-[94dvw] object-contain" style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }} />
            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-3 bg-linear-to-b from-black/70 to-transparent px-4 pb-8 pt-4 text-sm text-white sm:px-6">
                <span className="min-w-0 flex-1 truncate">{title}</span>
                {counter && <span className="font-mono text-xs text-white/80">{counter}</span>}
                <button
                    type="button"
                    className="pointer-events-auto grid size-9 place-items-center rounded-full bg-white/10 transition hover:bg-white/20"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={onClose}
                    aria-label="关闭图片预览"
                >
                    <X className="size-5" />
                </button>
            </div>
            {onPrev ? (
                <button
                    type="button"
                    className="absolute left-4 top-1/2 z-10 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur transition hover:bg-black/75"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); onPrev(); }}
                    aria-label="上一张"
                >
                    <ChevronLeft className="size-5" />
                </button>
            ) : null}
            {onNext ? (
                <button
                    type="button"
                    className="absolute right-4 top-1/2 z-10 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur transition hover:bg-black/75"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); onNext(); }}
                    aria-label="下一张"
                >
                    <ChevronRight className="size-5" />
                </button>
            ) : null}
            <div
                className="absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-black/60 p-1 text-sm text-white backdrop-blur-md"
                onPointerDown={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
            >
                <button type="button" aria-label="缩小" className="grid size-9 place-items-center rounded-full hover:bg-white/15" onClick={() => zoom(scale / 1.25)}><Minus className="size-4" /></button>
                <button type="button" title="重置缩放" className="w-16 font-mono text-xs" onClick={() => zoom(1)}>{Math.round(scale * 100)}%</button>
                <button type="button" aria-label="放大" className="grid size-9 place-items-center rounded-full hover:bg-white/15" onClick={() => zoom(scale * 1.25)}><Plus className="size-4" /></button>
            </div>
        </div>,
        document.body,
    );
}
