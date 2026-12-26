import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Input, Pagination, Segmented, Spin } from "antd";
import { AudioLines, CircleAlert, CircleCheck, Image, LoaderCircle, RefreshCw, Search, Type, Video } from "lucide-react";

import { imageFailureReasons } from "@/app/(user)/image/generation-slots";
import { TASK_PAGE_SIZE, taskPage, type GenerationTask, type TaskStatus } from "@/services/api/workspace";
import { modelOptionName } from "@/stores/use-config-store";

const icons = { image: Image, video: Video, text: Type, audio: AudioLines };
const states = { running: "进行中", failed: "需处理", success: "已完成" };
const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

function taskLabel(task: GenerationTask) {
    if (task.ready) return "结果可取";
    if (task.queued) return "排队中";
    if (task.status === "failed") return task.canQuery ? "待查询" : task.completed ? "部分完成" : "未完成";
    return states[task.status];
}

export default function TaskCenter({ onClose }: { onClose: () => void }) {
    const navigate = useNavigate();
    const [status, setStatus] = useState<TaskStatus | "">("");
    const [page, setPage] = useState(1);
    const [search, setSearch] = useState("");
    const [keyword, setKeyword] = useState("");
    useEffect(() => {
        const timer = window.setTimeout(() => {
            setKeyword(search.trim());
            setPage(1);
        }, 180);
        return () => window.clearTimeout(timer);
    }, [search]);

    const query = useQuery({
        queryKey: ["generation-tasks", status, page, keyword],
        queryFn: ({ signal }) => taskPage(status, page, keyword, signal),
        refetchInterval: 4000,
        staleTime: 0,
    });
    const counts = query.data?.counts || {};
    const total = status ? counts[status] || 0 : Object.values(counts).reduce((sum, n) => sum + n, 0);

    useEffect(() => {
        if (query.data && page > 1 && !query.data.items.length) setPage(Math.max(1, Math.ceil(total / TASK_PAGE_SIZE)));
    }, [query.data, page, total]);

    const open = (task: GenerationTask, queryOriginal = false) => {
        onClose();
        const path = task.source === "canvas" ? "/canvas/" + encodeURIComponent(task.id) : "/" + task.source;
        navigate(path, { state: { recordId: task.id, nodeId: task.nodeId, queryOriginal } });
    };

    return (
        <div className="flex h-full flex-col gap-4">
            <div className="flex items-center gap-2">
                <Input allowClear maxLength={120} prefix={<Search className="size-4 text-muted-foreground" />}
                    placeholder="搜索任务、画布或模型" value={search} onChange={(event) => setSearch(event.target.value)} />
                <Button type="text" aria-label="刷新任务" title="刷新任务" loading={query.isFetching} icon={<RefreshCw className="size-4" />} onClick={() => void query.refetch()} />
            </div>
            <Segmented block value={status}
                options={["", "running", "failed", "success"].map((key) => ({
                    value: key, label: key ? states[key as TaskStatus] : "全部",
                }))}
                onChange={(value) => { setStatus(value as TaskStatus | ""); setPage(1); }} />
            {query.isError && <div role="alert" className="text-sm text-destructive">任务暂时无法更新，请检查本地服务后刷新。</div>}
            <div className="thin-scrollbar min-h-0 flex-1 divide-y divide-border overflow-y-auto" key={status + page + keyword}>
                {query.isPending && <Spin className="block py-16" />}
                {query.data && !total && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={keyword ? "没有匹配的任务" : "暂无任务"} />}
                {query.data?.items.map((task) => {
                    const Icon = icons[task.kind];
                    const running = task.status === "running";
                    const failed = task.status === "failed";
                    const reason = Object.hasOwn(imageFailureReasons, task.failure) ? imageFailureReasons[task.failure as keyof typeof imageFailureReasons] : "";
                    const error = !task.ready && (task.error || reason);
                    return (
                        <article key={[task.source, task.id, task.nodeId].join(":")} className="space-y-2 py-4">
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Icon className="size-4 shrink-0" />
                                <span className="min-w-0 flex-1 truncate">{task.source === "canvas" ? "画布 · " + task.projectTitle : task.source === "image" ? "生图工作台" : "视频工作台"}</span>
                                {!!task.createdAt && <time>{date.format(task.createdAt)}</time>}
                            </div>
                            <button type="button" onClick={() => open(task)} className="line-clamp-2 w-full text-left font-medium break-all hover:text-primary">{task.title}</button>
                            {error && <p className={`line-clamp-3 text-xs leading-5 break-all ${failed ? "text-destructive" : "text-muted-foreground"}`} title={error}>{error}</p>}
                            <div className="flex items-center gap-1.5 text-xs">
                                {running && !task.ready ? <LoaderCircle className="size-3.5 animate-spin text-primary" /> : failed && !task.ready ? <CircleAlert className="size-3.5 text-destructive" /> : <CircleCheck className="size-3.5 text-primary" />}
                                <span className="shrink-0">{taskLabel(task)}{task.total > 1 && ` ${task.completed}/${task.total}`}</span>
                                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={task.model}>{modelOptionName(task.model)}</span>
                                <Button size="small" type="text" onClick={() => open(task)}>{task.nodeId ? "定位节点" : "查看记录"}</Button>
                                {task.canQuery && <Button size="small" title="只查询已有任务，不会重新生成" onClick={() => open(task, true)}>{task.ready ? "取回结果" : "继续查询"}</Button>}
                            </div>
                        </article>
                    );
                })}
            </div>
            {total > TASK_PAGE_SIZE && <Pagination size="small" align="center" current={page} onChange={setPage} pageSize={TASK_PAGE_SIZE} total={total} showSizeChanger={false} />}
        </div>
    );
}
