"use client";

import { Home, Menu, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { motion } from "motion/react";
import { Link, useLocation } from "react-router-dom";
import { useState } from "react";

import { navigationTools, type NavigationToolSlug } from "@/constant/navigation-tools";
import { AppConfigModal } from "@/components/layout/app-config-modal";
import { CommandPalette } from "@/components/layout/command-palette";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { cn } from "@/lib/utils";
import { useBuiltinStore } from "@/stores/use-builtin-store";
import { modelOptionName, useConfigStore } from "@/stores/use-config-store";

const navGroups = [
    { label: "创作", slugs: ["canvas", "image", "video"] },
    { label: "资源", slugs: ["assets", "generated", "gallery", "prompts"] },
] as const;
const SIDEBAR_COLLAPSED_KEY = "infinite-canvas:sidebar_collapsed";

function LogoIcon({ small = false }: { small?: boolean }) {
    return (
        <span className={cn("grid shrink-0 place-items-center rounded-[10px] bg-primary text-primary-foreground", small ? "size-7" : "size-8")}>
            <span
                className={cn("shrink-0 bg-current", small ? "size-3" : "size-3.5")}
                style={{
                    mask: "url(/logo.svg) center / contain no-repeat",
                    WebkitMask: "url(/logo.svg) center / contain no-repeat",
                }}
            />
        </span>
    );
}

export function AppTopNav() {
    const pathname = useLocation().pathname;
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const [commandOpen, setCommandOpen] = useState(false);
    const [collapsed, setCollapsed] = useState(() => {
        try { return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1"; } catch { return false; }
    });
    const reachable = useBuiltinStore((state) => state.reachable);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const defaultImageModel = useConfigStore((state) => state.config.imageModel);
    const isHome = pathname === "/";
    const isCanvasEditor = /^\/canvas\/[^/]+/.test(pathname);
    const slug = pathname.split("/").filter(Boolean)[0];
    const activeToolSlug = navigationTools.some((tool) => tool.slug === slug) ? (slug as NavigationToolSlug) : undefined;

    const toggleCollapsed = () => {
        setCollapsed((current) => {
            const next = !current;
            try { window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0"); } catch {}
            return next;
        });
    };

    if (isCanvasEditor) {
        return (
            <>
                <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
                <MobileNavDrawer open={mobileNavOpen} isHome={isHome} activeToolSlug={activeToolSlug} onClose={() => setMobileNavOpen(false)} />
                <AppConfigModal />
            </>
        );
    }

    return (
        <>
            {/* 移动端顶部条 */}
            <div className="flex h-13 shrink-0 items-center justify-between border-b border-border/60 px-3 md:hidden">
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                        onClick={() => setMobileNavOpen(true)}
                        aria-label="打开导航菜单"
                        title="导航菜单"
                    >
                        <Menu className="size-4" />
                    </button>
                    <button
                        type="button"
                        className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                        onClick={() => setCommandOpen(true)}
                        aria-label="快速跳转"
                        title="快速跳转 (Ctrl+K)"
                    >
                        <Search className="size-4" />
                    </button>
                </div>
                <Link to="/" className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
                    <LogoIcon small />
                    <span>无限画布</span>
                </Link>
                <div className="flex items-center">
                    <UserStatusActions />
                </div>
            </div>

            {/* 桌面左侧栏 */}
            <aside className={cn("hidden h-full shrink-0 flex-col py-3.5 transition-[width] duration-200 md:flex", collapsed ? "w-[68px] px-2.5" : "w-[228px] px-3.5")}>
                <div className={cn("mb-3 flex items-center gap-2", collapsed ? "justify-center" : "justify-between px-1")}>
                    <Link to="/" className="flex min-w-0 items-center gap-2.5 transition hover:opacity-85" title="工作室首页">
                        <LogoIcon />
                        {!collapsed ? (
                            <span className="min-w-0 leading-tight">
                                <span className="block truncate text-[14px] font-bold tracking-tight text-foreground">无限画布</span>
                                <span className="block font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Studio</span>
                            </span>
                        ) : null}
                    </Link>
                    {!collapsed ? (
                        <button
                            type="button"
                            onClick={toggleCollapsed}
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                            title="收起侧边栏"
                            aria-label="收起侧边栏"
                        >
                            <PanelLeftClose className="size-4" />
                        </button>
                    ) : null}
                </div>

                {collapsed ? (
                    <button
                        type="button"
                        onClick={toggleCollapsed}
                        className="mb-3 flex h-8 w-full items-center justify-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                        title="展开侧边栏"
                        aria-label="展开侧边栏"
                    >
                        <PanelLeftOpen className="size-4" />
                    </button>
                ) : null}

                <button
                    type="button"
                    onClick={() => setCommandOpen(true)}
                    className={cn(
                        "mb-4 flex h-8 items-center rounded-lg border border-border bg-card/80 text-xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground",
                        collapsed ? "justify-center px-0" : "justify-between px-2.5",
                    )}
                    title="快速跳转与操作 (Ctrl+K)"
                >
                    <span className="flex items-center gap-2">
                        <Search className="size-3.5 shrink-0" />
                        {!collapsed ? <span>快速跳转…</span> : null}
                    </span>
                    {!collapsed ? <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">⌘K</kbd> : null}
                </button>

                <nav className="hide-scrollbar flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
                    <Link
                        to="/"
                        title={collapsed ? "工作台首页" : undefined}
                        className={cn(
                            "group relative flex items-center rounded-lg py-2 text-[14px] transition-colors",
                            collapsed ? "justify-center px-0" : "gap-2.5 px-2.5",
                            isHome ? "font-semibold text-primary" : "font-medium text-muted-foreground hover:bg-secondary/80 hover:text-foreground",
                        )}
                    >
                        {isHome ? (
                            <motion.span
                                layoutId="nav-active-pill"
                                className="absolute inset-0 rounded-lg bg-primary/10 ring-1 ring-primary/20"
                                transition={{ type: "spring", stiffness: 450, damping: 36 }}
                            />
                        ) : null}
                        <Home className={cn("relative z-10 size-[17px] shrink-0", isHome ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
                        {!collapsed ? <span className="relative z-10 truncate">工作台首页</span> : null}
                    </Link>

                    {navGroups.map((group) => (
                        <div key={group.label} className="flex flex-col gap-1">
                            {!collapsed ? <span className="mb-0.5 px-2.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/75">{group.label}</span> : <div className="mx-2 my-1 h-px bg-border/70" />}
                            {group.slugs.map((slug) => {
                                const tool = navigationTools.find((item) => item.slug === slug)!;
                                const Icon = tool.icon;
                                const active = tool.slug === activeToolSlug;
                                return (
                                    <Link
                                        key={tool.slug}
                                        to={`/${tool.slug}`}
                                        title={collapsed ? tool.label : undefined}
                                        className={cn(
                                            "group relative flex items-center rounded-lg py-2 text-[14px] transition-colors",
                                            collapsed ? "justify-center px-0" : "gap-2.5 px-2.5",
                                            active ? "font-semibold text-primary" : "font-medium text-muted-foreground hover:bg-secondary/80 hover:text-foreground",
                                        )}
                                    >
                                        {active ? (
                                            <motion.span
                                                layoutId="nav-active-pill"
                                                className="absolute inset-0 rounded-lg bg-primary/10 ring-1 ring-primary/20"
                                                transition={{ type: "spring", stiffness: 450, damping: 36 }}
                                            />
                                        ) : null}
                                        <Icon className={cn("relative z-10 size-[17px] shrink-0", active ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
                                        {!collapsed ? <span className="relative z-10 truncate">{tool.label}</span> : null}
                                    </Link>
                                );
                            })}
                        </div>
                    ))}
                </nav>

                <div className="mt-3 space-y-2 border-t border-border/70 pt-3">
                    <button
                        type="button"
                        onClick={() => openConfigDialog(false)}
                        className={cn(
                            "flex w-full items-center rounded-lg border border-border/80 bg-card/70 py-1.5 text-left text-xs transition hover:border-primary/40",
                            collapsed ? "justify-center px-0" : "gap-2 px-2.5",
                        )}
                        title={reachable ? "内置后端已连接" : "内置后端未连接 · 点击配置"}
                    >
                        <span className={cn("size-2 shrink-0 rounded-full", reachable ? "bg-emerald-500" : "bg-amber-500")} />
                        {!collapsed ? (
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium text-foreground">{reachable ? "内置后端就绪" : "仅外部渠道"}</span>
                                <span className="block truncate font-mono text-[10px] text-muted-foreground">{defaultImageModel ? modelOptionName(defaultImageModel) : "未选默认模型"}</span>
                            </span>
                        ) : null}
                    </button>
                    <div className={cn("flex items-center", collapsed ? "flex-col gap-1" : "justify-center px-1")}>
                        <UserStatusActions />
                    </div>
                </div>
            </aside>

            <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
            <MobileNavDrawer open={mobileNavOpen} isHome={isHome} activeToolSlug={activeToolSlug} onClose={() => setMobileNavOpen(false)} />
            <AppConfigModal />
        </>
    );
}
