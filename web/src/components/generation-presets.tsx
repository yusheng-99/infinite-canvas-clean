import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { App, Button, Input, Popover, Spin } from "antd";
import localforage from "localforage";
import { Bookmark, Trash2 } from "lucide-react";

import { presetSettings, type PresetKind, type PresetSettings } from "@/lib/generation-presets";
import { modelOptionName, resolveModelChannel, useConfigStore, type AiConfig } from "@/stores/use-config-store";

const storage = localforage.createInstance({ name: "infinite-canvas-studio", storeName: "generation_presets", driver: localforage.INDEXEDDB });

type Preset = { name: string; kind: PresetKind; settings: PresetSettings };

async function listPresets(kind: PresetKind) {
    const presets: Preset[] = [];
    await storage.iterate<Preset, void>((item) => { if (item.kind === kind) presets.push(item); });
    return presets;
}

export function GenerationPresets({ kind, config, onApply }: {
    kind: PresetKind; config: AiConfig; onApply?: (settings: PresetSettings) => void;
}) {
    const { message, modal } = App.useApp();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [writing, setWriting] = useState(false);
    const update = useConfigStore((state) => state.updateConfigPatch);
    const list = useQuery({ queryKey: ["generation-presets", kind], queryFn: () => listPresets(kind), enabled: open, staleTime: 0 });
    const existing = list.data?.some((item) => item.name === name.trim());

    const write = async (title: string, remove = false) => {
        if (writing || !title) return;
        setWriting(true);
        try {
            const key = kind + ":" + title;
            if (remove) await storage.removeItem(key);
            else await storage.setItem(key, { name: title, kind, settings: presetSettings(kind, config) });
            setName("");
            await list.refetch();
            message.success(remove ? "预设已删除" : "已保存当前参数");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "预设写入失败");
        } finally {
            setWriting(false);
        }
    };

    const apply = (preset: Preset) => {
        try {
            const settings = presetSettings(kind, preset.settings);
            const { model, ...rest } = settings;
            if (!resolveModelChannel(config, model)) return message.warning("预设中的模型或渠道已不可用，请检查配置");
            if (onApply) onApply(settings);
            else if (kind === "image") {
                if (Number(settings.count) > 10) return message.warning("生图工作台单次最多生成 10 张，请在画布中使用此预设");
                update({ imageModel: model, ...rest });
            } else update({ videoModel: model, ...rest });
            setOpen(false);
            message.success("已套用「" + preset.name + "」");
        } catch {
            message.warning("预设参数不完整，请重新保存");
        }
    };

    const panel = (
        <div className="w-[min(320px,80vw)] space-y-3" data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <div className="flex items-center gap-2">
                <Input placeholder="给当前参数命名" maxLength={30} value={name} onChange={(event) => setName(event.target.value)} />
                <Button type="primary" loading={writing} disabled={!list.data || !name.trim()} onClick={() => void write(name.trim())}>{existing ? "更新" : "保存"}</Button>
            </div>
            {list.isPending && <Spin size="small" />}
            {list.isError && <p role="alert" className="text-destructive">无法读取浏览器中的预设</p>}
            {!!list.data?.length && <div className="thin-scrollbar max-h-[45dvh] space-y-1 overflow-y-auto">
                {list.data.map(({ name, settings }) => (
                    <div key={name} className="flex items-center gap-1 rounded-lg hover:bg-secondary">
                        <button type="button" className="min-w-0 flex-1 p-2 text-left" onClick={() => apply({ name, kind, settings })}>
                            <span className="block truncate font-medium">{name}</span>
                            <span className="block truncate text-xs text-muted-foreground">{modelOptionName(settings.model)} · {settings.size} · {kind === "image" ? settings.count + " 张" : settings.videoSeconds === "-1" ? "自动时长" : settings.videoSeconds + " 秒"}</span>
                        </button>
                        <Button type="text" aria-label={"删除预设 " + name} icon={<Trash2 className="size-3.5" />}
                            onClick={() => modal.confirm({ title: "删除预设「" + name + "」？", okText: "删除", okButtonProps: { danger: true }, onOk: () => write(name, true) })} />
                    </div>
                ))}
            </div>}
        </div>
    );
    return (
        <Popover trigger="click" placement="bottom" open={open} onOpenChange={setOpen} content={panel}>
            <Button type="text" size="small" icon={<Bookmark className="size-3.5" />} aria-label="参数预设" title="参数预设" onMouseDown={(event) => event.stopPropagation()}>
                {!onApply && "预设"}
            </Button>
        </Popover>
    );
}
