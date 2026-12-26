import { useEffect, useRef, useState } from "react";
import { App, Dropdown, Modal, Select } from "antd";
import { Frame, Images, PanelsTopLeft, Send, Video } from "lucide-react";
import { nanoid } from "nanoid";
import { useLocation, useNavigate } from "react-router-dom";

import { createCanvasNode, NODE_DEFAULT_SIZE } from "@/app/(user)/canvas/constants";
import { appendCanvasNode, loadCanvasIndex } from "@/app/(user)/canvas/stores/use-canvas-store";
import { useVisibleCanvasProjects } from "@/app/(user)/canvas/stores/use-canvas-ui-store";
import { CanvasNodeType } from "@/app/(user)/canvas/types";
import { fitNodeSize } from "@/app/(user)/canvas/utils/canvas-node-size";
import { captureVideoFrame } from "@/app/(user)/canvas/utils/canvas-video-frame";
import { useSendToStudio, type StudioImage } from "@/hooks/use-send-to-studio";
import { generationMediaAvailable } from "@/lib/local-storage-client";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";

type Media = StudioImage & { width: number; height: number; video?: boolean };

export function MediaTransfer({ media }: { media: Media }) {
    const { pathname } = useLocation();
    const [choosing, setChoosing] = useState(false);
    const sending = useRef(false);
    const { message } = App.useApp();
    const send = useSendToStudio();

    const sendFrame = async () => {
        if (sending.current) return;
        sending.current = true;
        try {
            const frame = await uploadImage(await captureVideoFrame(media.url, "first"));
            await send({ ...frame, title: media.title + " · 首帧" }, "image");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "截取视频首帧失败");
        } finally {
            sending.current = false;
        }
    };

    const items = [
        { key: "canvas", icon: <PanelsTopLeft className="size-4" />, label: "发送到画布…", onClick: () => setChoosing(true) },
        ...(media.video ? [
            { key: "frame", icon: <Frame className="size-4" />, label: "截取首帧用于生图", onClick: sendFrame },
        ] : [
            ...(pathname === "/image" ? [] : [{ key: "image", icon: <Images className="size-4" />, label: "用作生图参考图", onClick: () => send(media, "image") }]),
            { key: "first", icon: <Frame className="size-4" />, label: "用作视频首帧", onClick: () => send(media, "first") },
            { key: "video", icon: <Video className="size-4" />, label: "用作视频参考图", onClick: () => send(media, "video") },
        ]),
    ];
    return (
        <>
            <Dropdown trigger={["click"]} menu={{ items }}>
                <button type="button" aria-label="发送到…" title="发送到…" className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground">
                    <Send className="size-3.5" />
                </button>
            </Dropdown>
            {choosing && <CanvasDestination media={media} onClose={() => setChoosing(false)} />}
        </>
    );
}

function CanvasDestination({ media, onClose }: { media: Media; onClose: () => void }) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const projects = useVisibleCanvasProjects();
    const [id, setId] = useState("");
    const [nodeId] = useState(() => nanoid());
    const [saving, setSaving] = useState(false);
    useEffect(() => { void loadCanvasIndex(); }, []);

    const submit = async () => {
        if (saving) return;
        if (id && !projects.some((project) => project.id === id)) return message.warning("目标画布不存在，请重新选择");
        setSaving(true);
        try {
            if (media.storageKey && !await generationMediaAvailable([media.storageKey])) throw new Error("原文件不存在，未修改画布");
            const type = media.video ? CanvasNodeType.Video : CanvasNodeType.Image;
            const stored = media.storageKey ? media : media.video ? await uploadMediaFile(media.url, "video") : await uploadImage(media.url);
            const spec = NODE_DEFAULT_SIZE[type];
            const width = media.width || stored.width || spec.width;
            const height = media.height || stored.height || spec.height;
            const size = fitNodeSize(width, height, spec.width, media.video ? spec.width : spec.height);
            const node = createCanvasNode(type, { x: 0, y: 0 }, {
                content: stored.url, storageKey: stored.storageKey, naturalWidth: width, naturalHeight: height,
                bytes: stored.bytes, mimeType: stored.mimeType, status: "success", generatedAt: media.video ? undefined : Date.now(),
            });
            const projectId = await appendCanvasNode(id, {
                ...node, ...size, id: nodeId, title: media.title, position: { x: -size.width / 2, y: -size.height / 2 },
            });
            onClose();
            navigate("/canvas/" + encodeURIComponent(projectId), { state: { nodeId } });
        } catch (error) {
            message.error(error instanceof Error ? error.message : "未能确认画布是否已保存，请先核对");
        } finally {
            setSaving(false);
        }
    };

    return (
        <Modal open title="发送到画布" okText="发送并打开" onOk={submit} confirmLoading={saving}
            onCancel={() => { if (!saving) onClose(); }} cancelButtonProps={{ disabled: saving }}>
            <Select className="my-3 w-full" aria-label="目标画布" value={id} onChange={setId} disabled={saving}
                showSearch={{ optionFilterProp: "label" }} options={[
                    { label: "新建画布", value: "" },
                    ...projects.map((project) => ({ label: project.title, value: project.id })),
                ]} />
        </Modal>
    );
}
