import { create } from "zustand";
import { internalRequest, syncBuiltinModels } from "@/services/api/builtin";

export const useBuiltinStore = create<{ reachable: boolean; check: () => Promise<void> }>((set) => ({
    reachable: false,
    check: async () => {
        try {
            await internalRequest("/health");
            set({ reachable: true });
            await syncBuiltinModels();
        } catch { set({ reachable: false }); }
    },
}));
