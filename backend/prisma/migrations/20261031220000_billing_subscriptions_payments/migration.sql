CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'CANCELED', 'PAUSED');
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'OPEN', 'PAID', 'VOID', 'UNCOLLECTIBLE');
CREATE TYPE "CheckoutSessionStatus" AS ENUM ('OPEN', 'COMPLETE', 'EXPIRED');
CREATE TYPE "CheckoutSessionType" AS ENUM ('NEW_SUBSCRIPTION', 'PLAN_CHANGE', 'ADD_PAYMENT_METHOD', 'BILLING_PORTAL');
CREATE TYPE "StripeEventStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'FAILED', 'DEAD', 'SKIPPED');

ALTER TABLE "billing_products" ADD COLUMN "provider_product_id" TEXT;
ALTER TABLE "billing_prices" ADD COLUMN "provider_price_id" TEXT;
CREATE UNIQUE INDEX "billing_products_provider_product_id_key" ON "billing_products"("provider_product_id");
CREATE UNIQUE INDEX "billing_prices_provider_price_id_key" ON "billing_prices"("provider_price_id");
GRANT UPDATE ("provider_product_id") ON "billing_products" TO "mcp_app";
GRANT UPDATE ("provider_price_id") ON "billing_prices" TO "mcp_app";

CREATE TABLE "billing_customers" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "provider_customer_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_customers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_customers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "billing_customers_org_key" UNIQUE ("organization_id"),
  CONSTRAINT "billing_customers_provider_id_key" UNIQUE ("provider_customer_id")
);
CREATE TABLE "subscriptions" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "provider_subscription_id" TEXT NOT NULL,
  "provider_customer_id" TEXT NOT NULL,
  "status" "SubscriptionStatus" NOT NULL,
  "price_id" UUID NOT NULL,
  "product_id" UUID NOT NULL,
  "current_period_start" TIMESTAMP(3) NOT NULL,
  "current_period_end" TIMESTAMP(3) NOT NULL,
  "trial_start" TIMESTAMP(3),
  "trial_end" TIMESTAMP(3),
  "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
  "canceled_at" TIMESTAMP(3),
  "ended_at" TIMESTAMP(3),
  "provider_event_created_at" TIMESTAMP(3),
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscriptions_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "subscriptions_price_fkey" FOREIGN KEY ("price_id") REFERENCES "billing_prices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "subscriptions_product_fkey" FOREIGN KEY ("product_id") REFERENCES "billing_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "subscriptions_provider_id_key" UNIQUE ("provider_subscription_id"),
  CONSTRAINT "subscriptions_period_check" CHECK ("current_period_end" >= "current_period_start")
);
CREATE INDEX "subscriptions_org_status_idx" ON "subscriptions"("organization_id", "status");
CREATE INDEX "subscriptions_status_period_idx" ON "subscriptions"("status", "current_period_end");
CREATE UNIQUE INDEX "subscriptions_one_current_per_org_idx" ON "subscriptions"("organization_id") WHERE "status" IN ('TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED');

CREATE TABLE "billing_invoices" (
  "id" UUID NOT NULL,
  "subscription_id" UUID,
  "organization_id" UUID NOT NULL,
  "provider_invoice_id" TEXT NOT NULL,
  "provider_subscription_id" TEXT,
  "number" TEXT,
  "status" "InvoiceStatus" NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'usd',
  "subtotal" INTEGER NOT NULL,
  "tax" INTEGER NOT NULL DEFAULT 0,
  "total" INTEGER NOT NULL,
  "amount_paid" INTEGER NOT NULL DEFAULT 0,
  "amount_due" INTEGER NOT NULL DEFAULT 0,
  "period_start" TIMESTAMP(3) NOT NULL,
  "period_end" TIMESTAMP(3) NOT NULL,
  "due_date" TIMESTAMP(3),
  "paid_at" TIMESTAMP(3),
  "hosted_invoice_url" TEXT,
  "invoice_pdf" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_invoices_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "billing_invoices_subscription_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "billing_invoices_provider_id_key" UNIQUE ("provider_invoice_id"),
  CONSTRAINT "billing_invoices_amount_check" CHECK ("subtotal" >= 0 AND "tax" >= 0 AND "total" >= 0 AND "amount_paid" >= 0 AND "amount_due" >= 0),
  CONSTRAINT "billing_invoices_currency_check" CHECK ("currency" = lower("currency"))
);
CREATE INDEX "billing_invoices_org_created_idx" ON "billing_invoices"("organization_id", "created_at" DESC);
CREATE INDEX "billing_invoices_org_status_idx" ON "billing_invoices"("organization_id", "status");

CREATE TABLE "billing_payment_methods" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "provider_payment_method_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  "card_brand" TEXT,
  "card_last4" TEXT,
  "card_exp_month" INTEGER,
  "card_exp_year" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_payment_methods_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_payment_methods_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "billing_payment_methods_provider_id_key" UNIQUE ("provider_payment_method_id"),
  CONSTRAINT "billing_payment_methods_exp_month_check" CHECK ("card_exp_month" IS NULL OR "card_exp_month" BETWEEN 1 AND 12),
  CONSTRAINT "billing_payment_methods_last4_check" CHECK ("card_last4" IS NULL OR "card_last4" ~ '^[0-9]{4}$')
);
CREATE INDEX "billing_payment_methods_org_default_idx" ON "billing_payment_methods"("organization_id", "is_default");
CREATE UNIQUE INDEX "billing_payment_methods_one_default_idx" ON "billing_payment_methods"("organization_id") WHERE "is_default";

CREATE TABLE "checkout_sessions" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "provider_checkout_session_id" TEXT,
  "idempotency_key" TEXT NOT NULL,
  "type" "CheckoutSessionType" NOT NULL,
  "status" "CheckoutSessionStatus" NOT NULL DEFAULT 'OPEN',
  "price_id" UUID,
  "success_url" TEXT NOT NULL,
  "cancel_url" TEXT NOT NULL,
  "provider_url" TEXT,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "checkout_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "checkout_sessions_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "checkout_sessions_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "checkout_sessions_price_fkey" FOREIGN KEY ("price_id") REFERENCES "billing_prices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "checkout_sessions_provider_id_key" UNIQUE ("provider_checkout_session_id"),
  CONSTRAINT "checkout_sessions_org_idempotency_key" UNIQUE ("organization_id", "idempotency_key")
);
CREATE INDEX "checkout_sessions_org_status_expiry_idx" ON "checkout_sessions"("organization_id", "status", "expires_at");
CREATE UNIQUE INDEX "checkout_sessions_one_open_per_org_idx" ON "checkout_sessions"("organization_id") WHERE "status" = 'OPEN';

CREATE TABLE "stripe_events" (
  "id" UUID NOT NULL,
  "provider_event_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "api_version" TEXT,
  "status" "StripeEventStatus" NOT NULL DEFAULT 'RECEIVED',
  "payload" JSONB NOT NULL,
  "organization_id" UUID,
  "last_error_code" TEXT,
  "retry_count" INTEGER NOT NULL DEFAULT 0,
  "provider_created_at" TIMESTAMP(3) NOT NULL,
  "processed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "stripe_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stripe_events_provider_id_key" UNIQUE ("provider_event_id"),
  CONSTRAINT "stripe_events_payload_size_check" CHECK (pg_column_size("payload") <= 1048576)
);
CREATE INDEX "stripe_events_type_status_idx" ON "stripe_events"("event_type", "status");
CREATE INDEX "stripe_events_org_created_idx" ON "stripe_events"("organization_id", "created_at");
CREATE INDEX "stripe_events_status_created_idx" ON "stripe_events"("status", "created_at");

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['billing_customers', 'subscriptions', 'billing_invoices', 'billing_payment_methods', 'checkout_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', table_name || '_tenant_isolation', table_name);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_app') THEN RAISE EXCEPTION 'required runtime role mcp_app is missing'; END IF;
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON "billing_customers", "subscriptions", "billing_invoices", "billing_payment_methods", "checkout_sessions" TO "mcp_app"';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE ON "stripe_events" TO "mcp_app"';
END $$;

-- A minimal provider-ID index resolves signed customer/payment-method events
-- before opening the tenant-scoped transaction; it contains no customer PII.
CREATE TABLE "billing_customer_index" (
  "provider_customer_id" TEXT NOT NULL,
  "organization_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "billing_customer_index_pkey" PRIMARY KEY ("provider_customer_id"),
  CONSTRAINT "billing_customer_index_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "billing_customer_index_org_idx" ON "billing_customer_index"("organization_id");
GRANT SELECT, INSERT, UPDATE, DELETE ON "billing_customer_index" TO "mcp_app";

CREATE TABLE "billing_subscription_index" (
  "provider_subscription_id" TEXT NOT NULL,
  "organization_id" UUID NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_subscription_index_pkey" PRIMARY KEY ("provider_subscription_id"),
  CONSTRAINT "billing_subscription_index_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "billing_subscription_index_active_updated_idx" ON "billing_subscription_index"("active", "updated_at");
CREATE INDEX "billing_subscription_index_org_idx" ON "billing_subscription_index"("organization_id");
GRANT SELECT, INSERT, UPDATE ON "billing_subscription_index" TO "mcp_app";
