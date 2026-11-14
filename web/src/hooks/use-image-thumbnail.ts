import { useEffect, useState } from "react";
import { resolveImageThumbnail } from "@/services/image-storage";

export function useImageThumbnail(storageKey: string | undefined, src: string) {
    const [preview, setPreview] = useState({ storageKey, src, url: src });
    useEffect(() => {
        let active = true;
        void resolveImageThumbnail(storageKey, src).then((url) => {
            if (active) setPreview({ storageKey, src, url });
        });
        return () => { active = false; };
    }, [storageKey, src]);
    return preview.storageKey === storageKey && preview.src === src ? preview.url : src;
}
