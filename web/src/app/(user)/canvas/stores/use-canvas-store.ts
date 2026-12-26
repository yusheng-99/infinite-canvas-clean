import { create } from "zustand";
import { nanoid } from "nanoid";

import { StorageError, getWorkspaceStateSnapshot, setWorkspaceStateItem } from "@/lib/local-storage-client";
import { listCanvases, readCanvas, writeCanvases } from "@/services/api/workspace";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasConnection, CanvasNodeData, ViewportTransform } from "../types";

export type CanvasProject = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

export type CanvasSummary = Pick<CanvasProject, "id" | "title" | "createdAt" | "updatedAt"> & {
    revision: string;
    nodeCount: number;
    connectionCount: number;
    covers: Pick<CanvasNodeData, "type" | "metadata">[];
};
export type CanvasDeletedProject = { id: string; deletedAt: string };
type CanvasPatch = Partial<Omit<CanvasProject, "id" | "createdAt" | "updatedAt">>;
type SaveState = "saving" | "failed" | "conflict";
type CanvasStore = {
    hydrated: boolean;
    loadError: string;
    projects: CanvasSummary[];
    opened: CanvasProject | null;
    saves: Record<string, SaveState | undefined>;
    imagePreviews: Record<string, string>;
    setImagePreview: (nodeId: string, dataUrl?: string) => void;
    openProject: (id: string, signal: AbortSignal) => Promise<CanvasProject>;
    renameProject: (id: string, title: string) => Promise<void>;
    updateProject: (id: string, patch: CanvasPatch) => void;
};

const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
type Draft = {
    project: CanvasProject;
    revision: string;
    viewOnly: boolean;
    timer?: ReturnType<typeof setTimeout>;
    writing?: Promise<void>;
};
const drafts = new Map<string, Draft>();
let loading: Promise<void> | undefined;
let openedRevision = "";

function updateIndex(summaries: CanvasSummary[]) {
    const incoming = new Map(summaries.map((item) => [item.id, item]));
    useCanvasStore.setState(({ projects }) => ({ projects: [...summaries, ...projects.filter((item) => !incoming.has(item.id))] }));
}

export function loadCanvasIndex() {
    loading ??= listCanvases().then((projects) => {
        useCanvasStore.setState({ projects, hydrated: true, loadError: "" });
    }).catch((error) => {
        useCanvasStore.setState({ hydrated: false, loadError: error instanceof Error ? error.message : "画布清单加载失败" });
    }).finally(() => { loading = undefined; });
    return loading;
}

export async function createCanvasProjects(sources: Partial<CanvasProject>[]) {
    if (!useCanvasStore.getState().hydrated) throw new Error("画布仍在加载，请稍后再试");
    const now = new Date().toISOString();
    const projects = sources.map((source): CanvasProject => ({
        id: nanoid(), title: source.title || "未命名画布", createdAt: source.createdAt || now, updatedAt: now,
        nodes: source.nodes || [], connections: source.connections || [], backgroundMode: source.backgroundMode || "lines",
        showImageInfo: source.showImageInfo || false, viewport: source.viewport || { x: 0, y: 0, k: 1 },
    }));
    const summaries = await writeCanvases(projects.map((project) => ({ project, expected_revision: null })));
    if (summaries.length !== projects.length) throw new Error("未能确认画布创建结果，请刷新后核对");
    updateIndex(summaries);
    return summaries;
}

export async function appendCanvasNode(id: string, node: CanvasNodeData) {
    if (!id) return (await createCanvasProjects([{ title: node.title, nodes: [node] }]))[0].id;
    await flushCanvas(id);
    const { project, summary } = await readCanvas(id);
    if (project.nodes.some((item) => item.id === node.id)) return id;
    const right = project.nodes.reduce((edge, item) => Math.max(edge, item.position.x + item.width), -Infinity);
    const position = project.nodes.length ? { x: right + 80, y: project.nodes[0].position.y } : node.position;
    const next = { ...project, nodes: [...project.nodes, { ...node, position }], updatedAt: new Date().toISOString() };
    const [updated] = await writeCanvases([{ project: next, expected_revision: summary.revision }]);
    if (updated?.id !== id) throw new Error("未确认画布写入结果，请刷新后核对");
    updateIndex([updated]);
    if (useCanvasStore.getState().opened?.id === id && !drafts.has(id)) {
        openedRevision = updated.revision;
        useCanvasStore.setState({ opened: next });
    }
    return id;
}

function setSaveState(id: string, status?: SaveState) {
    useCanvasStore.setState(({ saves }) => ({ saves: { ...saves, [id]: status } }));
}

export function flushCanvas(id: string): Promise<void> {
    const draft = drafts.get(id);
    if (!draft) return Promise.resolve();
    if (draft.writing) return draft.writing;
    clearTimeout(draft.timer);
    setSaveState(id, "saving");
    const write = async () => {
        // 同一项目一次只写一个版本。请求途中发生的编辑必须使用返回的新版本继续写。
        while (drafts.get(id) === draft) {
            const project = draft.project;
            if (draft.viewOnly) {
                await writeCanvases([{ id, viewport: project.viewport }]);
            } else {
                const [summary] = await writeCanvases([{ project, expected_revision: draft.revision }]);
                if (summary?.id !== id || !summary.revision) throw new Error("未收到保存确认");
                draft.revision = summary.revision;
                if (useCanvasStore.getState().opened?.id === id) openedRevision = summary.revision;
                updateIndex([summary]);
            }
            if (draft.project === project) {
                drafts.delete(id);
                setSaveState(id);
            }
        }
    };
    draft.writing = write().catch((error) => {
        setSaveState(id, error instanceof StorageError && error.status === 409 ? "conflict" : "failed");
        throw error;
    }).finally(() => { draft.writing = undefined; });
    return draft.writing;
}

export function flushPendingCanvases() {
    return Promise.all(Array.from(drafts.keys(), flushCanvas));
}

export function hasUnsavedCanvases() {
    return drafts.size > 0;
}

export async function copyUnsavedCanvas(id: string) {
    const draft = drafts.get(id);
    if (!draft) return;
    const project = draft.project;
    const [copy] = await createCanvasProjects([{ ...project, title: project.title + " · 副本" }]);
    if (project === draft.project) {
        drafts.delete(id);
        setSaveState(id);
        if (useCanvasStore.getState().opened?.id === id) useCanvasStore.setState({ opened: null });
    }
    return copy.id;
}

export async function getCanvasForExport(id: string) {
    const opened = useCanvasStore.getState().opened;
    return drafts.get(id)?.project ?? (opened?.id === id ? opened : (await readCanvas(id)).project);
}

export async function commitCanvasDeletion(targets: CanvasSummary[], pending: () => boolean) {
    if (!pending() || targets.some(({ id }) => drafts.has(id))) throw new Error("画布已有变化，请先保存后再删除");
    const deletedAt = new Date().toISOString();
    await writeCanvases(targets.map(({ id, revision }) => ({ project: { id, deletedAt }, expected_revision: revision })));
    const ids = new Set(targets.map((target) => target.id));
    useCanvasStore.setState(({ projects, opened }) => ({
        projects: projects.filter(({ id }) => !ids.has(id)),
        opened: opened && ids.has(opened.id) ? null : opened,
    }));
}

export async function canvasSyncSnapshot() {
    await flushPendingCanvases();
    const snapshot = await getWorkspaceStateSnapshot(CANVAS_STORE_KEY, true);
    if (!snapshot.value || snapshot.revision === undefined) throw new Error("画布数据不完整，已停止同步");
    const { projects, deletedProjects } = JSON.parse(snapshot.value).state;
    return {
        data: { projects: projects as CanvasProject[], deleted: deletedProjects as CanvasDeletedProject[] },
        async apply(data: { projects: CanvasProject[]; deleted: CanvasDeletedProject[] }) {
            if (drafts.size) throw new Error("画布有未保存的修改，请稍后同步");
            const value = JSON.stringify({ state: { projects: data.projects, deletedProjects: data.deleted }, version: 0 });
            await setWorkspaceStateItem(CANVAS_STORE_KEY, value, snapshot.revision);
            await loadCanvasIndex();
        },
    };
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
    hydrated: false,
    loadError: "",
    projects: [],
    opened: null,
    saves: {},
    imagePreviews: {},
    setImagePreview: (nodeId, dataUrl) => set((state) => {
        const imagePreviews = { ...state.imagePreviews };
        if (dataUrl) imagePreviews[nodeId] = dataUrl;
        else delete imagePreviews[nodeId];
        return { imagePreviews };
    }),
    openProject: async (id, signal) => {
        const draft = drafts.get(id);
        if (draft) {
            openedRevision = draft.revision;
            set({ opened: draft.project });
            return draft.project;
        }
        const { project, summary } = await readCanvas(id);
        signal.throwIfAborted();
        openedRevision = summary.revision;
        set({ opened: project });
        if (!get().projects.some((item) => item.id === id && item.revision === summary.revision)) updateIndex([summary]);
        return project;
    },
    renameProject: async (id, title) => {
        const name = title.trim();
        if (!name) return;
        if (get().opened?.id === id) {
            get().updateProject(id, { title: name });
            return flushCanvas(id);
        }
        await flushCanvas(id);
        const item = get().projects.find((project) => project.id === id);
        if (!item) return;
        const { project } = await readCanvas(id);
        updateIndex(await writeCanvases([{
            project: { ...project, title: name, updatedAt: new Date().toISOString() },
            expected_revision: item.revision,
        }]));
    },
    updateProject: (id, patch) => {
        const { opened, saves } = get();
        if (!opened || opened.id !== id) return;
        const viewOnly = patch.viewport !== undefined && Object.keys(patch).length === 1;
        const updatedAt = viewOnly ? opened.updatedAt : new Date().toISOString();
        const project = { ...opened, ...patch, updatedAt };
        const draft: Draft = drafts.get(id) ?? { project, revision: openedRevision, viewOnly };
        draft.viewOnly = draft.viewOnly && viewOnly;
        draft.project = project;
        drafts.set(id, draft);
        set({ opened: project });
        if (draft.writing || saves[id] === "conflict" || saves[id] === "failed") return;
        setSaveState(id, "saving");
        clearTimeout(draft.timer);
        draft.timer = setTimeout(() => void flushCanvas(id).catch(() => {}), 250);
    },
}));
