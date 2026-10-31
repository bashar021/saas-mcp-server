# Module 1 — Multi-Tenancy Layer (Users & Organizations)

## Execution amendment — 2026-10-26

- **Plan ID / stage:** MT / B; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own the tenant domain overview; detailed schema migration and query enforcement belong to TENANT.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Consume AUTH identity enums and models. Historical OrgPlan/MemberRole/OrgStatus declarations below are alternate sketches, not additional tables or enums.
- **Acceptance gate:** One user can join two organizations; selecting another organization requires active membership; all foreign resource IDs are rejected.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: MCP Server SaaS transformation — tenant isolation, RBAC, billing tiers

---

## Table of Contents

1. [Tenancy Model](#1-tenancy-model)
2. [Core Entity Model](#2-core-entity-model)
3. [Prisma Schema](#3-prisma-schema)
4. [Data Isolation — Two Layers](#4-data-isolation--two-layers)
5. [Authentication](#5-authentication)
6. [RBAC — Role-Based Access Control](#6-rbac--role-based-access-control)
7. [Plan-Based Limits & Billing Tiers](#7-plan-based-limits--billing-tiers)
8. [NestJS Module Architecture](#8-nestjs-module-architecture)
9. [API Routes](#9-api-routes)
10. [Migration Strategy — Zero Downtime](#10-migration-strategy--zero-downtime)
11. [Security Checklist](#11-security-checklist)
12. [Execution Order](#12-execution-order)

---

## 1. Tenancy Model

**Pattern**: Shared Database + Row-Level Security (RLS)

| Option | Pros | Cons | Decision |
|--------|------|------|----------|
| DB per tenant | Full isolation | Ops nightmare at scale, connection pooling | ❌ |
| Schema per tenant | Good isolation | Migration hell, Prisma doesn't support | ❌ |
| **Shared DB + RLS** | Single pool, simple migrations, RLS as guard | Needs discipline in queries | ✅ **Selected** |

Every tenant-scoped table gets an `organizationId` column. Prisma middleware injects the tenant filter on every query automatically. PostgreSQL RLS policies act as a defense-in-depth layer underneath.

```
┌──────────────────────────────────────────────────┐
│                   PostgreSQL                      │
│  ┌────────────────────────────────────────────┐   │
│  │           Shared Database                  │   │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐ │   │
│  │  │  Org A   │  │  Org B   │  │  Org C   │ │   │
│  │  │  rows    │  │  rows    │  │  rows    │ │   │
│  │  └──────────┘  └──────────┘  └──────────┘ │   │
│  │           RLS Policy Layer                 │   │
│  └────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────┘
```

---

## 2. Core Entity Model

### New Entities

```
Organization          User                  Membership
┌──────────────┐     ┌──────────────┐     ┌──────────────────┐
│ id           │     │ id           │     │ id               │
│ name         │     │ email        │     │ userId           │
│ slug (unique)│     │ passwordHash │     │ organizationId   │
│ plan         │     │ name         │     │ role (RBAC)      │
│ status       │     │ avatarUrl    │     │ invitedBy        │
│ settings     │     │ status       │     │ acceptedAt       │
│ createdAt    │     │ lastLoginAt  │     │ createdAt        │
│ updatedAt    │     │ createdAt    │     └──────────────────┘
└──────────────┘     └──────────────┘

Invitation               ApiKey                    Session
┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐
│ id               │     │ id               │     │ id               │
│ email            │     │ keyHash          │     │ userId           │
│ organizationId   │     │ prefix (last 4)  │     │ organizationId   │
│ role             │     │ name             │     │ token            │
│ invitedBy        │     │ organizationId   │     │ expiresAt        │
│ token (hashed)   │     │ permissions[]    │     │ ipAddress        │
│ expiresAt        │     │ rateLimit        │     │ userAgent        │
│ acceptedAt       │     │ lastUsedAt       │     │ createdAt        │
│ createdAt        │     │ expiresAt        │     └──────────────────┘
└──────────────────┘     │ createdAt        │
                         └──────────────────┘
```

### Relationships

- **User ↔ Organization**: Many-to-many via `Membership`
- **User** can belong to **multiple** organizations
- **Organization** has **many** users, tools, agents, api keys
- **Session** scoped to a single `(user, organization)` pair

---

## 3. Prisma Schema

```prisma
// ──────────────── Organizations ────────────────

enum OrgPlan {
  FREE
  STARTER
  PRO
  ENTERPRISE
}

enum OrgStatus {
  ACTIVE
  SUSPENDED
  DELETED
}

model Organization {
  id        String    @id @default(uuid()) @db.Uuid
  name      String
  slug      String    @unique
  plan      OrgPlan   @default(FREE)
  status    OrgStatus @default(ACTIVE)
  settings  Json      @default("{}")
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  memberships  Membership[]
  invitations  Invitation[]
  apiKeys      ApiKey[]
  sessions     Session[]
  tools        Tool[]
  agents       Agent[]
  auditLogs    AuditLog[]

  @@index([slug])
  @@map("organizations")
}

// ──────────────── Users ────────────────

enum UserStatus {
  ACTIVE
  SUSPENDED
  DELETED
}

model User {
  id           String     @id @default(uuid()) @db.Uuid
  email        String     @unique
  passwordHash String
  name         String?
  avatarUrl    String?
  status       UserStatus @default(ACTIVE)
  lastLoginAt  DateTime?
  createdAt    DateTime   @default(now())
  updatedAt    DateTime   @updatedAt

  memberships  Membership[]
  sessions     Session[]

  @@index([email])
  @@map("users")
}

// ──────────────── Memberships (pivot) ────────────────

enum MemberRole {
  OWNER
  ADMIN
  MEMBER
  VIEWER
}

model Membership {
  id             String     @id @default(uuid()) @db.Uuid
  userId         String     @db.Uuid
  organizationId String     @db.Uuid
  role           MemberRole @default(MEMBER)
  invitedBy      String?    @db.Uuid
  acceptedAt     DateTime?
  createdAt      DateTime   @default(now())

  user         User         @relation(fields: [userId], references: [id])
  organization Organization @relation(fields: [organizationId], references: [id])

  @@unique([userId, organizationId])
  @@index([organizationId])
  @@map("memberships")
}

// ──────────────── Invitations ────────────────

model Invitation {
  id             String   @id @default(uuid()) @db.Uuid
  email          String
  organizationId String   @db.Uuid
  role           MemberRole @default(MEMBER)
  invitedBy      String   @db.Uuid
  tokenHash      String   @unique
  expiresAt      DateTime
  acceptedAt     DateTime?
  createdAt      DateTime @default(now())

  organization Organization @relation(fields: [organizationId], references: [id])

  @@index([email, organizationId])
  @@map("invitations")
}

// ──────────────── API Keys ────────────────

model ApiKey {
  id             String   @id @default(uuid()) @db.Uuid
  keyHash        String   @unique
  prefix         String   // last 4 chars for display
  name           String
  organizationId String   @db.Uuid
  permissions    String[] // e.g. ["tools:read", "tools:execute"]
  rateLimit      Int      @default(1000) // requests per minute
  lastUsedAt     DateTime?
  expiresAt      DateTime?
  createdAt      DateTime @default(now())

  organization Organization @relation(fields: [organizationId], references: [id])

  @@index([keyHash])
  @@map("api_keys")
}

// ──────────────── Sessions ────────────────

model Session {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String   @db.Uuid
  organizationId String   @db.Uuid
  token          String   @unique
  expiresAt      DateTime
  ipAddress      String?
  userAgent      String?
  createdAt      DateTime @default(now())

  user         User         @relation(fields: [userId], references: [id])
  organization Organization @relation(fields: [organizationId], references: [id])

  @@index([token])
  @@index([userId, organizationId])
  @@map("sessions")
}

// ──────────────── Existing tables get organizationId ────────────────

// Tool (existing — add organizationId)
// Agent (existing — add organizationId)
// AuditLog (existing — add organizationId)
// BackendService (existing — add organizationId)
// ToolVersion, AccessPolicy, etc. — scoped via parent Tool
```

---

## 4. Data Isolation — Two Layers

### Layer 1: Prisma Middleware (Application Level)

```typescript
// tenancy/prisma-tenant.middleware.ts

import { AsyncLocalStorage } from 'async_hooks';

export interface TenantContext {
  organizationId: string;
  userId: string;
  role: MemberRole;
}

export const tenantStore = new AsyncLocalStorage<TenantContext>();

// Prisma extension — auto-injects organizationId
export const tenantExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        const ctx = tenantStore.getStore();
        if (!ctx) return query(args); // system-level call (migrations, seeds)

        const TENANT_MODELS = [
          'Tool', 'Agent', 'AuditLog', 'BackendService',
          'ApiKey', 'Invitation', 'Session',
        ];

        if (!TENANT_MODELS.includes(model)) return query(args);

        // READ operations — inject where clause
        if (['findMany', 'findFirst', 'findUnique', 'count', 'aggregate'].includes(operation)) {
          args.where = { ...args.where, organizationId: ctx.organizationId };
        }

        // WRITE operations — inject organizationId
        if (['create', 'createMany'].includes(operation)) {
          if (Array.isArray(args.data)) {
            args.data = args.data.map(d => ({ ...d, organizationId: ctx.organizationId }));
          } else {
            args.data = { ...args.data, organizationId: ctx.organizationId };
          }
        }

        // UPDATE/DELETE — scope to tenant
        if (['update', 'updateMany', 'delete', 'deleteMany'].includes(operation)) {
          args.where = { ...args.where, organizationId: ctx.organizationId };
        }

        return query(args);
      },
    },
  });
});
```

### Layer 2: PostgreSQL RLS (Database Level — Defense in Depth)

```sql
-- Enable RLS on all tenant-scoped tables
ALTER TABLE tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE backend_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;

-- Create policies (example for tools table)
CREATE POLICY tenant_isolation_tools ON tools
  USING (organization_id = current_setting('app.current_org_id')::uuid);

CREATE POLICY tenant_isolation_agents ON agents
  USING (organization_id = current_setting('app.current_org_id')::uuid);

-- Set tenant context on each request (called from NestJS middleware)
-- SET LOCAL app.current_org_id = '<org-uuid>';
```

### Request Flow

```
Request → AuthGuard (JWT/API Key)
       → TenantMiddleware (extract org, set AsyncLocalStorage + pg SET LOCAL)
       → Controller
       → Service (Prisma queries auto-scoped by extension)
       → PostgreSQL (RLS double-checks every row)
```

---

## 5. Authentication

### Strategy Matrix

| Method | Used By | Token Format | Lifetime |
|--------|---------|-------------|----------|
| **JWT (Access)** | Dashboard users | `{ sub, orgId, role, type: 'access' }` | 15 min |
| **JWT (Refresh)** | Dashboard users | `{ sub, type: 'refresh' }` | 7 days |
| **API Key** | External integrations | `mcp_live_xxxx...` / `mcp_test_xxxx...` | Until revoked |
| **SSO/OIDC** | Enterprise orgs | Delegated to IdP | Per IdP policy |

### JWT Payload

```typescript
interface JwtPayload {
  sub: string;        // userId
  orgId: string;      // current organizationId
  role: MemberRole;   // OWNER | ADMIN | MEMBER | VIEWER
  type: 'access' | 'refresh';
  iat: number;
  exp: number;
}
```

### API Key Format

```
mcp_live_<base62(32 bytes)>    // production key
mcp_test_<base62(32 bytes)>    // test/sandbox key
```

- Stored as **SHA-256 hash** — plain key shown only once at creation
- Prefix (`mcp_live_`) + last 4 chars stored for display: `mcp_live_...a4Bz`
- Scoped to organization + permission set

### Auth Flow

```
┌─────────────┐     ┌────────────────┐     ┌──────────────┐
│   Client     │────▶│  Auth Guard    │────▶│  Tenant MW   │
│ (JWT / Key)  │     │ (validate)     │     │ (set scope)  │
└─────────────┘     └────────────────┘     └──────────────┘
                           │                       │
                     ┌─────▼─────┐           ┌─────▼──────┐
                     │ JWT: verify│           │ AsyncLocal │
                     │ signature  │           │ Storage    │
                     │ + refresh  │           │ + pg SET   │
                     ├───────────┤           └────────────┘
                     │ API Key:   │
                     │ hash lookup│
                     │ + rate limit│
                     └───────────┘
```

---

## 6. RBAC — Role-Based Access Control

### Role Hierarchy

```
OWNER  ▸  Full control, billing, delete org, transfer ownership
ADMIN  ▸  Manage members, tools, agents, API keys, settings
MEMBER ▸  Create/edit own tools and agents, execute all, view all
VIEWER ▸  Read-only access, execute tools (if permitted)
```

### Permission Matrix

| Resource | OWNER | ADMIN | MEMBER | VIEWER |
|----------|:-----:|:-----:|:------:|:------:|
| Organization settings | ✅ | ✅ | ❌ | ❌ |
| Billing & plan | ✅ | ❌ | ❌ | ❌ |
| Delete organization | ✅ | ❌ | ❌ | ❌ |
| Invite members | ✅ | ✅ | ❌ | ❌ |
| Remove members | ✅ | ✅ | ❌ | ❌ |
| Change member roles | ✅ | ✅* | ❌ | ❌ |
| Manage API keys | ✅ | ✅ | ❌ | ❌ |
| Create tools | ✅ | ✅ | ✅ | ❌ |
| Edit any tool | ✅ | ✅ | own | ❌ |
| Delete tools | ✅ | ✅ | own | ❌ |
| Publish tools | ✅ | ✅ | ❌ | ❌ |
| Execute tools | ✅ | ✅ | ✅ | ✅** |
| View audit logs | ✅ | ✅ | own | ❌ |
| Manage pipeline config | ✅ | ✅ | ❌ | ❌ |
| Manage privacy rules | ✅ | ✅ | ❌ | ❌ |

\* Admin cannot change OWNER role  
\** Viewer can execute only tools with `VIEWER` access policy

### NestJS Guard Implementation

```typescript
// auth/decorators/roles.decorator.ts
export const Roles = (...roles: MemberRole[]) => SetMetadata('roles', roles);

// auth/guards/roles.guard.ts
@Injectable()
export class RolesGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.get<MemberRole[]>('roles', context.getHandler());
    if (!requiredRoles) return true;

    const { role } = context.switchToHttp().getRequest().tenantContext;
    const hierarchy = { OWNER: 4, ADMIN: 3, MEMBER: 2, VIEWER: 1 };
    const minRequired = Math.min(...requiredRoles.map(r => hierarchy[r]));

    return hierarchy[role] >= minRequired;
  }
}

// Usage in controller:
@Patch(':id')
@Roles(MemberRole.ADMIN)
update(@Param('id') id: string, @Body() dto: UpdateToolDto) { ... }
```

---

## 7. Plan-Based Limits & Billing Tiers

### Tier Comparison

| Limit | FREE | STARTER | PRO | ENTERPRISE |
|-------|-----:|--------:|----:|------------|
| Members | 3 | 10 | 50 | Unlimited |
| Tools | 5 | 25 | 100 | Unlimited |
| Agents | 2 | 10 | 50 | Unlimited |
| API Keys | 1 | 5 | 20 | Unlimited |
| Tool executions/month | 1,000 | 10,000 | 100,000 | Custom |
| API rate limit (req/min) | 60 | 300 | 1,000 | Custom |
| Audit log retention | 7 days | 30 days | 90 days | 1 year |
| SSO/OIDC | ❌ | ❌ | ✅ | ✅ |
| Custom domain | ❌ | ❌ | ✅ | ✅ |
| Priority support | ❌ | ❌ | ✅ | ✅ |
| Response pipeline | Basic | Full | Full | Full + Custom |
| Privacy rules | 5 | 25 | Unlimited | Unlimited |

### Limit Enforcement

```typescript
// tenancy/guards/plan-limit.guard.ts

@Injectable()
export class PlanLimitGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const limits = this.reflector.get<PlanLimitCheck>('planLimit', context.getHandler());
    if (!limits) return true;

    const org = await this.orgService.findById(ctx.organizationId);
    const planLimits = PLAN_LIMITS[org.plan];

    const currentCount = await this.countResource(limits.resource, org.id);
    if (currentCount >= planLimits[limits.resource]) {
      throw new ForbiddenException(
        `Plan limit reached: ${org.plan} allows ${planLimits[limits.resource]} ${limits.resource}`
      );
    }

    return true;
  }
}

// Usage:
@Post()
@PlanLimit({ resource: 'tools' })
createTool(@Body() dto: CreateToolDto) { ... }
```

---

## 8. NestJS Module Architecture

```
src/
├── auth/
│   ├── auth.module.ts              (global, provides guards)
│   ├── strategies/
│   │   ├── jwt.strategy.ts         (passport JWT)
│   │   ├── api-key.strategy.ts     (API key hash lookup)
│   │   └── oidc.strategy.ts        (SSO — Enterprise)
│   ├── guards/
│   │   ├── auth.guard.ts           (JWT + API key composite)
│   │   ├── roles.guard.ts          (RBAC enforcement)
│   │   └── plan-limit.guard.ts     (tier limit checks)
│   ├── decorators/
│   │   ├── roles.decorator.ts
│   │   ├── plan-limit.decorator.ts
│   │   ├── current-user.decorator.ts
│   │   └── public.decorator.ts
│   └── dto/
│       ├── login.dto.ts
│       ├── register.dto.ts
│       └── refresh-token.dto.ts
│
├── tenancy/
│   ├── tenancy.module.ts           (global, provides middleware)
│   ├── tenant.middleware.ts        (AsyncLocalStorage + pg SET LOCAL)
│   ├── tenant.interceptor.ts      (response envelope with orgId)
│   ├── prisma-tenant.extension.ts (auto-scoping Prisma queries)
│   └── tenant.context.ts          (AsyncLocalStorage store type)
│
├── organizations/
│   ├── organizations.module.ts
│   ├── organizations.controller.ts
│   ├── organizations.service.ts
│   └── dto/
│       ├── create-organization.dto.ts
│       ├── update-organization.dto.ts
│       └── update-plan.dto.ts
│
├── users/
│   ├── users.module.ts
│   ├── users.controller.ts
│   ├── users.service.ts
│   └── dto/
│       ├── create-user.dto.ts
│       └── update-user.dto.ts
│
├── memberships/
│   ├── memberships.module.ts
│   ├── memberships.controller.ts
│   ├── memberships.service.ts
│   └── dto/
│       ├── invite-member.dto.ts
│       ├── update-role.dto.ts
│       └── accept-invitation.dto.ts
│
├── api-keys/
│   ├── api-keys.module.ts
│   ├── api-keys.controller.ts
│   ├── api-keys.service.ts
│   └── dto/
│       ├── create-api-key.dto.ts
│       └── update-api-key.dto.ts
│
├── tools/        (existing — add organizationId scoping)
├── agents/       (existing — add organizationId scoping)
├── privacy/      (existing — add organizationId scoping)
└── audit/        (existing — add organizationId scoping)
```

---

## 9. API Routes

### Auth

```
POST   /auth/register              Create account + personal org
POST   /auth/login                 Get JWT tokens
POST   /auth/refresh               Refresh access token
POST   /auth/logout                Revoke session
POST   /auth/forgot-password       Send reset email
POST   /auth/reset-password        Reset with token
```

### Organizations

```
POST   /organizations              Create organization
GET    /organizations              List user's organizations
GET    /organizations/:id          Get organization details
PATCH  /organizations/:id          Update organization
DELETE /organizations/:id          Delete organization (OWNER only)
POST   /organizations/:id/switch   Switch active organization context
GET    /organizations/:id/usage    Get current usage & limits
```

### Members & Invitations

```
GET    /organizations/:id/members          List members
POST   /organizations/:id/members/invite   Send invitation
PATCH  /organizations/:id/members/:uid     Update member role
DELETE /organizations/:id/members/:uid     Remove member
POST   /invitations/:token/accept          Accept invitation
```

### API Keys

```
GET    /organizations/:id/api-keys         List keys (masked)
POST   /organizations/:id/api-keys         Create key (returns full key once)
PATCH  /organizations/:id/api-keys/:kid    Update key name/permissions
DELETE /organizations/:id/api-keys/:kid    Revoke key
```

### Existing Routes (now tenant-scoped)

```
All /admin/tools/*       → scoped to current org
All /admin/agents/*      → scoped to current org
All /admin/privacy/*     → scoped to current org
All /mcp/*               → scoped via API key org
```

---

## 10. Migration Strategy — Zero Downtime

### Phase 1: Schema Addition (Non-Breaking)

```sql
-- Add nullable organizationId to existing tables
ALTER TABLE tools ADD COLUMN organization_id UUID;
ALTER TABLE agents ADD COLUMN organization_id UUID;
ALTER TABLE backend_services ADD COLUMN organization_id UUID;
ALTER TABLE audit_logs ADD COLUMN organization_id UUID;

-- Create new tables
CREATE TABLE organizations (...);
CREATE TABLE users (...);
CREATE TABLE memberships (...);
CREATE TABLE invitations (...);
CREATE TABLE api_keys (...);
CREATE TABLE sessions (...);

-- Add indexes
CREATE INDEX idx_tools_org ON tools(organization_id);
CREATE INDEX idx_agents_org ON agents(organization_id);
```

### Phase 2: Backfill

```typescript
// migration-scripts/backfill-tenancy.ts

// 1. Create default organization
const defaultOrg = await prisma.organization.create({
  data: {
    name: 'Default Organization',
    slug: 'default',
    plan: 'PRO',
    status: 'ACTIVE',
  },
});

// 2. Backfill all existing rows
await prisma.$executeRaw`
  UPDATE tools SET organization_id = ${defaultOrg.id}
  WHERE organization_id IS NULL
`;
await prisma.$executeRaw`
  UPDATE agents SET organization_id = ${defaultOrg.id}
  WHERE organization_id IS NULL
`;
// ... repeat for all tenant-scoped tables

// 3. Create admin user for existing system
const adminUser = await prisma.user.create({
  data: {
    email: 'admin@system.local',
    passwordHash: await bcrypt.hash(process.env.ADMIN_PASSWORD, 12),
    name: 'System Admin',
    status: 'ACTIVE',
  },
});

// 4. Create OWNER membership
await prisma.membership.create({
  data: {
    userId: adminUser.id,
    organizationId: defaultOrg.id,
    role: 'OWNER',
    acceptedAt: new Date(),
  },
});
```

### Phase 3: Enforce Constraints

```sql
-- Make organizationId NOT NULL after backfill
ALTER TABLE tools ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE agents ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE backend_services ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE audit_logs ALTER COLUMN organization_id SET NOT NULL;

-- Add foreign keys
ALTER TABLE tools
  ADD CONSTRAINT fk_tools_org
  FOREIGN KEY (organization_id) REFERENCES organizations(id);
-- ... repeat for all tables
```

### Phase 4: Enable RLS & Deploy

```sql
-- Enable RLS policies
ALTER TABLE tools ENABLE ROW LEVEL SECURITY;
-- ... (all policies from Section 4)

-- Force RLS for application role
ALTER TABLE tools FORCE ROW LEVEL SECURITY;
```

### Rollback Plan

Each phase has an independent rollback:
- **Phase 1**: Drop new columns and tables
- **Phase 2**: No rollback needed (backfill is idempotent)
- **Phase 3**: Make columns nullable again
- **Phase 4**: Disable RLS policies

---

## 11. Security Checklist

### Authentication
- [ ] Passwords hashed with bcrypt (cost factor 12)
- [ ] JWT access tokens expire in 15 minutes
- [ ] Refresh tokens stored server-side, revocable
- [ ] API keys stored as SHA-256 hashes only
- [ ] Rate limiting on login endpoint (5 attempts / 15 min)
- [ ] Account lockout after 10 failed attempts

### Authorization
- [ ] RBAC guard on every controller endpoint
- [ ] Plan limit guard on resource creation
- [ ] Ownership checks for MEMBER role edits
- [ ] OWNER cannot remove self (must transfer ownership first)
- [ ] At least one OWNER per organization enforced

### Data Isolation
- [ ] Prisma middleware injects `organizationId` on every query
- [ ] PostgreSQL RLS enabled on all tenant-scoped tables
- [ ] `AsyncLocalStorage` context set before any DB operation
- [ ] No raw SQL queries without `organization_id` filter
- [ ] Cross-tenant access returns 404 (not 403) to prevent enumeration

### API Security
- [ ] API key prefix indicates environment (`mcp_live_` / `mcp_test_`)
- [ ] Scoped permissions per API key
- [ ] Rate limiting per API key
- [ ] CORS restricted per organization domain
- [ ] Request signing for Enterprise tier (HMAC-SHA256)

### Audit
- [ ] All state-changing operations logged with actor, org, resource
- [ ] Login/logout events tracked with IP + user agent
- [ ] API key usage logged (key ID, not key value)
- [ ] Audit logs are immutable (append-only table, no UPDATE/DELETE)
- [ ] Retention policy enforced per plan tier

---

## 12. Execution Order

### P0 — Foundation (Week 1-2)
1. Prisma schema: `Organization`, `User`, `Membership` models
2. Migration: add `organizationId` columns (nullable)
3. `TenancyModule` with `AsyncLocalStorage` + Prisma extension
4. `AuthModule` rewrite: JWT strategy + password auth

### P1 — Core RBAC (Week 2-3)
5. `RolesGuard` + `@Roles()` decorator
6. `OrganizationsController` (CRUD)
7. `UsersController` (register, profile, password)
8. `MembershipsController` (invite, accept, remove, role change)

### P2 — Backfill & Enforce (Week 3)
9. Backfill migration script (existing data → default org)
10. Make `organizationId` NOT NULL
11. Add foreign key constraints
12. Update all existing controllers to use tenant context

### P3 — API Keys (Week 3-4)
13. `ApiKeysModule` (CRUD, hash-based lookup)
14. API key auth strategy in `AuthGuard`
15. Rate limiting per key

### P4 — PostgreSQL RLS (Week 4)
16. RLS policies on all tenant tables
17. pg `SET LOCAL` in tenant middleware
18. Integration tests verifying cross-tenant isolation

### P5 — Plan Limits (Week 4-5)
19. `PlanLimitGuard` + `@PlanLimit()` decorator
20. Usage tracking service
21. Limit enforcement on all creation endpoints

### P6 — Frontend Auth & Org Switcher (Week 5-6)
22. Login / Register pages
23. Organization switcher in sidebar
24. Member management UI
25. API key management UI
26. Role-based UI feature gating

### P7 — SSO/OIDC (Week 6-7)
27. OIDC strategy (Google, Azure AD, Okta)
28. SSO configuration per organization
29. JIT provisioning on first SSO login

### P8 — Hardening & Audit (Week 7-8)
30. Penetration testing: cross-tenant access attempts
31. Audit log viewer in frontend
32. Usage dashboard per organization
33. Load testing with multi-tenant traffic patterns

---

## Architecture Diagram

```
                              ┌─────────────────────┐
                              │    Load Balancer     │
                              └──────────┬──────────┘
                                         │
                    ┌────────────────────┬┴───────────────────┐
                    │                    │                     │
            ┌───────▼──────┐    ┌───────▼──────┐     ┌───────▼──────┐
            │  MCP Server  │    │  MCP Server  │     │  MCP Server  │
            │  (NestJS)    │    │  (NestJS)    │     │  (NestJS)    │
            │  Instance 1  │    │  Instance 2  │     │  Instance N  │
            └───────┬──────┘    └───────┬──────┘     └───────┬──────┘
                    │                    │                     │
                    │    AsyncLocalStorage (per-request)       │
                    │    Prisma Tenant Extension               │
                    │                    │                     │
            ┌───────▼────────────────────▼─────────────────────▼───┐
            │                    PostgreSQL                         │
            │  ┌─────────────────────────────────────────────────┐  │
            │  │              Row-Level Security                 │  │
            │  │  SET LOCAL app.current_org_id = '<uuid>'        │  │
            │  │                                                 │  │
            │  │  ┌─────────┐  ┌─────────┐  ┌─────────┐        │  │
            │  │  │  Org A  │  │  Org B  │  │  Org C  │  ...   │  │
            │  │  └─────────┘  └─────────┘  └─────────┘        │  │
            │  └─────────────────────────────────────────────────┘  │
            └──────────────────────────────────────────────────────┘

            ┌──────────────────────────────────────────────────────┐
            │                   Agentic AI Server                  │
            │  (Python/FastAPI — tenant context via header/token)  │
            │  Pipeline config scoped per org                      │
            └──────────────────────────────────────────────────────┘
```

---

> **Next Steps**: Review this plan, finalize scope decisions, then proceed with P0 implementation.

### Backend implementation note — organization authorization/audit (2026-10-31)

Organization manager and owner gates delegate role decisions to the shared RBAC permission table (`membership:invite` and `organization:delete`). Manager/owner denials are persisted as `AUTHORIZATION` audit events in a separate tenant-scoped transaction so they survive rollback of the rejected operation. Invitation creation, membership role changes, and member removal write audit records in the same transaction as their mutation; role records include old/new roles. Access-key CRUD and other modules still need shared audit integration and authorization-denial coverage before the cross-module Stage 1/Stage 3 audit chunks can be marked complete.
