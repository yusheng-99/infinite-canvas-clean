import { useLayoutEffect, useRef, useState } from "react";
import type { CanvasConnection, CanvasNodeData, ContextMenuState } from "../types";

export function useCanvasGraph() {
    const [nodes, setNodes] = useState<CanvasNodeData[]>([]);
    const [connections, setConnections] = useState<CanvasConnection[]>([]);
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const nodesRef = useRef(nodes);
    const connectionsRef = useRef(connections);
    const selectedNodeIdsRef = useRef(selectedNodeIds);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
    }, [nodes, connections, selectedNodeIds]);

    return {
        nodes, setNodes, nodesRef, connections, setConnections, connectionsRef, projectLoaded, setProjectLoaded,
        selectedNodeIds, setSelectedNodeIds, selectedNodeIdsRef, selectedConnectionId, setSelectedConnectionId,
        contextMenu, setContextMenu, dialogNodeId, setDialogNodeId,
    };
}

export type CanvasGraph = ReturnType<typeof useCanvasGraph>;
