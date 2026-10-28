import { useCallback, useEffect, useMemo, useState } from "react";
import {
  App as AntApp,
  Alert,
  Avatar,
  Button,
  Card,
  Col,
  Descriptions,
  Dropdown,
  Empty,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Popconfirm,
  Row,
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
  AppstoreOutlined,
  CheckOutlined,
  DownOutlined,
  KeyOutlined,
  LogoutOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import {
  api,
  type ApiKeyRecord,
  type CreatedApiKey,
  type MembershipRole,
  type OrganizationMember,
  type OrganizationSummary,
} from "./api";
import { useAuth } from "./auth";

const { Header, Sider, Content } = Layout;
const { Title, Text, Paragraph } = Typography;
type View = "overview" | "members" | "api-keys";

function friendlyError(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";
}

function AuthScreen() {
  const { message } = AntApp.useApp();
  const { signIn, completeMfa, challenge } = useAuth();
  const [mode, setMode] = useState<
    "login" | "register" | "verify" | "forgot" | "reset"
  >("login");
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has("verify")) {
      form.setFieldsValue({ token: params.get("verify") });
      setMode("verify");
    }
    if (params.has("reset")) {
      form.setFieldsValue({ token: params.get("reset") });
      setMode("reset");
    }
  }, [form]);

  const submit = async (values: Record<string, string | boolean>) => {
    setBusy(true);
    try {
      if (mode === "login") {
        const signedIn = await signIn(
          String(values.email),
          String(values.password),
          Boolean(values.rememberMe),
        );
        if (signedIn) message.success("Welcome back");
      } else if (mode === "register") {
        const result = await api.post<{ message: string }>("/auth/register", {
          name: values.name,
          email: values.email,
          password: values.password,
        });
        message.info(
          `${result.message} Email delivery is not configured yet; in development, use the verification token printed in the MCP backend log.`,
        );
        setMode("verify");
        form.setFieldsValue({ email: values.email });
      } else if (mode === "verify") {
        await api.post("/auth/verify-email", { token: values.token });
        message.success("Email verified. You can now sign in.");
        setMode("login");
      } else if (mode === "forgot") {
        const result = await api.post<{ message: string }>(
          "/auth/forgot-password",
          { email: values.email },
        );
        message.info(
          `${result.message} If email delivery is not configured, check the backend log for the development reset token.`,
        );
        setMode("reset");
        form.setFieldsValue({ email: values.email });
      } else {
        await api.post("/auth/reset-password", {
          token: values.token,
          newPassword: values.newPassword,
        });
        message.success(
          "Password reset. Please sign in with your new password.",
        );
        setMode("login");
      }
    } catch (error) {
      message.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  };

  const modeTitle = challenge
    ? "Two-step verification"
    : (
        {
          login: "Welcome back",
          register: "Create your account",
          verify: "Verify your email",
          forgot: "Reset your password",
          reset: "Choose a new password",
        } as const
      )[mode];
  const modeDescription = challenge
    ? "Enter the code from your authenticator app or a recovery code."
    : (
        {
          login: "Sign in to your organization workspace.",
          register: "Set up your MCP SaaS workspace.",
          verify:
            "Paste the one-time verification code from your email or development log.",
          forgot: "We’ll send a password reset link if the account exists.",
          reset: "Use the one-time reset token to set a new password.",
        } as const
      )[mode];

  return (
    <main className="auth-page">
      <section className="auth-brand">
        <div className="brand-mark">
          <ApiOutlined />
        </div>
        <div className="brand-copy">
          <Text className="brand-eyebrow">MCP PLATFORM</Text>
          <Title level={2}>One workspace for every tool.</Title>
          <Paragraph>
            Manage organizations, access, and the keys that connect your
            systems.
          </Paragraph>
        </div>
        <div className="brand-art">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="art-core">
            <ApiOutlined />
          </div>
          <div className="art-chip chip-a">ORG</div>
          <div className="art-chip chip-b">MCP</div>
          <div className="art-chip chip-c">API</div>
        </div>
        <Text className="brand-footnote">
          Secure by design · Built for teams
        </Text>
      </section>
      <section className="auth-panel">
        <Card className="auth-card" bordered={false}>
          <Text className="section-kicker">YOUR WORKSPACE</Text>
          <Title level={2}>{modeTitle}</Title>
          <Paragraph type="secondary">{modeDescription}</Paragraph>
          {challenge ? (
            <Form
              layout="vertical"
              onFinish={async (values) => {
                setBusy(true);
                try {
                  await completeMfa(
                    String(values.code),
                    values.method as "totp" | "recovery",
                  );
                  message.success("Verification complete");
                } catch (error) {
                  message.error(friendlyError(error));
                } finally {
                  setBusy(false);
                }
              }}
              initialValues={{
                method: challenge.methods.includes("totp")
                  ? "totp"
                  : "recovery",
              }}
            >
              <Form.Item name="method" label="Verification method">
                <Select
                  options={[
                    ...(challenge.methods.includes("totp")
                      ? [{ value: "totp", label: "Authenticator code" }]
                      : []),
                    ...(challenge.methods.includes("recovery")
                      ? [{ value: "recovery", label: "Recovery code" }]
                      : []),
                  ]}
                />
              </Form.Item>
              <Form.Item name="code" label="Code" rules={[{ required: true }]}>
                <Input size="large" autoComplete="one-time-code" />
              </Form.Item>
              <Button
                type="primary"
                htmlType="submit"
                size="large"
                block
                loading={busy}
              >
                Verify and sign in
              </Button>
            </Form>
          ) : (
            <Form
              form={form}
              layout="vertical"
              onFinish={submit}
              requiredMark={false}
            >
              {mode === "register" && (
                <Form.Item
                  name="name"
                  label="Full name"
                  rules={[{ required: true }, { max: 100 }]}
                >
                  <Input
                    size="large"
                    autoComplete="name"
                    placeholder="Your name"
                  />
                </Form.Item>
              )}
              {mode !== "reset" && mode !== "verify" && (
                <Form.Item
                  name="email"
                  label="Work email"
                  rules={[{ required: true }, { type: "email" }]}
                >
                  <Input
                    size="large"
                    autoComplete="email"
                    placeholder="you@company.com"
                  />
                </Form.Item>
              )}
              {(mode === "verify" || mode === "reset") && (
                <Form.Item
                  name="token"
                  label={
                    mode === "verify" ? "Verification token" : "Reset token"
                  }
                  rules={[{ required: true }]}
                >
                  <Input size="large" autoComplete="one-time-code" />
                </Form.Item>
              )}
              {(mode === "login" || mode === "register") && (
                <Form.Item
                  name="password"
                  label="Password"
                  rules={[{ required: true }, { min: 8 }]}
                >
                  <Input.Password
                    size="large"
                    autoComplete={
                      mode === "login" ? "current-password" : "new-password"
                    }
                    placeholder="At least 8 characters"
                  />
                </Form.Item>
              )}
              {mode === "reset" && (
                <Form.Item
                  name="newPassword"
                  label="New password"
                  rules={[{ required: true }, { min: 8 }]}
                >
                  <Input.Password size="large" autoComplete="new-password" />
                </Form.Item>
              )}
              {mode === "login" && (
                <Form.Item name="rememberMe" valuePropName="checked">
                  <label className="remember-row">
                    <input type="checkbox" /> Keep me signed in
                  </label>
                </Form.Item>
              )}
              <Button
                type="primary"
                htmlType="submit"
                size="large"
                block
                loading={busy}
              >
                {
                  (
                    {
                      login: "Sign in",
                      register: "Create account",
                      verify: "Verify email",
                      forgot: "Send reset instructions",
                      reset: "Set new password",
                    } as const
                  )[mode]
                }
              </Button>
            </Form>
          )}
          {!challenge && (
            <div className="auth-links">
              {mode === "login" ? (
                <>
                  <Button type="link" onClick={() => setMode("forgot")}>
                    Forgot password?
                  </Button>
                  <span>
                    New here?{" "}
                    <Button type="link" onClick={() => setMode("register")}>
                      Create account
                    </Button>
                  </span>
                </>
              ) : (
                <Button type="link" onClick={() => setMode("login")}>
                  Back to sign in
                </Button>
              )}
            </div>
          )}
          <div className="auth-security">
            <SafetyCertificateOutlined /> Access tokens stay in memory and are
            never saved to local storage.
          </div>
        </Card>
      </section>
    </main>
  );
}

function Overview({
  organization,
  memberCount,
  keyCount,
  onRename,
}: {
  organization: OrganizationSummary;
  memberCount: number;
  keyCount: number;
  onRename(): void;
}) {
  const canManage =
    organization.role === "OWNER" || organization.role === "ADMIN";
  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <Text className="section-kicker">WORKSPACE</Text>
          <Title level={2}>Overview</Title>
          <Text type="secondary">Your organization at a glance.</Text>
        </div>
        <Space>
          <Tag color="blue">{organization.plan ?? "FREE"} PLAN</Tag>
          {canManage && (
            <Button onClick={onRename}>Organization settings</Button>
          )}
        </Space>
      </div>
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} xl={8}>
          <Card className="stat-card">
            <Statistic
              title="Active members"
              value={memberCount}
              prefix={<TeamOutlined />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={8}>
          <Card className="stat-card">
            <Statistic
              title="API keys"
              value={keyCount}
              prefix={<KeyOutlined />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} xl={8}>
          <Card className="stat-card">
            <Statistic
              title="Your access"
              value={organization.role}
              valueStyle={{ fontSize: 22 }}
              prefix={<SafetyCertificateOutlined />}
            />
          </Card>
        </Col>
      </Row>
      <Card title="Organization details" className="content-card">
        <Descriptions column={{ xs: 1, sm: 2 }}>
          <Descriptions.Item label="Name">
            {organization.name}
          </Descriptions.Item>
          <Descriptions.Item label="Slug">
            {organization.slug}
          </Descriptions.Item>
          <Descriptions.Item label="Plan">
            {organization.plan ?? "FREE"}
          </Descriptions.Item>
          <Descriptions.Item label="Membership">
            <Tag color="geekblue">{organization.role}</Tag>
          </Descriptions.Item>
        </Descriptions>
      </Card>
      <Card className="callout-card" bordered={false}>
        <div className="callout-icon">
          <SafetyCertificateOutlined />
        </div>
        <div>
          <Text strong>Organization boundaries are enforced by the server</Text>
          <Paragraph type="secondary">
            Your membership and role are checked on every
            organization-management request. Switching organizations issues a
            fresh session scoped to that membership.
          </Paragraph>
        </div>
      </Card>
    </div>
  );
}

function Members({
  organization,
  members,
  loading,
  refresh,
}: {
  organization: OrganizationSummary;
  members: OrganizationMember[];
  loading: boolean;
  refresh(): Promise<void>;
}) {
  const { message, modal } = AntApp.useApp();
  const { session } = useAuth();
  const canManage =
    organization.role === "OWNER" || organization.role === "ADMIN";
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitationToken, setInvitationToken] = useState<string | null>(null);
  const [form] = Form.useForm();
  const invite = async (values: { email: string; role: MembershipRole }) => {
    try {
      const result = await api.post<{
        email: string;
        role: MembershipRole;
        expiresAt: string;
        token: string;
      }>(`/organizations/${organization.id}/members/invite`, values);
      setInviteOpen(false);
      setInvitationToken(result.token);
      form.resetFields();
      await refresh();
    } catch (error) {
      message.error(friendlyError(error));
    }
  };
  const setRole = async (member: OrganizationMember, role: MembershipRole) => {
    try {
      await api.patch(
        `/organizations/${organization.id}/members/${member.userId}`,
        { role },
      );
      message.success("Member role updated");
      await refresh();
    } catch (error) {
      message.error(friendlyError(error));
    }
  };
  const remove = (member: OrganizationMember) =>
    modal.confirm({
      title: `Remove ${member.user.name || member.user.email}?`,
      content:
        "Their active sessions and API keys created by them will be revoked for this organization.",
      okText: "Remove member",
      okButtonProps: { danger: true },
      onOk: async () => {
        await api.delete(
          `/organizations/${organization.id}/members/${member.userId}`,
        );
        message.success("Member removed");
        await refresh();
      },
    });
  const columns: ColumnsType<OrganizationMember> = [
    {
      title: "Member",
      key: "member",
      render: (_, m) => (
        <Space>
          <Avatar icon={<UserOutlined />} />{" "}
          <div>
            <Text strong>{m.user.name || "Unnamed user"}</Text>
            <br />
            <Text type="secondary">{m.user.email}</Text>
          </div>
        </Space>
      ),
    },
    {
      title: "Role",
      dataIndex: "role",
      key: "role",
      render: (role: MembershipRole, member) =>
        canManage && (organization.role === "OWNER" || role !== "OWNER") ? (
          <Select
            size="small"
            value={role}
            style={{ width: 130 }}
            disabled={member.userId === session?.user.id}
            onChange={(value) => void setRole(member, value)}
            options={(
              (organization.role === "OWNER"
                ? ["OWNER", "ADMIN", "MEMBER", "VIEWER"]
                : ["ADMIN", "MEMBER", "VIEWER"]) as MembershipRole[]
            ).map((value) => ({ value, label: value }))}
          />
        ) : (
          <Tag color={role === "OWNER" ? "purple" : "default"}>{role}</Tag>
        ),
    },
    {
      title: "Joined",
      dataIndex: "joinedAt",
      key: "joinedAt",
      render: (value: string | null) =>
        value ? (
          new Date(value).toLocaleDateString()
        ) : (
          <Tag>Invitation pending</Tag>
        ),
    },
    ...(canManage
      ? [
          {
            title: "",
            key: "actions",
            align: "right" as const,
            render: (_: unknown, member: OrganizationMember) => (
              <Popconfirm
                title="Remove this member?"
                onConfirm={() => void remove(member)}
              >
                <Button
                  danger
                  type="text"
                  disabled={member.userId === session?.user.id}
                >
                  Remove
                </Button>
              </Popconfirm>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <Text className="section-kicker">ACCESS</Text>
          <Title level={2}>Members</Title>
          <Text type="secondary">
            Manage who can access {organization.name}.
          </Text>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void refresh()}>
            Refresh
          </Button>
          {canManage && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setInviteOpen(true)}
            >
              Invite member
            </Button>
          )}
        </Space>
      </div>
      <Card className="content-card" bodyStyle={{ padding: 0 }}>
        <Table
          rowKey="userId"
          columns={columns}
          dataSource={members}
          loading={loading}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          locale={{
            emptyText: <Empty description="No organization members found" />,
          }}
        />
      </Card>
      <Modal
        title="Invite a member"
        open={inviteOpen}
        onCancel={() => setInviteOpen(false)}
        onOk={() => form.submit()}
        okText="Create invitation"
      >
        <Paragraph type="secondary">
          An invitation token is created for this email. Delivery is not
          configured yet, so copy the token and share it securely.
        </Paragraph>
        <Form form={form} layout="vertical" onFinish={invite}>
          <Form.Item
            name="email"
            label="Email address"
            rules={[{ required: true }, { type: "email" }]}
          >
            <Input placeholder="teammate@company.com" />
          </Form.Item>
          <Form.Item name="role" label="Role" initialValue="MEMBER">
            <Select
              options={(
                [
                  "MEMBER",
                  "VIEWER",
                  ...(organization.role === "OWNER" ? ["ADMIN"] : []),
                ] as MembershipRole[]
              ).map((role) => ({ value: role, label: role }))}
            />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="Invitation created"
        open={Boolean(invitationToken)}
        footer={
          <Button
            type="primary"
            icon={<CheckOutlined />}
            onClick={() => {
              const link = invitationToken
                ? `${window.location.origin}/?invite=${encodeURIComponent(invitationToken)}`
                : "";
              void navigator.clipboard.writeText(link);
              message.success("Invitation link copied");
            }}
          >
            Copy invitation link
          </Button>
        }
        onCancel={() => setInvitationToken(null)}
      >
        <Paragraph>
          This one-time link expires in seven days. The invitee must sign in
          with the matching email and accept it.
        </Paragraph>
        <Input.TextArea
          readOnly
          value={
            invitationToken
              ? `${window.location.origin}/?invite=${encodeURIComponent(invitationToken)}`
              : ""
          }
          autoSize={{ minRows: 2, maxRows: 4 }}
        />
      </Modal>
    </div>
  );
}

function ApiKeys({
  organization,
  keys,
  loading,
  refresh,
}: {
  organization: OrganizationSummary;
  keys: ApiKeyRecord[];
  loading: boolean;
  refresh(): Promise<void>;
}) {
  const { message, modal } = AntApp.useApp();
  const canManage =
    organization.role === "OWNER" || organization.role === "ADMIN";
  const [createOpen, setCreateOpen] = useState(false);
  const [createdKey, setCreatedKey] = useState<CreatedApiKey | null>(null);
  const [editingKey, setEditingKey] = useState<ApiKeyRecord | null>(null);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const create = async (values: {
    name: string;
    permissions?: string;
    expiresAt?: string;
  }) => {
    try {
      const result = await api.post<CreatedApiKey>(
        `/organizations/${organization.id}/api-keys`,
        {
          name: values.name,
          permissions: (values.permissions ?? "")
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
          ...(values.expiresAt
            ? { expiresAt: new Date(values.expiresAt).toISOString() }
            : {}),
        },
      );
      setCreatedKey(result);
      setCreateOpen(false);
      form.resetFields();
      await refresh();
    } catch (error) {
      message.error(friendlyError(error));
    }
  };
  const edit = async (values: { name: string; permissions?: string }) => {
    if (!editingKey) return;
    try {
      await api.patch(
        `/organizations/${organization.id}/api-keys/${editingKey.id}`,
        {
          name: values.name,
          permissions: (values.permissions ?? "")
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        },
      );
      setEditingKey(null);
      message.success("API key updated");
      await refresh();
    } catch (error) {
      message.error(friendlyError(error));
    }
  };
  const revoke = (key: ApiKeyRecord) =>
    modal.confirm({
      title: `Revoke “${key.name}”?`,
      content:
        "This key will no longer authenticate requests. This cannot be undone.",
      okText: "Revoke key",
      okButtonProps: { danger: true },
      onOk: async () => {
        await api.delete(
          `/organizations/${organization.id}/api-keys/${key.id}`,
        );
        message.success("API key revoked");
        await refresh();
      },
    });
  const columns: ColumnsType<ApiKeyRecord> = [
    {
      title: "Key",
      key: "key",
      render: (_, key) => (
        <Space>
          <div className="table-icon">
            <KeyOutlined />
          </div>
          <div>
            <Text strong>{key.name}</Text>
            <br />
            <Text code>mcp_••••{key.keyPrefix}</Text>
          </div>
        </Space>
      ),
    },
    {
      title: "Permissions",
      dataIndex: "permissions",
      key: "permissions",
      render: (items: string[]) =>
        items.length ? (
          items.map((item) => <Tag key={item}>{item}</Tag>)
        ) : (
          <Text type="secondary">No scopes</Text>
        ),
    },
    {
      title: "Last used",
      dataIndex: "lastUsedAt",
      key: "lastUsedAt",
      render: (value: string | null) =>
        value ? (
          new Date(value).toLocaleString()
        ) : (
          <Text type="secondary">Never</Text>
        ),
    },
    {
      title: "Status",
      key: "status",
      render: (_, key) =>
        key.revokedAt ? (
          <Tag color="error">Revoked</Tag>
        ) : key.expiresAt && Date.parse(key.expiresAt) < Date.now() ? (
          <Tag>Expired</Tag>
        ) : (
          <Tag color="success">Active</Tag>
        ),
    },
    ...(canManage
      ? [
          {
            title: "",
            key: "actions",
            align: "right" as const,
            render: (_: unknown, key: ApiKeyRecord) => (
              <Space>
                <Button
                  type="text"
                  icon={<EditOutlined />}
                  disabled={Boolean(key.revokedAt)}
                  onClick={() => {
                    setEditingKey(key);
                    editForm.setFieldsValue({
                      name: key.name,
                      permissions: key.permissions.join(", "),
                    });
                  }}
                >
                  Edit
                </Button>
                <Button
                  danger
                  type="text"
                  disabled={Boolean(key.revokedAt)}
                  onClick={() => revoke(key)}
                >
                  Revoke
                </Button>
              </Space>
            ),
          },
        ]
      : []),
  ];
  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <Text className="section-kicker">DEVELOPER ACCESS</Text>
          <Title level={2}>API keys</Title>
          <Text type="secondary">
            Keys are scoped to {organization.name} and shown only once when
            created.
          </Text>
        </div>
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void refresh()}>
            Refresh
          </Button>
          {canManage && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreateOpen(true)}
            >
              Create API key
            </Button>
          )}
        </Space>
      </div>
      <Card className="content-card" bodyStyle={{ padding: 0 }}>
        <Table
          rowKey="id"
          columns={columns}
          dataSource={keys}
          loading={loading}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          locale={{
            emptyText: (
              <Empty description="No API keys for this organization" />
            ),
          }}
        />
      </Card>
      <Modal
        title="Create API key"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        okText="Create key"
      >
        <Paragraph type="secondary">
          The raw key cannot be retrieved later. Copy it from the confirmation
          dialog and store it in a secure secret manager.
        </Paragraph>
        <Form form={form} layout="vertical" onFinish={create}>
          <Form.Item
            name="name"
            label="Key name"
            rules={[{ required: true }, { max: 100 }]}
          >
            <Input placeholder="Production integration" />
          </Form.Item>
          <Form.Item
            name="permissions"
            label="Permission scopes"
            extra="Comma-separated; leave empty for no explicit scopes."
          >
            <Input placeholder="tools:read, tools:execute" />
          </Form.Item>
          <Form.Item name="expiresAt" label="Expires on (optional)">
            <Input type="date" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="Edit API key"
        open={Boolean(editingKey)}
        onCancel={() => setEditingKey(null)}
        onOk={() => editForm.submit()}
        okText="Save changes"
      >
        <Form form={editForm} layout="vertical" onFinish={edit}>
          <Form.Item
            name="name"
            label="Key name"
            rules={[{ required: true }, { max: 100 }]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="permissions"
            label="Permission scopes"
            extra="Comma-separated; leave empty for no explicit scopes."
          >
            <Input />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="Copy your new API key"
        open={Boolean(createdKey)}
        onCancel={() => setCreatedKey(null)}
        footer={
          <Button
            type="primary"
            icon={<CheckOutlined />}
            onClick={() => {
              void navigator.clipboard.writeText(createdKey?.key ?? "");
              message.success("API key copied");
            }}
          >
            Copy key
          </Button>
        }
      >
        <Paragraph>This is the only time the full secret is visible.</Paragraph>
        <Input.Password
          readOnly
          visibilityToggle={false}
          value={createdKey?.key ?? ""}
        />
      </Modal>
    </div>
  );
}

export function App() {
  const { message, modal } = AntApp.useApp();
  const {
    session,
    loading: authLoading,
    challenge,
    signOut,
    switchOrganization,
  } = useAuth();
  const [view, setView] = useState<View>("overview");
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [keysLoading, setKeysLoading] = useState(false);
  const [orgLoading, setOrgLoading] = useState(false);
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [renameOrgOpen, setRenameOrgOpen] = useState(false);
  const [orgForm] = Form.useForm();
  const [invitationToken, setInvitationToken] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("invite"),
  );
  const organization = useMemo(
    () =>
      organizations.find((org) => org.id === session?.organization.id) ??
      (session
        ? {
            id: session.organization.id,
            name: session.organization.name,
            slug: session.organization.slug,
            role: session.organization.role,
          }
        : null),
    [organizations, session],
  );
  const loadOrganizations = useCallback(async () => {
    if (!session) return;
    setOrgLoading(true);
    try {
      setOrganizations(await api.get<OrganizationSummary[]>("/organizations"));
    } catch (error) {
      message.error(friendlyError(error));
    } finally {
      setOrgLoading(false);
    }
  }, [message, session]);
  const loadMembers = useCallback(async () => {
    if (!session) return;
    setMembersLoading(true);
    try {
      setMembers(
        await api.get<OrganizationMember[]>(
          `/organizations/${session.organization.id}/members`,
        ),
      );
    } catch (error) {
      message.error(friendlyError(error));
    } finally {
      setMembersLoading(false);
    }
  }, [message, session]);
  const loadKeys = useCallback(async () => {
    if (!session) return;
    setKeysLoading(true);
    try {
      setKeys(
        await api.get<ApiKeyRecord[]>(
          `/organizations/${session.organization.id}/api-keys`,
        ),
      );
    } catch (error) {
      message.error(friendlyError(error));
    } finally {
      setKeysLoading(false);
    }
  }, [message, session]);

  useEffect(() => {
    void loadOrganizations();
  }, [loadOrganizations]);
  useEffect(() => {
    if (!session) return;
    setMembers([]);
    setKeys([]);
    void loadMembers();
    void loadKeys();
  }, [loadMembers, loadKeys, session?.organization.id]);

  const createOrganization = async (values: { name: string }) => {
    try {
      const created = await api.post<OrganizationSummary>(
        "/organizations",
        values,
      );
      await loadOrganizations();
      await switchOrganization(created.id);
      setCreateOrgOpen(false);
      orgForm.resetFields();
      message.success("Organization created");
    } catch (error) {
      message.error(friendlyError(error));
    }
  };
  const renameOrganization = async (values: { name: string }) => {
    if (!organization) return;
    try {
      await api.patch(`/organizations/${organization.id}`, values);
      setRenameOrgOpen(false);
      await loadOrganizations();
      message.success("Organization updated");
    } catch (error) {
      message.error(friendlyError(error));
    }
  };
  const openRename = () => {
    if (!organization) return;
    orgForm.setFieldsValue({ name: organization.name });
    setRenameOrgOpen(true);
  };
  const deactivateOrganization = () => {
    if (!organization) return;
    modal.confirm({
      title: "Deactivate organization?",
      content:
        "This revokes sessions, API keys, and outstanding invitations for the organization. This cannot be undone from the dashboard.",
      okText: "Deactivate",
      okButtonProps: { danger: true },
      onOk: async () => {
        await api.delete(`/organizations/${organization.id}`);
        await signOut();
      },
    });
  };
  const acceptInvitation = async () => {
    if (!invitationToken) return;
    try {
      await api.post("/invitations/accept", { token: invitationToken });
      setInvitationToken(null);
      window.history.replaceState({}, "", window.location.pathname);
      await loadOrganizations();
      message.success(
        "Invitation accepted. The organization is now available in your switcher.",
      );
    } catch (error) {
      message.error(friendlyError(error));
    }
  };

  if (authLoading)
    return (
      <div className="boot-screen">
        <Spin size="large" />
        <Text type="secondary">Loading secure workspace…</Text>
      </div>
    );
  if (!session || challenge) return <AuthScreen />;
  if (!organization)
    return (
      <div className="boot-screen">
        <Spin size="large" />
        <Text type="secondary">Loading organization…</Text>
      </div>
    );

  const menuItems = [
    { key: "overview", icon: <AppstoreOutlined />, label: "Overview" },
    { key: "members", icon: <TeamOutlined />, label: "Members" },
    { key: "api-keys", icon: <KeyOutlined />, label: "API keys" },
  ];
  const orgMenu = organizations.map((org) => ({
    key: org.id,
    label: (
      <div className="org-option">
        <span>{org.name}</span>
        <Tag>{org.role}</Tag>
      </div>
    ),
  }));
  return (
    <Layout className="app-shell">
      <Sider
        width={244}
        breakpoint="lg"
        collapsedWidth="0"
        className="app-sider"
      >
        <div className="sidebar-brand">
          <div className="brand-mark small">
            <ApiOutlined />
          </div>
          <div>
            <Text strong>MCP Workspace</Text>
            <Text className="sidebar-subtitle">TEAM CONSOLE</Text>
          </div>
        </div>
        <div className="sidebar-org">
          <Text className="sidebar-label">ORGANIZATION</Text>
          <Dropdown
            menu={{
              items: orgMenu,
              onClick: ({ key }) => {
                if (key !== organization.id)
                  void switchOrganization(key)
                    .then(loadOrganizations)
                    .catch((error) => message.error(friendlyError(error)));
              },
            }}
            trigger={["click"]}
          >
            <Button block className="org-switcher" loading={orgLoading}>
              <span className="org-avatar">
                {organization.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="org-switcher-name">{organization.name}</span>
              <DownOutlined />
            </Button>
          </Dropdown>
          <Button
            type="link"
            className="create-org-link"
            icon={<PlusOutlined />}
            onClick={() => setCreateOrgOpen(true)}
          >
            Create organization
          </Button>
        </div>
        <Menu
          className="side-menu"
          mode="inline"
          selectedKeys={[view]}
          items={menuItems}
          onClick={({ key }) => setView(key as View)}
        />
        <div className="sidebar-bottom">
          <div className="sidebar-user">
            <Avatar size={36}>{session.user.name?.slice(0, 1) || "U"}</Avatar>
            <div className="sidebar-user-copy">
              <Text strong>{session.user.name || "Workspace member"}</Text>
              <Text className="sidebar-subtitle">{session.user.email}</Text>
            </div>
          </div>
          <Button
            block
            icon={<LogoutOutlined />}
            onClick={() => void signOut()}
          >
            Sign out
          </Button>
        </div>
      </Sider>
      <Layout>
        <Header className="app-header">
          <div>
            <Text className="breadcrumb-label">ORGANIZATION</Text>
            <Text strong>{organization.name}</Text>
          </div>
          <Space>
            <Tag color="geekblue">{organization.role}</Tag>
            <Avatar size={34}>{session.user.name?.slice(0, 1) || "U"}</Avatar>
          </Space>
        </Header>
        <Content className="app-content">
          {invitationToken && (
            <Alert
              showIcon
              type="info"
              message="You have an organization invitation"
              description="Accepting requires the signed-in email to match the invitation email."
              action={
                <Button
                  size="small"
                  type="primary"
                  onClick={() => void acceptInvitation()}
                >
                  Accept invitation
                </Button>
              }
              closable
              onClose={() => {
                setInvitationToken(null);
                window.history.replaceState({}, "", window.location.pathname);
              }}
            />
          )}
          {view === "overview" && (
            <Overview
              organization={organization}
              memberCount={members.length}
              keyCount={keys.filter((key) => !key.revokedAt).length}
              onRename={openRename}
            />
          )}
          {view === "members" && (
            <Members
              organization={organization}
              members={members}
              loading={membersLoading}
              refresh={loadMembers}
            />
          )}
          {view === "api-keys" && (
            <ApiKeys
              organization={organization}
              keys={keys}
              loading={keysLoading}
              refresh={loadKeys}
            />
          )}
        </Content>
      </Layout>
      <Modal
        title="Create organization"
        open={createOrgOpen}
        onCancel={() => setCreateOrgOpen(false)}
        onOk={() => orgForm.submit()}
        okText="Create workspace"
      >
        <Form form={orgForm} layout="vertical" onFinish={createOrganization}>
          <Form.Item
            name="name"
            label="Organization name"
            rules={[{ required: true }, { min: 2 }, { max: 120 }]}
          >
            <Input placeholder="Acme Engineering" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="Organization settings"
        open={renameOrgOpen}
        onCancel={() => setRenameOrgOpen(false)}
        onOk={() => orgForm.submit()}
        okText="Save changes"
        footer={
          organization.role === "OWNER" || organization.role === "ADMIN"
            ? undefined
            : null
        }
      >
        <Form
          form={orgForm}
          layout="vertical"
          initialValues={{ name: organization.name }}
          onFinish={renameOrganization}
        >
          <Form.Item
            name="name"
            label="Organization name"
            rules={[{ required: true }, { min: 2 }, { max: 120 }]}
          >
            <Input />
          </Form.Item>
        </Form>
        {organization.role === "OWNER" && (
          <div className="danger-zone">
            <Text strong>Danger zone</Text>
            <Paragraph type="secondary">
              Deactivation revokes this organization’s sessions and API keys.
            </Paragraph>
            <Button danger onClick={deactivateOrganization}>
              Deactivate organization
            </Button>
          </div>
        )}
      </Modal>
    </Layout>
  );
}
