"use client";
import { MediaTransfer } from "@/components/media-transfer";
import { CompareButton } from "@/components/image-comparison";
import { PoseLibrary } from "@/components/pose-library";
import { poseImageUrl } from "@/services/api/poses";

import { ArrowLeft, ArrowRight, ClipboardPaste, Download, FolderPlus, LayoutGrid, LoaderCircle, PenLine, PersonStanding, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { App, Button, Image, Tooltip, Typography } from "antd";
import { saveAs } from "file-saver";

import { generationMediaAvailable } from "@/lib/local-storage-client";
import { useGenerationRecords, type RunMode } from "../use-generation-records";
import { executeImageSlots, imageSlots, requestHash, retrySlots, type GeneratedImage, type GenerationLog, type GenerationLogConfig, type RetryProgress } from "./generation-slots";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { ImageThumbnail } from "@/components/image-thumbnail";
import { useSendToStudio } from "@/hooks/use-send-to-studio";
import { useImageThumbnail } from "@/hooks/use-image-thumbnail";
import { useDraftField, usePromptDraft } from "@/stores/use-studio-draft";
import { GenerationWorkspace } from "../generation-workspace";
import { GenerationHistory } from "../generation-history";
import type { InsertAssetPayload } from "@/app/(user)/canvas/components/asset-picker-modal";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { fireflyImageSettings } from "@/lib/firefly-image";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { nanoid } from "nanoid";
import { formatBytes, formatDuration } from "@/lib/image-utils";
import { playImageSuccessSound } from "@/lib/image-success-sound";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { useAssetStore } from "@/stores/use-asset-store";
import { useGalleryStore } from "@/stores/use-gallery-store";
import type { ReferenceImage } from "@/types/image";
const RESULT_ACTION_BUTTON_CLASS = "min-w-0 px-1.5 [&_.ant-btn-icon]:shrink-0 [&>span:last-child]:min-w-0 [&>span:last-child]:truncate";

export default function ImagePage() {
    const { message } = App.useApp();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const updateConfigPatch = useConfigStore((state) => state.updateConfigPatch);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const { prompt, setPrompt, replacePrompt } = usePromptDraft("image");
    const [references, setReferences] = useDraftField("imageRefs");
    const { history, previewLog, running, elapsedMs, select, save, run, remove } = useGenerationRecords<GenerationLog>("image_generation_logs", normalizeLog, serializeLog, continueTask);
    const [previews, setPreviews] = useState<Record<string, string>>({});
    const [retries, setRetries] = useState<Record<string, RetryProgress>>({});
    const [previewResultId, setPreviewResultId] = useState<string | null>(null);
    const preparing = useRef(false);
    const [isReferenceDragActive, setIsReferenceDragActive] = useState(false);
    const [poseLibraryOpen, setPoseLibraryOpen] = useState(false);

    const model = effectiveConfig.imageModel || effectiveConfig.model;
    const generationCount = Math.max(1, Math.min(10, Number(config.count) || 1));
    const results = imageSlots(previewLog);
    const retryable = retrySlots(previewLog);
    const previewImage = previewResultId ? previews[previewResultId] : undefined;

    const execute = async (log: GenerationLog, mode: RunMode) => {
        const next = await executeImageSlots(log, effectiveConfig, mode, save, (slot, url) => {
            setPreviews((items) => ({ ...items, [`${log.revision}:${slot}`]: url }));
        }, (slot, progress) => {
            setRetries((items) => ({ ...items, [`${log.revision}:${slot}`]: progress }));
        });
        const added = next.successCount - log.successCount;
        if (added > 0) {
            message.success(`已生成 ${added} 张图片`);
            playImageSuccessSound(config);
        } else if (next.failCount) message.warning("未生成新图片，可以查看失败原因");
        else message.warning("结果尚未确认，请先核对原任务");
    };

    function continueTask(log: GenerationLog, mode: "resume" | "query") {
        const pending = Object.keys(log.tasks || {}).map(Number).filter((slot) => Number.isInteger(slot) && log.tasks?.[slot]?.ids?.length);
        if (pending.length) void run({ ...log, pending }, mode, (claimed) => execute(claimed, mode));
    }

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
        if (running || preparing.current) return;
        const promptText = prompt.trim();
        if (!promptText) return message.error("请输入生图提示词");
        if (!isAiConfigReady(effectiveConfig, model)) {
            message.warning("请先完成配置");
            openConfigDialog(true);
            return;
        }
        const requestConfig = { ...effectiveConfig, model, imageModel: model, count: String(generationCount) };
        const firefly = fireflyImageSettings(requestConfig);
        if (firefly?.error) return message.warning(firefly.error);
        if (firefly) requestConfig.quality = firefly.quality;
        const log = buildLog({
            prompt: promptText, model, config: requestConfig,
            references: [...references], durationMs: 0, successCount: 0, failCount: 0, status: "生成中", images: [],
        });
        preparing.current = true;
        try {
            log.requestHash = await requestHash(log, effectiveConfig);
            log.pending = Array.from({ length: generationCount }, (_, index) => index);
            setPreviews({});
            setRetries({});
            await run(log, "new", (claimed) => execute(claimed, "new"));
        } catch {
            message.error("无法核对生成参数，本次请求未提交");
        } finally {
            preparing.current = false;
        }
    };

    const retryResult = async (slots: number[], query = false) => {
        if (!previewLog || (!query && running) || preparing.current || !slots.length) return;
        const log = previewLog;
        if (slots.some((slot) => query ? !log.tasks?.[slot]?.ids?.length : !retryable.includes(slot))) return;
        preparing.current = true;
        try {
            if (!query && (!isAiConfigReady(effectiveConfig, log.model) || !log.requestHash || await requestHash(log, effectiveConfig) !== log.requestHash)) {
                message.warning("原渠道或生成参数已变化，未提交。请恢复原配置后再试");
                return;
            }
            if (!query) {
                const keys = log.references.flatMap((ref) => ref.storageKey ? [ref.storageKey] : []);
                if (log.references.some((ref) => !ref.storageKey && !ref.dataUrl.startsWith("data:image/")) || !await generationMediaAvailable(keys)) {
                    message.warning("原参考图不完整，已停止重试，未提交任何图片");
                    return;
                }
            }
            const mode = query ? "query" : "retry";
            const failures = { ...log.failures };
            for (const slot of slots) delete failures[slot];
            await run({ ...log, failures, pending: slots }, mode, (claimed) => execute(claimed, mode));
        } catch {
            message.error("无法核对原记录，未提交重试");
        } finally {
            preparing.current = false;
        }
    };

    async function insertReference(url: string, name: string, poseOnly = false) {
        const stored = await uploadImage(url);
        const reference: ReferenceImage = {
            id: nanoid(), name, type: stored.mimeType, dataUrl: stored.url, storageKey: stored.storageKey,
            role: poseOnly ? "pose" : undefined,
        };
        setReferences((value) => [...value, reference]);
    }

    const insertPickedAsset = async (payload: InsertAssetPayload) => {
        if (payload.kind === "text") {
            replacePrompt(payload.content);
        } else if (payload.kind === "image") {
            await insertReference(payload.dataUrl, payload.title);
        } else {
            message.warning("生图工作台只能使用文本或图片素材");
        }
    };

    const createSession = () => {
        setPrompt("");
        setReferences([]);
        select(null);
        setPreviews({});
    };

    const applyGenerationLog = (log: GenerationLog) => {
        replacePrompt(log.prompt);
        setReferences(log.references || []);
        const { quality, size, imageResolution, count, background } = log.config;
        updateConfigPatch({ imageModel: log.config.imageModel || log.model, quality, size, imageResolution, count, background: background || "" });
        message.success("已套用提示词、参数和参考素材");
    };

    return (
        <>
            <PoseLibrary open={poseLibraryOpen} onClose={() => setPoseLibraryOpen(false)}
                onInsert={(pose) => insertReference(poseImageUrl(pose.id, pose.depth), `${pose.title}.${pose.depth ? "webp" : "png"}`, pose.poseOnly)} />
            <GenerationWorkspace
                kind="image"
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
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
                                <span className="text-sm font-semibold text-foreground">参考图</span>
                                <div className="flex items-center gap-1">
                                    <Button size="small" type="text" icon={<PersonStanding className="size-3.5" />} onClick={() => setPoseLibraryOpen(true)}>
                                        动作库
                                    </Button>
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
                                        <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">{imageReferenceLabel(index)}{item.role === "pose" && " · 动作"}</span>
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
                {previewLog ? (
                    <div className="space-y-3">
                        {retryable.length > 0 && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 px-3 py-2.5">
                                <span className="text-xs text-muted-foreground">按原参数重新提交，不重复生成成功或待核对的图片</span>
                                <Button disabled={running} onClick={() => void retryResult(retryable)}>仅重试失败的 {retryable.length} 张</Button>
                            </div>
                        )}
                        {!retryable.length && previewLog.failCount > 0 && previewLog.status !== "生成中" && (
                            <p className="text-xs text-muted-foreground">原记录缺少可核实的失败位置或参数，不会重复提交。</p>
                        )}
                        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,230px),1fr))] gap-4">
                            {results.map(({ slot, image, task, pending, error }) => {
                                const key = `${previewLog.revision}:${slot}`;
                                const onPreview = () => setPreviewResultId(key);
                                if (image) return <ResultImageCard key={image.id} image={image} index={slot} prompt={previewLog.prompt} />;
                                if (pending) return <PendingImageCard key={key} preview={previews[key]} retry={retries[key]} onPreview={onPreview} />;
                                return <FailedImageCard key={key} error={error || "生成结果待核对"} preview={previews[key]} onPreview={onPreview}
                                    action={task ? "query" : retryable.includes(slot) ? "retry" : undefined}
                                    busy={task ? previewLog.status === "生成中" : running} onRetry={() => void retryResult([slot], Boolean(task))} />;
                            })}
                        </div>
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

function ResultImageCard({ image, index, prompt }: { image: GeneratedImage; index: number; prompt: string }) {
    const { message } = App.useApp();
    const addAsset = useAssetStore((state) => state.addAsset);
    const addGalleryItem = useGalleryStore((state) => state.addItem);
    const send = useSendToStudio();
    const thumbnail = useImageThumbnail(image.storageKey, image.dataUrl);
    const title = `${prompt.slice(0, 24) || "生成结果"} · ${index + 1}`;
    const media = { ...image, url: image.dataUrl, title };
    const saveResult = async (target: "asset" | "gallery") => {
        try {
            const stored = image.storageKey ? {
                url: image.dataUrl, storageKey: image.storageKey, width: image.width, height: image.height,
                bytes: image.bytes, mimeType: image.mimeType || "image/png",
            } : await uploadImage(image.dataUrl);
            if (target === "asset") {
                const { url, ...data } = stored;
                addAsset({ kind: "image", title, coverUrl: url, tags: [], source: "生图工作台",
                    data: { ...data, dataUrl: url }, metadata: { source: "image-page", prompt } });
                message.success("已加入我的素材");
            } else {
                await addGalleryItem({ ...stored, title, source: "生图工作台", note: prompt });
                message.success("已加入画廊");
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存图片失败");
        }
    };

    return (
        <div className="studio-card-hover overflow-hidden">
            <Image width="100%" src={thumbnail} preview={{ src: image.dataUrl }} alt={`生成结果 ${index + 1}`} className="max-h-[60vh] bg-secondary/50 object-contain" />
            <div className="space-y-2 border-t border-border px-3 py-2.5">
                <div className="flex items-center gap-1">
                    <div className="flex min-w-0 flex-1 flex-wrap gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                        <span>{image.width}×{image.height}</span>
                        <span>{formatBytes(image.bytes)}</span>
                        {Number.isFinite(image.durationMs) && <span>{formatDuration(image.durationMs)}</span>}
                    </div>
                    <CompareButton image={media} />
                    <MediaTransfer media={media} />
                </div>
                <div className="grid min-w-0 grid-cols-2 gap-2">
                    <Tooltip title="添加到素材">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<FolderPlus className="size-3.5" />} onClick={() => void saveResult("asset")}>
                            素材
                        </Button>
                    </Tooltip>
                    <Tooltip title="加入画廊">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<LayoutGrid className="size-3.5" />} onClick={() => void saveResult("gallery")}>
                            画廊
                        </Button>
                    </Tooltip>
                    <Tooltip title="加入参考图">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<PenLine className="size-3.5" />} onClick={() => void send(media, "image")}>
                            参考图
                        </Button>
                    </Tooltip>
                    <Tooltip title="下载">
                        <Button className={RESULT_ACTION_BUTTON_CLASS} size="small" icon={<Download className="size-3.5" />} onClick={() => saveAs(image.dataUrl, `image-${index + 1}.png`)}>
                            下载
                        </Button>
                    </Tooltip>
                </div>
            </div>
        </div>
    );
}

function PendingImageCard({ preview, retry, onPreview }: { preview?: string; retry?: RetryProgress; onPreview: () => void }) {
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
                <span aria-live="polite">{retry ? `第 ${retry.count} 次重试中` : preview ? "生成中 · 预览" : "生成中"}</span>
                {retry && <>
                    <span className="max-w-full px-3 text-center text-xs">{retry.message}</span>
                    <Button className="pointer-events-auto" size="small" onClick={retry.pause}>暂停重试</Button>
                </>}
            </div>
        </div>
    );
}

function FailedImageCard({ error, preview, onPreview, action, busy, onRetry }: { error: string; preview?: string; onPreview: () => void; action?: "query" | "retry"; busy: boolean; onRetry: () => void }) {
    const failed = action === "retry";
    return (
        <div className={`overflow-hidden rounded-xl border ${failed ? "border-destructive/25 bg-destructive/5 text-destructive" : "border-border bg-secondary/40 text-muted-foreground"}`}>
            <div className="relative flex aspect-square flex-col items-center justify-center gap-3 p-5 text-center">
                {preview ? <button type="button" aria-label="双击查看生成预览" className="absolute inset-0 h-full w-full cursor-zoom-in" onDoubleClick={onPreview} onClick={(event) => { if (event.detail === 0) onPreview(); }}><img src={preview} alt="生成失败前的预览" className="h-full w-full object-contain" /></button> : null}
                <div className={`pointer-events-none flex max-w-full flex-col gap-3 ${preview ? "absolute bottom-3 left-3 right-3 rounded-lg bg-background/90 p-3" : "relative"}`}>
                    <div className="text-sm font-medium">{failed ? "生成失败" : "结果待核对"}</div>
                    <Typography.Paragraph ellipsis={{ rows: 4 }} className="!mb-0 !text-xs !text-inherit">
                        {error}
                    </Typography.Paragraph>
                </div>
            </div>
            {action && <div className="flex justify-end border-t border-border p-3">
                <Button size="small" danger={failed} disabled={busy} onClick={onRetry}>{failed ? "重试这 1 张" : "继续原任务"}</Button>
            </div>}
        </div>
    );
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
    const failures = { ...log.failures };
    for (const slot of log.pending || []) {
        if (!log.tasks?.[slot] && !images.some((image) => image.slot === slot)) failures[slot] = "unknown";
    }
    return {
        id: log.id || nanoid(),
        requestHash: log.requestHash,
        revision: log.revision,
        failures,
        taskMessages: log.taskMessages,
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
        status: log.status === "生成中" && !Object.keys(log.tasks || {}).length ? "失败" : log.status || "成功",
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
        background: log.config?.background,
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
        background: config.background,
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
