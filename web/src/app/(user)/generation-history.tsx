import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Checkbox, Input, Modal, Pagination } from "antd";
import { History, Plus, Search, Trash2 } from "lucide-react";

import { HISTORY_PAGE_SIZE } from "@/services/api/workspace";
import { ImageThumbnail } from "@/components/image-thumbnail";
import { formatDuration } from "@/lib/image-utils";
import { cn } from "@/lib/utils";

type Entry = {
    id: string;
    title: string;
    prompt: string;
    time: string;
    durationMs: number;
    status: "成功" | "生成中" | "失败";
    size: string;
} & ({
    images: { dataUrl: string; storageKey?: string }[];
    imageCount: number;
    successCount: number;
    failCount: number;
} | {
    resolution: string;
    seconds: string;
});

type HistoryProps<T extends Entry> = {
    logs: T[];
    keyword: string;
    total: number;
    page: number;
    loading: boolean;
    search: (keyword: string) => void;
    setPage: (page: number) => void;
    matchingIds: () => Promise<string[]>;
    activeId?: string;
    onCreate: () => void;
    onDelete: (ids: string[]) => Promise<void>;
    onPreview: (log: T) => void;
};

export function GenerationHistory<T extends Entry>({ logs: results, activeId, onCreate, onDelete, onPreview, keyword, total, page, loading, search, setPage, matchingIds }: HistoryProps<T>) {
    const { message } = App.useApp();
    const [deleting, setDeleting] = useState(false);
    const selectionRequest = useRef(0);
    const [selectedIds, setSelected] = useState<string[]>([]);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const list = useRef<HTMLDivElement>(null);
    const query = keyword.trim().toLowerCase();
    const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
    const allSelected = total > 0 && selectedIds.length === total && results.every((log) => selectedSet.has(log.id));

    useEffect(() => {
        selectionRequest.current++;
        setSelected([]);
    }, [keyword]);

    useEffect(() => { list.current?.scrollTo({ top: 0 }); }, [keyword, page]);

    const toggleAll = async () => {
        const request = ++selectionRequest.current;
        if (allSelected) return setSelected([]);
        try {
            const ids = await matchingIds();
            if (request === selectionRequest.current) setSelected(ids);
        } catch {
            message.error("无法读取全部搜索结果，请重试");
        }
    };

    return (
        <>
            <div className="flex shrink-0 items-center justify-between gap-2 pb-3">
                <h2 className="text-[15px] font-semibold">生成记录 <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">{loading ? "…" : total}</span></h2>
                <Button size="small" type="text" icon={<Plus className="size-4" />} onClick={() => { search(""); setSelected([]); onCreate(); }}>新建</Button>
            </div>
            {total || keyword || loading ? (
                <>
                    <Input
                        className="mb-3 shrink-0"
                        allowClear
                        aria-label="搜索生成记录"
                        placeholder="搜索提示词或标题"
                        prefix={<Search className="size-3.5 text-muted-foreground" />}
                        value={keyword}
                        onChange={(event) => search(event.target.value)}
                    />
                    <div className="mb-2 flex h-9 shrink-0 items-center justify-between gap-1 border-b border-border pb-2">
                        <Checkbox
                            disabled={loading || !results.length}
                            checked={allSelected}
                            indeterminate={selectedIds.length > 0 && !allSelected}
                            onChange={() => void toggleAll()}
                        >
                            <span className="text-xs text-muted-foreground">{selectedIds.length ? `已选 ${selectedIds.length} / ${total}` : query ? "全选搜索结果" : "全选"}</span>
                        </Checkbox>
                        <Button type="text" danger size="small" icon={<Trash2 className="size-3.5" />} disabled={loading || !selectedIds.length} onClick={() => setConfirmOpen(true)}>删除</Button>
                    </div>
                    <div ref={list} aria-busy={loading} className="thin-scrollbar -mx-1.5 min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5">
                        {loading && <p role="status" className="py-8 text-center text-sm text-muted-foreground">读取中…</p>}
                        {!loading && !results.length && <p role="status" className="py-8 text-center text-sm text-muted-foreground">没有匹配的生成记录</p>}
                        {!loading && results.map((log) => {
                            const active = activeId === log.id;
                            const image = "images" in log;
                            return (
                                <div key={log.id} className={cn("flex items-start gap-2.5 rounded-xl px-2.5 py-3 transition-colors", active ? "bg-accent" : "hover:bg-secondary")}>
                                    <Checkbox
                                        aria-label={`选择 ${log.title}`}
                                        checked={selectedSet.has(log.id)}
                                        onChange={(event) => {
                                            selectionRequest.current++;
                                            setSelected(event.target.checked ? [...selectedIds, log.id] : selectedIds.filter((id) => id !== log.id));
                                        }}
                                    />
                                    <button type="button" onClick={() => onPreview(log)} className="min-w-0 flex-1 space-y-1.5 text-left">
                                        <span className="line-clamp-2 break-words text-[13px] font-medium leading-5">{log.title}</span>
                                        {query && !log.title.toLowerCase().includes(query) && (
                                            <span className="block truncate text-xs text-muted-foreground">…{log.prompt.slice(log.prompt.toLowerCase().indexOf(query))}</span>
                                        )}
                                        {image && log.images.length > 0 && (
                                            <span className="flex gap-1 overflow-hidden">
                                                {log.images.slice(0, 4).map((item, index) => (
                                                    <ImageThumbnail key={index} src={item.dataUrl} storageKey={item.storageKey} alt="" className="size-9 min-w-0 rounded-md object-cover" loading="lazy" decoding="async" />
                                                ))}
                                            </span>
                                        )}
                                        <span className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                                            <span className={cn(log.status === "生成中" && "text-primary", log.status === "失败" && "text-destructive")}>
                                                {image && log.status !== "生成中" ? `成功 ${log.successCount}/${log.imageCount}` : log.status}
                                            </span>
                                            {image ? (
                                                <>
                                                    {log.failCount > 0 && <span className="text-destructive">失败 {log.failCount}</span>}
                                                    {log.status !== "生成中" && log.imageCount > log.successCount + log.failCount && <span>待核对 {log.imageCount - log.successCount - log.failCount}</span>}
                                                </>
                                            ) : `${log.size} · ${log.resolution}p · ${log.seconds}s`}
                                        </span>
                                        <span className="flex flex-wrap justify-between gap-1 text-[11px] text-muted-foreground tabular-nums">
                                            <span>{log.time}</span>
                                            <span>{formatDuration(log.durationMs)}</span>
                                        </span>
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                    {total > HISTORY_PAGE_SIZE && (
                        <Pagination size="small" simple={{ readOnly: true }} align="center" className="mt-2 shrink-0"
                            pageSize={HISTORY_PAGE_SIZE} current={page} total={total} onChange={setPage} showSizeChanger={false} />
                    )}
                </>
            ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-[13px] text-muted-foreground">
                    <span className="grid size-12 -rotate-6 place-items-center rounded-2xl bg-secondary"><History className="size-6" strokeWidth={1.7} /></span>暂无生成记录
                </div>
            )}
            <Modal
                title="删除生成记录"
                open={confirmOpen}
                confirmLoading={deleting}
                onCancel={() => { if (!deleting) setConfirmOpen(false); }}
                onOk={async () => {
                    if (deleting || !selectedIds.length) return;
                    setDeleting(true);
                    try {
                        await onDelete(selectedIds);
                        setSelected([]);
                        setConfirmOpen(false);
                    } catch (error) {
                        message.error(error instanceof Error ? error.message : "删除失败，请稍后重试");
                    } finally {
                        setDeleting(false);
                    }
                }}
                okText="删除"
                okButtonProps={{ danger: true, disabled: !selectedIds.length }}
                cancelText="取消"
            >
                <p>确定删除{query ? "当前搜索结果中" : ""}选中的 {selectedIds.length} 条生成记录吗？</p>
                <p className="mt-2 text-sm text-muted-foreground">仅移除记录，保留媒体文件，不释放文件占用的空间。</p>
            </Modal>
        </>
    );
}
