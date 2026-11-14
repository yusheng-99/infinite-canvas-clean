import { App, Alert, Button, Collapse, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import { internalRequest, syncBuiltinModels, type BuiltinAccount, type BuiltinSourceModels, type BuiltinTaskState } from "@/services/api/builtin";
import { useBuiltinStore } from "@/stores/use-builtin-store";

type Settings = { proxy: string; proxy_runtime: { enabled?: boolean; egress_mode?: string; proxy_url?: string; resource_proxy_url?: string; skip_ssl_verify?: boolean }; image_retention_days: number; image_account_concurrency: number; refresh_account_interval_minute: number };

export function BuiltinBackendPanel() {
    const { message, modal } = App.useApp();
    const { token } = theme.useToken();
    const { reachable, check } = useBuiltinStore();
    const [busy, setBusy] = useState(false);
    const [accounts, setAccounts] = useState<BuiltinAccount[]>([]);
    const [sources, setSources] = useState<BuiltinSourceModels[]>([]);
    const [tasks, setTasks] = useState<BuiltinTaskState[]>([]);
    const [selected, setSelected] = useState<React.Key[]>([]);
    const [source, setSource] = useState("web");
    const [draft, setDraft] = useState("");
    const [settings, setSettings] = useState<Settings>();
    const [logs, setLogs] = useState<Array<{ id: string; time: string; summary: string; detail: { model?: string; error?: string; status?: string; account_email?: string; duration_ms?: number } }>>([]);
    const [editing, setEditing] = useState<BuiltinAccount>();
    const [accountPatch, setAccountPatch] = useState<{ type?: string; status?: string; quota?: number; proxy?: string }>({});
    const [oauth, setOauth] = useState<{ session_id: string; authorize_url: string }>();
    const [callback, setCallback] = useState("");
    const [progress, setProgress] = useState("");
    const importInput = useRef<HTMLInputElement>(null);
    const mounted = useRef(true);

    useEffect(() => { mounted.current = true; void check(); return () => { mounted.current = false; }; }, [check]);

    async function refresh() {
        const [items, models, config] = await Promise.all([internalRequest<{ items: BuiltinAccount[] }>("/accounts"), syncBuiltinModels(), internalRequest<Settings>("/settings")]);
        if (!mounted.current) return;
        setAccounts(items.items); setSources(models); setSettings(config); setSelected([]);
    }

    async function run(action: () => Promise<unknown>) {
        setBusy(true);
        try { await action(); } catch (error) { message.error(error instanceof Error ? error.message : "操作失败"); }
        finally { if (mounted.current) setBusy(false); }
    }

    useEffect(() => { if (reachable) void run(refresh); }, [reachable]);

    async function importAccounts() {
        const input = draft.trim();
        if (!input) throw new Error("请粘贴账号 JSON 或每行一个 Token");
        if (input.startsWith("{") || input.startsWith("[")) {
            const parsed = JSON.parse(input);
            const values = Array.isArray(parsed) ? parsed : Array.isArray(parsed.accounts || parsed.items) ? parsed.accounts || parsed.items : [parsed.tokens && !Array.isArray(parsed.tokens) ? { ...parsed, ...parsed.tokens } : parsed];
            const items = [];
            for (const value of values) {
                const headers = value.headers || {};
                const accessToken = value.access_token || value.accessToken || String(headers.authorization || headers.Authorization || "").replace(/^Bearer\s+/i, "");
                const arp = value.x_arp_session_id || headers["x-arp-session-id"] || headers["X-ARP-Session-ID"] || "";
                if (!accessToken && source === "adobe_firefly" && (value.cookie || value.firefly_cookie)) {
                    await internalRequest("/accounts/firefly-cookie", { method: "POST", body: JSON.stringify({ cookie: value.firefly_cookie || value.cookie, x_arp_session_id: arp }) });
                } else {
                    if (!accessToken) throw new Error("账号 JSON 缺少 access_token / accessToken");
                    items.push({ ...value, access_token: accessToken, source_type: value.source_type || source, ...(source === "adobe_firefly" ? { type: "firefly", image_quota_unknown: true, x_arp_session_id: arp } : {}) });
                }
            }
            if (items.length) await internalRequest("/accounts", { method: "POST", body: JSON.stringify({ accounts: items }) });
        } else {
            const items = input.split(/\r?\n/).map((value) => value.trim()).filter(Boolean).map((access_token) => ({ access_token, source_type: source, ...(source === "adobe_firefly" ? { type: "firefly", image_quota_unknown: true } : {}) }));
            await internalRequest("/accounts", { method: "POST", body: JSON.stringify({ accounts: items }) });
        }
        setDraft("");
        await refresh();
        message.success("账号已导入，内置渠道模型已更新");
    }

    async function refreshAccounts(relogin = false) {
        const created = await internalRequest<{ progress_id: string }>(`/accounts/${relogin ? "re-login" : "refresh"}`, { method: "POST", body: JSON.stringify({ access_tokens: selected }) });
        for (let attempt = 0; attempt < 180 && mounted.current; attempt++) {
            const state = await internalRequest<{ done?: boolean; status?: string; total?: number; processed?: number; error?: string }>(`/accounts/${relogin ? "re-login" : "refresh"}/progress/${created.progress_id}`);
            setProgress(`账号处理中 ${state.processed || 0}/${state.total || "…"}`);
            if (state.done || ["done", "completed", "error", "failed"].includes(state.status || "")) {
                if (state.error) throw new Error(state.error);
                setProgress(""); await refresh(); message.success("账号状态已更新"); return;
            }
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        setProgress("账号检查仍在后台进行，可稍后刷新列表");
    }

    if (!reachable) return <div className="space-y-4">
        <Alert type="warning" title="内置后端尚未连接" description="请从仓库根目录运行 python start.py（Windows 可双击 start.bat）。" />
        <Button onClick={() => void check()}>重新连接</Button>
    </div>;

    return <div className="space-y-4" style={{ color: token.colorText }}>
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm" style={{ color: token.colorTextSecondary }}>上游凭据保存在后端，画布项目与素材继续保存在浏览器。</span><Space wrap><Button loading={busy} onClick={() => void run(refresh)}>刷新状态</Button><Button loading={busy} onClick={() => void run(async () => { setSources(await syncBuiltinModels(true)); message.success("内置模型列表已更新"); })}>拉取模型</Button></Space></div>
        <div className="flex flex-wrap gap-2">{sources.map((item) => <Tag key={item.source}>{item.name} · {item.available_accounts}/{item.account_count} 个正常账号</Tag>)}</div>
        {sources.filter((item) => item.warning).map((item) => <Alert key={item.source} type="warning" title={item.warning} />)}
        <Space wrap><Button disabled={busy || !accounts.length} onClick={() => void run(() => refreshAccounts())}>检查额度 / 刷新凭据{selected.length ? `（${selected.length}）` : "（全部）"}</Button><Button disabled={busy || !selected.length} onClick={() => void run(() => refreshAccounts(true))}>重新登录选中账号</Button><Button danger disabled={busy || !selected.length} onClick={() => modal.confirm({ title: `删除 ${selected.length} 个账号？`, content: "正在执行的任务可能无法再查询。", onOk: () => run(async () => { await internalRequest("/accounts", { method: "DELETE", body: JSON.stringify({ tokens: selected }) }); await refresh(); }) })}>删除选中</Button></Space>
        {progress && <p className="text-xs">{progress}</p>}
        <Table<BuiltinAccount> size="small" rowKey="id" dataSource={accounts} pagination={{ pageSize: 6 }} scroll={{ x: 640 }} rowSelection={{ selectedRowKeys: selected, onChange: setSelected }} columns={[
            { title: "账号", dataIndex: "email", render: (email, item) => <div><span>{email || item.id}</span><div className="text-xs" style={{ color: token.colorTextSecondary }}>{item.source_type === "adobe_firefly" ? "Adobe" : item.source_type === "codex" ? "Codex" : "GPT"} · {item.type || "未知套餐"}</div></div> },
            { title: "状态 / 额度", render: (_, item) => <div>{item.status || "待检查"} · {item.image_quota_unknown ? "上游未公开" : item.quota ?? "未知"}<div className="text-xs">在途 {item.image_inflight || 0}{item.image_cooldown_seconds ? ` · 冷却 ${item.image_cooldown_seconds} 秒` : ""} · {item.source_type === "adobe_firefly" ? "Sherlock 由后端维护" : item.has_refresh_token ? "可刷新" : "需更新凭据"}</div></div> },
            { title: "异常信息", dataIndex: "last_refresh_error", ellipsis: true, render: (error) => error || "—" },
            { title: "操作", render: (_, item) => <Button size="small" onClick={() => { setEditing(item); setAccountPatch({ type: item.type, status: item.status, quota: item.quota }); }}>编辑</Button> },
        ]} />
        <Collapse items={[
            { key: "import", label: "导入账号与登录", children: <div className="space-y-3"><Select aria-label="导入账号来源" value={source} onChange={setSource} options={[{ label: "GPT / ChatGPT", value: "web" }, { label: "Codex", value: "codex" }, { label: "Adobe Firefly", value: "adobe_firefly" }]} /><Input.TextArea rows={5} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="粘贴 Session、auth.json、账号数组、Cookie Exporter JSON，或每行一个 Token。已有 JSON 的来源字段优先保留。" /><input ref={importInput} type="file" accept=".json,.txt" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void file.text().then(setDraft); event.target.value = ""; }} /><Space wrap><Button type="primary" loading={busy} onClick={() => void run(importAccounts)}>导入</Button><Button onClick={() => importInput.current?.click()}>读取文件</Button><Button disabled={source === "adobe_firefly"} onClick={() => void run(async () => setOauth(await internalRequest("/accounts/oauth/start", { method: "POST", body: "{}" })))}>GPT OAuth 登录</Button></Space>{oauth && <><p><a href={oauth.authorize_url} target="_blank" rel="noreferrer">打开授权页面</a>，授权后粘贴地址栏中的完整回调地址。</p><Input.Password value={callback} onChange={(event) => setCallback(event.target.value)} placeholder="回调 URL / code" /><Button loading={busy} onClick={() => void run(async () => { await internalRequest("/accounts/oauth/finish", { method: "POST", body: JSON.stringify({ session_id: oauth.session_id, callback }) }); setOauth(undefined); setCallback(""); await refresh(); })}>完成授权导入</Button></>}</div> },
            { key: "helper", label: "Adobe 凭据助手", children: <div className="space-y-3"><p className="text-sm">安装 Cookie 导出工具或 Credential Helper。助手使用当前画布地址，浏览器操作由你自行启用。</p><Space wrap><Button href="/api/internal/firefly/token-helper.user.js" target="_blank">安装 / 更新助手</Button><Button href="/api/internal/firefly/cookie-exporter.zip">下载 Cookie 导出工具</Button></Space></div> },
            { key: "settings", label: "代理与运行设置", children: settings && <Form layout="vertical"><Form.Item label="默认代理"><Input.Password value={settings.proxy} onChange={(event) => setSettings({ ...settings, proxy: event.target.value })} placeholder="http://127.0.0.1:7890 或 socks5://…" /></Form.Item><Form.Item label="启用统一上游代理"><Switch checked={settings.proxy_runtime.enabled} onChange={(enabled) => setSettings({ ...settings, proxy_runtime: { ...settings.proxy_runtime, enabled, egress_mode: enabled ? "single_proxy" : "direct" } })} /></Form.Item><Form.Item label="统一上游代理地址"><Input.Password value={settings.proxy_runtime.proxy_url} onChange={(event) => setSettings({ ...settings, proxy_runtime: { ...settings.proxy_runtime, proxy_url: event.target.value } })} /></Form.Item><div className="flex flex-wrap gap-4"><Form.Item label="账号图片并发"><InputNumber min={1} max={365} value={settings.image_account_concurrency} onChange={(value) => value && setSettings({ ...settings, image_account_concurrency: value })} /></Form.Item><Form.Item label="结果保留天数"><InputNumber min={1} max={365} value={settings.image_retention_days} onChange={(value) => value && setSettings({ ...settings, image_retention_days: value })} /></Form.Item></div><Space wrap><Button loading={busy} onClick={() => void run(async () => { await internalRequest("/settings", { method: "POST", body: JSON.stringify(settings) }); message.success("运行设置已保存"); })}>保存设置</Button><Button loading={busy} onClick={() => void run(async () => { const result = await internalRequest<{ ok?: boolean; error?: string }>("/proxy/test", { method: "POST", body: JSON.stringify({ url: settings.proxy_runtime.proxy_url || settings.proxy }) }); if (!result.ok) throw new Error(result.error || "代理测试失败"); message.success("代理连接正常"); })}>测试代理</Button></Space></Form> },
            { key: "tasks", label: "最近任务", children: <div className="space-y-3"><Button onClick={() => void run(async () => setTasks((await internalRequest<{ items: BuiltinTaskState[] }>("/tasks")).items))}>读取任务状态</Button><Table size="small" rowKey="id" dataSource={tasks} pagination={{ pageSize: 8 }} scroll={{ x: 600 }} columns={[{ title: "任务", dataIndex: "id", ellipsis: true }, { title: "模型", dataIndex: "model" }, { title: "状态", render: (_, item) => <span>{item.status} {item.error || ""}</span> }, { title: "操作", render: (_, item) => <Space>{item.status === "interrupted" && item.resumable && <Button size="small" onClick={() => void run(async () => { await internalRequest(`/tasks/${encodeURIComponent(item.id)}/resume`, { method: "POST" }); setTasks((await internalRequest<{ items: BuiltinTaskState[] }>("/tasks")).items); })}>继续查询</Button>}{item.status === "success" && item.data?.map((entry, index) => entry.url?.startsWith("/api/internal/") ? <a key={entry.url} href={entry.url} target="_blank" rel="noreferrer">结果 {index + 1}</a> : null)}</Space> }]} /></div> },
            { key: "logs", label: "最近调用与账号日志", children: <div className="space-y-3"><Button onClick={() => void run(async () => setLogs((await internalRequest<{ items: typeof logs }>("/logs")).items))}>读取日志</Button><Table size="small" rowKey="id" dataSource={logs} pagination={{ pageSize: 8 }} columns={[{ title: "时间", dataIndex: "time" }, { title: "操作", dataIndex: "summary" }, { title: "详情", render: (_, item) => <span>{item.detail.model || item.detail.account_email || ""} {item.detail.error || item.detail.status || ""}</span> }]} /></div> },
        ]} />
        <Modal title="编辑账号" open={Boolean(editing)} onCancel={() => setEditing(undefined)} confirmLoading={busy} onOk={() => void run(async () => { await internalRequest("/accounts/update", { method: "POST", body: JSON.stringify({ access_token: editing!.id, ...accountPatch }) }); setEditing(undefined); await refresh(); })}><Form layout="vertical"><Form.Item label="套餐"><Input value={accountPatch.type} onChange={(event) => setAccountPatch({ ...accountPatch, type: event.target.value })} /></Form.Item><Form.Item label="状态"><Select value={accountPatch.status} options={["正常", "禁用", "限流", "异常"].map((value) => ({ value, label: value }))} onChange={(status) => setAccountPatch({ ...accountPatch, status })} /></Form.Item><Form.Item label="额度"><InputNumber min={0} value={accountPatch.quota} onChange={(quota) => setAccountPatch({ ...accountPatch, quota: quota ?? 0 })} /></Form.Item><Form.Item label="账号独立代理" extra="留空且未修改时保留原代理；主动清空输入框可移除。"><Input.Password value={accountPatch.proxy || ""} onChange={(event) => setAccountPatch({ ...accountPatch, proxy: event.target.value })} /></Form.Item></Form></Modal>
    </div>;
}
