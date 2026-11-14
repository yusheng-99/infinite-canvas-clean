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
const { useCanvasStore } = await import("../app/(user)/canvas/stores/use-canvas-store.ts");
useCanvasStore.persist.setOptions({ storage: undefined });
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

test("画布删除操作保存删除时间并参与持久化", () => {
    useCanvasStore.getState().replaceProjects([project("remove", "2026-11-05T01:00:00Z")]);
    useCanvasStore.getState().deleteProjects(["remove"]);
    const state = useCanvasStore.getState();
    assert.equal(state.projects.length, 0);
    assert.equal(state.deletedProjects[0].id, "remove");
    assert.ok(Number.isFinite(Date.parse(state.deletedProjects[0].deletedAt)));
    assert.equal(useCanvasStore.persist.getOptions().partialize(state).deletedProjects, state.deletedProjects);
});
