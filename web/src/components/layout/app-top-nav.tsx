"use client";

import { useEffect, useState } from "react";
import { Link, useLocation, useMatch } from "react-router-dom";
import { ChevronRight, Menu, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";

import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { useCanvasUiStore } from "@/app/(user)/canvas/stores/use-canvas-ui-store";
import { StudioMark } from "@/components/studio-art";
import { navigationTools } from "@/constant/navigation-tools";
import { cn } from "@/lib/utils";
import { useBuiltinStore } from "@/stores/use-builtin-store";
import { modelOptionName, resolveModelChannel, useConfigStore } from "@/stores/use-config-store";
import { AppConfigModal } from "./app-config-modal";
import { CommandPalette } from "./command-palette";
import { GitHubLink } from "./github-link";
import { MobileNavDrawer, WorkspaceLinks } from "./mobile-nav-drawer";
import { UserStatusActions } from "./user-status-actions";
import { VersionReleaseModal } from "./version-release-modal";

const SIDEBAR_COLLAPSED_KEY = "infinite-canvas:sidebar_collapsed";
const shortcut = /Mac|iPad|iPhone/.test(navigator.platform) ? "⌘ K" : "Ctrl K";

export function AppTopNav() {
    const { pathname } = useLocation();
    const canvasId = useMatch("/canvas/:id")?.params.id;
    const [lastCanvasId, setLastCanvasId] = useState<string>();
    const targetId = canvasId ?? lastCanvasId;
    const deleting = useCanvasUiStore((state) => state.pendingDeletions.some((batch) => batch.projects.some((project) => project.id === targetId)));
    const canResume = useCanvasStore((state) => Boolean(targetId && state.hydrated && state.projects.some((p) => p.id === targetId))) && !deleting;
    const canvasHref = canResume && targetId ? `/canvas/${encodeURIComponent(targetId)}` : "/canvas";
    const hidden = useCanvasUiStore((state) => state.desktopSidebarHidden);
    const mobileNavOpen = useCanvasUiStore((state) => state.mobileNavOpen);
    const setMobileNavOpen = useCanvasUiStore((state) => state.setMobileNavOpen);
    const [commandOpen, setCommandOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1");
    const reachable = useBuiltinStore((state) => state.reachable);
    const webPending = useBuiltinStore((state) => state.webPending);
    const browserMode = useBuiltinStore((state) => state.web?.browser?.enabled);
    const loginRequired = useBuiltinStore((state) => state.web?.browser?.login_required);
    const openConfig = useConfigStore((state) => state.openConfigDialog);
    const config = useConfigStore((state) => state.config);
    const channels = config.channels.filter((channel) => channel.models.length && (channel.builtinSource ? reachable && !webPending : channel.baseUrl.trim() && channel.apiKey.trim()));
    const title = navigationTools.find((tool) => tool.slug === pathname.split("/")[1])?.label ?? "工作台";
    const selectedModel = pathname === "/video" ? config.videoModel : config.imageModel;
    const channel = resolveModelChannel(config, selectedModel);
    const configured = channel && channels.includes(channel);
    const status = !channels.length ? "配置生成渠道" : configured ? modelOptionName(selectedModel) : "当前模型未配置";
    const pendingLabel = loginRequired ? "Firefly 需要重新登录" : browserMode ? "内置浏览器未就绪" : "Firefly 网页未就绪";
    const service = !reachable ? "内置服务未连接" : webPending ? pendingLabel : "内置服务在线";

    useEffect(() => {
        if (canvasId && canResume) setLastCanvasId(canvasId);
    }, [canvasId, canResume]);

    const toggleCollapsed = () => {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "0" : "1");
        setCollapsed(!collapsed);
    };

    const search = (
        <button
            type="button"
            aria-label="搜索画布与功能"
            title={`搜索画布与功能（${shortcut}）`}
            onClick={() => setCommandOpen(true)}
            className={cn(
                "flex h-9 items-center rounded-full text-[13px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
                canvasId && collapsed ? "w-full justify-center" : "w-9 justify-center gap-2 sm:w-auto sm:justify-start sm:border sm:border-border sm:bg-card sm:pr-2 sm:pl-3.5",
                !canvasId && "sm:min-w-60",
            )}
        >
            <Search className="size-[17px] shrink-0" />
            {!(canvasId && collapsed) && (
                <>
                    <span className="hidden flex-1 text-left sm:block">{canvasId ? "搜索" : "搜索画布或功能"}</span>
                    <kbd className="hidden rounded-full bg-secondary px-2 py-0.5 font-mono text-[11px] leading-4 sm:block">{shortcut}</kbd>
                </>
            )}
        </button>
    );

    return (
        <>
            <aside
                id="app-desktop-sidebar"
                data-canvas-no-zoom
                className={cn(
                    "col-start-1 row-span-2 row-start-1 hidden min-h-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-200",
                    !(canvasId && hidden) && "md:flex",
                    collapsed ? "w-[72px] px-3" : "w-[196px] px-3 xl:w-[220px] xl:px-4",
                )}
            >
                <div className={cn("flex shrink-0 items-center", collapsed ? "flex-col gap-2 py-4" : "h-20 justify-between pl-1")}>
                    <Link to="/" className="flex items-center gap-2 text-foreground" aria-label="无限画布首页">
                        <StudioMark className="w-11 shrink-0 -rotate-6" />
                        {!collapsed && <span className="whitespace-nowrap font-heading text-[18px] font-bold tracking-[.025em]">无限画布</span>}
                    </Link>
                    <button type="button" className="icon-button size-8" onClick={toggleCollapsed} title={collapsed ? "展开侧栏" : "收起侧栏"} aria-label={collapsed ? "展开侧栏" : "收起侧栏"}>
                        {collapsed ? <PanelLeftOpen className="size-[17px]" /> : <PanelLeftClose className="size-[17px]" />}
                    </button>
                </div>
                {canvasId && <div className="mb-3 grid">{search}</div>}
                <WorkspaceLinks canvasHref={canvasHref} collapsed={collapsed} />
                <div className="mt-3 flex shrink-0 flex-col gap-3 pb-4">
                    <button
                        type="button"
                        onClick={() => openConfig(false)}
                        title={`${status} · ${channels.length} 个已配置渠道 · ${service}`}
                        className={cn("flex items-center rounded-xl text-left transition hover:bg-secondary", collapsed ? "h-10 justify-center" : "gap-2.5 border border-border bg-card px-3 py-3 shadow-[var(--paper-shadow)]")}
                    >
                        <span className={cn("size-2 shrink-0 rounded-full ring-4", configured ? "bg-emerald-500 ring-emerald-500/10" : "bg-amber-500 ring-amber-500/10")} />
                        {!collapsed && (
                            <>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-[13px] font-medium">{status}</span>
                                    <span className="mt-1 block truncate text-[11px] text-muted-foreground">{service} · {channels.length} 渠道</span>
                                </span>
                                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                            </>
                        )}
                    </button>
                    <div className={cn("flex items-center border-t border-border pt-3", collapsed ? "flex-col gap-1" : "justify-between px-1")}>
                        <VersionReleaseModal />
                        <GitHubLink />
                    </div>
                </div>
            </aside>

            {!canvasId && (
                <header className="app-page-container col-start-2 row-start-1 flex h-16 items-center justify-between gap-2 pb-0 md:h-20 xl:h-[88px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <button type="button" className="icon-button -ml-2 md:hidden" onClick={() => setMobileNavOpen(true)} aria-label="打开导航">
                            <Menu className="size-5" />
                        </button>
                        <h1 className="truncate text-[20px] font-bold tracking-tight md:text-2xl">{title}</h1>
                        <svg aria-hidden="true" className="-mt-3 w-4 shrink-0 text-primary max-[360px]:hidden sm:w-5" viewBox="0 0 22 22">
                            <path d="M3 11L5 3M9 14L17 6M11 20L20 18" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                        </svg>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 sm:gap-4">
                        {search}
                        <UserStatusActions />
                    </div>
                </header>
            )}

            <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
            <MobileNavDrawer canvasHref={canvasHref} open={mobileNavOpen} onClose={() => setMobileNavOpen(false)} />
            <AppConfigModal />
        </>
    );
}
