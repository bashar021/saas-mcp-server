# PostgreSQL standardization for Company MCP

## Purpose

Use PostgreSQL as the system of record for company identities, workspace configuration, MCP tools, backend connections, audit history, and operational state.

## Runtime contract

- Use the PostgreSQL version pinned by `compose.yaml` for local development and CI.
- Keep Prisma schema and forward migration history aligned. Do not rewrite migrations already applied to shared databases.
- Use the restricted runtime database identity for API traffic and a separate migration identity for schema changes.
- Run workspace-owned reads and writes through transactions that establish the authenticated workspace context so row-level security remains effective with pooled connections.
- Keep indexes tied to measured access paths; record query-plan evidence for slow or high-volume operations.
- Define backup retention and recovery objectives with the company operations owner, then rehearse restoration.

## Schema evolution

1. Update `backend/prisma/schema.prisma` and generate the Prisma client.
2. Create a forward migration with safe defaults and explicit data handling.
3. Review lock duration, table rewrites, rollback options, and compatibility with the deployed application version.
4. Apply migrations as a controlled deployment step and confirm application readiness afterward.

## Operations to document before production

- PostgreSQL version and upgrade schedule.
- Connection limits and pool sizing for API and background jobs.
- Backup schedule, retention, restore procedure, and recovery objectives.
- Monitoring for storage, connections, locks, replication lag, and slow queries.
- Change owner and rollout/rollback procedure for each migration.
