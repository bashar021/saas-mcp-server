# Database operations

## Runtime access

- Keep application and migration database credentials separate; the API uses the restricted runtime role.
- Bound connection pools for HTTP and background workers and monitor saturation, lock waits, slow queries, and storage.
- Run workspace-scoped queries inside transactions that establish the verified RLS context.

## Migration workflow

1. Update the Prisma schema and generate the client.
2. Create an additive or carefully reviewed forward migration; applied migration files are immutable.
3. Review table locks, backfill volume, compatibility with the running application, and recovery steps.
4. Back up production data before high-impact changes and apply migrations as a controlled release step.
5. Confirm schema version and application readiness after rollout.

## Data lifecycle

Document backup frequency, retention, encryption, access, and restore procedure. Rehearse restoration and verify row-level security after restoring. Define retention and deletion rules for audit, files, and operational records with the responsible company team.

## Seed data

Seeds must be deterministic and safe to re-run. Keep production credentials and personal data out of seed files; provision the initial workspace owner through a controlled company setup procedure.
