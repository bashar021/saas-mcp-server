# MCP Repository and Roadmap Audit

**Audit date:** 2026-10-26  
**Repository audited:** `/Users/basharalam/Desktop/my-apps/project-sandy2.0/mcp`  
**Original audit scope:** 35 detailed plans plus modules.md; this revision adds two planning documents.

## Dependency review update — 2026-10-31

The assessment below is historical. The current plan order is maintained in [modules.md](modules.md), the live chunk graph is in [implementation-status.html](implementation-status.html), and dependency semantics are in [plan-execution-contract.md](plan-execution-contract.md). The 2026-10-31 review found no cycles or unresolved chunk references across 85 tracked open/completed chunks. It corrected an implicit gate loop where B20.6 and B22.4 waited on future domain services that depended on those broad chunks, and removed stage-order inversions that made lifecycle/export/settings wait on unrelated provider acceptance. New tenant/domain chunks now own their own transaction, policy, authorization and audit integration. Historical findings below are not current execution instructions.

## Scope decision — Fresh-start reset (2026-10-26)

On 2026-10-26 the project team decided to start from an empty filesystem. `src/`, `prisma/`, `dist/`, `node_modules/`, `package.json`, `package-lock.json`, `Dockerfile`, `compose.yaml`, `monitoring/`, `tsconfig*`, `nest-cli.json`, `eslint.config.mjs`, `.env`, `.env.example`, and the legacy design docs (`phase_1_mcp_foundation_detailed_design.md`, `conponents.md`, `implementation-order.md`) were removed under `mcp/`. The former `mcp-runtime-hardening-plan.md` — a backlog against runtime code that no longer exists — was removed from `document/` for the same reason. The surviving artefacts are the plans in `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`.

Full impact matrix (scaffold, data model, auth baseline, multi-tenancy migration, infrastructure, MCP runtime, env/Carrum, hardening backlog, report findings) is recorded in [plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26). Four new plans — [project-scaffolding-bootstrap](project-scaffolding-bootstrap-plan.md), [mcp-protocol-runtime](mcp-protocol-runtime-plan.md), [tool-registry-publishing](tool-registry-publishing-plan.md), [backend-service-registry-proxy](backend-service-registry-proxy-plan.md), [privacy-pii-protection](privacy-pii-protection-plan.md) — are added to the roadmap in [modules.md](modules.md). All source-level findings below are preserved as acceptance criteria that the fresh build must satisfy from the start, not as defects to be fixed in place.

## Scope decision — Carrum decoupling (2026-10-26)

The MCP SaaS is no longer dependent on Carrum credentials, backend, or identity provider. The project is a general-purpose, multi-backend MCP SaaS; any upstream backend is registered through the generic `BackendService` + `GenericHttpExecutorService` path with its own credential contract. The full impact matrix (`.env` JWT_ISSUER, executor `CARRUM` branch removal, DTO enum tightening, seed data, documentation refs, delegation strategy) is recorded in [plan-execution-contract.md](plan-execution-contract.md#scope-decision--carrum-decoupling-2026-10-26). Any Carrum-specific reference remaining in historical sections below is superseded by that decision.

## Planning corrections — 2026-10-26

Documentation revision completed: 35 module plans now have explicit execution amendments, dependency IDs, ownership, acceptance and recovery gates. modules.md provides the ordered roadmap; plan-execution-contract.md resolves shared schema/credential/RLS/event ownership; mcp-runtime-hardening-plan.md tracks current runtime gaps. Conflicting detailed snippets remain design references and are explicitly superseded by these amendments. No application code or migrations changed.

| Audit issue | Planning status | Implementation status |
|---|---|---|
| Plans treated proposed services as implemented | Corrected baseline and precedence in every module | Original runtime gaps remain |
| Circular prerequisites and missing delivery order | A–H stages with explicit acyclic dependency IDs | Pending |
| Duplicate identity/tenant/Redis/event ownership | Single owner table and compatible extension rules | Pending |
| Public-endpoint migration and incompatible RLS examples | Unsafe auth migration instruction replaced; transaction and tenant-setting contract specified | Pending |
| Missing MCP security/correctness backlog | Added bounded runtime tasks with acceptance evidence | Pending |
| Missing rollout/recovery/tests | Shared gates linked from every module | Pending |
| Production credential mapping, sizing and legal scope | Explicit blocking decisions recorded, not guessed | Needs project-specific input |

The following ratings and findings are the **historical pre-correction assessment**, retained for traceability. They are not new post-correction ratings. Editing documents does not raise production-readiness scores. A fresh readiness rating requires delivered dependency interfaces and test evidence.

### Documentation validation for this revision

- All 35 original detailed plans have execution amendments, ownership, prerequisite IDs, acceptance and recovery gates.
- All 35 prerequisite IDs resolve and the dependency graph is acyclic.
- Links in the new execution contract, roadmap and MCP gap plan resolve.
- Changes are confined to document/. No source, migrations, dependencies or runtime configuration changed.
- Production issuer/upstream credential mapping, numerical operating targets, named owners and legal scope remain explicit unresolved inputs.
- Earlier build/lint/Prisma results below are historical checks; application tests were not rerun for this documentation-only revision.

## Executive assessment (before correction)

The repository is a working **single-tenant MCP registry and outbound HTTP execution foundation**, not yet the multi-tenant SaaS platform described by the roadmap.

The current source contains NestJS, Prisma/PostgreSQL, backend-service and tool registries, tool publication, JSON Schema validation, MCP Streamable HTTP, a generic HTTP executor, privacy filtering, tool audit records, Prometheus metrics, and a local Grafana/Loki stack.

The roadmap is ambitious and technically rich, but it is not yet execution-ready. Many documents describe other plans as if they were implemented modules. The largest risks are missing identity and authorization, missing tenant isolation, duplicated sources of truth, circular dependencies, absent tests, and a very large amount of infrastructure proposed before the core contracts are frozen.

### Aggregate rating

| Dimension | Score | Reason |
|---|---:|---|
| Architecture depth | 8/10 | Broad coverage of security, SaaS, operations, billing, and compliance concerns. |
| Structural integrity | 5/10 | Good individual detail, but duplicated ownership and circular dependencies. |
| Execution readiness | 3/10 | Most plans depend on models, services, and infrastructure that do not exist. |
| Code/plan alignment | 2/10 | “Existing code” sections frequently refer to other plan documents rather than source code. |
| Production readiness of current repository | 3/10 | Useful development foundation; authentication, authorization, isolation, tests, and limits are incomplete. |
| **Overall roadmap quality** | **5/10** | Strong design material, currently a reference architecture rather than a safe delivery backlog. |

## Current code reality

### Present in source

- NestJS application and environment validation.
- PostgreSQL 17 Compose service and Prisma 6 schema/migrations.
- Backend service CRUD and destination policy/resolution.
- MCP tool CRUD, versions, publications, disable flow, access-policy rows, and tool audit rows.
- Ajv JSON Schema validation.
- MCP Streamable HTTP `tools/list` and `tools/call`.
- Generic executor with URL checks, DNS lookup, redirect blocking, timeout, bounded body reads, output validation, and response filtering.
- Privacy policy/rule storage, regex scanning, and optional Presidio client.
- Correlation IDs, basic Prometheus metrics, health probes, Grafana, Loki, Promtail, and dashboards.

### Not present in source

- User, organization, membership, invitation, session, refresh-token, or API-key models.
- Verified JWT/JWKS authentication or caller identity extraction.
- RBAC/ABAC enforcement or claim-based tool permission evaluation.
- Tenant context, `organizationId` columns, PostgreSQL RLS, or cross-tenant tests.
- Redis, BullMQ, event bus, outbox, scheduled workers, or distributed locks.
- Billing, Stripe, subscription, invoice, checkout, or payment models.
- Inbound Stripe webhooks or outbound customer webhooks.
- Central audit API, immutable/tamper-evident audit storage, retention, or export.
- Full structured logging, OpenTelemetry/Tempo, Sentry, alerting, or SLOs.
- Automated test files; Jest reports no tests found.

## Module scorecard

Scores are independent: **Execution readiness** measures whether the module can safely be implemented now; **Structural integrity** measures whether its boundaries, dependencies, and design are coherent. Scores are out of 10.

**Scoring rubric:** Execution 1–2 = blocked by absent prerequisites; 3–4 = foundational slice can start after a small contract decision; 5–6 = actionable with limited changes; 7–8 = implementation-ready with acceptance tests; 9–10 = verified rollout-ready. Structure 1–2 = conflicting or missing ownership; 3–4 = major gaps; 5–6 = sound ideas with substantial overlap or unresolved behavior; 7–8 = coherent design with bounded remaining choices; 9–10 = complete contracts, failure modes, and rollout criteria. These are judgment scores for the plan against today's repository, not test results or percentages complete.

| Plan | Execution | Structure | Risk justification |
|---|---:|---:|---|
| `modules.md` | 2 | 3 | Topic list only; no owners, acceptance criteria, dependencies, or delivery milestones. |
| `authentication-infrastructure-gap-plan.md` | 4 | 7 | Correctly identifies the highest-risk gap and gives a bridge plan; still bundles password auth, cookies, CSRF, device fingerprints, and rate limiting before the trust model is approved. |
| `authentication-methods-plan.md` | 2 | 6 | Thorough feature catalogue, but enterprise auth methods are premature while identity ownership and tenant contracts are undecided. |
| `session-token-architecture-plan.md` | 2 | 7 | Good lifecycle coverage, but depends on unimplemented user/tenant/auth models and Redis. |
| `rbac-authorization-plan.md` | 2 | 7 | Good authorization concepts; no principal, role tables, tenant context, or permission contract exists. |
| `implementation-strategy-build-vs-buy-plan.md` | 3 | 7 | Useful decision framework with proposed verdicts, but sequenced after the decisions it must govern; organizational approval and integration with an existing IdP are not evidenced. |
| `multi-tenancy-plan.md` | 2 | 5 | Combines identity, organization, RBAC, billing tier, and isolation responsibilities and duplicates the dedicated tenancy plans. |
| `tenant-context-resolution-plan.md` | 2 | 7 | Strong propagation model, but cannot run without verified identity and a chosen organization claim/selection contract. |
| `data-isolation-architecture-plan.md` | 2 | 7 | Correctly recognizes the current global schema; migration/RLS work is high-risk and lacks an approved rollout and backfill strategy in code. |
| `rls-automated-query-scoping-plan.md` | 2 | 6 | Detailed edge cases, but overlaps the data-isolation plan and relies on a connection/transaction invariant not implemented or tested. |
| `tenant-provisioning-lifecycle-plan.md` | 1 | 6 | Depends on auth, RBAC, tenant context, jobs, email, and billing that are all absent. |
| `tenant-config-quotas-feature-flags-plan.md` | 2 | 6 | Useful quota/flag concepts; depends on tenant models, Redis, jobs, and plan ownership that are unresolved. |
| `multi-tenancy-infrastructure-gap-plan.md` | 4 | 7 | A useful bridge document, but it still assumes the underlying identity and data-isolation decisions are approved. |
| `product-price-catalog-plan.md` | 1 | 5 | Claims `OrgPlan`, Organization, and billing models exist when they do not; billing ownership is not settled. |
| `subscription-lifecycle-plan.md` | 1 | 6 | Detailed state machine, but its stated current state is inaccurate and Stripe reconciliation/idempotency infrastructure is missing. |
| `checkout-payment-processing-plan.md` | 1 | 6 | Depends on nonexistent catalog/subscription services and frontend payment boundaries; high compliance and failure risk. |
| `webhook-event-processing-plan.md` | 1 | 7 | Good signature/deduplication/DLQ concerns, but requires billing, queues, raw-body handling, and event contracts first. |
| `api-gateway-rate-limiting-plan.md` | 3 | 6 | Covers important gateway controls, but its “current state” says health/Swagger are absent although they exist; shared Redis is needed for distributed limits, and verified identity for user limits. |
| `audit-log-activity-trail-plan.md` | 2 | 7 | Strong compliance/audit design, but current `ToolAuditEvent` is not the proposed unified model and async writes need an outbox policy. |
| `ip-allowlisting-network-security-plan.md` | 1 | 6 | Mixes client ingress IP trust, GeoIP, anomaly detection, and egress controls; trusted proxy and identity foundations are absent. |
| `observability-stack-plan.md` | 3 | 6 | Prometheus/Grafana/Loki partly exist, but the plan claims Pino, ~110 metrics, tracing, Sentry, and alerts that are not present. |
| `redis-infrastructure-gap-plan.md` | 4 | 7 | Correctly identifies zero Redis as a platform blocker; HA/Sentinel, cache, queue, pub/sub, and failure-mode choices should be staged. |
| `redis-operations-plan.md` | 2 | 7 | Strong operating model, but Sentinel, persistence, exporter, and failure semantics are too large for the first Redis slice. |
| `background-job-infrastructure-plan.md` | 2 | 7 | Good worker/DLQ/backpressure scope; depends on Redis, event contracts, observability, and shutdown semantics. |
| `database-operations-plan.md` | 2 | 8 | Technically strong operational coverage; “62 models” and “34 tenant tables” do not exist yet, and backup/restore needs executable drills. |
| `postgresql-17-standardization-plan.md` | 5 | 7 | Low-risk and relevant, but it should be a short infrastructure ADR rather than a broad module dependency. |
| `devops-deployment-pipeline-plan.md` | 2 | 7 | Comprehensive, but Kubernetes/Terraform/Cloudflare/EKS is premature before the application contracts and tests stabilize. |
| `security-hardening-plan.md` | 3 | 8 | Good defense-in-depth checklist; must be split into immediate code controls, CI controls, and perimeter operations. |
| `compliance-data-privacy-plan.md` | 1 | 7 | Broad regulatory scope with legal claims; depends on identity, audit, retention, isolation, and deletion primitives that are absent. |
| `email-notification-system-plan.md` | 1 | 7 | Well-defined provider abstraction, but requires jobs, preferences, tenant branding, templates, and event contracts. |
| `file-storage-asset-management-plan.md` | 1 | 6 | Requires tenant ownership, object storage, signed URLs, scanning, lifecycle jobs, and quotas not present. |
| `search-filtering-plan.md` | 2 | 7 | Good reusable query concepts, but pagination/error contracts and indexes should be defined before every module invents list APIs. |
| `settings-profile-management-plan.md` | 1 | 6 | References Organization, settings services, and password endpoints that exist only in plans. |
| `onboarding-setup-wizard-plan.md` | 1 | 6 | Depends on tenant provisioning, email, billing, settings, and feature flags; no executable foundation exists. |
| `platform-admin-dashboard-plan.md` | 1 | 6 | UI-first scope is premature without admin identity, audit, support elevation, and cross-tenant data controls. |
| `webhook-delivery-outbound-plan.md` | 1 | 7 | Good signing/retry concepts, but depends on outbox, queues, tenant ownership, event catalog, and secret rotation. |

## Critical source-level findings

1. **Authentication bypass:** `RequestTokenGuard` checks only `Bearer <non-empty>` shape. JWT signature, issuer, audience, expiry, subject, tenant, and permissions are not verified.
2. **Management authorization bypass:** every authenticated token can reach management endpoints; `createdBy`, `publishedBy`, and `disabledBy` are request-body values and therefore spoofable.
3. **Policy rows are not permissions:** `tools/list` exposes every published tool and `tools/call` checks only that one or more policy rows exist.
4. **Metrics scrape mismatch:** `/metrics` is protected by the global guard, while the Prometheus scrape configuration sends no authorization header. On the inspected configuration, the MCP scrape receives an auth failure instead of metrics.
5. **MCP capability mismatch:** tools supporting write HTTP methods are annotated as read-only. The stateless transport also advertises `listChanged` without a notification/session implementation.
6. **Auth-mode mismatch:** the DTO accepts `pass-through`, `carrum`, `service-token` and `token-exchange`, but the executor meaningfully handles only bearer pass-through and a destination-specific `carrum` conversion branch. Per the 2026-10-26 Carrum-decoupling scope decision (see [plan-execution-contract.md](plan-execution-contract.md#scope-decision--carrum-decoupling-2026-10-26)), the `carrum` branch and enum value are removed; `service-token` and `token-exchange` remain unimplemented and must be rejected by validation until delivered.
7. **DNS TOCTOU/SSRF risk:** DNS addresses are checked before `fetch`, but the actual socket resolution is not pinned to the checked address.
8. **Incomplete abuse controls:** no global rate limit, per-tool/user limit, concurrency cap, explicit application-specific request/argument limits, or circuit breaker. Nest/Express may apply framework body-parser defaults; this audit did not establish an unlimited request body.
9. **Best-effort audit only:** audit failures are swallowed; denied requests, validation failures, upstream status, actor identity, and duration are not consistently recorded.
10. **Privacy fail-open behavior:** Presidio failures return no detections, and arbitrary administrator regexes have no ReDoS safety controls.
11. **No tests:** there are no unit/integration/protocol/security test files. A production security claim cannot be verified.
12. **Documentation drift:** `README.md` and `implementation-order.md` still describe execution as disabled/GET-HEAD-only even though the source executes multiple HTTP methods.

## Planning mistakes and missing decisions

### Plans describe plans as code

Many documents say that `Organization`, `OrgPlan`, billing models, `PlanService`, Pino logging, global exception filters, Redis rate limiting, and other services already exist. They are not present in this repository. A plan reference must not be treated as an implementation dependency.

### Circular dependencies

- Authentication needs tenant/user entities, while tenant context needs verified authentication claims.
- Product catalog, tenant quotas, subscription state, and provisioning each claim ownership of plan tiers and entitlements.
- Audit is required by nearly every module, while the audit plan depends on all of those modules.
- Observability depends on Redis/BullMQ metrics that are not implemented, while those infrastructure plans depend on observability.

Break these cycles with small canonical contracts: principal/claims, tenant context, permission identifiers, entitlement IDs, domain-event envelope, audit writer, and error envelope.

### Duplicate ownership

Tenancy/RLS is repeated across five documents; Redis infrastructure is split between bridge and operations plans; audit models appear in auth, RBAC, lifecycle, and centralized audit plans; billing webhooks and customer webhooks separately redefine retry/event concepts.

Each model and contract needs one source-of-truth document. Dependent plans should link to it rather than redefine it.

### Missing foundational plans

The roadmap still needs explicit, small ADRs for:

- service boundary and bounded-context ownership;
- identity-provider/trust model and key rotation;
- API versioning, pagination, idempotency, and stable error codes;
- secrets storage and credential rotation;
- transactional outbox and event schema;
- database backup/restore and migration rollback drills;
- test strategy and CI quality gates;
- threat model and abuse cases;
- data retention, deletion, DSAR, and legal hold;
- incident response and break-glass support access;
- MCP protocol/session/cancellation compatibility;
- declarative YAML/JSON configuration lifecycle, schema/versioning, secret references, diff/reconciliation, and safe rollout if organization-managed MCP server instances are an intended product feature;
- capacity, SLO, cost, and load targets.

## Historical proposed execution sequence

Superseded for implementation by [modules.md](modules.md). In particular, CI starts in stage A, while RBAC and tenant isolation are delivered together in stage C.

1. **Scope and ADRs:** decide whether this service owns SaaS identity/billing or integrates external services; approve build-vs-buy decisions.
2. **MCP security baseline:** verified JWT/JWKS, principal extraction, management RBAC, real tool permission evaluation, request limits, rate/concurrency limits, stable errors, and correct metrics scraping.
3. **MCP correctness:** DNS-pinned egress or a controlled egress proxy, complete audit outcomes, correct MCP annotations/capabilities, and protocol/security tests.
4. **Tenant foundation:** Organization/User/Membership, tenant resolution, compound keys, backfill strategy, and cross-tenant isolation tests.
5. **RLS and database operations:** transaction-scoped tenant setting, database roles, pooler behavior, RLS policies, backups, restore drills, and migration gates.
6. **Shared infrastructure:** Redis, queues, outbox, event bus, graceful worker shutdown, and dependency health.
7. **Tenant operations:** provisioning, invitations, settings, RBAC administration, quotas, feature flags, and usage metering.
8. **Billing:** product catalog, subscriptions, checkout, inbound Stripe webhooks, reconciliation, and dunning.
9. **External integrations:** outbound webhooks, notifications, file assets, search, admin UI, compliance exports, and advanced perimeter controls.
10. **Deployment maturity:** CI/CD, supply-chain scanning, IaC, production secret management, Kubernetes, SLO alerting, and disaster recovery.

## Verification performed

- `npm run lint`: passed.
- `npx prisma validate`: passed.
- `npx tsc --noEmit --incremental false`: passed.
- `npm test -- --passWithNoTests`: no tests found.
- `npm run build`: failed with `EPERM` while unlinking an existing `dist/app.module.js` in the audit environment. The cause of that permission failure was not established; the separate no-emission TypeScript check passed.
- Prisma schema inspected: only MCP registry/tool/privacy/audit models exist; no user, tenant, billing, Redis, webhook, or session models.
- All 36 Markdown files under `document/` were included in this audit.

This was a static source and document review. No live database, deployed endpoint, third-party service, load test, or penetration test was exercised. Runtime impact statements are based on the inspected code path and configuration.

## Current next step

Start stage A from [modules.md](modules.md), then implement AUTH with the protected-route and upstream-credential regression gates. Assign real owners and resolve production-only input before deployment. Do not mark any code defect fixed on the basis of these document edits.

## Historical recommendation

Treat the roadmap as an architecture library, not as a ready-to-run backlog. Freeze the identity, tenant, event, and error contracts first. Then finish the MCP security baseline and tests before implementing billing, tenant provisioning, or advanced infrastructure. This preserves the existing MCP value while preventing unauthenticated cross-tenant access and large-scale rework.
