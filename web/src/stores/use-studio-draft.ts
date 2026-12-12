import { useCallback, type SetStateAction } from "react";
import { create } from "zustand";

import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

type Studio = "home" | "image" | "video";
type Drafts = Record<Studio, { text: string; previous?: string }> & {
    imageRefs: ReferenceImage[];
    videoImages: ReferenceImage[];
    videoClips: ReferenceVideo[];
    videoAudio: ReferenceAudio[];
};

// 仅在当前标签页内保留编辑中的内容，不把提示词和参考素材写入浏览器存储。
export const useStudioDraftStore = create<Drafts>(() => ({
    home: { text: "" },
    image: { text: "" },
    video: { text: "" },
    imageRefs: [],
    videoImages: [],
    videoClips: [],
    videoAudio: [],
}));

export function useDraftField<K extends keyof Drafts>(key: K) {
    const value = useStudioDraftStore((state) => state[key]);
    const update = useCallback((next: SetStateAction<Drafts[K]>) => {
        useStudioDraftStore.setState((state) => ({
            ...state,
            [key]: typeof next === "function" ? next(state[key]) : next,
        }));
    }, [key]);
    return [value, update] as const;
}

export function usePromptDraft(studio: Studio) {
    const [{ text: prompt, previous }, update] = useDraftField(studio);
    const setPrompt = useCallback((text: string) => update({ text }), [update]);
    const replacePrompt = useCallback((text: string) => {
        update((draft) => draft.text === text ? draft : { text, previous: draft.previous || draft.text });
    }, [update]);
    return { prompt, setPrompt, replacePrompt, undoPrompt: previous ? () => setPrompt(previous) : undefined };
}
