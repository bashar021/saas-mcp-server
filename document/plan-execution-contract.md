# Internal MCP engineering contract

## Scope

Build and operate one company MCP service for employees and approved internal integrations. Company identity, workspace access, MCP tools, upstream connections, privacy, audit, and operations are the product boundary.

## Source of truth

- `document/modules.md` is the current architecture and plan index.
- Source code and applied Prisma migrations define implemented behavior.
- Plans describe intended controls and open work; they are not evidence that a feature is deployed.
- Applied migrations are immutable. Schema changes use forward migrations.

## Delivery gates

1. Identify affected routes, models, permissions, jobs, and operational owners before changing behavior.
2. Keep workspace authorization bound to verified identity and transaction-scoped RLS context.
3. Preserve backward compatibility or document a migration and rollout path for breaking changes.
4. Review secrets, PII exposure, upstream destination validation, timeouts, and failure behavior.
5. Update the owning plan and deployment/runbook documentation with the implementation.
6. Report checks accurately; distinguish typechecks, unit tests, integration tests, and production rollout evidence.

## Cross-cutting boundaries

- MCP tool execution validates schema and policy before contacting an approved backend.
- Workspace ownership is enforced in services and PostgreSQL RLS.
- Operator privileges are separately provisioned, MFA-protected, and audited.
- Outbox jobs are idempotent, bounded, and reconstruct workspace context from durable events.
- Internal account creation requires an administrator invitation; first-workspace bootstrap is a controlled one-time operation.
