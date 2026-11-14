import { useEffect, useMemo, useState } from "react";
import { ArrowRight, ArrowUpRight, ImagePlus, Plus, Settings2, Sparkles } from "lucide-react";
import { Button } from "antd";
import { Link, useNavigate } from "react-router-dom";

import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { CanvasProjectCard } from "@/app/(user)/canvas/components/canvas-project-card";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { ImageThumbnail } from "@/components/image-thumbnail";
import { navigationTools } from "@/constant/navigation-tools";
import { readGeneratedImages, type GeneratedImageItem } from "@/lib/generated-images";
import { useAssetStore } from "@/stores/use-asset-store";
import { useBuiltinStore } from "@/stores/use-builtin-store";
import { modelOptionName, useConfigStore } from "@/stores/use-config-store";
import { useGalleryStore } from "@/stores/use-gallery-store";

const descriptions: Record<string, string> = {
    canvas: "节点连线、批处理与多模态编排",
    image: "文生图、局部参考图编辑与对比",
    video: "首尾帧、多模态参考与任务续查",
    assets: "本地图片、视频、文本与节点组",
    generated: "自动聚合工作台与画布生成图片",
    gallery: "精选成片收藏与全屏暗房预览",
    prompts: "多数据源检索、变体查看与一键复用",
};

export default function IndexPage() {
    const navigate = useNavigate();
    const projects = useCanvasStore((state) => state.projects);
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCanvasStore((state) => state.createProject);
    const assets = useAssetStore((state) => state.assets);
    const galleryItems = useGalleryStore((state) => state.items);
    const reachable = useBuiltinStore((state) => state.reachable);
    const config = useConfigStore((state) => state.config);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const [recentImages, setRecentImages] = useState<GeneratedImageItem[]>([]);
    const [previewIndex, setPreviewIndex] = useState<number | null>(null);

    useEffect(() => {
        if (!canvasHydrated) return;
        let cancelled = false;
        void readGeneratedImages(projects).then((items) => {
            if (!cancelled) setRecentImages(items);
        });
        return () => {
            cancelled = true;
        };
    }, [canvasHydrated, projects]);

    const recentProjects = useMemo(
        () => [...projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 4),
        [projects],
    );
    const latestShowcase = useMemo(() => recentImages.slice(0, 6), [recentImages]);
    const previewItem = previewIndex !== null ? latestShowcase[previewIndex] : null;
    const counts: Record<string, string | undefined> = {
        canvas: `${projects.length} 个`,
        assets: `${assets.length} 项`,
        generated: `${recentImages.length} 张`,
        gallery: `${galleryItems.length} 张`,
    };
    const readyChannels = config.channels.filter((c) => c.models.length && (c.builtinSource || (c.baseUrl.trim() && c.apiKey.trim()))).length;

    const createAndEnter = () => {
        const id = createProject(`无限画布 ${projects.length + 1}`);
        navigate(`/canvas/${id}`);
    };

    return (
        <main className="app-page thin-scrollbar">
            <div className="app-page-container flex flex-col gap-7">
                {/* Cockpit Header */}
                <section className="studio-card flex flex-col justify-between gap-5 p-5 sm:p-6 lg:flex-row lg:items-center">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="page-eyebrow">CREATIVE WORKSPACE</span>
                            <button
                                type="button"
                                onClick={() => openConfigDialog(false)}
                                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/70 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
                            >
                                <span className={`size-1.5 rounded-full ${reachable ? "bg-emerald-500" : "bg-amber-500"}`} />
                                {reachable ? "内置后端在线" : "仅外部渠道"} · {readyChannels} 渠道可用
                            </button>
                        </div>
                        <h1 className="mt-2.5 text-2xl font-semibold tracking-tight sm:text-3xl">无限画布工作室</h1>
                        <p className="mt-1.5 text-sm text-muted-foreground">
                            本地优先的 AI 节点画布与多媒体创作台 · 默认生图{" "}
                            <span className="font-mono text-xs text-foreground">{config.imageModel ? modelOptionName(config.imageModel) : "未配置"}</span>
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button icon={<Settings2 className="size-4" />} onClick={() => openConfigDialog(false)}>
                            渠道与账号
                        </Button>
                        <Button icon={<ImagePlus className="size-4" />} onClick={() => navigate("/image")}>
                            生图工作台
                        </Button>
                        <Button type="primary" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                            新建画布
                        </Button>
                    </div>
                </section>

                {/* 7-Module Studio Launchpad */}
                <section>
                    <div className="mb-3 flex items-center justify-between">
                        <h2 className="text-sm font-semibold tracking-tight text-foreground">创作模块</h2>
                        <span className="font-mono text-[11px] text-muted-foreground">⌘K 快速切换</span>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {navigationTools.map((item) => {
                        const Icon = item.icon;
                        return (
                            <Link
                                key={item.slug}
                                to={`/${item.slug}`}
                                className="studio-card-hover group flex flex-col justify-between p-4"
                            >
                                <div className="flex items-start justify-between gap-2">
                                    <span className="grid size-9 place-items-center rounded-lg border border-border bg-secondary text-foreground transition-colors group-hover:border-primary/40 group-hover:bg-primary group-hover:text-primary-foreground">
                                        <Icon className="size-4" />
                                    </span>
                                    {counts[item.slug] ? (
                                        <span className="rounded-md bg-secondary px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                                            {counts[item.slug]}
                                        </span>
                                    ) : (
                                        <ArrowUpRight className="size-4 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" />
                                    )}
                                </div>
                                <div className="mt-4">
                                    <div className="text-[15px] font-semibold text-foreground group-hover:text-primary">{item.label}</div>
                                    <div className="mt-1 line-clamp-1 text-xs text-muted-foreground">{descriptions[item.slug]}</div>
                                </div>
                            </Link>
                        );
                    })}
                    </div>
                </section>

                {/* Recent Canvases */}
                <section>
                    <div className="mb-3 flex items-center justify-between">
                        <h2 className="text-sm font-semibold tracking-tight text-foreground">最近画布</h2>
                        <Link to="/canvas" className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition hover:text-primary">
                            全部画布 ({projects.length})
                            <ArrowRight className="size-3.5" />
                        </Link>
                    </div>
                    {recentProjects.length ? (
                        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
                            {recentProjects.map((project) => (
                                <CanvasProjectCard key={project.id} project={project} />
                            ))}
                        </div>
                    ) : (
                        <div className="studio-well flex flex-col items-center justify-center py-10 text-center">
                            <p className="text-sm text-muted-foreground">还没有本地画布项目</p>
                            <Button type="primary" className="mt-3" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                                创建第一个画布
                            </Button>
                        </div>
                    )}
                </section>

                {/* Recent Generations */}
                {latestShowcase.length ? (
                    <section>
                        <div className="mb-3 flex items-center justify-between">
                            <h2 className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-foreground">
                                <Sparkles className="size-3.5 text-primary" />
                                最近生成作品
                            </h2>
                            <Link to="/generated" className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition hover:text-primary">
                                生成图库 ({recentImages.length})
                                <ArrowRight className="size-3.5" />
                            </Link>
                        </div>
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                            {latestShowcase.map((item, index) => (
                                <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => setPreviewIndex(index)}
                                    className="studio-card-hover group relative aspect-square overflow-hidden text-left"
                                >
                                    <ImageThumbnail src={item.url} storageKey={item.storageKey} alt={item.title} className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" loading="lazy" decoding="async" />
                                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent p-2.5 pt-8">
                                        <span className="block truncate text-[11px] font-medium text-white">{item.title}</span>
                                        <span className="block truncate text-[10px] text-white/70">{item.sourceLabel}</span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    </section>
                ) : null}
            </div>

            <ImagePreviewModal
                open={Boolean(previewItem)}
                src={previewItem?.url}
                title={previewItem?.title}
                onClose={() => setPreviewIndex(null)}
                onPrev={latestShowcase.length > 1 ? () => setPreviewIndex((v) => ((v ?? 0) - 1 + latestShowcase.length) % latestShowcase.length) : undefined}
                onNext={latestShowcase.length > 1 ? () => setPreviewIndex((v) => ((v ?? 0) + 1) % latestShowcase.length) : undefined}
                counter={latestShowcase.length > 1 && previewIndex !== null ? `${previewIndex + 1}/${latestShowcase.length}` : undefined}
            />
        </main>
    );
}
