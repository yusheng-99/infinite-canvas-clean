"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { ImagePreviewModal } from "@/components/image-preview-modal";
import { ImageThumbnail } from "@/components/image-thumbnail";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";

export type ReferenceBarProps = { references: CanvasResourceReference[]; selecting: boolean; onSelect: () => void; onRemove: (sourceNodeId: string, targetNodeId?: string) => void };

export function CanvasNodeReferenceBar({ references, selecting, onSelect, onRemove }: ReferenceBarProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [preview, setPreview] = useState<CanvasResourceReference | null>(null);
    return <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs" style={{ color: theme.node.text }}>
        {references.map((reference) => <div key={reference.id} className="flex max-w-36 items-center gap-1 rounded-lg border p-1" style={{ borderColor: theme.node.stroke }}>
            <button type="button" className="flex min-w-0 items-center gap-1" title={reference.title} onClick={() => setPreview(reference)}>
                {reference.kind === "image" && reference.previewUrl ? <ImageThumbnail src={reference.previewUrl} storageKey={reference.storageKey} alt={reference.title} className="size-7 rounded object-cover" /> : null}
                <span className="truncate">{reference.label}</span>
            </button>
            <button type="button" className="shrink-0 p-0.5 opacity-60 hover:opacity-100" aria-label={`移除${reference.label}`} title="组内素材会一起断开引用" onClick={() => onRemove(reference.sourceNodeId!, reference.targetNodeId)}><X className="size-3" /></button>
        </div>)}
        <button type="button" className="flex items-center gap-1 rounded px-1 py-1.5 opacity-70 hover:opacity-100" onClick={onSelect}><Plus className="size-3.5" />{selecting ? "完成选择" : "选择参考"}</button>
        <ImagePreviewModal open={preview?.kind === "image"} src={preview?.previewUrl} title={preview?.title} onClose={() => setPreview(null)} />
        {preview && preview.kind !== "image" ? <div className="basis-full rounded-lg border p-2" style={{ borderColor: theme.node.stroke }}>
            <button type="button" className="float-right p-1" aria-label="关闭参考预览" onClick={() => setPreview(null)}><X className="size-3.5" /></button>
            {preview.kind === "video" ? <video src={preview.previewUrl} controls className="max-h-48 w-full" /> : preview.kind === "audio" ? <audio src={preview.previewUrl} controls className="w-full" /> : <div className="max-h-32 overflow-auto whitespace-pre-wrap">{preview.text}</div>}
        </div> : null}
    </div>;
}
