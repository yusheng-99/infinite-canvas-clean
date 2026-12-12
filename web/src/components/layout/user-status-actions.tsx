import { Settings } from "lucide-react";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

export function UserStatusActions() {
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const openConfig = useConfigStore((state) => state.openConfigDialog);
    const themeLabel = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";

    return (
        <div className="inline-flex shrink-0 items-center gap-1">
            <AnimatedThemeToggler theme={theme} onThemeChange={setTheme} className="icon-button [&_svg]:size-[18px]" aria-label={themeLabel} title={themeLabel} />
            <button type="button" className="icon-button" onClick={() => openConfig(false)} aria-label="配置与用户偏好" title="配置与用户偏好">
                <Settings className="size-[18px]" />
            </button>
        </div>
    );
}
