import { useCallback, useEffect, useRef, useState } from "react";
import type { ImageRetryEvent } from "@/services/api/image";
import { BuiltinRequestError, clearSavedBuiltinTask, waitBuiltinImages, type BuiltinImageTask } from "@/services/api/builtin";
import { requestVideoGeneration, storeGeneratedVideo, waitForVideoGenerationTask, type VideoGenerationTask } from "@/services/api/video";
import { type AiConfig, useEffectiveConfig } from "@/stores/use-config-store";
import { uploadImage } from "@/services/image-storage";
import { fitNodeSize } from "../utils/canvas-node-size";
import { App } from "antd";
import { NODE_DEFAULT_SIZE, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT, NODE_STATUS_IDLE, NODE_STATUS_LOADING, NODE_STATUS_SUCCESS, NODE_STATUS_ERROR } from "../constants";
import { hydrateNodeGenerationContext } from "../components/canvas-node-generation";
import { useCanvasStore } from "../stores/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "../types";
import { imageMetadata, videoMetadata } from "../utils/canvas-media";
import { clearGenerationRetryState, isGenerationCanceled } from "../utils/canvas-generation-tasks";
import type { CanvasGraph } from "./use-canvas-graph";

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

export function useCanvasTasks(graph: CanvasGraph, projectId: string) {
    const { nodes, nodesRef, connectionsRef, projectLoaded, setNodes } = graph;
    const { modal } = App.useApp();
    const effectiveConfig = useEffectiveConfig();
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());

    const abortGenerations = useCallback((ids?: Set<string>) => {
        generationRequestsRef.current.forEach((request, id) => {
            if (ids && !ids.has(id)) return;
            request.controller.abort();
            generationRequestsRef.current.delete(id);
        });
        setRunningNodeId((current) => !ids || (current && ids.has(current)) ? null : current);
    }, []);

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController()) => {
        const previous = generationRequestsRef.current.get(targetNodeId);
        if (previous?.controller !== controller) previous?.controller.abort();
        generationRequestsRef.current.set(targetNodeId, { targetNodeId, originNodeId, runningNodeId: runningId, controller });
        return controller;
    }, []);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        const request = generationRequestsRef.current.get(targetNodeId);
        if (request?.controller === controller) {
            generationRequestsRef.current.delete(targetNodeId);
        }
    }, []);

    const markImageRetry = useCallback((nodeId: string, event: ImageRetryEvent) => {
        setNodes((prev) =>
            prev.map((node) =>
                node.id === nodeId && node.metadata?.status === NODE_STATUS_LOADING
                    ? {
                          ...node,
                          metadata: {
                              ...node.metadata,
                              status: NODE_STATUS_LOADING,
                              retryCount: event.retryCount,
                              isRetrying: true,
                              retryMessage: event.message,
                              errorDetails: undefined,
                          },
                      }
                    : node,
            ),
        );
    }, []);

    const persistNodeTask = useCallback((nodeId: string, patch: Pick<CanvasNodeMetadata, "imageTask" | "videoTask">) => {
        setNodes((prev) => prev.map((node) => node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node));
    }, []);

    const imageTaskOptions = useCallback((nodeId: string) => ({
        task: nodesRef.current.find((node) => node.id === nodeId)?.metadata?.imageTask,
        taskKey: `${projectId}:${nodeId}`,
        onTask: (imageTask: BuiltinImageTask | undefined) => persistNodeTask(nodeId, { imageTask }),
    }), [persistNodeTask, projectId]);

    const stopGenerationByTargetId = useCallback((targetNodeId: string) => {
        const request = generationRequestsRef.current.get(targetNodeId);
        if (!request) return;
        request.controller.abort();
        generationRequestsRef.current.delete(targetNodeId);
        setNodes((prev) =>
            prev.map((node) =>
                node.id === targetNodeId && node.metadata?.status === NODE_STATUS_LOADING
                    ? { ...node, metadata: { ...clearGenerationRetryState(node.metadata), status: NODE_STATUS_ERROR, errorDetails: "已暂停生成，可点击重试继续。" } }
                    : node,
            ),
        );
    }, []);

    const stopGenerationByRunningId = useCallback((runningId: string) => {
        const affectedNodeIds = new Set<string>();
        generationRequestsRef.current.forEach((request) => {
            if (request.runningNodeId !== runningId) return;
            request.controller.abort();
            generationRequestsRef.current.delete(request.targetNodeId);
            affectedNodeIds.add(request.targetNodeId);
            affectedNodeIds.add(request.originNodeId);
        });
        setRunningNodeId((current) => (current === runningId ? null : current));
        if (!affectedNodeIds.size) return;
        setNodes((prev) =>
            prev.map((node) =>
                affectedNodeIds.has(node.id) && node.metadata?.status === NODE_STATUS_LOADING
                    ? {
                          ...node,
                          metadata: {
                              ...clearGenerationRetryState(node.metadata),
                              status: node.type === CanvasNodeType.Image ? NODE_STATUS_ERROR : NODE_STATUS_IDLE,
                              errorDetails: node.type === CanvasNodeType.Image ? "已暂停生成，可点击重试继续。" : undefined,
                          },
                      }
                    : node,
            ),
        );
    }, []);

    const confirmStopGeneration = useCallback(
        (nodeId: string) => {
            modal.confirm({
                title: "停止生成？",
                content: "当前生成请求会被中断，已经生成完成的内容会保留。",
                okText: "停止",
                cancelText: "继续生成",
                okButtonProps: { danger: true },
                onOk: () => stopGenerationByRunningId(nodeId),
            });
        },
        [modal, stopGenerationByRunningId],
    );

    useEffect(() => {
        const { imagePreviews, setImagePreview } = useCanvasStore.getState();
        nodes.forEach((node) => { if (imagePreviews[node.id] && node.metadata?.status === "success" && node.metadata.content) setImagePreview(node.id); });
    }, [nodes]);

    const completeVideoNodeTask = useCallback(async (nodeId: string, generationConfig: AiConfig, signal: AbortSignal, input: { task?: VideoGenerationTask; context?: Awaited<ReturnType<typeof hydrateNodeGenerationContext>> }) => {
        const onTask = (videoTask: VideoGenerationTask) => persistNodeTask(nodeId, { videoTask });
        const result = input.task
            ? await waitForVideoGenerationTask(generationConfig, input.task, { signal })
            : await requestVideoGeneration(generationConfig, input.context!.prompt, input.context!.referenceImages, input.context!.referenceVideos, input.context!.referenceAudios, { signal, onTask });
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        const video = await storeGeneratedVideo(result);
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        setNodes((prev) => prev.map((node) => {
            if (node.id !== nodeId) return node;
            const size = fitNodeSize(video.width || node.width, video.height || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
            return { ...node, ...size, position: { x: node.position.x + (node.width - size.width) / 2, y: node.position.y + (node.height - size.height) / 2 }, metadata: { ...node.metadata, ...videoMetadata(video), videoTask: undefined, errorDetails: undefined, retryMessage: undefined } };
        }));
    }, [persistNodeTask]);

    const resumeVideoNodeTask = useCallback(async (node: CanvasNodeData) => {
        const task = node.metadata?.videoTask;
        if (!task || generationRequestsRef.current.has(node.id)) return;
        const controller = startGenerationRequest(node.id, node.id);
        setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item));
        try {
            await completeVideoNodeTask(node.id, effectiveConfig, controller.signal, { task });
        } catch (error) {
            if (!isGenerationCanceled(error)) {
                setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, videoTask: error instanceof Error && error.cause === "video_task_failed" ? undefined : item.metadata?.videoTask, errorDetails: error instanceof Error ? error.message : "视频任务查询失败" } } : item));
            }
        } finally { finishGenerationRequest(node.id, controller); }
    }, [completeVideoNodeTask, effectiveConfig, finishGenerationRequest, projectId, startGenerationRequest]);

    useEffect(() => {
        if (!projectLoaded) return;
        nodes.filter((node) => node.type === CanvasNodeType.Video && node.metadata?.videoTask && node.metadata.status === NODE_STATUS_LOADING).forEach((node) => void resumeVideoNodeTask(node));
    }, [nodes, projectLoaded, resumeVideoNodeTask]);

    const resumeImageNodeTask = useCallback(async (node: CanvasNodeData) => {
        const task = node.metadata?.imageTask;
        if (!task || generationRequestsRef.current.has(node.id)) return;
        const controller = startGenerationRequest(node.id, node.id);
        setNodes((prev) => prev.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item));
        try {
            const image = (await waitBuiltinImages(task, { signal: controller.signal, resume: true }))[0];
            const uploaded = await uploadImage(image.dataUrl);
            if (controller.signal.aborted) return;
            const size = fitNodeSize(uploaded.width, uploaded.height, NODE_DEFAULT_SIZE[CanvasNodeType.Image].width, NODE_DEFAULT_SIZE[CanvasNodeType.Image].height);
            setNodes((prev) => {
                const rootId = node.metadata?.batchRootId;
                const root = prev.find((item) => item.id === rootId);
                const sourceId = connectionsRef.current.find((connection) => connection.toNodeId === (rootId || node.id))?.fromNodeId;
                return prev.map((item) => {
                    if (item.id === node.id || (item.id === rootId && !root?.metadata?.primaryImageId)) {
                        const center = { x: item.position.x + item.width / 2, y: item.position.y + item.height / 2 };
                        return { ...item, ...size, position: { x: center.x - size.width / 2, y: center.y - size.height / 2 }, metadata: { ...clearGenerationRetryState(item.metadata), ...imageMetadata(uploaded), errorDetails: undefined, ...(item.id === rootId ? { primaryImageId: node.id } : {}) } };
                    }
                    if (item.id === sourceId && item.type === CanvasNodeType.Config) return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } };
                    return item;
                });
            });
        } catch (error) {
            if (!isGenerationCanceled(error)) {
                if (error instanceof BuiltinRequestError && error.code === "task_failed") await clearSavedBuiltinTask(`${projectId}:${node.id}`);
                setNodes((prev) => {
                    const rootId = node.metadata?.batchRootId;
                    const root = prev.find((item) => item.id === rootId);
                    const children = prev.filter((item) => root?.metadata?.batchChildIds?.includes(item.id));
                    const allFinished = children.every((item) => item.id === node.id || item.metadata?.status !== NODE_STATUS_LOADING);
                    const anySucceeded = children.some((item) => item.metadata?.status === NODE_STATUS_SUCCESS);
                    return prev.map((item) => {
                        if (item.id === node.id) return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, imageTask: error instanceof BuiltinRequestError && error.code === "task_failed" ? undefined : item.metadata?.imageTask, errorDetails: error instanceof Error ? error.message : "图片任务查询失败" } };
                        if (item.id === rootId && allFinished) return { ...item, metadata: { ...item.metadata, status: anySucceeded ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: anySucceeded ? undefined : "全部图片任务查询失败" } };
                        return item;
                    });
                });
            }
        } finally { finishGenerationRequest(node.id, controller); }
    }, [finishGenerationRequest, projectId, startGenerationRequest]);

    useEffect(() => {
        if (!projectLoaded) return;
        nodes.filter((node) => node.type === CanvasNodeType.Image && node.metadata?.imageTask && node.metadata.status === NODE_STATUS_LOADING).forEach((node) => void resumeImageNodeTask(node));
    }, [nodes, projectLoaded, resumeImageNodeTask]);

    const handleStopNodeGeneration = useCallback(
        (target: CanvasNodeData) => {
            if (target.metadata?.isBatchRoot) {
                const request = generationRequestsRef.current.get(target.id);
                stopGenerationByRunningId(request?.runningNodeId || target.id);
                return;
            }
            stopGenerationByTargetId(target.id);
        },
        [stopGenerationByRunningId, stopGenerationByTargetId],
    );

    return {
        runningNodeId, setRunningNodeId, startGenerationRequest, finishGenerationRequest, markImageRetry,
        imageTaskOptions, stopGenerationByTargetId, handleStopNodeGeneration, confirmStopGeneration,
        completeVideoNodeTask, resumeImageNodeTask, resumeVideoNodeTask, abortGenerations,
    };
}
