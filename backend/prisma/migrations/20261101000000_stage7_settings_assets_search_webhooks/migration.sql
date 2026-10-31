ALTER TABLE "users"
  ADD COLUMN "timezone" VARCHAR(64),
  ADD COLUMN "locale" VARCHAR(16),
  ADD COLUMN "bio" VARCHAR(500),
  ADD COLUMN "phone_number" VARCHAR(32);
ALTER TABLE "users" ADD COLUMN "profile_version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "organizations"
  ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN "settings_version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_settings_version_check" CHECK ("settings_version" > 0);

CREATE TABLE "user_notification_preferences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "email_on_suspicious_login" BOOLEAN NOT NULL DEFAULT true,
  "email_on_new_device" BOOLEAN NOT NULL DEFAULT true,
  "email_on_password_change" BOOLEAN NOT NULL DEFAULT true,
  "email_on_api_key_created" BOOLEAN NOT NULL DEFAULT true,
  "email_on_invoice_paid" BOOLEAN NOT NULL DEFAULT true,
  "email_on_payment_failed" BOOLEAN NOT NULL DEFAULT true,
  "email_on_subscription_change" BOOLEAN NOT NULL DEFAULT true,
  "email_on_member_joined" BOOLEAN NOT NULL DEFAULT true,
  "email_on_member_removed" BOOLEAN NOT NULL DEFAULT false,
  "email_on_role_changed" BOOLEAN NOT NULL DEFAULT true,
  "email_on_tool_published" BOOLEAN NOT NULL DEFAULT true,
  "email_on_tool_execution_fail" BOOLEAN NOT NULL DEFAULT false,
  "email_on_webhook_disabled" BOOLEAN NOT NULL DEFAULT true,
  "email_product_updates" BOOLEAN NOT NULL DEFAULT true,
  "email_maintenance_alerts" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "user_notification_preferences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "user_notification_preferences_user_id_key" UNIQUE ("user_id")
);

CREATE TYPE "AssetStatus" AS ENUM ('PENDING_SCAN', 'CLEAN', 'QUARANTINED', 'DELETED');
CREATE TABLE "file_metadata" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "owner_user_id" UUID NOT NULL,
  "object_key" VARCHAR(512) NOT NULL,
  "original_name" VARCHAR(255) NOT NULL,
  "mime_type" VARCHAR(127) NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "purpose" VARCHAR(32) NOT NULL,
  "status" "AssetStatus" NOT NULL DEFAULT 'PENDING_SCAN',
  "expires_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "file_metadata_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "file_metadata_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "file_metadata_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "file_metadata_object_key_key" UNIQUE ("object_key"),
  CONSTRAINT "file_metadata_size_bytes_check" CHECK ("size_bytes" > 0)
);
CREATE INDEX "file_metadata_organization_created_idx" ON "file_metadata"("organization_id", "created_at");
CREATE INDEX "file_metadata_organization_status_purpose_idx" ON "file_metadata"("organization_id", "status", "purpose");
CREATE INDEX "file_metadata_expires_idx" ON "file_metadata"("expires_at");
ALTER TABLE "file_metadata" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "file_metadata" FORCE ROW LEVEL SECURITY;
CREATE POLICY "file_metadata_tenant_isolation" ON "file_metadata" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TYPE "WebhookEndpointStatus" AS ENUM ('ACTIVE', 'DISABLED', 'AUTO_DISABLED');
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'RETRYING', 'FAILED');
CREATE TABLE "webhook_endpoints" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "url" VARCHAR(2048) NOT NULL,
  "description" VARCHAR(255),
  "signing_secret_encrypted" TEXT NOT NULL,
  "signing_secret_hint" VARCHAR(8) NOT NULL,
  "previous_secret_encrypted" TEXT,
  "previous_secret_expires_at" TIMESTAMP(3),
  "events" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" "WebhookEndpointStatus" NOT NULL DEFAULT 'ACTIVE',
  "failure_count" INTEGER NOT NULL DEFAULT 0,
  "disabled_at" TIMESTAMP(3),
  "created_by_user_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_endpoints_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "webhook_endpoints_organization_url_key" UNIQUE ("organization_id", "url"),
  CONSTRAINT "webhook_endpoints_failure_count_check" CHECK ("failure_count" >= 0)
);
CREATE INDEX "webhook_endpoints_org_status_created_idx" ON "webhook_endpoints"("organization_id", "status", "created_at");
ALTER TABLE "webhook_endpoints" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_endpoints" FORCE ROW LEVEL SECURITY;
CREATE POLICY "webhook_endpoints_tenant_isolation" ON "webhook_endpoints" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE "webhook_deliveries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "endpoint_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "event_type" VARCHAR(100) NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "next_retry_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "http_status" INTEGER,
  "response_body" VARCHAR(1024),
  "error_code" VARCHAR(64),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY ("endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "webhook_deliveries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "outbox_events"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "webhook_deliveries_endpoint_event_key" UNIQUE ("endpoint_id", "event_id"),
  CONSTRAINT "webhook_deliveries_attempt_count_check" CHECK ("attempt_count" >= 0)
);
CREATE INDEX "webhook_deliveries_org_created_idx" ON "webhook_deliveries"("organization_id", "created_at", "id");
CREATE INDEX "webhook_deliveries_status_retry_idx" ON "webhook_deliveries"("status", "next_retry_at");
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "webhook_deliveries_tenant_isolation" ON "webhook_deliveries" FOR ALL
  USING ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE "webhook_delivery_attempts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "delivery_id" UUID NOT NULL,
  "attempt_number" INTEGER NOT NULL,
  "http_status" INTEGER,
  "response_body" VARCHAR(1024),
  "response_time_ms" INTEGER,
  "error_code" VARCHAR(64),
  "attempted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_delivery_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_delivery_attempts_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "webhook_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "webhook_delivery_attempts_delivery_attempt_key" UNIQUE ("delivery_id", "attempt_number")
);
CREATE INDEX "webhook_delivery_attempts_delivery_attempted_idx" ON "webhook_delivery_attempts"("delivery_id", "attempted_at");
ALTER TABLE "webhook_delivery_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_delivery_attempts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "webhook_delivery_attempts_tenant_isolation" ON "webhook_delivery_attempts" FOR ALL
  USING (EXISTS (
    SELECT 1 FROM "webhook_deliveries" d
    WHERE d."id" = "webhook_delivery_attempts"."delivery_id"
      AND d."organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "webhook_deliveries" d
    WHERE d."id" = "webhook_delivery_attempts"."delivery_id"
      AND d."organization_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  ));

-- PostgreSQL-native fuzzy-search indexes for currently implemented tenant domains.
CREATE INDEX "organizations_name_trgm_idx" ON "organizations" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "tools_name_trgm_idx" ON "tools" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "backend_services_name_trgm_idx" ON "backend_services" USING GIN ("name" gin_trgm_ops);
