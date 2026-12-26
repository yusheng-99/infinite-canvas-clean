import { BookOpen, Clapperboard, FolderOpen, Heart, House, ImagePlus, Images, Workflow } from "lucide-react";

export const navigationTools = [
    { slug: "canvas", label: "我的画布", icon: Workflow },
    { slug: "image", label: "生图工作台", icon: ImagePlus },
    { slug: "video", label: "视频创作台", icon: Clapperboard },
    { slug: "assets", label: "我的素材", icon: FolderOpen },
    { slug: "generated", label: "生成图库", icon: Images },
    { slug: "gallery", label: "收藏画廊", icon: Heart },
    { slug: "prompts", label: "提示词广场", icon: BookOpen },
] as const;

export type NavigationToolSlug = (typeof navigationTools)[number]["slug"];

export const navigationGroups = [
    { label: "", tools: [{ slug: "", label: "工作台", icon: House }] },
    { label: "创作", tools: navigationTools.slice(0, 3) },
    { label: "资源", tools: navigationTools.slice(3) },
] as const;
