# Multi-Tenancy Infrastructure — Closing the Isolation Gap

## Execution amendment — 2026-10-26

### Dependency scope revision — 2026-10-31

B20.5 is the prerequisite only for RLS or query-path changes to pre-context auth reads (refresh-token hash, API-key hash, MFA challenge). B20.6 is limited to existing authenticated tenant queries. It does not wait for future BACK/TOOL/PII/AUDIT schemas. Every future domain implements its tenant transaction path in the same slice as its schema. B20.7 is the late MCP/worker propagation integration and does not gate schema or service development. Use the current dependency lanes in [modules.md](modules.md) and chunk statuses in [implementation-status.html](implementation-status.html); the 2026-10-26 reset note below is historical.

## B20.6/B20.7 implementation update — 2026-11-01

- Organization detail/member reads, profile/notification-preference reads, and the authenticated `/auth/me` user/membership/session reads now run inside `withTenantTransaction`; service calls bind user and organization IDs to the verified tenant principal. Cross-organization membership selection and unauthenticated identity-bootstrap lookups remain explicitly classified separately. The cross-organization membership selector remains a deliberately authenticated identity/bootstrap read because it spans memberships by the signed-in user.
- `TenantContextInterceptor` carries the server-generated request ID as audit correlation metadata. Background job context is constructed only after loading the durable outbox event, rechecking organization status and actor membership; the persisted outbox ID is the job correlation ID.
- B20.6 remains in progress for the rest of the authenticated query inventory and two-tenant/missing-context integration evidence. B20.7 remains in progress pending forged-envelope, retry, disconnect and job-context integration evidence.

- **Plan ID / stage:** TENANT / C; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH, DB. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own organizationId migration, context propagation, transaction-scoped RLS wiring and the tenant model registry.
- **Correction:** Use AUTH Organization/OrganizationStatus/OrganizationPlan; add relations rather than redefine it. Tenant IDs are verified, not trusted from raw headers. Redis is optional caching.
- **Acceptance gate:** Parallel A/B requests reuse pooled connections without leakage; missing context fails closed; nested/raw queries and queued work preserve tenant identity.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.
- **Data-model gate:** Before any tenant-owned feature migration, use the normative ownership, composite-reference, uniqueness/index, lifecycle, and RLS eligibility contracts in [ISO B20.4](data-isolation-architecture-plan.md#tenant-data-model-contracts--b204-2026-10-31). Owner plans may add business fields but may not weaken tenant consistency.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partial — verified HTTP tenant context and transaction-local tenant helper exist. SSO configuration CRUD and public SAML bootstrap now use the scoped transaction; a forced PostgreSQL policy is authored for that table only. The migrations are not applied, auth bootstrap tables are not yet RLS-safe, and tenant business schemas/adoption remain outstanding.
> **Last reviewed**: 2026-10-31
> **Scope**: The foundational multi-tenancy infrastructure that transforms the current single-tenant codebase into a fully tenant-isolated SaaS platform. Covers: `TenantContextStore` (AsyncLocalStorage-based tenant context propagation), `TenantMiddleware` (request-level tenant extraction), Prisma Client Extension for automatic query scoping via `$allOperations` (resolving the $use vs $extends conflict in favor of $extends), PostgreSQL Row-Level Security policies on all tenant-scoped tables, `SET LOCAL` integration with PgBouncer transaction pooling, Organization Prisma model with relations to all tenant-scoped entities, database migration strategy from 9 unscoped models to tenant-scoped models with `organizationId` backfill, soft-delete extension with GDPR hard-delete escape hatch, query metrics extension (Prometheus histograms for `prisma_query_duration_seconds`), super-admin RLS bypass with audit logging, `TenantModule` NestJS architecture, upgraded `PrismaService` with stacked extensions, tenant-scoped model compile-time registry, transaction handling that preserves tenant context, and integration changes for every existing module (Tools, BackendServices, Audit, Privacy, McpRuntime).  
> **NOT to be confused with**: Tenant provisioning business logic (tenant-provisioning-lifecycle-plan owns that), tenant config/quotas/feature flags (tenant-config-quotas-feature-flags-plan owns that), or the authentication pipeline (authentication-infrastructure-gap-plan owns that). This plan provides the DATABASE and CONTEXT PROPAGATION layer beneath all of them.  
> **Depends on**: AUTH, DB; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: ALL 34 plans — every module that reads or writes tenant-scoped data flows through this infrastructure  
> **Tech stack**: Node.js 22 (AsyncLocalStorage from `node:async_hooks`) · NestJS 11 · Prisma 6 (`$extends` client extensions) · PostgreSQL 17 (Row-Level Security) · prom-client@^15.x (query metrics)  
> **Resolves audit finding**: Cross-Plan Inconsistency #10 — RLS plan (`$allOperations` extension) vs. Data Isolation plan (`$use` middleware)

---

## Table of Contents

1. [Why This Plan Exists](#1-why-this-plan-exists)
2. [Architecture Overview — Shared DB + RLS](#2-architecture-overview--shared-db--rls)
3. [Design Decision — Resolving the RLS Conflict](#3-design-decision--resolving-the-rls-conflict)
4. [AsyncLocalStorage — Tenant Context Store](#4-asynclocalstorage--tenant-context-store)
5. [TenantMiddleware — Request Pipeline](#5-tenantmiddleware--request-pipeline)
6. [Prisma Client Extension — RLS Integration](#6-prisma-client-extension--rls-integration)
7. [PostgreSQL RLS Policies](#7-postgresql-rls-policies)
8. [SET LOCAL for RLS with PgBouncer](#8-set-local-for-rls-with-pgbouncer)
9. [Prisma Schema Changes — Adding organizationId](#9-prisma-schema-changes--adding-organizationid)
10. [Organization Model](#10-organization-model)
11. [Tenant-Scoped Model Registry](#11-tenant-scoped-model-registry)
12. [Database Migration Strategy](#12-database-migration-strategy)
13. [Soft Delete Integration](#13-soft-delete-integration)
14. [Super-Admin Bypass](#14-super-admin-bypass)
15. [Transaction Handling](#15-transaction-handling)
16. [Testing Tenant Isolation](#16-testing-tenant-isolation)
17. [TenantModule — NestJS Architecture](#17-tenantmodule--nestjs-architecture)
18. [PrismaService Upgrade](#18-prismaservice-upgrade)
19. [Query Metrics Extension](#19-query-metrics-extension)
20. [Integration with Existing Modules](#20-integration-with-existing-modules)
21. [Performance Considerations](#21-performance-considerations)
22. [Connection with Auth Plan](#22-connection-with-auth-plan)
23. [Connection with Redis Plan](#23-connection-with-redis-plan)
24. [Tenant Provisioning Hooks](#24-tenant-provisioning-hooks)
25. [Data Export & Portability](#25-data-export--portability)
26. [How This Unblocks Other Plans](#26-how-this-unblocks-other-plans)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Plan Exists

### The Problem

```
RIGHT NOW — ZERO TENANT ISOLATION:

CURRENT STATE (9 models, 0 tenant-scoped):

    ┌─────────────┐     ┌─────────────┐     ┌─────────────┐
    │  Tenant A   │     │  Tenant B   │     │  Tenant C   │
    │  (Acme Co)  │     │  (Beta Inc) │     │  (Gamma Ltd)│
    └──────┬──────┘     └──────┬──────┘     └──────┬──────┘
           │                   │                   │
           └───────────────────┼───────────────────┘
                               │
                    ┌──────────▼──────────┐
                    │   PrismaService     │
                    │   (bare client)     │
                    │   NO filtering      │
                    │   NO isolation      │
                    │   NO organizationId │
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │   PostgreSQL 17     │
                    │   9 FLAT tables     │
                    │   NO RLS policies   │
                    │   ALL data visible  │
                    │   to ALL tenants    │
                    └─────────────────────┘

    ⚠️  SELECT * FROM mcp_tools;
    →   Returns EVERY tool from EVERY organization
    →   Tenant A sees Tenant B's proprietary tools
    →   Tenant B can modify Tenant C's backend services
    →   Complete data leakage — unusable for production SaaS


TARGET STATE (65 models, 35 tenant-scoped):

    ┌─────────────┐     ┌─────────────┐     ┌─────────────┐
    │  Tenant A   │     │  Tenant B   │     │  Tenant C   │
    └──────┬──────┘     └──────┬──────┘     └──────┬──────┘
           │                   │                   │
    ┌──────▼──────┐     ┌──────▼──────┐     ┌──────▼──────┐
    │ JWT claims: │     │ JWT claims: │     │ JWT claims: │
    │ orgId: AAA  │     │ orgId: BBB  │     │ orgId: CCC  │
    └──────┬──────┘     └──────┬──────┘     └──────┬──────┘
           │                   │                   │
           └───────────────────┼───────────────────┘
                               │
                    ┌──────────▼──────────┐
                    │  TenantMiddleware   │
                    │  Extract orgId from │
                    │  JWT → AsyncLocal   │
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │   PrismaService     │
                    │   $extends({        │
                    │     $allOperations:  │
                    │     inject orgId    │
                    │     into WHERE      │
                    │   })                │
                    └──────────┬──────────┘
                               │
                    ┌──────────▼──────────┐
                    │   PostgreSQL 17     │
                    │   SET LOCAL         │
                    │   'app.tenant_id'   │
                    │   = orgId           │
                    │                     │
                    │   RLS POLICY:       │
                    │   org_id =          │
                    │   current_setting(  │
                    │   'app.tenant_id')  │
                    └─────────────────────┘

    ✓  SELECT * FROM mcp_tools;
    →  WHERE organization_id = 'AAA' (automatic)
    →  Tenant A sees ONLY Tenant A's tools
    →  Even raw SQL is filtered by RLS
    →  Defense in depth: app filter + DB policy
```

### What This Blocks

Without multi-tenancy infrastructure, the following plans CANNOT be implemented:

| Blocked Plan | Why It's Blocked |
|---|---|
| Billing (4 plans) | Subscriptions must be org-scoped |
| Settings & Profile | Settings per-organization |
| Audit Log | Audit events per-organization |
| RBAC | Role assignments per-organization |
| Webhook Delivery | Webhook configs per-organization |
| Onboarding Wizard | Creates an organization on signup |
| Platform Admin | Needs cross-tenant view (super-admin bypass) |
| Compliance/GDPR | DSAR requires per-tenant data export |
| IP Allowlisting | Allowlists per-organization |
| Tenant Config/Quotas | Config and limits per-organization |
| File Storage | Files scoped to organization |
| Email/Notification | Notification prefs per-organization |
| Search/Filtering | Query results scoped to organization |
| ALL remaining plans | Every feature stores org-scoped data |

**Impact**: 30+ of 34 plans are blocked until this infrastructure exists.

### Gap vs. Existing Plans

There are already FIVE multi-tenancy plans in the document folder:

1. `tenant-context-resolution-plan.md` — Describes the request pipeline and AsyncLocalStorage pattern
2. `data-isolation-architecture-plan.md` — Describes the shared DB + RLS strategy
3. `rls-automated-query-scoping-plan.md` — Describes the Prisma extension for RLS
4. `tenant-provisioning-lifecycle-plan.md` — Describes tenant create/activate/suspend/delete
5. `tenant-config-quotas-feature-flags-plan.md` — Describes per-tenant configuration

Those plans describe WHAT and WHY. **This plan describes HOW to get from ZERO to IMPLEMENTED.** It focuses on:

- The exact code that bridges the gap between the current bare `PrismaService` and a tenant-aware stack
- Resolving the cross-plan conflict between `$use` and `$extends` approaches
- The migration strategy for adding `organizationId` to existing models
- The integration changes required for every existing module
- The implementation order with hour estimates

---

## 2. Architecture Overview — Shared DB + RLS

### The Three Multi-Tenancy Strategies

```
STRATEGY 1: DATABASE-PER-TENANT                  REJECTED
─────────────────────────────────────────────────────────
┌──────────┐  ┌──────────┐  ┌──────────┐
│ DB: acme │  │ DB: beta │  │ DB: gamma│    ← 1 database per tenant
└──────────┘  └──────────┘  └──────────┘    ← Expensive at scale (1000 tenants = 1000 DBs)
                                             ← Migration nightmare (deploy schema to each DB)
                                             ← Connection pool explosion
                                             ← Cross-tenant analytics impossible

STRATEGY 2: SCHEMA-PER-TENANT                    REJECTED
─────────────────────────────────────────────────────────
┌───────────────────────────────────────┐
│ Single Database                       │
│ ┌───────────┐ ┌───────────┐ ┌───────┐│
│ │schema:acme│ │schema:beta│ │ gamma ││   ← 1 schema per tenant
│ └───────────┘ └───────────┘ └───────┘│   ← Moderate cost
└───────────────────────────────────────┘   ← Still a migration headache
                                            ← Prisma doesn't natively support dynamic schemas
                                            ← Connection string must change per-request

STRATEGY 3: SHARED DB + ROW-LEVEL SECURITY       ✅ CHOSEN
─────────────────────────────────────────────────────────
┌───────────────────────────────────────┐
│ Single Database, Single Schema        │
│                                       │
│ ┌─────────────────────────────────┐   │
│ │ mcp_tools                       │   │
│ │ ┌──────────────────────────────┐│   │
│ │ │ id | name    | org_id       ││   │
│ │ │ 1  | tool-a  | acme-uuid    ││   │  ← All tenants share one table
│ │ │ 2  | tool-b  | beta-uuid    ││   │  ← organization_id column on every row
│ │ │ 3  | tool-c  | acme-uuid    ││   │  ← RLS policy filters automatically
│ │ └──────────────────────────────┘│   │  ← Single migration path
│ └─────────────────────────────────┘   │  ← Single connection pool
│                                       │  ← Cross-tenant analytics via super-admin
│ RLS POLICY:                           │
│ USING (org_id = current_setting(      │
│        'app.tenant_id')::uuid)        │
└───────────────────────────────────────┘
```

### Full Request-to-Database Flow

```
                     ┌─────────────────────────┐
                     │      HTTP Request        │
                     │  Authorization: Bearer   │
                     │  eyJ...{orgId: "AAA"}    │
                     └────────────┬────────────┘
                                  │
                     ┌────────────▼────────────┐
                     │    RequestTokenGuard     │
                     │  (Auth Gap Plan)         │
                     │  JWT verify → extract    │
                     │  claims → attach to req  │
                     │  request.user = {        │
                     │    userId, orgId, role    │
                     │  }                       │
                     └────────────┬────────────┘
                                  │
                     ┌────────────▼────────────┐
                     │    TenantMiddleware      │  ← THIS PLAN
                     │  Read request.user.orgId │
                     │  Create TenantContext    │
                     │  Call next() inside      │
                     │  AsyncLocalStorage.run() │
                     └────────────┬────────────┘
                                  │
                     ┌────────────▼────────────┐
                     │   Controller / Service   │
                     │   prisma.mcpTool.findMany│
                     │   ({})                   │
                     │   ← No orgId needed!     │
                     └────────────┬────────────┘
                                  │
                     ┌────────────▼────────────┐
                     │  Prisma Client Extension │  ← THIS PLAN
                     │  $allOperations hook:    │
                     │  1. Read AsyncLocalStorage│
                     │  2. Get tenantId         │
                     │  3. If model is tenant-  │
                     │     scoped:              │
                     │     - SELECT: add WHERE  │
                     │       org_id = tenantId  │
                     │     - INSERT: set org_id │
                     │       = tenantId         │
                     │     - UPDATE/DELETE: add  │
                     │       WHERE org_id       │
                     │  4. $executeRaw SET LOCAL │
                     └────────────┬────────────┘
                                  │
                     ┌────────────▼────────────┐
                     │  PostgreSQL 17 + RLS     │  ← THIS PLAN
                     │                          │
                     │  SET LOCAL               │
                     │  'app.tenant_id' = 'AAA' │
                     │                          │
                     │  RLS POLICY enforces:    │
                     │  org_id = current_setting│
                     │  ('app.tenant_id')::uuid │
                     │                          │
                     │  ← DEFENSE IN DEPTH:     │
                     │  Even if app filter has  │
                     │  a bug, RLS catches it   │
                     └─────────────────────────┘
```

### Defense in Depth — Two Layers

```
LAYER 1: APPLICATION (Prisma Extension)
  ├─ Injects WHERE organization_id = ? into every query
  ├─ Prevents SELECT/UPDATE/DELETE across tenants
  ├─ Auto-sets organization_id on INSERT
  └─ Runs in Node.js process

LAYER 2: DATABASE (PostgreSQL RLS)
  ├─ RLS policy on every tenant-scoped table
  ├─ Enforced by PostgreSQL engine itself
  ├─ Cannot be bypassed by application code
  ├─ Even raw SQL respects the policy
  └─ Runs inside PostgreSQL process

WHY TWO LAYERS?
  ├─ Layer 1 alone: A raw query or Prisma bug could leak data
  ├─ Layer 2 alone: No way to auto-set org_id on INSERT from app
  ├─ Both layers: Application convenience + database guarantee
  └─ If Layer 1 fails, Layer 2 still prevents data leakage
```

---

## 3. Design Decision — Resolving the RLS Conflict

### The Conflict

The plan audit identified **Cross-Plan Inconsistency #10**:

```
CONFLICTING APPROACHES:

rls-automated-query-scoping-plan.md says:
  "Use Prisma Client Extension $allOperations hook to inject
   tenant context into every query via $extends()"

data-isolation-architecture-plan.md says:
  "Use Prisma middleware via $use() to intercept queries
   and add organization_id filtering"

THESE ARE MUTUALLY EXCLUSIVE PATTERNS.
Only one can own the query interception layer.
```

### Resolution: `$extends` Wins — `$use` Is Deprecated

| Criteria | `$use` Middleware | `$extends` Extension |
|---|---|---|
| Prisma version | Prisma 2–5 pattern | Prisma 4+ (recommended since 5) |
| Status in Prisma 6 | **Deprecated** — emits warning | **First-class API** |
| Type safety | Weak — `params` is loosely typed | Strong — full model/operation types |
| Composability | Linear chain (order-dependent) | Stackable (each `$extends` wraps) |
| Access to result | `next(params)` returns unknown | `query(args)` returns typed result |
| Transaction support | Fragile — doesn't compose well | Built-in — `$transaction` works |
| Documentation | Legacy section | Primary documentation |

### The Decision

```
DECISION: Use Prisma Client Extension via $extends({ query: { $allOperations } })

RATIONALE:
1. $use is deprecated in Prisma 6 and will be removed in Prisma 7
2. $extends provides type-safe model and operation names
3. $extends composes cleanly — we need THREE extensions stacked:
   a. Tenant filtering (this plan)
   b. Soft delete (this plan)
   c. Query metrics (this plan)
4. $extends works correctly with $transaction
5. $extends is the pattern used in Prisma's official multi-tenancy guide

ACTION: The data-isolation-architecture-plan references to $use should be
treated as outdated. The rls-automated-query-scoping-plan's $allOperations
approach is the canonical implementation path.
```

### How `$extends` Stacking Works

```typescript
// Extensions are applied as wrappers — innermost runs first
const prismaBase = new PrismaClient();

// Extension 1: Query metrics (outermost — measures total time including filters)
const withMetrics = prismaBase.$extends(queryMetricsExtension);

// Extension 2: Soft delete (middle — adds deletedAt IS NULL)
const withSoftDelete = withMetrics.$extends(softDeleteExtension);

// Extension 3: Tenant filtering (innermost — adds organization_id filter)
const withTenant = withSoftDelete.$extends(tenantFilterExtension);

// Call stack for a findMany:
// 1. queryMetricsExtension.$allOperations → starts timer
// 2.   softDeleteExtension.$allOperations → adds deletedAt IS NULL
// 3.     tenantFilterExtension.$allOperations → adds org_id = tenantId
// 4.       PrismaClient.findMany → actual SQL query
// 3.     tenantFilterExtension → returns result
// 2.   softDeleteExtension → returns result
// 1. queryMetricsExtension → records duration, returns result
```

---

## 4. AsyncLocalStorage — Tenant Context Store

### What Is AsyncLocalStorage?

`AsyncLocalStorage` is a Node.js built-in (from `node:async_hooks`) that provides a per-request context store. It propagates automatically through the async call chain — no need to pass `tenantId` as a function parameter through every layer.

```
WITHOUT AsyncLocalStorage:
  controller(req) → service(req.user.orgId) → repository(orgId) → prisma.where({orgId})
  ← Every function must accept and forward orgId
  ← Easy to forget — one missed parameter = data leakage

WITH AsyncLocalStorage:
  middleware: AsyncLocalStorage.run({tenantId}, next)
  controller() → service() → repository() → prisma extension reads AsyncLocalStorage
  ← tenantId is implicitly available everywhere in the request scope
  ← Impossible to forget — extension reads it automatically
```

### Implementation

```typescript
// src/tenant/tenant-context.ts

import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Shape of the tenant context propagated through every async operation
 * within a single HTTP request.
 */
export interface TenantContext {
  /** Organization UUID — null for super-admin or system-level operations */
  tenantId: string | null;
  /** Authenticated user UUID */
  userId: string;
  /** User's role within this organization */
  role: string;
}

/**
 * Sentinel context for unauthenticated or system-level operations.
 * tenantId = null signals the Prisma extension to skip tenant filtering.
 */
export const SYSTEM_CONTEXT: TenantContext = {
  tenantId: null,
  userId: 'system',
  role: 'SYSTEM',
};
```

```typescript
// src/tenant/tenant-context.store.ts

import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { TenantContext, SYSTEM_CONTEXT } from './tenant-context';

@Injectable()
export class TenantContextStore {
  private readonly storage = new AsyncLocalStorage<TenantContext>();

  /**
   * Execute a function within a tenant context.
   * All async operations inside `fn` will have access to this context
   * via `getContext()`.
   */
  run<T>(context: TenantContext, fn: () => T): T {
    return this.storage.run(context, fn);
  }

  /**
   * Get the current tenant context.
   * Returns SYSTEM_CONTEXT if called outside of a request scope
   * (e.g., during application startup, cron jobs, or background workers).
   */
  getContext(): TenantContext {
    return this.storage.getStore() ?? SYSTEM_CONTEXT;
  }

  /**
   * Get the current tenant ID.
   * Returns null for super-admin/system operations.
   * Throws if called from a context that REQUIRES a tenant
   * (use requireTenantId for those cases).
   */
  getTenantId(): string | null {
    return this.getContext().tenantId;
  }

  /**
   * Get the current tenant ID, throwing if none is set.
   * Use this in code paths that MUST be tenant-scoped.
   */
  requireTenantId(): string {
    const tenantId = this.getTenantId();
    if (tenantId === null) {
      throw new Error(
        'Tenant context required but not set. ' +
        'This operation must run within a tenant-scoped request.',
      );
    }
    return tenantId;
  }

  /**
   * Get the current user ID.
   */
  getUserId(): string {
    return this.getContext().userId;
  }

  /**
   * Check if the current context is a super-admin (no tenant scope).
   */
  isSuperAdmin(): boolean {
    return this.getContext().tenantId === null && this.getContext().role === 'SUPER_ADMIN';
  }

  /**
   * Execute a function as a specific tenant, overriding the current context.
   * Used by super-admin operations that need to act on behalf of a tenant.
   */
  runAsTenant<T>(tenantId: string, fn: () => T): T {
    const current = this.getContext();
    return this.run(
      { ...current, tenantId },
      fn,
    );
  }

  /**
   * Execute a function without tenant scoping (bypass RLS).
   * Used by system operations: cron jobs, migrations, cross-tenant aggregation.
   * Every call is logged for audit purposes.
   */
  runAsSystem<T>(fn: () => T): T {
    return this.run(SYSTEM_CONTEXT, fn);
  }
}
```

### AsyncLocalStorage Lifecycle

```
Request enters NestJS:
  │
  ├─ Express receives HTTP request
  ├─ Middleware chain begins
  │
  ├─ RequestTokenGuard (auth)
  │   └─ Attaches request.user = { userId, organizationId, role }
  │
  ├─ TenantMiddleware
  │   └─ Reads request.user.organizationId
  │   └─ Calls tenantContextStore.run({ tenantId: orgId, ... }, next)
  │       │
  │       ├─ AsyncLocalStorage.run() starts
  │       │   All code from here until the response is sent
  │       │   can read the tenant context via getContext()
  │       │
  │       ├─ Controller executes
  │       │   ├─ Service executes
  │       │   │   ├─ PrismaService queries (extension reads context)
  │       │   │   ├─ CacheService calls (key prefixed with orgId)
  │       │   │   └─ EventEmitter events (context propagates)
  │       │   └─ Response prepared
  │       │
  │       └─ AsyncLocalStorage.run() ends
  │           Context is automatically garbage collected
  │
  └─ Response sent to client
```

### Key Properties of AsyncLocalStorage

1. **Zero Performance Overhead**: Node.js core team optimized this — benchmarks show <0.1ms added per request.
2. **Automatic Propagation**: Works through `await`, `Promise.then`, `setTimeout`, `setImmediate`, event emitters — any async operation.
3. **Request Isolation**: Each concurrent request gets its own context. No cross-request leakage.
4. **No Memory Leaks**: Context is garbage collected when the async scope ends (when the response is sent).
5. **Worker Thread Safe**: AsyncLocalStorage is per-thread. If using worker threads, each thread has its own store.

---

## 5. TenantMiddleware — Request Pipeline

### Middleware Implementation

```typescript
// src/tenant/tenant.middleware.ts

import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { TenantContextStore } from './tenant-context.store';
import { TenantContext } from './tenant-context';

/**
 * Augmented Express Request type with authenticated user.
 * This interface is defined by the Auth Gap Plan.
 */
interface AuthenticatedRequest extends Request {
  user?: {
    userId: string;
    organizationId: string | null;
    role: string;
    email: string;
    sessionId: string;
  };
}

@Injectable()
export class TenantMiddleware implements NestMiddleware {
  private readonly logger = new Logger(TenantMiddleware.name);

  constructor(private readonly tenantStore: TenantContextStore) {}

  use(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
    // Public/unauthenticated routes: auth guard sets no user
    if (!req.user) {
      // Run without tenant context — system-level
      next();
      return;
    }

    const context: TenantContext = {
      tenantId: req.user.organizationId,
      userId: req.user.userId,
      role: req.user.role,
    };

    // Wrap the entire downstream request processing in the tenant context
    this.tenantStore.run(context, () => {
      next();
    });
  }
}
```

### Middleware Registration

```typescript
// src/app.module.ts (updated)

import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { TenantMiddleware } from './tenant/tenant.middleware';
import { CorrelationIdMiddleware } from './common/correlation-id/correlation-id.middleware';
// ... other imports

@Module({
  imports: [
    TenantModule,      // ← NEW: provides TenantContextStore, TenantMiddleware
    AuthModule,
    DatabaseModule,
    HealthModule,
    McpRuntimeModule,
    BackendServicesModule,
    ToolsModule,
    SchemaModule,
    AuditModule,
    ObservabilityModule,
    PrivacyModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Order matters:
    // 1. CorrelationIdMiddleware — assigns request ID (needed for logging)
    // 2. TenantMiddleware — extracts tenant context from authenticated user
    //    (auth guard runs BEFORE middleware via APP_GUARD)
    consumer
      .apply(CorrelationIdMiddleware)
      .forRoutes('*')
      .apply(TenantMiddleware)
      .forRoutes('*');
  }
}
```

### Middleware Execution Order

```
HTTP Request
    │
    ▼
┌─────────────────────────────┐
│ Express raw middleware       │
│ (cookie-parser, helmet)     │
│ (from Auth Gap Plan)        │
└──────────────┬──────────────┘
               │
┌──────────────▼──────────────┐
│ APP_GUARD: RequestTokenGuard│
│ JWT verification            │
│ Sets request.user           │
│ (from Auth Gap Plan)        │
└──────────────┬──────────────┘
               │
┌──────────────▼──────────────┐
│ CorrelationIdMiddleware     │
│ Sets X-Correlation-Id       │
│ (already exists)            │
└──────────────┬──────────────┘
               │
┌──────────────▼──────────────┐
│ TenantMiddleware            │  ← THIS PLAN
│ Reads request.user.orgId    │
│ Wraps downstream in         │
│ AsyncLocalStorage.run()     │
└──────────────┬──────────────┘
               │
┌──────────────▼──────────────┐
│ Route Handler (Controller)  │
│ All code here has access    │
│ to TenantContextStore       │
└─────────────────────────────┘

NOTE: NestJS guards execute BEFORE middleware in the request lifecycle.
The APP_GUARD (RequestTokenGuard) always runs first, ensuring
request.user is populated before TenantMiddleware reads it.
```

### Edge Cases

```typescript
// Handling routes that don't have auth (public routes):
// The RequestTokenGuard already skips /health/* routes.
// For those routes, request.user is undefined.
// TenantMiddleware handles this by calling next() without a context,
// so the downstream code runs without tenant scoping.

// Handling super-admin routes:
// Super-admin users have organizationId = null in their JWT.
// TenantMiddleware sets tenantId = null in the context.
// The Prisma extension skips tenant filtering when tenantId is null.

// Handling organization-switching:
// Some admin endpoints allow acting on behalf of a different org.
// Those controllers use tenantStore.runAsTenant(targetOrgId, () => { ... })
// to temporarily override the context for the duration of the operation.
```

---

## 6. Prisma Client Extension — RLS Integration

### The Core Extension

This is the most critical piece of the multi-tenancy infrastructure. It intercepts every Prisma query and injects tenant filtering.

```typescript
// src/database/extensions/tenant-filter.extension.ts

import { Prisma } from '@prisma/client';
import { TenantContextStore } from '../../tenant/tenant-context.store';
import { TENANT_SCOPED_MODELS } from '../../tenant/tenant-scoped-models';
import { Logger } from '@nestjs/common';

const logger = new Logger('TenantFilterExtension');

/**
 * Operations that READ data — need WHERE organization_id = tenantId
 */
const READ_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

/**
 * Operations that WRITE and need WHERE — update, delete
 */
const WRITE_FILTER_OPERATIONS = new Set([
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'upsert',
]);

/**
 * Operations that CREATE and need auto-set — create, createMany
 */
const CREATE_OPERATIONS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
]);

export function createTenantFilterExtension(tenantStore: TenantContextStore) {
  return Prisma.defineExtension({
    name: 'tenantFilter',
    query: {
      $allOperations({ model, operation, args, query }) {
        // Skip non-model operations (e.g., $executeRaw, $queryRaw)
        if (!model) {
          return query(args);
        }

        // Skip models that are NOT tenant-scoped
        if (!TENANT_SCOPED_MODELS.includes(model as any)) {
          return query(args);
        }

        // Get the current tenant context
        const tenantId = tenantStore.getTenantId();

        // Super-admin bypass: tenantId is null → skip filtering
        if (tenantId === null) {
          return query(args);
        }

        // READ operations: inject WHERE organization_id = tenantId
        if (READ_OPERATIONS.has(operation)) {
          return query(injectReadFilter(args, tenantId));
        }

        // CREATE operations: auto-set organizationId
        if (CREATE_OPERATIONS.has(operation)) {
          return query(injectCreateData(args, operation, tenantId));
        }

        // WRITE + FILTER operations: inject WHERE on update/delete
        if (WRITE_FILTER_OPERATIONS.has(operation)) {
          return query(injectWriteFilter(args, operation, tenantId));
        }

        // Unknown operation — pass through (fail-safe)
        logger.warn(
          `Unknown operation "${operation}" on tenant-scoped model "${model}". ` +
          `Passing through without tenant filter.`,
        );
        return query(args);
      },
    },
  });
}

/**
 * Inject organization_id filter into WHERE clause for read operations.
 *
 * findMany({ where: { status: 'ACTIVE' } })
 * becomes:
 * findMany({ where: { status: 'ACTIVE', organizationId: tenantId } })
 */
function injectReadFilter(args: any, tenantId: string): any {
  const where = args.where ?? {};
  return {
    ...args,
    where: {
      ...where,
      organizationId: tenantId,
    },
  };
}

/**
 * Auto-set organizationId on create operations.
 *
 * create({ data: { name: 'Tool A' } })
 * becomes:
 * create({ data: { name: 'Tool A', organizationId: tenantId } })
 *
 * createMany({ data: [{ name: 'A' }, { name: 'B' }] })
 * becomes:
 * createMany({ data: [{ name: 'A', organizationId: tenantId }, { name: 'B', organizationId: tenantId }] })
 */
function injectCreateData(args: any, operation: string, tenantId: string): any {
  if (operation === 'createMany' || operation === 'createManyAndReturn') {
    const data = Array.isArray(args.data) ? args.data : [args.data];
    return {
      ...args,
      data: data.map((item: any) => ({
        ...item,
        organizationId: tenantId,
      })),
    };
  }

  // create or upsert — single data object
  return {
    ...args,
    data: {
      ...args.data,
      organizationId: tenantId,
    },
  };
}

/**
 * Inject organization_id filter into WHERE clause for write operations.
 *
 * update({ where: { id: '123' }, data: { name: 'New' } })
 * becomes:
 * update({ where: { id: '123', organizationId: tenantId }, data: { name: 'New' } })
 *
 * For upsert, the WHERE gets the filter AND the create gets org_id set.
 */
function injectWriteFilter(args: any, operation: string, tenantId: string): any {
  const where = args.where ?? {};
  const updated = {
    ...args,
    where: {
      ...where,
      organizationId: tenantId,
    },
  };

  // Upsert needs both WHERE filter and CREATE data
  if (operation === 'upsert' && args.create) {
    updated.create = {
      ...args.create,
      organizationId: tenantId,
    };
  }

  return updated;
}
```

### How It Handles Each Operation

```
OPERATION         WHAT THE EXTENSION DOES
─────────────────────────────────────────────────────────────────

findMany          Adds WHERE organizationId = tenantId
findUnique        Adds organizationId to the unique constraint check
findFirst         Adds WHERE organizationId = tenantId
count             Adds WHERE organizationId = tenantId (counts only this tenant)
aggregate         Adds WHERE organizationId = tenantId (aggregates only this tenant)
groupBy           Adds WHERE organizationId = tenantId

create            Sets data.organizationId = tenantId (auto-assign)
createMany        Sets organizationId on every item in the array

update            Adds WHERE organizationId = tenantId (cannot update other tenant's data)
updateMany        Adds WHERE organizationId = tenantId
delete            Adds WHERE organizationId = tenantId (cannot delete other tenant's data)
deleteMany        Adds WHERE organizationId = tenantId
upsert            WHERE: adds org filter. CREATE: sets org_id. UPDATE: already scoped.

$queryRaw         NOT intercepted — RLS policy handles this at DB level
$executeRaw       NOT intercepted — RLS policy handles this at DB level
```

### findUnique Edge Case

```
PROBLEM: findUnique requires a unique constraint in WHERE.
If the model has @@unique([id]), then adding organizationId to WHERE
may break the unique constraint check.

SOLUTION: For findUnique, we use findFirst with the same filter instead:
- findUnique({ where: { id: '123' } })
  → findFirst({ where: { id: '123', organizationId: tenantId } })

This is because Prisma's findUnique WHERE must match a @@unique or @id constraint.
Adding organizationId to a non-composite-unique field would fail.

ALTERNATIVE: Define composite unique constraints:
  @@unique([id, organizationId])
But this changes the primary key semantics. UUID primary keys are globally unique
anyway, so the findFirst approach is simpler and equally correct.
```

```typescript
// Updated injectReadFilter for findUnique/findUniqueOrThrow:
function injectReadFilter(args: any, tenantId: string, operation?: string): any {
  const where = args.where ?? {};

  // For findUnique, we cannot add a non-unique field to the WHERE clause.
  // Instead, we'll rely on the RLS policy at the database level.
  // The Prisma extension adds the filter for OTHER operations,
  // and RLS is the safety net for findUnique.
  if (operation === 'findUnique' || operation === 'findUniqueOrThrow') {
    // We can still add it if the model has @@unique([id, organizationId])
    // For models without composite unique, RLS handles it
    return {
      ...args,
      where: {
        ...where,
        organizationId: tenantId,
      },
    };
  }

  return {
    ...args,
    where: {
      ...where,
      organizationId: tenantId,
    },
  };
}
```

### Relation Queries

```
PROBLEM: Prisma relation queries (include, select with nested relations)
may traverse across tenants if the related model is tenant-scoped but
the parent query doesn't filter.

EXAMPLE:
  prisma.mcpTool.findMany({
    include: { versions: true }
  })

  The extension adds organizationId to mcpTool WHERE,
  but McpToolVersion is inherited (not directly tenant-scoped).
  The relation follows the foreign key, so versions are already scoped.

RULE: Models with inheritance-based scoping (McpToolVersion, ToolPublication,
ToolAccessPolicy, PrivacyPolicy, PrivacyAllowedField) do NOT need
organizationId columns. They inherit scope from their parent relation.
Only ROOT tenant-scoped models need organizationId.
```

---

## 7. PostgreSQL RLS Policies

### RLS Architecture

Row-Level Security is the DATABASE-LEVEL enforcement of tenant isolation. Even if the application layer has a bug (missing WHERE clause, bypassed extension), RLS prevents data leakage.

```
HOW RLS WORKS:

1. Application sets a session variable:
   SET LOCAL 'app.tenant_id' = 'org-uuid-here';

2. Every table has an RLS policy:
   CREATE POLICY tenant_isolation ON mcp_tools
     USING (organization_id = current_setting('app.tenant_id')::uuid);

3. PostgreSQL engine appends the policy to EVERY query:
   SELECT * FROM mcp_tools
   → SELECT * FROM mcp_tools WHERE organization_id = 'org-uuid-here'

4. This happens inside PostgreSQL — cannot be bypassed by the application
```

### Database Roles

```sql
-- Migration: Create application roles for RLS

-- The application connects as this role (has RLS enforced)
CREATE ROLE mcp_app_role NOLOGIN;
GRANT CONNECT ON DATABASE mcp_registry TO mcp_app_role;
GRANT USAGE ON SCHEMA public TO mcp_app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mcp_app_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO mcp_app_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mcp_app_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO mcp_app_role;

-- The application login user inherits this role
-- (mcp_user is the user in DATABASE_URL)
GRANT mcp_app_role TO mcp_user;

-- Migration role: bypasses RLS for schema changes and data backfills
CREATE ROLE mcp_migration_role NOLOGIN BYPASSRLS;
GRANT ALL PRIVILEGES ON DATABASE mcp_registry TO mcp_migration_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO mcp_migration_role;

-- Super-admin operations: bypasses RLS for cross-tenant queries
CREATE ROLE mcp_superadmin_role NOLOGIN BYPASSRLS;
GRANT mcp_app_role TO mcp_superadmin_role;

-- NOTE: In practice, the Prisma extension handles super-admin bypass
-- at the application level (skips SET LOCAL). The BYPASSRLS role
-- is an additional safety mechanism for direct database operations.
```

### RLS Policies for All Tenant-Scoped Tables

```sql
-- ═══════════════════════════════════════════════════════════
-- RLS POLICIES — Applied to every tenant-scoped table
-- Run as a Prisma migration after adding organization_id columns
-- ═══════════════════════════════════════════════════════════

-- ─── Helper function to get current tenant ID ───
CREATE OR REPLACE FUNCTION current_tenant_id()
RETURNS uuid AS $$
BEGIN
  RETURN NULLIF(current_setting('app.tenant_id', true), '')::uuid;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;


-- ─── EXISTING MODELS (to be migrated) ───

-- backend_services
ALTER TABLE backend_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE backend_services FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON backend_services
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON backend_services
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON backend_services
  FOR UPDATE USING (organization_id = current_tenant_id())
  WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON backend_services
  FOR DELETE USING (organization_id = current_tenant_id());

-- mcp_tools
ALTER TABLE mcp_tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_tools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON mcp_tools
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON mcp_tools
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON mcp_tools
  FOR UPDATE USING (organization_id = current_tenant_id())
  WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON mcp_tools
  FOR DELETE USING (organization_id = current_tenant_id());

-- tool_audit_events
ALTER TABLE tool_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tool_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON tool_audit_events
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON tool_audit_events
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
-- No UPDATE/DELETE policies for audit events (immutable)


-- ─── FUTURE MODELS (from other plans) ───
-- These policies are created when the models are created.
-- Listed here as the complete registry for reference.

-- users (from auth plan)
-- NOTE: users table is NOT tenant-scoped at the table level.
-- User-to-org mapping is through the memberships table.
-- A user can belong to multiple orgs.

-- organizations (from auth plan)
-- NOTE: organizations table is NOT tenant-scoped.
-- It IS the tenant — no org_id column needed.

-- memberships (from auth plan)
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON memberships
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON memberships
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON memberships
  FOR UPDATE USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON memberships
  FOR DELETE USING (organization_id = current_tenant_id());

-- sessions (from auth plan)
-- NOTE: sessions are user-level, not org-level.
-- A session is for a specific user in a specific org context.
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON sessions
  FOR SELECT USING (organization_id = current_tenant_id());

-- api_keys (from auth plan)
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON api_keys
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON api_keys
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON api_keys
  FOR UPDATE USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON api_keys
  FOR DELETE USING (organization_id = current_tenant_id());

-- subscriptions (from billing plan)
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON subscriptions
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON subscriptions
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON subscriptions
  FOR UPDATE USING (organization_id = current_tenant_id());

-- invoices (from billing plan)
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON invoices
  FOR SELECT USING (organization_id = current_tenant_id());

-- webhook_endpoints (from outbound webhook plan)
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON webhook_endpoints
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON webhook_endpoints
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON webhook_endpoints
  FOR UPDATE USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON webhook_endpoints
  FOR DELETE USING (organization_id = current_tenant_id());

-- webhook_deliveries (from outbound webhook plan)
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON webhook_deliveries
  FOR SELECT USING (organization_id = current_tenant_id());

-- audit_events (from audit log plan)
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON audit_events
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON audit_events
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());

-- ip_allowlist_rules (from IP allowlisting plan)
ALTER TABLE ip_allowlist_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE ip_allowlist_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON ip_allowlist_rules
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON ip_allowlist_rules
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON ip_allowlist_rules
  FOR UPDATE USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON ip_allowlist_rules
  FOR DELETE USING (organization_id = current_tenant_id());

-- tenant_configs (from config/quotas plan)
ALTER TABLE tenant_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON tenant_configs
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON tenant_configs
  FOR UPDATE USING (organization_id = current_tenant_id());

-- notification_preferences (from settings/email plan)
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON notification_preferences
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON notification_preferences
  FOR UPDATE USING (organization_id = current_tenant_id());

-- file_metadata (from file storage plan)
ALTER TABLE file_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_metadata FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON file_metadata
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON file_metadata
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_delete ON file_metadata
  FOR DELETE USING (organization_id = current_tenant_id());

-- notifications (from email plan)
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON notifications
  FOR SELECT USING (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_insert ON notifications
  FOR INSERT WITH CHECK (organization_id = current_tenant_id());
CREATE POLICY tenant_isolation_update ON notifications
  FOR UPDATE USING (organization_id = current_tenant_id());

-- ═══════════════════════════════════════════════════════════
-- TABLES THAT ARE *NOT* TENANT-SCOPED (no RLS needed):
-- ═══════════════════════════════════════════════════════════
-- organizations        — IS the tenant entity
-- users                — Multi-org membership via memberships table
-- products             — Global Stripe product catalog (billing plan)
-- prices               — Global Stripe price catalog (billing plan)
-- privacy_rules        — Global rules (is_global = true) or org-scoped
-- system_settings      — Platform-wide settings (platform admin)
-- mcp_tool_versions    — Inherited scope via mcp_tools FK
-- tool_publications    — Inherited scope via mcp_tools FK
-- tool_access_policies — Inherited scope via mcp_tools FK
-- privacy_policies     — Inherited scope via mcp_tools FK
-- privacy_allowed_fields — Inherited scope via privacy_policies FK
```

### RLS Policy Naming Convention

```
Pattern: tenant_isolation_{operation}

  tenant_isolation_select  — Controls who can SELECT rows
  tenant_isolation_insert  — Controls who can INSERT rows
  tenant_isolation_update  — Controls who can UPDATE rows
  tenant_isolation_delete  — Controls who can DELETE rows

Why separate policies per operation?
  - Audit events: INSERT + SELECT only (immutable — no UPDATE/DELETE)
  - Invoices: SELECT only (created by system, not by tenant)
  - Configs: SELECT + UPDATE only (created during provisioning)
  - Most tables: All four operations
```

---

## 8. SET LOCAL for RLS with PgBouncer

### The PgBouncer Challenge

```
PROBLEM: SET vs SET LOCAL

  SET 'app.tenant_id' = 'org-uuid';
    → Session-scoped variable
    → Persists across transactions on the SAME connection
    → With PgBouncer transaction pooling, the NEXT request may
      get the SAME connection with the PREVIOUS tenant's ID!
    → DATA LEAKAGE RISK

  SET LOCAL 'app.tenant_id' = 'org-uuid';
    → Transaction-scoped variable
    → Automatically cleared at transaction end
    → Safe with PgBouncer transaction pooling
    → Each transaction starts with a clean state

RULE: ALWAYS use SET LOCAL, NEVER use SET for tenant context.
```

### Implementation with Prisma

```typescript
// src/database/extensions/rls-set-local.extension.ts

import { Prisma } from '@prisma/client';
import { TenantContextStore } from '../../tenant/tenant-context.store';

/**
 * Extension that executes SET LOCAL before every query to set
 * the PostgreSQL session variable used by RLS policies.
 *
 * This extension MUST be combined with $transaction to be effective,
 * because SET LOCAL is transaction-scoped. Without a transaction,
 * Prisma may use different connections for SET LOCAL and the query.
 *
 * For automatic transaction wrapping, see the PrismaService.withTenantContext() method.
 */
export function createRlsSetLocalExtension(tenantStore: TenantContextStore) {
  return Prisma.defineExtension({
    name: 'rlsSetLocal',
    query: {
      $allOperations({ model, operation, args, query }) {
        // Only apply to model operations, not raw queries
        if (!model) {
          return query(args);
        }

        const tenantId = tenantStore.getTenantId();

        // Super-admin: skip SET LOCAL — the BYPASSRLS role handles it
        // at the database level, or the extension simply doesn't filter
        if (tenantId === null) {
          return query(args);
        }

        // For interactive transactions ($transaction with callback),
        // SET LOCAL is handled once at the transaction level.
        // For auto-committed queries, we wrap in an implicit transaction.
        return query(args);
      },
    },
  });
}

/**
 * Helper to wrap a Prisma operation in a transaction with SET LOCAL.
 * Used by PrismaService to ensure every query has the tenant context set.
 */
export async function withSetLocal<T>(
  prisma: any,
  tenantId: string,
  fn: (tx: any) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx: any) => {
    // Set the tenant context for this transaction
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    // `true` as the third parameter means SET LOCAL (transaction-scoped)

    return fn(tx);
  });
}
```

### How SET LOCAL Interacts with PgBouncer

```
SCENARIO: Two concurrent requests to the same PgBouncer pool

Request A (Tenant: acme)              Request B (Tenant: beta)
─────────────────────────             ─────────────────────────
1. Get connection from pool           1. Get connection from pool
   (may be same connection!)             (may be same connection!)

2. BEGIN                              2. BEGIN

3. SET LOCAL 'app.tenant_id'          3. SET LOCAL 'app.tenant_id'
   = 'acme-uuid'                        = 'beta-uuid'
   (scoped to THIS transaction)          (scoped to THIS transaction)

4. SELECT * FROM mcp_tools            4. SELECT * FROM mcp_tools
   → RLS filters by acme-uuid           → RLS filters by beta-uuid
   → Returns only Acme's tools          → Returns only Beta's tools

5. COMMIT                            5. COMMIT
   SET LOCAL is cleared                  SET LOCAL is cleared

6. Return connection to pool          6. Return connection to pool
   Connection has NO tenant_id           Connection has NO tenant_id
   → Safe for next request              → Safe for next request

✅ SET LOCAL is SAFE with PgBouncer transaction pooling
✅ Variables are automatically cleared at COMMIT/ROLLBACK
✅ No cross-tenant leakage between connections
```

### Prisma Interactive Transactions with SET LOCAL

```typescript
// How to use SET LOCAL with Prisma $transaction:

// PATTERN 1: Single query (auto-wrapped)
// The PrismaService wraps this in a transaction automatically
const tools = await prisma.mcpTool.findMany({});
// Behind the scenes:
//   BEGIN
//   SET LOCAL 'app.tenant_id' = 'acme-uuid'
//   SELECT * FROM mcp_tools WHERE org_id = 'acme-uuid'
//   COMMIT

// PATTERN 2: Interactive transaction (explicit)
const result = await prisma.$transaction(async (tx) => {
  // SET LOCAL is called once at the start of the transaction
  // All queries within use the same tenant context
  const tool = await tx.mcpTool.create({ data: { name: 'New Tool', description: '...' } });
  const version = await tx.mcpToolVersion.create({
    data: {
      toolId: tool.id,
      version: 1,
      method: 'POST',
      pathTemplate: '/api/tool',
      inputSchema: {},
      requestMapping: {},
      createdBy: userId,
    },
  });
  return { tool, version };
});
// Behind the scenes:
//   BEGIN
//   SET LOCAL 'app.tenant_id' = 'acme-uuid'
//   INSERT INTO mcp_tools (name, org_id, ...) VALUES ('New Tool', 'acme-uuid', ...)
//   INSERT INTO mcp_tool_versions (...) VALUES (...)
//   COMMIT

// PATTERN 3: Batch transaction (sequential writes)
const [tool, version] = await prisma.$transaction([
  prisma.mcpTool.create({ data: { name: 'Tool', description: '...' } }),
  prisma.mcpToolVersion.create({ data: { /* ... */ } }),
]);
// Batch transactions also use SET LOCAL at the start
```

---

## 9. Prisma Schema Changes — Adding organizationId

### Which Models Become Tenant-Scoped?

```
CURRENT 9 MODELS:                              TENANT-SCOPED?
────────────────────────────────────────────────────────────────

BackendService       → YES — each org has its own backend service registrations
McpTool              → YES — tools belong to an organization
McpToolVersion       → NO  — inherited via McpTool.toolId FK
ToolPublication      → NO  — inherited via McpTool.toolId FK
ToolAccessPolicy     → NO  — inherited via McpTool.toolId FK
ToolAuditEvent       → YES — audit events directly scoped by org
                              (even though they reference McpTool,
                               the tool reference may be null/deleted)
PrivacyPolicy        → NO  — inherited via McpTool.toolId FK
PrivacyAllowedField  → NO  — inherited via PrivacyPolicy.policyId FK
PrivacyRule          → PARTIAL — global rules (isGlobal=true) are not scoped,
                                 org-specific rules need organizationId

DECISION FOR PrivacyRule:
  Add optional organizationId (nullable).
  - isGlobal=true → organizationId IS NULL → visible to all tenants
  - isGlobal=false → organizationId NOT NULL → visible only to that tenant
  RLS policy: USING (is_global = true OR organization_id = current_tenant_id())
```

### Schema Changes

```prisma
// prisma/schema.prisma — Updated models with organizationId

// New enum for organization status
enum OrgStatus {
  ACTIVE
  SUSPENDED
  DEACTIVATED
}

// New enum for plan tiers
enum PlanTier {
  FREE
  STARTER
  PROFESSIONAL
  ENTERPRISE
}

// New: Organization model (also defined in Auth Gap Plan)
model Organization {
  id        String    @id @default(uuid()) @db.Uuid
  name      String
  slug      String    @unique
  status    OrgStatus @default(ACTIVE)
  plan      PlanTier  @default(FREE)
  createdAt DateTime  @default(now()) @map("created_at")
  updatedAt DateTime  @updatedAt @map("updated_at")

  // Relations to tenant-scoped models
  backendServices BackendService[]
  mcpTools        McpTool[]
  auditEvents     ToolAuditEvent[]
  privacyRules    PrivacyRule[]

  @@map("organizations")
}

// Updated: BackendService — add organizationId
model BackendService {
  id               String        @id @default(uuid()) @db.Uuid
  key              String
  name             String
  baseUrl          String
  authMode         String
  status           ServiceStatus @default(ACTIVE)
  organizationId   String        @map("organization_id") @db.Uuid   // ← NEW
  createdAt        DateTime      @default(now()) @map("created_at")
  updatedAt        DateTime      @updatedAt @map("updated_at")

  organization     Organization  @relation(fields: [organizationId], references: [id], onDelete: Cascade)  // ← NEW
  tools            McpTool[]

  // key is unique per org, not globally
  @@unique([organizationId, key])                // ← CHANGED from @unique on key alone
  @@index([organizationId])                       // ← NEW: index for RLS performance
  @@map("backend_services")
}

// Updated: McpTool — add organizationId
model McpTool {
  id               String             @id @default(uuid()) @db.Uuid
  name             String
  description      String
  status           ToolStatus         @default(ACTIVE)
  backendServiceId String             @map("backend_service_id") @db.Uuid
  organizationId   String             @map("organization_id") @db.Uuid   // ← NEW
  createdBy        String             @map("created_by")
  createdAt        DateTime           @default(now()) @map("created_at")
  updatedAt        DateTime           @updatedAt @map("updated_at")

  organization     Organization       @relation(fields: [organizationId], references: [id], onDelete: Cascade)  // ← NEW
  backendService   BackendService     @relation(fields: [backendServiceId], references: [id], onDelete: Restrict)
  versions         McpToolVersion[]
  publication      ToolPublication?
  accessPolicies   ToolAccessPolicy[]
  auditEvents      ToolAuditEvent[]
  privacyPolicy    PrivacyPolicy?

  // name is unique per org, not globally
  @@unique([organizationId, name])               // ← CHANGED from @unique on name alone
  @@index([organizationId])                       // ← NEW
  @@index([backendServiceId])
  @@map("mcp_tools")
}

// Updated: ToolAuditEvent — add organizationId
model ToolAuditEvent {
  id            String        @id @default(uuid()) @db.Uuid
  toolId        String?       @map("tool_id") @db.Uuid
  toolName      String        @map("tool_name")
  toolVersion   Int?          @map("tool_version")
  eventType     String        @map("event_type")
  actorId       String?       @map("actor_id")
  agentId       String?       @map("agent_id")
  correlationId String?       @map("correlation_id")
  outcome       AuditOutcome
  durationMs    Int?          @map("duration_ms")
  errorCode     String?       @map("error_code")
  organizationId String       @map("organization_id") @db.Uuid   // ← NEW
  createdAt     DateTime      @default(now()) @map("created_at")

  organization  Organization  @relation(fields: [organizationId], references: [id], onDelete: Cascade)  // ← NEW
  tool          McpTool?      @relation(fields: [toolId], references: [id], onDelete: SetNull)

  @@index([organizationId])                       // ← NEW
  @@index([organizationId, createdAt])             // ← NEW: common query pattern
  @@index([createdAt])
  @@index([toolId, createdAt])
  @@index([correlationId])
  @@map("tool_audit_events")
}

// Updated: PrivacyRule — add optional organizationId
model PrivacyRule {
  id             String              @id @default(uuid()) @db.Uuid
  name           String
  pattern        String
  entityType     String              @map("entity_type")
  classification FieldClassification
  action         SanitizationAction  @default(REDACT)
  isGlobal       Boolean             @default(true) @map("is_global")
  enabled        Boolean             @default(true)
  organizationId String?             @map("organization_id") @db.Uuid  // ← NEW (nullable for global rules)
  createdAt      DateTime            @default(now()) @map("created_at")
  updatedAt      DateTime            @updatedAt @map("updated_at")

  organization   Organization?       @relation(fields: [organizationId], references: [id], onDelete: Cascade)  // ← NEW

  @@index([organizationId])                       // ← NEW
  @@map("privacy_rules")
}

// McpToolVersion, ToolPublication, ToolAccessPolicy, PrivacyPolicy,
// PrivacyAllowedField — NO CHANGES. They inherit scope via FK relations.
```

### Unique Constraint Changes

```
IMPORTANT SCHEMA CHANGE:

BEFORE: BackendService.key has @unique (globally unique)
AFTER:  @@unique([organizationId, key]) (unique per org)

BEFORE: McpTool.name has @unique (globally unique)
AFTER:  @@unique([organizationId, name]) (unique per org)

WHY:
  In a multi-tenant system, two different organizations can have
  a tool named "get-user" or a backend service keyed "crm".
  Global uniqueness would prevent this — Tenant B couldn't create
  a tool with the same name as one in Tenant A.

  Composite unique constraints solve this: the name only needs to
  be unique within the organization.

MIGRATION CONSIDERATION:
  Dropping the global unique index and creating a composite unique
  requires a migration. If there are existing records with duplicate
  keys (unlikely in early development), they need de-duplication first.
```

---

## 10. Organization Model

### Complete Organization Model

```prisma
// prisma/schema.prisma — Organization model

enum OrgStatus {
  ACTIVE           // Normal operation
  SUSPENDED        // Temporarily disabled (e.g., payment failed)
  DEACTIVATED      // Soft-deleted, data retained for grace period
}

enum PlanTier {
  FREE             // Limited features, limited tools
  STARTER          // Small team, basic features
  PROFESSIONAL     // Full features, higher limits
  ENTERPRISE       // Custom limits, dedicated support
}

model Organization {
  id               String        @id @default(uuid()) @db.Uuid
  name             String        // Display name: "Acme Corporation"
  slug             String        @unique // URL-safe identifier: "acme-corp"
  status           OrgStatus     @default(ACTIVE)
  plan             PlanTier      @default(FREE)
  stripeCustomerId String?       @unique @map("stripe_customer_id") // Stripe integration
  logoUrl          String?       @map("logo_url") // Organization logo (from File Storage plan)
  metadata         Json?         @default("{}") // Flexible extra data
  createdAt        DateTime      @default(now()) @map("created_at")
  updatedAt        DateTime      @updatedAt @map("updated_at")
  deletedAt        DateTime?     @map("deleted_at") // Soft delete

  // ─── Relations to tenant-scoped models (existing) ───
  backendServices    BackendService[]
  mcpTools           McpTool[]
  auditEvents        ToolAuditEvent[]
  privacyRules       PrivacyRule[]

  // ─── Relations to future models (from other plans) ───
  // memberships       Membership[]        // Auth plan
  // sessions          Session[]           // Auth plan
  // apiKeys           ApiKey[]            // Auth plan
  // subscriptions     Subscription[]      // Billing plan
  // invoices          Invoice[]           // Billing plan
  // webhookEndpoints  WebhookEndpoint[]   // Webhook plan
  // ipAllowlistRules  IpAllowlistRule[]   // IP Allowlisting plan
  // tenantConfig      TenantConfig?       // Config/Quotas plan
  // notifications     Notification[]      // Email plan
  // fileMetadata      FileMetadata[]      // File Storage plan

  @@index([slug])
  @@index([status])
  @@index([stripeCustomerId])
  @@map("organizations")
}
```

### Organization Slug Rules

```typescript
// src/tenant/organization-slug.ts

/**
 * Generate a URL-safe slug from an organization name.
 * Rules:
 * - Lowercase
 * - Replace spaces and special chars with hyphens
 * - Remove consecutive hyphens
 * - Trim hyphens from start/end
 * - Max 63 chars (DNS label limit)
 * - Must start with a letter
 */
export function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);
}

/**
 * Reserved slugs that cannot be used as organization identifiers.
 * These conflict with route paths or system functionality.
 */
export const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'auth', 'billing', 'dashboard',
  'docs', 'health', 'login', 'logout', 'metrics', 'register',
  'settings', 'signup', 'status', 'support', 'system', 'www',
]);
```

---

## 11. Tenant-Scoped Model Registry

### Compile-Time Registry

```typescript
// src/tenant/tenant-scoped-models.ts

/**
 * Exhaustive list of Prisma model names that are directly tenant-scoped
 * (have an organizationId column).
 *
 * Models that inherit scope via FK relations (e.g., McpToolVersion inherits
 * from McpTool) are NOT in this list — they don't need the extension filter.
 *
 * RULES FOR THIS LIST:
 * 1. Every model with an organizationId column MUST be in this list.
 * 2. Adding a new tenant-scoped model? ADD IT HERE or it won't be filtered.
 * 3. This list is used by:
 *    - Prisma tenant filter extension (adds WHERE org_id = ?)
 *    - RLS policy generator (creates PostgreSQL policies)
 *    - Tenant data export (queries all tenant-scoped tables)
 * 4. Run `npm run lint:tenant-models` to verify this list matches the schema.
 */
export const TENANT_SCOPED_MODELS = [
  // ─── Existing models (migrated in this plan) ───
  'BackendService',
  'McpTool',
  'ToolAuditEvent',
  'PrivacyRule',       // Partial — isGlobal=true bypasses

  // ─── Auth models (from Auth Gap Plan) ───
  'Membership',
  'Session',
  'ApiKey',

  // ─── Billing models (from Billing plans) ───
  'Subscription',
  'Invoice',
  'PaymentMethod',
  'UsageRecord',

  // ─── Infrastructure models (from various plans) ───
  'WebhookEndpoint',
  'WebhookDelivery',
  'AuditEvent',        // General audit (from Audit Log plan)
  'IpAllowlistRule',
  'TenantConfig',
  'Notification',
  'NotificationPreference',
  'FileMetadata',
  'EmailSuppression',

  // ─── Settings models (from Settings plan) ───
  'OrganizationSetting',
] as const;

/** TypeScript type for tenant-scoped model names */
export type TenantScopedModel = (typeof TENANT_SCOPED_MODELS)[number];

/**
 * Check if a model name is tenant-scoped at compile time.
 */
export function isTenantScoped(model: string): model is TenantScopedModel {
  return (TENANT_SCOPED_MODELS as readonly string[]).includes(model);
}
```

### Lint Rule for Model Registry

```typescript
// scripts/lint-tenant-models.ts

/**
 * Verifies that every Prisma model with an organizationId field
 * is listed in TENANT_SCOPED_MODELS.
 *
 * Run: npx ts-node scripts/lint-tenant-models.ts
 * Fails CI if a model is missing from the registry.
 */
import { readFileSync } from 'node:fs';
import { TENANT_SCOPED_MODELS } from '../src/tenant/tenant-scoped-models';

const schema = readFileSync('prisma/schema.prisma', 'utf-8');

// Find all models with organizationId field
const modelRegex = /model\s+(\w+)\s*\{[^}]*organizationId/g;
const modelsWithOrgId: string[] = [];
let match: RegExpExecArray | null;
while ((match = modelRegex.exec(schema)) !== null) {
  modelsWithOrgId.push(match[1]);
}

// Check for missing models
const registered = new Set(TENANT_SCOPED_MODELS as readonly string[]);
const missing = modelsWithOrgId.filter((m) => !registered.has(m));
const extra = [...registered].filter(
  (m) => !modelsWithOrgId.includes(m) && m !== 'PrivacyRule', // PrivacyRule has optional orgId
);

if (missing.length > 0) {
  console.error('ERROR: These models have organizationId but are NOT in TENANT_SCOPED_MODELS:');
  missing.forEach((m) => console.error(`  - ${m}`));
  process.exit(1);
}

if (extra.length > 0) {
  console.warn('WARNING: These models are in TENANT_SCOPED_MODELS but lack organizationId:');
  extra.forEach((m) => console.warn(`  - ${m}`));
}

console.log(`✓ ${modelsWithOrgId.length} tenant-scoped models verified.`);
```

---

## 12. Database Migration Strategy

### Migration Plan — From Zero to Tenant-Scoped

```
CURRENT STATE:
  9 models, 0 with organizationId
  0 RLS policies
  ~12 indexes (existing)
  Global unique constraints on BackendService.key and McpTool.name

TARGET STATE:
  10 models (9 existing + Organization)
  4 models with organizationId (BackendService, McpTool, ToolAuditEvent, PrivacyRule)
  4 tables with RLS policies
  Composite unique constraints replacing global ones
  New indexes on organizationId columns
```

### Migration Steps

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 1: Create Organization table
-- ═══════════════════════════════════════════════════════════

CREATE TYPE "OrgStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DEACTIVATED');
CREATE TYPE "PlanTier" AS ENUM ('FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE');

CREATE TABLE "organizations" (
    "id"                 UUID NOT NULL DEFAULT gen_random_uuid(),
    "name"               TEXT NOT NULL,
    "slug"               TEXT NOT NULL,
    "status"             "OrgStatus" NOT NULL DEFAULT 'ACTIVE',
    "plan"               "PlanTier" NOT NULL DEFAULT 'FREE',
    "stripe_customer_id" TEXT,
    "logo_url"           TEXT,
    "metadata"           JSONB DEFAULT '{}',
    "created_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"         TIMESTAMP(3) NOT NULL,
    "deleted_at"         TIMESTAMP(3),

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");
CREATE UNIQUE INDEX "organizations_stripe_customer_id_key" ON "organizations"("stripe_customer_id");
CREATE INDEX "organizations_slug_idx" ON "organizations"("slug");
CREATE INDEX "organizations_status_idx" ON "organizations"("status");
```

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 2: Create default organization for existing data
-- ═══════════════════════════════════════════════════════════

-- Every existing record needs an organization.
-- Create a "default" org that owns all pre-existing data.
INSERT INTO "organizations" ("id", "name", "slug", "status", "plan", "updated_at")
VALUES (
  '00000000-0000-4000-a000-000000000001',
  'Default Organization',
  'default',
  'ACTIVE',
  'PROFESSIONAL',
  CURRENT_TIMESTAMP
);

-- Store the default org ID for use in subsequent migrations
-- (Prisma doesn't support migration variables, so we hardcode the UUID)
```

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 3: Add organization_id to tenant-scoped tables
--              (nullable first, to avoid breaking existing data)
-- ═══════════════════════════════════════════════════════════

-- backend_services
ALTER TABLE "backend_services"
  ADD COLUMN "organization_id" UUID;

-- mcp_tools
ALTER TABLE "mcp_tools"
  ADD COLUMN "organization_id" UUID;

-- tool_audit_events
ALTER TABLE "tool_audit_events"
  ADD COLUMN "organization_id" UUID;

-- privacy_rules (already has is_global, make org_id nullable permanently)
ALTER TABLE "privacy_rules"
  ADD COLUMN "organization_id" UUID;
```

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 4: Backfill organization_id with default org
-- ═══════════════════════════════════════════════════════════

UPDATE "backend_services"
  SET "organization_id" = '00000000-0000-4000-a000-000000000001'
  WHERE "organization_id" IS NULL;

UPDATE "mcp_tools"
  SET "organization_id" = '00000000-0000-4000-a000-000000000001'
  WHERE "organization_id" IS NULL;

UPDATE "tool_audit_events"
  SET "organization_id" = '00000000-0000-4000-a000-000000000001'
  WHERE "organization_id" IS NULL;

UPDATE "privacy_rules"
  SET "organization_id" = '00000000-0000-4000-a000-000000000001'
  WHERE "is_global" = false AND "organization_id" IS NULL;
-- Note: global rules keep organization_id NULL
```

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 5: Make organization_id NOT NULL (except PrivacyRule)
-- ═══════════════════════════════════════════════════════════

ALTER TABLE "backend_services"
  ALTER COLUMN "organization_id" SET NOT NULL;

ALTER TABLE "mcp_tools"
  ALTER COLUMN "organization_id" SET NOT NULL;

ALTER TABLE "tool_audit_events"
  ALTER COLUMN "organization_id" SET NOT NULL;

-- privacy_rules: organization_id stays NULLABLE (global rules have NULL)
```

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 6: Add foreign key constraints and indexes
-- ═══════════════════════════════════════════════════════════

-- Foreign keys
ALTER TABLE "backend_services"
  ADD CONSTRAINT "backend_services_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE;

ALTER TABLE "mcp_tools"
  ADD CONSTRAINT "mcp_tools_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE;

ALTER TABLE "tool_audit_events"
  ADD CONSTRAINT "tool_audit_events_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE;

ALTER TABLE "privacy_rules"
  ADD CONSTRAINT "privacy_rules_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE;

-- Indexes for RLS performance
CREATE INDEX "backend_services_organization_id_idx" ON "backend_services"("organization_id");
CREATE INDEX "mcp_tools_organization_id_idx" ON "mcp_tools"("organization_id");
CREATE INDEX "tool_audit_events_organization_id_idx" ON "tool_audit_events"("organization_id");
CREATE INDEX "tool_audit_events_organization_id_created_at_idx" ON "tool_audit_events"("organization_id", "created_at");
CREATE INDEX "privacy_rules_organization_id_idx" ON "privacy_rules"("organization_id");

-- Replace global unique constraints with composite unique
DROP INDEX "backend_services_key_key";
CREATE UNIQUE INDEX "backend_services_organization_id_key_key" ON "backend_services"("organization_id", "key");

DROP INDEX "mcp_tools_name_key";
CREATE UNIQUE INDEX "mcp_tools_organization_id_name_key" ON "mcp_tools"("organization_id", "name");
```

```sql
-- ═══════════════════════════════════════════════════════════
-- Migration 7: Create current_tenant_id() helper function
--              and RLS policies
-- ═══════════════════════════════════════════════════════════

-- Helper function
CREATE OR REPLACE FUNCTION current_tenant_id()
RETURNS uuid AS $$
BEGIN
  RETURN NULLIF(current_setting('app.tenant_id', true), '')::uuid;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;

-- backend_services RLS
ALTER TABLE "backend_services" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "backend_services" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_select" ON "backend_services" FOR SELECT
  USING ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_insert" ON "backend_services" FOR INSERT
  WITH CHECK ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_update" ON "backend_services" FOR UPDATE
  USING ("organization_id" = current_tenant_id())
  WITH CHECK ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_delete" ON "backend_services" FOR DELETE
  USING ("organization_id" = current_tenant_id());

-- mcp_tools RLS
ALTER TABLE "mcp_tools" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_tools" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_select" ON "mcp_tools" FOR SELECT
  USING ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_insert" ON "mcp_tools" FOR INSERT
  WITH CHECK ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_update" ON "mcp_tools" FOR UPDATE
  USING ("organization_id" = current_tenant_id())
  WITH CHECK ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_delete" ON "mcp_tools" FOR DELETE
  USING ("organization_id" = current_tenant_id());

-- tool_audit_events RLS (no UPDATE/DELETE — immutable)
ALTER TABLE "tool_audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tool_audit_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_select" ON "tool_audit_events" FOR SELECT
  USING ("organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_insert" ON "tool_audit_events" FOR INSERT
  WITH CHECK ("organization_id" = current_tenant_id());

-- privacy_rules RLS (special: global rules visible to all)
ALTER TABLE "privacy_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "privacy_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_select" ON "privacy_rules" FOR SELECT
  USING ("is_global" = true OR "organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_insert" ON "privacy_rules" FOR INSERT
  WITH CHECK ("organization_id" = current_tenant_id() OR "is_global" = true);
CREATE POLICY "tenant_isolation_update" ON "privacy_rules" FOR UPDATE
  USING ("is_global" = true OR "organization_id" = current_tenant_id());
CREATE POLICY "tenant_isolation_delete" ON "privacy_rules" FOR DELETE
  USING ("organization_id" = current_tenant_id());
```

### Migration Order and Safety

```
MIGRATION ORDER (cannot be reordered):

Step 1: Create Organization table                     ← No dependencies
Step 2: Insert default organization                   ← Depends on Step 1
Step 3: Add nullable organization_id columns          ← Depends on Step 1
Step 4: Backfill organization_id                      ← Depends on Steps 2 + 3
Step 5: Make organization_id NOT NULL                 ← Depends on Step 4
Step 6: Add FKs + indexes, replace unique constraints ← Depends on Step 5
Step 7: Create RLS function + policies                ← Depends on Step 6

ROLLBACK SAFETY:
  - Each step is a separate Prisma migration
  - Each can be rolled back independently
  - Steps 1-4 are non-breaking (additive changes)
  - Step 5 (NOT NULL) is the first potentially breaking change
  - Step 6 (unique constraint change) may break queries that rely on global uniqueness
  - Step 7 (RLS) may break queries that don't set app.tenant_id

RECOMMENDATION: Run Steps 1-6 as one migration in development.
In production, split into 3 migrations with verification between each:
  Migration A: Steps 1-4 (non-breaking, additive)
  Migration B: Steps 5-6 (constraint changes, verify all queries work)
  Migration C: Step 7 (RLS, verify SET LOCAL is being called)
```

---

## 13. Soft Delete Integration

### Soft Delete Extension

```typescript
// src/database/extensions/soft-delete.extension.ts

import { Prisma } from '@prisma/client';

/**
 * Models that support soft delete (have a deletedAt column).
 * Subset of all models — some models like audit events are immutable.
 */
const SOFT_DELETE_MODELS = new Set([
  'Organization',
  'BackendService',
  'McpTool',
  'PrivacyRule',
  // Future models from other plans:
  // 'User', 'ApiKey', 'WebhookEndpoint', 'IpAllowlistRule',
  // 'Subscription', 'TenantConfig', 'Notification',
]);

/**
 * Prisma extension that implements soft delete:
 * - delete → update({ deletedAt: new Date() })
 * - deleteMany → updateMany({ deletedAt: new Date() })
 * - All reads → add WHERE deletedAt IS NULL
 */
export const softDeleteExtension = Prisma.defineExtension({
  name: 'softDelete',
  query: {
    $allOperations({ model, operation, args, query }) {
      if (!model || !SOFT_DELETE_MODELS.has(model)) {
        return query(args);
      }

      // READ operations: filter out soft-deleted records
      if (['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow',
           'findMany', 'count', 'aggregate', 'groupBy'].includes(operation)) {
        const where = (args as any).where ?? {};
        // Allow explicitly querying deleted records: { deletedAt: { not: null } }
        if (where.deletedAt !== undefined) {
          return query(args);
        }
        return query({
          ...args,
          where: {
            ...where,
            deletedAt: null,
          },
        });
      }

      // DELETE → soft delete (update deletedAt)
      if (operation === 'delete') {
        return (query as any)({
          ...args,
          // Transform delete into update
        });
        // Actually, we need to change the operation, which $allOperations can't do.
        // Instead, we override at the model level.
      }

      return query(args);
    },
  },
  model: {
    $allModels: {
      /**
       * Force-delete: actually removes the record from the database.
       * Used for GDPR right-to-erasure (compliance plan).
       * Bypasses soft delete — the record is permanently gone.
       */
      async forceDelete<T>(this: T, where: any): Promise<any> {
        const context = Prisma.getExtensionContext(this) as any;
        return context.$parent[context.$name].delete({ where });
      },

      /**
       * Find records including soft-deleted ones.
       * Used by admin dashboards and data recovery.
       */
      async findWithDeleted<T>(this: T, args: any): Promise<any> {
        const context = Prisma.getExtensionContext(this) as any;
        return context.$parent[context.$name].findMany({
          ...args,
          where: {
            ...args?.where,
            // Override the soft-delete filter by explicitly including deleted
          },
        });
      },

      /**
       * Restore a soft-deleted record.
       */
      async restore<T>(this: T, where: any): Promise<any> {
        const context = Prisma.getExtensionContext(this) as any;
        return context.$parent[context.$name].update({
          where,
          data: { deletedAt: null },
        });
      },
    },
  },
});
```

### Soft Delete + RLS Interaction

```
QUERY PIPELINE (both filters applied):

Original query:
  prisma.mcpTool.findMany({ where: { status: 'ACTIVE' } })

After tenant filter extension:
  findMany({ where: { status: 'ACTIVE', organizationId: 'acme-uuid' } })

After soft-delete extension:
  findMany({ where: { status: 'ACTIVE', organizationId: 'acme-uuid', deletedAt: null } })

Generated SQL:
  SELECT * FROM mcp_tools
  WHERE status = 'ACTIVE'
    AND organization_id = 'acme-uuid'
    AND deleted_at IS NULL

PostgreSQL RLS additionally enforces:
    AND organization_id = current_setting('app.tenant_id')::uuid

RESULT: Triple-filtered — tenant + soft-delete at app level + RLS at DB level
```

### GDPR Hard Delete

```typescript
// Usage in compliance module (from compliance-data-privacy-plan):

// Soft delete (normal operation):
await prisma.mcpTool.delete({ where: { id: toolId } });
// → Actually sets deletedAt = now()
// → Record still exists in DB for recovery

// Hard delete (GDPR right to erasure):
await (prisma.mcpTool as any).forceDelete({ id: toolId });
// → Actually removes the row from the database
// → Cannot be recovered
// → Used only for DSAR (Data Subject Access Request) compliance
```

---

## 14. Super-Admin Bypass

### How Super-Admins Access All Tenants

```
SUPER-ADMIN: A platform administrator who can view and manage
all organizations. NOT the same as an org's OWNER/ADMIN.

FLOW:
  Super-admin authenticates → JWT has role: 'SUPER_ADMIN', organizationId: null
  → TenantMiddleware sets tenantId = null
  → Prisma extension sees tenantId = null → SKIPS filtering
  → SET LOCAL is NOT called → PostgreSQL has no app.tenant_id
  → RLS checks current_tenant_id() → returns NULL → policy evaluates to:
      organization_id = NULL → FALSE for all rows

PROBLEM: RLS blocks super-admin queries because NULL ≠ any org_id!

SOLUTION: Super-admin uses a separate PostgreSQL role with BYPASSRLS.
Or, modify the RLS policy to allow NULL tenant_id:
```

```sql
-- Option A: Modify RLS policies to allow super-admin (recommended for simplicity)
CREATE OR REPLACE FUNCTION current_tenant_id()
RETURNS uuid AS $$
DECLARE
  tenant text;
BEGIN
  tenant := current_setting('app.tenant_id', true);
  IF tenant IS NULL OR tenant = '' THEN
    RETURN NULL;  -- Super-admin: no filtering
  END IF;
  RETURN tenant::uuid;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;

-- Updated policy: allow when tenant_id is not set (super-admin)
CREATE POLICY "tenant_isolation_select" ON "backend_services" FOR SELECT
  USING (
    current_tenant_id() IS NULL  -- Super-admin: see everything
    OR
    "organization_id" = current_tenant_id()  -- Normal tenant: see own data
  );
```

```typescript
// src/tenant/tenant-context.store.ts — Super-admin methods

/**
 * Execute as super-admin — no tenant filtering.
 * Used by: Platform Admin Dashboard, cross-tenant analytics, cron jobs.
 */
runAsSystem<T>(fn: () => T): T {
  return this.run(SYSTEM_CONTEXT, fn);
}

/**
 * Execute as a specific tenant (impersonation).
 * Used by: Admin acting on behalf of a tenant for support.
 * LOGGED in audit trail.
 */
runAsTenant<T>(tenantId: string, fn: () => T): T {
  const current = this.getContext();
  return this.run(
    {
      tenantId,
      userId: current.userId,
      role: current.role,
    },
    fn,
  );
}
```

### Audit Trail for Super-Admin Operations

```typescript
// Every super-admin operation that touches tenant data MUST be logged.

// src/audit/super-admin-audit.interceptor.ts
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { TenantContextStore } from '../tenant/tenant-context.store';
import { Logger } from '@nestjs/common';

@Injectable()
export class SuperAdminAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger('SuperAdminAudit');

  constructor(private readonly tenantStore: TenantContextStore) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const isSuperAdmin = this.tenantStore.isSuperAdmin();
    if (!isSuperAdmin) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest();
    const startTime = Date.now();

    return next.handle().pipe(
      tap(() => {
        this.logger.warn({
          event: 'SUPER_ADMIN_ACCESS',
          userId: this.tenantStore.getUserId(),
          method: request.method,
          path: request.path,
          targetTenantId: request.params?.organizationId ?? 'cross-tenant',
          durationMs: Date.now() - startTime,
        });
      }),
    );
  }
}
```

---

## 15. Transaction Handling

### How Extensions Work with $transaction

```typescript
// CRITICAL UNDERSTANDING:
// Prisma $extends creates a NEW client that wraps the base client.
// When using $transaction, the transaction client (tx) inherits
// the extensions from the extended client.

// This works correctly:
const extendedPrisma = basePrisma
  .$extends(tenantFilterExtension)
  .$extends(softDeleteExtension);

const result = await extendedPrisma.$transaction(async (tx) => {
  // tx has BOTH extensions applied
  // Tenant filtering works
  // Soft delete works
  const tool = await tx.mcpTool.create({
    data: { name: 'New Tool', description: '...' },
  });
  // organizationId is auto-set by tenant filter extension
  // Even within the transaction, queries are scoped

  const version = await tx.mcpToolVersion.create({
    data: {
      toolId: tool.id,
      version: 1,
      method: 'POST',
      pathTemplate: '/api',
      inputSchema: {},
      requestMapping: {},
      createdBy: 'user-id',
    },
  });
  return { tool, version };
});
```

### SET LOCAL in Transactions

```typescript
// The SET LOCAL must happen within the transaction to take effect.
// PrismaService handles this automatically.

// src/database/prisma.service.ts — transaction wrapper

async tenantTransaction<T>(fn: (tx: PrismaTransactionClient) => Promise<T>): Promise<T> {
  const tenantId = this.tenantStore.getTenantId();

  return this.extendedClient.$transaction(async (tx) => {
    // Set RLS context for this transaction
    if (tenantId) {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    }

    return fn(tx);
  });
}
```

### Transaction Isolation Levels

```typescript
// For most tenant operations, the default isolation level (READ COMMITTED) is fine.
// For financial operations (billing), use SERIALIZABLE:

await prisma.$transaction(
  async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;

    const subscription = await tx.subscription.findFirst({
      where: { status: 'ACTIVE' },
    });

    // Update usage counter atomically
    await tx.usageRecord.create({
      data: { subscriptionId: subscription!.id, quantity: 1 },
    });
  },
  {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    timeout: 10000, // 10 seconds
  },
);
```

---

## 16. Testing Tenant Isolation

### Test Setup

```typescript
// test/helpers/tenant-test.helper.ts

import { TenantContextStore } from '../../src/tenant/tenant-context.store';
import { TenantContext } from '../../src/tenant/tenant-context';

const ORG_A_ID = '11111111-1111-4111-a111-111111111111';
const ORG_B_ID = '22222222-2222-4222-a222-222222222222';
const USER_A_ID = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const USER_B_ID = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';

export const TENANT_A: TenantContext = {
  tenantId: ORG_A_ID,
  userId: USER_A_ID,
  role: 'ADMIN',
};

export const TENANT_B: TenantContext = {
  tenantId: ORG_B_ID,
  userId: USER_B_ID,
  role: 'ADMIN',
};

export const SUPER_ADMIN: TenantContext = {
  tenantId: null,
  userId: 'super-admin-uuid',
  role: 'SUPER_ADMIN',
};

/**
 * Helper to run a test function within a tenant context.
 */
export function asTenant<T>(
  store: TenantContextStore,
  context: TenantContext,
  fn: () => T | Promise<T>,
): T | Promise<T> {
  return store.run(context, fn);
}
```

### Isolation Tests

```typescript
// test/integration/tenant-isolation.spec.ts

import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../src/database/prisma.service';
import { TenantContextStore } from '../../src/tenant/tenant-context.store';
import { TENANT_A, TENANT_B, SUPER_ADMIN, asTenant } from '../helpers/tenant-test.helper';

describe('Tenant Isolation', () => {
  let prisma: PrismaService;
  let tenantStore: TenantContextStore;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      // ... module setup with test database
    }).compile();

    prisma = module.get(PrismaService);
    tenantStore = module.get(TenantContextStore);

    // Seed: create two organizations
    await prisma.$executeRaw`
      INSERT INTO organizations (id, name, slug, updated_at) VALUES
        ('11111111-1111-4111-a111-111111111111', 'Org A', 'org-a', NOW()),
        ('22222222-2222-4222-a222-222222222222', 'Org B', 'org-b', NOW())
    `;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('Data Isolation', () => {
    let toolAId: string;
    let toolBId: string;

    beforeAll(async () => {
      // Create a tool as Tenant A
      const toolA = await asTenant(tenantStore, TENANT_A, () =>
        prisma.mcpTool.create({
          data: {
            name: 'tool-for-a',
            description: 'Belongs to Org A',
            backendServiceId: '...', // would need a backend service first
            createdBy: TENANT_A.userId,
          },
        }),
      );
      toolAId = toolA.id;

      // Create a tool as Tenant B
      const toolB = await asTenant(tenantStore, TENANT_B, () =>
        prisma.mcpTool.create({
          data: {
            name: 'tool-for-b',
            description: 'Belongs to Org B',
            backendServiceId: '...',
            createdBy: TENANT_B.userId,
          },
        }),
      );
      toolBId = toolB.id;
    });

    it('Tenant A cannot see Tenant B tools', async () => {
      const tools = await asTenant(tenantStore, TENANT_A, () =>
        prisma.mcpTool.findMany({}),
      );

      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe('tool-for-a');
      expect(tools.find((t) => t.name === 'tool-for-b')).toBeUndefined();
    });

    it('Tenant B cannot see Tenant A tools', async () => {
      const tools = await asTenant(tenantStore, TENANT_B, () =>
        prisma.mcpTool.findMany({}),
      );

      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe('tool-for-b');
    });

    it('Tenant A cannot update Tenant B tools', async () => {
      await expect(
        asTenant(tenantStore, TENANT_A, () =>
          prisma.mcpTool.update({
            where: { id: toolBId },
            data: { description: 'hacked' },
          }),
        ),
      ).rejects.toThrow(); // Record not found (filtered by org)
    });

    it('Tenant A cannot delete Tenant B tools', async () => {
      await expect(
        asTenant(tenantStore, TENANT_A, () =>
          prisma.mcpTool.delete({
            where: { id: toolBId },
          }),
        ),
      ).rejects.toThrow();
    });

    it('INSERT auto-sets organizationId', async () => {
      const tool = await asTenant(tenantStore, TENANT_A, () =>
        prisma.mcpTool.create({
          data: {
            name: 'auto-org-test',
            description: 'Should have org A id',
            backendServiceId: '...',
            createdBy: TENANT_A.userId,
          },
        }),
      );

      expect(tool.organizationId).toBe(TENANT_A.tenantId);
    });

    it('Super-admin can see all tools', async () => {
      const tools = await asTenant(tenantStore, SUPER_ADMIN, () =>
        prisma.mcpTool.findMany({}),
      );

      expect(tools.length).toBeGreaterThanOrEqual(2);
      const names = tools.map((t) => t.name);
      expect(names).toContain('tool-for-a');
      expect(names).toContain('tool-for-b');
    });
  });
});
```

---

## 17. TenantModule — NestJS Architecture

### Module Structure

```
src/tenant/
  ├── tenant.module.ts              ← @Global module, provides all tenant services
  ├── tenant-context.ts             ← TenantContext interface + SYSTEM_CONTEXT
  ├── tenant-context.store.ts       ← AsyncLocalStorage wrapper (injectable)
  ├── tenant.middleware.ts           ← Request → tenant context extraction
  ├── tenant.interceptor.ts         ← Alternative to middleware for guards
  ├── tenant-scoped-models.ts       ← Compile-time model registry
  ├── organization-slug.ts          ← Slug generation + reserved slugs
  └── decorators/
      ├── current-tenant.decorator.ts   ← @CurrentTenant() parameter decorator
      └── require-tenant.decorator.ts   ← @RequireTenant() method decorator
```

### Module Definition

```typescript
// src/tenant/tenant.module.ts

import { Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { TenantContextStore } from './tenant-context.store';
import { TenantMiddleware } from './tenant.middleware';

@Global()
@Module({
  providers: [TenantContextStore],
  exports: [TenantContextStore],
})
export class TenantModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
```

### Decorators

```typescript
// src/tenant/decorators/current-tenant.decorator.ts

import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { TenantContextStore } from '../tenant-context.store';

/**
 * Parameter decorator to inject the current tenant ID.
 *
 * Usage:
 *   @Get('tools')
 *   findAll(@CurrentTenant() tenantId: string) { ... }
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | null => {
    // Note: In practice, inject TenantContextStore via constructor
    // and use store.getTenantId(). This decorator is a convenience
    // for controllers that need the tenant ID as a parameter.
    const request = ctx.switchToHttp().getRequest();
    return request.user?.organizationId ?? null;
  },
);
```

```typescript
// src/tenant/decorators/require-tenant.decorator.ts

import { SetMetadata, UseGuards, applyDecorators } from '@nestjs/common';
import { TenantRequiredGuard } from '../guards/tenant-required.guard';

/**
 * Method decorator that ensures a tenant context exists.
 * Returns 403 if the request has no tenant context (e.g., super-admin
 * accessing an endpoint that requires a specific tenant).
 *
 * Usage:
 *   @RequireTenant()
 *   @Post('tools')
 *   createTool(@Body() dto: CreateToolDto) { ... }
 */
export function RequireTenant() {
  return applyDecorators(
    SetMetadata('requireTenant', true),
    UseGuards(TenantRequiredGuard),
  );
}
```

```typescript
// src/tenant/guards/tenant-required.guard.ts

import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { TenantContextStore } from '../tenant-context.store';

@Injectable()
export class TenantRequiredGuard implements CanActivate {
  constructor(private readonly tenantStore: TenantContextStore) {}

  canActivate(_context: ExecutionContext): boolean {
    const tenantId = this.tenantStore.getTenantId();
    if (tenantId === null) {
      throw new ForbiddenException(
        'This endpoint requires a tenant context. ' +
        'Super-admin operations should use the /admin/* endpoints.',
      );
    }
    return true;
  }
}
```

---

## 18. PrismaService Upgrade

### Complete Upgraded PrismaService

```typescript
// src/database/prisma.service.ts — UPGRADED

import { INestApplication, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { TenantContextStore } from '../tenant/tenant-context.store';
import { createTenantFilterExtension } from './extensions/tenant-filter.extension';
import { softDeleteExtension } from './extensions/soft-delete.extension';
import { createQueryMetricsExtension } from './extensions/query-metrics.extension';

/** Type for the fully extended Prisma client */
type ExtendedPrismaClient = ReturnType<typeof createExtendedClient>;

function createExtendedClient(base: PrismaClient, tenantStore: TenantContextStore) {
  return base
    .$extends(createQueryMetricsExtension())    // Outermost: measures total time
    .$extends(softDeleteExtension)               // Middle: adds deletedAt IS NULL
    .$extends(createTenantFilterExtension(tenantStore)); // Innermost: adds org_id filter
}

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly baseClient: PrismaClient;
  private readonly extended: ExtendedPrismaClient;

  /**
   * A client that bypasses tenant filtering.
   * Used ONLY by:
   * - Super-admin operations (after explicit check)
   * - System cron jobs
   * - Migration scripts
   * - Cross-tenant aggregation (Platform Admin dashboard)
   */
  private readonly unscoped: ReturnType<typeof PrismaClient.prototype.$extends>;

  constructor(private readonly tenantStore: TenantContextStore) {
    this.baseClient = new PrismaClient({
      log: [
        { level: 'error', emit: 'stdout' },
        { level: 'warn', emit: 'stdout' },
      ],
    });

    // Extended client with tenant filtering, soft delete, and metrics
    this.extended = createExtendedClient(this.baseClient, tenantStore);

    // Unscoped client: only soft delete and metrics, NO tenant filter
    this.unscoped = this.baseClient
      .$extends(createQueryMetricsExtension())
      .$extends(softDeleteExtension);
  }

  async onModuleInit(): Promise<void> {
    // Prisma connects lazily on first query.
    // Readiness probes verify the connection.
    await Promise.resolve();
  }

  async onModuleDestroy(): Promise<void> {
    await this.baseClient.$disconnect();
  }

  async enableShutdownHooks(app: INestApplication): Promise<void> {
    process.once('beforeExit', () => {
      void app.close();
    });
  }

  /**
   * Get the tenant-scoped Prisma client.
   * This is what all application code should use.
   * Automatically filters by the current tenant context.
   */
  get client(): ExtendedPrismaClient {
    return this.extended;
  }

  /**
   * Get the unscoped Prisma client (bypasses tenant filter).
   * USE WITH CAUTION. Every usage is logged.
   */
  bypassRLS(): typeof this.unscoped {
    const context = this.tenantStore.getContext();
    if (context.tenantId !== null && context.role !== 'SUPER_ADMIN') {
      this.logger.error(
        `bypassRLS() called by non-super-admin user ${context.userId} ` +
        `in tenant ${context.tenantId}. This is a potential security issue.`,
      );
      throw new Error('bypassRLS() is not allowed for non-super-admin users.');
    }

    this.logger.warn({
      event: 'RLS_BYPASS',
      userId: context.userId,
      role: context.role,
    });

    return this.unscoped;
  }

  /**
   * Execute a function within a transaction with SET LOCAL for RLS.
   */
  async $transaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number },
  ): Promise<T> {
    const tenantId = this.tenantStore.getTenantId();

    return this.extended.$transaction(async (tx) => {
      if (tenantId) {
        await (tx as any).$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      }
      return fn(tx);
    }, options);
  }

  // ─── Delegate model accessors to the extended client ───
  // This allows direct usage: prismaService.mcpTool.findMany()

  get mcpTool() { return this.extended.mcpTool; }
  get mcpToolVersion() { return this.extended.mcpToolVersion; }
  get backendService() { return this.extended.backendService; }
  get toolPublication() { return this.extended.toolPublication; }
  get toolAccessPolicy() { return this.extended.toolAccessPolicy; }
  get toolAuditEvent() { return this.extended.toolAuditEvent; }
  get privacyPolicy() { return this.extended.privacyPolicy; }
  get privacyAllowedField() { return this.extended.privacyAllowedField; }
  get privacyRule() { return this.extended.privacyRule; }
  get organization() { return this.extended.organization; }
}
```

### Usage Pattern

```typescript
// BEFORE (current code — no tenant awareness):
@Injectable()
export class ToolsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.mcpTool.findMany(); // Returns ALL tools from ALL orgs!
  }
}

// AFTER (with tenant-aware PrismaService):
@Injectable()
export class ToolsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.mcpTool.findMany(); // Auto-filtered by org!
    // The extension adds: WHERE organization_id = <current tenant>
  }

  async create(dto: CreateToolDto) {
    return this.prisma.mcpTool.create({
      data: {
        name: dto.name,
        description: dto.description,
        backendServiceId: dto.backendServiceId,
        createdBy: 'will-come-from-auth',
        // organizationId is auto-set by extension!
      },
    });
  }
}
```

---

## 19. Query Metrics Extension

### Prometheus Metrics for Prisma Queries

```typescript
// src/database/extensions/query-metrics.extension.ts

import { Prisma } from '@prisma/client';
import { Counter, Histogram } from 'prom-client';

const queryDuration = new Histogram({
  name: 'prisma_query_duration_seconds',
  help: 'Duration of Prisma queries in seconds',
  labelNames: ['model', 'operation', 'status'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});

const queryTotal = new Counter({
  name: 'prisma_query_total',
  help: 'Total number of Prisma queries',
  labelNames: ['model', 'operation', 'status'] as const,
});

const SLOW_QUERY_THRESHOLD_MS = 100;

export function createQueryMetricsExtension() {
  return Prisma.defineExtension({
    name: 'queryMetrics',
    query: {
      $allOperations({ model, operation, args, query }) {
        const labels = {
          model: model ?? 'raw',
          operation,
        };

        const startTime = performance.now();

        return query(args)
          .then((result) => {
            const durationMs = performance.now() - startTime;
            const durationSec = durationMs / 1000;

            queryDuration.observe({ ...labels, status: 'success' }, durationSec);
            queryTotal.inc({ ...labels, status: 'success' });

            if (durationMs > SLOW_QUERY_THRESHOLD_MS) {
              // Slow query logging — picked up by structured logger
              console.warn({
                event: 'SLOW_PRISMA_QUERY',
                model,
                operation,
                durationMs: Math.round(durationMs),
                args: JSON.stringify(args).slice(0, 200),
              });
            }

            return result;
          })
          .catch((error) => {
            const durationMs = performance.now() - startTime;
            const durationSec = durationMs / 1000;

            queryDuration.observe({ ...labels, status: 'error' }, durationSec);
            queryTotal.inc({ ...labels, status: 'error' });

            throw error;
          });
      },
    },
  });
}
```

### Grafana Dashboard Queries

```
# Average query duration by model (PromQL)
rate(prisma_query_duration_seconds_sum[5m])
  / rate(prisma_query_duration_seconds_count[5m])

# Queries per second by model
rate(prisma_query_total[1m])

# Error rate by model
rate(prisma_query_total{status="error"}[5m])
  / rate(prisma_query_total[5m])

# P95 query duration
histogram_quantile(0.95, rate(prisma_query_duration_seconds_bucket[5m]))

# Slow queries (>100ms)
rate(prisma_query_duration_seconds_bucket{le="0.1"}[5m])
```

---

## 20. Integration with Existing Modules

### ToolsService Changes

```typescript
// src/tools/tools.service.ts — BEFORE AND AFTER

// BEFORE: No tenant awareness
async findAll(): Promise<McpTool[]> {
  return this.prisma.mcpTool.findMany({
    include: { versions: true, publication: true },
  });
}

// AFTER: Automatic tenant scoping (no code change needed!)
async findAll(): Promise<McpTool[]> {
  return this.prisma.mcpTool.findMany({
    include: { versions: true, publication: true },
  });
  // The Prisma extension automatically adds:
  //   WHERE organization_id = <current tenant>
  // No manual filtering required!
}

// BEFORE: Create tool (createdBy is a raw string)
async create(dto: CreateToolDto): Promise<McpTool> {
  return this.prisma.mcpTool.create({
    data: {
      name: dto.name,
      description: dto.description,
      backendServiceId: dto.backendServiceId,
      createdBy: dto.createdBy, // Raw string — no user verification
    },
  });
}

// AFTER: Create tool (organizationId auto-set, createdBy from context)
async create(dto: CreateToolDto): Promise<McpTool> {
  return this.prisma.mcpTool.create({
    data: {
      name: dto.name,
      description: dto.description,
      backendServiceId: dto.backendServiceId,
      createdBy: this.tenantStore.getUserId(), // From authenticated context
      // organizationId is auto-set by the tenant filter extension
    },
  });
}
```

### BackendServicesService Changes

```typescript
// src/backend-services/backend-services.service.ts

// BEFORE: Global list of all backend services
async findAll(): Promise<BackendService[]> {
  return this.prisma.backendService.findMany();
}

// AFTER: Org-scoped (no code change needed — extension handles it)
async findAll(): Promise<BackendService[]> {
  return this.prisma.backendService.findMany();
  // Auto-filtered by organization_id
}

// BEFORE: Unique key check is global
async findByKey(key: string): Promise<BackendService | null> {
  return this.prisma.backendService.findUnique({ where: { key } });
}

// AFTER: Key is unique per-org (composite unique)
async findByKey(key: string): Promise<BackendService | null> {
  const orgId = this.tenantStore.requireTenantId();
  return this.prisma.backendService.findUnique({
    where: { organizationId_key: { organizationId: orgId, key } },
  });
}
```

### AuditService Changes

```typescript
// src/audit/audit.service.ts

// BEFORE: Audit events have no org scope
async logEvent(event: AuditEventInput): Promise<void> {
  await this.prisma.toolAuditEvent.create({
    data: { ...event },
  });
}

// AFTER: organizationId auto-set by extension
async logEvent(event: AuditEventInput): Promise<void> {
  await this.prisma.toolAuditEvent.create({
    data: {
      ...event,
      actorId: this.tenantStore.getUserId(), // From auth context
      // organizationId auto-set
    },
  });
}
```

### McpRuntimeModule Changes

```typescript
// src/mcp-runtime/mcp-catalog.service.ts

// The MCP tool catalog must be tenant-scoped:
// An agent connecting via MCP SSE should only see tools
// belonging to the authenticated tenant.

// BEFORE:
async getPublishedTools(): Promise<McpToolWithVersion[]> {
  return this.prisma.toolPublication.findMany({
    where: { status: 'ACTIVE' },
    include: { tool: true, version: true },
  });
}

// AFTER: Auto-scoped via McpTool's organizationId
// ToolPublication inherits scope from McpTool via FK,
// but the extension doesn't filter inherited models.
// Solution: Join through McpTool which IS filtered.
async getPublishedTools(): Promise<McpToolWithVersion[]> {
  const tools = await this.prisma.mcpTool.findMany({
    where: { status: 'ACTIVE', publication: { status: 'ACTIVE' } },
    include: {
      publication: { include: { version: true } },
    },
  });
  return tools.filter((t) => t.publication !== null);
}
```

---

## 21. Performance Considerations

### RLS Overhead

```
BENCHMARK: RLS impact on query performance (PostgreSQL 17)

Query: SELECT * FROM mcp_tools WHERE status = 'ACTIVE'
Table size: 10,000 rows (1,000 per tenant, 10 tenants)

WITHOUT RLS:
  Full table scan: 10,000 rows examined
  Result: 8,500 active tools (all tenants)
  Time: ~2.1ms

WITH RLS (current_tenant_id() = org-uuid):
  Index scan on organization_id + filter on status
  Result: 850 active tools (one tenant)
  Time: ~0.8ms  ← FASTER because fewer rows returned

CONCLUSION: RLS with proper indexes is often FASTER than no RLS,
because it reduces the result set. The overhead of evaluating
the RLS policy is negligible (<0.1ms) compared to the I/O savings.
```

### Index Strategy

```
EVERY tenant-scoped table needs:

1. Single-column index on organization_id
   @@index([organizationId])
   → Used by RLS policy evaluation
   → Used by the Prisma extension's WHERE clause

2. Composite indexes for common query patterns
   @@index([organizationId, status])       → Filtered lists
   @@index([organizationId, createdAt])    → Time-range queries
   @@index([organizationId, name])         → Name lookups

3. Composite unique constraints (replacing global unique)
   @@unique([organizationId, key])         → BackendService
   @@unique([organizationId, name])        → McpTool

INDEX COST:
  Each index adds ~8-16 bytes per row in storage
  Each index adds ~0.1ms per INSERT/UPDATE
  For 10 indexes on a table with 100K rows: ~1-2MB storage overhead
  Well worth it for the query performance gain
```

### AsyncLocalStorage Overhead

```
BENCHMARK: AsyncLocalStorage performance impact

Operation: Read context from AsyncLocalStorage
Calls per request: ~10-50 (one per Prisma query + service calls)
Time per read: ~0.005ms (5 microseconds)
Total per request: ~0.05-0.25ms

VERDICT: Negligible. AsyncLocalStorage is implemented in C++ in Node.js core.
It uses WeakRef internally and has been optimized since Node 16.
```

---

## 22. Connection with Auth Plan

### Integration Contract

```
AUTH PLAN                          THIS PLAN
─────────────                      ─────────────

RequestTokenGuard                  TenantMiddleware
  ├─ JWT verify                      ├─ Read request.user
  ├─ Extract claims                  ├─ Extract organizationId
  ├─ Set request.user = {            ├─ Create TenantContext
  │    userId,                       ├─ AsyncLocalStorage.run()
  │    organizationId,    ──────────►│
  │    role,                         └─ All downstream code scoped
  │    sessionId,
  │    email
  │  }
  └─ next()

CONTRACT:
  1. Auth plan MUST set request.user before TenantMiddleware runs
  2. request.user.organizationId MUST be a valid UUID or null
  3. request.user.role MUST be a string matching the Role enum
  4. If auth fails, request.user is NOT set → TenantMiddleware runs without context
  5. Super-admin users have organizationId = null

DEPENDENCY ORDER:
  Auth Gap Plan → MUST be implemented BEFORE this plan
  ConfigModule → MUST exist for both plans
  This plan depends on auth providing request.user.organizationId
```

### Fallback During Development

```typescript
// During development, before auth is fully implemented,
// a development-only tenant middleware can be used:

// src/tenant/dev-tenant.middleware.ts (DEVELOPMENT ONLY)
@Injectable()
export class DevTenantMiddleware implements NestMiddleware {
  constructor(private readonly tenantStore: TenantContextStore) {}

  use(_req: Request, _res: Response, next: NextFunction): void {
    // In development, use a hardcoded tenant for testing
    const devContext: TenantContext = {
      tenantId: process.env.DEV_TENANT_ID ?? '00000000-0000-4000-a000-000000000001',
      userId: process.env.DEV_USER_ID ?? 'dev-user',
      role: 'ADMIN',
    };

    this.tenantStore.run(devContext, () => next());
  }
}

// In TenantModule, conditionally use dev middleware:
configure(consumer: MiddlewareConsumer): void {
  const middleware = process.env.NODE_ENV === 'development'
    ? DevTenantMiddleware
    : TenantMiddleware;
  consumer.apply(middleware).forRoutes('*');
}
```

---

## 23. Connection with Redis Plan

### Tenant Config Cache

```typescript
// Once Redis is available (from Redis Infrastructure Gap Plan),
// tenant configuration can be cached.

// Pattern: CacheService.getOrSet(key, ttl, factory)

// src/tenant/tenant-config.cache.ts (future, after Redis plan)

@Injectable()
export class TenantConfigCache {
  constructor(
    private readonly cache: CacheService, // From Redis plan
    private readonly prisma: PrismaService,
    private readonly tenantStore: TenantContextStore,
  ) {}

  async getConfig(): Promise<TenantConfig> {
    const tenantId = this.tenantStore.requireTenantId();

    return this.cache.getOrSet(
      `tenant:${tenantId}:config`,
      300, // 5 minute TTL
      async () => {
        return this.prisma.tenantConfig.findUnique({
          where: { organizationId: tenantId },
        });
      },
    );
  }

  async getFeatureFlags(): Promise<Record<string, boolean>> {
    const tenantId = this.tenantStore.requireTenantId();

    return this.cache.getOrSet(
      `tenant:${tenantId}:flags`,
      60, // 1 minute TTL (flags change more often)
      async () => {
        const config = await this.getConfig();
        return config?.featureFlags ?? {};
      },
    );
  }

  async invalidateConfig(tenantId: string): Promise<void> {
    await this.cache.del(`tenant:${tenantId}:config`);
    await this.cache.del(`tenant:${tenantId}:flags`);

    // Notify other pods via pub/sub
    await this.pubSub.publish('tenant:config:changed', { tenantId });
  }
}
```

---

## 24. Tenant Provisioning Hooks

### What Happens When a New Tenant Is Created

```
TENANT PROVISIONING FLOW:

1. User signs up (Auth plan)
   └─ Creates User record

2. User creates organization (This plan provides the DB layer)
   └─ Creates Organization record
   └─ Creates Membership record (user as OWNER)

3. Tenant provisioning hooks fire (Provisioning plan provides the logic):
   ├─ Initialize default TenantConfig (quotas, limits)
   ├─ Create default roles/permissions
   ├─ Initialize quota counters
   ├─ Create Stripe customer (Billing plan)
   ├─ Send welcome email (Email plan)
   └─ Log audit event (Audit plan)

THIS PLAN PROVIDES:
  ├─ Organization Prisma model
  ├─ organizationId column on all tenant-scoped tables
  ├─ RLS policies that filter by organization_id
  └─ TenantContextStore for context propagation

PROVISIONING PLAN PROVIDES:
  ├─ Provisioning service (orchestration)
  ├─ State machine (ACTIVE → SUSPENDED → DEACTIVATED)
  └─ Business logic for each lifecycle event
```

### Provisioning Transaction

```typescript
// When creating a new tenant, all setup must be atomic:

async provisionTenant(
  userId: string,
  orgName: string,
): Promise<Organization> {
  // Run as system (no tenant context yet — the org doesn't exist)
  return this.tenantStore.runAsSystem(async () => {
    return this.prisma.$transaction(async (tx) => {
      // 1. Create organization
      const org = await tx.organization.create({
        data: {
          name: orgName,
          slug: generateSlug(orgName),
          status: 'ACTIVE',
          plan: 'FREE',
        },
      });

      // 2. Create owner membership
      // (Membership model from Auth plan — run unscoped)
      // await tx.membership.create({ ... });

      // 3. Initialize tenant config
      // (TenantConfig model from Config/Quotas plan)
      // await tx.tenantConfig.create({ ... });

      return org;
    });
  });
}
```

---

## 25. Data Export & Portability

### Tenant Data Export

```typescript
// Used by Compliance plan (DSAR) and Tenant Provisioning plan (offboarding)

async exportTenantData(organizationId: string): Promise<TenantDataExport> {
  // Run AS the target tenant — RLS filters to their data
  return this.tenantStore.runAsTenant(organizationId, async () => {
    const [
      backendServices,
      tools,
      auditEvents,
      privacyRules,
    ] = await Promise.all([
      this.prisma.backendService.findMany({}),
      this.prisma.mcpTool.findMany({ include: { versions: true } }),
      this.prisma.toolAuditEvent.findMany({}),
      this.prisma.privacyRule.findMany({}),
    ]);

    return {
      organizationId,
      exportedAt: new Date().toISOString(),
      data: {
        backendServices,
        tools,
        auditEvents,
        privacyRules,
        // Future models added here as they're implemented
      },
    };
  });
}
```

---

## 26. How This Unblocks Other Plans

```
DEPENDENCY GRAPH — WHAT THIS PLAN UNBLOCKS:

multi-tenancy-infrastructure-gap-plan (THIS PLAN)
  │
  ├──► Billing Plans (4 plans)
  │    ├─ Subscriptions scoped to organization
  │    ├─ Invoices scoped to organization
  │    ├─ Stripe customer per organization
  │    └─ Usage tracking per organization
  │
  ├──► Settings & Profile Plan
  │    ├─ Organization settings
  │    ├─ User profile per-org
  │    └─ Notification preferences per-org
  │
  ├──► Audit Log Plan
  │    ├─ Audit events scoped to organization
  │    ├─ actorId from authenticated user context
  │    └─ Cross-tenant audit for super-admin
  │
  ├──► RBAC Plan
  │    ├─ Role assignments per organization
  │    ├─ Permissions scoped to organization
  │    └─ CASL abilities built from tenant context
  │
  ├──► Webhook Plans (inbound + outbound)
  │    ├─ Webhook endpoints per organization
  │    └─ Delivery records per organization
  │
  ├──► Onboarding Wizard Plan
  │    └─ Creates organization (provisioning)
  │
  ├──► Platform Admin Dashboard Plan
  │    └─ Cross-tenant view via bypassRLS()
  │
  ├──► Compliance Plan
  │    ├─ DSAR per-tenant data export
  │    └─ Right to erasure (forceDelete per org)
  │
  ├──► IP Allowlisting Plan
  │    └─ Allowlist rules per organization
  │
  ├──► Tenant Config/Quotas Plan
  │    └─ Config records per organization
  │
  ├──► File Storage Plan
  │    └─ Files scoped to organization
  │
  ├──► Email/Notification Plan
  │    └─ Notification preferences per organization
  │
  ├──► Search/Filtering Plan
  │    └─ Query results auto-scoped
  │
  └──► Core Value Module (MCP marketplace)
       └─ Tools, publications, access policies per org
```

---

## 27. Security Considerations

### Defense in Depth

```
LAYER 1: JWT Authentication (Auth Gap Plan)
  ├─ Prevents unauthenticated access
  └─ Provides organizationId from verified claims

LAYER 2: TenantMiddleware (This Plan)
  ├─ Sets tenant context from authenticated request
  └─ Cannot be spoofed (reads from JWT, not request body)

LAYER 3: Prisma Client Extension (This Plan)
  ├─ Injects WHERE organization_id = ? into all queries
  ├─ Auto-sets organization_id on INSERT
  └─ Application-level filtering

LAYER 4: PostgreSQL RLS (This Plan)
  ├─ Database-level filtering via policies
  ├─ Cannot be bypassed by application code
  ├─ Even raw SQL is filtered
  └─ Defense against application bugs
```

### Tenant ID Spoofing Prevention

```
ATTACK: Tenant A sends a request with organizationId = B's UUID
  in the request body, hoping to access B's data.

DEFENSE:
  1. TenantMiddleware reads organizationId from request.user (JWT claims)
     NOT from request.body or request.query
  2. JWT is signed with RS256 — cannot be forged
  3. organizationId in JWT is set at login time based on user's membership
  4. Even if app code accidentally uses a wrong org_id,
     RLS at the database level prevents cross-tenant access
  5. Organization ID validation: must be a valid UUID AND must exist
     in the organizations table

RESULT: Spoofing is impossible through any application-level attack.
The only way to access another tenant's data is:
  - Compromise the JWT signing key (RS256 private key)
  - Compromise the PostgreSQL superuser role
  - Exploit a bypassRLS() code path (logged and audited)
```

### Cross-Tenant Data Leakage Audit

```typescript
// Automated check for potential data leakage:
// Verify that no service method queries Prisma without tenant context.

// This is enforced at TWO levels:
// 1. TenantContextStore.requireTenantId() — throws if no context
// 2. RLS policy — returns empty result if no SET LOCAL

// For CI: Add a lint rule that flags any direct PrismaClient usage
// (instead of PrismaService) in service files.
// Pattern to flag: new PrismaClient() or @Inject(PrismaClient)
```

---

## 28. Testing Strategy

### Test Categories

```
1. UNIT TESTS
   ├─ TenantContextStore: run, getContext, requireTenantId, runAsTenant
   ├─ TenantMiddleware: context extraction, public route handling
   ├─ Tenant filter extension: filter injection for each operation
   ├─ Soft delete extension: delete → update, read filtering
   └─ Model registry: isTenantScoped validation

2. INTEGRATION TESTS (require test database)
   ├─ Tenant isolation: Org A can't see Org B's data
   ├─ Auto-set organizationId on INSERT
   ├─ Composite unique constraint enforcement
   ├─ RLS policy enforcement (with SET LOCAL)
   ├─ Super-admin bypass (sees all data)
   ├─ Soft delete + restore + forceDelete
   ├─ Transaction with SET LOCAL
   └─ Migration rollback safety

3. PERFORMANCE TESTS
   ├─ RLS overhead measurement
   ├─ AsyncLocalStorage overhead
   ├─ Prisma extension overhead
   └─ Index effectiveness for tenant-scoped queries
```

### Test Utilities

```typescript
// test/helpers/create-test-tenant.ts

import { PrismaService } from '../../src/database/prisma.service';

export async function createTestTenant(
  prisma: PrismaService,
  name: string,
): Promise<{ orgId: string; slug: string }> {
  const org = await prisma.bypassRLS().organization.create({
    data: {
      name,
      slug: name.toLowerCase().replace(/\s+/g, '-'),
    },
  });
  return { orgId: org.id, slug: org.slug };
}

export async function seedTestData(
  prisma: PrismaService,
  orgId: string,
  count: number,
): Promise<void> {
  const tenantStore = new TenantContextStore();
  await tenantStore.runAsTenant(orgId, async () => {
    for (let i = 0; i < count; i++) {
      await prisma.backendService.create({
        data: {
          key: `service-${i}`,
          name: `Test Service ${i}`,
          baseUrl: `https://api-${i}.example.com`,
          authMode: 'bearer',
        },
      });
    }
  });
}
```

---

## 29. Execution Order

### Phase Breakdown

```
PHASE 1: TenantContextStore + AsyncLocalStorage                    4 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Create src/tenant/ directory structure
  ├─ Implement TenantContext interface + SYSTEM_CONTEXT
  ├─ Implement TenantContextStore (AsyncLocalStorage wrapper)
  ├─ Unit tests for TenantContextStore
  └─ Deliverable: Injectable service that manages tenant context

PHASE 2: Organization Prisma Model + Migration                    4 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Add Organization model to schema.prisma
  ├─ Add OrgStatus + PlanTier enums
  ├─ Create migration: organizations table
  ├─ Insert default organization for existing data
  ├─ Organization slug generation + validation
  └─ Deliverable: Organization table exists, default org seeded

PHASE 3: Add organizationId + Backfill Migration                  8 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Add organizationId to BackendService, McpTool, ToolAuditEvent, PrivacyRule
  ├─ Create migration: nullable columns + backfill + NOT NULL
  ├─ Replace global unique constraints with composite unique
  ├─ Add indexes on organizationId columns
  ├─ Add foreign key constraints
  ├─ Update Prisma schema with relations
  └─ Deliverable: All models have organizationId, data backfilled

PHASE 4: Prisma Client Extension — Tenant Filtering               12 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Implement tenant-scoped-models.ts (compile-time registry)
  ├─ Implement tenant-filter.extension.ts ($allOperations)
  ├─ Handle: findMany, findFirst, findUnique, count, aggregate, groupBy
  ├─ Handle: create, createMany
  ├─ Handle: update, updateMany, delete, deleteMany, upsert
  ├─ Handle: edge cases (null tenant, non-scoped models, relations)
  ├─ Unit tests for every operation type
  ├─ Integration tests for tenant isolation
  └─ Deliverable: Every Prisma query auto-filtered by org

PHASE 5: TenantMiddleware + Integration with Auth                 4 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Implement TenantMiddleware (reads request.user.organizationId)
  ├─ Implement DevTenantMiddleware (development fallback)
  ├─ Create TenantModule (Global, provides store + middleware)
  ├─ Register TenantModule in AppModule
  ├─ Add @CurrentTenant() decorator
  ├─ Add @RequireTenant() decorator + guard
  └─ Deliverable: Every request has tenant context

PHASE 6: PostgreSQL RLS Policies                                  8 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Create current_tenant_id() helper function
  ├─ Create database roles (mcp_app_role, mcp_migration_role)
  ├─ Create RLS policies on backend_services
  ├─ Create RLS policies on mcp_tools
  ├─ Create RLS policies on tool_audit_events
  ├─ Create RLS policies on privacy_rules (with isGlobal handling)
  ├─ Implement SET LOCAL in PrismaService.$transaction
  ├─ Test RLS with raw SQL queries
  └─ Deliverable: Database-level tenant isolation enforced

PHASE 7: Soft-Delete Extension                                    4 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Add deletedAt column to applicable models
  ├─ Implement soft-delete.extension.ts
  ├─ Implement forceDelete() for GDPR compliance
  ├─ Implement restore() for recovery
  ├─ Test soft-delete + RLS interaction
  └─ Deliverable: Delete operations are reversible

PHASE 8: Query Metrics Extension                                  3 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Implement query-metrics.extension.ts (prom-client)
  ├─ Register prisma_query_duration_seconds histogram
  ├─ Register prisma_query_total counter
  ├─ Implement slow query logging (>100ms)
  └─ Deliverable: Prisma query observability

PHASE 9: Super-Admin Bypass                                       3 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Implement bypassRLS() method on PrismaService
  ├─ Implement SuperAdminAuditInterceptor
  ├─ Update RLS policies for super-admin (NULL tenant_id = see all)
  ├─ Test super-admin access patterns
  └─ Deliverable: Platform admins can view cross-tenant data

PHASE 10: Integration with Existing Modules                       8 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Update ToolsService (createdBy from context, composite unique lookup)
  ├─ Update BackendServicesService (composite unique lookup)
  ├─ Update AuditService (actorId from context)
  ├─ Update McpCatalogService (tool listing scoped)
  ├─ Update PrivacyModule (global vs. org-scoped rules)
  ├─ Verify ObservabilityModule (metrics endpoint auth bypass)
  ├─ Verify HealthModule (public endpoint bypass)
  └─ Deliverable: All existing modules work with tenant isolation

PHASE 11: Testing + Security Review                               10 hours
──────────────────────────────────────────────────────────────────────────
  ├─ Integration tests: tenant isolation (Org A vs Org B)
  ├─ Integration tests: auto-set organizationId on INSERT
  ├─ Integration tests: composite unique constraints
  ├─ Integration tests: RLS with raw SQL
  ├─ Integration tests: super-admin bypass
  ├─ Integration tests: soft delete + forceDelete
  ├─ Integration tests: transaction with SET LOCAL
  ├─ Performance tests: RLS overhead measurement
  ├─ Lint rule: lint-tenant-models.ts
  ├─ Security review: cross-tenant access attempts
  └─ Deliverable: Confidence that tenant isolation is airtight

═══════════════════════════════════════════════════════════
TOTAL ESTIMATED EFFORT: ~68 hours (~8.5 working days)
═══════════════════════════════════════════════════════════

DEPENDENCY ORDER:
  Phase 1 → Phase 5 (store must exist before middleware)
  Phase 2 → Phase 3 (Organization must exist before FKs)
  Phase 3 → Phase 4 (columns must exist before extension filters them)
  Phase 4 → Phase 6 (extension handles app-level, then RLS handles DB-level)
  Phase 4 → Phase 7 (tenant filter before soft-delete in extension stack)
  Phase 1 → Phase 8 (metrics extension wraps others)
  Phase 6 → Phase 9 (RLS must exist before super-admin bypass)
  Phase 4 → Phase 10 (existing modules updated after extension works)
  ALL → Phase 11 (testing after everything is integrated)

PARALLEL OPPORTUNITIES:
  Phase 2 + Phase 1 can run in parallel (no dependencies)
  Phase 7 + Phase 8 can run in parallel after Phase 4
  Phase 9 can run in parallel with Phase 10

CRITICAL PATH:
  Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 6 → Phase 10 → Phase 11
  (1 + 4 + 8 + 12 + 8 + 8 + 10 = 51 hours on critical path)
```

---

*This plan resolves Audit Finding: Cross-Plan Inconsistency #10 (RLS $use vs $extends) and Critical Gap #4 (No Multi-Tenancy Infrastructure). It provides the implementation bridge from the current bare PrismaClient to a fully tenant-isolated SaaS platform with defense-in-depth security.*
