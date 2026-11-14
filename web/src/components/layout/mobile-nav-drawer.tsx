"use client";

import { Drawer } from "antd";
import { Home } from "lucide-react";
import { Link } from "react-router-dom";

import { navigationTools, type NavigationToolSlug } from "@/constant/navigation-tools";
import { cn } from "@/lib/utils";

type MobileNavDrawerProps = {
    open: boolean;
    isHome?: boolean;
    activeToolSlug?: NavigationToolSlug;
    onClose: () => void;
};

export function MobileNavDrawer({ open, isHome, activeToolSlug, onClose }: MobileNavDrawerProps) {
    return (
        <Drawer title="无限画布" placement="left" size={272} open={open} onClose={onClose} className="md:hidden">
            <div className="space-y-1">
                <Link
                    to="/"
                    onClick={onClose}
                    className={cn(
                        "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition",
                        isHome ? "bg-accent font-semibold text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                    )}
                >
                    <Home className="size-4" />
                    <span>工作室首页</span>
                </Link>
                {navigationTools.map((tool) => {
                    const Icon = tool.icon;
                    const active = tool.slug === activeToolSlug;
                    return (
                        <Link
                            key={tool.slug}
                            to={`/${tool.slug}`}
                            onClick={onClose}
                            className={cn(
                                "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition",
                                active ? "bg-accent font-semibold text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                            )}
                        >
                            <Icon className="size-4" />
                            <span>{tool.label}</span>
                        </Link>
                    );
                })}
            </div>
        </Drawer>
    );
}
