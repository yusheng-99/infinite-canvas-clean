import type { CanvasConnection, CanvasNodeData, CanvasNodeGroupData, CanvasNodeMetadata, Position } from "../types";

export function createCanvasNodeGroup(nodes: CanvasNodeData[], connections: CanvasConnection[], selectedIds: Iterable<string>): CanvasNodeGroupData {
    const ids = new Set(selectedIds);
    let changed = true;
    while (changed) {
        changed = false;
        nodes.forEach((node) => {
            if (!ids.has(node.id)) return;
            [node.metadata?.batchRootId, ...(node.metadata?.batchChildIds || [])].forEach((id) => {
                if (id && !ids.has(id)) {
                    ids.add(id);
                    changed = true;
                }
            });
            if (node.type === "group") nodes.filter((child) => child.metadata?.groupId === node.id).forEach((child) => {
                if (!ids.has(child.id)) { ids.add(child.id); changed = true; }
            });
        });
    }

    const selectedNodes = nodes.filter((node) => ids.has(node.id));
    if (!selectedNodes.length) return { nodes: [], connections: [] };
    const left = Math.min(...selectedNodes.map((node) => node.position.x));
    const top = Math.min(...selectedNodes.map((node) => node.position.y));

    return {
        nodes: selectedNodes.map((node) => {
            const copy = structuredClone(node);
            copy.position = { x: node.position.x - left, y: node.position.y - top };
            return copy;
        }),
        connections: connections.filter((connection) => ids.has(connection.fromNodeId) && ids.has(connection.toNodeId)).map((connection) => structuredClone(connection)),
    };
}

export function instantiateCanvasNodeGroup(group: CanvasNodeGroupData, center: Position, copyTitle = false, preserveExternalReferences = false): CanvasNodeGroupData {
    if (!group.nodes.length) return { nodes: [], connections: [] };
    const bounds = group.nodes.reduce(
        (result, node) => ({
            left: Math.min(result.left, node.position.x),
            top: Math.min(result.top, node.position.y),
            right: Math.max(result.right, node.position.x + node.width),
            bottom: Math.max(result.bottom, node.position.y + node.height),
        }),
        { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
    const dx = center.x - (bounds.left + bounds.right) / 2;
    const dy = center.y - (bounds.top + bounds.bottom) / 2;
    const stamp = Date.now();
    const idMap = new Map(group.nodes.map((node, index) => [node.id, `${node.type}-${stamp}-${index}-${Math.random().toString(36).slice(2, 7)}`]));
    const nodes = group.nodes.map((source) => {
        const node = structuredClone(source);
        node.id = idMap.get(source.id)!;
        node.title = copyTitle && !source.title.endsWith(" Copy") ? `${source.title} Copy` : source.title;
        node.position = { x: source.position.x + dx, y: source.position.y + dy };
        node.metadata = remapMetadata(source.metadata, idMap, preserveExternalReferences);
        return node;
    });
    const connections = group.connections.flatMap((source, index) => {
        const fromNodeId = idMap.get(source.fromNodeId) || (preserveExternalReferences ? source.fromNodeId : undefined);
        const toNodeId = idMap.get(source.toNodeId);
        return fromNodeId && toNodeId ? [{ ...structuredClone(source), id: `conn-${stamp}-${index}-${Math.random().toString(36).slice(2, 7)}`, fromNodeId, toNodeId }] : [];
    });
    return { nodes, connections };
}

function remapMetadata(metadata: CanvasNodeMetadata | undefined, idMap: Map<string, string>, preserveExternalReferences: boolean) {
    if (!metadata) return undefined;
    const next = structuredClone(metadata);
    remapId(next, "batchRootId", idMap);
    remapId(next, "primaryImageId", idMap);
    remapId(next, "upstreamEditSourceId", idMap);
    remapId(next, "groupId", idMap);
    delete next.videoTask;
    delete next.imageTask;
    if (next.batchChildIds) next.batchChildIds = next.batchChildIds.flatMap((id) => (idMap.has(id) ? [idMap.get(id)!] : []));
    if (next.composerContent) next.composerContent = next.composerContent.replace(/@\[node:([^\]]+)\]/g, (_token, id: string) => (idMap.has(id) ? `@[node:${idMap.get(id)}]` : preserveExternalReferences ? `@[node:${id}]` : ""));
    if (next.status === "loading" || next.status === "error" || next.isRetrying) {
        next.status = "idle";
        delete next.errorDetails;
        delete next.retryCount;
        delete next.isRetrying;
        delete next.retryMessage;
    }
    return next;
}

function remapId(metadata: CanvasNodeMetadata, key: "batchRootId" | "primaryImageId" | "upstreamEditSourceId" | "groupId", idMap: Map<string, string>) {
    const id = metadata[key];
    if (!id) return;
    const mapped = idMap.get(id);
    if (mapped) metadata[key] = mapped;
    else delete metadata[key];
}

export function groupCanvasSelection(nodes: CanvasNodeData[], selectedIds: Set<string>, id: string): CanvasNodeData[] {
    const selected = nodes.filter((node) => selectedIds.has(node.id));
    if (selected.length < 2 || selected.some((node) => node.type === "group")) throw new Error("请选择至少两个普通节点打组");
    const ids = new Set(selected.flatMap((node) => [node.id, ...(node.metadata?.batchChildIds || [])]));
    const children = nodes.filter((node) => ids.has(node.id));
    const left = Math.min(...children.map((node) => node.position.x)) - 32;
    const top = Math.min(...children.map((node) => node.position.y)) - 48;
    const group: CanvasNodeData = { id, type: "group" as CanvasNodeData["type"], title: "组", position: { x: left, y: top }, width: Math.max(...children.map((node) => node.position.x + node.width)) - left + 32, height: Math.max(...children.map((node) => node.position.y + node.height)) - top + 32, metadata: {} };
    return [group, ...nodes.map((node) => ids.has(node.id) ? { ...node, metadata: { ...node.metadata, groupId: id } } : node)];
}

export function ungroupCanvasNodes(nodes: CanvasNodeData[], connections: CanvasConnection[], groupId: string): CanvasNodeGroupData {
    const children = nodes.filter((node) => node.metadata?.groupId === groupId);
    const references = children.filter((node) => node.type === "text" ? node.metadata?.content || node.metadata?.prompt : ["image", "video", "audio"].includes(node.type) && node.metadata?.content);
    const edges = connections.flatMap((edge) => edge.toNodeId === groupId ? [] : edge.fromNodeId === groupId ? references.map((node) => ({ ...edge, id: `${edge.id}:${node.id}`, fromNodeId: node.id })) : [edge]);
    return { nodes: nodes.filter((node) => node.id !== groupId).map((node) => node.metadata?.groupId === groupId ? { ...node, metadata: { ...node.metadata, groupId: undefined } } : node), connections: [...new Map(edges.map((edge) => [`${edge.fromNodeId}:${edge.toNodeId}`, edge])).values()] };
}
