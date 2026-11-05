import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Layout,
  Menu,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  ApiOutlined,
  AuditOutlined,
  DatabaseOutlined,
  HeartOutlined,
  LockOutlined,
  LogoutOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import { useAuth } from "../auth/AuthProvider";
import { registerWithInvitation } from "../services/authService";
import { api } from "../services/httpClient";
import { mfaService, type TotpSetup } from "../services/mfaService";
import { getReadiness, type ReadinessReport } from "../services/operationsService";
import { operatorService, type OperatorAuditEvent } from "../services/operatorService";

const { Header, Sider, Content } = Layout;
const { Title, Text, Paragraph } = Typography;
type View = "overview" | "tools" | "backends" | "audit" | "health";

interface WebAuthnOptions {
  challenge: string;
  timeout?: number;
  rpId?: string;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: Array<{ id: string; type: "public-key"; transports?: AuthenticatorTransport[] }>;
}
interface ToolRow {
  id: string;
  name: string;
  normalizedName: string;
  description: string;
  status: string;
  updatedAt: string;
}
interface BackendRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  baseUrl: string;
  authMode: string;
  timeoutMs: number;
}

function decodeBase64Url(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = window.atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}

function encodeBase64Url(value: ArrayBuffer): string {
  return window.btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function SignIn() {
  const { signIn, completeMfa, completeWebAuthn, challenge } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [inviting, setInviting] = useState(false);
  const [form] = Form.useForm();
  const submitLogin = async (values: { email: string; password: string; rememberMe?: boolean }) => {
    setBusy(true);
    setError("");
    try {
      await signIn(values.email.trim(), values.password, Boolean(values.rememberMe));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  };
  const submitInvitation = async (values: { email: string; name: string; password: string; invitationToken: string }) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await registerWithInvitation({
        ...values,
        email: values.email.trim(),
        invitationToken: values.invitationToken.trim(),
      });
      setNotice(result.message);
      setInviting(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the invited account.");
    } finally {
      setBusy(false);
    }
  };
  const submitMfa = async (values: { method: "totp" | "recovery"; code: string }) => {
    setBusy(true);
    setError("");
    try {
      await completeMfa(values.code.trim(), values.method);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "MFA verification failed.");
    } finally {
      setBusy(false);
    }
  };
  const securityKey = async () => {
    if (!challenge) return;
    setBusy(true);
    setError("");
    try {
      const options = await api.post<WebAuthnOptions>("/auth/mfa/webauthn/authenticate/options", { mfaToken: challenge.mfaToken });
      const credential = await navigator.credentials.get({
        publicKey: {
          ...options,
          challenge: decodeBase64Url(options.challenge),
          allowCredentials: options.allowCredentials?.map((item) => ({ ...item, id: decodeBase64Url(item.id) })),
        },
      });
      if (!(credential instanceof PublicKeyCredential)) throw new Error("Security key verification was cancelled.");
      const response = credential.response as AuthenticatorAssertionResponse;
      await completeWebAuthn({
        id: credential.id,
        rawId: encodeBase64Url(credential.rawId),
        type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment,
        clientExtensionResults: credential.getClientExtensionResults(),
        response: {
          authenticatorData: encodeBase64Url(response.authenticatorData),
          clientDataJSON: encodeBase64Url(response.clientDataJSON),
          signature: encodeBase64Url(response.signature),
          userHandle: response.userHandle ? encodeBase64Url(response.userHandle) : null,
        },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Security key verification failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="admin-login-shell">
      <section className="admin-login-brand">
        <div className="admin-brand-mark"><SafetyCertificateOutlined /></div>
        <Text className="admin-eyebrow">INTERNAL MCP SERVICE</Text>
        <Title>Company MCP Console</Title>
        <Paragraph>Manage internal MCP tools, backend connections, and service operations.</Paragraph>
        <div className="admin-login-assurance"><LockOutlined /> MFA protected · privileged actions are audited</div>
      </section>
      <Card className="admin-card admin-login-card" bordered={false}>
        <Space align="start" size="middle">
          <div className="admin-mark"><SafetyCertificateOutlined /></div>
          <div><Text className="admin-form-kicker">COMPANY ACCESS</Text><Title level={3}>{challenge ? "Verify your identity" : "Sign in"}</Title></div>
        </Space>
        <Paragraph type="secondary">{challenge ? "Complete your second factor to continue." : inviting ? "Use the one-time invitation token sent by your company administrator." : "Sign in with your company account."}</Paragraph>
        {error && <Alert type="error" showIcon message={error} className="admin-error" />}
        {notice && <Alert type="success" showIcon message={notice} className="admin-error" />}
        {challenge ? <>
          <Form layout="vertical" onFinish={submitMfa} initialValues={{ method: challenge.methods.includes("totp") ? "totp" : "recovery" }}>
            <Form.Item name="method" label="Verification method"><Select options={[...(challenge.methods.includes("totp") ? [{ value: "totp", label: "Authenticator code" }] : []), ...(challenge.methods.includes("recovery") ? [{ value: "recovery", label: "Recovery code" }] : [])]} /></Form.Item>
            <Form.Item name="code" label="Code" rules={[{ required: true }]}><Input size="large" autoComplete="one-time-code" /></Form.Item>
            <Button type="primary" htmlType="submit" block size="large" loading={busy}>Verify and continue</Button>
          </Form>
          {challenge.methods.includes("webauthn") && <Button block onClick={() => void securityKey()} loading={busy}>Use a security key</Button>}
        </> : inviting ? <>
          <Form layout="vertical" onFinish={submitInvitation}>
            <Form.Item name="name" label="Full name" rules={[{ required: true }, { max: 100 }]}><Input size="large" autoComplete="name" /></Form.Item>
            <Form.Item name="email" label="Invited company email" rules={[{ required: true }, { type: "email" }]}><Input size="large" autoComplete="email" /></Form.Item>
            <Form.Item name="invitationToken" label="Invitation token" rules={[{ required: true }, { len: 64 }]}><Input size="large" autoComplete="one-time-code" /></Form.Item>
            <Form.Item name="password" label="Password" rules={[{ required: true }, { min: 8 }]}><Input.Password size="large" autoComplete="new-password" /></Form.Item>
            <Button type="primary" htmlType="submit" block size="large" loading={busy}>Create account</Button>
          </Form>
          <Button type="link" block onClick={() => { setInviting(false); setError(""); setNotice(""); }}>Back to sign in</Button>
        </> : <>
        <Form form={form} layout="vertical" onFinish={submitLogin} initialValues={{ rememberMe: true }}>
          <Form.Item name="email" label="Company email" rules={[{ required: true }, { type: "email" }]}><Input size="large" autoComplete="username" /></Form.Item>
          <Form.Item name="password" label="Password" rules={[{ required: true }]}><Input.Password size="large" autoComplete="current-password" /></Form.Item>
          <Form.Item name="rememberMe" valuePropName="checked"><Checkbox>Keep me signed in</Checkbox></Form.Item>
          <Button type="primary" htmlType="submit" block size="large" loading={busy} icon={<LockOutlined />}>Sign in</Button>
        </Form>
        <Button type="link" block onClick={() => { setInviting(true); setError(""); setNotice(""); }}>Have an invitation? Create account</Button>
        </>}
        <Text className="admin-login-footnote">Access tokens stay in memory; refresh tokens remain in a secure HttpOnly cookie.</Text>
      </Card>
    </main>
  );
}

function MfaEnrollment({ onSignOut }: { onSignOut: () => void }) {
  const { message } = AntApp.useApp();
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form] = Form.useForm();
  const begin = async () => {
    setBusy(true);
    setError("");
    try { setSetup(await mfaService.beginTotpSetup()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start authenticator setup."); }
    finally { setBusy(false); }
  };
  const confirm = async ({ code }: { code: string }) => {
    if (!setup) return;
    setBusy(true);
    setError("");
    try { setRecoveryCodes((await mfaService.confirmTotpSetup(setup.deviceId, code.trim())).recoveryCodes); message.success("Authenticator enabled"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Code verification failed."); }
    finally { setBusy(false); }
  };
  return <main className="admin-login-shell"><section className="admin-login-brand"><div className="admin-brand-mark"><SafetyCertificateOutlined /></div><Text className="admin-eyebrow">COMPANY ACCOUNT SECURITY</Text><Title>Set up multi-factor authentication</Title><Paragraph>Add an authenticator app to protect access to internal MCP tools and service operations.</Paragraph></section><Card className="admin-card admin-login-card" bordered={false}><Title level={3}>{recoveryCodes ? "Save your recovery codes" : setup ? "Connect your authenticator" : "MFA setup required"}</Title><Paragraph type="secondary">{recoveryCodes ? "These codes are shown once. Store them somewhere private; each code can be used once." : "MFA is required for operator access."}</Paragraph>{error && <Alert type="error" showIcon message={error} />}{recoveryCodes ? <><div className="admin-recovery-codes">{recoveryCodes.map((code) => <code key={code}>{code}</code>)}</div><Button type="primary" block size="large" onClick={onSignOut}>Sign out and sign in again</Button></> : setup ? <><div className="admin-totp-secret"><Text strong>Authenticator secret</Text><code>{setup.secret}</code><Input readOnly value={setup.otpauthUri} onFocus={(event) => event.currentTarget.select()} /></div><Form form={form} layout="vertical" onFinish={confirm}><Form.Item name="code" label="6-digit authenticator code" rules={[{ required: true }, { len: 6 }]}><Input size="large" inputMode="numeric" maxLength={6} /></Form.Item><Button type="primary" htmlType="submit" block size="large" loading={busy}>Verify and enable MFA</Button></Form></> : <Button type="primary" block size="large" loading={busy} onClick={() => void begin()}>Set up authenticator</Button>}<Button type="text" block onClick={onSignOut}>Sign out</Button></Card></main>;
}

function Dashboard({ onSignOut }: { onSignOut: () => void }) {
  const { message } = AntApp.useApp();
  const [view, setView] = useState<View>("overview");
  const [tools, setTools] = useState<ToolRow[]>([]);
  const [backends, setBackends] = useState<BackendRow[]>([]);
  const [audit, setAudit] = useState<OperatorAuditEvent[]>([]);
  const [readiness, setReadiness] = useState<ReadinessReport | null>(null);
  const [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [toolRows, backendRows, system] = await Promise.all([
        api.get<ToolRow[]>("/tools"),
        api.get<BackendRow[]>("/backends"),
        getReadiness(),
      ]);
      setTools(toolRows);
      setBackends(backendRows);
      setReadiness(system);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "Could not load the server overview.");
    } finally {
      setLoading(false);
    }
  }, [message]);
  const refreshAudit = useCallback(async () => {
    setLoading(true);
    try { setAudit(await operatorService.audit()); }
    catch (cause) { message.error(cause instanceof Error ? cause.message : "Could not load the audit log."); }
    finally { setLoading(false); }
  }, [message]);
  useEffect(() => {
    if (view === "audit") void refreshAudit();
    else void refresh();
  }, [view, refresh, refreshAudit]);

  const toolColumns: ColumnsType<ToolRow> = [
    { title: "Tool", dataIndex: "name", render: (name: string, row) => <><Text strong>{name}</Text><br /><Text type="secondary">{row.normalizedName}</Text></> },
    { title: "Description", dataIndex: "description", ellipsis: true },
    { title: "Status", dataIndex: "status", render: (status: string) => <Tag color={status === "ARCHIVED" ? "default" : "green"}>{status}</Tag> },
    { title: "Updated", dataIndex: "updatedAt", render: (date: string) => date ? new Date(date).toLocaleString() : "—" },
  ];
  const backendColumns: ColumnsType<BackendRow> = [
    { title: "Connection", dataIndex: "name", render: (name: string, row) => <><Text strong>{name}</Text><br /><Text type="secondary">{row.slug}</Text></> },
    { title: "Endpoint", dataIndex: "baseUrl", ellipsis: true },
    { title: "Authentication", dataIndex: "authMode" },
    { title: "Timeout", dataIndex: "timeoutMs", render: (ms: number) => `${ms} ms` },
    { title: "Status", dataIndex: "status", render: (status: string) => <Tag color={status === "ACTIVE" ? "green" : "default"}>{status}</Tag> },
  ];
  const auditColumns: ColumnsType<OperatorAuditEvent> = [
    { title: "Action", dataIndex: "action", render: (value: string) => <Text strong>{value}</Text> },
    { title: "Target", dataIndex: "targetType", render: (target: string, row) => <><Tag>{target}</Tag><Text code>{row.targetId ?? "—"}</Text></> },
    { title: "Time", dataIndex: "createdAt", render: (date: string) => new Date(date).toLocaleString() },
    { title: "Details", dataIndex: "metadata", render: (metadata: unknown) => <Text type="secondary">{JSON.stringify(metadata ?? {})}</Text> },
  ];

  return <Layout className="admin-layout">
    <Sider className="admin-sider" width={252} theme="light"><div className="admin-brand"><div className="admin-mark"><SafetyCertificateOutlined /></div><div><Text strong>Company MCP</Text><Text type="secondary">Internal service console</Text></div></div><Menu mode="inline" selectedKeys={[view]} onClick={({ key }) => setView(key as View)} items={[
      { key: "overview", icon: <HeartOutlined />, label: "Overview" },
      { key: "tools", icon: <ToolOutlined />, label: "MCP tools" },
      { key: "backends", icon: <ApiOutlined />, label: "Backend connections" },
      { key: "audit", icon: <AuditOutlined />, label: "Audit log" },
      { key: "health", icon: <DatabaseOutlined />, label: "System health" },
    ]} /><div className="admin-sider-foot"><Text type="secondary">Private company deployment</Text></div></Sider>
    <Layout><Header className="admin-header"><div><Text className="admin-header-kicker">INTERNAL OPERATIONS</Text><Text strong>{view === "overview" ? "Service overview" : view === "tools" ? "MCP tools" : view === "backends" ? "Backend connections" : view === "audit" ? "Audit log" : "System health"}</Text></div><Space><Button icon={<ReloadOutlined />} onClick={() => void (view === "audit" ? refreshAudit() : refresh())}>Refresh</Button><Button icon={<LogoutOutlined />} onClick={onSignOut}>Sign out</Button></Space></Header>
      <Content className="admin-content">
        {loading && <div className="admin-global-loading"><Spin size="small" /></div>}
        {view === "overview" && <div className="admin-section-stack"><div className="admin-welcome"><div><Text className="admin-eyebrow">COMPANY MCP SERVICE</Text><Title level={2}>Service overview</Title><Text type="secondary">Manage internal tools, connected backends, and server operations.</Text></div><Tag color={readiness ? "success" : "default"}>{readiness ? "READY" : "CHECK STATUS"}</Tag></div><div className="admin-stat-grid"><Card className="admin-stat-card"><Statistic title="MCP tools" value={tools.length} prefix={<ToolOutlined />} /></Card><Card className="admin-stat-card"><Statistic title="Backend connections" value={backends.length} prefix={<ApiOutlined />} /></Card><Card className="admin-stat-card"><Statistic title="API readiness" value={readiness ? "Ready" : "Unknown"} prefix={<HeartOutlined />} valueStyle={{ fontSize: 22, color: readiness ? "#16845b" : undefined }} /></Card></div><Card className="admin-panel" title="Quick links"><Space wrap><Button type="primary" icon={<ToolOutlined />} onClick={() => setView("tools")}>Review tools</Button><Button icon={<ApiOutlined />} onClick={() => setView("backends")}>Review backends</Button><Button icon={<AuditOutlined />} onClick={() => setView("audit")}>View audit log</Button><a href="/docs" target="_blank" rel="noreferrer"><Button>API reference</Button></a></Space></Card></div>}
        {view === "tools" && <div className="admin-section-stack"><Title level={2}>MCP tools</Title><Text type="secondary">Tools registered on this company's MCP server.</Text><Card className="admin-panel"><Table rowKey="id" columns={toolColumns} dataSource={tools} loading={loading} pagination={{ pageSize: 20 }} locale={{ emptyText: "No tools are configured yet." }} /></Card></div>}
        {view === "backends" && <div className="admin-section-stack"><Title level={2}>Backend connections</Title><Text type="secondary">Internal services exposed through the MCP tools.</Text><Card className="admin-panel"><Table rowKey="id" columns={backendColumns} dataSource={backends} loading={loading} pagination={{ pageSize: 20 }} locale={{ emptyText: "No backend connections are configured yet." }} /></Card></div>}
        {view === "audit" && <div className="admin-section-stack"><Title level={2}>Audit log</Title><Text type="secondary">Recent operator actions performed on this installation.</Text><Card className="admin-panel"><Table rowKey="id" columns={auditColumns} dataSource={audit} loading={loading} pagination={{ pageSize: 20 }} /></Card></div>}
        {view === "health" && <div className="admin-section-stack"><Title level={2}>System health</Title>{readiness ? <div className="admin-stat-grid"><Card className="admin-stat-card"><Statistic title="API readiness" value="Ready" prefix={<HeartOutlined />} valueStyle={{ color: "#16845b", fontSize: 22 }} /></Card><Card className="admin-stat-card"><Statistic title="Database latency" value={readiness.checks.database.latencyMs} suffix="ms" prefix={<DatabaseOutlined />} /></Card><Card className="admin-stat-card"><Statistic title="Database connections" value={readiness.checks.database.pool.total} prefix={<DatabaseOutlined />} /><Text type="secondary">{readiness.checks.database.pool.active} active · {readiness.checks.database.pool.idle} idle</Text></Card><Card className="admin-stat-card"><Statistic title="Redis" value={readiness.checks.redis?.status ?? "Not configured"} prefix={<ApiOutlined />} /></Card></div> : <Alert type="error" showIcon message="Readiness endpoint is unavailable" description="Check the API and database from the deployment host." />}<Card className="admin-panel" title="Operator links"><Space wrap><a href="http://127.0.0.1:3002" target="_blank" rel="noreferrer">Grafana</a><a href="http://127.0.0.1:9091" target="_blank" rel="noreferrer">Prometheus</a><a href="/docs" target="_blank" rel="noreferrer">API reference</a></Space></Card></div>}
      </Content>
    </Layout>
  </Layout>;
}

export function AdminPortalPage() {
  const { session, loading, signOut } = useAuth();
  const [gate, setGate] = useState<"checking" | "setup" | "dashboard" | "denied">("checking");
  const [checkError, setCheckError] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!session) { setGate("checking"); setCheckError(""); return; }
    setChecking(true);
    setGate("checking");
    void (async () => {
      try {
        const status = await mfaService.status();
        if (!alive) return;
        if (!status.enabled) { setGate("setup"); return; }
        await operatorService.overview();
        if (alive) setGate("dashboard");
      } catch (cause) {
        if (!alive) return;
        setCheckError(cause instanceof Error ? cause.message : "Access check failed.");
        setGate("denied");
      } finally { if (alive) setChecking(false); }
    })();
    return () => { alive = false; };
  }, [session?.accessToken]);
  if (loading || checking || (session && gate === "checking")) return <div className="admin-boot"><Spin size="large" /><Text type="secondary">Checking company access…</Text></div>;
  if (!session) return <SignIn />;
  if (gate === "setup") return <MfaEnrollment onSignOut={() => { void signOut(); }} />;
  if (gate === "denied") return <main className="admin-login-shell"><section className="admin-login-brand"><div className="admin-brand-mark"><SafetyCertificateOutlined /></div><Text className="admin-eyebrow">COMPANY ACCESS CHECK</Text><Title>Operator access isn’t enabled</Title><Paragraph>This console requires an active internal operator account and an MFA-verified session.</Paragraph></section><Card className="admin-card admin-login-card"><Alert type="warning" showIcon message="The server denied access to the operator console." description="Ask your company administrator to provision internal operator access and MFA for this account." /><Text className="admin-access-diagnostic">Diagnostic response: {checkError}</Text><Button type="primary" block size="large" icon={<LogoutOutlined />} onClick={() => void signOut()}>Sign out</Button></Card></main>;
  return <Dashboard onSignOut={() => { void signOut(); }} />;
}
