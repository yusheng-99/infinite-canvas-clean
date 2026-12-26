import { create } from "zustand";

export type CompareImage = { url: string; title: string; storageKey?: string };

type Comparison = {
    images: CompareImage[];
    open: boolean;
};

export const useImageCompare = create<Comparison>(() => ({ images: [], open: false }));

export function comparisonKey(image: CompareImage) {
    return image.storageKey || image.url;
}

export function toggleComparison({ storageKey, url, title }: CompareImage) {
    const key = storageKey || url;
    useImageCompare.setState(({ images }) => {
        const remaining = images.filter((image) => comparisonKey(image) !== key);
        if (remaining.length < images.length) return { images: remaining, open: false };
        if (images.length === 2) return { open: true };
        return { images: [...images, { storageKey, url, title }], open: images.length === 1 };
    });
}
