"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Modal } from "antd";
import { Search, X } from "lucide-react";

import { cn } from "@/lib/utils";

export type SearchItem = {
    id: string;
    group: string;
    label: string;
    hint?: string;
    detail?: string;
    icon: ReactNode;
    action: () => void;
};

const pageSize = 48;

function excerpt(text: string, query: string) {
    const start = Math.max(0, text.toLowerCase().indexOf(query) - 10);
    return (start ? "…" : "") + text.slice(start, start + 84);
}

export function SearchPalette({ items, placeholder, onClose }: { items: SearchItem[]; placeholder: string; onClose: () => void }) {
    const [query, setQuery] = useState("");
    const [index, setIndex] = useState(0);
    const [limit, setLimit] = useState(pageSize);
    const activeItem = useRef<HTMLButtonElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const q = query.trim().toLowerCase();
    const matches = useMemo(() => q
        ? items.filter((item) => [item.label, item.hint, item.group, item.detail].some((field) => field?.toLowerCase().includes(q)))
        : items, [items, q]);
    const activeIndex = Math.min(index, matches.length - 1);

    useEffect(() => {
        activeItem.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, q]);

    return (
        <Modal open onCancel={onClose} footer={null} closable={false} width={600} styles={{ container: { padding: 0, overflow: "hidden" } }} afterOpenChange={(open) => { if (open) input.current?.focus(); }}>
            <div data-canvas-no-zoom className="overflow-hidden rounded-2xl bg-card text-card-foreground">
                <div className="flex items-center gap-3 border-b border-border px-4 py-3">
                    <Search className="size-4 shrink-0 text-muted-foreground" />
                    <input
                        ref={input}
                        autoFocus
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setIndex(0);
                            setLimit(pageSize);
                        }}
                        onKeyDown={(event) => {
                            if (!matches.length || event.nativeEvent.isComposing) return;
                            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                event.preventDefault();
                                const delta = event.key === "ArrowDown" ? 1 : -1;
                                const next = (activeIndex + delta + matches.length) % matches.length;
                                setIndex(next);
                                if (next >= limit) setLimit(next + pageSize);
                            } else if (event.key === "Enter" && !event.repeat) {
                                event.preventDefault();
                                matches[activeIndex]?.action();
                            }
                        }}
                        aria-label={placeholder}
                        placeholder={placeholder}
                        className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
                    />
                    <button type="button" onClick={onClose} aria-label="关闭搜索" className="icon-button size-8 text-muted-foreground">
                        <X className="size-4 sm:hidden" />
                        <kbd className="hidden rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] sm:block">ESC</kbd>
                    </button>
                </div>
                <div className="thin-scrollbar max-h-[55dvh] overflow-y-auto p-2">
                    {matches.slice(0, limit).map((item, i) => {
                        const active = i === activeIndex;
                        return (
                            <div key={item.id}>
                                {item.group !== matches[i - 1]?.group && <div className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{item.group}</div>}
                                <button
                                    type="button"
                                    ref={active ? activeItem : null}
                                    onMouseMove={() => setIndex(i)}
                                    onFocus={() => setIndex(i)}
                                    onClick={item.action}
                                    className={cn(
                                        "flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                                        active ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-secondary",
                                    )}
                                >
                                    <span className={cn("shrink-0", active ? "text-primary" : "text-muted-foreground")}>{item.icon}</span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate font-medium">{item.label}</span>
                                        {item.detail && <span className="mt-0.5 block truncate text-xs opacity-75">{excerpt(item.detail, q)}</span>}
                                    </span>
                                    {item.hint && <span className="max-w-[42%] truncate text-xs text-muted-foreground tabular-nums">{item.hint}</span>}
                                </button>
                            </div>
                        );
                    })}
                    {!matches.length && <div className="py-10 text-center text-sm text-muted-foreground">{items.length ? "没有匹配项" : "画布上还没有节点"}</div>}
                    {matches.length > limit && <button type="button" className="w-full py-3 text-sm text-primary" onClick={() => setLimit(limit + pageSize)}>显示更多（剩余 {matches.length - limit}）</button>}
                </div>
                <div className="hidden justify-between border-t border-border px-5 py-2.5 text-xs text-muted-foreground sm:flex">
                    <span>↑ ↓ 选择　↵ 打开</span>
                    <span aria-live="polite">{matches.length} 项</span>
                </div>
            </div>
        </Modal>
    );
}
