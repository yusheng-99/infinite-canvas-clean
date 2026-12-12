export type CanvasColorTheme = "light" | "dark";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

export const canvasThemes = {
    light: {
        canvas: {
            background: "#fbf8f2",
            dot: "rgba(70,57,73,.26)",
            line: "rgba(70,57,73,.095)",
            selectionStroke: "#b94725",
            selectionFill: "rgba(185,71,37,.09)",
            mask: "rgba(185,71,37,.38)",
        },
        node: {
            label: "#534959",
            fill: "#f2eee8",
            panel: "#ffffff",
            stroke: "#d9d0c8",
            shadow: "0 4px 16px rgba(67,45,35,.07), 0 1px 3px rgba(67,45,35,.04)",
            activeStroke: "#b94725",
            placeholder: "#786f74",
            text: "#2c2938",
            muted: "#6e676c",
            faint: "#968c90",
        },
        toolbar: {
            panel: "rgba(255,255,255,.94)",
            border: "#e8e1d9",
            item: "#534b59",
            itemHover: "#f2eee8",
            activeBg: "#ffe8d4",
            activeText: "#a13a1f",
        },
    },
    dark: {
        canvas: {
            background: "#191c27",
            dot: "rgba(199,199,227,.29)",
            line: "rgba(199,199,227,.09)",
            selectionStroke: "#ffb279",
            selectionFill: "rgba(255,178,121,.11)",
            mask: "rgba(255,178,121,.42)",
        },
        node: {
            label: "#e1ddeb",
            fill: "#303343",
            panel: "#252836",
            stroke: "#4a4d60",
            shadow: "0 6px 22px rgba(0,0,0,.29), 0 1px 3px rgba(0,0,0,.14)",
            activeStroke: "#ffb279",
            placeholder: "#a4a4b9",
            text: "#f8f3eb",
            muted: "#b5b4c5",
            faint: "#7e8098",
        },
        toolbar: {
            panel: "rgba(37,40,54,.96)",
            border: "#414557",
            item: "#e5e1ec",
            itemHover: "#35394a",
            activeBg: "#4b3532",
            activeText: "#ffc393",
        },
    },
} as const;

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];
