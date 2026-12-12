import { Home } from "lucide-react";
import { Link } from "react-router-dom";

export default function NotFound() {
    return (
        <main className="dot-surface grid h-dvh place-items-center p-6 text-center">
            <div>
                <p className="font-mono text-6xl font-semibold tracking-tight text-primary">404</p>
                <h1 className="mt-4 text-2xl font-semibold">找不到这个页面</h1>
                <Link to="/" className="mt-7 inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90">
                    <Home className="size-4" />返回工作台
                </Link>
            </div>
        </main>
    );
}
