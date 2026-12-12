"use client";

import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";

export type ApiCallFormat = "openai" | "gemini";
export type BuiltinSource = "gpt" | "codex";
const RETIRED_BUILTIN_CHANNEL_ID = "builtin-adobe";
export const RETIRED_BUILTIN_SOURCE_MESSAGE = "内置 Adobe 渠道已移除，请重新选择模型";

export type ModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    models: string[];
    modelScripts?: Record<string, string>;
    imagePreviewEnabled?: boolean;
    imageModerationEnabled?: boolean;
    builtinSource?: BuiltinSource;
};

export type AiConfig = {
    builtinSource?: BuiltinSource;
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    model: string;
    imageModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    videoSeconds: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    systemPrompt: string;
    models: string[];
    imageModels: string[];
    videoModels: string[];
    textModels: string[];
    audioModels: string[];
    quality: string;
    size: string;
    imageResolution: string;
    background: string;
    count: string;
    canvasImageCount: string;
    textCount: string;
    nodeRegenerateBehavior: "new" | "overwrite";
    imageRetryCount: string;
    imageSuccessSoundEnabled: string;
    imageSuccessSoundUrl: string;
    imageSuccessSounds: { id: string; name: string; url: string }[];
};

export type WebdavSyncConfig = {
    proxyMode: "direct";
    url: string;
    username: string;
    password: string;
    directory: string;
    lastSyncedAt: string;
};

export const CONFIG_STORE_KEY = "infinite-canvas:ai_config_store";
export type ModelCapability = "image" | "video" | "text" | "audio";
const CHANNEL_MODEL_SEPARATOR = "::";
const OPENAI_BASE_URL = "https://api.openai.com";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
export const OPENAI_CHANNEL: ModelChannel = {
    id: "openai-official",
    name: "OpenAI 官方",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    models: ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2"],
    imagePreviewEnabled: true,
    imageModerationEnabled: true,
};

export const BUILTIN_CHANNELS: ModelChannel[] = [
    { id: "builtin-gpt", name: "内置 GPT", builtinSource: "gpt", baseUrl: "/api/internal", apiKey: "", apiFormat: "openai", models: [] },
    { id: "builtin-codex", name: "内置 Codex", builtinSource: "codex", baseUrl: "/api/internal", apiKey: "", apiFormat: "openai", models: [] },
];

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    channels: [
        {
            id: "default",
            name: "默认渠道",
            baseUrl: OPENAI_BASE_URL,
            apiKey: "",
            apiFormat: "openai",
            models: ["gpt-image-2", "grok-imagine-video", "gpt-5.5", "gpt-4o-mini-tts"],
        },
        OPENAI_CHANNEL,
    ],
    model: "default::gpt-image-2",
    imageModel: "default::gpt-image-2",
    videoModel: "default::grok-imagine-video",
    textModel: "default::gpt-5.5",
    audioModel: "default::gpt-4o-mini-tts",
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    videoSeconds: "6",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    systemPrompt: "",
    models: ["default::gpt-image-2", "default::grok-imagine-video", "default::gpt-5.5", "default::gpt-4o-mini-tts", ...modelOptionsFromChannels([OPENAI_CHANNEL])],
    imageModels: ["default::gpt-image-2", ...modelOptionsFromChannels([OPENAI_CHANNEL])],
    videoModels: ["default::grok-imagine-video"],
    textModels: ["default::gpt-5.5"],
    audioModels: ["default::gpt-4o-mini-tts"],
    quality: "auto",
    size: "auto",
    imageResolution: "1k",
    background: "",
    count: "1",
    canvasImageCount: "3",
    textCount: "1",
    nodeRegenerateBehavior: "new",
    imageRetryCount: "",
    imageSuccessSoundEnabled: "true",
    imageSuccessSoundUrl: "",
    imageSuccessSounds: [],
};

export const defaultWebdavSyncConfig: WebdavSyncConfig = {
    proxyMode: "direct",
    url: "",
    username: "",
    password: "",
    directory: "infinite-canvas",
    lastSyncedAt: "",
};

type ConfigStore = {
    config: AiConfig;
    webdav: WebdavSyncConfig;
    isConfigOpen: boolean;
    shouldPromptContinue: boolean;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    updateConfigPatch: (patch: Partial<AiConfig>) => void;
    importChannelCredentials: (baseUrl: string | null, apiKey: string | null) => void;
    updateWebdavConfig: <K extends keyof WebdavSyncConfig>(key: K, value: WebdavSyncConfig[K]) => void;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean) => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};

function isVideoModelName(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return value.includes("seedance") || value.includes("video") || value.includes("sora") || value.includes("veo") || value.includes("kling") || value.includes("ray") || value.includes("wan") || value.includes("hailuo");
}

function isImageModelName(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return !isVideoModelName(model) && !isAudioModelName(model) && (value.includes("seedream") || value.includes("gpt-image") || value.includes("image") || value.includes("dall-e") || value.includes("dalle") || value.includes("imagen") || value.includes("flux") || value.includes("sdxl") || value.includes("stable-diffusion") || value.includes("midjourney"));
}

function isAudioModelName(model: string) {
    const value = modelOptionName(model).toLowerCase();
    return value.includes("audio") || value.includes("tts") || value.includes("speech") || value.includes("voice") || value.includes("music") || value.includes("sound");
}

function isTextModelName(model: string) {
    return !isImageModelName(model) && !isVideoModelName(model) && !isAudioModelName(model);
}

export function modelMatchesCapability(model: string, capability?: ModelCapability) {
    if (!capability) return true;
    if (capability === "image") return isImageModelName(model);
    if (capability === "video") return isVideoModelName(model);
    if (capability === "audio") return isAudioModelName(model);
    return isTextModelName(model);
}

export function filterModelsByCapability(models: string[], capability?: ModelCapability) {
    return capability ? models.filter((model) => modelMatchesCapability(model, capability)) : models;
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    if (!capability) return config.models;
    return config[modelListKey(capability)];
}

function modelListKey(capability: ModelCapability) {
    return `${capability}Models` as "imageModels" | "videoModels" | "textModels" | "audioModels";
}

function isAiConfigReady(config: AiConfig, model: string) {
    const channel = resolveModelChannel(config, model);
    return Boolean(channel && (channel.builtinSource ? channel.models.includes(modelOptionName(model)) : channel.baseUrl.trim() && channel.apiKey.trim()));
}

export const useConfigStore = create<ConfigStore>()(
    persist(
        (set, get) => ({
            config: defaultConfig,
            webdav: defaultWebdavSyncConfig,
            isConfigOpen: false,
            shouldPromptContinue: false,
            updateConfig: (key, value) =>
                set((state) => {
                    const config = {
                        ...state.config,
                        [key]: value,
                    };
                    if (key === "channels") config.channels = normalizeChannels(config);
                    return { config };
                }),
            updateConfigPatch: (patch) =>
                set((state) => {
                    const config = {
                        ...state.config,
                        ...patch,
                    };
                    if (patch.channels) config.channels = normalizeChannels(config);
                    return { config };
                }),
            importChannelCredentials: (baseUrl, apiKey) => set((state) => ({ config: upsertChannelCredentials(state.config, baseUrl, apiKey) })),
            updateWebdavConfig: (key, value) =>
                set((state) => ({
                    webdav: {
                        ...state.webdav,
                        [key]: value,
                    },
                })),
            isAiConfigReady: (config, model) => isAiConfigReady(config, model),
            openConfigDialog: (shouldPromptContinue = false) => set({ isConfigOpen: true, shouldPromptContinue }),
            setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen }),
            clearPromptContinue: () => set({ shouldPromptContinue: false }),
        }),
        {
            name: CONFIG_STORE_KEY,
            partialize: (state) => ({ config: state.config, webdav: state.webdav }),
            merge: (persisted, current) => {
                const persistedState = (persisted || {}) as Partial<ConfigStore>;
                const persistedConfig = (persistedState.config || {}) as Partial<AiConfig>;
                const persistedWebdav = (persistedState.webdav || {}) as Partial<WebdavSyncConfig>;
                return {
                    ...current,
                    webdav: { ...defaultWebdavSyncConfig, ...persistedWebdav, proxyMode: "direct" },
                    config: normalizeAiConfig(persistedConfig),
                };
            },
        },
    ),
);

function normalizeModelList(models: string[], channels: ModelChannel[]) {
    const allModelOptions = channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model)));
    return Array.from(new Set((models || []).map((model) => model.trim()).filter((model) => model && !isRetiredBuiltinModel(model))))
        .map((model) => normalizeModelOptionValue(model, channels))
        .filter((model) => !allModelOptions.length || allModelOptions.includes(model) || !isChannelModelValue(model));
}

export function normalizeAiConfig(source: Partial<AiConfig> = {}): AiConfig {
    const config = { ...defaultConfig, ...source };
    if (!Array.isArray(source.channels)) config.channels = [];
    const channels = normalizeChannels(config as AiConfig);
    const models = modelOptionsFromChannels(channels);
    const selection = (model: string) => isRetiredBuiltinModel(model) ? "" : normalizeModelOptionValue(model, channels);
    return {
        ...(config as AiConfig),
        channelMode: "local",
        apiFormat: normalizeApiFormat(config.apiFormat),
        channels,
        models,
        model: selection(config.model || defaultConfig.model),
        imageModel: selection(config.imageModel || config.model || defaultConfig.imageModel),
        videoModel: selection(config.videoModel || defaultConfig.videoModel),
        textModel: selection(config.textModel || config.model || defaultConfig.textModel),
        audioModel: selection(config.audioModel || defaultConfig.audioModel),
        audioVoice: config.audioVoice || defaultConfig.audioVoice,
        audioFormat: config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: config.audioInstructions || "",
        videoSeconds: config.videoSeconds || "6",
        vquality: config.vquality || "720",
        videoGenerateAudio: config.videoGenerateAudio || "true",
        videoWatermark: config.videoWatermark || "false",
        canvasImageCount: config.canvasImageCount || "3",
        imageRetryCount: config.imageRetryCount ?? "",
        imageSuccessSoundEnabled: config.imageSuccessSoundEnabled ?? "true",
        imageSuccessSoundUrl: config.imageSuccessSoundUrl || "",
        imageSuccessSounds: Array.isArray(config.imageSuccessSounds) ? config.imageSuccessSounds.filter((item) => item?.id && item?.name && item?.url) : [],
        imageModels: Array.isArray(source.imageModels) ? normalizeModelList(config.imageModels, channels) : filterModelsByCapability(models, "image"),
        videoModels: Array.isArray(source.videoModels) ? normalizeModelList(config.videoModels, channels) : filterModelsByCapability(models, "video"),
        textModels: Array.isArray(source.textModels) ? normalizeModelList(config.textModels, channels) : filterModelsByCapability(models, "text"),
        audioModels: Array.isArray(source.audioModels) ? normalizeModelList(config.audioModels, channels) : filterModelsByCapability(models, "audio"),
    };
}

export function mergeAiConfigs(localConfig: Partial<AiConfig>, serverConfig: Partial<AiConfig>) {
    const local = normalizeAiConfig(localConfig);
    const server = normalizeAiConfig(serverConfig);
    const channels = mergeChannels(local.channels, server.channels);
    return normalizeAiConfig({
        ...local,
        ...server,
        channels,
        models: modelOptionsFromChannels(channels),
        imageModels: uniqueModelOptions([...local.imageModels, ...server.imageModels]),
        videoModels: uniqueModelOptions([...local.videoModels, ...server.videoModels]),
        textModels: uniqueModelOptions([...local.textModels, ...server.textModels]),
        audioModels: uniqueModelOptions([...local.audioModels, ...server.audioModels]),
    });
}

export function useEffectiveConfig() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => ({ ...config, channelMode: "local" as const }), [config]);
}

export function createModelChannel(channel?: Partial<ModelChannel>): ModelChannel {
    const builtinSource = BUILTIN_CHANNELS.find((item) => item.id === channel?.id)?.builtinSource;
    if (builtinSource) return { ...channel, ...BUILTIN_CHANNELS.find((item) => item.id === channel?.id)!, models: uniqueRawModels(channel?.models || []) };
    const official = channel?.id === OPENAI_CHANNEL.id;
    const apiFormat = official ? OPENAI_CHANNEL.apiFormat : normalizeApiFormat(channel?.apiFormat);
    return {
        id: channel?.id?.trim() || nanoid(),
        name: official ? OPENAI_CHANNEL.name : channel?.name?.trim() || "新渠道",
        baseUrl: official ? OPENAI_CHANNEL.baseUrl : channel?.baseUrl?.trim() || defaultBaseUrlForApiFormat(apiFormat),
        apiKey: channel?.apiKey || "",
        apiFormat,
        models: uniqueRawModels(channel?.models || []),
        modelScripts: normalizeModelScripts(channel?.modelScripts),
        ...(official ? { imagePreviewEnabled: channel?.imagePreviewEnabled ?? true, imageModerationEnabled: channel?.imageModerationEnabled ?? true } : {}),
    };
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function isRetiredBuiltinModel(model: string) {
    return decodeChannelModel(model.trim())?.channelId === RETIRED_BUILTIN_CHANNEL_ID;
}

function isRetiredBuiltinChannel(channel: { id: string; builtinSource?: string }) {
    return channel.id === RETIRED_BUILTIN_CHANNEL_ID || channel.builtinSource === "adobe";
}


export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

export function modelOptionLabel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    if (!decoded) return value;
    const channel = config.channels.find((item) => item.id === decoded.channelId);
    return channel ? `${decoded.model}（${channel.name}）` : decoded.model;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return uniqueModelOptions(channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model))));
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        return model;
    }
    const channel = channels.find((item) => item.models.includes(model)) || channels[0];
    return channel && channel.models.includes(model) ? encodeChannelModel(channel.id, model) : model;
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = config.channels.find((channel) => !isRetiredBuiltinChannel(channel) && (decoded ? channel.id === decoded.channelId : channel.models.includes(model)));
    return matched && (matched.builtinSource || matched.models.includes(model)) ? matched : undefined;
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    if (isRetiredBuiltinModel(value)) throw new Error(RETIRED_BUILTIN_SOURCE_MESSAGE);
    const channel = resolveModelChannel(config, value);
    if (!channel) throw new Error("所选模型或渠道已不可用，请重新选择模型");
    return {
        ...config,
        channels: [channel],
        model: modelOptionName(value || config.model),
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: channel.apiFormat,
        builtinSource: channel.builtinSource,
    };
}

export function resolveModelScript(config: AiConfig, value: string) {
    if (resolveModelChannel(config, value)?.builtinSource) return "";
    return resolveModelChannel(config, value)?.modelScripts?.[modelOptionName(value)]?.trim() || "";
}

export function resolveModelForCapability(config: AiConfig, value: string | undefined, capability: ModelCapability) {
    if (value) {
        const assigned = (["image", "video", "text", "audio"] as const).some((kind) => config[modelListKey(kind)].includes(value));
        if (!resolveModelChannel(config, value) || !assigned || config[modelListKey(capability)].includes(value)) return value;
    }
    const key = `${capability}Model` as const;
    return config[key];
}

export function upsertChannelCredentials(config: AiConfig, baseUrl: string | null, apiKey: string | null): AiConfig {
    if (!baseUrl?.trim()) throw new Error("导入渠道时必须提供 Base URL");
    const normalizeUrl = (value: string) => {
        const url = new URL(value.trim());
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Base URL 必须是有效的 HTTP 或 HTTPS 地址");
        return url.toString().replace(/\/+$/, "").replace(/\/v1$/i, "");
    };
    let normalized: string;
    try { normalized = normalizeUrl(baseUrl); } catch { throw new Error("Base URL 必须是有效的 HTTP 或 HTTPS 地址"); }
    const matches = (channel: ModelChannel) => {
        try { return normalizeUrl(channel.baseUrl) === normalized; } catch { return false; }
    };
    const existing = config.channels.find((channel) => channel.id === OPENAI_CHANNEL.id && matches(channel)) || config.channels.find(matches);
    const channels = existing
        ? config.channels.map((channel) => channel.id === existing.id ? { ...channel, ...(apiKey?.trim() ? { apiKey: apiKey.trim() } : {}) } : channel)
        : [...config.channels, createModelChannel({ name: new URL(normalized).hostname, baseUrl: normalized, apiKey: apiKey?.trim() || "" })];
    return normalizeAiConfig({ ...config, channels });
}

function normalizeChannels(config: AiConfig) {
    const persistedChannels = Array.isArray(config.channels) ? config.channels : [];
    const channels = persistedChannels.filter((channel) => !isRetiredBuiltinChannel(channel)).map((channel, index) =>
        createModelChannel({
            ...channel,
            id: channel.id || (index === 0 ? "default" : `channel-${index + 1}`),
            name: channel.name || (index === 0 ? "默认渠道" : `渠道 ${index + 1}`),
            models: uniqueRawModels(channel.models || []),
        }),
    );
    if (!channels.length) {
        channels.push(
            createModelChannel({
                id: "default",
                name: "默认渠道",
                baseUrl: config.baseUrl || defaultConfig.baseUrl,
                apiKey: config.apiKey || "",
                apiFormat: config.apiFormat || defaultConfig.apiFormat,
                models: uniqueRawModels([
                    ...(config.models || []),
                    config.model,
                    config.imageModel,
                    config.videoModel,
                    config.textModel,
                    config.audioModel,
                ].filter((model) => !isRetiredBuiltinModel(model))),
            }),
        );
    }
    if (!channels.some((channel) => channel.id === OPENAI_CHANNEL.id)) channels.push(createModelChannel(OPENAI_CHANNEL));
    for (const builtin of BUILTIN_CHANNELS) if (!channels.some((channel) => channel.id === builtin.id)) channels.push(createModelChannel(builtin));
    return channels.map((channel) => ({ ...channel, models: uniqueRawModels(channel.models) }));
}



function mergeChannels(localChannels: ModelChannel[], serverChannels: ModelChannel[]) {
    const channels = new Map<string, ModelChannel>();
    for (const channel of localChannels) channels.set(channel.id, channel);
    for (const channel of serverChannels) {
        const existing = channels.get(channel.id);
        channels.set(channel.id, existing ? { ...existing, ...channel, models: uniqueRawModels([...existing.models, ...channel.models]), modelScripts: { ...existing.modelScripts, ...channel.modelScripts } } : channel);
    }
    return Array.from(channels.values());
}

export function defaultBaseUrlForApiFormat(apiFormat: ApiCallFormat) {
    return apiFormat === "gemini" ? GEMINI_BASE_URL : OPENAI_BASE_URL;
}

function normalizeApiFormat(apiFormat: unknown): ApiCallFormat {
    return apiFormat === "gemini" ? "gemini" : "openai";
}

function uniqueRawModels(models: string[]) {
    return Array.from(new Set((models || []).map((model) => modelOptionName(model).trim()).filter(Boolean)));
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

function normalizeModelScripts(scripts?: Record<string, string>) {
    return Object.fromEntries(Object.entries(scripts || {}).map(([model, script]) => [model.trim(), script.trim()]).filter(([model, script]) => model && script));
}

export function buildApiUrl(baseUrl: string, path: string) {
    let normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    normalizedBaseUrl = normalizeArkPlanBaseUrl(normalizedBaseUrl);
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    const apiBaseUrl = lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/api/v3") || lowerBaseUrl.endsWith("/api/plan/v3") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    return `${apiBaseUrl}${path}`;
}

function normalizeArkPlanBaseUrl(baseUrl: string) {
    try {
        const url = new URL(baseUrl);
        const path = url.pathname.replace(/\/+$/, "");
        const lowerPath = path.toLowerCase();
        const arkPlanIndex = lowerPath.indexOf("/api/plan/v3");
        if (arkPlanIndex < 0) return baseUrl;
        const end = arkPlanIndex + "/api/plan/v3".length;
        if (lowerPath.length !== end && lowerPath[end] !== "/") return baseUrl;
        url.pathname = path.slice(0, end);
        url.search = "";
        url.hash = "";
        return url.toString().replace(/\/+$/, "");
    } catch {
        return baseUrl;
    }
}
