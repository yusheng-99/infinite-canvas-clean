import type { StateStorage } from "zustand/middleware";

import { getWorkspaceStateItem, removeWorkspaceStateItem, setWorkspaceStateItem } from "@/lib/local-storage-client";

export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        return getWorkspaceStateItem(name);
    },
    setItem: async (name, value) => {
        if (typeof window === "undefined") return;
        try {
            await setWorkspaceStateItem(name, value);
        } catch (error) {
            window.dispatchEvent(new CustomEvent("workspace-save-error", { detail: error instanceof Error ? error.message : "本地保存失败" }));
        }
    },
    removeItem: async (name) => {
        if (typeof window === "undefined") return;
        await removeWorkspaceStateItem(name);
    },
};
