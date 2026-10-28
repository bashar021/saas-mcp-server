# Multi-Tenancy Module 1 — Tenant Context Resolution (The Request Pipeline)

## Execution amendment — 2026-10-26

- **Plan ID / stage:** CTX / C; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** TENANT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own request/session/job context adapters using the single TENANT store.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Headers, subdomains and paths select an organization only after identity membership validation; cross-service headers require authenticated service trust.
- **Acceptance gate:** Forged tenant headers and inactive memberships fail; AsyncLocalStorage is isolated under parallel requests and streaming disconnects.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: How every request acquires, carries, and enforces tenant context from ingress to database  
> **Depends on**: TENANT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · AsyncLocalStorage · Redis · Express

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Tenant Resolution — The Central Problem](#2-tenant-resolution--the-central-problem)
3. [Resolution Strategies — How to Identify the Tenant](#3-resolution-strategies--how-to-identify-the-tenant)
4. [Request Lifecycle — Full Pipeline](#4-request-lifecycle--full-pipeline)
5. [TenantContext Object — Shape and Contract](#5-tenantcontext-object--shape-and-contract)
6. [AsyncLocalStorage — The Propagation Mechanism](#6-asynclocalstorage--the-propagation-mechanism)
7. [TenantMiddleware — First Touch](#7-tenantmiddleware--first-touch)
8. [Tenant Resolution Service — Strategy Pattern](#8-tenant-resolution-service--strategy-pattern)
9. [JWT-Based Resolution (Primary)](#9-jwt-based-resolution-primary)
10. [API Key-Based Resolution](#10-api-key-based-resolution)
11. [Slug-Based Resolution (Subdomain & Path)](#11-slug-based-resolution-subdomain--path)
12. [MCP Session-Based Resolution](#12-mcp-session-based-resolution)
13. [Tenant Validation & Status Check](#13-tenant-validation--status-check)
14. [Propagation to Guards, Services, and Prisma](#14-propagation-to-guards-services-and-prisma)
15. [Prisma Tenant Extension — Automatic Query Scoping](#15-prisma-tenant-extension--automatic-query-scoping)
16. [Cross-Service Propagation (NestJS → Python Agentic-AI)](#16-cross-service-propagation-nestjs--python-agentic-ai)
17. [Multi-Org Users — Org Switching](#17-multi-org-users--org-switching)
18. [Tenant Context in Background Jobs & Queues](#18-tenant-context-in-background-jobs--queues)
19. [Tenant Context in WebSocket / SSE Streams](#19-tenant-context-in-websocket--sse-streams)
20. [Tenant Caching Strategy (Redis)](#20-tenant-caching-strategy-redis)
21. [Error Handling — What Happens When Resolution Fails](#21-error-handling--what-happens-when-resolution-fails)
22. [Security Threat Model — Tenant Context Specific](#22-security-threat-model--tenant-context-specific)
23. [Observability — Tenant in Logs, Metrics, Traces](#23-observability--tenant-in-logs-metrics-traces)
24. [Testing Strategy](#24-testing-strategy)
25. [Performance Analysis](#25-performance-analysis)
26. [Migration from Current State](#26-migration-from-current-state)
27. [NestJS Module Architecture — Code-Level Detail](#27-nestjs-module-architecture--code-level-detail)
28. [Execution Order](#28-execution-order)

---

## 1. Why This Module Exists

### Current State — No Tenant Context

```
Today's request flow:

  HTTP Request
    → CorrelationIdMiddleware (assigns X-Correlation-Id)
    → RequestTokenGuard (extracts bearer string — no decode, no org)
    → Controller
    → Service
    → Prisma → PostgreSQL (queries ALL rows, no tenant filter)

  PROBLEMS:
  ├─ No concept of "which organization does this request belong to?"
  ├─ Every query returns data from ALL organizations
  ├─ A tool created by Org A is visible to Org B
  ├─ Backend service credentials for Org A are readable by Org B
  ├─ Privacy rules for Org A apply globally
  ├─ Audit logs for Org A are readable by Org B
  └─ A single compromised token exposes EVERY customer's data
```

### What This Module Delivers

```
After implementation:

  HTTP Request
    → CorrelationIdMiddleware (assigns X-Correlation-Id)
    → TenantMiddleware (resolves org from JWT/API key/slug)
    │  ├─ Creates TenantContext { organizationId, orgSlug, orgPlan, orgStatus }
    │  └─ Stores in AsyncLocalStorage (available everywhere, no prop-drilling)
    → AuthGuard (verifies token, attaches user to request)
    → RolesGuard + PermissionsGuard (check permissions within tenant)
    → Controller
    → Service (can read TenantContext from anywhere)
    → Prisma Tenant Extension (auto-injects WHERE organizationId = X)
    → PostgreSQL + RLS (defense-in-depth: DB enforces tenant filter too)

  RESULT:
  ├─ Every query is automatically scoped to the tenant
  ├─ Services don't pass organizationId manually — it's implicit
  ├─ Org A CANNOT see Org B's data even with a code bug
  ├─ Logs, metrics, and traces include tenant context
  ├─ Background jobs carry tenant context via explicit injection
  └─ Python agentic-ai service receives tenant context via headers
```

### How Top Companies Solve This

| Company | Tenant Resolution | Propagation | Enforcement |
|---------|------------------|-------------|-------------|
| **Shopify** | Subdomain (store.myshopify.com) | Thread-local (Ruby) | ActiveRecord default_scope |
| **Salesforce** | URL path (/orgId/...) + session | ThreadLocal (Java) | Custom ORM middleware |
| **Slack** | Workspace ID in JWT claims | Context object (Go) | SQL query wrapper |
| **GitHub** | Org slug in URL path | RequestStore (Ruby) | Repository scope |
| **Stripe** | API key → account mapping | Context (Go) | Query-level account filter |
| **Datadog** | Org ID in JWT claims | AsyncLocalStorage (Node) | Query interceptor |
| **Us** | JWT claims + API key + slug | AsyncLocalStorage (Node) | Prisma extension + RLS |

---

## 2. Tenant Resolution — The Central Problem

### What "Tenant Resolution" Means

```
DEFINITION:
  Tenant resolution is the process of determining WHICH ORGANIZATION
  a request belongs to, as early as possible in the request pipeline,
  and making that information available to every layer that needs it.

THE THREE QUESTIONS:
  1. WHO is making this request?      → User ID (from JWT sub claim)
  2. WHICH ORG are they acting in?    → Org ID (from JWT orgId claim)
  3. IS THAT ORG VALID AND ACTIVE?    → Org status check (DB/cache)
```

### Why This Is Hard

```
CHALLENGE 1: Users belong to MULTIPLE organizations
├─ User "alice@example.com" is OWNER of Org A and MEMBER of Org B
├─ When Alice makes a request, which org does it target?
├─ Answer: the org encoded in her JWT's orgId claim (set at login/org-switch)
└─ She can switch orgs, which issues a new access token with different orgId

CHALLENGE 2: Multiple resolution strategies
├─ JWT user: orgId from JWT claims
├─ API key: orgId from API key's DB record
├─ MCP protocol: Mcp-Session-Id maps to a session with orgId
├─ Public endpoints: no tenant (health, docs, JWKS)
├─ Subdomain: org.mcpplatform.com → resolve slug to orgId
└─ All these MUST converge to the same TenantContext shape

CHALLENGE 3: Context must survive async boundaries
├─ NestJS uses async/await everywhere
├─ Without AsyncLocalStorage, tenant context is lost across awaits
├─ Prisma queries in deeply nested services need the tenant
├─ Event handlers, scheduled tasks need tenant context too
└─ Solution: AsyncLocalStorage persists across the full async chain

CHALLENGE 4: Performance
├─ Tenant resolution happens on EVERY request
├─ Must be <1ms (cannot afford DB lookup per request)
├─ Solution: Redis cache for org status/settings (5-min TTL)
│   Fallback: in-memory LRU cache (10-sec TTL) for ultra-hot path
└─ JWT claims already carry orgId — zero-cost extraction for JWT path
```

---

## 3. Resolution Strategies — How to Identify the Tenant

### Strategy Priority Order

```
The TenantResolver tries strategies in order. First match wins.

Priority 1: JWT Claims (most common — human users via browser)
├─ Source: Authorization: Bearer <jwt>
├─ Extract: decode JWT → claims.orgId
├─ Verify: JWT signature already verified by AuthGuard
├─ Cost: O(1) — claim is already decoded
└─ Used by: 90% of requests

Priority 2: API Key (machine-to-machine)
├─ Source: Authorization: Bearer mcp_<key>
├─ Extract: SHA-256(key) → DB lookup → apiKey.organizationId
├─ Verify: key hash match + not expired + not revoked
├─ Cost: ~1ms (DB indexed lookup, cacheable)
└─ Used by: CI/CD, automation, external integrations

Priority 3: MCP Session ID (MCP protocol requests)
├─ Source: Mcp-Session-Id header
├─ Extract: sessionId → Redis/DB lookup → session.organizationId
├─ Verify: session exists and is not expired
├─ Cost: ~0.1ms (Redis lookup)
├─ NOTE: MCP requests also have a Bearer token — JWT takes priority
│        Mcp-Session-Id is used for session binding, not primary resolution
└─ Used by: MCP tool execution from agentic AI

Priority 4: URL Slug (org-specific endpoints)
├─ Source: /orgs/:slug/... or org.mcpplatform.com subdomain
├─ Extract: slug → DB/cache lookup → organization.id
├─ Verify: org exists and is ACTIVE
├─ Cost: ~0.1ms (Redis cache) or ~1ms (DB fallback)
└─ Used by: public org pages, invitation acceptance, SSO login

Priority 5: No Tenant (public endpoints)
├─ Applies to: /health/*, /docs/*, /auth/.well-known/jwks.json,
│              /auth/login, /auth/register, /auth/oauth/*/start
├─ TenantContext is null — services must handle null tenant
└─ Enforced: controllers with @Public() decorator skip tenant resolution
```

### Strategy Selection Logic

```typescript
// src/tenant/strategies/resolution-strategy.interface.ts

export interface TenantResolutionStrategy {
  readonly name: string;
  readonly priority: number;

  /**
   * Attempt to resolve tenant from the request.
   * Returns null if this strategy doesn't apply (next strategy is tried).
   * Throws if strategy applies but resolution fails (e.g., invalid API key).
   */
  resolve(request: Request): Promise<TenantIdentifier | null>;
}

export interface TenantIdentifier {
  organizationId: string;
  source: 'jwt' | 'api_key' | 'mcp_session' | 'slug' | 'none';
}
```

---

## 4. Request Lifecycle — Full Pipeline

### The Complete Request Flow (Every Layer)

```
┌─────────────────────────────────────────────────────────────────────────┐
│  INCOMING HTTP REQUEST                                                   │
│  Headers: Authorization, Mcp-Session-Id, X-Correlation-Id, Host         │
│                                                                         │
│  ① Express Raw Middleware (main.ts)                                     │
│  ├─ Metrics middleware (httpRequestsTotal, httpRequestDurationSeconds)   │
│  └─ Already exists — no changes                                         │
│                                                                         │
│  ② CorrelationIdMiddleware (existing)                                   │
│  ├─ Assigns X-Correlation-Id if not present                             │
│  └─ Already exists — no changes                                         │
│                                                                         │
│  ③ TenantMiddleware (NEW — this module)                                 │
│  ├─ IS endpoint @Public()? → TenantContext = null, continue             │
│  ├─ Try JWT strategy → extract orgId from token claims                  │
│  ├─ Try API Key strategy → lookup orgId from key hash                   │
│  ├─ Try Slug strategy → resolve slug from URL/subdomain                 │
│  ├─ None matched? → 401 Unauthorized                                    │
│  ├─ Validate org: is ACTIVE? is not DELETED? → cached check             │
│  ├─ Build TenantContext object                                          │
│  ├─ Store in AsyncLocalStorage                                          │
│  ├─ Attach to request: request.tenantContext = context                   │
│  └─ Set response header: X-Organization-Id (for debugging)              │
│                                                                         │
│  ④ AuthGuard (Module 3)                                                 │
│  ├─ Verifies JWT signature / API key hash                               │
│  ├─ Attaches request.user = { id, role, orgId, ... }                    │
│  ├─ VALIDATES: request.user.orgId === request.tenantContext.orgId        │
│  │   (prevents token/tenant mismatch attacks)                           │
│  └─ Fails → 401                                                         │
│                                                                         │
│  ⑤ AccountStatusGuard (Module 3)                                       │
│  ├─ Checks user.status === ACTIVE                                       │
│  └─ Fails → 403 "Account suspended"                                     │
│                                                                         │
│  ⑥ RolesGuard + PermissionsGuard (Module 4)                            │
│  ├─ Checks user's role within the resolved tenant                       │
│  └─ Fails → 403 "Insufficient permissions"                              │
│                                                                         │
│  ⑦ Controller Method                                                    │
│  ├─ Can access TenantContext via @Tenant() decorator or injection       │
│  ├─ Can access user via @CurrentUser() decorator                        │
│  └─ Passes through to service layer                                     │
│                                                                         │
│  ⑧ Service Layer                                                        │
│  ├─ Can access TenantContext via TenantService.getContext()              │
│  │   (reads from AsyncLocalStorage — no parameter passing needed)       │
│  ├─ Can access organizationId via TenantService.getOrgId()              │
│  └─ Calls Prisma for data                                               │
│                                                                         │
│  ⑨ Prisma Tenant Extension (NEW — this module)                         │
│  ├─ Intercepts ALL queries on tenant-scoped models                      │
│  ├─ Reads organizationId from AsyncLocalStorage                         │
│  ├─ Auto-injects WHERE organizationId = X on findMany, findFirst,      │
│  │   findUnique, update, updateMany, delete, deleteMany, count,         │
│  │   aggregate, groupBy                                                 │
│  ├─ Auto-injects organizationId on create, createMany                   │
│  └─ FAILS SAFE: if no tenant context → throws (not silent empty result) │
│                                                                         │
│  ⑩ PostgreSQL + RLS (Module: Data Isolation)                           │
│  ├─ Row-Level Security policies as defense-in-depth                     │
│  ├─ Even if Prisma extension has a bug, RLS blocks cross-tenant reads  │
│  └─ SET app.current_organization_id = 'uuid' per connection             │
│                                                                         │
│  ⑪ Response                                                             │
│  ├─ X-Correlation-Id header (existing)                                  │
│  ├─ X-Organization-Id header (new, debug only — strip in production)    │
│  └─ Data is guaranteed to be tenant-scoped                              │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 5. TenantContext Object — Shape and Contract

### The TenantContext Interface

```typescript
// src/tenant/interfaces/tenant-context.interface.ts

export interface TenantContext {
  /** UUID of the resolved organization */
  organizationId: string;

  /** URL-friendly slug (e.g., "acme-corp") */
  orgSlug: string;

  /** Subscription tier — used for plan limit checks */
  orgPlan: OrgPlan;

  /** Organization status — checked during resolution */
  orgStatus: OrgStatus;

  /** Organization-level settings (JSON) — includes feature flags, limits */
  orgSettings: Record<string, any>;

  /** How the tenant was resolved — for audit and debugging */
  resolvedVia: 'jwt' | 'api_key' | 'mcp_session' | 'slug';

  /** Timestamp when this context was created (for staleness detection) */
  resolvedAt: number;
}

/**
 * Contract:
 * 
 * 1. TenantContext is IMMUTABLE once created. Never modify after resolution.
 * 2. TenantContext is created ONCE per request in TenantMiddleware.
 * 3. TenantContext is stored in AsyncLocalStorage (accessible from any layer).
 * 4. TenantContext is also attached to request object (for guards).
 * 5. TenantContext is null for @Public() endpoints.
 * 6. If TenantContext is required but null → 500 error (coding bug).
 * 7. organizationId is the PRIMARY key used for all query scoping.
 */
```

### Null vs. Undefined Semantics

```
TenantContext = null
├─ Means: This is a public endpoint, tenant is explicitly not needed
├─ Examples: /health, /docs, /auth/login, /auth/.well-known/jwks.json
├─ Prisma extension: skips tenant filtering (caller must handle)
└─ Is valid — no error

TenantContext = undefined (missing from AsyncLocalStorage)
├─ Means: BUG — TenantMiddleware didn't run or storage was lost
├─ Prisma extension: THROWS TenantContextError
├─ Services: THROW if they call TenantService.requireContext()
└─ Is an error — indicates a coding mistake

This distinction prevents the worst failure mode:
├─ Silently returning empty results (tenant filter missing)
├─ Silently returning ALL results (no tenant filter at all)
└─ Both are security vulnerabilities. We fail loudly instead.
```

---

## 6. AsyncLocalStorage — The Propagation Mechanism

### Why AsyncLocalStorage

```
PROBLEM: How do we pass tenant context through the entire request
         without adding organizationId as a parameter to every function?

OPTION A: Pass as parameter
├─ findAll(filters, organizationId)
├─ create(data, organizationId)
├─ Every service method needs it
├─ Every service test must provide it
├─ Easy to forget → security bug
└─ VERDICT: ❌ Too error-prone, too verbose

OPTION B: Store on request object (request.tenantContext)
├─ Works in controllers and guards
├─ But services don't have access to the request object
├─ Passing request to services couples them to HTTP
├─ Background jobs don't have a request
└─ VERDICT: ❌ Doesn't propagate to service layer

OPTION C: AsyncLocalStorage (Node.js built-in)
├─ Store context at start of request
├─ Available in ANY async code within that request
├─ Services read it without parameter passing
├─ Works with Prisma extensions
├─ Works with async/await chains
├─ Works with Promise.all() parallel calls
├─ Background jobs can set their own context
├─ Zero dependencies (Node.js built-in since v16)
└─ VERDICT: ✅ The industry-standard solution

OPTION D: NestJS REQUEST scope providers
├─ @Injectable({ scope: Scope.REQUEST })
├─ Creates a new instance per request
├─ Pro: NestJS-native
├─ Con: Breaks singleton providers (massive refactor)
├─ Con: Performance impact (instantiation per request)
├─ Con: Cannot be used in middleware
└─ VERDICT: ❌ Too invasive, performance penalty
```

### AsyncLocalStorage — How It Works

```
┌───────────────────────────────────────────────────────────────────┐
│  AsyncLocalStorage Conceptual Model                                │
│                                                                   │
│  Think of it as a "thread-local" for Node.js async context.       │
│                                                                   │
│  Request A:                                                        │
│  ┌────────────────────────────────────────────────────┐           │
│  │  als.run({ orgId: 'org-A' }, async () => {         │           │
│  │    // Everything inside this callback sees org-A    │           │
│  │    await controller.findAll();                      │           │
│  │      → await service.findAll();                     │           │
│  │        → await prisma.tool.findMany();              │           │
│  │          → als.getStore() → { orgId: 'org-A' }     │ ← HERE   │
│  │  })                                                 │           │
│  └────────────────────────────────────────────────────┘           │
│                                                                   │
│  Request B (concurrent):                                           │
│  ┌────────────────────────────────────────────────────┐           │
│  │  als.run({ orgId: 'org-B' }, async () => {         │           │
│  │    // Everything inside this callback sees org-B    │           │
│  │    await controller.findAll();                      │           │
│  │      → await service.findAll();                     │           │
│  │        → await prisma.tool.findMany();              │           │
│  │          → als.getStore() → { orgId: 'org-B' }     │ ← HERE   │
│  │  })                                                 │           │
│  └────────────────────────────────────────────────────┘           │
│                                                                   │
│  Both requests are in-flight simultaneously on the same thread.   │
│  Each sees its own context. No mixing. No race conditions.        │
│  This is EXACTLY how Shopify, Slack, and Datadog do it.           │
└───────────────────────────────────────────────────────────────────┘
```

### Implementation

```typescript
// src/tenant/tenant-store.ts

import { AsyncLocalStorage } from 'node:async_hooks';

export interface TenantStore {
  context: TenantContext | null;
}

/**
 * Single global AsyncLocalStorage instance.
 * Created once at module load — shared across all requests.
 * Each request gets its own store via als.run().
 */
export const tenantStorage = new AsyncLocalStorage<TenantStore>();

/**
 * Read the current tenant context.
 * Returns undefined if called outside a request (bug) or null if @Public().
 */
export function getCurrentTenantContext(): TenantContext | null | undefined {
  return tenantStorage.getStore()?.context;
}

/**
 * Read the current organizationId.
 * Throws if no tenant context exists (use in tenant-required code paths).
 */
export function requireOrganizationId(): string {
  const context = getCurrentTenantContext();
  if (!context) {
    throw new TenantContextError(
      'Tenant context required but not found. ' +
      'This endpoint must not be @Public(), or a background job must set tenant context.',
    );
  }
  return context.organizationId;
}
```

---

## 7. TenantMiddleware — First Touch

### The Middleware

```typescript
// src/tenant/middleware/tenant.middleware.ts

import { Injectable, NestMiddleware, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { tenantStorage, TenantStore } from '../tenant-store';
import { TenantResolverService } from '../services/tenant-resolver.service';
import { TenantValidationService } from '../services/tenant-validation.service';

/** Routes that never need tenant context */
const PUBLIC_PATH_PREFIXES = [
  '/health',
  '/docs',
  '/auth/.well-known',
  '/auth/login',
  '/auth/register',
  '/auth/magic',
  '/auth/oauth',
  '/auth/saml',
  '/auth/verify',
  '/auth/password/reset',
  '/metrics',
];

@Injectable()
export class TenantMiddleware implements NestMiddleware {
  constructor(
    private readonly resolver: TenantResolverService,
    private readonly validator: TenantValidationService,
  ) {}

  async use(request: Request, response: Response, next: NextFunction): Promise<void> {
    // 1. Skip public routes
    if (this.isPublicPath(request.path)) {
      const store: TenantStore = { context: null };
      tenantStorage.run(store, () => next());
      return;
    }

    try {
      // 2. Resolve tenant
      const identifier = await this.resolver.resolve(request);

      if (!identifier) {
        throw new UnauthorizedException(
          'Unable to determine organization context. ' +
          'Provide a valid JWT, API key, or access an org-specific URL.',
        );
      }

      // 3. Validate and hydrate
      const context = await this.validator.validateAndHydrate(identifier);

      // 4. Check org status
      if (context.orgStatus === 'SUSPENDED') {
        throw new ForbiddenException(
          'Organization is suspended. Contact support for assistance.',
        );
      }
      if (context.orgStatus === 'DELETED') {
        throw new UnauthorizedException('Organization not found.');
      }

      // 5. Attach to request (for guards that read request object)
      (request as any).tenantContext = context;

      // 6. Set debug header (strip in production via reverse proxy)
      response.setHeader('X-Org-Slug', context.orgSlug);

      // 7. Run the rest of the pipeline inside AsyncLocalStorage
      const store: TenantStore = { context };
      tenantStorage.run(store, () => next());
    } catch (error) {
      next(error);
    }
  }

  private isPublicPath(path: string): boolean {
    return PUBLIC_PATH_PREFIXES.some(prefix => path.startsWith(prefix));
  }
}
```

### Registration Order in AppModule

```typescript
// src/app.module.ts — updated

@Module({
  imports: [
    TenantModule,         // NEW — must be first (provides TenantMiddleware)
    AuthModule,
    AuthorizationModule,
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
    consumer
      .apply(CorrelationIdMiddleware)
      .forRoutes('*')
      .apply(TenantMiddleware)
      .forRoutes('*');
    // Order matters: CorrelationId first (logging), then Tenant (context).
    // NestJS executes middleware in the order they are applied.
  }
}
```

---

## 8. Tenant Resolution Service — Strategy Pattern

### Strategy Registry

```typescript
// src/tenant/services/tenant-resolver.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { Request } from 'express';

@Injectable()
export class TenantResolverService {
  private readonly logger = new Logger(TenantResolverService.name);
  private readonly strategies: TenantResolutionStrategy[];

  constructor(
    private readonly jwtStrategy: JwtTenantStrategy,
    private readonly apiKeyStrategy: ApiKeyTenantStrategy,
    private readonly mcpSessionStrategy: McpSessionTenantStrategy,
    private readonly slugStrategy: SlugTenantStrategy,
  ) {
    // Ordered by priority — first match wins
    this.strategies = [
      this.jwtStrategy,       // Priority 1: JWT claims
      this.apiKeyStrategy,    // Priority 2: API key
      this.mcpSessionStrategy,// Priority 3: MCP session
      this.slugStrategy,      // Priority 4: URL slug / subdomain
    ];
  }

  async resolve(request: Request): Promise<TenantIdentifier | null> {
    for (const strategy of this.strategies) {
      try {
        const result = await strategy.resolve(request);
        if (result) {
          this.logger.debug(
            `Tenant resolved via ${strategy.name}: orgId=${result.organizationId}`,
          );
          return result;
        }
      } catch (error) {
        // Strategy applies but failed (e.g., invalid API key)
        // Don't try next strategy — this IS the intended path and it failed
        this.logger.warn(
          `Tenant resolution failed via ${strategy.name}: ${error.message}`,
        );
        throw error;
      }
    }

    // No strategy matched — might be a public endpoint or missing credentials
    return null;
  }
}
```

### Critical Design Decision: Fail vs. Fallthrough

```
WHEN A STRATEGY RETURNS null:
├─ Means: "This strategy doesn't apply to this request"
├─ Example: JWT strategy returns null when header is "Bearer mcp_..."
│           (not a JWT, it's an API key — try next strategy)
├─ Action: Try the next strategy in the chain
└─ This is NORMAL

WHEN A STRATEGY THROWS:
├─ Means: "This strategy DOES apply but the input is INVALID"
├─ Example: JWT strategy throws when JWT signature is invalid
│           (it IS a JWT, but it's a BAD JWT — don't try API key next)
├─ Action: Propagate the error. Do NOT try other strategies.
└─ This prevents: attacker sends invalid JWT but valid API key
                   → without this rule, the API key would be tried
                   → wrong org context could be resolved

THIS DISTINCTION IS CRITICAL FOR SECURITY.
An invalid JWT must fail, not fall through to a different auth method.
```

---

## 9. JWT-Based Resolution (Primary)

```typescript
// src/tenant/strategies/jwt-tenant.strategy.ts

import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { decodeJwt } from 'jose';

@Injectable()
export class JwtTenantStrategy implements TenantResolutionStrategy {
  readonly name = 'jwt';
  readonly priority = 1;

  async resolve(request: Request): Promise<TenantIdentifier | null> {
    const authHeader = request.headers.authorization;
    if (!authHeader) return null;

    const [scheme, token] = authHeader.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;

    // Quick check: is this an API key (mcp_ prefix)?
    if (token.startsWith('mcp_')) return null; // Not a JWT, let API key strategy handle it

    // Decode JWT payload without verification (verification is AuthGuard's job)
    // We only need the orgId claim for tenant resolution
    // WHY: TenantMiddleware runs BEFORE AuthGuard, so we can't verify yet.
    //       But we CAN extract the CLAIM for routing purposes.
    //       AuthGuard will verify the signature later — if it's forged,
    //       AuthGuard blocks the request before any data access.
    let claims: any;
    try {
      claims = decodeJwt(token);
    } catch {
      // Invalid JWT format — this strategy APPLIES (it's a bearer token)
      // but the token is malformed
      throw new UnauthorizedException('Invalid token format');
    }

    const orgId = claims.orgId;
    if (!orgId || typeof orgId !== 'string') {
      throw new UnauthorizedException('Token missing organization context');
    }

    return {
      organizationId: orgId,
      source: 'jwt',
    };
  }
}

/**
 * SECURITY NOTE — "Why decode without verify?"
 * 
 * The TenantMiddleware runs BEFORE AuthGuard because:
 * 1. Prisma needs tenant context to query the session/user tables
 * 2. Guards run AFTER middleware in NestJS
 * 
 * We decode (not verify) the JWT to extract orgId for routing.
 * AuthGuard then verifies the signature BEFORE any controller code runs.
 * 
 * If an attacker forges a JWT with a fake orgId:
 * ├─ TenantMiddleware resolves to the fake org → sets context
 * ├─ AuthGuard tries to verify the JWT signature → FAILS → 401
 * ├─ Controller never executes → no data access
 * └─ The forged tenant context is never used for queries
 * 
 * The only "cost" is a Redis/DB lookup for the fake org's status.
 * This is acceptable — rate limiting prevents abuse.
 */
```

---

## 10. API Key-Based Resolution

```typescript
// src/tenant/strategies/api-key-tenant.strategy.ts

import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Request } from 'express';

@Injectable()
export class ApiKeyTenantStrategy implements TenantResolutionStrategy {
  readonly name = 'api_key';
  readonly priority = 2;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: TenantCacheService,
  ) {}

  async resolve(request: Request): Promise<TenantIdentifier | null> {
    const authHeader = request.headers.authorization;
    if (!authHeader) return null;

    const [scheme, token] = authHeader.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;

    // Only handle mcp_ prefixed keys
    if (!token.startsWith('mcp_')) return null;

    // Hash the key for lookup
    const keyHash = createHash('sha256').update(token).digest('hex');

    // Check cache first
    const cached = await this.cache.getApiKeyOrg(keyHash);
    if (cached) {
      return { organizationId: cached, source: 'api_key' };
    }

    // DB lookup
    const apiKey = await this.prisma.apiKey.findUnique({
      where: { keyHash },
      select: {
        organizationId: true,
        expiresAt: true,
        revokedAt: true,
      },
    });

    if (!apiKey) {
      throw new UnauthorizedException('Invalid API key');
    }

    if (apiKey.revokedAt) {
      throw new UnauthorizedException('API key has been revoked');
    }

    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
      throw new UnauthorizedException('API key has expired');
    }

    // Cache for next request (5-min TTL)
    await this.cache.setApiKeyOrg(keyHash, apiKey.organizationId);

    return {
      organizationId: apiKey.organizationId,
      source: 'api_key',
    };
  }
}
```

---

## 11. Slug-Based Resolution (Subdomain & Path)

```typescript
// src/tenant/strategies/slug-tenant.strategy.ts

import { Injectable, NotFoundException } from '@nestjs/common';
import { Request } from 'express';

@Injectable()
export class SlugTenantStrategy implements TenantResolutionStrategy {
  readonly name = 'slug';
  readonly priority = 4;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: TenantCacheService,
  ) {}

  async resolve(request: Request): Promise<TenantIdentifier | null> {
    const slug = this.extractSlug(request);
    if (!slug) return null;

    // Validate slug format (prevent injection)
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) {
      return null;
    }

    // Cache lookup
    const cached = await this.cache.getSlugOrg(slug);
    if (cached) {
      return { organizationId: cached, source: 'slug' };
    }

    // DB lookup
    const org = await this.prisma.organization.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (!org) {
      throw new NotFoundException(`Organization "${slug}" not found`);
    }

    // Cache
    await this.cache.setSlugOrg(slug, org.id);

    return {
      organizationId: org.id,
      source: 'slug',
    };
  }

  private extractSlug(request: Request): string | null {
    // Strategy A: URL path parameter /orgs/:slug/...
    const pathMatch = request.path.match(/^\/orgs\/([a-z0-9-]+)\//);
    if (pathMatch) return pathMatch[1];

    // Strategy B: Subdomain (slug.mcpplatform.com)
    const host = request.hostname;
    if (!host) return null;

    const parts = host.split('.');
    // Expecting: [slug, mcpplatform, com] or [slug, mcpplatform, co, in]
    // Skip: mcpplatform.com (no subdomain), localhost
    if (parts.length >= 3 && parts[0] !== 'www' && parts[0] !== 'api') {
      return parts[0];
    }

    return null;
  }
}
```

---

## 12. MCP Session-Based Resolution

```typescript
// src/tenant/strategies/mcp-session-tenant.strategy.ts

import { Injectable } from '@nestjs/common';
import { Request } from 'express';

@Injectable()
export class McpSessionTenantStrategy implements TenantResolutionStrategy {
  readonly name = 'mcp_session';
  readonly priority = 3;

  constructor(private readonly redis: RedisService) {}

  async resolve(request: Request): Promise<TenantIdentifier | null> {
    // Only applies to MCP endpoints
    if (!request.path.startsWith('/mcp')) return null;

    const sessionId = request.headers['mcp-session-id'] as string;
    if (!sessionId) return null;

    // Validate session ID format (UUID)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      return null;
    }

    // Lookup in Redis (MCP sessions are stored in Redis with their org context)
    const orgId = await this.redis.get(`mcp:session:${sessionId}:orgId`);
    if (!orgId) return null;

    return {
      organizationId: orgId,
      source: 'mcp_session',
    };
  }
}

/**
 * NOTE: MCP requests typically ALSO carry a Bearer JWT token.
 * The JWT strategy (priority 1) will resolve the tenant first.
 * This strategy is a fallback for cases where:
 * - The MCP connection was established with a token, then
 * - Subsequent SSE events reference the session ID only
 * - The bearer token may have expired between events
 * 
 * In practice, this ensures MCP streaming doesn't break
 * when the access token expires mid-stream.
 */
```

---

## 13. Tenant Validation & Status Check

```typescript
// src/tenant/services/tenant-validation.service.ts

import { Injectable, ForbiddenException, Logger } from '@nestjs/common';

@Injectable()
export class TenantValidationService {
  private readonly logger = new Logger(TenantValidationService.name);

  constructor(
    private readonly cache: TenantCacheService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Validate the resolved tenant exists, is active, and hydrate full context.
   * 
   * PERFORMANCE:
   * - Redis hit: ~0.1ms (cached org data)
   * - Redis miss + DB: ~2ms (indexed UUID lookup)
   * - Cache TTL: 5 minutes (staleness acceptable for status)
   */
  async validateAndHydrate(identifier: TenantIdentifier): Promise<TenantContext> {
    const { organizationId, source } = identifier;

    // 1. Try cache
    const cached = await this.cache.getOrgContext(organizationId);
    if (cached) {
      return { ...cached, resolvedVia: source, resolvedAt: Date.now() };
    }

    // 2. DB fallback
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        slug: true,
        plan: true,
        status: true,
        settings: true,
      },
    });

    if (!org) {
      this.logger.warn(`Tenant not found: ${organizationId} via ${source}`);
      throw new ForbiddenException('Organization not found');
    }

    const context: TenantContext = {
      organizationId: org.id,
      orgSlug: org.slug,
      orgPlan: org.plan as OrgPlan,
      orgStatus: org.status as OrgStatus,
      orgSettings: org.settings as Record<string, any>,
      resolvedVia: source,
      resolvedAt: Date.now(),
    };

    // 3. Cache for next request
    await this.cache.setOrgContext(organizationId, context);

    return context;
  }
}
```

---

## 14. Propagation to Guards, Services, and Prisma

### Three Access Patterns

```typescript
// PATTERN 1: Decorator injection in Controllers
// Use when: controller method needs tenant context directly

export const Tenant = createParamDecorator(
  (data: keyof TenantContext | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    const context = request.tenantContext as TenantContext | null;
    if (!context) {
      throw new InternalServerErrorException('Tenant context missing on non-public route');
    }
    return data ? context[data] : context;
  },
);

// Usage:
@Get()
findAll(@Tenant() tenant: TenantContext) {
  // tenant.organizationId, tenant.orgPlan, etc.
}

@Get()
findAll(@Tenant('organizationId') orgId: string) {
  // just the orgId
}


// PATTERN 2: Service injection via TenantService
// Use when: service needs tenant context (most common pattern)

@Injectable()
export class TenantService {
  /**
   * Get current tenant context (returns null for @Public routes).
   */
  getContext(): TenantContext | null {
    return getCurrentTenantContext() ?? null;
  }

  /**
   * Get current tenant context or throw (use in tenant-required services).
   */
  requireContext(): TenantContext {
    const context = getCurrentTenantContext();
    if (!context) {
      throw new TenantContextError('Tenant context required but not found');
    }
    return context;
  }

  /**
   * Get current organizationId or throw.
   */
  getOrgId(): string {
    return this.requireContext().organizationId;
  }

  /**
   * Get current plan tier (for limit checks).
   */
  getPlan(): OrgPlan {
    return this.requireContext().orgPlan;
  }
}

// Usage in any service:
@Injectable()
export class ToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  async findAll(): Promise<McpTool[]> {
    // No organizationId parameter needed!
    // Prisma extension reads from AsyncLocalStorage automatically.
    return this.prisma.mcpTool.findMany({
      orderBy: { createdAt: 'desc' },
    });
    // Generated SQL: SELECT * FROM mcp_tools WHERE organization_id = '<orgId>' ORDER BY ...
  }
}


// PATTERN 3: Implicit via Prisma Extension
// Use when: you don't even need to think about it — Prisma handles it
// This is the DEFAULT — most services never need Pattern 1 or 2.
```

---

## 15. Prisma Tenant Extension — Automatic Query Scoping

### The Extension

```typescript
// src/tenant/prisma/tenant.extension.ts

import { Prisma } from '@prisma/client';
import { getCurrentTenantContext } from '../tenant-store';

/**
 * Models that are tenant-scoped (have organizationId column).
 * 
 * Models NOT in this list are global (User, Organization, Invitation)
 * and are not auto-filtered.
 */
const TENANT_SCOPED_MODELS = new Set([
  'McpTool',
  'McpToolVersion',
  'ToolPublication',
  'ToolAccessPolicy',
  'ToolAuditEvent',
  'BackendService',
  'PrivacyPolicy',
  'PrivacyAllowedField',
  'PrivacyRule',
  'ApiKey',
  'Session',
  'Membership',
  'AuthorizationLog',
  // Add new models here as they're created
]);

/**
 * Models that are tenant-scoped but accessed via parent relation.
 * These don't have organizationId directly but inherit scope from parent.
 */
const PARENT_SCOPED_MODELS = new Map<string, { parent: string; foreignKey: string }>([
  ['McpToolVersion', { parent: 'McpTool', foreignKey: 'toolId' }],
  ['ToolPublication', { parent: 'McpTool', foreignKey: 'toolId' }],
  ['ToolAccessPolicy', { parent: 'McpTool', foreignKey: 'toolId' }],
  ['PrivacyAllowedField', { parent: 'PrivacyPolicy', foreignKey: 'policyId' }],
]);

export const tenantExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        if (!model || !TENANT_SCOPED_MODELS.has(model)) {
          return query(args);
        }

        const tenantContext = getCurrentTenantContext();

        // null = public endpoint (deliberately no tenant)
        // undefined = bug (middleware didn't run)
        if (tenantContext === undefined) {
          throw new Error(
            `Tenant context is undefined when querying ${model}. ` +
            `Ensure TenantMiddleware runs before this query. ` +
            `If this is intentional (background job), use TenantService.runWithTenant().`,
          );
        }

        // Public endpoint — skip tenant filtering
        if (tenantContext === null) {
          return query(args);
        }

        const orgId = tenantContext.organizationId;

        // ─── READ operations: inject WHERE organizationId = orgId ───
        if (['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow',
             'count', 'aggregate', 'groupBy'].includes(operation)) {
          args.where = { ...args.where, organizationId: orgId };
          return query(args);
        }

        // ─── WRITE: update/delete ───
        if (['update', 'updateMany', 'delete', 'deleteMany'].includes(operation)) {
          args.where = { ...args.where, organizationId: orgId };
          return query(args);
        }

        // ─── CREATE: auto-set organizationId ───
        if (operation === 'create') {
          args.data = { ...args.data, organizationId: orgId };
          return query(args);
        }
        if (operation === 'createMany') {
          if (Array.isArray(args.data)) {
            args.data = args.data.map((row: any) => ({ ...row, organizationId: orgId }));
          }
          return query(args);
        }

        // ─── UPSERT ───
        if (operation === 'upsert') {
          args.where = { ...args.where, organizationId: orgId };
          args.create = { ...args.create, organizationId: orgId };
          return query(args);
        }

        return query(args);
      },
    },
  });
});
```

### Registering the Extension in PrismaService

```typescript
// src/database/prisma.service.ts — updated

import { Injectable, OnModuleInit, OnModuleDestroy, INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { tenantExtension } from '../tenant/prisma/tenant.extension';

// Extended client type (for type safety)
function createExtendedClient() {
  return new PrismaClient().$extends(tenantExtension);
}
type ExtendedPrismaClient = ReturnType<typeof createExtendedClient>;

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private _client: ExtendedPrismaClient;

  constructor() {
    this._client = createExtendedClient();
  }

  get client(): ExtendedPrismaClient {
    return this._client;
  }

  // Delegate common operations (so services use this.prisma.mcpTool.findMany)
  get mcpTool() { return this._client.mcpTool; }
  get backendService() { return this._client.backendService; }
  get privacyRule() { return this._client.privacyRule; }
  get privacyPolicy() { return this._client.privacyPolicy; }
  // ... all models

  async onModuleInit(): Promise<void> {
    await Promise.resolve();
  }

  async onModuleDestroy(): Promise<void> {
    await this._client.$disconnect();
  }

  async enableShutdownHooks(app: INestApplication): Promise<void> {
    process.once('beforeExit', () => void app.close());
  }

  /**
   * Transaction support (tenant context carries through automatically).
   */
  $transaction<T>(fn: (tx: Omit<ExtendedPrismaClient, '$transaction'>) => Promise<T>): Promise<T> {
    return this._client.$transaction(fn);
  }
}
```

### Bypassing Tenant Scoping (Admin / Platform Operations)

```typescript
// src/tenant/services/tenant.service.ts

@Injectable()
export class TenantService {
  /**
   * Run a function with a specific tenant context.
   * Used by: background jobs, scheduled tasks, platform admin operations.
   */
  runWithTenant<T>(context: TenantContext, fn: () => Promise<T>): Promise<T> {
    const store: TenantStore = { context };
    return tenantStorage.run(store, fn);
  }

  /**
   * Run a function with NO tenant context (for cross-org queries).
   * 
   * DANGER: This bypasses tenant scoping. Only use for:
   * - Platform admin operations
   * - Cross-org analytics
   * - System-level background jobs
   * 
   * Every call site must be audited and documented.
   */
  runWithoutTenant<T>(fn: () => Promise<T>): Promise<T> {
    const store: TenantStore = { context: null };
    return tenantStorage.run(store, fn);
  }
}

// Usage in a platform admin service:
async listAllOrganizations(): Promise<Organization[]> {
  return this.tenantService.runWithoutTenant(async () => {
    // This query is NOT scoped — intentional for platform admin
    return this.prisma.organization.findMany({
      orderBy: { createdAt: 'desc' },
    });
  });
}
```

---

## 16. Cross-Service Propagation (NestJS → Python Agentic-AI)

### Propagation via HTTP Headers

```
When NestJS calls the Python agentic-ai service:

  NestJS                           Python FastAPI
    │                                   │
    │  POST /agent/execute              │
    │  Headers:                         │
    │    Authorization: Bearer <jwt>    │  ← JWT carries orgId in claims
    │    X-Organization-Id: <uuid>      │  ← Explicit header (defense in depth)
    │    X-Correlation-Id: <uuid>       │  ← For distributed tracing
    │    X-User-Id: <uuid>              │  ← For audit logging
    │    X-User-Role: MEMBER            │  ← For authorization checks
    │ ──────────────────────────────────→│
    │                                   │  Python extracts:
    │                                   │  1. Verify JWT → get orgId from claims
    │                                   │  2. Read X-Organization-Id → cross-check
    │                                   │  3. Use orgId for all DB queries
    │                                   │  4. Include in all log entries
```

### NestJS: Adding Tenant Headers to Outbound Calls

```typescript
// src/common/http/tenant-http.service.ts

import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';

@Injectable()
export class TenantHttpService {
  constructor(
    private readonly http: HttpService,
    private readonly tenant: TenantService,
  ) {}

  /**
   * Make an HTTP call with tenant context headers.
   * Used for NestJS → Python service calls.
   */
  async post<T>(url: string, data: any, options?: any): Promise<T> {
    const context = this.tenant.requireContext();

    const response = await firstValueFrom(
      this.http.post<T>(url, data, {
        ...options,
        headers: {
          ...options?.headers,
          'X-Organization-Id': context.organizationId,
          'X-Org-Slug': context.orgSlug,
          'X-Correlation-Id': this.getCorrelationId(),
        },
      }),
    );

    return response.data;
  }
}
```

### Python: Extracting Tenant Context

```python
# agentic-ai/middleware/tenant.py

from fastapi import Request, HTTPException
from contextvars import ContextVar

# Python's equivalent of AsyncLocalStorage
current_org_id: ContextVar[str] = ContextVar('current_org_id')
current_org_slug: ContextVar[str] = ContextVar('current_org_slug')

async def tenant_middleware(request: Request, call_next):
    """Extract tenant context from incoming headers (set by NestJS)."""
    
    # Primary: from verified JWT claims
    org_id = request.state.jwt_claims.get('orgId') if hasattr(request.state, 'jwt_claims') else None
    
    # Fallback: from explicit header (cross-check)
    header_org_id = request.headers.get('x-organization-id')
    
    if org_id and header_org_id and org_id != header_org_id:
        raise HTTPException(
            status_code=403,
            detail='JWT orgId does not match X-Organization-Id header'
        )
    
    resolved_org_id = org_id or header_org_id
    if not resolved_org_id:
        raise HTTPException(status_code=401, detail='Organization context required')
    
    # Set in ContextVar (available throughout request lifecycle)
    token1 = current_org_id.set(resolved_org_id)
    token2 = current_org_slug.set(request.headers.get('x-org-slug', ''))
    
    try:
        response = await call_next(request)
        return response
    finally:
        current_org_id.reset(token1)
        current_org_slug.reset(token2)
```

---

## 17. Multi-Org Users — Org Switching

### The Problem

```
User "alice@example.com" belongs to:
├─ Org A (slug: "acme-corp") — role: OWNER
├─ Org B (slug: "beta-inc")  — role: MEMBER

When Alice logs in, she gets a JWT with:
  { sub: "alice-uuid", orgId: "org-a-uuid", orgSlug: "acme-corp", role: "OWNER" }

To access Org B, she needs a NEW token with:
  { sub: "alice-uuid", orgId: "org-b-uuid", orgSlug: "beta-inc", role: "MEMBER" }

This is "org switching" — NOT re-authentication.
```

### Org Switch Flow

```
┌───────────────────────────────────────────────────────────────────┐
│  ORG SWITCHING FLOW                                                │
│                                                                   │
│  Browser                    NestJS                   PostgreSQL  │
│    │                          │                          │        │
│    │ POST /auth/org/switch    │                          │        │
│    │ { orgId: "org-b-uuid" } │                          │        │
│    │ ─────────────────────→   │                          │        │
│    │                          │ 1. Verify current JWT     │        │
│    │                          │ 2. Check: does user have  │        │
│    │                          │    a Membership in org-b? │        │
│    │                          │ ──────────────────────────→│       │
│    │                          │ ←── Membership { role: MEMBER }   │
│    │                          │                          │        │
│    │                          │ 3. Create new Session     │        │
│    │                          │    for (user, org-b)      │        │
│    │                          │ ──────────────────────────→│       │
│    │                          │                          │        │
│    │                          │ 4. Issue new JWT:         │        │
│    │                          │    orgId: org-b-uuid      │        │
│    │                          │    role: MEMBER           │        │
│    │                          │    (new sid)              │        │
│    │                          │                          │        │
│    │ ←── New access token     │                          │        │
│    │ ←── New refresh token    │                          │        │
│    │     (Set-Cookie)         │                          │        │
│    │                          │                          │        │
│    │ 5. Frontend stores new   │                          │        │
│    │    access token in memory│                          │        │
│    │    Reload permissions    │                          │        │
│    │    Re-render sidebar/nav │                          │        │
└───────────────────────────────────────────────────────────────────┘
```

### Code

```typescript
// src/auth/controllers/auth.controller.ts

@Post('org/switch')
@Roles(MemberRole.VIEWER) // any role can switch orgs
async switchOrg(
  @Body() dto: SwitchOrgDto,
  @CurrentUser() user: RequestUser,
): Promise<TokenPairResponse> {
  // 1. Verify user has membership in target org
  const membership = await this.prisma.membership.findUnique({
    where: {
      userId_organizationId: {
        userId: user.id,
        organizationId: dto.organizationId,
      },
    },
    include: { organization: { select: { id: true, slug: true, plan: true, status: true } } },
  });

  if (!membership) {
    throw new ForbiddenException('You are not a member of this organization');
  }

  if (membership.organization.status !== 'ACTIVE') {
    throw new ForbiddenException('Organization is not active');
  }

  // 2. Create new session for this (user, org) pair
  const session = await this.sessionService.create({
    userId: user.id,
    organizationId: dto.organizationId,
    ipAddress: request.ip,
    userAgent: request.headers['user-agent'],
  });

  // 3. Issue new token pair with updated org context
  const tokens = await this.tokenService.issueTokenPair({
    userId: user.id,
    organizationId: membership.organizationId,
    orgSlug: membership.organization.slug,
    role: membership.role,
    sessionId: session.id,
  });

  return tokens;
}

// DTO
export class SwitchOrgDto {
  @IsUUID()
  organizationId: string;
}
```

### Frontend: Org Switcher Component

```tsx
// src/components/OrgSwitcher.tsx

function OrgSwitcher() {
  const { organizations, currentOrg, switchOrg } = useAuth();

  return (
    <Select
      value={currentOrg.id}
      onChange={async (orgId) => {
        const result = await switchOrg(orgId);
        // switchOrg() calls POST /auth/org/switch
        // Updates in-memory access token
        // Triggers permission reload
        // Forces React context re-render
      }}
      options={organizations.map(org => ({
        value: org.id,
        label: org.name,
        description: org.role,
      }))}
    />
  );
}
```

---

## 18. Tenant Context in Background Jobs & Queues

### The Problem

```
Background jobs (cron, queue workers, event handlers) don't have
an HTTP request — there's no middleware, no JWT, no headers.
But they still need tenant context to query the right data.

SOLUTION: Explicitly set tenant context before executing job logic.
```

### Implementation

```typescript
// src/tenant/services/tenant.service.ts — additional methods

@Injectable()
export class TenantService {
  /**
   * Create a TenantContext from an organizationId (for background jobs).
   * Validates and hydrates from DB/cache.
   */
  async createContextForOrg(organizationId: string): Promise<TenantContext> {
    return this.validator.validateAndHydrate({
      organizationId,
      source: 'jwt', // source is irrelevant for background jobs
    });
  }

  /**
   * Run a function with a specific org's tenant context.
   * Used by background jobs, queue workers, scheduled tasks.
   */
  async runForOrg<T>(organizationId: string, fn: () => Promise<T>): Promise<T> {
    const context = await this.createContextForOrg(organizationId);
    const store: TenantStore = { context };
    return tenantStorage.run(store, fn);
  }
}

// Usage in a background job:
@Injectable()
export class ToolPublicationWorker {
  constructor(
    private readonly tenant: TenantService,
    private readonly tools: ToolsService,
  ) {}

  async processPublication(job: { toolId: string; organizationId: string }) {
    await this.tenant.runForOrg(job.organizationId, async () => {
      // All Prisma queries inside this callback are automatically
      // scoped to job.organizationId — no manual filtering needed
      const tool = await this.tools.findOne(job.toolId);
      await this.tools.publish(tool.id, { publishedBy: 'system' });
    });
  }
}

// Usage in a scheduled task (iterate over all orgs):
@Injectable()
export class DailyUsageReportJob {
  async execute() {
    const orgs = await this.tenant.runWithoutTenant(() =>
      this.prisma.organization.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true },
      }),
    );

    for (const org of orgs) {
      await this.tenant.runForOrg(org.id, async () => {
        const toolCount = await this.prisma.mcpTool.count();
        const executionCount = await this.prisma.toolAuditEvent.count({
          where: { createdAt: { gte: yesterday() } },
        });
        await this.reportService.record(org.id, { toolCount, executionCount });
      });
    }
  }
}
```

---

## 19. Tenant Context in WebSocket / SSE Streams

### MCP Uses SSE (Server-Sent Events)

```
MCP protocol over HTTP SSE:
├─ Client sends POST /mcp with Authorization header
├─ Server responds with SSE stream (text/event-stream)
├─ Tenant context is resolved on the initial POST
├─ The SSE stream runs inside the same AsyncLocalStorage context
├─ All events in the stream inherit the tenant context
└─ Stream closes when connection drops or session expires

IMPORTANT: AsyncLocalStorage context is set in TenantMiddleware
           and the entire SSE handler runs inside als.run().
           Since the response.write() calls happen within the
           same async chain, the context persists for the
           lifetime of the SSE connection.
```

### Implementation in MCP Handler

```typescript
// src/mcp-runtime/mcp-http.service.ts — conceptual

async handle(request: Request, response: Response): Promise<void> {
  // TenantMiddleware already resolved context and set AsyncLocalStorage
  // The entire MCP handler runs inside als.run()

  // For SSE: response stays open, events are written over time
  response.setHeader('Content-Type', 'text/event-stream');
  response.setHeader('Cache-Control', 'no-cache');
  response.setHeader('Connection', 'keep-alive');

  // All tool executions within this stream are auto-scoped to tenant
  // because AsyncLocalStorage context persists across the async chain
  await this.processMcpMessages(request, response);
}
```

### Tenant Context Loss Detection

```typescript
/**
 * Guard against tenant context loss in long-running streams.
 * 
 * AsyncLocalStorage can lose context if:
 * 1. Code uses process.nextTick() (rare in NestJS)
 * 2. Code uses native addons that don't propagate context
 * 3. A bug creates a new async chain outside als.run()
 * 
 * This check runs before each tool execution in an SSE stream.
 */
function assertTenantContext(expectedOrgId: string): void {
  const current = getCurrentTenantContext();
  if (!current) {
    throw new Error('Tenant context lost during SSE stream');
  }
  if (current.organizationId !== expectedOrgId) {
    throw new Error(
      `Tenant context mismatch: expected ${expectedOrgId}, got ${current.organizationId}`,
    );
  }
}
```

---

## 20. Tenant Caching Strategy (Redis)

### Cache Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  REDIS CACHE KEYS FOR TENANT RESOLUTION                              │
│                                                                      │
│  Key Pattern                         │ Value          │ TTL          │
│  ────────────────────────────────────┼────────────────┼──────────    │
│  tenant:org:{orgId}                  │ TenantContext   │ 300s (5min) │
│  tenant:slug:{slug}                  │ orgId string    │ 300s (5min) │
│  tenant:apikey:{keyHash}             │ orgId string    │ 300s (5min) │
│  mcp:session:{sessionId}:orgId       │ orgId string    │ session TTL │
│                                                                      │
│  INVALIDATION TRIGGERS:                                              │
│  ├─ Org settings changed → DEL tenant:org:{orgId}                   │
│  ├─ Org plan changed     → DEL tenant:org:{orgId}                   │
│  ├─ Org suspended/deleted→ DEL tenant:org:{orgId}                   │
│  ├─ Org slug changed     → DEL tenant:slug:{oldSlug}                │
│  │                         DEL tenant:slug:{newSlug}                 │
│  │                         DEL tenant:org:{orgId}                    │
│  ├─ API key revoked      → DEL tenant:apikey:{keyHash}              │
│  └─ API key expired      → TTL handles (no explicit delete)         │
│                                                                      │
│  FALLBACK WHEN REDIS IS DOWN:                                        │
│  ├─ JWT path: decode claims directly → orgId from JWT (no cache)    │
│  ├─ API key path: DB lookup (slower but correct)                     │
│  ├─ Slug path: DB lookup (slower but correct)                        │
│  ├─ Org validation: DB lookup (slower but correct)                   │
│  └─ Log warning: "Tenant cache unavailable, using DB fallback"       │
│                                                                      │
│  MEMORY:                                                             │
│  ├─ Per org context: ~500 bytes (JSON)                               │
│  ├─ Per slug/apikey mapping: ~50 bytes                               │
│  ├─ At 10K orgs: ~5 MB (worst case, all cached simultaneously)     │
│  └─ Acceptable — Redis handles this easily                          │
└──────────────────────────────────────────────────────────────────────┘
```

### Cache Service

```typescript
// src/tenant/services/tenant-cache.service.ts

@Injectable()
export class TenantCacheService {
  private readonly TTL = 300; // 5 minutes

  constructor(private readonly redis: RedisService) {}

  async getOrgContext(orgId: string): Promise<Omit<TenantContext, 'resolvedVia' | 'resolvedAt'> | null> {
    try {
      const raw = await this.redis.get(`tenant:org:${orgId}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null; // Redis down — fallback to DB
    }
  }

  async setOrgContext(orgId: string, context: TenantContext): Promise<void> {
    try {
      const { resolvedVia, resolvedAt, ...cacheable } = context;
      await this.redis.set(`tenant:org:${orgId}`, JSON.stringify(cacheable), 'EX', this.TTL);
    } catch {
      // Redis down — silent, next request will use DB
    }
  }

  async invalidateOrg(orgId: string): Promise<void> {
    try {
      await this.redis.del(`tenant:org:${orgId}`);
    } catch {
      // Best-effort invalidation
    }
  }

  async getSlugOrg(slug: string): Promise<string | null> {
    try {
      return await this.redis.get(`tenant:slug:${slug}`);
    } catch {
      return null;
    }
  }

  async setSlugOrg(slug: string, orgId: string): Promise<void> {
    try {
      await this.redis.set(`tenant:slug:${slug}`, orgId, 'EX', this.TTL);
    } catch {}
  }

  async getApiKeyOrg(keyHash: string): Promise<string | null> {
    try {
      return await this.redis.get(`tenant:apikey:${keyHash}`);
    } catch {
      return null;
    }
  }

  async setApiKeyOrg(keyHash: string, orgId: string): Promise<void> {
    try {
      await this.redis.set(`tenant:apikey:${keyHash}`, orgId, 'EX', this.TTL);
    } catch {}
  }
}
```

---

## 21. Error Handling — What Happens When Resolution Fails

### Error Taxonomy

```
┌─────────────────────────────────────────────────────────────────────┐
│  ERROR                           │ HTTP │ MESSAGE                    │
│  ────────────────────────────────┼──────┼────────────────────────── │
│  No auth credentials provided    │ 401  │ "Authentication required"  │
│  Invalid JWT format              │ 401  │ "Invalid token format"     │
│  JWT missing orgId claim         │ 401  │ "Token missing org context"│
│  Invalid API key                 │ 401  │ "Invalid API key"          │
│  API key expired                 │ 401  │ "API key has expired"      │
│  API key revoked                 │ 401  │ "API key has been revoked" │
│  Organization not found          │ 403  │ "Organization not found"   │
│  Organization suspended          │ 403  │ "Organization suspended"   │
│  Organization deleted            │ 401  │ "Organization not found"   │
│  User not member of target org   │ 403  │ "Not a member"             │
│  Token/tenant orgId mismatch     │ 403  │ "Organization mismatch"    │
│  Tenant context lost (bug)       │ 500  │ "Internal server error"    │
│                                                                      │
│  RULES:                                                              │
│  ├─ 401: "You aren't authenticated" (fix: provide valid credentials) │
│  ├─ 403: "You're authenticated but can't access this org"            │
│  ├─ 404: NEVER for tenant resolution (leaks org existence)           │
│  └─ 500: Coding bug (tenant context should always be available)      │
└─────────────────────────────────────────────────────────────────────┘
```

### Global Exception Filter for Tenant Errors

```typescript
// src/tenant/filters/tenant-exception.filter.ts

@Catch(TenantContextError)
export class TenantExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('TenantException');

  catch(exception: TenantContextError, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    this.logger.error(`Tenant context error: ${exception.message}`, exception.stack);

    response.status(500).json({
      statusCode: 500,
      message: 'Internal server error',
      // Don't expose internal details in production
    });
  }
}
```

---

## 22. Security Threat Model — Tenant Context Specific

### STRIDE Analysis

| # | Threat | Attack | Impact | Mitigation |
|---|--------|--------|--------|------------|
| T1 | **Tenant spoofing** | Forge JWT with different orgId | Access another org's data | JWT RS256 signature verification (AuthGuard) |
| T2 | **JWT/tenant mismatch** | Valid JWT for Org A + slug URL for Org B | Confusion about which org is targeted | AuthGuard validates `jwt.orgId === tenantContext.organizationId` |
| T3 | **Context leakage** | Async bug loses tenant context → query returns all data | Cross-tenant data exposure | Prisma extension throws on undefined context (fail-safe) |
| T4 | **Cache poisoning** | Corrupt Redis tenant cache → wrong orgId | Data served to wrong org | Cache is read-only from app; write validated; TTL limits damage window |
| T5 | **Slug enumeration** | Brute-force slugs to discover org names | Information disclosure | Rate limiting on slug resolution; no confirm/deny for slug existence |
| T6 | **Background job isolation** | Job for Org A accidentally queries Org B | Cross-tenant data exposure | `runForOrg()` enforces context; extension throws on undefined |
| T7 | **API key org mismatch** | Revoked API key's org cache not invalidated | Access after revocation | Cache TTL 5 min max; revocation deletes cache entry |
| T8 | **SSE context drift** | Long-lived SSE stream outlives tenant status change | Operations on suspended org | Periodic revalidation (every 5 min in-stream); session expiry check |

### Defense Checklist

```
☐ JWT orgId is a SIGNED claim — cannot be modified by client
☐ AuthGuard cross-checks JWT orgId against resolved tenant
☐ Prisma extension THROWS (not returns empty) on missing context
☐ Prisma extension adds organizationId to EVERY query
☐ PostgreSQL RLS as defense-in-depth (even if Prisma extension fails)
☐ Background jobs MUST use runForOrg() — no implicit global context
☐ Cache invalidation on org status change
☐ Rate limiting on all tenant resolution paths
☐ No 404 for org resolution (use 403 to prevent enumeration)
☐ Logs include orgId for cross-tenant investigation
```

---

## 23. Observability — Tenant in Logs, Metrics, Traces

### Structured Logging

```typescript
// Every log entry includes tenant context

// src/common/logger/tenant-logger.service.ts

@Injectable()
export class TenantLogger {
  private readonly logger = new Logger();

  log(message: string, meta?: Record<string, any>): void {
    const context = getCurrentTenantContext();
    this.logger.log({
      message,
      organizationId: context?.organizationId ?? 'none',
      orgSlug: context?.orgSlug ?? 'none',
      ...meta,
    });
  }

  // warn, error, debug — same pattern
}

// Log output (JSON):
// {
//   "level": "log",
//   "message": "Tool created",
//   "organizationId": "uuid-1234",
//   "orgSlug": "acme-corp",
//   "toolId": "uuid-5678",
//   "timestamp": "2026-10-23T10:15:00Z"
// }
```

### Metrics with Tenant Label

```typescript
// src/observability/metrics.ts — add tenant labels

const toolsCreatedTotal = new prom.Counter({
  name: 'tools_created_total',
  help: 'Total tools created',
  labelNames: ['org_slug', 'org_plan'],
});

// In service:
toolsCreatedTotal.inc({
  org_slug: this.tenant.requireContext().orgSlug,
  org_plan: this.tenant.requireContext().orgPlan,
});

// CAUTION: Use org_slug not org_id as label to avoid
// high-cardinality explosion (UUIDs = unbounded labels).
// Use org_slug (finite, human-readable) for dashboard aggregation.
// Use org_id in logs (for precise filtering).
```

---

## 24. Testing Strategy

### Unit Tests

```typescript
describe('TenantMiddleware', () => {
  it('resolves tenant from JWT claims', async () => { ... });
  it('resolves tenant from API key', async () => { ... });
  it('resolves tenant from URL slug', async () => { ... });
  it('returns null context for public endpoints', async () => { ... });
  it('rejects suspended organization', async () => { ... });
  it('rejects deleted organization', async () => { ... });
  it('invalid JWT does NOT fall through to API key strategy', async () => { ... });
  it('missing auth credentials returns 401', async () => { ... });
});

describe('Prisma Tenant Extension', () => {
  it('auto-injects organizationId in findMany WHERE', async () => { ... });
  it('auto-injects organizationId in create', async () => { ... });
  it('auto-injects organizationId in update WHERE', async () => { ... });
  it('auto-injects organizationId in delete WHERE', async () => { ... });
  it('auto-injects organizationId in count', async () => { ... });
  it('auto-injects organizationId in upsert', async () => { ... });
  it('THROWS when context is undefined (bug)', async () => { ... });
  it('skips filtering when context is null (public)', async () => { ... });
  it('does NOT filter non-tenant models (User, Organization)', async () => { ... });
});

describe('AsyncLocalStorage propagation', () => {
  it('context survives across async/await chain', async () => { ... });
  it('context survives across Promise.all()', async () => { ... });
  it('concurrent requests get isolated contexts', async () => { ... });
  it('context is available inside Prisma transaction', async () => { ... });
});

describe('Org switching', () => {
  it('switch issues new tokens with target org context', async () => { ... });
  it('switch fails if user is not member of target org', async () => { ... });
  it('switch fails if target org is suspended', async () => { ... });
});
```

### Integration Tests

```typescript
describe('Cross-tenant isolation (integration)', () => {
  let orgA: Organization;
  let orgB: Organization;
  let userA: User; // ADMIN of orgA
  let userB: User; // ADMIN of orgB

  beforeAll(async () => {
    // Create two orgs with tools
    // orgA has 3 tools, orgB has 2 tools
  });

  it('userA sees only orgA tools', async () => {
    const res = await request(app)
      .get('/admin/tools')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(res.body).toHaveLength(3);
    res.body.forEach(tool => {
      expect(tool.organizationId).toBe(orgA.id);
    });
  });

  it('userB sees only orgB tools', async () => {
    const res = await request(app)
      .get('/admin/tools')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);

    expect(res.body).toHaveLength(2);
    res.body.forEach(tool => {
      expect(tool.organizationId).toBe(orgB.id);
    });
  });

  it('userA cannot access orgB tool by ID (returns 404)', async () => {
    await request(app)
      .get(`/admin/tools/${orgBToolId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(404); // NOT 403 — don't leak existence
  });

  it('userA cannot update orgB tool (returns 404)', async () => {
    await request(app)
      .patch(`/admin/tools/${orgBToolId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ description: 'hijacked' })
      .expect(404);
  });

  it('create auto-assigns organizationId to orgA', async () => {
    const res = await request(app)
      .post('/admin/tools')
      .set('Authorization', `Bearer ${tokenA}`)
      .send(toolPayload)
      .expect(201);

    expect(res.body.organizationId).toBe(orgA.id);
  });
});
```

---

## 25. Performance Analysis

### Resolution Latency

| Path | Cache Hit | Cache Miss | Notes |
|------|-----------|------------|-------|
| JWT (decode only) | N/A | ~0.05ms | No cache needed — claims in token |
| JWT (org validation) | ~0.1ms (Redis) | ~2ms (DB) | Cache: 5-min TTL |
| API Key (key→org) | ~0.1ms (Redis) | ~1.5ms (DB) | Cache: 5-min TTL |
| Slug (slug→org) | ~0.1ms (Redis) | ~1.5ms (DB) | Cache: 5-min TTL |
| MCP Session | ~0.1ms (Redis) | N/A | Sessions always in Redis |

### Total Overhead Per Request

```
Typical JWT request (90% of traffic):
  TenantMiddleware:          ~0.15ms (decode + validate from cache)
  Prisma Extension:          ~0.01ms (inject WHERE clause)
  AsyncLocalStorage:         ~0.001ms (store.getStore())
  ─────────────────────────────────
  TOTAL:                     ~0.16ms

At 10K requests/second: 1.6 CPU-seconds of tenant overhead
= negligible (NestJS single instance handles 30K+ req/s)
```

---

## 26. Migration from Current State

### Step-by-Step

```
CURRENT STATE:
├─ No tenant context
├─ No organizationId on existing models
├─ Single CorrelationIdMiddleware
├─ PrismaService is bare PrismaClient
└─ All queries return all data

MIGRATION:

Phase 1: Add infrastructure (no behavior change)            [2 days]
├─ Create TenantModule (middleware, strategies, services, store)
├─ Create TenantCacheService (Redis)
├─ Create Prisma tenant extension
├─ DO NOT register middleware yet
├─ All code compiles, nothing changes at runtime

Phase 2: Add organizationId to existing models              [1 day]
├─ Prisma migration: add organizationId to McpTool, BackendService,
│  PrivacyRule, PrivacyPolicy, ToolAuditEvent, etc.
├─ Default value: a "system" org UUID (for existing rows)
├─ Create the "system" org in a seed migration
├─ Column is NOT NULL after backfill
├─ Add index on (organizationId) for each table

Phase 3: Register TenantMiddleware (starts resolving)       [1 day]
├─ Register in AppModule after CorrelationIdMiddleware
├─ Development mode: extract orgId from dev token (backward compat)
│  Dev token → "system" org context
├─ All existing queries now get WHERE organizationId filter
├─ Verify: all existing functionality works unchanged
│  (all data belongs to "system" org → same results)

Phase 4: Wire to real JWT (when Module 3 ships)             [1 day]
├─ JWT carries orgId claim
├─ TenantMiddleware extracts from real JWT
├─ Users create their own orgs → data is properly isolated
├─ "system" org only for legacy/migration data

Phase 5: Enable Prisma tenant extension                     [1 day]
├─ Update PrismaService to use extended client
├─ Remove any manual organizationId WHERE clauses in services
├─ Verify: queries return only tenant-scoped data
├─ Verify: creates auto-set organizationId

Phase 6: Enable PostgreSQL RLS (defense in depth)           [1 day]
├─ Create RLS policies on all tenant-scoped tables
├─ SET app.current_organization_id per connection
├─ RLS enforces even if Prisma extension has a bug
└─ Covered in detail by Module 2 (Data Isolation Architecture)

TOTAL: ~7 days
```

---

## 27. NestJS Module Architecture — Code-Level Detail

### File Structure

```
src/tenant/
├── tenant.module.ts                         (global module)
│
├── interfaces/
│   ├── tenant-context.interface.ts         (TenantContext shape)
│   └── tenant-resolution-strategy.interface.ts
│
├── tenant-store.ts                         (AsyncLocalStorage instance)
│
├── middleware/
│   └── tenant.middleware.ts                (resolve + store context)
│
├── strategies/
│   ├── jwt-tenant.strategy.ts             (Priority 1)
│   ├── api-key-tenant.strategy.ts         (Priority 2)
│   ├── mcp-session-tenant.strategy.ts     (Priority 3)
│   └── slug-tenant.strategy.ts            (Priority 4)
│
├── services/
│   ├── tenant.service.ts                  (getContext, runForOrg, runWithoutTenant)
│   ├── tenant-resolver.service.ts         (strategy chain orchestrator)
│   ├── tenant-validation.service.ts       (validate org exists + is active)
│   └── tenant-cache.service.ts            (Redis cache for org/slug/apikey)
│
├── prisma/
│   └── tenant.extension.ts               (Prisma $extends for auto-scoping)
│
├── decorators/
│   └── tenant.decorator.ts               (@Tenant() parameter decorator)
│
├── errors/
│   └── tenant-context.error.ts           (custom error class)
│
├── filters/
│   └── tenant-exception.filter.ts        (catch TenantContextError → 500)
│
└── __tests__/
    ├── tenant.middleware.spec.ts
    ├── tenant-resolver.service.spec.ts
    ├── tenant.extension.spec.ts
    ├── async-local-storage.spec.ts
    └── cross-tenant-isolation.e2e-spec.ts
```

### Module Registration

```typescript
// src/tenant/tenant.module.ts

@Global()
@Module({
  providers: [
    // Strategies
    JwtTenantStrategy,
    ApiKeyTenantStrategy,
    McpSessionTenantStrategy,
    SlugTenantStrategy,

    // Services
    TenantService,
    TenantResolverService,
    TenantValidationService,
    TenantCacheService,

    // Filters
    {
      provide: APP_FILTER,
      useClass: TenantExceptionFilter,
    },
  ],
  exports: [
    TenantService,
    TenantResolverService,
    TenantCacheService,
  ],
})
export class TenantModule {}
```

---

## 28. Execution Order

### Phase T1 — Core Infrastructure (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| T1.1 | Create `TenantContext` interface | 0.5h | — |
| T1.2 | Create `TenantResolutionStrategy` interface | 0.5h | — |
| T1.3 | Create `tenant-store.ts` (AsyncLocalStorage instance) | 1h | — |
| T1.4 | Create `TenantContextError` class | 0.5h | — |
| T1.5 | Create `TenantCacheService` (Redis) | 2h | ioredis |
| T1.6 | Create `TenantValidationService` | 2h | T1.5 |
| T1.7 | Create `JwtTenantStrategy` | 2h | jose (decode) |
| T1.8 | Create `ApiKeyTenantStrategy` | 2h | T1.5, Prisma |
| T1.9 | Create `McpSessionTenantStrategy` | 1h | Redis |
| T1.10 | Create `SlugTenantStrategy` | 2h | T1.5, Prisma |
| T1.11 | Create `TenantResolverService` (strategy chain) | 2h | T1.7-T1.10 |
| T1.12 | Create `TenantMiddleware` | 3h | T1.11, T1.6 |
| T1.13 | Create `@Tenant()` parameter decorator | 1h | T1.3 |
| T1.14 | Create `TenantService` (getContext, runForOrg) | 2h | T1.3, T1.6 |
| T1.15 | Unit tests: strategies, resolver, middleware | 4h | T1.7-T1.12 |

### Phase T2 — Prisma Extension (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| T2.1 | Create `tenant.extension.ts` (Prisma $extends) | 4h | T1.3 |
| T2.2 | Update `PrismaService` to use extended client | 2h | T2.1 |
| T2.3 | Define `TENANT_SCOPED_MODELS` set | 1h | — |
| T2.4 | Unit tests: extension injects WHERE, injects CREATE | 4h | T2.1 |
| T2.5 | Unit tests: throws on undefined context | 1h | T2.1 |
| T2.6 | Unit tests: skips on null context (public) | 1h | T2.1 |

### Phase T3 — Integration & Migration (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| T3.1 | Prisma migration: add `organizationId` to existing models | 2h | — |
| T3.2 | Create "system" org for existing data backfill | 1h | T3.1 |
| T3.3 | Backfill existing rows with system org UUID | 1h | T3.2 |
| T3.4 | Register `TenantMiddleware` in `AppModule` | 0.5h | T1.12 |
| T3.5 | Dev-mode tenant mapping (dev token → system org) | 1h | T3.4 |
| T3.6 | Update `PrismaService` with tenant extension | 0.5h | T2.2 |
| T3.7 | Remove any manual `organizationId` filters in services | 2h | T3.6 |
| T3.8 | Integration tests: cross-tenant isolation (10 cases) | 4h | T3.6 |

### Phase T4 — Cross-Service & Advanced (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| T4.1 | Create `TenantHttpService` (outbound header propagation) | 2h | T1.14 |
| T4.2 | Org switching endpoint (`POST /auth/org/switch`) | 3h | Auth Module 3 |
| T4.3 | Frontend org switcher component | 2h | T4.2 |
| T4.4 | Background job tenant context (runForOrg pattern) | 2h | T1.14 |
| T4.5 | Observability: add orgId to structured logs | 1h | T1.3 |
| T4.6 | Observability: add org_slug to Prometheus metrics | 1h | T1.3 |
| T4.7 | `TenantExceptionFilter` (global error handler) | 1h | T1.4 |
| T4.8 | End-to-end tests: full request pipeline | 4h | All |

### Total Estimated Effort: ~64 hours (~8 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `node:async_hooks` | (built-in) | AsyncLocalStorage for context propagation | ✅ |
| `node:crypto` | (built-in) | SHA-256 for API key hashing | ✅ |
| `jose` | `^5.9.6` | JWT decode (payload extraction without verify) | Module 3 |
| `ioredis` | `^5.4.2` | Redis client for cache | Module 3 |
| `@nestjs/common` | `^11.x` | Middleware, Guards, Decorators | ✅ |
| `@prisma/client` | `^6.x` | Prisma $extends for query interception | ✅ |

No new dependencies — this module uses Node.js built-ins and packages already planned in Modules 3 and 5.

---

> **Dependencies**: Auth Module 3 (JWT with orgId claim) must be available for full JWT-based resolution. Until then, a dev-mode mapping preserves backward compatibility. The Prisma tenant extension can be activated independently.

> **Next Module**: Module 2 — Data Isolation Architecture (PostgreSQL RLS policies, connection-level tenant setting, defense-in-depth database layer).
