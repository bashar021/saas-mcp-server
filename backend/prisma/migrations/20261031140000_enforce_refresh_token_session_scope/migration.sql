-- Enforce the ownership invariant documented by ISO B20.4:
-- a refresh-token row must match the referenced session's user, organization,
-- and family. Existing token/session pairs are checked before the constraint
-- is introduced so bad historical data fails the migration explicitly.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "sessions" AS session
    LEFT JOIN "memberships" AS membership
      ON membership."user_id" = session."user_id"
     AND membership."organization_id" = session."organization_id"
    WHERE membership."id" IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce session ownership: a session user/organization pair has no membership row';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "invitations" AS invitation
    LEFT JOIN "memberships" AS membership
      ON membership."user_id" = invitation."invited_by_user_id"
     AND membership."organization_id" = invitation."organization_id"
    WHERE membership."id" IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce invitation ownership: an inviter is not a member of the invitation organization';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "api_keys" AS api_key
    LEFT JOIN "memberships" AS membership
      ON membership."user_id" = api_key."created_by_user_id"
     AND membership."organization_id" = api_key."organization_id"
    WHERE membership."id" IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce API-key ownership: a creator is not a member of the API-key organization';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "mfa_challenges" AS challenge
    LEFT JOIN "memberships" AS membership
      ON membership."user_id" = challenge."user_id"
     AND membership."organization_id" = challenge."organization_id"
    WHERE challenge."organization_id" IS NOT NULL
      AND membership."id" IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce MFA challenge ownership: challenge user/organization pair has no membership row';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "refresh_tokens" AS token
    JOIN "sessions" AS session ON session."id" = token."session_id"
    WHERE token."user_id" IS DISTINCT FROM session."user_id"
       OR token."organization_id" IS DISTINCT FROM session."organization_id"
       OR token."family_id" IS DISTINCT FROM session."family_id"
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce refresh-token ownership: a token user, organization, or family differs from its session';
  END IF;
END $$;

-- Tenant-associated auth records must refer to an existing user/organization
-- membership pair. Status (ACTIVE/REMOVED) remains an application auth check;
-- these foreign keys prevent cross-organization pair mismatches and orphaning.
ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_membership_scope_fkey"
  FOREIGN KEY ("user_id", "organization_id")
  REFERENCES "memberships" ("user_id", "organization_id")
  ON DELETE CASCADE
  ON UPDATE CASCADE
  NOT VALID;

ALTER TABLE "invitations"
  ADD CONSTRAINT "invitations_inviter_membership_fkey"
  FOREIGN KEY ("invited_by_user_id", "organization_id")
  REFERENCES "memberships" ("user_id", "organization_id")
  ON DELETE CASCADE
  ON UPDATE CASCADE
  NOT VALID;

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_creator_membership_fkey"
  FOREIGN KEY ("created_by_user_id", "organization_id")
  REFERENCES "memberships" ("user_id", "organization_id")
  ON DELETE CASCADE
  ON UPDATE CASCADE
  NOT VALID;

ALTER TABLE "mfa_challenges"
  ADD CONSTRAINT "mfa_challenges_membership_scope_fkey"
  FOREIGN KEY ("user_id", "organization_id")
  REFERENCES "memberships" ("user_id", "organization_id")
  ON DELETE CASCADE
  ON UPDATE CASCADE
  NOT VALID;

-- PostgreSQL requires a unique target matching the composite FK columns.
-- `id` is already unique; the wider key exists to make the cross-column
-- ownership relationship enforceable by the database.
ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_scope_identity_key"
  UNIQUE ("id", "user_id", "organization_id", "family_id");

ALTER TABLE "refresh_tokens"
  ADD CONSTRAINT "refresh_tokens_session_scope_fkey"
  FOREIGN KEY ("session_id", "user_id", "organization_id", "family_id")
  REFERENCES "sessions" ("id", "user_id", "organization_id", "family_id")
  ON DELETE CASCADE
  ON UPDATE CASCADE
  NOT VALID;

ALTER TABLE "refresh_tokens"
  VALIDATE CONSTRAINT "refresh_tokens_session_scope_fkey";

ALTER TABLE "sessions"
  VALIDATE CONSTRAINT "sessions_membership_scope_fkey";

ALTER TABLE "invitations"
  VALIDATE CONSTRAINT "invitations_inviter_membership_fkey";

ALTER TABLE "api_keys"
  VALIDATE CONSTRAINT "api_keys_creator_membership_fkey";

ALTER TABLE "mfa_challenges"
  VALIDATE CONSTRAINT "mfa_challenges_membership_scope_fkey";
