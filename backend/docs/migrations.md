# Migration conventions

Rules from `database-operations-plan.md` section 10 ("MIGRATION RULES"), kept
here as short guidance for anyone adding a migration to this project.

- **Never modify an existing migration file.** Once a migration has been
  committed, it is immutable — create a new migration for any further change.
  Editing an applied migration creates drift between what CI's schema-drift
  check expects and what a database that already ran the old file has.
- **Test against production-shaped data before deploying.** Run the
  migration against a copy of real (or realistically sized) data, not just an
  empty schema, before merging.
- **Prefer backwards-compatible, multi-step changes for anything breaking.**
  Add a column nullable → backfill it → add the `NOT NULL`/foreign-key
  constraint in a later migration, rather than one migration that locks the
  table and can't be rolled back without data loss.
- **Batch large data migrations.** Update in bounded batches (for example,
  10,000 rows at a time with a short pause between batches) instead of a
  single statement that locks a large table for the duration.
- **Create indexes with `CREATE INDEX CONCURRENTLY` via raw SQL**, not the
  Prisma schema's declarative `@@index`, for any index added to a table
  expected to hold production data — the declarative form takes a table lock;
  `CONCURRENTLY` does not, at the cost of needing its own raw-SQL migration.
- **Column renames are a 3-step process**: add the new column → backfill it
  from the old one → ship application code that reads/writes the new column →
  drop the old column in a later migration, once nothing depends on it.
- **Set `lock_timeout` before DDL in production migrations** (for example
  `SET lock_timeout = '10s';` at the top of the migration) so a blocked
  migration fails fast and visibly instead of queuing behind application
  traffic indefinitely.

CI enforces the first rule automatically: a `prisma migrate diff` step (see
`.github/workflows/mcp-backend.yml`) fails the build if the committed
migrations under `prisma/migrations/` don't produce the exact schema
`prisma/schema.prisma` declares.
