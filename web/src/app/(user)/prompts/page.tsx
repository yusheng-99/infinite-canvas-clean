"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Database, RefreshCw, Search, Sparkles, Star, UploadCloud, UserRound } from "lucide-react";
import { App, Button, Drawer, Empty, Input, Pagination, Select, Space, Spin, Tag } from "antd";
import { useNavigate } from "react-router-dom";

import { PageSketch } from "@/components/studio-art";
import { PromptCard } from "@/components/prompts/prompt-card";
import { PromptDetailDialog } from "@/components/prompts/prompt-detail-dialog";
import { usePromptLibrary } from "@/components/prompts/use-prompt-library";
import { useCopyText } from "@/hooks/use-copy-text";
import { cn } from "@/lib/utils";
import { isNewPrompt, PROMPT_SOURCES, type LibraryPrompt } from "@/services/api/prompts";
import { useAssetStore } from "@/stores/use-asset-store";
import { promptFavoriteKey, usePromptStore } from "@/stores/use-prompt-store";

const pageSize = 36;
const contributorPageSize = 18;

export default function PromptsPage() {
    const { message, modal } = App.useApp();
    const navigate = useNavigate();
    const copyText = useCopyText();
    const addAsset = useAssetStore((state) => state.addAsset);
    const favorites = usePromptStore((state) => state.favorites);
    const setSourceUrl = usePromptStore((state) => state.setSourceUrl);
    const toggleFavorite = usePromptStore((state) => state.toggleFavorite);
    const { sourceUrl, query, data, prompts, refresh } = usePromptLibrary();
    const [sourceDraft, setSourceDraft] = useState(sourceUrl);
    const [customSourceOpen, setCustomSourceOpen] = useState(!PROMPT_SOURCES.some((item) => item.value === sourceUrl));
    const [scope, setScope] = useState("all");
    const [keyword, setKeyword] = useState("");
    const [tags, setTags] = useState<string[]>([]);
    const [page, setPage] = useState(1);
    const scrollRef = useRef<HTMLDivElement>(null);
    const authorStart = useRef<HTMLDivElement>(null);
    const [selectedPrompt, setSelectedPrompt] = useState<LibraryPrompt | null>(null);
    const [contributor, setContributor] = useState("");
    const [contributorSection, setContributorSection] = useState("all");
    const [contributorTags, setContributorTags] = useState<string[]>([]);
    const [contributorPage, setContributorPage] = useState(1);
    const [revealed, setRevealed] = useState<Set<string>>(new Set());
    useEffect(() => { setSourceDraft(sourceUrl); setCustomSourceOpen(!PROMPT_SOURCES.some((item) => item.value === sourceUrl)); setScope("all"); setTags([]); setKeyword(""); setPage(1); }, [sourceUrl]);
    useEffect(() => { if (query.isError) message.error(query.error instanceof Error ? query.error.message : "提示词数据读取失败"); }, [message, query.error, query.isError]);
    useEffect(() => { setPage(1); }, [scope, keyword, tags]);
    useEffect(() => { setContributorPage(1); }, [contributor, contributorSection, contributorTags]);

    const scopedPrompts = useMemo(() => filterPrompts(prompts, scope, keyword, tags, favorites, sourceUrl), [favorites, keyword, prompts, scope, sourceUrl, tags]);
    const availableTags = useMemo(() => {
        const available = collectTags(filterPrompts(prompts, scope, "", [], favorites, sourceUrl));
        return Array.from(new Set([...available, ...tags]));
    }, [favorites, prompts, scope, sourceUrl, tags]);
    useEffect(() => {
        setPage((current) => Math.min(current, Math.max(1, Math.ceil(scopedPrompts.length / pageSize))));
    }, [scopedPrompts.length]);
    const pagedPrompts = scopedPrompts.slice((page - 1) * pageSize, page * pageSize);
    const sourceLabel = PROMPT_SOURCES.find((item) => item.value === sourceUrl)?.label || "自定义数据源";
    const authorPrompts = useMemo(() => prompts.filter((item) => (item.contributor || "匿名贡献者") === contributor), [contributor, prompts]);
    const authorSections = useMemo(() => Array.from(new Map(authorPrompts.map((item) => [item.sectionId, item.sectionTitle])).entries()), [authorPrompts]);
    const authorAvailableTags = useMemo(() => collectTags(authorPrompts.filter((item) => contributorSection === "all" || item.sectionId === contributorSection)), [authorPrompts, contributorSection]);
    const filteredAuthorPrompts = authorPrompts.filter((item) => (contributorSection === "all" || item.sectionId === contributorSection) && (!contributorTags.length || contributorTags.every((tag) => item.tags?.includes(tag))));
    const pagedAuthorPrompts = filteredAuthorPrompts.slice((contributorPage - 1) * contributorPageSize, contributorPage * contributorPageSize);

    const isFavorite = (prompt: LibraryPrompt | null) => Boolean(prompt && favorites.includes(promptFavoriteKey(sourceUrl, prompt.id)));
    const favorite = (prompt: LibraryPrompt) => toggleFavorite(promptFavoriteKey(sourceUrl, prompt.id));
    const reveal = (prompt: LibraryPrompt) => setRevealed((current) => new Set(current).add(prompt.id));
    const openContributor = (name: string) => { setSelectedPrompt(null); setContributor(name || "匿名贡献者"); setContributorSection("all"); setContributorTags([]); };
    const saveAsset = (prompt: LibraryPrompt, content = prompt.content) => {
        addAsset({ kind: "text", title: prompt.title, coverUrl: prompt.images?.[0] || "", tags: prompt.tags || [], source: prompt.sectionTitle, note: prompt.notes, data: { content }, metadata: { source: "prompt-library", promptId: prompt.id, contributor: prompt.contributor } });
        message.success("已加入我的素材");
    };
    const usePrompt = (value: string) => navigate("/image", { state: { prompt: value } });
    const contribute = () => modal.confirm({ title: "投稿提示词", content: "前往原提示词广场的投稿页面分享你的提示词？", okText: "前往投稿", cancelText: "取消", onOk: () => window.open("https://bmzxdlj.cn", "_blank", "noopener,noreferrer") });

    return (
        <div ref={scrollRef} className="app-page thin-scrollbar">
            <main className="app-page-container space-y-5">
                <header className="library-toolbar">
                    <div className="w-full sm:max-w-sm">
                        <Input
                            prefix={<Search className="size-4 text-muted-foreground" />}
                            value={keyword}
                            placeholder="搜索标题、内容、标签或投稿者"
                            allowClear
                            onChange={(event) => setKeyword(event.target.value)}
                        />
                    </div>
                    <div className="flex max-w-full flex-wrap items-center gap-2">
                        <Select
                            aria-label="提示词数据源"
                            prefix={<Database className="size-4 text-muted-foreground" />}
                            className="min-w-44 flex-1 sm:w-60"
                            value={customSourceOpen ? "custom" : sourceUrl}
                            options={[...PROMPT_SOURCES, { label: "自定义 URL", value: "custom" }]}
                            onChange={(value) => {
                                setCustomSourceOpen(value === "custom");
                                if (value !== "custom") setSourceUrl(value);
                            }}
                        />
                        <Button aria-label="刷新提示词" title="刷新提示词" icon={<RefreshCw className="size-4" />} loading={query.isFetching} onClick={() => void refresh()} />
                        <Button type="primary" icon={<UploadCloud className="size-4" />} onClick={contribute}>投稿</Button>
                    </div>
                </header>
                {customSourceOpen && (
                    <Space.Compact className="w-full">
                        <Input value={sourceDraft} placeholder="输入允许跨域访问的 JSON 地址" onChange={(event) => setSourceDraft(event.target.value)} onPressEnter={() => setSourceUrl(sourceDraft)} />
                        <Button onClick={() => setSourceUrl(sourceDraft)}>应用</Button>
                    </Space.Compact>
                )}

                <section className="space-y-3">
                    <div className="flex flex-wrap items-center gap-1 border-b border-border pb-3">
                        {[
                            { id: "all", label: "全部", icon: BookOpen },
                            { id: "new", label: "最新", icon: Sparkles },
                            { id: "favorites", label: "我的收藏", icon: Star },
                            ...(data?.sections || []).map((item) => ({ id: item.id, label: item.title, icon: null })),
                        ].map(({ id, label, icon: Icon }) => (
                            <button
                                key={id}
                                type="button"
                                aria-pressed={scope === id}
                                className={cn("flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] transition-colors", scope === id ? "bg-accent font-semibold text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground")}
                                onClick={() => setScope(id)}
                            >
                                {Icon && <Icon className="size-4" />}{label}
                            </button>
                        ))}
                    </div>
                    {availableTags.length > 0 && (
                        <div className="thin-scrollbar flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                            <Tag.CheckableTag checked={!tags.length} className={cn("filter-tag", !tags.length && "is-active")} onChange={() => setTags([])}>全部标签</Tag.CheckableTag>
                            {availableTags.map((tag) => (
                                <Tag.CheckableTag
                                    key={tag}
                                    checked={tags.includes(tag)}
                                    className={cn("filter-tag", tags.includes(tag) && "is-active")}
                                    onChange={() => setTags((current) => current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag])}
                                >
                                    {tag}
                                </Tag.CheckableTag>
                            ))}
                        </div>
                    )}
                </section>

                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
                    <p>{scope === "favorites" ? "我的收藏" : scope === "new" ? "最近 48 小时" : "提示词"} · {scopedPrompts.length} 条</p>
                    <p>{sourceLabel} · {data?.sections.length || 0} 个分类 · {favorites.filter((key) => key.startsWith(`${sourceUrl}::`)).length} 条收藏{data?.lastUpdated && ` · 更新于 ${data.lastUpdated}`}</p>
                </div>
                {query.isLoading ? (
                    <div className="studio-well"><Spin /></div>
                ) : pagedPrompts.length ? (
                    <div className="library-grid content-fade-in">
                        {pagedPrompts.map((prompt) => (
                            <PromptCard
                                key={prompt.id}
                                prompt={prompt}
                                favorite={isFavorite(prompt)}
                                revealed={revealed.has(prompt.id)}
                                onOpen={() => setSelectedPrompt(prompt)}
                                onFavorite={() => favorite(prompt)}
                                onReveal={() => reveal(prompt)}
                                onContributor={() => openContributor(prompt.contributor || "匿名贡献者")}
                            />
                        ))}
                    </div>
                ) : (
                    <Empty image={<PageSketch icon={BookOpen} className="mx-auto h-full" />} description={query.isError ? "无法加载当前数据源" : "没有找到匹配的提示词"} className="py-16">
                        {query.isError
                            ? <Button onClick={() => void refresh()}>重新加载</Button>
                            : <Button onClick={() => { setKeyword(""); setScope("all"); setTags([]); }}>清除筛选</Button>}
                    </Empty>
                )}
                {scopedPrompts.length > pageSize && (
                    <div className="flex justify-center py-4">
                        <Pagination responsive current={page} pageSize={pageSize} total={scopedPrompts.length} showSizeChanger={false} onChange={(next) => { setPage(next); scrollRef.current?.scrollTo({ top: 0 }); }} />
                    </div>
                )}
            </main>

            <Drawer open={Boolean(contributor)} onClose={() => setContributor("")} title={<div className="flex items-center gap-3"><span className="grid size-9 place-items-center rounded-full bg-primary text-primary-foreground"><UserRound className="size-4" /></span><div><div className="font-semibold">{contributor}</div><div className="text-xs font-normal text-muted-foreground">{authorPrompts.length} 条投稿</div></div></div>} size={760}>
                <div ref={authorStart} className="mb-4 flex flex-wrap gap-2"><Select value={contributorSection} className="min-w-40" options={[{ label: "全部分类", value: "all" }, ...authorSections.map(([value, label]) => ({ value, label }))]} onChange={setContributorSection} /><Select mode="multiple" allowClear maxTagCount="responsive" value={contributorTags} className="min-w-40 flex-1" placeholder="筛选标签" options={authorAvailableTags.map((tag) => ({ label: tag, value: tag }))} onChange={setContributorTags} /></div>
                <div className="grid gap-4 sm:grid-cols-2">{pagedAuthorPrompts.map((prompt) => <PromptCard key={prompt.id} prompt={prompt} favorite={isFavorite(prompt)} revealed={revealed.has(prompt.id)} onOpen={() => setSelectedPrompt(prompt)} onFavorite={() => favorite(prompt)} onReveal={() => reveal(prompt)} onContributor={() => undefined} />)}</div>
                {filteredAuthorPrompts.length > contributorPageSize ? <div className="mt-6 flex justify-center"><Pagination responsive current={contributorPage} pageSize={contributorPageSize} total={filteredAuthorPrompts.length} showSizeChanger={false} onChange={(next) => { setContributorPage(next); authorStart.current?.scrollIntoView({ block: "start" }); }} /></div> : null}
            </Drawer>

            <PromptDetailDialog prompt={selectedPrompt} favorite={isFavorite(selectedPrompt)} revealed={Boolean(selectedPrompt && revealed.has(selectedPrompt.id))} onClose={() => setSelectedPrompt(null)} onFavorite={() => selectedPrompt && favorite(selectedPrompt)} onReveal={() => selectedPrompt && reveal(selectedPrompt)} onCopy={(value) => copyText(value, "提示词已复制")} onUse={usePrompt} onSave={saveAsset} onContributor={openContributor} />
        </div>
    );
}

function filterPrompts(prompts: LibraryPrompt[], scope: string, keyword: string, tags: string[], favorites: string[], sourceUrl: string) {
    const search = keyword.trim().toLowerCase();
    return prompts.filter((prompt) => {
        if (scope === "new" && !isNewPrompt(prompt)) return false;
        if (scope === "favorites" && !favorites.includes(promptFavoriteKey(sourceUrl, prompt.id))) return false;
        if (scope !== "all" && scope !== "new" && scope !== "favorites" && prompt.sectionId !== scope) return false;
        if (tags.length && !tags.every((tag) => prompt.tags?.includes(tag))) return false;
        return !search || [prompt.title, prompt.content, prompt.contributor, ...(prompt.tags || [])].filter(Boolean).join(" ").toLowerCase().includes(search);
    }).sort((a, b) => Number(isNewPrompt(b)) - Number(isNewPrompt(a)));
}

function collectTags(prompts: LibraryPrompt[]) {
    return Array.from(new Set(prompts.flatMap((prompt) => prompt.tags || []))).sort((a, b) => a.localeCompare(b, "zh-CN"));
}
