# Plan execution contract

Status: active. Revision: 2026-10-31.

## Current repository and execution authority — 2026-10-31

The backend, Prisma schema/migrations, Compose deployment, CI workflows and frontend now exist. The 2026-10-26 fresh-start description below is historical and does not describe the current checkout. Runtime evidence and open work are recorded in [implementation-status.html](implementation-status.html); completed chunks are recorded in [implementation-complete.md](implementation-complete.md). This contract defines shared implementation rules; [modules.md](modules.md) defines plan ownership and the acyclic delivery lanes.

### Dependency rules to prevent deadlocks

1. A prerequisite is a delivered **contract or interface** required by the dependent slice. It does not mean every feature or every chunk in the upstream plan/stage is complete.
2. Avoid umbrella prerequisites such as “all tenant services,” “all audit coverage,” or “all RLS adoption.” Scope foundation chunks to currently existing models and interfaces. Each new domain chunk must deliver its own tenant transaction, model policy/RLS decision, shared permission checks, audit events and migration/rollback evidence.
3. Consumers may implement against a stable contract while provider live credentials, hosted deployment, load tests or production evidence remain open. Mark those as release/readiness gates; they do not block unrelated local feature code.
4. Split cross-stage integration into a late acceptance slice. It must not be a prerequisite for the foundation or product features that provide its inputs.
5. A deferred/blocked chunk cannot be a global stage gate unless its capability is required by the stage's stated release target. Record the exact consumer and decision that reopens it.
6. Before adding a dependency, verify that the prerequisite does not itself require the dependent chunk or a later consumer. If both need each other, extract a small shared contract/interface first and let each chunk implement its side independently.

### Scope correction for tenant, authorization and audit gates — 2026-10-31

The earlier broad B20.6 “all tenant services” gate formed an implicit wait loop: future BACK/TOOL/PII/AUDIT services were listed as work required to finish B20.6, while those services depended on B20.6 and full audit/RLS completion. The revised boundary is: B20.5 gates only pre-context authentication tables; B20.6 covers existing authenticated tenant queries; B21 policies and B20.9 rehearsals cover only currently approved models and repeat for each newly added model. B22.3 is the shared audit writer contract. B22.4 closes existing identity/organization audit coverage and audit reads; each future domain emits its own audit events using B22.3 and does not wait for global coverage. B20.7 remains late MCP/worker integration.

## Precedence and ownership

The execution amendment at the top of each plan and this contract take precedence over conflicting examples below it. modules.md is the dependency index. Existing source and migrations describe what is implemented. This contract changes planning only; it does not claim that implementation defects are fixed.

## Historical reset note (2026-10-26; superseded)

This section records the repository state immediately after the 2026-10-26 reset. It is retained as history only; the current repository authority is the section above.

Absent: `src/`, `prisma/schema.prisma`, migrations, `package.json`, lockfile, `node_modules/`, `dist/`, `Dockerfile`, `compose.yaml`, `monitoring/`, `tsconfig*`, `nest-cli.json`, `eslint.config.mjs`, `.env`, `.env.example`. There is no NestJS application, no data model, no Docker image, no container stack, no Prometheus/Grafana/Loki config, no environment template. There is no runtime to harden, no legacy data to migrate, no stub guard to upgrade, no 9-model registry schema to extend. The project is a greenfield build.

Each plan in `document/` is now the build specification for its scope. "Current state" references anywhere in the plans mean the fresh-start baseline above — not inherited code behavior. A target schema, event catalogue, or package table is not implementation evidence. Model counts, queue counts, and metric counts in individual plans are proposals until a lockfile and migration land under this baseline.

## Canonical model and interface owners

| Area | Owner | Reconciliation rule |
|---|---|---|
| User, Organization, Membership, Session | AUTH section 9 | One migration source; other plans add relations/fields through reviewed changes. |
| Identity enums | AUTH | Use OrganizationStatus, OrganizationPlan, MembershipRole and MembershipStatus. Legacy OrgStatus/OrgPlan/PlanTier/MemberRole sketches are not separate enums. PRO maps to PROFESSIONAL; DELETED maps to the deletion workflow, not ACTIVE. |
| organizationId/context/RLS | TENANT | UUID organizationId maps to organization_id; app.tenant_id is the only RLS setting. |
| Permission names/evaluation | RBAC | Tenant flags/plan tiers cannot grant a permission. ADMIN role is tenant-local; platform elevation is separate. |
| Catalogue/entitlements | CAT | Commercial definitions have stable IDs and revisions; QUOTA enforces their effective values, SUB reconciles payment state. |
| Durable events/outbox | JOBS | Domain transaction writes state and event atomically; adapters provide retryable delivery. |
| Audit schema and retention | AUDIT | `AuditEvent` is a new tenant-scoped model introduced by the audit plan; no legacy table carries over from a prior build. |
| MCP protocol runtime (JSON-RPC 2.0, SSE transport, tool catalog, call dispatch) | MCPRT | The Core Value Module. No prior runtime inherits; MCPRT is the single owner of `/mcp` and the official MCP SDK integration. |
| Backend service registry and HTTP proxy (upstream destinations, SSRF guard, timeouts, auth modes) | BACK | Single executor path for every upstream call. Auth modes are a reviewed allowlist; no destination-specific branches. |
| Tool registry, versioning, publication, access policies | TOOL | Owns the tool lifecycle. Publication snapshots fix destination, auth mode, schema and PII policy at publish time. |
| Request/response PII scanning and sanitization | PII | Operational data protection hooked into the executor; distinct from compliance/legal data-privacy obligations (COMP). |
| Project scaffolding (NestJS skeleton, TypeScript config, Dockerfile, compose, monitoring configs, .env.example) | SCAF | First plan to deliver. All other plans assume SCAF has produced a bootable application. |
| Redis clients/cache/queue factory | REDIS | ROPS adds operations; neither defines a competing client layer. |
| REST errors and pagination | GW | MCP wire responses remain SDK/JSON-RPC compliant; do not envelope /mcp with REST response interceptors. |
| Production infrastructure | CI | Bootstrap CI starts now; deployment follows delivered application slices. |

The selected shared PostgreSQL + discriminator + RLS architecture and custom-auth MVP with optional external IdP mode are retained from the existing plans. A new tenancy mode, vendor or runtime engine requires an explicit subsequent decision.

## Identity and credential boundary

AUTH owns the verified principal: stable user ID, issuer/subject, selected organization ID and active membership. Validate signature, issuer, audience, algorithm, expiry and not-before against configured trust; reject untrusted tenant/role headers. Membership authorization is rechecked server-side and cached only with a bounded revocation policy. Actor fields come from this principal.

Public endpoints are a reviewed allowlist of health and required auth callbacks/JWKS; management, privacy and MCP are never made public to ease migration. Metrics uses an authorized scrape identity or an explicitly restricted network endpoint with corresponding integration tests. Authentication failures do not fall back to development-token.

Platform access tokens and upstream backend credentials are different security contexts. Do not blindly forward a newly self-issued MCP JWT to any upstream backend. Implement verified delegation/token exchange or service credentials for each registered backend only after that destination's actual credential contract is recorded and reviewed. Each backend's credential contract is configured per BackendService; no destination-specific conversion is hardcoded in the executor.

Password reset/verification and refresh secrets are stored as non-reversible verifiers, never plaintext. One-use tokens expire and consume atomically. Cookies/CSRF apply to enabled cookie-auth routes; machine bearer APIs use their documented credential contract.

## Transaction and RLS invariant

Use the existing TENANT withSetLocal callback approach as the single execution boundary: begin a Prisma interactive transaction, parameterize set_config('app.tenant_id', organizationId, true) on tx, execute every associated query through that same tx, then commit/rollback. Helpers receive tx. No nested independent transactions or base Prisma client calls from the callback. No standalone SET LOCAL followed by a pool query.

Reject missing/invalid context before querying. The policy reads NULLIF(current_setting('app.tenant_id', true), '')::uuid and uses USING plus WITH CHECK as appropriate. Tenant-owned child/parent references require composite tenant-consistent constraints; organizationId cannot be mutated to transfer ownership.

Separate runtime, migration, reporting and break-glass roles. Runtime cannot be superuser, table owner, BYPASSRLS or inherit an elevation role. FORCE ROW LEVEL SECURITY is applied and tested where owner access is relevant. Platform access uses a separate restricted path and credentials with durable audit, not a caller-controlled flag. Test the actual deployed pooling mode. Session pooling does not itself make SET LOCAL unsafe; transaction boundaries and stale session-level settings are the relevant invariant.

Backfill follows expand/backfill/validate/contract: create a default organization only after confirming ownership of existing data; add nullable keys, populate in bounded batches, detect orphan/cross-tenant links, validate constraints, then enforce NOT NULL and RLS. Rollback must never drop tenant columns or disable RLS on a live multi-tenant system. Prefer a compatible application rollback or a forward repair; rehearse recovery on an isolated restore.

## Delivery, idempotency and quota semantics

Durable event envelope includes event ID, event type, schema version, organization ID, actor ID where available, timestamp, correlation/causation IDs and minimal payload. Consumers authorize tenant ownership and deduplicate by consumer plus event ID. EventEmitter and Redis Pub/Sub are notification mechanisms, not the source of durable truth.

Receipt/processing/delivery states and retry attempts are persisted. Outbox and business state share one transaction; acknowledgement follows durable receipt. Worker crash/retry may repeat execution. External side effects need provider-supported idempotency or reconciliation; never promise exactly-once network effects. Idempotency keys bind tenant, operation and request hash; conflicting reuse returns a conflict.

Atomic quota reservation occurs before constrained work; commit/release is retry-safe. Cache misses load authoritative data; permission/tenant-status uncertainty fails closed. Cache-only optional features may degrade, while financial processing or durable queue writes must not silently succeed when Redis/storage is unavailable. Record the failure policy per consumer.

## API, observability and operations contract

Preserve /mcp, /admin and /health clients during the first security changes. Any REST prefix/version or response-envelope migration adds a compatibility window, OpenAPI fixtures and frontend/agentic client tests before removal. Use stable error codes and safe correlation IDs. Paginated lists have bounded page sizes and a stable unique sort tie-breaker; validate filters and sort fields.

Secrets live in environment/secret stores or references, never YAML plaintext, logs, audit payloads, metrics labels or error responses. Metrics labels avoid unbounded tenant/user IDs and URLs. Log collectors need constrained privileges; Docker socket access is not made safe merely by a read-only mount. Health probes distinguish process health from required dependency readiness; optional upstream API outages do not mark every pod unready.

CI installs from the lockfile, runs type/lint checks, real PostgreSQL integration tests and security scans; an empty test suite cannot pass a readiness gate. Domain code adds metrics as it ships. Set production capacity, latency, timeout, concurrency, retention, SLO, RPO and RTO targets from workload requirements and measurements before launch. These values are unspecified here; sample numbers below other plans are not commitments.

## Delivery gates

Every slice records plan ID, responsible engineer (unassigned until allocated), prerequisites, contract/schema migration, test commands/results, rollout, rollback and verifying commit.

- Before implementation: dependency interfaces exist or are included in the same bounded slice; package/API signatures match the installed version; generate the schema migration and review the diff.
- Before rollout: run success/denial/error tests, two-tenant isolation where relevant, concurrency/retry tests for state changes, redaction tests, and migration against an isolated copy of populated data.
- During rollout: use staging first, verify metrics and logs, then a bounded canary; abort on auth/isolation regression, migration integrity failures or the agreed error budget.
- Recovery: keep the previous compatible artifact, restore only into an isolated environment for validation, use forward data repair for irreversible migrations, and never enable a blanket auth/RLS bypass.
- Completion: schema, code, contract tests and recovery evidence must exist. Documentation correction alone never marks runtime security or compliance complete.

## Scope decision — Fresh-start, no existing code dependency (2026-10-26)

On 2026-10-26 the project team decided to start fresh. All prior application code, data model, build/deploy configuration, environment files, and monitoring configuration under `mcp/` were deleted. The surviving artefacts are the plans in `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. No plan derives its design from, carries forward, or compensates for the removed implementation. Every plan is read as the build spec for its scope on an empty filesystem.

What this changes across the plan set:

| Area | Previous assumption | New assumption |
|---|---|---|
| Project scaffold | Existing NestJS 11 + Prisma 6 skeleton with `src/`, `prisma/`, `package.json`, `tsconfig*`, `nest-cli.json`, `eslint.config.mjs`, `Dockerfile`, `compose.yaml` | Nothing. A new plan — [project-scaffolding-bootstrap-plan.md](project-scaffolding-bootstrap-plan.md) (SCAF) — is Stage A's first deliverable and produces the bootable skeleton. |
| Data model baseline | 9 registry/audit/privacy models (`BackendService`, `McpTool`, `McpToolVersion`, `ToolPublication`, `ToolAccessPolicy`, `ToolAuditEvent`, `PrivacyPolicy`, `PrivacyAllowedField`, `PrivacyRule`) | No models exist. Each plan defines its own tables in the greenfield schema. There is no legacy `ToolAuditEvent` to preserve; AUDIT owns a fresh `AuditEvent` table. |
| Auth starting point | Upgrade an existing `RequestTokenGuard` stub that only checks header shape | Build the whole auth pipeline (ConfigModule → jose JWT verification → session/refresh → middleware stack) from an empty `src/`. No stub to replace. |
| Multi-tenancy migration | Add `organizationId` to existing 9 models and backfill a default organization | Every model is designed tenant-scoped from day one. The TENANT plan still defines the AsyncLocalStorage + Prisma extension + RLS pattern, but there is no backfill or additive migration — the first migration already carries `organization_id` and RLS. |
| Infrastructure (compose, Dockerfile, monitoring configs) | Already present under `mcp/compose.yaml`, `mcp/Dockerfile`, `mcp/monitoring/` and preserved | Not present. DevOps/CI (CI), Observability (OBS), Database Operations (DB), Redis Infrastructure (REDIS) and SCAF collectively deliver the compose stack, Dockerfile, PgBouncer, Redis, Prometheus/Loki/Grafana configs, redis_exporter, and `.env` template from scratch. |
| PostgreSQL version | PG17 already in the live `compose.yaml`; standardization was documentation + tuning | PG17 is now a target to deliver. The PG plan drives SCAF/CI to produce the `compose.yaml` service, extensions and tuning on first install. |
| MCP protocol runtime | Existing `McpServerFactory`, `McpHttpController`, `McpCatalogService`, `GenericHttpExecutorService`, `BackendDestinationResolverService`, `ToolsService`, `PrivacyModule` provided baseline behavior | None of these exist. Four new plans — [mcp-protocol-runtime-plan.md](mcp-protocol-runtime-plan.md), [tool-registry-publishing-plan.md](tool-registry-publishing-plan.md), [backend-service-registry-proxy-plan.md](backend-service-registry-proxy-plan.md), [privacy-pii-protection-plan.md](privacy-pii-protection-plan.md) — are the Core Value Module build spec. The removed `mcp-runtime-hardening-plan.md` is deleted: it was a hardening backlog against code that no longer exists. |
| Environment / `.env` | `.env` existed with `JWT_ISSUER=https://api-dev.carrum.co.in` and the Carrum JWKS URI | `.env` does not exist. SCAF produces `.env.example` with the project's own identity provider placeholders. The 2026-10-26 Carrum-decoupling scope decision stands and now applies to a greenfield config, not an existing one. |
| "Current source" findings in `report.md` | Enumerated defects in existing modules (auth bypass, management authz bypass, auth-mode mismatch, DNS TOCTOU/SSRF, best-effort audit, no tests, etc.) | Historical: they are preserved as the audit of what was deleted and as acceptance criteria the fresh build must satisfy from the start. New builds inherit the fixes, not the defects. |
| Runtime hardening backlog | Delivered through the standalone `mcp-runtime-hardening-plan.md` tracking source-level issues | Rolled into the acceptance gates of MCPRT, BACK, TOOL, PII and AUTH. The standalone plan is deleted. |

Precedence: this scope decision supersedes any statement elsewhere in `document/` that references current source behavior, an upgrade from a stub, migration of 9 existing models, a preserved `ToolAuditEvent` history, or an already-present compose service. Where a plan still reads as if those existed, treat the sentence as describing the acceptance criteria for the fresh build.

## Scope decision — Carrum decoupling (2026-10-26)

The MCP SaaS is no longer dependent on Carrum credentials, backend, or identity provider. There is no Carrum integration in scope. The product is a general-purpose, multi-backend MCP SaaS; any upstream backend is registered through the generic `BackendService` + `GenericHttpExecutorService` path and declares its own credential contract.

Impact across the project (plans updated in this revision; code and config changes are the implementation task):

| Artifact | Current state | Required change | Owner |
|---|---|---|---|
| `.env` — `JWT_ISSUER` | Points at `https://api-dev.carrum.co.in` | Replace with the project's own identity provider URL (dev + staging + production) before AUTH Phase 1 begins. | AUTH |
| `src/executor/generic-http-executor.service.ts` — `backendAuthorization` | Contains a `CARRUM` auth-mode branch that rewrites `Bearer <token>` to `carrum <token>` | Remove the Carrum branch. Keep only generic, reviewed auth modes. Any future destination-specific scheme is added by the same rules every backend follows. | Backend-services |
| `src/backend-services/dto/create-backend-service.dto.ts` and `update-backend-service.dto.ts` — `authMode` enum | `@IsIn(['pass-through', 'carrum', 'service-token', 'token-exchange'])` includes `carrum` | Drop `'carrum'` from the allow-list. Any existing `BackendService` row with `authMode='CARRUM'` must be migrated to `pass-through` or an explicitly supported mode in the same release; schema check added to the pre-deploy gate. | Backend-services |
| `mcp-runtime-hardening-plan.md` — upstream credential boundary row | Previously framed as "record Carrum boundary" | Row rewritten as generic upstream credential boundary, applied per `BackendService`. Row for removing the Carrum auth-mode added. | Runtime hardening |
| `database-operations-plan.md` — dev seed data | `dev-platform-admin: bashar.alam@carrum.co.in` | Replaced with `admin@mcp.local` (or a project-specific test identity). | DB |
| `authentication-infrastructure-gap-plan.md` — execution amendment | References "Carrum credentials" and "Carrum receives its intended delegated credential" | Rewritten as generic upstream backend credential language. | AUTH |
| `report.md` — finding #6 | Describes "bearer pass-through and Carrum conversion" as the only meaningfully handled modes | Rewritten to state that only bearer pass-through is implemented; `service-token`, `token-exchange`, and the removed `carrum` modes are not. | Audit record |
| Delegation/token-exchange flow | Previously "blocks production integration" until the Carrum credential contract was recorded | No destination-specific delegation flow is required. Each `BackendService` configures its own credential independently; adding a new destination follows the standard review. | AUTH, Backend-services |

Credential-boundary intent is preserved: platform-issued MCP tokens are not forwarded to any upstream backend. The GenericHttpExecutorService continues to proxy to multiple registered backends, but each backend declares its own credential contract through configuration — not through a hardcoded destination branch. All subsequent plan references to "upstream credentials" are read as per-BackendService, not Carrum-specific.

## Explicit unresolved product decisions

- Production issuer(s), audience(s), actual upstream credential mapping, cloud/region/provider credentials, expected workloads, named owners and numerical operational targets need project-specific input before their dependent rollout.
- The existing plans describe a shared service. If isolated per-organization MCP processes provisioned from YAML/JSON are required, add a reviewed instance lifecycle design covering schema/version, authorization, secret references, quotas, reconcile/diff, health, rollback, cleanup and isolation tests before enabling that feature. This revision does not silently introduce a new provisioning product.
- Compliance scope, legal basis, retention exceptions, legal holds, residency and certification claims require legal/security ownership; UI or code snippets cannot establish them.

## Technical references

PostgreSQL documents that SET LOCAL applies only within its current transaction: [PostgreSQL 17 SET](https://www.postgresql.org/docs/17/sql-set.html). It also documents owner and privileged-role exemptions: [PostgreSQL 17 RLS](https://www.postgresql.org/docs/17/ddl-rowsecurity.html). The implementation must verify Prisma 6 transaction APIs against the installed client; do not copy examples from a different major release.
