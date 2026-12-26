import { App } from "antd";
import { nanoid } from "nanoid";
import { useLocation, useNavigate } from "react-router-dom";

import { generationMediaAvailable } from "@/lib/local-storage-client";
import { SEEDANCE_REFERENCE_LIMITS } from "@/lib/seedance-video";
import { uploadImage } from "@/services/image-storage";
import { useStudioDraftStore } from "@/stores/use-studio-draft";
import type { ReferenceImage } from "@/types/image";

export type StudioImage = { url: string; title: string; storageKey?: string; mimeType?: string; bytes?: number };
export type StudioTarget = "image" | "video" | "first";

export function useSendToStudio() {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const { message } = App.useApp();
    return async (source: StudioImage, target: StudioTarget) => {
        try {
            if (source.storageKey && !await generationMediaAvailable([source.storageKey])) return message.warning("原图不可用，请检查本地素材");
            const media = source.storageKey ? source : await uploadImage(source.url);
            const key = target === "image" ? "imageRefs" : "videoImages";
            const refs = useStudioDraftStore.getState()[key];
            const existing = refs.find((item) => item.storageKey === media.storageKey);
            if (key === "videoImages") {
                if ((media.bytes || 0) > SEEDANCE_REFERENCE_LIMITS.imageMaxBytes) return message.warning("视频参考图不能超过 30 MB");
                if (!existing && refs.length >= SEEDANCE_REFERENCE_LIMITS.images) return message.warning("视频参考图已达上限，请先移除一张");
            }
            const type = media.mimeType || "image/png";
            const image: ReferenceImage = {
                id: existing?.id || nanoid(), type, name: source.title + "." + type.split("/")[1],
                dataUrl: media.url, storageKey: media.storageKey, role: target === "first" ? "first_frame" : undefined,
            };
            const rest = refs.filter((item) => item !== existing);
            const next = target === "first" ? [image, ...rest.map((item) => ({ ...item, role: undefined }))]
                : existing ? refs.map((item) => item === existing ? image : item) : [...refs, image];
            useStudioDraftStore.setState({ [key]: next });
            const destination = key === "imageRefs" ? "/image" : "/video";
            if (pathname !== destination) navigate(destination);
            message.success(target === "first" ? "已带入视频首帧" : "已加入参考图");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "传递图片失败");
        }
    };
}
