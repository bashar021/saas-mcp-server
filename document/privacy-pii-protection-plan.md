# PII — Privacy and Sensitive-Data Protection

**Status:** B22.7 and B22.8 implementation complete (2026-11-01). The code-owned technical exposure catalog, tenant policy validation and deterministic allowlist/mask/redact/block projection are enforced at tool input/output boundaries with bounded outcome metrics and redacted failure audit. Automatic PII discovery is optional and not part of deterministic policy enforcement; legal/compliance review remains external.
**Owner:** PII. **Prerequisites:** BACK. **Consumer:** MCPRT. Tenant policy administration depends on TENANT/RBAC; audit integration depends on AUDIT.

**Tenant schema contract:** Tenant policy/rule/allowlist keys, same-tenant parent references, deterministic uniqueness, lifecycle/versioning, indexes and RLS eligibility follow [B20.4](data-isolation-architecture-plan.md#tenant-data-model-contracts--b204-2026-10-31). Classification catalogs are global reference data; tenant overrides remain tenant-owned rows.

## Goals and boundaries

Provide deterministic policy evaluation and data minimization for MCP tool inputs and upstream outputs. This module owns classification, allow/deny/redact/mask rules, safe path traversal, and scanner adapters. MCPRT owns when the pipeline runs; BACK owns transport. Policy is default-deny for sensitive classes when configured and must fail closed on scanner/policy errors according to explicit per-rule action. No claim of legal compliance is implied by implementing filters.

## Implementation order

1. Define tenant-owned policy/rule/classification schema, precedence, inheritance, versioning, and safe defaults. Prevent conflicting rules from yielding nondeterministic outcomes.
2. Define data-path grammar for objects and arrays; reject prototype-related segments, ambiguous wildcard semantics, and unsupported paths. Preserve array/object shape while filtering.
3. Implement allowlist projection and redaction/masking without mutating caller-owned input; handle nested arrays, nulls, repeated paths, Unicode, and oversized/deep payloads.
4. Add bounded deterministic pattern scanning. Any optional external NLP/PII service is an adapter with timeout, privacy review, network/retention constraints, and explicit fail policy; it is not required for baseline operation.
5. Integrate before outbound request and before MCP result/logging. Keep raw payloads out of default logs and metrics; allow explicit audited break-glass only if separately approved.
6. Add tenant isolation, policy-change audit, golden test corpus, adversarial payload tests, and performance tests.

## Acceptance gates

- Unlisted sensitive output fields never escape when policy requires restriction; nested arrays and sibling fields are handled correctly.
- Scanner timeout/unavailability follows configured fail-closed behavior and cannot silently disable protection.
- Rules cannot access prototype properties or cause regex denial of service; bound depth, bytes, rule count, and execution time.
- Tenant policy cannot be read or changed cross-tenant; changes are versioned and audited.
- Logs, metrics, exceptions, and traces contain no raw protected values by default.
- Tests prove transformations, policy precedence, malformed paths, scanner failure, concurrency safety, and bounded resource use.

## Open decisions

Data classifications, retention, lawful basis, residency, external processor use, and regulatory obligations require security/legal approval. Define operational payload/rule limits through workload testing.

## B22.7/B22.8 implementation update — 2026-11-01

- Added a read-only `/privacy/classifications` technical catalog (`PUBLIC`, `INTERNAL`, `PERSONAL`, `SENSITIVE_PERSONAL`, `CREDENTIAL`, `PAYMENT`) with examples tied to current backend model fields. The catalog explicitly does not assert legal or regulatory classification.
- Privacy policy rules accept only catalog keys at DTO and service boundaries; existing tenant-owned policy/rule/version storage and audit remain the source of enforcement configuration.
- Input and output policy evaluation increments `mcp_privacy_policy_evaluations_total` with only `direction` and `allowed|blocked` labels. No tenant, path, field value, or payload is recorded.
- Tool execution continues to bind the published policy version, projects allowlisted paths, and applies configured mask/redact/block actions. Failures emit the existing reason-code-only audit event; no payload is logged.
- Automatic PII detection and legal/privacy determinations remain out of the technical implementation scope; the filter makes no such claim.
