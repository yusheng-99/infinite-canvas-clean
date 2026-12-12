"use client";

import { useMemo } from "react";
import { Group, ImageIcon, Music2, Settings2, Shapes, Text, Video } from "lucide-react";

import { SearchPalette, type SearchItem } from "@/components/layout/search-palette";
import { getNodeSpec } from "../constants";
import { CanvasNodeType, type CanvasNodeData } from "../types";

const icons = {
    [CanvasNodeType.Text]: Text,
    [CanvasNodeType.Image]: ImageIcon,
    [CanvasNodeType.Video]: Video,
    [CanvasNodeType.Audio]: Music2,
    [CanvasNodeType.Config]: Settings2,
    [CanvasNodeType.Group]: Group,
};

type NodeSearchProps = {
    nodes: CanvasNodeData[];
    hidden: Set<string>;
    onPick: (node: CanvasNodeData) => void;
    onClose: () => void;
};

export function CanvasNodeSearch({ nodes, hidden, onPick, onClose }: NodeSearchProps) {
    const items = useMemo<SearchItem[]>(() => nodes.filter((node) => !hidden.has(node.id)).map((node, index) => {
        const Icon = icons[node.type] ?? Shapes;
        const type = getNodeSpec(node.type)?.title || "节点";
        const { content, prompt, composerContent } = node.metadata || {};
        // 只读取文本节点的正文，避免把图片、音视频文件本身当成搜索内容。
        const fields = [node.type === CanvasNodeType.Text ? content : null, composerContent, prompt].filter((value) => typeof value === "string" && value);
        return {
            id: node.id,
            group: "当前画布",
            label: node.title || type,
            detail: [...new Set(fields)].join(" · "),
            hint: `${type} · ${index + 1}`,
            icon: <Icon className="size-4" />,
            action: () => onPick(node),
        };
    }), [hidden, nodes, onPick]);

    return <SearchPalette items={items} placeholder="搜索节点名、文字或提示词" onClose={onClose} />;
}
