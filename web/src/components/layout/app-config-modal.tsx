"use client";

import { App, Button, Form, Grid, Input, Modal, Progress, Segmented, Select, Switch, Tabs } from "antd";
import { CircleAlert, Cloud, Cpu, FileCode2, HardDrive, Network, Play, Plus, RefreshCw, Server, Settings, SlidersHorizontal, Trash2, Upload, Wifi } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useBuiltinStore } from "@/stores/use-builtin-store";
import { ModelPicker } from "@/components/model-picker";
import { ConfigLocalStorage } from "@/components/layout/config-local-storage";
import { BuiltinBackendPanel } from "@/components/layout/builtin-backend-panel";
import { fetchChannelModels } from "@/services/api/image";
import { MODEL_SCRIPT_TEMPLATES } from "@/services/api/model-script";
import { syncAppDataToWebdav, type AppSyncDomainKey, type AppSyncProgressEvent } from "@/services/app-sync";
import { testWebdavConnection, WEBDAV_MANIFEST_FILE_NAME } from "@/services/webdav-sync";
import { audioFormatOptions, audioVoiceOptions, normalizeAudioSpeedValue } from "@/lib/audio-generation";
import { playImageSuccessSound } from "@/lib/image-success-sound";
import { OPENAI_CHANNEL, createModelChannel, defaultBaseUrlForApiFormat, filterModelsByCapability, modelOptionLabel, modelOptionName, modelOptionsFromChannels, normalizeModelOptionValue, resolveModelChannel, resolveModelScript, useConfigStore, type AiConfig, type ApiCallFormat, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";

type ModelGroup = {
    capability: ModelCapability;
    modelKey: "imageModel" | "videoModel" | "textModel" | "audioModel";
    modelsKey: "imageModels" | "videoModels" | "textModels" | "audioModels";
    defaultLabel: string;
    optionsLabel: string;
};

type WebdavDomainProgress = {
    label: string;
    stage: string;
    current?: number;
    total?: number;
    status?: "active" | "success" | "exception";
};

const modelGroups: ModelGroup[] = [
    { capability: "image", modelKey: "imageModel", modelsKey: "imageModels", defaultLabel: "默认生图模型", optionsLabel: "生图模型可选项" },
    { capability: "video", modelKey: "videoModel", modelsKey: "videoModels", defaultLabel: "默认视频模型", optionsLabel: "视频模型可选项" },
    { capability: "text", modelKey: "textModel", modelsKey: "textModels", defaultLabel: "默认文本模型", optionsLabel: "文本模型可选项" },
    { capability: "audio", modelKey: "audioModel", modelsKey: "audioModels", defaultLabel: "默认音频模型", optionsLabel: "音频模型可选项" },
];

const apiFormatOptions: Array<{ label: string; value: ApiCallFormat }> = [
    { label: "OpenAI", value: "openai" },
    { label: "Gemini", value: "gemini" },
];

const webdavDomainKeys: AppSyncDomainKey[] = ["canvas", "assets", "image-workbench", "video-workbench"];
const webdavDomainLabels: Record<AppSyncDomainKey, string> = {
    canvas: "画布",
    assets: "我的素材",
    "image-workbench": "生图工作台",
    "video-workbench": "视频创作台",
};

function createWebdavDomainProgress(): Record<AppSyncDomainKey, WebdavDomainProgress> {
    return webdavDomainKeys.reduce(
        (progress, key) => ({
            ...progress,
            [key]: { label: webdavDomainLabels[key], stage: "等待同步" },
        }),
        {} as Record<AppSyncDomainKey, WebdavDomainProgress>,
    );
}

export function AppConfigModal() {
    const { message } = App.useApp();
    const successSoundInputRef = useRef<HTMLInputElement>(null);
    const { md } = Grid.useBreakpoint();
    const [activeTab, setActiveTab] = useState("channels");
    const [loadingChannelId, setLoadingChannelId] = useState("");
    const [testingWebdav, setTestingWebdav] = useState(false);
    const [syncingWebdav, setSyncingWebdav] = useState(false);
    const [webdavSyncStatus, setWebdavSyncStatus] = useState("");
    const [webdavDomainProgress, setWebdavDomainProgress] = useState(createWebdavDomainProgress);
    const [scriptEditor, setScriptEditor] = useState<{ capability: "image" | "video"; model: string } | null>(null);
    const [scriptDraft, setScriptDraft] = useState("");
    const config = useConfigStore((state) => state.config);
    const webdav = useConfigStore((state) => state.webdav);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const updateConfigPatch = useConfigStore((state) => state.updateConfigPatch);
    const updateWebdavConfig = useConfigStore((state) => state.updateWebdavConfig);
    const isConfigOpen = useConfigStore((state) => state.isConfigOpen);
    const shouldPromptContinue = useConfigStore((state) => state.shouldPromptContinue);
    useEffect(() => {
        if (isConfigOpen && shouldPromptContinue) {
            const waiting = useBuiltinStore.getState().webPending;
            setActiveTab(waiting && resolveModelChannel(config, config.imageModel)?.builtinSource ? "builtin" : "channels");
        }
    }, [isConfigOpen, shouldPromptContinue]);
    const setConfigDialogOpen = useConfigStore((state) => state.setConfigDialogOpen);
    const clearPromptContinue = useConfigStore((state) => state.clearPromptContinue);
    const modelOptions = config.models.map((model) => ({ label: modelOptionLabel(config, model), value: model }));
    const externalOptions = modelOptions.filter(({ value }) => !resolveModelChannel(config, value)?.builtinSource);
    const webdavReady = Boolean(webdav.url.trim());
    const successSoundOptions = [
        { label: "内置提示音", value: "" },
        ...config.imageSuccessSounds.map((item) => ({ label: item.name, value: item.url })),
        ...(config.imageSuccessSoundUrl && !config.imageSuccessSounds.some((item) => item.url === config.imageSuccessSoundUrl) ? [{ label: "当前自定义音效", value: config.imageSuccessSoundUrl }] : []),
    ];

    const saveConfig = (nextConfig: AiConfig) => {
        updateConfigPatch(nextConfig);
    };

    const finishConfig = () => {
        const ready = config.channels.some((channel) => channel.models.length && (channel.builtinSource || channel.baseUrl.trim() && channel.apiKey.trim()));
        setConfigDialogOpen(false);
        if (!ready) return;
        message.success(shouldPromptContinue ? "配置已保存，请继续刚才的请求" : "配置已保存");
        clearPromptContinue();
    };

    const updateChannels = (channels: ModelChannel[]) => {
        const nextConfig = withChannels(config, channels);
        saveConfig(nextConfig);
    };

    const updateChannel = (id: string, patch: Partial<ModelChannel>) => {
        updateChannels(config.channels.map((channel) => (channel.id === id ? { ...channel, ...patch, models: patch.models ? uniqueModels(patch.models) : channel.models } : channel)));
    };

    const updateChannelApiFormat = (channel: ModelChannel, apiFormat: ApiCallFormat) => {
        const baseUrl = !channel.baseUrl.trim() || channel.baseUrl.trim() === defaultBaseUrlForApiFormat(channel.apiFormat) ? defaultBaseUrlForApiFormat(apiFormat) : channel.baseUrl;
        updateChannel(channel.id, { apiFormat, baseUrl });
    };

    const openScriptEditor = (capability: ModelCapability, model: string) => {
        if (capability !== "image" && capability !== "video") return;
        if (!model) return message.warning(`请先选择${capability === "image" ? "生图" : "视频"}模型`);
        setScriptDraft(resolveModelScript(config, model));
        setScriptEditor({ capability, model });
    };

    const saveModelScript = () => {
        if (!scriptEditor) return;
        const channel = resolveModelChannel(config, scriptEditor.model);
        if (!channel) return message.warning("所选模型或渠道已不可用，请重新选择模型");
        const model = modelOptionName(scriptEditor.model);
        const modelScripts = { ...channel.modelScripts };
        if (scriptDraft.trim()) modelScripts[model] = scriptDraft.trim();
        else delete modelScripts[model];
        updateChannel(channel.id, { modelScripts });
        setScriptEditor(null);
        message.success(scriptDraft.trim() ? "自定义调用脚本已保存" : "已恢复默认调用");
    };

    const addChannel = () => {
        updateChannels([...config.channels, createModelChannel({ name: `渠道 ${config.channels.length + 1}` })]);
    };

    const deleteChannel = (id: string) => {
        if (id === OPENAI_CHANNEL.id || config.channels.find((channel) => channel.id === id)?.builtinSource) return;
        if (config.channels.length <= 1) {
            message.warning("至少保留一个渠道");
            return;
        }
        updateChannels(config.channels.filter((channel) => channel.id !== id));
    };

    const refreshChannelModels = async (channel: ModelChannel) => {
        if (!channel.builtinSource && (!channel.baseUrl.trim() || !channel.apiKey.trim())) {
            message.error("请先填写该渠道的 Base URL 和 API Key");
            return;
        }
        setLoadingChannelId(channel.id);
        try {
            const models = await fetchChannelModels(channel);
            updateChannels(config.channels.map((item) => (item.id === channel.id ? { ...item, models } : item)));
            message.success(`${channel.name} 模型列表已更新`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取模型失败");
        } finally {
            setLoadingChannelId("");
        }
    };

    const refreshAllModels = async () => {
        const runnable = config.channels.filter((channel) => !channel.builtinSource && channel.baseUrl.trim() && channel.apiKey.trim());
        if (!runnable.length) {
            message.error("请先填写至少一个渠道的 Base URL 和 API Key");
            return;
        }
        setLoadingChannelId("all");
        try {
            const entries = await Promise.all(runnable.map(async (channel) => [channel.id, await fetchChannelModels(channel)] as const));
            const modelMap = new Map(entries);
            updateChannels(config.channels.map((channel) => (modelMap.has(channel.id) ? { ...channel, models: modelMap.get(channel.id) || [] } : channel)));
            message.success("模型列表已更新");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "读取模型失败");
        } finally {
            setLoadingChannelId("");
        }
    };

    const updateCapabilityModels = (group: ModelGroup, models: string[]) => {
        const next = uniqueModels(models.map((model) => normalizeModelOptionValue(model, config.channels)).filter(Boolean));
        updateConfig(group.modelsKey, next);
        if (!next.includes(config[group.modelKey])) updateConfig(group.modelKey, next[0] || "");
    };

    const uploadSuccessSound = (file?: File) => {
        if (!file) return;
        if (!file.type.startsWith("audio/")) {
            message.error("请选择音频文件");
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const url = String(reader.result || "");
            updateConfigPatch({
                imageSuccessSoundUrl: url,
                imageSuccessSoundEnabled: "true",
                imageSuccessSounds: [{ id: `${Date.now()}`, name: file.name.replace(/\.[^.]+$/, "") || "自定义音效", url }, ...config.imageSuccessSounds].slice(0, 12),
            });
            message.success("成功音效已更新");
        };
        reader.onerror = () => message.error("读取音效失败");
        reader.readAsDataURL(file);
    };

    const testWebdav = async () => {
        if (!webdavReady) {
            message.error("请先填写 WebDAV 地址");
            return;
        }
        setTestingWebdav(true);
        try {
            await testWebdavConnection(webdav);
            message.success("WebDAV 连接可用");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "WebDAV 连接测试失败");
        } finally {
            setTestingWebdav(false);
        }
    };

    const updateWebdavProgress = (event: AppSyncProgressEvent) => {
        setWebdavSyncStatus(event.stage);
        if (!event.domain) return;
        setWebdavDomainProgress((current) => ({
            ...current,
            [event.domain as AppSyncDomainKey]: {
                label: event.label || webdavDomainLabels[event.domain as AppSyncDomainKey],
                stage: event.stage,
                current: event.current,
                total: event.total,
                status: event.status,
            },
        }));
    };

    const syncWebdav = async () => {
        if (!webdavReady) {
            message.error("请先填写 WebDAV 地址");
            return;
        }
        setSyncingWebdav(true);
        setWebdavDomainProgress(createWebdavDomainProgress());
        setWebdavSyncStatus("准备同步");
        try {
            const result = await syncAppDataToWebdav(webdav, updateWebdavProgress);
            updateWebdavConfig("lastSyncedAt", result.syncedAt);
            message.success(`同步完成：${result.projects} 个画布，${result.assets} 个素材，${result.imageLogs + result.videoLogs} 条记录，本次上传 ${result.uploadedFiles} 个文件 ${formatBytes(result.uploadedBytes)}`);
        } catch (error) {
            setWebdavSyncStatus(error instanceof Error ? error.message : "WebDAV 同步失败");
            message.error(error instanceof Error ? error.message : "WebDAV 同步失败");
        } finally {
            setSyncingWebdav(false);
        }
    };

    return (
        <Modal
            title={<div className="flex items-center gap-2.5 pb-3"><Settings className="size-5 text-primary" />配置与用户偏好</div>}
            open={isConfigOpen}
            width={1080}
            centered
            onCancel={() => setConfigDialogOpen(false)}
            styles={{ body: { borderBlock: "1px solid var(--border)", paddingBlock: 12 } }}
            footer={
                <Button type="primary" onClick={finishConfig}>
                    完成
                </Button>
            }
        >
            <Tabs
                tabPlacement={md ? "start" : "top"}
                tabBarGutter={md ? 6 : 20}
                styles={{ content: { height: md ? "min(65dvh, 680px)" : "58dvh", overflowY: "auto", paddingInlineEnd: 8 } }}
                activeKey={activeTab}
                onChange={setActiveTab}
                items={[
                    { key: "builtin", label: "内置反代", icon: <Server className="inline size-4" />, children: <BuiltinBackendPanel /> },
                    {
                        key: "channels",
                        label: "渠道",
                        icon: <Network className="inline size-4" />,
                        children: (
                            <Form layout="vertical" requiredMark={false}>
                                <div className="library-toolbar mb-4">
                                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                        <CircleAlert className="size-4 text-primary" />
                                        新增或拉取后，请在
                                        <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setActiveTab("models")}>模型设置</button>
                                        中勾选要使用的模型。
                                    </div>
                                    <div className="flex shrink-0 gap-2">
                                        <Button icon={<RefreshCw className="size-4" />} loading={Boolean(loadingChannelId)} onClick={() => void refreshAllModels()}>
                                            拉取全部
                                        </Button>
                                        <Button type="primary" icon={<Plus className="size-4" />} onClick={addChannel}>
                                            新增渠道
                                        </Button>
                                    </div>
                                </div>
                                <div className="space-y-3">
                                    {config.channels.map((channel) => channel.builtinSource ? (
                                        <section key={channel.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-secondary/45 p-3.5">
                                            <div><div className="text-sm font-semibold">{channel.name}</div><div className="mt-1 text-xs text-muted-foreground">内置反代 · {channel.models.length} 个模型</div></div>
                                            <Button size="small" onClick={() => setActiveTab("builtin")}>生成方式</Button>
                                        </section>
                                    ) : (
                                        <section key={channel.id} className="rounded-xl border border-border bg-card p-3.5">
                                            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                                                <div className="min-w-0">
                                                    <div className="truncate text-sm font-semibold">{channel.name || "未命名渠道"}</div>
                                                    <div className="mt-1 text-xs text-muted-foreground">
                                                        {apiFormatLabel(channel.apiFormat)} · 已保存 {channel.models.length} 个模型
                                                    </div>
                                                </div>
                                                <div className="flex shrink-0 gap-2">
                                                    <Button size="small" loading={loadingChannelId === channel.id} onClick={() => void refreshChannelModels(channel)}>
                                                        拉取模型
                                                    </Button>
                                                    {channel.id !== OPENAI_CHANNEL.id ? <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => deleteChannel(channel.id)} /> : null}
                                                </div>
                                            </div>
                                            <div className="grid gap-4 md:grid-cols-2">
                                                <Form.Item label="渠道名称" className="mb-0">
                                                    <Input readOnly={channel.id === OPENAI_CHANNEL.id} value={channel.name} onChange={(event) => updateChannel(channel.id, { name: event.target.value })} />
                                                </Form.Item>
                                                <Form.Item label="调用格式" className="mb-0">
                                                    <Select disabled={channel.id === OPENAI_CHANNEL.id} value={channel.apiFormat} options={apiFormatOptions} onChange={(value: ApiCallFormat) => updateChannelApiFormat(channel, value)} />
                                                </Form.Item>
                                                <Form.Item label="Base URL" className="mb-0">
                                                    <Input readOnly={channel.id === OPENAI_CHANNEL.id} value={channel.baseUrl} onChange={(event) => updateChannel(channel.id, { baseUrl: event.target.value })} />
                                                </Form.Item>
                                                <Form.Item label="API Key" className="mb-0">
                                                    <Input.Password value={channel.apiKey} onChange={(event) => updateChannel(channel.id, { apiKey: event.target.value })} />
                                                </Form.Item>
                                                <Form.Item label="模型列表" className="mb-0 md:col-span-2">
                                                    <Select mode="tags" showSearch allowClear maxTagCount="responsive" placeholder="输入模型名，或点击拉取模型" value={channel.models} onChange={(models) => updateChannel(channel.id, { models })} />
                                                </Form.Item>
                                                {channel.id === OPENAI_CHANNEL.id ? <>
                                                    <Form.Item label="流式预览" extra="生成过程中逐步显示预览图" className="mb-0">
                                                        <Switch aria-label="流式预览" checked={channel.imagePreviewEnabled !== false} onChange={(imagePreviewEnabled) => updateChannel(channel.id, { imagePreviewEnabled })} />
                                                    </Form.Item>
                                                    <Form.Item label="较宽松审核" extra="关闭后不发送审核参数，使用接口默认设置" className="mb-0">
                                                        <Switch aria-label="较宽松审核" checked={channel.imageModerationEnabled !== false} onChange={(imageModerationEnabled) => updateChannel(channel.id, { imageModerationEnabled })} />
                                                    </Form.Item>
                                                </> : null}
                                            </div>
                                        </section>
                                    ))}
                                </div>
                            </Form>
                        ),
                    },
                    {
                        key: "models",
                        label: "模型",
                        icon: <Cpu className="inline size-4" />,
                        children: (
                            <Form layout="vertical" requiredMark={false}>
                                <div className="mb-4 rounded-xl bg-accent/60 p-3.5">
                                    <div className="text-sm font-semibold">默认模型和可选项</div>
                                    <div className="mt-1 text-xs leading-5 text-muted-foreground">可选项决定各处下拉框展示哪些模型；同名模型会以括号里的渠道名区分。</div>
                                </div>
                                <div className="grid gap-4 md:grid-cols-2">
                                    {modelGroups.map((group) => (
                                        <Form.Item key={group.modelsKey} label={group.optionsLabel} className="mb-0">
                                            <Select
                                                mode="tags"
                                                showSearch
                                                allowClear
                                                maxTagCount="responsive"
                                                placeholder={config.models.length ? `请选择或输入${group.optionsLabel}` : "先到渠道里填写或拉取模型"}
                                                value={config[group.modelsKey]}
                                                options={group.capability === "image" ? modelOptions : externalOptions}
                                                onChange={(models) => updateCapabilityModels(group, models)}
                                            />
                                        </Form.Item>
                                    ))}
                                </div>
                                <div className="mt-4 grid gap-4 md:grid-cols-2">
                                    {modelGroups.map((group) => (
                                        <Form.Item key={group.modelKey} label={group.defaultLabel} className="mb-0">
                                            <div className="flex gap-2">
                                                <ModelPicker config={config} value={config[group.modelKey]} onChange={(model) => updateConfig(group.modelKey, model)} capability={group.capability} fullWidth />
                                                {(group.capability === "image" || group.capability === "video") && !resolveModelChannel(config, config[group.modelKey])?.builtinSource ? (
                                                    <Button icon={<FileCode2 className="size-4" />} onClick={() => openScriptEditor(group.capability, config[group.modelKey])}>
                                                        {resolveModelScript(config, config[group.modelKey]) ? "已自定义" : "调用脚本"}
                                                    </Button>
                                                ) : null}
                                            </div>
                                        </Form.Item>
                                    ))}
                                </div>
                            </Form>
                        ),
                    },
                    {
                        key: "preferences",
                        label: "生成偏好",
                        icon: <SlidersHorizontal className="inline size-4" />,
                        children: (
                            <Form layout="vertical" requiredMark={false}>
                                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                                    <Form.Item label="已有内容的节点再次生成时" extra="原地生成会替换当前内容；旧图不自动作为参考。" className="mb-4 md:col-span-2">
                                        <Select value={config.nodeRegenerateBehavior} options={[{ label: "新建节点", value: "new" }, { label: "原地重新生成", value: "overwrite" }]} onChange={(value) => updateConfig("nodeRegenerateBehavior", value)} />
                                    </Form.Item>
                                    <Form.Item label="默认文本生成次数" className="mb-4">
                                        <Input type="number" min={1} max={15} value={config.textCount} onChange={(event) => updateConfig("textCount", event.target.value)} onBlur={(event) => updateConfig("textCount", normalizeImageCount(event.target.value))} />
                                    </Form.Item>
                                    <Form.Item label="画布默认生图张数" extra="新建画布生图和配置节点默认使用，单个节点仍可单独覆盖。" className="mb-4">
                                        <Input
                                            type="number"
                                            min={1}
                                            max={15}
                                            value={config.canvasImageCount}
                                            onChange={(event) => updateConfig("canvasImageCount", event.target.value)}
                                            onBlur={(event) => updateConfig("canvasImageCount", normalizeImageCount(event.target.value))}
                                        />
                                    </Form.Item>
                                    <Form.Item label="生图失败重试次数" extra="填 0 关闭。留空时，Firefly 451 每张最多重试 3 次，其他可重试错误不限次数。" className="mb-4">
                                        <Input
                                            type="number"
                                            min={0}
                                            placeholder="无限"
                                            value={config.imageRetryCount}
                                            onChange={(event) => updateConfig("imageRetryCount", event.target.value)}
                                            onBlur={(event) => updateConfig("imageRetryCount", normalizeRetryCount(event.target.value))}
                                        />
                                    </Form.Item>
                                    <Form.Item label="默认音频声音" className="mb-4">
                                        <Select value={config.audioVoice} options={audioVoiceOptions} onChange={(value) => updateConfig("audioVoice", value)} />
                                    </Form.Item>
                                    <Form.Item label="默认音频格式" className="mb-4">
                                        <Select value={config.audioFormat} options={audioFormatOptions} onChange={(value) => updateConfig("audioFormat", value)} />
                                    </Form.Item>
                                    <Form.Item label="默认音频语速" className="mb-4">
                                        <Input
                                            type="number"
                                            min={0.25}
                                            max={4}
                                            step={0.05}
                                            value={config.audioSpeed}
                                            onChange={(event) => updateConfig("audioSpeed", event.target.value)}
                                            onBlur={(event) => updateConfig("audioSpeed", normalizeAudioSpeedValue(event.target.value))}
                                        />
                                    </Form.Item>
                                    <Form.Item label="生图成功音效" extra="成功时播放；失败不播放。留空使用内置提示音。" className="mb-4 md:col-span-2 xl:col-span-4">
                                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[150px_minmax(0,1fr)_auto_auto_auto]">
                                            <Segmented
                                                block
                                                value={config.imageSuccessSoundEnabled}
                                                onChange={(value) => updateConfig("imageSuccessSoundEnabled", value as string)}
                                                options={[
                                                    { label: "开启", value: "true" },
                                                    { label: "关闭", value: "false" },
                                                ]}
                                            />
                                            <Select value={config.imageSuccessSoundUrl} options={successSoundOptions} onChange={(value) => updateConfig("imageSuccessSoundUrl", value)} />
                                            <Button icon={<Play className="size-4" />} onClick={() => playImageSuccessSound({ imageSuccessSoundEnabled: "true", imageSuccessSoundUrl: config.imageSuccessSoundUrl })}>
                                                试听
                                            </Button>
                                            <Button icon={<Upload className="size-4" />} onClick={() => successSoundInputRef.current?.click()}>
                                                上传
                                            </Button>
                                            <Button onClick={() => updateConfig("imageSuccessSoundUrl", "")}>内置</Button>
                                            <input
                                                ref={successSoundInputRef}
                                                type="file"
                                                accept="audio/*"
                                                className="hidden"
                                                onChange={(event) => {
                                                    uploadSuccessSound(event.target.files?.[0]);
                                                    event.target.value = "";
                                                }}
                                            />
                                        </div>
                                    </Form.Item>
                                </div>
                                <Form.Item label="默认音频指令" className="mb-4">
                                    <Input.TextArea rows={2} value={config.audioInstructions} placeholder="例如：自然、温暖、适合旁白。" onChange={(event) => updateConfig("audioInstructions", event.target.value)} />
                                </Form.Item>
                                <Form.Item label="系统提示词" className="mb-0">
                                    <Input.TextArea rows={4} value={config.systemPrompt} placeholder="例如：你是一位擅长电影感写实摄影的视觉导演。" onChange={(event) => updateConfig("systemPrompt", event.target.value)} />
                                </Form.Item>
                            </Form>
                        ),
                    },
                    {
                        key: "storage",
                        label: "本地存储",
                        icon: <HardDrive className="inline size-4" />,
                        children: <ConfigLocalStorage active={activeTab === "storage"} />,
                    },
                    {
                        key: "webdav",
                        label: "WebDAV",
                        icon: <Cloud className="inline size-4" />,
                        children: (
                            <Form layout="vertical" requiredMark={false}>
                                <section className="rounded-xl border border-border bg-card p-4">
                                    <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                                        <div>
                                            <div className="flex items-center gap-2 text-sm font-semibold">
                                                <Cloud className="size-4" />
                                                WebDAV 同步
                                            </div>
                                            <div className="mt-1 text-xs text-muted-foreground">同步画布、我的素材、生成记录和本地媒体文件，不包含 AI API Key；需要 WebDAV 服务允许浏览器跨域访问。</div>
                                        </div>
                                        <div className="text-xs text-muted-foreground tabular-nums">{webdav.lastSyncedAt ? `上次同步 ${formatWebdavTime(webdav.lastSyncedAt)}` : "尚未同步"}</div>
                                    </div>
                                    <div className="grid gap-4 md:grid-cols-2">
                                        <Form.Item label="连接方式" className="mb-4 md:col-span-2">
                                            <Segmented
                                                block
                                                value={webdav.proxyMode}
                                                onChange={(value) => updateWebdavConfig("proxyMode", value as typeof webdav.proxyMode)}
                                                options={[{ label: "前端直连", value: "direct" }]}
                                            />
                                        </Form.Item>
                                        <Form.Item label="WebDAV 地址" className="mb-4">
                                            <Input value={webdav.url} placeholder="https://nas.example.com/webdav" onChange={(event) => updateWebdavConfig("url", event.target.value)} />
                                        </Form.Item>
                                        <Form.Item label="远程目录" extra={`会在该目录下分业务目录保存，每个目录包含 ${WEBDAV_MANIFEST_FILE_NAME} 和 files/`} className="mb-4">
                                            <Input value={webdav.directory} placeholder="infinite-canvas" onChange={(event) => updateWebdavConfig("directory", event.target.value)} />
                                        </Form.Item>
                                        <Form.Item label="用户名" className="mb-0">
                                            <Input value={webdav.username} autoComplete="username" onChange={(event) => updateWebdavConfig("username", event.target.value)} />
                                        </Form.Item>
                                        <Form.Item label="密码 / 应用密码" className="mb-0">
                                            <Input.Password value={webdav.password} autoComplete="current-password" onChange={(event) => updateWebdavConfig("password", event.target.value)} />
                                        </Form.Item>
                                    </div>
                                    <div className="mt-4 flex flex-wrap items-center gap-2">
                                        <Button icon={<Wifi className="size-4" />} disabled={!webdavReady || syncingWebdav} loading={testingWebdav} onClick={() => void testWebdav()}>
                                            测试连接
                                        </Button>
                                        <Button type="primary" icon={<RefreshCw className="size-4" />} disabled={!webdavReady || testingWebdav} loading={syncingWebdav} onClick={() => void syncWebdav()}>
                                            {syncingWebdav ? "同步中" : "立即同步"}
                                        </Button>
                                        {webdavSyncStatus ? <span className="text-xs text-muted-foreground">{webdavSyncStatus}</span> : null}
                                    </div>
                                    {syncingWebdav || webdavSyncStatus ? <WebdavProgressGrid progress={webdavDomainProgress} /> : null}
                                </section>
                            </Form>
                        ),
                    },
                ]}
            />
            <Modal
                open={Boolean(scriptEditor)}
                title={`${scriptEditor?.capability === "video" ? "视频" : "生图"}自定义调用 · ${modelOptionName(scriptEditor?.model || "")}`}
                width={900}
                centered
                onCancel={() => setScriptEditor(null)}
                onOk={saveModelScript}
                okText="保存"
                cancelText="取消"
            >
                <div className="mb-3 rounded-lg border border-primary/25 bg-accent/60 px-3 py-2 text-xs leading-5 text-accent-foreground">
                    脚本作为异步函数体运行，最后需要 return 结果；可使用 prompt、images、videos、audios、params、model、baseUrl、apiKey、http、request、poll、sleep、signal。视频脚本可在创建时返回 {"{ id }"}，查询时按 params.taskId 返回状态或视频结果，以支持刷新后续查。留空保存将恢复系统默认调用。
                </div>
                <div className="mb-3 flex flex-wrap gap-2">
                    <Button size="small" onClick={() => scriptEditor && setScriptDraft(MODEL_SCRIPT_TEMPLATES[scriptEditor.capability])}>插入 OpenAI 兼容模板</Button>
                    <Button size="small" danger onClick={() => setScriptDraft("")}>恢复默认调用</Button>
                </div>
                <Input.TextArea
                    value={scriptDraft}
                    onChange={(event) => setScriptDraft(event.target.value)}
                    rows={20}
                    spellCheck={false}
                    placeholder="// 留空使用系统默认调用"
                    style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}
                />
            </Modal>
        </Modal>
    );
}

function withChannels(config: AiConfig, channels: ModelChannel[]): AiConfig {
    const models = modelOptionsFromChannels(channels);
    const imageModels = keepOrSuggest(config.imageModels, filterModelsByCapability(models, "image"), models);
    const videoModels = keepOrSuggest(config.videoModels, filterModelsByCapability(models, "video"), models);
    const textModels = keepOrSuggest(config.textModels, filterModelsByCapability(models, "text"), models);
    const audioModels = keepOrSuggest(config.audioModels, filterModelsByCapability(models, "audio"), models);
    return {
        ...config,
        channels,
        models,
        baseUrl: channels[0]?.baseUrl || config.baseUrl,
        apiKey: channels[0]?.apiKey || config.apiKey,
        apiFormat: channels[0]?.apiFormat || config.apiFormat,
        imageModels,
        videoModels,
        textModels,
        audioModels,
        imageModel: normalizeDefaultModel(config.imageModel, imageModels),
        videoModel: normalizeDefaultModel(config.videoModel, videoModels),
        textModel: normalizeDefaultModel(config.textModel, textModels),
        audioModel: normalizeDefaultModel(config.audioModel, audioModels),
    };
}

function keepOrSuggest(current: string[], suggested: string[], allModels: string[]) {
    const available = new Set(allModels);
    const kept = uniqueModels(current).filter((model) => available.has(model));
    return kept.length ? kept : suggested;
}

function normalizeDefaultModel(value: string, options: string[]) {
    return value || options[0] || "";
}

function normalizeImageCount(value: string) {
    return String(Math.max(1, Math.min(15, Math.floor(Math.abs(Number(value)) || 3))));
}

function normalizeRetryCount(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return "";
    return String(Math.max(0, Math.floor(Math.abs(Number(trimmed)) || 0)));
}

function uniqueModels(models: string[]) {
    return Array.from(new Set(models.map((model) => model.trim()).filter(Boolean)));
}

function apiFormatLabel(apiFormat: ApiCallFormat) {
    return apiFormat === "gemini" ? "Gemini" : "OpenAI";
}

function formatWebdavTime(value: string) {
    return new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function WebdavProgressGrid({ progress }: { progress: Record<AppSyncDomainKey, WebdavDomainProgress> }) {
    return (
        <div className="mt-3 grid gap-2">
            {webdavDomainKeys.map((key) => {
                const item = progress[key];
                const count = item.total ? `${item.current || 0}/${item.total}` : "";
                return (
                    <div key={key} className="rounded-lg border border-border bg-secondary/35 px-3 py-2">
                        <div className="mb-1 flex min-w-0 items-center justify-between gap-3 text-xs">
                            <span className="shrink-0 font-medium text-foreground">{item.label}</span>
                            <span className="min-w-0 truncate text-right text-muted-foreground tabular-nums">
                                {item.stage}
                                {count ? ` · ${count}` : ""}
                            </span>
                        </div>
                        <Progress percent={getWebdavProgressPercent(item)} size="small" status={getWebdavProgressStatus(item)} showInfo={false} />
                    </div>
                );
            })}
        </div>
    );
}

function getWebdavProgressPercent(item: WebdavDomainProgress) {
    if (item.status === "success") return 100;
    if (item.total) return Math.min(100, Math.round(((item.current || 0) / item.total) * 100));
    if (item.status === "exception") return 100;
    if (item.stage === "等待同步") return 0;
    if (item.stage === "读取远端清单") return 12;
    if (item.stage === "读取本地数据") return 24;
    if (item.stage === "下载缺失媒体") return 36;
    if (item.stage === "写入本地合并结果") return 58;
    if (item.stage === "上传新增媒体") return 66;
    if (item.stage === "媒体已齐全" || item.stage === "媒体无需上传") return 74;
    if (item.stage.startsWith("上传清单")) return 90;
    return item.status === "active" ? 30 : 0;
}

function getWebdavProgressStatus(item: WebdavDomainProgress): "normal" | "active" | "success" | "exception" {
    if (item.status === "success" || item.status === "exception") return item.status;
    return item.status === "active" ? "active" : "normal";
}

function formatBytes(bytes: number) {
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}
