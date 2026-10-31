# Billing Module 1 — Product & Price Catalog Management

## Execution amendment — 2026-10-26

- **Plan ID / stage:** CAT / E; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own versioned commercial catalogue and entitlement definitions.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Catalog can start before tenant quota enforcement; quota consumers read entitlement IDs. Keep OrganizationPlan from AUTH; PRO maps to PROFESSIONAL at legacy boundaries.
- **Acceptance gate:** Archived prices remain referenced by historical subscriptions; unauthorized price changes fail; free-tier behavior works without Stripe availability.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Product definitions, price tiers (monthly/annual), Stripe product/price sync, catalog versioning, pricing page API, entitlement mapping, and the bridge between our OrgPlan enum and Stripe's billing objects  
> **Depends on**: AUTH; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Stripe API (stripe@17.x) · Redis

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Decision: Stripe as Payment Processor, Our DB as Source of Truth](#2-architecture-decision-stripe-as-payment-processor-our-db-as-source-of-truth)
3. [Product & Price Domain Model](#3-product--price-domain-model)
4. [Pricing Strategy — Flat-Rate Per-Plan, Not Per-Seat](#4-pricing-strategy--flat-rate-per-plan-not-per-seat)
5. [Stripe Object Mapping](#5-stripe-object-mapping)
6. [Prisma Schema — Complete Billing Models](#6-prisma-schema--complete-billing-models)
7. [Organization Model Updates — Stripe Fields](#7-organization-model-updates--stripe-fields)
8. [Catalog Seed — Initial Product & Price Data](#8-catalog-seed--initial-product--price-data)
9. [Stripe Sync Service — Pushing Catalog to Stripe](#9-stripe-sync-service--pushing-catalog-to-stripe)
10. [Entitlement Mapping — Price → Features + Quotas](#10-entitlement-mapping--price--features--quotas)
11. [Catalog Service — CRUD Operations](#11-catalog-service--crud-operations)
12. [Price Change Strategy — Versioning & Grandfathering](#12-price-change-strategy--versioning--grandfathering)
13. [Pricing Page API — Public Endpoint](#13-pricing-page-api--public-endpoint)
14. [Coupon & Promotion Code Support](#14-coupon--promotion-code-support)
15. [Free Tier — No Stripe Subscription Required](#15-free-tier--no-stripe-subscription-required)
16. [Enterprise Tier — Custom Pricing Flow](#16-enterprise-tier--custom-pricing-flow)
17. [Trial Period Design](#17-trial-period-design)
18. [Currency & Localization](#18-currency--localization)
19. [Tax Configuration](#19-tax-configuration)
20. [Catalog Admin API — Internal Management](#20-catalog-admin-api--internal-management)
21. [Catalog Change Audit Trail](#21-catalog-change-audit-trail)
22. [API Endpoints — Complete Route Map](#22-api-endpoints--complete-route-map)
23. [NestJS Module Architecture](#23-nestjs-module-architecture)
24. [Frontend — Pricing Page & Plan Selector](#24-frontend--pricing-page--plan-selector)
25. [Testing Strategy](#25-testing-strategy)
26. [Security Considerations](#26-security-considerations)
27. [Observability & Metrics](#27-observability--metrics)
28. [Migration Path — From Enum-Only to Stripe-Backed](#28-migration-path--from-enum-only-to-stripe-backed)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW:
├─ OrgPlan is an enum: FREE | STARTER | PRO | ENTERPRISE
├─ Prices live in a Markdown table: $0 / $29 / $99 / Custom
├─ Plan changes update the enum directly (PlanService.changePlan())
├─ No connection to Stripe or any payment processor
├─ No way to actually CHARGE a customer
├─ No concept of monthly vs annual billing
├─ No trial periods
├─ No coupon/promo codes
├─ No way to change prices without a code deploy
├─ No historical record of what price a customer signed up at
└─ No way to grandfather existing customers when prices change

WITHOUT THIS MODULE:
├─ Revenue = $0 (can't charge anyone)
├─ Plan upgrades are free (just an enum change)
├─ No price experimentation (A/B pricing, regional pricing)
├─ No billing foundation for Module 2 (subscriptions) or 3 (checkout)
└─ The product has no business model

THIS MODULE PROVIDES:
├─ Product model: what we sell (Starter Plan, Pro Plan, Enterprise Plan)
├─ Price model: how much it costs (monthly, annual, with currency)
├─ Stripe sync: products and prices mirrored to Stripe's catalog
├─ Entitlement mapping: Price → features + quotas (the bridge)
├─ Catalog API: public pricing page + internal admin management
├─ Price versioning: change prices without breaking existing customers
└─ Foundation for Modules 2 (subscriptions), 3 (checkout), 4 (webhooks)
```

### How Industry Leaders Structure Their Catalog

| Company | Products | Pricing Model | Billing Intervals | Source of Truth |
|---------|----------|--------------|-------------------|-----------------|
| **Stripe** | API, Connect, Billing, etc. | Usage-based + flat tiers | Monthly | Stripe itself |
| **GitHub** | Free, Team, Enterprise | Per-seat (Team), custom (Enterprise) | Monthly, Annual | Internal DB → Zuora |
| **Slack** | Free, Pro, Business+, Enterprise Grid | Per-active-user | Monthly, Annual | Internal DB → Stripe |
| **Linear** | Free, Standard, Plus, Enterprise | Per-seat | Monthly, Annual | Internal DB → Stripe |
| **Vercel** | Hobby, Pro, Enterprise | Flat + usage overages | Monthly | Internal DB → Stripe |
| **Us** | Free, Starter, Pro, Enterprise | **Flat-rate per plan** (not per-seat) | Monthly, Annual (20% discount) | **Our DB → Stripe** |

---

## 2. Architecture Decision: Stripe as Payment Processor, Our DB as Source of Truth

### The Two Approaches

```
APPROACH A: Stripe as Source of Truth
├─ Products and prices defined IN Stripe Dashboard
├─ Our app reads them from Stripe API
├─ Problem: tight coupling, can't query catalog without Stripe
├─ Problem: Stripe rate limits on every pricing page load
├─ Problem: can't add custom metadata (entitlements) easily
├─ Used by: small startups with simple pricing
└─ REJECTED

APPROACH B: Our DB as Source of Truth ← SELECTED
├─ Products and prices defined in OUR database
├─ Synced TO Stripe (one-way push) with stripe_product_id / stripe_price_id
├─ Our app reads from local DB (fast, no Stripe dependency)
├─ Stripe is used ONLY for payment processing (checkout, subscriptions, invoices)
├─ We can add rich metadata (entitlements, feature flags, quotas)
├─ Catalog queries never hit Stripe API
├─ Stripe Dashboard shows the same catalog (synced)
└─ SELECTED: best for SaaS with complex entitlement logic

SYNC DIRECTION:
  Our DB → Stripe (push)
  ├─ Create/update Product in DB → sync to Stripe → store stripe_product_id
  ├─ Create/update Price in DB → sync to Stripe → store stripe_price_id
  ├─ Stripe is a MIRROR of our catalog, not the other way around
  └─ If Stripe is down: catalog reads still work (from DB), creates queue for later

STRIPE IS USED FOR:
  ├─ Payment method collection (Stripe Elements / Checkout)
  ├─ Subscription management (create, update, cancel)
  ├─ Invoice generation and payment
  ├─ Webhook delivery (payment events)
  ├─ Tax calculation (Stripe Tax)
  ├─ PCI compliance (we never touch card numbers)
  └─ Fraud detection (Stripe Radar)

WE HANDLE:
  ├─ Catalog management (products, prices, entitlements)
  ├─ Plan assignment (which org is on which plan)
  ├─ Feature gating (MT Module 5)
  ├─ Quota enforcement (MT Module 5)
  ├─ Usage metering (MT Module 5)
  └─ Business logic (trials, grandfathering, enterprise custom pricing)
```

---

## 3. Product & Price Domain Model

### Conceptual Model

```
┌──────────────────────────────────────────────────────────────────────┐
│  DOMAIN MODEL                                                        │
│                                                                      │
│  PRODUCT (what we sell)                                              │
│  ├─ "Starter Plan" — for small teams getting started                │
│  ├─ "Pro Plan" — for growing businesses                             │
│  └─ "Enterprise Plan" — for large organizations                     │
│                                                                      │
│  Each Product has 1+ PRICES (how much it costs):                    │
│                                                                      │
│  PRICE                                                               │
│  ├─ Starter Monthly:   $29/month                                    │
│  ├─ Starter Annual:    $278/year ($23.17/mo — 20% off)             │
│  ├─ Pro Monthly:       $99/month                                    │
│  ├─ Pro Annual:        $950/year ($79.17/mo — 20% off)             │
│  ├─ Enterprise:        Custom (contact sales)                       │
│  └─ Each price links to a Stripe Price object                       │
│                                                                      │
│  Each Product maps to ENTITLEMENTS:                                  │
│  ├─ Features: { sso_saml: true, webhooks: true, ... }              │
│  ├─ Quotas: { max_tools: 25, max_members: 10, ... }                │
│  ├─ Rate limits: { api_calls_per_minute: 1000, ... }               │
│  └─ These are the SAME values from MT Module 5's matrices           │
│                                                                      │
│  RELATIONSHIPS:                                                      │
│                                                                      │
│  Product ──1:N──▸ Price                                              │
│  Product ──1:1──▸ OrgPlan enum (Starter→STARTER, Pro→PRO)           │
│  Price ──1:1──▸ Stripe Price (stripe_price_id)                      │
│  Product ──1:1──▸ Stripe Product (stripe_product_id)                │
│  Organization ──N:1──▸ Product (via OrgPlan enum)                   │
│  Organization ──1:1──▸ Stripe Customer (stripe_customer_id)         │
│                                                                      │
│  NOTE: FREE has a Product but NO Price (no payment required).       │
│  NOTE: ENTERPRISE has a Product but prices are custom per-org.      │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 4. Pricing Strategy — Flat-Rate Per-Plan, Not Per-Seat

### Why Flat-Rate

```
PER-SEAT PRICING:
├─ Price scales with member count (e.g., $10/user/month)
├─ Pros: predictable revenue per user, natural growth
├─ Cons: customers hesitate to add members, complex billing logic
├─ Cons: need to track seat count changes mid-cycle (prorations)
├─ Used by: Slack, GitHub, Linear, Jira

FLAT-RATE PRICING (OUR CHOICE):
├─ Fixed price per plan regardless of member count
├─ Member count is LIMITED by plan tier (3/10/50/500)
├─ Pros: simple mental model ("$29/month, up to 10 members")
├─ Pros: no proration complexity on member add/remove
├─ Pros: encourages teams to add members (no marginal cost)
├─ Cons: less revenue per member on large teams
├─ Used by: Basecamp, Vercel (flat tiers), Notion (team plan)

WHY THIS IS RIGHT FOR AN MCP PLATFORM:
├─ Our primary value is TOOL MANAGEMENT, not user count
├─ Customers choose plans based on tool limits + features
├─ Member count is a soft secondary limit
├─ Simpler billing = faster time to revenue
├─ Can always add per-seat tiers later if needed
└─ Enterprise is custom anyway (handles the large-team case)

PRICING TABLE:
┌──────────────┬─────────┬──────────┬──────────┬──────────────┐
│              │ FREE    │ STARTER  │ PRO      │ ENTERPRISE   │
├──────────────┼─────────┼──────────┼──────────┼──────────────┤
│ Monthly      │ $0      │ $29      │ $99      │ Custom       │
│ Annual       │ $0      │ $278/yr  │ $950/yr  │ Custom       │
│              │         │ ($23/mo) │ ($79/mo) │              │
│ Annual save  │ —       │ 20%      │ 20%      │ —            │
│ Trial        │ —       │ 14 days  │ 14 days  │ 30 days      │
└──────────────┴─────────┴──────────┴──────────┴──────────────┘
```

---

## 5. Stripe Object Mapping

### How Our Models Map to Stripe

```
┌──────────────────────────────────────────────────────────────────────┐
│  OUR DB                          STRIPE                              │
│                                                                      │
│  BillingProduct                  stripe.Product                      │
│  ├─ id (UUID)                    ├─ id (prod_xxx)                   │
│  ├─ name: "Starter Plan"        ├─ name: "Starter Plan"            │
│  ├─ slug: "starter"             ├─ metadata.slug: "starter"        │
│  ├─ orgPlan: STARTER             ├─ metadata.org_plan: "STARTER"   │
│  ├─ stripeProductId: "prod_xxx" ├─ (this is the link)              │
│  └─ active: true                └─ active: true                    │
│                                                                      │
│  BillingPrice                    stripe.Price                        │
│  ├─ id (UUID)                    ├─ id (price_xxx)                  │
│  ├─ productId → BillingProduct   ├─ product: "prod_xxx"            │
│  ├─ unitAmount: 2900             ├─ unit_amount: 2900              │
│  ├─ currency: "usd"             ├─ currency: "usd"                │
│  ├─ interval: "month"           ├─ recurring.interval: "month"    │
│  ├─ stripePriceId: "price_xxx"  ├─ (this is the link)             │
│  └─ active: true                └─ active: true                    │
│                                                                      │
│  Organization                    stripe.Customer                     │
│  ├─ id (UUID)                    ├─ id (cus_xxx)                   │
│  ├─ stripeCustomerId: "cus_xxx" ├─ (this is the link)             │
│  ├─ name: "Acme Corp"           ├─ name: "Acme Corp"              │
│  └─ plan: STARTER               ├─ metadata.org_id: "uuid"        │
│                                  └─ metadata.org_plan: "STARTER"   │
│                                                                      │
│  (Module 2)                      stripe.Subscription                 │
│  Subscription                    ├─ id (sub_xxx)                   │
│  ├─ stripeSubscriptionId        ├─ items[0].price: "price_xxx"    │
│  └─ (defined in Module 2)       └─ status: "active"               │
└──────────────────────────────────────────────────────────────────────┘
```

### Stripe API Version

```
STRIPE API VERSION: 2025-04-30.basil (or latest stable at implementation time)

WHY PIN THE VERSION:
├─ Stripe introduces breaking changes between API versions
├─ Pinning prevents unexpected behavior after Stripe updates
├─ Upgrade deliberately by testing against changelog
└─ Set via: stripe = new Stripe(key, { apiVersion: '2025-04-30.basil' })

SDK: stripe@17.x (latest major at time of implementation)
├─ TypeScript-native (full type safety)
├─ Auto-pagination for list endpoints
├─ Built-in retry with exponential backoff
├─ Webhook signature verification
└─ npm install stripe@17
```

---

## 6. Prisma Schema — Complete Billing Models

```prisma
// ─── Billing Enums ───

enum BillingInterval {
  MONTH
  YEAR
}

enum PriceType {
  RECURRING   // Standard subscription price
  ONE_TIME    // Setup fee, add-on purchase
}

enum PriceStatus {
  ACTIVE      // Available for new subscriptions
  ARCHIVED    // Not for new subs, existing subs keep it
  DRAFT       // Not yet published
}

// ─── Billing Models ───

model BillingProduct {
  id               String      @id @default(uuid()) @db.Uuid
  name             String      // "Starter Plan"
  slug             String      @unique // "starter"
  description      String?     // "For small teams getting started"
  orgPlan          OrgPlan     @unique @map("org_plan") // maps to enum
  stripeProductId  String?     @unique @map("stripe_product_id")
  active           Boolean     @default(true)
  displayOrder     Int         @default(0) @map("display_order")
  metadata         Json        @default("{}") // arbitrary key-value
  trialDays        Int         @default(0) @map("trial_days") // 0 = no trial
  highlighted      Boolean     @default(false) // "Most Popular" badge
  createdAt        DateTime    @default(now()) @map("created_at")
  updatedAt        DateTime    @updatedAt @map("updated_at")

  prices           BillingPrice[]
  entitlements     ProductEntitlement[]
  coupons          CouponProduct[]

  @@index([active])
  @@index([displayOrder])
  @@map("billing_products")
}

model BillingPrice {
  id              String          @id @default(uuid()) @db.Uuid
  productId       String          @map("product_id") @db.Uuid
  nickname        String?         // "Starter Monthly", "Pro Annual"
  unitAmount      Int             @map("unit_amount") // in cents: 2900 = $29.00
  currency        String          @default("usd") @db.VarChar(3) // ISO 4217
  interval        BillingInterval? // null for ONE_TIME
  intervalCount   Int             @default(1) @map("interval_count") // 1 = every month/year
  type            PriceType       @default(RECURRING)
  status          PriceStatus     @default(ACTIVE)
  stripePriceId   String?         @unique @map("stripe_price_id")
  lookupKey       String?         @unique @map("lookup_key") // "starter_monthly_v1"
  version         Int             @default(1) // for price versioning
  metadata        Json            @default("{}")
  createdAt       DateTime        @default(now()) @map("created_at")
  updatedAt       DateTime        @updatedAt @map("updated_at")

  product         BillingProduct  @relation(fields: [productId], references: [id])

  @@index([productId, status])
  @@index([lookupKey])
  @@map("billing_prices")
}

model ProductEntitlement {
  id              String   @id @default(uuid()) @db.Uuid
  productId       String   @map("product_id") @db.Uuid
  entitlementType String   @map("entitlement_type") // "feature", "quota", "rate_limit"
  entitlementKey  String   @map("entitlement_key")  // "sso_saml", "max_tools", "api_calls_per_minute"
  value           String   // "true", "25", "1000" — stringified for uniformity

  product         BillingProduct @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@unique([productId, entitlementType, entitlementKey])
  @@map("product_entitlements")
}

model BillingCoupon {
  id               String    @id @default(uuid()) @db.Uuid
  name             String    // "Launch Discount"
  code             String    @unique // "LAUNCH20"
  discountType     String    @map("discount_type") // "percent" or "amount"
  discountValue    Int       @map("discount_value") // 20 (percent) or 500 (cents)
  currency         String?   @db.VarChar(3) // required if type = "amount"
  maxRedemptions   Int?      @map("max_redemptions")
  redemptionCount  Int       @default(0) @map("redemption_count")
  validFrom        DateTime  @default(now()) @map("valid_from")
  validUntil       DateTime? @map("valid_until")
  durationMonths   Int?      @map("duration_months") // null = forever, 3 = first 3 months
  stripeCouponId   String?   @unique @map("stripe_coupon_id")
  active           Boolean   @default(true)
  createdAt        DateTime  @default(now()) @map("created_at")
  updatedAt        DateTime  @updatedAt @map("updated_at")

  products         CouponProduct[]

  @@index([code])
  @@index([active])
  @@map("billing_coupons")
}

model CouponProduct {
  id        String   @id @default(uuid()) @db.Uuid
  couponId  String   @map("coupon_id") @db.Uuid
  productId String   @map("product_id") @db.Uuid

  coupon    BillingCoupon  @relation(fields: [couponId], references: [id], onDelete: Cascade)
  product   BillingProduct @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@unique([couponId, productId])
  @@map("coupon_products")
}
```

---

## 7. Organization Model Updates — Stripe Fields

### Add Stripe Customer ID

```prisma
// ─── Add to existing Organization model ───

model Organization {
  // ... existing fields ...
  stripeCustomerId String?  @unique @map("stripe_customer_id")
  // ... existing relations ...
}
```

### Why Only stripeCustomerId on Organization

```
WE STORE:
├─ stripeCustomerId: maps org to Stripe customer
└─ That's it. One field.

WE DO NOT STORE on Organization:
├─ stripeSubscriptionId → lives in Subscription model (Module 2)
├─ stripePriceId → derived from subscription
├─ paymentMethodId → Stripe manages this on the Customer object
└─ billingEmail → uses org owner's email by default

WHY:
├─ Organization is an auth/tenancy model, not a billing model
├─ Billing data lives in billing-specific models
├─ Only the Customer link belongs on Organization (1:1 mapping)
└─ Keeps the Organization model clean and focused
```

---

## 8. Catalog Seed — Initial Product & Price Data

### Seed Script

```typescript
// prisma/seeds/billing-catalog.seed.ts

export async function seedBillingCatalog(prisma: PrismaClient) {
  const products = [
    {
      name: 'Free Plan',
      slug: 'free',
      description: 'For individuals exploring the platform',
      orgPlan: 'FREE' as const,
      active: true,
      displayOrder: 0,
      trialDays: 0,
      highlighted: false,
    },
    {
      name: 'Starter Plan',
      slug: 'starter',
      description: 'For small teams getting started with MCP tools',
      orgPlan: 'STARTER' as const,
      active: true,
      displayOrder: 1,
      trialDays: 14,
      highlighted: false,
    },
    {
      name: 'Pro Plan',
      slug: 'pro',
      description: 'For growing businesses that need advanced features',
      orgPlan: 'PRO' as const,
      active: true,
      displayOrder: 2,
      trialDays: 14,
      highlighted: true, // "Most Popular"
    },
    {
      name: 'Enterprise Plan',
      slug: 'enterprise',
      description: 'For large organizations with custom requirements',
      orgPlan: 'ENTERPRISE' as const,
      active: true,
      displayOrder: 3,
      trialDays: 30,
      highlighted: false,
    },
  ];

  for (const product of products) {
    await prisma.billingProduct.upsert({
      where: { slug: product.slug },
      update: product,
      create: product,
    });
  }

  // Prices (Free has no prices)
  const starterProduct = await prisma.billingProduct.findUnique({ where: { slug: 'starter' } });
  const proProduct = await prisma.billingProduct.findUnique({ where: { slug: 'pro' } });

  const prices = [
    // Starter
    {
      productId: starterProduct!.id,
      nickname: 'Starter Monthly',
      unitAmount: 2900,        // $29.00
      currency: 'usd',
      interval: 'MONTH' as const,
      type: 'RECURRING' as const,
      status: 'ACTIVE' as const,
      lookupKey: 'starter_monthly_v1',
      version: 1,
    },
    {
      productId: starterProduct!.id,
      nickname: 'Starter Annual',
      unitAmount: 27800,       // $278.00/year ($23.17/mo — 20% off)
      currency: 'usd',
      interval: 'YEAR' as const,
      type: 'RECURRING' as const,
      status: 'ACTIVE' as const,
      lookupKey: 'starter_annual_v1',
      version: 1,
    },
    // Pro
    {
      productId: proProduct!.id,
      nickname: 'Pro Monthly',
      unitAmount: 9900,        // $99.00
      currency: 'usd',
      interval: 'MONTH' as const,
      type: 'RECURRING' as const,
      status: 'ACTIVE' as const,
      lookupKey: 'pro_monthly_v1',
      version: 1,
    },
    {
      productId: proProduct!.id,
      nickname: 'Pro Annual',
      unitAmount: 95000,       // $950.00/year ($79.17/mo — 20% off)
      currency: 'usd',
      interval: 'YEAR' as const,
      type: 'RECURRING' as const,
      status: 'ACTIVE' as const,
      lookupKey: 'pro_annual_v1',
      version: 1,
    },
  ];

  for (const price of prices) {
    await prisma.billingPrice.upsert({
      where: { lookupKey: price.lookupKey },
      update: price,
      create: price,
    });
  }

  // Seed entitlements (from MT Module 5 matrices)
  await seedEntitlements(prisma);
}

async function seedEntitlements(prisma: PrismaClient) {
  const products = await prisma.billingProduct.findMany();

  for (const product of products) {
    const plan = product.orgPlan;

    // Feature entitlements
    const features = PLAN_FEATURE_MATRIX[plan];
    for (const [key, value] of Object.entries(features)) {
      await prisma.productEntitlement.upsert({
        where: {
          productId_entitlementType_entitlementKey: {
            productId: product.id,
            entitlementType: 'feature',
            entitlementKey: key,
          },
        },
        update: { value: String(value) },
        create: {
          productId: product.id,
          entitlementType: 'feature',
          entitlementKey: key,
          value: String(value),
        },
      });
    }

    // Quota entitlements
    const quotas = PLAN_QUOTA_MATRIX[plan];
    for (const [key, value] of Object.entries(quotas)) {
      await prisma.productEntitlement.upsert({
        where: {
          productId_entitlementType_entitlementKey: {
            productId: product.id,
            entitlementType: 'quota',
            entitlementKey: key,
          },
        },
        update: { value: String(value) },
        create: {
          productId: product.id,
          entitlementType: 'quota',
          entitlementKey: key,
          value: String(value),
        },
      });
    }

    // Rate limit entitlements
    const rateLimits = PLAN_RATE_LIMITS[plan];
    for (const [key, value] of Object.entries(rateLimits)) {
      await prisma.productEntitlement.upsert({
        where: {
          productId_entitlementType_entitlementKey: {
            productId: product.id,
            entitlementType: 'rate_limit',
            entitlementKey: key,
          },
        },
        update: { value: String(value) },
        create: {
          productId: product.id,
          entitlementType: 'rate_limit',
          entitlementKey: key,
          value: String(value),
        },
      });
    }
  }
}
```

---

## 9. Stripe Sync Service — Pushing Catalog to Stripe

### Sync Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  STRIPE SYNC — ONE-WAY PUSH                                         │
│                                                                      │
│  Our DB ───────────────▸ Stripe                                     │
│                                                                      │
│  WHEN:                                                               │
│  ├─ BillingProduct created → stripe.products.create()               │
│  ├─ BillingProduct updated → stripe.products.update()               │
│  ├─ BillingPrice created → stripe.prices.create()                   │
│  ├─ BillingPrice archived → stripe.prices.update({ active: false }) │
│  ├─ BillingCoupon created → stripe.coupons.create() +               │
│  │                          stripe.promotionCodes.create()          │
│  └─ Seed script runs → sync all products + prices                   │
│                                                                      │
│  SYNC RULES:                                                        │
│  ├─ Stripe Product/Price IDs are stored on our records              │
│  ├─ If stripe_product_id is null → CREATE in Stripe                │
│  ├─ If stripe_product_id exists → UPDATE in Stripe                 │
│  ├─ Stripe Prices are IMMUTABLE (Stripe rule)                      │
│  │  To "change" a price: archive old + create new                   │
│  ├─ Sync is IDEMPOTENT (safe to re-run)                            │
│  └─ Sync failures are logged and retried (BullMQ queue)            │
│                                                                      │
│  IMPORTANT: We NEVER create products/prices in Stripe Dashboard     │
│  directly. All catalog changes go through our API/seed script.      │
│  Stripe Dashboard is read-only for our catalog.                     │
└──────────────────────────────────────────────────────────────────────┘
```

### Implementation

```typescript
// src/billing/services/stripe-catalog-sync.service.ts

import Stripe from 'stripe';

@Injectable()
export class StripeCatalogSyncService {
  private readonly stripe: Stripe;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('stripe-sync') private readonly syncQueue: Queue,
  ) {
    this.stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
      apiVersion: '2025-04-30.basil',
      typescript: true,
    });
  }

  // ─── Product Sync ───

  async syncProduct(productId: string): Promise<void> {
    const product = await this.prisma.db.billingProduct.findUnique({
      where: { id: productId },
    });
    if (!product) throw new NotFoundException('Product not found');

    if (product.stripeProductId) {
      // Update existing Stripe product
      await this.stripe.products.update(product.stripeProductId, {
        name: product.name,
        description: product.description ?? undefined,
        active: product.active,
        metadata: {
          slug: product.slug,
          org_plan: product.orgPlan,
          internal_id: product.id,
        },
      });
    } else {
      // Create new Stripe product
      const stripeProduct = await this.stripe.products.create({
        name: product.name,
        description: product.description ?? undefined,
        active: product.active,
        metadata: {
          slug: product.slug,
          org_plan: product.orgPlan,
          internal_id: product.id,
        },
      });

      // Store the Stripe ID back
      await this.prisma.db.billingProduct.update({
        where: { id: productId },
        data: { stripeProductId: stripeProduct.id },
      });
    }
  }

  // ─── Price Sync ───

  async syncPrice(priceId: string): Promise<void> {
    const price = await this.prisma.db.billingPrice.findUnique({
      where: { id: priceId },
      include: { product: true },
    });
    if (!price) throw new NotFoundException('Price not found');

    // Ensure product is synced first
    if (!price.product.stripeProductId) {
      await this.syncProduct(price.productId);
      // Re-read to get the stripe ID
      const updatedProduct = await this.prisma.db.billingProduct.findUnique({
        where: { id: price.productId },
      });
      if (!updatedProduct?.stripeProductId) {
        throw new Error('Failed to sync product to Stripe');
      }
    }

    const product = await this.prisma.db.billingProduct.findUnique({
      where: { id: price.productId },
    });

    if (price.stripePriceId) {
      // Stripe Prices are IMMUTABLE — can only update metadata and active
      await this.stripe.prices.update(price.stripePriceId, {
        active: price.status === 'ACTIVE',
        metadata: {
          internal_id: price.id,
          lookup_key: price.lookupKey ?? undefined,
          version: String(price.version),
        },
      });
    } else {
      // Create new Stripe price
      const stripePriceParams: Stripe.PriceCreateParams = {
        product: product!.stripeProductId!,
        unit_amount: price.unitAmount,
        currency: price.currency,
        metadata: {
          internal_id: price.id,
          lookup_key: price.lookupKey ?? '',
          version: String(price.version),
        },
      };

      if (price.type === 'RECURRING' && price.interval) {
        stripePriceParams.recurring = {
          interval: price.interval === 'MONTH' ? 'month' : 'year',
          interval_count: price.intervalCount,
        };
      }

      if (price.lookupKey) {
        stripePriceParams.lookup_key = price.lookupKey;
        stripePriceParams.transfer_lookup_key = true;
      }

      const stripePrice = await this.stripe.prices.create(stripePriceParams);

      await this.prisma.db.billingPrice.update({
        where: { id: priceId },
        data: { stripePriceId: stripePrice.id },
      });
    }
  }

  // ─── Full Catalog Sync ───

  async syncAllCatalog(): Promise<SyncReport> {
    const report: SyncReport = { products: 0, prices: 0, errors: [] };

    const products = await this.prisma.db.billingProduct.findMany({
      where: { orgPlan: { not: 'FREE' } }, // FREE has no Stripe product
      include: { prices: true },
    });

    for (const product of products) {
      try {
        await this.syncProduct(product.id);
        report.products++;

        for (const price of product.prices) {
          try {
            await this.syncPrice(price.id);
            report.prices++;
          } catch (err) {
            report.errors.push(`Price ${price.lookupKey}: ${err.message}`);
          }
        }
      } catch (err) {
        report.errors.push(`Product ${product.slug}: ${err.message}`);
      }
    }

    return report;
  }

  // ─── Customer Sync ───

  async ensureCustomer(organizationId: string): Promise<string> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      include: {
        memberships: {
          where: { role: 'OWNER' },
          include: { user: { select: { email: true, name: true } } },
          take: 1,
        },
      },
    });

    if (!org) throw new NotFoundException('Organization not found');

    // Already has a Stripe customer
    if (org.stripeCustomerId) {
      return org.stripeCustomerId;
    }

    const owner = org.memberships[0]?.user;

    const customer = await this.stripe.customers.create({
      name: org.name,
      email: owner?.email,
      metadata: {
        org_id: org.id,
        org_slug: org.slug,
        org_plan: org.plan,
      },
    });

    await this.prisma.db.organization.update({
      where: { id: organizationId },
      data: { stripeCustomerId: customer.id },
    });

    return customer.id;
  }
}

interface SyncReport {
  products: number;
  prices: number;
  errors: string[];
}
```

---

## 10. Entitlement Mapping — Price → Features + Quotas

### The Bridge Between Billing and Features

```
┌──────────────────────────────────────────────────────────────────────┐
│  ENTITLEMENT RESOLUTION                                              │
│                                                                      │
│  CURRENT (MT Module 5):                                             │
│  ├─ Feature flags resolved via: PLAN_FEATURE_MATRIX[orgPlan]        │
│  ├─ Quotas resolved via: PLAN_QUOTA_MATRIX[orgPlan]                 │
│  └─ These are TypeScript constants — changed via code deploy        │
│                                                                      │
│  WITH THIS MODULE:                                                   │
│  ├─ ProductEntitlement table stores the SAME data in the DB         │
│  ├─ Seeded from the TypeScript constants (source of truth)          │
│  ├─ Can be overridden per-product by platform admin (without deploy)│
│  └─ But the runtime STILL reads from the TypeScript constants       │
│                                                                      │
│  WHY BOTH:                                                           │
│  ├─ TypeScript constants = fast, type-safe, used at runtime         │
│  ├─ DB entitlements = displayable on pricing page, queryable,       │
│  │  auditable, and can be changed without deploy (future capability)│
│  ├─ Seed script keeps them in sync                                   │
│  └─ If they diverge: runtime wins (TypeScript), pricing page shows DB│
│                                                                      │
│  FUTURE EVOLUTION:                                                   │
│  When we need dynamic entitlements (change limits without deploy):  │
│  1. Module 5 FeatureFlagService already checks DB overrides          │
│  2. We extend it to also check ProductEntitlement table             │
│  3. TypeScript constants become the FALLBACK, not the primary       │
│  4. This is a simple change when needed — no architecture redesign  │
└──────────────────────────────────────────────────────────────────────┘
```

### Entitlement Query Service

```typescript
// src/billing/services/entitlement.service.ts

@Injectable()
export class EntitlementService {
  constructor(private readonly prisma: PrismaService) {}

  async getEntitlementsForProduct(productId: string): Promise<EntitlementSet> {
    const entitlements = await this.prisma.db.productEntitlement.findMany({
      where: { productId },
    });

    const features: Record<string, boolean> = {};
    const quotas: Record<string, number> = {};
    const rateLimits: Record<string, number> = {};

    for (const e of entitlements) {
      switch (e.entitlementType) {
        case 'feature':
          features[e.entitlementKey] = e.value === 'true';
          break;
        case 'quota':
          quotas[e.entitlementKey] = parseInt(e.value, 10);
          break;
        case 'rate_limit':
          rateLimits[e.entitlementKey] = parseInt(e.value, 10);
          break;
      }
    }

    return { features, quotas, rateLimits };
  }

  async getEntitlementsForPlan(orgPlan: OrgPlan): Promise<EntitlementSet> {
    const product = await this.prisma.db.billingProduct.findUnique({
      where: { orgPlan },
    });
    if (!product) throw new NotFoundException(`No product for plan ${orgPlan}`);
    return this.getEntitlementsForProduct(product.id);
  }

  async compareEntitlements(
    currentPlan: OrgPlan,
    targetPlan: OrgPlan,
  ): Promise<EntitlementComparison[]> {
    const [current, target] = await Promise.all([
      this.getEntitlementsForPlan(currentPlan),
      this.getEntitlementsForPlan(targetPlan),
    ]);

    const comparisons: EntitlementComparison[] = [];

    // Compare features
    const allFeatureKeys = new Set([
      ...Object.keys(current.features),
      ...Object.keys(target.features),
    ]);

    for (const key of allFeatureKeys) {
      const currentValue = current.features[key] ?? false;
      const targetValue = target.features[key] ?? false;
      if (currentValue !== targetValue) {
        comparisons.push({
          type: 'feature',
          key,
          currentValue: String(currentValue),
          targetValue: String(targetValue),
          change: targetValue ? 'gained' : 'lost',
        });
      }
    }

    // Compare quotas
    const allQuotaKeys = new Set([
      ...Object.keys(current.quotas),
      ...Object.keys(target.quotas),
    ]);

    for (const key of allQuotaKeys) {
      const currentValue = current.quotas[key] ?? 0;
      const targetValue = target.quotas[key] ?? 0;
      if (currentValue !== targetValue) {
        comparisons.push({
          type: 'quota',
          key,
          currentValue: String(currentValue),
          targetValue: String(targetValue),
          change: targetValue > currentValue ? 'increased' : 'decreased',
        });
      }
    }

    return comparisons;
  }
}

interface EntitlementSet {
  features: Record<string, boolean>;
  quotas: Record<string, number>;
  rateLimits: Record<string, number>;
}

interface EntitlementComparison {
  type: 'feature' | 'quota' | 'rate_limit';
  key: string;
  currentValue: string;
  targetValue: string;
  change: 'gained' | 'lost' | 'increased' | 'decreased';
}
```

---

## 11. Catalog Service — CRUD Operations

```typescript
// src/billing/services/catalog.service.ts

@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripeSync: StripeCatalogSyncService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Products ───

  async listProducts(includeInactive: boolean = false): Promise<BillingProduct[]> {
    return this.prisma.db.billingProduct.findMany({
      where: includeInactive ? {} : { active: true },
      include: {
        prices: {
          where: includeInactive ? {} : { status: 'ACTIVE' },
          orderBy: { unitAmount: 'asc' },
        },
        entitlements: true,
      },
      orderBy: { displayOrder: 'asc' },
    });
  }

  async getProduct(slug: string): Promise<BillingProduct> {
    const product = await this.prisma.db.billingProduct.findUnique({
      where: { slug },
      include: {
        prices: { where: { status: 'ACTIVE' }, orderBy: { unitAmount: 'asc' } },
        entitlements: true,
      },
    });
    if (!product) throw new NotFoundException(`Product "${slug}" not found`);
    return product;
  }

  async updateProduct(
    slug: string,
    dto: UpdateProductDto,
  ): Promise<BillingProduct> {
    const product = await this.prisma.db.billingProduct.update({
      where: { slug },
      data: {
        name: dto.name,
        description: dto.description,
        active: dto.active,
        displayOrder: dto.displayOrder,
        highlighted: dto.highlighted,
        trialDays: dto.trialDays,
      },
    });

    // Sync to Stripe (async, via queue)
    if (product.stripeProductId) {
      await this.stripeSync.syncProduct(product.id);
    }

    this.eventEmitter.emit('catalog.product_updated', {
      productId: product.id,
      slug: product.slug,
    });

    return product;
  }

  // ─── Prices ───

  async createPrice(dto: CreatePriceDto): Promise<BillingPrice> {
    const product = await this.prisma.db.billingProduct.findUnique({
      where: { slug: dto.productSlug },
    });
    if (!product) throw new NotFoundException('Product not found');

    // Validate: FREE plan cannot have prices
    if (product.orgPlan === 'FREE') {
      throw new BadRequestException('Free plan cannot have prices.');
    }

    // Generate lookup key
    const lookupKey = `${product.slug}_${dto.interval.toLowerCase()}_v${dto.version ?? 1}`;

    const price = await this.prisma.db.billingPrice.create({
      data: {
        productId: product.id,
        nickname: dto.nickname,
        unitAmount: dto.unitAmount,
        currency: dto.currency ?? 'usd',
        interval: dto.interval,
        intervalCount: dto.intervalCount ?? 1,
        type: dto.type ?? 'RECURRING',
        status: 'ACTIVE',
        lookupKey,
        version: dto.version ?? 1,
      },
    });

    // Sync to Stripe
    await this.stripeSync.syncPrice(price.id);

    this.eventEmitter.emit('catalog.price_created', {
      priceId: price.id,
      productSlug: product.slug,
      lookupKey,
    });

    return price;
  }

  async archivePrice(priceId: string): Promise<BillingPrice> {
    const price = await this.prisma.db.billingPrice.update({
      where: { id: priceId },
      data: { status: 'ARCHIVED' },
    });

    // Sync to Stripe (deactivate)
    if (price.stripePriceId) {
      await this.stripeSync.syncPrice(price.id);
    }

    this.eventEmitter.emit('catalog.price_archived', { priceId: price.id });

    return price;
  }
}
```

---

## 12. Price Change Strategy — Versioning & Grandfathering

### How Price Changes Work

```
STRIPE CONSTRAINT: Prices are IMMUTABLE in Stripe.
You cannot change the amount of an existing Stripe Price.
To change pricing, you must:
1. Archive the old Price (mark inactive)
2. Create a new Price with the new amount
3. Existing subscriptions keep the old price (grandfathered)
4. New subscriptions use the new price

OUR VERSIONING STRATEGY:

EXAMPLE: Starter monthly goes from $29 → $39

Step 1: Current state
  BillingPrice: { lookupKey: "starter_monthly_v1", unitAmount: 2900, status: ACTIVE }

Step 2: Create new price
  BillingPrice: { lookupKey: "starter_monthly_v2", unitAmount: 3900, status: ACTIVE }

Step 3: Archive old price
  BillingPrice: { lookupKey: "starter_monthly_v1", unitAmount: 2900, status: ARCHIVED }

Step 4: Existing subscribers
  ├─ Their Stripe Subscription still references the v1 Stripe Price
  ├─ They continue paying $29/month
  ├─ Our DB records link to the v1 price (ARCHIVED but still valid for existing subs)
  └─ This is GRANDFATHERING — existing customers keep their price

Step 5: New subscribers
  ├─ Checkout uses the v2 Stripe Price
  ├─ They pay $39/month
  └─ lookupKey lookup always returns the ACTIVE version

LOOKUP KEY CONVENTION:
  {product_slug}_{interval}_v{version}
  Examples:
    starter_monthly_v1  → $29/mo (original)
    starter_monthly_v2  → $39/mo (price increase)
    starter_annual_v1   → $278/yr (original)
    pro_monthly_v1      → $99/mo (original)

  Stripe's transfer_lookup_key ensures the lookup key always points
  to the latest active price, even when creating a new version.
```

### Price Change Service

```typescript
// src/billing/services/price-change.service.ts

@Injectable()
export class PriceChangeService {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly prisma: PrismaService,
  ) {}

  async changePrice(dto: ChangePriceDto): Promise<PriceChangeResult> {
    const product = await this.prisma.db.billingProduct.findUnique({
      where: { slug: dto.productSlug },
    });
    if (!product) throw new NotFoundException('Product not found');

    // Find the current active price for this interval
    const currentPrice = await this.prisma.db.billingPrice.findFirst({
      where: {
        productId: product.id,
        interval: dto.interval,
        status: 'ACTIVE',
      },
      orderBy: { version: 'desc' },
    });

    if (!currentPrice) {
      throw new NotFoundException('No active price found for this interval.');
    }

    if (currentPrice.unitAmount === dto.newUnitAmount) {
      throw new BadRequestException('New price is the same as the current price.');
    }

    const newVersion = currentPrice.version + 1;

    // Archive old price
    const archivedPrice = await this.catalogService.archivePrice(currentPrice.id);

    // Create new price
    const newPrice = await this.catalogService.createPrice({
      productSlug: dto.productSlug,
      nickname: `${product.name} ${dto.interval === 'MONTH' ? 'Monthly' : 'Annual'}`,
      unitAmount: dto.newUnitAmount,
      interval: dto.interval,
      version: newVersion,
    });

    return {
      oldPrice: archivedPrice,
      newPrice,
      grandfatheredSubscriptions: await this.countActiveSubscriptions(currentPrice.id),
    };
  }

  private async countActiveSubscriptions(priceId: string): Promise<number> {
    // This will be implemented in Module 2 (Subscription Lifecycle)
    // For now, return 0
    return 0;
  }
}
```

---

## 13. Pricing Page API — Public Endpoint

### Public Pricing Response

```typescript
// src/billing/controllers/pricing.controller.ts

@Controller('pricing')
export class PricingController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly entitlementService: EntitlementService,
  ) {}

  @Get()
  @Public() // No auth required — this is a PUBLIC endpoint
  async getPricingPage(): Promise<PricingPageResponse> {
    const products = await this.catalogService.listProducts();

    return {
      plans: products.map(product => ({
        slug: product.slug,
        name: product.name,
        description: product.description,
        highlighted: product.highlighted,
        trialDays: product.trialDays,
        prices: product.prices.map(price => ({
          id: price.id,
          interval: price.interval,
          unitAmount: price.unitAmount,
          currency: price.currency,
          formattedPrice: this.formatPrice(price.unitAmount, price.currency),
          formattedMonthly: this.formatMonthlyEquivalent(price),
        })),
        features: this.buildFeatureList(product),
        quotas: this.buildQuotaList(product),
      })),
      faq: this.getFaq(),
    };
  }

  @Get('compare')
  @Public()
  async comparePlans(
    @Query('from') fromPlan: string,
    @Query('to') toPlan: string,
  ): Promise<EntitlementComparison[]> {
    return this.entitlementService.compareEntitlements(
      fromPlan as OrgPlan,
      toPlan as OrgPlan,
    );
  }

  private formatPrice(amountCents: number, currency: string): string {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 0,
    }).format(amountCents / 100);
  }

  private formatMonthlyEquivalent(price: BillingPrice): string | null {
    if (price.interval === 'YEAR') {
      const monthly = Math.round(price.unitAmount / 12);
      return this.formatPrice(monthly, price.currency);
    }
    return null;
  }

  private buildFeatureList(product: BillingProduct & { entitlements: ProductEntitlement[] }): FeatureListItem[] {
    const featureLabels: Record<string, string> = {
      sso_saml:             'SAML Single Sign-On',
      sso_oidc:             'OIDC Single Sign-On',
      mfa_required:         'Enforce MFA for all members',
      ip_allowlist:          'IP Allowlist',
      session_management:   'Advanced Session Management',
      tool_versioning:      'Tool Version History',
      tool_marketplace:     'Marketplace Access',
      custom_privacy_rules: 'Custom Privacy Rules',
      advanced_privacy:     'Advanced Privacy Controls',
      webhooks:             'Webhook Integrations',
      custom_domains:       'Custom Domains',
      api_key_scoping:      'Scoped API Keys',
      data_export:          'Data Export',
      audit_log_extended:   'Extended Audit Logs',
      data_retention_custom:'Custom Data Retention',
      priority_support:     'Priority Support',
      dedicated_support:    'Dedicated Support',
      sla_guarantee:        'SLA Guarantee',
    };

    return product.entitlements
      .filter(e => e.entitlementType === 'feature')
      .map(e => ({
        key: e.entitlementKey,
        label: featureLabels[e.entitlementKey] ?? e.entitlementKey,
        included: e.value === 'true',
      }));
  }

  private buildQuotaList(product: BillingProduct & { entitlements: ProductEntitlement[] }): QuotaListItem[] {
    const quotaLabels: Record<string, string> = {
      max_members:              'Team members',
      max_tools:                'MCP Tools',
      max_api_keys:             'API Keys',
      max_backend_services:     'Backend Services',
      max_privacy_rules:        'Privacy Rules',
      max_tool_versions_per_tool: 'Versions per tool',
      max_invitations_pending:  'Pending invitations',
      max_storage_mb:           'Storage',
    };

    return product.entitlements
      .filter(e => e.entitlementType === 'quota')
      .map(e => ({
        key: e.entitlementKey,
        label: quotaLabels[e.entitlementKey] ?? e.entitlementKey,
        value: parseInt(e.value, 10),
        formatted: parseInt(e.value, 10) === -1 ? 'Unlimited' : e.value,
      }));
  }

  private getFaq(): FaqItem[] {
    return [
      {
        question: 'Can I switch plans at any time?',
        answer: 'Yes. Upgrades take effect immediately. Downgrades take effect at the end of your billing period.',
      },
      {
        question: 'What happens when I hit a limit?',
        answer: 'You can\'t create new resources beyond your limit, but your existing resources continue to work normally.',
      },
      {
        question: 'Do you offer annual billing?',
        answer: 'Yes. Annual billing saves you 20% compared to monthly billing.',
      },
      {
        question: 'Can I try a paid plan before committing?',
        answer: 'Yes. Starter and Pro plans include a 14-day free trial. No credit card required to start.',
      },
      {
        question: 'What payment methods do you accept?',
        answer: 'We accept all major credit cards, debit cards, and ACH bank transfers (US only) via Stripe.',
      },
    ];
  }
}
```

---

## 14. Coupon & Promotion Code Support

### Coupon Service

```typescript
// src/billing/services/coupon.service.ts

@Injectable()
export class CouponService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: Stripe,
  ) {}

  async createCoupon(dto: CreateCouponDto): Promise<BillingCoupon> {
    // Create in our DB
    const coupon = await this.prisma.db.billingCoupon.create({
      data: {
        name: dto.name,
        code: dto.code.toUpperCase(),
        discountType: dto.discountType,
        discountValue: dto.discountValue,
        currency: dto.discountType === 'amount' ? (dto.currency ?? 'usd') : null,
        maxRedemptions: dto.maxRedemptions ?? null,
        validFrom: dto.validFrom ?? new Date(),
        validUntil: dto.validUntil ?? null,
        durationMonths: dto.durationMonths ?? null,
        products: dto.productSlugs ? {
          create: await this.resolveProductIds(dto.productSlugs),
        } : undefined,
      },
    });

    // Sync to Stripe
    const stripeCoupon = await this.stripe.coupons.create({
      ...(dto.discountType === 'percent'
        ? { percent_off: dto.discountValue }
        : { amount_off: dto.discountValue, currency: dto.currency ?? 'usd' }),
      duration: dto.durationMonths ? 'repeating' : 'forever',
      ...(dto.durationMonths && { duration_in_months: dto.durationMonths }),
      max_redemptions: dto.maxRedemptions ?? undefined,
      redeem_by: dto.validUntil
        ? Math.floor(new Date(dto.validUntil).getTime() / 1000)
        : undefined,
      metadata: { internal_id: coupon.id },
    });

    // Create Stripe promotion code (user-facing code)
    await this.stripe.promotionCodes.create({
      coupon: stripeCoupon.id,
      code: coupon.code,
      active: true,
      max_redemptions: dto.maxRedemptions ?? undefined,
      metadata: { internal_id: coupon.id },
    });

    // Store Stripe coupon ID
    await this.prisma.db.billingCoupon.update({
      where: { id: coupon.id },
      data: { stripeCouponId: stripeCoupon.id },
    });

    return coupon;
  }

  async validateCoupon(code: string, productSlug?: string): Promise<CouponValidation> {
    const coupon = await this.prisma.db.billingCoupon.findUnique({
      where: { code: code.toUpperCase() },
      include: { products: { include: { product: true } } },
    });

    if (!coupon) {
      return { valid: false, reason: 'Invalid coupon code.' };
    }
    if (!coupon.active) {
      return { valid: false, reason: 'This coupon is no longer active.' };
    }
    if (coupon.validUntil && coupon.validUntil < new Date()) {
      return { valid: false, reason: 'This coupon has expired.' };
    }
    if (coupon.maxRedemptions && coupon.redemptionCount >= coupon.maxRedemptions) {
      return { valid: false, reason: 'This coupon has reached its redemption limit.' };
    }

    // Check product restriction
    if (coupon.products.length > 0 && productSlug) {
      const applicableProduct = coupon.products.find(
        cp => cp.product.slug === productSlug,
      );
      if (!applicableProduct) {
        return { valid: false, reason: 'This coupon is not valid for the selected plan.' };
      }
    }

    return {
      valid: true,
      coupon: {
        code: coupon.code,
        name: coupon.name,
        discountType: coupon.discountType,
        discountValue: coupon.discountValue,
        durationMonths: coupon.durationMonths,
      },
    };
  }

  private async resolveProductIds(slugs: string[]) {
    const products = await this.prisma.db.billingProduct.findMany({
      where: { slug: { in: slugs } },
      select: { id: true },
    });
    return products.map(p => ({ productId: p.id }));
  }
}
```

---

## 15. Free Tier — No Stripe Subscription Required

### Free Tier Architecture

```
FREE TIER RULES:
├─ Has a BillingProduct record (slug: "free", orgPlan: FREE)
├─ Has NO BillingPrice records (nothing to charge)
├─ Has ProductEntitlement records (features + quotas at free limits)
├─ Organization starts on FREE plan by default
├─ No Stripe Customer created until they upgrade
├─ No Stripe Subscription exists
├─ No payment method required
├─ No trial period (it's already free)
├─ All quota limits enforced (3 members, 5 tools, etc.)
├─ Feature flags restrict to free-tier features only
└─ Upgrade path: Checkout Session → Stripe Subscription → plan change

WHY NO STRIPE CUSTOMER FOR FREE:
├─ Reduces Stripe object count (cost + clutter)
├─ No billing emails from Stripe for free users
├─ Stripe Customer created on-demand at first upgrade
└─ stripeCustomerId is null on Organization until then
```

---

## 16. Enterprise Tier — Custom Pricing Flow

### Enterprise Flow

```
ENTERPRISE PRICING IS NOT SELF-SERVE.

FLOW:
1. Prospect clicks "Contact Sales" on pricing page
2. Frontend sends: POST /billing/enterprise/inquiry
   { orgName, contactName, email, teamSize, useCase }
3. Backend:
   a. Store inquiry (or forward to CRM via webhook)
   b. Send notification to sales team (email + Slack)
   c. Return confirmation to prospect
4. Sales team contacts prospect
5. Sales agrees on custom pricing:
   ├─ Custom monthly amount
   ├─ Custom quota overrides (TenantQuotaOverride from Module 5)
   ├─ Custom feature overrides (TenantFeatureOverride from Module 5)
   └─ Custom contract terms
6. Platform admin:
   a. Creates custom BillingPrice for this org (linked to Enterprise product)
   b. Sets TenantQuotaOverride records for agreed limits
   c. Sets TenantFeatureOverride records for agreed features
   d. Creates Stripe Subscription with the custom price
7. Org plan updated to ENTERPRISE
```

```typescript
// src/billing/controllers/enterprise.controller.ts

@Controller('billing/enterprise')
export class EnterpriseController {
  constructor(
    private readonly emailService: EmailService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @Post('inquiry')
  @Public()
  @Throttle({ default: { limit: 3, ttl: 3600000 } }) // 3 per hour per IP
  async submitInquiry(@Body() dto: EnterpriseInquiryDto): Promise<{ received: boolean }> {
    // Notify sales team
    await this.emailService.send({
      to: process.env.SALES_EMAIL ?? 'sales@mcpplatform.com',
      template: 'enterprise-inquiry',
      data: {
        orgName: dto.orgName,
        contactName: dto.contactName,
        email: dto.email,
        teamSize: dto.teamSize,
        useCase: dto.useCase,
        submittedAt: new Date().toISOString(),
      },
    });

    this.eventEmitter.emit('enterprise.inquiry_received', {
      email: dto.email,
      orgName: dto.orgName,
    });

    return { received: true };
  }
}
```

---

## 17. Trial Period Design

### Trial Architecture

```
TRIAL RULES:
├─ Starter: 14-day trial, Pro: 14-day trial, Enterprise: 30-day trial
├─ Trial is a property of the BillingProduct (trialDays field)
├─ Trial does NOT require a payment method (credit card)
├─ During trial: org gets FULL features of the plan
├─ At trial end (no payment method added):
│  ├─ Org is NOT suspended (harsh — bad UX)
│  ├─ Org is downgraded to FREE automatically
│  ├─ All features revert to FREE limits
│  ├─ Existing resources above FREE limits are preserved (read-only)
│  ├─ Owner gets email: "Your trial ended. Upgrade to keep features."
│  └─ Dashboard shows: "Your trial has ended. Upgrade now."
├─ At trial end (payment method was added):
│  ├─ Stripe creates first invoice automatically
│  ├─ Subscription transitions to active
│  └─ No interruption
├─ Trial can be extended by platform admin (update Stripe trial_end)
└─ Each org can only trial each plan ONCE (prevent abuse)

STRIPE IMPLEMENTATION:
├─ subscription.trial_end = timestamp (14 or 30 days from now)
├─ subscription.payment_settings.save_default_payment_method = 'on_subscription'
├─ No payment required at subscription creation
├─ Stripe emits customer.subscription.trial_will_end (3 days before)
├─ Stripe emits customer.subscription.updated (status: 'past_due' or 'active')
└─ Our webhook handler responds to these events (Module 4 — Webhook Engine)
```

---

## 18. Currency & Localization

### Currency Strategy

```
INITIAL LAUNCH: USD only.

WHY:
├─ Simplifies billing logic (no currency conversion)
├─ Stripe handles international cards in USD transparently
├─ Most SaaS B2B products start USD-only
├─ Adding currencies later is straightforward (new BillingPrice per currency)
└─ Enterprise deals can be negotiated in any currency

FUTURE: Multi-currency support
├─ Create additional BillingPrice records per currency per product
├─ Each BillingPrice has its own Stripe Price (Stripe Prices are currency-specific)
├─ Pricing page detects locale → shows appropriate currency
├─ Currency stored on BillingPrice.currency (ISO 4217: "usd", "eur", "gbp")
├─ Stripe handles FX conversion for settlement
└─ No code architecture change needed — just add more BillingPrice rows

PRICE FORMATTING:
├─ All amounts stored as INTEGERS in the smallest currency unit
├─ USD: cents (2900 = $29.00)
├─ EUR: cents (2700 = €27.00)
├─ JPY: yen (2900 = ¥2900 — no decimal subdivision)
├─ Stripe requires this format
├─ Frontend formats using Intl.NumberFormat with the currency code
└─ Never store or display floating-point prices
```

---

## 19. Tax Configuration

### Stripe Tax Integration

```
TAX STRATEGY: Stripe Tax (automated)

WHY STRIPE TAX:
├─ Automatic tax calculation based on customer location
├─ Supports 50+ countries and all US states
├─ Handles VAT, GST, sales tax, and withholding tax
├─ Tax-inclusive and tax-exclusive pricing
├─ Automatic tax ID validation (EU VAT numbers)
├─ No third-party tax service needed
├─ Cost: 0.5% of transaction (included in Stripe fees)
└─ We use TAX-EXCLUSIVE pricing (tax added at checkout)

SETUP:
├─ Enable Stripe Tax in Stripe Dashboard → Tax Settings
├─ Set origin address (our business address)
├─ Set product tax code: txcd_10000000 (General - Software as a Service)
├─ All prices created with: tax_behavior: 'exclusive'
├─ Stripe calculates tax at checkout based on customer address
└─ Tax shown as separate line item on invoice

IMPLEMENTATION:
├─ When creating Stripe Price: { tax_behavior: 'exclusive' }
├─ When creating Checkout Session: { automatic_tax: { enabled: true } }
├─ When creating Subscription: { automatic_tax: { enabled: true } }
├─ Customer address collected at checkout (or via Stripe Elements)
└─ Tax reporting available in Stripe Dashboard → Reports
```

---

## 20. Catalog Admin API — Internal Management

### Admin Controller

```typescript
// src/billing/controllers/catalog-admin.controller.ts

@Controller('platform/catalog')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class CatalogAdminController {
  constructor(
    private readonly catalogService: CatalogService,
    private readonly couponService: CouponService,
    private readonly stripeSync: StripeCatalogSyncService,
    private readonly priceChangeService: PriceChangeService,
  ) {}

  // ─── Products ───

  @Get('products')
  async listProducts(
    @Query('includeInactive') includeInactive?: boolean,
  ): Promise<BillingProduct[]> {
    return this.catalogService.listProducts(includeInactive);
  }

  @Get('products/:slug')
  async getProduct(@Param('slug') slug: string): Promise<BillingProduct> {
    return this.catalogService.getProduct(slug);
  }

  @Patch('products/:slug')
  async updateProduct(
    @Param('slug') slug: string,
    @Body() dto: UpdateProductDto,
  ): Promise<BillingProduct> {
    return this.catalogService.updateProduct(slug, dto);
  }

  // ─── Prices ───

  @Post('prices')
  async createPrice(@Body() dto: CreatePriceDto): Promise<BillingPrice> {
    return this.catalogService.createPrice(dto);
  }

  @Post('prices/change')
  async changePrice(@Body() dto: ChangePriceDto): Promise<PriceChangeResult> {
    return this.priceChangeService.changePrice(dto);
  }

  @Post('prices/:id/archive')
  async archivePrice(@Param('id', ParseUUIDPipe) id: string): Promise<BillingPrice> {
    return this.catalogService.archivePrice(id);
  }

  // ─── Coupons ───

  @Post('coupons')
  async createCoupon(@Body() dto: CreateCouponDto): Promise<BillingCoupon> {
    return this.couponService.createCoupon(dto);
  }

  @Get('coupons')
  async listCoupons(): Promise<BillingCoupon[]> {
    return this.prisma.db.billingCoupon.findMany({
      include: { products: { include: { product: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ─── Sync ───

  @Post('sync')
  async syncCatalogToStripe(): Promise<SyncReport> {
    return this.stripeSync.syncAllCatalog();
  }
}
```

---

## 21. Catalog Change Audit Trail

### Event Listener

```typescript
// src/billing/listeners/catalog-audit.listener.ts

@Injectable()
export class CatalogAuditListener {
  constructor(private readonly auditService: AuditService) {}

  @OnEvent('catalog.*')
  async handleCatalogEvent(event: any): Promise<void> {
    await this.auditService.log({
      eventType: `CATALOG_${event.constructor?.name?.toUpperCase() ?? 'CHANGE'}`,
      metadata: event,
    });
  }

  @OnEvent('enterprise.inquiry_received')
  async handleInquiry(event: any): Promise<void> {
    await this.auditService.log({
      eventType: 'ENTERPRISE_INQUIRY',
      metadata: { email: event.email, orgName: event.orgName },
    });
  }
}
```

---

## 22. API Endpoints — Complete Route Map

### Public Endpoints (No Auth)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/pricing` | Full pricing page data (plans, features, quotas, FAQ) |
| GET | `/pricing/compare?from=FREE&to=PRO` | Compare entitlements between plans |
| POST | `/billing/coupons/validate` | Validate a coupon code |
| POST | `/billing/enterprise/inquiry` | Submit enterprise sales inquiry |

### Authenticated Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | `/admin/billing/catalog` | ADMIN+ | Get catalog for current org's context |
| GET | `/admin/billing/entitlements` | ADMIN+ | Get current org's entitlements |
| GET | `/admin/billing/entitlements/compare` | ADMIN+ | Compare current plan with target |

### Platform Admin Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/platform/catalog/products` | List all products (+ inactive) |
| GET | `/platform/catalog/products/:slug` | Get product with prices + entitlements |
| PATCH | `/platform/catalog/products/:slug` | Update product metadata |
| POST | `/platform/catalog/prices` | Create a new price |
| POST | `/platform/catalog/prices/change` | Version a price change |
| POST | `/platform/catalog/prices/:id/archive` | Archive a price |
| POST | `/platform/catalog/coupons` | Create a coupon |
| GET | `/platform/catalog/coupons` | List all coupons |
| POST | `/platform/catalog/sync` | Force sync catalog to Stripe |

---

## 23. NestJS Module Architecture

### Module Structure

```
src/billing/
├── billing.module.ts
├── constants/
│   └── stripe.config.ts            # Stripe API version, tax codes
├── controllers/
│   ├── pricing.controller.ts       # Public pricing page
│   ├── enterprise.controller.ts    # Enterprise inquiry
│   ├── catalog-admin.controller.ts # Platform admin CRUD
│   └── billing-entitlements.controller.ts # Org entitlements
├── services/
│   ├── catalog.service.ts          # Product/price CRUD
│   ├── stripe-catalog-sync.service.ts # One-way push to Stripe
│   ├── entitlement.service.ts      # Entitlement resolution + comparison
│   ├── coupon.service.ts           # Coupon CRUD + validation
│   ├── price-change.service.ts     # Price versioning + grandfathering
│   └── stripe.provider.ts         # Stripe SDK singleton
├── dto/
│   ├── create-price.dto.ts
│   ├── update-product.dto.ts
│   ├── change-price.dto.ts
│   ├── create-coupon.dto.ts
│   ├── validate-coupon.dto.ts
│   └── enterprise-inquiry.dto.ts
├── listeners/
│   └── catalog-audit.listener.ts   # Event → audit log
└── seeds/
    └── billing-catalog.seed.ts     # Initial product + price + entitlement data
```

### Module Registration

```typescript
// src/billing/billing.module.ts

@Module({
  imports: [
    BullModule.registerQueue({ name: 'stripe-sync' }),
    DatabaseModule,
    EmailModule,
    RedisModule,
  ],
  controllers: [
    PricingController,
    EnterpriseController,
    CatalogAdminController,
    BillingEntitlementsController,
  ],
  providers: [
    CatalogService,
    StripeCatalogSyncService,
    EntitlementService,
    CouponService,
    PriceChangeService,
    CatalogAuditListener,
    {
      provide: 'STRIPE_CLIENT',
      useFactory: () => new Stripe(process.env.STRIPE_SECRET_KEY!, {
        apiVersion: '2025-04-30.basil',
        typescript: true,
        maxNetworkRetries: 3,
      }),
    },
  ],
  exports: [
    CatalogService,
    StripeCatalogSyncService,
    EntitlementService,
    CouponService,
    'STRIPE_CLIENT',
  ],
})
export class BillingModule {}
```

---

## 24. Frontend — Pricing Page & Plan Selector

### React Pricing Page

```tsx
// Frontend: src/pages/PricingPage.tsx

import { useState, useEffect } from 'react';
import { Card, Button, Tag, Space, Switch, Typography, Row, Col, List } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';

const { Title, Text } = Typography;

function PricingPage() {
  const [plans, setPlans] = useState([]);
  const [annual, setAnnual] = useState(false);

  useEffect(() => {
    fetch('/api/pricing').then(r => r.json()).then(d => setPlans(d.plans));
  }, []);

  return (
    <div style={{ maxWidth: 1200, margin: '0 auto', padding: '40px 16px' }}>
      <Title level={1} style={{ textAlign: 'center' }}>
        Simple, transparent pricing
      </Title>
      <Text type="secondary" style={{ display: 'block', textAlign: 'center', marginBottom: 32 }}>
        Start free. Upgrade when you need more.
      </Text>

      <div style={{ textAlign: 'center', marginBottom: 40 }}>
        <Space>
          <Text>Monthly</Text>
          <Switch checked={annual} onChange={setAnnual} />
          <Text>Annual</Text>
          <Tag color="green">Save 20%</Tag>
        </Space>
      </div>

      <Row gutter={[24, 24]} justify="center">
        {plans.map(plan => (
          <Col key={plan.slug} xs={24} sm={12} lg={6}>
            <PlanCard plan={plan} annual={annual} />
          </Col>
        ))}
      </Row>
    </div>
  );
}

function PlanCard({ plan, annual }) {
  const price = plan.prices.find(
    p => p.interval === (annual ? 'YEAR' : 'MONTH'),
  );

  const isEnterprise = plan.slug === 'enterprise';
  const isFree = plan.slug === 'free';

  return (
    <Card
      hoverable
      style={{
        height: '100%',
        border: plan.highlighted ? '2px solid #1677ff' : undefined,
      }}
    >
      {plan.highlighted && (
        <Tag color="blue" style={{ position: 'absolute', top: -12, right: 16 }}>
          Most Popular
        </Tag>
      )}

      <Title level={4}>{plan.name}</Title>
      <Text type="secondary">{plan.description}</Text>

      <div style={{ margin: '24px 0' }}>
        {isFree ? (
          <Title level={2}>Free</Title>
        ) : isEnterprise ? (
          <Title level={2}>Custom</Title>
        ) : (
          <>
            <Title level={2}>
              {annual ? price.formattedMonthly : price.formattedPrice}
              <Text type="secondary" style={{ fontSize: 16 }}>/mo</Text>
            </Title>
            {annual && (
              <Text type="secondary">
                {price.formattedPrice}/year — billed annually
              </Text>
            )}
          </>
        )}
      </div>

      {plan.trialDays > 0 && (
        <Tag color="purple" style={{ marginBottom: 16 }}>
          {plan.trialDays}-day free trial
        </Tag>
      )}

      <Button
        type={plan.highlighted ? 'primary' : 'default'}
        block
        size="large"
        href={isEnterprise ? '/enterprise/contact' : `/checkout/${plan.slug}`}
      >
        {isFree ? 'Get Started' : isEnterprise ? 'Contact Sales' : 'Start Free Trial'}
      </Button>

      <List
        style={{ marginTop: 24 }}
        size="small"
        dataSource={plan.quotas}
        renderItem={(quota) => (
          <List.Item style={{ padding: '4px 0', border: 'none' }}>
            <Text strong>{quota.formatted}</Text> {quota.label}
          </List.Item>
        )}
      />

      <List
        style={{ marginTop: 8 }}
        size="small"
        dataSource={plan.features}
        renderItem={(feature) => (
          <List.Item style={{ padding: '4px 0', border: 'none' }}>
            {feature.included ? (
              <CheckOutlined style={{ color: '#52c41a', marginRight: 8 }} />
            ) : (
              <CloseOutlined style={{ color: '#d9d9d9', marginRight: 8 }} />
            )}
            <Text type={feature.included ? undefined : 'secondary'}>
              {feature.label}
            </Text>
          </List.Item>
        )}
      />
    </Card>
  );
}
```

---

## 25. Testing Strategy

### Test Categories

```
UNIT TESTS (~30 tests):
├─ CatalogService:
│  ├─ listProducts returns active products with prices ordered by displayOrder
│  ├─ getProduct by slug returns product with entitlements
│  ├─ updateProduct syncs to Stripe
│  ├─ createPrice validates FREE plan cannot have prices
│  ├─ archivePrice sets status ARCHIVED and deactivates in Stripe
│  └─ listProducts excludes inactive when flag false
├─ EntitlementService:
│  ├─ getEntitlementsForPlan returns correct features/quotas/rateLimits
│  ├─ compareEntitlements shows gained/lost features and increased/decreased quotas
│  └─ unknown plan throws NotFoundException
├─ CouponService:
│  ├─ createCoupon syncs to Stripe with promotion code
│  ├─ validateCoupon returns valid for active unexpired coupon
│  ├─ validateCoupon returns invalid for expired coupon
│  ├─ validateCoupon returns invalid when max redemptions reached
│  └─ validateCoupon checks product restriction
├─ PriceChangeService:
│  ├─ changePrice archives old, creates new with incremented version
│  ├─ changePrice rejects same amount
│  └─ changePrice rejects non-existent product
├─ StripeCatalogSyncService:
│  ├─ syncProduct creates Stripe product and stores ID
│  ├─ syncProduct updates existing Stripe product
│  ├─ syncPrice creates Stripe price with correct recurring params
│  ├─ ensureCustomer creates Stripe customer with org metadata
│  └─ ensureCustomer returns existing ID if already set
├─ SlugService:
│  └─ Pricing page formats prices correctly for USD

INTEGRATION TESTS (~15 tests):
├─ Seed script creates 4 products, 4 prices, and all entitlements
├─ Public pricing endpoint returns correct structure without auth
├─ Coupon validation flow: create → validate → check restrictions
├─ Price change: archive old → create new → verify grandfathering
├─ Stripe sync: product + price created with correct metadata
├─ Entitlement comparison: FREE→PRO shows gained SSO, increased quotas
├─ Enterprise inquiry: rate limited, sends email notification

E2E TESTS (~8 tests):
├─ Full pricing page renders all plans with correct prices
├─ Annual toggle shows correct monthly equivalent
├─ Coupon code applied at checkout shows discounted price
├─ Price change → new subscriber sees new price, old sees old
├─ Platform admin creates coupon → user validates → applies at checkout
└─ Enterprise inquiry submission → sales notification
```

### Stripe Test Mode

```
ALL TESTS USE STRIPE TEST MODE:

├─ STRIPE_SECRET_KEY = sk_test_xxx (test key, never live in dev/staging)
├─ Test cards: 4242424242424242 (success), 4000000000000002 (decline)
├─ Test clock: Stripe Test Clocks for simulating time-based events
├─ Webhook testing: Stripe CLI (stripe listen --forward-to localhost:3005/webhooks/stripe)
├─ No real money charged in test mode
└─ Separate test/live API keys per environment

ENVIRONMENT STRATEGY:
├─ Development: Stripe test mode, local seed data
├─ Staging: Stripe test mode, staging seed data
├─ Production: Stripe live mode, production catalog
└─ STRIPE_SECRET_KEY injected via environment variable per deployment
```

---

## 26. Security Considerations

```
SECURITY CHECKLIST:

□ STRIPE_SECRET_KEY stored as environment variable, never in code or git
□ Stripe webhook signature verified (Module 4 — Webhook Engine)
□ Public pricing endpoint has no sensitive data (prices are public by design)
□ Coupon codes are case-insensitive (stored uppercase, compared uppercase)
□ Coupon validation rate limited (10 attempts/min per IP)
□ Enterprise inquiry rate limited (3/hour per IP)
□ Catalog admin endpoints require PLATFORM_ADMIN role
□ Price amounts stored as integers (cents) — no floating-point rounding issues
□ Stripe API version pinned (prevent unexpected breaking changes)
□ Stripe SDK retries enabled (maxNetworkRetries: 3)
□ stripeCustomerId on Organization is unique (prevents duplicate customers)
□ Coupon max_redemptions enforced in both our DB and Stripe
□ Price versioning prevents retroactive price changes on existing subscribers
□ FREE plan cannot have prices (validation in createPrice)
□ Sensitive Stripe metadata (internal IDs) are not exposed to frontend
□ Catalog seed script is idempotent (safe to re-run)
```

---

## 27. Observability & Metrics

### Prometheus Metrics

```
COUNTERS:
├─ pricing_page_views_total                     — public pricing page loads
├─ coupon_validation_total{result}              — valid/invalid coupon checks
├─ catalog_sync_total{object_type, result}     — Stripe sync attempts
├─ enterprise_inquiry_total                     — enterprise sales inquiries
├─ price_change_total{product}                 — price versions created

GAUGES:
├─ active_products_total                        — count of active products
├─ active_prices_total{product,interval}       — count of active prices
├─ active_coupons_total                         — count of active coupons

HISTOGRAMS:
├─ stripe_sync_duration_seconds                 — time to sync to Stripe
├─ pricing_page_response_seconds                — pricing API response time
└─ coupon_validation_duration_seconds           — coupon check response time
```

---

## 28. Migration Path — From Enum-Only to Stripe-Backed

### Rollout Plan

```
PHASE 1: CATALOG FOUNDATION (This module)
├─ Create BillingProduct, BillingPrice, ProductEntitlement tables
├─ Run seed script (4 products, 4 prices, all entitlements)
├─ Deploy public pricing page API
├─ Sync catalog to Stripe (test mode)
├─ stripeCustomerId added to Organization (nullable)
└─ NO changes to existing plan change flow yet

PHASE 2: SUBSCRIPTION LIFECYCLE (Module 2)
├─ Create Subscription model
├─ Link plan changes to Stripe subscriptions
├─ Stripe Checkout for upgrades
├─ Subscription status drives OrgPlan (instead of direct enum update)
└─ PlanService.changePlan() now goes through Stripe

PHASE 3: CHECKOUT (Module 3)
├─ Stripe Checkout Sessions for new subscriptions
├─ Payment method collection
├─ Upgrade/downgrade prorations
└─ Billing portal for self-serve management

PHASE 4: WEBHOOKS (Module 4)
├─ Stripe webhook handler
├─ Payment success → activate subscription
├─ Payment failure → suspend org
├─ Trial end → downgrade or charge
└─ Invoice events → record keeping

THIS MODULE (Module 1) is the foundation.
Modules 2-4 build on the catalog it creates.
```

---

## 29. Execution Order

### Phase P1 — Schema & Seed (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma migration: BillingProduct, BillingPrice, ProductEntitlement | 1.5h | — |
| P1.2 | Prisma migration: BillingCoupon, CouponProduct | 1h | — |
| P1.3 | Prisma migration: add stripeCustomerId to Organization | 0.5h | — |
| P1.4 | Billing enums: BillingInterval, PriceType, PriceStatus, PeriodType | 0.5h | — |
| P1.5 | Catalog seed script (products, prices, entitlements) | 3h | P1.1 |
| P1.6 | Run seed in dev environment, verify data | 0.5h | P1.5 |

### Phase P2 — Stripe Integration (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | Stripe provider (SDK singleton, API version pinning) | 1h | — |
| P2.2 | StripeCatalogSyncService (product + price sync) | 4h | P2.1, P1.1 |
| P2.3 | ensureCustomer (create Stripe Customer from Organization) | 1.5h | P2.1 |
| P2.4 | Sync all catalog to Stripe test mode | 1h | P2.2, P1.5 |
| P2.5 | Unit tests: Stripe sync (mock Stripe SDK) | 3h | P2.2, P2.3 |

### Phase P3 — Catalog Service & Entitlements (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | CatalogService (list, get, update products; create, archive prices) | 3h | P1.1 |
| P3.2 | EntitlementService (resolve, compare) | 2h | P1.1 |
| P3.3 | PriceChangeService (version + grandfather) | 2h | P3.1 |
| P3.4 | CatalogAuditListener (event → audit log) | 1h | P3.1 |
| P3.5 | Unit tests: catalog + entitlement services | 3h | P3.1-P3.3 |

### Phase P4 — API Endpoints (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | PricingController (public endpoint) | 2.5h | P3.1, P3.2 |
| P4.2 | CatalogAdminController (platform admin CRUD) | 2h | P3.1, P3.3 |
| P4.3 | BillingEntitlementsController (org-scoped) | 1h | P3.2 |
| P4.4 | EnterpriseController (inquiry endpoint) | 1h | — |
| P4.5 | DTOs: all create/update/validate DTOs | 1.5h | — |
| P4.6 | Integration tests: all API endpoints | 3h | P4.1-P4.4 |

### Phase P5 — Coupons & Frontend (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | CouponService (create, validate, Stripe sync) | 3h | P2.1 |
| P5.2 | Coupon validation endpoint | 1h | P5.1 |
| P5.3 | React PricingPage component (Ant Design) | 3h | P4.1 |
| P5.4 | React UpgradePrompt + PlanComparisonModal | 2h | P5.3 |
| P5.5 | Integration + E2E tests: coupons + pricing page | 3h | P5.1-P5.4 |

### Phase P6 — Module Registration & Hardening (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | BillingModule registration + App module integration | 1h | All |
| P6.2 | Prometheus metrics | 1.5h | All |
| P6.3 | Stripe test mode verification (test cards, test clocks) | 2h | P2.2 |
| P6.4 | E2E: full catalog lifecycle (seed → sync → pricing page → coupon) | 3h | All |
| P6.5 | Documentation: Stripe test mode setup for developers | 1h | — |

### Total Estimated Effort: ~60 hours (~7.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `stripe` | `^17.x` | Stripe SDK (products, prices, customers, coupons) | Install |
| `@nestjs/event-emitter` | `^2.x` | Event bus for catalog audit trail | ✅ (from Module 4) |
| `@nestjs/bullmq` | `^10.x` | Queue for async Stripe sync | ✅ (from Module 4) |
| `bullmq` | `^5.x` | BullMQ engine | ✅ (from Module 4) |
| `class-validator` | `^0.14.x` | DTO validation | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |

New npm dependency: 1 (`stripe`).

---

> **Dependencies**: This module creates the billing foundation (products, prices, entitlements, Stripe sync) that all subsequent billing modules build on. Module 2 (Subscription Lifecycle) creates subscriptions from these prices. Module 3 (Checkout) uses these prices in Stripe Checkout Sessions. Module 4 (Webhook Engine) handles Stripe events related to these products.

> **Next Module**: Billing Module 2 — Subscription Lifecycle Management (create, update, cancel subscriptions; proration; billing cycles; invoice history).
# Backend execution update — 2026-10-31

**Implementation status: B40.1 complete; the wider catalogue plan remains in progress.** The backend Prisma models and applied `20261031210000_catalog_entitlements_quotas` migration define stable product/price identity, immutable price revisions, feature/limit entitlements, and server-side `GET /catalog/products`. PostgreSQL contains the four active FREE/STARTER/PRO/ENTERPRISE products and 29 entitlements each; the paid Starter/Pro plans have two active recurring prices each, while FREE and Enterprise intentionally have no public prices. All 16 relevant product/price/entitlement catalog tables are present under the migration, `prisma migrate status` reports current, and the endpoint exposes no payment-provider identifiers. Prisma validation and TypeScript typecheck pass. Catalog administration, Stripe synchronization, and subscription/provider behavior remain later work and do not block B40.1.
