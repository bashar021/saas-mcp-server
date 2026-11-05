# Deployment and release operations

## Deployment shape

Deploy the NestJS API, PostgreSQL, and optional Redis as private company infrastructure. The React operator console can be served behind the same internal identity and network controls. Keep PostgreSQL private and expose only the application ingress required by MCP clients and company users.

## Release requirements

1. Build from a locked dependency graph and an immutable source revision.
2. Generate and validate Prisma Client from the current schema.
3. Apply forward migrations using a dedicated migration identity, then start the runtime with least-privilege credentials.
4. Gate traffic on `/health/ready`; retain a rollback artifact compatible with the migrated schema.
5. Keep database backups encrypted and verify restore procedures.
6. Store signing keys, database passwords, and encryption keys in the company secret store.

## Repository implementation

The current deployment scripts, container definitions, PostgreSQL role provisioning, backup/restore helpers, and CI workflow are under `docker/`, `compose.yaml`, `backend/`, and `.github/workflows/`. Staging-only credentials belong in ignored files and must never be committed.

## Operations evidence

Track health, request latency, error rate, database pool saturation, queue depth, and tool execution failures. Set alert thresholds from the internal service's measured baseline and availability requirements.
