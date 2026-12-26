import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { App } from "antd";
import { nanoid } from "nanoid";

import { HISTORY_PAGE_SIZE, historyIds, historyPage } from "@/services/api/workspace";
import { createLocalKvStore, removeGenerationLogs, writeGenerationLog } from "@/lib/local-storage-client";

type RecordBase = { id: string; revision?: string; createdAt: number; status: "生成中" | "成功" | "失败" };
type Store = "image_generation_logs" | "video_generation_logs";
export type RunMode = "new" | "retry" | "resume" | "query";

export function useGenerationRecords<T extends RecordBase>(
    store: Store, normalize: (log: T) => Promise<T>, serialize: (log: T) => T,
    continueTask: (log: T, mode: "query" | "resume") => void,
) {
    const location = useLocation();
    const navigation = useNavigationType();
    const resume = useRef(continueTask);
    useLayoutEffect(() => { resume.current = continueTask; });
    const { message } = App.useApp();
    const [logs, setLogs] = useState<T[]>([]);
    const [previewLog, setPreviewLog] = useState<T>();
    const [page, setPage] = useState(1);
    const [keyword, setKeyword] = useState("");
    const [total, setTotal] = useState(0);
    const [refresh, setRefresh] = useState(0);
    const [loading, setLoading] = useState(true);
    const [started, setStarted] = useState<number | null>(null);
    const [elapsedMs, setElapsedMs] = useState(0);
    const active = useRef(new Map<string, T>());
    const selection = useRef(0);
    const running = started !== null;

    useEffect(() => {
        if (started === null) return;
        const timer = window.setInterval(() => setElapsedMs(performance.now() - started), 1000);
        return () => window.clearInterval(timer);
    }, [started]);

    const select = (log: T | null) => {
        selection.current++;
        setPreviewLog(log ?? undefined);
    };

    useEffect(() => {
        let current = true;
        setLoading(true);
        const timer = window.setTimeout(async () => {
            try {
                const data = await historyPage<T>(store, page, keyword);
                const items = await Promise.all(data.items.map(normalize));
                if (!current) return;
                setTotal(data.total);
                setPage(Math.min(page, Math.max(1, Math.ceil(data.total / HISTORY_PAGE_SIZE))));
                setLogs(items.map((item) => active.current.get(item.id) || item));
            } catch {
                if (current) {
                    setLogs([]);
                    setTotal(0);
                    message.warning("生成记录暂时无法读取，请检查本地服务");
                }
            } finally {
                if (current) setLoading(false);
            }
        }, keyword ? 180 : 0);
        return () => { current = false; window.clearTimeout(timer); };
    }, [store, page, keyword, refresh, normalize, message]);

    const publish = (log: T) => {
        if (active.current.has(log.id)) active.current.set(log.id, log);
        setPreviewLog((prev) => prev?.id === log.id ? log : prev);
        setLogs((items) => items.map((item) => item.id === log.id ? log : item));
    };

    // 结果只归属对应记录。用户新建或切换记录，后台完成也不抢回当前视图。
    const save = async (log: T) => {
        publish(log);
        await writeGenerationLog(store, serialize(log), log.revision);
    };

    const run = async (source: T, mode: RunMode, work: (log: T) => Promise<void>) => {
        if (active.current.has(source.id)) return;
        // 不同编号的续查可以并行。新建和付费重试仍与工作台其它任务互斥。
        const queryOnly = mode === "resume" || mode === "query";
        if (!queryOnly && active.current.size) {
            message.warning("工作台尚有任务正在处理，请稍后再试");
            return;
        }
        if (!active.current.size) {
            setStarted(performance.now());
            setElapsedMs(0);
        }
        active.current.set(source.id, source);
        const intent = selection.current;
        const execute = async () => {
            const log = { ...source, status: "生成中" as const, revision: nanoid() };
            // 先确认写入，再发请求。不能把本地写入失败误报成服务端生成失败。
            await writeGenerationLog(store, serialize(log), mode === "new" ? null : source.revision);
            publish(log);
            if (mode === "new") {
                setPage(1);
                setKeyword("");
                setRefresh((value) => value + 1);
            }
            if (selection.current === intent && (mode !== "resume" || intent === 0)) select(log);
            try {
                await work(log);
            } catch {
                message.warning("记录更新失败，请先保存当前结果，勿重复提交");
            }
        };
        try {
            if (navigator.locks) {
                const key = `infinite-canvas:${store}:${source.id}`;
                await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
                    if (lock) return execute();
                    if (!queryOnly) {
                        message.warning("这条记录正在另一个窗口处理，请勿重复提交");
                        return;
                    }
                    // 回到工作台时，原页面可能仍在处理。同一任务只等结果，不再启动第二轮查询。
                    await navigator.locks.request(key, async () => {
                        const latest = await createLocalKvStore(store).getItem<T>(source.id);
                        if (!latest) return;
                        const updated = await normalize(latest);
                        publish(updated);
                        if (selection.current === 0) select(updated);
                    });
                });
            } else await execute();
        } catch {
            message.error(mode === "new" ? "未能写入生成记录，本次请求未提交。输入已保留，请检查本地服务" : "记录已变化或不可写，本次操作未提交，请刷新核对");
        } finally {
            active.current.delete(source.id);
            if (!active.current.size) {
                setStarted(null);
                setRefresh((value) => value + 1);
            }
        }
    };

    const remove = async (ids: string[]) => {
        if (ids.some((id) => active.current.has(id))) throw new Error("选中的记录尚在处理中，请稍后再删除");
        await removeGenerationLogs(store, ids);
        setRefresh((value) => value + 1);
        setPreviewLog((log) => log && ids.includes(log.id) ? undefined : log);
    };

    useEffect(() => {
        const id = location.state?.recordId;
        if (typeof id !== "string" || !id) return;
        const intent = ++selection.current;
        let current = true;
        const open = async () => {
            const raw = active.current.get(id) || await createLocalKvStore(store).getItem<T>(id);
            if (!raw) throw new Error("记录不存在");
            const record = await normalize(raw);
            if (!current || selection.current !== intent) return;
            const processing = active.current.get(id);
            select(processing || record);
            if (!processing && navigation !== "POP" && location.state.queryOriginal) resume.current(record, "query");
        };
        void open().catch(() => { if (current && selection.current === intent) message.warning("未找到对应记录，请刷新任务中心"); });
        return () => { current = false; };
    }, [location.key, location.state, navigation, store, normalize, message]);

    useEffect(() => {
        let current = true;
        const requestedId = navigation !== "POP" && location.state?.queryOriginal ? location.state.recordId : undefined;
        const loadPending = async () => {
            await Promise.resolve();
            const pending: T[] = [];
            for (let page = 1; current; page++) {
                const data = await historyPage<T>(store, page, "", true);
                pending.push(...data.items);
                if (!data.items.length || pending.length >= data.total) break;
            }
            const items = await Promise.all(pending.map(normalize));
            if (!current) return;
            for (const log of items) {
                if (log.id !== requestedId && log.status === "生成中") resume.current(log, "resume");
            }
        };
        void loadPending().catch(() => { if (current) message.warning("待处理任务读取失败，请先核对原任务"); });
        return () => { current = false; };
    }, [store, normalize, message]);

    const history = {
        logs, page, setPage, keyword, total, loading,
        search: (value: string) => { setKeyword(value); setPage(1); },
        matchingIds: () => historyIds(store, keyword),
    };
    return { history, previewLog, running, elapsedMs, select, save, run, remove };
}
