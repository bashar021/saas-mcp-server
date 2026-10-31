ALTER TABLE "users" ADD COLUMN "is_platform_admin" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ip_allowlist_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "cidr" VARCHAR(64) NOT NULL,
  "label" VARCHAR(100),
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3),
  CONSTRAINT "ip_allowlist_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ip_allowlist_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ip_allowlist_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ip_allowlist_entries_organization_id_cidr_key" UNIQUE ("organization_id", "cidr")
);
CREATE INDEX "ip_allowlist_entries_organization_id_expires_at_idx" ON "ip_allowlist_entries"("organization_id", "expires_at");
ALTER TABLE "ip_allowlist_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ip_allowlist_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ip_allowlist_tenant_scope" ON "ip_allowlist_entries" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TYPE "IpBlocklistScope" AS ENUM ('GLOBAL', 'TENANT');
CREATE TABLE "ip_blocklist_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "cidr" VARCHAR(64) NOT NULL,
  "scope" "IpBlocklistScope" NOT NULL,
  "organization_id" UUID,
  "reason" VARCHAR(255) NOT NULL,
  "source" VARCHAR(32) NOT NULL,
  "severity" VARCHAR(16) NOT NULL,
  "blocked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3),
  "blocked_by" UUID,
  "unblocked_at" TIMESTAMP(3),
  "unblocked_by" UUID,
  CONSTRAINT "ip_blocklist_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ip_blocklist_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ip_blocklist_scope_org_check" CHECK (("scope" = 'GLOBAL' AND "organization_id" IS NULL) OR ("scope" = 'TENANT' AND "organization_id" IS NOT NULL)),
  CONSTRAINT "ip_blocklist_severity_check" CHECK (("severity" = 'TEMPORARY' AND "expires_at" IS NOT NULL) OR ("severity" = 'PERMANENT' AND "expires_at" IS NULL)),
  CONSTRAINT "ip_blocklist_entries_cidr_scope_organization_id_key" UNIQUE ("cidr", "scope", "organization_id")
);
CREATE INDEX "ip_blocklist_entries_scope_expires_at_unblocked_at_idx" ON "ip_blocklist_entries"("scope", "expires_at", "unblocked_at");
CREATE INDEX "ip_blocklist_entries_organization_id_expires_at_unblocked_at_idx" ON "ip_blocklist_entries"("organization_id", "expires_at", "unblocked_at");
ALTER TABLE "ip_blocklist_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ip_blocklist_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ip_blocklist_read_global_and_tenant" ON "ip_blocklist_entries" FOR SELECT
  USING ("scope" = 'GLOBAL' OR ("scope" = 'TENANT' AND "organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid));
CREATE POLICY "ip_blocklist_tenant_manage" ON "ip_blocklist_entries" FOR ALL
  USING ("scope" = 'TENANT' AND "organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("scope" = 'TENANT' AND "organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TYPE "DsarRequestType" AS ENUM ('ACCESS', 'ERASURE', 'RECTIFICATION', 'PORTABILITY', 'OBJECTION', 'RESTRICTION');
CREATE TYPE "DsarRequestStatus" AS ENUM ('SUBMITTED', 'ACKNOWLEDGED', 'VERIFYING', 'PROCESSING', 'EXTENDED', 'FULFILLED', 'REJECTED', 'CLOSED');
CREATE TABLE "dsar_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "type" "DsarRequestType" NOT NULL,
  "status" "DsarRequestStatus" NOT NULL DEFAULT 'SUBMITTED',
  "description" VARCHAR(2000) NOT NULL,
  "identity_verified_at" TIMESTAMP(3),
  "acknowledged_at" TIMESTAMP(3),
  "processing_started_at" TIMESTAMP(3),
  "extended_at" TIMESTAMP(3),
  "extension_reason" VARCHAR(1000),
  "fulfilled_at" TIMESTAMP(3),
  "rejected_at" TIMESTAMP(3),
  "rejection_reason" VARCHAR(1000),
  "result_expires_at" TIMESTAMP(3),
  "assigned_to" UUID,
  "internal_notes" VARCHAR(4000),
  "due_at" TIMESTAMP(3) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "dsar_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dsar_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "dsar_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "dsar_requests_organization_id_status_due_at_idx" ON "dsar_requests"("organization_id", "status", "due_at");
CREATE INDEX "dsar_requests_user_id_created_at_idx" ON "dsar_requests"("user_id", "created_at");
ALTER TABLE "dsar_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dsar_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "dsar_requests_tenant_scope" ON "dsar_requests" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE "onboarding_states" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "completed_steps" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "skipped_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "onboarding_states_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "onboarding_states_organization_id_key" UNIQUE ("organization_id"),
  CONSTRAINT "onboarding_states_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "onboarding_states_version_check" CHECK ("version" > 0)
);
ALTER TABLE "onboarding_states" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "onboarding_states" FORCE ROW LEVEL SECURITY;
CREATE POLICY "onboarding_states_tenant_scope" ON "onboarding_states" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE "platform_admin_audit_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "actor_user_id" UUID NOT NULL,
  "action" VARCHAR(100) NOT NULL,
  "target_type" VARCHAR(100) NOT NULL,
  "target_id" VARCHAR(100),
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_admin_audit_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "platform_admin_audit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "platform_admin_audit_events_actor_user_id_created_at_idx" ON "platform_admin_audit_events"("actor_user_id", "created_at");
CREATE INDEX "platform_admin_audit_events_target_type_target_id_created_at_idx" ON "platform_admin_audit_events"("target_type", "target_id", "created_at");
ALTER TABLE "platform_admin_audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform_admin_audit_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "platform_admin_audit_actor_scope" ON "platform_admin_audit_events" FOR ALL
  USING ("actor_user_id" = NULLIF(current_setting('app.platform_admin_id', true), '')::uuid)
  WITH CHECK ("actor_user_id" = NULLIF(current_setting('app.platform_admin_id', true), '')::uuid);
