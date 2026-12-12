"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronRight, Group, Image as ImageIcon, Music2, Pause, RefreshCw, Star, Video } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { IMAGE_THUMBNAIL_MAX_EDGE } from "@/lib/image-thumbnail";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasNodeType, type CanvasNodeData, type Position } from "../types";
import { useCanvasStore } from "../stores/use-canvas-store";
import { ImageThumbnail } from "@/components/image-thumbnail";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";
import type { NodeGenerationInput } from "./canvas-node-generation";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

type CanvasNodeProps = {
    data: CanvasNodeData;
    scale: number;
    scaleRef?: React.RefObject<number>;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    editRequestNonce?: number;
    showImageInfo: boolean;
    isRunning?: boolean;
    configInputs?: NodeGenerationInput[];
    mentionReferences?: CanvasResourceReference[];
    renderNodeContent?: (node: CanvasNodeData, isRunning: boolean, configInputs: NodeGenerationInput[]) => ReactNode;
    batchCount?: number;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    batchClosing?: boolean;
    batchOpening?: boolean;
    batchRecovering?: boolean;
    batchMotion?: { x: number; y: number; index: number };
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target") => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position, resizing?: boolean) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onStopGeneration?: (node: CanvasNodeData) => void;
    onSelectReference?: (nodeId: string) => void;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onViewImage?: (nodeId: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
    node: CanvasNodeData;
    scale: number;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isSelected: boolean;
    isEditingContent: boolean;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    isRunning: boolean;
    configInputs: NodeGenerationInput[];
    renderNodeContent?: (node: CanvasNodeData, isRunning: boolean, configInputs: NodeGenerationInput[]) => ReactNode;
    onContentChange: (nodeId: string, content: string) => void;
    groupChildCount: number;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onStopGeneration?: (node: CanvasNodeData) => void;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onViewImage?: (nodeId: string) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: () => void;
};

const EMPTY_CONFIG_INPUTS: NodeGenerationInput[] = [];

export const CanvasNode = React.memo(function CanvasNode({
    data,
    onSelectReference,
    scale,
    scaleRef,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isConnecting,
    editRequestNonce = 0,
    showImageInfo,
    isRunning = false,
    configInputs = EMPTY_CONFIG_INPUTS,
    mentionReferences = [],
    renderNodeContent,
    batchCount = 0,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    batchClosing = false,
    batchOpening = false,
    batchRecovering = false,
    batchMotion,
    onMouseDown,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResize,
    onContentChange,
    onToggleBatch,
    onSetBatchPrimary,
    onRetry,
    onStopGeneration,
    onGenerateImage,
    onViewImage,
    onContextMenu,
}: CanvasNodeProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [hovered, setHovered] = useState(false);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const hasImageContent = data.type === CanvasNodeType.Image && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content);
    const isGroup = data.type === CanvasNodeType.Group;
    const isBatchRoot = data.type === CanvasNodeType.Image && Boolean(data.metadata?.isBatchRoot) && batchCount > 0;
    const isBatchChild = data.type === CanvasNodeType.Image && Boolean(data.metadata?.batchRootId);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    const selectionColor = theme.node.activeStroke;
    const imageBorderColor = isActive ? selectionColor : isRelated && !isBatchChild ? theme.node.muted : "transparent";
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const resizeRafRef = useRef<number | null>(null);
    const pendingResizeRef = useRef<{ width: number; height: number; position: Position } | null>(null);
    const resizeRef = useRef({
        isResizing: false,
        hasMoved: false,
        latest: null as { width: number; height: number; position: Position } | null,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!editRequestNonce || data.type !== CanvasNodeType.Text) return;
        setIsEditingContent(true);
    }, [data.type, editRequestNonce]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const currentScale = scaleRef?.current ?? scale;
            const dx = (event.clientX - resizeRef.current.startX) / currentScale;
            const dy = (event.clientY - resizeRef.current.startY) / currentScale;
            const minWidth = 220;
            const minHeight = 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const ratio = resizeRef.current.ratio;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = width / ratio;
                } else {
                    width = height * ratio;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = height * ratio;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = width / ratio;
                }
            }

            const next = {
                width,
                height,
                position: {
                    x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                    y: fromTop ? startBottom - height : resizeRef.current.startTop,
                },
            };
            resizeRef.current.hasMoved = true;
            resizeRef.current.latest = next;
            pendingResizeRef.current = next;
            if (resizeRafRef.current !== null) return;
            resizeRafRef.current = requestAnimationFrame(() => {
                resizeRafRef.current = null;
                const frame = pendingResizeRef.current;
                pendingResizeRef.current = null;
                if (frame) onResize(data.id, frame.width, frame.height, frame.position, true);
            });
        },
        [data.id, onResize, scale, scaleRef],
    );

    const handleResizeUp = useCallback(() => {
        if (resizeRafRef.current !== null) {
            cancelAnimationFrame(resizeRafRef.current);
            resizeRafRef.current = null;
        }
        pendingResizeRef.current = null;
        const { hasMoved, latest } = resizeRef.current;
        resizeRef.current.isResizing = false;
        resizeRef.current.hasMoved = false;
        resizeRef.current.latest = null;
        if (hasMoved && latest) onResize(data.id, latest.width, latest.height, latest.position, false);
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
    }, [data.id, handleResizeMove, onResize]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        resizeRef.current = {
            isResizing: true,
            hasMoved: false,
            latest: null,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video,
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };

    useEffect(() => {
        return () => {
            if (resizeRafRef.current !== null) cancelAnimationFrame(resizeRafRef.current);
            pendingResizeRef.current = null;
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
            if (resizeRef.current.isResizing) {
                const { hasMoved, latest, startWidth, startHeight, startLeft, startTop } = resizeRef.current;
                resizeRef.current.isResizing = false;
                resizeRef.current.hasMoved = false;
                resizeRef.current.latest = null;
                if (hasMoved && latest) onResize(data.id, latest.width, latest.height, latest.position, false);
                else onResize(data.id, startWidth, startHeight, { x: startLeft, y: startTop }, false);
            }
        };
    }, [data.id, handleResizeMove, handleResizeUp, onResize]);

    return (
        <div
            data-node-id={data.id}
            onMouseDownCapture={onSelectReference ? (event) => { if (event.button !== 0 || (event.target as Element).closest("[data-reference-picker-panel]")) return; event.preventDefault(); event.stopPropagation(); onSelectReference(data.id); } : undefined}
            className={`node-element group/node absolute flex select-none flex-col ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"}`}
            style={{
                transform: `translate(${data.position.x}px, ${data.position.y}px)`,
                width: data.width,
                height: data.height,
                contain: "layout style",
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onContextMenu={(event) => onContextMenu(event, data.id)}
        >
            <div
                className="canvas-node-card relative h-full w-full overflow-visible rounded-2xl border-2"
                style={{
                    background: isGroup ? `${theme.node.panel}77` : hasImageContent || hasVideoContent ? "transparent" : theme.node.panel,
                    borderColor: isGroup ? (isGroupDropTarget || isActive ? selectionColor : theme.node.stroke) : hasImageContent ? imageBorderColor : isActive ? selectionColor : isRelated ? theme.node.muted : theme.node.stroke,
                    borderStyle: isGroup ? "dashed" : "solid",
                    boxShadow: isGroupDropTarget ? `0 0 0 2px ${selectionColor}66, inset 0 0 0 999px ${selectionColor}10` : isActive ? `0 0 0 2px ${selectionColor}26, ${theme.node.shadow}` : isRelated && !isBatchChild ? `0 0 0 1px ${theme.node.muted}44` : theme.node.shadow,
                }}
                onMouseDown={(event) => onMouseDown(event, data.id)}
                onDoubleClick={(event) => {
                    if (isBatchRoot) {
                        event.stopPropagation();
                        onToggleBatch?.(data.id);
                        return;
                    }
                    if (data.type === CanvasNodeType.Image && hasImageContent) {
                        event.stopPropagation();
                        onViewImage?.(data.id);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: isGroup || hasImageContent || hasVideoContent ? "transparent" : theme.node.panel,
                            "--batch-from-x": `${batchMotion?.x || 0}px`,
                            "--batch-from-y": `${batchMotion?.y || 0}px`,
                            "--batch-from-rotate": `${6 + (batchMotion?.index || 0) * 4}deg`,
                            animation: data.metadata?.batchRootId ? (batchClosing ? "canvas-batch-child-out 260ms cubic-bezier(.4,0,.2,1) both" : "canvas-batch-child-in 340ms cubic-bezier(.2,.85,.18,1) both") : undefined,
                            animationDelay: data.metadata?.batchRootId ? `${batchClosing ? 0 : 45 + (batchMotion?.index || 0) * 24}ms` : undefined,
                        } as React.CSSProperties
                    }
                >
                    <NodeContent
                        node={data}
                        scale={scale}
                        theme={theme}
                        isSelected={isSelected}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        batchOpening={batchOpening}
                        batchRecovering={batchRecovering}
                        isRunning={isRunning}
                        configInputs={configInputs}
                        renderNodeContent={renderNodeContent}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onStopGeneration={onStopGeneration}
                        onGenerateImage={onGenerateImage}
                        onViewImage={onViewImage}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        onSetBatchPrimary={() => onSetBatchPrimary?.(data)}
                        groupChildCount={groupChildCount}
                    />
                </div>

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}

                {!isGroup && !hasImageContent && !hasVideoContent && !hasAudioContent ? <div className="canvas-node-chrome pointer-events-none absolute inset-x-0 bottom-0 h-7 rounded-b-[inherit]" style={{ background: `linear-gradient(to top, ${theme.node.panel}99, transparent)` }} /> : null}

                <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} />
            </div>

            {!isGroup ? <ConnectionHandleDot side="left" visible={hovered || isSelected || isConnecting} onMouseDown={(event) => onConnectStart(event, data.id, "target")} /> : null}
            <ConnectionHandleDot side="right" visible={data.type !== CanvasNodeType.Config && (hovered || isSelected || isConnecting)} onMouseDown={(event) => onConnectStart(event, data.id, "source")} />
        </div>
    );
}, areCanvasNodePropsEqual);

function areCanvasNodePropsEqual(prev: CanvasNodeProps, next: CanvasNodeProps) {
    const dpr = globalThis.devicePixelRatio || 1;
    const prevHighRes = Math.max(prev.data.width, prev.data.height) * prev.scale * dpr > IMAGE_THUMBNAIL_MAX_EDGE;
    const nextHighRes = Math.max(next.data.width, next.data.height) * next.scale * dpr > IMAGE_THUMBNAIL_MAX_EDGE;
    const needsFreshScale = prev.isSelected || next.isSelected || prev.isFocusRelated || next.isFocusRelated || prevHighRes !== nextHighRes;
    return (
        prev.data === next.data &&
        (!needsFreshScale || prev.scale === next.scale) &&
        prev.isSelected === next.isSelected &&
        prev.isRelated === next.isRelated &&
        prev.isFocusRelated === next.isFocusRelated &&
        prev.isConnectionTarget === next.isConnectionTarget &&
        prev.isConnecting === next.isConnecting &&
        prev.editRequestNonce === next.editRequestNonce &&
        prev.showImageInfo === next.showImageInfo &&
        prev.isRunning === next.isRunning &&
        prev.configInputs === next.configInputs &&
        prev.mentionReferences === next.mentionReferences &&
        prev.batchCount === next.batchCount &&
        prev.groupChildCount === next.groupChildCount &&
        prev.isGroupDropTarget === next.isGroupDropTarget &&
        prev.batchExpanded === next.batchExpanded &&
        prev.batchClosing === next.batchClosing &&
        prev.batchOpening === next.batchOpening &&
        prev.batchRecovering === next.batchRecovering &&
        prev.batchMotion?.x === next.batchMotion?.x &&
        prev.batchMotion?.y === next.batchMotion?.y &&
        prev.batchMotion?.index === next.batchMotion?.index &&
        Boolean(prev.onSelectReference) === Boolean(next.onSelectReference) &&
        (next.data.type !== CanvasNodeType.Config || prev.renderNodeContent === next.renderNodeContent)
    );
}

function NodeContent(props: NodeContentRendererProps) {
    if (props.node.type === CanvasNodeType.Config && props.renderNodeContent) return props.renderNodeContent(props.node, props.isRunning, props.configInputs);
    if (props.isBatchRoot) return <ImageNodeContent {...props} />;
    if (props.node.metadata?.status === "loading") return <LoadingContent node={props.node} theme={props.theme} onStopGeneration={props.onStopGeneration} onViewImage={props.onViewImage} />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} onViewImage={props.onViewImage} />;

    const Renderer = nodeContentRenderers[props.node.type];
    return Renderer ? <Renderer {...props} /> : <UnknownNodeContent theme={props.theme} />;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Config]: EmptyImageContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Group]: GroupNodeContent,
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;

function GroupNodeContent({ theme, groupChildCount }: NodeContentRendererProps) {
    return (
        <div className="pointer-events-none flex h-full w-full flex-col p-4">
            <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: theme.node.text }}>
                <span className="grid size-8 place-items-center rounded-xl" style={{ background: theme.toolbar.activeBg, color: theme.node.muted }}>
                    <Group className="size-4" />
                </span>
                <span>组</span>
                <span className="ml-auto rounded-full px-2 py-1 text-[11px] font-medium" style={{ background: theme.node.fill, color: theme.node.muted }}>
                    {groupChildCount} 个节点
                </span>
            </div>
            <div className="mt-3 flex-1 rounded-2xl border border-dashed" style={{ borderColor: theme.node.stroke, background: `${theme.node.fill}55` }} />
        </div>
    );
}

function useNodePreview(node: CanvasNodeData) {
    const previewId = useCanvasStore((state) => state.imagePreviews[node.id] ? node.id : state.imagePreviews[node.metadata?.batchChildIds?.[0] || ""] ? node.metadata?.batchChildIds?.[0] : undefined);
    const preview = useCanvasStore((state) => state.imagePreviews[previewId || ""]);
    return { previewId, preview };
}

function LoadingContent({ node, theme, onStopGeneration, onViewImage }: Pick<NodeContentRendererProps, "node" | "theme" | "onStopGeneration" | "onViewImage">) {
    const { previewId, preview } = useNodePreview(node);
    return (
        <div className={`relative flex h-full w-full flex-col items-center justify-center gap-3 ${preview ? "cursor-zoom-in" : ""}`} style={{ color: theme.node.activeStroke }} onDoubleClick={previewId ? (event) => { event.stopPropagation(); onViewImage?.(previewId); } : undefined}>
            {preview ? <img src={preview} alt="生成预览" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-contain" /> : null}
            <div className={`z-10 flex flex-col items-center gap-3 ${preview ? "absolute bottom-3 rounded-lg px-3 py-2" : ""}`} style={preview ? { background: theme.toolbar.panel } : undefined}>
                <div className={`${preview ? "size-4" : "size-10"} animate-spin rounded-full border-2`} style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
                <span className="text-[10px] tracking-[0.2em]">{preview ? "生成中 · 预览" : "生成中"}</span>
            </div>
            {node.metadata?.retryMessage && !node.metadata?.isRetrying ? <span className="max-w-[calc(100%-32px)] truncate text-[10px] opacity-70">{node.metadata.retryMessage}</span> : null}
            <GenerationRetryBadge node={node} />
            <GenerationPauseButton node={node} theme={theme} onStopGeneration={onStopGeneration} />
        </div>
    );
}

function ErrorContent({ node, theme, onRetry, onViewImage }: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry" | "onViewImage">) {
    const { previewId, preview } = useNodePreview(node);
    return (
        <div className={`relative flex h-full w-full flex-col items-center justify-center gap-3 px-5 text-center ${preview ? "cursor-zoom-in" : ""}`} onDoubleClick={previewId ? (event) => { event.stopPropagation(); onViewImage?.(previewId); } : undefined}>
            {preview ? <img src={preview} alt="生成失败前的预览" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-contain" /> : null}
            <div className={`z-10 flex max-w-[calc(100%-32px)] flex-col items-center gap-2 ${preview ? "absolute bottom-3 rounded-lg px-3 py-2" : "relative"}`} style={preview ? { background: theme.toolbar.panel } : undefined}>
                {preview ? <span className="text-xs" style={{ color: theme.node.text }}>上次预览</span> : null}
                <div className="line-clamp-2 text-xs leading-5 text-destructive" title={node.metadata?.errorDetails}>{node.metadata?.errorDetails || "生成失败"}</div>
                <button
                    type="button"
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onRetry?.(node);
                    }}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                >
                    <RefreshCw className="size-3.5" />
                    重试
                </button>
            </div>
        </div>
    );
}

function UnknownNodeContent({ theme }: Pick<NodeContentRendererProps, "theme">) {
    return (
        <div className="flex h-full w-full items-center justify-center text-sm" style={{ color: theme.node.placeholder }}>
            未知节点
        </div>
    );
}

function TextContent({ node, theme, isSelected, isEditingContent, textareaRef, mentionReferences, onContentChange, onStopEditing, onGenerateImage }: NodeContentRendererProps) {
    const fontSize = node.metadata?.fontSize || 14;
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.65)}px`, color: theme.node.text, boxSizing: "border-box" } as React.CSSProperties;

    return (
        <div className="flex h-full w-full flex-col overflow-hidden">
            {isEditingContent ? (
                <CanvasResourceMentionTextarea
                    ref={textareaRef}
                    className="thin-scrollbar block h-full w-full resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent p-4 m-0 font-sans outline-none select-text appearance-none"
                    style={textStyle}
                    value={node.metadata?.content || ""}
                    references={mentionReferences}
                    highlightLabels={false}
                    onChange={(value) => onContentChange(node.id, value)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : (
                <div
                    className="thin-scrollbar block h-full w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent p-4 font-sans"
                    style={textStyle}
                    onWheel={(event) => event.stopPropagation()}
                >
                    <button
                        type="button"
                        className={`canvas-node-chrome float-right mb-1 ml-2 inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium backdrop-blur-md transition hover:scale-[1.02] ${isSelected ? "opacity-90 hover:opacity-100" : "invisible group-hover/node:visible group-hover/node:opacity-90 group-hover/node:hover:opacity-100"}`}
                        style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                        onClick={(event) => {
                            event.stopPropagation();
                            onGenerateImage?.(node);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        title="用文本生图"
                        aria-label="用文本生图"
                    >
                        <ImageIcon className="size-3.5" />
                        生图
                    </button>
                    {node.metadata?.content || <span style={{ color: theme.node.placeholder }}>双击编辑文字</span>}
                </div>
            )}
        </div>
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    if (!props.node.metadata?.content && props.isBatchRoot) {
        const content =
            props.node.metadata?.status === "loading" ? (
                <LoadingContent node={props.node} theme={props.theme} onStopGeneration={props.onStopGeneration} onViewImage={props.onViewImage} />
            ) : props.node.metadata?.status === "error" ? (
                <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} onViewImage={props.onViewImage} />
            ) : (
                <EmptyImageContent {...props} isBatchRoot={false} />
            );
        return (
            <BatchFrame batchCount={props.batchCount} batchExpanded={props.batchExpanded} batchOpening={props.batchOpening} batchRecovering={props.batchRecovering} onToggleBatch={props.onToggleBatch}>
                {content}
            </BatchFrame>
        );
    }
    if (!props.node.metadata?.content) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            node={props.node}
            scale={props.scale}
            isSelected={props.isSelected}
            isBatchRoot={props.isBatchRoot}
            batchCount={props.batchCount}
            batchExpanded={props.batchExpanded}
            batchOpening={props.batchOpening}
            batchRecovering={props.batchRecovering}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onRegenerate={props.onRetry}
            onStopGeneration={props.onStopGeneration}
        />
    );
}

function EmptyImageContent({ theme, isBatchRoot, batchCount, batchExpanded, batchOpening, batchRecovering, onToggleBatch }: NodeContentRendererProps) {
    const content = (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
            <div className="flex size-14 items-center justify-center rounded-2xl" style={{ background: theme.toolbar.activeBg }}>
                <ImageIcon className="size-6 text-accent-foreground" />
            </div>
            <span className="text-sm">图片节点</span>
        </div>
    );
    if (isBatchRoot)
        return (
            <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} onToggleBatch={onToggleBatch}>
                {content}
            </BatchFrame>
        );
    return content;
}

function VideoNodeContent({ node, theme }: NodeContentRendererProps) {
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                <Video className="size-7 text-primary" />
                <span className="text-sm">视频节点</span>
            </div>
        );
    return <video data-video-node-id={node.id} src={node.metadata.content} controls className="h-full w-full rounded-[18px] bg-black object-contain" data-canvas-no-zoom />;
}

function AudioNodeContent({ node, theme }: NodeContentRendererProps) {
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 text-primary" />
                <span className="text-sm">音频节点</span>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col justify-center gap-3 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{node.title || "音频"}</span>
            </div>
            <audio src={node.metadata.content} controls className="w-full" data-canvas-no-zoom />
        </div>
    );
}

function ImageContent({
    node,
    scale,
    isSelected,
    isBatchRoot,
    batchCount,
    batchExpanded,
    batchOpening,
    batchRecovering,
    onToggleBatch,
    onSetBatchPrimary,
    onRegenerate,
    onStopGeneration,
}: {
    node: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: () => void;
    onRegenerate?: (node: CanvasNodeData) => void;
    onStopGeneration?: (node: CanvasNodeData) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchChild = Boolean(node.metadata?.batchRootId);
    const canRegenerate = Boolean(onRegenerate && node.metadata?.generationType && node.metadata?.prompt && node.metadata?.status !== "loading");
    const imageSrc = String(node.metadata?.content || "").trim();

    return (
        <BatchFrame batchCount={isBatchRoot ? batchCount : 0} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} onToggleBatch={onToggleBatch}>
            <div className="h-full w-full overflow-hidden rounded-2xl">
                {imageSrc ? (
                    <ImageThumbnail
                        src={imageSrc}
                        storageKey={node.metadata?.storageKey}
                        displaySize={Math.max(node.width, node.height) * scale * (globalThis.devicePixelRatio || 1)}
                        alt={node.title}
                        draggable={false}
                        loading="lazy"
                        decoding="async"
                        onDragStart={(event) => event.preventDefault()}
                        className={`pointer-events-none block h-full w-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                    />
                ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                        <ImageIcon className="size-7 text-primary" />
                        <span className="text-sm">空图片节点</span>
                    </div>
                )}
            </div>
            {canRegenerate ? (
                <button
                    type="button"
                    className={`canvas-node-chrome absolute left-3 top-3 z-30 flex size-8 items-center justify-center rounded-full border shadow-[0_8px_20px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.04] ${isSelected ? "opacity-100" : "opacity-0 group-hover/node:opacity-100"}`}
                    style={{ background: theme.toolbar.panel, borderColor: `${theme.toolbar.border}dd`, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onRegenerate?.(node);
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={node.metadata?.generationType === "edit" ? "用原图片和修改提示重新生成" : "用原提示词重新生成"}
                    aria-label={node.metadata?.generationType === "edit" ? "用原图片和修改提示重新生成" : "用原提示词重新生成"}
                >
                    <RefreshCw className="size-4" />
                </button>
            ) : null}
            {isBatchRoot ? (
                <button
                    type="button"
                    className="canvas-node-chrome absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1 rounded-full border px-2.5 text-xs font-semibold shadow-[0_6px_18px_rgba(15,23,42,.10)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: `${theme.toolbar.border}cc`, color: theme.node.text }}
                    aria-label={batchExpanded ? "图片组已展开" : "图片组已收起"}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none tabular-nums" style={{ color: theme.node.activeStroke }}>{batchCount}</span>
                    <ChevronRight className={`size-3.5 opacity-55 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
            {isBatchChild ? (
                <button
                    type="button"
                    className="canvas-node-chrome absolute right-3 top-3 z-30 flex h-9 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium opacity-0 shadow-[0_8px_20px_rgba(15,23,42,.14)] backdrop-blur-md transition group-hover/batch:opacity-100 hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onSetBatchPrimary?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <Star className="size-3.5" style={{ color: theme.node.activeStroke }} />
                    设为主图
                </button>
            ) : null}
            <GenerationRetryBadge node={node} />
            {node.metadata?.status === "loading" ? <GenerationPauseButton node={node} theme={theme} onStopGeneration={onStopGeneration} /> : null}
        </BatchFrame>
    );
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    const retryCount = node.metadata?.isBatchRoot ? 0 : node.metadata?.retryCount || 0;
    return (
        <div className={`canvas-node-chrome pointer-events-none absolute right-3 z-40 max-w-[calc(100%-24px)] ${node.metadata?.status === "loading" ? "bottom-14" : "bottom-3"}`}>
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
                {retryCount > 0 ? ` · 重试 ${retryCount} 次` : ""}
            </span>
        </div>
    );
}

function GenerationRetryBadge({ node }: { node: CanvasNodeData }) {
    if (node.metadata?.isBatchRoot) return null;
    const retryCount = node.metadata?.retryCount || 0;
    if (retryCount <= 0) return null;
    const text = node.metadata?.isRetrying && node.metadata?.status === "loading" ? `第 ${retryCount} 次重试中` : `重试 ${retryCount} 次`;
    const message = node.metadata?.isRetrying ? node.metadata?.retryMessage : undefined;
    return (
        <div className="pointer-events-none absolute bottom-3 left-3 z-40 max-w-[calc(100%-72px)]">
            <span className="block max-w-full truncate rounded-md bg-black/60 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm" title={message ? `${text}：${message}` : text}>
                {message ? `${text}：${message}` : text}
            </span>
        </div>
    );
}

function GenerationPauseButton({ node, theme, onStopGeneration }: Pick<NodeContentRendererProps, "node" | "theme" | "onStopGeneration">) {
    if (node.metadata?.status !== "loading" || !onStopGeneration) return null;
    return (
        <button
            type="button"
            className="absolute bottom-3 right-3 z-50 flex size-9 items-center justify-center rounded-full border shadow-[0_8px_20px_rgba(15,23,42,.18)] backdrop-blur-md transition hover:scale-[1.04]"
            style={{ background: theme.toolbar.panel, borderColor: `${theme.toolbar.border}dd`, color: theme.node.text }}
            onClick={(event) => {
                event.stopPropagation();
                onStopGeneration(node);
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            title={node.metadata?.isBatchRoot ? "暂停整组生成" : "暂停当前图片生成"}
            aria-label={node.metadata?.isBatchRoot ? "暂停整组生成" : "暂停当前图片生成"}
        >
            <Pause className="size-4" />
        </button>
    );
}

function BatchFrame({ batchCount, batchExpanded, batchOpening, batchRecovering, onToggleBatch, children }: { batchCount: number; batchExpanded: boolean; batchOpening: boolean; batchRecovering: boolean; onToggleBatch?: () => void; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div
            className="group/batch relative h-full w-full overflow-visible"
            onDoubleClick={
                isBatchRoot
                    ? (event) => {
                          event.stopPropagation();
                          onToggleBatch?.();
                      }
                    : undefined
            }
        >
            {isBatchRoot ? (
                <div className="canvas-node-chrome pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 5) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_14px_34px_rgba(15,23,42,.14)] transition-all duration-300 group-hover/batch:translate-x-2"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded && !batchOpening ? 0.34 : 1,
                                transform:
                                    batchOpening || batchRecovering ? `translate(${54 + index * 22}px, ${20 + index * 12}px) rotate(${8 + index * 5}deg) scale(.98)` : `translate(${34 + index * 18}px, ${14 + index * 10}px) rotate(${6 + index * 4}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
function ResizeHandle({ corner, onMouseDown }: { corner: ResizeCorner; onMouseDown: (event: React.MouseEvent, corner: ResizeCorner) => void }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div className={`canvas-node-chrome absolute z-50 size-7 ${positionClass}`} onMouseDown={(event) => onMouseDown(event, corner)} />;
}

function ConnectionHandleDot({ side, visible, onMouseDown }: { side: "left" | "right"; visible: boolean; onMouseDown: (event: React.MouseEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div
            className={`canvas-node-chrome absolute top-1/2 z-30 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center transition-opacity duration-150 ${
                side === "left" ? "-left-6" : "-right-6"
            } ${visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
            onMouseDown={onMouseDown}
        >
            <div className="size-3 rounded-full border-2 transition-all hover:scale-125" style={{ background: theme.node.panel, borderColor: theme.node.activeStroke }} />
        </div>
    );
}
