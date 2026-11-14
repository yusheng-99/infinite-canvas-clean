import { Home } from "lucide-react";
import { Link } from "react-router-dom";

export default function NotFound() {
    return (
        <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
            <main className="flex h-full min-h-0 items-center justify-center overflow-y-auto bg-background bg-[radial-gradient(var(--border)_1px,transparent_1px)] px-6 py-10 text-foreground [background-size:18px_18px]">
                <section className="studio-card w-full max-w-md p-8 text-center shadow-sm">
                    <div className="mx-auto mb-5 flex size-14 items-center justify-center rounded-xl border border-border bg-secondary font-mono text-xl font-semibold text-foreground tabular-nums">404</div>
                    <span className="page-eyebrow justify-center">NOT FOUND</span>
                    <h1 className="mt-2 text-2xl font-semibold tracking-tight">页面不存在</h1>
                    <p className="mt-2.5 text-sm leading-6 text-muted-foreground">这个地址没有对应的页面，可能已经移动或被合并到其他入口。</p>
                    <div className="mt-7 flex flex-wrap justify-center gap-3">
                        <Link to="/" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90">
                            <Home className="size-4" />
                            返回首页
                        </Link>
                    </div>
                </section>
            </main>
        </div>
    );
}
