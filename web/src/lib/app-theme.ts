import type { ThemeConfig } from "antd";
import { theme as antdTheme } from "antd";

import { canvasThemes } from "./canvas-theme";

export function getAntThemeConfig(dark: boolean): ThemeConfig {
    const { canvas, node, toolbar } = canvasThemes[dark ? "dark" : "light"];
    const primary = node.activeStroke;
    const hover = dark ? "#ffc599" : "#9a341c";
    const primaryText = dark ? "#362134" : "#ffffff";
    const elevated = dark ? "#2c3040" : node.panel;
    const border = dark ? "#383b4c" : "#e8e1d9";
    const focusShadow = `0 0 0 3px ${canvas.selectionFill}`;

    return {
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        cssVar: { key: dark ? "infinite-canvas-dark" : "infinite-canvas-light" },
        token: {
            // 与工作台 Tailwind 的 lg、xl 分栏同步。
            screenMDMax: 1023, screenLG: 1024, screenLGMin: 1024, screenLGMax: 1279,
            screenXL: 1280, screenXLMin: 1280,
            colorPrimary: primary,
            colorPrimaryHover: hover,
            colorPrimaryBg: toolbar.activeBg,
            colorInfo: primary,
            colorLink: primary,
            colorLinkHover: hover,
            colorLinkActive: primary,
            colorBgBase: canvas.background,
            colorBgLayout: canvas.background,
            colorBgContainer: node.panel,
            colorBgElevated: elevated,
            colorFillAlter: node.fill,
            colorBorder: node.stroke,
            colorBorderSecondary: border,
            colorText: node.text,
            colorTextSecondary: node.muted,
            colorTextPlaceholder: node.placeholder,
            borderRadius: 12,
            borderRadiusLG: 19,
            borderRadiusSM: 8,
            controlHeight: 36,
            controlHeightLG: 44,
            fontFamily: '"Avenir Next","Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif',
        },
        components: {
            Button: {
                primaryColor: primaryText,
                defaultBorderColor: border,
                defaultShadow: "none",
                primaryShadow: dark ? "0 2px 0 #7b4b38" : "0 2px 0 #842f1e",
                fontWeight: 500,
                borderRadiusLG: 15,
            },
            Input: { activeShadow: focusShadow },
            InputNumber: { activeShadow: focusShadow },
            Modal: { titleFontSize: 18 },
            Menu: {
                itemActiveBg: toolbar.activeBg,
                itemHoverBg: toolbar.itemHover,
                itemSelectedBg: toolbar.activeBg,
                itemSelectedColor: toolbar.activeText,
                darkItemHoverBg: canvasThemes.dark.toolbar.itemHover,
                darkItemSelectedBg: canvasThemes.dark.toolbar.activeBg,
                darkItemSelectedColor: canvasThemes.dark.toolbar.activeText,
            },
            Segmented: {
                trackBg: node.fill,
                itemSelectedBg: node.panel,
                itemSelectedColor: toolbar.activeText,
                trackPadding: 3,
            },
            Select: {
                optionActiveBg: toolbar.itemHover,
                optionSelectedBg: toolbar.activeBg,
                optionSelectedColor: toolbar.activeText,
            },
            Table: {
                rowSelectedBg: canvas.selectionFill,
                rowSelectedHoverBg: toolbar.activeBg,
            },
        },
    };
}
