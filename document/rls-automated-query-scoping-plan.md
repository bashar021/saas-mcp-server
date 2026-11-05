# PostgreSQL row-level security

## Contract

Workspace-owned tables use PostgreSQL row-level security keyed by the transaction-local `app.tenant_id` setting. Application traffic must not be able to query protected rows without a verified workspace context.

## Application query path

1. Authenticate the user or API key and resolve an active membership.
2. Start a database transaction and set the verified workspace ID locally.
3. Execute all RLS-protected queries through that transaction.
4. Commit or roll back so the setting cannot leak through a pooled connection.

Use the approved transaction helpers. Avoid raw queries outside the scope; document intentional pre-authentication lookups and keep them narrow.

## Database requirements

- Enable and force RLS where appropriate, with explicit `USING` and `WITH CHECK` policies.
- Keep workspace foreign keys and composite references consistent.
- Restrict the application role from bypassing RLS or owning protected tables.
- Keep migration/admin credentials separate and audit privileged use.

## Verification

Check missing context, forged workspace IDs, insert/update checks, pooled-connection reuse, nested work, worker context reconstruction, and restored-database policy state. Add new workspace-owned tables to the policy inventory in the same migration that introduces them.
