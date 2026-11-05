-- Remove obsolete product-account tables while retaining usage counters and
-- reservations that support internal operations and reliable delivery.
DROP TABLE IF EXISTS "billing_invoices";
DROP TABLE IF EXISTS "subscriptions";
DROP TABLE IF EXISTS "billing_payment_methods";
DROP TABLE IF EXISTS "checkout_sessions";
DROP TABLE IF EXISTS "billing_subscription_index";
DROP TABLE IF EXISTS "billing_customer_index";
DROP TABLE IF EXISTS "billing_customers";
DROP TABLE IF EXISTS "stripe_events";
DROP TABLE IF EXISTS "tenant_entitlement_overrides";
DROP TABLE IF EXISTS "product_entitlements";
DROP TABLE IF EXISTS "billing_prices";
DROP TABLE IF EXISTS "billing_products";

UPDATE "outbox_events"
SET "status" = 'DEAD', "last_error_code" = 'commercial_features_removed'
WHERE "event_type" LIKE 'billing.%';

UPDATE "webhook_endpoints"
SET "events" = array_remove(array_remove(array_remove("events",
  'billing.subscription.active'), 'billing.subscription.past_due'), 'billing.subscription.canceled')
WHERE "events" && ARRAY[
  'billing.subscription.active',
  'billing.subscription.past_due',
  'billing.subscription.canceled'
];

ALTER TABLE "organizations" DROP COLUMN IF EXISTS "plan";
ALTER TABLE "user_notification_preferences"
  DROP COLUMN IF EXISTS "email_on_invoice_paid",
  DROP COLUMN IF EXISTS "email_on_payment_failed",
  DROP COLUMN IF EXISTS "email_on_subscription_change",
  DROP COLUMN IF EXISTS "email_product_updates";

DROP TYPE IF EXISTS "BillingInterval";
DROP TYPE IF EXISTS "PriceType";
DROP TYPE IF EXISTS "PriceStatus";
DROP TYPE IF EXISTS "SubscriptionStatus";
DROP TYPE IF EXISTS "InvoiceStatus";
DROP TYPE IF EXISTS "CheckoutSessionStatus";
DROP TYPE IF EXISTS "CheckoutSessionType";
DROP TYPE IF EXISTS "StripeEventStatus";
DROP TYPE IF EXISTS "OrganizationPlan";

DROP FUNCTION IF EXISTS guard_billing_price_revision();
DROP FUNCTION IF EXISTS guard_product_entitlement_immutable();
