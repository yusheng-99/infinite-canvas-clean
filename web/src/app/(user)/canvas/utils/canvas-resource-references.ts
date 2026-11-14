import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { seedanceReferenceLabel } from "@/lib/seedance-video";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../types";

export type CanvasResourceKind = "image" | "video" | "audio" | "text";

export type CanvasResourceReference = {
    id: string;
    nodeId: string;
    kind: CanvasResourceKind;
    label: string;
    title: string;
    previewUrl?: string;
    storageKey?: string;
    text?: string;
    active: boolean;
    sourceNodeId?: string;
    targetNodeId?: string;
};

export function buildNodeMentionReferences(node: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return labelResourceNodes(getMentionResourceNodes(node.id, nodes, connections), true);
}

export function getMentionResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const configInputs = getConnectedConfigResourceNodes(nodeId, nodes, connections);
    if (configInputs.length) return configInputs;
    const ownInputs = getContextResourceNodes(nodeId, nodes, connections);
    if (ownInputs.length) return ownInputs;
    const node = nodes.find((item) => item.id === nodeId);
    return node && isResourceNode(node) ? [node] : [];
}

export function getGenerationResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const configInputs = getConnectedConfigResourceNodes(nodeId, nodes, connections);
    if (configInputs.length) return configInputs;
    const ownInputs = getContextResourceNodes(nodeId, nodes, connections);
    if (ownInputs.length) return ownInputs;
    return [];
}

function getContextResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return [...new Map(connections
        .filter((connection) => connection.toNodeId === nodeId)
        .map((connection) => nodes.find((node) => node.id === connection.fromNodeId))
        .flatMap((node) => node ? expandResourceNode(node, nodes) : [])
        .filter((node) => node.id !== nodeId)
        .map((node) => [node.id, node] as const)).values()];
}

export function expandResourceNode(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    return (node.type === CanvasNodeType.Group ? nodes.filter((child) => child.metadata?.groupId === node.id) : [node]).filter(isResourceNode);
}

export function buildConnectedReferences(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const targetNodeId = referenceInputNodeId(nodeId, nodes, connections);
    const sources = connections.filter((connection) => connection.toNodeId === targetNodeId);
    const inputs = sources.flatMap((connection) => {
        const source = nodes.find((node) => node.id === connection.fromNodeId);
        return source ? expandResourceNode(source, nodes).filter((node) => node.id !== nodeId).map((node) => ({ node, sourceNodeId: source.id })) : [];
    });
    const labels = labelResourceNodes([...new Map(inputs.map(({ node }) => [node.id, node])).values()], true);
    return inputs.flatMap(({ node, sourceNodeId }) => {
        const reference = labels.find((item) => item.nodeId === node.id);
        return reference ? [{ ...reference, id: `${sourceNodeId}:${node.id}`, sourceNodeId, targetNodeId }] : [];
    });
}

export function referenceInputNodeId(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    return connections.find((connection) => connection.fromNodeId === nodeId && nodes.find((node) => node.id === connection.toNodeId)?.type === CanvasNodeType.Config)?.toNodeId || nodeId;
}

function getConnectedConfigResourceNodes(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const targetId = referenceInputNodeId(nodeId, nodes, connections);
    return targetId === nodeId ? [] : getContextResourceNodes(targetId, nodes, connections).filter((node) => node.id !== nodeId);
}

function labelResourceNodes(nodes: CanvasNodeData[], active: boolean) {
    const counts: Record<CanvasResourceKind, number> = { image: 0, video: 0, audio: 0, text: 0 };
    return nodes.flatMap((node): CanvasResourceReference[] => {
        const kind = resourceKind(node);
        if (!kind) return [];
        const index = counts[kind]++;
        const label = labelForKind(kind, index);
        return [
            {
                id: node.id,
                nodeId: node.id,
                kind,
                label,
                title: node.title || label,
                previewUrl: node.metadata?.content,
                storageKey: node.metadata?.storageKey,
                text: node.type === CanvasNodeType.Text ? node.metadata?.content || node.metadata?.prompt : undefined,
                active,
            },
        ];
    });
}

function labelForKind(kind: CanvasResourceKind, index: number) {
    if (kind === "image") return imageReferenceLabel(index);
    if (kind === "video") return seedanceReferenceLabel("video", index);
    if (kind === "audio") return seedanceReferenceLabel("audio", index);
    return `文本${index + 1}`;
}

function isResourceNode(node: CanvasNodeData) {
    return Boolean(resourceKind(node));
}

function resourceKind(node: CanvasNodeData): CanvasResourceKind | null {
    if (node.type === CanvasNodeType.Image && node.metadata?.content) return "image";
    if (node.type === CanvasNodeType.Video && node.metadata?.content) return "video";
    if (node.type === CanvasNodeType.Audio && node.metadata?.content) return "audio";
    if (node.type === CanvasNodeType.Text && (node.metadata?.content || node.metadata?.prompt)) return "text";
    return null;
}
