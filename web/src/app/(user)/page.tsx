import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpLeft, ChevronsDown, ChevronsUp, ChevronRight, ImagePlus, Plus, Undo2, Video, X } from "lucide-react";
import { Link } from "react-router-dom";

import { useCreateCanvas } from "./canvas/use-canvas-projects";
import { useVisibleCanvasProjects } from "./canvas/stores/use-canvas-ui-store";
import { CanvasProjectCard } from "./canvas/components/canvas-project-card";
import { createCanvasNode } from "./canvas/constants";
import { useCanvasStore } from "./canvas/stores/use-canvas-store";
import { CanvasNodeType } from "./canvas/types";
import { studioExamples } from "./studio-examples";
import { usePromptDraft } from "@/stores/use-studio-draft";
import { StudioFlight } from "@/components/studio-art";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { ImageThumbnail } from "@/components/image-thumbnail";
import { getGeneratedImages, type GeneratedImageItem } from "@/lib/generated-images";

export default function IndexPage() {
    const [hideArtwork, setHideArtwork] = useState(() => localStorage.getItem("studio:compact-home") === "1");
    const page = useRef<HTMLElement>(null);
    const editor = useRef<HTMLTextAreaElement>(null);
    const projects = useVisibleCanvasProjects();
    const hydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCreateCanvas();
    const compact = hideArtwork && projects.length > 0;
    const [imagesError, setImagesError] = useState(false);
    const { prompt, setPrompt, replacePrompt, undoPrompt } = usePromptDraft("home");
    const [recentImages, setRecentImages] = useState<GeneratedImageItem[]>([]);
    const [imageCount, setImageCount] = useState(0);
    const [previewIndex, setPreviewIndex] = useState<number | null>(null);
    const preview = previewIndex === null ? null : recentImages[previewIndex];
    const recentProjects = useMemo(
        () => [...projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 4),
        [projects],
    );

    useEffect(() => {
        if (!hydrated) return;
        let cancelled = false;
        void getGeneratedImages(6).then(({ items, total }) => {
            if (cancelled) return;
            setRecentImages(items);
            setImageCount(total);
            setImagesError(false);
        }).catch(() => { if (!cancelled) setImagesError(true); });
        return () => { cancelled = true; };
    }, [hydrated, projects]);

    const startCanvas = () => {
        if (!hydrated || !page.current) return;
        const content = prompt.trim();
        const title = content.slice(0, 24) || `无限画布 ${projects.length + 1}`;
        const center = { x: page.current.clientWidth / 2, y: page.current.clientHeight / 2 };
        const nodes = content ? [createCanvasNode(CanvasNodeType.Text, center, { content, status: "success" })] : [];
        void createProject(title, nodes);
    };

    function useExample(value: string) {
        replacePrompt(value);
        page.current?.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
        editor.current?.focus({ preventScroll: true });
    }

    return (
        <main ref={page} className="app-page thin-scrollbar">
            <div className="app-page-container @container flex flex-col gap-7 lg:gap-8">
                <section className={compact ? "relative pt-8" : "relative isolate flex min-h-[356px] items-end overflow-hidden rounded-3xl bg-linear-to-b from-[#bae4f1] to-[#fff0d9] px-3 pt-40 pb-4 shadow-[var(--paper-shadow)] dark:from-[#29395f] dark:to-[#525581] @min-[640px]:aspect-[3.45] @min-[640px]:min-h-[278px] @min-[640px]:items-center @min-[640px]:px-[3.8%] @min-[640px]:py-6"}>
                    {projects.length > 0 && (
                        <button
                            type="button"
                            className={`absolute right-3 z-10 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs transition-colors hover:bg-accent ${compact ? "top-0 text-muted-foreground" : "top-3 bg-card/90 text-foreground"}`}
                            aria-expanded={!compact}
                            onClick={() => {
                                localStorage.setItem("studio:compact-home", compact ? "0" : "1");
                                setHideArtwork(!compact);
                            }}
                        >
                            {compact ? <ChevronsDown className="size-3.5" /> : <ChevronsUp className="size-3.5" />}
                            {compact ? "展开插画" : "收起插画"}
                        </button>
                    )}
                    {!compact && <>
                        <svg aria-hidden="true" viewBox="0 0 1100 92" preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 -z-10 h-[25%] w-full fill-[#95cfc8] dark:fill-[#454a72]">
                            <path d="M0 13Q117 63 225 38T435 39T727 66Q870 14 944 44Q1038 48 1100 6V92H0Z" opacity=".5" />
                            <path d="M0 44Q85 32 213 66T443 59T728 82Q873 65 937 67T1100 30V92H0Z" />
                        </svg>
                        <StudioFlight />
                    </>}
                    <div className={compact ? "w-full" : "relative w-full @min-[640px]:w-[49%] @min-[640px]:min-w-[298px]"}>
                        {!compact && <h2 className="mb-4 text-center text-[25px] leading-tight font-bold tracking-tight text-[#29293d] dark:text-[#fff8e5] @min-[640px]:mb-5 @min-[640px]:text-left @min-[640px]:text-[clamp(27px,3.1cqw,42px)]">
                            今天，<span className="relative">
                                画点
                                <svg aria-hidden="true" viewBox="0 0 108 15" className="absolute -right-[5%] -bottom-[.17em] w-[110%] fill-[#f67547] dark:fill-[#ffce69]">
                                    <path d="M2 9C19 2 72 -3 104 4Q110 6 103 8Q57 6 6 14Q-2 14 2 9Z" />
                                </svg>
                            </span>什么？
                        </h2>}
                        <div className="rounded-2xl border border-card/70 bg-card/95 p-2.5 shadow-[0_5px_0_#22204814,0_12px_30px_#2220480f] transition-colors focus-within:border-primary @min-[760px]:p-3.5">
                            <div className="flex items-start gap-1">
                                <textarea
                                    ref={editor}
                                    aria-label="创作提示词"
                                    value={prompt}
                                    onChange={(event) => setPrompt(event.target.value)}
                                    placeholder="写下一个点子，或从空白画布开始…"
                                    className="thin-scrollbar h-16 min-w-0 flex-1 resize-none bg-transparent px-1.5 pt-1 text-[14px] leading-6 text-foreground outline-none placeholder:text-muted-foreground @min-[990px]:h-[76px] @min-[990px]:text-[15px]"
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                                            event.preventDefault();
                                            startCanvas();
                                        }
                                    }}
                                />
                                <div className="flex flex-col gap-1">
                                    {prompt && (
                                        <button type="button" className="icon-button size-7 rounded-full" aria-label="清空提示词" onClick={() => { replacePrompt(""); editor.current?.focus(); }}>
                                            <X className="size-4" />
                                        </button>
                                    )}
                                    {undoPrompt && (
                                        <button type="button" className="icon-button size-7 rounded-full bg-accent text-accent-foreground" aria-label="恢复原提示词" title="恢复原提示词" onClick={() => { undoPrompt(); editor.current?.focus(); }}>
                                            <Undo2 className="size-4" />
                                        </button>
                                    )}
                                </div>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs font-medium @max-[335px]:[&_svg]:hidden @min-[900px]:gap-2 @min-[930px]:text-sm">
                                <button type="button" onClick={startCanvas} disabled={!hydrated} className="inline-flex h-9 items-center gap-1 rounded-full bg-primary px-2.5 font-semibold text-primary-foreground transition-[filter] hover:brightness-95 disabled:opacity-60 @min-[930px]:h-10 @min-[930px]:gap-1.5 @min-[930px]:px-4" title="新建画布（Ctrl / ⌘ + Enter）">
                                    <Plus className="size-4" />新建画布
                                </button>
                                <Link to="/image" state={{ prompt }} className="inline-flex h-9 items-center gap-1 rounded-full bg-secondary px-2.5 text-foreground transition-colors hover:bg-accent hover:text-accent-foreground @min-[930px]:h-10 @min-[930px]:gap-1.5 @min-[930px]:px-3.5">
                                    <ImagePlus className="size-4" />生成图片
                                </Link>
                                <Link to="/video" state={{ prompt }} className="inline-flex h-9 items-center gap-1 rounded-full bg-secondary px-2.5 text-foreground transition-colors hover:bg-accent hover:text-accent-foreground @min-[930px]:h-10 @min-[930px]:gap-1.5 @min-[930px]:px-3.5">
                                    <Video className="size-4" />生成视频
                                </Link>
                            </div>
                        </div>
                    </div>
                </section>

                {recentProjects.length > 0 && (
                    <section className="content-fade-in space-y-4">
                        <div className="section-heading">
                            <h2>最近画布</h2>
                            <Link to="/canvas" className="section-link">全部画布 · {projects.length}<ChevronRight className="size-4" /></Link>
                        </div>
                        <div className="flex snap-x gap-4 overflow-x-auto pb-2 sm:grid sm:grid-cols-2 sm:overflow-visible sm:pb-0 xl:grid-cols-4 [&>article]:max-sm:w-[78%] [&>article]:max-sm:shrink-0 [&>article]:max-sm:snap-start">
                            {recentProjects.map((project) => <CanvasProjectCard key={project.id} project={project} viewMode="recent" />)}
                        </div>
                    </section>
                )}

                {imagesError && <p role="status" className="text-sm text-muted-foreground">最近生成暂时无法读取</p>}
                {recentImages.length > 0 && !imagesError && (
                    <section className="content-fade-in space-y-4">
                        <div className="section-heading">
                            <h2>最近生成</h2>
                            <Link to="/generated" className="section-link">生成图库 · {imageCount}<ChevronRight className="size-4" /></Link>
                        </div>
                        <div className="grid grid-cols-3 gap-3 xl:grid-cols-6">
                            {recentImages.map((item, index) => (
                                <button key={item.id} type="button" onClick={() => setPreviewIndex(index)} className="group relative aspect-square overflow-hidden rounded-xl bg-secondary text-left">
                                    <ImageThumbnail src={item.url} storageKey={item.storageKey} alt={item.title} className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" loading="lazy" decoding="async" />
                                    <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-black/75 to-transparent px-2 pb-2 pt-6 text-[11px] text-white sm:px-3 sm:pb-3 sm:pt-8 sm:text-xs">{item.sourceLabel}</span>
                                </button>
                            ))}
                        </div>
                    </section>
                )}

                <section className="space-y-4">
                    <div className="section-heading">
                        <h2>创作灵感</h2>
                        <Link to="/prompts" className="section-link">提示词广场<ChevronRight className="size-4" /></Link>
                    </div>
                    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
                        {studioExamples.map((example) => (
                            <button
                                key={example.image}
                                type="button"
                                aria-label={`填入提示词：${example.title}`}
                                title="填入提示词"
                                className="studio-card-hover group min-w-0 rounded-xl p-1.5 text-left sm:rounded-2xl sm:p-2"
                                onClick={() => useExample(example.prompt)}
                            >
                                <span className="relative block aspect-[1.2] overflow-hidden rounded-lg bg-secondary sm:aspect-[1.9] sm:rounded-xl">
                                    <img src={example.image} alt="" loading="lazy" decoding="async" className="size-full object-cover transition-transform duration-500 ease-out motion-safe:group-hover:scale-[1.045]" />
                                    <span className="absolute top-2.5 left-2.5 -rotate-3 rounded-md bg-[#fff6e1] px-2 py-1 text-[11px] font-semibold text-[#382e36] shadow-sm sm:text-xs">{example.style}</span>
                                </span>
                                <span className="flex items-center justify-between gap-1 px-1 pt-2 pb-1 text-[13px] font-semibold sm:px-2 sm:pt-2.5 sm:text-[15px]">
                                    <span className="truncate">{example.title}</span>
                                    <ArrowUpLeft className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
                                </span>
                            </button>
                        ))}
                    </div>
                </section>
            </div>
            <ImagePreviewModal
                open={Boolean(preview)}
                src={preview?.url}
                title={preview?.title}
                onClose={() => setPreviewIndex(null)}
                onPrev={recentImages.length > 1 ? () => setPreviewIndex((index) => ((index ?? 0) - 1 + recentImages.length) % recentImages.length) : undefined}
                onNext={recentImages.length > 1 ? () => setPreviewIndex((index) => ((index ?? 0) + 1) % recentImages.length) : undefined}
                counter={recentImages.length > 1 && previewIndex !== null ? `${previewIndex + 1}/${recentImages.length}` : undefined}
            />
        </main>
    );
}
