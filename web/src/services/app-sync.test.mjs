import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { test } from "node:test";

registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) specifier = new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href;
    else if (specifier.startsWith(".") && !extname(specifier)) specifier = new URL(`${specifier}.ts`, context.parentURL).href;
    return nextResolve(specifier, context);
} });

const { mergeCanvasData } = await import("./app-sync.ts");
const { commitCanvasDeletion, useCanvasStore, flushCanvas, createCanvasProjects, loadCanvasIndex } = await import("../app/(user)/canvas/stores/use-canvas-store.ts");
const project = (id, updatedAt) => ({ id, updatedAt });

test("删除标记双向合并，旧远端项目不会复活，删除后的新修改仍保留", () => {
    const local = { projects: [project("kept", "2026-11-05T03:00:00Z")], deleted: [{ id: "removed", deletedAt: "2026-11-05T02:00:00Z" }] };
    const remote = { projects: [project("removed", "2026-11-05T01:00:00Z"), project("kept", "2026-11-05T01:00:00Z")], deleted: [] };
    const merged = mergeCanvasData(local, remote);
    assert.deepEqual(merged.projects.map((item) => item.id), ["kept"]);
    assert.deepEqual(mergeCanvasData(remote, local), merged);
    const edited = mergeCanvasData(local, { projects: [project("removed", "2026-11-05T04:00:00Z")], deleted: [] });
    assert.equal(edited.projects.some((item) => item.id === "removed"), true);
    assert.equal(edited.deleted.length, 0);
});

test("画布删除只提交目标的版本和删除时间，整批确认后才移出列表", async (t) => {
    const targets = [{ id: "remove", revision: "1" }];
    useCanvasStore.setState({ projects: [...targets, { id: "kept", revision: "2" }] });
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ saved: true, projects: [] }));
    await commitCanvasDeletion(targets, () => true);
    assert.deepEqual(useCanvasStore.getState().projects.map((p) => p.id), ["kept"]);
    const { changes } = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].project.id, "remove");
    assert.ok(Number.isFinite(Date.parse(changes[0].project.deletedAt)));
    assert.equal(changes[0].expected_revision, "1");
});

test("清单不可读时不保存空状态，创建前需完成读取", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ error: { message: "unavailable" } }, { status: 503 }));
    await loadCanvasIndex();
    assert.equal(useCanvasStore.getState().hydrated, false);
    await assert.rejects(createCanvasProjects([{ title: "new" }]));
    assert.equal(fetch.mock.callCount(), 1);
});

test("单画布串行保存：前一次写入期间发生的编辑使用新版本，冲突保留草稿", async (t) => {
    const id = "editing";
    const calls = [];
    let acceptFirst;
    t.mock.method(globalThis, "fetch", async (_url, options) => {
        if (!options.method) return Response.json({ project: { id, title: "a" }, summary: { id, revision: "1" } });
        const { changes } = JSON.parse(options.body);
        calls.push(changes[0]);
        if (calls.length === 1) await new Promise((resolve) => { acceptFirst = resolve; });
        if (calls.length === 3) return Response.json({ error: { message: "conflict" } }, { status: 409 });
        return Response.json({ saved: true, projects: [{ id, revision: String(calls.length + 1) }] });
    });
    const state = useCanvasStore.getState();
    await state.openProject(id, new AbortController().signal);
    state.updateProject(id, { title: "b" });
    const writing = flushCanvas(id);
    state.updateProject(id, { title: "c" });
    acceptFirst();
    await writing;
    assert.deepEqual(calls.map(({ project, expected_revision }) => [project.title, expected_revision]), [["b","1"], ["c","2"]]);
    state.updateProject(id, { title: "d" });
    await assert.rejects(flushCanvas(id));
    assert.equal(useCanvasStore.getState().saves[id], "conflict");
    assert.equal(useCanvasStore.getState().opened.title, "d");
});
