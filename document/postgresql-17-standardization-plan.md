# PostgreSQL 17 Standardization — The Database Version Contract

## Execution amendment — 2026-10-26

- **Plan ID / stage:** PG / A.
- **Required completed gates:** SCAF. Dependencies refer to delivered interfaces listed in [modules.md](modules.md), not completed future catalogues.
- **Scope owner:** This plan sets the PostgreSQL version contract (17), the required extension set, the tuning values, the connection-pooling constraints, the backup toolchain version alignment, and the monitoring surface. It does not own the running compose service, the Prisma schema, migrations, or the backup execution — those belong to [SCAF](project-scaffolding-bootstrap-plan.md), [DB](database-operations-plan.md), [CI](devops-deployment-pipeline-plan.md) and [OBS](observability-stack-plan.md).
- **Fresh-start baseline:** No `compose.yaml`, no running PostgreSQL, no Prisma schema, no migrations, no `.env`, no monitoring config exists in the repository as of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)). This plan is a target contract that SCAF, CI, DB and OBS honor when they produce the running stack. There is no live-service upgrade.
- **No-code rule:** This plan contains zero lines of TypeScript, SQL, YAML, Prisma schema, JSON, or shell. All implementation detail is expressed as prose, attribute tables, decision tables, metric tables, and ASCII diagrams per the 2026-10-26 memory rule.
- **Correction:** The pre-2026-10-26 version of this plan assumed the compose file already ran `postgres:17` and framed the gap as "update plans that reference PostgreSQL 16." That premise is gone; the plan is now the forward contract.
- **Acceptance gate:** The compose service produced by SCAF/DB runs the pinned PostgreSQL 17 image declared below; the Prisma client installed by SCAF supports PostgreSQL 17 at the pinned version; the extensions listed in the required set are present on fresh install; the tuning values declared below are applied via the configured mechanism; the CI test database pins the same major version; the backup/restore toolchain version matches the server major version; `pg_stat_io` is exposed to the monitoring plan.
- **Recovery gate:** Follow the rollout, rollback, test and migration gates in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture the verifying commit, the CI run that validated the extension set, the first migration run, and the recovery evidence (restore-from-snapshot drill) before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede any sentence below that reads as if a running Postgres instance already existed. Where the body describes "the compose service" or "the running database," read that as "the compose service and running database that SCAF and DB produce from this plan's contract."

---

> **Status:** Plan — not yet implemented.
> **Last updated:** 2026-10-26.
> **Scope:** Establish PostgreSQL 17 as the one database version used across local development, CI test runs, staging and production. Define the required extension set, the production tuning values, the connection-pooling constraints (PgBouncer transaction mode), the backup/restore toolchain alignment, and the monitoring surface. Specify how downstream plans (data model owners) must honor PostgreSQL 17-specific features (JSONB improvements, `MERGE` behavior, `pg_stat_io`, logical replication slot failover) and avoid patterns deprecated by PG17.
> **Not in scope:** The compose file itself (owned by SCAF/DB), the Prisma schema (owned by individual model-owner plans), RLS policy syntax (owned by [TENANT](multi-tenancy-infrastructure-gap-plan.md) and [RLS](rls-automated-query-scoping-plan.md)), migration pipelines (owned by DB and CI), backup execution (owned by DB), monitoring collection (owned by OBS).
> **Depends on:** [SCAF](project-scaffolding-bootstrap-plan.md) must have produced the bootable NestJS skeleton and the empty compose file skeleton before this plan's contract can be applied.
> **Consumed by:** DB, SCAF, CI, OBS, [TENANT](multi-tenancy-infrastructure-gap-plan.md), [RLS](rls-automated-query-scoping-plan.md), [AUDIT](audit-log-activity-trail-plan.md), [SEARCH](search-filtering-plan.md), [REDIS Operations](redis-operations-plan.md) (for shared concerns around pg-redis coordination), and every plan that owns at least one table.
> **Tech stack:** PostgreSQL 17 (exact minor pinned by SCAF/DB), Prisma Client 6.8+ matched to the Prisma 6.8+ CLI, PgBouncer 1.23+ in transaction-pool mode (configuration owned by DB), `postgres_exporter` version matched to PostgreSQL 17 (owned by OBS), `pg_dump`/`pg_restore` of the same major version as the server. All exact pins land in SCAF's package manifest and the DB plan's deployment manifests.

---

## Table of Contents

1. Why This Plan Exists
2. Architecture Overview — PostgreSQL 17 as the Version Contract
3. Design Decisions — Why PG17 Over PG16
4. PG17 Features Mapped to Consumer Plans
5. Prisma 6 Compatibility with PG17
6. Row-Level Security on PostgreSQL 17
7. Compose Postgres Service Contract
8. Docker Image Selection
9. Production Tuning Values
10. PgBouncer Compatibility
11. Development, CI and Production Alignment
12. Required Extension Registry
13. Index Strategy on PG17
14. Partitioning on PG17
15. JSONB Operations on PG17
16. Backup and Recovery Toolchain Alignment
17. Monitoring — `pg_stat_io` and Related Views
18. Security Hardening on PG17
19. Connection-Pool Architecture
20. Data Types and Schema Conventions
21. Query Performance on PG17
22. Cross-Plan Update Registry (Historical)
23. Replication and High Availability
24. NestJS and Prisma Integration Contract
25. CI/CD Database Testing
26. Environment Variables and Configuration Keys
27. Security Considerations
28. Testing Strategy
29. Execution Order

---

## 1. Why This Plan Exists

The MCP SaaS targets a single relational database as the system of record. All tenant-scoped business data, the audit trail, billing records, settings, files metadata, and the catalogue of registered backend services and tools live in that one database. The schema is designed with Row-Level Security and server-side policies that assume specific PostgreSQL behaviors — the exact minor version matters because policy semantics, operator classes, JSON path operations, index-only scans, logical replication, and the `MERGE` command all evolved between major versions.

The pre-reset audit of the 34 planning documents found that PostgreSQL 16 was named across the plans while the compose service that previously existed named PostgreSQL 17. The 2026-10-26 fresh-start reset deleted the compose service, the Prisma schema, and every other artifact under `mcp/` except the plans themselves. The database version is therefore no longer "whatever the compose file happens to use"; it is a contract this plan has to publish before SCAF, DB and CI write the files that honor it.

Three concrete risks motivate publishing the contract now, before implementation starts:

- A later maintenance change (image bump, CI matrix change, staging-vs-prod drift) that silently moves the server off PG17 would invalidate RLS policy assumptions and the connection-pool behavior that TENANT and DB rely on.
- A data model owner (TOOL, BACK, PII, AUDIT, SET, FILE, SUB, QUOTA, etc.) that writes a migration using a PG17-only feature (incremental sort improvement, `MERGE` enhancements, improved JSONB path operations) must know in advance that the feature is available.
- A monitoring plan that queries `pg_stat_io` must know the view exists; a plan that assumes `pg_stat_io` is unavailable will miss a native per-I/O-category metric and reinvent the measurement.

ASCII picture of the dependency fan-out — every consumer plan reads this contract, and every artifact that materializes the running database honors it:

```
                     ┌──────────────────────────────────────┐
                     │ postgresql-17-standardization-plan   │
                     │  (this plan — version contract)      │
                     └──────────────┬───────────────────────┘
                                    │ publishes
            ┌───────────────────────┼───────────────────────────┐
            │                       │                           │
            ▼                       ▼                           ▼
      ┌───────────┐           ┌──────────┐               ┌──────────┐
      │   SCAF    │           │    DB    │               │    CI    │
      │  compose  │           │ migrator │               │  test db │
      │  skeleton │           │  backups │               │  pin PG  │
      └─────┬─────┘           └────┬─────┘               └────┬─────┘
            │                      │                          │
            └──────────┬───────────┴──────────────────────────┘
                       │ delivers running PG17 instance
                       ▼
                ┌──────────────┐
                │  PostgreSQL  │
                │   version 17 │
                └──────┬───────┘
                       │ queried by
    ┌──────────────────┼──────────────────┬───────────────┐
    ▼                  ▼                  ▼               ▼
┌────────┐       ┌──────────┐       ┌─────────┐     ┌─────────┐
│ TENANT │       │   AUDIT  │       │  TOOL   │     │  OBS    │
│  RLS   │       │  tables  │       │  BACK   │     │ metrics │
│        │       │          │       │  PII    │     │         │
└────────┘       └──────────┘       └─────────┘     └─────────┘
```

The plan therefore has one job: publish the specific choices (version, extensions, tuning, pooling, backup, monitoring) so that every artifact and every downstream plan can reference one source rather than drift.

## 2. Architecture Overview — PostgreSQL 17 as the Version Contract

PostgreSQL 17 sits at the single lowest layer of the stateful stack. All domain tables, all audit tables, and all system-of-record data live inside it. Caching (Redis), background jobs (BullMQ on Redis), observability storage (Prometheus TSDB, Loki, Tempo), and object storage (S3-compatible, planned in the FILE plan) are separate; this plan does not define them.

Between the application and PostgreSQL sits PgBouncer in transaction-pool mode (configured by DB). The application connects to PgBouncer; PgBouncer multiplexes a bounded pool of real PostgreSQL connections. The transaction-pool mode is the only tested mode for this project because it allows a large number of client connections to share a small number of backend server connections and because `SET LOCAL` (used by the TENANT plan to parameterize `app.tenant_id` for RLS) is bounded to the current transaction and therefore safe under transaction pooling.

A single logical database (`mcp` or similar — the exact name is set by SCAF/DB) holds all production data. A separate database is used by the CI test harness. A separate database is used in staging. Separate PostgreSQL instances host production and non-production; the version pin applies to all of them.

Within the database, schemas are kept flat (`public` by default plus whatever the extension plan designates). The RLS plan governs how tenant isolation is enforced per table. The migration pipeline (DB plan) governs how schema change propagates. This plan does not duplicate those concerns; it fixes the version those plans operate on.

## 3. Design Decisions — Why PG17 Over PG16

PostgreSQL 17 was promoted to general availability on 2024-09-26. By the time this plan runs implementation, PG17 is a well-settled major with many point releases. The alternative (PG16) is also well-settled, with longer field exposure. The decision to standardize on PG17 is based on the specific features that benefit this SaaS, weighed against the small residual risk from choosing the newer major.

Benefits that drove the choice:

- `MERGE` improvements in PG17 (support for `WHEN NOT MATCHED BY SOURCE` and more thorough action branches) make tenant provisioning upserts and billing reconciliation flows simpler. The TOOL plan's catalogue-publication reconciliation and the SUB plan's price-sync workflows both benefit.
- Incremental sort improvements reduce the planner's reliance on full in-memory sorts for paginated catalogue queries used by SEARCH and TOOL.
- `pg_stat_io` provides per-I/O-category statistics the previous `pg_stat_bgwriter` and `pg_stat_database` views only summarized. OBS can expose per-category I/O without parsing log files.
- Logical replication slot failover support reduces replica cutover complexity in the DB plan's HA story.
- JSONB path operation and `jsonb_path_query` improvements benefit the AUDIT plan's query patterns (filter audit events by actor path), BACK's `authConfig` reads, and PII's rule-catalog queries.
- Vacuum memory and progress reporting improvements reduce long-vacuum operational pain in DB.
- The CI container-image ecosystem (official `postgres:17` images on Docker Hub, matching extension builds in the `pgvector`, `pg_cron`, and other extension registries) is now consistent and current.

Risks acknowledged and mitigated:

- Any PG16-only operator or operator-class behavior cited by third-party documentation must be checked against PG17 before adoption. The DB and migration plans run their first integration test on PG17 explicitly.
- The Prisma 6.x client's version matrix supports PG17 as of its 2024 releases; SCAF pins the exact Prisma minor that lists PG17 as supported. If a future Prisma minor drops PG17 support (unlikely), SCAF holds the pin.
- Third-party tools (schema-diff tools, backup verifiers, replication helpers) must be chosen with PG17 compatibility in mind. The DB plan maintains the inventory.

The decision table below records the trade-off summary that any later request to downgrade to PG16 must argue against.

| Factor | PostgreSQL 17 | PostgreSQL 16 | Decision |
|---|---|---|---|
| `MERGE` ergonomics | `WHEN NOT MATCHED BY SOURCE`, more complete branch set | Baseline `MERGE` without full source-aware branches | PG17 |
| Incremental sort for paginated catalogues | Improved | Baseline | PG17 |
| `pg_stat_io` native view | Present | Absent | PG17 |
| Logical replication slot failover | Native support | Workarounds required | PG17 |
| JSONB path operations | Improved | Baseline | PG17 |
| Vacuum memory and progress reporting | Improved | Baseline | PG17 |
| Field exposure (years of community-settled operation) | Shorter | Longer | PG16 marginally |
| Prisma 6 support | Supported at pinned minor | Supported | Both |
| Extension availability (`pg_trgm`, `btree_gin`, `pgcrypto`, `pg_stat_statements`) | All present | All present | Both |
| Risk of planner regression at major upgrade | n/a (greenfield) | n/a (greenfield) | n/a |

Because the project is greenfield, the downgrade risk is zero (there is no legacy data on PG16 that would need an upgrade later). The decision is to adopt PG17 as the single target version across all environments.

## 4. PG17 Features Mapped to Consumer Plans

Each row below ties one PostgreSQL 17 feature to the consumer plan that exercises it. The purpose of the mapping is to let consumer plans know, during their own design, which features they are allowed to depend on.

| PG17 feature | Consumer plan | Use |
|---|---|---|
| `MERGE … WHEN NOT MATCHED BY SOURCE` | [SUB](subscription-lifecycle-plan.md) | Reconcile the subscriptions and the billing provider's current state in a single statement; delete rows no longer present at the provider while upserting present ones. |
| `MERGE` enhancements | [TENANT provisioning](tenant-provisioning-lifecycle-plan.md) | Idempotent tenant provisioning when the provisioning job is retried. |
| Incremental sort improvements | [SEARCH](search-filtering-plan.md), [TOOL](tool-registry-publishing-plan.md) | Paginated catalogue queries that order by `(status, name, id)` benefit when a prefix of the sort is already satisfied by an index. |
| `pg_stat_io` | [OBS](observability-stack-plan.md) | Per-I/O-category metrics (`io_type`, `object`, `context`) exported to Prometheus via `postgres_exporter`. |
| Logical replication slot failover | [DB](database-operations-plan.md) | Cross-region HA cutover without reconfiguring slots on every failover. |
| JSONB path operation improvements | [AUDIT](audit-log-activity-trail-plan.md) | Query audit events by actor path, correlation path, or arbitrary metadata without a materialized column. |
| JSONB path operation improvements | [BACK](backend-service-registry-proxy-plan.md) | Query `BackendService.authConfig` by secret reference path during registry rendering. |
| Vacuum memory and progress reporting | [DB](database-operations-plan.md) | Operator runbook can measure vacuum progress; long vacuums on `audit_events` observable. |
| `pg_stat_statements` normalized queries | [OBS](observability-stack-plan.md) | Slow query metrics with normalized SQL text, no cardinality explosion. |
| `pgcrypto` native digest/random | [AUTH](authentication-infrastructure-gap-plan.md), [SESSION](session-token-architecture-plan.md) | Secure random generation and digest operations used by refresh-token verifiers, inviteverification token hashing, and other one-use tokens stored as non-reversible verifiers. |
| `pg_trgm` GIN indexes | [SEARCH](search-filtering-plan.md) | Trigram search for tenant catalogue filters. |
| `btree_gin` composite indexes | [SEARCH](search-filtering-plan.md), [AUDIT](audit-log-activity-trail-plan.md) | Composite indexes mixing scalars and arrays. |

A consumer plan that wants to depend on a PG17 feature not listed above must add a row to this table and record the dependency during its own design review.

## 5. Prisma 6 Compatibility with PG17

Prisma Client 6.8+ supports PostgreSQL 17 as a tested server version. SCAF pins the exact Prisma minor during its package manifest definition; this plan requires that pin remain at a minor known to support PG17. The DB plan is responsible for monitoring Prisma release notes; a Prisma minor that drops PG17 support (hypothetical) would be a blocking issue and would require either a server-side downgrade or a Prisma rollback.

Specific Prisma concerns to settle:

- Preview features: `extendedWhereUnique`, `multiSchema`, `fullTextIndex`, and any PG17-aware preview feature must be opted into explicitly in the generator block owned by DB. This plan does not enable any preview feature on its own.
- Column type mapping: timestamptz, uuid, numeric, jsonb, bytea, text and the enum-mapping convention are the same across PG16 and PG17 at the Prisma layer; no translation change required.
- Migration diff: Prisma's generated migration diffs for PG17-specific features (notably `MERGE` cannot be expressed by Prisma Migrate and must be raw-SQL migrated by DB) must be executed via Prisma's `prisma db execute` or an unmanaged raw SQL path. The DB plan standardizes which path is used.
- Introspection: `prisma db pull` on a PG17 server returns the same Prisma schema shapes as PG16 for the data types the project uses.
- Transaction API: Prisma 6's `$transaction` and interactive transactions behave the same on PG17; the TENANT plan's `SET LOCAL` within an interactive transaction remains the single enforcement boundary.

## 6. Row-Level Security on PostgreSQL 17

PostgreSQL 17 continues to support Row-Level Security with the familiar `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `CREATE POLICY` surface. The TENANT plan is the single owner of the policy pattern; this plan commits to the following properties:

- Policies read a session parameter named `app.tenant_id` as the authoritative tenant identifier. The parameter is set via `SET LOCAL app.tenant_id = <uuid>` inside an interactive transaction; because `SET LOCAL` applies to the current transaction only, it is safe under PgBouncer transaction-pool mode.
- The runtime database role used by the application does not hold `BYPASSRLS` and is not the table owner. A separate migration role (owner of the schema) is used only during Prisma migrations and is excluded from the application connection string.
- A separate break-glass role, when used, is loud: its use is logged by the DB plan and alerted on by OBS.
- `FORCE ROW LEVEL SECURITY` is applied where owner-equivalent access must still be filtered, which is specifically relevant to platform-admin paths that run as a non-owner principal.

PG17-specific items the plan locks in:

- No PG17 RLS semantics change invalidates the pattern described above.
- The TENANT plan's chosen `current_setting('app.tenant_id', true)` pattern (missing_ok = true) remains supported.

## 7. Compose Postgres Service Contract

SCAF produces the base `compose.yaml` as an empty-service skeleton. DB fills the postgres service block. This plan tells DB what the block must contain. The table below is the contract, expressed as attributes; DB turns it into the actual compose YAML.

| Attribute | Value | Notes |
|---|---|---|
| service name | `mcp-postgres` | Stable name used by other services and by DB documentation. |
| image | pinned postgres 17 image (choice recorded in section 8) | DB pins the exact tag at implementation time. |
| restart policy | `unless-stopped` | Standard for all stateful compose services in this project. |
| exposed port | localhost-bound forwarded port, host side pulled from `.env` | Not exposed on `0.0.0.0`; dev-only forwarding. |
| container-internal port | `5432` | Default; aligned with Prisma default. |
| environment: POSTGRES_DB | `mcp_registry` (dev default; name owned by DB) | Overridable per environment. |
| environment: POSTGRES_USER | application-owning user name (owned by DB) | Distinct from migration role; see pooling section. |
| environment: POSTGRES_PASSWORD | referenced from `.env`, never inlined | Validated present at compose load; no default. |
| environment: POSTGRES_INITDB_ARGS | locale and encoding settings per section 20 | Fixed at initdb time; cannot change later without re-init. |
| volume | named Docker volume for data directory | Persists across container restarts; DB documents backup paths. |
| healthcheck | `pg_isready` with the application user | DB sets interval, timeout, retries. |
| networks | project-private network | Not reachable from other projects on the host. |
| extensions bootstrap | per section 12 | DB runs the extension-install SQL at first init via docker-entrypoint hooks. |

DB uses the contract above when writing compose and when writing Terraform modules for staging and production. Any value DB uses that is not in the contract must be reviewed; any value in the contract that DB wishes to change requires an update to this plan.

## 8. Docker Image Selection

The official PostgreSQL image maintainers publish `postgres:17` under several variants. The project uses one variant across all environments to avoid locale, extension availability, and apt-package drift. The decision table below records the trade-off; DB pins the exact tag inside the chosen variant.

| Variant | Base OS | Image size | Extension availability | Decision |
|---|---|---|---|---|
| `postgres:17-bookworm` | Debian 12 | Larger | Full apt catalogue; `pg_stat_statements`, `pg_trgm`, `btree_gin`, `pgcrypto`, `pg_cron` and others installable via apt | Default choice |
| `postgres:17-alpine` | Alpine | Smaller | Narrower extension packages; some third-party extensions unavailable | Not chosen |
| `postgres:17-trixie` | Debian 13 | Comparable | Same catalogue as bookworm but newer base | Reserve for future |

DB pins the exact tag with a sha256 digest when writing Terraform; the compose file at dev level pins to the semver tag. The sha256 pin reduces supply-chain risk in production without blocking dev iteration.

## 9. Production Tuning Values

The tuning values below are starting points for a modest production node (4 vCPU, 16 GB RAM, SSD). DB tunes these per environment with workload evidence; CI runs test databases at a smaller profile. The values are expressed as plain parameter-value pairs, no config-file syntax.

| Parameter | Recommended starting value | Rationale |
|---|---|---|
| `max_connections` | 200 | PgBouncer multiplexes application clients onto this cap. The 1000-client-to-100-server pattern in the pooling section targets 100; the extra headroom covers admin and migration roles. |
| `shared_buffers` | 25% of system RAM (≈ 4 GB on 16 GB) | Standard PostgreSQL guidance. |
| `effective_cache_size` | 75% of system RAM | Hints the planner about available OS cache. |
| `work_mem` | 16 MB | Starting point; raise selectively per role or per session for heavy sort/hash. |
| `maintenance_work_mem` | 512 MB | Faster index builds and vacuums. |
| `wal_level` | `logical` | Needed for logical replication slot failover (future) and change-data-capture use. |
| `max_wal_senders` | 10 | Reserve enough slots for streaming and logical replication. |
| `max_replication_slots` | 10 | Mirrors `max_wal_senders`. |
| `checkpoint_timeout` | 15 min | Balance between recovery time and I/O smoothness. |
| `max_wal_size` | 4 GB | Avoid frequent forced checkpoints under heavy writes. |
| `min_wal_size` | 1 GB | Prevent WAL from shrinking too aggressively. |
| `random_page_cost` | 1.1 | SSD-appropriate. |
| `effective_io_concurrency` | 200 | SSD-appropriate. |
| `log_min_duration_statement` | 500 ms | Capture slow queries without flooding logs. |
| `log_statement` | `ddl` | Log DDL only in production; migrations are explicit. |
| `log_connections` and `log_disconnections` | on | Audit trail of real server connections (post-PgBouncer). |
| `autovacuum` | on | Default on; parameters below. |
| `autovacuum_vacuum_scale_factor` | 0.1 | Trigger per-table vacuum more aggressively than default. |
| `autovacuum_analyze_scale_factor` | 0.05 | Analyze more often so the planner stays accurate. |
| `shared_preload_libraries` | `pg_stat_statements` | Required for the OBS metric set. |
| `track_io_timing` | on | Required for `pg_stat_io` to be meaningful. |
| `track_activity_query_size` | 2048 | Space for longer normalized queries in `pg_stat_activity`. |
| `jit` | off at first | JIT can regress short OLTP; re-enable with evidence. |

DB owns a tuning worksheet that calculates per-environment values from node size. This plan sets the starting values and the rationale; DB tracks production tuning history.

## 10. PgBouncer Compatibility

PgBouncer 1.23+ with `pool_mode = transaction` is the project's connection pooling choice. Transaction-pool mode is compatible with PostgreSQL 17. The TENANT plan's reliance on `SET LOCAL app.tenant_id` inside each application transaction is safe because `SET LOCAL` is scoped to the current transaction and ends at `COMMIT`/`ROLLBACK` — the server connection returned to the pool is clean.

Caveats this plan locks in:

- Session-level settings are not safe under transaction pooling. The application does not use `SET SESSION`, prepared statements that persist across transactions, cursors held across transactions, or temporary tables. The DB plan writes a static analysis step for the pattern.
- Prepared statement cache invalidation under transaction pooling: Prisma 6's parameterized queries are compatible. If the application later adopts a client-side plan cache that keyed on connection, DB adds a counter-measure.
- `LISTEN`/`NOTIFY` is incompatible with transaction pooling because listeners need session persistence. If a feature needs listen/notify, DB routes that connection direct to PostgreSQL, bypassing PgBouncer.
- `pg_terminate_backend` and `pg_cancel_backend` target backend PIDs on the real server, not the PgBouncer-side session; DB documents the lookup procedure.

The pooling topology, pool sizes, and failover behavior for PgBouncer are owned by DB; this plan confirms that PG17 does not change the compatibility story.

## 11. Development, CI and Production Alignment

The one-version rule applies across every environment the project runs in. The table below records the alignment contract.

| Environment | PostgreSQL version | How enforced | Owner |
|---|---|---|---|
| Local dev (compose) | 17 (pinned by image tag) | `postgres:17-bookworm:<pinned>` in compose | SCAF/DB |
| CI test container | 17 (pinned by image tag) | `services:` block in CI pins same tag | CI |
| Integration tests via testcontainers | 17 (pinned by image tag) | Tag constant lives in the test setup module | CI |
| Staging | 17 (pinned by cloud image or self-hosted apt) | Terraform or infra module pins major and minor | CI |
| Production | 17 (same minor as staging unless staged upgrade) | Terraform pins major; minor controlled by DB upgrade plan | DB |

Minor upgrades (17.x → 17.y) follow a staged path: CI picks up the new minor; staging adopts it after one green CI week; production adopts it after one green staging week. Major upgrades are not planned until a decision explicitly supersedes this contract.

## 12. Required Extension Registry

Every PostgreSQL extension the project depends on is listed here. DB installs them at first init (compose entrypoint hooks for dev; Terraform-driven first-migration for staging/production). Each extension is listed with its owner plan and its purpose; no plan is allowed to require an extension not in this list without updating this table.

| Extension | Owner plan | Purpose | Install mode |
|---|---|---|---|
| `pg_stat_statements` | OBS | Normalized query metrics; required for the slow-query dashboard and the top-N query view. | `shared_preload_libraries` plus `CREATE EXTENSION`. |
| `pg_trgm` | SEARCH, TOOL | Trigram indexes for tenant catalogue name search. | `CREATE EXTENSION`. |
| `btree_gin` | SEARCH, AUDIT | Composite GIN indexes mixing scalars and jsonb or array columns. | `CREATE EXTENSION`. |
| `pgcrypto` | AUTH, SESSION | Native digest, random generation, and HMAC used by one-use token hashing and refresh-token verifiers. | `CREATE EXTENSION`. |
| `uuid-ossp` | optional | Deferred unless a plan actively needs it; Prisma supplies UUIDs application-side. | Not installed by default. |

DB produces the extension-install SQL. If a later plan needs a new extension (e.g. `pgvector` for a search upgrade), the author updates this table and DB updates the install SQL in the same PR.

## 13. Index Strategy on PG17

The index policy for the project is owned per-model by the plan that defines the model. This plan commits to a few cross-cutting invariants that use PG17 semantics:

- B-tree deduplication is enabled by default in PG17; the index author does not need to opt in. Indexes on repeated values (status, type, boolean-like fields when combined into composites) are smaller as a result.
- Covering indexes using `INCLUDE` are allowed and encouraged where a specific query's columns can be served index-only. The AUDIT plan is the primary consumer (filter by actor and tenant, return a small projection).
- BRIN indexes are allowed on strictly append-only timestamp columns of large tables (e.g. `audit_events.created_at`). BRIN is not applied to randomly accessed timestamp columns.
- GIN indexes on jsonb columns use the `jsonb_path_ops` operator class when the queries are limited to `@>` operations; otherwise default `jsonb_ops`.
- `pg_trgm` GIN indexes are used by SEARCH; the collation is deterministic to avoid planner surprises.
- Partial indexes are allowed where a filter is highly selective (e.g. `WHERE deleted_at IS NULL`); each plan declares its partial indexes.

A composite index on `(organization_id, …)` is required on every tenant-scoped table. This is a TENANT plan rule reflected here for the version context: PG17's planner uses the leading `organization_id` column effectively, and index-only scans benefit from PG17's visibility map improvements.

## 14. Partitioning on PG17

PG17 improves partition-pruning performance and extends `MERGE` support across partitioned tables. The following plans declare partitioning intents:

| Plan | Table | Partition scheme | Rationale |
|---|---|---|---|
| AUDIT | `audit_events` | Range on `created_at`, monthly | Hot-cold separation; drop old partitions for retention. |
| OUTHOOK | `webhook_deliveries` | Range on `created_at`, monthly | Delivery history retention. |
| JOBS (optional) | `job_history` | Range on `created_at`, monthly | Operator history. |

Partitioning is not applied to small-cardinality lookup tables, catalogues, or any table whose size is bounded by tenant count (e.g. subscriptions, settings). DB owns the maintenance jobs (create next-month partition, detach-and-drop expired partitions).

## 15. JSONB Operations on PG17

PG17's JSONB improvements affect two cross-cutting plans. The AUDIT plan filters audit events by nested metadata paths; the BACK plan reads a secret-reference path from `BackendService.authConfig`.

Guarantees this plan provides:

- `jsonb_path_query`, `jsonb_path_match`, `jsonb_path_exists` are available for use. Their performance is acceptable for the AUDIT per-query path filter and the BACK per-registry-render path lookup.
- `@>` containment combined with a GIN index on the column is still the preferred shape when the filter is a known subset.
- Query authors avoid `->>` chains in indexes; a generated column or an expression index is used where a path repeatedly appears in `WHERE`.

The PII plan does not store PII values in jsonb for pattern storage; its rules are typed columns. No jsonb hot path exists there.

## 16. Backup and Recovery Toolchain Alignment

The DB plan owns backup execution. This plan commits to the version alignment that every backup toolchain follows:

- `pg_basebackup` is from the same major version as the running server (17).
- `pg_dump` and `pg_restore` used by any logical-dump workflow are from the same major version as the running server (17). `pg_dump` from a newer major can read older servers, but not the reverse; the project standardizes on same-major to avoid any version drift.
- WAL archiving and point-in-time recovery (PITR) rely on PG17's archive command and `pg_wal` layout; the DB plan's standby configuration matches.
- Backup verification runs on a fresh PG17 instance to validate restore integrity before marking a backup good.

The DB plan maintains the backup inventory and the restore drill schedule. This plan supplies the version pin.

## 17. Monitoring — `pg_stat_io` and Related Views

OBS collects metrics from the running server. `pg_stat_io` is a PG17-native view that reports per-I/O-category statistics by `backend_type`, `object` (relation, temp relation, …) and `context` (`normal`, `vacuum`, `bulkread`, `bulkwrite`). The plan commits to using `pg_stat_io` as the primary I/O metric source.

Metrics derived from PostgreSQL views are described below; the exact exporter configuration is owned by OBS.

| View | Metric family | Purpose |
|---|---|---|
| `pg_stat_io` | `postgres_io_reads_total`, `postgres_io_writes_total`, `postgres_io_evictions_total`, `postgres_io_time_seconds_total` with labels `backend_type`, `object`, `context` | Per-category I/O cost; attribute vacuum vs. normal vs. bulk vs. autovacuum. |
| `pg_stat_statements` | `postgres_query_calls_total`, `postgres_query_duration_seconds_total`, `postgres_query_rows_total` by normalized query id | Slow query identification. |
| `pg_stat_activity` | `postgres_active_connections_gauge`, `postgres_longest_transaction_duration_seconds` | Hot connection detection; stale transaction alarms. |
| `pg_stat_database` | `postgres_commits_total`, `postgres_rollbacks_total`, `postgres_blks_hit_total`, `postgres_blks_read_total` | Standard DB-level counters. |
| `pg_stat_user_tables` | `postgres_table_dead_tuples_gauge`, `postgres_table_live_tuples_gauge`, `postgres_vacuum_last_run_timestamp` | Vacuum health. |
| `pg_stat_bgwriter` | `postgres_bgwriter_checkpoints_total`, `postgres_bgwriter_buffers_written_total` | Checkpoint pressure. |
| `pg_stat_replication` | `postgres_replication_lag_bytes`, `postgres_replication_lag_seconds` | Replica health. |
| `pg_locks` | `postgres_lock_waits_total`, `postgres_longest_lock_wait_seconds` | Lock contention. |

OBS wires these as scrape targets. The scrape identity is authorized; `/metrics` on the application is also authorized and is not public. The exporter image version matches PG17's view surface.

## 18. Security Hardening on PG17

Security of the database layer is a shared responsibility between this plan (what the version supports), DB (what the running instance is configured as), and TENANT/RLS (what the application-side guarantees are). This plan commits:

- Authentication method defaults to `scram-sha-256` (PG17 default behavior continues what PG14 introduced).
- `pg_hba.conf` entries allow only the project-private network and specific administrator paths; local Unix sockets reserved for the postgres superuser.
- TLS is required for all non-container production connections; the certificate chain is managed by the deployment plan. Dev compose runs without TLS inside the private network.
- The runtime application role is distinct from the migration role; both are distinct from the postgres superuser.
- No application role has `BYPASSRLS` or `SUPERUSER`.
- Audit logging via `pgaudit` is deferred; the AUDIT plan owns application-level audit, which is sufficient for the compliance posture at MVP. If compliance adds a hard requirement later, pgaudit becomes an extension in section 12.

## 19. Connection-Pool Architecture

The pooling topology is described below as a layered picture. The DB plan owns the running configuration.

```
   application
   client code
       │
       │ pg protocol
       ▼
   PgBouncer (transaction-pool mode)
       │
       │ at most N backend connections
       ▼
   PostgreSQL 17 server
       │
       │ data files, WAL
       ▼
   persistent volume
```

Sizing starts at: 1000 application clients → 100 backend server connections → max_connections headroom. PgBouncer runs as a sidecar in production and as a compose service in staging; dev uses the compose service alone (PgBouncer optional for dev convenience). The `SET LOCAL` pattern for RLS and the "no session state across transactions" rule are enforced by code review and by the TENANT plan's integration tests.

## 20. Data Types and Schema Conventions

PostgreSQL 17's data types are the same ones used by the project's design; the conventions listed here apply unchanged across plans.

| Convention | Choice | Rationale |
|---|---|---|
| Primary keys | `uuid` with application-side generation (Prisma `@default(uuid())`) | Avoids coordination; Prisma-friendly. |
| Timestamps | `timestamptz` only; always UTC in storage; time-zone displayed by consumers | Never store naive `timestamp`. |
| Text | `text` (not `varchar(n)`); length limits enforced application-side where required | Avoids length re-plan churn. |
| Enums | PostgreSQL `enum` types owned by the enum's plan | Prisma generates matching enums. |
| JSON | `jsonb` only; `json` is not used | Index-friendly, canonical representation. |
| Money | `numeric(18,4)` with explicit currency column | Avoids float; billing specifies exact precision in SUB. |
| Encoding and locale | UTF-8 encoding; deterministic collation on text columns used by indexes | Avoids locale-driven planner changes. |

## 21. Query Performance on PG17

Query performance planning is owned per plan. This plan commits to the following PG17 planner-relevant notes:

- Parallel query execution improvements benefit range-scan heavy queries; max_parallel_workers values are tuned by DB per environment.
- Incremental sort allows queries ordered by `(a, b)` with an index on `a` to avoid a full sort.
- Partial indexes with high selectivity (e.g. `WHERE deleted_at IS NULL`) are routinely used by the planner; keep the predicate stable.
- `EXPLAIN ANALYZE` with `BUFFERS` and `SETTINGS` is the standard tool; `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)` is the recommended invocation during review.
- JIT is disabled by default; a plan that requires JIT must enable it in a per-session setting with evidence.

## 22. Cross-Plan Update Registry (Historical)

Before the 2026-10-26 fresh-start reset, this registry listed every plan file that referenced "PostgreSQL 16" and required a textual update to "PostgreSQL 17." That registry is now historical: the reset removed all code; every plan is being read as the greenfield build spec. The registry is retained as a review checklist — a reviewer touching any of the listed plans should confirm it now reads as PG17-aware.

| Plan | Notes |
|---|---|
| [database-operations-plan.md](database-operations-plan.md) | Confirms PG17 image, extensions, backups. |
| [redis-operations-plan.md](redis-operations-plan.md) | References PG17 for shared concerns in pg-redis coordination. |
| [tenant-context-resolution-plan.md](tenant-context-resolution-plan.md) | References PG17 `current_setting` behavior. |
| [data-isolation-architecture-plan.md](data-isolation-architecture-plan.md) | References PG17 RLS semantics. |
| [rls-automated-query-scoping-plan.md](rls-automated-query-scoping-plan.md) | References PG17 RLS semantics. |
| [tenant-provisioning-lifecycle-plan.md](tenant-provisioning-lifecycle-plan.md) | References PG17 `MERGE`. |
| [tenant-config-quotas-feature-flags-plan.md](tenant-config-quotas-feature-flags-plan.md) | Reads tenant config via jsonb; relevant to section 15. |
| [subscription-lifecycle-plan.md](subscription-lifecycle-plan.md) | Uses PG17 `MERGE` for billing reconciliation. |
| [checkout-payment-processing-plan.md](checkout-payment-processing-plan.md) | References same `MERGE` ergonomics. |
| [webhook-event-processing-plan.md](webhook-event-processing-plan.md) | Uses PG17 jsonb path for payload filtering. |
| [search-filtering-plan.md](search-filtering-plan.md) | Uses PG17 incremental sort, `pg_trgm` extension. |
| [audit-log-activity-trail-plan.md](audit-log-activity-trail-plan.md) | Uses PG17 jsonb path, partitioning. |
| [observability-stack-plan.md](observability-stack-plan.md) | Uses PG17 `pg_stat_io`. |
| [devops-deployment-pipeline-plan.md](devops-deployment-pipeline-plan.md) | Pins PG17 across environments. |
| [security-hardening-plan.md](security-hardening-plan.md) | References PG17 `scram-sha-256` and TLS defaults. |
| [compliance-data-privacy-plan.md](compliance-data-privacy-plan.md) | References retention and partition drop on PG17. |

A plan not listed above but newly authored for the fresh start (SCAF, MCPRT, TOOL, BACK, PII, [authentication-infrastructure-gap-plan.md](authentication-infrastructure-gap-plan.md), [redis-infrastructure-gap-plan.md](redis-infrastructure-gap-plan.md), [multi-tenancy-infrastructure-gap-plan.md](multi-tenancy-infrastructure-gap-plan.md)) adopts PG17 by default and does not need a registry row.

## 23. Replication and High Availability

HA topology is owned by DB. This plan commits to:

- Physical streaming replication with one or more hot standbys per production region.
- PG17 logical replication slot failover is used where the HA cutover plan requires it; DB owns the drill.
- `wal_level = logical` is set so logical replication slots can be created without a reboot.
- `max_wal_senders` and `max_replication_slots` reserve enough capacity for streaming plus logical plus a backup slot.
- The runtime application role has no replication privilege; the replication role is isolated.

Cross-region replication, read-replica routing, and failover orchestration are DB plan concerns.

## 24. NestJS and Prisma Integration Contract

The application accesses PostgreSQL only through Prisma Client (and only through the per-request client extensions supplied by the TENANT, soft-delete and query-metrics layers). This plan commits to the following integration rules:

- The Prisma data source is PostgreSQL at the pinned minor; the connection string points at PgBouncer in production and at the postgres service directly in dev.
- Connection pool parameters at the Prisma side are set to one connection per client; PgBouncer owns the multiplex.
- No raw SQL execution path bypasses the TENANT extension's RLS setup. The only exceptions are: migrations run under the migration role, and administrative scripts explicitly run under the superuser role. Both are documented.
- Prisma's `$transaction` interactive form is used wherever `SET LOCAL app.tenant_id` is required to apply to subsequent queries in the same transaction. The TENANT plan owns the helper that wraps this pattern.
- Prepared statement caching stays off at the application side for queries routed through PgBouncer transaction-pool mode.

## 25. CI/CD Database Testing

The CI plan runs tests against a real PostgreSQL 17 instance (not SQLite, not mocks). This plan requires that:

- The CI job's postgres container pins the same major and minor as production (minor may lead in CI; see section 11).
- Migrations run on CI from scratch at every pipeline run; CI measures the duration and flags regressions.
- Integration test suites exercise RLS by running two-tenant isolation fixtures; the TENANT plan owns the fixture helpers, CI runs them.
- CI uploads schema snapshots as artifacts for review when the PR touches migrations.
- A nightly job restores the latest production backup into an isolated PG17 instance to validate the backup pipeline.

## 26. Environment Variables and Configuration Keys

The database-specific environment configuration keys are listed here; each is validated by SCAF's `ConfigModule` at boot. The table pattern is used by the SCAF plan and the AUTH plan to document theirs.

| Key | Type | Default | Required | Validator | Consumer |
|---|---|---|---|---|---|
| `DATABASE_URL` | URL (postgres://…) | — | yes | Reject if host, port, user, db missing; TLS required in production. | SCAF, Prisma |
| `DATABASE_SHADOW_URL` | URL | — | dev/CI only | For Prisma shadow DB; absent in production. | DB |
| `PGBOUNCER_URL` | URL | — | prod/staging | Routed through PgBouncer. | DB |
| `POSTGRES_MIGRATION_URL` | URL | — | migration jobs only | Points to the migration role; blocked in app runtime. | DB |
| `POSTGRES_SUPERUSER_URL` | URL | — | ops only | Break-glass; use is audited and alerted. | DB |

The `DATABASE_URL` is the only key the application runtime reads. The others are infrastructure concerns and never land on the application container.

## 27. Security Considerations

Security requirements beyond section 18 that this plan contracts:

- Secrets (database passwords, replication passwords) are stored in the configured secret store; never in the compose file in production, never in logs, never in metrics labels.
- The database port is not exposed on `0.0.0.0` in any environment the project runs.
- Encryption at rest is enabled at the cloud provider or filesystem level; the DB plan documents the mechanism per environment.
- Encryption in transit is required for all production and staging connections (TLS); CI and dev may run without TLS inside the private network.
- Admin SQL access from a laptop uses a bastion or an SSM-tunnel, never direct network access. The DB plan documents the procedure.

## 28. Testing Strategy

Tests specific to the PG version contract:

- A one-time boot test confirms that the version-string returned by the server is 17.x; CI fails if not.
- A one-time extension inventory test confirms every extension in section 12 is installed and loadable.
- A one-time encoding/collation test confirms the database and template databases use the expected UTF-8 and deterministic collation.
- An RLS test runs under the application role and verifies the role does not have `BYPASSRLS` or `SUPERUSER` and cannot read other tenants' rows (owned by TENANT; this plan requires CI to run it).
- A `SET LOCAL` test confirms that the tenant parameter resets after `COMMIT`/`ROLLBACK` and that PgBouncer-pooled sessions see no leaked session state (owned by DB).
- A backup/restore drill — restore the most recent backup into a fresh PG17 instance and confirm the schema and a sample of rows match — runs nightly.

## 29. Execution Order

The phased table below walks SCAF, DB, CI and OBS through the contract's acceptance gates. Hour counts are indicative starting points to re-estimate against the actual slice.

| Phase | Deliverable | Owner | Dependencies | Hours |
|---|---|---|---|---|
| P1 | Image choice confirmed and pinned (section 8) | DB | SCAF compose skeleton | 2 |
| P2 | Compose postgres service contract materialized (section 7) | SCAF/DB | P1 | 4 |
| P3 | Extension install SQL (section 12) and first init hook | DB | P2 | 4 |
| P4 | Tuning values applied for dev and CI (section 9) | DB | P2 | 4 |
| P5 | PgBouncer deployed and transaction-pool mode confirmed (section 10) | DB | P2 | 6 |
| P6 | Prisma datasource and connection-pool parameters pinned (section 24) | SCAF | P2 | 3 |
| P7 | CI job runs PG17 with pinned image and the extension inventory test (section 25) | CI | P3 | 6 |
| P8 | `pg_stat_io` and `pg_stat_statements` scraping wired (section 17) | OBS | P2, P3 | 8 |
| P9 | Backup toolchain alignment confirmed; first restore drill run (section 16) | DB | P2 | 8 |
| P10 | Replication topology documented and reviewed (section 23) | DB | P2 | 6 |
| P11 | Security hardening checklist walked (section 18) | DB, SEC | P2 | 6 |
| P12 | Final contract review signed by DB, CI, OBS, TENANT, SCAF | DB | P1–P11 | 3 |
| Total | | | | ~60 |

The hour total is a starting point; DB re-estimates per actual environment.

---

This plan does not describe code. Everywhere the body refers to a service, a role, an extension, a metric, a parameter, or a table, the mention is a planning contract. Implementation is in SCAF, DB, CI and OBS; those plans turn the contract into files.
