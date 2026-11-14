export type CanvasColorTheme = "light" | "dark";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

export const canvasThemes = {
    light: {
        canvas: {
            background: "#f6f7f9",
            dot: "rgba(18,21,28,.18)",
            line: "rgba(18,21,28,.07)",
            selectionStroke: "#1f5ae0",
            selectionFill: "rgba(31,90,224,.08)",
        },
        node: {
            label: "#4b5565",
            fill: "#eff1f5",
            panel: "#ffffff",
            stroke: "#dfe3ea",
            shadow: "0 4px 16px rgba(12,15,22,.06), 0 1px 3px rgba(12,15,22,.04)",
            activeStroke: "#1f5ae0",
            placeholder: "#8c95a4",
            text: "#12151c",
            muted: "#667085",
            faint: "#9ca3b4",
        },
        toolbar: {
            panel: "rgba(255,255,255,.94)",
            border: "#dfe3ea",
            item: "#3e4656",
            itemHover: "#f1f4f9",
            activeBg: "#e6edff",
            activeText: "#1847b8",
        },
    },
    dark: {
        canvas: {
            background: "#111317",
            dot: "rgba(241,243,245,.15)",
            line: "rgba(241,243,245,.055)",
            selectionStroke: "#4e80ff",
            selectionFill: "rgba(78,128,255,.11)",
        },
        node: {
            label: "#c5ccd8",
            fill: "#181b22",
            panel: "#171a20",
            stroke: "#272c36",
            shadow: "0 8px 24px rgba(0,0,0,.34)",
            activeStroke: "#4e80ff",
            placeholder: "#737c8c",
            text: "#f1f3f5",
            muted: "#8c95a4",
            faint: "#5b6372",
        },
        toolbar: {
            panel: "rgba(23,26,32,.94)",
            border: "#2a303b",
            item: "#c5ccd8",
            itemHover: "#222731",
            activeBg: "#1e2942",
            activeText: "#a6c0ff",
        },
    },
} as const;

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];
