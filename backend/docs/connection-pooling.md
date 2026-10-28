# Connection pooling — current state and the PgBouncer decision

## Current state

The backend connects directly to PostgreSQL (`DATABASE_URL`), no pooler in
front of it. This is correct for the current deployment shape: one container
runs both PostgreSQL and the single NestJS process (see
`docker/container-entrypoint.sh`), so there is exactly one application
process opening a small, bounded number of connections. PgBouncer's entire
value proposition — multiplexing many client connections from many pods down
to a small number of server connections — has no multi-pod problem to solve
yet.

## Why PgBouncer is deferred, not rejected

`database-operations-plan.md` section 7 specifies PgBouncer in
`pool_mode = transaction` for a future multi-pod deployment. Introducing it
now would mean:

- A third supervised process alongside PostgreSQL and Node inside
  `container-entrypoint.sh`'s existing `trap`/`wait -n` process-supervision
  model, which only currently reasons about two processes.
- A `userlist.txt` secrets file or equivalent, distinct from the
  `POSTGRES_PASSWORD`/`APP_DATABASE_PASSWORD` pattern already in place.
- Threading `?pgbouncer=true` through `DATABASE_URL` so Prisma uses the
  simple query protocol (no prepared statements) — see the Prisma + PgBouncer
  gotchas in the DB plan: prepared statements, `SET LOCAL` transaction-mode
  requirement, `pg_advisory_lock` vs `pg_advisory_xact_lock`, and
  `LISTEN`/`NOTIFY` not working through the pooler.

None of that work pays for itself while there is a single application
process. Adding it now would be exactly the kind of speculative
infrastructure this project's engineering guidelines (`CLAUDE.md`) warn
against: no current connection-exhaustion problem to solve, no current
multi-pod deployment to pool for.

## When to revisit

Once the DevOps/CI module (`devops-deployment-pipeline-plan.md`) ships a
multi-pod deployment target (Kubernetes or similar), reintroduce this
decision:

1. Add a `pgbouncer` service/container alongside PostgreSQL.
2. Point `DATABASE_URL` at PgBouncer's port with `pgbouncer=true`.
3. Keep `DATABASE_MIGRATION_URL` pointed directly at PostgreSQL (DDL needs a
   direct session, not a transaction-mode pooled connection) — this is
   already how the migration/app connection split works today, so no change
   there.
4. Apply the exact `pgbouncer.ini` tuning values in the DB plan section 7
   (`pool_mode = transaction`, `default_pool_size = 25`,
   `max_client_conn = 1000`, `max_db_connections = 100`, etc.) as a starting
   point, then adjust from real connection metrics once `postgres_exporter`
   (owned by the Observability module) is in place.

## What already matches the eventual PgBouncer-ready shape

- `DATABASE_URL` (app role) and `DATABASE_MIGRATION_URL` (migration role) are
  already separate connection strings for separate roles, which is the
  prerequisite PgBouncer's `[databases]` section assumes.
- `withTenantTransaction` (`src/database/with-tenant-transaction.ts`) already
  uses `set_config(..., true)` — transaction-local `SET LOCAL` semantics —
  which is the only mode compatible with PgBouncer's transaction pooling.
  Nothing in this codebase uses session-scoped `SET` or
  `pg_advisory_lock` (session-scoped), so introducing PgBouncer later should
  not require touching any query code.
