import { motion, useReducedMotion } from "motion/react";
import { useLocation, useOutlet } from "react-router-dom";

import { AppTopNav } from "@/components/layout/app-top-nav";

export default function UserLayout() {
    const { pathname } = useLocation();
    const outlet = useOutlet();
    const fullBleed = /^\/canvas\/[^/]+/.test(pathname);
    const reduceMotion = useReducedMotion();

    return (
        <div className="grid h-dvh grid-cols-[auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground">
            <AppTopNav />
            <motion.div
                key={pathname}
                className={fullBleed ? "col-start-2 row-span-2 row-start-1 overflow-hidden" : "col-start-2 row-start-2 overflow-hidden"}
                initial={reduceMotion ? false : { opacity: 0, y: fullBleed ? 0 : 5 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
            >
                {outlet}
            </motion.div>
        </div>
    );
}
