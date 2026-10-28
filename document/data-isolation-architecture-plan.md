# Multi-Tenancy Module 2 — Data Isolation Architecture (The Database Strategy)

## Execution amendment — 2026-10-26

- **Plan ID / stage:** ISO / C; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** TENANT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own isolation threat model and tenant foreign-key/index inventory; TENANT owns executable migration and transaction wrapper.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Use app.tenant_id everywhere and set it on the same transaction client as each query. Older per-query SET/SET LOCAL examples below are superseded.
- **Acceptance gate:** Runtime-role RLS tests cover SELECT/INSERT/UPDATE/DELETE, foreign-tenant relations, rollback and connection reuse; no owner-role tests substitute for these.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Database-level tenant isolation — schema migration, Row-Level Security, connection management, encryption  
> **Depends on**: TENANT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: PostgreSQL 17 · Prisma 6 · Docker Compose · pgcrypto · pg_stat_statements

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Isolation Models — Decision Analysis](#2-isolation-models--decision-analysis)
3. [Our Model: Shared DB + Discriminator Column + RLS](#3-our-model-shared-db--discriminator-column--rls)
4. [Schema Migration — Adding organizationId to Every Table](#4-schema-migration--adding-organizationid-to-every-table)
5. [Table-by-Table Migration Plan](#5-table-by-table-migration-plan)
6. [Foreign Key & Unique Constraint Strategy](#6-foreign-key--unique-constraint-strategy)
7. [Index Strategy for Tenant-Scoped Queries](#7-index-strategy-for-tenant-scoped-queries)
8. [Row-Level Security (RLS) — Complete Implementation](#8-row-level-security-rls--complete-implementation)
9. [Connection-Level Tenant Setting](#9-connection-level-tenant-setting)
10. [Prisma + RLS Integration](#10-prisma--rls-integration)
11. [Global Tables vs. Tenant Tables](#11-global-tables-vs-tenant-tables)
12. [Cross-Tenant Queries (Platform Admin)](#12-cross-tenant-queries-platform-admin)
13. [Data Encryption Strategy](#13-data-encryption-strategy)
14. [Backup & Restore — Per-Tenant](#14-backup--restore--per-tenant)
15. [Data Deletion — Tenant Offboarding (GDPR Article 17)](#15-data-deletion--tenant-offboarding-gdpr-article-17)
16. [Connection Pooling & Tenant Isolation](#16-connection-pooling--tenant-isolation)
17. [Query Performance Under Multi-Tenancy](#17-query-performance-under-multi-tenancy)
18. [Noisy Neighbor Prevention](#18-noisy-neighbor-prevention)
19. [Database Observability — Tenant-Aware](#19-database-observability--tenant-aware)
20. [Testing Strategy](#20-testing-strategy)
21. [Security Threat Model](#21-security-threat-model)
22. [Capacity Planning](#22-capacity-planning)
23. [Migration Execution — Zero-Downtime Playbook](#23-migration-execution--zero-downtime-playbook)
24. [Execution Order](#24-execution-order)

---

## 1. Why This Module Exists

### Current State — No Data Isolation

```
Today's database:

  backend_services     → No organizationId. All services are global.
  mcp_tools            → No organizationId. All tools visible to everyone.
  mcp_tool_versions    → Inherits from mcp_tools (no direct org scope).
  tool_publications    → Inherits from mcp_tools (no direct org scope).
  tool_access_policies → Inherits from mcp_tools (no direct org scope).
  tool_audit_events    → No organizationId. All audit logs are global.
  privacy_policies     → Inherits from mcp_tools (no direct org scope).
  privacy_allowed_fields → Inherits from privacy_policies.
  privacy_rules        → isGlobal=true. All rules are global.

  RESULT: Any query from any user returns ALL data in the database.
          A single compromised token exposes EVERY customer's data.
```

### What This Module Delivers — Three Layers of Isolation

```
┌─────────────────────────────────────────────────────────────────────┐
│  AFTER IMPLEMENTATION — THREE INDEPENDENT ISOLATION LAYERS          │
│                                                                     │
│  Layer 1: Application (Prisma Extension from MT Module 1)           │
│  ├─ Auto-injects WHERE organizationId = X on every query            │
│  ├─ Auto-sets organizationId on every INSERT                        │
│  ├─ Fastest layer — in-process, ~0.01ms overhead                    │
│  └─ IF THIS FAILS: Layer 2 catches it                               │
│                                                                     │
│  Layer 2: Database (Row-Level Security — THIS MODULE)               │
│  ├─ PostgreSQL RLS policies on every tenant-scoped table            │
│  ├─ SET app.current_org_id = 'uuid' per connection                  │
│  ├─ RLS enforces even if Prisma extension has a bug                 │
│  ├─ Even raw SQL queries are scoped                                 │
│  ├─ Even Prisma $queryRaw is scoped                                 │
│  └─ IF THIS FAILS: Layer 3 catches it                               │
│                                                                     │
│  Layer 3: Network (Connection-Level Isolation)                      │
│  ├─ Each request sets the org context on the DB connection           │
│  ├─ Connection pool returns connections to neutral state             │
│  ├─ No connection reuse without re-setting tenant context            │
│  └─ Last line of defense                                             │
│                                                                     │
│  An attacker must bypass ALL THREE layers to access another          │
│  tenant's data. Each layer is independent — one layer's bug          │
│  does not compromise the others.                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### How Top Companies Implement Database Isolation

| Company | DB Strategy | RLS | Additional |
|---------|-----------|-----|-----------|
| **Salesforce** | Shared DB + orgId on every table | No (custom query rewriting) | Tenant-specific encryption keys |
| **Shopify** | Sharded by shop_id (Vitess) | No (shard = isolation) | Per-shard failover |
| **Supabase** | PostgreSQL RLS (core product) | Yes (primary mechanism) | Policies on every table |
| **Neon** | Branch per tenant (optional) | Yes | Serverless isolation |
| **Crunchy Data** | Shared DB + RLS | Yes | pgAudit for tenant logging |
| **Stripe** | Sharded MySQL + account_id column | No | Application-level enforcement |
| **Us** | Shared DB + org column + RLS | Yes (defense-in-depth) | Prisma extension + RLS combined |

---

## 2. Isolation Models — Decision Analysis

### The Four Options

```
┌─────────────────────────────────────────────────────────────────────┐
│  Option A: Database Per Tenant                                       │
│  ├─ Each org gets its own PostgreSQL database                       │
│  ├─ PRO:  Maximum isolation (separate processes, files, backups)    │
│  ├─ PRO:  Per-tenant backup/restore trivially easy                  │
│  ├─ CON:  Connection explosion (100 orgs × 10 connections = 1000)   │
│  ├─ CON:  Migrations must run against 100+ databases                │
│  ├─ CON:  Cross-tenant queries impossible (platform analytics)      │
│  ├─ CON:  Prisma doesn't support dynamic datasource switching       │
│  ├─ COST: ~$50/mo per managed DB × 100 orgs = $5,000/mo            │
│  └─ VERDICT: ❌ Over-engineered, operational nightmare               │
│                                                                     │
│  Option B: Schema Per Tenant                                        │
│  ├─ Each org gets its own PostgreSQL schema within one database     │
│  ├─ PRO:  Good isolation (schema-level grants)                      │
│  ├─ PRO:  Single DB connection pool                                 │
│  ├─ CON:  Prisma 6 does NOT support dynamic schema switching        │
│  ├─ CON:  Migrations must run per schema (100 schemas = 100 runs)   │
│  ├─ CON:  Schema count limit (soft) around 10K                      │
│  └─ VERDICT: ❌ Prisma incompatible, migration hell                  │
│                                                                     │
│  Option C: Shared DB + Discriminator Column (No RLS)                │
│  ├─ All orgs in same tables, organizationId column filters data     │
│  ├─ PRO:  Simplest — one DB, one schema, one migration pipeline     │
│  ├─ PRO:  Prisma fully supports this                                │
│  ├─ PRO:  Cross-tenant analytics easy (JOIN across orgs)            │
│  ├─ CON:  If application code misses the WHERE → data leak          │
│  ├─ CON:  No database-level enforcement                             │
│  └─ VERDICT: ⚠️ Good start but needs defense-in-depth               │
│                                                                     │
│  Option D: Shared DB + Discriminator Column + RLS ★ SELECTED        │
│  ├─ Everything from Option C, PLUS:                                 │
│  ├─ PostgreSQL RLS policies enforce tenant filter at DB level        │
│  ├─ Even if application has a bug, RLS blocks cross-tenant reads    │
│  ├─ Even raw SQL and Prisma $queryRaw are scoped                    │
│  ├─ PRO:  Defense-in-depth (app + DB both enforce)                  │
│  ├─ PRO:  Industry standard (Supabase, Neon, Crunchy Data)          │
│  ├─ CON:  Small performance overhead (~2-5% on queries)             │
│  ├─ CON:  Must SET tenant context on each connection                │
│  ├─ CON:  Prisma doesn't natively manage SET commands               │
│  │         (we handle via Prisma extension + $executeRaw)           │
│  └─ VERDICT: ✅ Best balance of isolation, performance, simplicity   │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 3. Our Model: Shared DB + Discriminator Column + RLS

### Architecture Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│  PostgreSQL Instance                                                  │
│                                                                      │
│  ┌──── public schema ──────────────────────────────────────────────┐ │
│  │                                                                  │ │
│  │  GLOBAL TABLES (no RLS):                                        │ │
│  │  ├─ users           (user accounts — global identity)           │ │
│  │  ├─ organizations   (tenant records)                             │ │
│  │  ├─ memberships     (user ↔ org pivot)                          │ │
│  │  ├─ invitations     (pending invitations)                        │ │
│  │  └─ _prisma_migrations (Prisma internal)                        │ │
│  │                                                                  │ │
│  │  TENANT-SCOPED TABLES (RLS enabled):                            │ │
│  │  ├─ mcp_tools            ← org_id column + RLS policy           │ │
│  │  ├─ mcp_tool_versions    ← org_id column + RLS policy           │ │
│  │  ├─ tool_publications    ← org_id column + RLS policy           │ │
│  │  ├─ tool_access_policies ← org_id column + RLS policy           │ │
│  │  ├─ tool_audit_events    ← org_id column + RLS policy           │ │
│  │  ├─ backend_services     ← org_id column + RLS policy           │ │
│  │  ├─ privacy_policies     ← org_id column + RLS policy           │ │
│  │  ├─ privacy_allowed_fields ← org_id column + RLS policy         │ │
│  │  ├─ privacy_rules        ← org_id column + RLS policy           │ │
│  │  ├─ sessions             ← org_id column + RLS policy           │ │
│  │  ├─ api_keys             ← org_id column + RLS policy           │ │
│  │  └─ authorization_logs   ← org_id column + RLS policy           │ │
│  │                                                                  │ │
│  │  RLS POLICY (same for all tenant tables):                        │ │
│  │  ├─ USING (org_id = current_setting('app.current_org_id')::uuid)│ │
│  │  └─ WITH CHECK (same)                                           │ │
│  │                                                                  │ │
│  │  Per-Connection Setting:                                        │ │
│  │  SET app.current_org_id = '<uuid>';  ← set by Prisma extension  │ │
│  │                                                                  │ │
│  └──────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 4. Schema Migration — Adding organizationId to Every Table

### The Migration Strategy

```
CONSTRAINT: Zero-downtime migration.
├─ The application serves traffic during the entire migration.
├─ Tables can be very large (millions of rows for audit events).
├─ We cannot lock tables for extended periods.
└─ Migration runs in stages with backward compatibility.

STAGE 1: Add column as NULLABLE (no lock)
├─ ALTER TABLE mcp_tools ADD COLUMN organization_id UUID;
├─ This is an instant metadata-only operation in PostgreSQL 11+.
├─ No table rewrite. No lock beyond AccessExclusiveLock for < 1ms.
├─ All existing queries continue to work (column is nullable).

STAGE 2: Backfill existing rows (gradual, no lock)
├─ UPDATE mcp_tools SET organization_id = '<system-org-uuid>'
│  WHERE organization_id IS NULL
│  LIMIT 10000;  -- batch to avoid long-running transactions
├─ Run in batches of 10K rows with 100ms sleep between batches.
├─ Monitor replication lag (if applicable).
├─ For large tables (audit events): may take minutes/hours.

STAGE 3: Add NOT NULL constraint with default (no rewrite)
├─ ALTER TABLE mcp_tools
│  ALTER COLUMN organization_id SET NOT NULL,
│  ALTER COLUMN organization_id SET DEFAULT '<system-org-uuid>';
├─ PostgreSQL 11+ validates NOT NULL without full table scan
│  if all existing rows already have a value (which they do after backfill).
├─ Default ensures existing INSERT code doesn't break.

STAGE 4: Add index (concurrent, no lock)
├─ CREATE INDEX CONCURRENTLY idx_mcp_tools_org_id
│  ON mcp_tools (organization_id);
├─ CONCURRENTLY = no lock. Other queries run normally.
├─ May take minutes on large tables.

STAGE 5: Add foreign key (validated separately)
├─ ALTER TABLE mcp_tools
│  ADD CONSTRAINT fk_mcp_tools_org
│  FOREIGN KEY (organization_id)
│  REFERENCES organizations (id)
│  NOT VALID;  -- don't validate existing rows yet
├─ Then: ALTER TABLE mcp_tools VALIDATE CONSTRAINT fk_mcp_tools_org;
├─ NOT VALID + VALIDATE = non-blocking in two steps.

STAGE 6: Update unique constraints to include org_id
├─ McpTool.name must be unique PER ORG, not globally.
├─ BackendService.key must be unique PER ORG, not globally.
├─ See Section 6 for details.
```

---

## 5. Table-by-Table Migration Plan

### Direct organizationId Tables (Add Column Directly)

| Table | Column Added | Default (Backfill) | Nullable? | Index | FK |
|-------|-------------|-------------------|-----------|-------|-----|
| `backend_services` | `organization_id` | system-org | NOT NULL after backfill | btree | → organizations(id) |
| `mcp_tools` | `organization_id` | system-org | NOT NULL after backfill | btree | → organizations(id) |
| `tool_audit_events` | `organization_id` | system-org | NOT NULL after backfill | btree(org_id, created_at) | → organizations(id) |
| `privacy_rules` | `organization_id` | system-org | NOT NULL after backfill | btree | → organizations(id) |

### Inherited organizationId Tables (Denormalized for RLS)

```
PROBLEM: RLS policies can only reference columns on THE SAME TABLE.
         mcp_tool_versions doesn't have organization_id — it's on mcp_tools.
         RLS cannot JOIN to check the parent table's org_id.

SOLUTION: Denormalize — add organization_id to child tables too.

WHY DENORMALIZE:
├─ RLS needs org_id on the row it's checking
├─ RLS policies cannot do subqueries efficiently
├─ JOINs in RLS policies kill performance
├─ Denormalized org_id is an immutable field — no update anomaly risk
├─ Space cost: 16 bytes (UUID) per row — trivial
└─ This is exactly what Salesforce, Supabase, and Neon do.
```

| Table | Inherited From | Column Added | Sync Strategy |
|-------|---------------|-------------|---------------|
| `mcp_tool_versions` | `mcp_tools.organization_id` | `organization_id` | Copy on INSERT; Prisma extension handles |
| `tool_publications` | `mcp_tools.organization_id` | `organization_id` | Copy on INSERT |
| `tool_access_policies` | `mcp_tools.organization_id` | `organization_id` | Copy on INSERT |
| `privacy_policies` | `mcp_tools.organization_id` | `organization_id` | Copy on INSERT |
| `privacy_allowed_fields` | `privacy_policies.organization_id` | `organization_id` | Copy on INSERT |

### Prisma Schema Changes

```prisma
// ──── Updated models with organization_id ────

model BackendService {
  id             String        @id @default(uuid()) @db.Uuid
  organizationId String        @map("organization_id") @db.Uuid
  key            String
  name           String
  baseUrl        String
  authMode       String
  status         ServiceStatus @default(ACTIVE)
  createdAt      DateTime      @default(now()) @map("created_at")
  updatedAt      DateTime      @updatedAt @map("updated_at")

  organization   Organization  @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  tools          McpTool[]

  @@unique([organizationId, key])  // key unique PER ORG, not global
  @@index([organizationId])
  @@map("backend_services")
}

model McpTool {
  id               String             @id @default(uuid()) @db.Uuid
  organizationId   String             @map("organization_id") @db.Uuid
  name             String
  description      String
  status           ToolStatus         @default(ACTIVE)
  backendServiceId String             @map("backend_service_id") @db.Uuid
  createdBy        String             @map("created_by")
  createdAt        DateTime           @default(now()) @map("created_at")
  updatedAt        DateTime           @updatedAt @map("updated_at")

  organization     Organization       @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  backendService   BackendService     @relation(fields: [backendServiceId], references: [id], onDelete: Restrict)
  versions         McpToolVersion[]
  publication      ToolPublication?
  accessPolicies   ToolAccessPolicy[]
  auditEvents      ToolAuditEvent[]
  privacyPolicy    PrivacyPolicy?

  @@unique([organizationId, name])  // name unique PER ORG, not global
  @@index([organizationId])
  @@index([backendServiceId])
  @@map("mcp_tools")
}

model McpToolVersion {
  id              String           @id @default(uuid()) @db.Uuid
  organizationId  String           @map("organization_id") @db.Uuid
  toolId          String           @map("tool_id") @db.Uuid
  version         Int
  method          HttpMethod
  pathTemplate    String           @map("path_template")
  inputSchema     Json             @map("input_schema")
  outputSchema    Json?            @map("output_schema")
  requestMapping  Json             @map("request_mapping")
  responseMapping Json?            @map("response_mapping")
  timeoutMs       Int              @default(5000) @map("timeout_ms")
  createdBy       String           @map("created_by")
  createdAt       DateTime         @default(now()) @map("created_at")

  tool            McpTool          @relation(fields: [toolId], references: [id], onDelete: Restrict)
  publication     ToolPublication?

  @@unique([toolId, version])
  @@index([organizationId])
  @@map("mcp_tool_versions")
}

model ToolPublication {
  id             String            @id @default(uuid()) @db.Uuid
  organizationId String            @map("organization_id") @db.Uuid
  toolId         String            @unique @map("tool_id") @db.Uuid
  versionId      String            @unique @map("version_id") @db.Uuid
  status         PublicationStatus @default(ACTIVE)
  publishedBy    String            @map("published_by")
  publishedAt    DateTime          @default(now()) @map("published_at")

  tool           McpTool           @relation(fields: [toolId], references: [id], onDelete: Restrict)
  version        McpToolVersion    @relation(fields: [versionId], references: [id], onDelete: Restrict)

  @@index([organizationId])
  @@map("tool_publications")
}

model ToolAccessPolicy {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @map("organization_id") @db.Uuid
  toolId         String   @map("tool_id") @db.Uuid
  permission     String
  createdAt      DateTime @default(now()) @map("created_at")

  tool           McpTool  @relation(fields: [toolId], references: [id], onDelete: Cascade)

  @@unique([toolId, permission])
  @@index([organizationId])
  @@map("tool_access_policies")
}

model ToolAuditEvent {
  id             String        @id @default(uuid()) @db.Uuid
  organizationId String        @map("organization_id") @db.Uuid
  toolId         String?       @map("tool_id") @db.Uuid
  toolName       String        @map("tool_name")
  toolVersion    Int?          @map("tool_version")
  eventType      String        @map("event_type")
  actorId        String?       @map("actor_id")
  agentId        String?       @map("agent_id")
  correlationId  String?       @map("correlation_id")
  outcome        AuditOutcome
  durationMs     Int?          @map("duration_ms")
  errorCode      String?       @map("error_code")
  createdAt      DateTime      @default(now()) @map("created_at")

  tool           McpTool?      @relation(fields: [toolId], references: [id], onDelete: SetNull)

  @@index([organizationId, createdAt])
  @@index([toolId, createdAt])
  @@index([correlationId])
  @@map("tool_audit_events")
}

model PrivacyPolicy {
  id              String               @id @default(uuid()) @db.Uuid
  organizationId  String               @map("organization_id") @db.Uuid
  toolId          String               @unique @map("tool_id") @db.Uuid
  enabled         Boolean              @default(true)
  defaultDeny     Boolean              @default(true) @map("default_deny")
  scanInputs      Boolean              @default(true) @map("scan_inputs")
  scanOutputs     Boolean              @default(true) @map("scan_outputs")
  presidioEnabled Boolean              @default(false) @map("presidio_enabled")
  createdAt       DateTime             @default(now()) @map("created_at")
  updatedAt       DateTime             @updatedAt @map("updated_at")

  tool            McpTool              @relation(fields: [toolId], references: [id], onDelete: Cascade)
  allowedFields   PrivacyAllowedField[]

  @@index([organizationId])
  @@map("privacy_policies")
}

model PrivacyAllowedField {
  id             String              @id @default(uuid()) @db.Uuid
  organizationId String              @map("organization_id") @db.Uuid
  policyId       String              @map("policy_id") @db.Uuid
  fieldPath      String              @map("field_path")
  classification FieldClassification
  action         SanitizationAction  @default(ALLOW)
  createdAt      DateTime            @default(now()) @map("created_at")

  policy         PrivacyPolicy       @relation(fields: [policyId], references: [id], onDelete: Cascade)

  @@unique([policyId, fieldPath])
  @@index([organizationId])
  @@map("privacy_allowed_fields")
}

model PrivacyRule {
  id             String              @id @default(uuid()) @db.Uuid
  organizationId String              @map("organization_id") @db.Uuid
  name           String
  pattern        String
  entityType     String              @map("entity_type")
  classification FieldClassification
  action         SanitizationAction  @default(REDACT)
  isGlobal       Boolean             @default(true) @map("is_global")
  enabled        Boolean             @default(true)
  createdAt      DateTime            @default(now()) @map("created_at")
  updatedAt      DateTime            @updatedAt @map("updated_at")

  @@unique([organizationId, name])  // rule name unique PER ORG
  @@index([organizationId])
  @@map("privacy_rules")
}
```

---

## 6. Foreign Key & Unique Constraint Strategy

### Unique Constraints Must Include organizationId

```
BEFORE (global uniqueness):
  McpTool.name         → UNIQUE globally
  BackendService.key   → UNIQUE globally

AFTER (per-tenant uniqueness):
  McpTool.(organizationId, name)       → UNIQUE per org
  BackendService.(organizationId, key) → UNIQUE per org
  PrivacyRule.(organizationId, name)   → UNIQUE per org

WHY:
  Org A and Org B should both be able to have a tool named "get-inventory".
  Global uniqueness would force one of them to rename — terrible UX.

MIGRATION:
  1. DROP INDEX mcp_tools_name_key;
  2. CREATE UNIQUE INDEX mcp_tools_org_name_key ON mcp_tools (organization_id, name);
  3. Similarly for backend_services.key and privacy_rules.name.
```

### Foreign Key Cascade Strategy

```
When an organization is DELETED:

  organizations
    ├─ CASCADE → memberships        (all memberships deleted)
    ├─ CASCADE → invitations        (all invitations deleted)
    ├─ CASCADE → api_keys           (all keys deleted)
    ├─ CASCADE → sessions           (all sessions deleted)
    ├─ CASCADE → backend_services   (all services deleted)
    │   └─ RESTRICT → mcp_tools     (tools reference services)
    ├─ CASCADE → mcp_tools          (all tools deleted)
    │   ├─ RESTRICT → mcp_tool_versions (prevented if versions exist)
    │   ├─ CASCADE → tool_access_policies
    │   ├─ CASCADE → privacy_policies
    │   │   └─ CASCADE → privacy_allowed_fields
    │   └─ SET NULL → tool_audit_events (keep audit history, detach tool)
    ├─ CASCADE → privacy_rules      (all rules deleted)
    └─ CASCADE → authorization_logs (all auth logs deleted)

IMPORTANT: Organization deletion is SOFT by default (status = DELETED).
           Hard delete is a MANUAL admin operation with confirmation.
           Hard delete runs in a transaction with cascades above.
           Audit logs are preserved for 90 days even after deletion.
```

---

## 7. Index Strategy for Tenant-Scoped Queries

### Index Design Principles

```
RULE 1: Every tenant-scoped table needs an index on organization_id.
        Otherwise, every query does a full table scan.

RULE 2: For frequently filtered queries, use COMPOSITE indexes
        with organization_id as the FIRST column.
        PostgreSQL can use the left prefix of a composite index.

RULE 3: For time-range queries (audit logs), use BRIN index
        on (created_at) — much smaller than btree for time-series data.

RULE 4: Build all indexes CONCURRENTLY (no table lock).
```

### Complete Index Map

```sql
-- ─── Primary tenant indexes (btree) ───
CREATE INDEX CONCURRENTLY idx_backend_services_org ON backend_services (organization_id);
CREATE INDEX CONCURRENTLY idx_mcp_tools_org ON mcp_tools (organization_id);
CREATE INDEX CONCURRENTLY idx_mcp_tool_versions_org ON mcp_tool_versions (organization_id);
CREATE INDEX CONCURRENTLY idx_tool_publications_org ON tool_publications (organization_id);
CREATE INDEX CONCURRENTLY idx_tool_access_policies_org ON tool_access_policies (organization_id);
CREATE INDEX CONCURRENTLY idx_privacy_policies_org ON privacy_policies (organization_id);
CREATE INDEX CONCURRENTLY idx_privacy_allowed_fields_org ON privacy_allowed_fields (organization_id);
CREATE INDEX CONCURRENTLY idx_privacy_rules_org ON privacy_rules (organization_id);

-- ─── Composite indexes for common queries ───
-- "List tools in my org, newest first"
CREATE INDEX CONCURRENTLY idx_mcp_tools_org_created
  ON mcp_tools (organization_id, created_at DESC);

-- "List audit events in my org, newest first"
CREATE INDEX CONCURRENTLY idx_audit_events_org_created
  ON tool_audit_events (organization_id, created_at DESC);

-- "Find a tool by name in my org"
-- (covered by the unique constraint: organization_id + name)

-- "List services in my org"
CREATE INDEX CONCURRENTLY idx_backend_services_org_status
  ON backend_services (organization_id, status);

-- ─── BRIN index for audit time-series (huge table optimization) ───
-- BRIN index is ~100x smaller than btree for sequential data
-- Audit events are inserted chronologically → BRIN is perfect
CREATE INDEX CONCURRENTLY idx_audit_events_created_brin
  ON tool_audit_events USING brin (created_at)
  WITH (pages_per_range = 128);

-- ─── Partial indexes for common filters ───
-- "Active tools in my org" (most common query)
CREATE INDEX CONCURRENTLY idx_mcp_tools_org_active
  ON mcp_tools (organization_id)
  WHERE status = 'ACTIVE';

-- "Published tools in my org" (VIEWER query)
CREATE INDEX CONCURRENTLY idx_tool_publications_org_active
  ON tool_publications (organization_id)
  WHERE status = 'ACTIVE';
```

### Index Size Estimation

```
At 1M rows per table, 100 orgs:

btree index on UUID:     ~32 bytes/row × 1M = ~32 MB per table
composite (uuid, ts):    ~48 bytes/row × 1M = ~48 MB per table
BRIN (created_at):       ~128 bytes/range × 1M/128 = ~1 MB (!)

Total index overhead for all tenant tables: ~300 MB
Completely acceptable for any managed PostgreSQL instance.
```

---

## 8. Row-Level Security (RLS) — Complete Implementation

### How PostgreSQL RLS Works

```
PostgreSQL RLS adds an invisible WHERE clause to every query.

WITHOUT RLS:
  SELECT * FROM mcp_tools;
  → returns ALL rows from ALL organizations

WITH RLS:
  SET app.current_org_id = 'org-a-uuid';
  SELECT * FROM mcp_tools;
  → PostgreSQL internally rewrites to:
  SELECT * FROM mcp_tools
  WHERE organization_id = 'org-a-uuid'::uuid;
  → returns ONLY Org A's rows

The application code doesn't change at all.
The filter is applied by the database engine before results are returned.
Even if the application has a bug, RLS prevents cross-tenant data access.
```

### RLS Setup SQL — Complete Script

```sql
-- ─────────────────────────────────────────────────────────
-- RLS SETUP SCRIPT
-- Run once per table after adding organization_id column
-- ─────────────────────────────────────────────────────────

-- Step 1: Create the application-level setting
-- This is a session-level variable (not persisted, not shared between connections)
-- Set by the application before each query group

-- Note: current_setting('app.current_org_id') returns '' if not set.
-- The policy handles this by matching nothing (empty string ≠ any UUID).

-- Step 2: Enable RLS on each tenant-scoped table

ALTER TABLE backend_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_tool_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tool_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE tool_access_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE tool_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_allowed_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE authorization_logs ENABLE ROW LEVEL SECURITY;

-- Step 3: Force RLS on table owners too
-- By default, table owners (the role that created the table) bypass RLS.
-- FORCE ensures even the owner role is subject to policies.

ALTER TABLE backend_services FORCE ROW LEVEL SECURITY;
ALTER TABLE mcp_tools FORCE ROW LEVEL SECURITY;
ALTER TABLE mcp_tool_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE tool_publications FORCE ROW LEVEL SECURITY;
ALTER TABLE tool_access_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE tool_audit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_allowed_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE privacy_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE authorization_logs FORCE ROW LEVEL SECURITY;

-- Step 4: Create policies (same pattern for all tables)

-- Template:
-- CREATE POLICY tenant_isolation_<table> ON <table>
--   FOR ALL
--   USING (organization_id = current_setting('app.current_org_id', true)::uuid)
--   WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);
--
-- current_setting('app.current_org_id', true):
--   true = return NULL if setting doesn't exist (instead of error)
--   NULL::uuid doesn't match any row → safe default (returns empty)

CREATE POLICY tenant_isolation_backend_services ON backend_services
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_mcp_tools ON mcp_tools
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_mcp_tool_versions ON mcp_tool_versions
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_tool_publications ON tool_publications
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_tool_access_policies ON tool_access_policies
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_tool_audit_events ON tool_audit_events
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_privacy_policies ON privacy_policies
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_privacy_allowed_fields ON privacy_allowed_fields
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_privacy_rules ON privacy_rules
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_sessions ON sessions
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_api_keys ON api_keys
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

CREATE POLICY tenant_isolation_authorization_logs ON authorization_logs
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

-- Step 5: Create a BYPASS role for platform admin / migrations
-- This role is used ONLY by the migration runner and platform admin API.

CREATE ROLE mcp_admin NOLOGIN;
ALTER TABLE backend_services OWNER TO mcp_admin; -- owner bypasses unless FORCE is on
-- Since we use FORCE, we need an explicit bypass policy instead:

-- Platform admin bypass: only for the mcp_platform_admin role
-- This role is used by the platform admin API, NOT by the application.
DO $$
BEGIN
  -- Only create if not exists
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_platform_admin') THEN
    CREATE ROLE mcp_platform_admin NOLOGIN BYPASSRLS;
  END IF;
END $$;

-- The application connects as a regular role (e.g., mcp_app).
-- Platform admin operations use SET ROLE mcp_platform_admin temporarily.
```

---

## 9. Connection-Level Tenant Setting

### How the Tenant Setting Reaches PostgreSQL

```
┌─────────────────────────────────────────────────────────────────────┐
│  REQUEST FLOW — TENANT SETTING ON CONNECTION                        │
│                                                                     │
│  TenantMiddleware                                                    │
│    ├─ Resolves organizationId from JWT/API key                      │
│    ├─ Stores in AsyncLocalStorage                                    │
│    │                                                                │
│  Prisma Tenant Extension (from MT Module 1)                         │
│    ├─ Reads organizationId from AsyncLocalStorage                   │
│    ├─ BEFORE any query: $executeRaw`SET app.current_org_id = $1`    │
│    ├─ THEN: executes the actual query                               │
│    ├─ RLS policy reads current_setting('app.current_org_id')        │
│    └─ PostgreSQL filters rows by org_id automatically               │
│                                                                     │
│  Connection Pool (Prisma's pool)                                    │
│    ├─ After request: connection returns to pool                     │
│    ├─ Tenant setting persists on the connection                     │
│    ├─ NEXT request on same connection: SET overwrites with new org  │
│    └─ No risk of cross-tenant leakage because we always SET first  │
└─────────────────────────────────────────────────────────────────────┘
```

### Prisma Extension — Setting the Connection Parameter

```typescript
// src/tenant/prisma/rls.extension.ts

import { Prisma } from '@prisma/client';
import { getCurrentTenantContext } from '../tenant-store';

/**
 * This extension sets app.current_org_id on the PostgreSQL connection
 * before each query batch, enabling RLS policies to filter by tenant.
 * 
 * This is SEPARATE from the tenant.extension.ts (which adds WHERE clauses).
 * Both extensions work together:
 * - tenant.extension.ts: application-level filtering (Layer 1)
 * - rls.extension.ts: database-level filtering via RLS (Layer 2)
 * 
 * WHY BOTH:
 * - If tenant.extension.ts has a bug → RLS still filters
 * - If RLS has a bug → tenant.extension.ts still filters
 * - Defense-in-depth: two independent mechanisms
 */
export const rlsExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        const context = getCurrentTenantContext();

        if (context === undefined) {
          // Bug: middleware didn't run. Let tenant.extension.ts handle the error.
          return query(args);
        }

        if (context === null) {
          // Public endpoint. Reset the setting to prevent stale context.
          await client.$executeRawUnsafe(
            `SET LOCAL app.current_org_id = ''`,
          );
          return query(args);
        }

        // Set the tenant context on the connection for RLS
        // SET LOCAL = scoped to current transaction (safer than SET)
        await client.$executeRaw`SET LOCAL app.current_org_id = ${context.organizationId}`;

        return query(args);
      },
    },
  });
});

/**
 * IMPORTANT: SET LOCAL vs SET
 * 
 * SET:       persists for the entire connection session
 * SET LOCAL: persists only for the current transaction
 * 
 * We use SET LOCAL because:
 * - Prisma wraps each query in an implicit transaction
 * - SET LOCAL automatically resets after the transaction ends
 * - No risk of stale tenant context on connection reuse
 * - Even if the connection pool reuses this connection,
 *   the NEXT query's SET LOCAL overwrites it
 */
```

### Combined Extension Registration

```typescript
// src/database/prisma.service.ts — final version

import { tenantExtension } from '../tenant/prisma/tenant.extension';
import { rlsExtension } from '../tenant/prisma/rls.extension';

function createExtendedClient() {
  return new PrismaClient()
    .$extends(rlsExtension)      // Layer 2: set connection param for RLS
    .$extends(tenantExtension);   // Layer 1: inject WHERE clause
}

// Extension order matters:
// 1. rlsExtension runs FIRST: sets app.current_org_id on connection
// 2. tenantExtension runs SECOND: adds WHERE organizationId = X
// Both filter by the same org. Double protection.
```

---

## 10. Prisma + RLS Integration

### Handling Prisma Transactions with RLS

```typescript
/**
 * Prisma transactions and RLS.
 * 
 * Prisma interactive transactions ($transaction callback) use a
 * SINGLE connection for all queries inside the callback.
 * 
 * SET LOCAL is transaction-scoped → persists for the entire transaction.
 * This means: one SET LOCAL at the start covers all queries in the transaction.
 * 
 * The rlsExtension sets it before EACH query, but inside a transaction,
 * only the first SET LOCAL matters (subsequent ones are no-ops with same value).
 */

// This works correctly:
await prisma.$transaction(async (tx) => {
  // SET LOCAL app.current_org_id = 'org-a-uuid' (set by extension)
  const tool = await tx.mcpTool.create({ data: toolData });
  // Still in same transaction → same org context
  await tx.mcpToolVersion.create({ data: { ...versionData, toolId: tool.id } });
  // Still in same transaction → same org context
  await tx.toolPublication.create({ data: { toolId: tool.id, versionId: version.id } });
});
// Transaction ends → SET LOCAL resets automatically
```

### Handling Raw Queries

```typescript
/**
 * Prisma $queryRaw and $executeRaw bypass the tenant extension.
 * BUT: RLS still applies because the connection has app.current_org_id set.
 * 
 * This is the KEY VALUE of RLS — even raw SQL is tenant-scoped.
 */

// This raw query is STILL tenant-scoped thanks to RLS:
const tools = await prisma.$queryRaw`
  SELECT t.name, COUNT(v.id) as version_count
  FROM mcp_tools t
  LEFT JOIN mcp_tool_versions v ON v.tool_id = t.id
  GROUP BY t.name
`;
// RLS adds: WHERE t.organization_id = current_setting('app.current_org_id')
// The application code doesn't need to know about tenant filtering.
```

---

## 11. Global Tables vs. Tenant Tables

### Classification

```
GLOBAL TABLES (no organizationId, no RLS):
├─ users              → User is a global identity (belongs to many orgs)
├─ organizations      → The org itself is not scoped to an org
├─ memberships        → JOIN table — access controlled via query
├─ invitations        → Scoped by organizationId but NOT RLS
│                       (invitation acceptance doesn't have org context yet)
└─ _prisma_migrations → Prisma internal

TENANT-SCOPED TABLES (organizationId + RLS):
├─ mcp_tools, mcp_tool_versions, tool_publications, tool_access_policies
├─ backend_services
├─ privacy_policies, privacy_allowed_fields, privacy_rules
├─ tool_audit_events, authorization_logs
├─ sessions, api_keys
└─ Any new table with business data

WHY users IS GLOBAL:
├─ A user can belong to multiple orgs
├─ User's email is a global identity (unique across platform)
├─ Login happens BEFORE org context is resolved
├─ User record is accessed during org-switching
└─ Access control: Prisma extension filters memberships instead

WHY invitations ARE SPECIAL:
├─ Accepting an invitation creates a Membership
├─ The invitation endpoint is PUBLIC (token-based)
├─ There's no JWT → no tenant context at acceptance time
├─ Invitation contains organizationId for routing
└─ Access control: invitation token proves authorization
```

---

## 12. Cross-Tenant Queries (Platform Admin)

### When Cross-Tenant Access Is Needed

```
SCENARIO 1: Platform analytics (how many tools across all orgs?)
SCENARIO 2: Platform admin suspending an org
SCENARIO 3: Usage-based billing (count resources per org)
SCENARIO 4: Migrations and data fixes

APPROACH: Use the BYPASSRLS role for platform operations.
```

### Implementation

```typescript
// src/platform/services/platform-admin.service.ts

@Injectable()
export class PlatformAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  /**
   * Cross-tenant query using runWithoutTenant.
   * The Prisma tenant extension skips filtering when context is null.
   * RLS: we use SET LOCAL app.current_org_id = '' (matches nothing).
   * 
   * For cross-tenant reads, we need to bypass RLS.
   * This is done via SET ROLE to the bypass role.
   */
  async getSystemStats(): Promise<SystemStats> {
    return this.tenant.runWithoutTenant(async () => {
      // Temporarily assume the bypass role
      await this.prisma.$executeRawUnsafe(`SET LOCAL ROLE mcp_platform_admin`);

      const [toolCount, orgCount, userCount] = await Promise.all([
        this.prisma.$queryRaw<[{ count: bigint }]>`SELECT COUNT(*) as count FROM mcp_tools`,
        this.prisma.$queryRaw<[{ count: bigint }]>`SELECT COUNT(*) as count FROM organizations`,
        this.prisma.$queryRaw<[{ count: bigint }]>`SELECT COUNT(*) as count FROM users`,
      ]);

      // Reset role
      await this.prisma.$executeRawUnsafe(`RESET ROLE`);

      return {
        totalTools: Number(toolCount[0].count),
        totalOrgs: Number(orgCount[0].count),
        totalUsers: Number(userCount[0].count),
      };
    });
  }
}
```

---

## 13. Data Encryption Strategy

### Encryption Layers

```
┌─────────────────────────────────────────────────────────────────────┐
│  ENCRYPTION LAYERS                                                   │
│                                                                     │
│  Layer 1: Encryption at Rest (PostgreSQL / Managed Service)         │
│  ├─ AWS RDS: AES-256 encryption at rest (enabled by default)       │
│  ├─ Covers: data files, backups, snapshots, read replicas           │
│  ├─ Key management: AWS KMS (customer-managed key recommended)      │
│  └─ We get this for FREE with managed PostgreSQL                    │
│                                                                     │
│  Layer 2: Encryption in Transit (TLS)                               │
│  ├─ PostgreSQL: sslmode=require in connection string                │
│  ├─ All connections use TLS 1.2+ (PostgreSQL enforced)              │
│  ├─ Certificate verification in production                          │
│  └─ DATABASE_URL: postgresql://...?sslmode=require                  │
│                                                                     │
│  Layer 3: Application-Level Encryption (sensitive fields)           │
│  ├─ TOTP secrets: AES-256-GCM encrypted before storage             │
│  ├─ OAuth tokens: AES-256-GCM encrypted before storage             │
│  ├─ API keys: SHA-256 hashed (one-way, not encrypted)              │
│  ├─ Passwords: Argon2id hashed (one-way, not encrypted)            │
│  ├─ Backend service credentials: AES-256-GCM encrypted             │
│  └─ Key: env variable APP_ENCRYPTION_KEY (32 bytes, hex)           │
│                                                                     │
│  Layer 4: Column-Level Encryption (Enterprise, future)              │
│  ├─ pgcrypto extension: per-column encryption                       │
│  ├─ Tenant-specific encryption keys (for data sovereignty)          │
│  ├─ When needed: compliance customers require separate keys         │
│  └─ Implementation: pgp_sym_encrypt() / pgp_sym_decrypt()          │
└─────────────────────────────────────────────────────────────────────┘
```

### Application-Level Encryption Service

```typescript
// src/common/crypto/encryption.service.ts

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

@Injectable()
export class EncryptionService {
  private readonly algorithm = 'aes-256-gcm';
  private readonly key: Buffer;

  constructor() {
    const hexKey = process.env.APP_ENCRYPTION_KEY;
    if (!hexKey || hexKey.length !== 64) {
      throw new Error('APP_ENCRYPTION_KEY must be 64 hex characters (32 bytes)');
    }
    this.key = Buffer.from(hexKey, 'hex');
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12); // 96-bit IV for GCM
    const cipher = createCipheriv(this.algorithm, this.key, iv);

    let encrypted = cipher.update(plaintext, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const authTag = cipher.getAuthTag();

    // Format: iv:authTag:ciphertext (all hex)
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
  }

  decrypt(encryptedString: string): string {
    const [ivHex, authTagHex, ciphertext] = encryptedString.split(':');

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const decipher = createDecipheriv(this.algorithm, this.key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }
}

// Usage in service:
// Store: user.mfaSecret = this.encryption.encrypt(rawSecret);
// Read:  const rawSecret = this.encryption.decrypt(user.mfaSecret);
```

---

## 14. Backup & Restore — Per-Tenant

### Backup Strategy

```
FULL DATABASE BACKUP (standard):
├─ Managed PostgreSQL (RDS/Cloud SQL): automated daily snapshots
├─ Point-in-time recovery: up to 35 days (RDS)
├─ Cross-region backup: for disaster recovery
└─ This covers ALL tenants in one backup

PER-TENANT DATA EXPORT (for compliance / portability):
├─ Triggered by: OWNER requests data export (GDPR Article 20)
├─ Implementation: SELECT all rows WHERE organization_id = X
├─ Format: JSON or CSV (customer choice)
├─ Tables exported:
│   ├─ mcp_tools + versions + publications + policies
│   ├─ backend_services (credentials encrypted or excluded)
│   ├─ privacy_rules + policies
│   ├─ audit_events (last 90 days)
│   └─ memberships (user emails + roles)
├─ Delivered via: signed S3 URL (expires in 24 hours)
└─ Effort: background job (may take minutes for large tenants)
```

### Per-Tenant Export Service

```typescript
// src/platform/services/tenant-export.service.ts

@Injectable()
export class TenantExportService {
  async exportTenantData(organizationId: string): Promise<string> {
    return this.tenant.runForOrg(organizationId, async () => {
      const data = {
        organization: await this.prisma.organization.findUnique({
          where: { id: organizationId },
        }),
        tools: await this.prisma.mcpTool.findMany({
          include: {
            versions: true,
            publication: true,
            accessPolicies: true,
            privacyPolicy: { include: { allowedFields: true } },
          },
        }),
        services: await this.prisma.backendService.findMany({
          select: {
            id: true, name: true, key: true, status: true,
            // EXCLUDE: baseUrl, authMode (credentials)
          },
        }),
        privacyRules: await this.prisma.privacyRule.findMany(),
        auditEvents: await this.prisma.toolAuditEvent.findMany({
          where: { createdAt: { gte: ninetyDaysAgo() } },
          orderBy: { createdAt: 'desc' },
        }),
        members: await this.prisma.membership.findMany({
          include: { user: { select: { email: true, name: true } } },
        }),
        exportedAt: new Date().toISOString(),
        format: 'mcp-platform-export-v1',
      };

      // Write to S3, return signed URL
      const key = `exports/${organizationId}/${Date.now()}.json`;
      await this.s3.putObject({
        Bucket: process.env.EXPORT_BUCKET,
        Key: key,
        Body: JSON.stringify(data, null, 2),
        ContentType: 'application/json',
      });

      return this.s3.getSignedUrl('getObject', {
        Bucket: process.env.EXPORT_BUCKET,
        Key: key,
        Expires: 86400, // 24 hours
      });
    });
  }
}
```

---

## 15. Data Deletion — Tenant Offboarding (GDPR Article 17)

### Deletion Flow

```
TRIGGER: Organization OWNER requests org deletion
         OR: Platform admin suspends → 30-day grace → delete

STEP 1: Soft delete (immediate)
├─ SET organization.status = 'DELETED'
├─ All API access returns 401 "Organization not found"
├─ Data is still in the database (recoverable for 30 days)
├─ User memberships remain (can be reassigned to other orgs)
└─ Billing: cancel subscription, issue final invoice

STEP 2: Grace period (30 days)
├─ OWNER can request reactivation within 30 days
├─ Reactivation: SET organization.status = 'ACTIVE'
├─ No data loss
└─ After 30 days: hard delete is scheduled

STEP 3: Hard delete (irreversible)
├─ Run in a database transaction
├─ Delete order (respects foreign keys):
│   1. privacy_allowed_fields (FK → privacy_policies)
│   2. privacy_policies (FK → mcp_tools)
│   3. privacy_rules
│   4. tool_access_policies (FK → mcp_tools)
│   5. tool_audit_events (SET NULL tool reference, keep for 90 days*)
│   6. tool_publications (FK → mcp_tools, mcp_tool_versions)
│   7. mcp_tool_versions (FK → mcp_tools)
│   8. mcp_tools (FK → backend_services)
│   9. backend_services
│   10. authorization_logs
│   11. api_keys
│   12. sessions
│   13. invitations
│   14. memberships
│   15. organization
├─ *Audit events: retained for 90 days post-deletion (compliance)
│  then a scheduled job purges them
├─ User records: NOT deleted (user is a global identity)
│  User may still be a member of other orgs
│  If user has NO remaining memberships → mark as ORPHANED
│  GDPR: user can separately request user account deletion
└─ Confirmation: audit log entry for the deletion event
```

### Hard Delete SQL

```sql
-- Executed inside a transaction with BYPASSRLS role

BEGIN;
SET LOCAL ROLE mcp_platform_admin; -- bypass RLS for cross-table cascade

DELETE FROM privacy_allowed_fields WHERE organization_id = $1;
DELETE FROM privacy_policies WHERE organization_id = $1;
DELETE FROM privacy_rules WHERE organization_id = $1;
DELETE FROM tool_access_policies WHERE organization_id = $1;
UPDATE tool_audit_events SET tool_id = NULL WHERE organization_id = $1;
-- audit events kept for 90 days, tool reference nullified
DELETE FROM tool_publications WHERE organization_id = $1;
DELETE FROM mcp_tool_versions WHERE organization_id = $1;
DELETE FROM mcp_tools WHERE organization_id = $1;
DELETE FROM backend_services WHERE organization_id = $1;
DELETE FROM authorization_logs WHERE organization_id = $1;
DELETE FROM api_keys WHERE organization_id = $1;
DELETE FROM sessions WHERE organization_id = $1;
DELETE FROM invitations WHERE organization_id = $1;
DELETE FROM memberships WHERE organization_id = $1;
DELETE FROM organizations WHERE id = $1;

RESET ROLE;
COMMIT;
```

---

## 16. Connection Pooling & Tenant Isolation

### Connection Pool Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  PRISMA CONNECTION POOL                                              │
│                                                                     │
│  Prisma 6 uses its own connection pool (built in Rust):             │
│  ├─ Default pool size: 2 × CPU cores + 1                           │
│  ├─ Configurable: ?connection_limit=20 in DATABASE_URL              │
│  ├─ Each query ACQUIRES a connection, runs, and RETURNS it          │
│  └─ Connections are reused across tenants (shared pool)             │
│                                                                     │
│  TENANT SAFETY WITH SHARED POOL:                                    │
│  ├─ Every query sets SET LOCAL app.current_org_id BEFORE executing  │
│  ├─ SET LOCAL is transaction-scoped → auto-resets after query       │
│  ├─ Next query on same connection gets its OWN SET LOCAL            │
│  ├─ No cross-tenant leakage even with connection reuse              │
│  └─ Verified by: connection pool stress test (Section 20)           │
│                                                                     │
│  POOL SIZING:                                                       │
│  ├─ Development: 5 connections                                      │
│  ├─ Production (small): 20 connections                              │
│  ├─ Production (medium): 50 connections                              │
│  ├─ Production (large): 100 connections (with PgBouncer)            │
│  └─ Formula: concurrent_requests × 1.5 (headroom for spikes)       │
│                                                                     │
│  PGBOUNCER (production scaling):                                    │
│  ├─ PgBouncer sits between Prisma and PostgreSQL                    │
│  ├─ Pool mode: TRANSACTION (required for SET LOCAL)                 │
│  ├─ NOT session mode (SET LOCAL would leak between transactions)    │
│  ├─ Max connections to PostgreSQL: 100-200                          │
│  ├─ Max client connections to PgBouncer: 1000+                      │
│  └─ Add when: PostgreSQL connection limit becomes a bottleneck     │
└─────────────────────────────────────────────────────────────────────┘
```

### DATABASE_URL Configuration

```bash
# Development
DATABASE_URL="postgresql://mcp_app:password@localhost:5432/mcp_dev?schema=public&connection_limit=5"

# Production
DATABASE_URL="postgresql://mcp_app:password@db-host:5432/mcp_prod?schema=public&connection_limit=20&sslmode=require"

# Production with PgBouncer
DATABASE_URL="postgresql://mcp_app:password@pgbouncer-host:6432/mcp_prod?schema=public&connection_limit=50&sslmode=require&pgbouncer=true"
# pgbouncer=true tells Prisma to not use prepared statements
# (PgBouncer in transaction mode doesn't support them)
```

---

## 17. Query Performance Under Multi-Tenancy

### Performance Impact of RLS

```
BENCHMARK: 1M rows, 100 organizations (~10K rows per org)

Query: SELECT * FROM mcp_tools WHERE status = 'ACTIVE' ORDER BY created_at DESC LIMIT 20

WITHOUT RLS (no tenant filter):
├─ Index scan on (status, created_at)
├─ Returns 20 rows from ANY org
├─ Time: ~1ms

WITH RLS (tenant filter):
├─ Index scan on (organization_id, status) + filter created_at
├─ Returns 20 rows from ONE org
├─ Time: ~1.2ms
├─ Overhead: ~20% (0.2ms absolute)
└─ Acceptable — overhead is constant, not proportional to data size

WITH Prisma Extension + RLS (double filter):
├─ Prisma adds WHERE organization_id = X
├─ RLS adds WHERE organization_id = X (same filter, deduplicated by planner)
├─ PostgreSQL query planner recognizes duplicate predicate
├─ Time: ~1.2ms (same as RLS alone — planner optimizes)
└─ No additional overhead from double filtering
```

### EXPLAIN ANALYZE — How to Verify

```sql
-- Set tenant context
SET app.current_org_id = 'org-a-uuid';

-- Check query plan
EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT * FROM mcp_tools
WHERE status = 'ACTIVE'
ORDER BY created_at DESC
LIMIT 20;

-- Expected output should show:
-- Index Scan using idx_mcp_tools_org_active on mcp_tools
--   Index Cond: (organization_id = 'org-a-uuid'::uuid)
--   Filter: (status = 'ACTIVE')
-- Planning Time: 0.1ms
-- Execution Time: 0.8ms
```

---

## 18. Noisy Neighbor Prevention

### The Problem

```
SCENARIO: Org A has 1 million tools (enterprise customer).
          Org B has 10 tools (free tier).
          
Without protection:
├─ Org A's complex query (e.g., aggregation over 1M tools) holds
│  a database connection for 30 seconds
├─ Connection pool exhausted → Org B's simple queries queue up
├─ Org B experiences timeouts → perceived outage
└─ One tenant's workload degrades service for all tenants
```

### Mitigation Strategies

```
STRATEGY 1: Statement Timeout (per-connection)
├─ SET statement_timeout = '30s';  -- queries killed after 30 seconds
├─ Prevents any single query from monopolizing a connection
├─ Enterprise tier: 60s timeout
├─ Free tier: 15s timeout
└─ Applied: in Prisma extension before each query batch

STRATEGY 2: Query Complexity Limits (application-level)
├─ Pagination: enforce max 100 items per page
├─ No unbounded SELECT * — always LIMIT
├─ No client-controlled JOINs — predefined query patterns only
└─ Applied: in service layer

STRATEGY 3: Per-Tenant Rate Limiting (from Module 12)
├─ @nestjs/throttler with Redis backend
├─ Limits: per IP, per user, per org
├─ MCP tool execution: per-org limit based on plan tier
│   FREE: 100 calls/min
│   STARTER: 1000 calls/min
│   PRO: 10K calls/min
│   ENTERPRISE: custom
└─ Applied: at NestJS guard level (before DB is hit)

STRATEGY 4: Connection Pool Fairness (future, if needed)
├─ Reserve N connections per tenant
├─ Implementation: separate pools per plan tier
│   Free/Starter: shared pool of 10 connections
│   Pro: shared pool of 30 connections
│   Enterprise: dedicated pool of 20 connections
├─ Prisma doesn't natively support this
├─ Implementation: multiple PrismaService instances + routing
└─ Decision point: when a single tenant consumes >30% of pool

STRATEGY 5: Read Replicas for Heavy Queries
├─ Route analytics/export queries to read replica
├─ Keeps the primary free for writes + fast reads
├─ Prisma: separate PrismaClient for read replica
├─ Implementation: ReadReplicaPrismaService
└─ Decision point: when read load exceeds 70% of primary capacity
```

### Statement Timeout in Extension

```typescript
// Add to rls.extension.ts

// Set statement timeout based on plan tier
const timeoutMs = context.orgPlan === 'ENTERPRISE' ? 60000
                : context.orgPlan === 'PRO' ? 30000
                : 15000;

await client.$executeRawUnsafe(`SET LOCAL statement_timeout = '${timeoutMs}'`);
```

---

## 19. Database Observability — Tenant-Aware

### pg_stat_statements — Top Queries by Tenant

```sql
-- Enable the extension (once, by superuser)
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Top 10 slowest queries (can't filter by tenant directly,
-- but tenant_id is visible in the query text)
SELECT
  queryid,
  substring(query, 1, 100) as query_snippet,
  calls,
  mean_exec_time,
  total_exec_time,
  rows
FROM pg_stat_statements
ORDER BY mean_exec_time DESC
LIMIT 10;
```

### Custom Monitoring Views

```sql
-- Rows per tenant (run periodically for capacity planning)
CREATE OR REPLACE VIEW tenant_table_stats AS
SELECT
  organization_id,
  'mcp_tools' as table_name,
  COUNT(*) as row_count
FROM mcp_tools
GROUP BY organization_id
UNION ALL
SELECT
  organization_id,
  'tool_audit_events',
  COUNT(*)
FROM tool_audit_events
GROUP BY organization_id;

-- Largest tenants (run by platform admin)
SELECT
  o.slug,
  o.plan,
  SUM(s.row_count) as total_rows
FROM tenant_table_stats s
JOIN organizations o ON o.id = s.organization_id
GROUP BY o.slug, o.plan
ORDER BY total_rows DESC
LIMIT 20;
```

### Prometheus Metrics (Application Level)

```typescript
// Metrics exported per tenant for Grafana dashboards

const dbQueryDuration = new prom.Histogram({
  name: 'db_query_duration_seconds',
  help: 'Database query duration',
  labelNames: ['org_slug', 'operation', 'model'],
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
});

// In Prisma extension:
const start = performance.now();
const result = await query(args);
const duration = (performance.now() - start) / 1000;

dbQueryDuration.observe(
  { org_slug: context?.orgSlug ?? 'none', operation, model: model ?? 'raw' },
  duration,
);
```

---

## 20. Testing Strategy

### Database Isolation Tests

```typescript
describe('Row-Level Security', () => {
  // Setup: two orgs, each with tools
  let orgA: Organization;
  let orgB: Organization;

  beforeAll(async () => {
    // Create orgs and tools directly in DB (bypass application)
    orgA = await createOrg('alpha');
    orgB = await createOrg('beta');
    await createTool(orgA.id, 'alpha-tool-1');
    await createTool(orgA.id, 'alpha-tool-2');
    await createTool(orgB.id, 'beta-tool-1');
  });

  it('RLS: org A connection sees only org A tools', async () => {
    await prisma.$executeRaw`SET LOCAL app.current_org_id = ${orgA.id}`;
    const tools = await prisma.$queryRaw`SELECT * FROM mcp_tools`;
    expect(tools).toHaveLength(2);
    tools.forEach((t: any) => expect(t.organization_id).toBe(orgA.id));
  });

  it('RLS: org B connection sees only org B tools', async () => {
    await prisma.$executeRaw`SET LOCAL app.current_org_id = ${orgB.id}`;
    const tools = await prisma.$queryRaw`SELECT * FROM mcp_tools`;
    expect(tools).toHaveLength(1);
    expect(tools[0].organization_id).toBe(orgB.id);
  });

  it('RLS: no context set → sees NO tools', async () => {
    await prisma.$executeRaw`SET LOCAL app.current_org_id = ''`;
    const tools = await prisma.$queryRaw`SELECT * FROM mcp_tools`;
    expect(tools).toHaveLength(0);
  });

  it('RLS: INSERT with wrong org_id is rejected', async () => {
    await prisma.$executeRaw`SET LOCAL app.current_org_id = ${orgA.id}`;
    // Try to insert a tool for orgB while context is orgA
    await expect(
      prisma.$executeRaw`INSERT INTO mcp_tools (id, organization_id, name, description, status, backend_service_id, created_by, created_at, updated_at)
        VALUES (gen_random_uuid(), ${orgB.id}, 'hack', 'x', 'ACTIVE', ${serviceId}, 'attacker', now(), now())`
    ).rejects.toThrow(); // RLS WITH CHECK blocks this
  });

  it('RLS: UPDATE cannot change organization_id', async () => {
    await prisma.$executeRaw`SET LOCAL app.current_org_id = ${orgA.id}`;
    // Try to move a tool from orgA to orgB
    const result = await prisma.$executeRaw`
      UPDATE mcp_tools SET organization_id = ${orgB.id}
      WHERE organization_id = ${orgA.id}
    `;
    // WITH CHECK prevents the update (new row violates policy)
    expect(result).toBe(0); // 0 rows affected
  });
});

describe('Connection pool isolation', () => {
  it('concurrent requests get correct tenant data', async () => {
    // Fire 100 requests: 50 for orgA, 50 for orgB, interleaved
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) => {
        const orgToken = i % 2 === 0 ? tokenA : tokenB;
        return request(app)
          .get('/admin/tools')
          .set('Authorization', `Bearer ${orgToken}`)
          .expect(200);
      }),
    );

    // Verify: orgA responses have only orgA tools, orgB only orgB
    results.forEach((res, i) => {
      const expectedOrg = i % 2 === 0 ? orgA.id : orgB.id;
      res.body.forEach((tool: any) => {
        expect(tool.organizationId).toBe(expectedOrg);
      });
    });
  });
});
```

---

## 21. Security Threat Model

### STRIDE for Data Isolation

| # | Threat | Attack Vector | Impact | Mitigation |
|---|--------|--------------|--------|------------|
| D1 | **Missing WHERE clause** | Developer forgets organizationId filter | Cross-tenant read | Prisma extension auto-injects + RLS |
| D2 | **SQL injection bypasses Prisma** | Raw SQL without parameterization | Full DB access | Prisma parameterized queries; RLS still applies to raw SQL |
| D3 | **RLS bypass via superuser** | Attacker gains superuser access | All data exposed | Application connects as restricted role; superuser requires separate credentials |
| D4 | **Connection pool confusion** | Stale tenant context on reused connection | Cross-tenant read | SET LOCAL resets per transaction; next query sets its own |
| D5 | **Migration backfill bug** | Rows get wrong organizationId during migration | Data appears in wrong org | Backfill runs in single batch per table; verified before NOT NULL |
| D6 | **Org_id column modification** | UPDATE ... SET organization_id = <other_org> | Data stolen | RLS WITH CHECK prevents; Prisma extension never updates org_id |
| D7 | **Backup restore to wrong env** | Restore prod backup to dev without RLS | Data exposed in dev | RLS policies are in the backup; dev uses same RLS setup |
| D8 | **Index-only scan leaks** | Index contains data from all orgs | Cross-tenant inference | All indexes include org_id; RLS applies to index scans too |

---

## 22. Capacity Planning

### Storage Projections

```
Per tenant (average):
├─ 50 tools × 3 versions each = 150 version rows
├─ 10 backend services
├─ 20 privacy rules
├─ 1000 audit events/month
├─ Estimated storage: ~5 MB/tenant

At 1,000 tenants:
├─ Data: ~5 GB
├─ Indexes: ~500 MB
├─ Audit events (12 months): ~12 GB
├─ Total: ~18 GB
├─ PostgreSQL instance: db.t3.medium (2 vCPU, 4 GB RAM, 100 GB storage)
└─ Cost: ~$70/month on AWS RDS

At 10,000 tenants:
├─ Data: ~50 GB
├─ Indexes: ~5 GB
├─ Audit events (12 months): ~120 GB
├─ Total: ~175 GB
├─ PostgreSQL instance: db.r6g.large (2 vCPU, 16 GB RAM, 500 GB storage)
├─ Consider: read replica for analytics, table partitioning for audit
└─ Cost: ~$350/month on AWS RDS

At 100,000 tenants:
├─ Data: ~500 GB
├─ Audit events: ~1.2 TB
├─ Consider: Citus (distributed PostgreSQL) or partitioning
├─ Audit table: partition by month (DROP PARTITION for retention)
└─ Cost: ~$2,000/month
```

### Audit Table Partitioning (for scale)

```sql
-- Partition audit table by month for efficient retention/deletion
-- Apply when audit table exceeds 100M rows

-- Convert existing table to partitioned
CREATE TABLE tool_audit_events_new (
  LIKE tool_audit_events INCLUDING ALL
) PARTITION BY RANGE (created_at);

-- Create monthly partitions
CREATE TABLE tool_audit_events_2026_10
  PARTITION OF tool_audit_events_new
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');

CREATE TABLE tool_audit_events_2026_11
  PARTITION OF tool_audit_events_new
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');

-- Retention: drop partitions older than 12 months
DROP TABLE tool_audit_events_2025_10; -- instant, no vacuum needed
```

---

## 23. Migration Execution — Zero-Downtime Playbook

### Pre-Migration Checklist

```
☐ Backup verified (point-in-time recovery tested)
☐ Replication lag < 100ms (if applicable)
☐ Maintenance window communicated (even though zero-downtime)
☐ Rollback plan documented (DROP COLUMN is instant for nullable)
☐ Monitoring dashboard open (connections, query latency, errors)
☐ Feature flag: ENABLE_TENANT_ISOLATION = false (will flip to true)
```

### Migration Script (Prisma + Raw SQL)

```typescript
// prisma/migrations/YYYYMMDD_add_tenant_isolation/migration.sql

-- Step 1: Create system org for backfill
INSERT INTO organizations (id, name, slug, plan, status, created_at, updated_at)
VALUES (
  '00000000-0000-0000-0000-000000000001',
  'System (Migration)',
  'system',
  'ENTERPRISE',
  'ACTIVE',
  NOW(),
  NOW()
) ON CONFLICT (slug) DO NOTHING;

-- Step 2: Add organization_id columns (nullable first)
ALTER TABLE backend_services ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE mcp_tools ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE mcp_tool_versions ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE tool_publications ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE tool_access_policies ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE tool_audit_events ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE privacy_policies ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE privacy_allowed_fields ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE privacy_rules ADD COLUMN IF NOT EXISTS organization_id UUID;

-- Step 3: Backfill with system org
UPDATE backend_services SET organization_id = '00000000-0000-0000-0000-000000000001' WHERE organization_id IS NULL;
UPDATE mcp_tools SET organization_id = '00000000-0000-0000-0000-000000000001' WHERE organization_id IS NULL;
UPDATE mcp_tool_versions SET organization_id = (
  SELECT organization_id FROM mcp_tools WHERE mcp_tools.id = mcp_tool_versions.tool_id
) WHERE organization_id IS NULL;
UPDATE tool_publications SET organization_id = (
  SELECT organization_id FROM mcp_tools WHERE mcp_tools.id = tool_publications.tool_id
) WHERE organization_id IS NULL;
UPDATE tool_access_policies SET organization_id = (
  SELECT organization_id FROM mcp_tools WHERE mcp_tools.id = tool_access_policies.tool_id
) WHERE organization_id IS NULL;
UPDATE tool_audit_events SET organization_id = '00000000-0000-0000-0000-000000000001' WHERE organization_id IS NULL;
UPDATE privacy_policies SET organization_id = (
  SELECT organization_id FROM mcp_tools WHERE mcp_tools.id = privacy_policies.tool_id
) WHERE organization_id IS NULL;
UPDATE privacy_allowed_fields SET organization_id = (
  SELECT organization_id FROM privacy_policies WHERE privacy_policies.id = privacy_allowed_fields.policy_id
) WHERE organization_id IS NULL;
UPDATE privacy_rules SET organization_id = '00000000-0000-0000-0000-000000000001' WHERE organization_id IS NULL;

-- Step 4: Set NOT NULL
ALTER TABLE backend_services ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE mcp_tools ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE mcp_tool_versions ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE tool_publications ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE tool_access_policies ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE tool_audit_events ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE privacy_policies ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE privacy_allowed_fields ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE privacy_rules ALTER COLUMN organization_id SET NOT NULL;

-- Step 5: Add foreign keys (NOT VALID first, then VALIDATE)
ALTER TABLE backend_services ADD CONSTRAINT fk_backend_services_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE mcp_tools ADD CONSTRAINT fk_mcp_tools_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE NOT VALID;
-- (similar for all tables)

ALTER TABLE backend_services VALIDATE CONSTRAINT fk_backend_services_org;
ALTER TABLE mcp_tools VALIDATE CONSTRAINT fk_mcp_tools_org;
-- (validate all)

-- Step 6: Create indexes (CONCURRENTLY)
CREATE INDEX CONCURRENTLY idx_backend_services_org ON backend_services (organization_id);
CREATE INDEX CONCURRENTLY idx_mcp_tools_org ON mcp_tools (organization_id);
CREATE INDEX CONCURRENTLY idx_mcp_tools_org_created ON mcp_tools (organization_id, created_at DESC);
CREATE INDEX CONCURRENTLY idx_mcp_tool_versions_org ON mcp_tool_versions (organization_id);
CREATE INDEX CONCURRENTLY idx_tool_publications_org ON tool_publications (organization_id);
CREATE INDEX CONCURRENTLY idx_tool_access_policies_org ON tool_access_policies (organization_id);
CREATE INDEX CONCURRENTLY idx_audit_events_org_created ON tool_audit_events (organization_id, created_at DESC);
CREATE INDEX CONCURRENTLY idx_privacy_policies_org ON privacy_policies (organization_id);
CREATE INDEX CONCURRENTLY idx_privacy_allowed_fields_org ON privacy_allowed_fields (organization_id);
CREATE INDEX CONCURRENTLY idx_privacy_rules_org ON privacy_rules (organization_id);

-- Step 7: Update unique constraints
DROP INDEX IF EXISTS backend_services_key_key;
CREATE UNIQUE INDEX backend_services_org_key_key ON backend_services (organization_id, key);

DROP INDEX IF EXISTS mcp_tools_name_key;
CREATE UNIQUE INDEX mcp_tools_org_name_key ON mcp_tools (organization_id, name);

-- Step 8: Enable RLS (run the full RLS script from Section 8)
-- ... (all ALTER TABLE ENABLE ROW LEVEL SECURITY + CREATE POLICY statements)
```

---

## 24. Execution Order

### Phase D1 — Schema Migration (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| D1.1 | Create system org seed migration | 0.5h | — |
| D1.2 | Add `organizationId` column to all tenant tables (nullable) | 2h | — |
| D1.3 | Backfill existing rows with system org UUID | 1h | D1.1, D1.2 |
| D1.4 | Set NOT NULL constraint on all org columns | 0.5h | D1.3 |
| D1.5 | Add foreign keys (NOT VALID + VALIDATE) | 1h | D1.4 |
| D1.6 | Update unique constraints (per-org uniqueness) | 1h | D1.4 |
| D1.7 | Create all indexes (CONCURRENTLY) | 1h | D1.4 |
| D1.8 | Update Prisma schema with new columns + relations | 2h | D1.4 |
| D1.9 | Run `prisma generate` — update TypeScript types | 0.5h | D1.8 |
| D1.10 | Update all service CREATE calls to include org_id | 3h | D1.9 |
| D1.11 | Test: all existing functionality works with new schema | 2h | D1.10 |

### Phase D2 — Row-Level Security (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| D2.1 | Create `mcp_platform_admin` BYPASSRLS role | 0.5h | — |
| D2.2 | Enable RLS on all tenant-scoped tables | 1h | D1.4 |
| D2.3 | Create tenant isolation policies (all tables) | 2h | D2.2 |
| D2.4 | Create `rls.extension.ts` (SET LOCAL per query) | 3h | D2.3 |
| D2.5 | Register RLS extension in PrismaService | 1h | D2.4 |
| D2.6 | Test: RLS blocks cross-tenant reads (raw SQL) | 2h | D2.3 |
| D2.7 | Test: RLS blocks cross-tenant inserts (WITH CHECK) | 1h | D2.3 |
| D2.8 | Test: no context → empty results (not error) | 1h | D2.3 |

### Phase D3 — Encryption & Security (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| D3.1 | Create `EncryptionService` (AES-256-GCM) | 2h | — |
| D3.2 | Encrypt backend service credentials in DB | 2h | D3.1 |
| D3.3 | Configure `sslmode=require` for production | 0.5h | — |
| D3.4 | Verify encryption at rest (RDS/Cloud SQL settings) | 0.5h | — |
| D3.5 | Statement timeout per plan tier in extension | 1h | D2.4 |

### Phase D4 — Data Lifecycle (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| D4.1 | Tenant data export service | 4h | D1.10 |
| D4.2 | Soft delete flow (org status → DELETED) | 2h | — |
| D4.3 | Hard delete flow (cascading transaction) | 3h | D4.2 |
| D4.4 | Scheduled job: purge hard-deleted orgs after 30 days | 2h | D4.3 |
| D4.5 | Scheduled job: purge audit logs older than 90 days | 1h | — |

### Phase D5 — Integration & Hardening (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| D5.1 | Integration tests: cross-tenant isolation (10 cases) | 4h | D2.5 |
| D5.2 | Connection pool stress test (100 concurrent tenants) | 2h | D2.5 |
| D5.3 | EXPLAIN ANALYZE for all major queries (verify index use) | 2h | D1.7 |
| D5.4 | Database monitoring: pg_stat_statements + metrics | 2h | — |
| D5.5 | Grafana dashboard: per-tenant query latency | 2h | D5.4 |
| D5.6 | Platform admin cross-tenant query with BYPASSRLS | 2h | D2.1 |
| D5.7 | End-to-end: full request → tenant-scoped response | 2h | All |

### Total Estimated Effort: ~58 hours (~7.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@prisma/client` | `^6.x` | Prisma `$extends` for RLS + tenant extension | ✅ |
| `node:crypto` | (built-in) | AES-256-GCM encryption, SHA-256 | ✅ |
| `pg_stat_statements` | (PostgreSQL extension) | Query performance monitoring | Enable in PostgreSQL |
| `pgcrypto` | (PostgreSQL extension) | Column-level encryption (Enterprise, future) | Enable when needed |

No new npm dependencies. This module operates entirely at the database and Prisma level.

---

> **Dependencies**: MT Module 1 (Tenant Context Resolution) provides the `organizationId` to the Prisma extensions via AsyncLocalStorage. The RLS extension (`rls.extension.ts`) and the tenant extension (`tenant.extension.ts`) work as independent layers — either one alone prevents cross-tenant access, both together provide defense-in-depth.

> **Next Module**: Module 3 — Row-Level Security (RLS) & Automated Query Scoping. Note: This plan already covers RLS comprehensively in Sections 8-10. Module 3 may focus on advanced RLS patterns (conditional policies, row-level encryption, RLS + partitioning) or can be merged into this document.
