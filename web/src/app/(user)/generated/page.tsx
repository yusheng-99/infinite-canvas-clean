"use client";
import { MediaTransfer } from "@/components/media-transfer";
import { CompareButton } from "@/components/image-comparison";
import { PageSketch } from "@/components/studio-art";
import { ImageThumbnail } from "@/components/image-thumbnail";

import { App, Button, Input, Pagination, Segmented, Spin } from "antd";
import { ExternalLink, Heart, Image as ImageIcon, Search } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { getGeneratedImages, type GeneratedImageItem, type GeneratedSource } from "@/lib/generated-images";
import { modelOptionName } from "@/stores/use-config-store";
import { useGalleryStore } from "@/stores/use-gallery-store";

const DEFAULT_PAGE_SIZE = 40;

export default function GeneratedPage() {
    const { message } = App.useApp();
    const scrollRef = useRef<HTMLElement>(null);
    const projects = useCanvasStore((state) => state.projects);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const galleryItems = useGalleryStore((state) => state.items);
    const galleryHydrated = useGalleryStore((state) => state.hydrated);
    const addGalleryItem = useGalleryStore((state) => state.addItem);
    const [items, setItems] = useState<GeneratedImageItem[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [keyword, setKeyword] = useState("");
    const deferredKeyword = useDeferredValue(keyword);
    const [source, setSource] = useState<"all" | GeneratedSource>("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [previewIndex, setPreviewIndex] = useState(0);

    useEffect(() => {
        if (!canvasHydrated) return;
        let cancelled = false;
        void getGeneratedImages().then(({ items: next }) => {
            if (cancelled) return;
            setItems(next);
            setLoaded(true);
        }).catch(() => {
            if (!cancelled) {
                setLoaded(true);
                message.error("暂时无法读取生成图库，请检查本地服务");
            }
        });
        return () => {
            cancelled = true;
        };
    }, [canvasHydrated, projects, message]);

    const filtered = useMemo(() => {
        const q = deferredKeyword.trim().toLowerCase();
        return items.filter((item) => (source === "all" || item.source === source) && (!q || item.searchText.includes(q)));
    }, [items, deferredKeyword, source]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filtered.length / pageSize));
        setPage((current) => Math.min(current, maxPage));
    }, [filtered.length, pageSize]);

    const pagedItems = useMemo(() => {
        const start = (page - 1) * pageSize;
        return filtered.slice(start, start + pageSize);
    }, [filtered, page, pageSize]);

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
        <main ref={scrollRef} className="app-page thin-scrollbar">
            <div className="app-page-container flex min-h-full flex-col gap-5">
                <header className="library-toolbar">
                    <div className="flex flex-wrap items-center gap-2">
                        <Segmented
                            value={source}
                            options={[{ label: "全部", value: "all" }, { label: "生图工作台", value: "workbench" }, { label: "画布", value: "canvas" }]}
                            onChange={(value) => {
                                setPage(1);
                                setSource(value as typeof source);
                            }}
                        />
                        <span className="text-xs text-muted-foreground tabular-nums">{loaded ? `${filtered.length} 张` : "读取中…"}</span>
                    </div>
                    <div className="w-full sm:max-w-xs">
                        <Input
                            allowClear
                            prefix={<Search className="size-4 text-muted-foreground" />}
                            placeholder="搜索提示词、模型或画布"
                            value={keyword}
                            onChange={(event) => {
                                setPage(1);
                                setKeyword(event.target.value);
                            }}
                        />
                    </div>
                </header>

                {!loaded ? (
                    <div className="studio-well"><Spin /></div>
                ) : filtered.length === 0 ? (
                    <section className="studio-well">
                        <PageSketch icon={ImageIcon} />
                        <h2 className="text-lg font-semibold text-foreground">{items.length ? "没有匹配的图片" : "还没有生成图片"}</h2>
                        {items.length ? (
                            <Button onClick={() => { setKeyword(""); setSource("all"); }}>清除筛选</Button>
                        ) : (
                            <>
                                <p>生图工作台和画布的生成结果会自动汇集到这里。</p>
                                <Link to="/image" className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground hover:opacity-90">去生图工作台</Link>
                            </>
                        )}
                    </section>
                ) : (
                    <>
                        <div className="library-grid content-fade-in">
                            {pagedItems.map((item, index) => {
                                const collected = galleryKeys.has(item.storageKey || item.url);
                                return (
                                    <article key={item.id} className="studio-card-hover group relative overflow-hidden">
                                        <button type="button" className="relative block w-full overflow-hidden text-left" onClick={() => { setPreviewIndex((page - 1) * pageSize + index); setPreviewOpen(true); }}>
                                            <ImageThumbnail src={item.url} storageKey={item.storageKey} alt={item.title} className="block aspect-[4/3] w-full bg-secondary object-cover transition-transform duration-300 group-hover:scale-[1.035]" loading="lazy" decoding="async" />
                                            <span className="pointer-events-none absolute bottom-2.5 left-2.5 max-w-[85%] truncate rounded-md bg-black/50 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-md">{item.sourceLabel}</span>
                                        </button>
                                        <div className="px-3.5 pt-2 pb-3">
                                            <div className="flex items-center gap-0.5">
                                                <div className="mr-auto min-w-0 truncate text-sm font-medium text-foreground" title={item.title}>{item.title}</div>
                                                <CompareButton image={item} />
                                                <MediaTransfer media={item} />
                                                {item.projectId ? (
                                                    <Link to={`/canvas/${item.projectId}`} className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition hover:bg-secondary hover:text-foreground" title="前往所在画布">
                                                        <ExternalLink className="size-3.5" />
                                                    </Link>
                                                ) : null}
                                                <button type="button" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:text-destructive" disabled={!galleryHydrated || collected} onClick={() => void saveToGallery(item)} aria-label={collected ? "已在画廊" : "加入画廊"} title={!galleryHydrated ? "画廊加载中" : collected ? "已在画廊" : "加入画廊"}>
                                                    <Heart className={`size-4 ${collected ? "fill-current" : ""}`} />
                                                </button>
                                            </div>
                                            <div className="mt-0.5 flex gap-2 text-xs text-muted-foreground tabular-nums">
                                                <span className="min-w-0 flex-1 truncate" title={item.model}>{item.model ? modelOptionName(item.model) : "未记录模型"}</span>
                                                <span className="shrink-0">{formatImageDate(item.createdAt)}</span>
                                            </div>
                                        </div>
                                    </article>
                                );
                            })}
                        </div>
                        <div className="flex justify-center py-4">
                            <Pagination
                                current={page}
                                pageSize={pageSize}
                                total={filtered.length}
                                showSizeChanger
                                responsive
                                showQuickJumper
                                pageSizeOptions={[24, 40, 80, 120]}
                                onChange={(nextPage, nextPageSize) => {
                                    setPage(nextPage);
                                    setPageSize(nextPageSize);
                                    scrollRef.current?.scrollTo({ top: 0 });
                                }}
                            />
                        </div>
                    </>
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
