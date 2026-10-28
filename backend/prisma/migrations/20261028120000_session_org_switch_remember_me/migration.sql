-- Preserve the active tenant context and remember-me choice across MFA.
ALTER TABLE "mfa_challenges"
  ADD COLUMN "organization_id" UUID,
  ADD COLUMN "remember_me" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "mfa_challenges"
  ADD CONSTRAINT "mfa_challenges_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
