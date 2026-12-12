import { useState } from "react";
import { Button, Checkbox, Modal } from "antd";
import { History, Plus, Trash2 } from "lucide-react";

import { ImageThumbnail } from "@/components/image-thumbnail";
import { formatDuration } from "@/lib/image-utils";
import { cn } from "@/lib/utils";

type Entry = {
    id: string;
    title: string;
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
    activeId?: string;
    onCreate: () => void;
    onDelete: (ids: string[]) => void;
    onPreview: (log: T) => void;
};

export function GenerationHistory<T extends Entry>({ logs, activeId, onCreate, onDelete, onPreview }: HistoryProps<T>) {
    const [selected, setSelected] = useState<string[]>([]);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const allSelected = logs.length > 0 && selected.length === logs.length;

    return (
        <>
            <div className="flex shrink-0 items-center justify-between gap-2 pb-3">
                <h2 className="text-[15px] font-semibold">生成记录 <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">{logs.length}</span></h2>
                <Button size="small" type="text" icon={<Plus className="size-4" />} onClick={() => { setSelected([]); onCreate(); }}>新建</Button>
            </div>
            {logs.length ? (
                <>
                    <div className="mb-2 flex h-9 shrink-0 items-center justify-between gap-1 border-b border-border pb-2">
                        <Checkbox checked={allSelected} indeterminate={selected.length > 0 && !allSelected} onChange={() => setSelected(allSelected ? [] : logs.map((log) => log.id))}>
                            <span className="text-xs text-muted-foreground">{selected.length ? `已选 ${selected.length}` : "全选"}</span>
                        </Checkbox>
                        <Button type="text" danger size="small" icon={<Trash2 className="size-3.5" />} disabled={!selected.length} onClick={() => setConfirmOpen(true)}>删除</Button>
                    </div>
                    <div className="thin-scrollbar -mx-1.5 min-h-0 space-y-1 overflow-y-auto px-1.5">
                        {logs.map((log) => {
                            const active = activeId === log.id;
                            const image = "images" in log;
                            return (
                                <div key={log.id} className={cn("flex items-start gap-2.5 rounded-xl px-2.5 py-3 transition-colors", active ? "bg-accent" : "hover:bg-secondary")}>
                                    <Checkbox
                                        aria-label={`选择 ${log.title}`}
                                        checked={selected.includes(log.id)}
                                        onChange={(event) => setSelected(event.target.checked ? [...selected, log.id] : selected.filter((id) => id !== log.id))}
                                    />
                                    <button type="button" onClick={() => onPreview(log)} className="min-w-0 flex-1 space-y-1.5 text-left">
                                        <span className="line-clamp-2 break-words text-[13px] font-medium leading-5">{log.title}</span>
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
                                            {image ? (log.failCount > 0 && <span className="text-destructive">失败 {log.failCount}</span>) : `${log.size} · ${log.resolution}p · ${log.seconds}s`}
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
                </>
            ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-[13px] text-muted-foreground">
                    <span className="grid size-12 -rotate-6 place-items-center rounded-2xl bg-secondary"><History className="size-6" strokeWidth={1.7} /></span>暂无生成记录
                </div>
            )}
            <Modal
                title="删除生成记录"
                open={confirmOpen}
                onCancel={() => setConfirmOpen(false)}
                onOk={() => {
                    onDelete(selected);
                    setSelected([]);
                    setConfirmOpen(false);
                }}
                okText="删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
            >
                确定删除选中的 {selected.length} 条生成记录吗？
            </Modal>
        </>
    );
}
