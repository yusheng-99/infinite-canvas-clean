import type { CanvasNodeData } from "../types";

export function isConnectionVisible(from: CanvasNodeData, to: CanvasNodeData, bounds: { left: number; top: number; right: number; bottom: number }) {
    const startX = from.position.x + from.width;
    const endX = to.position.x;
    const startY = from.position.y + from.height / 2;
    const endY = to.position.y + to.height / 2;
    const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
    return Math.max(startX + curvature, endX) >= bounds.left && Math.min(startX, endX - curvature) <= bounds.right && Math.max(startY, endY) >= bounds.top && Math.min(startY, endY) <= bounds.bottom;
}
