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
  "DsarRequest",
  "FileMetadata",
  "IpAllowlistEntry",
  "IpBlocklistEntry",
  "OnboardingState",
  "OutboxEvent",
  "StripeEvent",
  "WebhookDelivery",
  "WebhookEndpoint",
] as const;

export type TenantScopedModel = (typeof TENANT_SCOPED_MODELS)[number];

/** Tenant-owned child rows whose scope is inherited through a composite-safe parent relation. */
export const TENANT_RELATION_SCOPED_MODELS = [
  "WebhookDeliveryAttempt",
] as const;

/** Platform audit uses its separate verified platform-admin context, not app.tenant_id. */
export const PLATFORM_RLS_MODELS = ["PlatformAdminAuditEvent"] as const;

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
  "DsarRequest",
  "FileMetadata",
  "IpAllowlistEntry",
  "IpBlocklistEntry",
  "OnboardingState",
  "WebhookDelivery",
  "WebhookEndpoint",
  "WebhookDeliveryAttempt",
] as const;

export type RlsEnabledModel = (typeof RLS_ENABLED_MODELS)[number];
