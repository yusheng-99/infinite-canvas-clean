// ==UserScript==
// @name         Firefly 生图请求定位
// @version      1.0
// @description  只显示最近一次生图请求的时间和网络面板筛选词。
// @match        https://firefly.adobe.com/*
// @run-at       document-start
// @noframes
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
    "use strict";
    const endpoints = [
        "https://firefly-3p.ff.adobe.io/v2/3p-images/generate-async",
        "https://image-v4.ff.adobe.io/v2/images/generate-async",
    ];
    let latest;

    function locate(entries) {
        for (const entry of entries) {
            if (!entry.name.includes("/generate-async")) continue;
            const url = entry.name.split("?")[0];
            if (!endpoints.includes(url) || (latest && entry.startTime < latest.startTime)) continue;
            latest = { url, startTime: entry.startTime };
        }
    }

    function showLocation() {
        const time = latest && new Date(performance.timeOrigin + latest.startTime).toLocaleTimeString("zh-CN");
        const label = latest ? "最近一次生图请求：" + time : "当前页面还没有匹配的生图记录";
        const filter = "method:POST " + (latest?.url || "generate-async");
        window.prompt(label + "\n复制下方筛选词，粘贴到开发者工具的「网络」筛选框。", filter);
    }

    if (typeof GM_registerMenuCommand === "function") {
        // 页面性能记录有容量限制，仅在本页内存中保留最近的匹配时间和固定地址。
        const observer = new PerformanceObserver((list) => locate(list.getEntries()));
        observer.observe({ type: "resource", buffered: true });
        GM_registerMenuCommand("定位最近的 Firefly 生图请求", showLocation);
    } else {
        locate(performance.getEntriesByType("resource"));
        showLocation();
    }
})();
