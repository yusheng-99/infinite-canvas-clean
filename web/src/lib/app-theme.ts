import type { ThemeConfig } from "antd";
import { theme as antdTheme } from "antd";

const palette = {
    light: {
        primary: "#1f5ae0",
        primaryHover: "#1847b8",
        primaryText: "#ffffff",
        background: "#f6f7f9",
        container: "#ffffff",
        elevated: "#ffffff",
        border: "#dfe3ea",
        text: "#12151c",
        textSecondary: "#667085",
        menuBg: "#edf2ff",
        menuText: "#1847b8",
        selectActiveBg: "#f1f4fb",
        selectSelectedBg: "#e5ecff",
        selectText: "#1847b8",
        tableSelectedBg: "rgba(31, 90, 224, 0.08)",
        tableSelectedHoverBg: "rgba(31, 90, 224, 0.12)",
    },
    dark: {
        primary: "#4e80ff",
        primaryHover: "#6b96ff",
        primaryText: "#080b12",
        background: "#111317",
        container: "#171a20",
        elevated: "#1d2129",
        border: "#272c36",
        text: "#f1f3f5",
        textSecondary: "#8c95a4",
        menuBg: "#1e2942",
        menuText: "#b8ceff",
        selectActiveBg: "#202736",
        selectSelectedBg: "#25324d",
        selectText: "#b8ceff",
        tableSelectedBg: "rgba(78, 128, 255, 0.12)",
        tableSelectedHoverBg: "rgba(78, 128, 255, 0.18)",
    },
};

export function getAntThemeConfig(dark: boolean): ThemeConfig {
    const color = dark ? palette.dark : palette.light;

    return {
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        cssVar: { key: dark ? "infinite-canvas-dark" : "infinite-canvas-light" },
        token: {
            colorPrimary: color.primary,
            colorInfo: color.primary,
            colorLink: color.primary,
            colorLinkHover: color.primaryHover,
            colorLinkActive: color.primary,
            colorTextLightSolid: color.primaryText,
            colorBgBase: color.background,
            colorBgLayout: color.background,
            colorBgContainer: color.container,
            colorBgElevated: color.elevated,
            colorBorder: color.border,
            colorText: color.text,
            colorTextSecondary: color.textSecondary,
            borderRadius: 10,
            borderRadiusLG: 14,
            controlHeight: 36,
            fontFamily: 'Inter,"SF Pro Text","Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif',
        },
        components: {
            Button: {
                primaryShadow: "none",
                borderRadius: 10,
            },
            Input: { activeShadow: `0 0 0 3px ${dark ? "rgba(78, 128, 255, 0.16)" : "rgba(31, 90, 224, 0.12)"}` },
            Menu: {
                itemActiveBg: color.menuBg,
                itemHoverBg: color.menuBg,
                itemSelectedBg: color.menuBg,
                itemSelectedColor: color.menuText,
                darkItemHoverBg: palette.dark.menuBg,
                darkItemSelectedBg: palette.dark.menuBg,
                darkItemSelectedColor: palette.dark.menuText,
            },
            Select: {
                optionActiveBg: color.selectActiveBg,
                optionSelectedBg: color.selectSelectedBg,
                optionSelectedColor: color.selectText,
            },
            Table: {
                rowSelectedBg: color.tableSelectedBg,
                rowSelectedHoverBg: color.tableSelectedHoverBg,
            },
        },
    };
}
