-- The preceding session migration used these defaults while adding and
-- backfilling columns on existing rows. Runtime writes provide all values,
-- and Prisma schema does not declare database-side defaults for these fields.
BEGIN;

ALTER TABLE "refresh_tokens"
  ALTER COLUMN "id" DROP DEFAULT;

ALTER TABLE "sessions"
  ALTER COLUMN "family_id" DROP DEFAULT,
  ALTER COLUMN "refresh_lifetime_ms" DROP DEFAULT,
  ALTER COLUMN "idle_timeout_ms" DROP DEFAULT;

COMMIT;
