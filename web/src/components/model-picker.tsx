"use client";

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { Cpu } from "lucide-react";

import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { modelOptionLabel, modelOptionName, resolveModelChannel, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

type ModelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    onMissingConfig?: () => void;
};

export function ModelPicker({ config, value, onChange, capability, className, fullWidth = false, placeholder = "选择模型", onMissingConfig }: ModelPickerProps) {
    const pickerId = useId();
    const [open, setOpen] = useState(false);
    const callbacksRef = useRef({ onChange, onMissingConfig });
    callbacksRef.current = { onChange, onMissingConfig };
    const extraModel = config.channelMode === "local" && !capability ? value : "";
    const options = useMemo(
        () => Array.from(new Set([extraModel, ...selectableModelsByCapability(config, capability)].filter((model): model is string => Boolean(model)))),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [capability, extraModel, config.channelMode, config.channels, config.models, config.imageModels, config.videoModels, config.textModels, config.audioModels],
    );
    const optionItems = useMemo(
        () => options.map((model) => ({ model, label: modelOptionLabel(config, model) })),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [options, config.channels],
    );
    const emptyLabel = emptyModelLabel(config, capability);
    const current = value || "";
    const unavailable = Boolean(current && !resolveModelChannel(config, current));
    const currentLabel = current ? `${modelOptionLabel(config, current)}${unavailable ? "（已不可用）" : ""}` : placeholder;
    const currentTitle = unavailable ? "所选模型或渠道已不可用，请重新选择" : current ? modelOptionLabel(config, current) : placeholder;

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    return useMemo(
        () => (
            <Select
                open={open}
                value={current}
                onOpenChange={(nextOpen) => {
                    if (nextOpen && !optionItems.length && config.channelMode === "local") callbacksRef.current.onMissingConfig?.();
                    if (nextOpen) window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
                    setOpen(nextOpen);
                }}
                onValueChange={(nextValue) => callbacksRef.current.onChange(nextValue)}
            >
                <SelectTrigger
                    className={cn(
                        "canvas-composer-model-picker h-9 w-fit max-w-full gap-2 rounded-lg border border-input bg-card px-3 text-sm font-normal shadow-none transition-colors",
                        fullWidth ? "w-full min-w-0 justify-start" : "min-w-[9rem] justify-start",
                        "data-[state=open]:border-ring data-[state=open]:ring-2 data-[state=open]:ring-ring/20",
                        className,
                    )}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    aria-invalid={unavailable}
                    title={currentTitle}
                >
                    <ModelIcon model={current} />
                    <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left">{currentLabel}</span>
                </SelectTrigger>
                <ModelPickerContent items={optionItems} emptyLabel={emptyLabel} />
            </Select>
        ),
        [className, config.channelMode, current, currentLabel, currentTitle, emptyLabel, fullWidth, open, optionItems, pickerId, unavailable],
    );
}

const ModelPickerContent = memo(function ModelPickerContent({ items, emptyLabel }: { items: Array<{ model: string; label: string }>; emptyLabel: string }) {
    return (
        <SelectContent
            data-canvas-no-zoom
            className="z-[1200] w-80 max-w-[calc(100vw-24px)] rounded-xl border border-border/70 bg-popover p-1 shadow-xl"
            position="popper"
            align="start"
            side="bottom"
            sideOffset={6}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
        >
            {items.length ? (
                items.map(({ model, label }) => (
                    <SelectItem key={model} value={model} textValue={label}>
                        <ModelLabel model={model} label={label} />
                    </SelectItem>
                ))
            ) : (
                <SelectItem value="__empty__" disabled>
                    {emptyLabel}
                </SelectItem>
            )}
        </SelectContent>
    );
});

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability === "image" ? "生图" : capability === "video" ? "视频" : capability === "text" ? "文本" : capability === "audio" ? "音频" : "";
    if (capability && config.models.length) return "请先在上方配置可选模型";
    return config.models.length ? `暂无匹配的${label}模型` : "请先到配置里添加渠道和模型";
}

function ModelLabel({ model, label }: { model: string; label: string }) {
    return (
        <span className="flex min-w-0 items-center gap-2">
            <ModelIcon model={model} />
            <span className="truncate">{label}</span>
        </span>
    );
}

function ModelIcon({ model }: { model: string }) {
    const icon = resolveModelIcon(modelOptionName(model));
    return icon ? <img src={icon} alt="" className="size-4 shrink-0 dark:invert" /> : <Cpu className="size-4 shrink-0 opacity-70" />;
}

function resolveModelIcon(model: string) {
    const name = model.toLowerCase();
    if (name.includes("claude") || name.includes("anthropic")) return "/icons/claude.svg";
    if (name.includes("gemini") || name.includes("google")) return "/icons/gemini.svg";
    if (name.includes("gpt") || name.includes("openai")) return "/icons/openai.svg";
    if (name.includes("grok") || name.includes("grok")) return "/icons/grok.svg";
    if (name.includes("deepseek") || name.includes("deepseek")) return "/icons/deepseek.svg";
    if (name.includes("glm") || name.includes("glm")) return "/icons/glm.svg";
    return "";
}
