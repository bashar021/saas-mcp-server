CREATE TYPE "BillingInterval" AS ENUM ('MONTH', 'YEAR');
CREATE TYPE "PriceType" AS ENUM ('RECURRING', 'ONE_TIME');
CREATE TYPE "PriceStatus" AS ENUM ('ACTIVE', 'ARCHIVED', 'DRAFT');
CREATE TYPE "QuotaReservationStatus" AS ENUM ('PENDING', 'COMMITTED', 'RELEASED', 'EXPIRED');

CREATE TABLE "billing_products" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "description" TEXT,
  "org_plan" "OrganizationPlan" NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "display_order" INTEGER NOT NULL DEFAULT 0,
  "trial_days" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_products_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_products_trial_days_check" CHECK ("trial_days" BETWEEN 0 AND 365),
  CONSTRAINT "billing_products_slug_key" UNIQUE ("slug"),
  CONSTRAINT "billing_products_org_plan_key" UNIQUE ("org_plan")
);
CREATE INDEX "billing_products_active_display_order_idx" ON "billing_products"("active", "display_order");

CREATE TABLE "billing_prices" (
  "id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "nickname" TEXT,
  "unit_amount" INTEGER NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'usd',
  "interval" "BillingInterval",
  "interval_count" INTEGER NOT NULL DEFAULT 1,
  "type" "PriceType" NOT NULL DEFAULT 'RECURRING',
  "status" "PriceStatus" NOT NULL DEFAULT 'DRAFT',
  "lookup_key" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_prices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_prices_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "billing_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "billing_prices_product_currency_interval_version_key" UNIQUE ("product_id", "currency", "interval", "version"),
  CONSTRAINT "billing_prices_unit_amount_check" CHECK ("unit_amount" >= 0),
  CONSTRAINT "billing_prices_interval_count_check" CHECK ("interval_count" > 0),
  CONSTRAINT "billing_prices_version_check" CHECK ("version" > 0),
  CONSTRAINT "billing_prices_currency_check" CHECK ("currency" = lower("currency")),
  CONSTRAINT "billing_prices_recurring_interval_check" CHECK (("type" = 'RECURRING' AND "interval" IS NOT NULL) OR ("type" = 'ONE_TIME' AND "interval" IS NULL)),
  CONSTRAINT "billing_prices_lookup_key_key" UNIQUE ("lookup_key")
);
CREATE INDEX "billing_prices_product_id_status_idx" ON "billing_prices"("product_id", "status");
CREATE UNIQUE INDEX "billing_prices_one_active_revision_idx" ON "billing_prices"("product_id", "currency", COALESCE("interval"::text, 'ONE_TIME')) WHERE "status" = 'ACTIVE';

CREATE TABLE "product_entitlements" (
  "id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "entitlement_type" TEXT NOT NULL,
  "entitlement_key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "effective_until" TIMESTAMP(3),
  CONSTRAINT "product_entitlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_entitlements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "billing_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "product_entitlements_product_id_entitlement_type_entitlement_key_version_key" UNIQUE ("product_id", "entitlement_type", "entitlement_key", "version"),
  CONSTRAINT "product_entitlements_version_check" CHECK ("version" > 0),
  CONSTRAINT "product_entitlements_period_check" CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from")
);
CREATE INDEX "product_entitlements_product_id_entitlement_type_entitlement_key_effective_from_idx" ON "product_entitlements"("product_id", "entitlement_type", "entitlement_key", "effective_from");

CREATE TABLE "tenant_entitlement_overrides" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "entitlement_type" TEXT NOT NULL,
  "entitlement_key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "created_by_user_id" UUID NOT NULL,
  "expires_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tenant_entitlement_overrides_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tenant_entitlement_overrides_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tenant_entitlement_overrides_org_type_key_key" UNIQUE ("organization_id", "entitlement_type", "entitlement_key"),
  CONSTRAINT "tenant_entitlement_overrides_reason_check" CHECK (length(trim("reason")) BETWEEN 3 AND 500)
);
CREATE INDEX "tenant_entitlement_overrides_org_expires_idx" ON "tenant_entitlement_overrides"("organization_id", "expires_at");

CREATE TABLE "quota_usage" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "quota_key" TEXT NOT NULL,
  "period_start" TIMESTAMP(3) NOT NULL,
  "used" BIGINT NOT NULL DEFAULT 0,
  "reserved" BIGINT NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "quota_usage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quota_usage_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "quota_usage_organization_id_quota_key_period_start_key" UNIQUE ("organization_id", "quota_key", "period_start"),
  CONSTRAINT "quota_usage_counters_nonnegative_check" CHECK ("used" >= 0 AND "reserved" >= 0)
);
CREATE INDEX "quota_usage_org_quota_period_idx" ON "quota_usage"("organization_id", "quota_key", "period_start");

CREATE TABLE "quota_reservations" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "quota_key" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "amount" BIGINT NOT NULL,
  "period_start" TIMESTAMP(3) NOT NULL,
  "status" "QuotaReservationStatus" NOT NULL DEFAULT 'PENDING',
  "expires_at" TIMESTAMP(3) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "quota_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "quota_reservations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "quota_reservations_org_idempotency_key_key" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "quota_reservations_amount_check" CHECK ("amount" > 0),
  CONSTRAINT "quota_reservations_idempotency_key_check" CHECK (length("idempotency_key") BETWEEN 8 AND 128)
);
CREATE INDEX "quota_reservations_org_quota_period_status_idx" ON "quota_reservations"("organization_id", "quota_key", "period_start", "status");
CREATE INDEX "quota_reservations_status_expires_idx" ON "quota_reservations"("status", "expires_at");

-- Stable catalogue identity and published entitlement/price terms are immutable.
CREATE FUNCTION guard_billing_price_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."product_id", NEW."unit_amount", NEW."currency", NEW."interval", NEW."interval_count", NEW."type", NEW."lookup_key", NEW."version")
     IS DISTINCT FROM
     (OLD."product_id", OLD."unit_amount", OLD."currency", OLD."interval", OLD."interval_count", OLD."type", OLD."lookup_key", OLD."version") THEN
    RAISE EXCEPTION 'billing price terms are immutable; create a new revision';
  END IF;
  IF OLD."status" = 'ARCHIVED' AND NEW."status" <> 'ARCHIVED' THEN
    RAISE EXCEPTION 'archived billing prices cannot be reactivated';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "billing_prices_revision_immutable" BEFORE UPDATE ON "billing_prices" FOR EACH ROW EXECUTE FUNCTION guard_billing_price_revision();

CREATE FUNCTION guard_product_entitlement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'product entitlement revisions are immutable';
END $$;
CREATE TRIGGER "product_entitlements_immutable_update" BEFORE UPDATE OR DELETE ON "product_entitlements" FOR EACH ROW EXECUTE FUNCTION guard_product_entitlement_immutable();

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['tenant_entitlement_overrides', 'quota_usage', 'quota_reservations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      table_name || '_tenant_isolation', table_name
    );
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_app') THEN
    RAISE EXCEPTION 'required runtime role mcp_app is missing';
  END IF;
  EXECUTE 'GRANT SELECT ON "billing_products", "billing_prices", "product_entitlements" TO "mcp_app"';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON "tenant_entitlement_overrides", "quota_usage", "quota_reservations" TO "mcp_app"';
END $$;

-- Initial catalog defined by product-price-catalog-plan.md and the quota matrix.
INSERT INTO "billing_products" ("id", "name", "slug", "description", "org_plan", "active", "display_order", "trial_days", "updated_at") VALUES
  (gen_random_uuid(), 'Free', 'free', 'Core features for getting started', 'FREE', true, 0, 0, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Starter', 'starter', 'For small teams', 'STARTER', true, 1, 14, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Pro', 'pro', 'For growing organizations', 'PROFESSIONAL', true, 2, 14, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Enterprise', 'enterprise', 'Custom enterprise plan', 'ENTERPRISE', true, 3, 30, CURRENT_TIMESTAMP);

INSERT INTO "billing_prices" ("id", "product_id", "nickname", "unit_amount", "currency", "interval", "type", "status", "lookup_key", "version", "updated_at")
SELECT gen_random_uuid(), p."id", v.nickname, v.amount, 'usd', v.interval::"BillingInterval", 'RECURRING', 'ACTIVE', v.lookup_key, 1, CURRENT_TIMESTAMP
FROM (VALUES
  ('starter', 'Starter Monthly', 2900, 'MONTH', 'starter_monthly_v1'),
  ('starter', 'Starter Annual', 27800, 'YEAR', 'starter_annual_v1'),
  ('pro', 'Pro Monthly', 9900, 'MONTH', 'pro_monthly_v1'),
  ('pro', 'Pro Annual', 95000, 'YEAR', 'pro_annual_v1')
) AS v(slug, nickname, amount, interval, lookup_key)
JOIN "billing_products" p ON p."slug" = v.slug;

WITH matrix(slug, features, quotas, rates) AS (
  VALUES
  ('free', '{"sso_saml":false,"sso_oidc":false,"mfa_required":false,"ip_allowlist":false,"session_management":false,"tool_versioning":false,"tool_marketplace":false,"custom_privacy_rules":true,"advanced_privacy":false,"webhooks":false,"custom_domains":false,"api_key_scoping":false,"data_export":false,"audit_log_extended":false,"data_retention_custom":false,"priority_support":false,"dedicated_support":false,"sla_guarantee":false}'::jsonb,
   '{"max_members":3,"max_tools":5,"max_api_keys":1,"max_backend_services":2,"max_privacy_rules":10,"max_tool_versions_per_tool":3,"max_invitations_pending":5,"max_storage_mb":100}'::jsonb,
   '{"api_calls_per_minute":100,"tool_executions_per_minute":10,"webhook_deliveries_per_hour":0}'::jsonb),
  ('starter', '{"sso_saml":false,"sso_oidc":false,"mfa_required":false,"ip_allowlist":false,"session_management":true,"tool_versioning":true,"tool_marketplace":false,"custom_privacy_rules":true,"advanced_privacy":false,"webhooks":true,"custom_domains":false,"api_key_scoping":true,"data_export":true,"audit_log_extended":false,"data_retention_custom":false,"priority_support":false,"dedicated_support":false,"sla_guarantee":false}'::jsonb,
   '{"max_members":10,"max_tools":25,"max_api_keys":5,"max_backend_services":10,"max_privacy_rules":50,"max_tool_versions_per_tool":10,"max_invitations_pending":20,"max_storage_mb":1000}'::jsonb,
   '{"api_calls_per_minute":1000,"tool_executions_per_minute":100,"webhook_deliveries_per_hour":500}'::jsonb),
  ('pro', '{"sso_saml":true,"sso_oidc":true,"mfa_required":true,"ip_allowlist":true,"session_management":true,"tool_versioning":true,"tool_marketplace":true,"custom_privacy_rules":true,"advanced_privacy":true,"webhooks":true,"custom_domains":true,"api_key_scoping":true,"data_export":true,"audit_log_extended":true,"data_retention_custom":true,"priority_support":true,"dedicated_support":false,"sla_guarantee":false}'::jsonb,
   '{"max_members":50,"max_tools":100,"max_api_keys":20,"max_backend_services":50,"max_privacy_rules":200,"max_tool_versions_per_tool":50,"max_invitations_pending":100,"max_storage_mb":10000}'::jsonb,
   '{"api_calls_per_minute":10000,"tool_executions_per_minute":1000,"webhook_deliveries_per_hour":5000}'::jsonb),
  ('enterprise', '{"sso_saml":true,"sso_oidc":true,"mfa_required":true,"ip_allowlist":true,"session_management":true,"tool_versioning":true,"tool_marketplace":true,"custom_privacy_rules":true,"advanced_privacy":true,"webhooks":true,"custom_domains":true,"api_key_scoping":true,"data_export":true,"audit_log_extended":true,"data_retention_custom":true,"priority_support":true,"dedicated_support":true,"sla_guarantee":true}'::jsonb,
   '{"max_members":500,"max_tools":-1,"max_api_keys":-1,"max_backend_services":-1,"max_privacy_rules":-1,"max_tool_versions_per_tool":-1,"max_invitations_pending":-1,"max_storage_mb":-1}'::jsonb,
   '{"api_calls_per_minute":100000,"tool_executions_per_minute":10000,"webhook_deliveries_per_hour":50000}'::jsonb)
)
INSERT INTO "product_entitlements" ("id", "product_id", "entitlement_type", "entitlement_key", "value", "version", "effective_from")
SELECT gen_random_uuid(), p."id", e.kind, e.key, e.value, 1, CURRENT_TIMESTAMP
FROM matrix m
JOIN "billing_products" p ON p."slug" = m.slug
CROSS JOIN LATERAL (
  SELECT 'feature'::text AS kind, key, value FROM jsonb_each_text(m.features)
  UNION ALL SELECT 'quota', key, value FROM jsonb_each_text(m.quotas)
  UNION ALL SELECT 'rate_limit', key, value FROM jsonb_each_text(m.rates)
) e;
