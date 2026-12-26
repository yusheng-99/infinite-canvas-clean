import { useCallback, useState } from "react";
import { requestEdit, requestGeneration, requestImageQuestion, type ImageRetryEvent } from "@/services/api/image";
import { BuiltinRequestError } from "@/services/api/builtin";
import { requestAudioGeneration, storeGeneratedAudio } from "@/services/api/audio";
import { type AiConfig, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { uploadImage } from "@/services/image-storage";
import { nanoid } from "nanoid";
import { playImageSuccessSound } from "@/lib/image-success-sound";
import { fitNodeSize, nodeSizeFromRatio } from "../utils/canvas-node-size";
import { App } from "antd";
import { NODE_DEFAULT_SIZE, createCanvasNode, getNodeSpec, NODE_STATUS_IDLE, NODE_STATUS_LOADING, NODE_STATUS_SUCCESS, NODE_STATUS_ERROR } from "../constants";
import type { CanvasImageAngleParams } from "../components/canvas-node-angle-dialog";
import type { CanvasImageMaskEditPayload } from "../components/canvas-node-mask-edit-dialog";
import { buildNodeGenerationContext, buildNodeResponseMessages, hydrateNodeGenerationContext } from "../components/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "../components/canvas-node-prompt-panel";
import { useCanvasStore } from "../stores/use-canvas-store";
import { buildGenerationConfig, reuseGenerationNode, textGenerationCount } from "../utils/canvas-generation-settings";
import { CanvasNodeType, type CanvasNodeData } from "../types";
import type { ReferenceImage } from "@/types/image";
import { findGeneratedNodeSlot } from "../utils/canvas-layout";
import { imageMetadata, audioMetadata } from "../utils/canvas-media";
import {
    buildAngleLabel,
    buildAnglePrompt,
    buildAudioGenerationMetadata,
    buildImageGenerationMetadata,
    clearGenerationRetryState,
    createBatchGate,
    findIncomingBatchRoot,
    findRetrySourceNode,
    generationReferenceUrls,
    getGenerationCount,
    isGenerationCanceled,
    resolveMetadataReferences,
    sourceNodeReferenceImages,
} from "../utils/canvas-generation-tasks";
import type { CanvasGraph } from "./use-canvas-graph";
import { useCanvasTasks } from "./use-canvas-tasks";

export function useCanvasGeneration(graph: CanvasGraph, projectId: string) {
    const { nodesRef, connectionsRef, setNodes, setConnections, setSelectedNodeIds, setSelectedConnectionId, setDialogNodeId } = graph;
    const { message } = App.useApp();
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const {
        runningNodeId, setRunningNodeId, startGenerationRequest, finishGenerationRequest, markImageRetry,
        imageTaskOptions, stopGenerationByTargetId, handleStopNodeGeneration, confirmStopGeneration,
        completeVideoNodeTask, resumeImageNodeTask, resumeVideoNodeTask, abortGenerations,
    } = useCanvasTasks(graph, projectId);

    const editImageNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageMaskEditPayload | CanvasImageAngleParams) => {
            const metadata = node.metadata;
            if (!metadata?.content) return;
            const masked = "maskDataUrl" in params;
            const config = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (masked) config.size = metadata.size || "auto";
            if (!isAiConfigReady(config, config.model)) {
                openConfigDialog(true);
                return;
            }
            const childId = nanoid();
            const { width, height } = masked ? node : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = masked ? params.prompt.trim().slice(0, 32) || "局部编辑结果" : buildAngleLabel(params);
            const prompt = masked ? `只修改蒙版透明区域，其他区域保持不变。${params.prompt.trim()}` : buildAnglePrompt(params);
            const source = { id: node.id, name: `${node.title || node.id}.png`, type: metadata.mimeType || "image/png", dataUrl: metadata.content, storageKey: metadata.storageKey };
            const mask = masked ? { id: `${node.id}-mask`, name: "mask.png", type: "image/png", dataUrl: params.maskDataUrl } : undefined;
            const generation = buildImageGenerationMetadata("edit", config, 1, [source]);
            if (masked) setMaskEditNodeId(null);
            else setAngleNodeId(null);
            setRunningNodeId(childId);
            setNodes((prev) => [...prev, {
                id: childId, type: CanvasNodeType.Image, title, width, height,
                position: findGeneratedNodeSlot(node.id, { x: node.position.x + node.width + 96, y: node.position.y }, { width, height }, prev, connectionsRef.current),
                metadata: { prompt, status: NODE_STATUS_LOADING, ...generation },
            }]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const [image] = await requestEdit(config, prompt, [source], mask, {
                    ...imageTaskOptions(childId), signal: controller.signal,
                    onRetry: (event) => markImageRetry(childId, event),
                    onPreview: (preview) => useCanvasStore.getState().setImagePreview(childId, preview),
                });
                controller.signal.throwIfAborted();
                const uploaded = await uploadImage(image.dataUrl);
                controller.signal.throwIfAborted();
                const size = fitNodeSize(uploaded.width, uploaded.height, width, height);
                setNodes((prev) => prev.map((item) => item.id === childId
                    ? { ...item, ...size, metadata: { ...clearGenerationRetryState(item.metadata), ...imageMetadata(uploaded) } }
                    : item));
            } catch (error) {
                if (isGenerationCanceled(error) || controller.signal.aborted) return;
                const errorDetails = error instanceof Error ? error.message : masked ? "局部修改失败" : "生成失败";
                if (masked) message.error(errorDetails);
                setNodes((prev) => prev.map((item) => item.id === childId
                    ? { ...item, metadata: { ...clearGenerationRetryState(item.metadata), status: NODE_STATUS_ERROR, errorDetails } }
                    : item));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId((current) => current === childId ? null : current);
            }
        },
        [effectiveConfig, imageTaskOptions, finishGenerationRequest, isAiConfigReady, markImageRetry, message, openConfigDialog, startGenerationRequest],
    );

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => {
            const sourceNode = nodesRef.current.find((node) => node.id === nodeId);
            const baseGenerationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            const isPausedImageRetry = mode === "image" && sourceNode?.type === CanvasNodeType.Image && !sourceNode.metadata?.content && sourceNode.metadata?.status === NODE_STATUS_ERROR && !sourceNode.metadata?.isBatchRoot && !sourceNode.metadata?.batchRootId;
            const generationConfig = isPausedImageRetry ? { ...baseGenerationConfig, count: "1" } : baseGenerationConfig;
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }

            setRunningNodeId(nodeId);
            const runController = startGenerationRequest(nodeId, nodeId, nodeId);
            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, generationStartedAt: Date.now(), retryMessage: "准备生成请求", isRetrying: undefined, errorDetails: undefined } } : node)));
            const overwriteExisting = generationConfig.nodeRegenerateBehavior === "overwrite";
            const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
            const editingTextNode = mode === "text" && Boolean(sourceTextContent);
            let generationContext: Awaited<ReturnType<typeof hydrateNodeGenerationContext>>;
            let inheritedBatchRoot: CanvasNodeData | null = null;
            let inheritedReferenceImages: ReferenceImage[] | undefined;
            let upstreamEditReferenceImages: ReferenceImage[] | undefined;
            let effectivePrompt = "";
            let inheritedBatchGenerationConfig: AiConfig | null = null;
            try {
                inheritedBatchRoot =
                    mode === "image" && sourceNode?.type === CanvasNodeType.Image && !sourceNode.metadata?.content
                        ? findIncomingBatchRoot(sourceNode.id, nodesRef.current, connectionsRef.current)
                        : null;
                inheritedBatchGenerationConfig =
                    inheritedBatchRoot && sourceNode
                        ? { ...generationConfig, model: effectiveConfig.imageModel || effectiveConfig.model, count: "1" }
                        : null;
                const resolvedInheritedReferences = inheritedBatchRoot && sourceNode?.metadata?.generationType === "edit" ? await resolveMetadataReferences(sourceNode.metadata) : undefined;
                if (resolvedInheritedReferences === null) throw new Error("参考图片已丢失，无法继续生成");
                inheritedReferenceImages = resolvedInheritedReferences;
                const upstreamEditSource = sourceNode?.metadata?.upstreamEditSourceId ? nodesRef.current.find((node) => node.id === sourceNode.metadata?.upstreamEditSourceId) || null : null;
                upstreamEditReferenceImages = upstreamEditSource ? sourceNodeReferenceImages(upstreamEditSource) : undefined;
                generationContext = inheritedBatchRoot
                    ? {
                          prompt: sourceNode?.metadata?.prompt || inheritedBatchRoot.metadata?.prompt || prompt,
                          referenceImages: [],
                          referenceVideos: [],
                          referenceAudios: [],
                          textCount: 0,
                          imageCount: 0,
                          videoCount: 0,
                          audioCount: 0,
                      }
                    : await hydrateNodeGenerationContext(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, editingTextNode ? `请根据要求修改以下文本。\n\n原文：\n${sourceTextContent}\n\n修改要求：\n${prompt}` : prompt));
                effectivePrompt = generationContext.prompt.trim();
            } catch (error) {
                const errorDetails = error instanceof Error ? error.message : "准备生成失败";
                message.error(errorDetails);
                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails, isRetrying: undefined, retryMessage: undefined } } : node)));
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId((current) => current === nodeId ? null : current);
                return;
            }
            if (runController.signal.aborted) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId((current) => current === nodeId ? null : current);
                return;
            }
            const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image && !editingTextNode;
            if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId((current) => current === nodeId ? null : current);
                return;
            }
            let pendingChildIds: string[] = [];
            if (markSourceStatus) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: sourceNode?.type === CanvasNodeType.Config ? { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } : { ...node.metadata, prompt, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)));

            try {
                if (mode === "image") {
                    const requestGenerationConfig = inheritedBatchGenerationConfig || generationConfig;
                    const count = getGenerationCount(requestGenerationConfig.count);
                    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                    const reuseImageNode = reuseGenerationNode(sourceNode, "image", generationConfig.nodeRegenerateBehavior);
                    const sourceReference = isImageNode && (!overwriteExisting || sourceNode.metadata?.poseOnly !== undefined)
                        ? sourceNodeReferenceImages(sourceNode) : [];
                    const referenceImages = upstreamEditReferenceImages ?? inheritedReferenceImages ?? [...new Map([...sourceReference, ...generationContext.referenceImages].map((image) => [image.id, image])).values()];
                    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                    const generationMetadata = buildImageGenerationMetadata(generationType, requestGenerationConfig, count, referenceImages);
                    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                    const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const gap = 96;
                    const rowGap = 36;
                    const rootId = reuseImageNode ? nodeId : nanoid();
                    const childIds = count > 1 ? Array.from({ length: count }, () => nanoid()) : [];
                    const targetIds = count > 1 ? childIds : [rootId];
                    pendingChildIds = [rootId, ...childIds];
                    const rootSize = { width: reuseImageNode ? sourceNode?.width || imageConfig.width : imageConfig.width, height: reuseImageNode ? sourceNode?.height || imageConfig.height : imageConfig.height };
                    const childRows = Math.ceil(childIds.length / 2);
                    const batchSize = childIds.length
                        ? { width: rootSize.width + 120 + Math.min(2, childIds.length) * imageConfig.width + (childIds.length > 1 ? 36 : 0), height: Math.max(rootSize.height, childRows * imageConfig.height + Math.max(0, childRows - 1) * rowGap) }
                        : rootSize;
                    const defaultRootPosition = { x: parentPosition.x + parentConfig.width + gap, y: parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2 };
                    const rootPosition = reuseImageNode ? parentPosition : findGeneratedNodeSlot(nodeId, defaultRootPosition, batchSize, nodesRef.current, connectionsRef.current);
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: rootPosition,
                        width: rootSize.width,
                        height: rootSize.height,
                        metadata: {
                            primaryImageId: undefined,
                            content: undefined,
                            storageKey: undefined,
                            naturalWidth: undefined,
                            naturalHeight: undefined,
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            retryCount: undefined,
                            isBatchRoot: count > 1,
                            batchChildIds: count > 1 ? childIds : undefined,
                            batchUsesReferenceImages: referenceImages.length > 0,
                            ...generationMetadata,
                            imageBatchExpanded: count > 1 ? true : undefined,
                        },
                    };
                    const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
                        id,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: {
                            x: rootNode.position.x + rootNode.width + 120 + (index % 2) * (imageConfig.width + 36),
                            y: rootNode.position.y + Math.floor(index / 2) * (imageConfig.height + rowGap),
                        },
                        width: imageConfig.width,
                        height: imageConfig.height,
                        metadata: { prompt: effectivePrompt, status: NODE_STATUS_LOADING, batchRootId: count > 1 ? rootId : undefined, ...generationMetadata },
                    }));
                    const batchConnections = [...(reuseImageNode ? [] : [{ id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]), ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: rootId, toNodeId: childId }))];

                    setNodes((prev) => [
                        ...prev.map((node) =>
                            node.id === nodeId
                                ? isConfigNode
                                    ? {
                                          ...node,
                                          metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined },
                                      }
                                    : reuseImageNode
                                      ? {
                                            ...node,
                                            position: rootNode.position,
                                            width: rootNode.width,
                                            height: rootNode.height,
                                            title: rootNode.title,
                                            metadata: { ...node.metadata, ...rootNode.metadata, errorDetails: undefined },
                                        }
                                      : isImageNode
                                        ? {
                                              ...node,
                                              metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined },
                                          }
                                        : {
                                              ...node,
                                              type: CanvasNodeType.Text,
                                              title: prompt.slice(0, 32) || "Prompt",
                                              width: parentConfig.width,
                                              height: parentConfig.height,
                                              metadata: { ...node.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
                                          }
                                : reuseImageNode && node.metadata?.batchRootId === nodeId
                                  ? { ...node, metadata: { ...node.metadata, batchRootId: undefined } }
                                  : node,
                        ),
                        ...(reuseImageNode ? [] : [rootNode]),
                        ...childNodes,
                    ]);
                    setConnections((prev) => [...prev, ...batchConnections]);
                    setSelectedNodeIds(new Set([nodeId]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(nodeId);

                    if (count > 1) startGenerationRequest(rootId, nodeId, nodeId, runController);
                    let hasSuccess = false;
                    let hasFailure = false;
                    let uncertainMessage = "";
                    let firstFailure = "";
                    const nextBatchSlot = createBatchGate();
                    await Promise.all(
                        targetIds.map(async (targetId) => {
                            const targetController = targetId === nodeId ? runController : startGenerationRequest(targetId, nodeId, nodeId);
                            const abortTarget = () => targetController.abort();
                            if (targetController !== runController) {
                                if (runController.signal.aborted) targetController.abort();
                                runController.signal.addEventListener("abort", abortTarget, { once: true });
                            }
                            const handleRetry = (event: ImageRetryEvent) => {
                                markImageRetry(targetId, event);
                                if (count > 1) markImageRetry(rootId, event);
                            };
                            try {
                                await nextBatchSlot(targetController.signal);
                                setNodes((prev) => prev.map((node) => (node.id === targetId || (count > 1 && node.id === rootId) ? { ...node, metadata: { ...node.metadata, retryMessage: "请求已发送，等待接口返回", isRetrying: undefined } } : node)));
                                const image = referenceImages.length
                                    ? await requestEdit({ ...requestGenerationConfig, count: "1" }, effectivePrompt, referenceImages, undefined, { ...imageTaskOptions(targetId), signal: targetController.signal, onRetry: handleRetry, onPreview: (preview) => useCanvasStore.getState().setImagePreview(targetId, preview) }).then((items) => items[0])
                                    : await requestGeneration({ ...requestGenerationConfig, count: "1" }, effectivePrompt, { ...imageTaskOptions(targetId), signal: targetController.signal, onRetry: handleRetry, onPreview: (preview) => useCanvasStore.getState().setImagePreview(targetId, preview) }).then((items) => items[0]);
                                const uploaded = await uploadImage(image.dataUrl);
                                const imageSize = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                                setNodes((prev) => {
                                    const root = prev.find((node) => node.id === rootId);
                                    return prev.map((node) => {
                                        if (node.id !== targetId && node.id !== rootId) return node;
                                        const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                                        if (node.id === rootId && (targetId === rootId || !root?.metadata?.primaryImageId))
                                            return {
                                                ...node,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                width: imageSize.width,
                                                height: imageSize.height,
                                                metadata: { ...clearGenerationRetryState(node.metadata), ...imageMetadata(uploaded), primaryImageId: targetId },
                                            };
                                        if (node.id === targetId)
                                            return {
                                                ...node,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                width: imageSize.width,
                                                height: imageSize.height,
                                                metadata: { ...clearGenerationRetryState(node.metadata), ...imageMetadata(uploaded), upstreamEditSourceId: sourceNode?.metadata?.upstreamEditSourceId },
                                            };
                                        return node;
                                    });
                                });
                                hasSuccess = true;
                                playImageSuccessSound(effectiveConfig);
                                if (isConfigNode) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                                return true;
                            } catch (error) {
                                if (isGenerationCanceled(error)) {
                                    setNodes((prev) => prev.map((node) => (node.id === targetId && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...clearGenerationRetryState(node.metadata), status: NODE_STATUS_ERROR, errorDetails: "已暂停生成，可点击重试继续。" } } : node)));
                                    return false;
                                }
                                const errorDetails = error instanceof Error ? error.message : "生成失败";
                                hasFailure = true;
                                if (error instanceof BuiltinRequestError) firstFailure ||= error.message;
                                if (error instanceof BuiltinRequestError && error.code === "submission_uncertain") uncertainMessage ||= error.message;
                                setNodes((prev) => prev.map((node) => (node.id === targetId ? { ...node, metadata: { ...clearGenerationRetryState(node.metadata), status: NODE_STATUS_ERROR, errorDetails } } : node)));
                            } finally {
                                if (targetController !== runController) runController.signal.removeEventListener("abort", abortTarget);
                                finishGenerationRequest(targetId, targetController);
                            }
                            return false;
                        }),
                    );
                    if (count > 1) finishGenerationRequest(rootId, runController);
                    if (runController.signal.aborted) {
                        setNodes((prev) => prev.map((node) => (node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...clearGenerationRetryState(node.metadata), status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        return;
                    }
                    const batchError = uncertainMessage || (hasSuccess ? "部分图片生成失败" : firstFailure || "全部图片生成失败");
                    if (hasFailure) message.error(batchError);
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId && isConfigNode
                                ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : batchError, isRetrying: undefined, retryMessage: undefined } }
                                : node.id === nodeId && reuseImageNode
                                  ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : batchError, isRetrying: undefined, retryMessage: undefined } }
                                  : node.id === rootId && !hasSuccess
                                    ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails: batchError, isRetrying: undefined, retryMessage: undefined } }
                                    : reuseImageNode && node.metadata?.batchRootId === nodeId
                                  ? { ...node, metadata: { ...node.metadata, batchRootId: undefined } }
                                  : node,
                        ),
                    );
                    return;
                }

                if (mode === "video") {
                    const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                    const reuseVideoNode = reuseGenerationNode(sourceNode, "video", generationConfig.nodeRegenerateBehavior);
                    const videoId = reuseVideoNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const videoNode: CanvasNodeData = {
                        id: videoId,
                        type: CanvasNodeType.Video,
                        title: effectivePrompt.slice(0, 32) || "Generated Video",
                        position: reuseVideoNode ? sourceNode!.position : findGeneratedNodeSlot(nodeId, { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y }, spec, nodesRef.current, connectionsRef.current),
                        width: reuseVideoNode ? sourceNode!.width : spec.width,
                        height: reuseVideoNode ? sourceNode!.height : spec.height,
                        metadata: { groupId: reuseVideoNode ? sourceNode?.metadata?.groupId : undefined, prompt: effectivePrompt, generationStartedAt: Date.now(), status: NODE_STATUS_LOADING, model: generationConfig.model, size: generationConfig.size, seconds: generationConfig.videoSeconds, vquality: generationConfig.vquality, generateAudio: generationConfig.videoGenerateAudio, watermark: generationConfig.videoWatermark, references: generationReferenceUrls(generationContext) },
                    };
                    pendingChildIds = [videoId];
                    setNodes((prev) => (reuseVideoNode ? prev.map((node) => (node.id === nodeId ? { ...node, ...videoNode } : node)) : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode]));
                    if (!reuseVideoNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: videoId }]);
                    const controller = startGenerationRequest(videoId, nodeId, nodeId, runController);
                    try {
                        await completeVideoNodeTask(videoId, generationConfig, controller.signal, { context: { ...generationContext, prompt: effectivePrompt } });
                    } finally {
                        finishGenerationRequest(videoId, controller);
                    }
                    return;
                }

                if (mode === "audio") {
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    const reuseAudioNode = reuseGenerationNode(sourceNode, "audio", generationConfig.nodeRegenerateBehavior);
                    const audioId = reuseAudioNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const audioNode: CanvasNodeData = {
                        id: audioId,
                        type: CanvasNodeType.Audio,
                        title: effectivePrompt.slice(0, 32) || "Generated Audio",
                        position: reuseAudioNode ? sourceNode!.position : findGeneratedNodeSlot(nodeId, { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 }, spec, nodesRef.current, connectionsRef.current),
                        width: reuseAudioNode ? sourceNode!.width : spec.width,
                        height: reuseAudioNode ? sourceNode!.height : spec.height,
                        metadata: { groupId: reuseAudioNode ? sourceNode?.metadata?.groupId : undefined, prompt: effectivePrompt, generationStartedAt: Date.now(), status: NODE_STATUS_LOADING, ...buildAudioGenerationMetadata(generationConfig) },
                    };
                    pendingChildIds = [audioId];
                    setNodes((prev) => (reuseAudioNode ? prev.map((node) => (node.id === nodeId ? { ...node, ...audioNode } : node)) : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode]));
                    if (!reuseAudioNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId }]);
                    const controller = startGenerationRequest(audioId, nodeId, nodeId, runController);
                    try {
                        const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, effectivePrompt, { signal: controller.signal }), generationConfig.audioFormat);
                        setNodes((prev) => prev.map((node) => (node.id === audioId ? { ...node, metadata: { ...node.metadata, ...audioMetadata(audio), prompt: effectivePrompt, ...buildAudioGenerationMetadata(generationConfig) } } : node)));
                    } finally {
                        finishGenerationRequest(audioId, controller);
                    }
                    return;
                }

                let streamed = "";
                const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                const textCount = textGenerationCount(generationConfig.textCount);
                const reuseTextNode = reuseGenerationNode(sourceNode, "text", generationConfig.nodeRegenerateBehavior);
                const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : CanvasNodeType.Text];
                const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                const childIds = Array.from({ length: textCount }, (_, index) => reuseTextNode && index === 0 ? nodeId : nanoid());
                pendingChildIds = childIds;
                if (childIds.some((id) => id !== nodeId)) {
                    const textBatchHeight = textCount * textConfig.height + Math.max(0, textCount - 1) * 36;
                    const textSlot = findGeneratedNodeSlot(nodeId, { x: parentPosition.x + parentConfig.width + 96, y: parentPosition.y + parentConfig.height / 2 - textBatchHeight / 2 }, { width: textConfig.width, height: textBatchHeight }, nodesRef.current, connectionsRef.current);
                    const childNodes: CanvasNodeData[] = childIds.filter((id) => id !== nodeId).map((id, index) => ({
                        id,
                        type: CanvasNodeType.Text,
                        title: effectivePrompt.slice(0, 32) || "Generated Text",
                        position: {
                            x: textSlot.x,
                            y: textSlot.y + index * (textConfig.height + 36),
                        },
                        width: textConfig.width,
                        height: textConfig.height,
                        metadata: { prompt: effectivePrompt, model: generationConfig.model, textCount, generationStartedAt: Date.now(), status: NODE_STATUS_LOADING, fontSize: 14 },
                    }));
                    setNodes((prev) => [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: isConfigNode || reuseTextNode ? NODE_STATUS_LOADING : NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)), ...childNodes]);
                    setConnections((prev) => [...prev, ...childIds.filter((id) => id !== nodeId).map((childId) => ({ id: nanoid(), fromNodeId: nodeId, toNodeId: childId }))]);
                }

                const controller = runController;
                const textTargetIds = childIds.length ? childIds : [nodeId];
                textTargetIds.forEach((targetNodeId) => startGenerationRequest(targetNodeId, nodeId, nodeId, controller));
                const answers = await Promise.all(
                    textTargetIds.map((targetNodeId) => {
                        let localStreamed = "";
                        return requestImageQuestion(generationConfig, buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }), (text) => {
                            localStreamed = text;
                            streamed = text;
                            setNodes((prev) => prev.map((node) => (node.id === targetNodeId ? { ...node, type: CanvasNodeType.Text, metadata: { ...node.metadata, content: text, status: NODE_STATUS_LOADING } } : node)));
                        }, { signal: controller.signal }).then((answer) => ({ nodeId: targetNodeId, content: answer || localStreamed })).finally(() => finishGenerationRequest(targetNodeId, controller));
                    }),
                );
                if (controller.signal.aborted) return;
                const answerByNodeId = new Map(answers.map((item) => [item.nodeId, item.content]));
                setNodes((prev) =>
                    prev.map((node) =>
                        childIds.includes(node.id)
                            ? { ...node, metadata: { ...node.metadata, content: answerByNodeId.get(node.id) || streamed, prompt: effectivePrompt, model: generationConfig.model, textCount, status: NODE_STATUS_SUCCESS } }
                            : node.id === nodeId && isConfigNode
                              ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } }
                              : node.id === nodeId && !editingTextNode
                                ? { ...node, type: CanvasNodeType.Text, title: prompt.slice(0, 32) || "Generated Text", metadata: { ...node.metadata, content: answerByNodeId.get(node.id) || streamed, status: NODE_STATUS_SUCCESS } }
                                : node,
                    ),
                );
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : "生成失败";
                message.error(errorDetails);
                setNodes((prev) =>
                    prev.map((node) => (node.id === nodeId || pendingChildIds.includes(node.id) ? (node.id === nodeId && !markSourceStatus && !pendingChildIds.includes(node.id) ? node : { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, videoTask: error instanceof Error && error.cause === "video_task_failed" ? undefined : node.metadata?.videoTask, errorDetails } }) : node)),
                );
            } finally {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId((current) => current === nodeId ? null : current);
            }
        },
        [completeVideoNodeTask, imageTaskOptions, resumeImageNodeTask, effectiveConfig, finishGenerationRequest, projectId, isAiConfigReady, markImageRetry, message, openConfigDialog, startGenerationRequest],
    );
    const handleRetryNode = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Image && node.metadata?.imageTask) { await resumeImageNodeTask(node); return; }
            if (node.type === CanvasNodeType.Video && node.metadata?.videoTask) { await resumeVideoNodeTask(node); return; }
            const sourceNode = findRetrySourceNode(node.id, nodesRef.current, connectionsRef.current) || node;
            const batchRoot = node.metadata?.batchRootId ? nodesRef.current.find((item) => item.id === node.metadata?.batchRootId) : null;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? { ...batchRoot?.metadata, ...node.metadata } : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...effectiveConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality,
                          size: savedImageMetadata.size || effectiveConfig.size,
                          imageResolution: savedImageMetadata.imageResolution || effectiveConfig.imageResolution,
                          background: savedImageMetadata.background ?? effectiveConfig.background,
                          count: "1",
                      }
                    : { ...buildGenerationConfig(effectiveConfig, sourceNode, node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true);
                return;
            }

            const retrySourcePrompt = sourceNode.type === CanvasNodeType.Config ? sourceNode.metadata?.composerContent || "" : sourceNode.metadata?.prompt || node.metadata?.prompt || "";
            const context = hasSavedImageMetadata ? null : await hydrateNodeGenerationContext(buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, retrySourcePrompt));
            const prompt = (savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt) {
                message.warning("找不到提示词，无法重试");
                return;
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const upstreamEditSource = savedImageMetadata?.upstreamEditSourceId ? nodesRef.current.find((item) => item.id === savedImageMetadata.upstreamEditSourceId) || null : null;
            const savedReferenceImages = hasSavedImageMetadata && savedImageMetadata ? await resolveMetadataReferences(savedImageMetadata) : undefined;
            const retryReferenceImages =
                hasSavedImageMetadata && savedImageMetadata ? savedReferenceImages ?? (useReferenceImages ? sourceNodeReferenceImages(upstreamEditSource || batchRoot || sourceNode) : []) : useReferenceImages ? (context?.referenceImages.length ? context.referenceImages : sourceNodeReferenceImages(batchRoot || sourceNode)) : [];
            if (useReferenceImages && !retryReferenceImages) {
                message.error("参考图片已丢失，无法继续重试");
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: "参考图片已丢失，无法继续重试" } } : item)));
                return;
            }
            const retryImages = retryReferenceImages || [];
            const batchRetryChildIds =
                node.type === CanvasNodeType.Image && node.metadata?.isBatchRoot
                    ? (node.metadata.batchChildIds || []).filter((id) => nodesRef.current.some((item) => item.id === id))
                    : [];

            if (batchRetryChildIds.length > 0) {
                const batchCount = batchRetryChildIds.length;
                const batchConfig = { ...generationConfig, count: "1" };
                const generationMetadata = buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, batchCount, retryImages);
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const controller = startGenerationRequest(node.id, sourceNode.id, node.id);
                setRunningNodeId(node.id);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id || batchRetryChildIds.includes(item.id)
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      ...generationMetadata,
                                      status: NODE_STATUS_LOADING,
                                      errorDetails: undefined,
                                      retryCount: undefined,
                                      isRetrying: undefined,
                                      retryMessage: undefined,
                                  },
                              }
                            : item,
                    ),
                );

                let hasSuccess = false;
                let hasFailure = false;
                let uncertainMessage = "";
                let firstFailure = "";
                try {
                    const nextBatchSlot = createBatchGate();
                    await Promise.all(
                        batchRetryChildIds.map(async (targetId) => {
                            const targetController = startGenerationRequest(targetId, sourceNode.id, node.id);
                            const abortTarget = () => targetController.abort();
                            if (controller.signal.aborted) targetController.abort();
                            controller.signal.addEventListener("abort", abortTarget, { once: true });
                            const handleRetry = (event: ImageRetryEvent) => {
                                markImageRetry(targetId, event);
                                markImageRetry(node.id, event);
                            };
                            try {
                                await nextBatchSlot(targetController.signal);
                                const image = useReferenceImages
                                    ? await requestEdit(batchConfig, prompt, retryImages, undefined, { ...imageTaskOptions(targetId), signal: targetController.signal, onRetry: handleRetry, onPreview: (preview) => useCanvasStore.getState().setImagePreview(targetId, preview) }).then((items) => items[0])
                                    : await requestGeneration(batchConfig, prompt, { ...imageTaskOptions(targetId), signal: targetController.signal, onRetry: handleRetry, onPreview: (preview) => useCanvasStore.getState().setImagePreview(targetId, preview) }).then((items) => items[0]);
                                const uploadedImage = await uploadImage(image.dataUrl);
                                const imageSize = fitNodeSize(uploadedImage.width, uploadedImage.height, imageConfig.width, imageConfig.height);
                                setNodes((prev) => {
                                    const root = prev.find((item) => item.id === node.id);
                                    return prev.map((item) => {
                                        if (item.id !== targetId && item.id !== node.id) return item;
                                        const center = { x: item.position.x + item.width / 2, y: item.position.y + item.height / 2 };
                                        if (item.id === node.id && (!root?.metadata?.primaryImageId || root.metadata.primaryImageId === targetId))
                                            return {
                                                ...item,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                width: imageSize.width,
                                                height: imageSize.height,
                                                metadata: { ...clearGenerationRetryState(item.metadata), ...imageMetadata(uploadedImage), ...generationMetadata, primaryImageId: targetId, isBatchRoot: true, batchChildIds: batchRetryChildIds },
                                            };
                                        if (item.id === targetId)
                                            return {
                                                ...item,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                width: imageSize.width,
                                                height: imageSize.height,
                                                metadata: { ...clearGenerationRetryState(item.metadata), ...imageMetadata(uploadedImage), ...generationMetadata, batchRootId: node.id },
                                            };
                                        return item;
                                    });
                                });
                                hasSuccess = true;
                                playImageSuccessSound(effectiveConfig);
                            } catch (error) {
                                if (isGenerationCanceled(error)) return;
                                hasFailure = true;
                                if (error instanceof BuiltinRequestError) firstFailure ||= error.message;
                                if (error instanceof BuiltinRequestError && error.code === "submission_uncertain") uncertainMessage ||= error.message;
                                const errorDetails = error instanceof Error ? error.message : "生成失败";
                                setNodes((prev) => prev.map((item) => (item.id === targetId ? { ...item, metadata: { ...clearGenerationRetryState(item.metadata), status: NODE_STATUS_ERROR, errorDetails } } : item)));
                            } finally {
                                controller.signal.removeEventListener("abort", abortTarget);
                                finishGenerationRequest(targetId, targetController);
                            }
                        }),
                    );
                    if (controller.signal.aborted) return;
                    const batchError = uncertainMessage || (hasSuccess ? "部分图片生成失败" : firstFailure || "全部图片生成失败");
                    if (hasFailure) message.error(batchError);
                    setNodes((prev) =>
                        prev.map((item) =>
                            item.id === node.id
                                ? { ...item, metadata: { ...clearGenerationRetryState(item.metadata), status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : batchError } }
                                : item,
                        ),
                    );
                } finally {
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => current === node.id ? null : current);
                }
                return;
            }

            setRunningNodeId(node.id);
            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, generationStartedAt: Date.now(), status: NODE_STATUS_LOADING, retryCount: undefined, errorDetails: undefined } } : item)));
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id);

            try {
                if (node.type === CanvasNodeType.Text) {
                    if (!context) return;
                    let streamed = "";
                    const answer = await requestImageQuestion(generationConfig, buildNodeResponseMessages({ ...context, prompt }), (text) => {
                        streamed = text;
                        setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: text, status: NODE_STATUS_LOADING } } : item)));
                    }, { signal: controller.signal });
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: answer || streamed, prompt, status: NODE_STATUS_SUCCESS } } : item)));
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    await completeVideoNodeTask(node.id, generationConfig, controller.signal, { context: { ...context!, prompt, referenceImages: retryImages } });
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, prompt, { signal: controller.signal }), generationConfig.audioFormat);
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, ...audioMetadata(audio), prompt, ...buildAudioGenerationMetadata(generationConfig) } } : item)));
                    return;
                }

                const image = useReferenceImages
                    ? await requestEdit(generationConfig, prompt, retryImages, undefined, { ...imageTaskOptions(node.id), signal: controller.signal, onRetry: (event) => markImageRetry(node.id, event), onPreview: (preview) => useCanvasStore.getState().setImagePreview(node.id, preview) }).then((items) => items[0])
                    : await requestGeneration(generationConfig, prompt, { ...imageTaskOptions(node.id), signal: controller.signal, onRetry: (event) => markImageRetry(node.id, event), onPreview: (preview) => useCanvasStore.getState().setImagePreview(node.id, preview) }).then((items) => items[0]);
                const uploadedImage = await uploadImage(image.dataUrl);
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const imageSize = fitNodeSize(uploadedImage.width, uploadedImage.height, imageConfig.width, imageConfig.height);
                const generationMetadata = buildImageGenerationMetadata(
                    useReferenceImages ? "edit" : "generation", generationConfig, generationType ? savedImageMetadata?.count || 1 : 1, retryImages,
                );
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  type: CanvasNodeType.Image,
                                  width: imageSize.width,
                                  height: imageSize.height,
                                  metadata: { ...clearGenerationRetryState(item.metadata), ...imageMetadata(uploadedImage), prompt, ...generationMetadata },
                              }
                            : item,
                    ),
                );
                playImageSuccessSound(effectiveConfig);
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : "生成失败";
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...clearGenerationRetryState(item.metadata), status: NODE_STATUS_ERROR, videoTask: error instanceof Error && error.cause === "video_task_failed" ? undefined : item.metadata?.videoTask, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(node.id, controller);
                setRunningNodeId((current) => current === node.id ? null : current);
            }
        },
        [completeVideoNodeTask, imageTaskOptions, resumeImageNodeTask, effectiveConfig, finishGenerationRequest, projectId, isAiConfigReady, markImageRetry, message, openConfigDialog, resumeVideoNodeTask, startGenerationRequest],
    );

    const generateImageFromTextNode = useCallback(
        (node: CanvasNodeData) => {
            const prompt = (node.metadata?.content || node.metadata?.prompt || "").trim();
            if (!prompt) {
                message.warning("文本节点为空，无法生图");
                return;
            }
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const nodeSize = getNodeSpec(CanvasNodeType.Config);
            const configNode = createCanvasNode(
                CanvasNodeType.Config,
                {
                    x: sourceNode.position.x + sourceNode.width + 96 + nodeSize.width / 2,
                    y: sourceNode.position.y + sourceNode.height / 2,
                },
                {
                    prompt: "",
                    model: effectiveConfig.imageModel || effectiveConfig.model,
                    size: "auto",
                    count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                },
            );
            const connection = { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: configNode.id };
            const nextNodes = nodesRef.current.map((item) => (item.id === sourceNode.id ? { ...item, metadata: { ...item.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS } } : item)).concat(configNode);
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message],
    );

    const handleRetryNodeCallback = useCallback((node: CanvasNodeData) => {
        void handleRetryNode(node);
    }, [handleRetryNode]);

    const handleGenerateConfigNode = useCallback(
        (nodeId: string) => {
            const target = nodesRef.current.find((item) => item.id === nodeId);
            void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.type === CanvasNodeType.Config ? target?.metadata?.composerContent ?? "" : target?.metadata?.prompt ?? "");
        },
        [handleGenerateNode],
    );

    return {
        runningNodeId, stopGenerationByTargetId, handleStopNodeGeneration, confirmStopGeneration, abortGenerations,
        handleGenerateNode, handleGenerateConfigNode, handleRetryNode, handleRetryNodeCallback, generateImageFromTextNode,
        resumeImageNodeTask, resumeVideoNodeTask, maskEditNodeId, setMaskEditNodeId, editImageNode,
        angleNodeId, setAngleNodeId,
    };
}
