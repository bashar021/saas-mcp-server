import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, App as AntApp, Avatar, Badge, Button, Card, Checkbox, Descriptions, Drawer, Empty, Form, Input, Layout, Menu, Modal, Select, Space, Spin, Statistic, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ApiOutlined, AppstoreOutlined, ArrowRightOutlined, AuditOutlined, BankOutlined, BarChartOutlined, CreditCardOutlined, CustomerServiceOutlined, DashboardOutlined, DatabaseOutlined, FileProtectOutlined, HeartOutlined, LockOutlined, LogoutOutlined, ReloadOutlined, SafetyCertificateOutlined, SearchOutlined, SettingOutlined, TeamOutlined, LinkOutlined } from "@ant-design/icons";
import { useAuth } from "../auth/AuthProvider";
import { api } from "../services/httpClient";
import { platformAdminService, type AdminAuditEvent, type OrganizationDetails, type OrganizationRow, type PlatformOverview, type PrivacyRequest } from "../services/platformAdminService";
import { mfaService, type TotpSetup } from "../services/mfaService";
import { productCatalogService, type CatalogProduct } from "../services/productCatalogService";
import { getReadiness, type ReadinessReport } from "../services/operationsService";

const { Header, Sider, Content } = Layout;
const { Title, Text, Paragraph } = Typography;
type View = "overview" | "organizations" | "privacy" | "catalog" | "usage" | "billing" | "services" | "integrations" | "security" | "audit" | "operations" | "support" | "settings" | "access";

const unavailableAreas: Record<Exclude<View, "overview" | "organizations" | "privacy" | "catalog" | "audit" | "operations">, { title: string; description: string; visibility: string[]; controls: string[] }> = {
  usage: { title: "Usage & quotas", description: "Understand usage by organization and intervene when limits or abuse thresholds are reached.", visibility: ["Usage against plan limits", "Rate-limit and quota-denial trends", "Top organizations by resource consumption"], controls: ["Apply a time-bound quota override", "Reconcile a usage counter", "Set an audited abuse hold"] },
  billing: { title: "Billing & revenue", description: "Manage the commercial lifecycle of every organization from one operator workspace.", visibility: ["Subscription state and renewal dates", "Revenue, failed payments, invoices and credits", "Provider reconciliation and webhook health"], controls: ["Change or correct a plan", "Apply a credit or retry a payment", "Cancel or resume with a recorded reason"] },
  services: { title: "MCP services", description: "Operate the MCP service registry and investigate health and execution issues across tenants.", visibility: ["Backend endpoint health and last check", "Tool versions, publish state and policy", "Execution errors, latency and tenant impact"], controls: ["Disable a compromised backend or tool", "Review a published version and access policy", "Retry a safe operation with an audit reason"] },
  integrations: { title: "Integrations & jobs", description: "Monitor outbound webhooks and background work so tenant events are delivered reliably.", visibility: ["Queue depth, age, retries and failed jobs", "Webhook delivery rates and recent failures", "Email provider readiness"], controls: ["Pause or replay a delivery", "Retry or cancel a failed job", "Rotate a tenant integration secret"] },
  security: { title: "Security center", description: "Investigate identity, session, key, network, and privacy risks across the service.", visibility: ["Admin and customer MFA/session posture", "Suspicious authentication and IP activity", "Key age/use, quarantined assets and incident state"], controls: ["Revoke a session or credential", "Block an abusive source", "Open and resolve an audited incident"] },
  support: { title: "Support workspace", description: "Give service operators the context and traceability needed to resolve customer-impacting cases.", visibility: ["Support case, account owner and communication timeline", "Onboarding blockers and recent account changes", "Service impact and linked audit events"], controls: ["Assign a case and add internal notes", "Start a customer-approved support workflow", "Escalate with an incident reference"] },
  settings: { title: "Platform settings", description: "Manage guarded platform-wide configuration, rollout, and maintenance controls.", visibility: ["Feature-flag state and rollout scope", "Provider readiness without secret values", "Maintenance, retention and policy posture"], controls: ["Change a setting with validation and audit", "Stage a feature rollout", "Enable a time-bound maintenance banner"] },
  access: { title: "Administrator access", description: "Manage named platform operators with roles, approvals, strong authentication, and reviewable access history.", visibility: ["Operator roster and assigned capabilities", "MFA and active-session posture", "Pending approvals and access reviews"], controls: ["Invite or revoke an operator", "Request time-limited elevated access", "Approve sensitive actions with a second operator"] },
};

const viewTitles: Record<View, string> = {
  overview: "Overview", organizations: "Organizations", privacy: "Privacy queue", catalog: "Product catalogue",
  usage: "Usage & quotas", billing: "Billing & revenue", services: "MCP services", integrations: "Integrations & jobs",
  security: "Security center", audit: "Audit & activity", operations: "Operations", support: "Support workspace",
  settings: "Platform settings", access: "Administrator access",
};

function formatMoney(amount: number, currency: string, interval: string | null, intervalCount: number) {
  const value = new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase(), maximumFractionDigits: 2 }).format(amount / 100);
  return `${value}${interval ? ` / ${intervalCount > 1 ? `${intervalCount} ` : ""}${interval}${intervalCount > 1 ? "s" : ""}` : ""}`;
}

interface WebAuthnOptions { challenge: string; timeout?: number; rpId?: string; userVerification?: UserVerificationRequirement; allowCredentials?: Array<{ id: string; type: "public-key"; transports?: AuthenticatorTransport[] }> }
function decodeBase64Url(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = window.atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer;
}
function encodeBase64Url(value: ArrayBuffer): string {
  return window.btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function SignIn() {
  const { signIn, completeMfa, completeWebAuthn, challenge } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form] = Form.useForm();
  const submitLogin = async (values: { email: string; password: string; rememberMe?: boolean }) => {
    setBusy(true); setError("");
    try { await signIn(values.email.trim(), values.password, Boolean(values.rememberMe)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to sign in."); }
    finally { setBusy(false); }
  };
  const submitMfa = async (values: { method: "totp" | "recovery"; code: string }) => {
    setBusy(true); setError("");
    try { await completeMfa(values.code.trim(), values.method); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "MFA verification failed."); }
    finally { setBusy(false); }
  };
  const securityKey = async () => {
    if (!challenge) return;
    setBusy(true); setError("");
    try {
      const options = await api.post<WebAuthnOptions>("/auth/mfa/webauthn/authenticate/options", { mfaToken: challenge.mfaToken });
      const credential = await navigator.credentials.get({ publicKey: { ...options, challenge: decodeBase64Url(options.challenge), allowCredentials: options.allowCredentials?.map((item) => ({ ...item, id: decodeBase64Url(item.id) })) } });
      if (!(credential instanceof PublicKeyCredential)) throw new Error("Security key verification was cancelled.");
      const response = credential.response as AuthenticatorAssertionResponse;
      await completeWebAuthn({ id: credential.id, rawId: encodeBase64Url(credential.rawId), type: credential.type, authenticatorAttachment: credential.authenticatorAttachment, clientExtensionResults: credential.getClientExtensionResults(), response: { authenticatorData: encodeBase64Url(response.authenticatorData), clientDataJSON: encodeBase64Url(response.clientDataJSON), signature: encodeBase64Url(response.signature), userHandle: response.userHandle ? encodeBase64Url(response.userHandle) : null } });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Security key verification failed."); }
    finally { setBusy(false); }
  };
  return <main className="admin-login-shell"><section className="admin-login-brand"><div className="admin-brand-mark"><SafetyCertificateOutlined /></div><Text className="admin-eyebrow">MCP PLATFORM · OPERATIONS</Text><Title>Administrator console</Title><Paragraph>Operate customer organizations, product configuration, privacy workflows, and service health from one secure control plane.</Paragraph><div className="admin-login-assurance"><LockOutlined /> MFA protected · privileged actions are audited</div></section><Card className="admin-card admin-login-card" bordered={false}><Space align="start" size="middle"><div className="admin-mark"><SafetyCertificateOutlined /></div><div><Text className="admin-form-kicker">RESTRICTED ACCESS</Text><Title level={3}>{challenge ? "Verify your identity" : "Sign in"}</Title></div></Space><Paragraph type="secondary">{challenge ? "Complete your second factor to continue." : "Use your provisioned platform administrator account."}</Paragraph>{error && <Alert type="error" showIcon message={error} className="admin-error" />}{challenge ? <><Form layout="vertical" onFinish={submitMfa} initialValues={{ method: challenge.methods.includes("totp") ? "totp" : "recovery" }}><Form.Item name="method" label="Verification method"><Select options={[...(challenge.methods.includes("totp") ? [{ value: "totp", label: "Authenticator code" }] : []), ...(challenge.methods.includes("recovery") ? [{ value: "recovery", label: "Recovery code" }] : [])]} /></Form.Item><Form.Item name="code" label="Code" rules={[{ required: true }]}><Input size="large" autoComplete="one-time-code" /></Form.Item><Button type="primary" htmlType="submit" block size="large" loading={busy}>Verify and continue</Button></Form>{challenge.methods.includes("webauthn") && <Button block onClick={() => void securityKey()} loading={busy}>Use a security key</Button>}</> : <Form form={form} layout="vertical" onFinish={submitLogin} initialValues={{ rememberMe: true }}><Form.Item name="email" label="Administrator email" rules={[{ required: true }, { type: "email" }]}><Input size="large" autoComplete="username" /></Form.Item><Form.Item name="password" label="Password" rules={[{ required: true }]}><Input.Password size="large" autoComplete="current-password" /></Form.Item><Form.Item name="rememberMe" valuePropName="checked"><Checkbox>Keep me signed in</Checkbox></Form.Item><Button type="primary" htmlType="submit" block size="large" loading={busy} icon={<LockOutlined />}>Sign in</Button></Form>}<Text className="admin-login-footnote">Access tokens stay in memory; refresh tokens remain in a secure HttpOnly cookie.</Text></Card></main>;
}

function Dashboard({ onSignOut }: { onSignOut: () => void }) {
  const { message } = AntApp.useApp();
  const [view, setView] = useState<View>("overview");
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationRow[]>([]);
  const [organizationOptions, setOrganizationOptions] = useState<OrganizationRow[]>([]);
  const [organizationOffset, setOrganizationOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [selectedPrivacyOrg, setSelectedPrivacyOrg] = useState<string>();
  const [privacyOrgSearch, setPrivacyOrgSearch] = useState("");
  const [privacy, setPrivacy] = useState<PrivacyRequest[]>([]);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [readiness, setReadiness] = useState<ReadinessReport | null>(null);
  const [audit, setAudit] = useState<AdminAuditEvent[]>([]);
  const [auditQuery, setAuditQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [overviewLoadedAt, setOverviewLoadedAt] = useState<Date | null>(null);
  const [selected, setSelected] = useState<OrganizationDetails | null>(null);
  const [detailPrivacy, setDetailPrivacy] = useState<PrivacyRequest[]>([]);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [request, setRequest] = useState<PrivacyRequest | null>(null);
  const [form] = Form.useForm();

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const [summary, system] = await Promise.all([platformAdminService.overview(), getReadiness().catch(() => null)]);
      setOverview(summary); setReadiness(system); setOverviewLoadedAt(new Date());
    }
    catch (e) { message.error(e instanceof Error ? e.message : "Could not load platform overview"); }
    finally { setLoading(false); }
  }, [message]);

  const loadOrganizations = useCallback(async (q = query, offset = 0, limit = 25) => {
    const term = q.trim();
    if (term.length === 1) { message.info("Enter at least 2 characters to search, or clear the search to list all organizations."); return; }
    setLoading(true);
    try {
      const result = await platformAdminService.organizations(term, limit, offset);
      setOrganizations(result.data); setTotal(result.total); setOrganizationOffset(result.offset);
    } catch (e) { message.error(e instanceof Error ? e.message : "Could not load organizations"); }
    finally { setLoading(false); }
  }, [message, query]);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try { setAudit(await platformAdminService.audit()); }
    catch (e) { message.error(e instanceof Error ? e.message : "Could not load audit history"); }
    finally { setLoading(false); }
  }, [message]);

  const loadPrivacy = useCallback(async (organizationId: string) => {
    setLoading(true);
    try { setPrivacy(await platformAdminService.privacyRequests(organizationId)); }
    catch (e) { message.error(e instanceof Error ? e.message : "Could not load privacy requests"); }
    finally { setLoading(false); }
  }, [message]);

  const searchPrivacyOrganizations = async () => {
    const term = privacyOrgSearch.trim();
    if (term.length < 2) { message.info("Enter at least 2 characters to find an organization."); return; }
    setLoading(true);
    try {
      const result = await platformAdminService.organizations(term, 100, 0);
      setOrganizationOptions(result.data); setSelectedPrivacyOrg(undefined); setPrivacy([]);
      if (!result.data.length) message.info("No matching organizations found.");
    } catch (e) { message.error(e instanceof Error ? e.message : "Could not search organizations"); }
    finally { setLoading(false); }
  };

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try { setCatalog(await productCatalogService.list()); }
    catch (e) { message.error(e instanceof Error ? e.message : "Could not load product catalogue"); }
    finally { setLoading(false); }
  }, [message]);

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    try { setReadiness(await getReadiness()); }
    catch (e) { setReadiness(null); message.error(e instanceof Error ? e.message : "Readiness check failed"); }
    finally { setLoading(false); }
  }, [message]);

  useEffect(() => {
    if (view === "overview") void loadOverview();
    else if (view === "organizations") void loadOrganizations(query, organizationOffset);
    else if (view === "privacy") {
      if (!organizationOptions.length) void platformAdminService.organizations("", 100, 0).then((result) => setOrganizationOptions(result.data)).catch((e) => message.error(e instanceof Error ? e.message : "Could not load organizations"));
      if (selectedPrivacyOrg) void loadPrivacy(selectedPrivacyOrg);
    } else if (view === "catalog") void loadCatalog();
    else if (view === "audit") void loadAudit();
    else if (view === "operations") void loadReadiness();
  }, [view]);

  const openOrganization = async (row: OrganizationRow) => {
    setLoading(true);
    try {
      const [details, requests] = await Promise.all([platformAdminService.organization(row.id), platformAdminService.privacyRequests(row.id)]);
      setSelected(details); setDetailPrivacy(requests);
    } catch (e) { message.error(e instanceof Error ? e.message : "Could not load organization details"); }
    finally { setLoading(false); }
  };

  const openUpdate = (item: PrivacyRequest) => {
    setRequest(item); form.setFieldsValue({ status: item.status, identityVerified: false }); setPrivacyOpen(true);
  };

  const savePrivacy = async (values: { status: string; identityVerified: boolean; reason?: string; resolutionNotes?: string }) => {
    const organizationId = selected?.id ?? selectedPrivacyOrg;
    if (!organizationId || !request) return;
    setLoading(true);
    try {
      await platformAdminService.updatePrivacyRequest(organizationId, request.id, values);
      message.success("Privacy request updated");
      if (selected) setDetailPrivacy(await platformAdminService.privacyRequests(organizationId));
      else setPrivacy(await platformAdminService.privacyRequests(organizationId));
      setPrivacyOpen(false); setRequest(null);
    } catch (e) { message.error(e instanceof Error ? e.message : "Could not update privacy request"); }
    finally { setLoading(false); }
  };

  const statusOptions = useMemo(() => ({
    SUBMITTED: ["ACKNOWLEDGED", "VERIFYING", "REJECTED"], ACKNOWLEDGED: ["VERIFYING", "PROCESSING", "REJECTED"],
    VERIFYING: ["PROCESSING", "REJECTED"], PROCESSING: ["EXTENDED", "FULFILLED", "REJECTED"],
    EXTENDED: ["PROCESSING", "FULFILLED", "REJECTED"], FULFILLED: ["CLOSED"], REJECTED: ["CLOSED"], CLOSED: [],
  }[request?.status ?? "CLOSED"] ?? []), [request]);

  const organizationsColumns: ColumnsType<OrganizationRow> = [
    { title: "Organization", dataIndex: "name", render: (_value, row) => <Button type="link" className="admin-table-link" onClick={() => void openOrganization(row)}>{row.name}</Button> },
    { title: "Plan", dataIndex: "plan", render: (value: string) => <Tag color="blue">{value}</Tag> },
    { title: "Status", dataIndex: "status", render: (value: string) => <Tag color={value === "ACTIVE" ? "green" : "default"}>{value}</Tag> },
    { title: "Slug", dataIndex: "slug" },
    { title: "Created", dataIndex: "createdAt", render: (value: string) => new Date(value).toLocaleDateString() },
    { title: "", render: (_value, row) => <Button type="link" onClick={() => void openOrganization(row)}>View account</Button> },
  ];
  const privacyColumns: ColumnsType<PrivacyRequest> = [
    { title: "Request type", dataIndex: "type", render: (value: string) => <Text strong>{value}</Text> },
    { title: "Status", dataIndex: "status", render: (value: string) => <Tag>{value}</Tag> },
    { title: "Due date", dataIndex: "dueAt", render: (value: string) => new Date(value).toLocaleDateString() },
    { title: "Assigned to", dataIndex: "assignedTo", render: (value: string | null) => value || <Text type="secondary">Unassigned</Text> },
    { title: "Submitted", dataIndex: "createdAt", render: (value: string) => new Date(value).toLocaleDateString() },
    { title: "", render: (_value, item) => <Button type="link" onClick={() => openUpdate(item)}>Review request</Button> },
  ];
  const auditColumns: ColumnsType<AdminAuditEvent> = [
    { title: "Action", dataIndex: "action", render: (value: string) => <Text strong>{value}</Text> },
    { title: "Target", render: (_value, item) => <><Tag>{item.targetType}</Tag><Text code>{item.targetId ?? "Platform"}</Text></> },
    { title: "Time", dataIndex: "createdAt", render: (value: string) => new Date(value).toLocaleString() },
    { title: "Details", dataIndex: "metadata", render: (value: unknown) => <Text type="secondary">{JSON.stringify(value ?? {})}</Text> },
  ];
  const filteredAudit = audit.filter((event) => `${event.action} ${event.targetType} ${event.targetId ?? ""}`.toLowerCase().includes(auditQuery.toLowerCase()));
  const totalOrganizations = overview ? Object.values(overview.organizations).reduce((sum, value) => sum + value, 0) : 0;
  const totalUsers = overview ? Object.values(overview.users).reduce((sum, value) => sum + value, 0) : 0;
  const activeOrganizations = overview?.organizations.ACTIVE ?? 0;
  const suspendedOrganizations = overview?.organizations.SUSPENDED ?? 0;
  const activePlans = Object.values(overview?.activePlanDistribution ?? {}).reduce((sum, value) => sum + value, 0);

  const menuItems = [
    { type: "group" as const, label: "COMMAND", children: [
      { key: "overview", icon: <DashboardOutlined />, label: "Overview" },
      { key: "organizations", icon: <BankOutlined />, label: "Organizations" },
      { key: "privacy", icon: <FileProtectOutlined />, label: "Privacy queue" },
    ] },
    { type: "group" as const, label: "PRODUCT & REVENUE", children: [
      { key: "catalog", icon: <AppstoreOutlined />, label: "Product catalogue" },
      { key: "usage", icon: <BarChartOutlined />, label: <NavLabel title="Usage & quotas" state="API needed" /> },
      { key: "billing", icon: <CreditCardOutlined />, label: <NavLabel title="Billing & revenue" state="API needed" /> },
      { key: "services", icon: <ApiOutlined />, label: <NavLabel title="MCP services" state="API needed" /> },
      { key: "integrations", icon: <LinkOutlined />, label: <NavLabel title="Integrations & jobs" state="API needed" /> },
    ] },
    { type: "group" as const, label: "TRUST & OPERATIONS", children: [
      { key: "security", icon: <SafetyCertificateOutlined />, label: <NavLabel title="Security center" state="API needed" /> },
      { key: "audit", icon: <AuditOutlined />, label: "Audit & activity" },
      { key: "operations", icon: <DatabaseOutlined />, label: "System health" },
    ] },
    { type: "group" as const, label: "ADMINISTRATION", children: [
      { key: "support", icon: <CustomerServiceOutlined />, label: <NavLabel title="Support workspace" state="Planned" /> },
      { key: "settings", icon: <SettingOutlined />, label: <NavLabel title="Platform settings" state="API needed" /> },
      { key: "access", icon: <TeamOutlined />, label: <NavLabel title="Admin access" state="API needed" /> },
    ] },
  ];

  const renderCapability = (key: Exclude<View, "overview" | "organizations" | "privacy" | "catalog" | "audit" | "operations">) => {
    const capability = unavailableAreas[key];
    return <div className="admin-section-stack"><PageIntro title={capability.title} subtitle={capability.description} /><Alert showIcon type="warning" message="Platform-wide API support is not available yet" description="This area is included in the operator product plan, but current APIs are tenant-scoped or read-only. No simulated or unsafe controls are shown here." /><div className="admin-feature-grid"><Card title="Operator visibility" className="admin-panel">{capability.visibility.map((item, index) => <div className="admin-feature-row" key={item}><span className="admin-feature-index">0{index + 1}</span><Text>{item}</Text><Tag color="gold">API needed</Tag></div>)}</Card><Card title="Operator controls" className="admin-panel">{capability.controls.map((item, index) => <div className="admin-feature-row" key={item}><span className="admin-feature-index">0{index + 1}</span><Text>{item}</Text><Tag>Not wired</Tag></div>)}</Card></div><Card className="admin-panel admin-api-gap"><Text strong>What must be built before this can be operated safely</Text><Paragraph type="secondary">A platform-admin endpoint with cross-tenant authorization, reason/ticket capture, validation, and an immutable audit event for each read or change. The existing tenant API must not be used to bypass organization boundaries.</Paragraph></Card></div>;
  };

  const refreshCurrent = () => {
    if (view === "overview") void loadOverview();
    else if (view === "organizations") void loadOrganizations(query, organizationOffset);
    else if (view === "privacy" && selectedPrivacyOrg) void loadPrivacy(selectedPrivacyOrg);
    else if (view === "catalog") void loadCatalog();
    else if (view === "audit") void loadAudit();
    else if (view === "operations") void loadReadiness();
  };

  return <Layout className="admin-layout">
    <Sider width={268} breakpoint="lg" collapsedWidth="0" className="admin-sider">
      <div className="admin-sider-brand"><div className="admin-brand-mark"><SafetyCertificateOutlined /></div><div><Text strong>MCP Control Plane</Text><Text type="secondary">Service administrator</Text></div></div>
      <Menu mode="inline" selectedKeys={[view]} onClick={({ key }) => setView(key as View)} items={menuItems} />
      <div className="admin-sider-note"><SafetyCertificateOutlined /><span>Privileged console<br /><Text type="secondary">MFA verified · actions audited</Text></span></div>
    </Sider>
    <Layout>
      <Header className="admin-header">
        <div><Text className="admin-eyebrow">CONTROL PLANE / {viewTitles[view].toUpperCase()}</Text><Title level={4}>{viewTitles[view]}</Title></div>
        <Space><Tag color="green" className="admin-live-badge"><span className="admin-live-dot" /> Console live</Tag><Button icon={<ReloadOutlined />} onClick={refreshCurrent}>Refresh</Button><Avatar>{"A"}</Avatar><Button type="text" icon={<LogoutOutlined />} onClick={onSignOut}>Sign out</Button></Space>
      </Header>
      <Content className="admin-content">
        {loading && <div className="admin-global-loading"><Spin size="small" /></div>}
        {view === "overview" && <div className="admin-section-stack admin-dashboard">
          <div className="admin-welcome"><div><Text className="admin-eyebrow">PLATFORM OPERATIONS · {new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</Text><Title level={2}>Platform overview</Title><Text type="secondary">A live snapshot of your customer accounts and core service readiness.</Text><div className="admin-snapshot-time">{overviewLoadedAt ? `Updated ${overviewLoadedAt.toLocaleTimeString()}` : "Loading platform snapshot"}</div></div><Space wrap><Button icon={<AuditOutlined />} onClick={() => setView("audit")}>Review activity</Button><Button type="primary" icon={<BankOutlined />} onClick={() => setView("organizations")}>Organizations <ArrowRightOutlined /></Button></Space></div>
          <div className="admin-stat-grid admin-overview-stats">
            <Card className="admin-stat-card admin-kpi-card"><Statistic title="Organizations" value={totalOrganizations} prefix={<BankOutlined />} /><div className="admin-kpi-foot"><Badge status="success" /><Text>{activeOrganizations.toLocaleString()} active accounts</Text></div></Card>
            <Card className="admin-stat-card admin-kpi-card"><Statistic title="Platform users" value={totalUsers} prefix={<TeamOutlined />} /><div className="admin-kpi-foot"><Text type="secondary">Across all account states</Text></div></Card>
            <Card className="admin-stat-card admin-kpi-card"><Statistic title="Organizations on a plan" value={activePlans} prefix={<AppstoreOutlined />} /><div className="admin-kpi-foot"><Text type="secondary">Current plan distribution</Text></div></Card>
            <Card className={`admin-stat-card admin-kpi-card ${readiness ? "is-healthy" : "is-unknown"}`}><Statistic title="Core API" value={readiness ? "Operational" : "Unknown"} prefix={<HeartOutlined />} valueStyle={{ color: readiness ? "#16845b" : undefined, fontSize: 22 }} /><div className="admin-kpi-foot">{readiness ? <><Badge status="success" /><Text>Database {readiness.checks.database.latencyMs} ms</Text></> : <Text type="secondary">Readiness check unavailable</Text>}</div></Card>
          </div>
          <div className="admin-dashboard-grid">
            <Card className="admin-panel admin-lifecycle-panel" title={<span>Organization lifecycle <Text type="secondary" className="admin-panel-caption">{totalOrganizations.toLocaleString()} total</Text></span>} extra={<Button type="link" onClick={() => setView("organizations")}>Directory <ArrowRightOutlined /></Button>}>
              <div className="admin-lifecycle-summary"><div><Text type="secondary">Active</Text><Text className="admin-lifecycle-number">{activeOrganizations.toLocaleString()}</Text></div><div><Text type="secondary">Suspended</Text><Text className="admin-lifecycle-number warning-number">{suspendedOrganizations.toLocaleString()}</Text></div><div><Text type="secondary">Other states</Text><Text className="admin-lifecycle-number">{Math.max(0, totalOrganizations - activeOrganizations - suspendedOrganizations).toLocaleString()}</Text></div></div>
              <div className="admin-lifecycle-bar" role="img" aria-label={`${activeOrganizations} active and ${suspendedOrganizations} suspended organizations`}><span className="active-segment" style={{ width: `${totalOrganizations ? activeOrganizations / totalOrganizations * 100 : 0}%` }} /><span className="suspended-segment" style={{ width: `${totalOrganizations ? suspendedOrganizations / totalOrganizations * 100 : 0}%` }} /></div>
              <div className="admin-lifecycle-legend"><span><i className="legend-active" />Active</span><span><i className="legend-suspended" />Suspended</span><span><i className="legend-other" />Other</span></div>
              {Object.keys(overview?.organizations ?? {}).length > 0 && <div className="admin-lifecycle-list">{Object.entries(overview!.organizations).filter(([status]) => status !== "ACTIVE" && status !== "SUSPENDED").map(([status, count]) => <div key={status} className="admin-lifecycle-row"><div><Badge status="default" /><Text>{status.toLowerCase().replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())}</Text></div><Text strong>{count.toLocaleString()}</Text></div>)}</div>}
            </Card>
            <Card className="admin-panel admin-plan-panel" title={<span>Plan distribution <Text type="secondary" className="admin-panel-caption">{activePlans.toLocaleString()} assigned</Text></span>} extra={<Button type="link" onClick={() => setView("catalog")}>Catalogue <ArrowRightOutlined /></Button>}>
              {Object.keys(overview?.activePlanDistribution ?? {}).length ? <div className="admin-plan-distribution">{Object.entries(overview!.activePlanDistribution).sort(([, a], [, b]) => b - a).map(([plan, count], index) => <div className="admin-plan-distribution-row" key={plan}><div className="admin-plan-label"><span className={`admin-plan-dot plan-color-${index % 4}`} /><Text strong>{plan}</Text><Text type="secondary">{activePlans ? Math.round(count / activePlans * 100) : 0}%</Text></div><div className="admin-plan-track"><span className={`plan-color-${index % 4}`} style={{ width: `${activePlans ? count / activePlans * 100 : 0}%` }} /></div><Text className="admin-plan-count">{count.toLocaleString()}</Text></div>)}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No active plan data" />}
            </Card>
          </div>
          <div className="admin-dashboard-grid admin-dashboard-lower">
            <Card className="admin-panel" title="Operator shortcuts"><div className="admin-shortcut-grid"><button onClick={() => setView("organizations")}><BankOutlined /><span><Text strong>Organizations</Text><Text type="secondary">Search and inspect accounts</Text></span><ArrowRightOutlined /></button><button onClick={() => setView("privacy")}><FileProtectOutlined /><span><Text strong>Privacy requests</Text><Text type="secondary">Review customer requests</Text></span><ArrowRightOutlined /></button><button onClick={() => setView("audit")}><AuditOutlined /><span><Text strong>Audit activity</Text><Text type="secondary">Trace privileged actions</Text></span><ArrowRightOutlined /></button><button onClick={() => setView("operations")}><HeartOutlined /><span><Text strong>System health</Text><Text type="secondary">Readiness and database pool</Text></span><ArrowRightOutlined /></button></div></Card>
            <Card className="admin-panel admin-service-card" title="Service status" extra={<Button type="link" onClick={() => setView("operations")}>Details <ArrowRightOutlined /></Button>}><div className="admin-service-status"><span className={`admin-status-icon ${readiness ? "status-ok" : "status-unknown"}`}><HeartOutlined /></span><div><Text strong>{readiness ? "Core API ready" : "Readiness not confirmed"}</Text><Text type="secondary">{readiness ? `Database responding in ${readiness.checks.database.latencyMs} ms` : "Open system health to inspect service checks"}</Text></div><Tag color={readiness ? "success" : "default"}>{readiness ? "READY" : "UNKNOWN"}</Tag></div>{readiness && <div className="admin-service-substatus"><div><DatabaseOutlined /><span><Text strong>Database</Text><Text type="secondary">{readiness.checks.database.pool.active} active · {readiness.checks.database.pool.idle} idle</Text></span><Tag color="success">Connected</Tag></div><div><ApiOutlined /><span><Text strong>Redis</Text><Text type="secondary">Background infrastructure</Text></span><Tag color={readiness.checks.redis?.status === "ok" ? "success" : "default"}>{readiness.checks.redis?.status === "ok" ? "Connected" : "Not reported"}</Tag></div></div>}</Card>
          </div>
          <Card className="admin-panel admin-visibility-note"><SafetyCertificateOutlined /><span><Text strong>Dashboard data scope</Text><Text type="secondary">This overview displays counts from the platform overview API and readiness endpoint. Revenue, tenant usage trends, support cases, and webhook delivery need dedicated platform APIs before they can be shown reliably.</Text></span><Button type="link" onClick={() => setView("usage")}>See planned controls</Button></Card>
        </div>}
        {view === "organizations" && <div className="admin-section-stack"><PageIntro title="Organizations" subtitle="Find a customer account and inspect its service footprint." /><Card className="admin-panel"><Form layout="inline" onFinish={() => void loadOrganizations(query, 0)}><Form.Item><Input value={query} onChange={(event) => setQuery(event.target.value)} onPressEnter={() => void loadOrganizations(query, 0)} placeholder="Search organization name or slug" prefix={<SearchOutlined />} allowClear /></Form.Item><Form.Item><Button type="primary" icon={<SearchOutlined />} onClick={() => void loadOrganizations(query, 0)}>Search</Button></Form.Item><Text type="secondary" className="admin-table-count">{total.toLocaleString()} accounts</Text></Form><Table className="admin-table" rowKey="id" columns={organizationsColumns} dataSource={organizations} loading={loading} pagination={{ total, pageSize: 25, current: organizationOffset / 25 + 1, showSizeChanger: false, onChange: (page) => void loadOrganizations(query, (page - 1) * 25) }} /></Card></div>}
        {view === "privacy" && <div className="admin-section-stack"><PageIntro title="Privacy request queue" subtitle="Review identity verification, deadlines, and resolution workflow for an organization." /><Alert showIcon type="info" message="Queue scope is organization-by-organization" description="The backend provides a tenant-scoped operator view today. A unified cross-tenant queue and assignment controls are on the platform API roadmap." /><Card className="admin-panel" title="Choose organization"><Space wrap className="admin-privacy-org-search"><Input value={privacyOrgSearch} onChange={(event) => setPrivacyOrgSearch(event.target.value)} onPressEnter={() => void searchPrivacyOrganizations()} placeholder="Find any organization by name or slug" prefix={<SearchOutlined />} /><Button icon={<SearchOutlined />} onClick={() => void searchPrivacyOrganizations()}>Find organization</Button><Text type="secondary">Search requires at least 2 characters. Results are capped at 100 per search.</Text></Space><Select showSearch optionFilterProp="label" value={selectedPrivacyOrg} onChange={(id) => { setSelectedPrivacyOrg(id); void loadPrivacy(id); }} placeholder="Select an organization" options={organizationOptions.map((org) => ({ value: org.id, label: `${org.name} · ${org.slug}` }))} className="admin-organization-select" /><Table className="admin-table" rowKey="id" columns={privacyColumns} dataSource={privacy} loading={loading} locale={{ emptyText: selectedPrivacyOrg ? "No privacy requests for this organization." : "Choose an organization to load its requests." }} pagination={{ pageSize: 10 }} /></Card></div>}
        {view === "catalog" && <div className="admin-section-stack"><PageIntro title="Product catalogue" subtitle="Published plans and effective entitlements visible to organizations." /><Alert showIcon type="info" message="Read-only catalogue view" description="The backend exposes active public products and prices. Plan editing, price versioning, promotions, and activation controls need a platform-admin catalogue API." /><div className="admin-product-grid">{catalog.map((product) => <Card key={product.slug} className="admin-product-card" bordered><div className="admin-product-top"><Tag color="geekblue">{product.orgPlan}</Tag><Tag>{product.trialDays ? `${product.trialDays} day trial` : "No trial"}</Tag></div><Title level={4}>{product.name}</Title><Text type="secondary">{product.description || "No plan description provided."}</Text><div className="admin-product-price-list">{product.prices.map((price) => <div key={`${price.currency}-${price.interval}-${price.version}`}><Text strong>{formatMoney(price.unitAmount, price.currency, price.interval, price.intervalCount)}</Text><Text type="secondary">{price.type.toLowerCase()} · v{price.version}</Text></div>)}</div><div className="admin-entitlements"><Text className="admin-eyebrow">FEATURE ENTITLEMENTS</Text>{product.entitlements.length ? product.entitlements.slice(0, 6).map((item) => <Tag key={item.entitlementKey}>{item.entitlementKey}: {item.value}</Tag>) : <Text type="secondary">No feature entitlements listed</Text>}{product.entitlements.length > 6 && <Text type="secondary">+{product.entitlements.length - 6} more</Text>}</div></Card>)}{!loading && !catalog.length && <Card className="admin-panel"><Empty description="No active products returned by the catalogue API" /></Card>}</div></div>}
        {view === "audit" && <div className="admin-section-stack"><PageIntro title="Audit & activity" subtitle="Trace recent privileged actions for the signed-in platform administrator." /><Alert showIcon type="info" message="Current feed scope: latest 100 actions by this administrator" description="Actor-wide and time-range filtering, export, and retention controls are not yet exposed by the platform API." /><Card className="admin-panel"><Input value={auditQuery} onChange={(event) => setAuditQuery(event.target.value)} placeholder="Filter loaded actions or targets" prefix={<SearchOutlined />} allowClear className="admin-audit-search" /><Table rowKey="id" columns={auditColumns} dataSource={filteredAudit} loading={loading} pagination={{ pageSize: 20 }} /></Card></div>}
        {view === "operations" && <div className="admin-section-stack"><PageIntro title="System health" subtitle="Read-only application readiness and database connection-pool health." />{readiness ? <><div className="admin-stat-grid"><Card className="admin-stat-card"><Statistic title="API readiness" value="Ready" prefix={<HeartOutlined />} valueStyle={{ color: "#16845b", fontSize: 22 }} /><Tag color="success">All required checks passing</Tag></Card><Card className="admin-stat-card"><Statistic title="Database latency" value={readiness.checks.database.latencyMs} suffix="ms" prefix={<DatabaseOutlined />} /></Card><Card className="admin-stat-card"><Statistic title="Pool connections" value={readiness.checks.database.pool.total} prefix={<DatabaseOutlined />} /><Text type="secondary">{readiness.checks.database.pool.active} active · {readiness.checks.database.pool.idle} idle</Text></Card><Card className="admin-stat-card"><Statistic title="Redis" value={readiness.checks.redis?.status ?? "Not configured"} prefix={<ApiOutlined />} valueStyle={{ fontSize: 20 }} /></Card></div><Card className="admin-panel" title="Connection pool"><div className="admin-pool-row"><Text>Active</Text><Text strong>{readiness.checks.database.pool.active}</Text></div><div className="admin-pool-row"><Text>Idle</Text><Text strong>{readiness.checks.database.pool.idle}</Text></div><div className="admin-pool-row"><Text>Idle in transaction</Text><Text strong>{readiness.checks.database.pool.idleInTransaction}</Text></div><div className="admin-pool-row"><Text>Replication lag</Text><Text strong>{readiness.checks.database.replicationLagSeconds === null ? "Not reported" : `${readiness.checks.database.replicationLagSeconds}s`}</Text></div></Card></> : <Alert showIcon type="error" message="Readiness endpoint is unavailable" description="Check the API and database from the deployment host. This panel does not expose secrets or attempt recovery actions." />}<Card className="admin-panel" title="Operator tools"><div className="admin-ops-links"><a href="http://127.0.0.1:3002" target="_blank" rel="noreferrer">Grafana dashboards <ArrowRightOutlined /></a><a href="http://127.0.0.1:9091" target="_blank" rel="noreferrer">Prometheus <ArrowRightOutlined /></a><a href="http://127.0.0.1:4100/docs" target="_blank" rel="noreferrer">Backend API reference <ArrowRightOutlined /></a></div></Card></div>}
        {!(["overview", "organizations", "privacy", "catalog", "audit", "operations"] as View[]).includes(view) && renderCapability(view as Exclude<View, "overview" | "organizations" | "privacy" | "catalog" | "audit" | "operations">)}
      </Content>
    </Layout>
    <Drawer title="Organization overview" width={720} open={Boolean(selected)} onClose={() => setSelected(null)}>{selected && <><div className="admin-drawer-hero"><div><Tag color={selected.status === "ACTIVE" ? "green" : "default"}>{selected.status}</Tag><Title level={3}>{selected.name}</Title><Text type="secondary">{selected.slug} · {selected.plan}</Text></div><Tag color="blue">{selected.plan}</Tag></div><Descriptions bordered size="small" column={2} items={[{ key: "created", label: "Created", children: new Date(selected.createdAt).toLocaleString() }, { key: "updated", label: "Last updated", children: new Date(selected.updatedAt).toLocaleString() }, { key: "members", label: "Active members", children: selected.counts.memberships }, { key: "tools", label: "Tools", children: selected.counts.tools }, { key: "backends", label: "Active backends", children: selected.counts.activeBackends }]} /><Title level={4} className="admin-drawer-heading">Privacy requests</Title><Text type="secondary">Tenant-scoped queue for this account. Lifecycle actions are not exposed by the platform API.</Text><Table rowKey="id" size="small" className="admin-table" columns={privacyColumns} dataSource={detailPrivacy} pagination={{ pageSize: 5 }} /></>}</Drawer>
    <Modal title="Review privacy request" open={privacyOpen} onCancel={() => setPrivacyOpen(false)} onOk={() => form.submit()} confirmLoading={loading}><Alert type="info" showIcon message="Confirm identity verification before processing a request." className="admin-modal-alert" /><Form form={form} layout="vertical" onFinish={savePrivacy}><Form.Item name="status" label="New status" rules={[{ required: true }]}><Select options={statusOptions.map((status) => ({ value: status, label: status }))} /></Form.Item><Form.Item name="identityVerified" valuePropName="checked"><Checkbox>Requester identity verified</Checkbox></Form.Item><Form.Item name="reason" label="Reason (required when extending)"><Input.TextArea rows={2} /></Form.Item><Form.Item name="resolutionNotes" label="Resolution notes"><Input.TextArea rows={3} /></Form.Item></Form></Modal>
  </Layout>;
}

function NavLabel({ title, state }: { title: string; state: string }) {
  return <span className="admin-nav-label">{title}<Tag>{state}</Tag></span>;
}
function PageIntro({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="admin-page-intro"><div><Title level={2}>{title}</Title><Text type="secondary">{subtitle}</Text></div></div>;
}
function MfaEnrollment({ onSignOut }: { onSignOut: () => void }) {
  const { message } = AntApp.useApp();
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form] = Form.useForm();
  const begin = async () => { setBusy(true); setError(""); try { setSetup(await mfaService.beginTotpSetup()); } catch (e) { setError(e instanceof Error ? e.message : "Could not start authenticator setup."); } finally { setBusy(false); } };
  const confirm = async ({ code }: { code: string }) => { if (!setup) return; setBusy(true); setError(""); try { const result = await mfaService.confirmTotpSetup(setup.deviceId, code.trim()); setRecoveryCodes(result.recoveryCodes); message.success("Authenticator enabled"); } catch (e) { setError(e instanceof Error ? e.message : "Code verification failed."); } finally { setBusy(false); } };
  return <main className="admin-login-shell"><section className="admin-login-brand"><div className="admin-brand-mark"><SafetyCertificateOutlined /></div><Text className="admin-eyebrow">ADMINISTRATOR SECURITY</Text><Title>Set up multi-factor authentication</Title><Paragraph>Platform access requires an MFA-verified session. Add an authenticator app to this account, then sign in again and complete the MFA challenge.</Paragraph></section><Card className="admin-card admin-login-card" bordered={false}><Title level={3}>{recoveryCodes ? "Save your recovery codes" : setup ? "Connect your authenticator" : "MFA setup required"}</Title><Paragraph type="secondary">{recoveryCodes ? "These codes are shown once. Store them somewhere private; each code can be used once." : "This does not grant platform administrator privileges. The account must also be provisioned by an authorized operator."}</Paragraph>{error && <Alert type="error" showIcon message={error} className="admin-error" />}{recoveryCodes ? <><div className="admin-recovery-codes">{recoveryCodes.map((code) => <code key={code}>{code}</code>)}</div><Alert type="warning" showIcon message="MFA is enrolled, but this current session is not MFA-verified. Sign out and sign in again to complete the MFA challenge." /><Button type="primary" block size="large" className="admin-enroll-action" onClick={onSignOut}>Sign out and sign in again</Button></> : setup ? <><div className="admin-totp-secret"><Text strong>Authenticator secret</Text><code>{setup.secret}</code><Text type="secondary">Add this key manually in your authenticator app. It is the secret contained in the enrollment URI:</Text><Input readOnly value={setup.otpauthUri} onFocus={(event) => event.currentTarget.select()} /></div><Form form={form} layout="vertical" onFinish={confirm}><Form.Item name="code" label="6-digit authenticator code" rules={[{ required: true }, { len: 6 }]}><Input size="large" inputMode="numeric" autoComplete="one-time-code" maxLength={6} /></Form.Item><Button type="primary" htmlType="submit" block size="large" loading={busy}>Verify and enable MFA</Button></Form></> : <Button type="primary" block size="large" loading={busy} onClick={() => void begin()}>Set up authenticator</Button>}<Button type="text" block className="admin-enroll-action" onClick={onSignOut}>Sign out</Button></Card></main>;
}

export function AdminPortalPage() {
  const { session, loading, signOut } = useAuth();
  const [gate, setGate] = useState<"checking" | "setup" | "dashboard" | "denied" | "error">("checking");
  const [checkError, setCheckError] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!session) { setGate("checking"); setCheckError(""); return; }
    setChecking(true); setGate("checking"); setCheckError("");
    void (async () => {
      try {
        const status = await mfaService.status();
        if (!alive) return;
        if (!status.enabled) { setGate("setup"); return; }
        await platformAdminService.overview();
        if (alive) setGate("dashboard");
      } catch (error) {
        if (!alive) return;
        setCheckError(error instanceof Error ? error.message : "The platform access check failed.");
        setGate("denied");
      } finally { if (alive) setChecking(false); }
    })();
    return () => { alive = false; };
  }, [session?.accessToken]);
  if (loading || checking || (session && gate === "checking")) return <div className="admin-boot"><Spin size="large" /><Text type="secondary">Checking administrator access…</Text></div>;
  if (!session) return <SignIn />;
  if (gate === "setup") return <MfaEnrollment onSignOut={() => { void signOut(); }} />;
  if (gate === "denied" || gate === "error") return <main className="admin-login-shell"><section className="admin-login-brand"><div className="admin-brand-mark"><SafetyCertificateOutlined /></div><Text className="admin-eyebrow">PLATFORM ACCESS CHECK</Text><Title>Administrator access isn’t enabled for this session</Title><Paragraph>The sign-in was accepted, but platform operations require an active account with the platform-admin flag and a session that completed MFA. An organization OWNER role does not grant platform-admin access.</Paragraph></section><Card className="admin-card admin-login-card"><Alert type="warning" showIcon message="The server denied access to the platform console." description="Ask an authorized operator to verify is_platform_admin for this account. If the flag is already enabled, sign out and sign in again, then complete the MFA challenge." /><Text className="admin-access-diagnostic">Diagnostic response: {checkError}</Text><Button type="primary" block size="large" icon={<LogoutOutlined />} className="admin-enroll-action" onClick={() => void signOut()}>Sign out</Button></Card></main>;
  return <Dashboard onSignOut={() => { void signOut(); }} />;
}
