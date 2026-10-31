# Audit Log & Activity Trail — The Centralized Event Record

## Backend execution update — 2026-10-31

- **B22.3 Complete:** `AuditEvent` is the canonical append-only, tenant-RLS event store. The shared writer sanitizes metadata, writes through the caller transaction, supports trusted tenant bootstrap flows, and writes allowlisted outbox events atomically. The current migration is applied to local PostgreSQL.
- **B22.4 Complete for existing identity/organization APIs:** authorized bounded audit reads, mutation events, and centralized authorization-denial events are implemented. Future domain events remain the responsibility of their owning chunks.
- **B22.4A implementation update (2026-11-01):** known-account password login outcomes and tenant-attributed MFA challenge/enrollment/removal/recovery-code events write reason-code-only audit records. Invalid-password attempt counting/lockout and its audit row share a row-locked transaction; successful MFA challenge consumption and its audit row commit together. TOTP/WebAuthn enrollment and removal plus recovery-code regeneration now commit their database mutation and audit row together in the authenticated tenant transaction. Unknown-account attempts remain metrics/rate-limit only because the append-only audit table requires an organization and no verified tenant can safely be inferred. Recovery-code use and WebAuthn/TOTP anti-replay counter updates still occur before challenge-consumption/audit commit; adversarial auth-flow verification remains open.
- **B22.3R Pending:** retention cleanup and partition lifecycle are not enabled. The plan's tier durations are proposals until product/legal approves them. A restricted purge function/role must preserve immutability for ordinary application access.
- Frontend dashboard/export work is outside this backend tracker chunk.

## Execution amendment — 2026-10-26

### Dependency scope revision — 2026-10-31

B22.3 is the reusable writer/schema contract. B22.4 closes query, immutability and event coverage for the existing identity/organization surface only. Each later domain uses B22.3 and adds its own transaction-coupled audit events in that domain chunk; B22.4 does not wait for future modules or global tenant-query adoption. Depend on B22.4 only where an API actually consumes audit reads/search. See the current acyclic lanes in [modules.md](modules.md).

- **Plan ID / stage:** AUDIT / C; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH, TENANT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own canonical audit event schema, retention, reads and exports.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** The current Prisma schema has no `ToolAuditEvent` or unified `AuditLog` model; both are proposed, not existing. Start with durable transaction writes for management events; async projection waits for JOBS/outbox.
- **Tenant schema contract:** The unified `AuditLog` tenant scope, nullable global-event exception, preservation of tenant attribution on organization deletion, indexes and RLS behavior follow [B20.4](data-isolation-architecture-plan.md#tenant-data-model-contracts--b204-2026-10-31). The older sketch's nullable tenant key plus `ON DELETE SET NULL` is not valid for tenant events and is superseded.
- **Acceptance gate:** Deny/failure/success include verified actor, tenant, version, correlation, duration and safe upstream code; audit-store failure policy is tested, and no business payload is stored.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress — partial backend implementation (2026-10-31). Event model, tenant writer, query API, RBAC, append-only/RLS migration, and focused tests exist. Database application, complete event coverage, retention execution, and rollout evidence remain open.
> **Last updated**: 2026-10-26
> **Scope**: Centralized audit logging service, unified AuditLog Prisma model, event listeners that consume ALL domain events from every module, audit trail API (list/filter/export), admin dashboard UI, retention policies, immutability guarantees, full-text search, compliance-ready export (CSV/JSON)  
> **Depends on**: AUTH, TENANT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · @nestjs/event-emitter · BullMQ · Redis · prom-client · React 19 · Ant Design 5

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Event-Driven Audit Pipeline](#2-architecture-overview--the-event-driven-audit-pipeline)
3. [Design Decisions — Build vs Buy, Schema Strategy](#3-design-decisions--build-vs-buy-schema-strategy)
4. [Unified AuditLog Prisma Schema](#4-unified-auditlog-prisma-schema)
5. [AuditService — The Core Write Path](#5-auditservice--the-core-write-path)
6. [Event Listener Architecture — Consuming Domain Events](#6-event-listener-architecture--consuming-domain-events)
7. [Complete Event Catalog — Every Audited Action](#7-complete-event-catalog--every-audited-action)
8. [AuditInterceptor — Automatic Controller-Level Auditing](#8-auditinterceptor--automatic-controller-level-auditing)
9. [Immutability & Tamper Detection](#9-immutability--tamper-detection)
10. [Audit Trail Query API — Read Path](#10-audit-trail-query-api--read-path)
11. [Controller & DTO Layer](#11-controller--dto-layer)
12. [Full-Text Search & Filtering](#12-full-text-search--filtering)
13. [Retention Policies & Data Lifecycle](#13-retention-policies--data-lifecycle)
14. [Export — CSV & JSON Download](#14-export--csv--json-download)
15. [Relationship to Existing Audit Models](#15-relationship-to-existing-audit-models)
16. [Frontend — Audit Log Dashboard](#16-frontend--audit-log-dashboard)
17. [Frontend — Activity Feed Component](#17-frontend--activity-feed-component)
18. [Platform Admin — Cross-Tenant Audit View](#18-platform-admin--cross-tenant-audit-view)
19. [Background Jobs — Async Write & Cleanup](#19-background-jobs--async-write--cleanup)
20. [How This Module Connects to All Others](#20-how-this-module-connects-to-all-others)
21. [NestJS Module Architecture](#21-nestjs-module-architecture)
22. [Testing Strategy](#22-testing-strategy)
23. [Security Considerations](#23-security-considerations)
24. [Observability & Metrics](#24-observability--metrics)
25. [Performance — Write Path Optimization](#25-performance--write-path-optimization)
26. [Compliance & Regulatory Alignment](#26-compliance--regulatory-alignment)
27. [Configuration Reference](#27-configuration-reference)
28. [Migration — From Fragment Models to Unified Audit](#28-migration--from-fragment-models-to-unified-audit)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW (across 18 planned modules):

THREE SEPARATE AUDIT MODELS:
├─ AuthAuditLog (Auth Module 2):
│  ├─ Tracks: login, logout, MFA, password changes
│  ├─ Fields: userId, eventType, authMethod, ipAddress, userAgent, outcome
│  └─ Table: auth_audit_logs
├─ ToolAuditEvent (Data Isolation Module):
│  ├─ Tracks: tool execution, tool CRUD
│  ├─ Fields: organizationId, toolId, actorId, agentId, correlationId, outcome
│  └─ Table: tool_audit_events
├─ AuthorizationLog (RBAC Module):
│  ├─ Tracks: RBAC allow/deny decisions
│  ├─ Fields: userId, action, resourceType, resourceId, outcome, reason
│  └─ Table: authorization_logs
└─ LifecycleAuditListener (Tenant Provisioning):
   ├─ Stubs: this.auditService.log({...}) — but AuditService doesn't exist yet
   └─ Pattern defined, implementation missing

PROBLEMS WITH FRAGMENTED AUDIT:
├─ Three different schemas → three different query patterns
├─ No single timeline: "What happened in Org X between 9am-10am?" requires
│  querying THREE tables and merging results
├─ No cross-cutting search: can't search all events for a user
├─ Auth events have no organizationId → can't scope to a tenant
├─ Tool events have no ipAddress → can't investigate by IP
├─ Authorization events have no correlation to the action that triggered them
├─ No retention policy → tables grow forever
├─ No export → can't hand logs to compliance/legal
├─ No immutability guarantee → logs can be modified (no hash chain)
├─ No admin UI → logs are only accessible via database queries
├─ No full-text search → can't search metadata fields
├─ The LifecycleAuditListener calls an AuditService that doesn't exist
└─ Each module re-invents audit logging differently

THIS MODULE PROVIDES:
├─ ONE unified AuditLog model with a superset of all fields
├─ ONE AuditService.log() method called from everywhere
├─ Event listeners that consume ALL domain events (org.*, member.*, auth.*,
│  billing.*, tool.*, subscription.*, webhook.*, etc.)
├─ AuditInterceptor for automatic controller-level auditing
├─ Immutability: append-only table with hash chain for tamper detection
├─ Full timeline: "Everything that happened in Org X" — one query
├─ Full-text search across event metadata
├─ Retention policies per plan tier (30d / 90d / 365d / unlimited)
├─ CSV/JSON export for compliance and legal
├─ Admin dashboard UI with filtering, search, and drill-down
├─ Activity feed component for org settings pages
├─ Platform admin cross-tenant audit view
├─ Async write path (BullMQ) to avoid blocking request handlers
└─ The AuditService that every other module already expects to exist
```

---

## 2. Architecture Overview — The Event-Driven Audit Pipeline

```
┌──────────────────────────────────────────────────────────────────────┐
│  AUDIT LOG ARCHITECTURE                                              │
│                                                                      │
│  PRODUCERS (domain events — already emitting):                       │
│  ├─ Auth Module: auth.login, auth.logout, auth.mfa_verified, ...   │
│  ├─ Tenant Module: org.created, member.invited, member.removed, ...│
│  ├─ Billing Module: subscription.created, invoice.paid, ...        │
│  ├─ Webhook Module: webhook.processed, webhook.dead_letter, ...    │
│  ├─ Tool Module: tool.created, tool.executed, tool.published, ...  │
│  └─ RBAC Module: authorization.allowed, authorization.denied       │
│       │                                                              │
│       │ EventEmitter2 (in-process)                                   │
│       ▼                                                              │
│  CONSUMER (this module):                                             │
│  ├─ AuditEventListener (listens to ALL domain events)              │
│  │   ├─ @OnEvent('auth.*')                                         │
│  │   ├─ @OnEvent('org.*')                                          │
│  │   ├─ @OnEvent('member.*')                                       │
│  │   ├─ @OnEvent('billing.*')                                      │
│  │   ├─ @OnEvent('subscription.*')                                 │
│  │   ├─ @OnEvent('tool.*')                                         │
│  │   ├─ @OnEvent('webhook.*')                                      │
│  │   └─ @OnEvent('authorization.*')                                │
│  │       │                                                          │
│  │       ▼                                                          │
│  ├─ AuditService.log(entry)                                        │
│  │   ├─ Normalize event to AuditLogEntry                           │
│  │   ├─ Compute hash chain (previous hash + current data)          │
│  │   ├─ Enrich with request context (IP, user-agent, request ID)   │
│  │   └─ Write strategy:                                            │
│  │       ├─ SYNC (critical events): direct Prisma insert           │
│  │       └─ ASYNC (non-critical): BullMQ 'audit-write' queue       │
│  │           │                                                      │
│  │           ▼                                                      │
│  ├─ AuditWriteProcessor (BullMQ worker)                            │
│  │   ├─ Batch inserts (up to 100 per batch)                        │
│  │   ├─ PostgreSQL INSERT with hash chain                          │
│  │   └─ Updates last_hash in Redis                                 │
│  │       │                                                          │
│  │       ▼                                                          │
│  └─ PostgreSQL: audit_logs table                                    │
│      ├─ Append-only (no UPDATE, no DELETE in application code)     │
│      ├─ Partitioned by month (time-based partitioning)              │
│      ├─ Indexed: org_id+created_at, actor_id+created_at,            │
│      │  event_type+created_at, resource_type+resource_id           │
│      └─ GIN index on metadata (JSONB full-text search)             │
│                                                                      │
│  READ PATH:                                                          │
│  ├─ GET /api/v1/admin/audit-logs (org-scoped, paginated)           │
│  ├─ GET /api/v1/admin/audit-logs/:id (single entry detail)        │
│  ├─ GET /api/v1/admin/audit-logs/export (CSV/JSON download)       │
│  ├─ GET /api/v1/platform/audit-logs (cross-tenant, platform admin) │
│  └─ Filters: eventType, actorId, resourceType, dateRange, search   │
│                                                                      │
│  CLEANUP:                                                            │
│  ├─ AuditRetentionJob (BullMQ cron: daily at 3 AM UTC)            │
│  ├─ Deletes entries older than plan's retention limit               │
│  │  ├─ FREE: 30 days                                               │
│  │  ├─ STARTER: 90 days                                            │
│  │  ├─ PRO: 365 days                                               │
│  │  └─ ENTERPRISE: unlimited (or custom)                           │
│  └─ DROP old monthly partitions (efficient bulk delete)             │
└──────────────────────────────────────────────────────────────────────┘
```

### Request Context Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  HOW AUDIT ENTRIES GET REQUEST CONTEXT                               │
│                                                                      │
│  Problem: Event listeners don't have access to the HTTP request.    │
│  The event payload has domain data (orgId, userId) but NOT the      │
│  request metadata (IP, user-agent, request ID).                     │
│                                                                      │
│  Solution: AsyncLocalStorage (already used for tenant context)      │
│                                                                      │
│  HTTP Request                                                        │
│     │                                                                │
│     ▼                                                                │
│  RequestContextMiddleware (BEFORE TenantContextMiddleware)           │
│     │ Stores in AsyncLocalStorage:                                  │
│     │  ├─ requestId (from X-Request-Id header)                     │
│     │  ├─ ipAddress (from req.ip)                                  │
│     │  ├─ userAgent (from req.headers['user-agent'])               │
│     │  └─ sessionId (from JWT payload, after auth)                 │
│     ▼                                                                │
│  Controller → Service → emits domain event                          │
│     │                                                                │
│     ▼                                                                │
│  AuditEventListener (same async context)                            │
│     │ Reads from AsyncLocalStorage:                                 │
│     │  ├─ requestId ← available (middleware ran first)             │
│     │  ├─ ipAddress ← available                                    │
│     │  └─ userAgent ← available                                    │
│     ▼                                                                │
│  AuditService.log({                                                  │
│     ...domainEvent,     // from event payload                       │
│     ...requestContext,  // from AsyncLocalStorage                   │
│  })                                                                  │
│                                                                      │
│  KEY: EventEmitter2 listeners run synchronously in the same         │
│  async context as the emitter, so AsyncLocalStorage works.          │
│  (async: false in @OnEvent — the default)                          │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Build vs Buy, Schema Strategy

### Single Table vs Multiple Tables

```
OPTION A: KEEP SEPARATE TABLES (current state)
├─ auth_audit_logs: auth events
├─ tool_audit_events: tool events
├─ authorization_logs: RBAC events
├─ Pros:
│  ├─ Each table is optimized for its event type
│  ├─ Smaller table sizes per table
│  └─ Can have type-specific columns
├─ Cons:
│  ├─ UNION queries needed for timeline view → slow
│  ├─ Three codebases maintaining audit logic
│  ├─ Inconsistent schemas (different fields, different formats)
│  ├─ Can't search across all events
│  └─ Export requires merging three sources
└─ VERDICT: ❌ Rejected — fragmentation defeats the purpose of audit

OPTION B: ONE UNIFIED TABLE + JSONB METADATA ← CHOSEN
├─ audit_logs: ALL events in one table
├─ Fixed columns: who, what, when, where (typed, indexed)
├─ Variable columns: metadata (JSONB — event-specific data)
├─ Pros:
│  ├─ One query for full timeline
│  ├─ One service, one API, one export
│  ├─ Consistent schema
│  ├─ JSONB indexes for search
│  ├─ PostgreSQL partitioning handles scale
│  └─ Simpler codebase
├─ Cons:
│  ├─ Table grows large → mitigated by monthly partitioning
│  ├─ JSONB is less type-safe → mitigated by TypeScript interfaces
│  └─ Some wasted columns (not every event uses every field)
└─ VERDICT: ✅ Chosen — unified view is the whole point

OPTION C: EVENT SOURCING (full CQRS)
├─ Every state change is an event in an append-only log
├─ Application state derived from replaying events
├─ Pros: complete history, replayable
├─ Cons:
│  ├─ Massive complexity increase
│  ├─ Rebuilding state is slow
│  ├─ Not needed: we want audit trail, not event sourcing
│  └─ CQRS infrastructure adds 3-4 weeks of work
└─ VERDICT: ❌ Over-engineered — audit log ≠ event sourcing
```

### Sync vs Async Write Path

```
DECISION: HYBRID — most writes async, critical writes sync

ASYNC (default — via BullMQ):
├─ tool.executed, tool.listed
├─ authorization.allowed (high volume)
├─ webhook.processed
├─ Most read operations (tool.viewed, subscription.viewed)
├─ Why async: these are high-volume, non-critical for user flow
├─ Batch inserts (up to 100 per flush) for throughput
└─ If queue goes down, events buffered in Redis → no data loss

SYNC (direct Prisma insert):
├─ auth.login_success, auth.login_failed (security-critical)
├─ auth.password_changed, auth.mfa_disabled (account security)
├─ org.deleted, org.suspended (destructive operations)
├─ member.removed, owner.transferred (access changes)
├─ subscription.canceled, payment.failed (billing-critical)
├─ Why sync: these MUST be recorded before the action completes
├─ If the audit write fails, the action should still proceed
│  (log the failure, don't block the user)
└─ Low volume: sync writes don't impact performance
```

---

## 4. Unified AuditLog Prisma Schema

```prisma
// prisma/schema.prisma — additions for this module

enum AuditCategory {
  AUTH            // Login, logout, MFA, password changes
  ORGANIZATION   // Org CRUD, settings, suspension
  MEMBERSHIP     // Invite, join, role change, remove
  BILLING        // Subscription, payment, invoice events
  TOOL           // Tool CRUD, execution, publication
  AUTHORIZATION  // RBAC allow/deny decisions
  WEBHOOK        // Inbound webhook processing events
  API_KEY        // API key create, rotate, revoke
  SETTINGS       // Org settings changes
  ADMIN          // Platform admin actions

  @@map("audit_category")
}

enum AuditSeverity {
  INFO       // Read-only, non-destructive (view, list)
  LOW        // Minor changes (settings update, tool edit)
  MEDIUM     // Significant changes (role change, feature toggle)
  HIGH       // Security-sensitive (login, password change, API key rotate)
  CRITICAL   // Destructive/irreversible (org delete, data purge, member remove)

  @@map("audit_severity")
}

model AuditLog {
  id              String          @id @default(uuid()) @db.Uuid
  organizationId  String?         @db.Uuid @map("organization_id")
  
  // WHO — the actor
  actorId         String?         @db.Uuid @map("actor_id")        // userId or null for system
  actorType       String          @map("actor_type")               // 'user' | 'api_key' | 'system' | 'webhook' | 'cron'
  actorEmail      String?         @map("actor_email")              // Denormalized for display (user might be deleted)
  actorDisplayName String?        @map("actor_display_name")       // Denormalized

  // WHAT — the action
  eventType       String          @map("event_type")               // 'auth.login_success', 'org.created', etc.
  category        AuditCategory                                    // Enum for filtering
  severity        AuditSeverity                                    // Enum for severity-based views
  description     String                                           // Human-readable: "John created tool 'Weather API'"

  // ON WHAT — the target resource
  resourceType    String?         @map("resource_type")            // 'Organization', 'User', 'Tool', 'Subscription', etc.
  resourceId      String?         @map("resource_id")              // UUID of the affected resource
  resourceName    String?         @map("resource_name")            // Denormalized: "Weather API", "john@example.com"

  // WHERE — request context
  ipAddress       String?         @map("ip_address")
  userAgent       String?         @map("user_agent")
  requestId       String?         @map("request_id")               // X-Request-Id for correlation
  sessionId       String?         @map("session_id") @db.Uuid      // Session that originated the action

  // DETAILS — event-specific data
  metadata        Json            @default("{}")                    // Event-specific payload (flexible)
  changes         Json?                                            // { before: {...}, after: {...} } for updates
  outcome         String          @default("SUCCESS")              // 'SUCCESS' | 'FAILURE' | 'DENIED' | 'ERROR'

  // INTEGRITY
  hash            String?                                          // SHA-256 hash chain for tamper detection
  previousHash    String?         @map("previous_hash")

  // TIMESTAMPS
  createdAt       DateTime        @default(now()) @map("created_at")

  // RELATIONS
  organization    Organization?   @relation(fields: [organizationId], references: [id], onDelete: SetNull)

  // INDEXES — designed for common query patterns
  @@index([organizationId, createdAt(sort: Desc)])                 // Timeline per org (most common)
  @@index([actorId, createdAt(sort: Desc)])                        // "What did user X do?"
  @@index([eventType, createdAt(sort: Desc)])                      // Filter by event type
  @@index([category, organizationId, createdAt(sort: Desc)])       // Filter by category in org
  @@index([severity, organizationId, createdAt(sort: Desc)])       // Filter by severity
  @@index([resourceType, resourceId, createdAt(sort: Desc)])       // "What happened to resource X?"
  @@index([requestId])                                              // Correlation: all events from one request
  @@index([organizationId, eventType, createdAt(sort: Desc)])      // Compound filter (org + event type)

  @@map("audit_logs")
}

// Organization model addition
model Organization {
  // ... existing fields ...
  auditLogs  AuditLog[]
}
```

### Why These Index Choices

```
INDEX STRATEGY:

1. [organizationId, createdAt DESC]
   Query: "Show me everything that happened in my org, newest first"
   This is 80%+ of all audit queries — the org's activity feed

2. [actorId, createdAt DESC]
   Query: "What did this specific user/API key do?"
   Used for: user activity investigation, session review

3. [eventType, createdAt DESC]
   Query: "Show me all login failures across the platform"
   Used by: platform admin, security investigation

4. [category, organizationId, createdAt DESC]
   Query: "Show me all BILLING events in this org"
   Used by: org admin filtering by category tab

5. [severity, organizationId, createdAt DESC]
   Query: "Show me all CRITICAL events in this org"
   Used by: security review, incident response

6. [resourceType, resourceId, createdAt DESC]
   Query: "What happened to Tool X?" / "What happened to User Y?"
   Used by: resource detail pages, investigation

7. [requestId]
   Query: "Show me all events from this single HTTP request"
   Used by: debugging, support investigation

8. [organizationId, eventType, createdAt DESC]
   Compound filter: "Show me all auth.login_failed in this org"
   Covers the org-scoped + event-type filtered query efficiently

NOT INDEXED:
├─ ipAddress — low cardinality queries, rare, use seq scan
├─ metadata — use GIN index (separate, see Section 12)
├─ userAgent — never queried alone
└─ hash — used for verification, not searching
```

### PostgreSQL Table Partitioning

```sql
-- Monthly partitioning for audit_logs
-- Prisma doesn't support partitioning natively,
-- so this is applied via a raw SQL migration

-- Step 1: Create parent table as partitioned
CREATE TABLE audit_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  organization_id UUID,
  actor_id UUID,
  actor_type VARCHAR NOT NULL,
  actor_email VARCHAR,
  actor_display_name VARCHAR,
  event_type VARCHAR NOT NULL,
  category audit_category NOT NULL,
  severity audit_severity NOT NULL,
  description VARCHAR NOT NULL,
  resource_type VARCHAR,
  resource_id VARCHAR,
  resource_name VARCHAR,
  ip_address VARCHAR,
  user_agent VARCHAR,
  request_id VARCHAR,
  session_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}',
  changes JSONB,
  outcome VARCHAR NOT NULL DEFAULT 'SUCCESS',
  hash VARCHAR,
  previous_hash VARCHAR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (id, created_at)  -- partition key must be in PK
) PARTITION BY RANGE (created_at);

-- Step 2: Create monthly partitions (automated via cron job)
CREATE TABLE audit_logs_2026_10 PARTITION OF audit_logs
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE audit_logs_2026_11 PARTITION OF audit_logs
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
-- ... auto-created 3 months ahead by AuditPartitionJob

-- Step 3: Indexes are created on each partition automatically
-- (PostgreSQL propagates indexes from parent to partitions)

-- WHY PARTITION:
-- ├─ Audit logs grow FAST (thousands per day per org)
-- ├─ Retention deletion = DROP partition (instant, no vacuum)
-- ├─ Queries with date range hit only relevant partitions
-- ├─ Each partition is a smaller B-tree → faster queries
-- └─ No query change needed: PostgreSQL routes automatically
```

---

## 5. AuditService — The Core Write Path

```typescript
// src/audit/audit.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../database/prisma.service';
import { RequestContextService } from '../common/context/request-context.service';
import { createHash } from 'crypto';
import { RedisService } from '../redis/redis.service';
import { AuditCategory, AuditSeverity } from '@prisma/client';

export interface AuditLogEntry {
  organizationId?: string;
  actorId?: string;
  actorType?: 'user' | 'api_key' | 'system' | 'webhook' | 'cron';
  actorEmail?: string;
  actorDisplayName?: string;
  eventType: string;
  category: AuditCategory;
  severity: AuditSeverity;
  description: string;
  resourceType?: string;
  resourceId?: string;
  resourceName?: string;
  metadata?: Record<string, any>;
  changes?: { before?: Record<string, any>; after?: Record<string, any> };
  outcome?: 'SUCCESS' | 'FAILURE' | 'DENIED' | 'ERROR';
}

const CRITICAL_EVENTS = new Set([
  'auth.login_success',
  'auth.login_failed',
  'auth.password_changed',
  'auth.mfa_disabled',
  'auth.mfa_enabled',
  'org.deleted',
  'org.suspended',
  'member.removed',
  'owner.transferred',
  'subscription.canceled',
  'payment.failed',
  'api_key.created',
  'api_key.revoked',
]);

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly requestContext: RequestContextService,
    @InjectQueue('audit-write') private readonly auditQueue: Queue,
  ) {}

  async log(entry: AuditLogEntry): Promise<void> {
    try {
      const enriched = this.enrichWithRequestContext(entry);

      if (CRITICAL_EVENTS.has(entry.eventType)) {
        await this.writeSync(enriched);
      } else {
        await this.writeAsync(enriched);
      }
    } catch (error) {
      // NEVER throw from audit logging — it must not break the calling flow
      this.logger.error(
        { error, entry },
        `Failed to write audit log: ${entry.eventType}`,
      );
    }
  }

  async logBatch(entries: AuditLogEntry[]): Promise<void> {
    try {
      const enriched = entries.map((e) => this.enrichWithRequestContext(e));
      await this.auditQueue.add('batch-write', { entries: enriched });
    } catch (error) {
      this.logger.error(
        { error, count: entries.length },
        'Failed to queue batch audit write',
      );
    }
  }

  private enrichWithRequestContext(entry: AuditLogEntry): AuditLogEntry & {
    ipAddress?: string;
    userAgent?: string;
    requestId?: string;
    sessionId?: string;
  } {
    const ctx = this.requestContext.getContext();
    return {
      ...entry,
      ipAddress: ctx?.ipAddress,
      userAgent: ctx?.userAgent,
      requestId: ctx?.requestId,
      sessionId: ctx?.sessionId,
      actorType: entry.actorType ?? 'user',
      outcome: entry.outcome ?? 'SUCCESS',
    };
  }

  private async writeSync(entry: AuditLogEntry & Record<string, any>): Promise<void> {
    const hash = await this.computeHash(entry);

    await this.prisma.db.auditLog.create({
      data: {
        organizationId: entry.organizationId,
        actorId: entry.actorId,
        actorType: entry.actorType,
        actorEmail: entry.actorEmail,
        actorDisplayName: entry.actorDisplayName,
        eventType: entry.eventType,
        category: entry.category,
        severity: entry.severity,
        description: entry.description,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        resourceName: entry.resourceName,
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent,
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        metadata: entry.metadata ?? {},
        changes: entry.changes,
        outcome: entry.outcome,
        hash: hash.current,
        previousHash: hash.previous,
      },
    });
  }

  private async writeAsync(entry: AuditLogEntry & Record<string, any>): Promise<void> {
    await this.auditQueue.add('single-write', entry, {
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    });
  }

  private async computeHash(
    entry: Record<string, any>,
  ): Promise<{ current: string; previous: string | null }> {
    const orgKey = `audit:last_hash:${entry.organizationId ?? 'global'}`;
    const previousHash = await this.redis.get(orgKey);

    const payload = JSON.stringify({
      eventType: entry.eventType,
      actorId: entry.actorId,
      organizationId: entry.organizationId,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      outcome: entry.outcome,
      timestamp: new Date().toISOString(),
      previousHash,
    });

    const currentHash = createHash('sha256').update(payload).digest('hex');
    await this.redis.set(orgKey, currentHash);

    return { current: currentHash, previous: previousHash };
  }
}
```

---

## 6. Event Listener Architecture — Consuming Domain Events

```typescript
// src/audit/listeners/audit-event.listener.ts

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AuditService, AuditLogEntry } from '../audit.service';
import { AuditCategory, AuditSeverity } from '@prisma/client';

@Injectable()
export class AuditEventListener {
  private readonly logger = new Logger(AuditEventListener.name);

  constructor(private readonly auditService: AuditService) {}

  // ── AUTH EVENTS ──

  @OnEvent('auth.login_success')
  async onLoginSuccess(event: {
    userId: string;
    email: string;
    organizationId?: string;
    method: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.userId,
      actorEmail: event.email,
      eventType: 'auth.login_success',
      category: AuditCategory.AUTH,
      severity: AuditSeverity.HIGH,
      description: `${event.email} signed in via ${event.method}`,
      metadata: { method: event.method },
    });
  }

  @OnEvent('auth.login_failed')
  async onLoginFailed(event: {
    email: string;
    reason: string;
  }): Promise<void> {
    await this.auditService.log({
      actorEmail: event.email,
      actorType: 'user',
      eventType: 'auth.login_failed',
      category: AuditCategory.AUTH,
      severity: AuditSeverity.HIGH,
      description: `Failed login attempt for ${event.email}: ${event.reason}`,
      outcome: 'FAILURE',
      metadata: { reason: event.reason },
    });
  }

  @OnEvent('auth.logout')
  async onLogout(event: {
    userId: string;
    email: string;
    organizationId?: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.userId,
      actorEmail: event.email,
      eventType: 'auth.logout',
      category: AuditCategory.AUTH,
      severity: AuditSeverity.INFO,
      description: `${event.email} signed out`,
    });
  }

  @OnEvent('auth.password_changed')
  async onPasswordChanged(event: {
    userId: string;
    email: string;
  }): Promise<void> {
    await this.auditService.log({
      actorId: event.userId,
      actorEmail: event.email,
      eventType: 'auth.password_changed',
      category: AuditCategory.AUTH,
      severity: AuditSeverity.HIGH,
      description: `${event.email} changed their password`,
      resourceType: 'User',
      resourceId: event.userId,
    });
  }

  @OnEvent('auth.mfa_enabled')
  async onMfaEnabled(event: {
    userId: string;
    email: string;
    method: string;
  }): Promise<void> {
    await this.auditService.log({
      actorId: event.userId,
      actorEmail: event.email,
      eventType: 'auth.mfa_enabled',
      category: AuditCategory.AUTH,
      severity: AuditSeverity.HIGH,
      description: `${event.email} enabled MFA (${event.method})`,
      metadata: { method: event.method },
    });
  }

  @OnEvent('auth.mfa_disabled')
  async onMfaDisabled(event: {
    userId: string;
    email: string;
  }): Promise<void> {
    await this.auditService.log({
      actorId: event.userId,
      actorEmail: event.email,
      eventType: 'auth.mfa_disabled',
      category: AuditCategory.AUTH,
      severity: AuditSeverity.CRITICAL,
      description: `${event.email} disabled MFA`,
    });
  }

  // ── ORGANIZATION EVENTS ──

  @OnEvent('org.created')
  async onOrgCreated(event: {
    organizationId: string;
    ownerId: string;
    plan: string;
    slug: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.ownerId,
      eventType: 'org.created',
      category: AuditCategory.ORGANIZATION,
      severity: AuditSeverity.MEDIUM,
      description: `Organization "${event.slug}" created on ${event.plan} plan`,
      resourceType: 'Organization',
      resourceId: event.organizationId,
      resourceName: event.slug,
      metadata: { plan: event.plan, slug: event.slug },
    });
  }

  @OnEvent('org.deleted')
  async onOrgDeleted(event: {
    organizationId: string;
    deletedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.deletedBy,
      eventType: 'org.deleted',
      category: AuditCategory.ORGANIZATION,
      severity: AuditSeverity.CRITICAL,
      description: 'Organization deleted',
      resourceType: 'Organization',
      resourceId: event.organizationId,
    });
  }

  @OnEvent('org.suspended')
  async onOrgSuspended(event: {
    organizationId: string;
    reason: string;
    suspendedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.suspendedBy,
      eventType: 'org.suspended',
      category: AuditCategory.ORGANIZATION,
      severity: AuditSeverity.CRITICAL,
      description: `Organization suspended: ${event.reason}`,
      resourceType: 'Organization',
      resourceId: event.organizationId,
      metadata: { reason: event.reason },
    });
  }

  @OnEvent('org.settings_updated')
  async onOrgSettingsUpdated(event: {
    organizationId: string;
    changedFields: string[];
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      eventType: 'org.settings_updated',
      category: AuditCategory.SETTINGS,
      severity: AuditSeverity.LOW,
      description: `Organization settings updated: ${event.changedFields.join(', ')}`,
      resourceType: 'Organization',
      resourceId: event.organizationId,
      metadata: { changedFields: event.changedFields },
    });
  }

  // ── MEMBERSHIP EVENTS ──

  @OnEvent('member.invited')
  async onMemberInvited(event: {
    organizationId: string;
    email: string;
    role: string;
    invitedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.invitedBy,
      eventType: 'member.invited',
      category: AuditCategory.MEMBERSHIP,
      severity: AuditSeverity.MEDIUM,
      description: `Invited ${event.email} as ${event.role}`,
      resourceType: 'Invitation',
      resourceName: event.email,
      metadata: { email: event.email, role: event.role },
    });
  }

  @OnEvent('member.joined')
  async onMemberJoined(event: {
    organizationId: string;
    userId: string;
    role: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.userId,
      eventType: 'member.joined',
      category: AuditCategory.MEMBERSHIP,
      severity: AuditSeverity.MEDIUM,
      description: `New member joined as ${event.role}`,
      resourceType: 'User',
      resourceId: event.userId,
      metadata: { role: event.role },
    });
  }

  @OnEvent('member.role_changed')
  async onMemberRoleChanged(event: {
    organizationId: string;
    userId: string;
    oldRole: string;
    newRole: string;
    changedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.changedBy,
      eventType: 'member.role_changed',
      category: AuditCategory.MEMBERSHIP,
      severity: AuditSeverity.MEDIUM,
      description: `Member role changed from ${event.oldRole} to ${event.newRole}`,
      resourceType: 'User',
      resourceId: event.userId,
      changes: { before: { role: event.oldRole }, after: { role: event.newRole } },
    });
  }

  @OnEvent('member.removed')
  async onMemberRemoved(event: {
    organizationId: string;
    userId: string;
    removedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.removedBy,
      eventType: 'member.removed',
      category: AuditCategory.MEMBERSHIP,
      severity: AuditSeverity.CRITICAL,
      description: 'Member removed from organization',
      resourceType: 'User',
      resourceId: event.userId,
    });
  }

  @OnEvent('owner.transferred')
  async onOwnerTransferred(event: {
    organizationId: string;
    fromUserId: string;
    toUserId: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.fromUserId,
      eventType: 'owner.transferred',
      category: AuditCategory.MEMBERSHIP,
      severity: AuditSeverity.CRITICAL,
      description: 'Organization ownership transferred',
      resourceType: 'Organization',
      resourceId: event.organizationId,
      changes: { before: { owner: event.fromUserId }, after: { owner: event.toUserId } },
    });
  }

  // ── BILLING EVENTS ──

  @OnEvent('subscription.created')
  async onSubscriptionCreated(event: {
    organizationId: string;
    subscriptionId: string;
    plan: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      eventType: 'subscription.created',
      category: AuditCategory.BILLING,
      severity: AuditSeverity.MEDIUM,
      description: `Subscription created on ${event.plan} plan`,
      resourceType: 'Subscription',
      resourceId: event.subscriptionId,
      metadata: { plan: event.plan },
    });
  }

  @OnEvent('subscription.upgraded')
  async onSubscriptionUpgraded(event: {
    organizationId: string;
    oldPlan: string;
    newPlan: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      eventType: 'subscription.upgraded',
      category: AuditCategory.BILLING,
      severity: AuditSeverity.MEDIUM,
      description: `Plan upgraded from ${event.oldPlan} to ${event.newPlan}`,
      resourceType: 'Subscription',
      changes: { before: { plan: event.oldPlan }, after: { plan: event.newPlan } },
    });
  }

  @OnEvent('subscription.canceled')
  async onSubscriptionCanceled(event: {
    organizationId: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      eventType: 'subscription.canceled',
      category: AuditCategory.BILLING,
      severity: AuditSeverity.HIGH,
      description: 'Subscription canceled',
      resourceType: 'Subscription',
    });
  }

  @OnEvent('invoice.paid')
  async onInvoicePaid(event: {
    organizationId: string;
    invoiceId: string;
    amount: number;
    currency: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorType: 'system',
      eventType: 'invoice.paid',
      category: AuditCategory.BILLING,
      severity: AuditSeverity.INFO,
      description: `Invoice paid: ${(event.amount / 100).toFixed(2)} ${event.currency.toUpperCase()}`,
      resourceType: 'Invoice',
      resourceId: event.invoiceId,
      metadata: { amount: event.amount, currency: event.currency },
    });
  }

  @OnEvent('payment.failed')
  async onPaymentFailed(event: {
    organizationId: string;
    invoiceId: string;
    reason: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorType: 'system',
      eventType: 'payment.failed',
      category: AuditCategory.BILLING,
      severity: AuditSeverity.HIGH,
      description: `Payment failed: ${event.reason}`,
      resourceType: 'Invoice',
      resourceId: event.invoiceId,
      outcome: 'FAILURE',
      metadata: { reason: event.reason },
    });
  }

  // ── TOOL EVENTS ──

  @OnEvent('tool.created')
  async onToolCreated(event: {
    organizationId: string;
    toolId: string;
    toolName: string;
    createdBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.createdBy,
      eventType: 'tool.created',
      category: AuditCategory.TOOL,
      severity: AuditSeverity.LOW,
      description: `Tool "${event.toolName}" created`,
      resourceType: 'Tool',
      resourceId: event.toolId,
      resourceName: event.toolName,
    });
  }

  @OnEvent('tool.executed')
  async onToolExecuted(event: {
    organizationId: string;
    toolId: string;
    toolName: string;
    actorId?: string;
    agentId?: string;
    durationMs: number;
    outcome: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.actorId,
      actorType: event.agentId ? 'system' : 'user',
      eventType: 'tool.executed',
      category: AuditCategory.TOOL,
      severity: AuditSeverity.INFO,
      description: `Tool "${event.toolName}" executed (${event.durationMs}ms)`,
      resourceType: 'Tool',
      resourceId: event.toolId,
      resourceName: event.toolName,
      outcome: event.outcome === 'success' ? 'SUCCESS' : 'ERROR',
      metadata: { durationMs: event.durationMs, agentId: event.agentId },
    });
  }

  @OnEvent('tool.published')
  async onToolPublished(event: {
    organizationId: string;
    toolId: string;
    toolName: string;
    version: number;
    publishedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.publishedBy,
      eventType: 'tool.published',
      category: AuditCategory.TOOL,
      severity: AuditSeverity.MEDIUM,
      description: `Tool "${event.toolName}" v${event.version} published`,
      resourceType: 'Tool',
      resourceId: event.toolId,
      resourceName: event.toolName,
      metadata: { version: event.version },
    });
  }

  // ── API KEY EVENTS ──

  @OnEvent('api_key.created')
  async onApiKeyCreated(event: {
    organizationId: string;
    apiKeyId: string;
    name: string;
    createdBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.createdBy,
      eventType: 'api_key.created',
      category: AuditCategory.API_KEY,
      severity: AuditSeverity.HIGH,
      description: `API key "${event.name}" created`,
      resourceType: 'ApiKey',
      resourceId: event.apiKeyId,
      resourceName: event.name,
    });
  }

  @OnEvent('api_key.revoked')
  async onApiKeyRevoked(event: {
    organizationId: string;
    apiKeyId: string;
    name: string;
    revokedBy: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.revokedBy,
      eventType: 'api_key.revoked',
      category: AuditCategory.API_KEY,
      severity: AuditSeverity.HIGH,
      description: `API key "${event.name}" revoked`,
      resourceType: 'ApiKey',
      resourceId: event.apiKeyId,
      resourceName: event.name,
    });
  }

  // ── AUTHORIZATION EVENTS ──

  @OnEvent('authorization.denied')
  async onAuthorizationDenied(event: {
    userId: string;
    organizationId: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    reason: string;
  }): Promise<void> {
    await this.auditService.log({
      organizationId: event.organizationId,
      actorId: event.userId,
      eventType: 'authorization.denied',
      category: AuditCategory.AUTHORIZATION,
      severity: AuditSeverity.MEDIUM,
      description: `Access denied: ${event.action} on ${event.resourceType}`,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      outcome: 'DENIED',
      metadata: { action: event.action, reason: event.reason },
    });
  }
}
```

---

## 7. Complete Event Catalog — Every Audited Action

```
┌──────────────────────────────────────────────────────────────────────┐
│  COMPLETE EVENT CATALOG                                              │
│                                                                      │
│  CATEGORY: AUTH                                                      │
│  ├─ auth.login_success      HIGH      User signed in                │
│  ├─ auth.login_failed       HIGH      Failed login attempt          │
│  ├─ auth.logout             INFO      User signed out               │
│  ├─ auth.password_changed   HIGH      Password updated              │
│  ├─ auth.password_reset     HIGH      Password reset via email      │
│  ├─ auth.mfa_enabled        HIGH      MFA turned on                 │
│  ├─ auth.mfa_disabled       CRITICAL  MFA turned off                │
│  ├─ auth.mfa_verified       INFO      MFA challenge passed          │
│  ├─ auth.magic_link_sent    INFO      Magic link email sent         │
│  ├─ auth.session_expired    INFO      Session timed out             │
│  └─ auth.token_refreshed    INFO      Access token refreshed        │
│                                                                      │
│  CATEGORY: ORGANIZATION                                              │
│  ├─ org.created             MEDIUM    New organization created      │
│  ├─ org.activated           INFO      Org activated (post-verify)   │
│  ├─ org.plan_changed        MEDIUM    Plan tier changed             │
│  ├─ org.settings_updated    LOW       Org settings changed          │
│  ├─ org.suspended           CRITICAL  Org suspended by admin        │
│  ├─ org.reactivated         HIGH      Org reactivated               │
│  ├─ org.deleted             CRITICAL  Org soft-deleted              │
│  └─ org.purged              CRITICAL  Org data permanently purged   │
│                                                                      │
│  CATEGORY: MEMBERSHIP                                                │
│  ├─ member.invited          MEDIUM    Invitation sent               │
│  ├─ member.joined           MEDIUM    Invitation accepted           │
│  ├─ member.role_changed     MEDIUM    Role updated                  │
│  ├─ member.removed          CRITICAL  Member removed from org       │
│  ├─ member.left             MEDIUM    Member left voluntarily       │
│  └─ owner.transferred       CRITICAL  Ownership transferred        │
│                                                                      │
│  CATEGORY: BILLING                                                   │
│  ├─ subscription.created    MEDIUM    New subscription started      │
│  ├─ subscription.upgraded   MEDIUM    Plan upgraded                 │
│  ├─ subscription.downgraded MEDIUM    Plan downgraded               │
│  ├─ subscription.canceled   HIGH      Subscription canceled         │
│  ├─ subscription.reactivated MEDIUM   Subscription reactivated      │
│  ├─ subscription.trial_started INFO   Trial period began            │
│  ├─ subscription.trial_ending  INFO   Trial ending soon             │
│  ├─ invoice.paid            INFO      Invoice payment succeeded     │
│  ├─ invoice.payment_failed  HIGH      Invoice payment failed        │
│  ├─ payment_method.added    LOW       New payment method added      │
│  ├─ payment_method.removed  LOW       Payment method removed        │
│  ├─ payment_method.default_changed LOW Default payment method set   │
│  ├─ checkout.started        INFO      Checkout session initiated    │
│  └─ checkout.completed      MEDIUM    Checkout completed            │
│                                                                      │
│  CATEGORY: TOOL                                                      │
│  ├─ tool.created            LOW       New MCP tool registered       │
│  ├─ tool.updated            LOW       Tool metadata updated         │
│  ├─ tool.deleted            MEDIUM    Tool deleted                  │
│  ├─ tool.published          MEDIUM    Tool version published        │
│  ├─ tool.unpublished        MEDIUM    Tool version unpublished      │
│  ├─ tool.executed           INFO      Tool executed (call)          │
│  └─ tool.execution_failed   LOW       Tool execution failed         │
│                                                                      │
│  CATEGORY: API_KEY                                                   │
│  ├─ api_key.created         HIGH      API key generated             │
│  ├─ api_key.rotated         HIGH      API key rotated               │
│  ├─ api_key.revoked         HIGH      API key revoked               │
│  └─ api_key.last_used       INFO      API key usage recorded        │
│                                                                      │
│  CATEGORY: AUTHORIZATION                                             │
│  ├─ authorization.denied    MEDIUM    RBAC denied access            │
│  └─ authorization.escalated HIGH      Role escalation detected      │
│                                                                      │
│  CATEGORY: WEBHOOK                                                   │
│  ├─ webhook.processed       INFO      Inbound webhook processed     │
│  ├─ webhook.failed          LOW       Webhook processing failed     │
│  └─ webhook.dead_letter     MEDIUM    Webhook sent to DLQ           │
│                                                                      │
│  CATEGORY: SETTINGS                                                  │
│  ├─ settings.updated        LOW       Org settings changed          │
│  ├─ feature.overridden      LOW       Feature flag overridden       │
│  └─ quota.overridden        LOW       Quota limit overridden        │
│                                                                      │
│  CATEGORY: ADMIN                                                     │
│  ├─ admin.org_suspended     CRITICAL  Platform admin suspended org  │
│  ├─ admin.org_reactivated   HIGH      Platform admin reactivated    │
│  ├─ admin.user_banned       CRITICAL  Platform admin banned user    │
│  ├─ admin.data_exported     HIGH      Admin exported audit data     │
│  └─ admin.retention_changed MEDIUM    Retention policy changed      │
│                                                                      │
│  TOTAL: ~60 event types across 10 categories                        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 8. AuditInterceptor — Automatic Controller-Level Auditing

```typescript
// src/audit/decorators/auditable.decorator.ts

import { SetMetadata } from '@nestjs/common';
import { AuditCategory, AuditSeverity } from '@prisma/client';

export const AUDIT_KEY = 'audit_metadata';

export interface AuditMetadata {
  eventType: string;
  category: AuditCategory;
  severity: AuditSeverity;
  resourceType: string;
  descriptionTemplate: string; // "Created tool {resourceName}"
}

export const Auditable = (metadata: AuditMetadata) =>
  SetMetadata(AUDIT_KEY, metadata);
```

```typescript
// src/audit/interceptors/audit.interceptor.ts

import {
  Injectable, NestInterceptor, ExecutionContext, CallHandler,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { Reflector } from '@nestjs/core';
import { AuditService } from '../audit.service';
import { AUDIT_KEY, AuditMetadata } from '../decorators/auditable.decorator';

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly auditService: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const metadata = this.reflector.get<AuditMetadata>(
      AUDIT_KEY,
      context.getHandler(),
    );

    if (!metadata) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user; // Set by AuthGuard
    const orgId = request.organizationId; // Set by TenantContextMiddleware

    return next.handle().pipe(
      tap({
        next: (responseData) => {
          const resourceId =
            responseData?.id ?? request.params?.id ?? undefined;
          const resourceName =
            responseData?.name ?? responseData?.slug ?? undefined;

          const description = metadata.descriptionTemplate
            .replace('{resourceName}', resourceName ?? 'unknown')
            .replace('{resourceId}', resourceId ?? 'unknown');

          this.auditService.log({
            organizationId: orgId,
            actorId: user?.userId,
            actorEmail: user?.email,
            actorDisplayName: user?.name,
            eventType: metadata.eventType,
            category: metadata.category,
            severity: metadata.severity,
            description,
            resourceType: metadata.resourceType,
            resourceId,
            resourceName,
          });
        },
        error: (error) => {
          this.auditService.log({
            organizationId: orgId,
            actorId: user?.userId,
            actorEmail: user?.email,
            eventType: metadata.eventType,
            category: metadata.category,
            severity: metadata.severity,
            description: `Failed: ${metadata.descriptionTemplate}`,
            resourceType: metadata.resourceType,
            outcome: 'FAILURE',
            metadata: { error: error.message },
          });
        },
      }),
    );
  }
}
```

```typescript
// Usage in controllers:

@Post()
@UseGuards(AuthGuard, RolesGuard)
@Roles(MemberRole.ADMIN)
@Auditable({
  eventType: 'tool.created',
  category: AuditCategory.TOOL,
  severity: AuditSeverity.LOW,
  resourceType: 'Tool',
  descriptionTemplate: 'Created tool "{resourceName}"',
})
async createTool(@Body() dto: CreateToolDto) {
  return this.toolService.create(dto);
}
```

---

## 9. Immutability & Tamper Detection

```
IMMUTABILITY GUARANTEES:

1. APPEND-ONLY TABLE:
   ├─ Application code: NO update or delete operations on audit_logs
   ├─ Prisma client: only auditLog.create() and auditLog.findMany()
   ├─ No auditLog.update(), auditLog.delete(), auditLog.deleteMany()
   ├─ PostgreSQL trigger: REVOKE UPDATE, DELETE on audit_logs (optional, defense in depth)
   └─ Even retention cleanup uses DROP PARTITION, not DELETE FROM

2. HASH CHAIN (tamper detection):
   ├─ Each entry stores: hash + previousHash
   ├─ hash = SHA-256(eventType + actorId + orgId + resourceType + resourceId
   │         + outcome + timestamp + previousHash)
   ├─ previousHash = hash of the previous entry (per org)
   ├─ Last hash stored in Redis: audit:last_hash:{orgId}
   ├─ Verification: walk the chain, recompute each hash
   └─ If any hash doesn't match → tamper detected

3. VERIFICATION ENDPOINT:
   ├─ GET /api/v1/admin/audit-logs/verify
   ├─ Walks the hash chain for the org (last N entries)
   ├─ Returns: { verified: true, entriesChecked: 1000 }
   ├─ Or: { verified: false, brokenAt: { id, createdAt } }
   └─ Used by: compliance audits, security reviews
```

```typescript
// src/audit/audit-verification.service.ts

@Injectable()
export class AuditVerificationService {
  constructor(private readonly prisma: PrismaService) {}

  async verifyChain(
    organizationId: string,
    limit: number = 1000,
  ): Promise<{ verified: boolean; entriesChecked: number; brokenAt?: string }> {
    const entries = await this.prisma.db.auditLog.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { id: true, hash: true, previousHash: true, eventType: true,
                actorId: true, resourceType: true, resourceId: true,
                outcome: true, createdAt: true },
    });

    for (let i = 1; i < entries.length; i++) {
      const current = entries[i];
      const previous = entries[i - 1];

      if (current.previousHash !== previous.hash) {
        return {
          verified: false,
          entriesChecked: i + 1,
          brokenAt: current.id,
        };
      }
    }

    return { verified: true, entriesChecked: entries.length };
  }
}
```

---

## 10. Audit Trail Query API — Read Path

```typescript
// src/audit/audit-query.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditCategory, AuditSeverity, Prisma } from '@prisma/client';

export interface AuditQueryParams {
  organizationId: string;
  category?: AuditCategory;
  severity?: AuditSeverity;
  eventType?: string;
  actorId?: string;
  resourceType?: string;
  resourceId?: string;
  outcome?: string;
  search?: string;         // Full-text search in description + metadata
  startDate?: Date;
  endDate?: Date;
  limit?: number;          // Default 50, max 100
  offset?: number;
  sort?: 'asc' | 'desc';  // Default 'desc' (newest first)
}

@Injectable()
export class AuditQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async findMany(params: AuditQueryParams): Promise<{
    data: any[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  }> {
    const {
      organizationId,
      limit = 50,
      offset = 0,
      sort = 'desc',
    } = params;

    const where = this.buildWhere(params);

    const [data, total] = await Promise.all([
      this.prisma.db.auditLog.findMany({
        where,
        orderBy: { createdAt: sort },
        take: Math.min(limit, 100),
        skip: offset,
        select: {
          id: true,
          actorId: true,
          actorType: true,
          actorEmail: true,
          actorDisplayName: true,
          eventType: true,
          category: true,
          severity: true,
          description: true,
          resourceType: true,
          resourceId: true,
          resourceName: true,
          ipAddress: true,
          requestId: true,
          outcome: true,
          createdAt: true,
          // metadata and changes excluded from list view for performance
          // Fetched individually via findById
        },
      }),
      this.prisma.db.auditLog.count({ where }),
    ]);

    return {
      data,
      total,
      limit: Math.min(limit, 100),
      offset,
      hasMore: offset + limit < total,
    };
  }

  async findById(id: string, organizationId: string) {
    return this.prisma.db.auditLog.findFirst({
      where: { id, organizationId },
    });
  }

  private buildWhere(params: AuditQueryParams): Prisma.AuditLogWhereInput {
    const where: Prisma.AuditLogWhereInput = {
      organizationId: params.organizationId,
    };

    if (params.category) where.category = params.category;
    if (params.severity) where.severity = params.severity;
    if (params.eventType) where.eventType = params.eventType;
    if (params.actorId) where.actorId = params.actorId;
    if (params.resourceType) where.resourceType = params.resourceType;
    if (params.resourceId) where.resourceId = params.resourceId;
    if (params.outcome) where.outcome = params.outcome;

    if (params.startDate || params.endDate) {
      where.createdAt = {};
      if (params.startDate) where.createdAt.gte = params.startDate;
      if (params.endDate) where.createdAt.lte = params.endDate;
    }

    if (params.search) {
      where.OR = [
        { description: { contains: params.search, mode: 'insensitive' } },
        { actorEmail: { contains: params.search, mode: 'insensitive' } },
        { resourceName: { contains: params.search, mode: 'insensitive' } },
      ];
    }

    return where;
  }
}
```

---

## 11. Controller & DTO Layer

```typescript
// src/audit/dto/audit-query.dto.ts

import { IsOptional, IsString, IsEnum, IsDateString, IsInt, Min, Max } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { AuditCategory, AuditSeverity } from '@prisma/client';

export class AuditQueryDto {
  @ApiPropertyOptional({ enum: AuditCategory })
  @IsOptional()
  @IsEnum(AuditCategory)
  category?: AuditCategory;

  @ApiPropertyOptional({ enum: AuditSeverity })
  @IsOptional()
  @IsEnum(AuditSeverity)
  severity?: AuditSeverity;

  @ApiPropertyOptional({ example: 'auth.login_success' })
  @IsOptional()
  @IsString()
  eventType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  actorId?: string;

  @ApiPropertyOptional({ example: 'Tool' })
  @IsOptional()
  @IsString()
  resourceType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  resourceId?: string;

  @ApiPropertyOptional({ enum: ['SUCCESS', 'FAILURE', 'DENIED', 'ERROR'] })
  @IsOptional()
  @IsString()
  outcome?: string;

  @ApiPropertyOptional({ description: 'Full-text search in description, email, resource name' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ example: '2026-10-01T00:00:00Z' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-10-31T23:59:59Z' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsEnum(['asc', 'desc'])
  sort?: 'asc' | 'desc';
}

export class AuditExportDto {
  @ApiPropertyOptional({ enum: ['csv', 'json'], default: 'csv' })
  @IsOptional()
  @IsEnum(['csv', 'json'])
  format?: 'csv' | 'json';

  @ApiPropertyOptional({ example: '2026-10-01T00:00:00Z' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-10-31T23:59:59Z' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ enum: AuditCategory })
  @IsOptional()
  @IsEnum(AuditCategory)
  category?: AuditCategory;
}
```

```typescript
// src/audit/audit.controller.ts

import {
  Controller, Get, Query, Param, Res, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RolesGuard } from '../authorization/guards/roles.guard';
import { Roles } from '../authorization/decorators/roles.decorator';
import { MemberRole } from '@prisma/client';
import { OrgId } from '../tenant/decorators/org-id.decorator';
import { AuditQueryService } from './audit-query.service';
import { AuditExportService } from './audit-export.service';
import { AuditVerificationService } from './audit-verification.service';
import { AuditQueryDto, AuditExportDto } from './dto/audit-query.dto';

@Controller('admin/audit-logs')
@ApiTags('Audit')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, RolesGuard)
@Roles(MemberRole.ADMIN)
export class AuditController {
  constructor(
    private readonly queryService: AuditQueryService,
    private readonly exportService: AuditExportService,
    private readonly verificationService: AuditVerificationService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List audit log entries for current organization' })
  async list(
    @OrgId() organizationId: string,
    @Query() query: AuditQueryDto,
  ) {
    return this.queryService.findMany({
      organizationId,
      ...query,
      startDate: query.startDate ? new Date(query.startDate) : undefined,
      endDate: query.endDate ? new Date(query.endDate) : undefined,
    });
  }

  @Get('export')
  @ApiOperation({ summary: 'Export audit logs as CSV or JSON' })
  @Roles(MemberRole.OWNER)
  async export(
    @OrgId() organizationId: string,
    @Query() query: AuditExportDto,
    @Res() res: Response,
  ) {
    const { format = 'csv', startDate, endDate, category } = query;

    if (format === 'csv') {
      const csv = await this.exportService.exportCsv(organizationId, {
        startDate: startDate ? new Date(startDate) : undefined,
        endDate: endDate ? new Date(endDate) : undefined,
        category,
      });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition',
        `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send(csv);
    } else {
      const json = await this.exportService.exportJson(organizationId, {
        startDate: startDate ? new Date(startDate) : undefined,
        endDate: endDate ? new Date(endDate) : undefined,
        category,
      });
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition',
        `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.json"`);
      res.send(JSON.stringify(json, null, 2));
    }
  }

  @Get('verify')
  @ApiOperation({ summary: 'Verify audit log hash chain integrity' })
  @Roles(MemberRole.OWNER)
  async verify(@OrgId() organizationId: string) {
    return this.verificationService.verifyChain(organizationId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get single audit log entry with full details' })
  async findOne(
    @OrgId() organizationId: string,
    @Param('id') id: string,
  ) {
    return this.queryService.findById(id, organizationId);
  }
}
```

### API Endpoints

```
ENDPOINTS:

ORG-SCOPED (ADMIN+ role required):
GET  /api/v1/admin/audit-logs                  → Paginated list with filters
GET  /api/v1/admin/audit-logs/:id              → Single entry with full metadata
GET  /api/v1/admin/audit-logs/export           → CSV/JSON download (OWNER only)
GET  /api/v1/admin/audit-logs/verify           → Hash chain verification (OWNER only)

PLATFORM ADMIN:
GET  /api/v1/platform/audit-logs               → Cross-tenant audit view
GET  /api/v1/platform/audit-logs/stats         → Audit volume statistics

QUERY PARAMETERS (for list endpoint):
├─ category: AUTH | ORGANIZATION | MEMBERSHIP | BILLING | TOOL | ...
├─ severity: INFO | LOW | MEDIUM | HIGH | CRITICAL
├─ eventType: 'auth.login_success', 'org.deleted', ...
├─ actorId: UUID — filter by who performed the action
├─ resourceType: 'Tool', 'Subscription', 'User', ...
├─ resourceId: UUID — filter by specific resource
├─ outcome: SUCCESS | FAILURE | DENIED | ERROR
├─ search: free text (matches description, email, resource name)
├─ startDate: ISO 8601 — filter from date
├─ endDate: ISO 8601 — filter to date
├─ limit: 1-100 (default 50)
├─ offset: pagination offset (default 0)
└─ sort: 'asc' | 'desc' (default 'desc')
```

---

## 12. Full-Text Search & Filtering

```sql
-- GIN index for JSONB search on metadata field
-- Applied via raw SQL migration (Prisma doesn't support GIN natively)

CREATE INDEX idx_audit_logs_metadata_gin ON audit_logs
  USING GIN (metadata jsonb_path_ops);

-- This enables queries like:
-- WHERE metadata @> '{"reason": "brute_force"}'
-- WHERE metadata @> '{"plan": "PRO"}'
```

```typescript
// When search param is provided, also search metadata via raw query:

async searchWithMetadata(
  organizationId: string,
  searchTerm: string,
  limit: number,
  offset: number,
): Promise<any[]> {
  return this.prisma.db.$queryRaw`
    SELECT id, actor_email, event_type, category, severity,
           description, resource_type, resource_name, outcome, created_at
    FROM audit_logs
    WHERE organization_id = ${organizationId}::uuid
      AND (
        description ILIKE ${'%' + searchTerm + '%'}
        OR actor_email ILIKE ${'%' + searchTerm + '%'}
        OR resource_name ILIKE ${'%' + searchTerm + '%'}
        OR metadata::text ILIKE ${'%' + searchTerm + '%'}
      )
    ORDER BY created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
}
```

---

## 13. Retention Policies & Data Lifecycle

```
RETENTION BY PLAN:

FREE:        30 days  → 1 monthly partition kept
STARTER:     90 days  → 3 monthly partitions
PRO:         365 days → 12 monthly partitions
ENTERPRISE:  Unlimited (or custom per contract)

CLEANUP MECHANISM:
├─ AuditRetentionJob runs daily at 3 AM UTC via BullMQ
├─ For each org: check plan → calculate retention cutoff date
├─ DELETE audit_logs WHERE organization_id = ? AND created_at < ?
├─ For partition cleanup (platform-wide):
│  DROP old partitions that are beyond the longest retention (365d)
│  Only drop partitions where ALL orgs' retention has expired
└─ Log the cleanup: this.auditService.log({ eventType: 'admin.retention_cleanup', ... })
```

```typescript
// src/audit/jobs/audit-retention.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

const PLAN_RETENTION_DAYS: Record<string, number> = {
  FREE: 30,
  STARTER: 90,
  PRO: 365,
  ENTERPRISE: 36500, // ~100 years = unlimited
};

@Processor('audit-retention')
@Injectable()
export class AuditRetentionProcessor extends WorkerHost {
  private readonly logger = new Logger(AuditRetentionProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job): Promise<void> {
    this.logger.log('Starting audit log retention cleanup');

    const orgs = await this.prisma.db.organization.findMany({
      select: { id: true, plan: true },
    });

    let totalDeleted = 0;

    for (const org of orgs) {
      const retentionDays = PLAN_RETENTION_DAYS[org.plan] ?? 30;
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

      const result = await this.prisma.db.auditLog.deleteMany({
        where: {
          organizationId: org.id,
          createdAt: { lt: cutoffDate },
        },
      });

      if (result.count > 0) {
        totalDeleted += result.count;
        this.logger.log(
          `Org ${org.id}: deleted ${result.count} audit entries older than ${retentionDays}d`,
        );
      }
    }

    this.logger.log(`Retention cleanup complete: ${totalDeleted} entries deleted`);
  }
}
```

---

## 14. Export — CSV & JSON Download

```typescript
// src/audit/audit-export.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditCategory } from '@prisma/client';

interface ExportParams {
  startDate?: Date;
  endDate?: Date;
  category?: AuditCategory;
}

@Injectable()
export class AuditExportService {
  private readonly logger = new Logger(AuditExportService.name);
  private readonly MAX_EXPORT_ROWS = 10_000;

  async exportCsv(organizationId: string, params: ExportParams): Promise<string> {
    const entries = await this.fetchForExport(organizationId, params);

    const headers = [
      'Timestamp', 'Event Type', 'Category', 'Severity', 'Description',
      'Actor Email', 'Actor Type', 'Resource Type', 'Resource Name',
      'Outcome', 'IP Address', 'Request ID',
    ];

    const rows = entries.map((e) => [
      e.createdAt.toISOString(),
      e.eventType,
      e.category,
      e.severity,
      `"${(e.description || '').replace(/"/g, '""')}"`,
      e.actorEmail ?? '',
      e.actorType,
      e.resourceType ?? '',
      `"${(e.resourceName || '').replace(/"/g, '""')}"`,
      e.outcome,
      e.ipAddress ?? '',
      e.requestId ?? '',
    ]);

    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }

  async exportJson(organizationId: string, params: ExportParams): Promise<any[]> {
    const entries = await this.fetchForExport(organizationId, params);

    return entries.map((e) => ({
      timestamp: e.createdAt.toISOString(),
      eventType: e.eventType,
      category: e.category,
      severity: e.severity,
      description: e.description,
      actor: {
        id: e.actorId,
        email: e.actorEmail,
        type: e.actorType,
        displayName: e.actorDisplayName,
      },
      resource: {
        type: e.resourceType,
        id: e.resourceId,
        name: e.resourceName,
      },
      outcome: e.outcome,
      ipAddress: e.ipAddress,
      requestId: e.requestId,
      metadata: e.metadata,
      changes: e.changes,
    }));
  }

  private async fetchForExport(organizationId: string, params: ExportParams) {
    const where: any = { organizationId };
    if (params.startDate) where.createdAt = { ...(where.createdAt ?? {}), gte: params.startDate };
    if (params.endDate) where.createdAt = { ...(where.createdAt ?? {}), lte: params.endDate };
    if (params.category) where.category = params.category;

    return this.prisma.db.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: this.MAX_EXPORT_ROWS,
    });
  }
}
```

```
EXPORT LIMITS:
├─ Max rows per export: 10,000 (prevents memory exhaustion)
├─ For larger exports: use date range filters to segment
├─ Export is OWNER-only (contains IP addresses, user agents)
├─ Each export is itself audited: admin.data_exported event logged
├─ CSV format: RFC 4180 compliant (quoted strings, escaped quotes)
├─ JSON format: array of objects with nested actor/resource
└─ Response: streamed as file download (Content-Disposition: attachment)
```

---

## 15. Relationship to Existing Audit Models

```
MIGRATION STRATEGY — FROM FRAGMENTS TO UNIFIED:

STEP 1: Build unified AuditLog model and AuditService (this module)
STEP 2: Add event listeners that write to AuditLog
STEP 3: Migrate existing data from fragment tables:
   ├─ auth_audit_logs → audit_logs (category: AUTH)
   ├─ tool_audit_events → audit_logs (category: TOOL)
   └─ authorization_logs → audit_logs (category: AUTHORIZATION)
STEP 4: Update existing code to emit domain events instead of writing directly:
   ├─ AuthAuditService → emit 'auth.*' events (AuditEventListener picks them up)
   ├─ ToolAuditService → emit 'tool.*' events
   └─ AuthorizationLogInterceptor → emit 'authorization.*' events
STEP 5: Drop fragment tables after migration verification

WHAT CHANGES IN OTHER MODULES:
├─ Auth Module 2: AuthAuditLog model → deprecated, replaced by unified AuditLog
│  Change: AuthService emits events instead of writing to AuthAuditLog
│  The AuthAuditLog Prisma model stays in schema during migration period
├─ Data Isolation: ToolAuditEvent model → deprecated
│  Change: ToolExecutionService emits events → AuditEventListener writes
├─ RBAC Module: AuthorizationLog model → deprecated
│  Change: AuthorizationLogInterceptor emits 'authorization.*' events
├─ Tenant Provisioning: LifecycleAuditListener → REPLACED by this module's listener
│  The stub in tenant-provisioning already calls this.auditService.log()
│  This module provides the real AuditService that fulfills those calls
└─ All future modules: just emit events → this module handles the rest

BACKWARD COMPATIBILITY:
├─ Phase 1: Both fragment tables AND unified table are written to (dual-write)
├─ Phase 2: Read path switches to unified table
├─ Phase 3: Stop writing to fragment tables
├─ Phase 4: Drop fragment tables
└─ Each phase can be rolled back independently
```

---

## 16. Frontend — Audit Log Dashboard

```tsx
// src/pages/audit/AuditLogPage.tsx

import React, { useState, useCallback } from 'react';
import {
  Table, Select, DatePicker, Input, Tag, Space, Button,
  Card, Typography, Tooltip, Drawer, Descriptions, Badge,
} from 'antd';
import {
  SearchOutlined, DownloadOutlined, SafetyCertificateOutlined,
  FilterOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import type { ColumnsType } from 'antd/es/table';
import { auditApi } from '../../api/audit.api';

const { RangePicker } = DatePicker;
const { Title, Text } = Typography;

interface AuditEntry {
  id: string;
  actorEmail: string | null;
  actorDisplayName: string | null;
  actorType: string;
  eventType: string;
  category: string;
  severity: string;
  description: string;
  resourceType: string | null;
  resourceName: string | null;
  ipAddress: string | null;
  outcome: string;
  createdAt: string;
}

const SEVERITY_COLORS: Record<string, string> = {
  INFO: 'blue',
  LOW: 'green',
  MEDIUM: 'gold',
  HIGH: 'orange',
  CRITICAL: 'red',
};

const OUTCOME_COLORS: Record<string, string> = {
  SUCCESS: 'green',
  FAILURE: 'red',
  DENIED: 'volcano',
  ERROR: 'magenta',
};

const CATEGORY_OPTIONS = [
  { value: 'AUTH', label: 'Authentication' },
  { value: 'ORGANIZATION', label: 'Organization' },
  { value: 'MEMBERSHIP', label: 'Membership' },
  { value: 'BILLING', label: 'Billing' },
  { value: 'TOOL', label: 'Tools' },
  { value: 'API_KEY', label: 'API Keys' },
  { value: 'AUTHORIZATION', label: 'Authorization' },
  { value: 'WEBHOOK', label: 'Webhooks' },
  { value: 'SETTINGS', label: 'Settings' },
  { value: 'ADMIN', label: 'Admin' },
];

export const AuditLogPage: React.FC = () => {
  const [filters, setFilters] = useState<{
    category?: string;
    severity?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit: number;
    offset: number;
  }>({ limit: 50, offset: 0 });

  const [selectedEntry, setSelectedEntry] = useState<AuditEntry | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['audit-logs', filters],
    queryFn: () => auditApi.list(filters),
  });

  const columns: ColumnsType<AuditEntry> = [
    {
      title: 'Time',
      dataIndex: 'createdAt',
      width: 180,
      render: (val: string) => (
        <Tooltip title={dayjs(val).format('YYYY-MM-DD HH:mm:ss.SSS')}>
          <Text type="secondary">{dayjs(val).format('MMM D, HH:mm:ss')}</Text>
        </Tooltip>
      ),
    },
    {
      title: 'Severity',
      dataIndex: 'severity',
      width: 100,
      render: (val: string) => (
        <Tag color={SEVERITY_COLORS[val]}>{val}</Tag>
      ),
    },
    {
      title: 'Description',
      dataIndex: 'description',
      ellipsis: true,
    },
    {
      title: 'Actor',
      dataIndex: 'actorEmail',
      width: 200,
      render: (email: string | null, record: AuditEntry) => (
        <Space direction="vertical" size={0}>
          <Text>{email ?? record.actorType}</Text>
          {record.ipAddress && (
            <Text type="secondary" style={{ fontSize: 12 }}>{record.ipAddress}</Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Category',
      dataIndex: 'category',
      width: 130,
      render: (val: string) => <Tag>{val}</Tag>,
    },
    {
      title: 'Outcome',
      dataIndex: 'outcome',
      width: 100,
      render: (val: string) => (
        <Badge color={OUTCOME_COLORS[val] ?? 'default'} text={val} />
      ),
    },
  ];

  const handleRowClick = useCallback((record: AuditEntry) => {
    setSelectedEntry(record);
    setDrawerOpen(true);
  }, []);

  const handleExport = useCallback(async (format: 'csv' | 'json') => {
    const blob = await auditApi.export({
      format,
      startDate: filters.startDate,
      endDate: filters.endDate,
      category: filters.category,
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-log-${dayjs().format('YYYY-MM-DD')}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  }, [filters]);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>Audit Log</Title>
        <Space>
          <Button icon={<SafetyCertificateOutlined />}
            onClick={() => auditApi.verify()}>Verify Integrity</Button>
          <Button icon={<DownloadOutlined />}
            onClick={() => handleExport('csv')}>Export CSV</Button>
        </Space>
      </div>

      <Card style={{ marginBottom: 16 }}>
        <Space wrap>
          <Input
            placeholder="Search events..."
            prefix={<SearchOutlined />}
            style={{ width: 250 }}
            value={filters.search}
            onChange={(e) => setFilters({ ...filters, search: e.target.value, offset: 0 })}
            allowClear
          />
          <Select
            placeholder="Category"
            style={{ width: 160 }}
            options={CATEGORY_OPTIONS}
            value={filters.category}
            onChange={(val) => setFilters({ ...filters, category: val, offset: 0 })}
            allowClear
          />
          <Select
            placeholder="Severity"
            style={{ width: 130 }}
            options={['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map(
              (s) => ({ value: s, label: s }),
            )}
            value={filters.severity}
            onChange={(val) => setFilters({ ...filters, severity: val, offset: 0 })}
            allowClear
          />
          <RangePicker
            onChange={(dates) => {
              setFilters({
                ...filters,
                startDate: dates?.[0]?.toISOString(),
                endDate: dates?.[1]?.toISOString(),
                offset: 0,
              });
            }}
          />
        </Space>
      </Card>

      <Table
        columns={columns}
        dataSource={data?.data}
        loading={isLoading}
        rowKey="id"
        pagination={{
          total: data?.total,
          pageSize: filters.limit,
          current: Math.floor(filters.offset / filters.limit) + 1,
          onChange: (page, pageSize) => {
            setFilters({ ...filters, offset: (page - 1) * pageSize, limit: pageSize });
          },
          showSizeChanger: true,
          showTotal: (total) => `${total} events`,
        }}
        onRow={(record) => ({ onClick: () => handleRowClick(record), style: { cursor: 'pointer' } })}
        size="small"
      />

      <Drawer
        title="Event Details"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={500}
      >
        {selectedEntry && (
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="Event Type">{selectedEntry.eventType}</Descriptions.Item>
            <Descriptions.Item label="Description">{selectedEntry.description}</Descriptions.Item>
            <Descriptions.Item label="Category">
              <Tag>{selectedEntry.category}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Severity">
              <Tag color={SEVERITY_COLORS[selectedEntry.severity]}>{selectedEntry.severity}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Actor">{selectedEntry.actorEmail ?? selectedEntry.actorType}</Descriptions.Item>
            <Descriptions.Item label="Resource">
              {selectedEntry.resourceType} — {selectedEntry.resourceName ?? selectedEntry.id}
            </Descriptions.Item>
            <Descriptions.Item label="Outcome">
              <Badge color={OUTCOME_COLORS[selectedEntry.outcome]} text={selectedEntry.outcome} />
            </Descriptions.Item>
            <Descriptions.Item label="IP Address">{selectedEntry.ipAddress ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="Time">{dayjs(selectedEntry.createdAt).format('YYYY-MM-DD HH:mm:ss.SSS')}</Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>
    </div>
  );
};
```

---

## 17. Frontend — Activity Feed Component

```tsx
// src/components/audit/ActivityFeed.tsx

import React from 'react';
import { Timeline, Typography, Tag, Space, Spin } from 'antd';
import {
  LoginOutlined, LogoutOutlined, UserAddOutlined, UserDeleteOutlined,
  SettingOutlined, KeyOutlined, ApiOutlined, CreditCardOutlined,
  SecurityScanOutlined, ToolOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { auditApi } from '../../api/audit.api';

dayjs.extend(relativeTime);

const { Text } = Typography;

const EVENT_ICONS: Record<string, React.ReactNode> = {
  AUTH: <LoginOutlined />,
  ORGANIZATION: <SettingOutlined />,
  MEMBERSHIP: <UserAddOutlined />,
  BILLING: <CreditCardOutlined />,
  TOOL: <ToolOutlined />,
  API_KEY: <KeyOutlined />,
  AUTHORIZATION: <SecurityScanOutlined />,
};

const SEVERITY_DOT_COLOR: Record<string, string> = {
  INFO: 'blue',
  LOW: 'green',
  MEDIUM: 'gold',
  HIGH: 'orange',
  CRITICAL: 'red',
};

interface ActivityFeedProps {
  limit?: number;
  resourceType?: string;
  resourceId?: string;
}

export const ActivityFeed: React.FC<ActivityFeedProps> = ({
  limit = 20,
  resourceType,
  resourceId,
}) => {
  const { data, isLoading } = useQuery({
    queryKey: ['audit-feed', { limit, resourceType, resourceId }],
    queryFn: () => auditApi.list({ limit, resourceType, resourceId }),
    refetchInterval: 30_000, // Refresh every 30 seconds
  });

  if (isLoading) return <Spin />;

  return (
    <Timeline
      items={(data?.data ?? []).map((entry: any) => ({
        color: SEVERITY_DOT_COLOR[entry.severity] ?? 'gray',
        dot: EVENT_ICONS[entry.category],
        children: (
          <Space direction="vertical" size={0}>
            <Text>{entry.description}</Text>
            <Space size={4}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {dayjs(entry.createdAt).fromNow()}
              </Text>
              {entry.actorEmail && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  by {entry.actorEmail}
                </Text>
              )}
            </Space>
          </Space>
        ),
      }))}
    />
  );
};
```

```
USAGE:

1. Org Settings page — recent activity sidebar:
   <ActivityFeed limit={10} />

2. Tool detail page — tool activity:
   <ActivityFeed resourceType="Tool" resourceId={toolId} limit={15} />

3. User profile page — user activity:
   <ActivityFeed resourceType="User" resourceId={userId} limit={15} />
```

---

## 18. Platform Admin — Cross-Tenant Audit View

```typescript
// src/audit/platform-audit.controller.ts

@Controller('platform/audit-logs')
@ApiTags('Platform Admin')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class PlatformAuditController {
  constructor(private readonly queryService: AuditQueryService) {}

  @Get()
  @ApiOperation({ summary: 'Cross-tenant audit log view (platform admin only)' })
  async list(@Query() query: PlatformAuditQueryDto) {
    return this.queryService.findManyPlatform({
      ...query,
      startDate: query.startDate ? new Date(query.startDate) : undefined,
      endDate: query.endDate ? new Date(query.endDate) : undefined,
    });
  }

  @Get('stats')
  @ApiOperation({ summary: 'Audit log volume statistics' })
  async stats() {
    return this.queryService.getStats();
  }
}
```

```
PLATFORM ADMIN CAPABILITIES:
├─ View audit logs across ALL organizations
├─ Filter by organization
├─ Filter by severity (e.g., show all CRITICAL events platform-wide)
├─ Volume statistics: events/hour, events/day, top event types
├─ Identify anomalies: unusual login patterns, mass deletions
├─ Export cross-tenant audit data for regulatory compliance
└─ This is NOT available to regular org admins
```

---

## 19. Background Jobs — Async Write & Cleanup

```typescript
// src/audit/processors/audit-write.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit.service';

@Processor('audit-write')
@Injectable()
export class AuditWriteProcessor extends WorkerHost {
  private readonly logger = new Logger(AuditWriteProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case 'single-write':
        await this.writeSingle(job.data);
        break;
      case 'batch-write':
        await this.writeBatch(job.data.entries);
        break;
      default:
        this.logger.warn(`Unknown job name: ${job.name}`);
    }
  }

  private async writeSingle(entry: any): Promise<void> {
    const hash = await this.auditService['computeHash'](entry);

    await this.prisma.db.auditLog.create({
      data: {
        ...entry,
        metadata: entry.metadata ?? {},
        hash: hash.current,
        previousHash: hash.previous,
      },
    });
  }

  private async writeBatch(entries: any[]): Promise<void> {
    for (const entry of entries) {
      await this.writeSingle(entry);
    }
  }
}
```

```typescript
// src/audit/processors/audit-partition.processor.ts

@Processor('audit-partition')
@Injectable()
export class AuditPartitionProcessor extends WorkerHost {
  private readonly logger = new Logger(AuditPartitionProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case 'create-future-partitions':
        await this.createFuturePartitions();
        break;
      case 'drop-expired-partitions':
        await this.dropExpiredPartitions();
        break;
    }
  }

  private async createFuturePartitions(): Promise<void> {
    // Create partitions for the next 3 months
    const now = new Date();
    for (let i = 1; i <= 3; i++) {
      const start = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const end = new Date(now.getFullYear(), now.getMonth() + i + 1, 1);
      const name = `audit_logs_${start.getFullYear()}_${String(start.getMonth() + 1).padStart(2, '0')}`;

      try {
        await this.prisma.db.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS ${name} PARTITION OF audit_logs
          FOR VALUES FROM ('${start.toISOString().slice(0, 10)}')
                       TO ('${end.toISOString().slice(0, 10)}')
        `);
        this.logger.log(`Created partition: ${name}`);
      } catch (error) {
        // Partition already exists — safe to ignore
        if (!(error as any).message?.includes('already exists')) {
          throw error;
        }
      }
    }
  }

  private async dropExpiredPartitions(): Promise<void> {
    // Only drop partitions older than 400 days (beyond max retention of 365d)
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 400);

    const year = cutoff.getFullYear();
    const month = cutoff.getMonth() + 1;

    // Find and drop partitions older than cutoff
    const partitions = await this.prisma.db.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE tablename LIKE 'audit_logs_%'
        AND schemaname = 'public'
      ORDER BY tablename
    `;

    for (const { tablename } of partitions) {
      const match = tablename.match(/audit_logs_(\d{4})_(\d{2})/);
      if (!match) continue;

      const partYear = parseInt(match[1]);
      const partMonth = parseInt(match[2]);

      if (partYear < year || (partYear === year && partMonth < month)) {
        await this.prisma.db.$executeRawUnsafe(`DROP TABLE IF EXISTS ${tablename}`);
        this.logger.log(`Dropped expired partition: ${tablename}`);
      }
    }
  }
}
```

```
BULLMQ QUEUES:

audit-write:
├─ Job: single-write (one audit entry)
├─ Job: batch-write (up to 100 entries)
├─ Concurrency: 5 workers
├─ Attempts: 3 with exponential backoff (2s, 4s, 8s)
└─ Remove on complete: keep last 1000, remove on fail: keep last 5000

audit-retention:
├─ Job: cleanup (daily at 3 AM UTC)
├─ Concurrency: 1
└─ Repeatable: cron '0 3 * * *'

audit-partition:
├─ Job: create-future-partitions (weekly, Sunday 4 AM UTC)
├─ Job: drop-expired-partitions (monthly, 1st day 4 AM UTC)
└─ Concurrency: 1
```

---

## 20. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  THIS MODULE IS THE CENTRAL EVENT RECORDER                          │
│                                                                      │
│  Auth Module 2 (Authentication):                                    │
│  ├─ CURRENTLY: writes to AuthAuditLog directly                     │
│  ├─ AFTER: emits auth.* events → this module writes to AuditLog   │
│  └─ AuthAuditLog table deprecated and eventually dropped           │
│                                                                      │
│  Data Isolation Module (Tools):                                     │
│  ├─ CURRENTLY: writes to ToolAuditEvent directly                   │
│  ├─ AFTER: emits tool.* events → this module writes to AuditLog   │
│  └─ ToolAuditEvent table deprecated and eventually dropped         │
│                                                                      │
│  RBAC Module (Authorization):                                       │
│  ├─ CURRENTLY: AuthorizationLogInterceptor writes to AuthorizationLog│
│  ├─ AFTER: interceptor emits authorization.* events                │
│  └─ AuthorizationLog table deprecated and eventually dropped       │
│                                                                      │
│  Tenant Provisioning:                                               │
│  ├─ CURRENTLY: LifecycleAuditListener calls AuditService.log()    │
│  ├─ AFTER: this module provides the real AuditService              │
│  └─ The stub listener is REPLACED by this module's listener        │
│                                                                      │
│  Billing Modules (1-4):                                             │
│  ├─ Already emit events: subscription.*, checkout.*, invoice.*    │
│  ├─ This module adds listeners for those events                    │
│  └─ No changes needed in billing modules                           │
│                                                                      │
│  MT Module 5 (Config/Quotas/Feature Flags):                        │
│  ├─ Already emits: override.feature_changed, override.quota_changed│
│  ├─ This module adds listeners for those events                    │
│  └─ Retention limit per plan: new PLAN_LIMITS entry                │
│                                                                      │
│  API Gateway Module:                                                │
│  ├─ Provides: requestId (X-Request-Id) — used in every audit entry │
│  ├─ Provides: GlobalExceptionFilter — formats audit API errors     │
│  └─ Health check: /ready includes audit queue health               │
│                                                                      │
│  MT Module 1 (Tenant Context):                                      │
│  ├─ Provides: organizationId from AsyncLocalStorage                │
│  └─ All audit entries scoped to org via RLS                        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 21. NestJS Module Architecture

### File Structure

```
src/audit/
├── audit.module.ts                          # NestJS module definition
├── audit.service.ts                         # Core write path (log, logBatch)
├── audit-query.service.ts                   # Read path (findMany, findById)
├── audit-export.service.ts                  # CSV/JSON export
├── audit-verification.service.ts            # Hash chain verification
├── audit.controller.ts                      # Org-scoped REST API
├── platform-audit.controller.ts             # Platform admin REST API
│
├── dto/
│   ├── audit-query.dto.ts                   # Query params DTO
│   └── audit-export.dto.ts                  # Export params DTO
│
├── decorators/
│   └── auditable.decorator.ts               # @Auditable() for controllers
│
├── interceptors/
│   └── audit.interceptor.ts                 # Auto-audit controller responses
│
├── listeners/
│   └── audit-event.listener.ts              # @OnEvent handlers for all domains
│
├── processors/
│   ├── audit-write.processor.ts             # BullMQ worker: async writes
│   ├── audit-retention.processor.ts         # BullMQ worker: daily cleanup
│   └── audit-partition.processor.ts         # BullMQ worker: partition management
│
└── context/
    └── request-context.service.ts           # AsyncLocalStorage for request metadata
```

### Module Definition

```typescript
// src/audit/audit.module.ts

import { Module, Global } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AuditService } from './audit.service';
import { AuditQueryService } from './audit-query.service';
import { AuditExportService } from './audit-export.service';
import { AuditVerificationService } from './audit-verification.service';
import { AuditController } from './audit.controller';
import { PlatformAuditController } from './platform-audit.controller';
import { AuditEventListener } from './listeners/audit-event.listener';
import { AuditWriteProcessor } from './processors/audit-write.processor';
import { AuditRetentionProcessor } from './processors/audit-retention.processor';
import { AuditPartitionProcessor } from './processors/audit-partition.processor';
import { AuditInterceptor } from './interceptors/audit.interceptor';
import { RequestContextService } from './context/request-context.service';

@Global() // AuditService is injected across many modules
@Module({
  imports: [
    BullModule.registerQueue(
      { name: 'audit-write' },
      { name: 'audit-retention' },
      { name: 'audit-partition' },
    ),
  ],
  controllers: [AuditController, PlatformAuditController],
  providers: [
    AuditService,
    AuditQueryService,
    AuditExportService,
    AuditVerificationService,
    AuditEventListener,
    AuditWriteProcessor,
    AuditRetentionProcessor,
    AuditPartitionProcessor,
    AuditInterceptor,
    RequestContextService,
  ],
  exports: [AuditService, AuditInterceptor, RequestContextService],
})
export class AuditModule {}
```

---

## 22. Testing Strategy

### Test Categories

```
UNIT TESTS (~35 tests):

AuditService:
├─ log() with critical event → writes sync (direct Prisma insert)
├─ log() with non-critical event → queues async (BullMQ)
├─ log() enriches with request context (IP, user-agent, request ID)
├─ log() never throws (catches and logs errors)
├─ log() with missing optional fields → defaults applied
├─ logBatch() queues batch write
├─ computeHash() generates consistent SHA-256
├─ computeHash() includes previous hash in chain

AuditEventListener:
├─ onLoginSuccess → creates AUTH entry with correct fields
├─ onLoginFailed → outcome is FAILURE
├─ onOrgCreated → category ORGANIZATION, severity MEDIUM
├─ onOrgDeleted → severity CRITICAL
├─ onMemberRemoved → severity CRITICAL
├─ onSubscriptionCanceled → category BILLING, severity HIGH
├─ onToolCreated → category TOOL, severity LOW
├─ onToolExecuted → actorType is 'system' when agentId present
├─ onApiKeyCreated → category API_KEY, severity HIGH
├─ onAuthorizationDenied → outcome DENIED

AuditQueryService:
├─ findMany() returns paginated results
├─ findMany() filters by category
├─ findMany() filters by severity
├─ findMany() filters by date range
├─ findMany() searches description, email, resourceName
├─ findMany() respects limit and offset
├─ findById() returns single entry with full metadata

AuditExportService:
├─ exportCsv() returns valid CSV with headers
├─ exportCsv() escapes quotes in descriptions
├─ exportJson() returns array of formatted entries
├─ exportCsv() respects MAX_EXPORT_ROWS limit

AuditVerificationService:
├─ verifyChain() returns verified: true for valid chain
├─ verifyChain() returns verified: false with brokenAt for tampered entry
├─ verifyChain() handles empty org (no entries)

AuditInterceptor:
├─ Passes through when no @Auditable metadata
├─ Logs success on handler completion
├─ Logs failure on handler error
├─ Extracts resourceId from response and params

INTEGRATION TESTS (~15 tests):
├─ Full pipeline: emit event → listener → AuditService → database
├─ Async write: event → BullMQ queue → processor → database
├─ Query with filters: create entries → query with each filter type
├─ Export CSV: create entries → export → validate CSV output
├─ Export JSON: create entries → export → validate JSON output
├─ Hash chain: create 10 entries → verify chain → all valid
├─ Hash chain tamper: create entries → modify one → verify → detected
├─ Retention: create entries → run cleanup → old entries removed
├─ Request context: HTTP request → middleware → event → audit entry has IP
├─ Org scoping: entries from org A not visible to org B
├─ Platform admin: can see entries from all orgs
├─ Pagination: create 120 entries → paginate with limit=50
├─ Controller auth: MEMBER role → 403 on audit endpoints
├─ Controller auth: ADMIN role → 200 on list, 403 on export
├─ Controller auth: OWNER role → 200 on export and verify

E2E TESTS (~5 tests):
├─ Full bootstrap: AuditModule loads, queues registered
├─ Auth login → audit entry created with correct eventType
├─ Org creation → audit entry with category ORGANIZATION
├─ API key creation → audit entry with severity HIGH
├─ Retention job: scheduled, executes, cleans up
```

---

## 23. Security Considerations

```
SECURITY CHECKLIST:

□ Audit log table is append-only (no UPDATE/DELETE in application code)
□ Hash chain for tamper detection (SHA-256)
□ Export is OWNER-only (contains IP addresses, user agents)
□ Platform admin view requires PlatformAdminGuard
□ Audit entries are RLS-scoped (org admin sees only their org)
□ Sensitive data NOT stored in audit logs:
  ├─ No passwords, tokens, secrets, API keys (full)
  ├─ No credit card numbers
  ├─ No session token values
  └─ API key names stored, not key values
□ IP addresses stored (PII consideration):
  ├─ Necessary for security investigation
  ├─ Covered by retention policy (auto-deleted per plan)
  └─ Documented in privacy policy
□ Actor denormalization (email, name):
  ├─ Stored at write time so entries survive user deletion
  ├─ Not updated when user changes email (point-in-time record)
  └─ This is by design: audit shows what happened at that moment
□ Export files are streamed (no temporary file on disk)
□ Metadata JSONB is sanitized (no user-controlled script injection)
□ The audit system itself is audited:
  ├─ admin.data_exported when someone exports
  ├─ admin.retention_changed when retention policy changes
  └─ Verification failures logged to platform admin
□ BullMQ queue uses Redis AUTH (same Redis as rest of system)
□ Audit write failures do NOT break the calling request flow
```

---

## 24. Observability & Metrics

```
PROMETHEUS METRICS:

COUNTERS:
├─ audit_events_total{category, severity, outcome}        — events written
├─ audit_events_sync_total{event_type}                     — sync (critical) writes
├─ audit_events_async_total{event_type}                    — async (queued) writes
├─ audit_write_errors_total{error_type}                    — write failures
├─ audit_queries_total{endpoint}                           — read queries
├─ audit_exports_total{format}                             — CSV/JSON exports
├─ audit_retention_deleted_total{plan}                     — entries cleaned up

HISTOGRAMS:
├─ audit_write_duration_seconds{write_type}                — sync vs async write latency
├─ audit_query_duration_seconds{endpoint}                  — read query latency
├─ audit_export_duration_seconds{format}                   — export generation time

GAUGES:
├─ audit_queue_depth                                        — BullMQ queue depth
├─ audit_queue_active                                       — active workers
├─ audit_total_entries{org_id}                             — total entries per org (sampled)
├─ audit_partition_count                                    — number of active partitions

ALERTS:
├─ audit_queue_depth > 10000 for 5m                        → Queue backing up
├─ audit_write_errors_total increase > 100 in 1m           → Write failures spike
├─ audit_write_duration_seconds p99 > 1s                   → Slow writes
└─ audit_hash_verification_failures > 0                    → Tamper detected
```

---

## 25. Performance — Write Path Optimization

```
PERFORMANCE TARGETS:

WRITE PATH:
├─ Sync write (critical): < 5ms p99
│  ├─ Direct Prisma insert (no queue overhead)
│  ├─ Hash computation: ~0.1ms (SHA-256 is fast)
│  └─ Redis get/set for hash chain: ~0.5ms
├─ Async write (non-critical): < 1ms p99 (queue enqueue time)
│  ├─ BullMQ add: ~0.5ms
│  └─ Actual DB write happens in background worker
└─ Batch write: up to 100 entries per job

READ PATH:
├─ List query (paginated, indexed): < 50ms p99
│  ├─ Compound index covers most filters
│  ├─ Partition pruning: only relevant months scanned
│  └─ Metadata excluded from list response (loaded on detail)
├─ Detail query (by ID): < 10ms p99
└─ Export (10K rows CSV): < 5s

SCALE ESTIMATES:
├─ 100 orgs × 50 actions/org/day = 5,000 entries/day
├─ 1,000 orgs × 100 actions/org/day = 100,000 entries/day
├─ At 100K/day: 3M/month → one partition = 3M rows
├─ With monthly partitioning: each partition is manageable
├─ Partition index: 3M rows × ~200 bytes/row = ~600 MB/partition
└─ 12 months = ~36M rows, ~7 GB — well within PostgreSQL capacity

OPTIMIZATIONS:
├─ Denormalized fields (actorEmail, resourceName) avoid JOINs
├─ Async writes (BullMQ) keep request latency unaffected
├─ Batch inserts for high-volume events (tool.executed)
├─ List response excludes metadata/changes (lazy load on detail)
├─ Monthly partitioning for efficient retention cleanup (DROP vs DELETE)
├─ Compound indexes cover common filter combinations
└─ GIN index on metadata for JSONB search
```

---

## 26. Compliance & Regulatory Alignment

```
COMPLIANCE REQUIREMENTS THIS MODULE SATISFIES:

SOC 2 (Type II):
├─ CC6.1: Logical access controls — all access decisions logged
├─ CC6.2: Prior to issuing credentials — credential issuance logged
├─ CC6.3: All credential changes logged (password, MFA, API key)
├─ CC7.2: System monitoring — all system events recorded
├─ CC7.3: Change management — all configuration changes logged
└─ Audit trail retention: 1 year (PRO plan, 365 days)

GDPR:
├─ Article 30: Records of processing activities
│  ├─ Audit log IS a record of processing
│  └─ Export satisfies data controller obligations
├─ Article 17: Right to erasure
│  ├─ Audit entries for a user can be anonymized (not deleted)
│  ├─ actorEmail → '[REDACTED]', actorDisplayName → '[REDACTED]'
│  └─ The entry itself remains (audit trail integrity)
├─ Article 5: Storage limitation
│  └─ Retention policies ensure data isn't kept indefinitely (per plan)
└─ IP addresses are PII: retention policy ensures cleanup

ISO 27001:
├─ A.8.15: Logging — events recorded with timestamps, actors
├─ A.8.16: Monitoring — audit dashboard provides monitoring
└─ A.8.17: Clock synchronization — all timestamps are UTC

PCI DSS (if applicable):
├─ 10.1: Audit trail for system components
├─ 10.2: All access to cardholder data environments
├─ 10.3: Record user identification, event type, timestamp, success/fail
├─ 10.5: Secure audit trails (append-only, hash chain)
└─ 10.7: Retain at least 1 year (PRO plan meets this)
```

---

## 27. Configuration Reference

### Environment Variables

| Variable | Required | Default | Description |
|----------|:--------:|---------|-------------|
| `AUDIT_SYNC_CRITICAL` | no | `true` | Write critical events synchronously |
| `AUDIT_BATCH_SIZE` | no | `100` | Max entries per batch write |
| `AUDIT_RETENTION_FREE_DAYS` | no | `30` | Retention for FREE plan |
| `AUDIT_RETENTION_STARTER_DAYS` | no | `90` | Retention for STARTER plan |
| `AUDIT_RETENTION_PRO_DAYS` | no | `365` | Retention for PRO plan |
| `AUDIT_EXPORT_MAX_ROWS` | no | `10000` | Max rows per export |
| `AUDIT_HASH_CHAIN_ENABLED` | no | `true` | Enable hash chain for tamper detection |
| `AUDIT_QUEUE_CONCURRENCY` | no | `5` | BullMQ worker concurrency |

### Plan-Based Limits

| Feature | FREE | STARTER | PRO | ENTERPRISE |
|---------|:----:|:-------:|:---:|:----------:|
| Retention | 30d | 90d | 365d | Unlimited |
| Export | ❌ | CSV | CSV + JSON | CSV + JSON |
| Search | Basic | Basic | Full-text | Full-text |
| Verify integrity | ❌ | ❌ | ✅ | ✅ |
| API access | ❌ | ✅ | ✅ | ✅ |
| Activity feed | ✅ | ✅ | ✅ | ✅ |

---

## 28. Migration — From Fragment Models to Unified Audit

```typescript
// prisma/migrations/XXXX_migrate_audit_fragments.ts
// Run as a one-time migration script (not a Prisma migration)

async function migrateAuditFragments(prisma: PrismaService) {
  const batchSize = 500;

  // 1. Migrate AuthAuditLog → AuditLog
  let authOffset = 0;
  while (true) {
    const authLogs = await prisma.db.authAuditLog.findMany({
      take: batchSize,
      skip: authOffset,
      orderBy: { createdAt: 'asc' },
    });
    if (authLogs.length === 0) break;

    await prisma.db.auditLog.createMany({
      data: authLogs.map((log) => ({
        organizationId: log.organizationId,
        actorId: log.userId,
        actorType: 'user',
        eventType: `auth.${log.eventType.toLowerCase()}`,
        category: 'AUTH',
        severity: log.outcome === 'FAILED' ? 'HIGH' : 'INFO',
        description: `${log.eventType} via ${log.authMethod}`,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        outcome: log.outcome === 'SUCCESS' ? 'SUCCESS' : 'FAILURE',
        metadata: log.metadata,
        createdAt: log.createdAt,
      })),
      skipDuplicates: true,
    });

    authOffset += batchSize;
  }

  // 2. Migrate ToolAuditEvent → AuditLog
  let toolOffset = 0;
  while (true) {
    const toolLogs = await prisma.db.toolAuditEvent.findMany({
      take: batchSize,
      skip: toolOffset,
      orderBy: { createdAt: 'asc' },
    });
    if (toolLogs.length === 0) break;

    await prisma.db.auditLog.createMany({
      data: toolLogs.map((log) => ({
        organizationId: log.organizationId,
        actorId: log.actorId,
        actorType: log.agentId ? 'system' : 'user',
        eventType: `tool.${log.eventType.toLowerCase()}`,
        category: 'TOOL',
        severity: 'INFO',
        description: `Tool "${log.toolName}" ${log.eventType.toLowerCase()}`,
        resourceType: 'Tool',
        resourceId: log.toolId,
        resourceName: log.toolName,
        requestId: log.correlationId,
        outcome: log.outcome === 'SUCCESS' ? 'SUCCESS' : 'ERROR',
        metadata: { durationMs: log.durationMs, errorCode: log.errorCode },
        createdAt: log.createdAt,
      })),
      skipDuplicates: true,
    });

    toolOffset += batchSize;
  }

  // 3. Migrate AuthorizationLog → AuditLog
  let authzOffset = 0;
  while (true) {
    const authzLogs = await prisma.db.authorizationLog.findMany({
      take: batchSize,
      skip: authzOffset,
      orderBy: { createdAt: 'asc' },
    });
    if (authzLogs.length === 0) break;

    await prisma.db.auditLog.createMany({
      data: authzLogs.map((log) => ({
        organizationId: log.organizationId,
        actorId: log.userId,
        actorType: log.apiKeyId ? 'api_key' : 'user',
        eventType: `authorization.${log.outcome.toLowerCase()}`,
        category: 'AUTHORIZATION',
        severity: log.outcome === 'DENIED' ? 'MEDIUM' : 'INFO',
        description: `${log.action} on ${log.resourceType}: ${log.outcome}`,
        resourceType: log.resourceType,
        resourceId: log.resourceId,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        outcome: log.outcome === 'ALLOWED' ? 'SUCCESS' : 'DENIED',
        metadata: { action: log.action, reason: log.reason, ...log.metadata },
        createdAt: log.createdAt,
      })),
      skipDuplicates: true,
    });

    authzOffset += batchSize;
  }

  console.log('Audit migration complete');
}
```

---

## 29. Execution Order

### Phase P1 — Core Schema & Service (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma schema: AuditLog model, AuditCategory/AuditSeverity enums | 2h | — |
| P1.2 | Raw SQL migration: table partitioning setup | 2h | P1.1 |
| P1.3 | Raw SQL migration: GIN index on metadata | 0.5h | P1.1 |
| P1.4 | RequestContextService (AsyncLocalStorage for IP, user-agent, requestId) | 1.5h | — |
| P1.5 | AuditService core: log(), enrichWithRequestContext(), computeHash() | 3h | P1.1, P1.4 |
| P1.6 | Unit tests: AuditService (sync write, async queue, hash chain, error handling) | 2h | P1.5 |

### Phase P2 — Event Listeners (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | AuditEventListener: auth.* events (login, logout, password, MFA) | 2h | P1.5 |
| P2.2 | AuditEventListener: org.* and member.* events | 2h | P1.5 |
| P2.3 | AuditEventListener: billing.*, subscription.*, checkout.* events | 2h | P1.5 |
| P2.4 | AuditEventListener: tool.*, api_key.*, authorization.* events | 2h | P1.5 |
| P2.5 | @Auditable decorator + AuditInterceptor | 2h | P1.5 |
| P2.6 | Unit tests: all event listeners (correct category, severity, description) | 3h | P2.1-P2.4 |

### Phase P3 — Read Path & API (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | AuditQueryService: findMany(), findById(), buildWhere() | 2.5h | P1.1 |
| P3.2 | AuditQueryDto, AuditExportDto | 1h | — |
| P3.3 | AuditController: list, findOne, export, verify endpoints | 2h | P3.1, P3.2 |
| P3.4 | PlatformAuditController: cross-tenant view + stats | 1.5h | P3.1 |
| P3.5 | AuditExportService: CSV + JSON export | 2h | P3.1 |
| P3.6 | AuditVerificationService: hash chain verification | 1.5h | P1.5 |

### Phase P4 — Background Jobs (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | AuditWriteProcessor: single-write + batch-write BullMQ worker | 2h | P1.5 |
| P4.2 | AuditRetentionProcessor: daily cleanup per plan retention | 2h | P1.1 |
| P4.3 | AuditPartitionProcessor: auto-create future partitions, drop expired | 2h | P1.2 |
| P4.4 | AuditModule definition (global, all providers, queue registration) | 1h | All |

### Phase P5 — Frontend (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | auditApi client (list, findOne, export, verify) | 1h | P3.3 |
| P5.2 | AuditLogPage: table with filters, search, pagination, detail drawer | 3.5h | P5.1 |
| P5.3 | ActivityFeed component (Timeline for settings/detail pages) | 2h | P5.1 |
| P5.4 | Platform admin audit view | 1.5h | P5.1 |

### Phase P6 — Migration & Integration Testing (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | Migration script: AuthAuditLog → AuditLog | 2h | P1.1 |
| P6.2 | Migration script: ToolAuditEvent → AuditLog | 1.5h | P1.1 |
| P6.3 | Migration script: AuthorizationLog → AuditLog | 1.5h | P1.1 |
| P6.4 | Integration tests: full pipeline, org scoping, retention, hash chain | 3h | All |
| P6.5 | E2E tests: bootstrap, auth→audit, org→audit, retention job | 2h | All |

### Total Estimated Effort: ~58 hours (~7.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/event-emitter` | `^2.x` | Event bus (listen to domain events) | ✅ |
| `@nestjs/bullmq` | `^10.x` | Async audit write queue, retention jobs | ✅ |
| `bullmq` | `^5.x` | Queue implementation | ✅ |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ |
| `@nestjs/swagger` | `^8.x` | API documentation | ✅ (API Gateway) |
| `@nestjs/terminus` | `^10.x` | Health check (queue health) | ✅ (API Gateway) |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `dayjs` | `^1.x` | Date formatting | ✅ |

New npm dependencies: **0** — everything is already installed from prior modules.

---

> **This module unifies audit logging.** The three fragment models (AuthAuditLog, ToolAuditEvent, AuthorizationLog) are consolidated into one AuditLog table with a single AuditService. Every domain event from every module flows through this system. The LifecycleAuditListener stub in Tenant Provisioning finally gets a real AuditService to call. The hash chain provides tamper detection. Monthly partitioning handles scale. Retention policies enforce data lifecycle per plan tier. The audit dashboard gives org admins visibility, and the platform admin gets cross-tenant oversight.

> **Zero new dependencies.** Every library this module needs was already installed by prior modules. This is the benefit of a well-planned module sequence — the foundation was laid incrementally.
