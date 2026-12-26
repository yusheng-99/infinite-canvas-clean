import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { ArrowUpRight, BookOpen, FolderOpen, History, PanelRightClose, Settings2, SlidersHorizontal, Sparkles, Undo2 } from "lucide-react";
import { App, Button, Drawer, Grid, Input } from "antd";

import { AssetPickerModal, type InsertAssetPayload } from "./canvas/components/asset-picker-modal";
import { studioExamples } from "./studio-examples";
import { StudioMark } from "@/components/studio-art";
import { PromptSelectDialog } from "@/components/prompts/prompt-select-dialog";
import { ImageSettingsPanel, imageSettingsLabel } from "@/components/image-settings-panel";
import { VideoSettingsPanel, videoSizeLabel } from "@/components/video-settings-panel";
import { GenerationPresets } from "@/components/generation-presets";
import { ModelPicker } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { formatDuration } from "@/lib/image-utils";
import { useBuiltinStore } from "@/stores/use-builtin-store";
import { resolveModelChannel, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { usePromptDraft } from "@/stores/use-studio-draft";
import { useThemeStore } from "@/stores/use-theme-store";

type GenerationKind = "image" | "video";

type WorkspaceProps = {
    kind: GenerationKind;
    onPasteImages: (files: FileList) => Promise<void>;
    onInsert: (payload: InsertAssetPayload) => Promise<void>;
    onGenerate: () => void;
    elapsedMs: number;
    running: boolean;
    references: ReactNode;
    preview?: { id: string; prompt: string; status: string };
    onApply?: () => void;
    history: (close: (showResult?: boolean) => void) => ReactNode;
    children: ReactNode;
};

export function GenerationWorkspace({ kind, onPasteImages, onInsert, onGenerate, elapsedMs, running, references, history, preview, onApply, children }: WorkspaceProps) {
    const { message } = App.useApp();
    const { prompt, setPrompt, replacePrompt, undoPrompt } = usePromptDraft(kind);
    const location = useLocation();
    const navigation = useNavigationType();
    const controls = useRef<HTMLDivElement>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [promptDialogOpen, setPromptDialogOpen] = useState(false);
    const [historyPinned, setHistoryPinned] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const { xl, lg } = Grid.useBreakpoint();
    const results = useRef<HTMLElement>(null);
    const openedRecord = useRef("");
    const historyPanel = history((showResult) => {
        setDrawerOpen(false);
        if (showResult) {
            results.current?.scrollTo({ top: 0 });
            if (!lg) requestAnimationFrame(() => results.current?.scrollIntoView({ block: "start" }));
        }
    });
    const image = kind === "image";
    const pinned = xl && historyPinned;
    const config = useEffectiveConfig();
    const model = image ? config.imageModel || config.model : config.videoModel;
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const openConfig = useConfigStore((state) => state.openConfigDialog);
    const configured = useConfigStore((state) => state.isAiConfigReady(config, model));
    const reachable = useBuiltinStore((state) => state.reachable);
    const webPending = useBuiltinStore((state) => state.webPending);
    const browserMode = useBuiltinStore((state) => state.web?.browser?.enabled);
    const builtin = resolveModelChannel(config, model)?.builtinSource;
    const ready = configured && (!builtin || (reachable && !webPending));
    const connectLabel = browserMode ? "连接内置浏览器" : "连接 Firefly 网页";
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    useEffect(() => {
        // 仅接收主动带来的新提示词；后退/前进不应把旧路由内容盖回正在编辑的草稿。
        const incoming = location.state?.prompt;
        if (navigation !== "POP" && typeof incoming === "string" && incoming.trim()) replacePrompt(incoming);
    }, [location.key, location.state, navigation, replacePrompt]);

    useEffect(() => {
        if (!preview?.id || location.state?.recordId !== preview.id || openedRecord.current === location.key) return;
        const frame = requestAnimationFrame(() => {
            openedRecord.current = location.key;
            results.current?.scrollTo({ top: 0 });
            if (!lg) results.current?.scrollIntoView({ block: "start" });
        });
        return () => cancelAnimationFrame(frame);
    }, [preview?.id, location.key, location.state, lg]);

    const applyPrompt = (text: string) => {
        replacePrompt(text);
        controls.current?.scrollIntoView({ block: "start" });
        controls.current?.scrollTo({ top: 0 });
        controls.current?.querySelector<HTMLTextAreaElement>("#generation-prompt")?.focus({ preventScroll: true });
    };

    const settings = image
        ? <ImageSettingsPanel config={{ ...config, model }} onConfigChange={updateConfig} theme={theme} showTitle={false} className="space-y-4" maxCount={10} />
        : <VideoSettingsPanel config={{ ...config, model }} onConfigChange={updateConfig} theme={theme} showTitle={false} className="space-y-4" />;

    return (
        <div className="workspace-shell">
            <main className="workspace-grid thin-scrollbar" data-history={pinned}>
                <section className="workspace-panel max-lg:overflow-visible">
                    <div ref={controls} className="thin-scrollbar space-y-5 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto xl:p-5">
                        <div>
                            <div className="mb-3 flex items-center justify-between gap-2">
                                <h2 className="mr-auto text-[15px] font-semibold">创作参数</h2>
                                <GenerationPresets kind={kind} config={{ ...config, model }} />
                                <Button
                                    type="text"
                                    size="small"
                                    icon={pinned ? <PanelRightClose className="size-4" /> : <History className="size-4" />}
                                    onClick={() => xl ? setHistoryPinned(!historyPinned) : setDrawerOpen(true)}
                                >
                                    {pinned ? "收起记录" : "生成记录"}
                                </Button>
                            </div>
                            <ModelPicker config={config} value={model} capability={kind} onChange={(value) => updateConfig(image ? "imageModel" : "videoModel", value)} fullWidth placeholder={image ? "选择生图模型" : "选择视频模型"} onMissingConfig={() => openConfig(false)} />
                        </div>
                        <div>
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
                                <label className="text-sm font-semibold" htmlFor="generation-prompt">提示词</label>
                                <div className="flex items-center gap-1">
                                    <Button type="text" size="small" icon={<BookOpen className="size-3.5" />} onClick={() => setPromptDialogOpen(true)}>提示词广场</Button>
                                    <Button type="text" size="small" icon={<FolderOpen className="size-3.5" />} onClick={() => setAssetPickerOpen(true)}>我的素材</Button>
                                </div>
                            </div>
                            <Input.TextArea
                                id="generation-prompt"
                                rows={5}
                                value={prompt}
                                onChange={(event) => setPrompt(event.target.value)}
                                onPaste={(event) => {
                                    const { files } = event.clipboardData;
                                    if (!files.length || event.clipboardData.getData("text/plain") || !Array.from(files).every((file) => file.type.startsWith("image/"))) return;
                                    event.preventDefault();
                                    void onPasteImages(files).catch(() => message.error("粘贴参考图失败，请重新上传"));
                                }}
                                placeholder={image ? "描述画面主体、构图、风格和光线" : "描述镜头运动、主体动作和场景氛围"}
                            />
                            {(prompt || undoPrompt) && (
                                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                                    {undoPrompt && (
                                        <button type="button" onClick={undoPrompt} className="inline-flex h-7 items-center gap-1 text-primary">
                                            <Undo2 className="size-3.5" />恢复原词
                                        </button>
                                    )}
                                    {prompt && <button type="button" onClick={() => applyPrompt("")} className="h-7 hover:text-foreground">清空</button>}
                                    {prompt.trim() && (
                                        <Link
                                            to={image ? "/video" : "/image"}
                                            state={{ prompt }}
                                            title="只带入提示词，不更改目标工作台的参考素材，也不会自动生成"
                                            className="ml-auto inline-flex h-7 items-center gap-0.5 rounded-full bg-accent px-2.5 font-medium text-accent-foreground"
                                        >
                                            {image ? "带去做视频" : "带去生图"}<ArrowUpRight className="size-3.5" />
                                        </Link>
                                    )}
                                </div>
                            )}
                        </div>
                        {references}
                        {lg ? (
                            <div className="border-t border-border pt-4">{settings}</div>
                        ) : (
                            <Button block icon={<SlidersHorizontal className="size-4" />} onClick={() => setSettingsOpen(true)}>
                                {image ? `图片参数 · ${imageSettingsLabel({ ...config, model })}` : `视频参数 · ${videoSizeLabel(config.size)} · ${config.videoSeconds} 秒`}
                            </Button>
                        )}
                    </div>
                    <div className="sticky bottom-0 z-10 shrink-0 rounded-b-2xl border-t border-border bg-card p-4 lg:static">
                        <Button type="primary" size="large" block icon={ready ? <Sparkles className="size-4" /> : <Settings2 className="size-4" />}
                            loading={running} disabled={running || (ready && !prompt.trim())} onClick={ready ? onGenerate : () => openConfig(true)}>
                            {running ? `生成中 · ${formatDuration(elapsedMs)}` : !ready ? (builtin && webPending ? connectLabel : "配置生成渠道") : image ? "生成图片" : "生成视频"}
                        </Button>
                    </div>
                </section>

                <section ref={results} className="workspace-panel thin-scrollbar overflow-y-auto">
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-4">
                        <h2 className="text-[15px] font-semibold">生成结果</h2>
                        {running && preview?.status === "生成中" && <span className="font-mono text-xs text-primary tabular-nums">{formatDuration(elapsedMs)}</span>}
                        {onApply && (
                            <Button size="small" onClick={() => {
                                onApply();
                                controls.current?.scrollTo({ top: 0 });
                                if (!lg) controls.current?.scrollIntoView({ block: "start" });
                            }}>套用参数</Button>
                        )}
                    </div>
                    {preview?.prompt && <p className="mx-5 mb-3 line-clamp-2 shrink-0 text-xs leading-5 break-words text-muted-foreground" title={preview.prompt}>{preview.prompt}</p>}
                    {children ? <div className="px-4 pb-4">{children}</div> : (
                        <div className="dot-surface flex min-h-72 flex-1 flex-col items-center justify-center gap-5 bg-background/65 p-5 text-center">
                            <div className="relative mt-10 flex w-[85%] max-w-[350px] items-center justify-center -space-x-[9%] py-4">
                                <StudioMark className="pointer-events-none absolute bottom-[90%] left-[38%] w-[28%] -rotate-6" />
                                {(image ? studioExamples.slice(0, 3) : studioExamples.slice(3)).map((example) => (
                                    <button
                                        type="button"
                                        key={example.image}
                                        title={`使用提示词：${example.title}`}
                                        onClick={() => applyPrompt(example.prompt)}
                                        className="relative aspect-[4/5] w-[37%] shrink-0 overflow-hidden rounded-xl border-[5px] border-[#fff9ea] shadow-lg transition-transform first-of-type:-rotate-12 last:rotate-12 nth-of-type-[2]:z-10 nth-of-type-[2]:-translate-y-3 hover:z-20 motion-safe:hover:-translate-y-5 motion-safe:hover:rotate-0 focus-visible:z-20"
                                    >
                                        <img alt={example.title} src={example.image} className="size-full object-cover" />
                                    </button>
                                ))}
                            </div>
                            <p className="text-sm text-muted-foreground">点一张示例图，试试它的提示词</p>
                        </div>
                    )}
                </section>
                {pinned && <aside className="workspace-panel p-4">{historyPanel}</aside>}
            </main>
            <Drawer placement="bottom" size="82vh" open={drawerOpen && !xl} onClose={() => setDrawerOpen(false)} destroyOnHidden>
                <div className="flex h-full flex-col">{historyPanel}</div>
            </Drawer>
            <Drawer title={image ? "图片参数" : "视频参数"} placement="bottom" size="82vh" open={settingsOpen && !lg} onClose={() => setSettingsOpen(false)} destroyOnHidden>
                {settings}
            </Drawer>
            <AssetPickerModal open={assetPickerOpen} onInsert={async (payload) => { await onInsert(payload); setAssetPickerOpen(false); }} onClose={() => setAssetPickerOpen(false)} />
            <PromptSelectDialog open={promptDialogOpen} onOpenChange={setPromptDialogOpen} onSelect={applyPrompt} />
        </div>
    );
}
