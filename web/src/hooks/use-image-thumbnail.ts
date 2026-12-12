import { getImageThumbnailUrl } from "@/services/image-storage";

export function useImageThumbnail(storageKey: string | undefined, src: string) {
    return getImageThumbnailUrl(storageKey, src);
}
