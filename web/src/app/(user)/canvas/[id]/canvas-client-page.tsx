"use client";

import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
} from "react";
import { useImageCompare } from "@/stores/use-image-compare";
import { useLocation, useNavigate, useNavigationType, useParams } from "react-router-dom";
import { saveAs } from "file-saver";
import { FolderOpen, MousePointer2, Type, Upload } from "lucide-react";
import { canvasTaskReferences } from "@/services/api/builtin";
import { defaultConfig, useEffectiveConfig } from "@/stores/use-config-store";
import { uploadImage } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
import { nanoid } from "nanoid";
import { getDataUrlByteSize } from "@/lib/image-utils";
import { canvasThemes } from "@/lib/canvas-theme";
import { useAssetStore } from "@/stores/use-asset-store";
import { useGalleryStore } from "@/stores/use-gallery-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { cropDataUrl, splitDataUrl, upscaleDataUrl } from "../utils/canvas-image-data";
import { fitNodeSize, nodeSizeFromRatio } from "../utils/canvas-node-size";
import { App, Button, Modal } from "antd";
import { NODE_DEFAULT_SIZE, createCanvasNode, NODE_STATUS_SUCCESS } from "../constants";
import { ActiveConnectionPath, ConnectionPath } from "../components/canvas-connections";
import { CanvasConfigComposer } from "../components/canvas-config-composer";
import { CanvasConfigNodePanel } from "../components/canvas-config-node-panel";
import { CanvasCreateMenu, CanvasRefreshShell, type CreatableNodeType } from "../components/canvas-create-menu";
import { CanvasNodeContextMenu } from "../components/canvas-context-menu";
import { CanvasLogsModal } from "../components/canvas-logs-modal";
import { CanvasNodeAngleDialog } from "../components/canvas-node-angle-dialog";
import { CanvasNodeCropDialog, type CanvasImageCropRect } from "../components/canvas-node-crop-dialog";
import { CanvasNodeMaskEditDialog } from "../components/canvas-node-mask-edit-dialog";
import { CanvasNodeSplitDialog, type CanvasImageSplitParams } from "../components/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog, type CanvasImageUpscaleParams } from "../components/canvas-node-upscale-dialog";
import { buildNodeGenerationInputs, type NodeGenerationInput } from "../components/canvas-node-generation";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "../components/canvas-node-hover-toolbar";
import { InfiniteCanvas } from "../components/infinite-canvas";
import { Minimap } from "../components/canvas-mini-map";
import { CanvasNode } from "../components/canvas-node";
import { CanvasNodePromptPanel } from "../components/canvas-node-prompt-panel";
import { CanvasPromptSubmissionModal } from "../components/canvas-prompt-submission-modal";
import { CanvasToolbar } from "../components/canvas-toolbar";
import { CanvasTopBar } from "../components/canvas-top-bar";
import { CanvasNodeSearch } from "../components/canvas-node-search";
import { AssetPickerModal } from "../components/asset-picker-modal";
import { PoseLibrary } from "@/components/pose-library";
import { CanvasZoomControls } from "../components/canvas-zoom-controls";
import { flushCanvas, useCanvasStore } from "../stores/use-canvas-store";
import { useCanvasUiStore } from "../stores/use-canvas-ui-store";
import { buildConnectedReferences, buildNodeMentionReferences, expandResourceNode, referenceInputNodeId, type CanvasResourceReference } from "../utils/canvas-resource-references";
import { useCreateCanvas, useExportCanvas } from "../use-canvas-projects";
import { createCanvasNodeGroup, groupCanvasSelection, instantiateCanvasNodeGroup, ungroupCanvasNodes } from "../utils/canvas-node-group";
import { captureVideoFrame, type VideoFramePosition } from "../utils/canvas-video-frame";
import { isConnectionVisible } from "../utils/canvas-connection-visibility";
import { alignCanvasNodes, autoArrangeCanvasNodes, snapCanvasDrag, type CanvasAlignmentGuides, type CanvasLayoutAction, findGeneratedNodeSlot } from "../utils/canvas-layout";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ConnectionHandle, type Position, type SelectionBox, type ViewportTransform } from "../types";
import { PageSketch } from "@/components/studio-art";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { imageMetadata, hydrateCanvasImages } from "../utils/canvas-media";
import { findBatchRootForChild, getGenerationCount, resetInterruptedGeneration } from "../utils/canvas-generation-tasks";
import { useCanvasGraph } from "./use-canvas-graph";
import { useCanvasHistory } from "./use-canvas-history";
import { useCanvasInput } from "./use-canvas-input";
import { useCanvasGeneration } from "./use-canvas-generation";

type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
};

type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
};

const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;
const EMPTY_MENTION_REFERENCES: CanvasResourceReference[] = [];
const EMPTY_CONFIG_INPUTS: NodeGenerationInput[] = [];
const IMAGE_PROMPT_REVERSE_PRESET = `请根据参考图片反推一段适合用于 AI 生图的提示词。

要求：
1. 只输出提示词正文，不要解释。
2. 覆盖主体、构图、风格、光线、色彩、材质、镜头和氛围。
3. 尽量写成可直接用于生图模型的完整提示词。`;

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);

    useEffect(() => {
        setMounted(true);
    }, []);

    if (!mounted) return <CanvasRefreshShell />;

    return <InfiniteCanvasPage />;
}

function InfiniteCanvasPage() {
    const { message } = App.useApp();
    const params = useParams<{ id: string }>();
    const location = useLocation();
    const navigation = useNavigationType();
    const focusedLocation = useRef("");
    const navigate = useNavigate();
    const projectId = params.id || "";
    const graph = useCanvasGraph();
    const {
        nodes, setNodes, nodesRef, connections, setConnections, connectionsRef, projectLoaded, setProjectLoaded,
        selectedNodeIds, setSelectedNodeIds, selectedNodeIdsRef, selectedConnectionId, setSelectedConnectionId,
        contextMenu, setContextMenu, dialogNodeId, setDialogNodeId,
    } = graph;
    const {
        cleanupCanvasFiles, historyState, historyPausedRef, resetHistory, undoCanvas, redoCanvas,
        backgroundMode, setBackgroundMode, showImageInfo, setShowImageInfo,
    } = useCanvasHistory(graph);
    const {
        runningNodeId, stopGenerationByTargetId, handleStopNodeGeneration, confirmStopGeneration, abortGenerations,
        handleGenerateNode, handleGenerateConfigNode, handleRetryNode, handleRetryNodeCallback, generateImageFromTextNode,
        resumeImageNodeTask, resumeVideoNodeTask, maskEditNodeId, setMaskEditNodeId, editImageNode,
        angleNodeId, setAngleNodeId,
    } = useCanvasGeneration(graph, projectId);
    const sectionRef = useRef<HTMLElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const initialViewport = useRef<ViewportTransform | null>(null);
    const skipFirstSave = useRef(true);
    const checkedWidth = useRef(0);
    const rafRef = useRef<number | null>(null);
    const pendingDragFrameRef = useRef<(() => void) | null>(null);
    const viewportInteractionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const viewportInteractingRef = useRef(false);
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<{
        isDraggingNode: boolean;
        hasMoved: boolean;
        startX: number;
        startY: number;
        lastDx: number;
        lastDy: number;
        initialSelectedNodes: { id: string; x: number; y: number }[];
    }>({
        isDraggingNode: false,
        hasMoved: false,
        startX: 0,
        startY: 0,
        lastDx: 0,
        lastDy: 0,
        initialSelectedNodes: [],
    });

    const effectiveConfig = useEffectiveConfig();
    const addAsset = useAssetStore((state) => state.addAsset);
    const addGalleryItem = useGalleryStore((state) => state.addItem);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCreateCanvas();
    const exportCanvas = useExportCanvas();
    const openProject = useCanvasStore((state) => state.openProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId));
    const draftTitle = useCanvasStore((state) => state.opened?.id === projectId ? state.opened.title : undefined);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [interactionMode, setInteractionMode] = useState<"select" | "pan">("select");
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [pendingCanvasCreate, setPendingCanvasCreate] = useState<Position | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [isMiniMapOpen, setIsMiniMapOpen] = useState(false);
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [journalError, setJournalError] = useState(false);
    const [findOpen, setFindOpen] = useState(false);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [imageLogsOpen, setImageLogsOpen] = useState(false);
    const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
    const [editRequestNonce, setEditRequestNonce] = useState(0);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [splitNodeId, setSplitNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [submissionNodeId, setSubmissionNodeId] = useState<string | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [collapsingBatchIds, setCollapsingBatchIds] = useState<Set<string>>(new Set());
    const [openingBatchIds, setOpeningBatchIds] = useState<Set<string>>(new Set());
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const [alignmentGuides, setAlignmentGuides] = useState<CanvasAlignmentGuides>({});
    const [referenceTargetId, setReferenceTargetId] = useState<string | null>(null);

    const viewportRef = useRef(viewport);
    const viewportScaleRef = useRef(viewport.k);
    const hiddenBatchNodeIdsRef = useRef<Set<string>>(new Set());
    const referenceTargetIdRef = useRef(referenceTargetId);
    const graphTopologyCacheRef = useRef<{
        nodes: CanvasNodeData[];
        connections: CanvasConnection[];
        configInputs: Map<string, NodeGenerationInput[]>;
        mentionRefs: Map<string, CanvasResourceReference[]>;
    } | null>(null);
    const connectingParamsRef = useRef(connectingParams);
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const selectionBoxRef = useRef(selectionBox);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);

    useEffect(() => {
        if (!hydrated) return;
        setProjectLoaded(false);
        setFindOpen(false);
        const deleting = useCanvasUiStore.getState().pendingDeletions.some((batch) => batch.projects.some((project) => project.id === projectId));
        if (deleting) {
            navigate("/canvas", { replace: true });
            return;
        }
        const controller = new AbortController();
        const { signal } = controller;
        setLoadError("");
        setJournalError(false);
        setReferenceTargetId(null);
        const restore = async () => {
            await Promise.resolve();
            if (signal.aborted) return;
            const project = await openProject(projectId, signal);
            const needsTasks = project.nodes.some((node) => node.metadata?.status !== NODE_STATUS_SUCCESS &&
                (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video));
            const tasks = needsTasks ? await canvasTaskReferences(projectId).catch(() => null) : undefined;
            if (signal.aborted) return;
            if (tasks === null) setJournalError(true);
            const taskNodes = project.nodes.map((node) => {
                if (!tasks || node.metadata?.status === NODE_STATUS_SUCCESS) return node;
                const imageTask = node.type === CanvasNodeType.Image && tasks.images.get(node.id);
                if (imageTask) return { ...node, metadata: { ...node.metadata, imageTask } };
                const videoTask = node.type === CanvasNodeType.Video && !node.metadata?.videoTask && tasks.videos.get(node.id);
                return videoTask ? { ...node, metadata: { ...node.metadata, videoTask } } : node;
            });
            const restoredNodes = await hydrateCanvasImages(tasks === null ? taskNodes : resetInterruptedGeneration(taskNodes));
            if (signal.aborted) return;
            skipFirstSave.current = true;
            checkedWidth.current = 0;
            initialViewport.current = project.viewport;
            setNodes(restoredNodes);
            setConnections(project.connections);
            setBackgroundMode(project.backgroundMode);
            setShowImageInfo(project.showImageInfo || false);
            setViewport(project.viewport);
            resetHistory({
                nodes: restoredNodes,
                connections: project.connections,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
            });
            setProjectLoaded(true);
        };
        void restore().catch((error) => {
            if (!signal.aborted) setLoadError(error instanceof Error ? error.message : "请检查本地服务");
        });
        return () => {
            controller.abort();
            void flushCanvas(projectId).catch(() => {});
            if (useCanvasStore.getState().opened?.id === projectId) useCanvasStore.setState({ opened: null });
            abortGenerations();
        };
    }, [hydrated, openProject, projectId, navigate, loadAttempt, resetHistory, abortGenerations]);

    useEffect(() => {
        if (!projectLoaded || historyPausedRef.current) return;
        if (skipFirstSave.current) {
            skipFirstSave.current = false;
            return;
        }
        updateProject(projectId, { nodes, connections, backgroundMode, showImageInfo });
    }, [backgroundMode, connections, nodes, projectId, projectLoaded, showImageInfo, updateProject]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (projectLoaded && viewport !== initialViewport.current) updateProject(projectId, { viewport });
    }, [projectId, projectLoaded, updateProject, viewport]);

    useLayoutEffect(() => {
        viewportRef.current = viewport;
        viewportScaleRef.current = viewport.k;
        referenceTargetIdRef.current = referenceTargetId;
        connectingParamsRef.current = connectingParams;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [viewport, referenceTargetId, connectingParams, connectionTargetNodeId, pendingConnectionCreate]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    useEffect(() => {
        if (!projectLoaded) return;
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, [projectLoaded]);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const {
        handleAssetInsert, handleDrop, handleImageInputChange, handleUploadRequest, imageInputRef,
        insertTextNode, assetPickerOpen, setAssetPickerOpen, insertPose, poseLibraryOpen, setPoseLibraryOpen,
    } = useCanvasInput(graph, { getCanvasCenter, screenToCanvas, viewportRef, stopGenerationByTargetId });

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, []);

    const markViewportInteracting = useCallback(() => {
        if (!viewportInteractingRef.current) {
            viewportInteractingRef.current = true;
            sectionRef.current?.setAttribute("data-viewport-interacting", "true");
        }
        if (viewportInteractionTimerRef.current) clearTimeout(viewportInteractionTimerRef.current);
        viewportInteractionTimerRef.current = setTimeout(() => {
            viewportInteractingRef.current = false;
            sectionRef.current?.removeAttribute("data-viewport-interacting");
            viewportInteractionTimerRef.current = null;
        }, 140);
    }, []);

    useEffect(
        () => () => {
            if (viewportInteractionTimerRef.current) clearTimeout(viewportInteractionTimerRef.current);
            viewportInteractingRef.current = false;
            sectionRef.current?.removeAttribute("data-viewport-interacting");
        },
        [],
    );

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            if (current.nodeId === targetNodeId) return;

            const connection = normalizeConnection(current.nodeId, targetNodeId, nodesRef.current, current.handleType);
            if (!connection) {
                message.warning("配置节点之间不能连接");
                return;
            }
            const { fromNodeId, toNodeId } = connection;
            const exists = connectionsRef.current.some((conn) => conn.fromNodeId === fromNodeId && conn.toNodeId === toNodeId);
            if (!exists) {
                setConnections((prev) => [...prev, { id: `conn-${Date.now()}`, fromNodeId, toNodeId }]);
            }
            setContextMenu(null);
        },
        [message],
    );

    const createConnectedNode = useCallback(
        (type: CreatableNodeType, pending: PendingConnectionCreate) => {
            const sourceNode = nodesRef.current.find((node) => node.id === pending.connection.nodeId);
            const shouldAutoGenerateFromBatchRoot = type === CanvasNodeType.Image && sourceNode?.type === CanvasNodeType.Image && Boolean(sourceNode.metadata?.isBatchRoot);
            const shouldEditFromSourceImage = type === CanvasNodeType.Image && sourceNode?.type === CanvasNodeType.Image && Boolean(sourceNode.metadata?.content) && !sourceNode.metadata?.isBatchRoot;
            const metadata =
                type === CanvasNodeType.Config
                    ? { model: effectiveConfig.imageModel || effectiveConfig.model, size: "auto", count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count) }
                    : shouldAutoGenerateFromBatchRoot
                      ? {
                            prompt: sourceNode?.metadata?.prompt,
                            generationMode: "image" as const,
                            generationType: sourceNode?.metadata?.generationType,
                            batchRootId: sourceNode.id,
                            size: sourceNode?.metadata?.size,
                            imageResolution: sourceNode?.metadata?.imageResolution,
                            quality: sourceNode?.metadata?.quality,
                            count: 1,
                            references: sourceNode?.metadata?.references,
                            poseReferenceIndexes: sourceNode?.metadata?.poseReferenceIndexes,
                            batchUsesReferenceImages: sourceNode?.metadata?.batchUsesReferenceImages,
                        }
                      : shouldEditFromSourceImage
                        ? {
                              generationMode: "image" as const,
                              generationType: "edit" as const,
                              upstreamEditSourceId: sourceNode.id,
                              prompt: "",
                              count: 1,
                              size: sourceNode.metadata?.size,
                              imageResolution: sourceNode.metadata?.imageResolution,
                              quality: sourceNode.metadata?.quality,
                          }
                      : undefined;
            const newNode = createCanvasNode(type, pending.position, metadata);
            const connection = normalizeConnection(pending.connection.nodeId, newNode.id, [...nodesRef.current, newNode], pending.connection.handleType);
            if (!connection) {
                message.warning("配置节点之间不能连接");
                return;
            }
            const nextConnection = { id: nanoid(), ...connection };
            const nextNodes = shouldAutoGenerateFromBatchRoot
                ? [
                      ...nodesRef.current.map((node) =>
                          node.id === sourceNode.id
                              ? {
                                    ...node,
                                    metadata: {
                                        ...node.metadata,
                                        isBatchRoot: true,
                                        imageBatchExpanded: true,
                                        batchChildIds: Array.from(new Set([...(node.metadata?.batchChildIds || []), newNode.id])),
                                    },
                                }
                              : node,
                      ),
                      newNode,
                  ]
                : [...nodesRef.current, newNode];
            const nextConnections = [...connectionsRef.current, nextConnection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (shouldAutoGenerateFromBatchRoot) {
                setDialogNodeId(null);
                queueMicrotask(() => void handleGenerateNode(newNode.id, "image", sourceNode?.metadata?.prompt || ""));
            } else if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio) {
                setDialogNodeId(newNode.id);
            }
            setPendingConnectionCreate(null);
            setConnecting(null);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, handleGenerateNode, message, setConnecting],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
    }, [setConnecting]);

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const world = screenToCanvas(clientX, clientY);
            const scale = Math.max(viewportRef.current.k, 0.05);
            const padding = CONNECTION_NODE_HIT_PADDING / scale;
            const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
            let isNearNode = false;
            let bestNodeId: string | null = null;
            let bestPriority = Number.POSITIVE_INFINITY;

            [...nodesRef.current]
                .filter((node) => !isHiddenBatchChild(node, nodesRef.current))
                .reverse()
                .forEach((node) => {
                    const anchor = getConnectionTargetAnchor(node, current);
                    const dx = world.x - anchor.x;
                    const dy = world.y - anchor.y;
                    const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
                    const hitsInside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
                    const hitsExpanded = world.x >= node.position.x - padding && world.x <= node.position.x + node.width + padding && world.y >= node.position.y - padding && world.y <= node.position.y + node.height + padding;

                    if (!hitsHandle && !hitsInside && !hitsExpanded) return;
                    isNearNode = true;
                    if (node.id === current.nodeId || !normalizeConnection(current.nodeId, node.id, nodesRef.current, current.handleType)) return;

                    const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
                    if (priority < bestPriority) {
                        bestNodeId = node.id;
                        bestPriority = priority;
                    }
                });

            return { nodeId: bestNodeId, isNearNode };
        },
        [screenToCanvas],
    );

    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const viewportBounds = useMemo(() => {
        const padding = 280;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const viewLeft = -viewport.x / viewport.k - padding;
        const viewTop = -viewport.y / viewport.k - padding;
        return {
            left: viewLeft,
            top: viewTop,
            right: viewLeft + width / viewport.k + padding * 2,
            bottom: viewTop + height / viewport.k + padding * 2,
        };
    }, [size.height, size.width, viewport.k, viewport.x, viewport.y]);

    const hiddenBatchNodeIds = useMemo(() => {
        const hidden = new Set<string>();
        nodes.forEach((node) => {
            const rootId = node.metadata?.batchRootId;
            if (!rootId || collapsingBatchIds.has(rootId)) return;
            const root = nodeById.get(rootId);
            if (root && !root.metadata?.imageBatchExpanded) hidden.add(node.id);
        });
        nodes.forEach((node) => {
            if (!node.metadata?.isBatchRoot || node.metadata?.imageBatchExpanded || collapsingBatchIds.has(node.id)) return;
            node.metadata.batchChildIds?.forEach((id) => hidden.add(id));
        });
        hiddenBatchNodeIdsRef.current = hidden;
        return hidden;
    }, [collapsingBatchIds, nodeById, nodes]);

    const visibleNodes = useMemo(
        () =>
            nodes.filter(
                (node) =>
                    !hiddenBatchNodeIds.has(node.id) &&
                    node.position.x + node.width > viewportBounds.left &&
                    node.position.x < viewportBounds.right &&
                    node.position.y + node.height > viewportBounds.top &&
                    node.position.y < viewportBounds.bottom,
            ),
        [hiddenBatchNodeIds, nodes, viewportBounds],
    );
    const layoutNodeCount = nodes.length - hiddenBatchNodeIds.size;
    const comparison = selectedNodeIds.size === 2 ? Array.from(selectedNodeIds).flatMap((id) => {
        const node = nodeById.get(id);
        return node?.type === CanvasNodeType.Image && node.metadata?.content
            ? [{ title: node.title, url: node.metadata.content, storageKey: node.metadata.storageKey }] : [];
    }) : [];
    const toolbarNode = selectedNodeIds.size === 1 ? nodeById.get(Array.from(selectedNodeIds)[0]) || null : null;
    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const cropNode = cropNodeId ? nodeById.get(cropNodeId) || null : null;
    const maskEditNode = maskEditNodeId ? nodeById.get(maskEditNodeId) || null : null;
    const splitNode = splitNodeId ? nodeById.get(splitNodeId) || null : null;
    const upscaleNode = upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null;
    const angleNode = angleNodeId ? nodeById.get(angleNodeId) || null : null;
    const previewNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    const previewImage = useCanvasStore((state) => previewNodeId ? state.imagePreviews[previewNodeId] : undefined) || previewNode?.metadata?.content;
    useEffect(() => { if (previewNodeId && !previewImage) setPreviewNodeId(null); }, [previewNodeId, previewImage]);
    const submissionNode = submissionNodeId ? nodeById.get(submissionNodeId) || null : null;
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const batchChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            if (node.metadata?.isBatchRoot) map.set(node.id, node.metadata.batchChildIds?.length || 0);
        });
        return map;
    }, [nodes]);
    const groupChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId) map.set(groupId, (map.get(groupId) || 0) + 1);
        });
        return map;
    }, [nodes]);
    const batchMotionById = useMemo(() => {
        const map = new Map<string, { x: number; y: number; index: number }>();
        nodes.forEach((node) => {
            const rootId = node.metadata?.batchRootId;
            if (!rootId) return;
            const root = nodeById.get(rootId);
            const index = root?.metadata?.batchChildIds?.indexOf(node.id) ?? 0;
            const stackX = root ? root.position.x + 34 + index * 14 : node.position.x;
            const stackY = root ? root.position.y + 14 + index * 8 : node.position.y;
            map.set(node.id, { x: stackX - node.position.x, y: stackY - node.position.y, index: Math.max(index, 0) });
        });
        return map;
    }, [nodeById, nodes]);

    const autoLayoutCanvas = useCallback(
        (scope: "selected" | "all") => {
            const current = nodesRef.current;
            const targetIds = scope === "selected" ? new Set([...selectedNodeIdsRef.current].filter((id) => !hiddenBatchNodeIds.has(id))) : new Set(current.filter((node) => !hiddenBatchNodeIds.has(node.id)).map((node) => node.id));
            const positions = autoArrangeCanvasNodes(current, connectionsRef.current, targetIds);
            if (!positions.size) return;
            setNodes((prev) => applyCanvasNodePositions(prev, positions));
            setDialogNodeId(null);
        },
        [hiddenBatchNodeIds],
    );

    const alignSelectedCanvasNodes = useCallback((action: CanvasLayoutAction) => {
        const positions = alignCanvasNodes(nodesRef.current, selectedNodeIdsRef.current, action);
        if (!positions.size) return;
        setNodes((prev) => applyCanvasNodePositions(prev, positions));
        setDialogNodeId(null);
    }, []);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        nodeIds.add(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            nodeIds.add(connection.fromNodeId);
            nodeIds.add(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections]);

    const visibleConnections = useMemo(
        () =>
            connections.filter((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                return Boolean(from && to && !hiddenBatchNodeIds.has(from.id) && !hiddenBatchNodeIds.has(to.id) && isConnectionVisible(from, to, viewportBounds));
            }),
        [connections, hiddenBatchNodeIds, nodeById, viewportBounds],
    );

    const { configInputsById, mentionReferencesByNodeId } = useMemo(() => {
        const cached = graphTopologyCacheRef.current;
        const sameStructure =
            cached &&
            cached.connections === connections &&
            cached.nodes.length === nodes.length &&
            cached.nodes.every((item, index) => {
                const next = nodes[index];
                return item === next || (item.id === next.id && item.type === next.type && item.title === next.title && item.metadata === next.metadata);
            });
        if (sameStructure) {
            return { configInputsById: cached.configInputs, mentionReferencesByNodeId: cached.mentionRefs };
        }
        const configInputs = new Map<string, NodeGenerationInput[]>();
        const mentionRefs = new Map<string, CanvasResourceReference[]>();
        nodes.forEach((node) => {
            if (node.type === CanvasNodeType.Config) {
                configInputs.set(node.id, buildNodeGenerationInputs(node.id, nodes, connections));
            }
            if (node.type === CanvasNodeType.Text) {
                mentionRefs.set(node.id, buildNodeMentionReferences(node, nodes, connections));
            }
        });
        graphTopologyCacheRef.current = { nodes, connections, configInputs, mentionRefs };
        return { configInputsById: configInputs, mentionReferencesByNodeId: mentionRefs };
    }, [connections, nodes]);
    const referenceBarFor = (nodeId: string) => ({
        references: buildConnectedReferences(nodeId, nodes, connections),
        selecting: referenceTargetId === nodeId,
        onSelect: () => setReferenceTargetId((current) => current === nodeId ? null : nodeId),
        onRemove: (sourceNodeId: string, targetNodeId = nodeId) => setConnections((prev) => prev.filter((edge) => edge.fromNodeId !== sourceNodeId || edge.toNodeId !== targetNodeId)),
    });
    const selectReference = useCallback(
        (sourceNodeId: string) => {
            const targetNodeId = referenceTargetIdRef.current;
            const source = nodesRef.current.find((node) => node.id === sourceNodeId);
            if (!targetNodeId || sourceNodeId === targetNodeId || !source || !expandResourceNode(source, nodesRef.current).length) return;
            if (source.type === CanvasNodeType.Group && nodesRef.current.some((node) => node.id === targetNodeId && node.metadata?.groupId === sourceNodeId)) {
                message.warning("组内节点不能引用所在的组");
                return;
            }
            const targetId = referenceInputNodeId(targetNodeId, nodesRef.current, connectionsRef.current);
            setConnections((prev) => (prev.some((edge) => edge.fromNodeId === sourceNodeId && edge.toNodeId === targetId) ? prev : [...prev, { id: nanoid(), fromNodeId: sourceNodeId, toNodeId: targetId }]));
        },
        [message],
    );
    const groupSelectedNodes = () => {
        try {
            const id = nanoid();
            setNodes(groupCanvasSelection(nodesRef.current, selectedNodeIdsRef.current, id));
            setSelectedNodeIds(new Set([id]));
            setDialogNodeId(null);
        } catch (error) { message.warning((error as Error).message); }
    };
    const ungroupNode = (groupId: string) => {
        const children = nodesRef.current.filter((node) => node.metadata?.groupId === groupId);
        const next = ungroupCanvasNodes(nodesRef.current, connectionsRef.current, groupId);
        setNodes(next.nodes);
        setConnections(next.connections);
        setSelectedNodeIds(new Set(children.map((node) => node.id)));
        setContextMenu(null);
    };

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const allIds = new Set(ids);
            nodesRef.current.forEach((node) => {
                if (ids.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => allIds.add(childId));
            });
            abortGenerations(allIds);
            const { imagePreviews, setImagePreview } = useCanvasStore.getState();
            allIds.forEach((id) => { if (imagePreviews[id]) setImagePreview(id); });
            setReferenceTargetId((current) => current && allIds.has(current) ? null : current);
            setNodes((prev) => {
                const next = prev.filter((node) => !allIds.has(node.id));
                return next.map((node) => {
                    const groupId = node.metadata?.groupId;
                    if (groupId && allIds.has(groupId)) return { ...node, metadata: { ...node.metadata, groupId: undefined } };
                    const childIds = node.metadata?.batchChildIds?.filter((childId) => !allIds.has(childId));
                    if (!node.metadata?.isBatchRoot || childIds?.length === node.metadata.batchChildIds?.length) return node;
                    const primaryImageId = childIds?.includes(node.metadata.primaryImageId || "") ? node.metadata.primaryImageId : childIds?.[0];
                    const primaryNode = next.find((item) => item.id === primaryImageId);
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            batchChildIds: childIds,
                            primaryImageId,
                            content: primaryNode?.metadata?.content || node.metadata.content,
                            naturalWidth: primaryNode?.metadata?.naturalWidth || node.metadata.naturalWidth,
                            naturalHeight: primaryNode?.metadata?.naturalHeight || node.metadata.naturalHeight,
                        },
                    };
                });
            });
            setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
            setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
            setEditingNodeId((current) => (current && allIds.has(current) ? null : current));
            setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
            setCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setMaskEditNodeId((current) => (current && allIds.has(current) ? null : current));
            setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
            setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
            setSubmissionNodeId((current) => (current && allIds.has(current) ? null : current));
            setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
            cleanupCanvasFiles({ projectId, nodes: nodesRef.current.filter((node) => !allIds.has(node.id)) });
        },
        [abortGenerations, cleanupCanvasFiles, projectId],
    );

    const deleteConnection = useCallback((connectionId: string) => {
        setConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setSelectedConnectionId((current) => (current === connectionId ? null : current));
        setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
    }, []);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setPendingCanvasCreate(null);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setDialogNodeId(null);
        setEditingNodeId(null);
    }, [cancelPendingConnectionCreate]);

    const clearCanvas = useCallback(() => {
        abortGenerations();
        const { imagePreviews, setImagePreview } = useCanvasStore.getState();
        nodesRef.current.forEach((node) => { if (imagePreviews[node.id]) setImagePreview(node.id); });
        setReferenceTargetId(null);
        setNodes([]);
        setConnections([]);
        setInfoNodeId(null);
        setCropNodeId(null);
        setMaskEditNodeId(null);
        setAngleNodeId(null);
        setPreviewNodeId(null);
        setSubmissionNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
        cleanupCanvasFiles({ projectId, nodes: [] });
    }, [abortGenerations, cleanupCanvasFiles, deselectCanvas, projectId]);

    const duplicateNode = useCallback((nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;

        const group = createCanvasNodeGroup(nodesRef.current, connectionsRef.current, [nodeId]);
        const ids = new Set(group.nodes.map((node) => node.id));
        const edges = connectionsRef.current.filter((edge) => ids.has(edge.toNodeId));
        const next = instantiateCanvasNodeGroup({ ...group, connections: edges }, { x: 0, y: 0 }, true, true);
        const target = next.nodes[group.nodes.findIndex((node) => node.id === nodeId)];
        const dx = source.position.x + 36 - target.position.x;
        const dy = source.position.y + 36 - target.position.y;
        setNodes((prev) => [...prev, ...next.nodes.map((node) => ({ ...node, position: { x: node.position.x + dx, y: node.position.y + dy } }))]);
        setConnections((prev) => [...prev, ...next.connections]);
        setSelectedNodeIds(new Set([target.id]));
        setSelectedConnectionId(null);
        if (target.type !== CanvasNodeType.Group) setDialogNodeId(target.id);
    }, []);

    const saveSelectedNodeGroup = useCallback(() => {
        const group = createCanvasNodeGroup(nodesRef.current, connectionsRef.current, selectedNodeIdsRef.current);
        if (!group.nodes.length) return message.warning("请先选择要保存的节点");
        addAsset({
            kind: "node-group",
            title: `${currentProject?.title || "画布"} · ${group.nodes.length} 个节点`,
            coverUrl: "",
            tags: [],
            source: "Canvas",
            data: group,
            metadata: { source: "canvas", projectId },
        });
        message.success("节点组已加入我的素材");
    }, [addAsset, currentProject?.title, message, projectId]);

    const fitNodesInView = useCallback((fitNodes: CanvasNodeData[], temporary = false) => {
        markViewportInteracting();
        if (!fitNodes.length) {
            setViewport({ x: size.width / 2, y: size.height / 2, k: 1 });
            setContextMenu(null);
            return;
        }
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        fitNodes.forEach((node) => {
            minX = Math.min(minX, node.position.x);
            minY = Math.min(minY, node.position.y);
            maxX = Math.max(maxX, node.position.x + node.width);
            maxY = Math.max(maxY, node.position.y + node.height);
        });
        const padX = Math.min(80, size.width * 0.08);
        const padTop = 88;
        const padBottom = size.width < 768 ? 136 : 96;
        const availW = Math.max(200, size.width - padX * 2);
        const availH = Math.max(200, size.height - padTop - padBottom);
        const contentW = Math.max(1, maxX - minX);
        const contentH = Math.max(1, maxY - minY);
        const k = Math.min(Math.max(Math.min(availW / contentW, availH / contentH), 0.08), 1);
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        const fitted = { x: size.width / 2 - centerX * k, y: padTop + availH / 2 - centerY * k, k };
        if (temporary) initialViewport.current = fitted;
        setViewport(fitted);
        setContextMenu(null);
    }, [markViewportInteracting, size.height, size.width]);

    useEffect(() => {
        if (!projectLoaded || !containerRef.current || checkedWidth.current === size.width || Math.abs(size.width - containerRef.current.clientWidth) > 1) return;
        checkedWidth.current = size.width;
        const visible = nodes.filter((node) => !hiddenBatchNodeIds.has(node.id));
        const hasContent = visible.some((node) => {
            const x = node.position.x * viewport.k + viewport.x;
            const y = node.position.y * viewport.k + viewport.y;
            return x < size.width - 24 && x + node.width * viewport.k > 24 && y < size.height - 80 && y + node.height * viewport.k > 64;
        });
        if (visible.length && !hasContent) fitNodesInView(visible, true);
    }, [projectLoaded, size, viewport, nodes, hiddenBatchNodeIds, fitNodesInView]);

    const resetViewport = useCallback(() => {
        fitNodesInView(nodesRef.current.filter((node) => !hiddenBatchNodeIdsRef.current.has(node.id)));
    }, [fitNodesInView]);

    const openNodeSearch = useCallback(() => {
        setPendingCanvasCreate(null);
        setContextMenu(null);
        setFindOpen(true);
    }, []);

    const focusNode = useCallback((node: CanvasNodeData) => {
        setFindOpen(false);
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setHoveredNodeId(null);
        setEditingNodeId(null);
        setDialogNodeId(null);
        fitNodesInView([node]);
    }, [fitNodesInView]);

    const createNode = useCallback(
        (type: CanvasNodeType, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const configMetadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          size: "auto",
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : undefined;
            const newNode = createCanvasNode(type, targetPosition, configMetadata);

            const view = viewportRef.current;
            const left = view.x + newNode.position.x * view.k;
            const top = view.y + newNode.position.y * view.k;
            if (size.width < 768 && (left < 12 || top < 64 || left + newNode.width * view.k > size.width - 12 || top + newNode.height * view.k > size.height - 124)) {
                fitNodesInView([newNode]);
            }
            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type === CanvasNodeType.Text) {
                setDialogNodeId(null);
                setEditingNodeId(newNode.id);
                setEditRequestNonce((value) => value + 1);
            } else if (type !== CanvasNodeType.Audio && type !== CanvasNodeType.Group) {
                setDialogNodeId(newNode.id);
            }
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, fitNodesInView, getCanvasCenter, size.height, size.width],
    );

    const setZoomScale = useCallback(
        (scale: number) => {
            markViewportInteracting();
            const nextScale = Math.min(Math.max(scale, 0.05), 5);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [markViewportInteracting, size.height, size.width],
    );

    const handleViewportChange = useCallback(
        (next: ViewportTransform) => {
            setViewport(next);
            setContextMenu(null);
        },
        [],
    );

    const createAndOpenProject = () => void createProject();

    const deleteCurrentProject = useCallback(() => {
        useCanvasUiStore.getState().setDeleteProjectIds([projectId]);
    }, [projectId]);

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            setContextMenu(null);
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            setPendingCanvasCreate(null);
            if (event.button !== 0) return;
            setDialogNodeId(null);
            setEditingNodeId(null);

            const world = screenToCanvas(event.clientX, event.clientY);
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive: event.shiftKey,
                initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!event.shiftKey) {
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, screenToCanvas],
    );

    const handleCanvasDoubleClick = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>) => {
            if (connectingParamsRef.current || pendingConnectionCreateRef.current) return;
            setPendingCanvasCreate(screenToCanvas(event.clientX, event.clientY));
        },
        [screenToCanvas],
    );

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent, nodeId: string) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        setContextMenu(null);
        setPendingCanvasCreate(null);
        setHoveredNodeId(null);
        setSelectedConnectionId(null);

        const currentSelected = selectedNodeIdsRef.current;
        const currentNodes = nodesRef.current;
        const nextSelected = new Set(currentSelected);

        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) {
                nextSelected.delete(nodeId);
            } else {
                nextSelected.add(nodeId);
            }
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }

        setSelectedNodeIds(nextSelected);
        const dragIds = new Set(nextSelected);
        currentNodes.forEach((node) => {
            if (!nextSelected.has(node.id)) return;
            node.metadata?.batchChildIds?.forEach((childId) => dragIds.add(childId));
            if (node.type === CanvasNodeType.Group) {
                currentNodes.forEach((child) => {
                    if (child.metadata?.groupId === node.id) dragIds.add(child.id);
                });
            }
        });
        dragRef.current = {
            isDraggingNode: true,
            hasMoved: false,
            startX: event.clientX,
            startY: event.clientY,
            lastDx: 0,
            lastDy: 0,
            initialSelectedNodes: currentNodes.filter((node) => dragIds.has(node.id)).map((node) => ({ id: node.id, x: node.position.x, y: node.position.y })),
        };
        historyPausedRef.current = true;
        nodeDraggingRef.current = true;
        setIsNodeDragging(true);
    }, []);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        pendingDragFrameRef.current?.();
        pendingDragFrameRef.current = null;
        if (!dragRef.current.isDraggingNode) return;

        const wasClick = !dragRef.current.hasMoved && dragRef.current.initialSelectedNodes.length === 1;
        const clickedNodeId = dragRef.current.initialSelectedNodes[0]?.id;
        const dx = dragRef.current.lastDx;
        const dy = dragRef.current.lastDy;
        const initialPositions = dragRef.current.initialSelectedNodes;

        historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        setIsNodeDragging(false);
        setDropTargetGroupId(null);
        setAlignmentGuides({});
        if (dragRef.current.hasMoved) {
            const movedIds = new Set(initialPositions.map((item) => item.id));
            const initialById = new Map(initialPositions.map((item) => [item.id, item]));
            setNodes((prev) => {
                const moved = prev.map((node) => {
                    const initial = initialById.get(node.id);
                    return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                });
                const targetGroup = findGroupDropTarget(movedIds, moved);
                if (targetGroup) return snapNodesIntoGroup(movedIds, moved, targetGroup);
                return moved.map((node) => {
                    if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
                    const groupId = findContainingGroupId(node, moved);
                    if (node.metadata?.groupId === groupId) return node;
                    return { ...node, metadata: { ...node.metadata, groupId } };
                });
            });
        }

        dragRef.current.isDraggingNode = false;
        dragRef.current.hasMoved = false;
        dragRef.current.initialSelectedNodes = [];
        if (wasClick && clickedNodeId) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            if (clickedNode?.type === CanvasNodeType.Text) {
                setDialogNodeId((current) => (current === clickedNodeId ? current : null));
            } else if (clickedNode?.type !== CanvasNodeType.Group) {
                setDialogNodeId(clickedNodeId);
            }
        }
    }, []);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            const currentViewport = viewportRef.current;

            if (dragRef.current.isDraggingNode) {
                const dx = (event.clientX - dragRef.current.startX) / currentViewport.k;
                const dy = (event.clientY - dragRef.current.startY) / currentViewport.k;
                const initialPositions = dragRef.current.initialSelectedNodes;
                if (Math.abs(event.clientX - dragRef.current.startX) > 3 || Math.abs(event.clientY - dragRef.current.startY) > 3) {
                    dragRef.current.hasMoved = true;
                }
                if (!dragRef.current.hasMoved) return;

                pendingDragFrameRef.current = () => {
                    const currentNodes = nodesRef.current;
                    const initialById = new Map(initialPositions.map((item) => [item.id, item]));
                    const movingIds = new Set(initialById.keys());
                    const currentById = new Map(currentNodes.map((node) => [node.id, node]));
                    const movingNodes = initialPositions.flatMap((initial) => {
                        const node = currentById.get(initial.id);
                        return node && !hiddenBatchNodeIds.has(node.id) ? [{ id: node.id, width: node.width, height: node.height, position: { x: initial.x, y: initial.y } }] : [];
                    });
                    const snapped = event.altKey ? { dx, dy, guides: {} } : snapCanvasDrag(currentNodes.filter((node) => !movingIds.has(node.id) && !hiddenBatchNodeIds.has(node.id)), movingNodes, dx, dy, currentViewport.k);
                    dragRef.current.lastDx = snapped.dx;
                    dragRef.current.lastDy = snapped.dy;
                    setAlignmentGuides(snapped.guides);

                    const previewNodes = currentNodes.map((node) => {
                        const initial = initialById.get(node.id);
                        return initial ? { ...node, position: { x: initial.x + snapped.dx, y: initial.y + snapped.dy } } : node;
                    });
                    setDropTargetGroupId(findGroupDropTarget(movingIds, previewNodes)?.id || null);

                    setNodes((prev) =>
                        prev.map((node) => {
                            const initial = initialById.get(node.id);
                            return initial ? { ...node, position: { x: initial.x + snapped.dx, y: initial.y + snapped.dy } } : node;
                        }),
                    );
                };
                if (rafRef.current === null) rafRef.current = requestAnimationFrame(() => {
                    const update = pendingDragFrameRef.current;
                    pendingDragFrameRef.current = null;
                    rafRef.current = null;
                    update?.();
                });
                return;
            }

            if (connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            }
        },
        [finishNodeDrag, getConnectionDropTarget, hiddenBatchNodeIds, screenToCanvas],
    );

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;

            if (event.buttons === 0) {
                selectionBoxRef.current = null;
                setSelectionBox(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current
                .filter((node) => !isHiddenBatchChild(node, nodesRef.current))
                .forEach((node) => {
                    const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;

                    if (intersects) nextSelected.add(node.id);
                });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            setSelectedNodeIds(nextSelected);
        },
        [screenToCanvas],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            finishNodeDrag(event.clientX, event.clientY);

            selectionBoxRef.current = null;
            setSelectionBox(null);

            if (pendingConnectionCreateRef.current) return;

            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (dropTarget.isNearNode) {
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                    setPendingConnectionCreate({ connection: currentConnection, position: screenToCanvas(event.clientX, event.clientY) });
                }
            }
        },
        [connectNodes, finishNodeDrag, getConnectionDropTarget, screenToCanvas, setConnecting],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => finishNodeDrag(event.clientX, event.clientY);
        const cancelNodeDrag = () => finishNodeDrag();
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancelNodeDrag);
        window.addEventListener("blur", cancelNodeDrag);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        return () => {
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancelNodeDrag);
            window.removeEventListener("blur", cancelNodeDrag);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
        };
    }, [finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!projectLoaded || event.defaultPrevented || event.isComposing || target?.closest("input, textarea, select, [contenteditable='true'], .ant-modal-root, .ant-popover, .ant-dropdown, .ant-drawer")) return;

            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;

            if (isModifierShortcut && !event.altKey && !event.shiftKey && key === "f") {
                event.preventDefault();
                openNodeSearch();
                return;
            }
            if (target?.closest("[data-canvas-no-zoom]")) return;

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (event.key === "Delete" || event.key === "Backspace") {
                if (selectedNodeIdsRef.current.size) {
                    deleteNodes(new Set(selectedNodeIdsRef.current));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (!isModifierShortcut && !event.altKey) {
                if (key === "n" && !event.shiftKey && !event.repeat && !connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                    event.preventDefault();
                    deselectCanvas();
                    setPendingCanvasCreate(getCanvasCenter());
                    return;
                }
                if (key === "v") {
                    setInteractionMode("select");
                    return;
                }
                if (key === "h") {
                    setInteractionMode("pan");
                    return;
                }
                if (key === "f") {
                    event.preventDefault();
                    resetViewport();
                    return;
                }
            }

            if (event.key === "Escape") {
                setReferenceTargetId(null);
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                setConnecting(null);
                setHoveredNodeId(null);
                setDialogNodeId(null);
                setEditingNodeId(null);
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setPendingConnectionCreate(null);
                setPendingCanvasCreate(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [deleteConnection, deleteNodes, deselectCanvas, getCanvasCenter, openNodeSearch, projectLoaded, redoCanvas, resetViewport, selectedConnectionId, setConnecting, undoCanvas]);

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting({ nodeId, handleType });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting],
    );

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position, resizing = false) => {
        historyPausedRef.current = resizing;
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, width, height, position: position || node.position } : node)));
    }, []);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, []);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content } } : node)));
    }, []);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        const isExpanded = Boolean(nodesRef.current.find((node) => node.id === nodeId)?.metadata?.imageBatchExpanded);
        if (isExpanded) {
            setCollapsingBatchIds((prev) => new Set(prev).add(nodeId));
            window.setTimeout(() => {
                setCollapsingBatchIds((prev) => {
                    const next = new Set(prev);
                    next.delete(nodeId);
                    return next;
                });
            }, 320);
        } else {
            setOpeningBatchIds((prev) => new Set(prev).add(nodeId));
            window.setTimeout(() => {
                setOpeningBatchIds((prev) => {
                    const next = new Set(prev);
                    next.delete(nodeId);
                    return next;
                });
            }, 260);
        }
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                return { ...node, metadata: { ...node.metadata, imageBatchExpanded: !node.metadata?.imageBatchExpanded } };
            }),
        );
    }, []);

    const setBatchPrimary = useCallback((child: CanvasNodeData) => {
        const rootId = child.metadata?.batchRootId;
        if (!rootId || !child.metadata?.content) return;
        setNodes((prev) =>
            prev.map((node) =>
                node.id === rootId
                    ? {
                          ...node,
                          width: child.width,
                          height: child.height,
                          metadata: {
                              ...node.metadata,
                              content: child.metadata?.content,
                              primaryImageId: child.id,
                              naturalWidth: child.metadata?.naturalWidth,
                              naturalHeight: child.metadata?.naturalHeight,
                              freeResize: child.metadata?.freeResize,
                          },
                      }
                    : node,
            ),
        );
    }, []);

    const openTextEditor = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Text) return;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(node.id);
        setEditingNodeId(node.id);
        setEditRequestNonce((value) => value + 1);
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt } } : node)));
    }, []);

    const handleConfigNodeChange = useCallback((nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch) : node)));
    }, []);

    const downloadNodeImage = useCallback((node: CanvasNodeData) => {
        if ((node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) || !node.metadata?.content) return;
        saveAs(node.metadata.content, `canvas-${node.type}-${node.id}.${node.type === CanvasNodeType.Video ? "mp4" : node.type === CanvasNodeType.Audio ? audioExtension(node.metadata.mimeType) : imageExtension(node.metadata.content)}`);
    }, []);

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text) {
                const content = node.metadata?.content?.trim();
                if (!content) return message.error("没有可保存的文本");
                addAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || "画布文本", coverUrl: "", tags: [], source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
                message.success("已加入我的素材");
                return;
            }
            if (node.type === CanvasNodeType.Video) {
                if (!node.metadata?.content) return message.error("没有可保存的视频");
                addAsset({ kind: "video", title: node.metadata?.prompt?.slice(0, 24) || "画布视频", coverUrl: "", tags: [], source: "Canvas", data: { url: node.metadata.content, storageKey: node.metadata.storageKey, width: node.width, height: node.height, bytes: node.metadata.bytes || 0, mimeType: node.metadata.mimeType || "video/mp4" }, metadata: buildAssetGenerationMetadata(node) });
                message.success("已加入我的素材");
                return;
            }
            if (!node.metadata?.content) return message.error("没有可保存的图片");
            const dataUrl = node.metadata.storageKey ? "" : node.metadata.content;
            addAsset({
                kind: "image",
                title: node.metadata?.prompt?.slice(0, 24) || "画布图片",
                coverUrl: node.metadata.content,
                tags: [],
                source: "Canvas",
                data: {
                    dataUrl,
                    storageKey: node.metadata.storageKey,
                    width: node.metadata.naturalWidth || node.width,
                    height: node.metadata.naturalHeight || node.height,
                    bytes: node.metadata.bytes || getDataUrlByteSize(dataUrl),
                    mimeType: node.metadata.mimeType || "image/png",
                },
                metadata: buildAssetGenerationMetadata(node),
            });
            message.success("已加入我的素材");
        },
        [addAsset, message],
    );

    const saveNodeGallery = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) return message.error("没有可保存的图片");
            await addGalleryItem({
                title: node.metadata?.prompt?.slice(0, 24) || node.title || "画布图片",
                url: node.metadata.content,
                storageKey: node.metadata.storageKey,
                width: node.metadata.naturalWidth || node.width,
                height: node.metadata.naturalHeight || node.height,
                bytes: node.metadata.bytes || getDataUrlByteSize(node.metadata.content),
                mimeType: node.metadata.mimeType || "image/png",
                source: "Canvas",
                note: node.metadata?.prompt,
            });
            message.success("已加入画廊");
        },
        [addGalleryItem, message],
    );
    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning("图片节点为空，无法反推提示词");
                return;
            }

            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const configSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Config];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(
                    CanvasNodeType.Text,
                    { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY },
                    { content: IMAGE_PROMPT_REVERSE_PRESET, prompt: IMAGE_PROMPT_REVERSE_PRESET, status: NODE_STATUS_SUCCESS, fontSize: 14 },
                ),
                title: "反推提示词",
            };
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: textNode.position.x + textNode.width + gap + configSpec.width / 2, y: centerY },
                    {
                        generationMode: "text",
                        model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        count: 1,
                        composerContent: `参考图片：@[node:${node.id}]\n任务说明：@[node:${textNode.id}]`,
                    },
                ),
                title: "反推提示词配置",
            };

            setNodes((prev) => [...prev, textNode, configNode]);
            setConnections((prev) => [
                ...prev,
                { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id },
                { id: nanoid(), fromNodeId: textNode.id, toNodeId: configNode.id },
            ]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
            setContextMenu(null);
        },
        [effectiveConfig.model, effectiveConfig.textModel, message],
    );

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect) => {
        if (!node.metadata?.content) return;
        const cropped = await cropDataUrl(node.metadata.content, crop);
        const image = await uploadImage(cropped);
        const width = Math.min(node.width, Math.max(220, image.width));
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Cropped Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width,
            height: width * (image.height / image.width),
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        setCropNodeId(null);
    }, []);

    const splitImageNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageSplitParams) => {
            if (!node.metadata?.content) return;
            setSplitNodeId(null);
            const pieces = await splitDataUrl(node.metadata.content, params);
            const gap = 16;
            const cellWidth = node.width / params.columns;
            const cellHeight = node.height / params.rows;
            const startX = node.position.x + node.width + 96;
            const startY = node.position.y;
            const childNodes = await Promise.all(
                pieces.map(async (piece) => {
                    const image = await uploadImage(piece.dataUrl);
                    const id = nanoid();
                    return {
                        id,
                        type: CanvasNodeType.Image,
                        title: `${node.title || "图片"} ${piece.row + 1}-${piece.column + 1}`,
                        position: { x: startX + piece.column * (cellWidth + gap), y: startY + piece.row * (cellHeight + gap) },
                        width: cellWidth,
                        height: cellHeight,
                        metadata: {
                            ...imageMetadata(image),
                            prompt: node.metadata?.prompt,
                        },
                    } satisfies CanvasNodeData;
                }),
            );
            setNodes((prev) => [...prev, ...childNodes]);
            setConnections((prev) => [...prev, ...childNodes.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
            setSelectedNodeIds(new Set(childNodes.map((child) => child.id)));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            message.success(`已切分为 ${childNodes.length} 个子节点`);
        },
        [message],
    );

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams) => {
        if (!node.metadata?.content) return;
        setUpscaleNodeId(null);
        const upscaled = await upscaleDataUrl(node.metadata.content, params);
        const image = await uploadImage(upscaled);
        const size = fitNodeSize(image.width, image.height);
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Upscaled Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
    }, []);

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, []);

    const startTitleEditing = useCallback(() => {
        setTitleDraft(draftTitle || currentProject?.title || "未命名画布");
        setTitleEditing(true);
    }, [draftTitle, currentProject?.title]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle && nextTitle !== draftTitle) void renameProject(projectId, nextTitle).catch(() => {});
        setTitleEditing(false);
    }, [draftTitle, projectId, renameProject, titleDraft]);

    const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
        if ((event.target as HTMLElement).closest("[data-node-id]")) return;
        event.preventDefault();
        setContextMenu(null);
    }, []);

    useEffect(() => {
        const target = location.state?.nodeId;
        if (!projectLoaded || !target || navigation === "POP" || focusedLocation.current === location.key) return;
        // 首次挂载时尺寸仍是占位值，等观察器量到画布再定位。
        const container = containerRef.current;
        if (!container?.clientWidth || !container.clientHeight || Math.abs(size.width - container.clientWidth) > 1 || Math.abs(size.height - container.clientHeight) > 1) return;
        focusedLocation.current = location.key;
        const node = nodesRef.current.find((item) => item.id === target);
        if (!node) {
            message.warning("未找到对应节点，请刷新画布");
            return;
        }
        const root = node.metadata?.batchRootId;
        if (root && hiddenBatchNodeIdsRef.current.has(node.id)) toggleBatchExpanded(root);
        focusNode(node);
        if (!location.state.queryOriginal || node.metadata?.status === "success") return;
        if (node.type === CanvasNodeType.Image && node.metadata?.imageTask) void resumeImageNodeTask(node);
        else if (node.type === CanvasNodeType.Video && node.metadata?.videoTask) void resumeVideoNodeTask(node);
    }, [location, navigation, projectLoaded, size, toggleBatchExpanded, focusNode, resumeImageNodeTask, resumeVideoNodeTask, message]);

    const captureNodeFrame = async (node: CanvasNodeData, position: VideoFramePosition) => {
        setContextMenu(null);
        try {
            const player = Array.from(containerRef.current?.querySelectorAll<HTMLVideoElement>("[data-video-node-id]") || []).find((video) => video.dataset.videoNodeId === node.id);
            const source = await resolveMediaUrl(node.metadata?.storageKey, node.metadata?.content || "");
            const image = await uploadImage(await captureVideoFrame(source, position, player?.currentTime || 0));
            const size = fitNodeSize(image.width, image.height);
            const id = nanoid();
            const label = position === "first" ? "首帧" : position === "last" ? "尾帧" : "当前帧";
            const imageNode: CanvasNodeData = { id, type: CanvasNodeType.Image, title: `${node.title} · ${label}`, position: findGeneratedNodeSlot(node.id, { x: node.position.x + node.width + 96, y: node.position.y }, size, nodesRef.current, connectionsRef.current), ...size, metadata: imageMetadata(image) };
            setNodes((prev) => [...prev, imageNode]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: id }]);
            setSelectedNodeIds(new Set([id]));
        } catch (error) { message.error(error instanceof Error ? error.message : "截取视频帧失败"); }
    };

    const handleConnectionSelect = useCallback((connectionId: string) => {
        setSelectedConnectionId(connectionId);
        setSelectedNodeIds(new Set());
        setContextMenu(null);
    }, []);

    const handleConnectionContextMenu = useCallback((event: ReactMouseEvent<SVGPathElement>, connectionId: string) => {
        event.preventDefault();
        event.stopPropagation();
        setSelectedConnectionId(connectionId);
        setSelectedNodeIds(new Set());
        setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId });
    }, []);

    const handleNodeHoverStart = useCallback((nodeId: string) => {
        if (nodeDraggingRef.current || viewportInteractingRef.current) return;
        setHoveredNodeId(nodeId);
    }, []);

    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        setHoveredNodeId((current) => (current === nodeId ? null : current));
    }, []);

    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, id: string) => {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId: id });
    }, []);

    const handleToggleDialogById = useCallback((nodeId: string) => {
        setDialogNodeId((current) => (current === nodeId ? null : nodeId));
    }, []);

    const renderConfigNodeContent = useCallback(
        (contentNode: CanvasNodeData, isRunning: boolean, inputs: NodeGenerationInput[]) => (
            <CanvasConfigNodePanel
                node={contentNode}
                isRunning={isRunning}
                inputSummary={getInputSummary(inputs)}
                onConfigChange={handleConfigNodeChange}
                onComposerToggle={() => handleToggleDialogById(contentNode.id)}
                onStop={confirmStopGeneration}
                onGenerate={handleGenerateConfigNode}
            />
        ),
        [confirmStopGeneration, handleConfigNodeChange, handleGenerateConfigNode, handleToggleDialogById],
    );

    const panelNode = dialogNodeId && !selectionBox && !isNodeDragging ? nodeById.get(dialogNodeId) || null : null;
    const panelMentionReferences = useMemo(() => {
        if (!panelNode || panelNode.type === CanvasNodeType.Config || panelNode.type === CanvasNodeType.Group) return EMPTY_MENTION_REFERENCES;
        if (panelNode.type === CanvasNodeType.Text) return mentionReferencesByNodeId.get(panelNode.id) ?? EMPTY_MENTION_REFERENCES;
        return buildNodeMentionReferences(panelNode, nodes, connections);
    }, [connections, mentionReferencesByNodeId, nodes, panelNode]);
    const visibleToolbarNode = referenceTargetId || isNodeDragging || nodeImageSettingsOpen ? null : toolbarNode;
    const pendingConnectionCreateScreenPos = pendingConnectionCreate
        ? { x: viewport.x + pendingConnectionCreate.position.x * viewport.k, y: viewport.y + pendingConnectionCreate.position.y * viewport.k }
        : null;
    const pendingCanvasCreateScreenPos = pendingCanvasCreate
        ? { x: viewport.x + pendingCanvasCreate.x * viewport.k, y: viewport.y + pendingCanvasCreate.y * viewport.k }
        : null;

    const contextNode = contextMenu?.type === "node" ? nodes.find((node) => node.id === contextMenu.nodeId) : undefined;
    if (loadError) return (
        <div className="flex h-full flex-col items-center justify-center gap-4 bg-background px-6 text-center text-foreground">
            <p role="alert">画布打开失败：{loadError}</p>
            <div className="flex gap-2">
                <Button onClick={() => navigate("/canvas", { replace: true })}>返回画布列表</Button>
                <Button type="primary" onClick={() => setLoadAttempt((value) => value + 1)}>重新打开</Button>
            </div>
        </div>
    );
    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <main className="flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <section ref={sectionRef} data-low-zoom={viewport.k < 0.25 ? "true" : undefined} className="relative min-w-0 flex-1 overflow-hidden">
                {journalError && (
                    <div role="alert" className="absolute inset-x-3 top-16 z-40 mx-auto flex w-fit items-center gap-2 rounded-lg bg-card p-2 text-xs text-foreground shadow-sm">
                        任务记录暂不可用，请先核对，不要重复生成。
                        <Button size="small" onClick={() => void flushCanvas(projectId).then(() => setLoadAttempt((value) => value + 1)).catch(() => {})}>重新读取</Button>
                    </div>
                )}
                {findOpen && <CanvasNodeSearch nodes={nodes} hidden={hiddenBatchNodeIds} onPick={focusNode} onClose={() => setFindOpen(false)} />}
                <CanvasTopBar
                    onFindNode={openNodeSearch}
                    title={draftTitle || currentProject?.title || "未命名画布"}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    nodeCount={nodes.length}
                    connectionCount={connections.length}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={() => setTitleEditing(false)}
                    onHome={() => navigate("/")}
                    onProjects={() => navigate("/canvas")}
                    onCreateProject={createAndOpenProject}
                    onClear={() => setClearConfirmOpen(true)}
                    onDeleteProject={deleteCurrentProject}
                    onOpenAssets={() => setAssetPickerOpen(true)}
                    onOpenPoses={() => setPoseLibraryOpen(true)}
                    onImportImage={() => handleUploadRequest()}
                    onExportProject={() => { if (currentProject) void exportCanvas([currentProject]); }}
                    onPromptSelect={insertTextNode}
                />

                {referenceTargetId ? <div className="absolute left-1/2 top-16 z-[100] flex -translate-x-1/2 items-center gap-3 rounded-xl border px-3.5 py-2 text-xs font-medium shadow-md backdrop-blur-md" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                    点击画布节点或组添加参考
                    <button type="button" className="cursor-pointer font-semibold opacity-80 transition-opacity hover:opacity-100" style={{ color: theme.node.activeStroke }} onClick={() => setReferenceTargetId(null)}>完成选择</button>
                </div> : null}
                <InfiniteCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    backgroundMode={backgroundMode}
                    interactionMode={interactionMode}
                    onViewportChange={handleViewportChange}
                    onViewportInteraction={markViewportInteracting}
                    onCanvasMouseDown={handleCanvasMouseDown}
                    onCanvasDoubleClick={handleCanvasDoubleClick}
                    onContextMenu={preventCanvasContextMenu}
                    onDrop={handleDrop}
                >
                    <svg className="pointer-events-none absolute left-0 top-0 h-px w-px overflow-visible" style={{ zIndex: 0 }}>
                        {visibleConnections.map((connection) => {
                                const from = nodeById.get(connection.fromNodeId);
                                const to = nodeById.get(connection.toNodeId);
                                if (!from || !to) return null;

                                return (
                                    <ConnectionPath
                                        key={connection.id}
                                        connection={connection}
                                        from={from}
                                        to={to}
                                        active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                        onSelect={handleConnectionSelect}
                                        onContextMenu={handleConnectionContextMenu}
                                    />
                                );
                            })}
                        {connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                    </svg>

                    {alignmentGuides.x !== undefined ? (
                        <div
                            className="pointer-events-none absolute z-[90]"
                            style={{ left: alignmentGuides.x, top: viewportBounds.top, width: 1 / viewport.k, height: viewportBounds.bottom - viewportBounds.top, background: theme.canvas.selectionStroke }}
                        />
                    ) : null}
                    {alignmentGuides.y !== undefined ? (
                        <div
                            className="pointer-events-none absolute z-[90]"
                            style={{ left: viewportBounds.left, top: alignmentGuides.y, width: viewportBounds.right - viewportBounds.left, height: 1 / viewport.k, background: theme.canvas.selectionStroke }}
                        />
                    ) : null}

                    {visibleNodes.map((node) => (
                        <CanvasNode
                            key={node.id}
                            data={node}
                            onSelectReference={referenceTargetId ? selectReference : undefined}
                            scale={viewport.k}
                            scaleRef={viewportScaleRef}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isConnecting={Boolean(connectingParams)}
                            editRequestNonce={editingNodeId === node.id ? editRequestNonce : 0}
                            batchCount={batchChildCountById.get(node.id) || 0}
                            groupChildCount={groupChildCountById.get(node.id) || 0}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            batchExpanded={Boolean(node.metadata?.imageBatchExpanded)}
                            batchClosing={Boolean(node.metadata?.batchRootId && collapsingBatchIds.has(node.metadata.batchRootId))}
                            batchOpening={openingBatchIds.has(node.id)}
                            batchRecovering={collapsingBatchIds.has(node.id)}
                            batchMotion={batchMotionById.get(node.id)}
                            showImageInfo={showImageInfo}
                            isRunning={node.type === CanvasNodeType.Config && runningNodeId === node.id}
                            configInputs={node.type === CanvasNodeType.Config ? (configInputsById.get(node.id) ?? EMPTY_CONFIG_INPUTS) : EMPTY_CONFIG_INPUTS}
                            mentionReferences={node.type === CanvasNodeType.Text ? (mentionReferencesByNodeId.get(node.id) ?? EMPTY_MENTION_REFERENCES) : EMPTY_MENTION_REFERENCES}
                            onStopGeneration={handleStopNodeGeneration}
                            renderNodeContent={node.type === CanvasNodeType.Config ? renderConfigNodeContent : undefined}
                            onMouseDown={handleNodeMouseDown}
                            onHoverStart={handleNodeHoverStart}
                            onHoverEnd={handleNodeHoverEnd}
                            onConnectStart={handleConnectStart}
                            onResize={handleNodeResize}
                            onContentChange={handleNodeContentChange}
                            onToggleBatch={toggleBatchExpanded}
                            onSetBatchPrimary={setBatchPrimary}
                            onRetry={handleRetryNodeCallback}
                            onGenerateImage={generateImageFromTextNode}
                            onViewImage={setPreviewNodeId}
                            onContextMenu={handleNodeContextMenu}
                        />
                    ))}

                    {selectionBox ? (
                        <div
                            className="pointer-events-none absolute z-[100] border"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                                borderColor: theme.canvas.selectionStroke,
                                background: theme.canvas.selectionFill,
                            }}
                        />
                    ) : null}
                </InfiniteCanvas>

                {!nodes.length && !pendingCanvasCreate && !selectionBox && !contextMenu && (
                    <div className="canvas-viewport-floating pointer-events-none absolute inset-x-3 top-[43%] flex -translate-y-1/2 flex-col items-center gap-4 text-center">
                        <PageSketch icon={MousePointer2} className="h-[clamp(42px,13vh,110px)] [@media(max-height:480px)]:hidden" />
                        <h2 className="text-base font-semibold">
                            双击空白处<span className="hidden md:inline">或按 <kbd className="rounded-md border border-border bg-card px-1.5 text-sm">N</kbd> </span>创建节点
                        </h2>
                        <div className="pointer-events-auto flex flex-wrap justify-center gap-2" data-canvas-no-zoom>
                            <Button icon={<Type className="size-4" />} onClick={() => createNode(CanvasNodeType.Text)}>添加文本</Button>
                            <Button icon={<Upload className="size-4" />} onClick={() => handleUploadRequest()}>上传文件</Button>
                            <Button icon={<FolderOpen className="size-4" />} onClick={() => setAssetPickerOpen(true)}>我的素材</Button>
                        </div>
                    </div>
                )}

                {pendingConnectionCreate && pendingConnectionCreateScreenPos ? (
                    <CanvasCreateMenu
                        position={pendingConnectionCreateScreenPos}
                        containerSize={size}
                        connected
                        onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)}
                        onClose={cancelPendingConnectionCreate}
                    />
                ) : null}
                {pendingCanvasCreate && pendingCanvasCreateScreenPos ? (
                    <CanvasCreateMenu
                        position={pendingCanvasCreateScreenPos}
                        containerSize={size}
                        onCreate={(type) => {
                            createNode(type, pendingCanvasCreate);
                            setPendingCanvasCreate(null);
                        }}
                        onClose={() => setPendingCanvasCreate(null)}
                    />
                ) : null}

                {panelNode && panelNode.type !== CanvasNodeType.Group ? (
                    <DetachedNodePanel
                        node={panelNode}
                        viewport={viewport}
                        containerSize={size}
                        hasHoverToolbar={Boolean(visibleToolbarNode && visibleToolbarNode.id === panelNode.id)}
                    >
                        {panelNode.type === CanvasNodeType.Config ? (
                            <CanvasConfigComposer
                                referenceBar={referenceBarFor(panelNode.id)}
                                value={panelNode.metadata?.composerContent ?? ""}
                                inputs={configInputsById.get(panelNode.id) ?? EMPTY_CONFIG_INPUTS}
                                onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                                onClose={() => setDialogNodeId(null)}
                            />
                        ) : (
                            <CanvasNodePromptPanel
                                referenceBar={referenceBarFor(panelNode.id)}
                                node={panelNode}
                                isRunning={runningNodeId === panelNode.id}
                                mentionReferences={panelMentionReferences}
                                onPromptChange={handleNodePromptChange}
                                onConfigChange={handleConfigNodeChange}
                                onGenerate={handleGenerateNode}
                                onStop={confirmStopGeneration}
                                onImageSettingsOpenChange={setNodeImageSettingsOpen}
                            />
                        )}
                    </DetachedNodePanel>
                ) : null}

                <CanvasNodeHoverToolbar
                    node={visibleToolbarNode}
                    viewport={viewport}
                    containerSize={size}
                    onInfo={(node) => setInfoNodeId(node.id)}
                    onEditText={openTextEditor}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                    onToggleDialog={(node) => setDialogNodeId((current) => (current === node.id ? null : node.id))}
                    onGenerateImage={generateImageFromTextNode}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onDownload={downloadNodeImage}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onSaveGallery={(node) => void saveNodeGallery(node)}
                    onSubmitPrompt={(node) => setSubmissionNodeId(node.id)}
                    onMaskEdit={(node) => setMaskEditNodeId(node.id)}
                    onCrop={(node) => setCropNodeId(node.id)}
                    onSplit={(node) => setSplitNodeId(node.id)}
                    onUpscale={(node) => setUpscaleNodeId(node.id)}
                    onAngle={(node) => setAngleNodeId(node.id)}
                    onViewImage={(node) => setPreviewNodeId(node.id)}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onDelete={(node) => deleteNodes(new Set([node.id]))}
                />

                {isMiniMapOpen ? (
                    <Minimap
                        nodes={nodes}
                        viewport={viewport}
                        viewportSize={size}
                        onViewportChange={handleViewportChange}
                    />
                ) : null}

                <div className={`pointer-events-none absolute inset-x-3 bottom-3 z-50 flex gap-2 sm:inset-x-5 sm:bottom-5 ${size.width < 1020 ? "flex-col items-center" : "items-end"}`}>
                    <div className="pointer-events-auto shrink-0">
                        <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={() => setIsMiniMapOpen((value) => !value)} onOpenImageLogs={() => setImageLogsOpen(true)} />
                    </div>
                    <div className={size.width < 1020 ? "w-full" : "min-w-0 flex-1"}>
                        <CanvasToolbar
                            selectedCount={selectedNodeIds.size}
                            nodeCount={layoutNodeCount}
                            interactionMode={interactionMode}
                            canUndo={historyState.canUndo}
                            canRedo={historyState.canRedo}
                            backgroundMode={backgroundMode}
                            showImageInfo={showImageInfo}
                            onInteractionModeChange={setInteractionMode}
                            onAddImage={() => createNode(CanvasNodeType.Image)}
                            onAddVideo={() => createNode(CanvasNodeType.Video)}
                            onAddAudio={() => createNode(CanvasNodeType.Audio)}
                            onAddText={() => createNode(CanvasNodeType.Text)}
                            onAddConfig={() => createNode(CanvasNodeType.Config)}
                            onAddGroup={() => createNode(CanvasNodeType.Group)}
                            onGroupSelection={groupSelectedNodes}
                            onCompare={comparison.length === 2 ? () => useImageCompare.setState({ images: comparison, open: true }) : undefined}
                            onUndo={undoCanvas}
                            onRedo={redoCanvas}
                            onUpload={() => handleUploadRequest()}
                            onSaveNodeGroup={saveSelectedNodeGroup}
                            onAutoLayout={autoLayoutCanvas}
                            onAlign={alignSelectedCanvasNodes}
                            onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                            onDeselect={deselectCanvas}
                            onBackgroundModeChange={setBackgroundMode}
                            onShowImageInfoChange={setShowImageInfo}
                            onOpenMyAssets={() => {
                                setAssetPickerOpen(true);
                            }}
                        />
                    </div>
                    {size.width > 1270 && <div className="w-[258px] shrink-0" aria-hidden="true" />}
                </div>

                <CanvasLogsModal open={imageLogsOpen} onClose={() => setImageLogsOpen(false)} />

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        image={contextNode?.type === CanvasNodeType.Image && contextNode.metadata?.content ? {
                            title: contextNode.title, url: contextNode.metadata.content, storageKey: contextNode.metadata.storageKey,
                            bytes: contextNode.metadata.bytes, mimeType: contextNode.metadata.mimeType,
                        } : undefined}
                        onUngroup={contextNode?.type === CanvasNodeType.Group ? () => ungroupNode(contextNode.id) : undefined}
                        onCaptureFrame={contextNode?.type === CanvasNodeType.Video && contextNode.metadata?.content ? (position) => void captureNodeFrame(contextNode, position) : undefined}
                        onResumeTask={contextNode?.metadata?.videoTask ? () => { setContextMenu(null); void resumeVideoNodeTask(contextNode); } : undefined}
                        onClose={() => setContextMenu(null)}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                deleteNodes(new Set([contextMenu.nodeId]));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                <input ref={imageInputRef} type="file" accept="image/*,video/*,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" className="hidden" onChange={handleImageInputChange} />

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />
                <CanvasPromptSubmissionModal node={submissionNode} open={Boolean(submissionNode)} onClose={() => setSubmissionNodeId(null)} />

                {cropNode?.metadata?.content ? <CanvasNodeCropDialog dataUrl={cropNode.metadata.content} open={Boolean(cropNode)} onClose={() => setCropNodeId(null)} onConfirm={(crop) => void cropImageNode(cropNode!, crop)} /> : null}

                {maskEditNode?.metadata?.content ? <CanvasNodeMaskEditDialog dataUrl={maskEditNode.metadata.content} open={Boolean(maskEditNode)} onClose={() => setMaskEditNodeId(null)} onConfirm={(payload) => void editImageNode(maskEditNode, payload)} /> : null}

                {splitNode?.metadata?.content ? <CanvasNodeSplitDialog dataUrl={splitNode.metadata.content} open={Boolean(splitNode)} onClose={() => setSplitNodeId(null)} onConfirm={(params) => void splitImageNode(splitNode!, params)} /> : null}

                {upscaleNode?.metadata?.content ? <CanvasNodeUpscaleDialog dataUrl={upscaleNode.metadata.content} open={Boolean(upscaleNode)} onClose={() => setUpscaleNodeId(null)} onConfirm={(params) => void upscaleImageNode(upscaleNode!, params)} /> : null}

                {angleNode?.metadata?.content ? <CanvasNodeAngleDialog dataUrl={angleNode.metadata.content} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void editImageNode(angleNode, params)} /> : null}

                <ImagePreviewModal open={Boolean(previewImage)} src={previewImage} title={previewNode?.title} onClose={() => setPreviewNodeId(null)} />

                <Modal
                    title="清空画布？"
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>取消</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                清空
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">这会删除当前画布上的所有节点和连线。</p>
                </Modal>

                <PoseLibrary canvas open={poseLibraryOpen} onInsert={insertPose} onClose={() => setPoseLibraryOpen(false)} />
                <AssetPickerModal open={assetPickerOpen} allowNodeGroups onInsert={handleAssetInsert} onClose={() => setAssetPickerOpen(false)} />
            </section>
        </main>
    );
}

function DetachedNodePanel({
    node,
    viewport,
    containerSize,
    hasHoverToolbar,
    children,
}: {
    node: CanvasNodeData;
    viewport: ViewportTransform;
    containerSize: { width: number; height: number };
    hasHoverToolbar: boolean;
    children: ReactNode;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const updatePositionRef = useRef<() => void>(() => {});

    const updatePosition = () => {
        const el = panelRef.current;
        if (!el) return;
        const w = el.offsetWidth || Math.min(500, containerSize.width - 24);
        const h = el.offsetHeight || 220;
        const pad = 12;
        const topSafe = 64;
        const bottomSafe = Math.max(topSafe + h, containerSize.height - 80);
        const nodeCenterX = viewport.x + (node.position.x + node.width / 2) * viewport.k;
        const nodeTop = viewport.y + node.position.y * viewport.k;
        const nodeBottom = viewport.y + (node.position.y + node.height) * viewport.k;
        const maxLeft = Math.max(pad, containerSize.width - w - pad);
        const left = Math.min(Math.max(nodeCenterX - w / 2, pad), maxLeft);
        const belowTop = nodeBottom + 12;
        const aboveOffset = hasHoverToolbar ? 68 : 12;
        const aboveTop = nodeTop - aboveOffset - h;
        const top =
            belowTop + h <= bottomSafe
                ? belowTop
                : aboveTop >= topSafe
                  ? aboveTop
                  : Math.max(topSafe, Math.min(bottomSafe - h, belowTop));
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
    };
    updatePositionRef.current = updatePosition;

    useLayoutEffect(() => {
        updatePosition();
    }, [node.id, node.position.x, node.position.y, node.width, node.height, viewport.x, viewport.y, viewport.k, containerSize.width, containerSize.height, hasHoverToolbar]);

    useEffect(() => {
        const el = panelRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => updatePositionRef.current());
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    return (
        <div
            ref={panelRef}
            data-reference-picker-panel
            data-canvas-no-zoom
            className="canvas-viewport-floating absolute z-[70] w-[min(500px,calc(100vw-24px))]"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {children}
        </div>
    );
}

function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

function applyNodeConfigPatch(node: CanvasNodeData, patch: Partial<CanvasNodeData["metadata"]>) {
    const safePatch = patch || {};
    const next = { ...node, metadata: { ...node.metadata, ...safePatch } };
    const spec = node.type === CanvasNodeType.Video ? NODE_DEFAULT_SIZE[CanvasNodeType.Video] : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const size = typeof safePatch.size === "string" && !node.metadata?.content ? nodeSizeFromRatio(safePatch.size, spec.width, spec.height) : null;
    return size && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) ? { ...next, ...size, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } } : next;
}

function buildAssetGenerationMetadata(node: CanvasNodeData) {
    const metadata = node.metadata || {};
    return compactRecord({
        source: "canvas",
        nodeId: node.id,
        prompt: metadata.prompt,
        composerContent: metadata.composerContent,
        model: metadata.model,
        size: metadata.size,
        imageResolution: metadata.imageResolution,
        quality: metadata.quality,
        generationType: metadata.generationType,
        references: metadata.references,
        seconds: metadata.seconds,
        vquality: metadata.vquality,
        generateAudio: metadata.generateAudio,
        watermark: metadata.watermark,
    });
}

function compactRecord(record: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined && value !== null && value !== ""));
}

function getConnectionTargetAnchor(node: CanvasNodeData, current: ConnectionHandle) {
    return {
        x: current.handleType === "source" ? node.position.x : node.position.x + node.width,
        y: node.position.y + node.height / 2,
    };
}

function normalizeConnection(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    const first = nodes.find((node) => node.id === firstNodeId);
    const second = nodes.find((node) => node.id === secondNodeId);
    if (!first || !second || first.id === second.id) return null;
    if (second.type === CanvasNodeType.Group || (first.type === CanvasNodeType.Group && (firstHandleType !== "source" || second.metadata?.groupId === first.id))) return null;
    if (first.type === CanvasNodeType.Config && second.type === CanvasNodeType.Config) return null;
    if (second.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    if (first.type === CanvasNodeType.Config && firstHandleType === "target") return { fromNodeId: second.id, toNodeId: first.id };
    if (first.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    return { fromNodeId: first.id, toNodeId: second.id };
}

function findGroupDropTarget(movedIds: Set<string>, nodes: CanvasNodeData[]) {
    if (nodes.some((node) => movedIds.has(node.id) && node.type === CanvasNodeType.Group)) return null;
    const movingNodes = nodes.filter((node) => movedIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (!movingNodes.length) return null;
    return (
        [...nodes]
            .reverse()
            .find((group) => {
                if (group.type !== CanvasNodeType.Group || movedIds.has(group.id)) return false;
                return movingNodes.some((node) => {
                    const centerX = node.position.x + node.width / 2;
                    const centerY = node.position.y + node.height / 2;
                    return centerX >= group.position.x && centerX <= group.position.x + group.width && centerY >= group.position.y && centerY <= group.position.y + group.height;
                });
            }) || null
    );
}

function snapNodesIntoGroup(movedIds: Set<string>, nodes: CanvasNodeData[], group: CanvasNodeData) {
    const movingNodes = nodes.filter((node) => movedIds.has(node.id) && node.type !== CanvasNodeType.Group);
    if (!movingNodes.length) return nodes;
    const pad = 24;
    const bounds = groupNodeBounds(movingNodes);
    const left = group.position.x + pad;
    const top = group.position.y + pad;
    const right = group.position.x + group.width - pad;
    const bottom = group.position.y + group.height - pad;
    const dx = bounds.right - bounds.left > right - left ? left - bounds.left : bounds.left < left ? left - bounds.left : bounds.right > right ? right - bounds.right : 0;
    const dy = bounds.bottom - bounds.top > bottom - top ? top - bounds.top : bounds.top < top ? top - bounds.top : bounds.bottom > bottom ? bottom - bounds.bottom : 0;
    return nodes.map((node) => {
        if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
        return { ...node, position: { x: node.position.x + dx, y: node.position.y + dy }, metadata: { ...node.metadata, groupId: group.id } };
    });
}

function groupNodeBounds(nodes: CanvasNodeData[]) {
    return nodes.reduce(
        (acc, node) => ({
            left: Math.min(acc.left, node.position.x),
            top: Math.min(acc.top, node.position.y),
            right: Math.max(acc.right, node.position.x + node.width),
            bottom: Math.max(acc.bottom, node.position.y + node.height),
        }),
        { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
}

function findContainingGroupId(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    const centerX = node.position.x + node.width / 2;
    const centerY = node.position.y + node.height / 2;
    return (
        [...nodes]
            .reverse()
            .find((group) => group.type === CanvasNodeType.Group && group.id !== node.id && centerX >= group.position.x && centerX <= group.position.x + group.width && centerY >= group.position.y && centerY <= group.position.y + group.height)?.id || undefined
    );
}

function getInputSummary(inputs: NodeGenerationInput[]) {
    return {
        textCount: inputs.filter((input) => input.type === "text").length,
        imageCount: inputs.filter((input) => input.type === "image").length,
        videoCount: inputs.filter((input) => input.type === "video").length,
        audioCount: inputs.filter((input) => input.type === "audio").length,
    };
}

function isHiddenBatchChild(node: CanvasNodeData, nodes: CanvasNodeData[], collapsingBatchIds?: Set<string>) {
    const root = findBatchRootForChild(node, nodes);
    if (!root) return false;
    const rootId = root.id;
    if (root && collapsingBatchIds?.has(rootId)) return false;
    return Boolean(root && !root.metadata?.imageBatchExpanded);
}

function applyCanvasNodePositions(nodes: CanvasNodeData[], positions: Map<string, Position>) {
    const childOffsets = new Map<string, Position>();
    nodes.forEach((node) => {
        const next = positions.get(node.id);
        if (!next) return;
        const offset = { x: next.x - node.position.x, y: next.y - node.position.y };
        node.metadata?.batchChildIds?.forEach((childId) => childOffsets.set(childId, offset));
    });
    return nodes.map((node) => {
        const position = positions.get(node.id);
        if (position) return { ...node, position };
        const offset = childOffsets.get(node.id);
        return offset ? { ...node, position: { x: node.position.x + offset.x, y: node.position.y + offset.y } } : node;
    });
}
