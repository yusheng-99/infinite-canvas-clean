import { create } from "zustand";
import { controlFireflyBrowser, fireflyWebStatus, syncBuiltinModels, type FireflyBrowserAction, type FireflyWebStatus } from "@/services/api/builtin";

const reminderKey = "studio:firefly-login-reminder";
type LoginReminder = "on" | "off" | "dismissed";

function readReminder(): LoginReminder {
    try {
        const saved = window.localStorage.getItem(reminderKey);
        return saved === "off" || saved === "dismissed" ? saved : "on";
    } catch {
        return "on";
    }
}

type BuiltinState = {
    reachable: boolean;
    webPending: boolean;
    web?: FireflyWebStatus;
    loginReminder: LoginReminder;
    setLoginReminder: (value: LoginReminder) => void;
    refreshWeb: (action?: FireflyBrowserAction) => Promise<void>;
    check: () => Promise<void>;
};

let lastRequest = 0;

export const useBuiltinStore = create<BuiltinState>((set, get) => ({
    reachable: false,
    webPending: false,
    loginReminder: readReminder(),
    setLoginReminder: (value) => {
        set({ loginReminder: value });
        try {
            window.localStorage.setItem(reminderKey, value);
        } catch {
            // 浏览器禁用本地存储时，开关和关闭操作仍对当前页面生效。
        }
    },
    refreshWeb: async (action) => {
        const request = ++lastRequest;
        try {
            const web = await (action ? controlFireflyBrowser(action) : fireflyWebStatus());
            if (request !== lastRequest) return;
            set({ web, reachable: true, webPending: web.enabled && !web.ready });
            if (web.browser?.enabled && web.ready && get().loginReminder === "dismissed") {
                get().setLoginReminder("on");
            }
        } catch (error) {
            if (!action && request === lastRequest) set({ reachable: false });
            throw error;
        }
    },
    check: async () => {
        try {
            await get().refreshWeb();
            await syncBuiltinModels();
        } catch {
            set({ reachable: false, webPending: false });
        }
    },
}));

export function syncLoginReminder(event: StorageEvent) {
    if (event.key === reminderKey || event.key === null) useBuiltinStore.setState({ loginReminder: readReminder() });
}
