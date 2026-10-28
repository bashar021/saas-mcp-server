-- SESSION plan: additive PostgreSQL source-of-truth session/token ledger.
-- Existing AUTH sessions are preserved and backfilled before constraints land.
ALTER TABLE "sessions"
  ADD COLUMN "organization_id" UUID,
  ADD COLUMN "auth_method" TEXT NOT NULL DEFAULT 'PASSWORD',
  ADD COLUMN "mfa_verified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "mfa_method" TEXT,
  ADD COLUMN "role" "MembershipRole",
  ADD COLUMN "org_slug" TEXT,
  ADD COLUMN "family_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "token_generation" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "last_ip" TEXT,
  ADD COLUMN "idle_expires_at" TIMESTAMP(3),
  ADD COLUMN "refresh_lifetime_ms" BIGINT NOT NULL DEFAULT 604800000,
  ADD COLUMN "idle_timeout_ms" BIGINT NOT NULL DEFAULT 1800000,
  ADD COLUMN "remember_me" BOOLEAN NOT NULL DEFAULT false;

UPDATE "sessions" AS s
SET
  "organization_id" = (
    SELECT membership."organization_id"
    FROM "memberships" membership
    WHERE membership."user_id" = s."user_id"
    ORDER BY (membership."status" = 'ACTIVE') DESC, membership."joined_at" ASC NULLS LAST, membership."created_at" ASC
    LIMIT 1
  ),
  "role" = (
    SELECT membership."role"
    FROM "memberships" membership
    WHERE membership."user_id" = s."user_id"
    ORDER BY (membership."status" = 'ACTIVE') DESC, membership."joined_at" ASC NULLS LAST, membership."created_at" ASC
    LIMIT 1
  ),
  "org_slug" = (
    SELECT organization."slug"
    FROM "memberships" membership
    JOIN "organizations" organization ON organization."id" = membership."organization_id"
    WHERE membership."user_id" = s."user_id"
    ORDER BY (membership."status" = 'ACTIVE') DESC, membership."joined_at" ASC NULLS LAST, membership."created_at" ASC
    LIMIT 1
  ),
  "last_ip" = s."ip_address",
  "idle_expires_at" = LEAST(s."expires_at", s."last_active_at" + INTERVAL '30 minutes');

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "sessions"
    WHERE "organization_id" IS NULL OR "role" IS NULL OR "org_slug" IS NULL OR "idle_expires_at" IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot migrate a session whose user has no organization membership';
  END IF;
END $$;

ALTER TABLE "sessions"
  ALTER COLUMN "organization_id" SET NOT NULL,
  ALTER COLUMN "role" SET NOT NULL,
  ALTER COLUMN "org_slug" SET NOT NULL,
  ALTER COLUMN "idle_expires_at" SET NOT NULL;

CREATE TABLE "refresh_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "token_hash" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "family_id" UUID NOT NULL,
  "generation" INTEGER NOT NULL DEFAULT 1,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "consumed_at" TIMESTAMP(3),
  "revoked_at" TIMESTAMP(3),
  "revoke_reason" TEXT,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- Preserve the current token and the one generation of history AUTH retained.
INSERT INTO "refresh_tokens" (
  "token_hash", "user_id", "organization_id", "session_id", "family_id",
  "generation", "expires_at", "revoked_at", "revoke_reason", "ip_address", "user_agent", "created_at"
)
SELECT
  "refresh_token_hash", "user_id", "organization_id", "id", "family_id",
  1, "expires_at", "revoked_at", "revoked_reason", "ip_address", "user_agent", "created_at"
FROM "sessions";

INSERT INTO "refresh_tokens" (
  "token_hash", "user_id", "organization_id", "session_id", "family_id",
  "generation", "expires_at", "consumed_at", "revoked_at", "revoke_reason", "ip_address", "user_agent", "created_at"
)
SELECT
  "previous_refresh_token_hash", "user_id", "organization_id", "id", "family_id",
  0, "expires_at", "last_active_at", "revoked_at", "revoked_reason", "ip_address", "user_agent", "created_at"
FROM "sessions"
WHERE "previous_refresh_token_hash" IS NOT NULL;

CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");
CREATE UNIQUE INDEX "refresh_tokens_family_id_generation_key" ON "refresh_tokens"("family_id", "generation");
CREATE INDEX "refresh_tokens_family_id_revoked_at_idx" ON "refresh_tokens"("family_id", "revoked_at");
CREATE INDEX "refresh_tokens_session_id_revoked_at_idx" ON "refresh_tokens"("session_id", "revoked_at");
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");
CREATE INDEX "refresh_tokens_organization_id_idx" ON "refresh_tokens"("organization_id");
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");
CREATE INDEX "sessions_organization_id_revoked_at_idx" ON "sessions"("organization_id", "revoked_at");
CREATE INDEX "sessions_family_id_idx" ON "sessions"("family_id");

ALTER TABLE "sessions" ADD CONSTRAINT "sessions_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_session_id_fkey"
  FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
