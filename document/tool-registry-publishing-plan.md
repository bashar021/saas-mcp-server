# TOOL — Tenant Tool Registry and Publishing Lifecycle

## Registry execution update — 2026-10-31

- **B22.9 Complete:** tenant-owned tools, immutable versions, restricted JSON Schema validation, backend association, RLS and migration are implemented. Version allocation and publication lifecycle mutations serialize using a tenant/tool transaction lock, with the database uniqueness constraints as a final invariant.
- Publication, access policy, execution snapshots and dispatch remain separately tracked under B22.10–B22.12; this chunk does not claim those dependent chunks complete.

**Status:** B22.9/B22.10 implementation complete (2026-11-01). Tenant registry, immutable versions, serialized publication/rollback, access policy, execution snapshots, dispatch and transactional audit/outbox are implemented. Production deployment verification remains separate.

## B22.10 implementation update — 2026-11-01

- Added `POST /tools/:id/rollback` with `tool:publish` authorization and validated target version and constrained reason code.
- Rollback serializes on the tenant/tool advisory transaction lock, loads only an immutable version from the same tenant and tool, revalidates schemas/mappings and active backend/privacy policy, replaces the active publication, and writes a new publication snapshot in the same transaction. The request takes a bounded reason code (`incident_response`, `bad_release`, `policy_change`, or `other`) so audit evidence is useful without retaining free-form sensitive text.
- The transaction writes a high-severity `tool.rolled_back` audit record and allowlisted outbox event. The response contains publication metadata only. Existing unique active-publication constraint remains a second invariant.
- Rollback to older versions does not mutate or delete version history. No external deployment claim is made.
**Owner:** TOOL. **Prerequisites:** BACK, TENANT, RBAC, AUDIT. **Consumer:** MCPRT.
**Scope:** draft, validate, version, publish, disable, and inspect tools that bind a JSON Schema contract to an approved BackendService. MCP protocol behavior belongs to MCPRT.

## Domain model and invariants

Use tenant-scoped Tool, ToolVersion, Publication, and AccessPolicy records. Tool versions are immutable once created; edits create a new version. A tool has at most one active publication, and publication references a version belonging to that same tool and tenant. Enforce these invariants transactionally and with database constraints where supported. Never trust tenant, creator, publisher, or actor identifiers from request bodies; derive principals from authenticated context.

**Tenant schema contract:** required tenant keys, same-tenant BackendService/Tool/ToolVersion references, active-publication uniqueness, indexes, lifecycle and RLS eligibility follow [B20.4](data-isolation-architecture-plan.md#tenant-data-model-contracts--b204-2026-10-31). That contract is normative before Prisma models or migrations are added.

## Implementation order

1. Define REST resource contracts, pagination/filtering, stable error codes, idempotency behavior, and tenant/actor ownership.
2. Implement draft create/read/update/archive and version creation with optimistic concurrency or unique version allocation under transaction/locking.
3. Validate names, descriptions, schemas (JSON Schema 2020-12 policy), size/complexity bounds, mapping paths, HTTP method/path compatibility, backend ownership, and response exposure rules.
4. Implement validation endpoint that returns safe field-level diagnostics without leaking internals.
5. Implement publish transaction: reload stored data; revalidate the complete current draft and destination policy; check active service, required policy and limits; atomically swap active publication and write audit/outbox event.
6. Implement disable/rollback with explicit actor and reason, concurrency safety, and audit history. Published versions remain immutable.
7. Add tenant-filtered list/detail/version/policy/audit APIs and contract tests.

## Acceptance gates

- Concurrent version creation cannot duplicate a version number; concurrent publish operations preserve exactly one active publication.
- Tampered stored definitions fail publish-time revalidation; disabled/inactive backends cannot publish or execute.
- Tenant A cannot enumerate, inspect, modify, publish, disable, or infer identifiers belonging to Tenant B.
- Body-supplied actor/tenant values cannot override authenticated context.
- Pagination is deterministic with a stable tie-breaker; limits and schema complexity are bounded.
- Audit failures prevent security-sensitive state transitions or use a durable transactional outbox; no silently swallowed audit write.

## Deferred scope

OpenAPI import, bulk migration, visual builder, marketplace, and cross-tenant sharing are separate features requiring explicit design. No execution of upstream calls is owned here.
