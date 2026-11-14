import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";

const source = join(process.env.LOCALAPPDATA, "Google/Chrome/User Data/Default/IndexedDB/http_localhost_3000.indexeddb.blob");
const port = 8766;
const formats = { jpeg: "jpg", png: "png", webp: "webp", gif: "gif", avif: "avif", heif: "heif", tiff: "tif" };
const thumbnails = new Map();
let catalog;
let files = new Map();
let scanning;
sharp.concurrency(1);
sharp.cache({ memory: 32, files: 0, items: 32 });

async function scan() {
    const root = await realpath(source);
    const entries = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    const found = new Map();
    let cursor = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
        while (cursor < entries.length) {
            const entry = entries[cursor++];
            const path = join(entry.parentPath, entry.name);
            try {
                const [info, metadata] = await Promise.all([stat(path), sharp(path).metadata()]);
                if (!formats[metadata.format] || !metadata.width || !metadata.height) continue;
                const id = relative(root, path).replaceAll("\\", "/");
                found.set(id, { id, name: `${entry.name}.${formats[metadata.format]}`, format: metadata.format, width: metadata.width, height: metadata.height, bytes: info.size, modified: info.mtimeMs });
            } catch {
                // Chromium also stores non-image records here; unreadable files are omitted.
            }
        }
    }));
    files = found;
    thumbnails.clear();
    catalog = { source, scanned: entries.length, skipped: entries.length - files.size, images: [...files.values()].sort((a, b) => b.modified - a.modified) };
    console.log(`Indexed ${files.size} images; skipped ${catalog.skipped} other or unreadable files.`);
    return catalog;
}

async function getCatalog(refresh = false) {
    if (scanning) return scanning;
    if (catalog && !refresh) return catalog;
    scanning = scan().finally(() => { scanning = undefined; });
    return scanning;
}

function send(response, status, body, type = "text/plain; charset=utf-8") {
    response.writeHead(status, { "Content-Type": type });
    response.end(body);
}

const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(request.headers.host)) return send(response, 403, "仅限本机访问");
    if (request.headers["sec-fetch-site"] === "cross-site") return send(response, 403, "不接受其他网站读取图片");
    if (request.method !== "GET") return send(response, 405, "只支持读取");
    try {
        const url = new URL(request.url, `http://127.0.0.1:${port}`);
        if (url.pathname === "/") return send(response, 200, await readFile(new URL("./index.html", import.meta.url)), "text/html; charset=utf-8");
        if (url.pathname === "/api/images") return send(response, 200, JSON.stringify(await getCatalog(url.searchParams.has("refresh"))), "application/json; charset=utf-8");
        if (!["/thumbnail", "/preview", "/original"].includes(url.pathname)) return send(response, 404, "页面不存在");
        await getCatalog();
        const item = files.get(url.searchParams.get("id"));
        if (!item) return send(response, 404, "图片不存在，请刷新目录");
        const path = await realpath(join(source, item.id));
        const inside = relative(await realpath(source), path);
        if (inside.startsWith("..") || isAbsolute(inside)) return send(response, 403, "文件不在图片目录内");
        if (url.pathname === "/original") {
            const info = await stat(path);
            response.writeHead(200, {
                "Content-Type": `image/${item.format}`,
                "Content-Length": info.size,
                "Content-Disposition": `${url.searchParams.has("download") ? "attachment" : "inline"}; filename="${item.name}"`,
            });
            await pipeline(createReadStream(path), response);
            return;
        }
        const thumbnail = url.pathname === "/thumbnail";
        const size = thumbnail ? 420 : 2400;
        let buffer = thumbnail ? thumbnails.get(item.id) : undefined;
        if (!buffer) {
            buffer = await sharp(path).autoOrient().resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality: thumbnail ? 76 : 90 }).toBuffer();
            if (thumbnail) {
                if (thumbnails.size >= 240) thumbnails.delete(thumbnails.keys().next().value);
                thumbnails.set(item.id, buffer);
            }
        }
        response.setHeader("Cache-Control", "private, max-age=600");
        send(response, 200, buffer, "image/webp");
    } catch (error) {
        if (response.headersSent) return response.destroy();
        console.error(error.message);
        send(response, error.code === "ENOENT" ? 404 : 500, JSON.stringify({ error: error.code === "ENOENT" ? "图片目录或文件不存在，请确认 Chrome 的本地数据仍在原位置。" : "读取图片失败，请刷新目录后重试。" }), "application/json; charset=utf-8");
    }
});

server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `端口 ${port} 已被使用；若浏览页已启动，直接打开 http://127.0.0.1:${port}` : error.message);
    process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => console.log(`Local image viewer: http://127.0.0.1:${port}\nSource (read only): ${source}`));
