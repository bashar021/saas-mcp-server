# Backend plan index and execution order

**Reviewed:** 2026-10-31
**Scope:** Backend delivery only. Frontend/client-portal work is excluded from this roadmap.

## Which document to follow

- [Implementation status tracker](implementation-status.html) is the live work queue. It records each chunk, its owning plan, dependencies, status and evidence.
- [Completed implementation register](implementation-complete.md) records closed chunks.
- The linked `*-plan.md` file owns the technical requirements for its chunk.
- This file defines cross-plan ownership and the dependency order. It does not override a chunk's evidence or mark implementation complete.
- [Plan execution contract](plan-execution-contract.md) defines the dependency rules and acceptance boundaries.

## Rules that keep work moving

1. Treat a prerequisite as an available interface/contract, not completion of an entire stage or plan.
2. Build tenant-aware features as vertical slices: each feature adds its own tenant schema contract, transaction boundary, permission checks, audit events, RLS decision/policy and migration checks.
3. B20.5 is only a gate for pre-context authentication tables (refresh-token, API-key and MFA bootstrap reads). B20.6 covers existing authenticated tenant query paths. Neither is a global gate for future domain schemas.
4. B22.3 is the shared audit writer contract. B22.4 closes audit/query coverage for the existing identity and organization surface. Future domains use B22.3 and add their own audit coverage; they do not wait for all future audit events to exist.
   - B22.3R is the separate policy-gated retention/partition lifecycle and does not block audit writes or reads.
   - B22.4A covers MFA and failed-authentication outcomes after B22.3 and AUTH; it is separate because anonymous failures may not have a verified tenant.
5. B21.1/B21.2/B20.9/B21.3 are applied per approved model set. The SSO policy can be rehearsed now; do not wait for unrelated models. Add and verify a model's policy with that model's owning feature.
6. Provider credentials, hosted CI, production rotation, 10K load, and production recovery are release-readiness gates. They do not block local implementation unless the code contract itself is missing.
7. Do not introduce a dependency from a foundation onto a future consumer. If provider and consumer appear to need each other, define their shared contract first and keep each implementation slice independent.

## Acyclic delivery lanes

### 0. Baseline and external deployment evidence

Local baseline chunks B00.1–B00.12.1/B00.12.3/B00.9 are recorded in the tracker. Remaining infrastructure evidence proceeds separately:

`B00.8.1 → B00.9.1 → B00.12.3.1`

`B00.15` (production backup/recovery) is an independent deployment lane. `B00.12.2` (reporting/break-glass grants) follows the RLS model-policy and drift checks. `B00.13` and `B00.14` stay deferred until measured need and a named provider/consumer are established. These operations do not hold backend feature coding.

### 1. Identity, authentication and organizations

The core identity, session and organization APIs are closed in the completed register. The remaining order is:

- `B12.3`: key-ring code is available; live secret injection/rotation/rollback is a deployment acceptance gate.
- `B12.4`: 10K concurrency acceptance requires a defined target, thresholds, isolated account fixture and runner; it is a scale-release gate.
- `B13.3`: auth email integration follows the generic delivery contract `B30.5` and auth-consumer integration `B30.6`; provider delivery/suppression/replay drills are acceptance evidence.
- `B13.4`: shared organization permission/audit integration follows `B22.1` and the current-surface audit contract `B22.4`.

### 2. Tenant context and isolation

`B20.1 → B20.2`; `B20.3 → B20.4 → B20.8`.

`B20.5` handles safe pre-context authentication reads and gates RLS on those specific auth tables. `B20.6` adopts the transaction boundary on existing authenticated queries. `B21.1 → B21.2 → B20.9 → B21.3` is the model-policy, rollout and verification sequence for the currently approved model set; repeat it per model/domain. `B20.7` is late cross-service integration and follows `B22.11 + B22.3 + B30.3`; it does not block schema or product development.

### 3. Authorization and core product backend

- `B22.1` permission vocabulary/evaluation comes first.
- `B22.2` route guards and `B22.3` durable audit schema/writer can proceed in parallel after `B22.1` (guards also use the verified tenant contract).
- `B22.4` follows `B22.2 + B22.3` and closes current identity/organization audit/read coverage. It does not wait for B20.6 or future domain audit events.
- `B22.3R` follows the writer contract and an approved audit-retention decision; it does not gate `B22.4` or tenant domain development. `B22.4A` follows B22.3 and B10.2 and has no edge back to B22.4.
- `B22.5` (backend registry) and `B22.7` (PII policy) proceed from `B20.4 + B22.1 + B22.3` and can run alongside B22.4.
- `B22.6` follows B22.5; `B22.9` (tool registry) follows B22.5/B22.1/B22.3; `B22.8` follows B22.6+B22.7; `B22.10` follows B22.8+B22.9. Each domain adds its own tenant/RLS/audit integration.
- `B22.11` follows B22.9+B22.10; `B22.12` follows B22.6+B22.8+B22.10+B22.11.

### 4. Redis, jobs and email

`B30.1 → (B30.2 ∥ B30.3)`. `B30.4` follows B30.3 plus the late B20.7 trusted worker context and B22.2 guard contract. `B30.5` provider delivery can proceed alongside B30.4. `B30.6` follows B30.5 and B13.1. Auth email acceptance B13.3 follows B30.6. Provider credentials/drills do not block unrelated feature work.

### 5. Catalogue, quotas and lifecycle

`B40.1 + B30.1 → B40.2 → (B40.3 ∥ B40.4)`. B40.2 also consumes B20.4 and B22.1. B40.3 consumes B30.3 durable jobs. B40.4 consumes B20.4, B22.2/B22.3, B30.3 and B40.2; it does not depend on auth-only B30.6 or global B20.6 completion. B40.5 follows B40.4. Billing-row purge has its own B50.4/data-retention gate; that does not block tenant export, hold and recovery work. Erasure remains disabled until retention/legal-hold decisions are approved.

### 6. Billing

`B50.1 → B50.4 → B50.2 → B50.3` (as recorded in the tracker). Each billing slice uses the B22.3 audit writer and includes its own tenant/RLS checks; it does not wait for broad B22.4 coverage unless it needs audit-query functionality.

### 7–8. Settings, assets, search, webhooks and security/compliance

Use each chunk's tracker prerequisites and the owning plan. Consume the stable B20.1 tenant context, B22.1 permission evaluator, B22.3 audit writer, B30.3 outbox and B40.3 quota contracts as needed. Depend on B20.6/B22.4 only when a chunk specifically consumes the completed existing-query adoption or audit read API. Compliance and platform-admin work may require B22.4 audit reads; ordinary domain writes only require the writer contract.

## Plan ownership index

| Area | Owning plan |
|---|---|
| Scaffold, build decisions, PostgreSQL, database operations, CI | [Scaffold](project-scaffolding-bootstrap-plan.md), [Build vs buy](implementation-strategy-build-vs-buy-plan.md), [PostgreSQL](postgresql-17-standardization-plan.md), [Database operations](database-operations-plan.md), [Deployment pipeline](devops-deployment-pipeline-plan.md) |
| Gateway and observability | [API gateway](api-gateway-rate-limiting-plan.md), [Observability](observability-stack-plan.md) |
| Identity, sessions, auth methods, organizations, email | [Authentication infrastructure](authentication-infrastructure-gap-plan.md), [Authentication methods](authentication-methods-plan.md), [Sessions](session-token-architecture-plan.md), [Multi-tenancy](multi-tenancy-plan.md), [Email](email-notification-system-plan.md) |
| Tenant context, isolation, RBAC, audit, RLS | [Tenant infrastructure](multi-tenancy-infrastructure-gap-plan.md), [Tenant context](tenant-context-resolution-plan.md), [Isolation](data-isolation-architecture-plan.md), [RBAC](rbac-authorization-plan.md), [Audit](audit-log-activity-trail-plan.md), [RLS](rls-automated-query-scoping-plan.md) |
| Core backend product services | [Backend registry/proxy](backend-service-registry-proxy-plan.md), [PII protection](privacy-pii-protection-plan.md), [Tool registry](tool-registry-publishing-plan.md), [MCP runtime](mcp-protocol-runtime-plan.md) |
| Redis, operations and durable jobs | [Redis infrastructure](redis-infrastructure-gap-plan.md), [Redis operations](redis-operations-plan.md), [Background jobs](background-job-infrastructure-plan.md) |
| Catalogue, quotas and lifecycle | [Product catalogue](product-price-catalog-plan.md), [Tenant quotas](tenant-config-quotas-feature-flags-plan.md), [Tenant lifecycle](tenant-provisioning-lifecycle-plan.md) |
| Billing and payment processing | [Subscriptions](subscription-lifecycle-plan.md), [Checkout](checkout-payment-processing-plan.md), [Inbound webhooks](webhook-event-processing-plan.md) |
| Settings, assets, search, outbound webhooks | [Settings](settings-profile-management-plan.md), [File storage](file-storage-asset-management-plan.md), [Search](search-filtering-plan.md), [Outbound webhooks](webhook-delivery-outbound-plan.md) |
| Security, compliance, onboarding and administration | [Security hardening](security-hardening-plan.md), [IP security](ip-allowlisting-network-security-plan.md), [Compliance](compliance-data-privacy-plan.md), [Onboarding](onboarding-setup-wizard-plan.md), [Platform administration](platform-admin-dashboard-plan.md) |

## Completion rule

A chunk closes only when its own implementation, migration behavior, failure/authorization cases, and required evidence pass. A stage is a reporting group, not a prerequisite. Production-only evidence is recorded as a release gate and does not block independent backend work.
