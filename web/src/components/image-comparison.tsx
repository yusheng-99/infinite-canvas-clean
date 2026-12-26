import { useRef, useState, type PointerEvent } from "react";
import { useMatch } from "react-router-dom";
import { Button, Modal, Segmented } from "antd";
import { ArrowLeftRight, Check, ChevronsLeftRight, Columns2, Minus, Plus, X } from "lucide-react";

import { ImageThumbnail } from "@/components/image-thumbnail";
import { comparisonKey, toggleComparison, useImageCompare, type CompareImage } from "@/stores/use-image-compare";

export function CompareButton({ image }: { image: CompareImage }) {
    const images = useImageCompare((state) => state.images);
    const selected = images.some((item) => comparisonKey(item) === comparisonKey(image));
    const full = !selected && images.length === 2;
    const label = selected ? "移出对比" : full ? "请先移除一张对比图" : "加入对比";
    return (
        <button type="button" className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40 aria-pressed:bg-accent aria-pressed:text-primary"
            title={label} aria-label={label} aria-pressed={selected} disabled={full} onClick={() => toggleComparison(image)}>
            {selected ? <Check className="size-4" /> : <Columns2 className="size-4" />}
        </button>
    );
}

export function ImageComparison() {
    const { images, open } = useImageCompare();
    const canvas = useMatch("/canvas/:id");
    if (!images.length) return null;
    if (open && images.length === 2) return <ComparisonModal images={images} onClose={() => useImageCompare.setState({ open: false, images: canvas ? [] : images })} />;
    if (canvas) return null;
    return (
        <aside aria-label="图片对比栏" className="fixed top-[4.25rem] left-1/2 z-[950] flex max-w-[96vw] -translate-x-1/2 items-center gap-2 rounded-xl border border-border bg-card p-2 shadow-lg lg:top-auto lg:bottom-5">
            {images.map((image, index) => (
                <button type="button" key={index} aria-label={`移除对比图 ${index + 1}`} title="移出对比" onClick={() => toggleComparison(image)}
                    className="group relative size-10 overflow-hidden rounded-md">
                    <ImageThumbnail src={image.url} storageKey={image.storageKey} className="size-full object-cover" alt={image.title} />
                    <X className="absolute inset-0 m-auto size-5 rounded bg-card text-foreground opacity-0 group-hover:opacity-100" />
                </button>
            ))}
            {images.length === 2
                ? <Button type="primary" onClick={() => useImageCompare.setState({ open: true })}>对比图片</Button>
                : <span role="status" className="px-2 text-sm whitespace-nowrap">再选一张图片对比</span>}
            <Button type="text" aria-label="清空对比" icon={<X className="size-4" />} onClick={() => useImageCompare.setState({ images: [], open: false })} />
        </aside>
    );
}

const initialView = { scale: 1, x: 0, y: 0 };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function ComparisonModal({ images, onClose }: { images: CompareImage[]; onClose: () => void }) {
    const [mode, setMode] = useState("并排");
    const [split, setSplit] = useState(50);
    const [view, setView] = useState(initialView);
    const [swapped, setSwapped] = useState(false);
    const [unavailable, setUnavailable] = useState(false);
    const drag = useRef<{ id: number; slide: boolean; x: number; y: number } | null>(null);
    const wipe = mode === "滑动";
    const pair = swapped ? [images[1], images[0]] : images;
    const reset = () => { setView(initialView); setSplit(50); };
    const zoom = (delta: number) => setView((previous) => {
        const scale = clamp(previous.scale + delta, 1, 6);
        const ratio = (scale - 1) / (previous.scale - 1 || 1);
        return { scale, x: previous.x * ratio, y: previous.y * ratio };
    });
    const move = (event: PointerEvent<HTMLDivElement>) => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (start.slide) {
            setSplit(clamp(Math.round((event.clientX - rect.left) * 100 / rect.width), 0, 100));
            return;
        }
        const dx = (view.scale - 1) * rect.width / (wipe ? 2 : 4);
        const dy = (view.scale - 1) * rect.height / 2;
        setView({ ...view, x: clamp(event.clientX - start.x, -dx, dx), y: clamp(event.clientY - start.y, -dy, dy) });
    };

    return (
        <Modal open centered width="min(1200px, 96vw)" title="图片对比" footer={null} onCancel={onClose}>
            <div className="my-3 flex flex-wrap items-center justify-between gap-2">
                <Segmented options={["并排", "滑动"]} value={mode} onChange={(value) => { setMode(value); reset(); }} />
                <div className="flex items-center gap-1">
                    <Button type="text" aria-label="交换图片" title="交换图片" icon={<ArrowLeftRight className="size-4" />} onClick={() => setSwapped(!swapped)} />
                    <Button type="text" aria-label="同步缩小" disabled={view.scale === 1} icon={<Minus className="size-4" />} onClick={() => zoom(-0.25)} />
                    <Button type="text" title="重置视图" className="min-w-16 tabular-nums" onClick={reset}>{Math.round(view.scale * 100)}%</Button>
                    <Button type="text" aria-label="同步放大" disabled={view.scale === 6} icon={<Plus className="size-4" />} onClick={() => zoom(0.25)} />
                </div>
            </div>
            {unavailable && <p role="alert" className="mb-2 text-destructive">部分原图无法读取，请检查素材是否还存在。</p>}
            <div className="relative flex h-[min(65dvh,760px)] touch-none overflow-hidden rounded-xl bg-secondary select-none"
                style={{ cursor: view.scale > 1 ? "grab" : wipe ? "ew-resize" : "default" }}
                onWheel={(event) => { event.stopPropagation(); zoom(event.deltaY < 0 ? 0.25 : -0.25); }}
                onPointerDown={(event) => {
                    if (!event.isPrimary || event.button !== 0) return;
                    const slide = wipe && (view.scale === 1 || Boolean((event.target as Element).closest('[role="slider"]')));
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = { id: event.pointerId, slide, x: event.clientX - view.x, y: event.clientY - view.y };
                    move(event);
                }} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
                {pair.map((image, index) => (
                    <div key={index} className={wipe ? "absolute inset-0 overflow-hidden bg-secondary" : "w-1/2 overflow-hidden border-r border-border last:border-0"}
                        style={wipe ? { clipPath: index ? `inset(0 0 0 ${split}%)` : `inset(0 ${100 - split}% 0 0)` } : undefined}>
                        <img src={image.url} alt={image.title} onError={() => setUnavailable(true)} draggable={false} className="pointer-events-none size-full object-contain"
                            style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})` }} />
                    </div>
                ))}
                {wipe && <div role="slider" tabIndex={0} aria-label="对比分界线" aria-valuenow={split} aria-valuemin={0} aria-valuemax={100}
                    onKeyDown={(event) => {
                        const value = { ArrowLeft: split - 2, ArrowRight: split + 2, Home: 0, End: 100 }[event.key];
                        if (value !== undefined) { event.preventDefault(); event.stopPropagation(); setSplit(clamp(value, 0, 100)); }
                    }}
                    className="absolute inset-y-0 flex w-9 -translate-x-1/2 cursor-ew-resize items-center justify-center focus-visible:ring-2 focus-visible:ring-primary" style={{ left: split + "%" }}>
                    <span className="absolute h-full w-0.5 bg-card shadow-sm" />
                    <ChevronsLeftRight className="relative size-8 rounded-full bg-card p-1.5 text-foreground shadow-md" />
                </div>}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-3 text-xs text-muted-foreground">
                {pair.map((image, i) => <span key={i} className={i ? "truncate text-right" : "truncate"} title={image.title}>{image.title}</span>)}
            </div>
        </Modal>
    );
}
