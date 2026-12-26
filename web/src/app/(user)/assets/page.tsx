"use client";
import { PageSketch } from "@/components/studio-art";
import { ImageThumbnail } from "@/components/image-thumbnail";

import { Copy, Download, Ellipsis, FileUp, FolderOpen, FolderOutput, PencilLine, Plus, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Drawer, Dropdown, Form, Image, Input, Modal, Pagination, Segmented, Select, Space, Tag, Typography } from "antd";
import { saveAs } from "file-saver";

import { useCopyText } from "@/hooks/use-copy-text";
import { formatBytes, readFileAsDataUrl } from "@/lib/image-utils";
import { uploadImage } from "@/services/image-storage";
import { cn } from "@/lib/utils";
import { useAssetStore, type Asset, type AssetKind, type ImageAsset } from "@/stores/use-asset-store";
import { exportAssets, readAssetPackage } from "./asset-transfer";

type AssetFormValues = {
    kind: AssetKind;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    content?: string;
};

type ImageDraft = ImageAsset["data"] | null;

const kindOptions = [
    { label: "全部", value: "all" },
    { label: "文本", value: "text" },
    { label: "图片", value: "image" },
    { label: "视频", value: "video" },
    { label: "节点组", value: "node-group" },
];

export default function AssetsPage() {
    const { message } = App.useApp();
    const copyText = useCopyText();
    const [form] = Form.useForm<AssetFormValues>();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const assetInputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLElement>(null);
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
    const [isAssetOpen, setIsAssetOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<Asset | null>(null);
    const [renamingAsset, setRenamingAsset] = useState<Asset | null>(null);
    const [formKind, setFormKind] = useState<AssetKind>("text");
    const [imageDraft, setImageDraft] = useState<ImageDraft>(null);
    const imageTicket = useRef(0);
    const coverTicket = useRef(0);
    const autoTitle = useRef("");
    const [uploadingImage, setUploadingImage] = useState(false);
    const [uploadingCover, setUploadingCover] = useState(false);
    const cancelUploads = () => {
        imageTicket.current++;
        coverTicket.current++;
        setUploadingImage(false);
        setUploadingCover(false);
    };
    useEffect(() => () => {
        imageTicket.current++;
        coverTicket.current++;
    }, []);

    const closeAsset = () => {
        cancelUploads();
        setIsAssetOpen(false);
    };
    const coverUrl = Form.useWatch("coverUrl", form) || "";
    const title = Form.useWatch("title", form) || "";
    const tags = Form.useWatch("tags", form) || [];
    const content = Form.useWatch("content", form) || "";
    const validAssets = useMemo(() => assets.filter((asset) => asset.kind === "text" || asset.kind === "image" || asset.kind === "video" || asset.kind === "node-group"), [assets]);

    const filteredAssets = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return validAssets.filter((asset) => {
            if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
            if (!query) return true;
            return assetSearchText(asset).includes(query);
        });
    }, [validAssets, keyword, kindFilter]);

    const visibleAssets = useMemo(() => {
        const start = (page - 1) * pageSize;
        return filteredAssets.slice(start, start + pageSize);
    }, [filteredAssets, page, pageSize]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filteredAssets.length / pageSize));
        setPage((value) => Math.min(value, maxPage));
    }, [filteredAssets.length, pageSize]);

    const openCreate = () => {
        cancelUploads();
        autoTitle.current = "";
        setEditingAsset(null);
        setImageDraft(null);
        setFormKind("text");
        form.setFieldsValue({ kind: "text", title: "", coverUrl: "", tags: [], source: "手动添加", note: "", content: "" });
        setIsAssetOpen(true);
    };

    const openEdit = (asset: Asset) => {
        cancelUploads();
        autoTitle.current = "";
        setEditingAsset(asset);
        setFormKind(asset.kind);
        setImageDraft(asset.kind === "image" ? asset.data : null);
        form.setFieldsValue({
            kind: asset.kind,
            title: asset.title,
            coverUrl: asset.coverUrl,
            tags: asset.tags || [],
            source: asset.source,
            note: asset.note,
            content: asset.kind === "text" ? asset.data.content : "",
        });
        setIsAssetOpen(true);
    };

    const saveAsset = async () => {
        if (uploadingImage || uploadingCover) return;
        const imageVersion = imageTicket.current;
        const coverVersion = coverTicket.current;
        const values = await form.validateFields();
        if (imageVersion !== imageTicket.current || coverVersion !== coverTicket.current) return;
        const base = {
            title: values.title.trim(),
            coverUrl: values.coverUrl?.trim() || (values.kind === "image" && imageDraft ? imageDraft.dataUrl : ""),
            tags: values.tags || [],
            source: values.source?.trim(),
            note: values.note?.trim(),
            metadata: editingAsset?.metadata || { source: "manual" },
        };

        if (values.kind === "text") {
            const asset = { ...base, kind: "text" as const, data: { content: (values.content || "").trim() } };
            editingAsset ? updateAsset(editingAsset.id, asset) : addAsset(asset);
        } else {
            if (!imageDraft) {
                message.error("请选择图片文件");
                return;
            }
            const asset = { ...base, kind: "image" as const, data: imageDraft };
            editingAsset ? updateAsset(editingAsset.id, asset) : addAsset(asset);
        }

        message.success(editingAsset ? "素材已更新" : "素材已保存");
        closeAsset();
    };

    const readCoverFile = async (file?: File) => {
        if (!file) return;
        const ticket = ++coverTicket.current;
        setUploadingCover(true);
        try {
            const dataUrl = await readFileAsDataUrl(file);
            if (ticket === coverTicket.current) form.setFieldValue("coverUrl", dataUrl);
        } catch {
            if (ticket === coverTicket.current) message.error("封面读取失败，已保留之前的封面");
        } finally {
            if (ticket === coverTicket.current) setUploadingCover(false);
        }
    };

    const readImageFile = async (file?: File) => {
        if (!file || !file.type.startsWith("image/")) return;
        const ticket = ++imageTicket.current;
        setUploadingImage(true);
        try {
            const image = await uploadImage(file);
            if (ticket !== imageTicket.current) return;
            setImageDraft({ dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType });
            const cover = form.getFieldValue("coverUrl");
            if (!cover || cover === imageDraft?.dataUrl) form.setFieldValue("coverUrl", image.url);
            const title = form.getFieldValue("title");
            if (!title || title === autoTitle.current) {
                form.setFieldValue("title", file.name);
                autoTitle.current = file.name;
            }
        } catch {
            if (ticket === imageTicket.current) message.error(imageDraft ? "换图失败，已保留原图" : "图片上传失败，请重新选择");
        } finally {
            if (ticket === imageTicket.current) setUploadingImage(false);
        }
    };

    const copyAssetText = async (asset: Asset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, "文本已复制");
    };

    const downloadImage = (asset: Asset) => {
        if (asset.kind !== "image" && asset.kind !== "video") return;
        saveAs(asset.kind === "video" ? asset.data.url : asset.data.dataUrl, `${asset.title || "asset"}.${asset.data.mimeType.split("/")[1] || "png"}`);
    };

    const exportAllAssets = async () => {
        if (!validAssets.length) {
            message.warning("暂无素材可导出");
            return;
        }
        try {
            await exportAssets(validAssets);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材导出失败");
        }
    };

    const importAssetZip = async (file?: File) => {
        if (!file) return;
        try {
            const importedAssets = await readAssetPackage(file);
            importedAssets.forEach((asset) => {
                const payload = { ...asset } as Record<string, unknown>;
                delete payload.id;
                delete payload.createdAt;
                delete payload.updatedAt;
                addAsset(payload as Parameters<typeof addAsset>[0]);
            });
            message.success(`已导入 ${importedAssets.length} 个素材`);
        } catch {
            message.error("导入失败，请选择有效的素材压缩包");
        } finally {
            if (assetInputRef.current) assetInputRef.current.value = "";
        }
    };

    const confirmDelete = () => {
        if (!deletingAsset) return;
        removeAsset(deletingAsset.id);
        message.success("素材已删除");
        setDeletingAsset(null);
    };

    const renameAsset = (asset: Asset, title: string) => {
        const nextTitle = title.trim();
        if (!nextTitle) return;
        updateAsset(asset.id, { title: nextTitle });
        setPreviewAsset((current) => (current?.id === asset.id ? { ...current, title: nextTitle, updatedAt: new Date().toISOString() } : current));
        setRenamingAsset(null);
        message.success("素材已重命名");
    };

    return (
        <main ref={scrollRef} className="app-page thin-scrollbar">
            <div className="app-page-container flex min-h-full flex-col gap-5">
                <header className="library-toolbar">
                    <div className="w-full sm:max-w-xs">
                        <Input
                            allowClear
                            prefix={<Search className="size-4 text-muted-foreground" />}
                            value={keyword}
                            placeholder="搜索标题、内容、标签或来源"
                            onChange={(event) => { setPage(1); setKeyword(event.target.value); }}
                        />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button icon={<FolderOutput className="size-4" />} onClick={() => void exportAllAssets()}>导出压缩包</Button>
                        <Button icon={<FileUp className="size-4" />} onClick={() => assetInputRef.current?.click()}>导入压缩包</Button>
                        <Button type="primary" icon={<Plus className="size-4" />} onClick={openCreate}>新增素材</Button>
                    </div>
                </header>

                <div className="thin-scrollbar overflow-x-auto pb-1">
                    <Segmented
                        value={kindFilter}
                        options={kindOptions.map((option) => ({
                            value: option.value,
                            label: `${option.label} ${option.value === "all" ? validAssets.length : validAssets.filter((asset) => asset.kind === option.value).length}`,
                        }))}
                        onChange={(value) => {
                            setPage(1);
                            setKindFilter(value as AssetKind | "all");
                        }}
                    />
                </div>

                <div className="library-grid content-fade-in">
                    {visibleAssets.map((asset) => (
                        <AssetCard key={asset.id} asset={asset} onOpen={() => setPreviewAsset(asset)} onEdit={() => openEdit(asset)} onRename={() => setRenamingAsset(asset)} onCopy={copyAssetText} onDownload={downloadImage} onDelete={() => setDeletingAsset(asset)} />
                    ))}
                </div>

                {!visibleAssets.length && (
                    <section className="studio-well">
                        <PageSketch icon={FolderOpen} />
                        <h2 className="text-lg font-semibold text-foreground">{validAssets.length ? "没有符合条件的素材" : "素材库还是空的"}</h2>
                        {validAssets.length ? (
                            <Button onClick={() => { setKeyword(""); setKindFilter("all"); setPage(1); }}>清除筛选</Button>
                        ) : (
                            <>
                                <p>添加文字或图片，或从画布保存视频和节点组。</p>
                                <Button type="primary" icon={<Plus className="size-4" />} onClick={openCreate}>新增素材</Button>
                            </>
                        )}
                    </section>
                )}

                <div className={filteredAssets.length ? "flex justify-center py-2" : "hidden"}>
                    <Pagination
                        responsive
                        current={page}
                        pageSize={pageSize}
                        total={filteredAssets.length}
                        showSizeChanger
                        pageSizeOptions={[10, 20, 50, 100]}
                        onChange={(nextPage, nextPageSize) => {
                            setPage(nextPage);
                            setPageSize(nextPageSize);
                            scrollRef.current?.scrollTo({ top: 0 });
                        }}
                    />
                </div>
            </div>

            <Modal title={editingAsset ? "编辑素材" : "新增素材"} open={isAssetOpen} width={980} onCancel={closeAsset} okButtonProps={{ disabled: uploadingImage || uploadingCover }} onOk={() => void saveAsset()} okText="保存" cancelText="取消" destroyOnHidden>
                <div className="grid gap-6 pt-1 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <Form form={form} layout="vertical" requiredMark={false} initialValues={{ kind: "text", tags: [] }}>
                        <Form.Item name="kind" label="类型">
                            <Select
                                options={[
                                    { label: "文本", value: "text" },
                                    { label: "图片", value: "image" },
                                ]}
                                onChange={(value) => { cancelUploads(); setFormKind(value); }}
                            />
                        </Form.Item>
                        <Form.Item name="title" label="标题" rules={[{ required: true, message: "请输入标题" }]}>
                            <Input size="large" placeholder="给素材起一个容易检索的名字" />
                        </Form.Item>
                        <Form.Item label="封面 URL">
                            <Space.Compact className="w-full">
                                <Form.Item name="coverUrl" noStyle>
                                    <Input placeholder="可粘贴图片 URL，也可以上传本地封面" onChange={() => { coverTicket.current++; setUploadingCover(false); }} />
                                </Form.Item>
                                <Button icon={<Upload className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                    {uploadingCover ? "读取中…" : "上传"}
                                </Button>
                            </Space.Compact>
                        </Form.Item>
                        <Form.Item name="tags" label="标签">
                            <Select mode="tags" tokenSeparators={[",", "，"]} placeholder="输入标签后回车" />
                        </Form.Item>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Form.Item name="source" label="来源">
                                <Input placeholder="手动添加 / 画布" />
                            </Form.Item>
                            <Form.Item name="note" label="备注">
                                <Input placeholder="可选" />
                            </Form.Item>
                        </div>
                        {formKind === "text" ? (
                            <Form.Item name="content" label="文本内容" rules={[{ required: true, message: "请输入文本内容" }]}>
                                <Input.TextArea rows={8} placeholder="保存提示词、说明文案、参考描述等文本素材" />
                            </Form.Item>
                        ) : (
                            <Form.Item label="图片内容" required>
                                <div className="rounded-lg border border-dashed border-border p-4">
                                    <Button icon={<Upload className="size-4" />} onClick={() => imageInputRef.current?.click()}>
                                        {uploadingImage ? "上传中，可重新选择" : "选择图片文件"}
                                    </Button>
                                    {imageDraft ? (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {imageDraft.width}x{imageDraft.height} · {formatBytes(imageDraft.bytes)}
                                        </Typography.Text>
                                    ) : (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            未选择图片
                                        </Typography.Text>
                                    )}
                                </div>
                            </Form.Item>
                        )}
                    </Form>
                    <div className="rounded-xl border border-border bg-secondary/40 p-4">
                        <Typography.Text strong>预览</Typography.Text>
                        <div className="mt-3 overflow-hidden rounded-lg border border-border bg-card">
                            {coverUrl || imageDraft?.dataUrl ? (
                                <img src={coverUrl || imageDraft?.dataUrl} alt="" className="aspect-[4/3] w-full object-cover" />
                            ) : (
                                <div className="flex aspect-[4/3] items-center justify-center bg-secondary p-5 text-center text-sm text-muted-foreground">{content || "暂无封面"}</div>
                            )}
                            <div className="p-4">
                                <Typography.Text strong ellipsis className="block">
                                    {title || "未命名素材"}
                                </Typography.Text>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {tags.length ? (
                                        tags.map((tag) => (
                                            <Tag key={tag} className="m-0">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <Tag className="m-0">未打标签</Tag>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readCoverFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readImageFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
            </Modal>

            <AssetDrawer asset={previewAsset} onClose={() => setPreviewAsset(null)} onRename={(asset) => setRenamingAsset(asset)} onEdit={(asset) => { setPreviewAsset(null); openEdit(asset); }} onCopy={copyAssetText} onDownload={downloadImage} />
            <RenameAssetModal asset={renamingAsset} onClose={() => setRenamingAsset(null)} onRename={renameAsset} />

            <input ref={assetInputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importAssetZip(event.target.files?.[0])} />

            <Modal title="删除素材" open={Boolean(deletingAsset)} onCancel={() => setDeletingAsset(null)} onOk={confirmDelete} okText="删除" okButtonProps={{ danger: true }} cancelText="取消">
                确定删除「{deletingAsset?.title}」吗？删除后会从我的素材中移除。
            </Modal>
        </main>
    );
}

function AssetCard({ asset, onOpen, onEdit, onRename, onCopy, onDownload, onDelete }: { asset: Asset; onOpen: () => void; onEdit: () => void; onRename: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void; onDelete: () => void }) {
    const cover = asset.coverUrl || (asset.kind === "image" ? asset.data.dataUrl : "");
    const summary = assetSummary(asset);
    return (
        <article className="studio-card-hover group flex h-full min-w-0 flex-col overflow-hidden">
            <button type="button" className="relative block w-full text-left focus-visible:outline-offset-[-3px]" onClick={onOpen}>
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-secondary/60">
                    {cover ? (
                        <ImageThumbnail src={cover} storageKey={asset.kind === "image" && cover === asset.data.dataUrl ? asset.data.storageKey : undefined} alt="" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" loading="lazy" decoding="async" />
                    ) : asset.kind === "video" ? (
                        <video src={asset.data.url} className="size-full object-cover" muted preload="metadata" />
                    ) : (
                        <div className={cn("flex size-full items-center p-5 pt-10 text-[13px] leading-6 text-muted-foreground", asset.kind === "node-group" && "dot-surface justify-center bg-accent/30")}>
                            <span className="line-clamp-4 whitespace-pre-wrap break-words">{asset.kind === "text" ? asset.data.content : summary}</span>
                        </div>
                    )}
                    <span className="absolute left-2.5 top-2.5 rounded-md bg-card/90 px-2 py-1 text-[11px] text-foreground backdrop-blur">{assetKindLabel(asset)}</span>
                </div>
                <div className="space-y-1 px-3.5 pt-3">
                    <h2 className="truncate text-sm font-semibold">{asset.title}</h2>
                    {asset.source && <p className="truncate text-xs text-muted-foreground">{asset.source}</p>}
                    {asset.kind === "text" ? asset.note && <p className="line-clamp-2 text-xs text-muted-foreground">{asset.note}</p> : <p className="truncate text-xs text-muted-foreground">{summary}</p>}
                    {!!asset.tags?.length && (
                        <div className="flex gap-1.5 overflow-hidden pt-1.5">
                            {asset.tags.slice(0, 3).map((tag) => <span key={tag} className="truncate rounded-md bg-secondary px-1.5 py-1 text-[11px] text-muted-foreground">#{tag}</span>)}
                        </div>
                    )}
                </div>
            </button>
            <div className="mt-auto flex items-center justify-between gap-2 px-3 py-2">
                {asset.kind === "text" ? (
                    <Button type="text" size="small" icon={<Copy className="size-3.5" />} onClick={() => void onCopy(asset)}>复制</Button>
                ) : asset.kind === "node-group" ? (
                    <Button type="text" size="small" onClick={onOpen}>查看节点组</Button>
                ) : (
                    <Button type="text" size="small" icon={<Download className="size-3.5" />} onClick={() => onDownload(asset)}>下载</Button>
                )}
                <div className="flex items-center gap-1">
                    {(asset.kind === "text" || asset.kind === "image") && (
                        <Button type="text" size="small" icon={<PencilLine className="size-3.5" />} onClick={onEdit}>编辑</Button>
                    )}
                    <Dropdown trigger={["click"]} menu={{ items: [
                        { key: "rename", label: "重命名", icon: <PencilLine className="size-4" />, onClick: onRename },
                        { key: "delete", label: "删除素材", icon: <Trash2 className="size-4" />, onClick: onDelete, danger: true },
                    ] }}>
                        <button type="button" className="icon-button size-8" aria-label={`${asset.title} 的更多操作`}><Ellipsis className="size-4" /></button>
                    </Dropdown>
                </div>
            </div>
        </article>
    );
}

function AssetDrawer({ asset, onClose, onRename, onEdit, onCopy, onDownload }: { asset: Asset | null; onClose: () => void; onRename: (asset: Asset) => void; onEdit: (asset: Asset) => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void }) {
    const cover = asset ? asset.coverUrl || (asset.kind === "image" ? asset.data.dataUrl : "") : "";
    return (
        <Drawer title="素材详情" open={Boolean(asset)} size="large" onClose={onClose}>
            {asset ? (
                <div className="space-y-5">
                    {cover ? (
                        <Image src={cover} alt={asset.title} className="rounded-lg" />
                    ) : (
                        <div className="rounded-lg border border-border bg-secondary/50 p-5 text-sm leading-6 text-foreground">{asset.kind === "text" ? asset.data.content : asset.kind === "node-group" ? assetSummary(asset) : "暂无封面"}</div>
                    )}
                    <div>
                        <Typography.Title level={4} className="!mb-2">
                            {asset.title}
                        </Typography.Title>
                        <Space size={[4, 4]} wrap>
                            <Tag>{assetKindLabel(asset)}</Tag>
                            {(asset.tags || []).map((tag) => (
                                <Tag key={tag}>{tag}</Tag>
                            ))}
                        </Space>
                    </div>
                    <div className="rounded-lg border border-border p-4">
                        <Typography.Text type="secondary" className="block text-xs">
                            内容
                        </Typography.Text>
                        {asset.kind === "text" ? (
                            <Typography.Paragraph className="mt-2 whitespace-pre-wrap">{asset.data.content}</Typography.Paragraph>
                        ) : asset.kind === "video" ? (
                            <video src={asset.data.url} controls className="mt-2 aspect-video w-full rounded-lg bg-black" />
                        ) : asset.kind === "node-group" ? (
                            <Typography.Text className="mt-2 block">{assetSummary(asset)}</Typography.Text>
                        ) : (
                            <Typography.Text className="mt-2 block">
                                {asset.data.width}x{asset.data.height} · {formatBytes(asset.data.bytes)} · {asset.data.mimeType}
                            </Typography.Text>
                        )}
                    </div>
                    {asset.note ? (
                        <div>
                            <Typography.Text type="secondary">备注</Typography.Text>
                            <Typography.Paragraph className="mt-1">{asset.note}</Typography.Paragraph>
                        </div>
                    ) : null}
                    {getAssetPrompt(asset) ? (
                        <div className="rounded-lg border border-border p-4">
                            <Typography.Text type="secondary" className="block text-xs">
                                完整提示词
                            </Typography.Text>
                            <Typography.Paragraph className="!mb-0 !mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-sm leading-6">{getAssetPrompt(asset)}</Typography.Paragraph>
                        </div>
                    ) : null}
                    <Space>
                        <Button icon={<PencilLine className="size-4" />} onClick={() => onRename(asset)}>
                            重命名
                        </Button>
                        {asset.kind === "text" ? (
                            <Button icon={<PencilLine className="size-4" />} onClick={() => onEdit(asset)}>
                                编辑内容
                            </Button>
                        ) : null}
                        {asset.kind === "text" ? (
                            <Button type="primary" icon={<Copy className="size-4" />} onClick={() => onCopy(asset)}>
                                复制文本
                            </Button>
                        ) : null}
                        {asset.kind === "image" || asset.kind === "video" ? (
                            <Button type="primary" icon={<Download className="size-4" />} onClick={() => onDownload(asset)}>
                                {asset.kind === "video" ? "下载视频" : "下载图片"}
                            </Button>
                        ) : null}
                    </Space>
                </div>
            ) : null}
        </Drawer>
    );
}

function RenameAssetModal({ asset, onClose, onRename }: { asset: Asset | null; onClose: () => void; onRename: (asset: Asset, title: string) => void }) {
    const [title, setTitle] = useState("");

    useEffect(() => {
        setTitle(asset?.title || "");
    }, [asset]);

    const nextTitle = title.trim();
    return (
        <Modal
            title="重命名素材"
            open={Boolean(asset)}
            onCancel={onClose}
            onOk={() => {
                if (asset) onRename(asset, title);
            }}
            okText="保存"
            cancelText="取消"
            okButtonProps={{ disabled: !nextTitle || nextTitle === asset?.title }}
            destroyOnHidden
        >
            <Input
                autoFocus
                value={title}
                placeholder="输入新的素材名称"
                maxLength={80}
                showCount
                onChange={(event) => setTitle(event.target.value)}
                onPressEnter={() => {
                    if (asset && nextTitle && nextTitle !== asset.title) onRename(asset, title);
                }}
            />
        </Modal>
    );
}

function assetSummary(asset: Asset) {
    if (asset.kind === "text") return asset.data.content;
    if (asset.kind === "node-group") return `${asset.data.nodes.length} 个节点 · ${asset.data.connections.length} 条连线`;
    return `${asset.data.width}x${asset.data.height} · ${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}`;
}

function assetSearchText(asset: Asset) {
    const content = asset.kind === "text" ? asset.data.content : asset.kind === "node-group" ? asset.data.nodes.map((node) => [node.title, node.metadata?.content, node.metadata?.composerContent, node.metadata?.prompt].filter(Boolean).join(" ")).join(" ") : asset.data.mimeType;
    return [asset.title, asset.source || "", asset.note || "", (asset.tags || []).join(" "), getAssetPrompt(asset), content].join(" ").toLowerCase();
}

function assetKindLabel(asset: Asset) {
    return asset.kind === "image" ? "图片" : asset.kind === "video" ? "视频" : asset.kind === "node-group" ? "节点组" : "文本";
}

function getAssetPrompt(asset: Asset) {
    const metadata = asset.metadata || {};
    return stringValue(metadata.prompt) || stringValue(metadata.fullPrompt) || stringValue(metadata.composerContent) || stringValue(metadata.generationPrompt);
}

function stringValue(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
