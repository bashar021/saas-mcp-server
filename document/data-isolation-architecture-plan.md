# Workspace data isolation

## Security boundary

Each company workspace owns its backend connections, tools, policies, memberships, webhook endpoints, and audit records. The authenticated workspace ID is an authorization input derived from a verified membership, never from a request body or untrusted header.

## Data model rules

- Every workspace-owned table carries a non-null `organizationId` foreign key.
- Unique constraints and child references include the workspace key where needed to prevent cross-workspace relationships.
- Index leading columns match the workspace-scoped lookup patterns used by the application.
- Deletion and deactivation behavior is explicit and audited; credentials are revoked when their owner is deactivated.

## Query rules

1. Use `withTenantTransaction` or `withOrganizationTransaction` for workspace-owned database work.
2. Set transaction-local PostgreSQL context before touching RLS-protected rows.
3. Verify membership and workspace status from trusted database state.
4. Keep pre-authentication lookups narrow, explicitly documented, and free of workspace data.
5. Rebuild worker context from durable outbox events and revalidate actor membership before execution.
6. Return uniform not-found responses for absent and out-of-scope resources.

## Verification

Test missing context, forged IDs, concurrent requests on pooled connections, nested transactions, background jobs, and two-workspace access. Monitor RLS errors and query latency; do not bypass RLS for convenience.
