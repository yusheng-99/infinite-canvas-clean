"use client";
import { ImageThumbnail } from "@/components/image-thumbnail";

import { App, Button, Empty, Input, Segmented } from "antd";
import { ExternalLink, Heart, Image as ImageIcon, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { readGeneratedImages, type GeneratedImageItem, type GeneratedSource } from "@/lib/generated-images";
import { modelOptionName } from "@/stores/use-config-store";
import { useGalleryStore } from "@/stores/use-gallery-store";

export default function GeneratedPage() {
    const { message } = App.useApp();
    const projects = useCanvasStore((state) => state.projects);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const galleryItems = useGalleryStore((state) => state.items);
    const galleryHydrated = useGalleryStore((state) => state.hydrated);
    const addGalleryItem = useGalleryStore((state) => state.addItem);
    const [items, setItems] = useState<GeneratedImageItem[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [keyword, setKeyword] = useState("");
    const [source, setSource] = useState<"all" | GeneratedSource>("all");
    const [previewOpen, setPreviewOpen] = useState(false);
    const [previewIndex, setPreviewIndex] = useState(0);

    useEffect(() => {
        if (!canvasHydrated) return;
        let cancelled = false;
        setLoaded(false);
        void readGeneratedImages(projects).then((next) => {
            if (cancelled) return;
            setItems(next);
            setLoaded(true);
        });
        return () => {
            cancelled = true;
        };
    }, [canvasHydrated, projects]);

    const filtered = useMemo(() => {
        const q = keyword.trim().toLowerCase();
        return items.filter((item) => (source === "all" || item.source === source) && (!q || `${item.title} ${item.prompt} ${item.model} ${item.sourceLabel}`.toLowerCase().includes(q)));
    }, [items, keyword, source]);
    const galleryKeys = useMemo(() => new Set(galleryItems.map((item) => item.storageKey || item.url)), [galleryItems]);
    const previewItem = previewOpen ? filtered[previewIndex] : null;
    const handlePrev = useCallback(() => setPreviewIndex((value) => (value - 1 + filtered.length) % filtered.length), [filtered.length]);
    const handleNext = useCallback(() => setPreviewIndex((value) => (value + 1) % filtered.length), [filtered.length]);

    const saveToGallery = async (item: GeneratedImageItem) => {
        if (!galleryHydrated) return message.warning("画廊数据仍在加载，请稍后再试");
        const key = item.storageKey || item.url;
        if (galleryKeys.has(key)) return message.info("这张图片已经在画廊中");
        try {
            await addGalleryItem({ title: item.title, url: item.url, storageKey: item.storageKey, width: item.width, height: item.height, bytes: item.bytes, mimeType: item.mimeType, source: item.sourceLabel, note: item.prompt });
            message.success("已加入画廊");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "加入画廊失败");
        }
    };

    return (
        <main className="app-page thin-scrollbar">
            <div className="app-page-container flex min-h-full flex-col gap-5">
                <header className="flex flex-col gap-4 border-b border-border/70 pb-5 lg:flex-row lg:items-end lg:justify-between">
                    <div>
                        <p className="page-eyebrow">GENERATED ARCHIVE</p>
                        <div className="mt-2 flex items-baseline gap-3">
                            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">生成图库</h1>
                            <span className="font-mono text-xs text-muted-foreground tabular-nums">{loaded ? `${filtered.length} 张` : "读取中..."}</span>
                        </div>
                        <p className="mt-1.5 text-sm text-muted-foreground">自动汇总生图工作台与画布的生成结果，支持溯源跳转和一键收藏到画廊。</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Segmented
                            value={source}
                            options={[{ label: "全部", value: "all" }, { label: "生图工作台", value: "workbench" }, { label: "画布", value: "canvas" }]}
                            onChange={(value) => setSource(value as typeof source)}
                        />
                        <Input allowClear prefix={<Search className="size-3.5 text-muted-foreground" />} placeholder="搜索提示词或模型" value={keyword} onChange={(event) => setKeyword(event.target.value)} className="w-full sm:w-64" />
                    </div>
                </header>

                {!loaded ? null : filtered.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center py-24">
                        <Empty image={<ImageIcon className="mx-auto size-12 text-muted-foreground/50" />} description={<span className="text-muted-foreground">{items.length ? "没有符合筛选条件的图片" : "还没有生成图片"}</span>}>
                            {!items.length ? <Link to="/image"><Button type="primary">去生图工作台</Button></Link> : null}
                        </Empty>
                    </div>
                ) : (
                    <div className="content-fade-in grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                        {filtered.map((item, index) => {
                            const collected = galleryKeys.has(item.storageKey || item.url);
                            return (
                                <article key={item.id} className="studio-card-hover group relative overflow-hidden">
                                    <button type="button" className="block w-full text-left" onClick={() => { setPreviewIndex(index); setPreviewOpen(true); }}>
                                        <ImageThumbnail src={item.url} storageKey={item.storageKey} alt={item.title} className="block aspect-[4/3] w-full object-cover" loading="lazy" decoding="async" />
                                        <span className="pointer-events-none absolute inset-x-0 top-0 truncate bg-gradient-to-b from-black/65 to-transparent px-3 pb-7 pt-2.5 text-[11px] font-medium text-white">{item.sourceLabel}</span>
                                    </button>
                                    <div className="flex h-[58px] items-center justify-between gap-2 px-3">
                                        <div className="min-w-0">
                                            <div className="truncate text-sm font-medium text-foreground">{item.title}</div>
                                            <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground tabular-nums">{item.model ? modelOptionName(item.model) : "未记录模型"} · {formatImageDate(item.createdAt)}</div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-0.5">
                                            {item.projectId ? (
                                                <Link to={`/canvas/${item.projectId}`} className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition hover:bg-secondary hover:text-foreground" title="前往所在画布">
                                                    <ExternalLink className="size-3.5" />
                                                </Link>
                                            ) : null}
                                            <button type="button" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition hover:bg-primary/10 hover:text-primary disabled:text-primary" disabled={!galleryHydrated || collected} onClick={() => void saveToGallery(item)} aria-label={collected ? "已在画廊" : "加入画廊"} title={!galleryHydrated ? "画廊加载中" : collected ? "已在画廊" : "加入画廊"}>
                                                <Heart className={`size-4 ${collected ? "fill-current" : ""}`} />
                                            </button>
                                        </div>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
            </div>

            <ImagePreviewModal open={Boolean(previewItem)} src={previewItem?.url} title={previewItem?.title} onClose={() => setPreviewOpen(false)} onPrev={filtered.length > 1 ? handlePrev : undefined} onNext={filtered.length > 1 ? handleNext : undefined} counter={filtered.length > 1 ? `${previewIndex + 1}/${filtered.length}` : undefined} />
        </main>
    );
}

function formatImageDate(value: number) {
    if (!value) return "时间未知";
    return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(value);
}
