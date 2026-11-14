import assert from "node:assert/strict";
import { test } from "node:test";
import { isConnectionVisible } from "./canvas-connection-visibility.ts";
import { createCanvasNodeGroup, instantiateCanvasNodeGroup } from "./canvas-node-group.ts";

const node = (id, x) => ({ id, type: "image", title: id, width: 100, height: 100, position: { x, y: 100 }, metadata: {} });

test("连线两端在屏幕外但曲线穿过视口时仍显示，完全离屏时裁掉", () => {
    const bounds = { left: 0, top: 0, right: 600, bottom: 400 };
    assert.equal(isConnectionVisible(node("from", -500), node("to", 1000), bounds), true);
    assert.equal(isConnectionVisible(node("from", -2000), node("to", -1800), bounds), false);
    assert.equal(isConnectionVisible({ ...node("from", 100), position: { x: 100, y: 600 } }, { ...node("to", 300), position: { x: 300, y: 700 } }, bounds), false);
});

test("复制节点保留外部参考和内部连线，素材节点组不引入外部引用", () => {
    const nodes = [node("reference", -200), { ...node("target", 0), metadata: { composerContent: "参考 @[node:reference]" } }, node("child", 200)];
    const edges = [{ id: "external", fromNodeId: "reference", toNodeId: "target" }, { id: "internal", fromNodeId: "target", toNodeId: "child" }];
    const group = createCanvasNodeGroup(nodes, edges, ["target", "child"]);
    const asset = instantiateCanvasNodeGroup(group, { x: 500, y: 500 });
    assert.equal(asset.connections.length, 1);
    assert.equal(asset.nodes[0].metadata.composerContent.includes("reference"), false);
    const copied = instantiateCanvasNodeGroup({ ...group, connections: edges }, { x: 500, y: 500 }, true, true);
    assert.equal(copied.connections.length, 2);
    assert.equal(copied.connections[0].fromNodeId, "reference");
    assert.equal(copied.connections[0].toNodeId, copied.nodes[0].id);
    assert.equal(copied.connections[1].fromNodeId, copied.nodes[0].id);
    assert.equal(copied.nodes[0].metadata.composerContent, "参考 @[node:reference]");
    assert.equal(nodes[1].id, "target");
});
