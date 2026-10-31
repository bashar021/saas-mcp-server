# Platform Admin Dashboard — The Internal Operations Center

## Execution amendment — 2026-10-26

- **Plan ID / stage:** ADMIN / H; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** RBAC, AUDIT, SEARCH. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own platform administration UI consuming explicit privileged APIs.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Tenant roles cannot grant platform privilege. Support access requires time-limited audited elevation; no implicit global Prisma bypass in request middleware.
- **Acceptance gate:** Forged admin claims, stale support elevation and cross-tenant exports fail; all privileged changes are attributable.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partially implemented in backend; completion gates remain — see implementation-status.html
> **Last updated**: 2026-10-31
> **Scope**: The internal-only dashboard used by the platform team to operate the MCP SaaS. Covers tenant management (list/search/inspect/suspend/reactivate/delete orgs), user management (search/inspect/impersonate), billing operations (revenue metrics, enterprise subscriptions, plan changes), security operations (global IP blocklist, cross-tenant audit log, suspicious activity), webhook operations (delivery stats, auto-disabled endpoints, dead letter queue), feature flag & quota overrides, system health overview, and the tenant impersonation system for debugging customer issues. This is an INTERNAL tool — customers never see it.  
> **NOT to be confused with**: Organization-level settings (the `/settings` pages visible to tenant admins). This is the GOD-MODE dashboard for platform operators — the Stripe Dashboard equivalent for our SaaS.  
> **Depends on**: RBAC, AUDIT, SEARCH; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Redis · JWT (impersonation tokens) · React 19 · Ant Design 5 · @ant-design/charts · @tanstack/react-query · react-router-dom v6

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Platform Admin Shell](#2-architecture-overview--the-platform-admin-shell)
3. [Design Decisions — Separate App vs. Embedded vs. Same App](#3-design-decisions--separate-app-vs-embedded-vs-same-app)
4. [PlatformAdminGuard — Authentication & Authorization](#4-platformadminguard--authentication--authorization)
5. [Tenant Impersonation — Seeing What Customers See](#5-tenant-impersonation--seeing-what-customers-see)
6. [Platform API Aggregation — Stats & Search Endpoints](#6-platform-api-aggregation--stats--search-endpoints)
7. [Frontend — Platform Admin Layout Shell](#7-frontend--platform-admin-layout-shell)
8. [Frontend — System Overview Dashboard](#8-frontend--system-overview-dashboard)
9. [Frontend — Tenant List & Search](#9-frontend--tenant-list--search)
10. [Frontend — Tenant Detail Page](#10-frontend--tenant-detail-page)
11. [Frontend — User Search & Detail](#11-frontend--user-search--detail)
12. [Frontend — Billing Operations](#12-frontend--billing-operations)
13. [Frontend — Security Operations](#13-frontend--security-operations)
14. [Frontend — Webhook Operations](#14-frontend--webhook-operations)
15. [Frontend — Feature Flag & Quota Overrides](#15-frontend--feature-flag--quota-overrides)
16. [Frontend — Cross-Tenant Audit Log](#16-frontend--cross-tenant-audit-log)
17. [Frontend — Product & Price Catalog Management](#17-frontend--product--price-catalog-management)
18. [Impersonation Controller & Service](#18-impersonation-controller--service)
19. [Platform Stats Controller — Aggregated Endpoints](#19-platform-stats-controller--aggregated-endpoints)
20. [Platform User Controller — User Search & Lookup](#20-platform-user-controller--user-search--lookup)
21. [RBAC for Platform Admin Actions](#21-rbac-for-platform-admin-actions)
22. [How This Module Connects to All Others](#22-how-this-module-connects-to-all-others)
23. [NestJS Module Architecture](#23-nestjs-module-architecture)
24. [Audit Trail — Every Platform Admin Action is Logged](#24-audit-trail--every-platform-admin-action-is-logged)
25. [Security Considerations](#25-security-considerations)
26. [Caching Strategy](#26-caching-strategy)
27. [Testing Strategy](#27-testing-strategy)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW:
├─ 34 platform admin API endpoints exist across 7 modules
│  ├─ Tenant management (suspend, reactivate, plan change, delete)
│  ├─ Billing operations (revenue stats, enterprise subscriptions)
│  ├─ Security operations (global IP blocklist, cross-tenant audit)
│  ├─ Webhook operations (stats, auto-disabled, dead letter queue)
│  ├─ Feature flag & quota overrides
│  ├─ Product/price catalog management
│  └─ System-wide stats
│
│  BUT:
│  ├─ ZERO frontend pages to use any of these APIs
│  ├─ Platform admins would need to use curl/Postman
│  ├─ No tenant search (find an org by name, slug, or owner email)
│  ├─ No user lookup (find a user by email across all orgs)
│  ├─ No way to SEE what a customer sees (impersonation)
│  ├─ No system overview (how many orgs, users, revenue at a glance)
│  └─ No unified place to operate the platform
│
│  WHAT EVERY SAAS NEEDS INTERNALLY:
│  ├─ Stripe has the Stripe Dashboard (their internal operations tool)
│  ├─ GitHub has Stafftools (internal admin with user impersonation)
│  ├─ Slack has the admin console (workspace management, compliance)
│  ├─ Linear has their internal ops panel
│  └─ You can't operate a multi-tenant SaaS without one

THIS MODULE PROVIDES:
├─ Platform Admin Layout: separate /platform/* route tree, admin-only
├─ System Overview: key metrics at a glance (tenants, users, revenue, health)
├─ Tenant Management: search, inspect, suspend, reactivate, plan change, delete
├─ User Management: search by email, view memberships, inspect sessions
├─ Tenant Impersonation: "see as customer" mode for debugging
├─ Billing Operations: revenue metrics, enterprise setup, plan changes
├─ Security Operations: global IP blocklist, suspicious activity, cross-tenant audit
├─ Webhook Operations: delivery health, auto-disabled endpoints, dead letter retry
├─ Feature Flag Overrides: per-org feature/quota exceptions
├─ Catalog Management: products, prices, coupons (Stripe sync)
└─ The operational cockpit that lets a small team run the platform
```

---

## 2. Architecture Overview — The Platform Admin Shell

```
┌──────────────────────────────────────────────────────────────────────┐
│  PLATFORM ADMIN DASHBOARD — /platform/*                             │
│                                                                      │
│  Access: user.isPlatformAdmin === true (set in DB, not via org role)│
│  Guard: PlatformAdminGuard on ALL /platform/* routes (BE + FE)      │
│  RLS: PlatformAdminService.withBypassRLS() for cross-tenant queries │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │ TOP BAR                                                        │  │
│  │ [MCP Platform Admin]              [Impersonating: Acme Corp ▼] │  │
│  │                                   [Exit Impersonation]         │  │
│  └────────────────────────────────────────────────────────────────┘  │
│                                                                      │
│  ┌──────────┐ ┌──────────────────────────────────────────────────┐  │
│  │ SIDEBAR  │ │ CONTENT AREA                                     │  │
│  │          │ │                                                    │  │
│  │ Overview │ │ (selected page renders here)                      │  │
│  │ Tenants  │ │                                                    │  │
│  │ Users    │ │                                                    │  │
│  │ Billing  │ │                                                    │  │
│  │ Security │ │                                                    │  │
│  │ Webhooks │ │                                                    │  │
│  │ Flags    │ │                                                    │  │
│  │ Audit    │ │                                                    │  │
│  │ Catalog  │ │                                                    │  │
│  │          │ │                                                    │  │
│  └──────────┘ └──────────────────────────────────────────────────┘  │
│                                                                      │
│  BACKEND:                                                            │
│  ├─ ~34 endpoints already exist in other modules' controllers       │
│  ├─ THIS module adds: ~8 new aggregation/search endpoints           │
│  │  ├─ GET /platform/overview (system stats)                        │
│  │  ├─ GET /platform/users (search users across orgs)               │
│  │  ├─ GET /platform/users/:id (user detail with all memberships)   │
│  │  ├─ POST /platform/impersonate (start impersonation)             │
│  │  ├─ POST /platform/impersonate/stop (end impersonation)          │
│  │  └─ GET /platform/health (system health summary)                 │
│  └─ Total: ~42 platform admin endpoints                             │
│                                                                      │
│  FRONTEND:                                                           │
│  ├─ Entirely NEW — no platform admin UI exists yet                  │
│  ├─ ~12 pages under /platform/*                                     │
│  ├─ Separate layout (not the customer Settings shell)               │
│  └─ Ant Design Pro-style admin layout                               │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Separate App vs. Embedded vs. Same App

### Same App, Separate Route Tree

```
OPTION A: SEPARATE APPLICATION (different repo, different deploy) 
├─ Pros: complete isolation, can use different tech stack
├─ Cons: duplicated auth, duplicated API clients, two deploys
├─ Cons: can't share components (avatar, org card, etc.)
├─ Cons: overkill for an internal tool with 2-5 users
└─ VERDICT: ❌ Over-engineered

OPTION B: SEPARATE FRONTEND, SAME BACKEND ← SOMETIMES
├─ Pros: admin frontend can evolve independently
├─ Cons: still need shared auth, still two builds
├─ Use case: when admin team is 10+ engineers
└─ VERDICT: ❌ Too early

OPTION C: SAME APP, SEPARATE ROUTE TREE ← CHOSEN
├─ Customer routes: /settings/*, /dashboard/*, etc.
├─ Platform admin routes: /platform/*
├─ Guard: PlatformAdminGuard on /platform/* (404 for non-admins)
├─ Lazy loaded: /platform/* is a separate chunk (not loaded for customers)
├─ Shared: auth, API client, Ant Design components
├─ Pros: one deploy, one build, shared code, simple
├─ Cons: admin code is in the same bundle (mitigated by code splitting)
└─ VERDICT: ✅ Right for a team of 2-5 platform admins

WHY 404 (NOT 403):
├─ /platform/* returns 404 for non-admins (not 403 Forbidden)
├─ 403 reveals that the admin dashboard EXISTS
├─ 404 reveals nothing — "this path doesn't exist" (security by obscurity)
├─ Same pattern as GitHub Stafftools, Stripe internal dashboard
└─ Real auth check happens at guard level (not route-not-found)
```

---

## 4. PlatformAdminGuard — Authentication & Authorization

```typescript
// src/auth/guards/platform-admin.guard.ts
// (Already defined in Auth module plans — implementation here)

import {
  Injectable, CanActivate, ExecutionContext, NotFoundException,
} from '@nestjs/common';

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.isPlatformAdmin) {
      // Return 404, NOT 403 — don't reveal the admin dashboard exists
      throw new NotFoundException();
    }

    return true;
  }
}
```

```
isPlatformAdmin FIELD:

WHERE:
├─ User model: isPlatformAdmin Boolean @default(false)
├─ Set directly in the database (not via UI — bootstrap script)
├─ NOT an org role — platform admin is a SYSTEM-LEVEL flag
└─ A user can be MEMBER in org + platform admin simultaneously

WHO:
├─ Founding team members (set during initial seed)
├─ Trusted operations staff
├─ Max 5-10 people in a typical SaaS
└─ Adding a new platform admin = DB update + audit log entry

BOOTSTRAP:
├─ seed.ts: mark founding user as isPlatformAdmin
├─ CLI command: npx prisma db execute "UPDATE users SET is_platform_admin = true WHERE email = 'admin@example.com'"
├─ No UI to grant platform admin (prevent privilege escalation)
└─ Every isPlatformAdmin change is audited
```

---

## 5. Tenant Impersonation — Seeing What Customers See

```
WHAT IS IMPERSONATION:

The platform admin needs to see exactly what a customer sees
to debug their issue. "I can't see my tools" → admin impersonates
the org → sees the same dashboard → identifies the problem.

HOW IT WORKS:
├─ 1. Admin clicks "Impersonate" on a tenant detail page
├─ 2. Backend: generates a short-lived impersonation JWT
│     ├─ Contains: admin's real userId + target organizationId
│     ├─ Expires: 1 hour (short-lived for safety)
│     ├─ Claim: impersonating: true (so we can log it)
│     └─ Claim: realUserId (admin's actual userId)
├─ 3. Frontend: stores impersonation token, switches context
│     ├─ All API calls use the impersonation token
│     ├─ UI shows: yellow "Impersonating [Acme Corp]" banner
│     ├─ Admin sees the customer's dashboard, tools, settings
│     └─ Admin can navigate as if they were a member of that org
├─ 4. Admin clicks "Exit Impersonation" → reverts to admin context
│     └─ Original admin token is restored

SAFETY:
├─ Read-only by default (admin can VIEW but not MODIFY)
│  ├─ Writes are blocked during impersonation (403 on POST/PATCH/DELETE)
│  ├─ Exception: admin can explicitly request write access
│  └─ Write access requires re-confirmation ("I understand I'm modifying customer data")
├─ Every impersonation session is audit-logged
│  ├─ Event: platform.impersonation_started
│  ├─ Event: platform.impersonation_ended
│  ├─ Includes: admin userId, target orgId, duration, actions taken
│  └─ Visible in cross-tenant audit log
├─ Token expires in 1 hour (auto-exit if admin forgets)
├─ Impersonation token has a distinct type (not reusable as regular token)
└─ Customer is NOT notified (internal debugging tool)
```

---

## 6. Platform API Aggregation — Stats & Search Endpoints

```
ALREADY EXISTS (in other module plans):

Module                     │ Route Prefix       │ Endpoints
─────────────────────────────────────────────────────────────
Tenant Provisioning        │ /platform/orgs     │ 6 (list, get, suspend, reactivate, plan-change, hard-delete)
Tenant Provisioning        │ /platform/stats    │ 1 (system-wide stats)
Product & Price Catalog    │ /platform/catalog  │ 9 (products CRUD, prices, coupons, sync)
Subscription Lifecycle     │ /platform/subscriptions │ 3 (create-enterprise, get by org, force cancel)
Subscription Lifecycle     │ /platform/billing/revenue │ 1 (revenue metrics)
Tenant Config & Quotas     │ /platform/config   │ 6 (flag/quota overrides per org)
Audit Log                  │ /platform/audit-logs │ 2 (cross-tenant audit, stats)
IP Allowlisting            │ /platform/security │ (global blocklist CRUD)
Webhook Delivery (Out)     │ /platform/webhooks │ 2 (stats, auto-disabled list)
Webhook Processing (In)    │ /platform/webhooks │ 4 (dead letter, retry, replay)

NEW (this module adds):

GET  /platform/overview         → System overview (aggregated stats)
GET  /platform/users            → Search users across all orgs
GET  /platform/users/:id        → User detail (all memberships)
POST /platform/impersonate      → Start impersonation session
POST /platform/impersonate/stop → End impersonation session
GET  /platform/health           → System health (DB, Redis, queues)
GET  /platform/activity         → Recent platform admin actions
POST /platform/users/:id/suspend → Suspend a user account
```

---

## 7. Frontend — Platform Admin Layout Shell

```typescript
// src/pages/platform/PlatformLayout.tsx

import React from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Layout, Menu, Typography, Alert, Button, Space, Avatar, Grid, Drawer } from 'antd';
import {
  DashboardOutlined, TeamOutlined, UserOutlined, DollarOutlined,
  SafetyOutlined, ApiOutlined, FlagOutlined, AuditOutlined,
  ShoppingOutlined, HeartOutlined,
} from '@ant-design/icons';
import { useImpersonation } from '../../hooks/useImpersonation';

const { Header, Sider, Content } = Layout;
const { useBreakpoint } = Grid;

const MENU_ITEMS = [
  { key: '/platform', icon: <DashboardOutlined />, label: 'Overview' },
  { key: '/platform/tenants', icon: <TeamOutlined />, label: 'Tenants' },
  { key: '/platform/users', icon: <UserOutlined />, label: 'Users' },
  { key: '/platform/billing', icon: <DollarOutlined />, label: 'Billing' },
  { key: '/platform/security', icon: <SafetyOutlined />, label: 'Security' },
  { key: '/platform/webhooks', icon: <ApiOutlined />, label: 'Webhooks' },
  { key: '/platform/flags', icon: <FlagOutlined />, label: 'Feature Flags' },
  { key: '/platform/audit', icon: <AuditOutlined />, label: 'Audit Log' },
  { key: '/platform/catalog', icon: <ShoppingOutlined />, label: 'Catalog' },
];

export const PlatformLayout: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const screens = useBreakpoint();
  const { isImpersonating, orgName, exitImpersonation } = useImpersonation();
  const [drawerOpen, setDrawerOpen] = React.useState(false);

  const isMobile = !screens.lg;

  const sidebar = (
    <Menu
      mode="inline"
      selectedKeys={[location.pathname]}
      items={MENU_ITEMS}
      onClick={({ key }) => { navigate(key); setDrawerOpen(false); }}
      style={{ borderRight: 0, height: '100%' }}
    />
  );

  return (
    <Layout style={{ minHeight: '100vh' }}>
      {/* Impersonation Banner */}
      {isImpersonating && (
        <Alert
          message={
            <Space>
              <span>Impersonating: <strong>{orgName}</strong></span>
              <Button size="small" danger onClick={exitImpersonation}>
                Exit Impersonation
              </Button>
            </Space>
          }
          type="warning"
          banner
          closable={false}
        />
      )}

      {/* Header */}
      <Header style={{
        background: '#001529',
        padding: '0 24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}>
        <Space>
          {isMobile && (
            <Button type="text" style={{ color: '#fff' }} onClick={() => setDrawerOpen(true)}>
              ☰
            </Button>
          )}
          <Typography.Text style={{ color: '#fff', fontSize: 18, fontWeight: 600 }}>
            MCP Platform Admin
          </Typography.Text>
        </Space>
      </Header>

      <Layout>
        {isMobile ? (
          <Drawer placement="left" open={drawerOpen} onClose={() => setDrawerOpen(false)} width={240} title="Navigation">
            {sidebar}
          </Drawer>
        ) : (
          <Sider width={220} style={{ background: '#fff' }}>
            {sidebar}
          </Sider>
        )}

        <Content style={{ padding: isMobile ? 16 : 24, maxWidth: 1200, margin: '0 auto' }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
};
```

---

## 8. Frontend — System Overview Dashboard

```typescript
// src/pages/platform/overview/OverviewPage.tsx

import React from 'react';
import { Card, Row, Col, Statistic, Typography, Table, Tag, Space, Timeline } from 'antd';
import {
  TeamOutlined, UserOutlined, DollarOutlined, ToolOutlined,
  ArrowUpOutlined, ArrowDownOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { platformApi } from '../../../api/platform.api';
import { Area, Pie } from '@ant-design/charts';
import dayjs from 'dayjs';

export const OverviewPage: React.FC = () => {
  const { data: stats, isLoading } = useQuery({
    queryKey: ['platform-overview'],
    queryFn: platformApi.getOverview,
    refetchInterval: 60_000, // Refresh every minute
  });

  const { data: activity } = useQuery({
    queryKey: ['platform-activity'],
    queryFn: platformApi.getRecentActivity,
  });

  if (isLoading || !stats) return null;

  return (
    <div>
      <Typography.Title level={3}>System Overview</Typography.Title>

      {/* Key Metrics Row */}
      <Row gutter={[16, 16]}>
        <Col xs={12} sm={6}>
          <Card>
            <Statistic
              title="Active Tenants"
              value={stats.activeOrgs}
              prefix={<TeamOutlined />}
              suffix={
                stats.newOrgs7d > 0
                  ? <Tag color="green"><ArrowUpOutlined /> +{stats.newOrgs7d} (7d)</Tag>
                  : null
              }
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card>
            <Statistic
              title="Total Users"
              value={stats.totalUsers}
              prefix={<UserOutlined />}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card>
            <Statistic
              title="MRR"
              value={stats.mrr / 100}
              prefix={<DollarOutlined />}
              precision={0}
              formatter={(v) => `$${Number(v).toLocaleString()}`}
            />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card>
            <Statistic
              title="Tool Executions (24h)"
              value={stats.toolExecutions24h}
              prefix={<ToolOutlined />}
            />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        {/* Plan Distribution */}
        <Col xs={24} md={12}>
          <Card title="Subscriptions by Plan">
            <Pie
              data={stats.planDistribution}
              angleField="count"
              colorField="plan"
              radius={0.8}
              innerRadius={0.6}
              label={{ text: 'count', position: 'outside' }}
              height={240}
            />
          </Card>
        </Col>

        {/* Signup Trend */}
        <Col xs={24} md={12}>
          <Card title="New Tenants (30 days)">
            <Area
              data={stats.signupTrend}
              xField="date"
              yField="count"
              height={240}
              smooth
            />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        {/* System Health */}
        <Col xs={24} md={12}>
          <Card title="System Health">
            <Space direction="vertical" style={{ width: '100%' }}>
              {stats.health.map((h: any) => (
                <div key={h.name} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{h.name}</span>
                  <Tag color={h.status === 'healthy' ? 'green' : h.status === 'degraded' ? 'orange' : 'red'}>
                    {h.status}
                  </Tag>
                </div>
              ))}
            </Space>
          </Card>
        </Col>

        {/* Recent Admin Activity */}
        <Col xs={24} md={12}>
          <Card title="Recent Admin Actions">
            <Timeline
              items={activity?.slice(0, 8).map((a: any) => ({
                children: (
                  <span>
                    <strong>{a.actorName}</strong> {a.description}
                    <br />
                    <Typography.Text type="secondary">{dayjs(a.timestamp).fromNow()}</Typography.Text>
                  </span>
                ),
              }))}
            />
          </Card>
        </Col>
      </Row>
    </div>
  );
};
```

---

## 9. Frontend — Tenant List & Search

```typescript
// src/pages/platform/tenants/TenantListPage.tsx

import React, { useState } from 'react';
import {
  Card, Table, Input, Tag, Button, Space, Typography, Select,
  Tooltip, Avatar,
} from 'antd';
import {
  SearchOutlined, EyeOutlined, PauseCircleOutlined,
  PlayCircleOutlined, UserSwitchOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { platformApi } from '../../../api/platform.api';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';

export const TenantListPage: React.FC = () => {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState<string>();
  const [statusFilter, setStatusFilter] = useState<string>();
  const [page, setPage] = useState(1);

  const { data, isLoading } = useQuery({
    queryKey: ['platform-tenants', search, planFilter, statusFilter, page],
    queryFn: () => platformApi.listOrgs({
      search,
      plan: planFilter,
      status: statusFilter,
      page,
      limit: 25,
    }),
  });

  const planColor: Record<string, string> = {
    FREE: 'default', STARTER: 'blue', PRO: 'purple', ENTERPRISE: 'gold',
  };

  const statusColor: Record<string, string> = {
    ACTIVE: 'green', SUSPENDED: 'orange', DELETED: 'red',
  };

  return (
    <div>
      <Typography.Title level={3}>Tenants</Typography.Title>

      <Card>
        <Space style={{ marginBottom: 16, flexWrap: 'wrap' }}>
          <Input
            placeholder="Search by name, slug, or owner email..."
            prefix={<SearchOutlined />}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            style={{ width: 320 }}
            allowClear
          />
          <Select
            placeholder="Plan"
            allowClear
            onChange={(v) => { setPlanFilter(v); setPage(1); }}
            options={[
              { label: 'Free', value: 'FREE' },
              { label: 'Starter', value: 'STARTER' },
              { label: 'Pro', value: 'PRO' },
              { label: 'Enterprise', value: 'ENTERPRISE' },
            ]}
            style={{ width: 140 }}
          />
          <Select
            placeholder="Status"
            allowClear
            onChange={(v) => { setStatusFilter(v); setPage(1); }}
            options={[
              { label: 'Active', value: 'ACTIVE' },
              { label: 'Suspended', value: 'SUSPENDED' },
              { label: 'Deleted', value: 'DELETED' },
            ]}
            style={{ width: 140 }}
          />
        </Space>

        <Table
          dataSource={data?.data || []}
          rowKey="id"
          loading={isLoading}
          pagination={{
            current: page,
            total: data?.total,
            pageSize: 25,
            onChange: setPage,
            showTotal: (t) => `${t} tenants`,
          }}
          columns={[
            {
              title: 'Organization',
              key: 'name',
              render: (_, r: any) => (
                <Space>
                  <Avatar size="small">{r.name?.[0]}</Avatar>
                  <div>
                    <Typography.Text strong>{r.name}</Typography.Text>
                    <br />
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.slug}</Typography.Text>
                  </div>
                </Space>
              ),
            },
            {
              title: 'Plan',
              dataIndex: 'plan',
              width: 100,
              render: (plan: string) => <Tag color={planColor[plan]}>{plan}</Tag>,
            },
            {
              title: 'Status',
              dataIndex: 'status',
              width: 100,
              render: (s: string) => <Tag color={statusColor[s]}>{s}</Tag>,
            },
            {
              title: 'Members',
              dataIndex: 'memberCount',
              width: 80,
              sorter: true,
            },
            {
              title: 'Owner',
              dataIndex: 'ownerEmail',
              ellipsis: true,
            },
            {
              title: 'Created',
              dataIndex: 'createdAt',
              width: 110,
              render: (d: string) => dayjs(d).format('MMM D, YYYY'),
              sorter: true,
            },
            {
              title: 'Actions',
              width: 140,
              render: (_, r: any) => (
                <Space>
                  <Tooltip title="View Details">
                    <Button type="text" icon={<EyeOutlined />} onClick={() => navigate(`/platform/tenants/${r.id}`)} />
                  </Tooltip>
                  <Tooltip title="Impersonate">
                    <Button type="text" icon={<UserSwitchOutlined />} onClick={() => platformApi.impersonate(r.id)} />
                  </Tooltip>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
};
```

---

## 10. Frontend — Tenant Detail Page

```typescript
// src/pages/platform/tenants/TenantDetailPage.tsx

import React from 'react';
import {
  Card, Descriptions, Tag, Button, Space, Typography, Tabs,
  Table, Popconfirm, Modal, Select, message, Statistic, Row, Col,
} from 'antd';
import {
  PauseCircleOutlined, PlayCircleOutlined, DeleteOutlined,
  SwapOutlined, UserSwitchOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { platformApi } from '../../../api/platform.api';
import dayjs from 'dayjs';

export const TenantDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const { data: org } = useQuery({
    queryKey: ['platform-tenant', id],
    queryFn: () => platformApi.getOrg(id!),
  });

  const { data: members } = useQuery({
    queryKey: ['platform-tenant-members', id],
    queryFn: () => platformApi.getOrgMembers(id!),
  });

  const { data: usage } = useQuery({
    queryKey: ['platform-tenant-usage', id],
    queryFn: () => platformApi.getOrgUsage(id!),
  });

  const suspendMutation = useMutation({
    mutationFn: () => platformApi.suspendOrg(id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform-tenant', id] });
      message.success('Organization suspended.');
    },
  });

  const reactivateMutation = useMutation({
    mutationFn: () => platformApi.reactivateOrg(id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform-tenant', id] });
      message.success('Organization reactivated.');
    },
  });

  const changePlanMutation = useMutation({
    mutationFn: (plan: string) => platformApi.changePlan(id!, plan),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform-tenant', id] });
      message.success('Plan updated.');
    },
  });

  if (!org) return null;

  return (
    <div>
      <Space style={{ marginBottom: 16, justifyContent: 'space-between', width: '100%' }}>
        <Typography.Title level={3} style={{ margin: 0 }}>{org.name}</Typography.Title>
        <Space>
          <Button icon={<UserSwitchOutlined />} onClick={() => platformApi.impersonate(id!)}>
            Impersonate
          </Button>
          {org.status === 'ACTIVE' ? (
            <Popconfirm title="Suspend this organization?" onConfirm={() => suspendMutation.mutate()}>
              <Button danger icon={<PauseCircleOutlined />}>Suspend</Button>
            </Popconfirm>
          ) : org.status === 'SUSPENDED' ? (
            <Button type="primary" icon={<PlayCircleOutlined />} onClick={() => reactivateMutation.mutate()}>
              Reactivate
            </Button>
          ) : null}
        </Space>
      </Space>

      {/* Org Info */}
      <Card style={{ marginBottom: 16 }}>
        <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small">
          <Descriptions.Item label="ID">{org.id}</Descriptions.Item>
          <Descriptions.Item label="Slug">{org.slug}</Descriptions.Item>
          <Descriptions.Item label="Status">
            <Tag color={org.status === 'ACTIVE' ? 'green' : org.status === 'SUSPENDED' ? 'orange' : 'red'}>
              {org.status}
            </Tag>
          </Descriptions.Item>
          <Descriptions.Item label="Plan">
            <Space>
              <Tag>{org.plan}</Tag>
              <Select
                size="small"
                placeholder="Change plan"
                onChange={(v) => changePlanMutation.mutate(v)}
                options={['FREE', 'STARTER', 'PRO', 'ENTERPRISE'].map((p) => ({ label: p, value: p }))}
                style={{ width: 120 }}
              />
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="Owner">{org.ownerEmail}</Descriptions.Item>
          <Descriptions.Item label="Created">{dayjs(org.createdAt).format('YYYY-MM-DD HH:mm')}</Descriptions.Item>
        </Descriptions>
      </Card>

      {/* Usage Stats */}
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={6}><Card><Statistic title="Members" value={usage?.memberCount} /></Card></Col>
        <Col xs={12} sm={6}><Card><Statistic title="Tools" value={usage?.toolCount} /></Card></Col>
        <Col xs={12} sm={6}><Card><Statistic title="API Keys" value={usage?.apiKeyCount} /></Card></Col>
        <Col xs={12} sm={6}><Card><Statistic title="Webhook Endpoints" value={usage?.webhookEndpointCount} /></Card></Col>
      </Row>

      {/* Tabs */}
      <Tabs
        items={[
          {
            key: 'members',
            label: 'Members',
            children: (
              <Table
                dataSource={members || []}
                rowKey="id"
                pagination={false}
                columns={[
                  { title: 'Name', dataIndex: ['user', 'name'] },
                  { title: 'Email', dataIndex: ['user', 'email'] },
                  { title: 'Role', dataIndex: 'role', render: (r: string) => <Tag>{r}</Tag> },
                  { title: 'Joined', dataIndex: 'createdAt', render: (d: string) => dayjs(d).format('MMM D, YYYY') },
                ]}
              />
            ),
          },
          {
            key: 'settings',
            label: 'Settings',
            children: (
              <pre style={{ background: '#f5f5f5', padding: 16, borderRadius: 4 }}>
                {JSON.stringify(org.settings, null, 2)}
              </pre>
            ),
          },
          {
            key: 'audit',
            label: 'Audit Log',
            children: <Typography.Text type="secondary">View in Audit Log tab with org filter.</Typography.Text>,
          },
        ]}
      />
    </div>
  );
};
```

---

## 11. Frontend — User Search & Detail

```typescript
// src/pages/platform/users/UserListPage.tsx

import React, { useState } from 'react';
import { Card, Table, Input, Tag, Button, Typography, Space, Avatar } from 'antd';
import { SearchOutlined, EyeOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { platformApi } from '../../../api/platform.api';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';

export const UserListPage: React.FC = () => {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['platform-users', search],
    queryFn: () => platformApi.searchUsers({ email: search }),
    enabled: search.length >= 3,
  });

  return (
    <div>
      <Typography.Title level={3}>Users</Typography.Title>

      <Card>
        <Input
          placeholder="Search by email (min 3 characters)..."
          prefix={<SearchOutlined />}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 400, marginBottom: 16 }}
          allowClear
        />

        <Table
          dataSource={data?.data || []}
          rowKey="id"
          loading={isLoading}
          pagination={{ total: data?.total, pageSize: 25 }}
          columns={[
            {
              title: 'User',
              key: 'user',
              render: (_, r: any) => (
                <Space>
                  <Avatar src={r.avatarUrl} size="small">{r.name?.[0]}</Avatar>
                  <div>
                    <Typography.Text strong>{r.name || 'No name'}</Typography.Text>
                    <br />
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.email}</Typography.Text>
                  </div>
                </Space>
              ),
            },
            {
              title: 'Status',
              dataIndex: 'status',
              render: (s: string) => (
                <Tag color={s === 'ACTIVE' ? 'green' : s === 'SUSPENDED' ? 'orange' : 'red'}>{s}</Tag>
              ),
            },
            {
              title: 'Organizations',
              dataIndex: 'orgCount',
              render: (c: number) => c,
            },
            {
              title: 'Platform Admin',
              dataIndex: 'isPlatformAdmin',
              render: (v: boolean) => v ? <Tag color="gold">Admin</Tag> : null,
            },
            {
              title: 'Last Login',
              dataIndex: 'lastLoginAt',
              render: (d: string) => d ? dayjs(d).fromNow() : 'Never',
            },
            {
              title: '',
              render: (_, r: any) => (
                <Button type="text" icon={<EyeOutlined />} onClick={() => navigate(`/platform/users/${r.id}`)} />
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
};
```

```typescript
// src/pages/platform/users/UserDetailPage.tsx

// Shows: user profile fields, all org memberships with roles,
// active sessions (with revoke), OAuth accounts linked,
// notification preferences, and a "Suspend User" button.
// Links to each org the user belongs to (clickable → tenant detail page).
```

---

## 12. Frontend — Billing Operations

```typescript
// src/pages/platform/billing/BillingOpsPage.tsx

// TAB 1: Revenue Dashboard
// ├─ MRR by plan (bar chart)
// ├─ MRR trend (30 days line chart)
// ├─ Active subscriptions by plan (pie)
// ├─ Trial conversion rate
// ├─ Churn rate (7d, 30d)
// └─ Payment failure rate

// TAB 2: Enterprise Subscriptions
// ├─ Create Enterprise subscription (org search → select → create)
// ├─ List all Enterprise orgs with subscription details
// └─ Force cancel subscription

// TAB 3: Subscription Issues
// ├─ Past-due subscriptions (need payment)
// ├─ Dunning stage tracker
// └─ Recent cancellations (with reason if available)

// Uses: /platform/billing/revenue, /platform/subscriptions/*
```

---

## 13. Frontend — Security Operations

```typescript
// src/pages/platform/security/SecurityOpsPage.tsx

// TAB 1: Global IP Blocklist
// ├─ List all globally blocked IPs
// ├─ Add IP to global blocklist (IP, reason, duration)
// ├─ Remove IP from blocklist
// └─ Uses: /platform/security/blocklist/*

// TAB 2: Suspicious Activity
// ├─ Recent suspicious login events (cross-tenant)
// ├─ Auto-blocked IPs (cross-tenant)
// ├─ Filter by: country, threat score, time range
// └─ Uses: /platform/audit-logs with security event filters

// TAB 3: Active Threats
// ├─ IPs with >10 blocked attempts in last hour
// ├─ Countries with abnormal login failure rates
// └─ Recommendations (block IP, investigate user)
```

---

## 14. Frontend — Webhook Operations

```typescript
// src/pages/platform/webhooks/WebhookOpsPage.tsx

// TAB 1: Delivery Health
// ├─ Total deliveries (24h), success rate, avg latency
// ├─ Failed deliveries by endpoint (top 10)
// ├─ Queue depth gauge
// └─ Uses: /platform/webhooks/stats

// TAB 2: Auto-Disabled Endpoints
// ├─ List all auto-disabled endpoints across tenants
// ├─ Org name, endpoint URL, failure count, disabled date
// └─ Uses: /platform/webhooks/auto-disabled

// TAB 3: Dead Letter Queue (Inbound)
// ├─ Stripe webhooks that failed processing
// ├─ Retry individual events, replay time range
// └─ Uses: /platform/webhooks/dead-letter/*

// TAB 4: Inbound Webhook Health
// ├─ Stripe webhook processing stats
// ├─ Duplicate rate, signature failure rate
// └─ Uses: Stripe webhook metrics
```

---

## 15. Frontend — Feature Flag & Quota Overrides

```typescript
// src/pages/platform/flags/FlagOverridesPage.tsx

import React, { useState } from 'react';
import {
  Card, Table, Input, Button, Typography, Space, Tag, Modal,
  Form, Select, InputNumber, Switch, Popconfirm, message, Tabs,
} from 'antd';
import { SearchOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { platformApi } from '../../../api/platform.api';

export const FlagOverridesPage: React.FC = () => {
  const [orgSearch, setOrgSearch] = useState('');
  const [selectedOrg, setSelectedOrg] = useState<string>();
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [form] = Form.useForm();
  const queryClient = useQueryClient();

  const { data: overrides } = useQuery({
    queryKey: ['platform-overrides', selectedOrg],
    queryFn: () => platformApi.getOrgOverrides(selectedOrg!),
    enabled: !!selectedOrg,
  });

  const { data: flags } = useQuery({
    queryKey: ['platform-flags'],
    queryFn: platformApi.listAllFlags,
  });

  const createMutation = useMutation({
    mutationFn: platformApi.createOverride,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform-overrides'] });
      setAddModalOpen(false);
      message.success('Override created.');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: platformApi.deleteOverride,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['platform-overrides'] }),
  });

  return (
    <div>
      <Typography.Title level={3}>Feature Flag & Quota Overrides</Typography.Title>

      <Tabs items={[
        {
          key: 'overrides',
          label: 'Per-Org Overrides',
          children: (
            <Card>
              <Space style={{ marginBottom: 16 }}>
                <Input
                  placeholder="Search org by name or slug..."
                  prefix={<SearchOutlined />}
                  value={orgSearch}
                  onChange={(e) => setOrgSearch(e.target.value)}
                  style={{ width: 300 }}
                />
                <Button type="primary" icon={<PlusOutlined />} onClick={() => setAddModalOpen(true)}>
                  Add Override
                </Button>
              </Space>

              <Table
                dataSource={overrides || []}
                rowKey="id"
                columns={[
                  { title: 'Organization', dataIndex: 'orgName' },
                  { title: 'Flag/Quota', dataIndex: 'key' },
                  { title: 'Override Value', dataIndex: 'value', render: (v: any) => <Tag>{String(v)}</Tag> },
                  { title: 'Reason', dataIndex: 'reason' },
                  { title: 'Expires', dataIndex: 'expiresAt',
                    render: (d: string) => d ? new Date(d).toLocaleDateString() : 'Never' },
                  {
                    title: '',
                    render: (_, r: any) => (
                      <Popconfirm title="Remove override?" onConfirm={() => deleteMutation.mutate(r.id)}>
                        <Button type="text" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    ),
                  },
                ]}
              />
            </Card>
          ),
        },
        {
          key: 'catalog',
          label: 'Flag Catalog',
          children: (
            <Card>
              <Table
                dataSource={flags || []}
                rowKey="key"
                pagination={false}
                columns={[
                  { title: 'Flag', dataIndex: 'key' },
                  { title: 'Description', dataIndex: 'description' },
                  { title: 'FREE', dataIndex: 'free', render: (v: boolean) => v ? '✓' : '✗' },
                  { title: 'STARTER', dataIndex: 'starter', render: (v: boolean) => v ? '✓' : '✗' },
                  { title: 'PRO', dataIndex: 'pro', render: (v: boolean) => v ? '✓' : '✗' },
                  { title: 'ENTERPRISE', dataIndex: 'enterprise', render: (v: boolean) => v ? '✓' : '✗' },
                ]}
              />
            </Card>
          ),
        },
      ]} />

      <Modal
        title="Add Override"
        open={addModalOpen}
        onCancel={() => setAddModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createMutation.isPending}
      >
        <Form form={form} layout="vertical" onFinish={(v) => createMutation.mutate(v)}>
          <Form.Item name="organizationId" label="Organization" rules={[{ required: true }]}>
            <Select placeholder="Search and select org" showSearch />
          </Form.Item>
          <Form.Item name="key" label="Flag or Quota Key" rules={[{ required: true }]}>
            <Select
              placeholder="Select"
              options={flags?.map((f: any) => ({ label: `${f.key} — ${f.description}`, value: f.key }))}
            />
          </Form.Item>
          <Form.Item name="value" label="Override Value" rules={[{ required: true }]}>
            <Input placeholder="true, false, or a number" />
          </Form.Item>
          <Form.Item name="reason" label="Reason" rules={[{ required: true }]}>
            <Input placeholder="Why this override? (e.g., 'Sales gave them 90-day trial')" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
```

---

## 16. Frontend — Cross-Tenant Audit Log

```typescript
// src/pages/platform/audit/PlatformAuditPage.tsx

// Wraps the existing AuditLogPage component with platform-level filters:
// ├─ All organizations (no org filter = cross-tenant)
// ├─ Filter by: organization, event type, actor, time range
// ├─ "Platform Admin Actions" preset filter (shows only admin actions)
// ├─ Export to CSV (compliance requirement)
// └─ Uses: /platform/audit-logs
//
// Key difference from tenant audit log:
// ├─ Tenant audit: shows only THAT org's events (RLS enforced)
// ├─ Platform audit: shows ALL orgs (RLS bypassed via PlatformAdminService)
// └─ Platform audit: includes platform admin events (impersonation, suspend, etc.)
```

---

## 17. Frontend — Product & Price Catalog Management

```typescript
// src/pages/platform/catalog/CatalogPage.tsx

// TAB 1: Products
// ├─ List all Stripe products
// ├─ Create/update product
// ├─ Sync status with Stripe
// └─ Uses: /platform/catalog/products

// TAB 2: Prices
// ├─ List prices by product
// ├─ Create new price tier
// ├─ Archive price
// └─ Uses: /platform/catalog/prices

// TAB 3: Coupons
// ├─ List active coupons
// ├─ Create coupon (% or fixed, duration)
// ├─ Deactivate coupon
// └─ Uses: /platform/catalog/coupons

// TAB 4: Stripe Sync
// ├─ Last sync timestamp
// ├─ "Force Sync Now" button
// ├─ Sync history with status
// └─ Uses: /platform/catalog/sync
```

---

## 18. Impersonation Controller & Service

```typescript
// src/platform-admin/services/impersonation.service.ts

import {
  Injectable, ForbiddenException, NotFoundException, Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

const IMPERSONATION_EXPIRY = '1h';

interface ImpersonationToken {
  sub: string;          // The platform admin's userId
  orgId: string;        // The target organization
  impersonating: true;  // Flag to identify impersonation tokens
  realUserId: string;   // Same as sub (explicit for clarity)
  readOnly: boolean;    // Whether writes are blocked
}

@Injectable()
export class ImpersonationService {
  private readonly logger = new Logger(ImpersonationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async startImpersonation(params: {
    adminUserId: string;
    targetOrgId: string;
    readOnly?: boolean;
  }): Promise<{ token: string; orgName: string; expiresAt: Date }> {
    const { adminUserId, targetOrgId, readOnly = true } = params;

    // Verify admin
    const admin = await this.prisma.db.user.findUnique({
      where: { id: adminUserId },
    });
    if (!admin || !admin.isPlatformAdmin) {
      throw new ForbiddenException();
    }

    // Verify target org exists
    const org = await this.prisma.db.organization.findUnique({
      where: { id: targetOrgId },
    });
    if (!org) throw new NotFoundException('Organization not found.');

    // Generate impersonation JWT
    const payload: ImpersonationToken = {
      sub: adminUserId,
      orgId: targetOrgId,
      impersonating: true,
      realUserId: adminUserId,
      readOnly,
    };

    const token = this.jwtService.sign(payload, {
      expiresIn: IMPERSONATION_EXPIRY,
    });

    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    this.eventEmitter.emit('platform.impersonation_started', {
      adminUserId,
      targetOrgId: org.id,
      targetOrgName: org.name,
      readOnly,
    });

    this.logger.warn(
      `Platform admin ${admin.email} started impersonation of org "${org.name}" (${org.id}). Read-only: ${readOnly}`,
    );

    return { token, orgName: org.name, expiresAt };
  }

  async stopImpersonation(adminUserId: string, targetOrgId: string): Promise<void> {
    this.eventEmitter.emit('platform.impersonation_ended', {
      adminUserId,
      targetOrgId,
    });

    this.logger.warn(
      `Platform admin ${adminUserId} ended impersonation of org ${targetOrgId}.`,
    );
  }
}
```

```typescript
// src/platform-admin/controllers/impersonation.controller.ts

import { Controller, Post, Body, Delete, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlatformAdminGuard } from '../../auth/guards/platform-admin.guard';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { ImpersonationService } from '../services/impersonation.service';

@Controller('platform/impersonate')
@ApiTags('Platform Admin')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class ImpersonationController {
  constructor(private readonly impersonationService: ImpersonationService) {}

  @Post()
  @ApiOperation({ summary: 'Start impersonation of a tenant' })
  async start(
    @Req() req: any,
    @Body() dto: { organizationId: string; readOnly?: boolean },
  ) {
    return this.impersonationService.startImpersonation({
      adminUserId: req.userId,
      targetOrgId: dto.organizationId,
      readOnly: dto.readOnly,
    });
  }

  @Post('stop')
  @ApiOperation({ summary: 'Stop impersonation' })
  async stop(@Req() req: any, @Body() dto: { organizationId: string }) {
    await this.impersonationService.stopImpersonation(req.userId, dto.organizationId);
    return { success: true };
  }
}
```

---

## 19. Platform Stats Controller — Aggregated Endpoints

```typescript
// src/platform-admin/controllers/platform-stats.controller.ts

import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlatformAdminGuard } from '../../auth/guards/platform-admin.guard';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { PrismaService } from '../../database/prisma.service';
import { PlatformAdminService } from '../../database/platform-admin.service';

@Controller('platform')
@ApiTags('Platform Admin')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class PlatformStatsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly platformService: PlatformAdminService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: 'System overview statistics' })
  async getOverview() {
    return this.platformService.withBypassRLS(async () => {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const [
        activeOrgs, totalUsers, newOrgs7d, planDistribution,
        suspendedOrgs, deletedOrgs,
      ] = await Promise.all([
        this.prisma.db.organization.count({ where: { status: 'ACTIVE' } }),
        this.prisma.db.user.count({ where: { status: 'ACTIVE' } }),
        this.prisma.db.organization.count({
          where: { createdAt: { gte: sevenDaysAgo }, status: 'ACTIVE' },
        }),
        this.prisma.db.organization.groupBy({
          by: ['plan'],
          where: { status: 'ACTIVE' },
          _count: true,
        }),
        this.prisma.db.organization.count({ where: { status: 'SUSPENDED' } }),
        this.prisma.db.organization.count({ where: { status: 'DELETED' } }),
      ]);

      // MRR calculation (price per plan × count)
      const planPricing: Record<string, number> = {
        FREE: 0, STARTER: 2900, PRO: 9900, ENTERPRISE: 49900,
      };
      const mrr = planDistribution.reduce(
        (sum, p) => sum + (planPricing[p.plan] || 0) * p._count,
        0,
      );

      // Signup trend (last 30 days)
      const signupTrend = await this.prisma.db.$queryRaw`
        SELECT DATE(created_at) as date, COUNT(*) as count
        FROM organizations
        WHERE created_at >= NOW() - INTERVAL '30 days'
        GROUP BY DATE(created_at)
        ORDER BY date
      `;

      // System health
      const health = [
        { name: 'PostgreSQL', status: 'healthy' },
        { name: 'Redis', status: 'healthy' },
        { name: 'BullMQ', status: 'healthy' },
      ];

      return {
        activeOrgs,
        totalUsers,
        newOrgs7d,
        suspendedOrgs,
        deletedOrgs,
        mrr,
        planDistribution: planDistribution.map((p) => ({
          plan: p.plan,
          count: p._count,
        })),
        signupTrend,
        health,
      };
    });
  }

  @Get('activity')
  @ApiOperation({ summary: 'Recent platform admin actions' })
  async getRecentActivity() {
    return this.platformService.withBypassRLS(async () => {
      const events = await this.prisma.db.auditLog.findMany({
        where: {
          eventType: {
            startsWith: 'platform.',
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          eventType: true,
          actorId: true,
          metadata: true,
          createdAt: true,
        },
      });

      return events.map((e) => ({
        id: e.id,
        description: this.formatEvent(e.eventType, e.metadata as any),
        actorName: (e.metadata as any)?.actorEmail || e.actorId,
        timestamp: e.createdAt,
      }));
    });
  }

  private formatEvent(type: string, metadata: any): string {
    const map: Record<string, string> = {
      'platform.impersonation_started': `impersonated org "${metadata?.targetOrgName}"`,
      'platform.impersonation_ended': `ended impersonation`,
      'platform.org_suspended': `suspended org "${metadata?.orgName}"`,
      'platform.org_reactivated': `reactivated org "${metadata?.orgName}"`,
      'platform.plan_changed': `changed org "${metadata?.orgName}" to ${metadata?.newPlan}`,
      'platform.override_created': `created override for "${metadata?.key}" on org "${metadata?.orgName}"`,
    };
    return map[type] || type;
  }
}
```

---

## 20. Platform User Controller — User Search & Lookup

```typescript
// src/platform-admin/controllers/platform-user.controller.ts

import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlatformAdminGuard } from '../../auth/guards/platform-admin.guard';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { PrismaService } from '../../database/prisma.service';
import { PlatformAdminService } from '../../database/platform-admin.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

@Controller('platform/users')
@ApiTags('Platform Admin')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class PlatformUserController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly platformService: PlatformAdminService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Search users across all organizations' })
  async searchUsers(
    @Query('email') email?: string,
    @Query('name') name?: string,
    @Query('limit') limit: number = 25,
    @Query('offset') offset: number = 0,
  ) {
    return this.platformService.withBypassRLS(async () => {
      const where: any = {};
      if (email) where.email = { contains: email, mode: 'insensitive' };
      if (name) where.name = { contains: name, mode: 'insensitive' };

      const [data, total] = await Promise.all([
        this.prisma.db.user.findMany({
          where,
          select: {
            id: true,
            email: true,
            name: true,
            avatarUrl: true,
            status: true,
            isPlatformAdmin: true,
            lastLoginAt: true,
            createdAt: true,
            _count: { select: { memberships: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: Math.min(limit, 100),
          skip: offset,
        }),
        this.prisma.db.user.count({ where }),
      ]);

      return {
        data: data.map((u) => ({ ...u, orgCount: u._count.memberships })),
        total,
      };
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get user detail with all memberships' })
  async getUser(@Param('id') id: string) {
    return this.platformService.withBypassRLS(async () => {
      const user = await this.prisma.db.user.findUnique({
        where: { id },
        select: {
          id: true,
          email: true,
          name: true,
          avatarUrl: true,
          status: true,
          isPlatformAdmin: true,
          timezone: true,
          locale: true,
          bio: true,
          lastLoginAt: true,
          createdAt: true,
          deletionRequestedAt: true,
          memberships: {
            select: {
              role: true,
              createdAt: true,
              organization: {
                select: { id: true, name: true, slug: true, plan: true, status: true },
              },
            },
          },
          oauthAccounts: {
            select: { provider: true, providerEmail: true, createdAt: true },
          },
          sessions: {
            select: {
              id: true,
              ipAddress: true,
              userAgent: true,
              lastActiveAt: true,
              expiresAt: true,
            },
            orderBy: { lastActiveAt: 'desc' },
            take: 10,
          },
        },
      });

      if (!user) return null;
      return user;
    });
  }

  @Post(':id/suspend')
  @ApiOperation({ summary: 'Suspend a user account' })
  async suspendUser(@Param('id') id: string) {
    return this.platformService.withBypassRLS(async () => {
      await this.prisma.db.user.update({
        where: { id },
        data: { status: 'SUSPENDED' },
      });

      this.eventEmitter.emit('platform.user_suspended', { userId: id });
      return { success: true };
    });
  }

  @Post(':id/reactivate')
  @ApiOperation({ summary: 'Reactivate a suspended user' })
  async reactivateUser(@Param('id') id: string) {
    return this.platformService.withBypassRLS(async () => {
      await this.prisma.db.user.update({
        where: { id },
        data: { status: 'ACTIVE' },
      });

      this.eventEmitter.emit('platform.user_reactivated', { userId: id });
      return { success: true };
    });
  }
}
```

---

## 21. RBAC for Platform Admin Actions

```
PERMISSION MODEL:

PLATFORM ADMIN IS NOT AN ORG ROLE:
├─ Org roles: OWNER, ADMIN, MEMBER, VIEWER (per-org via OrganizationMember)
├─ Platform admin: isPlatformAdmin boolean on User (system-wide)
├─ A user can be MEMBER in OrgA + platform admin simultaneously
├─ Platform admin role is NOT managed via the RBAC/CASL system
└─ It's a simple boolean check in PlatformAdminGuard

ACTION TIERS:

TIER 1 — VIEW-ONLY (all platform admins):
├─ View system overview stats
├─ Search and view tenants
├─ Search and view users
├─ View cross-tenant audit log
├─ View billing metrics
├─ View webhook stats
├─ View feature flag catalog
├─ Start read-only impersonation
└─ These are non-destructive observation actions

TIER 2 — OPERATIONAL (all platform admins):
├─ Suspend / reactivate an organization
├─ Suspend / reactivate a user
├─ Change an org's plan
├─ Create/delete feature flag overrides
├─ Manage global IP blocklist
├─ Retry/replay dead letter webhooks
├─ Force Stripe catalog sync
└─ Reversible, documented actions

TIER 3 — DESTRUCTIVE (confirmation required):
├─ Hard-delete organization (bypasses 30-day grace period)
├─ Force cancel subscription
├─ Start write-mode impersonation
└─ Each requires explicit confirmation + is heavily audited

FUTURE: PLATFORM ADMIN ROLES
├─ When team grows beyond 5, introduce roles:
│  ├─ platform.viewer: Tier 1 only
│  ├─ platform.operator: Tier 1 + Tier 2
│  ├─ platform.admin: All tiers
│  └─ Stored as PlatformAdminRole enum on User model
├─ For now: all platform admins have full access (simple, <5 people)
└─ This is how GitHub Stafftools evolved (started flat, added tiers later)
```

---

## 22. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  PLATFORM ADMIN DASHBOARD — CONSUMES EVERY MODULE                  │
│                                                                      │
│  Auth Module (PlatformAdminGuard):                                  │
│  ├─ isPlatformAdmin boolean on User model                          │
│  ├─ Guard returns 404 (not 403) for non-admins                     │
│  └─ Impersonation JWT: sub + orgId + impersonating: true           │
│                                                                      │
│  Data Isolation (PlatformAdminService):                             │
│  ├─ withBypassRLS() — cross-tenant queries                         │
│  ├─ mcp_platform_admin PostgreSQL role with BYPASSRLS              │
│  └─ Every platform admin query goes through this service           │
│                                                                      │
│  Tenant Provisioning:                                                │
│  ├─ /platform/orgs/* — list, get, suspend, reactivate, plan-change │
│  ├─ /platform/stats — system-wide org/user/tool counts             │
│  └─ Frontend: tenant list, detail, management actions               │
│                                                                      │
│  Billing Modules:                                                    │
│  ├─ /platform/billing/revenue — MRR, plan distribution             │
│  ├─ /platform/subscriptions — enterprise create, force cancel      │
│  └─ Frontend: revenue dashboard, subscription management           │
│                                                                      │
│  Tenant Config & Quotas:                                            │
│  ├─ /platform/config — per-org flag/quota overrides                │
│  └─ Frontend: override CRUD with search                            │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ /platform/audit-logs — cross-tenant query (RLS bypassed)       │
│  ├─ All platform admin actions → audit events                      │
│  └─ Frontend: cross-tenant audit log with filters                  │
│                                                                      │
│  IP Allowlisting & Security:                                        │
│  ├─ /platform/security — global IP blocklist CRUD                  │
│  └─ Frontend: blocklist management, suspicious activity view       │
│                                                                      │
│  Webhook Delivery (Out) + Webhook Processing (In):                  │
│  ├─ /platform/webhooks — stats, auto-disabled, dead letter         │
│  └─ Frontend: delivery health, retry controls                      │
│                                                                      │
│  Product & Price Catalog:                                           │
│  ├─ /platform/catalog — products, prices, coupons, Stripe sync     │
│  └─ Frontend: catalog management UI                                │
│                                                                      │
│  Settings & Profile:                                                │
│  ├─ User detail page shows profile fields                          │
│  └─ User suspend/reactivate uses user.status field                 │
│                                                                      │
│  Observability:                                                      │
│  ├─ System health summary from /health and /ready                  │
│  └─ Overview dashboard links to Grafana for detailed metrics       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 23. NestJS Module Architecture

```
src/platform-admin/
├── platform-admin.module.ts
├── controllers/
│   ├── platform-stats.controller.ts       # GET /platform/overview, /activity, /health
│   ├── platform-user.controller.ts        # GET /platform/users, /:id, POST suspend/reactivate
│   └── impersonation.controller.ts        # POST /platform/impersonate, /stop
├── services/
│   └── impersonation.service.ts           # Impersonation JWT generation, audit
└── guards/
    └── impersonation-readonly.guard.ts    # Blocks writes during impersonation

Frontend:
src/pages/platform/
├── PlatformLayout.tsx                     # Admin layout shell (sidebar + header)
├── overview/
│   └── OverviewPage.tsx                   # System overview dashboard
├── tenants/
│   ├── TenantListPage.tsx                 # Search, list, filter tenants
│   └── TenantDetailPage.tsx               # Tenant detail + actions
├── users/
│   ├── UserListPage.tsx                   # Search users across orgs
│   └── UserDetailPage.tsx                 # User detail + memberships
├── billing/
│   └── BillingOpsPage.tsx                 # Revenue, enterprise subs, issues
├── security/
│   └── SecurityOpsPage.tsx                # Global blocklist, suspicious activity
├── webhooks/
│   └── WebhookOpsPage.tsx                 # Delivery health, dead letter
├── flags/
│   └── FlagOverridesPage.tsx              # Feature flag + quota overrides
├── audit/
│   └── PlatformAuditPage.tsx              # Cross-tenant audit log
└── catalog/
    └── CatalogPage.tsx                    # Products, prices, coupons
```

```typescript
// src/platform-admin/platform-admin.module.ts

import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PlatformStatsController } from './controllers/platform-stats.controller';
import { PlatformUserController } from './controllers/platform-user.controller';
import { ImpersonationController } from './controllers/impersonation.controller';
import { ImpersonationService } from './services/impersonation.service';

@Module({
  imports: [
    JwtModule, // For impersonation token generation
  ],
  controllers: [
    PlatformStatsController,
    PlatformUserController,
    ImpersonationController,
  ],
  providers: [
    ImpersonationService,
  ],
})
export class PlatformAdminModule {}
```

---

## 24. Audit Trail — Every Platform Admin Action is Logged

```
PLATFORM ADMIN AUDIT EVENTS:

platform.impersonation_started
├─ adminUserId, targetOrgId, targetOrgName, readOnly
├─ Severity: HIGH (always audited, never sampled)
└─ Visible in: platform audit log, tenant audit log (for target org)

platform.impersonation_ended
├─ adminUserId, targetOrgId, durationMinutes
└─ Paired with start event for session tracking

platform.org_suspended
├─ adminUserId, orgId, orgName, reason
└─ Triggers: email to org owner + admins

platform.org_reactivated
├─ adminUserId, orgId, orgName
└─ Triggers: email to org owner

platform.org_hard_deleted
├─ adminUserId, orgId, orgName
├─ IRREVERSIBLE — highest audit level
└─ Requires confirmation phrase

platform.plan_changed
├─ adminUserId, orgId, orgName, oldPlan, newPlan
└─ Triggers: subscription update in Stripe

platform.user_suspended / platform.user_reactivated
├─ adminUserId, targetUserId, targetEmail
└─ Affects all of target user's org memberships

platform.override_created / platform.override_deleted
├─ adminUserId, orgId, key, value, reason
└─ Feature flag or quota override

platform.global_ip_blocked / platform.global_ip_unblocked
├─ adminUserId, ipAddress, reason, duration
└─ Affects ALL tenants

AUDIT POLICY:
├─ Platform admin events are ALWAYS logged (never sampled)
├─ Platform admin events are NEVER deletable (immutable)
├─ Platform admin events have infinite retention (no TTL)
├─ Platform admin events are visible in BOTH:
│  ├─ Platform audit log (cross-tenant view)
│  └─ Tenant audit log (for affected org) — so org admins can see
└─ This is a compliance/legal requirement for any SaaS
```

---

## 25. Security Considerations

```
SECURITY CHECKLIST:

□ Access Control:
│  ├─ PlatformAdminGuard on ALL /platform/* routes (BE)
│  ├─ 404 (not 403) for non-admins (don't reveal admin dashboard exists)
│  ├─ isPlatformAdmin set in DB only (no UI to grant, no API endpoint)
│  ├─ Frontend: /platform/* routes guarded by isPlatformAdmin check
│  │   React.lazy() + guard → code never loaded for regular users
│  └─ Static assets (JS chunks for admin pages) not linkable by filename

□ Impersonation:
│  ├─ Short-lived JWT (1 hour expiry)
│  ├─ Read-only by default (writes blocked by ImpersonationReadonlyGuard)
│  ├─ Write access requires explicit re-confirmation
│  ├─ Every impersonation session fully audited
│  ├─ Impersonation token has distinct type (can't be reused as regular token)
│  ├─ Cannot impersonate another platform admin (prevent lateral escalation)
│  └─ Cannot impersonate a DELETED org (404)

□ RLS Bypass:
│  ├─ PlatformAdminService.withBypassRLS() is the ONLY way to bypass RLS
│  ├─ The bypass is scoped to the transaction (auto-reverts)
│  ├─ Regular API endpoints NEVER call withBypassRLS()
│  └─ Only controllers guarded by PlatformAdminGuard use it

□ Data Exposure:
│  ├─ Platform admin can see: org settings, member list, usage stats
│  ├─ Platform admin CANNOT see: user passwords (hashed), signing secrets (encrypted)
│  ├─ User search by email: requires min 3 characters (prevent enumeration)
│  ├─ Response data is NOT cached in browser (Cache-Control: no-store)
│  └─ All API responses exclude PII where possible

□ Audit:
│  ├─ Every platform admin action is audit-logged (no exceptions)
│  ├─ Audit events are immutable (no delete, no update)
│  ├─ Audit events have infinite retention
│  └─ Weekly audit review: platform admin actions reviewed by team lead

□ Frontend:
│  ├─ Admin pages code-split (separate webpack chunk)
│  ├─ Not included in main bundle (lazy loaded only when admin navigates)
│  ├─ Admin API client only imported in admin pages
│  └─ No admin-specific code in the customer-facing bundle
```

---

## 26. Caching Strategy

```
PLATFORM ADMIN CACHING:

OVERVIEW STATS:
├─ Cached in Redis: platform:overview_stats
├─ TTL: 60 seconds (stale data acceptable for dashboard counters)
├─ Why cache: involves COUNT queries across large tables
├─ Invalidated: not explicitly (TTL-based expiry is fine)
└─ Reduces DB load from admin refreshing dashboard repeatedly

TENANT LIST:
├─ NOT cached (search results change per query)
├─ Pagination: DB cursor-based (not offset)
├─ Frontend: @tanstack/react-query with staleTime: 30s
└─ DB query is fast (<50ms for most searches)

USER SEARCH:
├─ NOT cached (email search is real-time)
├─ Rate limited: max 10 searches per minute per admin
├─ Min 3 characters required (prevent full-table scan)
└─ Frontend: debounced search (300ms delay)

IMPERSONATION TOKEN:
├─ NOT cached (generated fresh each time)
├─ Stateless JWT (no server-side session)
├─ Expires in 1 hour (self-expiring)
└─ Revocation: not supported (token is short-lived)

SYSTEM HEALTH:
├─ NOT cached (health checks must be real-time)
├─ Calls /health and /ready internally
└─ Sub-50ms response time
```

---

## 27. Testing Strategy

```
UNIT TESTS (~25 tests):

PlatformAdminGuard:
├─ isPlatformAdmin=true → allowed
├─ isPlatformAdmin=false → NotFoundException (404)
├─ No user → NotFoundException
├─ Non-authenticated request → NotFoundException

ImpersonationService:
├─ startImpersonation: valid admin + valid org → JWT returned
├─ startImpersonation: non-admin → ForbiddenException
├─ startImpersonation: invalid org → NotFoundException
├─ startImpersonation: impersonate another platform admin → ForbiddenException
├─ startImpersonation: audit event emitted
├─ startImpersonation: readOnly=true by default
├─ stopImpersonation: audit event emitted

PlatformStatsController:
├─ getOverview: returns all stat fields
├─ getOverview: plan distribution sums correctly
├─ getOverview: MRR calculation correct
├─ getRecentActivity: returns formatted events
├─ getRecentActivity: max 50 events

PlatformUserController:
├─ searchUsers: email filter works (case-insensitive)
├─ searchUsers: min 3 chars required
├─ searchUsers: pagination works
├─ getUser: returns memberships, sessions, OAuth accounts
├─ suspendUser: sets status=SUSPENDED, emits event
├─ reactivateUser: sets status=ACTIVE, emits event

ImpersonationReadonlyGuard:
├─ Read-only mode + GET → allowed
├─ Read-only mode + POST → ForbiddenException
├─ Write mode + POST → allowed
├─ Non-impersonation → allowed (pass-through)

INTEGRATION TESTS (~10 tests):
├─ Full impersonation flow: start → verify token → use token → stop
├─ Impersonation token: decoded contains correct claims
├─ Read-only impersonation: writes blocked
├─ Tenant CRUD via platform API (list, get, suspend, reactivate)
├─ User search returns cross-org results (RLS bypassed)
├─ Overview stats endpoint returns valid structure
├─ Platform admin guard: regular user gets 404
├─ Audit trail: every action logged with admin context
├─ Plan change endpoint: org plan updated, event emitted
├─ Feature flag override: created, listed, deleted

E2E TESTS (~5 tests):
├─ PlatformAdminModule bootstraps successfully
├─ /platform/* routes return 404 for non-admin
├─ /platform/overview returns dashboard data
├─ Impersonation: admin can query tenant data with impersonation token
├─ Full admin workflow: search tenant → view detail → impersonate → exit
```

---

## 28. Observability & Metrics

```
PROMETHEUS COUNTERS:
├─ platform_admin_actions_total{action}       — all admin actions
├─ platform_impersonation_total{mode}         — read_only / write
├─ platform_org_suspensions_total             — org suspensions
├─ platform_org_reactivations_total           — org reactivations
├─ platform_org_hard_deletes_total            — hard deletes (critical)
├─ platform_plan_changes_total{from,to}       — plan changes
├─ platform_user_suspensions_total            — user suspensions
├─ platform_override_changes_total{action}    — created / deleted

HISTOGRAMS:
├─ platform_api_duration_seconds{endpoint}    — admin API response time
├─ platform_overview_query_seconds            — overview aggregation time

ALERTS:
├─ platform_org_hard_deletes_total > 0 in 1h → CRITICAL (always investigate)
├─ platform_impersonation_total rate > 20/hr → WARN (unusual activity)
├─ platform_org_suspensions_total > 10/hr → WARN
└─ platform_api_duration_seconds p99 > 5s → WARN (admin queries slow)
```

---

## 29. Execution Order

### Phase P1 — Core Backend (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | PlatformAdminGuard implementation | 1h | User.isPlatformAdmin field |
| P1.2 | ImpersonationService (JWT generation, audit) | 2.5h | P1.1 |
| P1.3 | ImpersonationReadonlyGuard (block writes in impersonation) | 1h | P1.2 |
| P1.4 | ImpersonationController (start/stop endpoints) | 1h | P1.2 |
| P1.5 | PlatformStatsController (overview, activity, health) | 2.5h | P1.1 |
| P1.6 | PlatformUserController (search, detail, suspend/reactivate) | 2h | P1.1 |
| P1.7 | PlatformAdminModule definition | 0.5h | All |
| P1.8 | Unit tests: guard, impersonation, stats, users | 3h | P1.1-P1.6 |

### Phase P2 — Frontend Shell & Overview (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | platformApi client (all platform endpoints) | 2h | P1.5-P1.6 |
| P2.2 | PlatformLayout (sidebar, header, impersonation banner) | 2h | — |
| P2.3 | useImpersonation hook (token management, context switch) | 1.5h | P2.1 |
| P2.4 | OverviewPage (stats tiles, charts, health, activity) | 3h | P2.1 |
| P2.5 | React Router wiring (/platform/* routes, lazy loading, guard) | 1h | P2.2 |

### Phase P3 — Tenant & User Management Pages (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | TenantListPage (search, filters, table, actions) | 3h | P2.1 |
| P3.2 | TenantDetailPage (info, members, usage, actions, tabs) | 3.5h | P2.1 |
| P3.3 | UserListPage (email search, table) | 2h | P2.1 |
| P3.4 | UserDetailPage (profile, memberships, sessions, OAuth) | 2.5h | P2.1 |

### Phase P4 — Operations Pages (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | BillingOpsPage (revenue, enterprise subs, issues) | 2.5h | P2.1 |
| P4.2 | SecurityOpsPage (blocklist, suspicious activity) | 2.5h | P2.1 |
| P4.3 | WebhookOpsPage (delivery health, dead letter, auto-disabled) | 2h | P2.1 |
| P4.4 | FlagOverridesPage (override CRUD, flag catalog) | 2.5h | P2.1 |
| P4.5 | PlatformAuditPage (cross-tenant audit with filters) | 2h | P2.1 |
| P4.6 | CatalogPage (products, prices, coupons, sync) | 2h | P2.1 |

### Phase P5 — Testing & Polish (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Integration tests: impersonation flow, RBAC, audit trail | 3h | All |
| P5.2 | E2E tests: full admin workflow | 2h | All |
| P5.3 | Seed script: create platform admin user | 0.5h | — |

### Total Estimated Effort: ~56 hours (~7 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/jwt` | `^11.x` | Impersonation token generation | ✅ (Auth Module) |
| `@nestjs/event-emitter` | `^2.x` | Audit event emission | ✅ |
| `@nestjs/swagger` | `^8.x` | API documentation | ✅ |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `@ant-design/charts` | `^2.x` | Charts (Pie, Area, Line) for overview | ❌ NEW |
| `react-router-dom` | `^6.x` | Routing | ✅ |
| `dayjs` | `^1.x` | Date formatting | ✅ |

New npm dependencies: **1** — `@ant-design/charts` (charting library for the overview dashboard — built on G2/AntV, same design system as Ant Design).

---

> **This is the internal operations center.** Every SaaS needs one — you can't operate a multi-tenant platform from curl commands. This dashboard gives the platform team the ability to search tenants, inspect users, manage subscriptions, override feature flags, monitor security, and debug customer issues via impersonation — all from one unified UI.

> **34 API endpoints already exist.** This module adds ~8 new endpoints (stats aggregation, user search, impersonation) and builds the entire frontend (~12 pages) that consumes all of them. The backend work is mostly glue; the frontend is the bulk of the effort.

> **Impersonation is the killer feature.** Instead of asking the customer "what do you see?" → the admin clicks "Impersonate" → sees exactly what the customer sees → identifies the issue in seconds. Read-only by default, heavily audited, short-lived tokens, cannot impersonate other admins.

> **1 new npm dependency** (`@ant-design/charts`). Everything else is already installed.
