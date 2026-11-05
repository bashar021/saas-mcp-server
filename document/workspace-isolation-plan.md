# Internal workspace and data isolation

## Purpose

Keep company user data and MCP configuration scoped to the internal workspace. This is a security boundary for users, roles, and database access.

## Retained structure

- A company workspace owns backend connections, tools, privacy policies, webhooks, files, and audit events.
- Users join the workspace through a membership with an explicit role.
- The authenticated organization/workspace ID is resolved from a signed session or API key.
- PostgreSQL row-level security and transaction-local context provide defense in depth for workspace-owned rows.
- Operator-only actions use a separately verified context and require MFA.

## Guardrails

1. Do not accept a workspace ID from an untrusted request body as authorization evidence.
2. Scope reads and writes from the authenticated principal and enforce RBAC for each operation.
3. Keep every RLS-protected query in a transaction that sets its verified context.
4. Return the same not-found response for missing and out-of-scope resources.
5. Audit membership, credential, tool publication, and operator changes.
6. Do not remove organization keys or RLS until every dependent model and query path has an equivalent tested access boundary.

The existing [workspace context plan](tenant-context-resolution-plan.md), [data isolation plan](data-isolation-architecture-plan.md), and [RLS plan](rls-automated-query-scoping-plan.md) describe the lower-level implementation contracts.
