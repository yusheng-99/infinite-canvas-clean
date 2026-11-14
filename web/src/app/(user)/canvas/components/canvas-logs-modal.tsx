"use client";

import { useEffect, useState } from "react";
import { Button, Modal, Tag } from "antd";
import { Trash2 } from "lucide-react";

import { clearImageLogs, readImageLogs, type ImageLog } from "@/services/api/image-log";

export function CanvasLogsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [imageLogs, setImageLogs] = useState<ImageLog[]>([]);

    useEffect(() => {
        if (!open) return;
        const refresh = () => void readImageLogs().then(setImageLogs);
        refresh();
        const timer = window.setInterval(refresh, 3000);
        return () => window.clearInterval(timer);
    }, [open]);

    return (
        <Modal title="生图请求日志" open={open} onCancel={onClose} footer={null} width={760}>
            <div className="mb-3 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>保留最近 200 条，包含画布与生图工作台请求</span>
                <Button size="small" type="text" danger icon={<Trash2 className="size-3.5" />} disabled={!imageLogs.length} onClick={() => void clearImageLogs().then(() => setImageLogs([]))}>
                    清空日志
                </Button>
            </div>
            <div className="thin-scrollbar max-h-[65vh] space-y-2.5 overflow-y-auto pr-1">
                {imageLogs.length ? (
                    imageLogs.map((item) => (
                        <details key={item.id} className="rounded-xl border border-border bg-secondary/30 p-3">
                            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-sm font-medium text-foreground">
                                <span className="min-w-0 truncate">
                                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{new Date(item.time).toLocaleString()}</span>
                                    <span className="mx-1.5 text-muted-foreground">·</span>
                                    <span>{item.channel}</span>
                                    <span className="mx-1.5 text-muted-foreground">·</span>
                                    <span className="font-mono text-xs">{item.model}</span>
                                </span>
                                <Tag className="m-0 text-[11px]" color={item.status === "成功" ? "blue" : item.status === "失败" ? "red" : "processing"}>
                                    {item.status}
                                </Tag>
                            </summary>
                            <div className="mt-2.5 space-y-1.5 border-t border-border/70 pt-2.5 break-words text-xs leading-5 text-muted-foreground tabular-nums">
                                <div>
                                    类型：{item.mode} · 尺寸：{item.size || "auto"} · 分辨率：{item.resolution} · 质量：{item.quality} · 数量：{item.count}
                                </div>
                                <div>
                                    参考图：{item.references} 张 · 蒙版：{item.mask ? "有" : "无"} · 耗时：{item.duration === undefined ? "进行中" : `${(item.duration / 1000).toFixed(1)} 秒`}
                                </div>
                                <div className="whitespace-pre-wrap text-foreground">提示词：{item.prompt}</div>
                                {item.requests?.length ? (
                                    item.requests.map((request, index) => (
                                        <details key={index} className="rounded-lg border border-border bg-card p-2">
                                            <summary className="cursor-pointer font-mono text-[11px] text-foreground">
                                                请求 {index + 1} · {new Date(request.time).toLocaleTimeString()} · {request.method} {request.url}
                                            </summary>
                                            <pre className="thin-scrollbar mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-foreground">
                                                {JSON.stringify({ headers: request.headers, params: request.params, body: request.body }, null, 2)}
                                            </pre>
                                        </details>
                                    ))
                                ) : (
                                    <div>未记录请求详情（旧日志或任务未提交）</div>
                                )}
                                {item.retries.map((retry, index) => (
                                    <div key={index}>
                                        重试 {index + 1}：{retry.message}
                                    </div>
                                ))}
                                {item.error ? <div className="text-destructive">错误：{item.error}</div> : null}
                            </div>
                        </details>
                    ))
                ) : (
                    <div className="flex min-h-40 items-center justify-center rounded-xl border border-dashed border-border bg-secondary/25 text-xs text-muted-foreground">暂无生图日志</div>
                )}
            </div>
        </Modal>
    );
}
