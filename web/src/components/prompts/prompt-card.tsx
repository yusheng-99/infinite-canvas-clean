"use client";

import { useEffect, useState } from "react";
import { EyeOff, FileText, Star, UserRound } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatPromptTime, isNewPrompt, isRestrictedPrompt, type LibraryPrompt } from "@/services/api/prompts";

export function PromptCard({ prompt, favorite, revealed, onOpen, onFavorite, onReveal, onContributor }: { prompt: LibraryPrompt; favorite: boolean; revealed: boolean; onOpen: () => void; onFavorite: () => void; onReveal: () => void; onContributor: () => void }) {
    const [hovered, setHovered] = useState(false);
    const [imageIndex, setImageIndex] = useState(0);
    const images = prompt.images || [];
    const restricted = isRestrictedPrompt(prompt);

    useEffect(() => {
        if (!hovered || images.length < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setImageIndex(0);
        const timer = window.setInterval(() => setImageIndex((index) => (index + 1) % images.length), 1600);
        return () => window.clearInterval(timer);
    }, [hovered, images.length]);

    return (
        <article
            className="studio-card-hover group relative flex min-w-0 flex-col overflow-hidden"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            <div className="relative aspect-[4/3] overflow-hidden bg-secondary">
                {images.length ? images.map((src, index) => (
                    <img
                        key={`${src}-${index}`}
                        src={src}
                        alt={index ? "" : prompt.title}
                        loading="lazy"
                        decoding="async"
                        className={cn(
                            "absolute inset-0 size-full object-cover transition duration-500",
                            imageIndex === index ? "opacity-100" : "opacity-0",
                            restricted && !revealed && "scale-110 blur-2xl",
                        )}
                    />
                )) : <div className="grid size-full place-items-center text-muted-foreground"><FileText className="size-10" /></div>}
                <span className="absolute left-3 top-3 rounded-md bg-black/50 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-md">{prompt.sectionTitle}</span>
                {images.length > 1 && (
                    <span className="absolute bottom-2.5 right-2.5 rounded-md bg-black/50 px-2 py-1 font-mono text-[11px] text-white">{imageIndex + 1} / {images.length}</span>
                )}
                {restricted && !revealed && (
                    <button type="button" className="absolute inset-0 z-10 flex items-center justify-center bg-background/30 backdrop-blur-sm" onClick={onReveal}>
                        <span className="flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-xs text-white"><EyeOff className="size-4" />点击显示</span>
                    </button>
                )}
            </div>
            <div className="space-y-2 p-3.5">
                <div className="flex items-center gap-2">
                    <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">
                        <button type="button" className="block w-full truncate text-left after:absolute after:inset-0 hover:text-primary" onClick={onOpen}>{prompt.title}</button>
                    </h2>
                    {isNewPrompt(prompt) && <span className="shrink-0 text-[11px] text-primary">最新</span>}
                </div>
                <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">{prompt.content}</p>
                {!!prompt.tags?.length && <p className="truncate text-xs text-muted-foreground">{prompt.tags.slice(0, 3).map((tag) => `#${tag}`).join("　")}</p>}
            </div>
            <footer className="mt-auto flex items-center gap-2 px-3.5 pb-3">
                <button type="button" className="relative flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground hover:text-primary" onClick={onContributor}>
                    <UserRound className="size-3.5 shrink-0" /><span className="truncate">{prompt.contributor || "匿名贡献者"}</span>
                </button>
                <span className="shrink-0 text-[11px] text-muted-foreground">{formatPromptTime(prompt).split(" ")[0]}</span>
                <button type="button" aria-label={favorite ? "取消收藏" : "收藏"} className={cn("icon-button relative size-7", favorite && "text-amber-500")} onClick={onFavorite}>
                    <Star className={cn("size-4", favorite && "fill-current")} />
                </button>
            </footer>
        </article>
    );
}
