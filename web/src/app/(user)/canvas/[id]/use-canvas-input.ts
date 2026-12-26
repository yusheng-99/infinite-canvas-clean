import { useCallback, useEffect, useRef, useState, type ChangeEvent as ReactChangeEvent, type DragEvent as ReactDragEvent, type RefObject } from "react";
import { uploadImage } from "@/services/image-storage";
import { POSE_DRAG_TYPE, poseImageUrl, readPoseDrop, type PoseSelection } from "@/services/api/poses";
import { uploadMediaFile } from "@/services/file-storage";
import { nanoid } from "nanoid";
import { readImageMeta } from "@/lib/image-utils";
import { fitNodeSize } from "../utils/canvas-node-size";
import { App } from "antd";
import { NODE_DEFAULT_SIZE, createCanvasNode, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT, NODE_STATUS_SUCCESS } from "../constants";
import type { InsertAssetPayload } from "../components/asset-picker-modal";
import { createCanvasNodeGroup, instantiateCanvasNodeGroup } from "../utils/canvas-node-group";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeGroupData, type Position, type ViewportTransform } from "../types";
import { imageMetadata, videoMetadata, audioMetadata, hydrateCanvasImages } from "../utils/canvas-media";
import type { CanvasGraph } from "./use-canvas-graph";

type CanvasInputOptions = {
    getCanvasCenter: () => Position;
    screenToCanvas: (x: number, y: number) => Position;
    viewportRef: RefObject<ViewportTransform>;
    stopGenerationByTargetId: (id: string) => void;
};

export function useCanvasInput(graph: CanvasGraph, options: CanvasInputOptions) {
    const { nodesRef, connectionsRef, selectedNodeIdsRef, projectLoaded, setNodes, setConnections,
        setDialogNodeId, setContextMenu, setSelectedNodeIds, setSelectedConnectionId } = graph;
    const { getCanvasCenter, screenToCanvas, viewportRef, stopGenerationByTargetId } = options;
    const { message } = App.useApp();
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position } | null>(null);
    const clipboardRef = useRef<(CanvasNodeGroupData & { token: string; anchor?: Position; repeats: number }) | null>(null);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [poseLibraryOpen, setPoseLibraryOpen] = useState(false);
    const copySelectedNodes = useCallback(() => {
        const group = createCanvasNodeGroup(nodesRef.current, connectionsRef.current, selectedNodeIdsRef.current);
        const copiedIds = new Set(group.nodes.map((node) => node.id));
        if (group.nodes.length) clipboardRef.current = { ...group, token: nanoid(), repeats: 0, connections: connectionsRef.current.filter((connection) => copiedIds.has(connection.toNodeId)).map((connection) => ({ ...connection })) };
    }, []);

    const pasteCopiedNodes = useCallback(() => {
        const clipboard = clipboardRef.current;
        if (!clipboard?.nodes.length) return false;
        const anchor = getCanvasCenter();
        const repeats = clipboard.anchor?.x === anchor.x && clipboard.anchor.y === anchor.y ? clipboard.repeats + 1 : 0;
        clipboard.anchor = anchor;
        clipboard.repeats = repeats;
        const offset = ((repeats % 7) * 24) / Math.max(0.05, viewportRef.current.k);
        const next = instantiateCanvasNodeGroup(clipboard, { x: anchor.x + offset, y: anchor.y + offset }, true, true);
        const existingIds = new Set([...nodesRef.current, ...next.nodes].map((node) => node.id));
        setNodes((prev) => [...prev, ...next.nodes]);
        setConnections((prev) => [...prev, ...next.connections.filter((connection) => existingIds.has(connection.fromNodeId))]);
        setSelectedNodeIds(new Set(next.nodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(next.nodes[0]?.type === CanvasNodeType.Group ? null : next.nodes[0]?.id || null);
        return true;
    }, [getCanvasCenter]);

    const replacements = useRef(new Map<string, File>());
    const importFile = useCallback(async (file: File, position: Position, targetId?: string) => {
        if (targetId) replacements.current.set(targetId, file);
        try {
            const { type, size, metadata } = await readCanvasFile(file);
            const id = targetId || nanoid();
            const { width, height } = size;
            const centered = { x: position.x - width / 2, y: position.y - height / 2 };
            if (targetId) {
                if (replacements.current.get(id) !== file || !nodesRef.current.some((node) => node.id === id)) return;
                stopGenerationByTargetId(id);
                setNodes((prev) => prev.map((node) => {
                    if (node.id !== id) return node;
                    const old = node.metadata;
                    // 替换素材不能继承旧任务编号、批量关系或生成状态。
                    return {
                        ...node, type, title: file.name, width, height,
                        position: { x: node.position.x + (node.width - width) / 2, y: node.position.y + (node.height - height) / 2 },
                        metadata: { ...metadata, groupId: old?.groupId, prompt: old?.prompt, composerContent: old?.composerContent },
                    };
                }));
            } else {
                setNodes((prev) => [...prev, { id, type, title: file.name, width, height, position: centered, metadata }]);
            }
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Audio) setDialogNodeId(id);
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材上传失败，请重新选择文件");
        } finally {
            if (targetId && replacements.current.get(targetId) === file) replacements.current.delete(targetId);
        }
    }, [message, stopGenerationByTargetId]);

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const node = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || "剪切板文本",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter],
    );

    useEffect(() => {
        if (!projectLoaded) return;
        const marker = "application/x-infinite-canvas-nodes";
        const ignored = (event: ClipboardEvent) => event.defaultPrevented || (event.target instanceof Element && event.target.closest(
            "input, textarea, select, [contenteditable='true'], .ant-modal-root, .ant-popover, .ant-dropdown, .ant-drawer, [data-canvas-no-zoom]",
        ));
        const copy = (event: ClipboardEvent) => {
            if (ignored(event) || !selectedNodeIdsRef.current.size || window.getSelection()?.toString()) return;
            copySelectedNodes();
            const group = clipboardRef.current;
            if (!group) return;
            event.preventDefault();
            // 只给系统剪贴板一个本页标记和可读文本，不暴露节点元数据或本地文件标识。
            try {
                event.clipboardData?.setData("text/plain", group.nodes.map((node) => node.type === CanvasNodeType.Text ? node.metadata?.content || node.title : node.title).join("\n"));
                event.clipboardData?.setData(marker, group.token);
            } catch {
                message.warning("系统剪贴板不可用，节点已在此画布内复制");
            }
        };
        const paste = (event: ClipboardEvent) => {
            if (ignored(event)) return;
            event.preventDefault();
            try {
                const data = event.clipboardData;
                if (!data || !data.types.length) {
                    if (!pasteCopiedNodes()) message.warning("剪贴板不可用，请先复制图片、文本或节点");
                    return;
                }
                if (clipboardRef.current && data.getData(marker) === clipboardRef.current.token && pasteCopiedNodes()) return;
                const image = Array.from(data.files).find((file) => file.type.startsWith("image/"));
                if (image) {
                    void importFile(image, getCanvasCenter()).then((added) => { if (added) message.success("已从剪贴板添加图片"); });
                } else if (createTextNodeFromClipboard(data.getData("text/plain"))) {
                    message.success("已从剪贴板添加文本");
                } else {
                    message.warning("剪贴板里没有可用的图片或文本");
                }
            } catch {
                if (!pasteCopiedNodes()) message.warning("无法读取剪贴板，请检查浏览器权限");
            }
        };
        window.addEventListener("copy", copy);
        window.addEventListener("paste", paste);
        return () => {
            window.removeEventListener("copy", copy);
            window.removeEventListener("paste", paste);
        };
    }, [copySelectedNodes, importFile, createTextNodeFromClipboard, getCanvasCenter, message, pasteCopiedNodes, projectLoaded]);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position) => {
        uploadTargetRef.current = { nodeId, position };
        imageInputRef.current?.click();
    }, []);

    const handleImageInputChange = useCallback((event: ReactChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        const target = uploadTargetRef.current;
        uploadTargetRef.current = null;
        event.target.value = "";
        if (file && isMediaFile(file)) void importFile(file, target?.position || getCanvasCenter(), target?.nodeId);
    }, [importFile, getCanvasCenter]);

    const insertAssetImage = useCallback(
        async (image: { dataUrl: string; storageKey?: string; prompt: string; poseOnly?: boolean }, position?: Position) => {
            const storedImage = image.storageKey ? { url: image.dataUrl, storageKey: image.storageKey, width: 1, height: 1, bytes: 0, mimeType: "image/png" } : await uploadImage(image.dataUrl);
            const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
            const isPose = image.poseOnly !== undefined;
            const edge = isPose ? NODE_DEFAULT_SIZE[CanvasNodeType.Image].width : undefined;
            const config = fitNodeSize(meta.width, meta.height, edge, edge);
            const center = position || getCanvasCenter();
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const node: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: image.prompt.slice(0, 32) || "Generated Image",
                position: { x: center.x - config.width / 2, y: center.y - config.height / 2 },
                width: config.width,
                height: config.height,
                metadata: { ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }), prompt: image.prompt, poseOnly: image.poseOnly },
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(isPose ? null : id);
        },
        [getCanvasCenter],
    );

    const insertPose = useCallback((pose: PoseSelection, position?: Position) => {
        return insertAssetImage({ dataUrl: poseImageUrl(pose.id, pose.depth), prompt: pose.title, poseOnly: pose.poseOnly }, position);
    }, [insertAssetImage]);

    const handleDrop = useCallback(async (event: ReactDragEvent<HTMLDivElement>) => {
        event.preventDefault();
        const position = screenToCanvas(event.clientX, event.clientY);
        const pose = event.dataTransfer.getData(POSE_DRAG_TYPE);
        if (pose) {
            try {
                await insertPose(readPoseDrop(pose), position);
                setPoseLibraryOpen(false);
            } catch {
                message.error("动作插入失败，请检查本地动作库");
            }
            return;
        }
        const file = Array.from(event.dataTransfer.files).find(isMediaFile);
        if (file) void importFile(file, position);
    }, [insertPose, importFile, screenToCanvas, message]);

    const insertTextNode = useCallback(
        (text: string) => {
            const center = getCanvasCenter();
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: text, status: NODE_STATUS_SUCCESS }),
                title: text.slice(0, 32) || "文本",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [getCanvasCenter],
    );

    const handleAssetInsert = useCallback(
        async (payload: InsertAssetPayload) => {
            if (payload.kind === "text") {
                insertTextNode(payload.content);
            } else if (payload.kind === "node-group") {
                const next = instantiateCanvasNodeGroup({ nodes: await hydrateCanvasImages(payload.nodes), connections: payload.connections }, getCanvasCenter());
                setNodes((prev) => [...prev, ...next.nodes]);
                setConnections((prev) => [...prev, ...next.connections]);
                setSelectedNodeIds(new Set(next.nodes.map((node) => node.id)));
                setSelectedConnectionId(null);
                setDialogNodeId(next.nodes[0]?.id || null);
            } else if (payload.kind === "video") {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const center = getCanvasCenter();
                const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const nextSize = fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                setNodes((prev) => [...prev, { id, type: CanvasNodeType.Video, title: payload.title, position: { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2 }, width: nextSize.width, height: nextSize.height, metadata: { content: payload.url, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS, naturalWidth: payload.width, naturalHeight: payload.height } }]);
                setSelectedNodeIds(new Set([id]));
            } else {
                await insertAssetImage({ prompt: payload.prompt || payload.title, dataUrl: payload.dataUrl, storageKey: payload.storageKey });
            }
            setAssetPickerOpen(false);
        },
        [getCanvasCenter, insertAssetImage, insertTextNode],
    );

    return {
        handleAssetInsert, handleDrop, handleImageInputChange, handleUploadRequest, imageInputRef,
        insertTextNode, assetPickerOpen, setAssetPickerOpen, insertPose, poseLibraryOpen, setPoseLibraryOpen,
    };
}

function isMediaFile(file: File) {
    return file.type.startsWith("image/") || file.type.startsWith("video/") || isAudioFile(file);
}

async function readCanvasFile(file: File) {
    if (isAudioFile(file)) {
        const audio = await uploadMediaFile(file, "audio");
        return { type: CanvasNodeType.Audio, size: NODE_DEFAULT_SIZE[CanvasNodeType.Audio], metadata: audioMetadata(audio) };
    }
    if (file.type.startsWith("video/")) {
        const video = await uploadMediaFile(file, "video");
        const size = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
        return { type: CanvasNodeType.Video, size, metadata: videoMetadata(video) };
    }
    const image = await uploadImage(file);
    return { type: CanvasNodeType.Image, size: fitNodeSize(image.width, image.height), metadata: imageMetadata(image) };
}

function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name);
}
