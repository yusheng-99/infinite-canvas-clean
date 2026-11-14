"use client";

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Modal } from "antd";
import { FolderKanban, Home, Moon, Plus, Search, Settings2, Sun } from "lucide-react";

import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { navigationTools } from "@/constant/navigation-tools";
import { cn } from "@/lib/utils";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type CommandItem = {
    id: string;
    group: string;
    label: string;
    hint?: string;
    icon: React.ReactNode;
    action: () => void;
};

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const navigate = useNavigate();
    const [query, setQuery] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const projects = useCanvasStore((state) => state.projects);
    const createProject = useCanvasStore((state) => state.createProject);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "k") return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
            event.preventDefault();
            onOpenChange(!open);
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [onOpenChange, open]);

    useEffect(() => {
        if (open) {
            setQuery("");
            setActiveIndex(0);
        }
    }, [open]);

    const items = useMemo<CommandItem[]>(() => {
        const closeAnd = (fn: () => void) => () => {
            onOpenChange(false);
            fn();
        };
        const quickActions: CommandItem[] = [
            {
                id: "action:new-canvas",
                group: "快捷操作",
                label: "新建空白画布",
                hint: "创建并进入",
                icon: <Plus className="size-4" />,
                action: closeAnd(() => navigate(`/canvas/${createProject(`无限画布 ${projects.length + 1}`)}`)),
            },
            {
                id: "action:config",
                group: "快捷操作",
                label: "打开配置与账号管理",
                hint: "渠道 / 内置反代 / 模型 / WebDAV",
                icon: <Settings2 className="size-4" />,
                action: closeAnd(() => openConfigDialog(false)),
            },
            {
                id: "action:theme",
                group: "快捷操作",
                label: theme === "dark" ? "切换到浅色工作区" : "切换到深色暗房",
                hint: "Theme",
                icon: theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />,
                action: closeAnd(() => setTheme(theme === "dark" ? "light" : "dark")),
            },
        ];
        const pageItems: CommandItem[] = [
            { id: "page:home", group: "工作室导航", label: "工作台首页", hint: "/", icon: <Home className="size-4" />, action: closeAnd(() => navigate("/")) },
            ...navigationTools.map((tool) => {
                const Icon = tool.icon;
                return {
                    id: `page:${tool.slug}`,
                    group: "工作室导航",
                    label: tool.label,
                    hint: `/${tool.slug}`,
                    icon: <Icon className="size-4" />,
                    action: closeAnd(() => navigate(`/${tool.slug}`)),
                };
            }),
        ];
        const projectItems: CommandItem[] = projects.slice(0, 16).map((project) => ({
            id: `canvas:${project.id}`,
            group: "画布项目",
            label: project.title,
            hint: `${project.nodes.length} 节点`,
            icon: <FolderKanban className="size-4" />,
            action: closeAnd(() => navigate(`/canvas/${project.id}`)),
        }));
        const all = [...quickActions, ...pageItems, ...projectItems];
        const q = query.trim().toLowerCase();
        if (!q) return all;
        return all.filter((item) => `${item.label} ${item.hint || ""} ${item.group}`.toLowerCase().includes(q));
    }, [createProject, navigate, onOpenChange, openConfigDialog, projects, query, setTheme, theme]);

    useEffect(() => {
        setActiveIndex(0);
    }, [query]);

    return (
        <Modal open={open} onCancel={() => onOpenChange(false)} footer={null} closable={false} width={560} styles={{ body: { padding: 0 } }} destroyOnHidden>
            <div data-canvas-no-zoom className="overflow-hidden rounded-xl bg-card text-card-foreground">
                <div className="flex items-center gap-3 border-b border-border px-4 py-3">
                    <Search className="size-4 shrink-0 text-muted-foreground" />
                    <input
                        autoFocus
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (!items.length) return;
                            if (event.key === "ArrowDown") {
                                event.preventDefault();
                                setActiveIndex((value) => (value + 1) % items.length);
                            } else if (event.key === "ArrowUp") {
                                event.preventDefault();
                                setActiveIndex((value) => (value - 1 + items.length) % items.length);
                            } else if (event.key === "Enter") {
                                event.preventDefault();
                                items[Math.min(activeIndex, items.length - 1)]?.action();
                            }
                        }}
                        placeholder="搜索页面、画布项目或快捷操作..."
                        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                    />
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">ESC</kbd>
                </div>

                <div className="thin-scrollbar max-h-[55vh] overflow-y-auto p-2">
                    {items.length ? (
                        items.map((item, index) => {
                            const prevGroup = index > 0 ? items[index - 1].group : "";
                            const active = index === activeIndex;
                            return (
                                <div key={item.id}>
                                    {item.group !== prevGroup ? <div className="px-2.5 pb-1 pt-2 text-[11px] font-semibold tracking-wider text-muted-foreground">{item.group}</div> : null}
                                    <button
                                        type="button"
                                        onMouseEnter={() => setActiveIndex(index)}
                                        onClick={item.action}
                                        className={cn(
                                            "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors",
                                            active ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-secondary",
                                        )}
                                    >
                                        <span className="flex min-w-0 items-center gap-2.5">
                                            <span className={cn("shrink-0", active ? "text-primary" : "text-muted-foreground")}>{item.icon}</span>
                                            <span className="truncate font-medium">{item.label}</span>
                                        </span>
                                        {item.hint ? <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{item.hint}</span> : null}
                                    </button>
                                </div>
                            );
                        })
                    ) : (
                        <div className="py-10 text-center text-sm text-muted-foreground">没有匹配项</div>
                    )}
                </div>
            </div>
        </Modal>
    );
}
