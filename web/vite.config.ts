import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { parseChangelog } from "./src/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            "@": resolve(webDir, "src"),
        },
    },
    define: {
        __APP_VERSION__: JSON.stringify(localVersion),
        __APP_RELEASES__: JSON.stringify(parseChangelog(localChangelog)),
    },
    server: {
        host: "127.0.0.1",
        port: 3000,
        strictPort: true,
        proxy: {
            "/api/internal": { target: "http://127.0.0.1:3001", changeOrigin: false },
            "/api/prompt-manager": {
                target: "https://prompt.vioaki.xyz",
                changeOrigin: true,
                rewrite: () => "/api/gallery",
            },
            "/api/catbox-upload": {
                target: "https://catbox.moe",
                changeOrigin: true,
                rewrite: () => "/user/api.php",
            },
            "/api/": { target: "http://127.0.0.1:3001", changeOrigin: false },
            "/v1": { target: "http://127.0.0.1:3001", changeOrigin: false },
        },
    },
});
