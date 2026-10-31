# MCP implementation roadmap

Updated 2026-10-26. This index and [plan-execution-contract.md](plan-execution-contract.md) define execution precedence. Existing detailed designs retain their intended features. A dependency means its required interface and tests are delivered, not that all optional features are complete.

## Current priority

Complete stage A foundations starting with project scaffolding, then AUTH. Tenant enforcement and RBAC are developed together in stage C before any multi-tenant release, alongside the MCP Protocol Runtime, Tool Registry, Backend Service Registry/Proxy and PII Protection plans — the Core Value Module built from scratch. **The project is a greenfield build as of 2026-10-26**: no source code, Prisma schema, Docker/compose, monitoring configs, package.json, or .env exist. Each plan below is the build spec for its scope; no plan is an upgrade of pre-existing code. See [plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26) for the full fresh-start scope decision.

## Ordered gates

- **A:** project scaffolding (SCAF), decisions, PostgreSQL baseline, gateway contracts, monitoring and early CI.
- **B:** verified identity and the canonical identity/organization schema; optional authentication methods follow baseline authentication.
- **C:** tenant migration/RLS, shared permission evaluation, durable audit, and the Core Value Module: MCP Protocol Runtime (MCPRT), Backend Service Registry & Proxy (BACK), PII Protection (PII), Tool Registry & Publishing (TOOL).
- **D:** Redis, workers/outbox, required email and operational recovery.
- **E:** commercial catalogue, quota enforcement and tenant lifecycle. Catalogue definitions precede quota implementation; lifecycle consumes quotas.
- **F:** subscription, checkout and inbound webhooks. Paid release requires all three gates; frontend redirects never activate a subscription.
- **G:** settings, assets, search and outbound delivery.
- **H:** advanced security, compliance orchestration, onboarding and admin UI. Legal review and data classification begin during design, not only in H.

Stage labels are scheduling groups. Use the dependency IDs below for the exact order within each group. Infrastructure instrumentation is added incrementally.

| ID | Stage | Plan | Prerequisite IDs | Implementation |
|---|---|---|---|---|
| SCAF | A | [project-scaffolding-bootstrap](project-scaffolding-bootstrap-plan.md) | Baseline | Complete |
| DEC | A | [implementation-strategy-build-vs-buy](implementation-strategy-build-vs-buy-plan.md) | SCAF | Decided |
| PG | A | [postgresql-17-standardization](postgresql-17-standardization-plan.md) | SCAF | Complete |
| DB | A | [database-operations](database-operations-plan.md) | PG | Partial |
| GW | A | [api-gateway-rate-limiting](api-gateway-rate-limiting-plan.md) | SCAF, DEC | Complete |
| OBS | A | [observability-stack](observability-stack-plan.md) | GW | Complete |
| CI | A | [devops-deployment-pipeline](devops-deployment-pipeline-plan.md) | SCAF, PG | In progress |
| AUTH | B | [authentication-infrastructure-gap](authentication-infrastructure-gap-plan.md) | DEC, DB, GW | Complete |
| AM | B | [authentication-methods](authentication-methods-plan.md) | AUTH | Complete |
| SESSION | B | [session-token-architecture](session-token-architecture-plan.md) | AUTH | Pending |
| MT | B | [multi-tenancy](multi-tenancy-plan.md) | AUTH | Pending |
| TENANT | C | [multi-tenancy-infrastructure-gap](multi-tenancy-infrastructure-gap-plan.md) | AUTH, DB | Pending |
| CTX | C | [tenant-context-resolution](tenant-context-resolution-plan.md) | TENANT | Pending |
| ISO | C | [data-isolation-architecture](data-isolation-architecture-plan.md) | TENANT | Pending |
| RLS | C | [rls-automated-query-scoping](rls-automated-query-scoping-plan.md) | TENANT | Pending |

| RBAC | C | [rbac-authorization](rbac-authorization-plan.md) | AUTH, TENANT | Pending |
| CORE | C | [security-hardening](security-hardening-plan.md) | AUTH, RBAC, GW | Pending |
| AUDIT | C | [audit-log-activity-trail](audit-log-activity-trail-plan.md) | AUTH, TENANT | Pending |
| BACK | C | [backend-service-registry-proxy](backend-service-registry-proxy-plan.md) | TENANT, RBAC, GW, AUDIT | Pending |
| PII | C | [privacy-pii-protection](privacy-pii-protection-plan.md) | BACK | Pending |
| TOOL | C | [tool-registry-publishing](tool-registry-publishing-plan.md) | BACK, TENANT, RBAC, AUDIT | Pending |
| MCPRT | C | [mcp-protocol-runtime](mcp-protocol-runtime-plan.md) | TOOL, BACK, PII, AUTH, RBAC | In progress |
| REDIS | D | [redis-infrastructure-gap](redis-infrastructure-gap-plan.md) | GW | Pending |
| ROPS | D | [redis-operations](redis-operations-plan.md) | REDIS | Pending |
| JOBS | D | [background-job-infrastructure](background-job-infrastructure-plan.md) | REDIS, DB | Pending |
| EMAIL | D | [email-notification-system](email-notification-system-plan.md) | JOBS, AUTH | Pending |
| CAT | E | [product-price-catalog](product-price-catalog-plan.md) | AUTH | Pending |
| QUOTA | E | [tenant-config-quotas-feature-flags](tenant-config-quotas-feature-flags-plan.md) | TENANT, RBAC, REDIS, CAT | Pending |
| LIFE | E | [tenant-provisioning-lifecycle](tenant-provisioning-lifecycle-plan.md) | TENANT, RBAC, JOBS, EMAIL, QUOTA | Pending |
| SUB | F | [subscription-lifecycle](subscription-lifecycle-plan.md) | CAT, TENANT, JOBS, QUOTA | Pending |
| CHECK | F | [checkout-payment-processing](checkout-payment-processing-plan.md) | SUB | Pending |
| INHOOK | F | [webhook-event-processing](webhook-event-processing-plan.md) | SUB, JOBS | Pending |
| SET | G | [settings-profile-management](settings-profile-management-plan.md) | LIFE, RBAC, AUDIT | Pending |
| FILE | G | [file-storage-asset-management](file-storage-asset-management-plan.md) | TENANT, RBAC, JOBS, QUOTA | Pending |
| SEARCH | G | [search-filtering](search-filtering-plan.md) | TENANT, RBAC, GW | Pending |
| OUTHOOK | G | [webhook-delivery-outbound](webhook-delivery-outbound-plan.md) | JOBS, TENANT, RBAC, AUDIT, QUOTA | Pending |
| IP | H | [ip-allowlisting-network-security](ip-allowlisting-network-security-plan.md) | AUTH, TENANT, RBAC, REDIS, AUDIT | Pending |
| COMP | H | [compliance-data-privacy](compliance-data-privacy-plan.md) | LIFE, AUDIT, JOBS, FILE, SET | Pending |
| ONBOARD | H | [onboarding-setup-wizard](onboarding-setup-wizard-plan.md) | LIFE, SET | Pending |
| ADMIN | H | [platform-admin-dashboard](platform-admin-dashboard-plan.md) | RBAC, AUDIT, SEARCH | Pending |

## Completion rule

Deliver schema/contract, implementation, meaningful failure tests, migration rehearsal and recovery evidence for each bounded slice. Record the verifying commit and commands. Detailed per-document week estimates are illustrative and must be re-estimated from the actual slice. Named engineer assignments, production sizing, RPO/RTO/SLO numbers and provider credentials remain unspecified until assigned by the project owner.






