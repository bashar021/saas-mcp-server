/**
 * Prisma models that carry the canonical Organization discriminator. Keep this
 * registry limited to models whose schema has an `organizationId` field; it is
 * used by TENANT's schema-contract test and by later, owning plans when they
 * add tenant row policies. The identity tables remain explicit transaction
 * callers because authentication and organization discovery include pre-tenant
 * flows; this registry does not silently apply RLS to them.
 * BillingCustomerIndex and BillingSubscriptionIndex are intentionally excluded:
 * they store only opaque Stripe IDs and tenant IDs so signed webhooks and the
 * reconciliation worker can resolve a tenant before opening its RLS transaction.
 * They are system lookup tables and are not exposed by API.
 */
export const TENANT_SCOPED_MODELS = [
  "Membership",
  "Invitation",
  "Session",
  "RefreshToken",
  "SsoConfiguration",
  "ApiKey",
  "MfaChallenge",
  "AuditEvent",
  "BackendService",
  "Tool",
  "ToolVersion",
  "ToolPublication",
  "ToolAccessPolicy",
  "PrivacyPolicy",
  "PrivacyRule",
  "PrivacyAllowedField",
  "TenantEntitlementOverride",
  "QuotaUsage",
  "QuotaReservation",
  "BillingCustomer",
  "Subscription",
  "Invoice",
  "PaymentMethod",
  "CheckoutSession",
] as const;

export type TenantScopedModel = (typeof TENANT_SCOPED_MODELS)[number];

/**
 * Models whose database policy and transaction-scoped query path are both
 * implemented. Keep narrower than TENANT_SCOPED_MODELS: organizationId alone
 * is not sufficient to make an authentication/bootstrap table RLS-safe.
 */
export const RLS_ENABLED_MODELS = [
  "SsoConfiguration",
  "AuditEvent",
  "BackendService",
  "Tool",
  "ToolVersion",
  "ToolPublication",
  "ToolAccessPolicy",
  "PrivacyPolicy",
  "PrivacyRule",
  "PrivacyAllowedField",
  "TenantEntitlementOverride",
  "QuotaUsage",
  "QuotaReservation",
  "BillingCustomer",
  "Subscription",
  "Invoice",
  "PaymentMethod",
  "CheckoutSession",
] as const;

export type RlsEnabledModel = (typeof RLS_ENABLED_MODELS)[number];
