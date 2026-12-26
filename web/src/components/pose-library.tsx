import { useMemo, useState, type DragEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { App, Button, Checkbox, Drawer, Empty, Input, Pagination, Segmented, Select, Spin, Tooltip } from "antd";
import { ArrowLeft, ImagePlus, PersonStanding, Search, Star } from "lucide-react";
import localforage from "localforage";

import { fetchPoses, POSE_DRAG_TYPE, poseImageUrl, type PoseGroup, type PoseSelection } from "@/services/api/poses";
import { cn } from "@/lib/utils";

const favorites = localforage.createInstance({ name: "infinite-canvas-studio", storeName: "pose_favorites", driver: localforage.INDEXEDDB });
const pageSize = 12;
const seriesNames: Record<string, string> = {
    "全身单人・标准系": "单人全身",
    "上半身单人": "单人半身",
    "全身单人・性感系": "全身单人・性感系",
    "双人缠绵": "双人缠绵",
};
const seriesList = Object.keys(seriesNames);
const matureSeries = new Set(["全身单人・性感系", "双人缠绵"]);

type Props = {
    open: boolean;
    onClose: () => void;
    onInsert: (pose: PoseSelection) => Promise<void>;
    canvas?: boolean;
};

function PoseImage({ id, depth, alt, preview = false }: { id: string; depth: boolean; alt: string; preview?: boolean }) {
    const url = poseImageUrl(id, depth, preview);
    const [failed, setFailed] = useState("");
    if (failed === url) return <span className="text-xs text-muted-foreground">图片缺失</span>;
    return <img src={url} alt={alt} draggable={false} loading={preview ? "lazy" : "eager"}
        className="h-full min-h-0 w-full min-w-0 object-contain" onError={() => setFailed(url)} />;
}

export function PoseLibrary({ open, onClose, onInsert, canvas = false }: Props) {
    const { message } = App.useApp();
    const library = useQuery({ queryKey: ["poses"], queryFn: ({ signal }) => fetchPoses(signal), enabled: open, staleTime: 300_000, retry: false });
    const saved = useQuery({ queryKey: ["pose-favorites"], queryFn: () => favorites.keys(), enabled: open });
    const [search, setSearch] = useState("");
    const [series, setSeries] = useState("");
    const [category, setCategory] = useState("");
    const [includeMature, setIncludeMature] = useState(false);
    const [onlySaved, setOnlySaved] = useState(false);
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState("");
    const [angle, setAngle] = useState("正面");
    const [depth, setDepth] = useState(false);
    const [poseOnly, setPoseOnly] = useState(true);
    const [detail, setDetail] = useState(false);
    const [inserting, setInserting] = useState(false);
    const [saving, setSaving] = useState(false);

    const { visibleSeries, categories, filtered } = useMemo(() => {
        const visibleSeries = seriesList.filter((name) => includeMature || !matureSeries.has(name));
        const groups = (library.data?.items || []).filter((item) => visibleSeries.includes(item.series) && (!series || item.series === series));
        const categories = [...new Set(groups.map((item) => item.category))];
        const terms = search.trim().toLowerCase().split(/\s+/);
        const filtered = groups.filter((item) => {
            if (onlySaved && !saved.data?.includes(item.id)) return false;
            if (category && item.category !== category) return false;
            const label = [item.name, item.number, item.category, item.series, seriesNames[item.series]].join(" ").toLowerCase();
            return terms.every((term) => label.includes(term));
        }).sort((a, b) => seriesList.indexOf(a.series) - seriesList.indexOf(b.series));
        return { visibleSeries, categories, filtered };
    }, [library.data, saved.data, includeMature, series, category, onlySaved, search]);
    const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
    const cards = filtered.slice((current - 1) * pageSize, current * pageSize);
    const active = cards.find((item) => item.id === selected) || cards[0];

    const view = (item: PoseGroup) => item.views.find((v) => v.angle === angle) || item.views[0];
    const selection = (item: PoseGroup): PoseSelection => ({
        id: view(item).id, title: `${item.name} · ${view(item).angle}${depth ? " · 深度图" : ""}`, depth, poseOnly,
    });

    function drag(event: DragEvent, item: PoseGroup) {
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(POSE_DRAG_TYPE, JSON.stringify(selection(item)));
    }

    async function insert(item: PoseGroup) {
        if (inserting) return;
        setInserting(true);
        try {
            await onInsert(selection(item));
            onClose();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "动作插入失败");
        } finally {
            setInserting(false);
        }
    }

    async function toggleFavorite(id: string) {
        if (saving) return;
        setSaving(true);
        try {
            if (saved.data?.includes(id)) await favorites.removeItem(id);
            else await favorites.setItem(id, true);
            await saved.refetch();
        } catch {
            message.error("动作收藏保存失败");
        } finally {
            setSaving(false);
        }
    }

    return (
        <Drawer
            title="动作库" open={open} onClose={onClose} destroyOnHidden
            afterOpenChange={(visible) => { if (!visible) setDetail(false); }}
            size={canvas ? "min(100vw, max(640px, min(62vw, 940px)))" : "min(100vw, 940px)"}
            mask={!canvas}
            styles={{ body: { padding: 0, overflow: "hidden" }, header: { padding: "14px 16px" } }}
            extra={<Segmented options={["白模", "深度图"]} value={depth ? "深度图" : "白模"}
                onChange={(value) => setDepth(value === "深度图")} aria-label="动作图类型" />}
        >
            {library.isPending ? <div className="grid h-full place-items-center"><Spin /></div>
                : library.isError ? <div className="grid h-full place-items-center"><Empty description={library.error.message}>
                    <Button onClick={() => void library.refetch()}>重新读取</Button>
                </Empty></div>
                : <div className="flex h-full min-h-0">
                    <section className={cn("flex min-w-0 flex-1 flex-col gap-3 p-4 [@media(max-height:480px)]:gap-1.5 [@media(max-height:480px)]:p-2", detail && active && "hidden md:flex")}>
                        <div className="flex min-w-0 gap-2">
                            <Input prefix={<Search className="size-4 text-muted-foreground" />} allowClear
                                placeholder="搜索动作、分类或编号" aria-label="搜索动作" value={search}
                                onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
                            <Button type={onlySaved ? "primary" : "default"} icon={<Star className="size-4" />}
                                aria-pressed={onlySaved} onClick={() => { setOnlySaved(!onlySaved); setPage(1); }}>只看收藏</Button>
                        </div>
                        <div className="flex min-w-0 gap-2">
                            <Select className="min-w-0 flex-1" aria-label="动作体系" value={series}
                                options={[{ value: "", label: "全部体系" }, ...visibleSeries.map((value) => ({ value, label: seriesNames[value] }))]}
                                onChange={(value) => { setSeries(value); setCategory(""); setPage(1); }} />
                            <Select className="min-w-0 flex-1" aria-label="动作分类" value={category}
                                options={[{ value: "", label: "全部分类" }, ...categories.map((value) => ({ value, label: value }))]}
                                onChange={(value) => { setCategory(value); setPage(1); }} />
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span>{filtered.length} / {library.data.items.length} 组动作</span>
                            <Checkbox checked={includeMature} onChange={(event) => {
                                setIncludeMature(event.target.checked);
                                setSeries(""); setCategory(""); setPage(1);
                            }}>包含 18+ 分组</Checkbox>
                        </div>
                        <div key={[current, search, category, series, onlySaved, includeMature].join("|")}
                            className="@container thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">
                            {cards.length ? <div className="grid grid-cols-3 gap-2 pb-1 @min-[510px]:grid-cols-4">
                                {cards.map((item) => {
                                    const favorite = saved.data?.includes(item.id);
                                    return <div key={item.id} className="group relative min-w-0">
                                        <button type="button" draggable={canvas} onDragStart={(event) => drag(event, item)}
                                            aria-pressed={active.id === item.id} title={item.name}
                                            onClick={() => { setSelected(item.id); setDetail(true); }}
                                            className={cn("block w-full rounded-xl border-2 p-1 text-left transition-colors focus-visible:outline-primary", canvas && "cursor-grab",
                                                active.id === item.id ? "border-primary bg-accent" : "border-transparent hover:bg-secondary")}>
                                            <span className="flex aspect-[3/4] items-center justify-center overflow-hidden rounded-lg bg-secondary">
                                                <PoseImage preview id={view(item).id} depth={depth} alt="" />
                                            </span>
                                            <span className="block truncate px-1 pt-1.5 text-xs">{item.name}</span>
                                        </button>
                                        <button type="button" aria-pressed={favorite} aria-label={(favorite ? "取消收藏" : "收藏") + item.name}
                                            disabled={saving || saved.isPending} onClick={() => void toggleFavorite(item.id)}
                                            className={cn("absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-card/90 shadow-sm transition-opacity",
                                                favorite ? "text-primary" : "pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}>
                                            <Star className="size-4" fill={favorite ? "currentColor" : "none"} />
                                        </button>
                                    </div>;
                                })}
                            </div> : <Empty className="mt-14" description={onlySaved ? "没有匹配的收藏" : "没有匹配的动作"} />}
                        </div>
                        <Pagination size="small" align="center" hideOnSinglePage showSizeChanger={false} showLessItems
                            current={current} total={filtered.length} pageSize={pageSize} onChange={setPage} />
                    </section>
                    {active && <section className={cn("thin-scrollbar min-h-0 w-full flex-col gap-3 overflow-y-auto border-l border-border bg-background/50 p-4 md:w-[38%] [@media(max-height:480px)]:gap-1.5 [@media(max-height:480px)]:p-2",
                        detail ? "flex" : "hidden md:flex")}>
                        <button type="button" onClick={() => setDetail(false)} className="flex items-center gap-1 text-sm text-primary md:hidden">
                            <ArrowLeft className="size-4" />返回动作列表
                        </button>
                        <div>
                            <h3 className="font-semibold leading-snug">{active.name}</h3>
                            <div className="mt-1 text-xs text-muted-foreground">{seriesNames[active.series]} · {active.category} · {active.number}</div>
                        </div>
                        <div className={cn("flex min-h-28 flex-1 items-center justify-center overflow-hidden rounded-xl bg-secondary", canvas && "cursor-grab")}
                            draggable={canvas} onDragStart={(event) => drag(event, active)}>
                            <PoseImage id={view(active).id} depth={depth} alt={selection(active).title} />
                        </div>
                        <div className="grid grid-cols-5 gap-1" role="group" aria-label="动作角度">
                            {active.views.map((item) => <button type="button" key={item.id} aria-pressed={item.id === view(active).id}
                                className={cn("min-w-0 rounded-lg border-2 p-0.5 text-xs transition-colors",
                                    item.id === view(active).id ? "border-primary text-primary" : "border-transparent hover:bg-accent")}
                                onClick={() => setAngle(item.angle)}>
                                <span className="mx-auto mb-1 flex aspect-[3/4] max-h-20 items-center justify-center overflow-hidden rounded-md [@media(max-height:480px)]:hidden">
                                    <PoseImage id={item.id} depth={depth} alt="" preview />
                                </span>
                                {item.angle}
                            </button>)}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                            <Tooltip title="生图时按参考图编号注明只参考姿势与构图，不复制人偶材质或深度图颜色。">
                                <Checkbox checked={poseOnly} onChange={(event) => setPoseOnly(event.target.checked)}>仅参考动作</Checkbox>
                            </Tooltip>
                            {canvas && <span className="hidden text-xs text-muted-foreground lg:inline">可拖入画布</span>}
                        </div>
                        <Button type="primary" block icon={canvas ? <PersonStanding className="size-4" /> : <ImagePlus className="size-4" />}
                            loading={inserting} onClick={() => void insert(active)}>
                            {canvas ? "插入画布" : "添加为参考图"}
                        </Button>
                    </section>}
                </div>}
        </Drawer>
    );
}
