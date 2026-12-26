"use client";
import { MediaTransfer } from "@/components/media-transfer";
import { CompareButton } from "@/components/image-comparison";
import { PageSketch } from "@/components/studio-art";
import { ImageThumbnail } from "@/components/image-thumbnail";

import { FolderOpen, Heart, Search, Trash2, Upload } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { App, Button, Input, Modal, Select, Spin } from "antd";

import { ImagePreviewModal } from "@/components/image-preview-modal";
import { useAssetStore } from "@/stores/use-asset-store";
import { useGalleryStore } from "@/stores/use-gallery-store";
import { readFileAsDataUrl } from "@/lib/image-utils";

export default function GalleryPage() {
    const { message, modal } = App.useApp();
    const fileRef = useRef<HTMLInputElement>(null);
    const items = useGalleryStore((state) => state.items);
    const hydrated = useGalleryStore((state) => state.hydrated);
    const addItem = useGalleryStore((state) => state.addItem);
    const removeItem = useGalleryStore((state) => state.removeItem);
    const assets = useAssetStore((state) => state.assets);
    const [keyword, setKeyword] = useState("");
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [previewIndex, setPreviewIndex] = useState(0);

    const imageAssets = useMemo(() => assets.filter((asset) => asset.kind === "image"), [assets]);
    const filtered = useMemo(() => {
        const q = keyword.trim().toLowerCase();
        if (!q) return items;
        return items.filter((item) => `${item.title} ${item.source || ""} ${item.note || ""}`.toLowerCase().includes(q));
    }, [items, keyword]);

    const previewItem = previewOpen ? filtered[previewIndex] : null;

    const handleUpload = async (files: FileList | null) => {
        if (!files?.length) return;
        let count = 0;
        for (const file of Array.from(files)) {
            if (!file.type.startsWith("image/")) continue;
            const dataUrl = await readFileAsDataUrl(file);
            await addItem({ title: file.name.replace(/\.[^.]+$/, ""), url: dataUrl, source: "本地上传" });
            count += 1;
        }
        message.success(count ? `已加入 ${count} 张图片` : "没有可导入的图片");
        if (fileRef.current) fileRef.current.value = "";
    };

    const importFromAssets = async () => {
        if (!selectedAssetIds.length) return message.warning("请先选择图片素材");
        let count = 0;
        for (const id of selectedAssetIds) {
            const asset = imageAssets.find((item) => item.id === id);
            if (!asset || asset.kind !== "image") continue;
            await addItem({
                title: asset.title,
                url: asset.data.dataUrl,
                storageKey: asset.data.storageKey,
                width: asset.data.width,
                height: asset.data.height,
                bytes: asset.data.bytes,
                mimeType: asset.data.mimeType,
                source: asset.source || "我的素材",
                note: asset.note,
            });
            count += 1;
        }
        setAssetPickerOpen(false);
        setSelectedAssetIds([]);
        message.success(`已从素材加入 ${count} 张`);
    };

    const handlePrev = useCallback(() => setPreviewIndex((v) => (v - 1 + filtered.length) % filtered.length), [filtered.length]);
    const handleNext = useCallback(() => setPreviewIndex((v) => (v + 1) % filtered.length), [filtered.length]);

    return (
        <main className="app-page thin-scrollbar">
            <div className="app-page-container flex min-h-full flex-col gap-5">
                <header className="library-toolbar">
                    <div className="flex w-full items-center gap-3 sm:max-w-sm">
                        <Input
                            allowClear
                            prefix={<Search className="size-4 text-muted-foreground" />}
                            placeholder="搜索作品名称、来源或备注"
                            value={keyword}
                            onChange={(event) => setKeyword(event.target.value)}
                        />
                        {hydrated && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{filtered.length} 张</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Button icon={<FolderOpen className="size-4" />} onClick={() => setAssetPickerOpen(true)}>从素材导入</Button>
                        <Button type="primary" icon={<Upload className="size-3.5" />} onClick={() => fileRef.current?.click()}>
                            上传图片
                        </Button>
                        <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(event) => void handleUpload(event.target.files)} />
                    </div>
                </header>

                {!hydrated ? (
                    <div className="studio-well"><Spin /></div>
                ) : filtered.length === 0 ? (
                    <section className="studio-well">
                        <PageSketch icon={Heart} />
                        <h2 className="text-lg font-semibold text-foreground">{items.length ? "没有匹配的作品" : "收藏第一张作品"}</h2>
                        {items.length ? <Button onClick={() => setKeyword("")}>清空搜索</Button> : (
                            <>
                                <p>在生成图库点亮爱心，或从本地上传图片。</p>
                                <Button type="primary" icon={<Upload className="size-4" />} onClick={() => fileRef.current?.click()}>上传图片</Button>
                            </>
                        )}
                    </section>
                ) : (
                    <div className="content-fade-in columns-1 gap-4 sm:columns-2 lg:columns-3 2xl:columns-4">
                        {filtered.map((item, index) => (
                            <div key={item.id} className="group relative mb-4 break-inside-avoid overflow-hidden rounded-2xl bg-secondary shadow-[var(--paper-shadow)]">
                                <button
                                    type="button"
                                    className="block w-full text-left focus-visible:outline-offset-[-3px]"
                                    onClick={() => {
                                        setPreviewIndex(index);
                                        setPreviewOpen(true);
                                    }}
                                >
                                    <ImageThumbnail src={item.url} storageKey={item.storageKey} alt={item.title} width={item.width} height={item.height} className="block h-auto w-full transition-transform duration-300 group-hover:scale-[1.025]" loading="lazy" decoding="async" />
                                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3.5 pb-3 pt-10 transition group-focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0">
                                        <span className="block truncate text-sm font-medium text-white">{item.title}</span>
                                        {item.source ? <span className="block truncate text-[11px] text-white/70">{item.source}</span> : null}
                                    </span>
                                </button>
                                <div className="absolute top-2 left-2 flex rounded-lg bg-card/95 p-0.5 transition group-focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0">
                                    <CompareButton image={item} />
                                    <MediaTransfer media={item} />
                                </div>
                                <button
                                    type="button"
                                    className="absolute right-2 top-2 inline-flex size-7 items-center justify-center rounded-md bg-black/55 text-white backdrop-blur-sm transition hover:bg-destructive group-focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0"
                                    onClick={() => {
                                        modal.confirm({
                                            title: "移出画廊？",
                                            content: "只从画廊移除，不会影响画布或素材里的原图。",
                                            okText: "移出",
                                            okButtonProps: { danger: true },
                                            cancelText: "取消",
                                            onOk: () => removeItem(item.id),
                                        });
                                    }}
                                    aria-label="移出画廊"
                                >
                                    <Trash2 className="size-3.5" />
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            <ImagePreviewModal
                open={Boolean(previewItem)}
                src={previewItem?.url}
                title={previewItem?.title}
                onClose={() => setPreviewOpen(false)}
                onPrev={filtered.length > 1 ? handlePrev : undefined}
                onNext={filtered.length > 1 ? handleNext : undefined}
                counter={filtered.length > 1 ? `${previewIndex + 1}/${filtered.length}` : undefined}
            />

            <Modal
                title="从我的素材导入"
                open={assetPickerOpen}
                onCancel={() => {
                    setAssetPickerOpen(false);
                    setSelectedAssetIds([]);
                }}
                onOk={() => void importFromAssets()}
                okText="加入画廊"
                cancelText="取消"
                destroyOnHidden
            >
                <Select
                    mode="multiple"
                    className="w-full"
                    placeholder={imageAssets.length ? "选择图片素材" : "暂无图片素材"}
                    value={selectedAssetIds}
                    onChange={setSelectedAssetIds}
                    options={imageAssets.map((asset) => ({ value: asset.id, label: asset.title, imageAsset: asset }))}
                    optionRender={({ data }) => (
                        <div className="flex items-center gap-3 py-1">
                            <ImageThumbnail src={data.imageAsset.data.dataUrl} storageKey={data.imageAsset.data.storageKey} alt="" className="size-10 rounded-lg object-cover" />
                            <span className="truncate">{data.label}</span>
                        </div>
                    )}
                    optionFilterProp="label"
                    showSearch
                />
            </Modal>
        </main>
    );
}
