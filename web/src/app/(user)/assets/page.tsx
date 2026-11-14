"use client";
import { ImageThumbnail } from "@/components/image-thumbnail";

import { Copy, Download, FileUp, FolderOutput, PencilLine, Plus, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Drawer, Empty, Form, Image, Input, Modal, Pagination, Segmented, Select, Space, Tag, Typography } from "antd";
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
        setEditingAsset(null);
        setImageDraft(null);
        setFormKind("text");
        form.setFieldsValue({ kind: "text", title: "", coverUrl: "", tags: [], source: "手动添加", note: "", content: "" });
        setIsAssetOpen(true);
    };

    const openEdit = (asset: Asset) => {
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
        const values = await form.validateFields();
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
        setIsAssetOpen(false);
    };

    const readCoverFile = async (file?: File) => {
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        form.setFieldValue("coverUrl", dataUrl);
    };

    const readImageFile = async (file?: File) => {
        if (!file || !file.type.startsWith("image/")) return;
        const image = await uploadImage(file);
        const draft = { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType };
        setImageDraft(draft);
        if (!form.getFieldValue("coverUrl")) form.setFieldValue("coverUrl", draft.dataUrl);
        if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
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
        await exportAssets(validAssets);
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
        <main className="app-page thin-scrollbar">
            <div className="app-page-container flex flex-col gap-5">
                <header className="flex flex-col gap-4 border-b border-border/70 pb-5 lg:flex-row lg:items-end lg:justify-between">
                    <div>
                        <p className="page-eyebrow">ASSET LIBRARY</p>
                        <div className="mt-2 flex items-baseline gap-3">
                            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">我的素材</h1>
                            <span className="font-mono text-xs text-muted-foreground tabular-nums">{filteredAssets.length} 项</span>
                        </div>
                        <p className="mt-1.5 text-sm text-muted-foreground">本地收纳文本片段、图片、视频和可复用节点组，随时插入画布或工作台。</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Button icon={<FolderOutput className="size-4" />} onClick={() => void exportAllAssets()}>
                            导出压缩包
                        </Button>
                        <Button icon={<FileUp className="size-4" />} onClick={() => assetInputRef.current?.click()}>
                            导入压缩包
                        </Button>
                        <Button type="primary" icon={<Plus className="size-4" />} onClick={openCreate}>
                            新增素材
                        </Button>
                    </div>
                </header>

                <div className="studio-card flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <Segmented
                        value={kindFilter}
                        options={kindOptions.map((option) => ({
                            value: option.value,
                            label: option.value === "all" ? `全部 (${validAssets.length})` : `${option.label} (${validAssets.filter((a) => a.kind === option.value).length})`,
                        }))}
                        onChange={(value) => {
                            setPage(1);
                            setKindFilter(value as AssetKind | "all");
                        }}
                    />
                    <Input
                        className="w-full sm:w-72"
                        allowClear
                        prefix={<Search className="size-3.5 text-muted-foreground" />}
                        value={keyword}
                        placeholder="搜索标题、内容、标签或来源"
                        onChange={(event) => {
                            setPage(1);
                            setKeyword(event.target.value);
                        }}
                    />
                </div>

                <div className="content-fade-in grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {visibleAssets.map((asset) => (
                        <AssetCard key={asset.id} asset={asset} onOpen={() => setPreviewAsset(asset)} onEdit={() => openEdit(asset)} onRename={() => setRenamingAsset(asset)} onCopy={copyAssetText} onDownload={downloadImage} onDelete={() => setDeletingAsset(asset)} />
                    ))}
                </div>

                {!visibleAssets.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有找到素材" className="py-20" /> : null}

                <div className="flex justify-center py-2">
                    <Pagination
                        current={page}
                        pageSize={pageSize}
                        total={filteredAssets.length}
                        showSizeChanger
                        pageSizeOptions={[10, 20, 50, 100]}
                        onChange={(nextPage, nextPageSize) => {
                            setPage(nextPage);
                            setPageSize(nextPageSize);
                        }}
                    />
                </div>
            </div>

            <Modal title={editingAsset ? "编辑素材" : "新增素材"} open={isAssetOpen} width={980} onCancel={() => setIsAssetOpen(false)} onOk={() => void saveAsset()} okText="保存" cancelText="取消" destroyOnHidden>
                <div className="grid gap-6 pt-1 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <Form form={form} layout="vertical" requiredMark={false} initialValues={{ kind: "text", tags: [] }}>
                        <Form.Item name="kind" label="类型">
                            <Select
                                options={[
                                    { label: "文本", value: "text" },
                                    { label: "图片", value: "image" },
                                ]}
                                onChange={(value) => setFormKind(value)}
                            />
                        </Form.Item>
                        <Form.Item name="title" label="标题" rules={[{ required: true, message: "请输入标题" }]}>
                            <Input size="large" placeholder="给素材起一个容易检索的名字" />
                        </Form.Item>
                        <Form.Item name="coverUrl" label="封面 URL">
                            <Space.Compact className="w-full">
                                <Input placeholder="可粘贴图片 URL，也可以上传本地封面" />
                                <Button icon={<Upload className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                    上传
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
                                        选择图片文件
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
        <article className="studio-card-hover flex h-full flex-col overflow-hidden">
            <button type="button" className="block aspect-[4/3] w-full overflow-hidden border-b border-border bg-secondary/60 text-left" onClick={onOpen}>
                {cover ? (
                    <ImageThumbnail src={cover} storageKey={asset.kind === "image" && cover === asset.data.dataUrl ? asset.data.storageKey : undefined} alt={asset.title} className="size-full object-cover" loading="lazy" decoding="async" />
                ) : (
                    <div className="flex size-full items-center justify-center p-5 text-left font-mono text-xs leading-5 text-muted-foreground">
                        <span className="line-clamp-5">{asset.kind === "text" ? asset.data.content : asset.kind === "node-group" ? summary : "暂无封面"}</span>
                    </div>
                )}
            </button>
            <button type="button" className="block w-full text-left" onClick={onOpen}>
                <div className="p-4">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <h2 className="line-clamp-1 text-sm font-semibold text-foreground">{asset.title}</h2>
                            <Typography.Text type="secondary" className="mt-1 block text-xs">
                                {asset.source || "未标注来源"}
                            </Typography.Text>
                        </div>
                        <Tag className="m-0 shrink-0 text-[11px]">{assetKindLabel(asset)}</Tag>
                    </div>
                    {asset.kind !== "text" || asset.note ? (
                        <Typography.Paragraph type="secondary" ellipsis={{ rows: 3 }} className="!mb-0 !mt-2 !text-xs !leading-5">
                            {asset.kind === "text" ? asset.note : summary}
                        </Typography.Paragraph>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-1.5">
                        {(asset.tags || []).slice(0, 3).map((tag) => (
                            <Tag key={tag} className="m-0 text-[11px]">
                                {tag}
                            </Tag>
                        ))}
                        {!asset.tags?.length ? <Tag className="m-0 text-[11px]">无标签</Tag> : null}
                    </div>
                </div>
            </button>
            <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/60 px-3.5 py-2.5">
                {asset.kind === "text" ? (
                    <Button type="primary" size="small" icon={<Copy className="size-3.5" />} onClick={() => void onCopy(asset)}>
                        复制
                    </Button>
                ) : asset.kind === "image" || asset.kind === "video" ? (
                    <Button type="primary" size="small" icon={<Download className="size-3.5" />} onClick={() => onDownload(asset)}>
                        下载
                    </Button>
                ) : (
                    <Button type="primary" size="small" onClick={onOpen}>
                        查看
                    </Button>
                )}
                <div className="flex items-center">
                    <Button type="text" size="small" onClick={onRename}>重命名</Button>
                    {asset.kind === "text" || asset.kind === "image" ? <Button type="text" size="small" icon={<PencilLine className="size-3.5" />} onClick={onEdit}>编辑</Button> : null}
                    <Button type="text" size="small" danger icon={<Trash2 className="size-3.5" />} aria-label="删除素材" title="删除" onClick={onDelete} />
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
