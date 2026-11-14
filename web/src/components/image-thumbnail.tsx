import type { ComponentProps } from "react";
import { useImageThumbnail } from "@/hooks/use-image-thumbnail";
import { IMAGE_THUMBNAIL_MAX_EDGE } from "@/lib/image-thumbnail";

export function ImageThumbnail({ storageKey, src, displaySize = 0, ...props }: Omit<ComponentProps<"img">, "src"> & { storageKey?: string; src: string; displaySize?: number }) {
    const thumbnail = useImageThumbnail(storageKey, src);
    return <img {...props} src={displaySize > IMAGE_THUMBNAIL_MAX_EDGE ? src : thumbnail} />;
}
