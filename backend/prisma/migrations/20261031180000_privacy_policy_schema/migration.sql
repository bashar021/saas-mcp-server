CREATE TYPE "PrivacyPolicyStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "PrivacyDirection" AS ENUM ('INPUT', 'OUTPUT');
CREATE TYPE "PrivacyAction" AS ENUM ('ALLOW', 'REDACT', 'MASK', 'BLOCK');

CREATE TABLE "privacy_policies" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "policy_key" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "PrivacyPolicyStatus" NOT NULL DEFAULT 'DRAFT',
  "activated_at" TIMESTAMP(3),
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "privacy_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "privacy_policies_version_positive" CHECK ("version" > 0),
  CONSTRAINT "privacy_policies_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "privacy_policies_organization_id_id_key" UNIQUE ("organization_id", "id"),
  CONSTRAINT "privacy_policies_organization_id_policy_key_version_key" UNIQUE ("organization_id", "policy_key", "version")
);
CREATE UNIQUE INDEX "privacy_policies_one_active_key_idx"
  ON "privacy_policies"("organization_id", "policy_key") WHERE "status" = 'ACTIVE';
CREATE INDEX "privacy_policies_org_status_updated_idx"
  ON "privacy_policies"("organization_id", "status", "updated_at");

CREATE TABLE "privacy_rules" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "policy_id" UUID NOT NULL,
  "direction" "PrivacyDirection" NOT NULL,
  "data_path" TEXT NOT NULL,
  "classification" TEXT NOT NULL,
  "action" "PrivacyAction" NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "privacy_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "privacy_rules_priority_check" CHECK ("priority" BETWEEN 0 AND 10000),
  CONSTRAINT "privacy_rules_organization_id_policy_id_fkey" FOREIGN KEY ("organization_id", "policy_id")
    REFERENCES "privacy_policies"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "privacy_rules_organization_id_policy_id_direction_data_path_key" UNIQUE ("organization_id", "policy_id", "direction", "data_path", "classification", "priority")
);
CREATE INDEX "privacy_rules_organization_id_policy_id_direction_priority_idx"
  ON "privacy_rules"("organization_id", "policy_id", "direction", "priority");

CREATE TABLE "privacy_allowed_fields" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "policy_id" UUID NOT NULL,
  "direction" "PrivacyDirection" NOT NULL,
  "data_path" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "privacy_allowed_fields_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "privacy_allowed_fields_organization_id_policy_id_fkey" FOREIGN KEY ("organization_id", "policy_id")
    REFERENCES "privacy_policies"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "privacy_allowed_fields_organization_id_policy_id_direction_data_path_key" UNIQUE ("organization_id", "policy_id", "direction", "data_path")
);
CREATE INDEX "privacy_allowed_fields_organization_id_policy_id_idx"
  ON "privacy_allowed_fields"("organization_id", "policy_id");

CREATE FUNCTION reject_active_privacy_child_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_org UUID;
  target_policy UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_org := OLD."organization_id";
    target_policy := OLD."policy_id";
  ELSE
    target_org := NEW."organization_id";
    target_policy := NEW."policy_id";
  END IF;
  IF EXISTS (
    SELECT 1 FROM "privacy_policies"
    WHERE "organization_id" = target_org AND "id" = target_policy
      AND "activated_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'active privacy policy definitions are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "privacy_rules_active_immutable"
  BEFORE INSERT OR UPDATE OR DELETE ON "privacy_rules"
  FOR EACH ROW EXECUTE FUNCTION reject_active_privacy_child_mutation();
CREATE TRIGGER "privacy_allowed_fields_active_immutable"
  BEFORE INSERT OR UPDATE OR DELETE ON "privacy_allowed_fields"
  FOR EACH ROW EXECUTE FUNCTION reject_active_privacy_child_mutation();

CREATE FUNCTION reject_active_privacy_policy_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."activated_at" IS NOT NULL AND NEW."status" <> 'ARCHIVED' THEN
    RAISE EXCEPTION 'active privacy policy versions are immutable';
  END IF;
  IF OLD."activated_at" IS NOT NULL AND
     (NEW."policy_key", NEW."version", NEW."organization_id", NEW."created_by_user_id", NEW."activated_at")
     IS DISTINCT FROM
     (OLD."policy_key", OLD."version", OLD."organization_id", OLD."created_by_user_id", OLD."activated_at") THEN
    RAISE EXCEPTION 'active privacy policy identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "privacy_policies_active_immutable"
  BEFORE UPDATE ON "privacy_policies"
  FOR EACH ROW EXECUTE FUNCTION reject_active_privacy_policy_mutation();

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['privacy_policies', 'privacy_rules', 'privacy_allowed_fields'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name || '_tenant_isolation', table_name
    );
  END LOOP;
END $$;
