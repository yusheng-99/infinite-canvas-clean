"use client";

import { useMemo, useRef, useState } from "react";
import { App, Button, Input, Segmented, Select } from "antd";
import { Download, FileUp, LayoutGrid, List, Plus, Search, Trash2, Workflow } from "lucide-react";

import { PageSketch } from "@/components/studio-art";
import { useCreateCanvas, useExportCanvas } from "./use-canvas-projects";
import { CanvasProjectCard } from "./components/canvas-project-card";
import { createCanvasProjects, useCanvasStore } from "./stores/use-canvas-store";
import { useCanvasUiStore, useVisibleCanvasProjects } from "./stores/use-canvas-ui-store";
import { readCanvasPackage } from "./utils/canvas-export";

type SortOption = "updated-desc" | "updated-asc" | "title-asc" | "nodes-desc";

export default function CanvasPage() {
    const { message } = App.useApp();
    const inputRef = useRef<HTMLInputElement>(null);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const projects = useVisibleCanvasProjects();
    const createProject = useCreateCanvas();
    const exportCanvas = useExportCanvas();
    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const removeSelectedIds = useCanvasUiStore((state) => state.removeSelectedProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);

    const [searchQuery, setSearchQuery] = useState("");
    const [sortBy, setSortBy] = useState<SortOption>("updated-desc");
    const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

    const createAndEnter = () => void createProject();

    const filteredProjects = useMemo(() => {
        let result = [...projects];
        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase().trim();
            result = result.filter((p) => p.title.toLowerCase().includes(query));
        }
        result.sort((a, b) => {
            if (sortBy === "updated-desc") return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
            if (sortBy === "updated-asc") return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
            if (sortBy === "title-asc") return a.title.localeCompare(b.title, "zh-CN");
            if (sortBy === "nodes-desc") return b.nodeCount - a.nodeCount;
            return 0;
        });
        return result;
    }, [projects, searchQuery, sortBy]);

    const visibleIds = useMemo(() => new Set(filteredProjects.map((project) => project.id)), [filteredProjects]);
    const hiddenCount = selectedIds.filter((id) => !visibleIds.has(id)).length;

    const importCanvas = async (file?: File) => {
        if (!file) return;
        try {
            const projects = await readCanvasPackage(file);
            await createCanvasProjects(projects);
            message.success(`已导入 ${projects.length} 个画布`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导入失败，请选择有效的画布压缩包");
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    return (
        <main className="app-page thin-scrollbar">
            <div className="app-page-container flex min-h-full flex-col gap-5">
                <header className="library-toolbar">
                    <div className="w-full sm:max-w-xs">
                        <Input
                            placeholder="搜索画布名称"
                            prefix={<Search className="size-4 text-muted-foreground" />}
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            allowClear
                        />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button disabled={!hydrated} icon={<FileUp className="size-4" />} onClick={() => inputRef.current?.click()}>导入画布</Button>
                        <Button disabled={!hydrated} type="primary" icon={<Plus className="size-4" />} onClick={createAndEnter}>新建画布</Button>
                    </div>
                </header>

                {projects.length > 0 && (
                    <div className="library-toolbar">
                        {selectedIds.length ? (
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                <button className="mr-1 text-primary" type="button" onClick={() => removeSelectedIds(selectedIds)}>取消选择 ({selectedIds.length})</button>
                                <Button icon={<Download className="size-4" />} onClick={() => void exportCanvas(projects.filter((project) => selectedIds.includes(project.id)))}>导出</Button>
                                <Button danger icon={<Trash2 className="size-4" />} onClick={() => setDeleteIds(selectedIds)}>删除</Button>
                                {hiddenCount > 0 && (
                                    <span role="status" className="basis-full text-xs text-muted-foreground">
                                        已选中 {selectedIds.length} 个画布，其中 {hiddenCount} 个不在当前搜索结果中。
                                    </span>
                                )}
                            </div>
                        ) : (
                            <span className="text-sm text-muted-foreground">{searchQuery.trim() ? "搜索结果" : "全部画布"} · {filteredProjects.length}</span>
                        )}
                        <div className="flex items-center gap-3">
                            <Select
                                aria-label="画布排序"
                                value={sortBy}
                                onChange={setSortBy}
                                options={[
                                    { label: "最近更新", value: "updated-desc" },
                                    { label: "最早更新", value: "updated-asc" },
                                    { label: "按名称", value: "title-asc" },
                                    { label: "节点数量", value: "nodes-desc" },
                                ]}
                                variant="borderless"
                                className="w-28"
                            />
                            <Segmented
                                value={viewMode}
                                onChange={(mode) => setViewMode(mode as typeof viewMode)}
                                options={[
                                    { value: "grid", icon: <LayoutGrid aria-label="网格视图" className="size-4" /> },
                                    { value: "list", icon: <List aria-label="列表视图" className="size-4" /> },
                                ]}
                            />
                        </div>
                    </div>
                )}

                {!hydrated ? (
                    <section className="studio-well">正在加载画布...</section>
                ) : filteredProjects.length ? (
                    <div className={viewMode === "grid" ? "content-fade-in grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" : "flex flex-col gap-2.5"}>
                        {filteredProjects.map((project) => (
                            <CanvasProjectCard key={project.id} project={project} viewMode={viewMode} />
                        ))}
                    </div>
                ) : projects.length ? (
                    <section className="studio-well">
                        <p className="text-base text-muted-foreground">没有找到匹配「{searchQuery}」的画布</p>
                        <Button className="mt-4" onClick={() => setSearchQuery("")}>清空搜索</Button>
                    </section>
                ) : (
                    <section className="dot-surface flex flex-1 flex-col items-center justify-center gap-4 rounded-3xl border border-border bg-card/55 p-6 text-center">
                        <PageSketch icon={Workflow} className="w-[clamp(9rem,24vh,13rem)]" />
                        <h2 className="text-xl font-semibold">创建第一张画布</h2>
                        <p className="max-w-xs text-sm leading-6 text-muted-foreground">连接文字、图片和视频节点，或从 ZIP 文件导入已有项目。</p>
                        <Button type="primary" size="large" icon={<Plus className="size-4" />} onClick={createAndEnter}>新建画布</Button>
                    </section>
                )}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
        </main>
    );
}
