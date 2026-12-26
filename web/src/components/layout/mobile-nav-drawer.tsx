import { Drawer } from "antd";
import { LayoutGrid } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

import { useVisibleCanvasProjects } from "@/app/(user)/canvas/stores/use-canvas-ui-store";
import { StudioMark } from "@/components/studio-art";
import { navigationGroups } from "@/constant/navigation-tools";
import { cn } from "@/lib/utils";
import { useAssetStore } from "@/stores/use-asset-store";
import { useGalleryStore } from "@/stores/use-gallery-store";
import { GitHubLink } from "./github-link";
import { VersionReleaseModal } from "./version-release-modal";

const peach = "text-[#90432b] fill-[#ffbc91] dark:text-[#ffd0a6] dark:fill-[#a15538]";
const sea = "text-[#23675f] fill-[#94ded1] dark:text-[#adf0de] dark:fill-[#326b69]";
const iris = "text-[#5b548b] fill-[#cdc3fe] dark:text-[#d6ccff] dark:fill-[#60558c]";
const berry = "text-[#a63950] fill-[#ff9eab] dark:text-[#ffb4bc] dark:fill-[#a9475c]";
const resourceHints: Record<string, string> = {
    assets: "可在画布和工作台重复使用的素材",
    generated: "画布和工作台生成的全部图片",
    gallery: "主动收藏的图片",
};
const iconInks = { "": peach, canvas: sea, image: iris, video: berry, assets: peach, generated: sea, gallery: berry, prompts: iris };

export function WorkspaceLinks({ collapsed, canvasHref = "/canvas", onSelect }: { collapsed?: boolean; canvasHref?: string; onSelect?: () => void }) {
    const slug = useLocation().pathname.split("/")[1];
    const counts: Record<string, number> = {
        canvas: useVisibleCanvasProjects().length,
        assets: useAssetStore((state) => state.assets.length),
        gallery: useGalleryStore((state) => state.items.length),
    };

    return (
        <nav data-canvas-no-zoom className={cn("hide-scrollbar min-h-0 flex-1 overflow-y-auto", collapsed ? "space-y-4" : "space-y-7")} aria-label="工作区">
            {navigationGroups.map((group) => (
                <div key={group.label} className="space-y-1">
                    {group.label && (collapsed
                        ? <div className="mx-2 mb-4 h-px bg-border" />
                        : <div className="mb-2 px-3 text-xs font-medium text-muted-foreground">{group.label}</div>)}
                    {group.tools.map(({ slug: key, label, icon: Icon }) => {
                        const active = slug === key;
                        const hasList = !collapsed && key === "canvas" && canvasHref !== "/canvas";
                        return (
                            <div key={key} className="relative">
                                <Link
                                    to={key === "canvas" ? canvasHref : `/${key}`}
                                    aria-current={active ? "page" : undefined}
                                    title={collapsed ? label : resourceHints[key]}
                                    onClick={onSelect}
                                    className={cn(
                                        "group flex h-11 items-center rounded-full text-sm transition-colors focus-visible:outline-offset-[-2px]",
                                        collapsed ? "justify-center" : "gap-3 px-3.5",
                                        hasList && "pr-14",
                                        active ? "bg-accent font-semibold text-accent-foreground" : "font-medium text-sidebar-foreground hover:bg-secondary hover:text-foreground",
                                    )}
                                >
                                    <Icon aria-hidden="true" className={cn("size-5 shrink-0 transition-transform motion-safe:group-hover:-rotate-6", iconInks[key])} fillOpacity={0.52} strokeWidth={2.1} />
                                    <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
                                    {!collapsed && !hasList && counts[key] > 0 && <span aria-hidden="true" className="ml-auto font-mono text-xs font-normal tabular-nums opacity-80">{counts[key]}</span>}
                                </Link>
                                {hasList && (
                                    <Link
                                        to="/canvas"
                                        onClick={onSelect}
                                        aria-label="画布列表"
                                        title={`画布列表 · ${counts.canvas}`}
                                        className="absolute inset-y-1 right-1 flex items-center gap-1 rounded-full px-2 text-xs tabular-nums text-muted-foreground hover:bg-card hover:text-foreground"
                                    >
                                        <LayoutGrid className="size-3.5" />
                                        {counts.canvas > 99 ? "99+" : counts.canvas}
                                    </Link>
                                )}
                            </div>
                        );
                    })}
                </div>
            ))}
        </nav>
    );
}

export function MobileNavDrawer({ open, canvasHref, onClose }: { open: boolean; canvasHref: string; onClose: () => void }) {
    return (
        <Drawer
            title={<span className="flex items-center gap-2"><StudioMark className="w-9 -rotate-6" />无限画布</span>}
            placement="left"
            size={272}
            open={open}
            onClose={onClose}
            footer={<div className="flex items-center justify-between"><VersionReleaseModal /><GitHubLink /></div>}
        >
            <WorkspaceLinks canvasHref={canvasHref} onSelect={onClose} />
        </Drawer>
    );
}
