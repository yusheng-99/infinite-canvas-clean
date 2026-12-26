import { internalRequest, type BuiltinAccount } from "./builtin";

export type FireflyCredentials = { access_token: string; x_arp_session_id: string; client_id?: string; project_id?: string };

// 只读取浏览器复制的 JSON 参数，不执行粘贴的 fetch 代码。
export function readFireflyRequest(text: string): FireflyCredentials {
    if (text.startsWith("fetch(")) {
        const [url, request] = JSON.parse(`[${text.slice(6, text.lastIndexOf(")"))}]`);
        const target = new URL(url);
        const partner = target.origin === "https://firefly-3p.ff.adobe.io" && target.pathname === "/v2/3p-images/generate-async";
        const native = target.origin === "https://image-v4.ff.adobe.io" && target.pathname === "/v2/images/generate-async";
        if (request.method !== "POST" || !(partner || native)) throw new Error("请选择 Firefly 生图请求");
        const headers = new Headers(request.headers);
        return {
            access_token: headers.get("authorization") || "",
            x_arp_session_id: headers.get("x-arp-session-id") || "",
            client_id: headers.get("x-api-key") || "",
            project_id: JSON.parse(request.body).generationMetadata?.creativeCloudOriginProjectId || "",
        };
    }
    return {
        access_token: text.match(/^authorization:\s*Bearer\s+(\S+)/im)?.[1] || "",
        x_arp_session_id: text.match(/^x-arp-session-id:\s*(\S+)/im)?.[1] || "",
        client_id: text.match(/^x-api-key:\s*(\S+)/im)?.[1] || "",
    };
}

export async function saveFireflyAccount(values: FireflyCredentials) {
    return internalRequest<{ items: BuiltinAccount[] }>("/accounts", {
        method: "POST",
        body: JSON.stringify({ accounts: [values] }),
    });
}
