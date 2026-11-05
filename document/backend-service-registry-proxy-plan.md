# BACK — Backend Service Registry and Safe HTTP Proxy

## Backend registry execution update — 2026-10-31

- **B22.5 Complete:** tenant-scoped registry lifecycle and status APIs, owner permission, HTTPS DNS-origin validation on port 443, audit writes, and tenant-safe schema are implemented and migrated locally.
- Credentials are represented only by `secret://` references paired with the declared reference auth mode. Secret values are not accepted or returned. The secret resolver and authenticated outbound execution remain B22.6; unsupported modes fail closed.
- Tool records remain tenant-owned through composite foreign keys and forced RLS. Production secret-store integration is a deployment gate.

**Status:** B22.5/B22.6 implementation complete (2026-11-01). Tenant registry, strict environment secret-reference resolution, authenticated execution, guarded probe and bounded telemetry are implemented. Production secret-manager delivery and adversarial network assurance remain deployment/release evidence.

## B22.6 implementation update — 2026-11-01

- A single tenant-scoped executor now resolves `secret://env/NAME` references from deployment-injected environment variables and supports the declared `BEARER_REF` and `API_KEY_REF` modes. Missing, malformed, oversized, or multiline values fail closed; secret values are never persisted, returned, or included in metric labels.
- `GET /backends/:id/probe` is permission guarded, uses that same SSRF-protected executor, returns only reachability/status/content type, and writes a minimal audit outcome.
- Proxy counters and duration histograms use only bounded outcome labels. Hostnames, tenant IDs, backend IDs, credentials, paths, and payloads are excluded to avoid cardinality and data leakage.
- Existing DNS pinning, public-address checks, redirect-free HTTPS, method/path validation, body/time/concurrency limits and cancellation remain in the sole executor path.
- This completes the implementation scope for B22.6. Provider secret-store wiring and production egress controls remain deployment configuration, not application code; adversarial network penetration evidence is a release assurance item.
**Owner:** BACK. **Prerequisites:** TENANT, RBAC, GW, AUDIT. **Consumers:** TOOL, MCPRT.
**Scope:** workspace-owned registration of approved company services and a constrained executor boundary. Each upstream declares its own credential contract; provider-specific product assumptions are excluded.

**Tenant schema contract:** `BackendService.organizationId`, tenant-scoped uniqueness, same-organization Tool references, lifecycle and RLS eligibility follow the normative [B20.4 data-model contract](data-isolation-architecture-plan.md#tenant-data-model-contracts--b204-2026-10-31). Create the Prisma model/migration only after that contract and the credential-reference decision are reflected in the schema review.

## Architecture and ownership

Separate registry API/domain validation, credential storage/resolution, destination policy, DNS/connect handling, and HTTP execution. TOOL owns method/path/input/output tool contracts. MCPRT owns protocol adaptation. This plan owns backend service configuration and outbound request safety. Store secret references rather than plaintext credentials; use the deployment secret manager selected by DEC. Platform identity tokens are never implicitly forwarded upstream; each backend has an explicit supported credential mode, scope, rotation, and redaction policy.

## Implementation order

1. Define tenant-scoped `BackendService` lifecycle, immutable audit fields, status, credential reference, allowed host/port/scheme, timeout/body limits, and ownership rules. Use tenant-scoped unique keys.
2. Validate registrations: canonicalize DNS names/URLs, reject userinfo/fragments, disallowed schemes/ports, IP literals unless explicitly reviewed, and malformed or ambiguous URLs.
3. Implement centralized destination policy with host allowlisting, public-address rules, IPv4/IPv6 normalization, and deny-by-default treatment of loopback, private, link-local, multicast, reserved, and cloud metadata ranges.
4. Resolve DNS immediately before connecting and pin the vetted address to the actual socket while preserving TLS hostname verification; revalidate every redirect target or disable redirects. Never validate one resolution and connect using a second uncontrolled lookup.
5. Implement bounded HTTP execution: explicit method allowlist, safe path/query mapping, header allowlist, credential injection from secret references, request/response byte limits, connection and total deadlines, cancellation, bounded concurrency, no retries for non-idempotent calls, and controlled retry only where idempotency is proven.
6. Map upstream failures to stable sanitized error codes; redact tokens, query secrets, and sensitive body fragments from logs. Emit tenant/service/tool/correlation identifiers without payload secrets.
7. Add isolated fake-upstream tests for SSRF, DNS rebinding, redirects, IPv6, TLS hostname mismatch, oversized/slow bodies, cancellation, auth forwarding, retries, and tenant ownership.

## Acceptance gates

- Cross-tenant CRUD and execution attempts are denied at query and authorization layers.
- Resolved IP validation is bound to the actual socket connection; redirects cannot escape policy.
- Credentials are never returned by APIs or exposed in logs/errors; rotation is atomic and old values cease working as configured.
- Resource limits are enforced under slow and concurrent upstreams; aborts release sockets and capacity.
- Only explicitly supported auth modes validate; unknown/future modes fail closed.
- Audit records include actor, tenant, service, operation, outcome, timestamp, and correlation ID without raw secrets or payloads.

## Operations and open decisions

Choose secret manager and supported credential modes during DEC. Define numerical request/body/concurrency limits from workload testing. Define egress firewall rules independently of application checks. Production release requires penetration tests against SSRF/DNS rebinding and secret leakage.
