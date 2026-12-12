"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ViewportTransform } from "../types";

type InfiniteCanvasProps = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    backgroundMode?: CanvasBackgroundMode;
    interactionMode?: "select" | "pan";
    onViewportChange: (viewport: ViewportTransform) => void;
    onViewportInteraction?: () => void;
    onCanvasMouseDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
    onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
};

export function InfiniteCanvas({ containerRef, viewport, backgroundMode = "lines", interactionMode = "select", onViewportChange, onViewportInteraction, onCanvasMouseDown, onCanvasDoubleClick, onContextMenu, onDrop, children }: InfiniteCanvasProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const contentRef = useRef<HTMLDivElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const [isSpacePressed, setIsSpacePressed] = useState(false);
    const spacePressedRef = useRef(false);
    const isPanMode = interactionMode === "pan" || isSpacePressed;
    const panState = useRef({
        isPanning: false,
        startX: 0,
        startY: 0,
        initialX: 0,
        initialY: 0,
        hasMoved: false,
    });
    const viewportRef = useRef(viewport);
    const scaleRef = useRef(viewport.k);
    const frameRef = useRef<number | null>(null);
    const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const nextViewportRef = useRef<ViewportTransform | null>(null);

    useEffect(() => {
        viewportRef.current = viewport;
        scaleRef.current = viewport.k;
        applyViewport(contentRef.current, gridRef.current, viewport, backgroundMode, theme);
    }, [backgroundMode, theme, viewport]);

    useEffect(
        () => () => {
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
            if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
        },
        [],
    );

    useEffect(() => {
        const isEditableTarget = (target: EventTarget | null) => {
            const el = target instanceof Element ? target : null;
            return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || Boolean(el?.closest("[contenteditable='true'],[data-canvas-no-zoom]"));
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space" || event.repeat || isEditableTarget(event.target)) return;
            event.preventDefault();
            if (!spacePressedRef.current) {
                spacePressedRef.current = true;
                setIsSpacePressed(true);
            }
        };
        const clearSpace = () => {
            if (!spacePressedRef.current) return;
            spacePressedRef.current = false;
            setIsSpacePressed(false);
        };
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code === "Space") clearSpace();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", clearSpace);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", clearSpace);
        };
    }, []);

    const commitViewport = useCallback(() => {
        if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
        onViewportChange(viewportRef.current);
    }, [onViewportChange]);

    const scheduleViewportChange = useCallback((next: ViewportTransform) => {
        viewportRef.current = next;
        nextViewportRef.current = next;
        scaleRef.current = next.k;
        onViewportInteraction?.();
        if (frameRef.current) return;
        frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null;
            const pending = nextViewportRef.current;
            nextViewportRef.current = null;
            if (pending) applyViewport(contentRef.current, gridRef.current, pending, backgroundMode, theme);
        });
        if (commitTimerRef.current) clearTimeout(commitTimerRef.current);
        commitTimerRef.current = setTimeout(commitViewport, 120);
    }, [backgroundMode, commitViewport, onViewportInteraction, theme]);

    const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;

        const currentViewport = nextViewportRef.current || viewportRef.current;
        const delta = -event.deltaY;
        const factor = Math.pow(1.1, delta / 100);
        const newScale = Math.min(Math.max(currentViewport.k * factor, 0.05), 5);
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;

        const mouseX = event.clientX - rect.left;
        const mouseY = event.clientY - rect.top;
        const worldX = (mouseX - currentViewport.x) / currentViewport.k;
        const worldY = (mouseY - currentViewport.y) / currentViewport.k;

        scheduleViewportChange({
            x: mouseX - worldX * newScale,
            y: mouseY - worldY * newScale,
            k: newScale,
        });
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (panState.current.isPanning) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom]")) return;
        if (target?.closest("[data-connection-create-menu]")) return;
        const isBackgroundClick = !target?.closest("[data-node-id],[data-connection-id]");

        if (event.button === 0 && (interactionMode === "pan" || spacePressedRef.current)) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            const currentViewport = viewportRef.current;
            panState.current = {
                isPanning: true,
                startX: event.clientX,
                startY: event.clientY,
                initialX: currentViewport.x,
                initialY: currentViewport.y,
                hasMoved: false,
            };
            document.body.style.cursor = "grabbing";
            return;
        }

        if (event.button === 0 && isBackgroundClick) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onCanvasMouseDown?.(event);
            return;
        }

        if (event.button === 1) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            const currentViewport = viewportRef.current;
            panState.current = {
                isPanning: true,
                startX: event.clientX,
                startY: event.clientY,
                initialX: currentViewport.x,
                initialY: currentViewport.y,
                hasMoved: false,
            };
            document.body.style.cursor = "grabbing";
            return;
        }

    };

    const handlePointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || (interactionMode !== "pan" && !spacePressedRef.current)) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-connection-create-menu]")) return;
        handlePointerDown(event);
    };

    const handleMouseDownCapture = (event: React.MouseEvent<HTMLDivElement>) => {
        if (event.button !== 0 || (interactionMode !== "pan" && !spacePressedRef.current)) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-connection-create-menu]")) return;
        event.preventDefault();
        event.stopPropagation();
    };

    const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        if (interactionMode === "pan" || spacePressedRef.current) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-node-id],[data-connection-id],[data-connection-create-menu]")) return;
        onCanvasDoubleClick?.(event);
    };

    useEffect(() => {
        const handlePointerMove = (event: PointerEvent) => {
            if (!panState.current.isPanning) return;

            const dx = event.clientX - panState.current.startX;
            const dy = event.clientY - panState.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                panState.current.hasMoved = true;
            }

            scheduleViewportChange({
                x: panState.current.initialX + dx,
                y: panState.current.initialY + dy,
                k: scaleRef.current,
            });
        };

        const handlePointerUp = () => {
            if (!panState.current.isPanning) return;

            if (panState.current.hasMoved) commitViewport();
            panState.current.isPanning = false;
            document.body.style.cursor = "";
        };

        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
        };
    }, [commitViewport, scheduleViewportChange]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        const preventWheelScroll = (event: WheelEvent) => event.preventDefault();
        container.addEventListener("wheel", preventWheelScroll, { passive: false });
        return () => container.removeEventListener("wheel", preventWheelScroll);
    }, [containerRef]);

    return (
        <div
            ref={containerRef}
            className={`relative h-full w-full select-none overflow-hidden ${isPanMode ? "cursor-grab" : "cursor-default"}`}
            style={{ background: theme.canvas.background }}
            onPointerDownCapture={handlePointerDownCapture}
            onMouseDownCapture={handleMouseDownCapture}
            onPointerDown={handlePointerDown}
            onDoubleClick={handleDoubleClick}
            onWheel={handleWheel}
            onContextMenu={onContextMenu}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
        >
            {backgroundMode === "blank" ? null : <div ref={gridRef} className="pointer-events-none absolute inset-0 opacity-40" />}
            <div
                ref={contentRef}
                className="absolute origin-top-left"
                style={{
                    transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
                }}
            >
                {children}
            </div>
        </div>
    );
}

function applyViewport(content: HTMLDivElement | null, grid: HTMLDivElement | null, viewport: ViewportTransform, mode: CanvasBackgroundMode, theme: (typeof canvasThemes)[keyof typeof canvasThemes]) {
    if (content) content.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`;
    if (!grid || mode === "blank") return;
    const gridSize = 48 * viewport.k;
    const x = viewport.x % gridSize;
    const y = viewport.y % gridSize;
    const dotSize = viewport.k < 0.12 ? 0.8 : 1.15;
    const backgroundImage =
        mode === "dots" ? `radial-gradient(circle, ${theme.canvas.dot} ${dotSize}px, transparent ${dotSize + 0.2}px)` : `linear-gradient(${theme.canvas.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.canvas.line} 1px, transparent 1px)`;

    grid.style.backgroundImage = backgroundImage;
    grid.style.backgroundSize = `${gridSize}px ${gridSize}px`;
    grid.style.backgroundPosition = `${x}px ${y}px`;
}
