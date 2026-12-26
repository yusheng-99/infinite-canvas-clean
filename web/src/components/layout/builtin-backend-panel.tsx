import { App, Alert, Badge, Button, Collapse, Form, Input, InputNumber, Segmented, Select, Space, Switch, Table } from "antd";
import { ExternalLink, Minimize2, PanelsTopLeft, RefreshCw } from "lucide-react";
import { useEffect, useState, type ClipboardEvent } from "react";
import { internalRequest, setFireflyMode, syncBuiltinModels, type BuiltinAccount, type BuiltinTaskState, type FireflyMode } from "@/services/api/builtin";
import { readFireflyRequest, saveFireflyAccount, type FireflyCredentials } from "@/services/api/firefly-import";
import { useBuiltinStore } from "@/stores/use-builtin-store";
import { useConfigStore } from "@/stores/use-config-store";

type Settings = { proxy: string; proxy_runtime: { enabled?: boolean; egress_mode?: string; proxy_url?: string }; image_retention_days: number; image_account_concurrency: number };

export function BuiltinBackendPanel() {
    const { message, modal } = App.useApp();
    const { reachable, check, web, refreshWeb, loginReminder, setLoginReminder } = useBuiltinStore();
    const open = useConfigStore((state) => state.isConfigOpen);
    const [form] = Form.useForm<FireflyCredentials>();
    const [busy, setBusy] = useState(false);
    const [accounts, setAccounts] = useState<BuiltinAccount[]>([]);
    const [tasks, setTasks] = useState<BuiltinTaskState[]>([]);
    const [settings, setSettings] = useState<Settings>();
    const [webConcurrency, setWebConcurrency] = useState<number>();
    const webMode = web?.enabled;
    const browser = web?.browser;
    const mode: FireflyMode = browser?.enabled ? "browser" : webMode ? "web" : "api";
    const [logs, setLogs] = useState<Array<{ id: string; time: string; summary: string; detail: { model?: string; error?: string; status?: string; account_email?: string } }>>([]);

    async function run(action: () => Promise<unknown>) {
        setBusy(true);
        try { await action(); }
        catch (error) { message.error(error instanceof Error ? error.message : "操作失败"); }
        finally { setBusy(false); }
    }

    async function refresh() {
        const [result, settings] = await Promise.all([
            internalRequest<{ items: BuiltinAccount[] }>("/accounts"),
            internalRequest<Settings & { firefly_web_concurrency?: number }>("/settings"),
            refreshWeb(),
            syncBuiltinModels(),
        ]);
        const { proxy, proxy_runtime, image_retention_days, image_account_concurrency } = settings;
        setAccounts(result.items);
        setSettings({ proxy, proxy_runtime, image_retention_days, image_account_concurrency });
        setWebConcurrency(settings.firefly_web_concurrency);
    }

    useEffect(() => {
        if (open && reachable) void run(refresh);
        if (!open && reachable && !webMode) form.resetFields();
    }, [open, reachable, form]);

    async function changeMode(next: FireflyMode) {
        await setFireflyMode(next);
        if (mode === "api") form.resetFields();
        await Promise.all([refreshWeb(), syncBuiltinModels()]);
    }

    async function changeWebConcurrency(value: number) {
        await internalRequest("/settings", { method: "POST", body: JSON.stringify({ firefly_web_concurrency: value }) });
        setWebConcurrency(value);
        message.success(`网页并发上限已保存为 ${value} 张`);
    }

    function pasteHeaders(event: ClipboardEvent<HTMLInputElement>) {
        const text = event.clipboardData.getData("text").trim();
        if (!text.includes("\n") && !text.startsWith("fetch(")) return;
        event.preventDefault();
        if (busy) return;
        try {
            const values = readFireflyRequest(text);
            if (!values.access_token || !values.x_arp_session_id) {
                message.warning("请求缺少 Authorization 或 x-arp-session-id，请选择 generate-async 的 POST 请求");
                return;
            }
            form.setFieldsValue(values);
            form.submit();
        } catch {
            message.warning("请粘贴 Firefly 的 generate-async POST 请求，或分别填写两项凭据");
        }
    }

    async function saveAccount(values: FireflyCredentials) {
        const result = await saveFireflyAccount(values);
        setAccounts(result.items);
        form.resetFields();
        try {
            await syncBuiltinModels();
            message.success("Firefly 账号和图片模型已同步");
        } catch {
            message.warning("账号已保存，模型未能同步，请点击「刷新状态」");
        }
    }

    function removeAccount(account: BuiltinAccount) {
        modal.confirm({
            title: "移除此 Firefly 账号？",
            content: "该账号未完成的任务将无法继续查询。",
            okText: "移除",
            okButtonProps: { danger: true },
            onOk: () => run(async () => {
                await internalRequest("/accounts", { method: "DELETE", body: JSON.stringify({ ids: [account.id] }) });
                await refresh();
            }),
        });
    }

    if (!reachable) return <div className="space-y-4">
        <Alert type="warning" title="内置后端尚未连接" description="请从仓库根目录运行 python start.py（Windows 可双击 start.bat）。" />
        <Button onClick={() => void check()}>重新连接</Button>
    </div>;

    const available = accounts.filter((item) => item.status === "正常").length;
    const browserError = browser?.enabled && browser.error;
    const statusText = browser?.login_required ? "Firefly 需要重新登录"
        : web?.busy ? "正在处理任务" : web?.ready ? "Firefly 已连接"
        : browser?.enabled ? "等待登录或加载" : web?.connected ? "等待 Firefly 登录或加载" : "等待专用生成页连接";
    return <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h3 className="text-base font-semibold">Adobe Firefly</h3>
                {!webMode && <p className="mt-1 text-xs text-muted-foreground">
                    {accounts.length ? `${available} / ${accounts.length} 个账号可用` : "尚未连接账号"} · 文生图与参考图生成
                </p>}
            </div>
            <Space wrap>
                {!webMode && <Button href="https://firefly.adobe.com/image-generate" target="_blank" rel="noreferrer" icon={<ExternalLink className="size-4" />}>打开 Firefly</Button>}
                <Button loading={busy} onClick={() => void run(refresh)} icon={<RefreshCw className="size-4" />}>刷新状态</Button>
            </Space>
        </div>
        <Segmented<FireflyMode>
            aria-label="Firefly 生成方式" block className="max-w-md"
            classNames={{ label: "max-sm:px-1! max-sm:text-[13px]!" }}
            options={[
                { label: "内置浏览器", value: "browser", disabled: !browser?.supported, title: browser?.supported ? undefined : "需使用安装了 WebView2 的 Windows 本机服务" },
                { label: "外部网页", value: "web" },
                { label: "凭据反代", value: "api" },
            ]}
            disabled={busy || !settings || web?.busy}
            value={mode}
            onChange={(next) => void run(() => changeMode(next))}
        />
        {webMode && <section className="space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1" role="status">
                <Badge status={browserError ? "error" : browser?.login_required ? "warning" : web.busy ? "processing" : web.ready ? "success" : "default"}
                    text={browserError || statusText} />
                {browser?.enabled && browser.running && <span className="text-xs text-muted-foreground">
                    {browser.visible ? "窗口已打开" : "后台运行中"}
                </span>}
            </div>
            {browser?.enabled ? <>
                <p className="text-sm leading-6 text-muted-foreground">
                    {browser.login_required ? "请在内置浏览器完成登录。恢复连接后，可以直接关闭窗口。"
                        : web.ready ? "关闭 Firefly 窗口不影响生成。下次启动画布服务时，内置浏览器会自动在后台运行。"
                        : "首次请在独立窗口登录 Firefly，无需安装脚本。登录后可直接关窗，请保持画布服务运行。"}
                </p>
                <Space wrap>
                    <Button type="primary" className="max-sm:px-2!" disabled={busy || !browser.supported}
                        icon={browser.visible ? <Minimize2 className="size-4" /> : <PanelsTopLeft className="size-4" />}
                        onClick={() => void run(() => refreshWeb(browser.visible ? "hide" : "show"))}>
                        {browser.visible ? "转入后台" : web.ready ? "查看窗口" : "打开登录窗口"}
                    </Button>
                    <Button className="max-sm:px-2!" disabled={busy || web.busy || !browser.supported} icon={<RefreshCw className="size-4" />}
                        onClick={() => void run(() => refreshWeb("reload"))}>重新加载</Button>
                </Space>
                <div className="flex flex-wrap items-center gap-2">
                    <Switch id="firefly-login-reminder" size="small" checked={loginReminder !== "off"}
                        onChange={(checked) => setLoginReminder(checked ? "on" : "off")} />
                    <label htmlFor="firefly-login-reminder" className="cursor-pointer text-sm">登录失效提醒</label>
                    <span className="text-xs text-muted-foreground">仅在画布内显示</span>
                </div>
            </> : <>
                <p className="text-sm leading-6 text-muted-foreground">
                    安装或更新 Tampermonkey 脚本后，重新打开专用生成页并登录。请保持页面打开，无需粘贴凭据。
                </p>
                <Space wrap>
                    <Button href="/api/internal/firefly/bridge.user.js" target="_blank" rel="noreferrer">安装或更新脚本</Button>
                    <Button type="primary" href="https://firefly.adobe.com/image-generate#infinite-canvas" target="_blank" rel="noreferrer" icon={<ExternalLink className="size-4" />}>打开专用生成页</Button>
                </Space>
            </>}
            <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-3">
                    <label className="text-sm font-medium" htmlFor="firefly-web-concurrency">网页并发上限</label>
                    <Select<number>
                        id="firefly-web-concurrency" className="w-36" placeholder="等待后端更新"
                        value={webConcurrency} disabled={busy || webConcurrency === undefined}
                        options={Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: i === 0 ? "1 张（串行）" : i === 2 ? "3 张（默认）" : `${i + 1} 张` }))}
                        onChange={(value) => void run(() => changeWebConcurrency(value))}
                    />
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                    {webConcurrency === undefined
                        ? "当前后端尚未加载并发设置。请等任务结束后重启画布，再点「刷新状态」。"
                        : "选定即保存，只影响后续接单。网页确认受理后才提交下一张，实际并发仍受 Firefly 限制。"}
                </p>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">生成时会清空输入区并使用当前登录账号，请勿在生成页手动编辑。</p>
        </section>}
        {!webMode && accounts.length > 0 && <Table<BuiltinAccount> size="small" rowKey="id" dataSource={accounts} pagination={{ pageSize: 6, hideOnSinglePage: true }} scroll={{ x: 440 }} columns={[
            { title: "账号", ellipsis: true, render: (_, item) => item.email || item.id },
            { title: "状态", dataIndex: "status", width: 110 },
            { title: "生成中", dataIndex: "image_inflight", width: 80 },
            { title: "操作", width: 76, render: (_, item) => <Button type="link" size="small" danger disabled={busy} onClick={() => removeAccount(item)}>移除</Button> },
        ]} />}
        {!webMode && <section className="rounded-xl border border-border bg-card p-4">
            <h4 className="text-sm font-semibold">添加或更新账号</h4>
            <p className="mb-4 mt-1 text-xs leading-5 text-muted-foreground">
                将 Firefly 生图请求（复制为 fetch）或完整请求标头粘贴到第一栏，即可自动验证并保存。分开填写时，请点击「验证并保存」。
            </p>
            <Form form={form} layout="vertical" disabled={busy} requiredMark={false} autoComplete="off" onFinish={(values) => void run(() => saveAccount(values))}>
                <div className="grid gap-x-3 sm:grid-cols-2">
                    <Form.Item label="Authorization" name="access_token" rules={[{ required: true, message: "请填写登录令牌" }]}>
                        <Input.Password autoComplete="off" placeholder="粘贴 fetch、请求标头或令牌" onPaste={pasteHeaders} />
                    </Form.Item>
                    <Form.Item label="x-arp-session-id" name="x_arp_session_id" rules={[{ required: true, message: "请填写会话 ID" }]}>
                        <Input.Password autoComplete="off" placeholder="Firefly 会话 ID" />
                    </Form.Item>
                </div>
                <Form.Item name="client_id" hidden><Input /></Form.Item>
                <Form.Item name="project_id" label="Firefly 项目 ID（可选）">
                    <Input placeholder="请求载荷中的 creativeCloudOriginProjectId" />
                </Form.Item>
                <div className="flex flex-wrap items-center gap-3">
                    <Button type="primary" loading={busy} htmlType="submit">验证并保存</Button>
                    <span className="text-xs text-muted-foreground">凭据保存在本机后端，验证不会生成图片。</span>
                </div>
            </Form>
        </section>}
        <Collapse items={[
            { key: "settings", label: "代理与运行设置", children: settings && <Form layout="vertical"><Form.Item label="默认代理"><Input.Password value={settings.proxy} onChange={(event) => setSettings({ ...settings, proxy: event.target.value })} placeholder="http://127.0.0.1:7890 或 socks5://…" /></Form.Item><Form.Item label="启用统一上游代理"><Switch checked={settings.proxy_runtime.enabled} onChange={(enabled) => setSettings({ ...settings, proxy_runtime: { ...settings.proxy_runtime, enabled, egress_mode: enabled ? "single_proxy" : "direct" } })} /></Form.Item><Form.Item label="统一上游代理地址"><Input.Password value={settings.proxy_runtime.proxy_url} onChange={(event) => setSettings({ ...settings, proxy_runtime: { ...settings.proxy_runtime, proxy_url: event.target.value } })} /></Form.Item><div className="flex flex-wrap gap-4"><Form.Item label="账号图片并发"><InputNumber min={1} max={365} value={settings.image_account_concurrency} onChange={(value) => value && setSettings({ ...settings, image_account_concurrency: value })} /></Form.Item><Form.Item label="结果保留天数"><InputNumber min={1} max={365} value={settings.image_retention_days} onChange={(value) => value && setSettings({ ...settings, image_retention_days: value })} /></Form.Item></div><Space wrap><Button loading={busy} onClick={() => void run(async () => { await internalRequest("/settings", { method: "POST", body: JSON.stringify(settings) }); message.success("运行设置已保存"); })}>保存设置</Button><Button loading={busy} onClick={() => void run(async () => { const result = await internalRequest<{ ok?: boolean; error?: string }>("/proxy/test", { method: "POST", body: JSON.stringify({ url: settings.proxy_runtime.proxy_url || settings.proxy }) }); if (!result.ok) throw new Error(result.error || "代理测试失败"); message.success("代理连接正常"); })}>测试代理</Button></Space></Form> },
            { key: "tasks", label: "最近任务", children: <div className="space-y-3"><Button onClick={() => void run(async () => setTasks((await internalRequest<{ items: BuiltinTaskState[] }>("/tasks")).items))}>读取任务状态</Button><Table size="small" rowKey="id" dataSource={tasks} pagination={{ pageSize: 8 }} scroll={{ x: 600 }} columns={[{ title: "任务", dataIndex: "id", ellipsis: true }, { title: "模型", dataIndex: "model" }, { title: "状态", render: (_, item) => <span>{item.status} {item.error || ""}</span> }, { title: "操作", render: (_, item) => <Space>{item.status === "interrupted" && item.resumable && <Button size="small" onClick={() => void run(async () => { await internalRequest(`/tasks/${encodeURIComponent(item.id)}/resume`, { method: "POST" }); setTasks((await internalRequest<{ items: BuiltinTaskState[] }>("/tasks")).items); })}>继续查询</Button>}{item.status === "success" && item.data?.map((entry, index) => entry.url?.startsWith("/api/internal/") ? <a key={entry.url} href={entry.url} target="_blank" rel="noreferrer">结果 {index + 1}</a> : null)}</Space> }]} /></div> },
            { key: "logs", label: "最近调用日志", children: <div className="space-y-3"><Button onClick={() => void run(async () => setLogs((await internalRequest<{ items: typeof logs }>("/logs")).items))}>读取日志</Button><Table size="small" rowKey="id" dataSource={logs} pagination={{ pageSize: 8 }} columns={[{ title: "时间", dataIndex: "time" }, { title: "操作", dataIndex: "summary" }, { title: "详情", render: (_, item) => <span>{item.detail.model || item.detail.account_email || ""} {item.detail.error || item.detail.status || ""}</span> }]} /></div> },
        ]} />
    </div>;
}
