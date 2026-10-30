# Backend implementation tracker

This is the working checklist for backend delivery. Each row is a small chunk that can be completed and verified on its own. Plan links identify the source of the requirement. `modules.md` and `plan-execution-contract.md` define ownership and execution precedence; this file orders the work into an executable dependency sequence.

**Scope:** backend, database, infrastructure and operational work only. Frontend screens, frontend build/deployment and UI integration are excluded. Where a plan combines frontend and backend, only its backend/API/schema/security/operations chunks are tracked here.

**Last reviewed:** 2026-10-31. Status reflects checked repository evidence available on that date. Update the row and evidence when work changes; do not infer completion from a plan's stale header.

## How to track

- Status values: `Complete`, `In progress`, `Pending`, `Blocked`, `Deferred`, `Not applicable`.
- Mark a chunk `Complete` only when its code/config/schema, relevant tests and required recovery/rollout evidence exist. A design note alone is not implementation.
- A chunk may start only after every prerequisite chunk listed in its `Depends on` column is complete, unless it explicitly says `parallel`.
- When a prerequisite is unavailable, keep the dependent chunk pending and record the missing decision/interface. Do not invent a bypass to make the row appear unblocked.
- Commit/PR, command and test evidence belong in the Evidence column. Add rows when a plan has a meaningful deliverable not captured here.
- Status register intentionally uses chunk IDs as the dependency source of truth; plan-level prerequisites in `modules.md` remain the cross-check.

## Verified starting point

| Plan | Register status | What repository evidence supports |
|---|---|---|
| SCAF | Complete | Nest/Prisma foundation, container, health, configuration and backup/restore baseline. Open production choices are listed under gaps. |
| DEC | Decided | Build/buy choices ratified in the execution contract; this is a decision, not a code feature. |
| PG | Complete | PostgreSQL 17 image, required extensions, tuning and real-Postgres CI checks are recorded. |
| DB | Partial | B00.7 local operations baseline, PostgreSQL exporter and pgAudit DDL/ROLE logging are implemented. Production migration-role separation, tenant RLS, deferred PgBouncer/replica topology, production recovery evidence and model-dependent operations remain open below. |
| GW | Complete | Backend gateway, validation, errors, timeout, process-local rate limiting and integration coverage exist. Distributed limiting is REDIS-owned. |
| OBS | Complete | Backend telemetry and local stack are recorded as implemented. Production capacity/alert targets remain operational decisions. |
| CI | In progress | Backend CI and safe Compose deployment have local acceptance evidence. GitHub hosted-run/required branch protection and GHCR publication verification remain separate open chunks (B00.8.1 and B00.9.1). |
| AUTH | Complete | Identity and auth infrastructure has a completion entry and backend implementation. |
| AM | Complete | Authentication-method implementations and security acceptance evidence are recorded. |
| SESSION | In progress | Core sessions/tokens exist; production key rotation, 10K load evidence and Redis requirement conflict remain open. |
| MT | In progress | Organization, membership, invitation and API-key backend endpoints exist; cross-module security and release gates remain. |
| TENANT | In progress | Verified request context, transaction boundary and model registry exist; actual tenant-data isolation is not yet delivered. |
| CTX | In progress | Authenticated HTTP context exists; MCP stream, worker and other integrations remain. |
| ISO | In progress | Current schema inventory/threat review exists; executable isolation and rollout evidence do not. |
| RLS | Blocked | No tenant RLS policies/query scoping; TENANT and tenant-owned data gates are not complete. |
| All remaining plans below | Pending | No completion evidence was found in the status register; track as pending until verified. |

> Some source plans still contain “not yet implemented” headers and the roadmap labels CTX/ISO/TENANT as Pending. Those labels are stale relative to the partial implementation evidence above. Update `modules.md` when the plan owners accept these statuses.

## Ordered backend chunks

Chunks are grouped in a topological delivery order. Shared prerequisites are referenced by ID, so later chunks can be run in parallel when their dependencies are all complete. `Evidence` is initially `—` unless repository evidence has already been recorded.

### Stage 0 — Baseline decisions and bootable platform

**Stage status: In progress.** Local backend foundations and Compose deployment recovery are verified. Stage exit still requires GitHub branch protection and hosted CI proof (B00.8.1), GHCR artifact publication proof (B00.9.1), production role provisioning (B00.12.3.1), and a production backup target/approved recovery objectives (B00.15). Deferred scale/model-dependent work is tracked in the stages where its prerequisites land.

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B00.1 | [SCAF — Project scaffolding](project-scaffolding-bootstrap-plan.md) | NestJS/TypeScript service, configuration validation, health/readiness, lifecycle and local run path. | Baseline | Complete | Implementation-status SCAF entry. |

| B00.2 | [SCAF — Container and database bootstrap](project-scaffolding-bootstrap-plan.md) | Reproducible image/compose, persistent PostgreSQL 17, least-privilege runtime role, migrations and restart/backup checks. | B00.1 | Complete | Implementation-status SCAF/PG entries. |

| B00.3 | [DEC — Build vs buy](implementation-strategy-build-vs-buy-plan.md) | Ratify component choices, credential ownership and migration boundary; downstream plans follow this record. | B00.1 | Complete | Execution contract ratifies shared PostgreSQL/RLS and custom auth direction. |

| B00.4 | [PG — PostgreSQL 17 standardization](postgresql-17-standardization-plan.md) | Pin server/client/CI versions; install required extensions; apply safe tuning and verify live server. | B00.2 | Complete | Implementation-status PG gate closure evidence. |

| B00.5 | [GW — Gateway baseline](api-gateway-rate-limiting-plan.md) | Shared request pipeline, safe errors/logging, body limits, validation, timeouts, CORS, pagination and local IP rate limit. | B00.1, B00.3 | Complete | Dependency confirmed: `test/gateway-pipeline.spec.ts` passes (10 tests); includes request ID, redacted errors, rate limits, CORS and response handling. |

| B00.6 | [OBS — Observability foundation](observability-stack-plan.md) | Backend metrics/logs/traces, scrape protection and local collection/dashboards; avoid high-cardinality labels. | B00.5 | Complete | `MetricsController` authorized scrape tests pass (3); gateway tests pass (10); interceptor tests pass (3); typecheck, lint and Prettier pass. Fixed unmatched-route metrics to use stable `__unmatched__` label instead of raw URL. Local dashboards/configs and trace/log wiring are present; production alert routing/SLO targets remain deployment decisions. |

| B00.7 | [DB — Database operations baseline](database-operations-plan.md) | Prisma lifecycle/extensions, safe soft delete, query metrics, current-schema seed/docs/ERD, health/pool visibility and transaction helper. | B00.4 | Complete | Unit suite 25 tests; live PostgreSQL integration suite 10 suites/28 tests including throwing soft-delete reads; typecheck/lint and `db:docs` pass. Future domain seeds and full tenant scoping are tracked below/B20-B21. |

| B00.8 | [CI — Backend CI foundation](devops-deployment-pipeline-plan.md) | Implement backend workflow with locked install, formatting/lint/typecheck/unit + real PostgreSQL integration, migration drift/empty DB apply, secret/dependency checks and backend image build. | B00.2, B00.4 | Complete | Tracked workflow at `.github/workflows/mcp-backend.yml`; locally passed format/lint/typecheck/build, 29 unit suites/129 tests, PG 17.11 schema validation, zero migration drift, 11 migrations on empty DB, integration suite (10 suites/28 tests), Docker image build, and checksum-verified 225 MB archive. Audit reports 5 high/48 moderate production advisories and 0 critical; high scan reports per plan, critical scan blocks. Hosted-run and branch merge enforcement are tracked in B00.8.1. |

| B00.8.1 | [CI — Required merge enforcement](devops-deployment-pipeline-plan.md) | Run hosted `Backend CI (PostgreSQL 17)`, require that status on `main`, and prove a failing backend check blocks merge. | B00.8 | Pending | Private GitHub Actions/settings could not be verified with the available authenticated access. Requires repository admin access. |

| B00.9 | [CI — Artifact and safe deployment foundation](devops-deployment-pipeline-plan.md) | Build immutable backend artifact; staging migration uses dedicated migrator; deploy health gate and restore previous compatible artifact. | B00.8, B00.7 | Complete | On the existing Compose host, `docker/staging.compose.yaml` created an isolated PostgreSQL 17 staging DB; `mcp_migrator` applied all 11 migrations with `rolsuper=false`, `rolbypassrls=false`, and `mcp_app` uses a separate nonprivileged login. `/health/ready` returned 200. A deliberately unhealthy image triggered the gate; the script restored digest `sha256:96433b71d2cd393691954d2860119e1332546e8981e78a183d8ff76307b56e9c`, and the restored service passed readiness. Local OCI archive checksum passed; live stage is `http://127.0.0.1:4910`. |

| B00.9.1 | [CI — Hosted immutable artifact publication](devops-deployment-pipeline-plan.md) | Verify the hosted `main` workflow publishes the SHA-tagged image to GHCR, records the manifest digest, and retains the checksummed artifact for rollback. | B00.8.1, B00.9 | Pending | Workflow publication step is configured; a hosted run and GHCR package/digest were not available to verify. |

| B00.10 | [DB — PostgreSQL monitoring](database-operations-plan.md) | Dedicated `pg_monitor` exporter, private Compose network, Prometheus scrape/alert, and dashboard panels for connections, commits/rollbacks and deadlocks. | B00.4, B00.6 | Complete | Live exporter connection established; PostgreSQL scrape target and metrics verified. Exporter has no published host port. |

| B00.11 | [DB — Database-level DDL and role audit](database-operations-plan.md) | Preload pgAudit and record DDL/ROLE activity in bounded container logs; keep application DML in app audit. Run password-bearing bootstrap reconciliation with audit and statement logging disabled for that session. | B00.4, B00.6 | Complete | Existing local DB verified CREATE/DROP SCHEMA auditing and zero SQL credential-literal log statements. The isolated staging PostgreSQL 17 image now also preloads pgAudit with `ddl,role`, rotates five 10 MB log files, and emitted 11 role/privilege audit events during B00.12.3 reconciliation. |

| B00.12 | [DB — Production role separation](database-operations-plan.md), [CI — Safe deployment](devops-deployment-pipeline-plan.md), [RLS — Ownership controls](rls-automated-query-scoping-plan.md) | Establish and prove the four-role baseline in a deployment target; track RLS-safe reporting/break-glass and production rollout as separate gated follow-ups. | B00.9, B00.12.1, B00.12.3 | In progress | Local isolated staging proves migrator/runtime/reporting/break-glass identities, runtime nonownership/no elevation, private migration ledger and migration-stable grants. Production role injection remains B00.12.3.1; reporting/break-glass grants remain B00.12.2 after tenant/RLS controls. |

| B00.12.1 | [DB — Role management](database-operations-plan.md), [CI — Safe deployment](devops-deployment-pipeline-plan.md) | Provision/reconcile migrator, runtime, reporting and dormant break-glass identities; enforce runtime DML only, private migration ledger, no app ownership/elevation, and verify catalog state. | B00.9 | Complete | `docker/staging-role-passwords.sql` handles password-bearing statements; `docker/staging-role-reconcile.sql` applies grants in a separate auditable session; `docker/verify-staging-roles.sql` fails closed. `backend/prisma/post-migrate-grants.sql` re-revokes ledger access after every deploy migration. Staging catalog: `mcp_app` owns 0 of 16 relations; all login roles are NOINHERIT, non-superuser and NOBYPASSRLS; migrator owns all 16; runtime ledger read denied; reporting base-table read denied; dormant break-glass has no membership. Fresh deploy applied 11 migrations and passed `/health/ready`. |


| B00.12.3 | [DB — Production role provisioning](database-operations-plan.md), [CI — Safe deployment](devops-deployment-pipeline-plan.md) | Inject role credentials into the staging deployment process; run idempotent role reconciliation and fail-closed verifier with audited grants. | B00.9, B00.12.1 | Complete | The isolated `mcp-staging` Compose job injected the ignored owner-only `docker/staging.env` values into `docker/provision-db-roles.sh`; the wrapper verified pgAudit ROLE logging before role reconciliation, ran grants in the audited session, and passed the role verifier. Staging reports `pgaudit.log=ddl,role`; 11 role/privilege audit events appeared in bounded DB logs. Runtime/reporting denial checks and `/health/ready` passed. |

| B00.12.3.1 | [DB — Production role provisioning](database-operations-plan.md), [CI — Safe deployment](devops-deployment-pipeline-plan.md) | Connect the role-provisioning wrapper to the production secret manager and deployment host; provision identities there and retain pgAudit evidence. | B00.8.1, B00.9.1, B00.12.3 | In progress | Added `.github/workflows/provision-production-db-roles.yml`: manual dispatch, protected `production` Environment, labeled self-hosted Compose runner, environment-secret injection, fail-closed pgAudit preflight/catalog verifier, and redacted 90-day audit artifact. Setup/run steps are in `document/production-db-role-provisioning-runbook.md`. GitHub CLI is unauthenticated; the production Environment/reviewers, runner, five secrets, Compose project variable and live production run cannot be configured or verified from this workspace. B00.8.1/B00.9.1 remain pending. |

| B00.13 | [DB — PgBouncer transaction pooling](database-operations-plan.md), [CI — Deployment topology](devops-deployment-pipeline-plan.md) | Add and test PgBouncer only when the deployed multi-process topology or measured connection pressure requires it; verify Prisma prepared-statement mode, transaction-local tenant context and direct migration path. | B00.9, B00.10, decision: multi-instance topology/connection target | Deferred | Gate checked 2026-10-31. Each Compose stack has one `node dist/main.js` API process and direct DB access; no PgBouncer or production multi-instance target. Snapshot: root DB 4 non-review sessions against max 200 (3 app idle, 1 exporter idle); staging 1 against max 100 (app idle). API CPU was below 0.5% in the same Docker stats snapshot. This is not peak-load evidence; no production connection budget or sustained saturation/wait data exists. Migration URL remains direct. Decision, exact activation criteria and future verification checklist are in the B00.13 amendment in `database-operations-plan.md`. |

| B00.14 | [DB — Read replica routing](database-operations-plan.md) | Provision a replica and route explicitly approved analytics/export reads; measure lag and prove fallback/consistency behavior with `pg_is_in_recovery()`. | B00.9, B00.10, decision: read workload and replica provider | Deferred | `ReadReplicaPrismaService` safely falls back to primary. No analytics/export consumer is approved, no provider/replica target exists, and no lag/read-load evidence justifies the cost. Reopen after a named read-heavy backend consumer and provider are selected; then test replica identity, lag threshold, fallback and read-after-write consistency before routing. |

| B00.15 | [DB — Production backup and recovery acceptance](database-operations-plan.md), [CI — Deployment recovery](devops-deployment-pipeline-plan.md) | Automate encrypted/offsite retention and isolated populated-copy restore; measure and approve production RPO/RTO and retain drill evidence. | B00.9, B00.2 | In progress | On 2026-10-31, created a custom-format backup from the running Compose PostgreSQL using `mcp-backup`; `mcp-verify-backup-restore` restored it to an isolated temporary DB, verified 18 public tables, and cleaned it up. This proves local populated-schema recovery only. Production target, encryption/key custody, offsite retention, scheduled automation, data-count checks, and approved/measured RPO/RTO remain open. |


### Stage 1 — Identity, authentication and organization backend

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B10.1 | [AUTH — Identity schema and credential primitives](authentication-infrastructure-gap-plan.md) | Canonical User/Organization/Membership schema, password hashing, token/JWT verification, key/JWKS contract and migrations. | B00.3, B00.7, B00.5 | Complete | AUTH entry and Prisma migrations. |
| B10.2 | [AUTH — Auth service and guards](authentication-infrastructure-gap-plan.md) | Registration/login/verification/reset, verified principal, public-route allowlist, auth throttling and safe failure behavior. | B10.1 | Complete | AUTH entry; verify current commands when updating evidence. |
| B10.3 | [AUTH — Production auth hardening](authentication-infrastructure-gap-plan.md) | Confirm no secret/token leakage in logs, safe cookie/CSRF behavior and production key/config fail-fast behavior. | B10.2, B00.8 | Complete | AUTH/SESSION security evidence; keep email-token logging issue visible in B13. |
| B11.1 | [AM — Password, OAuth and account linking](authentication-methods-plan.md) | Password flow and supported OAuth flows; state/PKCE/replay checks and deterministic account-linking rules. | B10.2 | Complete | AM integration evidence. |
| B11.2 | [AM — SSO, magic link and API keys](authentication-methods-plan.md) | SAML, magic-link and API-key flows; one-use/expiry/revocation and disabled-when-unconfigured checks. | B10.2 | Complete | AM integration evidence. |
| B11.3 | [AM — MFA](authentication-methods-plan.md) | TOTP/WebAuthn/recovery flows, encrypted secrets, anti-replay and recovery acceptance. | B10.2 | Complete | AM integration evidence. |
| B12.1 | [SESSION — Session and refresh-token persistence](session-token-architecture-plan.md) | Opaque refresh verifier at rest, session lifecycle, atomic rotation/reuse revocation, expiry and authoritative access checks. | B10.1, B10.2 | Complete | Session implementation and integration suite recorded. |
| B12.2 | [SESSION — Cookie, CSRF and organization switching](session-token-architecture-plan.md) | Persisted-expiry cookies, CSRF-protected refresh/logout, session listing/revocation, org switch and MFA continuity. | B12.1, B11.3 | Complete | 2026-10-28 SESSION evidence. |
| B12.3 | [SESSION — Signing-key lifecycle](session-token-architecture-plan.md) | Choose secret-manager/key provider; implement dual-key overlap/rotation, JWKS publication, rollback and multi-instance consistency. | B10.1, B00.9, decision: provider | Pending | Provider/credentials not configured. |
| B12.4 | [SESSION — Concurrent load acceptance](session-token-architecture-plan.md) | Run and retain 10K concurrent-user/load results, including refresh contention, DB pool, latency and failure thresholds. | B12.1, B00.9, decision: load target | Pending | No load target/runner evidence. |
| B12.5 | [SESSION — Revocation acceleration decision](session-token-architecture-plan.md), [REDIS — Redis infrastructure](redis-infrastructure-gap-plan.md) | Resolve plan conflict: PostgreSQL remains authoritative; decide whether Redis is required now or explicitly deferred to Stage D. If required, use the REDIS chunks first. | B12.1, B30.1 | Pending | Do not add a second authority or silently pull REDIS forward. |
| B13.1 | [MT — Organization lifecycle and membership backend](multi-tenancy-plan.md) | Create/list/read/update/deactivate organizations; membership list/invite/role change/removal with server-side authorization and transactional safeguards. | B10.1, B10.2 | Complete | MT backend entry and `multi-tenancy.integration.spec.ts`. |
| B13.2 | [MT — Invitation and organization API-key backend](multi-tenancy-plan.md) | Hash one-use invite secrets, enforce expiry/email/org checks; scoped API-key CRUD, masked list, one-time secret display and revocation. | B13.1, B10.2 | Complete | MT integration evidence. |
| B13.3 | [MT — Delivery and security release gates](multi-tenancy-plan.md), [EMAIL — Email notification system](email-notification-system-plan.md) | Stop logging verification/reset tokens; deliver verification/reset/invitation messages through approved delivery and verify delivery failure behavior. | B10.3, B30.5 | Pending | EMAIL/JOBS absent; treat token logging as pre-production blocker. |
| B13.4 | [MT — Cross-module authorization and audit integration](multi-tenancy-plan.md), [RBAC — Authorization](rbac-authorization-plan.md), [AUDIT — Audit trail](audit-log-activity-trail-plan.md) | Replace duplicated local owner/admin checks where appropriate with shared policy and append-only audit events; cover denial and privilege changes. | B13.1, B22.1, B22.4 | Pending | RBAC/AUDIT not implemented. |

### Stage 2 — Tenant context, schema ownership and isolation

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B20.1 | [TENANT — Verified context and transaction boundary](multi-tenancy-infrastructure-gap-plan.md), [DB — Database operations](database-operations-plan.md) | Derive tenant only from verified principal; immutable async context; require context before DB work; parameterized `app.tenant_id` in one interactive transaction. | B10.2, B00.7 | Complete | 2026-10-28 TENANT/CTX evidence; unit and live transaction tests. |

| B20.2 | [CTX — HTTP tenant resolution](tenant-context-resolution-plan.md) | Resolve active organization and membership post-auth; ignore forged headers; distinguish public/null from missing context; fail closed. | B20.1, B10.2 | Complete | CTX test evidence. |

| B20.3 | [ISO — Isolation inventory and threat model](data-isolation-architecture-plan.md) | Maintain authoritative model classification, tenant FK/index review, identity-bootstrap path, privilege boundaries and threat assumptions. | B20.1, B10.1 | In progress | Current 15-model inventory and threat notes in previous tracker version; refresh when schemas land. |

| B20.4 | [TENANT — Tenant data model contracts](multi-tenancy-infrastructure-gap-plan.md), [ISO — Isolation architecture](data-isolation-architecture-plan.md) | For each tenant-owned domain model, define organization ownership, composite parent references, unique constraints, indexes, lifecycle and RLS eligibility before migration. | B20.3, owning domain plan schema | Pending | No TOOL/BACK/AUDIT/PII data-plane tables yet. |

| B20.5 | [TENANT — Authentication bootstrap and database roles](multi-tenancy-infrastructure-gap-plan.md), [DB — Database operations](database-operations-plan.md) | Define safe pre-context auth reads; split runtime/migrator/reporting/break-glass roles; runtime is non-owner/NOBYPASSRLS; verify grants and connection mode. | B20.1, B20.3, B00.9, B00.12.1 | In progress | B00.12.1 supplies and verifies the four-role baseline and migration-ledger boundary. Remaining auth lookups include refresh-token-hash-to-session in `SessionService.refresh`, API-key lookup before principal creation, and MFA challenge reads before auth completes; their safe pre-context access path needs an approved design. Do not enable RLS on those rows until the B20.3/B20.6 model/query registry defines and tests that path. Production connection-mode evidence also awaits an actual target. |
| B20.6 | [TENANT — End-to-end query adoption](multi-tenancy-infrastructure-gap-plan.md) | Route every tenant-owned service query through the one transaction client; add two-tenant CRUD/foreign-reference tests and missing-context denial. | B20.4, B20.5, tenant-owned domain services | Pending | No tenant-owned business-data services currently use the helper. |
| B20.7 | [CTX — MCP, worker and cross-service context](tenant-context-resolution-plan.md), [MCPRT — MCP runtime](mcp-protocol-runtime-plan.md), [JOBS — Background jobs](background-job-infrastructure-plan.md) | Resolve only from authenticated MCP session/verified internal envelope; propagate correlation/tenant identity to workers; test stream disconnect, retry and forged-context rejection. | B20.2, B22.11, B22.4, B30.3 | Pending | MCPRT/JOBS are not implemented. B30.4 consumes this trusted-context contract. |
| B20.8 | [ISO — Integrity and isolation readiness](data-isolation-architecture-plan.md) | Add reviewed cross-entity consistency constraints (session↔membership, refresh↔session, API-key/inviter↔membership) and only measured nonredundant indexes. | B20.3, B20.4 | Pending | Candidate constraints/indexes recorded; no migrations yet. |
| B20.9 | [TENANT — RLS rollout readiness](multi-tenancy-infrastructure-gap-plan.md), [ISO — Isolation architecture](data-isolation-architecture-plan.md) | Rehearse expand/validate/contract and restore on isolated populated copy; prove runtime role, pool reuse, rollback/forward repair, tenant A/B isolation. | B20.4, B20.5, B20.6, B21.2 | Pending | RLS data tables/policies absent. |
| B21.1 | [RLS — Approved model registry and query-scoping rules](rls-automated-query-scoping-plan.md) | Register only approved tenant models; define behavior for unique, create/update/delete, bulk, nested/relation, aggregate/groupBy and global models. | B20.4, B20.6 | Blocked | TENANT data model/query adoption gate not met. |
| B21.2 | [RLS — PostgreSQL policies and ownership constraints](rls-automated-query-scoping-plan.md) | Add USING/WITH CHECK, forced RLS where appropriate, immutable organization ownership and tenant-consistent parent constraints. | B21.1, B20.5 | Blocked | No eligible tenant data tables/policies. |
| B21.3 | [RLS — Raw query controls, drift audit and isolation tests](rls-automated-query-scoping-plan.md) | Audit catalog/schema drift; test raw/nested/bulk paths and actual runtime role across tenants, missing context, rollback and reused connections. | B21.2, B20.9 | Blocked | Must not claim arbitrary-SQL injection protection from a caller-set custom GUC. |
| B00.12.2 | [RLS — Ownership controls](rls-automated-query-scoping-plan.md), [DB — Reporting and break-glass grants](database-operations-plan.md) | Grant reporting only reviewed safe views and enable break-glass only under audited approval after tenant policies/ownership controls exist; revoke membership, table grants and sessions after use. | B00.11, B21.2, B21.3 | Blocked | Tenant-owned tables/policies and RLS drift/isolation tests do not exist. Reporting and dormant break-glass intentionally receive no business-table grants. `docker/breakglass-access.sh` requires pgAudit ROLE logging, incident ID, approver and <=2-hour expiry. Activation was not exercised because no approved incident exists. This item is placed after its Stage 2 prerequisites so Stage 0 does not wait on a later-stage dependency. |

### Stage 3 — Authorization and core backend product services

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B22.1 | [RBAC — Permission model and evaluation](rbac-authorization-plan.md) | Canonical permissions/roles, tenant-local checks, policy evaluation and denial semantics; plan/feature flags never grant permissions. | B10.1, B20.1 | Pending | RBAC plan is pending. |
| B22.2 | [RBAC — Guards, ownership and platform boundary](rbac-authorization-plan.md) | Apply consistent guards to management APIs; separate tenant ADMIN from platform elevation; deny-by-default tests. | B22.1, B20.5 | Pending | No platform break-glass authorization contract implemented. |
| B22.3 | [AUDIT — Durable audit schema and writer](audit-log-activity-trail-plan.md) | Tenant-scoped append-only event schema, actor/correlation/target fields, redaction, retention and transactional write contract. | B20.4, B22.1 | Pending | No AuditEvent model/service. |
| B22.4 | [AUDIT — Coverage, query API and integrity](audit-log-activity-trail-plan.md) | Record auth/admin/security/data changes; protect from mutation; authorized paginated access and retention verification. | B22.2, B22.3, B20.6 | Pending | Depends on RBAC and tenant table/RLS decisions. |
| B22.5 | [BACK — Backend service registry](backend-service-registry-proxy-plan.md) | Tenant-owned backend records, URL/SSRF validation, credential reference contract, version/status and owner authorization. | B20.4, B22.1, B22.3 | Pending | No backend registry. |
| B22.6 | [BACK — Safe HTTP executor and proxy](backend-service-registry-proxy-plan.md) | One generic executor path with DNS/IP SSRF defenses, timeouts, response limits, auth-mode allowlist, redaction and observability. | B22.5, B00.5, B00.6 | Pending | Per-backend credential mapping remains a product configuration decision. |
| B22.7 | [PII — Classification and policy model](privacy-pii-protection-plan.md) | Define classified fields and tenant policies; distinguish runtime PII handling from legal/compliance claims. | B20.4, B22.3 | Pending | No PII policy schema. |
| B22.8 | [PII — Request/response scan and sanitization](privacy-pii-protection-plan.md) | Apply policy at executor boundary; fail safely, emit redacted audit/metrics, test bypass and malformed payload paths. | B22.6, B22.7 | Pending | BACK executor is prerequisite. |
| B22.9 | [TOOL — Tool registry and versioning](tool-registry-publishing-plan.md) | Tenant-owned tools, immutable versions/schema validation and backend association with tenant-consistent constraints. | B22.5, B22.1, B22.3, B20.6 | Pending | BACK and shared tenant services required. |
| B22.10 | [TOOL — Publication, access policy and execution snapshot](tool-registry-publishing-plan.md) | Publish/revoke workflow, fixed backend/auth/schema/PII snapshot, permission checks and audit events. | B22.8, B22.9, B22.4 | Pending | Avoid mutable published behavior without versioned snapshot. |
| B22.11 | [MCPRT — MCP protocol and transport](mcp-protocol-runtime-plan.md) | Official SDK, JSON-RPC contract, `/mcp` transport/session lifecycle, SSE cleanup and MCP-specific error compliance. | B22.9, B22.10, B10.2, B22.1 | Pending | No MCP runtime. |
| B22.12 | [MCPRT — Authenticated dispatch and tool calls](mcp-protocol-runtime-plan.md) | Authenticate session, authorize tenant/tool, call sole BACK executor path, enforce PII policy, correlate/audit and handle timeouts. | B22.6, B22.8, B22.10, B22.11 | Pending | Core backend value path; require end-to-end isolation tests. |

### Stage 4 — Redis, durable jobs and email

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B30.1 | [REDIS — Redis infrastructure](redis-infrastructure-gap-plan.md) | Redis service/config, validated connection settings, health, TLS/auth boundary, client factory and failure policy. | B00.5 | Pending | Stage D; no Redis implementation. |
| B30.2 | [ROPS — Redis operations](redis-operations-plan.md) | Persistence/eviction, metrics/alerts, backup/recovery and operational runbooks; prove safe reconnect and loss behavior. | B30.1, B00.6, B00.9 | Pending | ROPS depends on REDIS. |
| B30.3 | [JOBS — Durable queue and outbox](background-job-infrastructure-plan.md) | Transactional outbox, versioned event envelope, idempotent consumer receipt, retries/backoff, dead letter and graceful shutdown. | B00.7, B30.1 | Pending | DB state and outbox must commit atomically. |
| B30.4 | [JOBS — Worker identity and tenant context](background-job-infrastructure-plan.md), [CTX — Tenant context](tenant-context-resolution-plan.md) | Trusted job envelope, tenant/actor validation, same scoped transaction invariant, deduplication and cross-tenant rejection. | B30.3, B20.1, B20.7, B22.2 | Pending | No worker implementation. |
| B30.5 | [EMAIL — Provider abstraction and delivery](email-notification-system-plan.md) | Choose provider, store credentials as secrets, implement retry/idempotency, templates as backend-owned content and delivery status. | B30.3, B10.2, B00.9 | Pending | Provider and credentials absent. |
| B30.6 | [EMAIL — Auth and invitation integration](email-notification-system-plan.md), [AUTH — Authentication](authentication-infrastructure-gap-plan.md), [MT — Multi-tenancy](multi-tenancy-plan.md) | Replace manual/logged tokens with secure verification/reset/invitation delivery; test expiry, replay, suppression and provider failure. | B30.5, B13.3 | Pending | Required before enabling these flows for customers. |

### Stage 5 — Catalogue, quotas and tenant lifecycle

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B40.1 | [CAT — Product and price catalogue](product-price-catalog-plan.md) | Stable product/price IDs and revisions, currency/interval rules, immutable history and server-only catalogue access. | B10.1 | Pending | No commercial catalog. |
| B40.2 | [QUOTA — Entitlement resolution](tenant-config-quotas-feature-flags-plan.md) | Resolve effective plan limits/features from CAT and tenant overrides; version changes and fail closed on uncertainty. | B20.4, B22.1, B30.1, B40.1 | Pending | All listed prerequisites absent/incomplete. |
| B40.3 | [QUOTA — Atomic usage reservations](tenant-config-quotas-feature-flags-plan.md) | Reserve/commit/release usage atomically and idempotently; avoid cache as source of truth; test concurrent limit races. | B40.2, B30.3 | Pending | No usage accounting. |
| B40.4 | [LIFE — Tenant provisioning and lifecycle](tenant-provisioning-lifecycle-plan.md) | Create/suspend/reactivate/deactivate tenant with idempotent state machine, RBAC, audit and durable events. | B20.6, B22.2, B22.4, B30.3, B30.6, B40.2 | Pending | Dependencies are ordered before lifecycle. |
| B40.5 | [LIFE — Tenant export/deletion and recovery](tenant-provisioning-lifecycle-plan.md), [ISO — Isolation](data-isolation-architecture-plan.md) | Define deletion hold/retention, export, erase, tenant isolation and recovery evidence with legal/security policy inputs. | B40.4, B22.4, B50.4 | Pending | Retention/legal rules require owner decisions. |

### Stage 6 — Billing and payment processing

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B50.1 | [SUB — Subscription lifecycle](subscription-lifecycle-plan.md) | Subscription state machine, tenant ownership, catalogue snapshots and reconciled provider-independent status transitions. | B40.1, B20.4, B30.3, B40.2 | Pending | No subscription schema/service. |
| B50.2 | [SUB — Provider synchronization and entitlement handoff](subscription-lifecycle-plan.md), [QUOTA — Quotas](tenant-config-quotas-feature-flags-plan.md) | Idempotently reconcile subscription events and expose effective entitlement changes; audit every transition. | B50.1, B40.3, B22.4 | Pending | No billing provider decision/evidence. |
| B50.3 | [CHECK — Checkout and payment processing](checkout-payment-processing-plan.md) | Backend checkout/payment intent, idempotency, amount/currency validation and server-side success state; never trust browser redirect. | B50.1, B00.9 | Pending | Provider credentials and rollout environment absent. |
| B50.4 | [INHOOK — Inbound webhook event processing](webhook-event-processing-plan.md) | Verify raw-body signature, persist deduplicated event receipt, durable queue, replay protection, retries and reconciliation. | B50.1, B30.3, B00.5 | Pending | No webhook endpoint/provider. |

### Stage 7 — Settings, assets, search and outbound webhooks

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B60.1 | [SET — Settings/profile backend](settings-profile-management-plan.md) | Tenant/user settings schema, validation, authorization, versioning and audit; separate secrets from ordinary settings. | B20.6, B22.2, B22.4, B40.4 | Pending | No settings service. |
| B60.2 | [FILE — File storage and asset backend](file-storage-asset-management-plan.md) | Choose object store, private bucket/access policy, signed upload/download, malware/content checks, tenant ownership and lifecycle. | B20.6, B22.2, B30.3, B40.3, B00.9 | Pending | Storage provider/credentials absent. |
| B60.3 | [SEARCH — Tenant-safe search/filtering](search-filtering-plan.md) | Search indexes/query filters, validated sort/filter allowlists, tenant/RBAC enforcement, pagination and index rebuild strategy. | B20.6, B22.2, B00.5 | Pending | Search engine and data domains not chosen. |
| B60.4 | [OUTHOOK — Outbound webhook delivery](webhook-delivery-outbound-plan.md) | Tenant endpoint registry, SSRF defense, secret/signature rotation, durable delivery, retry/backoff, idempotency and delivery audit. | B30.3, B20.6, B22.2, B22.4, B40.3 | Pending | Depends on durable jobs and tenant controls. |

### Stage 8 — Security, compliance and administration backend

| Chunk | Plan (requirement source) | Deliverable / exit check | Depends on | Status | Evidence |
|---|---|---|---|---|---|
| B70.1 | [CORE — Security hardening](security-hardening-plan.md) | Backend threat remediation, secure defaults, dependency/security gates, secret handling, abuse controls and penetration-test findings. | B10.2, B22.2, B00.5, B00.8 | Pending | Production dependency audit reports 5 high and 48 moderate advisories; triage/update dependencies in a compatible security slice. CI reports high findings and blocks critical findings. |
| B70.2 | [IP — IP allowlisting](ip-allowlisting-network-security-plan.md) | Tenant allowlist model, trusted proxy/IP parsing, Redis-backed enforcement, audit and safe lockout recovery. | B10.2, B20.6, B22.2, B30.1, B22.4 | Pending | Cannot trust arbitrary forwarded headers. |
| B70.3 | [COMP — Compliance/data privacy backend](compliance-data-privacy-plan.md) | Data classification, processing/retention records, subject request workflows, legal holds, export/erase controls and evidence. | B40.5, B22.4, B30.3, B60.1, B60.2 | Pending | Legal basis, jurisdiction and retention decisions required. |
| B00.16 | [DB — Workload-specific vacuum and seed operations](database-operations-plan.md), [AUDIT — Audit schema](audit-log-activity-trail-plan.md), [JOBS — Durable jobs](background-job-infrastructure-plan.md), [LIFE — Tenant lifecycle](tenant-provisioning-lifecycle-plan.md), [COMP — Data governance](compliance-data-privacy-plan.md), [SUB — Billing schemas](subscription-lifecycle-plan.md) | Add per-table autovacuum, partition/retention jobs, tenant export and ordered module seeds only after owning models, retention rules and workload measurements exist. | B22.3, B30.3, B40.1, B40.5, B50.1, B70.3, decision: data retention/workload | Deferred | Baseline environment-specific User/Organization/Auth seeds, schema docs and global PostgreSQL autovacuum are covered by B00.7. Domain seeds, tenant export/retention and per-table vacuum settings have no eligible models/workload/approved retention policy yet. Execute only after every listed owning chunk and the retention/workload decision is complete; place here after those cross-stage prerequisites to avoid a Stage 0 ordering cycle. |
| B70.4 | [ONBOARD — Onboarding backend contracts](onboarding-setup-wizard-plan.md) | Backend setup state, idempotent bootstrap/provisioning tasks, authorized completion checks and audit events. | B40.4, B60.1 | Pending | Frontend wizard excluded. |
| B70.5 | [ADMIN — Platform administration APIs](platform-admin-dashboard-plan.md) | Restricted platform operator APIs, separate platform credentials/roles, explicit scoped actions and durable audit. | B22.2, B22.4, B60.3 | Pending | Admin UI excluded; no broad RLS bypass. |

### Cross-cutting delivery and recovery gates

These gates apply to each relevant chunk above and are not optional “cleanup” after implementation.

| Gate | Plan | Required proof | Applies to | Status |
|---|---|---|---|---|
| G1 — Contract and migration review | [Execution contract](plan-execution-contract.md), owning plan | Verify package/API versions, schema diff, migration ownership and backward compatibility before implementation/merge. | Every schema/API chunk | Ongoing |
| G2 — Positive and negative behavior | [Execution contract](plan-execution-contract.md), owning plan | Success, denial, invalid input, auth failure, idempotency/replay and redaction tests as relevant. | Every runtime chunk | Ongoing |
| G3 — Tenant isolation | [Execution contract](plan-execution-contract.md), [TENANT](multi-tenancy-infrastructure-gap-plan.md), [RLS](rls-automated-query-scoping-plan.md) | Two-tenant CRUD/foreign references, missing context, raw/nested/bulk queries, actual runtime role and pool reuse. | Tenant-owned data paths | Pending until B21.3 |
| G4 — Migration recovery | [Execution contract](plan-execution-contract.md), [CI](devops-deployment-pipeline-plan.md) | Isolated populated-copy rehearsal; compatible app rollback/forward repair; never remove tenant columns or turn off live RLS. | Persistent schema changes | Partial baseline; per-slice proof required |
| G5 — Operability and rollout | [CI](devops-deployment-pipeline-plan.md), [OBS](observability-stack-plan.md) | Immutable artifact, health/readiness, safe logs/metrics, staging/canary, thresholds and previous compatible artifact. | Production-bound chunks | Pending |
| G6 — Production readiness decisions | [Execution contract](plan-execution-contract.md) | Assign workload/capacity/SLO/RPO/RTO/retention, hosting region and named operational owner. | Before production launch | In progress |

## Dependency order at a glance

`B00 platform → B10 identity/auth → B11 auth methods + B12 sessions + B13 organization backend → B20 tenant context/model/roles → B21 RLS → B22 RBAC/audit/backend proxy/PII/tools/MCP → B30 Redis/jobs/email → B40 catalogue/quotas/lifecycle → B50 subscriptions/payments/webhooks → B60 settings/files/search/outbound hooks → B70 hardening/compliance/admin.`

Within this order, independent work may run in parallel after prerequisites are met. In particular, OBS/CI hardening can continue throughout. EMAIL/JOBS are later in the roadmap, but the current auth-token logging issue means production use of verification/reset flows must remain disabled or be made safe before customer exposure. RLS is intentionally downstream of tenant data model and identity-bootstrap decisions; it must not be started by globally filtering auth tables.

## Gaps and decisions not adequately covered by an owned implementation plan

The following are visible in the execution contract, status evidence or dependencies but do not have a complete, actionable plan with a named owner and acceptance test. Add/assign these before production or before starting the dependent chunk.

1. **Production identity and key operations:** issuer/audience/domain ownership, signing-key ceremony/rotation/recovery, emergency key revocation, and multi-instance consistency. GitHub `production` Environment secrets are the selected role-provisioning path; signing-key operations remain unassigned.
2. **Workload and service-level objectives:** expected request/concurrency/data volumes, latency/error SLOs, capacity-sizing method, autoscaling thresholds, production database sizing, and agreed RPO/RTO. Sample numbers in plans are not project commitments.
3. **Hosting and deployment ownership:** selected production cloud/region, network boundaries, TLS/DNS, approval owner, rollback operator and incident contact. Staging uses Compose and production provisioning is wired for a protected GitHub Environment/self-hosted Compose runner, but those production resources are not configured.
4. **Database role lifecycle:** production role creation/rotation, schema ownership, secret rotation and role bootstrap/recovery. Staging role separation is verified; the protected production provisioning workflow awaits Environment, runner, secrets and a live run.
5. **RLS trust boundary:** a reviewed design for how `app.tenant_id` is set and what arbitrary SQL under the runtime role can do. A custom GUC prevents accidental missing filters but is not an unforgeable identity against arbitrary SQL injection. Plan a least-privilege/SQL-injection defense review before describing RLS as a complete security boundary.
6. **Authentication bootstrap under RLS:** explicit, tested path for login, refresh, JWT/session validation, API-key lookup, public auth and organization switching before tenant context. No safe policy/role contract is finalized for these reads.
7. **Tenant data ownership and onboarding semantics:** canonical tenant creator, initial owner membership, membership transfer/deletion rules, organization slug lifecycle, cross-tenant sharing, and how global/control-plane rows are classified. These need decisions before B20.4/B40.4.
8. **Backend credential integration contract:** per-backend authentication modes, secret reference format, rotation, token exchange/delegation and audit policy. The contract forbids blindly forwarding platform MCP tokens; provider-specific credentials still need product configuration and tests.
9. **Email and notification policy:** provider, sender/domain verification, deliverability/bounce/suppression handling, secret ownership, and safe behavior when delivery is unavailable. EMAIL plan needs project-specific provider and operational decisions.
10. **Billing legal/operational contract:** payment provider, supported currencies/tax jurisdiction, invoice/receipt responsibility, refunds/disputes, reconciliation and financial record retention. Billing plans describe mechanisms but project policy/provider is not chosen.
11. **Data governance decisions:** jurisdiction/residency, legal basis, retention schedule, legal hold, deletion exceptions, subprocessors and breach response owner. COMP cannot implement these policy decisions on its own.
12. **Backup and disaster recovery targets:** automated backup schedule/retention, encryption/key recovery, offsite copy, restore cadence and measured recovery test. A local backup/restore drill exists, but production targets/automation are not assigned.
13. **Security incident and privileged access operations:** on-call/incident response, break-glass approval and expiry, audit review, credential compromise procedure, and vulnerability remediation SLA. AUDIT/ADMIN plans supply components but not the full operational process.
14. **API compatibility and deprecation ownership:** supported client versions and migration windows for REST/MCP contracts, schema evolution policy and compatibility test ownership. The execution contract states rules but no release owner/cadence.
15. **Required plan reconciliation:** update `modules.md` statuses for CI, TENANT, CTX and ISO to match this register; reconcile SESSION’s Redis dependency with Stage D; remove or clearly mark historical greenfield/current-state statements in plan bodies that conflict with the present repository and execution amendment.

These gaps do not automatically block local backend development. They block only the chunks and launch gates that depend on them; keep those rows pending until an owner records the decision and acceptance evidence.
