import { INTERNAL_BASE, internalRequest } from "./builtin";

export type PoseView = { id: string; angle: string };
export type PoseGroup = {
    id: string;
    name: string;
    number: string;
    series: string;
    category: string;
    views: PoseView[];
};
export type PoseSelection = { id: string; title: string; depth: boolean; poseOnly: boolean };

export const POSE_DRAG_TYPE = "application/x-canvas-pose";

export function readPoseDrop(data: string): PoseSelection {
    const pose = JSON.parse(data);
    if (!pose || typeof pose.id !== "string" || !/^[\w-]+$/.test(pose.id) ||
        typeof pose.title !== "string" || typeof pose.depth !== "boolean" || typeof pose.poseOnly !== "boolean") {
        throw new Error("无效的动作");
    }
    return pose;
}

export function fetchPoses(signal: AbortSignal) {
    return internalRequest<{ items: PoseGroup[] }>("/poses", { signal });
}

export function poseImageUrl(id: string, depth: boolean, preview = false) {
    const variant = depth ? (preview ? "depth-preview" : "depth") : (preview ? "preview" : "original");
    return `${INTERNAL_BASE}/poses/${encodeURIComponent(id)}/${variant}`;
}
