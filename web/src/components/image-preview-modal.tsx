"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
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
    const dialog = useRef<HTMLDivElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const visible = Boolean(open && src);
    const [{ scale, x, y }, setView] = useState({ scale: 1, x: 0, y: 0 });
    const [drag, setDrag] = useState<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);

    useEffect(() => {
        setView({ scale: 1, x: 0, y: 0 });
        setDrag(null);
    }, [open, src]);

    useEffect(() => {
        const container = dialog.current;
        if (!visible || !container) return;
        const trigger = document.activeElement;
        const prev = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        closeButton.current?.focus({ preventScroll: true });

        const handleWheel = (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();
            const rect = container.getBoundingClientRect();
            const px = event.clientX - rect.left - rect.width / 2;
            const py = event.clientY - rect.top - rect.height / 2;
            setView((view) => {
                const next = clamp(view.scale * (event.deltaY < 0 ? 1.14 : 1 / 1.14));
                if (next <= 1) return { scale: next, x: 0, y: 0 };
                const ratio = next / view.scale;
                return { scale: next, x: px + (view.x - px) * ratio, y: py + (view.y - py) * ratio };
            });
        };
        container.addEventListener("wheel", handleWheel, { passive: false });
        return () => {
            container.removeEventListener("wheel", handleWheel);
            document.body.style.overflow = prev;
            if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
        };
    }, [visible]);

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Tab") {
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (document.activeElement === event.currentTarget || document.activeElement === (event.shiftKey ? first : last)) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
            }
        } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            if (event.key === "ArrowLeft") onPrev?.();
            else onNext?.();
        }
    };

    const handlePointerDown = useCallback(
        (e: ReactPointerEvent<HTMLDivElement>) => {
            if (e.button !== 0) return;
            e.currentTarget.focus({ preventScroll: true });
            if (scale <= 1) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDrag({ pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, originX: x, originY: y });
        },
        [scale, x, y],
    );

    const handlePointerMove = useCallback(
        (e: ReactPointerEvent<HTMLDivElement>) => {
            if (!drag || drag.pointerId !== e.pointerId) return;
            e.preventDefault();
            setView({ scale, x: drag.originX + e.clientX - drag.startX, y: drag.originY + e.clientY - drag.startY });
        },
        [drag, scale],
    );

    const handlePointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
        setDrag((cur) => (cur?.pointerId === e.pointerId ? null : cur));
    }, []);

    if (!open || !src) return null;

    const zoom = (next: number) => {
        setView({ scale: clamp(next), x: 0, y: 0 });
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[1000] flex touch-none select-none items-center justify-center overflow-hidden"
            data-canvas-no-zoom
            role="dialog"
            aria-modal="true"
            aria-label="图片预览"
            ref={dialog}
            tabIndex={-1}
            onKeyDown={handleKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={(event) => {
                if (!(event.target as Element).closest("button")) onClose();
            }}
            style={{
                cursor: scale > 1 ? (drag ? "grabbing" : "grab") : "default",
                background: "#090a10",
            }}
        >
            <img src={src} alt={title || "图片"} draggable={false} className="relative max-h-[92dvh] max-w-[94dvw] object-contain" style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }} />
            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-3 bg-linear-to-b from-black/70 to-transparent px-4 pb-8 pt-4 text-sm text-white sm:px-6">
                <span className="min-w-0 flex-1 truncate">{title}</span>
                {counter && <span className="font-mono text-xs text-white/80">{counter}</span>}
                <button
                    type="button"
                    className="pointer-events-auto grid size-9 place-items-center rounded-full bg-white/10 transition hover:bg-white/20"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={onClose}
                    ref={closeButton}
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
