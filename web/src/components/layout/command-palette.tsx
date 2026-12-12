"use client";

import { useEffect, useMemo } from "react";
import { useMatch, useNavigate } from "react-router-dom";
import { FolderKanban, Home, Moon, Plus, Settings2, Sun } from "lucide-react";

import { useCanvasStore } from "@/app/(user)/canvas/stores/use-canvas-store";
import { navigationTools } from "@/constant/navigation-tools";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { SearchPalette, type SearchItem } from "./search-palette";

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const navigate = useNavigate();
    const currentId = useMatch("/canvas/:id")?.params.id;
    const projects = useCanvasStore((state) => state.projects);
    const createProject = useCanvasStore((state) => state.createProject);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || event.repeat) return;
            if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "k") return;
            const target = event.target instanceof Element ? event.target : null;
            if (!open && target?.closest("input, textarea, select, [contenteditable='true'], .ant-modal-root, .ant-drawer, .ant-dropdown, .ant-popover")) return;
            event.preventDefault();
            onOpenChange(!open);
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [onOpenChange, open]);

    const items = useMemo<SearchItem[]>(() => {
        if (!open) return [];
        const closeAnd = (fn: () => void) => () => {
            onOpenChange(false);
            fn();
        };
        const quickActions: SearchItem[] = [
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
                label: theme === "dark" ? "切换到浅色主题" : "切换到深色主题",
                icon: theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />,
                action: closeAnd(() => setTheme(theme === "dark" ? "light" : "dark")),
            },
        ];
        const pageItems: SearchItem[] = [
            { id: "page:home", group: "工作室导航", label: "工作台", hint: "/", icon: <Home className="size-4" />, action: closeAnd(() => navigate("/")) },
            ...navigationTools.map((tool) => {
                const Icon = tool.icon;
                return {
                    id: `page:${tool.slug}`,
                    group: "工作室导航",
                    label: tool.slug === "canvas" ? "画布列表" : tool.label,
                    hint: tool.slug === "canvas" ? "我的画布 /canvas" : `/${tool.slug}`,
                    icon: <Icon className="size-4" />,
                    action: closeAnd(() => navigate(`/${tool.slug}`)),
                };
            }),
        ];
        const sorted = [...projects].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        const recent = new Set(sorted.filter((project) => project.id !== currentId).slice(0, 4).map((project) => project.id));
        const recentItems: SearchItem[] = [];
        const otherItems: SearchItem[] = [];
        sorted.forEach((project) => {
            const isRecent = recent.has(project.id);
            (isRecent ? recentItems : otherItems).push({
                id: `canvas:${project.id}`,
                group: isRecent ? "最近画布" : "画布项目",
                label: project.title,
                hint: project.id === currentId ? "当前画布" : `${project.nodes.length} 节点`,
                icon: <FolderKanban className="size-4" />,
                action: closeAnd(() => navigate(`/canvas/${encodeURIComponent(project.id)}`)),
            });
        });
        return [...recentItems, ...pageItems, ...quickActions, ...otherItems];
    }, [createProject, currentId, navigate, onOpenChange, open, openConfigDialog, projects, setTheme, theme]);

    return open ? <SearchPalette items={items} placeholder="搜索画布、页面和快捷操作…" onClose={() => onOpenChange(false)} /> : null;
}
