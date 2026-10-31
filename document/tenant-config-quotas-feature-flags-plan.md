# Multi-Tenancy Module 5 — Tenant Configuration, Quotas, and Feature Flags

## Execution amendment — 2026-10-26

- **Plan ID / stage:** QUOTA / E; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** TENANT, RBAC, REDIS, CAT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own enforcement and usage measurement; CAT owns commercial definitions.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** No duplicated tier matrices. Feature flags cannot grant permissions. Use atomic reservation for concurrency-sensitive quotas; define release/commit behavior for failures.
- **Acceptance gate:** Concurrent creates cannot exceed quota; tenant override authorization and plan downgrade behavior pass; usage retries do not double-count.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Feature flag engine, quota enforcement, usage metering, per-tenant rate limiting, configuration overrides, and tenant-level feature gates  
> **Depends on**: TENANT, RBAC, REDIS, CAT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Redis · prom-client · @nestjs/throttler · ioredis · cron

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Three Enforcement Layers](#2-architecture-overview--three-enforcement-layers)
3. [Feature Flag Data Model](#3-feature-flag-data-model)
4. [Plan-Based Feature Matrix — The Source of Truth](#4-plan-based-feature-matrix--the-source-of-truth)
5. [Feature Flag Resolution Engine](#5-feature-flag-resolution-engine)
6. [Feature Flag NestJS Guard & Decorator](#6-feature-flag-nestjs-guard--decorator)
7. [Feature Flag Frontend Integration](#7-feature-flag-frontend-integration)
8. [Quota Definition & Storage](#8-quota-definition--storage)
9. [Usage Metering — Tracking What Tenants Consume](#9-usage-metering--tracking-what-tenants-consume)
10. [Quota Enforcement Guard](#10-quota-enforcement-guard)
11. [Per-Tenant Rate Limiting — Sliding Window in Redis](#11-per-tenant-rate-limiting--sliding-window-in-redis)
12. [Rate Limiter NestJS Integration](#12-rate-limiter-nestjs-integration)
13. [Tenant Configuration Override System](#13-tenant-configuration-override-system)
14. [Configuration Resolution Hierarchy](#14-configuration-resolution-hierarchy)
15. [Effective Configuration Service — The Unified API](#15-effective-configuration-service--the-unified-api)
16. [Caching Strategy — Redis + In-Memory](#16-caching-strategy--redis--in-memory)
17. [Usage Dashboard API](#17-usage-dashboard-api)
18. [Usage Alerts & Notifications](#18-usage-alerts--notifications)
19. [Quota Exceeded Behavior — Graceful Degradation](#19-quota-exceeded-behavior--graceful-degradation)
20. [Platform Admin — Override & Management UI](#20-platform-admin--override--management-ui)
21. [Prisma Schema Additions](#21-prisma-schema-additions)
22. [API Endpoints — Complete Route Map](#22-api-endpoints--complete-route-map)
23. [NestJS Module Architecture](#23-nestjs-module-architecture)
24. [Background Jobs](#24-background-jobs)
25. [Testing Strategy](#25-testing-strategy)
26. [Security Considerations](#26-security-considerations)
27. [Observability & Metrics](#27-observability--metrics)
28. [Migration Path — Introducing Limits to Existing Tenants](#28-migration-path--introducing-limits-to-existing-tenants)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
Module 4 defines plan limits:
  FREE: 3 members, 5 tools, 100 calls/min
  PRO:  50 members, 100 tools, 10,000 calls/min

But NOTHING enforces them at runtime.

A FREE tenant can create 1,000 tools.
A FREE tenant can make 100,000 API calls per minute.
A FREE tenant can enable SSO (a PRO feature).
Nobody tracks how many calls each tenant is making.
Nobody warns a tenant that they're approaching their limit.
Nobody can grant a specific tenant an exception.

Without this module:
├─ Revenue leak:      Free tenants use PRO features → no reason to upgrade
├─ Noisy neighbor:    One tenant consumes all resources → others degrade
├─ No upsell signal:  Product can't see who is hitting limits → no conversion data
├─ No flexibility:    Can't give a prospect a trial of ENTERPRISE features
├─ Compliance risk:   Can't enforce data retention limits per plan
└─ Ops blindness:     No per-tenant usage visibility → can't capacity plan
```

### How Industry Leaders Solve This

| Company | Feature Flags | Quotas | Rate Limits | Overrides |
|---------|--------------|--------|-------------|-----------|
| **LaunchDarkly** | Dedicated flag service, % rollout, user targeting | N/A (they ARE the flag service) | Per-SDK rate limits | Per-user/org targeting rules |
| **Stripe** | Internal `gates` system, per-account | Hard limits on API objects | Sliding window per key | Account-level rate limit increases |
| **Slack** | Plan-based features, workspace settings | Messages, integrations, storage | Per-workspace, per-method | Enterprise overrides via sales |
| **GitHub** | Plan-based + beta flags | Actions minutes, packages storage, LFS | Per-IP + per-user, tiered by plan | Enterprise custom limits |
| **Us** | Plan-based matrix + per-tenant overrides in DB | Tool count, member count, API calls (metered) | Sliding window per-org in Redis | Platform admin override table |

### Design Decision: Build, Not Buy

```
WHY NOT LaunchDarkly / Unleash / Flagsmith:

1. Our flags are PLAN-BASED, not percentage rollouts
   ├─ We need: "Does this org's plan include SSO?" → boolean from plan matrix
   ├─ We don't need: "Roll SSO out to 5% of users" → statistical targeting
   └─ LaunchDarkly's power (targeting rules, A/B) is overkill

2. Our quotas are RESOURCE LIMITS, not experiments
   ├─ "This org can have 5 tools" is a quota, not a feature flag
   ├─ Enforcing quotas requires DB counts → external flag service can't do this
   └─ Quota enforcement is inherently coupled to our data layer

3. Cost at scale
   ├─ LaunchDarkly: $10/seat/month → $500/month for 50 internal devs
   ├─ Our implementation: ~40 hours of engineering → amortized in 2 months
   └─ Plus: no external dependency, no SDK latency, no data exfiltration risk

4. What we DO build
   ├─ Plan-based feature matrix (static config → easy to reason about)
   ├─ Per-tenant override table (platform admin can grant exceptions)
   ├─ Quota enforcement guards (count resources before allowing creation)
   ├─ Usage metering (Redis counters + periodic DB aggregation)
   └─ Per-tenant rate limiting (Redis sliding window)

TOTAL: ~300 lines of core logic + 200 lines of guards/decorators
Not worth a $6,000/year SaaS dependency.
```

---

## 2. Architecture Overview — Three Enforcement Layers

```
┌──────────────────────────────────────────────────────────────────────┐
│  THREE ENFORCEMENT LAYERS                                            │
│                                                                      │
│  Layer 1: FEATURE FLAGS (boolean gates)                              │
│  ├─ "Can this tenant USE this feature at all?"                       │
│  ├─ Resolution: plan matrix → tenant overrides → final boolean       │
│  ├─ Enforcement: NestJS guard (@RequireFeature decorator)            │
│  ├─ Examples: SSO, IP allowlist, webhooks, custom domains            │
│  └─ Cached: Redis (5 min TTL) + in-memory (60 sec TTL)              │
│                                                                      │
│  Layer 2: QUOTAS (numeric limits)                                    │
│  ├─ "Can this tenant create MORE of this resource?"                  │
│  ├─ Resolution: plan limits → tenant overrides → final number        │
│  ├─ Enforcement: NestJS guard (@CheckQuota decorator)                │
│  ├─ Examples: max tools, max members, max API keys                   │
│  ├─ Usage tracking: DB count queries (real-time for writes)          │
│  └─ Near-limit warnings: 80% threshold → email + UI banner          │
│                                                                      │
│  Layer 3: RATE LIMITS (throughput caps)                              │
│  ├─ "Is this tenant making too many requests per time window?"       │
│  ├─ Resolution: plan rate → tenant overrides → final rate            │
│  ├─ Enforcement: Custom throttler guard (Redis sliding window)       │
│  ├─ Examples: API calls/min, tool executions/min                     │
│  ├─ Tracking: Redis ZSET (sorted set per org per window)             │
│  └─ Response: 429 Too Many Requests with Retry-After header          │
│                                                                      │
│  REQUEST FLOW:                                                       │
│                                                                      │
│  Request                                                             │
│    │                                                                 │
│    ▼                                                                 │
│  ┌──────────────┐     ┌──────────────┐     ┌──────────────┐         │
│  │  Rate Limit  │────▸│  Feature     │────▸│  Quota       │         │
│  │  Guard       │     │  Flag Guard  │     │  Guard       │         │
│  │  (Layer 3)   │     │  (Layer 1)   │     │  (Layer 2)   │         │
│  └──────┬───────┘     └──────┬───────┘     └──────┬───────┘         │
│         │ 429                │ 403                │ 403             │
│         │ Too Many           │ Feature            │ Quota           │
│         │ Requests           │ Not Available      │ Exceeded        │
│         │                    │ on Your Plan       │                 │
│         ▼                    ▼                    ▼                 │
│       REJECT              REJECT              REJECT               │
│                                                                      │
│  All three pass? → Request proceeds to controller/service.          │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Feature Flag Data Model

### Feature Flag Types

```
TWO SOURCES OF FEATURE FLAGS:

1. PLAN-BASED FLAGS (static, in code)
   ├─ Defined in a TypeScript constant (PLAN_FEATURE_MATRIX)
   ├─ Changed via code deploy (not runtime)
   ├─ Every org on a plan gets the same flags
   └─ Example: sso → { FREE: false, STARTER: false, PRO: true, ENTERPRISE: true }

2. TENANT OVERRIDES (dynamic, in database)
   ├─ Stored in TenantFeatureOverride table
   ├─ Set by platform admin (not tenant admin)
   ├─ Overrides the plan-based default for ONE specific org
   ├─ Use cases: sales trial, beta access, grandfathered features
   └─ Example: org "acme-corp" gets SSO on STARTER plan (exception granted by sales)

RESOLUTION ORDER:
  1. Check TenantFeatureOverride for (orgId, featureKey)
  2. If override exists → use override value
  3. If no override → use PLAN_FEATURE_MATRIX[orgPlan][featureKey]
  4. If feature not in matrix → default to false (deny by default)
```

### Prisma Schema

```prisma
model TenantFeatureOverride {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @map("organization_id") @db.Uuid
  featureKey     String   @map("feature_key")
  enabled        Boolean
  reason         String?  // "Sales trial for Q4 prospect"
  grantedBy      String   @map("granted_by") @db.Uuid  // platform admin who set it
  expiresAt      DateTime? @map("expires_at")  // null = permanent
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, featureKey])
  @@index([expiresAt])
  @@map("tenant_feature_overrides")
}

model TenantQuotaOverride {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @map("organization_id") @db.Uuid
  quotaKey       String   @map("quota_key")
  limitValue     Int      @map("limit_value")
  reason         String?
  grantedBy      String   @map("granted_by") @db.Uuid
  expiresAt      DateTime? @map("expires_at")
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, quotaKey])
  @@index([expiresAt])
  @@map("tenant_quota_overrides")
}

model UsageRecord {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @map("organization_id") @db.Uuid
  metricKey      String   @map("metric_key")    // "api_calls", "tool_executions"
  periodStart    DateTime @map("period_start")  // start of the hour/day/month
  periodType     PeriodType @map("period_type") // HOURLY, DAILY, MONTHLY
  count          BigInt   @default(0)
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, metricKey, periodStart, periodType])
  @@index([organizationId, metricKey, periodStart])
  @@index([periodStart])
  @@map("usage_records")
}

enum PeriodType {
  HOURLY
  DAILY
  MONTHLY
}
```

---

## 4. Plan-Based Feature Matrix — The Source of Truth

### Feature Registry

```typescript
// src/features/constants/feature-matrix.ts

export const FEATURE_KEYS = {
  // ─── Authentication ───
  SSO_SAML:            'sso_saml',
  SSO_OIDC:            'sso_oidc',
  MFA_REQUIRED:        'mfa_required',
  IP_ALLOWLIST:        'ip_allowlist',
  SESSION_MANAGEMENT:  'session_management',

  // ─── Tools & Execution ───
  TOOL_VERSIONING:     'tool_versioning',
  TOOL_MARKETPLACE:    'tool_marketplace',
  CUSTOM_PRIVACY_RULES:'custom_privacy_rules',
  ADVANCED_PRIVACY:    'advanced_privacy',

  // ─── Integrations ───
  WEBHOOKS:            'webhooks',
  CUSTOM_DOMAINS:      'custom_domains',
  API_KEY_SCOPING:     'api_key_scoping',

  // ─── Data & Compliance ───
  DATA_EXPORT:         'data_export',
  AUDIT_LOG_EXTENDED:  'audit_log_extended',
  DATA_RETENTION_CUSTOM: 'data_retention_custom',

  // ─── Support ───
  PRIORITY_SUPPORT:    'priority_support',
  DEDICATED_SUPPORT:   'dedicated_support',
  SLA_GUARANTEE:       'sla_guarantee',
} as const;

export type FeatureKey = typeof FEATURE_KEYS[keyof typeof FEATURE_KEYS];

export const PLAN_FEATURE_MATRIX: Record<string, Record<FeatureKey, boolean>> = {
  FREE: {
    sso_saml:              false,
    sso_oidc:              false,
    mfa_required:          false, // can enable voluntarily, but not enforceable
    ip_allowlist:           false,
    session_management:    false,
    tool_versioning:       false,
    tool_marketplace:      false,
    custom_privacy_rules:  true,  // basic rules allowed on all plans
    advanced_privacy:      false,
    webhooks:              false,
    custom_domains:        false,
    api_key_scoping:       false,
    data_export:           false,
    audit_log_extended:    false,
    data_retention_custom: false,
    priority_support:      false,
    dedicated_support:     false,
    sla_guarantee:         false,
  },
  STARTER: {
    sso_saml:              false,
    sso_oidc:              false,
    mfa_required:          false,
    ip_allowlist:           false,
    session_management:    true,
    tool_versioning:       true,
    tool_marketplace:      false,
    custom_privacy_rules:  true,
    advanced_privacy:      false,
    webhooks:              true,
    custom_domains:        false,
    api_key_scoping:       true,
    data_export:           true,
    audit_log_extended:    false,
    data_retention_custom: false,
    priority_support:      false,
    dedicated_support:     false,
    sla_guarantee:         false,
  },
  PRO: {
    sso_saml:              true,
    sso_oidc:              true,
    mfa_required:          true,
    ip_allowlist:           true,
    session_management:    true,
    tool_versioning:       true,
    tool_marketplace:      true,
    custom_privacy_rules:  true,
    advanced_privacy:      true,
    webhooks:              true,
    custom_domains:        true,
    api_key_scoping:       true,
    data_export:           true,
    audit_log_extended:    true,
    data_retention_custom: true,
    priority_support:      true,
    dedicated_support:     false,
    sla_guarantee:         false,
  },
  ENTERPRISE: {
    sso_saml:              true,
    sso_oidc:              true,
    mfa_required:          true,
    ip_allowlist:           true,
    session_management:    true,
    tool_versioning:       true,
    tool_marketplace:      true,
    custom_privacy_rules:  true,
    advanced_privacy:      true,
    webhooks:              true,
    custom_domains:        true,
    api_key_scoping:       true,
    data_export:           true,
    audit_log_extended:    true,
    data_retention_custom: true,
    priority_support:      true,
    dedicated_support:     true,
    sla_guarantee:         true,
  },
};
```

### Quota Registry

```typescript
// src/features/constants/quota-limits.ts

export const QUOTA_KEYS = {
  MAX_MEMBERS:           'max_members',
  MAX_TOOLS:             'max_tools',
  MAX_API_KEYS:          'max_api_keys',
  MAX_BACKEND_SERVICES:  'max_backend_services',
  MAX_PRIVACY_RULES:     'max_privacy_rules',
  MAX_TOOL_VERSIONS:     'max_tool_versions_per_tool',
  MAX_INVITATIONS_PENDING: 'max_invitations_pending',
  MAX_STORAGE_MB:        'max_storage_mb',
} as const;

export type QuotaKey = typeof QUOTA_KEYS[keyof typeof QUOTA_KEYS];

export const PLAN_QUOTA_MATRIX: Record<string, Record<QuotaKey, number>> = {
  FREE: {
    max_members:              3,
    max_tools:                5,
    max_api_keys:             1,
    max_backend_services:     2,
    max_privacy_rules:        10,
    max_tool_versions_per_tool: 3,
    max_invitations_pending:  5,
    max_storage_mb:           100,
  },
  STARTER: {
    max_members:              10,
    max_tools:                25,
    max_api_keys:             5,
    max_backend_services:     10,
    max_privacy_rules:        50,
    max_tool_versions_per_tool: 10,
    max_invitations_pending:  20,
    max_storage_mb:           1000,
  },
  PRO: {
    max_members:              50,
    max_tools:                100,
    max_api_keys:             20,
    max_backend_services:     50,
    max_privacy_rules:        200,
    max_tool_versions_per_tool: 50,
    max_invitations_pending:  100,
    max_storage_mb:           10000,
  },
  ENTERPRISE: {
    max_members:              500,
    max_tools:                -1,  // -1 = unlimited
    max_api_keys:             -1,
    max_backend_services:     -1,
    max_privacy_rules:        -1,
    max_tool_versions_per_tool: -1,
    max_invitations_pending:  -1,
    max_storage_mb:           -1,
  },
};

export const RATE_LIMIT_KEYS = {
  API_CALLS_PER_MINUTE:        'api_calls_per_minute',
  TOOL_EXECUTIONS_PER_MINUTE:  'tool_executions_per_minute',
  WEBHOOK_DELIVERIES_PER_HOUR: 'webhook_deliveries_per_hour',
} as const;

export type RateLimitKey = typeof RATE_LIMIT_KEYS[keyof typeof RATE_LIMIT_KEYS];

export const PLAN_RATE_LIMITS: Record<string, Record<RateLimitKey, number>> = {
  FREE: {
    api_calls_per_minute:        100,
    tool_executions_per_minute:  10,
    webhook_deliveries_per_hour: 0,    // webhooks not available on FREE
  },
  STARTER: {
    api_calls_per_minute:        1000,
    tool_executions_per_minute:  100,
    webhook_deliveries_per_hour: 500,
  },
  PRO: {
    api_calls_per_minute:        10000,
    tool_executions_per_minute:  1000,
    webhook_deliveries_per_hour: 5000,
  },
  ENTERPRISE: {
    api_calls_per_minute:        100000,
    tool_executions_per_minute:  10000,
    webhook_deliveries_per_hour: 50000,
  },
};
```

---

## 5. Feature Flag Resolution Engine

### Resolution Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  FEATURE FLAG RESOLUTION                                             │
│                                                                      │
│  Input: (organizationId, featureKey)                                │
│  Output: boolean                                                     │
│                                                                      │
│  ┌─────────────────────┐                                            │
│  │ 1. Check in-memory  │   Hit?                                     │
│  │    cache (60s TTL)   │──────────▸ Return cached value            │
│  └──────────┬──────────┘                                            │
│             │ Miss                                                   │
│             ▼                                                        │
│  ┌─────────────────────┐                                            │
│  │ 2. Check Redis      │   Hit?                                     │
│  │    cache (5min TTL)  │──────────▸ Populate in-memory, return     │
│  └──────────┬──────────┘                                            │
│             │ Miss                                                   │
│             ▼                                                        │
│  ┌─────────────────────┐                                            │
│  │ 3. Check DB for     │   Found?                                   │
│  │    TenantFeature-   │──────────▸ Use override.enabled            │
│  │    Override          │           (if not expired)                 │
│  └──────────┬──────────┘                                            │
│             │ Not found                                              │
│             ▼                                                        │
│  ┌─────────────────────┐                                            │
│  │ 4. Resolve orgPlan  │                                            │
│  │    from tenant      │                                            │
│  │    context           │                                            │
│  └──────────┬──────────┘                                            │
│             │                                                        │
│             ▼                                                        │
│  ┌─────────────────────┐                                            │
│  │ 5. Look up          │                                            │
│  │    PLAN_FEATURE_    │──────────▸ Return matrix value             │
│  │    MATRIX[plan]     │           (false if key unknown)           │
│  │    [featureKey]     │                                            │
│  └─────────────────────┘                                            │
│                                                                      │
│  Cache write: store final value in Redis (5min) + in-memory (60s)   │
│  Cache invalidation: on plan change or override CRUD → delete key   │
└──────────────────────────────────────────────────────────────────────┘
```

### Implementation

```typescript
// src/features/services/feature-flag.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { getCurrentTenantContext } from '../../tenant/tenant.storage';
import { PLAN_FEATURE_MATRIX, FeatureKey } from '../constants/feature-matrix';

@Injectable()
export class FeatureFlagService {
  private readonly memoryCache = new Map<string, { value: boolean; expiresAt: number }>();

  private static readonly REDIS_TTL = 300;    // 5 minutes
  private static readonly MEMORY_TTL = 60000; // 60 seconds (ms)

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async isEnabled(featureKey: FeatureKey, orgId?: string): Promise<boolean> {
    const organizationId = orgId ?? getCurrentTenantContext()?.organizationId;
    if (!organizationId) return false;

    const cacheKey = `ff:${organizationId}:${featureKey}`;

    // ─── Layer 1: In-memory cache ───
    const memEntry = this.memoryCache.get(cacheKey);
    if (memEntry && memEntry.expiresAt > Date.now()) {
      return memEntry.value;
    }

    // ─── Layer 2: Redis cache ───
    const redisValue = await this.redis.get(cacheKey);
    if (redisValue !== null) {
      const value = redisValue === '1';
      this.setMemoryCache(cacheKey, value);
      return value;
    }

    // ─── Layer 3: Database override ───
    const override = await this.prisma.db.tenantFeatureOverride.findUnique({
      where: {
        organizationId_featureKey: { organizationId, featureKey },
      },
      select: { enabled: true, expiresAt: true },
    });

    if (override) {
      // Check expiration
      if (override.expiresAt && override.expiresAt < new Date()) {
        // Override expired — fall through to plan matrix
      } else {
        this.setCache(cacheKey, override.enabled);
        return override.enabled;
      }
    }

    // ─── Layer 4: Plan-based matrix ───
    const ctx = getCurrentTenantContext();
    const plan = ctx?.orgPlan ?? 'FREE';
    const planFeatures = PLAN_FEATURE_MATRIX[plan];
    const value = planFeatures?.[featureKey] ?? false;

    this.setCache(cacheKey, value);
    return value;
  }

  async getAllFeatures(orgId?: string): Promise<Record<FeatureKey, boolean>> {
    const organizationId = orgId ?? getCurrentTenantContext()?.organizationId;
    if (!organizationId) {
      return Object.fromEntries(
        Object.values(PLAN_FEATURE_MATRIX.FREE).entries(),
      ) as Record<FeatureKey, boolean>;
    }

    const ctx = getCurrentTenantContext();
    const plan = ctx?.orgPlan ?? 'FREE';
    const baseFeatures = { ...PLAN_FEATURE_MATRIX[plan] };

    // Load all overrides for this org
    const overrides = await this.prisma.db.tenantFeatureOverride.findMany({
      where: {
        organizationId,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } },
        ],
      },
    });

    for (const override of overrides) {
      if (override.featureKey in baseFeatures) {
        (baseFeatures as any)[override.featureKey] = override.enabled;
      }
    }

    return baseFeatures;
  }

  async invalidateCache(organizationId: string, featureKey?: string): Promise<void> {
    if (featureKey) {
      const key = `ff:${organizationId}:${featureKey}`;
      this.memoryCache.delete(key);
      await this.redis.del(key);
    } else {
      // Invalidate ALL feature flags for this org
      const keys = await this.redis.keys(`ff:${organizationId}:*`);
      if (keys.length > 0) {
        await this.redis.del(...keys);
      }
      // Clear memory cache entries for this org
      for (const key of this.memoryCache.keys()) {
        if (key.startsWith(`ff:${organizationId}:`)) {
          this.memoryCache.delete(key);
        }
      }
    }
  }

  private setCache(key: string, value: boolean): void {
    this.setMemoryCache(key, value);
    this.redis.set(key, value ? '1' : '0', 'EX', FeatureFlagService.REDIS_TTL)
      .catch(() => {}); // fire-and-forget
  }

  private setMemoryCache(key: string, value: boolean): void {
    this.memoryCache.set(key, {
      value,
      expiresAt: Date.now() + FeatureFlagService.MEMORY_TTL,
    });
  }
}
```

---

## 6. Feature Flag NestJS Guard & Decorator

### Custom Decorator

```typescript
// src/features/decorators/require-feature.decorator.ts

import { SetMetadata } from '@nestjs/common';
import { FeatureKey } from '../constants/feature-matrix';

export const FEATURE_KEY = 'required_feature';

export const RequireFeature = (...features: FeatureKey[]) =>
  SetMetadata(FEATURE_KEY, features);
```

### Guard Implementation

```typescript
// src/features/guards/feature-flag.guard.ts

import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FeatureFlagService } from '../services/feature-flag.service';
import { FEATURE_KEY } from '../decorators/require-feature.decorator';
import { FeatureKey } from '../constants/feature-matrix';
import { getCurrentTenantContext } from '../../tenant/tenant.storage';

@Injectable()
export class FeatureFlagGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly featureFlagService: FeatureFlagService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredFeatures = this.reflector.getAllAndOverride<FeatureKey[]>(
      FEATURE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredFeatures || requiredFeatures.length === 0) {
      return true; // no feature requirement → pass through
    }

    const tenantContext = getCurrentTenantContext();
    if (!tenantContext?.organizationId) {
      throw new ForbiddenException('Organization context required.');
    }

    for (const feature of requiredFeatures) {
      const enabled = await this.featureFlagService.isEnabled(feature);
      if (!enabled) {
        const plan = tenantContext.orgPlan ?? 'FREE';
        throw new ForbiddenException({
          error: 'FEATURE_NOT_AVAILABLE',
          message: `The "${feature}" feature is not available on your ${plan} plan.`,
          feature,
          currentPlan: plan,
          requiredPlan: this.getMinimumPlan(feature),
          upgradeUrl: '/settings/billing/upgrade',
        });
      }
    }

    return true;
  }

  private getMinimumPlan(feature: FeatureKey): string {
    const plans = ['FREE', 'STARTER', 'PRO', 'ENTERPRISE'];
    for (const plan of plans) {
      if (PLAN_FEATURE_MATRIX[plan]?.[feature]) return plan;
    }
    return 'ENTERPRISE';
  }
}
```

### Usage in Controllers

```typescript
// Example: SSO endpoint requires PRO plan

@Controller('admin/sso')
@UseGuards(AuthGuard, FeatureFlagGuard)
export class SsoController {

  @Post('saml/configure')
  @RequireFeature('sso_saml')  // ← Blocked for FREE and STARTER
  @Roles('ADMIN', 'OWNER')
  async configureSaml(@Body() dto: ConfigureSamlDto) {
    // Only reached if org has sso_saml enabled
  }

  @Post('oidc/configure')
  @RequireFeature('sso_oidc')
  @Roles('ADMIN', 'OWNER')
  async configureOidc(@Body() dto: ConfigureOidcDto) { ... }
}

// Example: Webhooks endpoint requires STARTER plan

@Controller('admin/webhooks')
@UseGuards(AuthGuard, FeatureFlagGuard)
@RequireFeature('webhooks')  // ← Applied to entire controller
export class WebhooksController {

  @Post()
  @Roles('ADMIN', 'OWNER')
  async createWebhook(@Body() dto: CreateWebhookDto) { ... }
}
```

---

## 7. Feature Flag Frontend Integration

### API Endpoint

```typescript
// src/features/controllers/features.controller.ts

@Controller('admin/features')
@UseGuards(AuthGuard)
export class FeaturesController {
  constructor(private readonly featureFlagService: FeatureFlagService) {}

  @Get()
  async getFeatures(): Promise<FeatureFlagsResponse> {
    const features = await this.featureFlagService.getAllFeatures();
    const ctx = getCurrentTenantContext();

    return {
      plan: ctx?.orgPlan ?? 'FREE',
      features,
    };
  }
}
```

### React Context

```typescript
// Frontend: src/contexts/FeatureFlagContext.tsx

import { createContext, useContext, useEffect, useState, ReactNode } from 'react';

interface FeatureFlagContextType {
  features: Record<string, boolean>;
  isEnabled: (key: string) => boolean;
  loading: boolean;
}

const FeatureFlagContext = createContext<FeatureFlagContextType>({
  features: {},
  isEnabled: () => false,
  loading: true,
});

export function FeatureFlagProvider({ children }: { children: ReactNode }) {
  const [features, setFeatures] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/admin/features', { credentials: 'include' })
      .then(res => res.json())
      .then(data => {
        setFeatures(data.features);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const isEnabled = (key: string) => features[key] ?? false;

  return (
    <FeatureFlagContext.Provider value={{ features, isEnabled, loading }}>
      {children}
    </FeatureFlagContext.Provider>
  );
}

export const useFeatureFlag = () => useContext(FeatureFlagContext);
```

### Usage in Components

```tsx
// Frontend: Feature-gated UI element

function SettingsPage() {
  const { isEnabled } = useFeatureFlag();

  return (
    <div>
      <SecuritySettings />

      {isEnabled('sso_saml') ? (
        <SsoConfiguration />
      ) : (
        <UpgradePrompt
          feature="Single Sign-On (SAML)"
          requiredPlan="PRO"
          description="Configure SAML-based SSO for your organization."
        />
      )}

      {isEnabled('ip_allowlist') ? (
        <IpAllowlistSettings />
      ) : (
        <UpgradePrompt
          feature="IP Allowlist"
          requiredPlan="PRO"
          description="Restrict access to your organization by IP address."
        />
      )}
    </div>
  );
}

function UpgradePrompt({ feature, requiredPlan, description }: UpgradePromptProps) {
  return (
    <Card style={{ opacity: 0.6, border: '1px dashed #d9d9d9' }}>
      <Space direction="vertical">
        <Tag color="gold">{requiredPlan} Plan</Tag>
        <Typography.Title level={5}>{feature}</Typography.Title>
        <Typography.Text type="secondary">{description}</Typography.Text>
        <Button type="primary" href="/settings/billing/upgrade">
          Upgrade to {requiredPlan}
        </Button>
      </Space>
    </Card>
  );
}
```

---

## 8. Quota Definition & Storage

### Quota Resolution (Mirrors Feature Flags)

```
QUOTA RESOLUTION:

Input:  (organizationId, quotaKey)
Output: number (-1 = unlimited)

1. Check TenantQuotaOverride for (orgId, quotaKey)
2. If override exists and not expired → use override.limitValue
3. If no override → use PLAN_QUOTA_MATRIX[orgPlan][quotaKey]
4. If quota not in matrix → return 0 (deny by default)

EXAMPLE:
  Org "acme-corp" is on FREE plan.
  max_tools for FREE = 5.
  Platform admin grants override: max_tools = 15 (trial).
  Resolution: 15 (override wins).
  Override expires Dec 31 → after that, back to 5.
```

### Quota Service

```typescript
// src/features/services/quota.service.ts

@Injectable()
export class QuotaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getLimit(quotaKey: QuotaKey, orgId?: string): Promise<number> {
    const organizationId = orgId ?? requireOrganizationId();
    const cacheKey = `quota:${organizationId}:${quotaKey}`;

    // Redis cache
    const cached = await this.redis.get(cacheKey);
    if (cached !== null) return parseInt(cached, 10);

    // DB override
    const override = await this.prisma.db.tenantQuotaOverride.findUnique({
      where: {
        organizationId_quotaKey: { organizationId, quotaKey },
      },
    });

    if (override && (!override.expiresAt || override.expiresAt > new Date())) {
      await this.redis.set(cacheKey, override.limitValue.toString(), 'EX', 300);
      return override.limitValue;
    }

    // Plan-based default
    const ctx = getCurrentTenantContext();
    const plan = ctx?.orgPlan ?? 'FREE';
    const limit = PLAN_QUOTA_MATRIX[plan]?.[quotaKey] ?? 0;

    await this.redis.set(cacheKey, limit.toString(), 'EX', 300);
    return limit;
  }

  async getCurrentUsage(quotaKey: QuotaKey): Promise<number> {
    const organizationId = requireOrganizationId();

    // Map quota keys to DB count queries
    const countQueries: Record<string, () => Promise<number>> = {
      max_members: () =>
        this.prisma.db.membership.count({ where: { organizationId } }),
      max_tools: () =>
        this.prisma.db.mcpTool.count(),
      max_api_keys: () =>
        this.prisma.db.apiKey.count(),
      max_backend_services: () =>
        this.prisma.db.backendService.count(),
      max_privacy_rules: () =>
        this.prisma.db.privacyRule.count(),
      max_invitations_pending: () =>
        this.prisma.db.invitation.count({
          where: { organizationId, acceptedAt: null, expiresAt: { gt: new Date() } },
        }),
    };

    const countFn = countQueries[quotaKey];
    if (!countFn) return 0;

    return countFn();
  }

  async checkQuota(quotaKey: QuotaKey, increment: number = 1): Promise<QuotaCheckResult> {
    const [limit, usage] = await Promise.all([
      this.getLimit(quotaKey),
      this.getCurrentUsage(quotaKey),
    ]);

    // -1 means unlimited
    if (limit === -1) {
      return { allowed: true, limit: -1, usage, remaining: Infinity };
    }

    const remaining = limit - usage;
    const allowed = usage + increment <= limit;

    return {
      allowed,
      limit,
      usage,
      remaining: Math.max(0, remaining),
      ...(allowed ? {} : {
        error: `Quota exceeded for ${quotaKey}. Current: ${usage}/${limit}. ` +
               `Upgrade your plan to increase this limit.`,
      }),
    };
  }

  async getAllQuotas(): Promise<QuotaStatus[]> {
    const ctx = getCurrentTenantContext();
    const plan = ctx?.orgPlan ?? 'FREE';
    const quotas = PLAN_QUOTA_MATRIX[plan];

    const results: QuotaStatus[] = [];

    for (const [key, limit] of Object.entries(quotas)) {
      const usage = await this.getCurrentUsage(key as QuotaKey);
      results.push({
        key: key as QuotaKey,
        limit,
        usage,
        remaining: limit === -1 ? -1 : Math.max(0, limit - usage),
        percentage: limit === -1 ? 0 : Math.round((usage / limit) * 100),
      });
    }

    return results;
  }
}

interface QuotaCheckResult {
  allowed: boolean;
  limit: number;
  usage: number;
  remaining: number;
  error?: string;
}

interface QuotaStatus {
  key: QuotaKey;
  limit: number;
  usage: number;
  remaining: number;
  percentage: number;
}
```

---

## 9. Usage Metering — Tracking What Tenants Consume

### What We Meter

```
METERED METRICS (tracked per time period):

REAL-TIME COUNTERS (Redis — sub-second resolution):
├─ api_calls:       Every API request → Redis INCR
├─ tool_executions:  Every MCP tool execution → Redis INCR
└─ webhook_deliveries: Every webhook HTTP POST → Redis INCR

PERIODIC AGGREGATES (DB — hourly/daily/monthly rollups):
├─ api_calls:        Hourly → daily → monthly aggregation
├─ tool_executions:   Same
└─ webhook_deliveries: Same

RESOURCE COUNTS (DB queries — on-demand):
├─ members:           SELECT COUNT(*) FROM memberships WHERE org_id = ?
├─ tools:             SELECT COUNT(*) FROM mcp_tools WHERE org_id = ?
├─ api_keys:          SELECT COUNT(*) FROM api_keys WHERE org_id = ?
├─ backend_services:   SELECT COUNT(*) FROM backend_services WHERE org_id = ?
└─ These are NOT metered. They're checked in real-time when enforcing quotas.
```

### Redis Counter Pattern

```typescript
// src/features/services/usage-meter.service.ts

@Injectable()
export class UsageMeterService {
  constructor(
    private readonly redis: RedisService,
  ) {}

  async increment(metricKey: string, orgId?: string): Promise<number> {
    const organizationId = orgId ?? requireOrganizationId();

    // Key format: usage:{orgId}:{metric}:{period}
    // Period = current minute (for rate limiting) or current hour (for metering)
    const minuteKey = this.minuteKey(organizationId, metricKey);
    const hourKey = this.hourKey(organizationId, metricKey);

    // Atomic pipeline: increment both minute and hour counters
    const pipeline = this.redis.pipeline();
    pipeline.incr(minuteKey);
    pipeline.expire(minuteKey, 120); // 2-minute TTL (covers current + previous minute)
    pipeline.incr(hourKey);
    pipeline.expire(hourKey, 7200); // 2-hour TTL
    const results = await pipeline.exec();

    // Return the minute counter (used for rate limiting)
    return results![0][1] as number;
  }

  async getMinuteCount(organizationId: string, metricKey: string): Promise<number> {
    const key = this.minuteKey(organizationId, metricKey);
    const value = await this.redis.get(key);
    return value ? parseInt(value, 10) : 0;
  }

  async getHourCount(organizationId: string, metricKey: string): Promise<number> {
    const key = this.hourKey(organizationId, metricKey);
    const value = await this.redis.get(key);
    return value ? parseInt(value, 10) : 0;
  }

  private minuteKey(orgId: string, metric: string): string {
    const minute = Math.floor(Date.now() / 60000);
    return `usage:${orgId}:${metric}:min:${minute}`;
  }

  private hourKey(orgId: string, metric: string): string {
    const hour = Math.floor(Date.now() / 3600000);
    return `usage:${orgId}:${metric}:hr:${hour}`;
  }
}
```

### Periodic Aggregation Job

```typescript
// src/features/jobs/usage-aggregation.processor.ts

@Processor('usage-aggregation')
export class UsageAggregationProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {
    super();
  }

  async process(job: Job<{ periodType: PeriodType }>): Promise<void> {
    const { periodType } = job.data;

    // Get all active orgs
    const orgs = await this.prisma.db.organization.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true },
    });

    const metrics = ['api_calls', 'tool_executions', 'webhook_deliveries'];
    const periodStart = this.getPeriodStart(periodType);

    for (const org of orgs) {
      for (const metric of metrics) {
        let count: number;

        if (periodType === 'HOURLY') {
          // Sum up the minute-level counters from Redis for the past hour
          count = await this.sumMinuteCounters(org.id, metric, 60);
        } else if (periodType === 'DAILY') {
          // Sum up hourly records from the DB
          count = await this.sumHourlyRecords(org.id, metric, periodStart);
        } else {
          // MONTHLY: sum daily records
          count = await this.sumDailyRecords(org.id, metric, periodStart);
        }

        if (count > 0) {
          await this.prisma.db.usageRecord.upsert({
            where: {
              organizationId_metricKey_periodStart_periodType: {
                organizationId: org.id,
                metricKey: metric,
                periodStart,
                periodType,
              },
            },
            update: { count },
            create: {
              organizationId: org.id,
              metricKey: metric,
              periodStart,
              periodType,
              count,
            },
          });
        }
      }
    }
  }

  private getPeriodStart(type: PeriodType): Date {
    const now = new Date();
    switch (type) {
      case 'HOURLY':
        return new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours());
      case 'DAILY':
        return new Date(now.getFullYear(), now.getMonth(), now.getDate());
      case 'MONTHLY':
        return new Date(now.getFullYear(), now.getMonth(), 1);
    }
  }

  private async sumMinuteCounters(orgId: string, metric: string, minutes: number): Promise<number> {
    const now = Math.floor(Date.now() / 60000);
    let total = 0;

    const pipeline = this.redis.pipeline();
    for (let i = 0; i < minutes; i++) {
      pipeline.get(`usage:${orgId}:${metric}:min:${now - i}`);
    }
    const results = await pipeline.exec();

    for (const [, value] of results!) {
      if (value) total += parseInt(value as string, 10);
    }

    return total;
  }

  private async sumHourlyRecords(orgId: string, metric: string, dayStart: Date): Promise<number> {
    const result = await this.prisma.db.usageRecord.aggregate({
      where: {
        organizationId: orgId,
        metricKey: metric,
        periodType: 'HOURLY',
        periodStart: { gte: dayStart },
      },
      _sum: { count: true },
    });
    return Number(result._sum.count ?? 0);
  }

  private async sumDailyRecords(orgId: string, metric: string, monthStart: Date): Promise<number> {
    const result = await this.prisma.db.usageRecord.aggregate({
      where: {
        organizationId: orgId,
        metricKey: metric,
        periodType: 'DAILY',
        periodStart: { gte: monthStart },
      },
      _sum: { count: true },
    });
    return Number(result._sum.count ?? 0);
  }
}
```

---

## 10. Quota Enforcement Guard

### Custom Decorator

```typescript
// src/features/decorators/check-quota.decorator.ts

import { SetMetadata } from '@nestjs/common';
import { QuotaKey } from '../constants/quota-limits';

export const QUOTA_META_KEY = 'check_quota';

export interface QuotaMeta {
  quotaKey: QuotaKey;
  increment?: number; // default: 1
}

export const CheckQuota = (quotaKey: QuotaKey, increment: number = 1) =>
  SetMetadata(QUOTA_META_KEY, { quotaKey, increment } as QuotaMeta);
```

### Guard Implementation

```typescript
// src/features/guards/quota.guard.ts

import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { QuotaService } from '../services/quota.service';
import { QUOTA_META_KEY, QuotaMeta } from '../decorators/check-quota.decorator';

@Injectable()
export class QuotaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly quotaService: QuotaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const quotaMeta = this.reflector.getAllAndOverride<QuotaMeta>(
      QUOTA_META_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!quotaMeta) return true;

    const result = await this.quotaService.checkQuota(
      quotaMeta.quotaKey,
      quotaMeta.increment ?? 1,
    );

    if (!result.allowed) {
      const ctx = getCurrentTenantContext();
      throw new ForbiddenException({
        error: 'QUOTA_EXCEEDED',
        message: result.error,
        quota: quotaMeta.quotaKey,
        limit: result.limit,
        usage: result.usage,
        currentPlan: ctx?.orgPlan ?? 'FREE',
        upgradeUrl: '/settings/billing/upgrade',
      });
    }

    return true;
  }
}
```

### Usage in Controllers

```typescript
// Example: Tool creation with quota enforcement

@Controller('admin/tools')
@UseGuards(AuthGuard, FeatureFlagGuard, QuotaGuard)
export class ToolsController {

  @Post()
  @Roles('ADMIN', 'OWNER')
  @CheckQuota('max_tools')  // ← Checks tool count before allowing creation
  async createTool(@Body() dto: CreateToolDto) {
    // Only reached if org hasn't exceeded tool quota
    return this.toolService.create(dto);
  }
}

// Example: API key creation with quota enforcement

@Controller('admin/api-keys')
@UseGuards(AuthGuard, QuotaGuard)
export class ApiKeysController {

  @Post()
  @Roles('ADMIN', 'OWNER')
  @CheckQuota('max_api_keys')
  async createApiKey(@Body() dto: CreateApiKeyDto) { ... }
}

// Example: Invitation creation with quota enforcement (already in Module 4,
// but now using the formal guard instead of inline count check)

@Controller('admin/invitations')
@UseGuards(AuthGuard, QuotaGuard)
export class InvitationController {

  @Post()
  @Roles('ADMIN', 'OWNER')
  @CheckQuota('max_members')  // checks total membership count
  async createInvitation(@Body() dto: CreateInvitationDto) { ... }
}
```

---

## 11. Per-Tenant Rate Limiting — Sliding Window in Redis

### Algorithm: Sliding Window Log

```
WHY SLIDING WINDOW (not fixed window):

Fixed Window Problem:
├─ Window: 00:00 - 01:00, limit 100 calls/min
├─ User makes 0 calls from 00:00 to 00:59
├─ User makes 100 calls at 00:59
├─ Window resets at 01:00
├─ User makes 100 calls at 01:00
├─ Result: 200 calls in 2 seconds — 2x the limit!
└─ This is the "boundary burst" problem.

Sliding Window Solution:
├─ For each request, count requests in the LAST 60 seconds
├─ 00:59 → count requests from 00:00 to 00:59 → 100 → at limit
├─ 01:00 → count requests from 00:01 to 01:00 → 100 → BLOCKED
├─ 01:01 → count requests from 00:02 to 01:01 → 99 → 1 allowed
└─ No boundary burst. Smooth rate limiting.

REDIS IMPLEMENTATION: Sorted Set (ZSET)
├─ Key: rate:{orgId}:{limitKey}
├─ Members: unique request IDs (timestamp + random)
├─ Scores: timestamp (epoch milliseconds)
├─ On each request:
│  1. ZREMRANGEBYSCORE — remove entries older than window
│  2. ZCARD — count remaining entries
│  3. If count < limit → ZADD current request
│  4. EXPIRE — set TTL to window size (auto-cleanup)
└─ All 4 steps in a single Redis MULTI/EXEC (atomic)
```

### Implementation

```typescript
// src/features/services/rate-limiter.service.ts

import { Injectable } from '@nestjs/common';
import { RedisService } from '../../common/redis/redis.service';
import { getCurrentTenantContext } from '../../tenant/tenant.storage';
import {
  PLAN_RATE_LIMITS,
  RateLimitKey,
} from '../constants/quota-limits';

@Injectable()
export class RateLimiterService {
  constructor(
    private readonly redis: RedisService,
    private readonly usageMeter: UsageMeterService,
  ) {}

  async checkRateLimit(
    limitKey: RateLimitKey,
    orgId?: string,
  ): Promise<RateLimitResult> {
    const organizationId = orgId ?? requireOrganizationId();
    const limit = await this.getEffectiveLimit(organizationId, limitKey);

    if (limit <= 0) {
      return {
        allowed: false,
        limit: 0,
        remaining: 0,
        retryAfter: 60,
        error: 'This feature is not available on your plan.',
      };
    }
    if (limit === -1) {
      return { allowed: true, limit: -1, remaining: Infinity, retryAfter: 0 };
    }

    const windowMs = this.getWindowMs(limitKey);
    const redisKey = `rate:${organizationId}:${limitKey}`;
    const now = Date.now();
    const windowStart = now - windowMs;
    const requestId = `${now}:${Math.random().toString(36).substring(2, 8)}`;

    // Atomic sliding window check
    const results = await this.redis
      .multi()
      .zremrangebyscore(redisKey, 0, windowStart)    // Remove expired
      .zcard(redisKey)                                // Count current
      .zadd(redisKey, now, requestId)                 // Add tentatively
      .expire(redisKey, Math.ceil(windowMs / 1000))   // Set TTL
      .exec();

    const currentCount = results![1][1] as number;

    if (currentCount >= limit) {
      // Over limit — remove the tentatively added entry
      await this.redis.zrem(redisKey, requestId);

      // Calculate retry-after from oldest entry in window
      const oldest = await this.redis.zrangebyscore(
        redisKey, windowStart, '+inf', 'LIMIT', 0, 1,
      );
      const retryAfter = oldest.length > 0
        ? Math.ceil((parseInt(oldest[0].split(':')[0], 10) + windowMs - now) / 1000)
        : Math.ceil(windowMs / 1000);

      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfter: Math.max(1, retryAfter),
      };
    }

    // Track usage (fire-and-forget for metering)
    this.usageMeter.increment(limitKey, organizationId).catch(() => {});

    return {
      allowed: true,
      limit,
      remaining: limit - currentCount - 1,
      retryAfter: 0,
    };
  }

  private async getEffectiveLimit(
    orgId: string,
    limitKey: RateLimitKey,
  ): Promise<number> {
    // Check per-tenant override
    const cacheKey = `rl:${orgId}:${limitKey}`;
    const cached = await this.redis.get(cacheKey);
    if (cached !== null) return parseInt(cached, 10);

    const override = await this.prisma.db.tenantQuotaOverride.findUnique({
      where: {
        organizationId_quotaKey: { organizationId: orgId, quotaKey: limitKey },
      },
    });

    if (override && (!override.expiresAt || override.expiresAt > new Date())) {
      await this.redis.set(cacheKey, override.limitValue.toString(), 'EX', 300);
      return override.limitValue;
    }

    // Plan-based default
    const ctx = getCurrentTenantContext();
    const plan = ctx?.orgPlan ?? 'FREE';
    const limit = PLAN_RATE_LIMITS[plan]?.[limitKey] ?? 0;

    await this.redis.set(cacheKey, limit.toString(), 'EX', 300);
    return limit;
  }

  private getWindowMs(limitKey: RateLimitKey): number {
    if (limitKey.endsWith('_per_minute')) return 60_000;
    if (limitKey.endsWith('_per_hour')) return 3_600_000;
    return 60_000; // default: 1 minute
  }
}

interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfter: number;
  error?: string;
}
```

---

## 12. Rate Limiter NestJS Integration

### Global Rate Limit Interceptor

```typescript
// src/features/interceptors/tenant-rate-limit.interceptor.ts

import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { RateLimiterService } from '../services/rate-limiter.service';
import { getCurrentTenantContext } from '../../tenant/tenant.storage';

@Injectable()
export class TenantRateLimitInterceptor implements NestInterceptor {
  constructor(private readonly rateLimiter: RateLimiterService) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    const tenantCtx = getCurrentTenantContext();
    if (!tenantCtx?.organizationId) {
      return next.handle(); // no tenant context → skip rate limiting
    }

    const result = await this.rateLimiter.checkRateLimit('api_calls_per_minute');

    // Set rate limit headers regardless of outcome
    const response = context.switchToHttp().getResponse();
    response.setHeader('X-RateLimit-Limit', result.limit);
    response.setHeader('X-RateLimit-Remaining', Math.max(0, result.remaining));

    if (!result.allowed) {
      response.setHeader('Retry-After', result.retryAfter);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'RATE_LIMIT_EXCEEDED',
          message: `Rate limit exceeded. Try again in ${result.retryAfter} seconds.`,
          limit: result.limit,
          retryAfter: result.retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return next.handle();
  }
}
```

### Endpoint-Specific Rate Limits

```typescript
// Custom decorator for tool execution rate limiting

export const RATE_LIMIT_META = 'rate_limit_key';

export const RateLimit = (key: RateLimitKey) => SetMetadata(RATE_LIMIT_META, key);

// Usage in MCP tool execution controller
@Controller('mcp')
export class McpController {

  @Post('execute')
  @RateLimit('tool_executions_per_minute')  // ← Separate from API call rate limit
  async executeTool(@Body() dto: ExecuteToolDto) {
    // Rate limited per org at tool_executions_per_minute
  }
}
```

### Registration in App Module

```typescript
// src/app.module.ts

@Module({
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: TenantRateLimitInterceptor,
    },
  ],
})
export class AppModule {}
```

---

## 13. Tenant Configuration Override System

### Override Model

```
TENANT CONFIGURATION HIERARCHY:

1. HARDCODED DEFAULTS (in code)
   └─ defaultOrgSettings() from Module 4

2. PLAN-BASED LIMITS (in code)
   └─ PLAN_FEATURE_MATRIX + PLAN_QUOTA_MATRIX + PLAN_RATE_LIMITS

3. ORGANIZATION SETTINGS (in DB — tenant-editable)
   └─ Organization.settings JSON column (Module 4)
   └─ Tenant admins can change: notifications, password policy, branding

4. PLATFORM OVERRIDES (in DB — platform-admin-only)
   └─ TenantFeatureOverride table (feature flags)
   └─ TenantQuotaOverride table (quota limits + rate limits)
   └─ These override the plan defaults for ONE specific org

MERGE ORDER (later wins):
  hardcoded defaults
    → plan-based matrix
      → org settings (JSON)
        → platform overrides (DB records)
          = EFFECTIVE CONFIGURATION
```

### Override Service

```typescript
// src/features/services/override.service.ts

@Injectable()
export class OverrideService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly featureFlagService: FeatureFlagService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async setFeatureOverride(
    orgId: string,
    dto: SetFeatureOverrideDto,
    grantedBy: string,
  ): Promise<TenantFeatureOverride> {
    const override = await this.prisma.db.tenantFeatureOverride.upsert({
      where: {
        organizationId_featureKey: {
          organizationId: orgId,
          featureKey: dto.featureKey,
        },
      },
      update: {
        enabled: dto.enabled,
        reason: dto.reason,
        grantedBy,
        expiresAt: dto.expiresAt ?? null,
      },
      create: {
        organizationId: orgId,
        featureKey: dto.featureKey,
        enabled: dto.enabled,
        reason: dto.reason,
        grantedBy,
        expiresAt: dto.expiresAt ?? null,
      },
    });

    // Invalidate cache
    await this.featureFlagService.invalidateCache(orgId, dto.featureKey);

    this.eventEmitter.emit('override.feature_changed', {
      organizationId: orgId,
      featureKey: dto.featureKey,
      enabled: dto.enabled,
      grantedBy,
    });

    return override;
  }

  async setQuotaOverride(
    orgId: string,
    dto: SetQuotaOverrideDto,
    grantedBy: string,
  ): Promise<TenantQuotaOverride> {
    const override = await this.prisma.db.tenantQuotaOverride.upsert({
      where: {
        organizationId_quotaKey: {
          organizationId: orgId,
          quotaKey: dto.quotaKey,
        },
      },
      update: {
        limitValue: dto.limitValue,
        reason: dto.reason,
        grantedBy,
        expiresAt: dto.expiresAt ?? null,
      },
      create: {
        organizationId: orgId,
        quotaKey: dto.quotaKey,
        limitValue: dto.limitValue,
        reason: dto.reason,
        grantedBy,
        expiresAt: dto.expiresAt ?? null,
      },
    });

    // Invalidate cache
    await this.redis.del(`quota:${orgId}:${dto.quotaKey}`);
    await this.redis.del(`rl:${orgId}:${dto.quotaKey}`);

    this.eventEmitter.emit('override.quota_changed', {
      organizationId: orgId,
      quotaKey: dto.quotaKey,
      limitValue: dto.limitValue,
      grantedBy,
    });

    return override;
  }

  async removeFeatureOverride(orgId: string, featureKey: string): Promise<void> {
    await this.prisma.db.tenantFeatureOverride.deleteMany({
      where: { organizationId: orgId, featureKey },
    });
    await this.featureFlagService.invalidateCache(orgId, featureKey);
  }

  async removeQuotaOverride(orgId: string, quotaKey: string): Promise<void> {
    await this.prisma.db.tenantQuotaOverride.deleteMany({
      where: { organizationId: orgId, quotaKey },
    });
    await this.redis.del(`quota:${orgId}:${quotaKey}`);
    await this.redis.del(`rl:${orgId}:${quotaKey}`);
  }

  async listOverrides(orgId: string): Promise<AllOverrides> {
    const [features, quotas] = await Promise.all([
      this.prisma.db.tenantFeatureOverride.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.db.tenantQuotaOverride.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return { features, quotas };
  }
}
```

---

## 14. Configuration Resolution Hierarchy

### Visual Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│  CONFIGURATION RESOLUTION — EXAMPLE                                  │
│                                                                      │
│  Org: "acme-corp"    Plan: STARTER                                  │
│                                                                      │
│  Feature: sso_saml                                                   │
│  ├─ Plan matrix: STARTER.sso_saml = false                           │
│  ├─ Override: { enabled: true, reason: "Q4 trial", expiresAt: Dec } │
│  └─ EFFECTIVE: true  (override wins)                                │
│                                                                      │
│  Quota: max_tools                                                    │
│  ├─ Plan matrix: STARTER.max_tools = 25                             │
│  ├─ Override: { limitValue: 50, reason: "Large team" }              │
│  └─ EFFECTIVE: 50  (override wins)                                  │
│                                                                      │
│  Rate limit: api_calls_per_minute                                    │
│  ├─ Plan matrix: STARTER.api_calls_per_minute = 1000                │
│  ├─ Override: none                                                   │
│  └─ EFFECTIVE: 1000  (plan default)                                 │
│                                                                      │
│  Setting: security.mfaRequired                                       │
│  ├─ Hardcoded default: false                                        │
│  ├─ Plan feature: STARTER.mfa_required = false                      │
│  ├─ Org settings: security.mfaRequired = true  (admin set this)    │
│  └─ EFFECTIVE: true  (org setting wins for settings, not features)  │
│     NOTE: The org CAN set mfaRequired even though the plan doesn't  │
│     "require" it. The feature flag gates whether the system FORCES   │
│     MFA; the setting lets the admin opt IN voluntarily.              │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 15. Effective Configuration Service — The Unified API

```typescript
// src/features/services/effective-config.service.ts

@Injectable()
export class EffectiveConfigService {
  constructor(
    private readonly featureFlagService: FeatureFlagService,
    private readonly quotaService: QuotaService,
    private readonly rateLimiterService: RateLimiterService,
    private readonly orgSettingsService: OrgSettingsService,
  ) {}

  async getEffectiveConfig(orgId?: string): Promise<EffectiveConfig> {
    const [features, quotas, settings] = await Promise.all([
      this.featureFlagService.getAllFeatures(orgId),
      this.quotaService.getAllQuotas(),
      this.orgSettingsService.getSettings(),
    ]);

    const ctx = getCurrentTenantContext();

    return {
      plan: ctx?.orgPlan ?? 'FREE',
      features,
      quotas,
      settings,
    };
  }
}

interface EffectiveConfig {
  plan: string;
  features: Record<string, boolean>;
  quotas: QuotaStatus[];
  settings: OrgSettings;
}
```

---

## 16. Caching Strategy — Redis + In-Memory

### Cache Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  TWO-LEVEL CACHE                                                     │
│                                                                      │
│  Level 1: IN-MEMORY (Node.js process)                               │
│  ├─ Data structure: Map<string, { value, expiresAt }>               │
│  ├─ TTL: 60 seconds                                                 │
│  ├─ Scope: per NestJS process (not shared across pods)              │
│  ├─ Cost: O(1) lookup, ~0μs                                        │
│  ├─ Invalidation: direct delete (same process only)                 │
│  └─ Use case: feature flags checked on EVERY request                │
│                                                                      │
│  Level 2: REDIS                                                     │
│  ├─ TTL: 5 minutes                                                  │
│  ├─ Scope: shared across all NestJS pods                            │
│  ├─ Cost: ~0.5ms network round-trip                                │
│  ├─ Invalidation: key delete (affects all pods after L1 expires)   │
│  └─ Use case: authoritative cache, L1 populates from here          │
│                                                                      │
│  CACHE KEY PATTERNS:                                                │
│  ├─ ff:{orgId}:{featureKey}    → "0" or "1"                       │
│  ├─ quota:{orgId}:{quotaKey}   → limit number as string            │
│  ├─ rl:{orgId}:{limitKey}      → rate limit number as string       │
│  ├─ rate:{orgId}:{limitKey}    → ZSET of request timestamps        │
│  ├─ usage:{orgId}:{metric}:min:{epochMinute} → counter             │
│  ├─ usage:{orgId}:{metric}:hr:{epochHour}    → counter             │
│  └─ org-settings:{orgId}       → JSON string                       │
│                                                                      │
│  INVALIDATION TRIGGERS:                                             │
│  ├─ Plan change   → delete ff:*, quota:*, rl:* for that org        │
│  ├─ Override CRUD → delete specific ff: or quota:/rl: key          │
│  ├─ Settings update → delete org-settings: key                     │
│  └─ Cross-pod propagation: L1 has 60s TTL, so worst case 60s stale │
│                                                                      │
│  WHY NOT PUB/SUB FOR L1 INVALIDATION:                               │
│  ├─ 60 seconds of staleness is acceptable for feature flags         │
│  ├─ Feature flags don't change often (hours/days, not seconds)      │
│  ├─ Adding pub/sub adds complexity for negligible benefit           │
│  └─ If needed later: Redis pub/sub channel "config-invalidation"   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 17. Usage Dashboard API

### Endpoints

```typescript
// src/features/controllers/usage.controller.ts

@Controller('admin/usage')
@UseGuards(AuthGuard)
export class UsageController {
  constructor(
    private readonly quotaService: QuotaService,
    private readonly usageQueryService: UsageQueryService,
  ) {}

  @Get('quotas')
  @Roles('MEMBER', 'ADMIN', 'OWNER')
  async getQuotaStatus(): Promise<QuotaStatus[]> {
    return this.quotaService.getAllQuotas();
  }

  @Get('metrics')
  @Roles('ADMIN', 'OWNER')
  async getUsageMetrics(
    @Query() query: UsageMetricsQueryDto,
  ): Promise<UsageMetricsResponse> {
    return this.usageQueryService.getMetrics({
      metricKey: query.metric,
      periodType: query.period ?? 'DAILY',
      startDate: query.startDate ?? thirtyDaysAgo(),
      endDate: query.endDate ?? new Date(),
    });
  }

  @Get('summary')
  @Roles('ADMIN', 'OWNER')
  async getUsageSummary(): Promise<UsageSummary> {
    const [quotas, features, monthlyUsage] = await Promise.all([
      this.quotaService.getAllQuotas(),
      this.featureFlagService.getAllFeatures(),
      this.usageQueryService.getCurrentMonthSummary(),
    ]);

    return { quotas, features, monthlyUsage };
  }
}
```

### Usage Query Service

```typescript
// src/features/services/usage-query.service.ts

@Injectable()
export class UsageQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async getMetrics(params: UsageMetricsParams): Promise<UsageMetricsResponse> {
    const orgId = requireOrganizationId();

    const records = await this.prisma.db.usageRecord.findMany({
      where: {
        organizationId: orgId,
        metricKey: params.metricKey,
        periodType: params.periodType,
        periodStart: {
          gte: params.startDate,
          lte: params.endDate,
        },
      },
      orderBy: { periodStart: 'asc' },
    });

    return {
      metric: params.metricKey,
      period: params.periodType,
      dataPoints: records.map(r => ({
        timestamp: r.periodStart.toISOString(),
        value: Number(r.count),
      })),
      total: records.reduce((sum, r) => sum + Number(r.count), 0),
    };
  }

  async getCurrentMonthSummary(): Promise<MonthlyUsageSummary> {
    const orgId = requireOrganizationId();
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

    const metrics = ['api_calls', 'tool_executions', 'webhook_deliveries'];
    const summary: Record<string, number> = {};

    for (const metric of metrics) {
      const result = await this.prisma.db.usageRecord.aggregate({
        where: {
          organizationId: orgId,
          metricKey: metric,
          periodType: 'DAILY',
          periodStart: { gte: monthStart },
        },
        _sum: { count: true },
      });
      summary[metric] = Number(result._sum.count ?? 0);
    }

    return { month: monthStart.toISOString(), metrics: summary };
  }
}
```

---

## 18. Usage Alerts & Notifications

### Alert Thresholds

```
ALERT THRESHOLDS:

80% of quota reached → WARNING
├─ In-app banner: "You've used 80% of your tool quota (4/5). Upgrade for more."
├─ Email to OWNER + ADMINs (once per quota per 24h — deduplicated)
└─ Prometheus metric: quota_warning_total{org_id, quota_key}

100% of quota reached → HARD BLOCK
├─ API returns 403 with structured error (see QuotaGuard)
├─ In-app modal: "You've reached your limit. Upgrade or remove existing resources."
├─ Email to OWNER (once, on first hit)
└─ Prometheus metric: quota_exceeded_total{org_id, quota_key}

90% of rate limit → SOFT WARNING (headers only)
├─ Response header: X-RateLimit-Warning: approaching
├─ No email (too frequent)
└─ Prometheus metric: rate_limit_warning_total{org_id, limit_key}
```

### Alert Job

```typescript
// src/features/jobs/quota-alert.processor.ts

@Processor('quota-alerts')
export class QuotaAlertProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quotaService: QuotaService,
    private readonly emailService: EmailService,
    private readonly redis: RedisService,
  ) {
    super();
  }

  async process(): Promise<void> {
    const orgs = await this.prisma.db.organization.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, plan: true },
    });

    for (const org of orgs) {
      const quotas = await this.quotaService.getAllQuotas();

      for (const quota of quotas) {
        if (quota.limit === -1) continue; // unlimited

        const percentage = quota.percentage;

        if (percentage >= 80 && percentage < 100) {
          await this.sendWarningIfNotRecent(org.id, quota);
        }
      }
    }
  }

  private async sendWarningIfNotRecent(
    orgId: string,
    quota: QuotaStatus,
  ): Promise<void> {
    // Deduplicate: only send once per 24 hours per quota per org
    const dedupeKey = `quota-alert:${orgId}:${quota.key}`;
    const alreadySent = await this.redis.get(dedupeKey);
    if (alreadySent) return;

    // Find admins
    const admins = await this.prisma.db.membership.findMany({
      where: { organizationId: orgId, role: { in: ['OWNER', 'ADMIN'] } },
      include: { user: { select: { email: true, name: true } } },
    });

    for (const admin of admins) {
      await this.emailService.send({
        to: admin.user.email,
        template: 'quota-warning',
        data: {
          userName: admin.user.name,
          quotaName: this.humanize(quota.key),
          usage: quota.usage,
          limit: quota.limit,
          percentage: quota.percentage,
          upgradeUrl: `${process.env.FRONTEND_URL}/settings/billing/upgrade`,
        },
      });
    }

    // Mark as sent (24-hour TTL)
    await this.redis.set(dedupeKey, '1', 'EX', 86400);
  }

  private humanize(key: string): string {
    return key.replace(/_/g, ' ').replace(/^max /, '');
  }
}
```

---

## 19. Quota Exceeded Behavior — Graceful Degradation

### Behavior Matrix

```
┌──────────────────┬─────────────────────────────────────────────────┐
│ Quota Exceeded   │ Behavior                                        │
├──────────────────┼─────────────────────────────────────────────────┤
│ max_tools        │ Block tool creation. Existing tools still work. │
│                  │ Users can delete tools to free up quota.        │
├──────────────────┼─────────────────────────────────────────────────┤
│ max_members      │ Block new invitations. Existing members stay.   │
│                  │ Org admin can remove members to free up quota.  │
├──────────────────┼─────────────────────────────────────────────────┤
│ max_api_keys     │ Block new key creation. Existing keys work.     │
│                  │ Admin can delete keys to free up quota.         │
├──────────────────┼─────────────────────────────────────────────────┤
│ rate limit       │ 429 response with Retry-After header.           │
│                  │ Client should exponential backoff.              │
│                  │ No data loss — just delayed.                    │
├──────────────────┼─────────────────────────────────────────────────┤
│ max_storage_mb   │ Block file uploads. Existing files accessible.  │
│                  │ Admin can delete files to free up quota.        │
└──────────────────┴─────────────────────────────────────────────────┘

IMPORTANT PRINCIPLE: Quotas only block CREATION of new resources.
They NEVER block access to existing resources.
A user who hits the tool limit can still execute their existing tools.
```

---

## 20. Platform Admin — Override & Management UI

### Platform Admin Endpoints

```typescript
// src/platform/controllers/platform-config.controller.ts

@Controller('platform/config')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class PlatformConfigController {
  constructor(private readonly overrideService: OverrideService) {}

  @Get(':orgId/overrides')
  async listOverrides(
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ): Promise<AllOverrides> {
    return this.overrideService.listOverrides(orgId);
  }

  @Post(':orgId/features')
  async setFeatureOverride(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: SetFeatureOverrideDto,
    @CurrentUser() admin: JwtPayload,
  ): Promise<TenantFeatureOverride> {
    return this.overrideService.setFeatureOverride(orgId, dto, admin.sub);
  }

  @Delete(':orgId/features/:featureKey')
  async removeFeatureOverride(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('featureKey') featureKey: string,
  ): Promise<void> {
    return this.overrideService.removeFeatureOverride(orgId, featureKey);
  }

  @Post(':orgId/quotas')
  async setQuotaOverride(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: SetQuotaOverrideDto,
    @CurrentUser() admin: JwtPayload,
  ): Promise<TenantQuotaOverride> {
    return this.overrideService.setQuotaOverride(orgId, dto, admin.sub);
  }

  @Delete(':orgId/quotas/:quotaKey')
  async removeQuotaOverride(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('quotaKey') quotaKey: string,
  ): Promise<void> {
    return this.overrideService.removeQuotaOverride(orgId, quotaKey);
  }

  @Get(':orgId/effective')
  async getEffectiveConfig(
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ): Promise<EffectiveConfig> {
    return this.effectiveConfigService.getEffectiveConfig(orgId);
  }
}
```

### DTOs

```typescript
// src/features/dto/set-feature-override.dto.ts

export class SetFeatureOverrideDto {
  @IsString()
  featureKey: string;

  @IsBoolean()
  enabled: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

// src/features/dto/set-quota-override.dto.ts

export class SetQuotaOverrideDto {
  @IsString()
  quotaKey: string;

  @IsInt()
  @Min(-1) // -1 = unlimited
  limitValue: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
```

---

## 21. Prisma Schema Additions

### Complete New Models

```prisma
// ─── Add to schema.prisma ───

enum PeriodType {
  HOURLY
  DAILY
  MONTHLY
}

model TenantFeatureOverride {
  id             String    @id @default(uuid()) @db.Uuid
  organizationId String    @map("organization_id") @db.Uuid
  featureKey     String    @map("feature_key")
  enabled        Boolean
  reason         String?
  grantedBy      String    @map("granted_by") @db.Uuid
  expiresAt      DateTime? @map("expires_at")
  createdAt      DateTime  @default(now()) @map("created_at")
  updatedAt      DateTime  @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, featureKey])
  @@index([expiresAt])
  @@map("tenant_feature_overrides")
}

model TenantQuotaOverride {
  id             String    @id @default(uuid()) @db.Uuid
  organizationId String    @map("organization_id") @db.Uuid
  quotaKey       String    @map("quota_key")
  limitValue     Int       @map("limit_value")
  reason         String?
  grantedBy      String    @map("granted_by") @db.Uuid
  expiresAt      DateTime? @map("expires_at")
  createdAt      DateTime  @default(now()) @map("created_at")
  updatedAt      DateTime  @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, quotaKey])
  @@index([expiresAt])
  @@map("tenant_quota_overrides")
}

model UsageRecord {
  id             String     @id @default(uuid()) @db.Uuid
  organizationId String     @map("organization_id") @db.Uuid
  metricKey      String     @map("metric_key")
  periodStart    DateTime   @map("period_start")
  periodType     PeriodType @map("period_type")
  count          BigInt     @default(0)
  createdAt      DateTime   @default(now()) @map("created_at")
  updatedAt      DateTime   @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, metricKey, periodStart, periodType])
  @@index([organizationId, metricKey, periodStart])
  @@index([periodStart])
  @@map("usage_records")
}

// ─── Add relations to Organization model ───
// In the existing Organization model, add:
//   featureOverrides   TenantFeatureOverride[]
//   quotaOverrides     TenantQuotaOverride[]
//   usageRecords       UsageRecord[]
```

### SQL Migration for Partitioning UsageRecords

```sql
-- usage_records will grow large. Partition by period_start (monthly).
-- Prisma 6 manages the base table. We add partitioning at the SQL level.

-- Step 1: After initial migration, convert to partitioned table
-- (Run manually or in a separate migration script)

-- Create partitioned version
CREATE TABLE usage_records_partitioned (
  LIKE usage_records INCLUDING ALL
) PARTITION BY RANGE (period_start);

-- Create monthly partitions (auto-generate these for 12 months ahead)
CREATE TABLE usage_records_y2026m10 PARTITION OF usage_records_partitioned
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE usage_records_y2026m11 PARTITION OF usage_records_partitioned
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE usage_records_y2026m12 PARTITION OF usage_records_partitioned
  FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
-- ... generate 12 months ahead

-- Swap tables
ALTER TABLE usage_records RENAME TO usage_records_old;
ALTER TABLE usage_records_partitioned RENAME TO usage_records;

-- Migrate data
INSERT INTO usage_records SELECT * FROM usage_records_old;
DROP TABLE usage_records_old;

-- Auto-create future partitions via pg_partman or a cron job
```

---

## 22. API Endpoints — Complete Route Map

### Tenant-Facing Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | `/admin/features` | VIEWER+ | Get all feature flags for current org |
| GET | `/admin/usage/quotas` | MEMBER+ | Get quota status (usage/limit) |
| GET | `/admin/usage/metrics` | ADMIN+ | Get usage metrics (time series) |
| GET | `/admin/usage/summary` | ADMIN+ | Get monthly usage summary |
| GET | `/admin/config/effective` | ADMIN+ | Get full effective configuration |

### Platform Admin Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | `/platform/config/:orgId/overrides` | PLATFORM_ADMIN | List all overrides for org |
| POST | `/platform/config/:orgId/features` | PLATFORM_ADMIN | Set feature flag override |
| DELETE | `/platform/config/:orgId/features/:key` | PLATFORM_ADMIN | Remove feature override |
| POST | `/platform/config/:orgId/quotas` | PLATFORM_ADMIN | Set quota override |
| DELETE | `/platform/config/:orgId/quotas/:key` | PLATFORM_ADMIN | Remove quota override |
| GET | `/platform/config/:orgId/effective` | PLATFORM_ADMIN | Get effective config for org |
| GET | `/platform/usage/top` | PLATFORM_ADMIN | Top orgs by usage |
| GET | `/platform/usage/:orgId` | PLATFORM_ADMIN | Usage metrics for specific org |

---

## 23. NestJS Module Architecture

### Module Structure

```
src/features/
├── features.module.ts
├── constants/
│   ├── feature-matrix.ts           # PLAN_FEATURE_MATRIX, FEATURE_KEYS
│   └── quota-limits.ts             # PLAN_QUOTA_MATRIX, PLAN_RATE_LIMITS, QUOTA_KEYS
├── controllers/
│   ├── features.controller.ts      # GET /admin/features
│   ├── usage.controller.ts         # GET /admin/usage/*
│   └── effective-config.controller.ts
├── services/
│   ├── feature-flag.service.ts     # Feature flag resolution engine
│   ├── quota.service.ts            # Quota check/enforcement
│   ├── rate-limiter.service.ts     # Sliding window rate limiting
│   ├── usage-meter.service.ts      # Redis increment counters
│   ├── usage-query.service.ts      # DB query for usage history
│   ├── override.service.ts         # Feature/quota override CRUD
│   └── effective-config.service.ts # Unified config resolution
├── guards/
│   ├── feature-flag.guard.ts       # @RequireFeature decorator handler
│   └── quota.guard.ts              # @CheckQuota decorator handler
├── decorators/
│   ├── require-feature.decorator.ts
│   ├── check-quota.decorator.ts
│   └── rate-limit.decorator.ts
├── interceptors/
│   └── tenant-rate-limit.interceptor.ts  # Global per-tenant rate limiting
├── jobs/
│   ├── usage-aggregation.processor.ts    # Hourly/daily/monthly rollups
│   ├── quota-alert.processor.ts          # 80% warning emails
│   └── override-expiry.processor.ts      # Cleanup expired overrides
├── dto/
│   ├── set-feature-override.dto.ts
│   ├── set-quota-override.dto.ts
│   └── usage-metrics-query.dto.ts
└── listeners/
    └── plan-change.listener.ts     # Invalidate caches on plan change
```

### Module Registration

```typescript
// src/features/features.module.ts

@Module({
  imports: [
    BullModule.registerQueue(
      { name: 'usage-aggregation' },
      { name: 'quota-alerts' },
    ),
    DatabaseModule,
    TenantModule,
    RedisModule,
    EmailModule,
  ],
  controllers: [
    FeaturesController,
    UsageController,
    EffectiveConfigController,
  ],
  providers: [
    FeatureFlagService,
    QuotaService,
    RateLimiterService,
    UsageMeterService,
    UsageQueryService,
    OverrideService,
    EffectiveConfigService,
    FeatureFlagGuard,
    QuotaGuard,
    TenantRateLimitInterceptor,
    UsageAggregationProcessor,
    QuotaAlertProcessor,
    OverrideExpiryProcessor,
    PlanChangeListener,
  ],
  exports: [
    FeatureFlagService,
    QuotaService,
    RateLimiterService,
    UsageMeterService,
    FeatureFlagGuard,
    QuotaGuard,
  ],
})
export class FeaturesModule {}
```

### Plan Change Listener

```typescript
// src/features/listeners/plan-change.listener.ts

@Injectable()
export class PlanChangeListener {
  constructor(
    private readonly featureFlagService: FeatureFlagService,
    private readonly redis: RedisService,
  ) {}

  @OnEvent('org.plan_changed')
  async handlePlanChange(event: {
    organizationId: string;
    oldPlan: string;
    newPlan: string;
  }): Promise<void> {
    // Invalidate ALL cached config for this org
    await this.featureFlagService.invalidateCache(event.organizationId);

    // Clear quota and rate limit caches
    const keys = await this.redis.keys(`quota:${event.organizationId}:*`);
    const rlKeys = await this.redis.keys(`rl:${event.organizationId}:*`);
    const allKeys = [...keys, ...rlKeys];

    if (allKeys.length > 0) {
      await this.redis.del(...allKeys);
    }
  }
}
```

---

## 24. Background Jobs

### Job Schedule

```
RECURRING JOBS:

1. Usage Aggregation — Hourly
   ├─ Queue: usage-aggregation
   ├─ Schedule: every hour at :05 (5 minutes past the hour)
   ├─ Action: aggregate Redis minute counters → DB hourly records
   └─ Also: daily at 00:15, monthly at 00:30

2. Quota Alerts — Daily
   ├─ Queue: quota-alerts
   ├─ Schedule: every day at 09:00 UTC
   ├─ Action: check all orgs, send 80% warnings
   └─ Deduplicated: max 1 email per quota per org per 24h

3. Override Expiry Cleanup — Daily
   ├─ Queue: (inline, not a separate queue)
   ├─ Schedule: every day at 02:00 UTC
   ├─ Action: delete expired overrides, invalidate their caches
   └─ Keeps the override table clean

4. Usage Records Retention — Weekly
   ├─ Queue: (inline)
   ├─ Schedule: every Sunday at 03:00 UTC
   ├─ Action: delete HOURLY records older than 7 days
   │  (DAILY and MONTHLY records are kept per plan audit retention)
   └─ Prevents unbounded table growth
```

### Cron Setup

```typescript
// src/features/features-cron.service.ts

import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

@Injectable()
export class FeaturesCronService {
  constructor(
    @InjectQueue('usage-aggregation') private readonly aggQueue: Queue,
    @InjectQueue('quota-alerts') private readonly alertQueue: Queue,
  ) {}

  @Cron('5 * * * *') // Every hour at :05
  async aggregateHourly() {
    await this.aggQueue.add('aggregate', { periodType: 'HOURLY' });
  }

  @Cron('15 0 * * *') // Daily at 00:15
  async aggregateDaily() {
    await this.aggQueue.add('aggregate', { periodType: 'DAILY' });
  }

  @Cron('30 0 1 * *') // Monthly on 1st at 00:30
  async aggregateMonthly() {
    await this.aggQueue.add('aggregate', { periodType: 'MONTHLY' });
  }

  @Cron('0 9 * * *') // Daily at 09:00 UTC
  async checkQuotaAlerts() {
    await this.alertQueue.add('check', {});
  }

  @Cron('0 2 * * *') // Daily at 02:00 UTC
  async cleanupExpiredOverrides() {
    await this.prisma.db.tenantFeatureOverride.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    await this.prisma.db.tenantQuotaOverride.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
  }

  @Cron('0 3 * * 0') // Weekly on Sunday at 03:00 UTC
  async cleanupOldUsageRecords() {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    await this.prisma.db.usageRecord.deleteMany({
      where: {
        periodType: 'HOURLY',
        periodStart: { lt: sevenDaysAgo },
      },
    });
  }
}
```

---

## 25. Testing Strategy

### Test Categories

```
UNIT TESTS (~35 tests):
├─ FeatureFlagService:
│  ├─ Returns plan default when no override exists
│  ├─ Returns override value when override exists
│  ├─ Ignores expired overrides (falls back to plan)
│  ├─ Returns false for unknown feature keys
│  ├─ In-memory cache serves on L1 hit
│  ├─ Redis cache serves on L2 hit (populates L1)
│  └─ Cache invalidation clears both levels
├─ QuotaService:
│  ├─ Returns correct limit per plan
│  ├─ Returns override limit when set
│  ├─ getCurrentUsage returns correct count per resource
│  ├─ checkQuota allows when under limit
│  ├─ checkQuota blocks when at/over limit
│  └─ Unlimited (-1) always allows
├─ RateLimiterService:
│  ├─ Allows requests under limit
│  ├─ Blocks requests over limit
│  ├─ Sliding window doesn't suffer boundary burst
│  ├─ Returns correct Retry-After value
│  └─ Respects per-tenant overrides
├─ UsageMeterService:
│  ├─ Increments minute and hour counters atomically
│  └─ Counters expire after TTL

INTEGRATION TESTS (~20 tests):
├─ Feature flag guard blocks controller when feature disabled
├─ Feature flag guard allows controller when feature enabled
├─ Feature flag guard allows when override enables feature on lower plan
├─ Quota guard blocks creation when quota exceeded
├─ Quota guard allows creation when under quota
├─ Rate limiter returns 429 with headers when over limit
├─ Rate limiter passes requests under limit with remaining count
├─ Plan change invalidates all cached config
├─ Override CRUD: create, read, update, delete, with cache invalidation
├─ Usage aggregation: minute Redis → hourly DB record
├─ Quota alert: sends email at 80%, deduplicates within 24h

E2E TESTS (~10 tests):
├─ FREE org cannot access SSO endpoint (403 with upgrade prompt)
├─ FREE org with SSO override CAN access SSO endpoint
├─ FREE org can create 5 tools, 6th is blocked (403)
├─ FREE org hits rate limit, gets 429 with Retry-After
├─ Plan upgrade → previously blocked feature now works
├─ Usage dashboard returns correct metrics after API calls
├─ Platform admin sets override → tenant sees new limit
├─ Override expires → tenant reverts to plan default
```

---

## 26. Security Considerations

```
SECURITY CHECKLIST:

□ Feature flags default to FALSE for unknown keys (deny by default)
□ Quotas default to 0 for unknown keys (deny by default)
□ Override CRUD is platform-admin-only (not tenant admin)
□ Tenant admins cannot see overrides (no "why is my limit 50?" leakage)
□ Rate limit uses org-scoped keys (not user-scoped — prevents single-user abuse)
□ Redis ZSET entries expire automatically (no unbounded growth)
□ Usage metering is fire-and-forget (doesn't block API response on failure)
□ Rate limit headers don't leak org ID (use generic limit/remaining/retry-after)
□ In-memory cache has bounded TTL (60s — prevents stale allow on feature revocation)
□ Override reason field is stored for audit trail
□ Override grantedBy tracks who made the change
□ Expired overrides are cleaned up daily (don't accumulate in DB)
□ Usage records are partitioned (prevent single-table bloat)
□ HOURLY records are cleaned up weekly (only DAILY/MONTHLY retained long-term)
□ Plan change triggers immediate cache invalidation (no window of wrong limits)
□ Quota checks are performed at the guard level (before controller logic runs)
□ Rate limiter atomic check-and-add prevents TOCTOU race conditions
```

---

## 27. Observability & Metrics

### Prometheus Metrics

```
COUNTERS:
├─ feature_flag_check_total{feature, plan, result}        — flag evaluations
├─ feature_flag_denied_total{feature, plan}                — blocked by feature gate
├─ quota_check_total{quota, plan, result}                  — quota evaluations
├─ quota_exceeded_total{quota, plan, org_id}               — blocked by quota
├─ rate_limit_check_total{limit_key, plan, result}         — rate limit evaluations
├─ rate_limit_exceeded_total{limit_key, plan, org_id}      — blocked by rate limit
├─ usage_increment_total{metric, org_id}                   — usage counter increments
├─ override_created_total{type, key}                       — overrides created
├─ override_expired_total{type, key}                       — overrides that expired
└─ quota_warning_sent_total{quota, org_id}                — 80% warnings sent

GAUGES:
├─ active_feature_overrides{org_id}                       — count of active overrides
├─ active_quota_overrides{org_id}                         — count of active overrides
└─ quota_utilization_percent{quota, plan, org_id}         — current usage percentage

HISTOGRAMS:
├─ feature_flag_resolution_duration_seconds                — time to resolve a flag
├─ quota_check_duration_seconds                            — time to check a quota
└─ rate_limit_check_duration_seconds                       — time to check rate limit
```

### Dashboard Queries (Grafana)

```promql
# Top 10 orgs hitting rate limits
topk(10, sum by(org_id) (rate(rate_limit_exceeded_total[1h])))

# Feature flag denial rate by feature
sum by(feature) (rate(feature_flag_denied_total[24h]))

# Quota utilization distribution (find orgs close to limits)
histogram_quantile(0.95, quota_utilization_percent)

# Cache hit ratio for feature flags
sum(rate(feature_flag_check_total{source="memory"}[5m])) /
sum(rate(feature_flag_check_total[5m]))
```

---

## 28. Migration Path — Introducing Limits to Existing Tenants

### Rollout Strategy

```
PHASE 1: MEASURE ONLY (Week 1)
├─ Deploy usage metering (Redis counters + aggregation jobs)
├─ Deploy feature flag service (resolves flags but doesn't enforce)
├─ Deploy quota service (checks quotas but doesn't block)
├─ Log all would-be violations (feature_flag_denied, quota_exceeded)
├─ Build dashboard: "Who would be blocked?"
└─ NO enforcement. Pure observability.

PHASE 2: SOFT ENFORCEMENT (Week 2)
├─ Enable rate limiting (429 responses — these are always safe)
├─ Enable feature flag guards on NEW endpoints only
├─ Display quota warnings in UI (banners, not blocks)
├─ Send "approaching limit" emails to orgs over 80%
└─ NO hard blocks on existing endpoints yet.

PHASE 3: GRANDFATHERING (Week 2-3)
├─ Query: which orgs are over their plan limits RIGHT NOW?
├─ For each over-limit org:
│  ├─ Option A: Create TenantQuotaOverride matching their current usage + 20% buffer
│  │  (e.g., org has 8 tools on FREE plan → override max_tools = 10)
│  │  Set expiresAt = 90 days (grace period)
│  ├─ Option B: Email OWNER with upgrade suggestion
│  └─ Option C: Auto-upgrade to appropriate plan (aggressive)
├─ We choose Option A (most customer-friendly)
└─ Grandfather script creates overrides for all over-limit orgs.

PHASE 4: FULL ENFORCEMENT (Week 3+)
├─ Enable QuotaGuard on all creation endpoints
├─ Enable FeatureFlagGuard on all gated endpoints
├─ Monitor violation rates
├─ Grandfathered orgs have 90 days to upgrade or reduce usage
└─ After 90 days: overrides expire → plan limits apply.
```

### Grandfathering Script

```typescript
// scripts/grandfather-existing-orgs.ts

async function grandfatherExistingOrgs() {
  const orgs = await prisma.organization.findMany({
    where: { status: 'ACTIVE' },
    include: {
      _count: {
        select: {
          memberships: true,
          mcpTools: true,
          apiKeys: true,
          backendServices: true,
        },
      },
    },
  });

  const quotaChecks: Array<{ key: QuotaKey; countField: string }> = [
    { key: 'max_members', countField: 'memberships' },
    { key: 'max_tools', countField: 'mcpTools' },
    { key: 'max_api_keys', countField: 'apiKeys' },
    { key: 'max_backend_services', countField: 'backendServices' },
  ];

  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000); // 90 days

  for (const org of orgs) {
    const planLimits = PLAN_QUOTA_MATRIX[org.plan];

    for (const check of quotaChecks) {
      const currentUsage = (org._count as any)[check.countField];
      const planLimit = planLimits[check.key];

      if (planLimit !== -1 && currentUsage > planLimit) {
        const overrideLimit = Math.ceil(currentUsage * 1.2); // 20% buffer

        await prisma.tenantQuotaOverride.upsert({
          where: {
            organizationId_quotaKey: {
              organizationId: org.id,
              quotaKey: check.key,
            },
          },
          update: {
            limitValue: overrideLimit,
            reason: `Grandfathered: was using ${currentUsage} on ${org.plan} plan (limit: ${planLimit})`,
            expiresAt,
          },
          create: {
            organizationId: org.id,
            quotaKey: check.key,
            limitValue: overrideLimit,
            reason: `Grandfathered: was using ${currentUsage} on ${org.plan} plan (limit: ${planLimit})`,
            grantedBy: SYSTEM_ADMIN_ID,
            expiresAt,
          },
        });

        console.log(
          `Override: ${org.slug} → ${check.key} = ${overrideLimit} ` +
          `(was ${currentUsage}, plan limit ${planLimit})`,
        );
      }
    }
  }
}
```

---

## 29. Execution Order

### Phase P1 — Feature Flag Engine (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Feature matrix constants (FEATURE_KEYS, PLAN_FEATURE_MATRIX) | 1h | — |
| P1.2 | Quota matrix constants (QUOTA_KEYS, PLAN_QUOTA_MATRIX, PLAN_RATE_LIMITS) | 1h | — |
| P1.3 | Prisma migration: TenantFeatureOverride, TenantQuotaOverride | 1h | — |
| P1.4 | FeatureFlagService (resolution engine + two-level cache) | 3h | P1.1, P1.3 |
| P1.5 | @RequireFeature decorator + FeatureFlagGuard | 1.5h | P1.4 |
| P1.6 | FeaturesController (GET /admin/features) | 0.5h | P1.4 |
| P1.7 | React FeatureFlagProvider + useFeatureFlag hook | 1.5h | P1.6 |
| P1.8 | UpgradePrompt component (Ant Design) | 1h | P1.7 |
| P1.9 | Unit tests: feature flag resolution, caching, guard | 3h | P1.4, P1.5 |

### Phase P2 — Quota Enforcement (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | QuotaService (getLimit, getCurrentUsage, checkQuota) | 3h | P1.2, P1.3 |
| P2.2 | @CheckQuota decorator + QuotaGuard | 1.5h | P2.1 |
| P2.3 | Apply @CheckQuota to ToolsController, InvitationController, ApiKeysController | 1h | P2.2 |
| P2.4 | Quota status endpoint (GET /admin/usage/quotas) | 1h | P2.1 |
| P2.5 | Integration tests: quota enforcement across controllers | 3h | P2.2, P2.3 |

### Phase P3 — Rate Limiting (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | RateLimiterService (sliding window in Redis) | 3h | P1.2 |
| P3.2 | TenantRateLimitInterceptor (global, per-org) | 1.5h | P3.1 |
| P3.3 | Rate limit headers (X-RateLimit-Limit, Remaining, Retry-After) | 0.5h | P3.2 |
| P3.4 | Register interceptor as APP_INTERCEPTOR | 0.5h | P3.2 |
| P3.5 | Integration tests: rate limiting + 429 responses | 2h | P3.1-P3.3 |

### Phase P4 — Usage Metering & Dashboard (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | Prisma migration: UsageRecord model | 0.5h | — |
| P4.2 | UsageMeterService (Redis atomic counters) | 2h | P4.1 |
| P4.3 | UsageAggregationProcessor (hourly/daily/monthly rollups) | 3h | P4.1, P4.2 |
| P4.4 | UsageQueryService (time series queries) | 2h | P4.1 |
| P4.5 | UsageController endpoints (metrics, summary) | 1.5h | P4.4 |
| P4.6 | Cron jobs: aggregation, cleanup | 1h | P4.3 |
| P4.7 | DB partitioning for usage_records (SQL script) | 1.5h | P4.1 |

### Phase P5 — Overrides & Platform Admin (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | OverrideService (feature + quota CRUD, cache invalidation) | 2.5h | P1.3, P1.4, P2.1 |
| P5.2 | PlatformConfigController (override endpoints) | 2h | P5.1 |
| P5.3 | DTOs: SetFeatureOverrideDto, SetQuotaOverrideDto | 0.5h | — |
| P5.4 | EffectiveConfigService (unified resolution) | 1.5h | P1.4, P2.1 |
| P5.5 | PlanChangeListener (cache invalidation on plan change) | 1h | P1.4 |
| P5.6 | Integration tests: override CRUD + cache invalidation | 2h | P5.1, P5.2 |

### Phase P6 — Alerts, Migration & Hardening (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | QuotaAlertProcessor (80% warning emails) | 2h | P2.1 |
| P6.2 | Quota warning email template (Handlebars) | 1h | P6.1 |
| P6.3 | OverrideExpiryProcessor (cleanup expired overrides) | 1h | P5.1 |
| P6.4 | Grandfathering script (for existing orgs) | 2h | P2.1, P5.1 |
| P6.5 | Prometheus metrics (prom-client counters/gauges/histograms) | 2h | All |
| P6.6 | E2E tests: full feature gate + quota + rate limit journey | 4h | All |
| P6.7 | FeaturesModule registration + App module integration | 1h | All |

### Total Estimated Effort: ~72 hours (~9 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/schedule` | `^4.x` | Cron job scheduling (aggregation, alerts, cleanup) | Install |
| `ioredis` | `^5.x` | Redis client (sliding window ZSET, caching, counters) | ✅ (via Redis module) |
| `prom-client` | `^15.x` | Prometheus metrics (counters, gauges, histograms) | Install |
| `@nestjs/bullmq` | `^10.x` | Job queues (aggregation, alerts) | ✅ (from Module 4) |
| `bullmq` | `^5.x` | BullMQ engine | ✅ (from Module 4) |
| `class-validator` | `^0.14.x` | DTO validation | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |
| `@nestjs/event-emitter` | `^2.x` | Event bus (plan change → cache invalidation) | ✅ (from Module 4) |

New npm dependencies: 2 (`@nestjs/schedule`, `prom-client`).

---

> **Dependencies**: This module consumes TenantContext from MT Module 1 (orgPlan, orgStatus), the data isolation layer from MT Module 2, and OrgSettings/PlanLimits from MT Module 4. It provides the enforcement layer that ALL other modules use to gate features, check quotas, and rate limit requests.

> **This completes the Multi-Tenancy & Data Isolation Module** (all 5 sub-modules planned). Next section in the roadmap: **The Billing & Subscription Module**.
# Backend execution update — 2026-10-31

**B40.2 and B40.3 complete for the local PostgreSQL implementation.** Versioned catalogue entitlements, tenant override and quota accounting models, forced RLS, fail-closed entitlement resolution, effective entitlement and quota endpoints, the feature guard, idempotent reservation lifecycle and resource-capacity checks are implemented. The database migration is current. Two active tenants with separate temporary overrides resolved only their own values through the scoped entitlement resolver. A concurrent reservation exercise against a fresh FREE tenant accepted one two-member reservation and denied the competing reservation at the plan limit of three; repeated commit and release remained idempotent. An expired reservation was changed to `EXPIRED` under the same advisory lock, its reserved counter returned to zero, and `listCurrentUsage` reported zero reserved usage. Temporary data was removed. `QuotaService.listCurrentUsage` now expires stale reservations before reporting counters. SSO remains gated by the SAML entitlement. Stage 5 lifecycle work and Stage 6 provider billing remain separate.
