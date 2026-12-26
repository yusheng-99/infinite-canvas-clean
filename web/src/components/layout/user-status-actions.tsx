import { lazy, Suspense, useState } from "react";
import { Drawer, Spin } from "antd";
import { ListChecks, Settings } from "lucide-react";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

const TaskCenter = lazy(() => import("./task-center"));

export function UserStatusActions() {
    const [tasksOpen, setTasksOpen] = useState(false);
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const openConfig = useConfigStore((state) => state.openConfigDialog);
    const themeLabel = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";

    return (
        <div className="inline-flex shrink-0 items-center gap-1">
            <button type="button" className="icon-button" onClick={() => setTasksOpen(true)} aria-label="任务中心" title="任务中心">
                <ListChecks className="size-[18px]" />
            </button>
            <Drawer title="任务中心" open={tasksOpen} onClose={() => setTasksOpen(false)} size="min(460px, 100vw)" destroyOnHidden>
                <Suspense fallback={<Spin />}>
                    <TaskCenter onClose={() => setTasksOpen(false)} />
                </Suspense>
            </Drawer>
            <AnimatedThemeToggler theme={theme} onThemeChange={setTheme} className="icon-button [&_svg]:size-[18px]" aria-label={themeLabel} title={themeLabel} />
            <button type="button" className="icon-button" onClick={() => openConfig(false)} aria-label="配置与用户偏好" title="配置与用户偏好">
                <Settings className="size-[18px]" />
            </button>
        </div>
    );
}
