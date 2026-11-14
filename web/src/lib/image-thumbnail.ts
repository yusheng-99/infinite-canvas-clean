export const IMAGE_THUMBNAIL_MAX_EDGE = 768;

export function thumbnailDimensions(width: number, height: number) {
    const scale = Math.min(1, IMAGE_THUMBNAIL_MAX_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function createImageThumbnail(blob: Blob) {
    const bitmap = await createImageBitmap(blob);
    try {
        const { width, height } = thumbnailDimensions(bitmap.width, bitmap.height);
        if (width === bitmap.width && height === bitmap.height) return null;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.drawImage(bitmap, 0, 0, width, height);
        return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.86));
    } finally {
        bitmap.close();
    }
}
