"use client";
import { MediaTransfer } from "@/components/media-transfer";

import { ArrowLeft, ArrowRight, ClipboardPaste, Download, FolderPlus, LoaderCircle, Music2, Trash2, Upload } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { App, Button, Typography } from "antd";
import { nanoid } from "nanoid";
import { saveAs } from "file-saver";

import { useGenerationRecords } from "../use-generation-records";
import { useDraftField, usePromptDraft } from "@/stores/use-studio-draft";
import { GenerationWorkspace } from "../generation-workspace";
import { GenerationHistory } from "../generation-history";
import type { InsertAssetPayload } from "@/app/(user)/canvas/components/asset-picker-modal";
import { normalizeVideoResolutionValue, normalizeVideoSizeValue } from "@/components/video-settings-panel";
import { formatBytes, formatDuration } from "@/lib/image-utils";
import { boolConfig, isSeedanceVideoConfig, normalizeSeedanceRatio, seedanceReferenceLabel, seedanceVideoReferenceError, seedanceVideoReferenceHint, SEEDANCE_REFERENCE_LIMITS } from "@/lib/seedance-video";
import { resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { createVideoGenerationTask, videoImageError, videoImageLimit, pollVideoGenerationTask, storeGeneratedVideo, type VideoGenerationTask } from "@/services/api/video";
import { useAssetStore } from "@/stores/use-asset-store";
import { useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

type GeneratedVideo = {
    id: string;
    url: string;
    storageKey: string;
    durationMs: number;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

type GenerationLog = {
    id: string;
    revision?: string;
    createdAt: number;
    title: string;
    prompt: string;
    time: string;
    model: string;
    config: GenerationLogConfig;
    references: ReferenceImage[];
    videoReferences: ReferenceVideo[];
    audioReferences: ReferenceAudio[];
    durationMs: number;
    size: string;
    resolution: string;
    seconds: string;
    status: "生成中" | "成功" | "失败";
    task?: VideoGenerationTask;
    video?: GeneratedVideo;
    error?: string;
};

type GenerationLogConfig = Pick<AiConfig, "model" | "videoModel" | "size" | "vquality" | "videoSeconds" | "videoGenerateAudio" | "videoWatermark">;

export default function VideoPage() {
    const { message, modal } = App.useApp();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const effectiveConfig = useEffectiveConfig();
    const updateConfigPatch = useConfigStore((state) => state.updateConfigPatch);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const { prompt, setPrompt, replacePrompt } = usePromptDraft("video");
    const [references, setReferences] = useDraftField("videoImages");
    const [videoReferences, setVideoReferences] = useDraftField("videoClips");
    const [audioReferences, setAudioReferences] = useDraftField("videoAudio");
    const { history, previewLog, running, elapsedMs, select, save, run, remove } = useGenerationRecords<GenerationLog>("video_generation_logs", normalizeLog, serializeLog, continueTask);
    const pending = previewLog?.status === "生成中" && Boolean(previewLog.task || running);
    const [referenceDragTarget, setReferenceDragTarget] = useState<"image" | "video" | "audio" | null>(null);

    const model = effectiveConfig.videoModel;
    const firstFrame = references.some((item) => item.role === "first_frame");
    const videoConfig = { ...effectiveConfig, model };
    const frameError = videoImageError(videoConfig, references, videoReferences, audioReferences);

    function continueTask(log: GenerationLog, mode: "resume" | "query") {
        if (log.task?.id && !log.video && log.status !== "成功") void run(log, mode, (claimed) => executeVideo(claimed));
    }

    const addReferences = async (files?: FileList | null) => {
        const selectedFiles = Array.from(files || []);
        const unsupported = selectedFiles.filter((file) => !file.type.startsWith("image/") && !file.type.startsWith("video/") && !isSupportedAudioFile(file));
        if (unsupported.length) message.warning("已忽略不支持的参考素材，请使用图片、mp4/mov 视频或 mp3/wav 音频");
        const imageFiles = selectedFiles.filter((file) => file.type.startsWith("image/") && file.size <= SEEDANCE_REFERENCE_LIMITS.imageMaxBytes).slice(0, SEEDANCE_REFERENCE_LIMITS.images - references.length);
        const videoFiles = selectedFiles.filter((file) => file.type.startsWith("video/") && file.size <= SEEDANCE_REFERENCE_LIMITS.videoMaxBytes).slice(0, SEEDANCE_REFERENCE_LIMITS.videos - videoReferences.length);
        const audioFiles = selectedFiles.filter((file) => isSupportedAudioFile(file) && file.size <= SEEDANCE_REFERENCE_LIMITS.audioMaxBytes).slice(0, SEEDANCE_REFERENCE_LIMITS.audios - audioReferences.length);
        if (selectedFiles.some((file) => file.type.startsWith("image/") && file.size > SEEDANCE_REFERENCE_LIMITS.imageMaxBytes)) message.warning("已忽略超过 30MB 的参考图");
        if (selectedFiles.some((file) => file.type.startsWith("video/") && file.size > SEEDANCE_REFERENCE_LIMITS.videoMaxBytes)) message.warning("已忽略超过 50MB 的参考视频");
        if (selectedFiles.some((file) => isSupportedAudioFile(file) && file.size > SEEDANCE_REFERENCE_LIMITS.audioMaxBytes)) message.warning("已忽略超过 15MB 的参考音频");
        const nextReferences = await Promise.all(
            imageFiles.map(async (file) => {
                const image = await uploadImage(file);
                return { id: nanoid(), name: file.name, type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey };
            }),
        );
        const nextVideoReferences = await Promise.all(
            videoFiles.map(async (file) => {
                const video = await uploadMediaFile(file, "video-reference");
                return { id: nanoid(), name: file.name, type: video.mimeType, url: video.url, storageKey: video.storageKey, bytes: video.bytes, width: video.width, height: video.height, durationMs: video.durationMs };
            }),
        );
        const nextAudioReferences = filterAudioReferencesByDuration(
            audioReferences,
            await Promise.all(
                audioFiles.map(async (file) => {
                    const audio = await uploadMediaFile(file, "audio-reference");
                    return { id: nanoid(), name: file.name, type: audio.mimeType, url: audio.url, storageKey: audio.storageKey, durationMs: audio.durationMs };
                }),
            ),
            message.warning,
        );
        setReferences((value) => [...value, ...nextReferences].slice(0, SEEDANCE_REFERENCE_LIMITS.images));
        setVideoReferences((value) => [...value, ...nextVideoReferences].slice(0, SEEDANCE_REFERENCE_LIMITS.videos));
        setAudioReferences((value) => [...value, ...nextAudioReferences].slice(0, SEEDANCE_REFERENCE_LIMITS.audios));
    };

    const handleReferenceDragEnter = (event: DragEvent<HTMLDivElement>, target: "image" | "video" | "audio") => {
        event.preventDefault();
        dragDepthRef.current += 1;
        if (event.dataTransfer.types.includes("Files")) setReferenceDragTarget(target);
    };

    const handleReferenceDragLeave = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (!dragDepthRef.current) setReferenceDragTarget(null);
    };

    const handleReferenceDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        dragDepthRef.current = 0;
        setReferenceDragTarget(null);
        void addReferences(event.dataTransfer.files);
    };

    const addReferencesFromClipboard = async () => {
        try {
            const items = await navigator.clipboard.read();
            const blobs = await Promise.all(items.flatMap((item) => item.types.filter((type) => type.startsWith("image/")).map((type) => item.getType(type))));
            if (!blobs.length) {
                message.error("剪切板里没有可读取的图片");
                return;
            }
            const nextReferences = await Promise.all(
                blobs.slice(0, SEEDANCE_REFERENCE_LIMITS.images - references.length).map(async (blob, index) => {
                    const image = await uploadImage(blob);
                    return { id: nanoid(), name: `clipboard-${index + 1}.png`, type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey };
                }),
            );
            setReferences((value) => [...value, ...nextReferences].slice(0, SEEDANCE_REFERENCE_LIMITS.images));
            message.success(`已读取 ${nextReferences.length} 张参考图`);
        } catch {
            message.error("剪切板里没有可读取的图片");
        }
    };
    const generate = async (original?: GenerationLog) => {
        const snapshot = original ? {
            text: original.prompt, config: buildVideoConfig({ ...effectiveConfig, ...original.config }, original.model),
            references: original.references, videoReferences: original.videoReferences, audioReferences: original.audioReferences,
        } : buildRequestSnapshot();
        if (!snapshot) return;
        if (!snapshot.text.trim() || !isAiConfigReady(snapshot.config, snapshot.config.model)) {
            message.warning("原提示词或渠道不可用，请核对后从工作台发起新任务");
            return;
        }
        const log = buildLog({ prompt: snapshot.text, model: snapshot.config.model, config: snapshot.config, references: snapshot.references, videoReferences: snapshot.videoReferences, audioReferences: snapshot.audioReferences, durationMs: 0, status: "生成中" });
        await run(log, "new", (claimed) => executeVideo(claimed, snapshot.config));
    };

    const buildRequestSnapshot = () => {
        const text = prompt.trim();
        if (!text) {
            message.error("请输入视频提示词");
            return null;
        }
        if (!isAiConfigReady(effectiveConfig, model)) {
            message.warning("请先完成配置");
            openConfigDialog(true);
            return null;
        }
        if (frameError) {
            message.warning(frameError);
            return null;
        }
        const videoReferenceError = seedanceVideoReferenceError(videoReferences);
        if (videoReferenceError) {
            message.error(`${videoReferenceError}。${seedanceVideoReferenceHint}`);
            return null;
        }
        const config = buildVideoConfig(effectiveConfig, model);
        if (firstFrame) config.size = "adaptive";
        return { text, config, references: [...references], videoReferences: [...videoReferences], audioReferences: [...audioReferences] };
    };

    const retryResult = () => {
        if (!previewLog || (running && !previewLog.task)) return;
        if (previewLog.task) {
            continueTask(previewLog, "query");
            return;
        }
        modal.confirm({
            title: "按原记录重新生成视频？",
            content: "将使用这条记录的提示词、参数和参考素材提交新任务，可能再次计费。若先前的提交状态不明，请先核对渠道记录。",
            okText: "提交新任务",
            cancelText: "取消",
            onOk: () => { void generate(previewLog); },
        });
    };

    const insertPickedAsset = async (payload: InsertAssetPayload) => {
        if (payload.kind === "text") {
            replacePrompt(payload.content);
        } else if (payload.kind === "image") {
            const stored = await uploadImage(payload.dataUrl);
            setReferences((value) => [...value, { id: nanoid(), name: payload.title, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey }].slice(0, SEEDANCE_REFERENCE_LIMITS.images));
        } else if (payload.kind === "video") {
            setVideoReferences((value) => [...value, { id: nanoid(), name: payload.title, type: "video/mp4", url: payload.url, storageKey: payload.storageKey, width: payload.width, height: payload.height }].slice(0, SEEDANCE_REFERENCE_LIMITS.videos));
        }
    };

    const createSession = () => {
        setPrompt("");
        setReferences([]);
        setVideoReferences([]);
        setAudioReferences([]);
        select(null);
    };

    const executeVideo = async (log: GenerationLog, configOverride?: AiConfig) => {
        const requestConfig = configOverride || buildVideoConfig({ ...effectiveConfig, ...log.config }, log.task?.model || log.model);
        let task = log.task;
        let nextVideo: GeneratedVideo | undefined;
        try {
            if (!task) {
                if (!configOverride) throw new Error("没有可查询的任务编号");
                task = await createVideoGenerationTask(requestConfig, log.prompt, log.references, log.videoReferences, log.audioReferences);
                try {
                    await save({ ...log, task });
                } catch {
                    message.warning("视频已提交，但任务编号暂未保存。请保持页面打开，不要再次提交");
                }
            }
            const maxAttempts = task.provider === "seedance" ? 120 : 240;
            for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
                const state = await pollVideoGenerationTask(requestConfig, task);
                if (state.status === "completed") {
                    const stored = await storeGeneratedVideo(state.result);
                    nextVideo = {
                        id: nanoid(),
                        url: stored.url,
                        storageKey: stored.storageKey,
                        durationMs: Date.now() - log.createdAt,
                        width: stored.width || 1280,
                        height: stored.height || 720,
                        bytes: stored.bytes,
                        mimeType: stored.mimeType,
                    };
                    break;
                }
                if (state.status === "failed") throw new Error(state.error, { cause: "video_task_failed" });
                if (attempt === maxAttempts - 1) throw new Error("查询超时，可以继续查询原任务");
                await delay(task.provider === "seedance" ? 5000 : 2500);
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : "视频任务未完成";
            if (error instanceof Error && error.cause === "video_task_failed") task = undefined;
            await save({ ...log, status: "失败", task, durationMs: Date.now() - log.createdAt, error: errorMessage });
            message.error(errorMessage);
            return;
        }
        if (nextVideo) {
            await save({ ...log, task, status: "成功", durationMs: nextVideo.durationMs, video: nextVideo, error: undefined });
            message.success("视频已生成");
        }
    };

    const applyGenerationLog = (log: GenerationLog) => {
        replacePrompt(log.prompt);
        setReferences(log.references || []);
        setVideoReferences(log.videoReferences || []);
        setAudioReferences(log.audioReferences || []);
        const { videoModel, size, vquality, videoSeconds, videoGenerateAudio, videoWatermark } = log.config;
        updateConfigPatch({ videoModel: videoModel || log.model, size, vquality, videoSeconds, videoGenerateAudio, videoWatermark });
        message.success("已套用提示词、参数和参考素材");
    };

    return (
        <>
            <GenerationWorkspace
                kind="video"
                onPasteImages={addReferences}
                onInsert={insertPickedAsset}
                onGenerate={() => void generate()}
                running={running}
                elapsedMs={elapsedMs}
                preview={previewLog}
                onApply={previewLog ? () => applyGenerationLog(previewLog) : undefined}
                history={(close) => (
                    <GenerationHistory
                        {...history}
                        activeId={previewLog?.id}
                        onCreate={() => { createSession(); close(); }}
                        onDelete={remove}
                        onPreview={(log) => { select(log); close(true); }}
                    />
                )}
                references={
                    <>
                        <div className="min-w-0">
                            <div className="mb-2 flex items-center justify-between gap-3">
                                <span className="text-sm font-semibold text-foreground">参考图</span>
                                <div className="flex gap-2">
                                    <Button size="small" type="text" icon={<ClipboardPaste className="size-3.5" />} onClick={() => void addReferencesFromClipboard()}>
                                        剪切板
                                    </Button>
                                    <Button size="small" type="text" icon={<Upload className="size-3.5" />} onClick={() => fileInputRef.current?.click()}>
                                        上传
                                    </Button>
                                </div>
                            </div>
                            <div
                                className={`hover-scrollbar hover-scrollbar-hint flex min-h-20 w-full min-w-0 max-w-full gap-2 overflow-x-auto overflow-y-hidden rounded-xl border border-dashed p-2 overscroll-x-contain transition-colors ${referenceDragTarget === "image" ? "border-primary bg-primary/5" : "border-border bg-background/65"}`}
                                onDragEnter={(event) => handleReferenceDragEnter(event, "image")}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    event.dataTransfer.dropEffect = "copy";
                                }}
                                onDragLeave={handleReferenceDragLeave}
                                onDrop={handleReferenceDrop}
                            >
                                {references.map((item, index) => (
                                    <div key={item.id} className="group relative size-20 shrink-0 overflow-hidden rounded-md border border-border">
                                        <img src={item.dataUrl} alt={item.name} className="size-full object-cover" />
                                        <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">{item.role === "first_frame" ? "首帧" : seedanceReferenceLabel("image", index)}</span>
                                        <ReferenceOrderButtons index={index} total={references.length} onMove={(offset) => setReferences((value) => moveListItem(value, index, offset))} />
                                        <button type="button" className="absolute right-1 top-1 flex size-6 items-center justify-center rounded bg-black/60 text-white focus-visible:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0" onClick={() => setReferences((value) => value.filter((ref) => ref.id !== item.id))} aria-label="移除参考图">
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                ))}
                                {!references.length ? <button type="button" className="min-w-full rounded-lg text-xs text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground" onClick={() => fileInputRef.current?.click()}>{referenceDragTarget === "image" ? "松开即可添加参考素材" : `点击或拖入参考图，最多 ${videoImageLimit(videoConfig)} 张`}</button> : null}
                            </div>
                            {(frameError || firstFrame || references.length === 1) && (
                                <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                    <span className={frameError ? "text-destructive" : ""}>{frameError || (firstFrame ? "首帧模式 · 比例自适应" : "")}</span>
                                    {(firstFrame || references.length === 1) && (
                                        <Button type="link" size="small" onClick={() => setReferences((items) => items.map((item) => ({ ...item, role: firstFrame ? undefined : "first_frame" })))}>
                                            {firstFrame ? "改为参考图" : "设为首帧"}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>

                        <div className="min-w-0">
                            <div className="mb-2 flex items-center justify-between gap-3">
                                <span className="text-sm font-semibold">参考视频</span>
                                <Button size="small" type="text" icon={<Upload className="size-3.5" />} onClick={() => fileInputRef.current?.click()}>
                                    上传
                                </Button>
                            </div>
                            <div
                                className={`hover-scrollbar hover-scrollbar-hint flex min-h-20 w-full min-w-0 max-w-full gap-2 overflow-x-auto overflow-y-hidden rounded-xl border border-dashed p-2 overscroll-x-contain transition-colors ${referenceDragTarget === "video" ? "border-primary bg-primary/5" : "border-border bg-background/65"}`}
                                onDragEnter={(event) => handleReferenceDragEnter(event, "video")}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    event.dataTransfer.dropEffect = "copy";
                                }}
                                onDragLeave={handleReferenceDragLeave}
                                onDrop={handleReferenceDrop}
                            >
                                {videoReferences.map((item, index) => (
                                    <div key={item.id} className="group relative h-20 w-32 shrink-0 overflow-hidden rounded-md border border-border bg-black">
                                        <video src={item.url} className="size-full object-cover" muted preload="metadata" />
                                        <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">{seedanceReferenceLabel("video", index)}</span>
                                        <ReferenceOrderButtons index={index} total={videoReferences.length} onMove={(offset) => setVideoReferences((value) => moveListItem(value, index, offset))} />
                                        <button type="button" className="absolute right-1 top-1 flex size-6 items-center justify-center rounded bg-black/60 text-white focus-visible:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0" onClick={() => setVideoReferences((value) => value.filter((ref) => ref.id !== item.id))} aria-label="移除参考视频">
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                ))}
                                {!videoReferences.length ? <button type="button" className="min-w-full rounded-lg text-xs text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground" onClick={() => fileInputRef.current?.click()}>{referenceDragTarget === "video" ? "松开即可添加参考素材" : "点击或拖入参考视频，最多 3 个"}</button> : null}
                            </div>
                        </div>

                        <div className="min-w-0">
                            <div className="mb-2 flex items-center justify-between gap-3">
                                <span className="text-sm font-semibold">参考音频</span>
                                <Button size="small" type="text" icon={<Upload className="size-3.5" />} onClick={() => fileInputRef.current?.click()}>
                                    上传
                                </Button>
                            </div>
                            <div
                                className={`hover-scrollbar hover-scrollbar-hint flex min-h-20 w-full min-w-0 max-w-full gap-2 overflow-x-auto overflow-y-hidden rounded-xl border border-dashed p-2 overscroll-x-contain transition-colors ${referenceDragTarget === "audio" ? "border-primary bg-primary/5" : "border-border bg-background/65"}`}
                                onDragEnter={(event) => handleReferenceDragEnter(event, "audio")}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    event.dataTransfer.dropEffect = "copy";
                                }}
                                onDragLeave={handleReferenceDragLeave}
                                onDrop={handleReferenceDrop}
                            >
                                {audioReferences.map((item, index) => (
                                    <div key={item.id} className="group relative flex h-20 w-48 shrink-0 flex-col justify-center gap-2 rounded-md border border-border bg-card px-2">
                                        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                                            <Music2 className="size-4 shrink-0" />
                                            <span className="shrink-0 rounded bg-secondary px-1 text-[10px] font-medium text-foreground">{seedanceReferenceLabel("audio", index)}</span>
                                            <span className="truncate">{item.name}</span>
                                        </div>
                                        <audio src={item.url} controls className="h-8 w-full" preload="metadata" />
                                        <ReferenceOrderButtons index={index} total={audioReferences.length} onMove={(offset) => setAudioReferences((value) => moveListItem(value, index, offset))} />
                                        <button type="button" className="absolute right-1 top-1 flex size-6 items-center justify-center rounded bg-black/60 text-white focus-visible:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0" onClick={() => setAudioReferences((value) => value.filter((ref) => ref.id !== item.id))} aria-label="移除参考音频">
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                ))}
                                {!audioReferences.length ? <button type="button" className="min-w-full rounded-lg text-xs text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground" onClick={() => fileInputRef.current?.click()}>{referenceDragTarget === "audio" ? "松开即可添加参考素材" : "点击或拖入音频，最多 3 个 MP3 / WAV，每个不超过 15 MB"}</button> : null}
                            </div>
                        </div>
                    </>
                }
            >
                {previewLog ? (
                    <div className="grid gap-4">
                        {previewLog.video ? <ResultVideoCard video={previewLog.video} prompt={previewLog.prompt} />
                            : pending ? <PendingVideoCard />
                            : <FailedVideoCard error={previewLog.error || "未获取任务编号，请确认原提交状态"} query={Boolean(previewLog.task)} busy={running && !previewLog.task} onRetry={retryResult} />}
                    </div>
                ) : null}
            </GenerationWorkspace>
            <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/mp4,video/quicktime,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav"
                multiple
                className="hidden"
                onChange={(event) => {
                    void addReferences(event.target.files);
                    event.target.value = "";
                }}
            />
        </>
    );
}

function ResultVideoCard({ video, prompt }: { video: GeneratedVideo; prompt: string }) {
    const { message } = App.useApp();
    const addAsset = useAssetStore((state) => state.addAsset);
    const title = prompt.slice(0, 24) || "生成视频";
    const save = () => {
        addAsset({
            kind: "video", title, coverUrl: "", tags: [], source: "视频创作台",
            data: { url: video.url, storageKey: video.storageKey, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType },
            metadata: { source: "video-page", prompt },
        });
        message.success("已加入我的素材");
    };

    return (
        <div className="studio-card-hover overflow-hidden">
            <video src={video.url} controls className="aspect-video w-full bg-black object-contain" />
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border px-3 py-2.5">
                <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                    <span>
                        {video.width}x{video.height}
                    </span>
                    <span>{formatBytes(video.bytes)}</span>
                    {Number.isFinite(video.durationMs) && <span>{formatDuration(video.durationMs)}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    <MediaTransfer media={{ ...video, title, video: true }} />
                    <Button size="small" icon={<FolderPlus className="size-3.5" />} onClick={save}>
                        添加到素材
                    </Button>
                    <Button size="small" icon={<Download className="size-3.5" />} onClick={() => saveAs(video.url, "video.mp4")}>
                        下载
                    </Button>
                </div>
            </div>
        </div>
    );
}

function PendingVideoCard() {
    return (
        <div className="relative aspect-video overflow-hidden rounded-xl border border-dashed border-border bg-secondary/40">
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-6 animate-spin" />
                <span>生成中</span>
            </div>
        </div>
    );
}

function FailedVideoCard({ error, query, busy, onRetry }: { error: string; query: boolean; busy: boolean; onRetry: () => void }) {
    return (
        <div className="overflow-hidden rounded-xl border border-destructive/35 bg-destructive/10">
            <div className="flex aspect-video flex-col items-center justify-center gap-3 p-5 text-center">
                <div className="text-sm font-medium text-destructive">{query ? "尚未确认结果" : "视频未生成"}</div>
                <Typography.Paragraph ellipsis={{ rows: 4 }} className="!mb-0 !text-xs !text-destructive/90">
                    {error}
                </Typography.Paragraph>
            </div>
            <div className="flex justify-end border-t border-destructive/25 p-3">
                <Button size="small" disabled={busy} danger={!query} onClick={onRetry}>
                    {query ? "继续查询原任务" : "重新生成"}
                </Button>
            </div>
        </div>
    );
}

async function normalizeLog(log: Partial<GenerationLog>): Promise<GenerationLog> {
    const video = log.video?.storageKey ? { ...log.video, url: await resolveMediaUrl(log.video.storageKey, log.video.url) } : log.video;
    const videoReferences = await Promise.all(
        (log.videoReferences || []).map(async (item) => ({
            ...item,
            url: item.storageKey ? await resolveMediaUrl(item.storageKey, item.url) : item.url,
        })),
    );
    const audioReferences = await Promise.all(
        (log.audioReferences || []).map(async (item) => ({
            ...item,
            url: item.storageKey ? await resolveMediaUrl(item.storageKey, item.url) : item.url,
        })),
    );
    const references = await Promise.all(
        (log.references || []).map(async (item) => ({
            ...item,
            dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl),
        })),
    );
    const config = normalizeLogConfig(log);
    return {
        id: log.id || nanoid(),
        revision: log.revision,
        createdAt: log.createdAt || Date.now(),
        title: log.title || log.model || "未命名",
        prompt: log.prompt || "",
        time: log.time || new Date().toLocaleString("zh-CN", { hour12: false }),
        model: log.model || config.videoModel || "",
        config,
        references,
        videoReferences,
        audioReferences,
        durationMs: log.durationMs || 0,
        size: log.size || config.size || "",
        resolution: normalizeResolution(log.resolution || config.vquality || ""),
        seconds: log.seconds || config.videoSeconds || "",
        status: log.status || "成功",
        task: log.task,
        video,
        error: log.error,
    };
}

function serializeLog(log: GenerationLog): GenerationLog {
    return {
        ...log,
        references: log.references.map((item) => ({ ...item, dataUrl: item.storageKey ? "" : item.dataUrl })),
        videoReferences: log.videoReferences.map((item) => (item.storageKey ? { ...item, url: "" } : item)),
        audioReferences: log.audioReferences.map((item) => (item.storageKey ? { ...item, url: "" } : item)),
        video: log.video?.storageKey ? { ...log.video, url: "" } : log.video,
    };
}

function isSupportedAudioFile(file: File) {
    return file.type === "audio/mpeg" || file.type === "audio/mp3" || file.type === "audio/wav" || file.type === "audio/x-wav" || /\.(mp3|wav)$/i.test(file.name);
}

function filterAudioReferencesByDuration(existing: ReferenceAudio[], next: ReferenceAudio[], warn: (content: string) => void) {
    let total = existing.reduce((sum, item) => sum + (item.durationMs || 0), 0);
    const accepted: ReferenceAudio[] = [];
    let skipped = false;
    for (const item of next) {
        if (item.durationMs && (item.durationMs < 2000 || item.durationMs > 15000)) {
            skipped = true;
            continue;
        }
        if (item.durationMs && total + item.durationMs > 15000) {
            skipped = true;
            continue;
        }
        total += item.durationMs || 0;
        accepted.push(item);
    }
    if (skipped) warn("已忽略不符合时长要求的参考音频：单个 2-15 秒，总时长不超过 15 秒");
    return accepted;
}

function moveListItem<T>(items: T[], index: number, offset: number) {
    const targetIndex = index + offset;
    if (targetIndex < 0 || targetIndex >= items.length) return items;
    const next = [...items];
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    return next;
}

function ReferenceOrderButtons({ index, total, onMove }: { index: number; total: number; onMove: (offset: number) => void }) {
    if (total <= 1) return null;
    return (
        <div className="absolute inset-x-1 bottom-1 flex justify-between">
            <Button size="small" className="!h-6 !w-6 !min-w-6 !rounded-full !border !border-border !bg-card/90 !p-0 !text-foreground !shadow-sm backdrop-blur" icon={<ArrowLeft className="size-3" />} disabled={index <= 0} onClick={() => onMove(-1)} />
            <Button size="small" className="!h-6 !w-6 !min-w-6 !rounded-full !border !border-border !bg-card/90 !p-0 !text-foreground !shadow-sm backdrop-blur" icon={<ArrowRight className="size-3" />} disabled={index >= total - 1} onClick={() => onMove(1)} />
        </div>
    );
}

function normalizeLogConfig(log: Partial<GenerationLog>): GenerationLogConfig {
    return {
        model: log.config?.model || log.model || "",
        videoModel: log.config?.videoModel || log.model || "",
        size: log.config?.size || log.size || "",
        vquality: normalizeResolution(log.config?.vquality || log.resolution || ""),
        videoSeconds: log.config?.videoSeconds || log.seconds || "",
        videoGenerateAudio: log.config?.videoGenerateAudio || "true",
        videoWatermark: log.config?.videoWatermark || "false",
    };
}

function buildLog({ prompt, model, config, references, videoReferences, audioReferences, durationMs, status, task, video, error }: { prompt: string; model: string; config: AiConfig; references: ReferenceImage[]; videoReferences: ReferenceVideo[]; audioReferences: ReferenceAudio[]; durationMs: number; status: GenerationLog["status"]; task?: VideoGenerationTask; video?: GeneratedVideo; error?: string }): GenerationLog {
    const logConfig = {
        model: config.model,
        videoModel: config.videoModel,
        size: config.size,
        vquality: normalizeResolution(config.vquality),
        videoSeconds: config.videoSeconds,
        videoGenerateAudio: config.videoGenerateAudio,
        videoWatermark: config.videoWatermark,
    };
    return {
        id: nanoid(),
        createdAt: Date.now(),
        title: prompt.slice(0, 12) || "未命名",
        prompt,
        time: new Date().toLocaleString("zh-CN", { hour12: false }),
        model,
        config: logConfig,
        references,
        videoReferences,
        audioReferences,
        durationMs,
        size: logConfig.size,
        resolution: logConfig.vquality,
        seconds: logConfig.videoSeconds,
        status,
        task,
        video,
        error,
    };
}

function buildVideoConfig(config: AiConfig, model: string): AiConfig {
    const seedance = isSeedanceVideoConfig({ ...config, model });
    return {
        ...config,
        model,
        videoModel: model,
        size: seedance ? normalizeSeedanceRatio(config.size) : normalizeVideoSize(config.size),
        videoSeconds: normalizeVideoSeconds(config.videoSeconds),
        vquality: normalizeResolution(config.vquality),
        videoGenerateAudio: String(boolConfig(config.videoGenerateAudio, true)),
        videoWatermark: String(boolConfig(config.videoWatermark, false)),
    };
}

function normalizeVideoSeconds(value: string) {
    if (String(value).trim() === "-1") return "-1";
    const seconds = Math.floor(Number(value) || 6);
    return String(Math.max(1, Math.min(20, seconds)));
}

function normalizeVideoSize(value: string) {
    return normalizeVideoSizeValue(value);
}

function normalizeResolution(value: string) {
    return normalizeVideoResolutionValue(value);
}

function delay(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
