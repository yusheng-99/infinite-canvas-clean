import { createBrowserRouter } from "react-router-dom";

import UserLayout from "@/app/(user)/layout";
import HomePage from "@/app/(user)/page";
import NotFound from "@/app/not-found";

export const router = createBrowserRouter([
    {
        element: <UserLayout />,
        hydrateFallbackElement: <div role="status" className="grid h-dvh place-items-center bg-background text-sm text-muted-foreground">正在加载…</div>,
        children: [
            { path: "/", element: <HomePage /> },
            { path: "/canvas", lazy: async () => ({ Component: (await import("@/app/(user)/canvas/page")).default }) },
            { path: "/canvas/:id", lazy: async () => ({ Component: (await import("@/app/(user)/canvas/[id]/page")).default }) },
            { path: "/image", lazy: async () => ({ Component: (await import("@/app/(user)/image/page")).default }) },
            { path: "/video", lazy: async () => ({ Component: (await import("@/app/(user)/video/page")).default }) },
            { path: "/assets", lazy: async () => ({ Component: (await import("@/app/(user)/assets/page")).default }) },
            { path: "/generated", lazy: async () => ({ Component: (await import("@/app/(user)/generated/page")).default }) },
            { path: "/gallery", lazy: async () => ({ Component: (await import("@/app/(user)/gallery/page")).default }) },
            { path: "/prompts", lazy: async () => ({ Component: (await import("@/app/(user)/prompts/page")).default }) },
        ],
    },
    { path: "*", element: <NotFound /> },
]);
