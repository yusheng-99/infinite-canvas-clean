import { useMemo } from "react";
import { create } from "zustand";

import { useCanvasStore, type CanvasSummary } from "./use-canvas-store";

export type PendingCanvasDeletion = { id: string; projects: CanvasSummary[]; editorId?: string; expires: number };

type CanvasUiStore = {
    editingProjectId: string | null;
    editingProjectTitle: string;
    selectedProjectIds: string[];
    deleteProjectIds: string[];
    pendingDeletions: PendingCanvasDeletion[];
    mobileNavOpen: boolean;
    setMobileNavOpen: (open: boolean) => void;
    desktopSidebarHidden: boolean;
    toggleDesktopSidebar: () => void;
    startEditingProject: (id: string, title: string) => void;
    setEditingProjectTitle: (title: string) => void;
    stopEditingProject: () => void;
    toggleSelectedProjectId: (id: string, selected: boolean) => void;
    setDeleteProjectIds: (ids: string[]) => void;
    removeSelectedProjectIds: (ids: string[]) => void;
};

export const useCanvasUiStore = create<CanvasUiStore>((set) => ({
    editingProjectId: null,
    editingProjectTitle: "",
    selectedProjectIds: [],
    deleteProjectIds: [],
    pendingDeletions: [],
    mobileNavOpen: false,
    setMobileNavOpen: (mobileNavOpen) => set({ mobileNavOpen }),
    desktopSidebarHidden: false,
    toggleDesktopSidebar: () => set((state) => ({ desktopSidebarHidden: !state.desktopSidebarHidden })),
    startEditingProject: (editingProjectId, editingProjectTitle) => set({ editingProjectId, editingProjectTitle }),
    setEditingProjectTitle: (editingProjectTitle) => set({ editingProjectTitle }),
    stopEditingProject: () => set({ editingProjectId: null }),
    toggleSelectedProjectId: (id, selected) => set((state) => ({ selectedProjectIds: selected ? [...new Set([...state.selectedProjectIds, id])] : state.selectedProjectIds.filter((item) => item !== id) })),
    setDeleteProjectIds: (deleteProjectIds) => set({ deleteProjectIds }),
    removeSelectedProjectIds: (ids) => set((state) => ({ selectedProjectIds: state.selectedProjectIds.filter((id) => !ids.includes(id)) })),
}));

// 撤销窗口只从列表中隐藏，不修改持久化数据、同步标记或媒体引用。
export function useVisibleCanvasProjects() {
    const projects = useCanvasStore((state) => state.projects);
    const pending = useCanvasUiStore((state) => state.pendingDeletions);
    return useMemo(() => {
        if (!pending.length) return projects;
        const hidden = new Set(pending.flatMap((batch) => batch.projects.map((project) => project.id)));
        return projects.filter((project) => !hidden.has(project.id));
    }, [pending, projects]);
}
