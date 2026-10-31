# Database Operations — The Persistent Foundation

## Execution amendment — 2026-10-26

- **Plan ID / stage:** DB / A; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** PG. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own connection roles, migrations, backups and restore; domain plans own their tables.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Bootstrap needs neither Redis nor complete observability. Add exporters, replicas and poolers later; runtime role must not be superuser/table owner/BYPASSRLS.
- **Acceptance gate:** Migrate an empty and populated fixture; restore into an isolated database and verify counts; record measured RPO/RTO before production.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

## Role-separation amendment — B00.12

The role examples in section 17 and historical role snippets elsewhere are design history, not the executable role contract. Apply the stricter [plan execution contract](plan-execution-contract.md#transaction-and-rls-invariant): `mcp_app` is a non-owner, non-superuser, NOBYPASSRLS, NOINHERIT login; `mcp_migrator` is a separate NOINHERIT, NOBYPASSRLS login and owns migrated objects; reporting gets no base-table access until reviewed tenant-safe views exist; break-glass elevation is a NOLOGIN BYPASSRLS group with a separate login that has no membership by default. Never grant BYPASSRLS to the migrator or runtime, and never grant an elevation role to the runtime. Revoke runtime access to `public._prisma_migrations` after each migration. The executable contract is in `docker/staging-postgres.Dockerfile`, `docker/staging-role-passwords.sql`, `docker/staging-role-reconcile.sql`, `docker/verify-staging-roles.sql`, `docker/provision-db-roles.sh`, and `backend/prisma/post-migrate-grants.sql`. The provisioner fails closed unless pgAudit ROLE logging is enabled. Password-bearing role reconciliation disables audit/statement logging only for that session; grants and role memberships run in a separate audited session. Staging credentials are injected from owner-only ignored files; production credentials must be injected from the deployment secret store.

## PgBouncer activation decision — B00.13 (2026-10-31)

B00.13 stays **Deferred** under its own activation rule: deploy PgBouncer only when the selected multi-process production topology or measured database connection pressure requires it. Current evidence does not meet that gate:

- The root Compose stack runs one `node dist/main.js` process with its local PostgreSQL; the isolated staging stack runs one backend process and one PostgreSQL service. Each backend connects directly to PostgreSQL, and neither Compose project has a PgBouncer service.
- A live connection snapshot during this review showed three idle `mcp_app` sessions plus one idle exporter session against the root database's `max_connections=200`; excluding the review connection, staging showed one idle `mcp_app` session against `max_connections=100`. These are point-in-time observations, not peak-load evidence.
- `docker stats` showed less than 0.5% CPU for each API process in that snapshot. No production replica count, approved connection budget, connection-wait/error time series, or representative peak workload is configured or recorded.
- Prisma already uses a direct migration URL (`DATABASE_MIGRATION_URL`) for `migrate deploy` and the post-migration privilege step. The tenant helper sets `app.tenant_id` with `set_config(..., true)` on the same interactive transaction client; this is transaction-local, but a PgBouncer compatibility run has not been performed.

Do not add a pooler based only on the architectural sketch below. Reopen B00.13 when production proposes more than one API instance or peak-load/connection-wait evidence indicates a connection budget risk. Calculate the worst-case Prisma client connections across all replicas plus reserved monitoring, migration and operator connections against the PostgreSQL `max_connections` budget. If the calculation or observed pool wait/saturation requires pooling, implement transaction mode and prove Prisma's prepared-statement configuration, transaction-local tenant context under connection reuse, pool limits/timeouts, and that migrations bypass the pool and connect directly. Rehearse against the actual selected PgBouncer version before changing production URLs. The historical section 7 examples are target sketches; this measured decision and activation gate take precedence.

## Deferred operations decisions — B00.14–B00.16 (2026-10-31)

- **B00.14 read replica — Deferred.** The backend has an opt-in `ReadReplicaPrismaService` which falls back to primary when `DATABASE_REPLICA_URL` is unset. No replica, replica-bound analytics/export consumer, provider selection, consistency contract or measured read pressure is established. Do not provision or route reads until an owning backend consumer and database provider are selected. Acceptance then requires a distinct replica connection, `pg_is_in_recovery()` evidence, a documented maximum lag, primary fallback on replica failure, and read-after-write consistency tests for the actual consumer.
- **B00.15 backup/recovery — local acceptance passed; production acceptance open.** On 2026-10-31, the running local Compose DB produced a custom-format backup through `mcp-backup`; `mcp-verify-backup-restore` restored it to an isolated temporary database and verified 18 public tables before cleanup. This does not establish production recoverability. Production completion still requires selecting the hosting/backup target, encryption and key custody, offsite retention and deletion controls, automated schedule/alerting, a populated restore drill with representative row/count/checksum validation, and approved measured RPO/RTO. Do not claim the legacy aspirational RPO/RTO targets until a production drill proves them.
- **B00.16 workload-specific operations — Deferred to owning domain delivery.** B00.7 already supplies current-schema environment-specific seeds, schema docs, and PostgreSQL's global autovacuum defaults. Per-table vacuum tuning must be based on observed table churn/bloat; partitioning, retention cleanup, tenant export, and domain seed ordering must follow the owning AUDIT/JOBS/LIFE/COMP/SUB schemas and their approved retention/legal decisions. The chunk therefore follows the last listed dependency in Stage 8; it is not a Stage 0 prerequisite.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partial — see the executable chunk register in [implementation-status.html](implementation-status.html#stage-0-baseline-decisions-and-bootable-platform) for verified completion and dependency-bound work.
> **Last reviewed**: 2026-10-31
> **Scope**: The foundational PostgreSQL + Prisma infrastructure layer that EVERY module stores data through. Covers: `DatabaseModule` + `PrismaService` (connection lifecycle, logging, metrics, extension chaining, multi-client for RLS), Prisma migration workflow (ordering 62 models, CI validation, rollback strategy), PgBouncer (transaction-mode pooling for production), read replica routing (`ReadReplicaPrismaService` for analytics/export queries), `postgres_exporter` monitoring (connection pool, active queries, table bloat, vacuum stats, replication lag), database health checks (beyond PING — pool utilization, slow queries, replication), seed data orchestration (unified runner, environment-specific, dependency-ordered), query optimization infrastructure (slow query detection, `pg_stat_statements` dashboard, EXPLAIN regression in CI, N+1 detection via Prisma middleware), RLS completion (policies for ALL 34 tenant-scoped tables, not just the 14 from Data Isolation), soft delete pattern (Prisma client extension with `deletedAt` filter), vacuum/analyze tuning (autovacuum per-table config for hot tables), deadlock detection + prevention, database user/role management (migration user vs. app user vs. readonly user vs. platform admin), backup operations (automated testing, restore drills, cross-region, per-tenant export), and schema documentation (automated ERD generation). This module provides the implementation that 28 other modules depend on but none define.  
> **NOT to be confused with**: Individual module schemas (what models exist and why). Those modules define WHAT data to store. This module defines HOW — the infrastructure, connection management, performance, operations, and resilience layer beneath all of them.  
> **Depends on**: PG; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: ALL 28 modules — every module that has a Prisma model  
> **Tech stack**: PostgreSQL 17 · Prisma 6 · PgBouncer 1.23 · postgres_exporter · pg_stat_statements · pgAudit

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Database as Infrastructure](#2-architecture-overview--database-as-infrastructure)
3. [Design Decisions — Prisma 6 + PostgreSQL 16](#3-design-decisions--prisma-6--postgresql-16)
4. [DatabaseModule & PrismaService](#4-databasemodule--prismaservice)
5. [Prisma Client Extensions — RLS, Soft Delete, Metrics](#5-prisma-client-extensions--rls-soft-delete-metrics)
6. [Connection Topology — App, Migration, Readonly, PgBouncer](#6-connection-topology--app-migration-readonly-pgbouncer)
7. [PgBouncer — Transaction-Mode Pooling](#7-pgbouncer--transaction-mode-pooling)
8. [Read Replica Routing](#8-read-replica-routing)
9. [RLS Completion — All 34 Tenant-Scoped Tables](#9-rls-completion--all-34-tenant-scoped-tables)
10. [Migration Workflow — Ordering 62 Models](#10-migration-workflow--ordering-62-models)
11. [Seed Data Orchestration](#11-seed-data-orchestration)
12. [Soft Delete Pattern — Prisma Extension](#12-soft-delete-pattern--prisma-extension)
13. [Query Optimization Infrastructure](#13-query-optimization-infrastructure)
14. [N+1 Detection & Prevention](#14-n1-detection--prevention)
15. [Deadlock Detection & Prevention](#15-deadlock-detection--prevention)
16. [Vacuum & Analyze Tuning](#16-vacuum--analyze-tuning)
17. [Database User & Role Management](#17-database-user--role-management)
18. [Backup, Restore & Disaster Recovery](#18-backup-restore--disaster-recovery)
19. [Health Checks — Beyond PING](#19-health-checks--beyond-ping)
20. [Monitoring & Alerting — postgres_exporter](#20-monitoring--alerting--postgres_exporter)
21. [PostgreSQL Extensions](#21-postgresql-extensions)
22. [Schema Documentation & ERD Generation](#22-schema-documentation--erd-generation)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [Complete Model Registry (62 Models)](#25-complete-model-registry-62-models)
26. [Complete Index Registry (139 Indexes)](#26-complete-index-registry-139-indexes)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 28 MODULES DEPEND ON PRISMA, BUT NOBODY OWNS IT:

SESSION/TOKEN PLAN says:     "Inject PrismaService"             — assumes it exists
TENANT CONTEXT PLAN says:    "PrismaService with RLS extension" — extension undefined
DATA ISOLATION PLAN says:    "Prisma middleware sets app.current_org_id" — middleware undefined
CONFIG/QUOTAS PLAN says:     "Prisma query event logging"       — logging config undefined
AUDIT LOG PLAN says:         "Raw SQL for partitioning"         — migration strategy undefined
COMPLIANCE PLAN says:        "Soft delete with 30-day retention"— no soft delete pattern
BILLING PLANS say:           "Prisma interactive transactions"  — transaction config undefined
OBSERVABILITY PLAN says:     "prisma_query_duration_seconds"    — metric registration undefined

RESULT:
├─ 28 modules that IMPORT PrismaService, but no module PROVIDES it
├─ 62 Prisma models with NO migration ordering strategy
├─ 22 enums with NO validation that values match across modules
├─ 139 indexes with NO performance verification
├─ 14 tables with RLS policies, but 20+ MORE tables need them
├─ No PgBouncer config (referenced but not implemented)
├─ No read replica routing (mentioned but not designed)
├─ No postgres_exporter (Observability plan covers Redis but not PostgreSQL)
├─ No migration CI pipeline (no schema drift detection)
├─ No seed data orchestration (10+ seed scripts with NO ordering)
├─ No soft delete pattern (each module reinvents it)
├─ No vacuum tuning (hot tables with default autovacuum)
├─ No deadlock strategy (RLS + transactions + multi-pod = deadlocks)
├─ No DB user management (one connection string for everything)
├─ No backup testing (daily snapshots but never verified)
└─ No schema documentation (62 models, no ERD, no data dictionary)

THIS MODULE IS THE FOUNDATION:

                          ┌─────────────────┐
                          │   ALL MODULES    │
                          │  (28 consumers)  │
                          └────────┬────────┘
                                   │
              ┌────────────────────┼────────────────────┐
              │                    │                    │
        ┌─────▼─────┐      ┌─────▼─────┐       ┌─────▼─────┐
        │PrismaService│     │ReadReplica │      │ Migration  │
        │(RLS, soft  │      │PrismaService│     │ Pipeline   │
        │del, metrics)│     │(analytics) │      │ (CI/CD)    │
        └─────┬──────┘      └─────┬──────┘      └─────┬─────┘
              │                    │                    │
        ┌─────▼────────────────────▼────────────────────▼─────┐
        │                    PgBouncer                         │
        │          (transaction-mode connection pool)          │
        └─────────────────────┬───────────────────────────────┘
                              │
        ┌─────────────────────▼───────────────────────────────┐
        │               PostgreSQL 16                          │
        │  62 models · 139 indexes · 34 RLS tables · partitions│
        │  Primary ──────────► Read Replica                    │
        └─────────────────────────────────────────────────────┘
```

---

## 2. Architecture Overview — Database as Infrastructure

```
┌──────────────────────────────────────────────────────────────────────┐
│  DATABASE INFRASTRUCTURE — 6 LAYERS                                 │
│                                                                      │
│  LAYER 1: POSTGRESQL 16 SERVER                                      │
│  ├─ Primary + Read Replica (streaming replication)                  │
│  ├─ Extensions: pg_stat_statements, pgAudit, pgcrypto              │
│  ├─ Persistence: WAL archiving + daily base backups                │
│  ├─ Memory: shared_buffers=256MB, work_mem=16MB                    │
│  ├─ RLS: 34 tables with tenant isolation policies                  │
│  └─ Partitioning: audit_logs by month (range)                      │
│                                                                      │
│  LAYER 2: CONNECTION POOLING (PgBouncer)                           │
│  ├─ Transaction mode (SET LOCAL works, prepared statements don't)  │
│  ├─ Max client connections: 1000                                    │
│  ├─ Max server connections: 100 (to PostgreSQL)                    │
│  ├─ Auth: HBA pass-through                                         │
│  └─ Stats: PgBouncer SHOW STATS for monitoring                    │
│                                                                      │
│  LAYER 3: PRISMA CLIENT (PrismaService)                            │
│  ├─ Client extensions: RLS, soft delete, metrics, logging          │
│  ├─ Interactive transactions for multi-model writes                 │
│  ├─ $on('query'): slow query logging (>100ms)                     │
│  ├─ Connection limit: 20 (prod), 5 (dev)                          │
│  └─ Statement timeout per plan tier (15s/30s/60s)                  │
│                                                                      │
│  LAYER 4: DATABASE MODULE (NestJS)                                  │
│  ├─ PrismaService: primary client (RLS-enabled)                    │
│  ├─ ReadReplicaPrismaService: analytics/export client              │
│  ├─ DatabaseHealthIndicator: pool + queries + replication          │
│  └─ Graceful shutdown: drain pool, close connections               │
│                                                                      │
│  LAYER 5: MIGRATION & SEEDING                                      │
│  ├─ prisma migrate deploy (CI/CD)                                  │
│  ├─ RLS policy migrations (raw SQL)                                │
│  ├─ Partition creation (raw SQL)                                    │
│  ├─ Seed orchestrator (ordered, env-specific)                      │
│  └─ Schema drift detection (CI)                                    │
│                                                                      │
│  LAYER 6: OPERATIONS                                                │
│  ├─ postgres_exporter → Prometheus → Grafana                      │
│  ├─ pg_stat_statements dashboard (top queries, slow queries)       │
│  ├─ Vacuum/analyze tuning (per-table autovacuum config)            │
│  ├─ Backup verification (monthly restore drill)                    │
│  ├─ Deadlock detection (pg_stat_activity monitoring)               │
│  └─ Schema ERD generation (prisma-erd-generator)                   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Prisma 6 + PostgreSQL 16

```
DECISION 1: PRISMA 6 (not TypeORM, not Drizzle, not raw SQL)

WHY PRISMA:
├─ Type-safe queries: generated TypeScript client from schema
├─ Schema-as-code: schema.prisma is the single source of truth
├─ Migrations: prisma migrate handles DDL changes
├─ Introspection: prisma db pull for existing databases
├─ Client extensions: middleware-like pipeline for RLS, soft delete, metrics
├─ Nested writes: create parent + children in one call
├─ Interactive transactions: multi-model atomic operations
├─ NestJS ecosystem: @prisma/client is the standard ORM for NestJS
└─ Mature: 35K+ GitHub stars, backed by Prisma team

WHY NOT TypeORM:
├─ Decorator-heavy: entity classes are verbose
├─ QueryBuilder: less type-safe than Prisma's generated client
├─ Migration issues: auto-generated migrations often need manual editing
└─ NestJS trend: ecosystem moving toward Prisma

WHY NOT Drizzle:
├─ Newer: less mature ecosystem, fewer NestJS integrations
├─ SQL-first: great for SQL experts, but Prisma's query API is more accessible
├─ No schema.prisma equivalent: schema defined in TypeScript (less declarative)
└─ Trade-off: more flexible but less structured

PRISMA 6 SPECIFIC FEATURES WE USE:
├─ Client extensions (replaces deprecated middleware)
├─ Typed raw SQL ($queryRaw with tagged templates)
├─ Improved interactive transactions (configurable timeout)
├─ JSON protocol (faster than GraphQL protocol used in Prisma 5)
├─ prisma migrate diff (schema drift detection)
└─ @relation fields with onDelete: Cascade/SetNull

DECISION 2: POSTGRESQL 16 (not 15, not MySQL)

WHY PostgreSQL 16:
├─ RLS: built-in Row-Level Security (critical for multi-tenancy)
├─ Partitioning: native range/list partitioning (audit log)
├─ pg_stat_statements: built-in query performance monitoring
├─ JSONB: native JSON with indexing (metadata, changes, features)
├─ Extensions: pgAudit, pgcrypto, pg_trgm
├─ Streaming replication: built-in read replica support
├─ PG 16 specifics: logical replication improvements, parallel query improvements
└─ Cloud support: RDS, Cloud SQL, Azure DB all support PG 16

DECISION 3: SHARED DATABASE (not database-per-tenant)

WHY:
├─ Simpler operations: 1 database to back up, monitor, migrate
├─ RLS provides tenant isolation at the row level
├─ Connection pooling works across all tenants
├─ Schema changes apply to all tenants simultaneously
├─ Cost: 1 database instance, not N
├─ At our scale (<10K orgs): no performance issue
├─ Cross-tenant queries possible (platform admin, analytics)

WHEN TO CONSIDER SPLIT:
├─ When a single tenant exceeds 50% of total data
├─ When regulatory requires physical data separation
├─ When a tenant needs custom schema extensions
├─ Estimated threshold: Enterprise customer with >1M rows in hot tables
└─ SPLIT: silo that tenant into dedicated schema or database
```

---

## 4. DatabaseModule & PrismaService

```typescript
// src/database/prisma.service.ts

import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { Histogram, Counter, Gauge } from 'prom-client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  // Prometheus metrics
  private readonly queryDuration: Histogram;
  private readonly queryErrors: Counter;
  private readonly activeConnections: Gauge;

  constructor(private readonly config: ConfigService) {
    super({
      datasources: {
        db: {
          url: config.getOrThrow<string>('DATABASE_URL'),
        },
      },
      log: [
        { level: 'query', emit: 'event' },
        { level: 'error', emit: 'event' },
        { level: 'warn', emit: 'event' },
      ],
    });

    this.queryDuration = new Histogram({
      name: 'prisma_query_duration_seconds',
      help: 'Prisma query duration in seconds',
      labelNames: ['model', 'operation'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    });

    this.queryErrors = new Counter({
      name: 'prisma_query_errors_total',
      help: 'Prisma query errors',
      labelNames: ['model', 'operation', 'code'],
    });

    this.activeConnections = new Gauge({
      name: 'prisma_pool_active_connections',
      help: 'Active database connections in Prisma pool',
    });

    // Slow query logging
    this.$on('query' as never, (event: any) => {
      const duration = event.duration;
      if (duration > 100) {
        this.logger.warn({
          msg: 'Slow query detected',
          duration: `${duration}ms`,
          query: event.query?.substring(0, 500),
          params: event.params?.substring(0, 200),
        });
      }
    });

    this.$on('error' as never, (event: any) => {
      this.logger.error({ msg: 'Prisma error', target: event.target, message: event.message });
    });
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('Database connection established.');
  }

  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('Database connection closed.');
  }

  // Expose a method for health checks to use
  async healthCheck(): Promise<{ ok: boolean; latencyMs: number }> {
    const start = Date.now();
    try {
      await this.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Date.now() - start };
    } catch {
      return { ok: false, latencyMs: Date.now() - start };
    }
  }
}
```

```typescript
// src/database/database.module.ts

import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ReadReplicaPrismaService } from './read-replica-prisma.service';
import { DatabaseHealthIndicator } from './database.health';
import { MigrationService } from './migration.service';
import { SeedService } from './seed.service';

@Global()
@Module({
  providers: [
    PrismaService,
    ReadReplicaPrismaService,
    DatabaseHealthIndicator,
    MigrationService,
    SeedService,
  ],
  exports: [
    PrismaService,
    ReadReplicaPrismaService,
    DatabaseHealthIndicator,
  ],
})
export class DatabaseModule {}
```

```
DATABASE_URL PATTERN:

Development:
  DATABASE_URL=postgresql://mcp_app:password@localhost:5432/mcp_dev?schema=public&connection_limit=5

Production (direct):
  DATABASE_URL=postgresql://mcp_app:$DB_PASS@db.internal:5432/mcp_prod?schema=public&connection_limit=20&sslmode=require

Production (PgBouncer):
  DATABASE_URL=postgresql://mcp_app:$DB_PASS@pgbouncer.internal:6432/mcp_prod?schema=public&connection_limit=50&pgbouncer=true&sslmode=require

Read Replica:
  DATABASE_REPLICA_URL=postgresql://mcp_readonly:$DB_PASS@db-replica.internal:5432/mcp_prod?schema=public&connection_limit=10&sslmode=require
```

---

## 5. Prisma Client Extensions — RLS, Soft Delete, Metrics

```typescript
// src/database/extensions/rls.extension.ts

import { Prisma } from '@prisma/client';
import { AsyncLocalStorage } from 'async_hooks';

export const tenantContextStore = new AsyncLocalStorage<{ orgId: string }>();

export const rlsExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        const ctx = tenantContextStore.getStore();
        if (!ctx?.orgId) {
          // No tenant context — either public route or platform admin
          return query(args);
        }

        // Wrap every query in a transaction that sets RLS context
        return client.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_org_id', ${ctx.orgId}, true)`;
          return query(args);
        });
      },
    },
  });
});
```

```typescript
// src/database/extensions/soft-delete.extension.ts

import { Prisma } from '@prisma/client';

// Models that use soft delete (deletedAt column)
const SOFT_DELETE_MODELS = new Set([
  'User',
  'Organization',
  'BackendService',
  'McpTool',
  'WebhookEndpoint',
]);

export const softDeleteExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      $allModels: {
        // Override delete → set deletedAt
        async delete({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          return client[uncapitalize(model)].update({
            ...args,
            data: { deletedAt: new Date() },
          });
        },

        // Override deleteMany → updateMany with deletedAt
        async deleteMany({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          return client[uncapitalize(model)].updateMany({
            ...args,
            data: { deletedAt: new Date() },
          });
        },

        // Override findMany → exclude soft-deleted
        async findMany({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          args.where = { ...args.where, deletedAt: null };
          return query(args);
        },

        // Override findFirst → exclude soft-deleted
        async findFirst({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          args.where = { ...args.where, deletedAt: null };
          return query(args);
        },

        // Override findUnique → exclude soft-deleted
        async findUnique({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          // findUnique doesn't support arbitrary where — use findFirst
          return client[uncapitalize(model)].findFirst({
            where: { ...args.where, deletedAt: null },
            include: (args as any).include,
            select: (args as any).select,
          });
        },

        // Override count → exclude soft-deleted
        async count({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          args.where = { ...args.where, deletedAt: null };
          return query(args);
        },
      },
    },
  });
});

function uncapitalize(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}
```

```typescript
// src/database/extensions/metrics.extension.ts

import { Prisma } from '@prisma/client';
import { Histogram } from 'prom-client';

const queryDuration = new Histogram({
  name: 'prisma_query_duration_seconds',
  help: 'Prisma query duration by model and operation',
  labelNames: ['model', 'operation'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
});

export const metricsExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        const timer = queryDuration.startTimer({
          model: model ?? 'unknown',
          operation,
        });
        return query(args).finally(() => timer());
      },
    },
  });
});
```

```typescript
// Building the extended PrismaClient:
// In PrismaService constructor or factory:

const extendedClient = new PrismaClient(options)
  .$extends(rlsExtension)
  .$extends(softDeleteExtension)
  .$extends(metricsExtension);

// EXTENSION ORDER MATTERS:
// 1. RLS first: sets tenant context before any query
// 2. Soft delete second: filters deletedAt before query executes
// 3. Metrics last: wraps the final query for accurate timing
```

```
SOFT DELETE MODELS (5):

Model              │ Retention    │ Hard Delete Trigger
────────────────────┼──────────────┼────────────────────────
User               │ 30 days      │ retention-cleanup BullMQ job
Organization       │ 30 days      │ org-purge BullMQ job
BackendService     │ 30 days      │ org cascading delete
McpTool            │ 30 days      │ org cascading delete
WebhookEndpoint    │ 30 days      │ org cascading delete

HARD DELETE (no soft delete — immediate):
├─ Session, RefreshToken, MagicLinkToken: security (remove immediately)
├─ AuditLog: partition-based retention (DROP partition)
├─ ConsentRecord: NEVER deleted (immutable, legal requirement)
├─ LoginEvent: retention policy (DELETE WHERE createdAt < threshold)
├─ UsageRecord: retention policy (DELETE WHERE aggregatedAt < threshold)
└─ All billing models: Stripe is source of truth (we mirror, not own)

TO QUERY INCLUDING SOFT-DELETED (admin, restore, compliance):
├─ Use $queryRaw or a separate unfiltered client
├─ Platform admin dashboard shows deleted records for recovery
└─ DSAR data export includes soft-deleted user data
```

---

## 6. Connection Topology — App, Migration, Readonly, PgBouncer

```
FOUR DATABASE USERS:

┌─────────────────────────────────────────────────────────────────┐
│ PostgreSQL 16                                                    │
│                                                                  │
│  User: mcp_app                                                  │
│  ├─ SELECT, INSERT, UPDATE, DELETE on all tables                │
│  ├─ Subject to RLS (current_setting('app.current_org_id'))      │
│  ├─ Statement timeout: 30s (default)                            │
│  ├─ Connected via PgBouncer (transaction mode)                  │
│  └─ Used by: PrismaService (primary application client)         │
│                                                                  │
│  User: mcp_migrator                                              │
│  ├─ ALL PRIVILEGES (DDL: CREATE TABLE, ALTER, DROP, CREATE INDEX)│
│  ├─ BYPASSRLS (needs to alter RLS policies)                    │
│  ├─ Connected DIRECTLY (not via PgBouncer — DDL needs session)  │
│  ├─ Statement timeout: 600s (migrations can be slow)            │
│  └─ Used by: prisma migrate deploy, CI pipeline                 │
│                                                                  │
│  User: mcp_readonly                                              │
│  ├─ SELECT only on all tables                                   │
│  ├─ Subject to RLS                                               │
│  ├─ Statement timeout: 120s (analytics queries can be long)     │
│  ├─ Connected to READ REPLICA (not primary)                     │
│  └─ Used by: ReadReplicaPrismaService (analytics, export)       │
│                                                                  │
│  Role: mcp_platform_admin                                        │
│  ├─ NOLOGIN (cannot connect directly)                           │
│  ├─ BYPASSRLS (sees all tenants)                                │
│  ├─ Activated via: SET LOCAL ROLE mcp_platform_admin             │
│  ├─ Inside transaction only (SET LOCAL resets on commit)         │
│  └─ Used by: Platform admin queries, tenant search, user search │
└─────────────────────────────────────────────────────────────────┘
```

```sql
-- Database user creation (migration 0001)

-- Application user (RLS-subject)
CREATE USER mcp_app WITH PASSWORD '${APP_DB_PASSWORD}';
GRANT CONNECT ON DATABASE mcp_prod TO mcp_app;
GRANT USAGE ON SCHEMA public TO mcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mcp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mcp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mcp_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mcp_app;

-- Migration user (DDL + BYPASSRLS)
CREATE USER mcp_migrator WITH PASSWORD '${MIGRATOR_DB_PASSWORD}' BYPASSRLS;
GRANT ALL PRIVILEGES ON DATABASE mcp_prod TO mcp_migrator;
GRANT ALL PRIVILEGES ON SCHEMA public TO mcp_migrator;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO mcp_migrator;

-- Read-only user (analytics)
CREATE USER mcp_readonly WITH PASSWORD '${READONLY_DB_PASSWORD}';
GRANT CONNECT ON DATABASE mcp_prod TO mcp_readonly;
GRANT USAGE ON SCHEMA public TO mcp_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO mcp_readonly;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO mcp_readonly;

-- Platform admin role (BYPASSRLS, no login)
CREATE ROLE mcp_platform_admin NOLOGIN BYPASSRLS;
GRANT mcp_platform_admin TO mcp_app;
-- mcp_app can SET LOCAL ROLE mcp_platform_admin inside transactions
```

---

## 7. PgBouncer — Transaction-Mode Pooling

```
WHY PGBOUNCER:

WITHOUT PgBouncer:
├─ Each NestJS pod opens 20 connections to PostgreSQL
├─ 4 pods × 20 = 80 connections
├─ PostgreSQL default max_connections: 100
├─ Leaving only 20 for migrations, monitoring, ad-hoc
├─ Scaling to 8 pods: 160 connections → exceeds max_connections
└─ Each PostgreSQL connection: ~10MB RAM (shared_buffers + work_mem)

WITH PgBouncer:
├─ Each NestJS pod opens 50 connections to PgBouncer
├─ PgBouncer multiplexes: 1000 client connections → 100 server connections
├─ PostgreSQL sees only 100 connections regardless of pods
├─ Scaling to 20 pods: still 100 PostgreSQL connections
├─ Connection reuse: idle connections returned to pool immediately
└─ Latency reduction: no TCP handshake per query (reuse connection)
```

```ini
# pgbouncer.ini

[databases]
mcp_prod = host=db.internal port=5432 dbname=mcp_prod

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type = md5
auth_file = /etc/pgbouncer/userlist.txt

; Pool mode: TRANSACTION (critical for SET LOCAL)
; Session mode: SET LOCAL leaks to next transaction → WRONG
; Statement mode: multi-statement transactions don't work → WRONG
pool_mode = transaction

; Pool sizing
default_pool_size = 25          ; Connections per user/database pair
min_pool_size = 5               ; Keep 5 connections warm
reserve_pool_size = 5           ; Extra connections for burst
reserve_pool_timeout = 3        ; Seconds before using reserve pool
max_client_conn = 1000          ; Max client connections to PgBouncer
max_db_connections = 100        ; Max server connections to PostgreSQL

; Timeouts
server_connect_timeout = 5      ; 5s to connect to PostgreSQL
server_idle_timeout = 300       ; Close idle server connections after 5min
client_idle_timeout = 300       ; Close idle client connections after 5min
query_timeout = 30              ; 30s max per query (matches app timeout)
query_wait_timeout = 10         ; 10s max waiting for connection from pool

; TLS
client_tls_sslmode = prefer
server_tls_sslmode = require

; Logging
log_connections = 0             ; Don't log every connect (too noisy)
log_disconnections = 0
log_pooler_errors = 1           ; Log PgBouncer errors
stats_period = 60               ; Stats every 60 seconds
```

```yaml
# docker-compose.yml addition

  pgbouncer:
    image: edoburu/pgbouncer:1.23.0
    ports:
      - "6432:6432"
    environment:
      DATABASE_URL: postgresql://mcp_app:${DB_PASSWORD}@postgres:5432/mcp_prod
      POOL_MODE: transaction
      DEFAULT_POOL_SIZE: 25
      MAX_CLIENT_CONN: 1000
      MAX_DB_CONNECTIONS: 100
    depends_on:
      postgres:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "localhost", "-p", "6432"]
      interval: 10s
      timeout: 5s
      retries: 3
```

```
PRISMA + PGBOUNCER GOTCHAS:

1. PREPARED STATEMENTS:
   ├─ PgBouncer transaction mode doesn't support prepared statements
   ├─ Prisma solution: ?pgbouncer=true in DATABASE_URL
   ├─ This tells Prisma to use simple protocol (no prepared statements)
   └─ Without this flag: random query failures, connection resets

2. SET LOCAL:
   ├─ SET LOCAL is transaction-scoped → resets on COMMIT/ROLLBACK
   ├─ PgBouncer transaction mode: safe (each transaction is isolated)
   ├─ PgBouncer session mode: UNSAFE (SET LOCAL leaks to next transaction)
   └─ This is why we MUST use transaction mode (not session mode)

3. ADVISORY LOCKS:
   ├─ pg_advisory_lock is session-scoped → doesn't work with transaction mode
   ├─ pg_advisory_xact_lock is transaction-scoped → works
   ├─ Always use pg_advisory_xact_lock with PgBouncer
   └─ Or use Redis distributed locks (preferred — see Redis Operations plan)

4. LISTEN/NOTIFY:
   ├─ Doesn't work through PgBouncer in transaction mode
   ├─ We use Redis Pub/Sub for cache invalidation instead
   └─ If needed: direct connection bypass PgBouncer
```

---

## 8. Read Replica Routing

```typescript
// src/database/read-replica-prisma.service.ts

import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class ReadReplicaPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ReadReplicaPrismaService.name);

  constructor(private readonly config: ConfigService) {
    const replicaUrl = config.get<string>('DATABASE_REPLICA_URL');
    const primaryUrl = config.getOrThrow<string>('DATABASE_URL');

    super({
      datasources: {
        db: {
          url: replicaUrl || primaryUrl, // Fall back to primary if no replica
        },
      },
      log: [{ level: 'query', emit: 'event' }],
    });

    if (!replicaUrl) {
      this.logger.warn('No DATABASE_REPLICA_URL configured — read replica uses primary.');
    }
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('Read replica connection established.');
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
```

```
WHEN TO USE READ REPLICA:

USE ReadReplicaPrismaService:
├─ Data export (DSAR ACCESS, org data export): large scan queries
├─ Platform admin overview stats: aggregate across all orgs
├─ Audit log search: full-text search across large partitions
├─ Usage aggregation: hourly/daily/monthly rollups
├─ Analytics dashboards: any read-heavy reporting query
├─ Compliance PII scan: weekly scan across all tables
└─ Billing reconciliation: compare Stripe data with local

USE PrismaService (primary):
├─ All write operations (INSERT, UPDATE, DELETE)
├─ All transactional reads (read-after-write consistency needed)
├─ Auth flows (login, token validation — must be up-to-date)
├─ Rate limiting checks (quota, usage — must be up-to-date)
├─ RLS-scoped reads (normal API requests)
└─ Any read where stale data is unacceptable

REPLICATION LAG:
├─ Streaming replication: typically < 100ms
├─ Acceptable for: analytics, export, search, aggregation
├─ NOT acceptable for: auth, billing, real-time features
├─ Monitor: replica_lag_seconds in postgres_exporter
└─ Alert: > 5 seconds → WARN, > 30 seconds → CRITICAL
```

---

## 9. RLS Completion — All 34 Tenant-Scoped Tables

```
CURRENT STATE:
├─ 14 tables have RLS policies (Data Isolation plan)
├─ 20+ tables need RLS but policies aren't written
├─ All tenant-scoped tables have organization_id column
└─ This section completes RLS for ALL tenant-scoped tables

COMPLETE RLS TABLE LIST (34 tables):

Already have RLS (14 — Data Isolation plan):
 1. backend_services
 2. mcp_tools
 3. mcp_tool_versions
 4. tool_publications
 5. tool_access_policies
 6. tool_audit_events
 7. privacy_policies
 8. privacy_allowed_fields
 9. privacy_rules
10. sessions
11. api_keys
12. authorization_logs
13. memberships
14. invitations

Need RLS added (20 — this plan):
15. audit_logs
16. webhook_endpoints
17. webhook_deliveries
18. webhook_delivery_attempts (via delivery → endpoint → org)
19. ip_allowlist_entries
20. ip_blocklist_entries (tenant-scoped only, not global)
21. login_events
22. trusted_devices (via user → membership → org)
23. trusted_locations (via user → membership → org)
24. subscriptions
25. invoices
26. payment_methods
27. checkout_sessions
28. tenant_feature_overrides
29. tenant_quota_overrides
30. usage_records
31. onboarding_states
32. dsar_requests
33. consent_records (via user → membership → org)
34. retention_policies
```

```sql
-- Migration: add_rls_all_tenant_tables.sql
-- Applies uniform RLS policy to all 20 remaining tables

-- Template (repeated for each table):
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_audit_logs ON audit_logs
  FOR ALL
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

-- Tables with indirect org relationship (via user):
-- trusted_devices, trusted_locations, consent_records
-- These JOIN through membership to get org:
CREATE POLICY tenant_isolation_trusted_devices ON trusted_devices
  FOR ALL
  USING (
    user_id IN (
      SELECT user_id FROM memberships
      WHERE organization_id = current_setting('app.current_org_id', true)::uuid
    )
  );

-- Global-scoped tables (NO RLS):
-- billing_products, billing_prices, product_entitlements, billing_coupons
-- (catalog is global, not tenant-specific)
-- consent_versions (global versions, not tenant-specific)
-- data_classifications (global schema metadata)
-- ropa_entries (global processing activities)
-- sub_processors (global sub-processor list)
-- signing_keys (global JWT keys)

-- Special: ip_blocklist_entries (mixed scoping)
-- Global entries (scope=GLOBAL): no org filter
-- Tenant entries (scope=TENANT): org filter
CREATE POLICY tenant_isolation_ip_blocklist ON ip_blocklist_entries
  FOR ALL
  USING (
    scope = 'GLOBAL'
    OR organization_id = current_setting('app.current_org_id', true)::uuid
  );
```

---

## 10. Migration Workflow — Ordering 62 Models

```
MIGRATION ORDER (dependency graph):

Phase 1 — Foundation (no dependencies):
├─ 01_create_enums.sql              — All 22 enums
├─ 02_create_organizations.sql      — Organization (root entity)
├─ 03_create_users.sql              — User (root entity)
└─ 04_create_db_roles.sql           — mcp_app, mcp_migrator, mcp_readonly, mcp_platform_admin

Phase 2 — Core Relations (depends on org + user):
├─ 05_create_memberships.sql        — Membership (user ↔ org)
├─ 06_create_invitations.sql        — Invitation (org → email)
├─ 07_create_sessions.sql           — Session (user → org)
├─ 08_create_user_credentials.sql   — UserCredential (user)
├─ 09_create_oauth_accounts.sql     — OAuthAccount (user)
├─ 10_create_mfa_devices.sql        — MfaDevice (user)
├─ 11_create_recovery_codes.sql     — RecoveryCode (user)
├─ 12_create_refresh_tokens.sql     — RefreshToken (user → session)
├─ 13_create_magic_link_tokens.sql  — MagicLinkToken (email)
├─ 14_create_sso_configurations.sql — SsoConfiguration (org)
└─ 15_create_api_keys.sql           — ApiKey (org)

Phase 3 — Business Domain (depends on org):
├─ 16_create_backend_services.sql   — BackendService (org)
├─ 17_create_mcp_tools.sql          — McpTool (org → backend_service)
├─ 18_create_mcp_tool_versions.sql  — McpToolVersion (tool)
├─ 19_create_tool_publications.sql  — ToolPublication (tool → version)
├─ 20_create_tool_access_policies.sql— ToolAccessPolicy (tool)
├─ 21_create_privacy_models.sql     — PrivacyPolicy, PrivacyAllowedField, PrivacyRule (org)
├─ 22_create_feature_overrides.sql  — TenantFeatureOverride (org)
├─ 23_create_quota_overrides.sql    — TenantQuotaOverride (org)
└─ 24_create_usage_records.sql      — UsageRecord (org)

Phase 4 — Billing (depends on org):
├─ 25_create_billing_catalog.sql    — BillingProduct, BillingPrice, ProductEntitlement
├─ 26_create_coupons.sql            — BillingCoupon, CouponProduct
├─ 27_create_subscriptions.sql      — Subscription (org)
├─ 28_create_invoices.sql           — Invoice (org)
├─ 29_create_payment_methods.sql    — PaymentMethod (org)
└─ 30_create_checkout_sessions.sql  — CheckoutSession (org)

Phase 5 — Operations (depends on org + user):
├─ 31_create_webhook_endpoints.sql  — WebhookEndpoint (org)
├─ 32_create_webhook_deliveries.sql — WebhookDelivery, WebhookDeliveryAttempt (endpoint)
├─ 33_create_audit_logs.sql         — AuditLog (partitioned by month)
├─ 34_create_ip_security.sql        — IpAllowlistEntry, IpBlocklistEntry, LoginEvent
├─ 35_create_trusted_devices.sql    — TrustedDevice, TrustedLocation (user)
├─ 36_create_auth_audit_logs.sql    — AuthAuditLog (user)
├─ 37_create_authorization_logs.sql — AuthorizationLog (user → org)
├─ 38_create_custom_role_perms.sql  — CustomRolePermission (org)
└─ 39_create_notification_prefs.sql — UserNotificationPreference (user)

Phase 6 — Compliance & Settings (depends on org + user):
├─ 40_create_onboarding.sql         — OnboardingState, InvitationLink (org)
├─ 41_create_dsar.sql               — DsarRequest (user → org)
├─ 42_create_consent.sql            — ConsentVersion, ConsentRecord (global/user)
├─ 43_create_retention.sql          — RetentionPolicy (org)
├─ 44_create_data_classification.sql— DataClassification (global)
├─ 45_create_pii_scan.sql           — PiiScanResult (org)
├─ 46_create_breach.sql             — BreachReport (global)
├─ 47_create_dpa.sql                — DpaRecord (org), SubProcessor (global)
├─ 48_create_ropa.sql               — RopaEntry (global)
└─ 49_create_signing_keys.sql       — SigningKey (global)

Phase 7 — RLS & Indexes:
├─ 50_enable_rls_all_tables.sql     — RLS policies for all 34 tables
├─ 51_create_indexes.sql            — All 139 indexes
└─ 52_create_partitions.sql         — Audit log partitions (initial 3 months)

TOTAL: 52 migration files
```

```
CI MIGRATION PIPELINE:

# .github/workflows/database.yml

steps:
  # 1. Schema drift detection
  - name: Check for pending migrations
    run: npx prisma migrate diff --from-schema-datamodel prisma/schema.prisma --to-migrations prisma/migrations --exit-code
    # Exit code 2 = drift detected → fail CI

  # 2. Migration dry run
  - name: Apply migrations (test database)
    env:
      DATABASE_URL: postgresql://test:test@localhost:5432/mcp_test
    run: npx prisma migrate deploy
    # Runs all pending migrations against test DB

  # 3. Schema validation
  - name: Validate Prisma schema
    run: npx prisma validate

  # 4. Generate client (verify types compile)
  - name: Generate Prisma client
    run: npx prisma generate

  # 5. Seed data (test environment)
  - name: Run seeds
    run: npx tsx src/database/seed/runner.ts
    env:
      NODE_ENV: test

MIGRATION RULES:
├─ NEVER modify an existing migration file (creates drift)
├─ ALWAYS create a new migration for changes
├─ ALWAYS test migration on a copy of production data before deploying
├─ Backwards-compatible changes first (add column nullable → backfill → add constraint)
├─ Large table migrations: batched (10,000 rows per batch, with sleep)
├─ Index creation: CONCURRENTLY (doesn't lock table)
│  └─ CREATE INDEX CONCURRENTLY idx_name ON table (column);
│  └─ Prisma: use raw SQL migration, not Prisma schema index
├─ Column rename: add new → backfill → deploy code → drop old (3-step)
├─ Rollback: every migration has a down script (manual, not auto-generated)
└─ Lock timeout: SET lock_timeout = '10s' before DDL (fail fast if table is locked)
```

---

## 11. Seed Data Orchestration

```typescript
// src/database/seed/runner.ts

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface SeedModule {
  name: string;
  fn: (prisma: PrismaClient) => Promise<void>;
  environments: ('development' | 'test' | 'staging' | 'production')[];
}

const seeds: SeedModule[] = [
  // Phase 1: Global reference data (all environments)
  {
    name: 'billing-catalog',
    fn: require('./billing-catalog.seed').seed,
    environments: ['development', 'test', 'staging', 'production'],
  },
  {
    name: 'consent-versions',
    fn: require('./consent-versions.seed').seed,
    environments: ['development', 'test', 'staging', 'production'],
  },
  {
    name: 'data-classifications',
    fn: require('./data-classifications.seed').seed,
    environments: ['development', 'test', 'staging', 'production'],
  },
  {
    name: 'ropa-entries',
    fn: require('./ropa-entries.seed').seed,
    environments: ['development', 'test', 'staging', 'production'],
  },
  {
    name: 'sub-processors',
    fn: require('./sub-processors.seed').seed,
    environments: ['development', 'test', 'staging', 'production'],
  },

  // Phase 2: Development/test data (NOT production)
  {
    name: 'dev-platform-admin',
    fn: require('./dev-platform-admin.seed').seed,
    environments: ['development', 'test'],
  },
  {
    name: 'dev-test-org',
    fn: require('./dev-test-org.seed').seed,
    environments: ['development', 'test'],
  },
  {
    name: 'dev-sample-tools',
    fn: require('./dev-sample-tools.seed').seed,
    environments: ['development'],
  },
];

async function main() {
  const env = process.env.NODE_ENV || 'development';
  console.log(`Running seeds for environment: ${env}`);

  for (const seed of seeds) {
    if (!seed.environments.includes(env as any)) {
      console.log(`  Skipping ${seed.name} (not for ${env})`);
      continue;
    }
    console.log(`  Seeding ${seed.name}...`);
    await seed.fn(prisma);
    console.log(`  ✓ ${seed.name}`);
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
```

```
SEED DATA BY ENVIRONMENT:

ALL ENVIRONMENTS (reference data):
├─ billing-catalog: 4 products (Free/Starter/Pro/Enterprise), 5 prices, entitlements
├─ consent-versions: initial ToS v1, Privacy Policy v1
├─ data-classifications: 18 pre-seeded field classifications
├─ ropa-entries: 14 processing activities
├─ sub-processors: 5 initial sub-processors (AWS, Stripe, SendGrid, etc.)

DEVELOPMENT ONLY:
├─ dev-platform-admin: admin@mcp.local as platform admin
├─ dev-test-org: "Acme Corp" org with 3 users (admin, member, viewer)
├─ dev-sample-tools: 3 sample MCP tools with schemas
├─ dev-feature-flags: all features enabled for Acme Corp
└─ dev-webhook: test webhook endpoint pointing to localhost:8080

TEST ONLY:
├─ dev-platform-admin: test-admin@mcp.test as platform admin
├─ dev-test-org: "Test Org" with predictable IDs for assertions
└─ (minimal — most test data created in test fixtures)

PRODUCTION:
├─ Only reference data (billing catalog, consent, classifications, ROPA, sub-processors)
├─ NEVER seed users, orgs, or test data in production
└─ First platform admin created via: CLI command or env var on first boot

SEED IDEMPOTENCY:
├─ Every seed uses upsert (create or update, never duplicate)
├─ Pattern: prisma.model.upsert({ where: { uniqueField }, create: {...}, update: {...} })
├─ Running seeds twice = same result as running once
└─ Safe to run on every deploy (CI does this)
```

---

## 12. Soft Delete Pattern — Prisma Extension

```
SCHEMA PATTERN:

// In schema.prisma, soft-delete models have:
model User {
  id        String    @id @default(cuid())
  email     String    @unique
  name      String
  status    UserStatus @default(ACTIVE)
  deletedAt DateTime?  // null = active, non-null = soft-deleted

  @@index([deletedAt]) // For filtering active records
  @@map("users")
}

// Same for: Organization, BackendService, McpTool, WebhookEndpoint

HOW THE EXTENSION WORKS (Section 5):

1. findMany/findFirst/findUnique → auto-adds WHERE deletedAt IS NULL
2. delete → converts to UPDATE SET deletedAt = NOW()
3. deleteMany → converts to UPDATE SET deletedAt = NOW()
4. count → auto-adds WHERE deletedAt IS NULL

HOW TO ACCESS SOFT-DELETED RECORDS (escape hatch):

// Option 1: Raw query
const deleted = await prisma.$queryRaw`
  SELECT * FROM users WHERE deleted_at IS NOT NULL AND id = ${userId}
`;

// Option 2: Separate unfiltered client (for platform admin)
const unfilteredPrisma = new PrismaClient(); // No soft-delete extension
const allUsers = await unfilteredPrisma.user.findMany({
  where: { organizationId: orgId },
});

HARD DELETE PROCESS (30 days after soft delete):

// BullMQ job: retention-cleanup (daily at 4 AM UTC)
async processHardDelete() {
  const threshold = new Date();
  threshold.setDate(threshold.getDate() - 30);

  // Find soft-deleted records past retention period
  const expired = await this.unfilteredPrisma.user.findMany({
    where: {
      deletedAt: { lte: threshold },
    },
    select: { id: true },
  });

  // Hard delete in batches of 100
  for (const batch of chunk(expired, 100)) {
    await this.unfilteredPrisma.user.deleteMany({
      where: { id: { in: batch.map(u => u.id) } },
    });
  }
}
```

---

## 13. Query Optimization Infrastructure

```
LAYER 1: pg_stat_statements (PostgreSQL extension)

-- Enable (in postgresql.conf or via ALTER SYSTEM):
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.max = 10000
pg_stat_statements.track = top

-- Create extension:
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Top 10 slowest queries (by total time):
SELECT
  queryid,
  calls,
  total_exec_time / 1000 AS total_seconds,
  mean_exec_time AS mean_ms,
  rows,
  query
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 10;

-- Top 10 most called queries:
SELECT queryid, calls, mean_exec_time AS mean_ms, query
FROM pg_stat_statements
ORDER BY calls DESC
LIMIT 10;

-- Queries with poor hit ratio (missing indexes):
SELECT queryid, calls, shared_blks_hit, shared_blks_read,
  CASE WHEN shared_blks_hit + shared_blks_read > 0
    THEN shared_blks_hit::float / (shared_blks_hit + shared_blks_read)
    ELSE 1
  END AS hit_ratio,
  query
FROM pg_stat_statements
WHERE calls > 100
ORDER BY hit_ratio ASC
LIMIT 10;

LAYER 2: PRISMA SLOW QUERY LOGGING

// Already in PrismaService constructor:
this.$on('query', (event) => {
  if (event.duration > 100) { // >100ms = slow
    this.logger.warn({
      msg: 'Slow query detected',
      duration: `${event.duration}ms`,
      query: event.query?.substring(0, 500),
    });
  }
});

THRESHOLDS:
├─ >100ms: WARN log (investigate)
├─ >500ms: ERROR log + Sentry breadcrumb
├─ >1000ms: CRITICAL alert (investigate immediately)
└─ >30s: killed by statement_timeout (returns error to client)

LAYER 3: STATEMENT TIMEOUT (per-plan tier)

// Set in Prisma middleware / RLS extension:
// Based on org plan (from tenant context):
const timeouts = {
  FREE: '15s',
  STARTER: '30s',
  PRO: '30s',
  ENTERPRISE: '60s',
};

await tx.$executeRaw`SET LOCAL statement_timeout = ${timeouts[plan]}`;
// Auto-resets on transaction end

WHY PER-PLAN:
├─ Free tier: prevent abuse (expensive queries, missing indexes)
├─ Enterprise: allow complex analytics queries
├─ All tiers: safety net against runaway queries
└─ If a legitimate query exceeds timeout → optimize or use read replica

LAYER 4: EXPLAIN REGRESSION DETECTION (CI)

// Not automated in CI initially (too complex for MVP)
// Manual process:
// 1. Add EXPLAIN ANALYZE to integration tests for critical queries
// 2. Verify: Seq Scan on large tables → must have index
// 3. Verify: Nested Loop on large joins → consider Hash Join
// 4. Track: query plan changes across releases (manual review)

// Future: pgMustard or Dalibo EXPLAIN visualizer integration
```

---

## 14. N+1 Detection & Prevention

```
WHAT IS N+1:

// BAD (N+1 — 1 query for orgs + N queries for memberships):
const orgs = await prisma.organization.findMany();
for (const org of orgs) {
  const members = await prisma.membership.findMany({
    where: { organizationId: org.id },
  });
}
// 1 query + N queries = N+1 problem

// GOOD (eager loading — 2 queries total):
const orgs = await prisma.organization.findMany({
  include: { memberships: true },
});
// Prisma generates: SELECT * FROM organizations; SELECT * FROM memberships WHERE org_id IN (...)

PRISMA'S APPROACH:
├─ Prisma uses IN queries for includes (not JOINs for to-many)
├─ include: { memberships: true } → 2 queries (org + memberships WHERE org_id IN (...))
├─ This is NOT N+1 — it's 2 queries regardless of N
├─ JOINs used for to-one relations (findUnique with include)
└─ Prisma's query engine batches automatically

DETECTION MIDDLEWARE:
```

```typescript
// src/database/extensions/n-plus-one-detector.extension.ts
// DEVELOPMENT ONLY — not for production

import { Prisma } from '@prisma/client';

export const n1DetectorExtension = Prisma.defineExtension((client) => {
  const queryLog = new Map<string, { count: number; firstAt: number }>();
  const WINDOW_MS = 100; // Track queries within 100ms window
  const THRESHOLD = 5;   // Alert if same model queried 5+ times in window

  return client.$extends({
    query: {
      $allOperations({ model, operation, args, query }) {
        if (process.env.NODE_ENV === 'production') return query(args);

        const key = `${model}:${operation}`;
        const now = Date.now();
        const existing = queryLog.get(key);

        if (existing && now - existing.firstAt < WINDOW_MS) {
          existing.count++;
          if (existing.count === THRESHOLD) {
            console.warn(
              `⚠️  N+1 DETECTED: ${key} called ${existing.count} times in ${WINDOW_MS}ms. ` +
              `Use include/select to batch.`,
            );
          }
        } else {
          queryLog.set(key, { count: 1, firstAt: now });
        }

        return query(args);
      },
    },
  });
});
```

```
PREVENTION RULES:

1. ALWAYS use include for related data needed in the same request
2. NEVER query inside a loop — batch with findMany + WHERE id IN (...)
3. SELECT only needed fields: select: { id: true, name: true }
4. For lists: use pagination (take/skip) to limit result size
5. For deep nesting: limit include depth to 2 levels max

PRISMA SELECT vs INCLUDE:
├─ select: picks specific fields (reduces payload, network, memory)
├─ include: adds related records (prevents N+1)
├─ Use select for: API responses (only return what client needs)
├─ Use include for: internal logic (need related data for processing)
└─ NEVER use both select and include on the same level (Prisma error)

PAGINATION:
├─ Offset-based: findMany({ skip: 20, take: 10 }) — simple, most endpoints
├─ Cursor-based: findMany({ cursor: { id: lastId }, take: 10 }) — better for large datasets
├─ Max page size: 100 items (enforced in ValidationPipe)
├─ Default page size: 20 items
└─ Cursor preferred for: audit logs, webhook deliveries (ordered, large)
```

---

## 15. Deadlock Detection & Prevention

```
HOW DEADLOCKS HAPPEN IN OUR SYSTEM:

Scenario 1: Concurrent org update + member update
├─ Transaction A: UPDATE organization SET ... WHERE id = 'org1' (locks row)
│  then: UPDATE membership SET ... WHERE org_id = 'org1' (waits for B)
├─ Transaction B: UPDATE membership SET ... WHERE org_id = 'org1' (locks row)
│  then: UPDATE organization SET ... WHERE id = 'org1' (waits for A)
└─ DEADLOCK: A waits for B, B waits for A

Scenario 2: Batch operations touching same rows
├─ BullMQ Worker A: processing webhook delivery for org1
├─ BullMQ Worker B: processing audit write for org1
├─ Both update organization.lastActivityAt → deadlock possible

PREVENTION STRATEGIES:

1. CONSISTENT LOCK ORDERING:
   ├─ Always acquire locks in the same order: Organization → Membership → Tool → etc.
   ├─ Never: lock Tool then Organization in one transaction,
   │  and Organization then Tool in another
   └─ Document lock order in code comments where transactions span models

2. SHORT TRANSACTIONS:
   ├─ Keep interactive transactions under 100ms
   ├─ Do computation OUTSIDE the transaction, only DB ops inside
   ├─ Bad: $transaction(async (tx) => { await fetchStripeData(); await tx.org.update(...); })
   ├─ Good: const data = await fetchStripeData(); await $transaction(async (tx) => { tx.org.update(...); })
   └─ Prisma transaction timeout: 5s default (fail fast)

3. SKIP LOCKED (for queue-like patterns):
   ├─ When processing items from a table (like DSAR requests):
   ├─ SELECT ... FOR UPDATE SKIP LOCKED
   ├─ Skips rows being processed by another transaction
   └─ Prevents contention entirely

4. ADVISORY LOCKS (for cross-transaction coordination):
   ├─ Use Redis distributed locks (preferred — see Redis Operations plan)
   ├─ If Redis unavailable: pg_advisory_xact_lock (transaction-scoped)
   └─ Never pg_advisory_lock (session-scoped doesn't work with PgBouncer)

DETECTION & MONITORING:

-- PostgreSQL automatically detects deadlocks (deadlock_timeout = 1s default)
-- Deadlock victim transaction is rolled back with error:
-- ERROR: deadlock detected

-- Monitor deadlock frequency:
SELECT datname, deadlocks FROM pg_stat_database;

-- Prometheus metric: pg_stat_database_deadlocks (from postgres_exporter)
-- Alert: deadlocks > 0 in 5 minutes → investigate

-- Prisma handling:
try {
  await prisma.$transaction(async (tx) => { ... });
} catch (err) {
  if (err.code === 'P2034') { // Transaction failed due to deadlock
    // Retry once
    await prisma.$transaction(async (tx) => { ... });
  }
}
```

---

## 16. Vacuum & Analyze Tuning

```
WHY VACUUM MATTERS:

PostgreSQL MVCC:
├─ UPDATE doesn't modify row in-place — creates new row version
├─ DELETE doesn't remove row — marks it as dead
├─ Dead rows accumulate → table bloat → slower scans → more disk
├─ VACUUM removes dead rows and reclaims space
├─ ANALYZE updates statistics for query planner

AUTOVACUUM (default — most tables):
├─ Enabled by default in PostgreSQL 16
├─ Triggers when: dead tuples > threshold (50 + 20% of table)
├─ Runs in background (doesn't block queries)
├─ Sufficient for most tables in our system

HOT TABLES (need tuning):

Table              │ Est. Rows/Day │ Tuning
───────────────────┼───────────────┼─────────────────────────────
audit_logs         │ 50,000+       │ Partitioned (DROP partition = instant cleanup)
login_events       │ 10,000+       │ Lower autovacuum threshold
webhook_deliveries │ 5,000+        │ Lower autovacuum threshold
usage_records      │ 20,000+       │ Lower autovacuum threshold
sessions           │ 5,000+        │ Regular cleanup of expired
refresh_tokens     │ 5,000+        │ Regular cleanup of expired
```

```sql
-- Per-table autovacuum tuning for hot tables:

-- login_events: vacuum more aggressively
ALTER TABLE login_events SET (
  autovacuum_vacuum_threshold = 100,            -- (default 50)
  autovacuum_vacuum_scale_factor = 0.05,        -- 5% dead tuples (default 20%)
  autovacuum_analyze_threshold = 100,
  autovacuum_analyze_scale_factor = 0.05
);

-- webhook_deliveries: same aggressive tuning
ALTER TABLE webhook_deliveries SET (
  autovacuum_vacuum_threshold = 100,
  autovacuum_vacuum_scale_factor = 0.05,
  autovacuum_analyze_threshold = 100,
  autovacuum_analyze_scale_factor = 0.05
);

-- usage_records: very high write rate
ALTER TABLE usage_records SET (
  autovacuum_vacuum_threshold = 200,
  autovacuum_vacuum_scale_factor = 0.02,        -- 2% dead tuples
  autovacuum_analyze_threshold = 200,
  autovacuum_analyze_scale_factor = 0.02
);

-- sessions, refresh_tokens: moderate
ALTER TABLE sessions SET (
  autovacuum_vacuum_scale_factor = 0.1
);
ALTER TABLE refresh_tokens SET (
  autovacuum_vacuum_scale_factor = 0.1
);

-- audit_logs: PARTITIONED → autovacuum per partition
-- Each partition is small → default autovacuum is fine
-- Old partitions are DROPped (no vacuum needed)
```

```
EXPIRED RECORD CLEANUP (BullMQ jobs):

Job                    │ Table           │ Condition                      │ Schedule
───────────────────────┼─────────────────┼────────────────────────────────┼──────────
session-cleanup        │ sessions        │ expiresAt < NOW() AND revokedAt│ Daily 2 AM
token-cleanup          │ refresh_tokens  │ expiresAt < NOW()              │ Daily 2 AM
magic-link-cleanup     │ magic_link_tokens│ expiresAt < NOW()             │ Daily 2 AM
login-event-cleanup    │ login_events    │ createdAt < 90 days ago        │ Daily 3 AM
delivery-cleanup       │ webhook_delivery_attempts│ createdAt < 30 days ago│ Daily 3 AM
auth-audit-cleanup     │ auth_audit_logs │ createdAt < 90 days ago        │ Daily 3 AM
blocklist-cleanup      │ ip_blocklist_entries│ expiresAt < NOW()           │ Daily 3 AM

BATCH DELETE PATTERN (avoid long-running DELETE):

async cleanupExpiredSessions() {
  let deleted = 0;
  let batch: number;
  do {
    batch = await this.prisma.$executeRaw`
      DELETE FROM sessions
      WHERE id IN (
        SELECT id FROM sessions
        WHERE expires_at < NOW() AND revoked_at IS NOT NULL
        LIMIT 1000
      )
    `;
    deleted += batch;
    if (batch === 1000) {
      await new Promise(r => setTimeout(r, 100)); // Brief pause between batches
    }
  } while (batch === 1000);
  
  this.logger.log(`Cleaned up ${deleted} expired sessions.`);
}
```

---

## 17. Database User & Role Management

```
ROLE HIERARCHY:

                    ┌──────────────┐
                    │   superuser   │  (RDS master user — never used by app)
                    └──────┬───────┘
                           │
            ┌──────────────┼──────────────┐
            │              │              │
     ┌──────▼──────┐ ┌────▼────┐ ┌──────▼──────┐
     │ mcp_migrator│ │ mcp_app │ │ mcp_readonly│
     │ (DDL + DML) │ │ (DML)   │ │ (SELECT)    │
     │ BYPASSRLS   │ │ + RLS   │ │ + RLS       │
     └─────────────┘ └────┬────┘ └─────────────┘
                          │
                    ┌─────▼─────────────┐
                    │mcp_platform_admin  │
                    │(NOLOGIN, BYPASSRLS)│
                    │SET LOCAL ROLE by   │
                    │mcp_app only        │
                    └───────────────────┘

CREDENTIAL MANAGEMENT:

Development:
├─ Passwords in .env (gitignored)
├─ Simple passwords (mcp_app / password)
└─ No rotation

Production:
├─ Passwords in AWS Secrets Manager (or Vault)
├─ Injected via environment variables at deploy time
├─ Rotation: quarterly
│  ├─ Create new password → update secret → rolling restart → invalidate old
│  ├─ PgBouncer: reload userlist.txt (SIGHUP, no restart)
│  └─ Prisma: connection pool recreated on pod restart
├─ Audit: log all password rotations in audit trail
└─ Never: hardcode, commit to git, log in application logs

LEAST PRIVILEGE PRINCIPLE:
├─ mcp_app: can't CREATE TABLE, DROP TABLE, ALTER TABLE
├─ mcp_readonly: can't INSERT, UPDATE, DELETE
├─ mcp_platform_admin: can't LOGIN (activated only via SET LOCAL ROLE)
├─ mcp_migrator: used only by CI/CD pipeline (never by application)
└─ No user has SUPERUSER (RDS master user is separate)
```

---

## 18. Backup, Restore & Disaster Recovery

```
BACKUP STRATEGY:

AUTOMATED (managed PostgreSQL — RDS/Cloud SQL):
├─ Daily automated snapshots: 00:00 UTC (low traffic window)
├─ Retention: 35 days (RDS maximum)
├─ Point-in-time recovery: any second within retention window
│  └─ Uses WAL (Write-Ahead Log) archiving
├─ Cross-region backup: async replication to DR region
├─ Encryption: AES-256 at rest (AWS-managed key)
└─ Cost: included in RDS instance pricing

MANUAL (self-managed PostgreSQL):
├─ pg_basebackup: weekly full backup to S3
├─ WAL archiving: continuous to S3 (via pg_receivewal or archive_command)
├─ Point-in-time recovery: replay WAL from last base backup
├─ pg_dump: logical backup for specific tables (on-demand)
└─ Encryption: encrypted with gpg before S3 upload

RESTORE TESTING:

Monthly drill (scheduled — first Monday):
├─ 1. Restore latest snapshot to staging environment
├─ 2. Run health checks (connection, query, row counts)
├─ 3. Verify: can application start and serve requests?
├─ 4. Verify: data integrity (spot check 10 random tenants)
├─ 5. Measure: restore time (target: < 30 minutes for snapshot, < 2 hours for PITR)
├─ 6. Document: restore time, any issues, in runbook
└─ 7. Tear down staging restore

RESTORE SLAs:
├─ Snapshot restore: < 30 minutes (RDS)
├─ Point-in-time recovery: < 2 hours
├─ Cross-region restore: < 4 hours
├─ Logical restore (pg_dump): depends on data size
└─ RPO (Recovery Point Objective): < 5 minutes (WAL archiving)
   RTO (Recovery Time Objective): < 30 minutes (snapshot restore)

DISASTER RECOVERY:

Scenario 1: Primary DB failure (hardware)
├─ RDS Multi-AZ: automatic failover to standby (< 2 minutes)
├─ DNS automatically updated
├─ Application reconnects via PgBouncer
└─ No data loss (synchronous replication to standby)

Scenario 2: Region failure
├─ Cross-region read replica promoted to primary
├─ DNS updated to point to DR region
├─ Application deployed in DR region
├─ RPO: < 1 minute (async replication lag)
└─ RTO: < 30 minutes (manual promotion + deploy)

Scenario 3: Data corruption (bad migration, bad code)
├─ Point-in-time recovery: restore to moment before corruption
├─ Identify corruption timestamp from audit log / deployment log
├─ Restore to new instance → verify → swap
└─ RPO: 0 (PITR to exact second)

Scenario 4: Accidental deletion (DROP TABLE, DELETE WHERE)
├─ If within seconds: ROLLBACK (if in transaction)
├─ If committed: point-in-time recovery
├─ Prevention: mcp_app user cannot DROP TABLE (no DDL privileges)
├─ Prevention: RLS prevents cross-tenant deletion
└─ Prevention: soft delete pattern (30-day grace period)

PER-TENANT EXPORT (compliance, not disaster recovery):
├─ BullMQ job: data-export queue
├─ Queries ALL tenant-scoped tables WHERE organization_id = X
├─ Format: JSON (structured) or CSV (tabular)
├─ Excludes: password hashes, encryption keys, API key hashes
├─ Includes: tools, services, members, audit log (90 days), settings
├─ Output: signed S3 URL (24-hour expiry)
├─ Time: 5-15 minutes depending on data size
└─ Rate limit: 1 export per org per 24 hours
```

---

## 19. Health Checks — Beyond PING

```typescript
// src/database/database.health.ts

import { Injectable, Logger } from '@nestjs/common';
import { HealthCheckError, HealthIndicator, HealthIndicatorResult } from '@nestjs/terminus';
import { PrismaService } from './prisma.service';

@Injectable()
export class DatabaseHealthIndicator extends HealthIndicator {
  private readonly logger = new Logger(DatabaseHealthIndicator.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async isHealthy(key = 'database'): Promise<HealthIndicatorResult> {
    try {
      // 1. Basic connectivity (SELECT 1)
      const { ok, latencyMs } = await this.prisma.healthCheck();
      if (!ok) throw new Error('Database connection failed');

      // 2. Connection pool status
      const poolStatus = await this.getPoolStatus();

      // 3. Replication lag (if replica configured)
      const replicationLag = await this.getReplicationLag();

      // 4. Active queries count
      const activeQueries = await this.getActiveQueriesCount();

      // Health thresholds
      if (latencyMs > 500) {
        this.logger.warn(`Database latency high: ${latencyMs}ms`);
      }
      if (replicationLag !== null && replicationLag > 30) {
        throw new Error(`Replication lag critical: ${replicationLag}s`);
      }

      return this.getStatus(key, true, {
        latencyMs,
        activeQueries,
        replicationLagSeconds: replicationLag,
        ...poolStatus,
      });
    } catch (err: any) {
      throw new HealthCheckError(
        `Database health check failed: ${err.message}`,
        this.getStatus(key, false, { error: err.message }),
      );
    }
  }

  private async getPoolStatus() {
    try {
      const result = await this.prisma.$queryRaw<any[]>`
        SELECT
          count(*) FILTER (WHERE state = 'active') AS active,
          count(*) FILTER (WHERE state = 'idle') AS idle,
          count(*) FILTER (WHERE state = 'idle in transaction') AS idle_in_transaction,
          count(*) AS total
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid != pg_backend_pid()
      `;
      return {
        connectionsActive: Number(result[0]?.active ?? 0),
        connectionsIdle: Number(result[0]?.idle ?? 0),
        connectionsIdleInTx: Number(result[0]?.idle_in_transaction ?? 0),
        connectionsTotal: Number(result[0]?.total ?? 0),
      };
    } catch {
      return {};
    }
  }

  private async getReplicationLag(): Promise<number | null> {
    try {
      const result = await this.prisma.$queryRaw<any[]>`
        SELECT
          CASE WHEN pg_is_in_recovery()
            THEN EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))
            ELSE NULL
          END AS lag_seconds
      `;
      return result[0]?.lag_seconds ?? null;
    } catch {
      return null;
    }
  }

  private async getActiveQueriesCount(): Promise<number> {
    try {
      const result = await this.prisma.$queryRaw<any[]>`
        SELECT count(*) AS count
        FROM pg_stat_activity
        WHERE state = 'active'
          AND datname = current_database()
          AND pid != pg_backend_pid()
          AND query NOT LIKE '%pg_stat_activity%'
      `;
      return Number(result[0]?.count ?? 0);
    } catch {
      return 0;
    }
  }
}
```

---

## 20. Monitoring & Alerting — postgres_exporter

```yaml
# docker-compose.yml addition

  postgres-exporter:
    image: prometheuscommunity/postgres-exporter:v0.15.0
    ports:
      - "9187:9187"
    environment:
      DATA_SOURCE_NAME: "postgresql://mcp_readonly:${DB_READONLY_PASS}@postgres:5432/mcp_prod?sslmode=disable"
    depends_on:
      - postgres
```

```
PROMETHEUS METRICS (from postgres_exporter):

Performance:
├─ pg_stat_database_tup_returned       — rows returned by queries
├─ pg_stat_database_tup_fetched        — rows fetched (index/seq scan)
├─ pg_stat_database_tup_inserted       — rows inserted
├─ pg_stat_database_tup_updated        — rows updated
├─ pg_stat_database_tup_deleted        — rows deleted
├─ pg_stat_database_xact_commit        — committed transactions
├─ pg_stat_database_xact_rollback      — rolled back transactions
├─ pg_stat_database_blk_read_time      — block read time (ms)
├─ pg_stat_database_blk_hit_time       — block hit time (ms)
└─ pg_stat_statements metrics          — per-query stats (via custom query)

Connections:
├─ pg_stat_activity_count{state}       — connections by state (active/idle/etc.)
├─ pg_stat_database_numbackends        — connections per database
├─ pg_settings{name="max_connections"} — max allowed
└─ UTILIZATION = numbackends / max_connections

Replication:
├─ pg_stat_replication_pg_wal_lsn_diff — replication lag in bytes
├─ pg_replication_lag_seconds          — custom metric (lag in seconds)
└─ pg_stat_replication_state           — streaming/catchup

Table health:
├─ pg_stat_user_tables_n_live_tup      — live rows per table
├─ pg_stat_user_tables_n_dead_tup      — dead rows per table
├─ pg_stat_user_tables_last_vacuum     — last vacuum timestamp
├─ pg_stat_user_tables_last_analyze    — last analyze timestamp
├─ pg_stat_user_tables_seq_scan        — sequential scans (may need index)
├─ pg_stat_user_tables_idx_scan        — index scans
└─ BLOAT RATIO = dead / (live + dead)

APPLICATION-LEVEL METRICS (from PrismaService):
├─ prisma_query_duration_seconds{model, operation}
├─ prisma_query_errors_total{model, operation, code}
├─ prisma_pool_active_connections
└─ prisma_slow_queries_total{model}

GRAFANA DASHBOARD (7 rows):

Row 1: Overview
├─ Transactions/sec (commit rate)
├─ Query duration (p50, p95, p99) — from prisma metrics
├─ Connection utilization (%) — gauge
└─ Deadlocks — stat (should be 0)

Row 2: Connections
├─ Connections by state (active, idle, idle in transaction) — stacked area
├─ Max connections vs. current — gauge
├─ PgBouncer pool utilization — time series
└─ Connection wait time — histogram

Row 3: Table Stats
├─ Table size (top 10) — bar
├─ Row count (top 10) — bar
├─ Dead tuple ratio (top 10) — bar (alert if >20%)
├─ Sequential scans (top 10) — bar (alert if high on large table)

Row 4: Query Performance
├─ Top 10 queries by total time (from pg_stat_statements) — table
├─ Top 10 queries by calls — table
├─ Slow queries (>100ms) — time series
└─ Query cache hit ratio — gauge (should be >99%)

Row 5: Replication
├─ Replication lag (seconds) — time series
├─ WAL write position — time series
├─ Replica status — state timeline
└─ Cross-region backup age — stat

Row 6: Storage
├─ Database size — time series
├─ Table sizes (top 10) — bar
├─ Index sizes (top 10) — bar
└─ WAL size — time series

Row 7: Vacuum & Maintenance
├─ Last vacuum per table — table
├─ Last analyze per table — table
├─ Autovacuum workers active — gauge
└─ Bloat percentage (top 10 tables) — bar

ALERTS:
├─ Connection utilization > 70% → WARN
├─ Connection utilization > 85% → CRITICAL
├─ Replication lag > 5s → WARN
├─ Replication lag > 30s → CRITICAL
├─ Deadlocks > 0 in 5min → WARN
├─ Dead tuple ratio > 20% on any table → WARN (vacuum not keeping up)
├─ Sequential scan on table > 10K rows → WARN (missing index)
├─ Query cache hit ratio < 95% → WARN (shared_buffers too small)
├─ prisma_query_duration_seconds p99 > 500ms → WARN
├─ prisma_query_errors_total rate > 10/min → CRITICAL
├─ Database size growth > 10%/day → WARN (unexpected growth)
└─ Last backup > 25 hours → CRITICAL (backup missed)
```

---

## 21. PostgreSQL Extensions

```sql
-- Migration: 00_create_extensions.sql (runs before all other migrations)

-- Query performance monitoring
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Database-level audit logging
CREATE EXTENSION IF NOT EXISTS pgaudit;

-- Cryptographic functions (for future column-level encryption)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Trigram matching for text search (audit log search, user search)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- UUID generation (backup for Prisma's cuid())
-- gen_random_uuid() is built-in since PG 13 — no extension needed
```

```
EXTENSION DETAILS:

pg_stat_statements:
├─ Purpose: track all SQL queries with execution stats
├─ Config: pg_stat_statements.max = 10000, track = top
├─ Access: SELECT on pg_stat_statements view
├─ Used by: postgres_exporter, slow query dashboard
└─ Reset: SELECT pg_stat_statements_reset() (monthly, after baseline)

pgAudit:
├─ Purpose: PostgreSQL-level audit logging (DDL + DML)
├─ Config: pgaudit.log = 'ddl, role' (log schema changes + role changes)
│  NOT: 'all' (too noisy — application audit handles DML)
├─ Output: PostgreSQL server log (parsed by log aggregator)
├─ Used for: SOC 2 evidence (who changed the schema? who modified roles?)
├─ Separate from: application-level AuditLog (who did what in the app)
└─ Why both: app audit = user actions; pgAudit = infrastructure actions

LOCAL IMPLEMENTATION NOTE (2026-10-30):
├─ pgAudit is preloaded and enabled for DDL,ROLE in the local PostgreSQL 17
│  container; Docker JSON log rotation bounds local retention.
├─ Credential-bearing CREATE/ALTER ROLE reconciliation runs in sessions with
│  pgAudit and statement logging disabled, including after restarts when the
│  persisted global pgAudit setting is active.
├─ Local exporter uses a dedicated pg_monitor-only login; its password is
│  required from the untracked backend/.env file.
└─ Central audit-log collection, retention/review ownership, and production
   role/migration separation remain deployment work (B00.12/B00.15).

pg_trgm:
├─ Purpose: trigram-based text search (fuzzy matching)
├─ Used for: user search (Platform Admin), audit log search
├─ Index: CREATE INDEX idx_users_name_trgm ON users USING GIN (name gin_trgm_ops);
├─ Query: SELECT * FROM users WHERE name ILIKE '%search%' (uses GIN index)
└─ Without pg_trgm: ILIKE '%search%' = sequential scan on large tables

pgcrypto:
├─ Purpose: column-level encryption (Enterprise tier, future)
├─ Functions: pgp_sym_encrypt(), pgp_sym_decrypt()
├─ Used for: encrypting sensitive fields at the database level
├─ NOT USED YET: application-level AES-256-GCM via EncryptionService is sufficient
└─ Reserved: for Enterprise customers requiring DB-level encryption
```

---

## 22. Schema Documentation & ERD Generation

```
AUTOMATED ERD GENERATION:

Tool: prisma-erd-generator (dev dependency)

// schema.prisma addition:
generator erd {
  provider    = "prisma-erd-generator"
  output      = "./docs/erd.svg"
  theme       = "default"
  tableOnly   = false  // Include fields
  includeRelationFromFields = true
}

// Generate: npx prisma generate
// Output: docs/erd.svg (full entity-relationship diagram)

// For large schemas (62 models): generate per-domain:
generator erd_auth {
  provider = "prisma-erd-generator"
  output   = "./docs/erd-auth.svg"
  // Filter via prisma-erd-generator include option
}

SCHEMA DOCUMENTATION:

npx prisma-docs-generator
├─ Generates HTML documentation from schema.prisma
├─ Includes: models, fields, types, relations, indexes
├─ Serves at: localhost:5858 (dev only)
└─ Output: docs/prisma-docs/

DATA DICTIONARY (manual, maintained alongside schema):

// docs/data-dictionary.md — auto-generated header + manual descriptions
// Generated by: custom script that parses schema.prisma

Table: organizations
├─ id (String, PK): CUID, globally unique
├─ name (String): Display name, 1-100 chars
├─ slug (String, unique): URL-friendly identifier, lowercase, 3-50 chars
├─ plan (OrgPlan): Current billing plan, default FREE
├─ status (OrgStatus): Lifecycle state, default ACTIVE
├─ stripeCustomerId (String?): Stripe customer ID, set after first billing interaction
├─ dataRegion (String?): Data residency preference (Phase 1: stored but not enforced)
├─ deletedAt (DateTime?): Soft delete timestamp, null = active
├─ createdAt (DateTime): Auto-set on creation
└─ updatedAt (DateTime): Auto-set on update

CI VALIDATION:

# .github/workflows/database.yml
- name: Generate ERD
  run: npx prisma generate  # Triggers ERD generator
  # Fails if schema has errors

- name: Check schema documentation is up to date
  run: |
    npx prisma generate
    git diff --exit-code docs/erd.svg
    # Fails if ERD changed but wasn't committed
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  DATABASE OPERATIONS — THE PERSISTENT FOUNDATION                    │
│                                                                      │
│  Auth (4 modules):                                                   │
│  ├─ PrismaService for: User, UserCredential, OAuthAccount, MfaDevice│
│  ├─ RLS on: sessions, api_keys                                     │
│  ├─ Soft delete on: User                                            │
│  └─ Transaction: org registration (user + membership + credential)  │
│                                                                      │
│  Multi-Tenancy (5 modules):                                         │
│  ├─ PrismaService for: Organization, Membership, Invitation        │
│  ├─ RLS on: all tenant-scoped tables (34 total)                    │
│  ├─ Soft delete on: Organization                                    │
│  ├─ Platform admin: SET LOCAL ROLE mcp_platform_admin               │
│  └─ Read replica: analytics queries, tenant search                  │
│                                                                      │
│  Billing (4 modules):                                                │
│  ├─ PrismaService for: Subscription, Invoice, PaymentMethod, etc.  │
│  ├─ RLS on: subscriptions, invoices, payment_methods, checkout      │
│  ├─ Transaction: plan change (subscription + entitlements + cache)  │
│  └─ Seed: billing catalog (products, prices, entitlements)          │
│                                                                      │
│  Data Isolation & Tools:                                             │
│  ├─ PrismaService for: BackendService, McpTool, McpToolVersion     │
│  ├─ RLS on: all tool tables (original 14)                          │
│  ├─ Soft delete on: BackendService, McpTool                        │
│  └─ Transaction: tool creation (tool + version + publication)       │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ PrismaService + raw SQL for: partitioned audit_logs table      │
│  ├─ Partition management: BullMQ job creates/drops partitions      │
│  ├─ Hash chain: moved from Redis to AuditHashChain PG table        │
│  └─ Read replica: audit log search (large dataset queries)          │
│                                                                      │
│  Compliance:                                                         │
│  ├─ PrismaService for: ConsentRecord (immutable), DsarRequest, etc.│
│  ├─ Hard delete: DSAR ERASURE (actual row deletion, not soft delete)│
│  ├─ Seed: consent versions, data classifications, ROPA, sub-processors│
│  └─ Read replica: PII scan, compliance dashboard queries            │
│                                                                      │
│  Webhook / IP / Settings / Onboarding:                              │
│  ├─ PrismaService for: all models in these modules                 │
│  ├─ RLS on: all tenant-scoped tables                               │
│  └─ Standard CRUD (no special patterns)                             │
│                                                                      │
│  Observability:                                                      │
│  ├─ postgres_exporter → Prometheus → Grafana dashboard             │
│  ├─ pg_stat_statements → slow query dashboard                      │
│  └─ pgAudit → infrastructure audit trail                           │
│                                                                      │
│  Redis Operations:                                                   │
│  ├─ CacheService.invalidateOrg() called after write operations     │
│  ├─ PubSubService notifies other pods after DB writes              │
│  └─ BullMQ jobs use PrismaService for DB operations                │
│                                                                      │
│  CI/CD Pipeline:                                                     │
│  ├─ prisma migrate deploy (in CI, via mcp_migrator user)           │
│  ├─ prisma migrate diff (schema drift detection)                   │
│  ├─ prisma validate (schema syntax check)                          │
│  ├─ prisma generate (client + ERD generation)                      │
│  └─ Seed runner (env-specific, idempotent)                         │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

```
src/database/
├── database.module.ts                    # @Global module: PrismaService + ReadReplica + Health
├── prisma.service.ts                     # Primary PrismaClient (RLS, soft delete, metrics)
├── read-replica-prisma.service.ts        # Read replica PrismaClient (analytics, export)
├── database.health.ts                    # Health indicator (PING + pool + replication + queries)
├── migration.service.ts                  # Migration helpers (batch updates, lock timeout)
├── seed.service.ts                       # Seed runner (env-specific, ordered, idempotent)
├── extensions/
│   ├── rls.extension.ts                  # RLS context extension (SET LOCAL app.current_org_id)
│   ├── soft-delete.extension.ts          # Soft delete extension (deletedAt filter)
│   ├── metrics.extension.ts              # Query duration metrics extension
│   └── n-plus-one-detector.extension.ts  # N+1 detector (development only)
├── seed/
│   ├── runner.ts                         # Main seed orchestrator
│   ├── billing-catalog.seed.ts           # Products, prices, entitlements
│   ├── consent-versions.seed.ts          # Initial ToS v1, PP v1
│   ├── data-classifications.seed.ts      # 18 field classifications
│   ├── ropa-entries.seed.ts              # 14 processing activities
│   ├── sub-processors.seed.ts            # 5 initial sub-processors
│   ├── dev-platform-admin.seed.ts        # Dev platform admin user
│   ├── dev-test-org.seed.ts              # Dev test organization
│   └── dev-sample-tools.seed.ts          # Dev sample MCP tools
└── constants.ts                          # Statement timeouts, pool sizes, batch sizes

prisma/
├── schema.prisma                         # 62 models, 22 enums, all relations + indexes
├── migrations/                           # Prisma-managed migration files
│   ├── 00_create_extensions/             # pg_stat_statements, pgAudit, pg_trgm, pgcrypto
│   ├── 01_create_enums/                  # All 22 enums
│   ├── 02_create_organizations/          # Organization table
│   ├── ...                               # (52 migration folders total)
│   ├── 50_enable_rls_all_tables/         # RLS on all 34 tables
│   └── 51_create_indexes/               # All 139 indexes
└── seed.ts                               # Prisma seed entry point (calls runner.ts)

Infrastructure:
├── docker-compose.yml                    # + pgbouncer service, postgres-exporter service
├── pgbouncer.ini                         # PgBouncer configuration
└── docs/
    ├── erd.svg                           # Auto-generated ERD
    └── data-dictionary.md                # Field-level documentation
```

---

## 25. Complete Model Registry (62 Models)

```
DOMAIN: Auth & Identity (14 models)
├─ User                    │ Core user entity, email unique, soft delete
├─ Organization            │ Core org entity, slug unique, soft delete
├─ Membership              │ User ↔ Org (role), @@unique([userId, orgId])
├─ Invitation              │ Email invitations to org
├─ UserCredential          │ Password hash (Argon2id), lockout tracking
├─ OAuthAccount            │ Google/GitHub OAuth links
├─ MfaDevice               │ TOTP/WebAuthn devices
├─ RecoveryCode            │ MFA recovery codes (hashed)
├─ Session                 │ Login sessions (device, IP, expiry)
├─ RefreshToken            │ Opaque refresh tokens (hashed), rotation family
├─ MagicLinkToken          │ Passwordless login tokens
├─ SsoConfiguration        │ SAML SSO per org
├─ ApiKey                  │ Org API keys (SHA-256 hashed)
└─ SigningKey              │ JWT RS256 key pairs (rotation)

DOMAIN: MCP Tools (7 models)
├─ BackendService          │ Tenant backend connections, soft delete
├─ McpTool                 │ MCP tool definitions, soft delete
├─ McpToolVersion          │ Tool schema versions
├─ ToolPublication         │ Published tool versions
├─ ToolAccessPolicy        │ Access control rules per tool
├─ ToolAuditEvent          │ Tool-level audit trail
└─ (PrivacyPolicy/Rule/AllowedField below)

DOMAIN: Privacy (3 models)
├─ PrivacyPolicy           │ Data handling policy per tool/org
├─ PrivacyAllowedField     │ Allowed fields in privacy policy
└─ PrivacyRule             │ Custom privacy rules per org

DOMAIN: RBAC (2 models)
├─ CustomRolePermission    │ Per-org permission overrides
└─ AuthorizationLog        │ Authorization decision log

DOMAIN: Config/Quotas (3 models)
├─ TenantFeatureOverride   │ Feature flag overrides per org
├─ TenantQuotaOverride     │ Quota limit overrides per org
└─ UsageRecord             │ Aggregated usage metrics

DOMAIN: Billing (6 models)
├─ BillingProduct          │ Stripe product mirror
├─ BillingPrice            │ Stripe price mirror
├─ ProductEntitlement      │ Feature/quota entitlements per product
├─ BillingCoupon           │ Stripe coupon mirror
├─ CouponProduct           │ Coupon ↔ Product mapping
└─ (Subscription/Invoice/PaymentMethod/CheckoutSession below)

DOMAIN: Subscription (4 models)
├─ Subscription            │ Active subscription per org
├─ Invoice                 │ Stripe invoice mirror
├─ PaymentMethod           │ Stripe payment method mirror
└─ CheckoutSession         │ Stripe checkout session tracking

DOMAIN: Webhooks (3 models)
├─ WebhookEndpoint         │ Tenant webhook endpoints, soft delete
├─ WebhookDelivery         │ Individual delivery attempts
└─ WebhookDeliveryAttempt  │ Per-attempt status codes, timing

DOMAIN: Audit (2 models)
├─ AuditLog                │ Partitioned by month, 8 indexes
└─ AuthAuditLog            │ Auth-specific audit trail

DOMAIN: IP Security (5 models)
├─ IpAllowlistEntry        │ CIDR allowlist per org
├─ IpBlocklistEntry        │ IP/CIDR blocklist (global + tenant)
├─ LoginEvent              │ Login attempt log (success/fail)
├─ TrustedDevice           │ Device fingerprint trust
└─ TrustedLocation         │ Country/region trust

DOMAIN: Settings (1 model)
└─ UserNotificationPreference │ Per-user notification settings

DOMAIN: Onboarding (2 models)
├─ OnboardingState         │ Wizard + checklist state per org
└─ InvitationLink          │ Shareable join links

DOMAIN: Compliance (8 models)
├─ ConsentVersion          │ Global consent document versions
├─ ConsentRecord           │ Immutable user consent records
├─ DsarRequest             │ Data subject access requests
├─ RetentionPolicy         │ Per-org data retention config
├─ DataClassification      │ Field-level sensitivity labels
├─ PiiScanResult           │ PII scan findings
├─ BreachReport            │ Security breach tracking
├─ DpaRecord               │ Data processing agreements
├─ SubProcessor            │ Sub-processor registry
└─ RopaEntry               │ Records of processing activities

TOTAL: 62 models, 22 enums
```

---

## 26. Complete Index Registry (139 Indexes)

```
INDEX STRATEGY:

TYPE 1: Primary Key (62 — one per model)
├─ All models: @id @default(cuid()) — except composites
└─ Composite PK: AuditLog (id, created_at) — for partitioning

TYPE 2: Unique Constraints (29)
├─ User.email, Organization.slug, UserCredential.userId
├─ RefreshToken.tokenHash, MagicLinkToken.tokenHash, SigningKey.kid
├─ SsoConfiguration.organizationId, CheckoutSession.stripeCheckoutSessionId
├─ OAuthAccount.[provider, providerUserId]
├─ Membership.[userId, organizationId]
├─ TenantFeatureOverride.[organizationId, featureKey]
├─ TenantQuotaOverride.[organizationId, quotaKey]
├─ CustomRolePermission.[organizationId, role, permission]
├─ RetentionPolicy.[organizationId, dataCategory]
├─ DataClassification.[modelName, fieldName]
├─ ConsentVersion.[type, version]
└─ + 12 more across other models

TYPE 3: Lookup Indexes (48 — the performance-critical ones)
├─ AuditLog (8 indexes — most indexed table):
│  [organizationId, createdAt DESC]
│  [actorId, createdAt DESC]
│  [eventType, createdAt DESC]
│  [category, organizationId, createdAt DESC]
│  [severity, organizationId, createdAt DESC]
│  [resourceType, resourceId, createdAt DESC]
│  [requestId]
│  [organizationId, eventType, createdAt DESC]
├─ Session: [userId, revokedAt], [organizationId], [expiresAt]
├─ RefreshToken: [familyId], [userId], [sessionId], [expiresAt]
├─ AuthAuditLog: [userId, createdAt], [eventType, createdAt], [ipAddress]
├─ AuthorizationLog: [userId, createdAt], [organizationId, createdAt]
├─ WebhookDelivery: [endpointId, status], [nextRetryAt], [orgId, createdAt]
├─ LoginEvent: [userId, createdAt], [ipAddress, createdAt], [outcome]
├─ IpBlocklistEntry: [scope, expiresAt], [ip]
├─ CheckoutSession: [organizationId], [status, expiresAt]
├─ DsarRequest: [userId], [status], [dueAt]
├─ ConsentRecord: [userId, type], [consentVersionId]
├─ PiiScanResult: [organizationId, status], [scanRunId]
└─ + ~12 more standard orgId/createdAt patterns

TYPE 4: GIN Indexes (3 — for JSONB and text search)
├─ AuditLog.metadata (GIN) — JSONB query
├─ User.name (GIN, gin_trgm_ops) — fuzzy text search
└─ AuditLog.changes (GIN) — JSONB query

TYPE 5: Partial Indexes (2 — conditional)
├─ Session: WHERE revokedAt IS NULL (active sessions only)
└─ IpBlocklistEntry: WHERE expiresAt IS NULL OR expiresAt > NOW() (active blocks)

INDEX CREATION RULES:
├─ Use CREATE INDEX CONCURRENTLY for production tables (no lock)
├─ Composite indexes: most selective column first
├─ Include createdAt DESC in time-series lookups
├─ Partial indexes for hot-path queries that filter by status
├─ GIN indexes for JSONB fields and trigram search
├─ Verify with EXPLAIN ANALYZE: index scan, not seq scan
├─ Monitor: pg_stat_user_indexes for unused indexes (drop after 90 days unused)
└─ Max indexes per table: ~8 (each index = write overhead)
```

---

## 27. Security Considerations

```
□ Connection Security:
│  ├─ sslmode=require for production connections
│  ├─ TLS 1.2+ between app and database
│  ├─ TLS between PgBouncer and PostgreSQL
│  ├─ Database in private subnet (no public IP)
│  └─ Security group: allow inbound 5432 only from app pods + PgBouncer

□ Authentication:
│  ├─ 4 database users with least-privilege access
│  ├─ mcp_app: DML only (no DDL)
│  ├─ mcp_migrator: DDL + DML (CI only)
│  ├─ mcp_readonly: SELECT only (read replica)
│  ├─ mcp_platform_admin: BYPASSRLS (NOLOGIN, SET LOCAL ROLE only)
│  ├─ Passwords in Secrets Manager (never hardcoded)
│  └─ Quarterly password rotation

□ Row-Level Security:
│  ├─ 34 tables with RLS enabled + FORCE ROW LEVEL SECURITY
│  ├─ Uniform policy: org_id = current_setting('app.current_org_id')
│  ├─ Platform admin bypass via SET LOCAL ROLE (transaction-scoped)
│  ├─ SET LOCAL resets on transaction end (no state leakage)
│  └─ PgBouncer transaction mode ensures isolation

□ Query Safety:
│  ├─ Prisma parameterized queries (no SQL injection)
│  ├─ $queryRaw with tagged templates (not string concatenation)
│  ├─ $queryRawUnsafe: blocked by semgrep rule (Security Hardening plan)
│  ├─ forbidNonWhitelisted: true (no extra fields in queries)
│  └─ Statement timeout: 15-60s per plan tier

□ Audit:
│  ├─ pgAudit: logs DDL and role changes at database level
│  ├─ AuditLog: application-level audit for user actions
│  └─ Both: required for SOC 2 compliance

□ Data Protection:
│  ├─ Encryption at rest: AES-256 (AWS RDS)
│  ├─ Encryption in transit: TLS (sslmode=require)
│  ├─ Application encryption: AES-256-GCM (EncryptionService)
│  ├─ PII redaction in logs: password hashes, tokens never logged
│  ├─ Soft delete: 30-day grace before hard delete
│  └─ Backup encryption: AES-256 (AWS-managed key)
```

---

## 28. Testing Strategy

```
UNIT TESTS (~25 tests):

PrismaService:
├─ onModuleInit: connects successfully
├─ onModuleDestroy: disconnects gracefully
├─ healthCheck: returns latency
├─ Slow query logging: logs queries >100ms

Prisma Extensions:
├─ Soft delete: delete → sets deletedAt
├─ Soft delete: findMany → excludes deletedAt != null
├─ Soft delete: count → excludes soft-deleted
├─ Soft delete: non-soft-delete model → real delete
├─ RLS: sets app.current_org_id in transaction
├─ RLS: no orgId → no SET LOCAL
├─ Metrics: query duration recorded in histogram
├─ N+1 detector: warns on 5+ same-model queries in 100ms

SeedService:
├─ Filters seeds by environment
├─ Runs seeds in order
├─ Idempotent: running twice = same result

DatabaseHealthIndicator:
├─ Healthy: returns pool stats + latency
├─ Unhealthy: returns error when connection fails
├─ Replication lag: returns lag_seconds (or null if primary)

INTEGRATION TESTS (~15 tests):
├─ Full CRUD cycle with RLS (set orgId, verify isolation)
├─ Soft delete: record hidden from findMany, visible in raw query
├─ Hard delete: batch cleanup removes old soft-deleted records
├─ Transaction: multi-model write commits atomically
├─ Transaction: failure rolls back all changes
├─ PgBouncer: SET LOCAL works in transaction mode
├─ Read replica: query executes on replica (verify via pg_is_in_recovery())
├─ Migration: prisma migrate deploy on test database
├─ Seed: all seeds run without error on clean database
├─ Deadlock: concurrent updates don't deadlock (or retry successfully)
├─ Statement timeout: query exceeding limit returns error
├─ Partition: audit log written to correct monthly partition
├─ Index: EXPLAIN ANALYZE confirms index usage on critical queries
├─ pg_stat_statements: extension active and recording
└─ Pool exhaustion: graceful error when pool is full

PERFORMANCE TESTS (~5 scenarios):
├─ 100 concurrent queries on same org (RLS performance)
├─ Bulk insert: 10,000 audit log entries (partition routing)
├─ Full table scan prevention: EXPLAIN on all major queries
├─ Connection pool: 200 concurrent connections through PgBouncer
└─ Soft delete filter: verify index usage on deletedAt IS NULL
```

---

## 29. Execution Order

### Phase P1 — Core DatabaseModule (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | PrismaService: connection lifecycle, slow query logging, health method | 3h | — |
| P1.2 | RLS extension (Prisma client extension with AsyncLocalStorage) | 3h | P1.1 |
| P1.3 | Soft delete extension (delete → updateDeletedAt, findMany filter) | 2h | P1.1 |
| P1.4 | Metrics extension (query duration histogram by model/operation) | 1h | P1.1 |
| P1.5 | N+1 detector extension (development only) | 1h | P1.1 |
| P1.6 | DatabaseModule: @Global, providers, exports | 1h | P1.1-P1.4 |
| P1.7 | DatabaseHealthIndicator (PING + pool + replication + queries) | 2h | P1.1 |
| P1.8 | Unit tests: PrismaService + all extensions + health | 3h | P1.1-P1.7 |

### Phase P2 — Migrations & Seeding (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | PostgreSQL extensions migration (pg_stat_statements, pgAudit, pg_trgm) | 1h | — |
| P2.2 | DB roles migration (mcp_app, mcp_migrator, mcp_readonly, mcp_platform_admin) | 1.5h | P2.1 |
| P2.3 | Prisma schema: consolidate all 62 models + 22 enums into schema.prisma | 4h | — |
| P2.4 | Migration ordering: generate 52 migration files in dependency order | 3h | P2.3 |
| P2.5 | RLS migration: policies for all 34 tenant-scoped tables | 2h | P2.4 |
| P2.6 | Index migration: all 139 indexes (CONCURRENTLY where applicable) | 2h | P2.4 |
| P2.7 | Audit log partitioning: initial 3 monthly partitions | 1h | P2.4 |
| P2.8 | Seed orchestrator: runner.ts with env-specific ordering | 2h | P2.4 |
| P2.9 | Seed data: all 8 seed modules (billing, consent, classifications, etc.) | 3h | P2.8 |
| P2.10 | CI pipeline: migrate deploy + validate + generate + drift detection | 2h | P2.4 |

### Phase P3 — Connection Pooling & Replica (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | PgBouncer: Docker Compose service + pgbouncer.ini | 2h | P1.1 |
| P3.2 | PgBouncer: verify SET LOCAL works, test with Prisma ?pgbouncer=true | 1h | P3.1 |
| P3.3 | ReadReplicaPrismaService: replica client with fallback to primary | 1.5h | P1.1 |
| P3.4 | Integration: route analytics/export queries to read replica | 1.5h | P3.3 |
| P3.5 | Vacuum tuning: per-table autovacuum config for hot tables | 1h | P2.4 |
| P3.6 | Expired record cleanup: BullMQ jobs for 7 tables | 2h | P2.4 |

### Phase P4 — Monitoring & Operations (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | postgres_exporter: Docker Compose service + Prometheus scrape config | 1h | — |
| P4.2 | Grafana database dashboard (7 rows, ~25 panels) | 3h | P4.1 |
| P4.3 | Alerting rules: connections, replication, deadlocks, bloat, backup | 1.5h | P4.1 |
| P4.4 | pg_stat_statements dashboard: top queries panel | 1h | P2.1 |
| P4.5 | Backup testing: restore drill runbook + monthly schedule | 1h | — |
| P4.6 | Schema documentation: prisma-erd-generator + data dictionary | 1.5h | P2.3 |

### Phase P5 — Testing & Hardening (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Integration tests: RLS isolation, soft delete, transactions, deadlocks | 4h | All |
| P5.2 | Performance tests: concurrent RLS queries, bulk insert, pool exhaustion | 2h | P3.1 |
| P5.3 | EXPLAIN verification: confirm index usage on all critical query paths | 2h | P2.6 |
| P5.4 | Deadlock test: concurrent updates with retry logic | 1h | P1.2 |
| P5.5 | End-to-end: full migration → seed → application start → query | 1h | All |

### Total Estimated Effort: ~68 hours (~8.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@prisma/client` | `^6.x` | Prisma ORM client | ❌ NEW (planned, not installed) |
| `prisma` | `^6.x` | Prisma CLI (dev) | ❌ NEW (planned, not installed) |
| `@nestjs/terminus` | `^11.x` | Health checks | ✅ |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ (Observability plan) |
| `@nestjs/schedule` | `^4.x` | Cron for cleanup jobs | ✅ |
| `prisma-erd-generator` | `^2.x` | ERD generation (dev) | ❌ NEW |

New npm dependencies: **3** — `@prisma/client` (ORM), `prisma` (CLI, devDependency), `prisma-erd-generator` (devDependency).

External tools: `postgres_exporter` (Docker image), `PgBouncer` (Docker image).

PostgreSQL extensions: `pg_stat_statements`, `pgAudit`, `pg_trgm`, `pgcrypto`.

---

> **This module is the persistent foundation.** Every record in the system — users, orgs, tools, subscriptions, audit entries, consent records — lives in PostgreSQL through Prisma. Without this module, nothing persists.

> **62 models, 139 indexes, 34 RLS-protected tables, 52 migrations.** The schema is large but the patterns are uniform: every tenant-scoped table has RLS, every time-series table has `[orgId, createdAt DESC]` indexes, every soft-delete model has the same extension behavior.

> **PgBouncer is the scaling unlock.** Without it, 8 pods × 20 connections = 160 connections (exceeds PostgreSQL default). With it, 1000 client connections multiplex through 100 server connections. SET LOCAL + transaction mode = safe RLS with efficient pooling.

> **The soft delete extension is the pattern multiplier.** Instead of each module implementing `WHERE deletedAt IS NULL` on every query, one Prisma extension handles it for all 5 soft-delete models. One place to change, one place to test, one place to audit.

> **3 new npm dependencies. The rest is PostgreSQL + Prisma configuration.** The database layer is mostly SQL migrations, server tuning, and Prisma extensions — not heavy libraries. PgBouncer and postgres_exporter run as Docker services alongside the application.
