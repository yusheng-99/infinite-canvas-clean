import type { StateStorage } from "zustand/middleware";

import { getWorkspaceStateItem, removeWorkspaceStateItem, setWorkspaceStateItem } from "@/lib/local-storage-client";

export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        return getWorkspaceStateItem(name);
    },
    setItem: async (name, value) => {
        if (typeof window === "undefined") return;
        await setWorkspaceStateItem(name, value);
    },
    removeItem: async (name) => {
        if (typeof window === "undefined") return;
        await removeWorkspaceStateItem(name);
    },
};
