"use client";

import { ArrowLeft, ArrowRight, ClipboardPaste, Download, FolderPlus, LayoutGrid, LoaderCircle, PenLine, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { App, Button, Image, Tooltip, Typography } from "antd";
import { saveAs } from "file-saver";

import { createLocalKvStore } from "@/lib/local-storage-client";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { ImageThumbnail } from "@/components/image-thumbnail";
import { useImageThumbnail } from "@/hooks/use-image-thumbnail";
import { useDraftField, usePromptDraft } from "@/stores/use-studio-draft";
import { GenerationWorkspace } from "../generation-workspace";
import { GenerationHistory } from "../generation-history";
import type { InsertAssetPayload } from "@/app/(user)/canvas/components/asset-picker-modal";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { resolveModelChannel, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { nanoid } from "nanoid";
import { formatBytes, formatDuration } from "@/lib/image-utils";
import { playImageSuccessSound } from "@/lib/image-success-sound";
import { requestEdit, requestGeneration } from "@/services/api/image";
import { deleteStoredImages, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { useAssetStore } from "@/stores/use-asset-store";
import { useGalleryStore } from "@/stores/use-gallery-store";
import type { ReferenceImage } from "@/types/image";
import type { BuiltinImageTask } from "@/services/api/builtin";

type GeneratedImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    durationMs: number;
    width: number;
    height: number;
    bytes: number;
    mimeType?: string;
};

type GenerationResult = {
    id: string;
    status: "pending" | "success" | "failed";
    image?: GeneratedImage;
    error?: string;
    preview?: string;
    task?: BuiltinImageTask;
};

type GenerationLog = {
    id: string;
    createdAt: number;
    title: string;
    prompt: string;
    time: string;
    model: string;
    config: GenerationLogConfig;
    references: ReferenceImage[];
    durationMs: number;
    successCount: number;
    failCount: number;
    imageCount: number;
    size: string;
    quality: string;
    status: "成功" | "失败" | "生成中";
    tasks?: Record<number, BuiltinImageTask>;
    images: GeneratedImage[];
    thumbnails: string[];
};

type GenerationLogConfig = Pick<AiConfig, "model" | "imageModel" | "quality" | "size" | "imageResolution" | "count">;

const LOG_STORE_KEY = "infinite-canvas:image_generation_logs";
const RESULT_ACTION_BUTTON_CLASS = "min-w-0 px-1.5 [&_.ant-btn-icon]:shrink-0 [&>span:last-child]:min-w-0 [&>span:last-child]:truncate";
const logStore = createLocalKvStore("image_generation_logs");

export default function ImagePage() {
    const { message } = App.useApp();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const resumingLogsRef = useRef(new Set<string>());
    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const addAsset = useAssetStore((state) => state.addAsset);
    const addGalleryItem = useGalleryStore((state) => state.addItem);
    const { prompt, setPrompt, replacePrompt } = usePromptDraft("image");
    const [references, setReferences] = useDraftField("imageRefs");
    const [results, setResults] = useState<GenerationResult[]>([]);
    const [previewResultId, setPreviewResultId] = useState<string | null>(null);
    const [logs, setLogs] = useState<GenerationLog[]>([]);
    const [running, setRunning] = useState(false);
    const [startedAt, setStartedAt] = useState(0);
    const [elapsedMs, setElapsedMs] = useState(0);
    const [previewLog, setPreviewLog] = useState<GenerationLog | null>(null);
    const [isReferenceDragActive, setIsReferenceDragActive] = useState(false);

    const model = effectiveConfig.imageModel || effectiveConfig.model;
    const generationCount = Math.max(1, Math.min(10, Number(config.count) || 1));
    const previewResult = results.find((result) => result.id === previewResultId);
    const previewImage = previewResult?.preview || previewResult?.image?.dataUrl;

    useEffect(() => { if (previewResultId && !previewImage) setPreviewResultId(null); }, [previewResultId, previewImage]);

    useEffect(() => {
        if (!running || !startedAt) return;
        const timer = window.setInterval(() => setElapsedMs(performance.now() - startedAt), 1000);
        return () => window.clearInterval(timer);
    }, [running, startedAt]);

    useEffect(() => {
        void readStoredLogs().then((items) => {
            setLogs(items);
            items.filter((log) => log.status === "生成中" && log.tasks).forEach((log) => void resumeImageLog(log));
        });
    }, []);

    const addReferences = async (files?: FileList | null) => {
        const imageFiles = Array.from(files || []).filter((file) => file.type.startsWith("image/"));
        const nextReferences = await Promise.all(
            imageFiles.map(async (file) => {
                const image = await uploadImage(file);
                return { id: nanoid(), name: file.name, type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey };
            }),
        );
        setReferences((value) => [...value, ...nextReferences]);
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
                blobs.map(async (blob, index) => {
                    const image = await uploadImage(blob);
                    return { id: nanoid(), name: `clipboard-${index + 1}.png`, type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey };
                }),
            );
            setReferences((value) => [...value, ...nextReferences]);
            message.success(`已读取 ${nextReferences.length} 张参考图`);
        } catch {
            message.error("剪切板里没有可读取的图片");
        }
    };

    const generate = async () => {
        const text = prompt.trim();
        if (!text) {
            message.error("请输入生图提示词");
            return;
        }
        if (!isAiConfigReady(effectiveConfig, model)) {
            message.warning("请先完成配置");
            openConfigDialog(true);
            return;
        }

        const snapshot = buildRequestSnapshot();
        if (!snapshot) return;

        setElapsedMs(0);
        setRunning(true);
        setPreviewLog(null);
        setResults((previous) => Array.from({ length: generationCount }, (_, index) => ({ id: previous[index]?.preview ? previous[index].id : nanoid(), status: "pending", preview: previous[index]?.preview })));
        const batchStartedAt = performance.now();
        setStartedAt(batchStartedAt);
        const pendingLog = resolveModelChannel(snapshot.config, model)?.builtinSource ? buildLog({ prompt: text, model, config: { ...snapshot.config, count: String(generationCount) }, references: snapshot.references, durationMs: 0, successCount: 0, failCount: 0, status: "生成中", images: [] }) : undefined;
        if (pendingLog) { pendingLog.tasks = {}; await saveLog(pendingLog); }
        const tasks = Array.from({ length: generationCount }, (_, index) => runGenerationSlot(index, snapshot, pendingLog));

        const result = await Promise.allSettled(tasks);
        const successImages = result.filter((item): item is PromiseFulfilledResult<GeneratedImage> => item.status === "fulfilled").map((item) => item.value);
        const successCount = successImages.length;
        const failCount = generationCount - successCount;
        const failed = result.find((item): item is PromiseRejectedResult => item.status === "rejected");

        try {
            const logImages = successImages;
            await saveLog(
                { ...buildLog({
                    prompt: text,
                    model,
                    config: { ...snapshot.config, count: String(generationCount) },
                    references: snapshot.references,
                    durationMs: performance.now() - batchStartedAt,
                    successCount,
                    failCount,
                    status: successCount ? "成功" : "失败",
                    images: logImages,
                }), ...(pendingLog ? { id: pendingLog.id, tasks: pendingLog.tasks } : {}) },
            );
            if (successCount) {
                message.success("图片已生成");
                playImageSuccessSound(config);
            } else {
                message.error(failed?.reason instanceof Error ? failed.reason.message : "生成失败");
            }
        } finally {
            setRunning(false);
        }
    };

    const downloadImage = (image: GeneratedImage, index: number) => {
        saveAs(image.dataUrl, `image-${index + 1}.png`);
    };

    const addResultToReferences = async (image: GeneratedImage, index: number) => {
        const stored = await uploadImage(image.dataUrl);
        setReferences((value) => [...value, { id: nanoid(), name: `result-${index + 1}.png`, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey }]);
        message.success("已加入参考图");
    };

    const saveResultToAssets = async (image: GeneratedImage, index: number) => {
        const stored = await uploadImage(image.dataUrl);
        addAsset({
            kind: "image",
            title: `生成结果 ${index + 1}`,
            coverUrl: stored.url,
            tags: [],
            source: "生图工作台",
            data: { dataUrl: stored.url, storageKey: stored.storageKey, width: stored.width, height: stored.height, bytes: stored.bytes, mimeType: stored.mimeType },
            metadata: { source: "image-page", prompt: prompt.trim() },
        });
        message.success("已加入我的素材");
    };

    const saveResultToGallery = async (image: GeneratedImage, index: number) => {
        const stored = image.storageKey
            ? { url: image.dataUrl, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType || "image/png" }
            : await uploadImage(image.dataUrl);
        await addGalleryItem({
            title: `生成结果 ${index + 1}`,
            url: stored.url,
            storageKey: stored.storageKey,
            width: stored.width,
            height: stored.height,
            bytes: stored.bytes,
            mimeType: stored.mimeType,
            source: "生图工作台",
            note: prompt.trim(),
        });
        message.success("已加入画廊");
    };

    const insertPickedAsset = async (payload: InsertAssetPayload) => {
        if (payload.kind === "text") {
            replacePrompt(payload.content);
        } else if (payload.kind === "image") {
            const stored = await uploadImage(payload.dataUrl);
            setReferences((value) => [...value, { id: nanoid(), name: payload.title, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey }]);
        } else {
            message.warning("生图工作台只能使用文本或图片素材");
        }
    };

    const createSession = () => {
        setPrompt("");
        setReferences([]);
        setResults([]);
        setElapsedMs(0);
        setStartedAt(0);
        setPreviewLog(null);
    };

    const deleteSelectedLogs = (selectedLogIds: string[]) => {
        const imageKeys = logs.filter((log) => selectedLogIds.includes(log.id)).flatMap((log) => log.images.map((image) => image.storageKey).filter((key): key is string => Boolean(key)));
        void Promise.all([deleteStoredImages(imageKeys), ...selectedLogIds.map((id) => logStore.removeItem(id))]).then(refreshLogs);
        if (previewLog && selectedLogIds.includes(previewLog.id)) {
            setPreviewLog(null);
            setResults([]);
        }
    };

    const saveLog = async (log: GenerationLog) => {
        await logStore.setItem(log.id, serializeLog(log));
        await refreshLogs();
    };

    const refreshLogs = async () => setLogs(await readStoredLogs());

    const previewGenerationLog = async (log: GenerationLog) => {
        setPreviewLog(log);
        setPrompt(log.prompt);
        setReferences(log.references || []);
        if (log.config.imageModel || log.model) updateConfig("imageModel", log.config.imageModel || log.model);
        if (log.config.quality) updateConfig("quality", log.config.quality);
        if (log.config.size) updateConfig("size", log.config.size);
        updateConfig("imageResolution", log.config.imageResolution);
        if (log.config.count) updateConfig("count", log.config.count);
        setResults([...log.images.map((image) => ({ id: image.id, status: "success" as const, image })), ...Object.values(log.tasks || {}).map((task) => ({ id: task.id, status: "failed" as const, task, error: "任务尚未确认，重试将继续查询原任务" }))]);
    };

    const buildRequestSnapshot = () => {
        const text = prompt.trim();
        if (!text) {
            message.error("请输入生图提示词");
            return null;
        }
        if (!isAiConfigReady(effectiveConfig, model)) {
            message.warning("请先完成配置");
            openConfigDialog(true);
            return null;
        }
        return { text, config: { ...effectiveConfig, model, count: "1" }, references: [...references] };
    };

    const runGenerationSlot = async (index: number, snapshot: { text: string; config: AiConfig; references: ReferenceImage[] }, pendingLog?: GenerationLog, task?: BuiltinImageTask) => {
        const itemStartedAt = performance.now();
        const options = { task, onTask: async (task: BuiltinImageTask | undefined) => {
            setResults((value) => updateResultAt(value, index, { task }));
            if (pendingLog) {
                pendingLog.tasks = { ...pendingLog.tasks };
                if (task) pendingLog.tasks[index] = task;
                else delete pendingLog.tasks[index];
                await saveLog(pendingLog);
            }
        }, onPreview: (preview: string) => setResults((value) => updateResultAt(value, index, { preview })) };
        try {
            const result = snapshot.references.length ? await requestEdit(snapshot.config, snapshot.text, snapshot.references, undefined, options) : await requestGeneration(snapshot.config, snapshot.text, options);
            const image = result[0];
            if (!image) throw new Error("接口没有返回图片");
            const stored = await uploadImage(image.dataUrl);
            const nextImage = { id: image.id, dataUrl: stored.url, storageKey: stored.storageKey, durationMs: performance.now() - itemStartedAt, width: stored.width, height: stored.height, bytes: stored.bytes, mimeType: stored.mimeType };
            setResults((value) => updateResultAt(value, index, { status: "success", image: nextImage, preview: undefined }));
            if (pendingLog?.tasks) delete pendingLog.tasks[index];
            return nextImage;
        } catch (error) {
            setResults((value) => updateResultAt(value, index, { status: "failed", error: error instanceof Error ? error.message : "生成失败" }));
            throw error;
        }
    };

    const resumeImageLog = async (log: GenerationLog) => {
        if (resumingLogsRef.current.has(log.id)) return;
        resumingLogsRef.current.add(log.id);
        const entries = Object.entries(log.tasks || {});
        const snapshot = { text: log.prompt, config: { ...effectiveConfig, ...log.config, model: log.model, count: "1" }, references: log.references };
        setRunning(true);
        setResults(entries.map(([, task]) => ({ id: task.id, status: "pending", task })));
        try {
            const resumed = await Promise.allSettled(entries.map(async ([index, task], slot) => {
                const generated = await runGenerationSlot(slot, snapshot, undefined, task);
                if (log.tasks) delete log.tasks[Number(index)];
                return generated;
            }));
            const images = [...log.images, ...resumed.flatMap((result) => result.status === "fulfilled" ? [result.value] : [])];
            await saveLog({ ...log, status: images.length ? "成功" : "失败", images, successCount: images.length, failCount: resumed.filter((item) => item.status === "rejected").length, durationMs: Date.now() - log.createdAt });
        } finally { resumingLogsRef.current.delete(log.id); setRunning(false); }
    };

    const retryResult = async (index: number) => {
        const task = results[index]?.task;
        const snapshot = task
            ? { text: prompt, config: { ...effectiveConfig, model: `builtin-${task.source}::${task.model}`, count: "1" }, references }
            : buildRequestSnapshot();
        if (!snapshot) return;
        setPreviewLog(null);
        setResults((value) => updateResultAt(value, index, { status: "pending", error: undefined, image: undefined }));
        const startedAt = performance.now();
        try {
            const image = await runGenerationSlot(index, snapshot, undefined, task);
            const previous = task && logs.find((log) => Object.values(log.tasks || {}).some((item) => item.id === task.id));
            if (previous) {
                const tasks = Object.fromEntries(Object.entries(previous.tasks || {}).filter(([, item]) => item.id !== task.id));
                await saveLog({ ...previous, status: "成功", tasks, images: [...previous.images, image], successCount: previous.successCount + 1, failCount: Math.max(0, previous.failCount - 1), thumbnails: [...previous.thumbnails, image.dataUrl] });
            } else await saveLog(buildLog({ prompt: snapshot.text, model: task ? `builtin-${task.source}::${task.model}` : model, config: { ...snapshot.config, count: "1" }, references: snapshot.references, durationMs: performance.now() - startedAt, successCount: 1, failCount: 0, status: "成功", images: [image] }));
            message.success("重试成功");
        } catch {
            // runGenerationSlot 已更新失败状态
        }
    };

    return (
        <>
            <GenerationWorkspace
                kind="image"
                onPasteImages={addReferences}
                onInsert={insertPickedAsset}
                onGenerate={() => void generate()}
                running={running}
                elapsedMs={elapsedMs}
                history={(close) => (
                    <GenerationHistory
                        logs={logs}
                        activeId={previewLog?.id}
                        onCreate={() => { createSession(); close(); }}
                        onDelete={deleteSelectedLogs}
                        onPreview={(log) => { void previewGenerationLog(log); close(); }}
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
                                className={`hover-scrollbar hover-scrollbar-hint flex min-h-20 w-full min-w-0 max-w-full gap-2 overflow-x-auto overflow-y-hidden rounded-xl border border-dashed p-2 overscroll-x-contain transition-colors ${isReferenceDragActive ? "border-primary bg-primary/5" : "border-border bg-background/65"}`}
                                onDragEnter={(event) => {
                                    event.preventDefault();
                                    dragDepthRef.current += 1;
                                    if (event.dataTransfer.types.includes("Files")) setIsReferenceDragActive(true);
                                }}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    event.dataTransfer.dropEffect = "copy";
                                }}
                                onDragLeave={(event) => {
                                    event.preventDefault();
                                    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
                                    if (!dragDepthRef.current) setIsReferenceDragActive(false);
                                }}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    dragDepthRef.current = 0;
                                    setIsReferenceDragActive(false);
                                    void addReferences(event.dataTransfer.files);
                                }}
                                onWheel={(event) => {
                                    if (event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
                                    event.preventDefault();
                                    event.currentTarget.scrollLeft += event.deltaY;
                                }}
                            >
                                {references.map((item, index) => (
                                    <div key={item.id} className="group relative size-20 shrink-0 overflow-hidden rounded-md border border-border">
                                        <ImageThumbnail src={item.dataUrl} storageKey={item.storageKey} alt={item.name} className="size-full object-cover" />
                                        <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">{imageReferenceLabel(index)}</span>
                                        <ReferenceOrderButtons index={index} total={references.length} onMove={(offset) => setReferences((value) => moveListItem(value, index, offset))} />
                                        <button
                                            type="button"
                                            className="absolute right-1 top-1 flex size-6 items-center justify-center rounded bg-black/60 text-white focus-visible:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0"
                                            onClick={() => setReferences((value) => value.filter((ref) => ref.id !== item.id))}
                                            aria-label="移除参考图"
                                        >
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </div>
                                ))}
                                {!references.length ? <button type="button" className="min-w-full rounded-lg text-xs text-muted-foreground hover:bg-accent/60 hover:text-accent-foreground" onClick={() => fileInputRef.current?.click()}>{isReferenceDragActive ? "松开即可添加参考图" : "点击或拖入参考图，也可在提示词框粘贴"}</button> : null}
                            </div>
                        </div>
                    </>
                }
            >
                {results.length ? (
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,230px),1fr))] gap-4">
                        {results.map((result, index) =>
                            result.status === "success" && result.image ? (
                                <ResultImageCard key={result.id} image={result.image} index={index} onEdit={addResultToReferences} onDownload={downloadImage} onSaveAsset={saveResultToAssets} onSaveGallery={saveResultToGallery} />
                            ) : result.status === "failed" ? (
                                <FailedImageCard key={result.id} error={result.error || "生成失败"} preview={result.preview} onPreview={() => setPreviewResultId(result.id)} onRetry={() => retryResult(index)} />
                            ) : (
                                <PendingImageCard key={result.id} preview={result.preview} onPreview={() => setPreviewResultId(result.id)} />
                            ),
                        )}
                    </div>
                ) : null}
            </GenerationWorkspace>
            <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(event) => {
                    void addReferences(event.target.files);
                    event.target.value = "";
                }}
            />
            <ImagePreviewModal open={Boolean(previewImage)} src={previewImage} title="生成预览" onClose={() => setPreviewResultId(null)} />
        </>
    );
}

function ResultImageCard({
    image,
    index,
    onEdit,
    onDownload,
    onSaveAsset,
    onSaveGallery,
}: {
    image: GeneratedImage;
    index: number;
    onEdit: (image: GeneratedImage, index: number) => void;
    onDownload: (image: GeneratedImage, index: number) => void;
    onSaveAsset: (image: GeneratedImage, index: number) => void;
    onSaveGallery: (image: GeneratedImage, index: number) => void;
}) {
    const thumbnail = useImageThumbnail(image.storageKey, image.dataUrl);
    return (
        <div className="studio-card-hover overflow-hidden">
            <Image width="100%" src={thumbnail} preview={{ src: image.dataUrl }} alt={`生成结果 ${index + 1}`} className="max-h-[60vh] bg-secondary/50 object-contain" />
            <div className="space-y-2 border-t border-border px-3 py-2.5">
                <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                    <span>
                        {image.width}x{image.height}
                    </span>
                    <span>{formatBytes(image.bytes)}</span>
                    <span>{formatDuration(image.durationMs)}</span>
                </div>
                <div className="grid min-w-0 grid-cols-2 gap-2">
                    <Tooltip title="添加到素材">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<FolderPlus className="size-3.5" />} onClick={() => void onSaveAsset(image, index)}>
                            素材
                        </Button>
                    </Tooltip>
                    <Tooltip title="加入画廊">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<LayoutGrid className="size-3.5" />} onClick={() => void onSaveGallery(image, index)}>
                            画廊
                        </Button>
                    </Tooltip>
                    <Tooltip title="加入参考图">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<PenLine className="size-3.5" />} onClick={() => void onEdit(image, index)}>
                            参考图
                        </Button>
                    </Tooltip>
                    <Tooltip title="下载">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<Download className="size-3.5" />} onClick={() => onDownload(image, index)}>
                            下载
                        </Button>
                    </Tooltip>
                </div>
            </div>
        </div>
    );
}

function PendingImageCard({ preview, onPreview }: { preview?: string; onPreview: () => void }) {
    return (
        <div className="relative aspect-square overflow-hidden rounded-xl border border-dashed border-border bg-secondary/40">
            <div
                className="absolute inset-0 opacity-60"
                style={{
                    backgroundImage: "radial-gradient(circle, var(--border) 1.4px, transparent 1.6px)",
                    backgroundSize: "16px 16px",
                }}
            />
            {preview ? <button type="button" aria-label="双击查看生成预览" className="absolute inset-0 h-full w-full cursor-zoom-in" onDoubleClick={onPreview} onClick={(event) => { if (event.detail === 0) onPreview(); }}><img src={preview} alt="生成预览" className="h-full w-full object-contain" /></button> : null}
            <div className={`pointer-events-none absolute flex flex-col items-center justify-center gap-2 text-sm ${preview ? "bottom-3 left-1/2 -translate-x-1/2 rounded-lg bg-background/85 px-3 py-2 text-foreground backdrop-blur" : "inset-0 text-muted-foreground"}`}>
                <LoaderCircle className={`${preview ? "size-4" : "size-6"} animate-spin`} />
                <span>{preview ? "生成中 · 预览" : "生成中"}</span>
            </div>
        </div>
    );
}

function FailedImageCard({ error, preview, onPreview, onRetry }: { error: string; preview?: string; onPreview: () => void; onRetry: () => void }) {
    return (
        <div className="overflow-hidden rounded-lg border border-red-200 bg-red-50 dark:border-red-950 dark:bg-red-950/20">
            <div className="relative flex aspect-square flex-col items-center justify-center gap-3 p-5 text-center">
                {preview ? <button type="button" aria-label="双击查看生成预览" className="absolute inset-0 h-full w-full cursor-zoom-in" onDoubleClick={onPreview} onClick={(event) => { if (event.detail === 0) onPreview(); }}><img src={preview} alt="生成失败前的预览" className="h-full w-full object-contain" /></button> : null}
                <div className={`pointer-events-none flex max-w-full flex-col gap-3 ${preview ? "absolute bottom-3 left-3 right-3 rounded-lg bg-background/90 p-3" : "relative"}`}>
                    <div className="text-sm font-medium text-red-600 dark:text-red-300">{preview ? "生成失败 · 上次预览" : "生成失败"}</div>
                    <Typography.Paragraph ellipsis={{ rows: 4 }} className="!mb-0 !text-xs !text-red-500 dark:!text-red-300">
                        {error}
                    </Typography.Paragraph>
                </div>
            </div>
            <div className="flex justify-end border-t border-red-200 p-3 dark:border-red-950">
                <Button size="small" danger onClick={onRetry}>
                    重试
                </Button>
            </div>
        </div>
    );
}

function updateResultAt(results: GenerationResult[], index: number, next: Partial<GenerationResult>) {
    return results.map((item, itemIndex) => (itemIndex === index ? { ...item, ...next } : item));
}

async function readStoredLogs() {
    if (typeof window === "undefined") return [];
    try {
        const values: GenerationLog[] = [];
        await logStore.iterate<GenerationLog, void>((value) => {
            values.push(value);
        });
        const logs = await Promise.all(values.map(normalizeLog));
        return logs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch {
        return [];
    }
}

async function normalizeLog(log: Partial<GenerationLog>): Promise<GenerationLog> {
    const references = await Promise.all(
        (log.references || []).map(async (item) => ({
            ...item,
            dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl),
        })),
    );
    const images = await Promise.all(
        (log.images || []).map(async (item) => ({
            ...item,
            dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl),
        })),
    );
    const config = normalizeLogConfig(log);
    return {
        id: log.id || nanoid(),
        createdAt: log.createdAt || Date.now(),
        title: log.title || log.model || "未命名",
        prompt: log.prompt || log.title || "",
        time: log.time || new Date().toLocaleString("zh-CN", { hour12: false }),
        model: log.model || config.imageModel || "",
        config,
        references,
        durationMs: log.durationMs || 0,
        successCount: log.successCount ?? log.imageCount ?? 0,
        failCount: log.failCount || 0,
        imageCount: log.imageCount || log.successCount || 0,
        size: log.size || config.size || "",
        quality: log.quality || config.quality || "",
        status: log.status || "成功",
        tasks: log.tasks,
        images,
        thumbnails: images.map((image) => image.dataUrl).filter(Boolean),
    };
}

function serializeLog(log: GenerationLog): GenerationLog {
    return {
        ...log,
        references: log.references.map((item) => ({ ...item, dataUrl: item.storageKey ? "" : item.dataUrl })),
        images: log.images.map((image) => ({ ...image, dataUrl: image.storageKey ? "" : image.dataUrl })),
        thumbnails: [],
    };
}

function normalizeLogConfig(log: Partial<GenerationLog>): GenerationLogConfig {
    return {
        model: log.config?.model || log.model || "",
        imageModel: log.config?.imageModel || log.model || "",
        quality: log.config?.quality || log.quality || "",
        size: log.config?.size || log.size || "",
        imageResolution: log.config?.imageResolution || "1k",
        count: log.config?.count || String(log.imageCount || log.successCount || 1),
    };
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

function buildLog({
    prompt,
    model,
    config,
    references,
    durationMs,
    successCount,
    failCount,
    status,
    images,
}: {
    prompt: string;
    model: string;
    config: GenerationLogConfig;
    references: ReferenceImage[];
    durationMs: number;
    successCount: number;
    failCount: number;
    status: GenerationLog["status"];
    images: GeneratedImage[];
}): GenerationLog {
    const logConfig = {
        model: config.model,
        imageModel: config.imageModel,
        quality: config.quality,
        size: config.size,
        imageResolution: config.imageResolution,
        count: config.count,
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
        durationMs,
        successCount,
        failCount,
        imageCount: Number(logConfig.count) || successCount,
        size: logConfig.size,
        quality: logConfig.quality,
        status,
        images,
        thumbnails: images.map((image) => image.dataUrl).filter(Boolean),
    };
}
