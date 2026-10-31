# Billing Module 2 — Subscription Lifecycle Management

## Execution amendment — 2026-10-26

- **Plan ID / stage:** SUB / F; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** CAT, TENANT, JOBS, QUOTA. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own local subscription state and provider reconciliation.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Subscriptions read commercial catalogue; quota engine reads effective entitlement snapshots. Inbound receiver contract is needed before paid rollout; no circular compile-time service dependency.
- **Acceptance gate:** Duplicate/out-of-order provider events converge to authoritative state; failed payment never silently grants paid access; cancellation and refunds reconcile.
- **B50.1 implementation update — 2026-11-01:** Owner billing actions now write tenant audit records for checkout creation, cancel/resume/plan-change requests, portal creation and payment-method changes. Provider state remains webhook-authoritative; migration application, live Stripe checks and approved dunning policy remain open.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress (2026-11-01). Tenant subscription/customer/payment APIs and request audit events exist; migration, live Stripe/dunning acceptance and reconciliation evidence remain open.
> **Last updated**: 2026-10-26
> **Scope**: Subscription creation, state machine, upgrades/downgrades with proration, cancellation, renewal, dunning, invoice history, payment method management, and the bridge between Stripe subscriptions and our OrgPlan enum  
> **Depends on**: CAT, TENANT, JOBS, QUOTA; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Stripe API (stripe@17.x) · Redis · BullMQ

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Subscription State Machine](#2-subscription-state-machine)
3. [Prisma Schema — Subscription & Invoice Models](#3-prisma-schema--subscription--invoice-models)
4. [Subscription Creation Flow](#4-subscription-creation-flow)
5. [Trial Subscription — No Card Required](#5-trial-subscription--no-card-required)
6. [Upgrade Flow — Moving to a Higher Plan](#6-upgrade-flow--moving-to-a-higher-plan)
7. [Downgrade Flow — Moving to a Lower Plan](#7-downgrade-flow--moving-to-a-lower-plan)
8. [Proration Logic — How Mid-Cycle Changes Work](#8-proration-logic--how-mid-cycle-changes-work)
9. [Billing Interval Change — Monthly ↔ Annual](#9-billing-interval-change--monthly--annual)
10. [Cancellation Flow](#10-cancellation-flow)
11. [Reactivation — Undo a Pending Cancellation](#11-reactivation--undo-a-pending-cancellation)
12. [Dunning — Failed Payment Recovery](#12-dunning--failed-payment-recovery)
13. [Invoice Management](#13-invoice-management)
14. [Payment Method Management](#14-payment-method-management)
15. [Billing Portal — Stripe Customer Portal](#15-billing-portal--stripe-customer-portal)
16. [Subscription → OrgPlan Sync — The Bridge](#16-subscription--orgplan-sync--the-bridge)
17. [Free Tier — No Subscription Required](#17-free-tier--no-subscription-required)
18. [Enterprise Subscription — Custom Handling](#18-enterprise-subscription--custom-handling)
19. [Subscription Service — Complete Implementation](#19-subscription-service--complete-implementation)
20. [Subscription Controller — API Layer](#20-subscription-controller--api-layer)
21. [Background Jobs](#21-background-jobs)
22. [API Endpoints — Complete Route Map](#22-api-endpoints--complete-route-map)
23. [NestJS Module Architecture](#23-nestjs-module-architecture)
24. [Frontend — Billing Dashboard](#24-frontend--billing-dashboard)
25. [Testing Strategy](#25-testing-strategy)
26. [Security Considerations](#26-security-considerations)
27. [Observability & Metrics](#27-observability--metrics)
28. [Migration Path — Connecting Existing Orgs to Stripe](#28-migration-path--connecting-existing-orgs-to-stripe)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
AFTER MODULE 1, WE HAVE:
├─ Products and prices in our DB and synced to Stripe
├─ stripeCustomerId on Organization
├─ Entitlement mapping (price → features + quotas)
└─ Public pricing page

BUT WE STILL CANNOT:
├─ Create a subscription (connect an org to a recurring payment)
├─ Charge a customer monthly or annually
├─ Handle payment failures (dunning)
├─ Upgrade or downgrade a plan (with proration)
├─ Cancel a subscription (end of period or immediate)
├─ Track invoices and payment history
├─ Manage payment methods (add, remove, set default)
├─ Handle trial → paid conversion
├─ Sync Stripe subscription status to our OrgPlan enum
└─ Any recurring revenue operation

THIS MODULE PROVIDES:
├─ Subscription model — tracks the lifecycle of each org's billing
├─ State machine — trialing → active → past_due → canceled → expired
├─ Upgrade/downgrade — with Stripe proration handling
├─ Cancellation — immediate or at end of billing period
├─ Dunning — automatic retry + grace period + suspension
├─ Invoice tracking — local records synced from Stripe
├─ Payment methods — add, remove, set default via Stripe Elements
├─ Billing portal — Stripe Customer Portal for self-serve management
└─ The critical bridge: Stripe subscription status → OrgPlan → feature gates
```

### How Subscription Status Drives Everything

```
┌──────────────────────────────────────────────────────────────────────┐
│  THE CRITICAL CHAIN                                                  │
│                                                                      │
│  Stripe Subscription         Our DB                System Behavior   │
│  ─────────────────         ──────                ───────────────────  │
│                                                                      │
│  status: "trialing"    →   orgPlan: PRO       →  Full PRO features   │
│                            sub.status: TRIALING   No payment yet     │
│                                                                      │
│  status: "active"      →   orgPlan: PRO       →  Full PRO features   │
│                            sub.status: ACTIVE     Paid and current   │
│                                                                      │
│  status: "past_due"    →   orgPlan: PRO       →  Full access         │
│                            sub.status: PAST_DUE  (grace period)      │
│                                                   Banner: "Update    │
│                                                   payment method"    │
│                                                                      │
│  (14 days past_due)    →   orgPlan: PRO       →  Read-only access   │
│                            orgStatus: SUSPENDED   Banner: "Suspended │
│                                                   — update payment"  │
│                                                                      │
│  status: "canceled"    →   orgPlan: FREE      →  FREE features only │
│                            sub.status: CANCELED   Downgraded         │
│                                                                      │
│  status: "unpaid"      →   orgPlan: FREE      →  FREE features only │
│                            orgStatus: SUSPENDED   All retries failed │
│                            sub.status: UNPAID                        │
│                                                                      │
│  This chain runs via Stripe webhooks (Module 4).                    │
│  This module defines the LOGIC. Module 4 handles the EVENTS.        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. Subscription State Machine

### States

```
┌──────────────────────────────────────────────────────────────────────┐
│  SUBSCRIPTION LIFECYCLE STATE MACHINE                                │
│                                                                      │
│                    ┌────────────┐                                    │
│                    │  TRIALING  │                                    │
│                    └─────┬──────┘                                    │
│                          │                                           │
│              ┌───────────┼───────────┐                              │
│              │ trial ends │ trial ends│                              │
│              │ (has card) │ (no card) │                              │
│              ▼           │           ▼                               │
│        ┌──────────┐      │     ┌──────────┐                         │
│        │  ACTIVE  │      │     │ CANCELED │                         │
│        └────┬─────┘      │     │(auto-end)│                         │
│             │            │     └──────────┘                         │
│        payment           │                                          │
│        fails             │                                          │
│             ▼            │                                          │
│       ┌──────────┐       │                                          │
│       │ PAST_DUE │       │                                          │
│       └────┬─────┘       │                                          │
│            │             │                                          │
│   ┌────────┼─────────┐   │                                          │
│   │ payment│ all      │   │                                          │
│   │ succeeds retries  │   │                                          │
│   │        │ fail     │   │                                          │
│   ▼        ▼          │   │                                          │
│ ┌──────┐ ┌──────┐     │   │                                        │
│ │ACTIVE│ │UNPAID│     │   │                                        │
│ └──────┘ └──┬───┘     │   │                                        │
│             │         │   │                                          │
│             ▼         │   │                                          │
│       ┌──────────┐    │   │                                          │
│       │ CANCELED │◂───┘   │                                          │
│       │(terminal)│◂───────┘                                          │
│       └──────────┘                                                   │
│                                                                      │
│  Also reachable from any non-terminal state:                        │
│  ├─ User cancels → CANCELED (at period end or immediately)          │
│  └─ Admin force-cancels → CANCELED (immediately)                    │
│                                                                      │
│  CANCELED is terminal. To re-subscribe, create a NEW subscription.  │
│  Stripe does NOT reactivate canceled subscriptions.                 │
└──────────────────────────────────────────────────────────────────────┘
```

### State Definitions

```
TRIALING
├─ Org has full plan features
├─ No payment has been made
├─ No payment method required (collected later)
├─ Duration: 14 days (Starter/Pro), 30 days (Enterprise)
├─ Stripe: subscription.status = "trialing"
└─ Transition: → ACTIVE (card on file at trial end) or → CANCELED (no card)

ACTIVE
├─ Org has full plan features
├─ Payment is current
├─ Invoices are being paid on time
├─ Stripe: subscription.status = "active"
└─ Transition: → PAST_DUE (payment fails)

PAST_DUE
├─ Org KEEPS full plan features (grace period)
├─ Most recent invoice payment failed
├─ Stripe is retrying payment (Smart Retries or custom schedule)
├─ Dashboard shows warning banner
├─ Email sent to OWNER: "Update your payment method"
├─ Grace period: 14 days before we SUSPEND the org
├─ Stripe: subscription.status = "past_due"
└─ Transition: → ACTIVE (payment succeeds) or → UNPAID (all retries fail)

UNPAID
├─ All payment retries exhausted
├─ Org is SUSPENDED (read-only via MT Module 4)
├─ Stripe: subscription.status = "unpaid"
└─ Transition: → CANCELED (manual or auto after 30 days)

CANCELED
├─ Subscription is terminated
├─ Org is downgraded to FREE
├─ If cancel_at_period_end: stays ACTIVE until period end, then CANCELED
├─ Once CANCELED: cannot be reactivated — must create new subscription
├─ Existing resources above FREE limits are preserved (read-only)
├─ Stripe: subscription.status = "canceled"
└─ Terminal state.
```

---

## 3. Prisma Schema — Subscription & Invoice Models

```prisma
// ─── Subscription Enums ───

enum SubscriptionStatus {
  TRIALING
  ACTIVE
  PAST_DUE
  UNPAID
  CANCELED
  PAUSED       // future: pause instead of cancel
}

enum InvoiceStatus {
  DRAFT
  OPEN
  PAID
  VOID
  UNCOLLECTIBLE
}

// ─── Models ───

model Subscription {
  id                    String             @id @default(uuid()) @db.Uuid
  organizationId        String             @unique @map("organization_id") @db.Uuid
  stripeSubscriptionId  String             @unique @map("stripe_subscription_id")
  stripeCustomerId      String             @map("stripe_customer_id")
  status                SubscriptionStatus @default(TRIALING)
  priceId               String             @map("price_id") @db.Uuid
  productId             String             @map("product_id") @db.Uuid
  currentPeriodStart    DateTime           @map("current_period_start")
  currentPeriodEnd      DateTime           @map("current_period_end")
  trialStart            DateTime?          @map("trial_start")
  trialEnd              DateTime?          @map("trial_end")
  cancelAtPeriodEnd     Boolean            @default(false) @map("cancel_at_period_end")
  canceledAt            DateTime?          @map("canceled_at")
  endedAt               DateTime?          @map("ended_at")
  metadata              Json               @default("{}")
  createdAt             DateTime           @default(now()) @map("created_at")
  updatedAt             DateTime           @updatedAt @map("updated_at")

  organization Organization  @relation(fields: [organizationId], references: [id])
  price        BillingPrice  @relation(fields: [priceId], references: [id])
  product      BillingProduct @relation(fields: [productId], references: [id])
  invoices     Invoice[]

  @@index([status])
  @@index([currentPeriodEnd])
  @@map("subscriptions")
}

model Invoice {
  id                String        @id @default(uuid()) @db.Uuid
  subscriptionId    String?       @map("subscription_id") @db.Uuid
  organizationId    String        @map("organization_id") @db.Uuid
  stripeInvoiceId   String        @unique @map("stripe_invoice_id")
  number            String?       // "INV-2026-0001"
  status            InvoiceStatus @default(DRAFT)
  currency          String        @default("usd") @db.VarChar(3)
  subtotal          Int           // cents
  tax               Int           @default(0) // cents
  total             Int           // cents (subtotal + tax)
  amountPaid        Int           @default(0) @map("amount_paid") // cents
  amountDue         Int           @default(0) @map("amount_due") // cents
  periodStart       DateTime      @map("period_start")
  periodEnd         DateTime      @map("period_end")
  dueDate           DateTime?     @map("due_date")
  paidAt            DateTime?     @map("paid_at")
  hostedInvoiceUrl  String?       @map("hosted_invoice_url") // Stripe-hosted invoice page
  invoicePdf        String?       @map("invoice_pdf") // Stripe-generated PDF URL
  createdAt         DateTime      @default(now()) @map("created_at")
  updatedAt         DateTime      @updatedAt @map("updated_at")

  subscription  Subscription?  @relation(fields: [subscriptionId], references: [id])
  organization  Organization   @relation(fields: [organizationId], references: [id])

  @@index([organizationId, createdAt])
  @@index([status])
  @@map("invoices")
}

model PaymentMethod {
  id                    String   @id @default(uuid()) @db.Uuid
  organizationId        String   @map("organization_id") @db.Uuid
  stripePaymentMethodId String   @unique @map("stripe_payment_method_id")
  type                  String   // "card", "us_bank_account"
  isDefault             Boolean  @default(false) @map("is_default")
  // Card-specific (nullable)
  cardBrand             String?  @map("card_brand") // "visa", "mastercard"
  cardLast4             String?  @map("card_last4") // "4242"
  cardExpMonth          Int?     @map("card_exp_month")
  cardExpYear           Int?     @map("card_exp_year")
  createdAt             DateTime @default(now()) @map("created_at")
  updatedAt             DateTime @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id])

  @@index([organizationId])
  @@map("payment_methods")
}
```

### Organization Model Updates

```prisma
// ─── Add relations to existing Organization model ───
model Organization {
  // ... existing fields ...
  subscription     Subscription?
  invoices         Invoice[]
  paymentMethods   PaymentMethod[]
}

// ─── Add relation to BillingPrice ───
model BillingPrice {
  // ... existing fields ...
  subscriptions    Subscription[]
}

// ─── Add relation to BillingProduct ───
model BillingProduct {
  // ... existing fields ...
  subscriptions    Subscription[]
}
```

---

## 4. Subscription Creation Flow

### Flow Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│  SUBSCRIPTION CREATION                                               │
│                                                                      │
│  TRIGGER: User selects plan + interval on pricing/checkout page      │
│  (Module 3 handles the checkout UI — this module handles the logic)  │
│                                                                      │
│  INPUT: { organizationId, priceId, couponCode?, paymentMethodId? }  │
│                                                                      │
│  STEP 1: VALIDATE                                                    │
│  ├─ Org exists and is ACTIVE                                        │
│  ├─ Org does not already have an active subscription                │
│  ├─ Price exists and is ACTIVE                                      │
│  ├─ Price is not for FREE plan                                      │
│  ├─ Coupon is valid (if provided)                                   │
│  └─ Org has not already trialed this product                        │
│                                                                      │
│  STEP 2: ENSURE STRIPE CUSTOMER                                     │
│  ├─ If org.stripeCustomerId exists → use it                        │
│  └─ If null → StripeCatalogSyncService.ensureCustomer()            │
│                                                                      │
│  STEP 3: CREATE STRIPE SUBSCRIPTION                                 │
│  ├─ stripe.subscriptions.create({                                   │
│  │    customer: stripeCustomerId,                                   │
│  │    items: [{ price: stripePriceId }],                           │
│  │    trial_period_days: product.trialDays || undefined,            │
│  │    payment_behavior: 'default_incomplete',                       │
│  │    payment_settings: {                                           │
│  │      save_default_payment_method: 'on_subscription',            │
│  │    },                                                            │
│  │    automatic_tax: { enabled: true },                             │
│  │    coupon: stripeCouponId || undefined,                          │
│  │    metadata: { org_id, org_slug, internal_price_id },            │
│  │  })                                                              │
│  │                                                                  │
│  │  payment_behavior explained:                                     │
│  │  ├─ 'default_incomplete': sub starts incomplete, needs payment   │
│  │  │  (for non-trial subs where card is required up front)        │
│  │  ├─ If trial: payment_behavior is ignored (no payment at start) │
│  │  └─ Module 3 (Checkout) completes the payment via SetupIntent   │
│  └─                                                                 │
│                                                                      │
│  STEP 4: CREATE LOCAL SUBSCRIPTION RECORD                           │
│  ├─ Map Stripe subscription fields to our model                    │
│  ├─ status: TRIALING or ACTIVE (depending on trial_period_days)    │
│  ├─ Link to BillingPrice and BillingProduct                        │
│  └─ Store stripeSubscriptionId                                      │
│                                                                      │
│  STEP 5: UPDATE ORG PLAN                                            │
│  ├─ Set organization.plan = product.orgPlan (e.g., PRO)            │
│  ├─ Clear cached feature flags and quotas                          │
│  └─ Emit event: subscription.created                                │
│                                                                      │
│  RESULT: Org immediately has the new plan's features and quotas.    │
│  Payment is collected later (at trial end or via checkout session).  │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 5. Trial Subscription — No Card Required

### Trial Architecture

```
TRIAL FLOW:

1. User clicks "Start Free Trial" on pricing page
2. Frontend → POST /billing/subscriptions { priceId, trial: true }
3. Backend:
   a. Ensure Stripe Customer (no card needed)
   b. Create Stripe Subscription with trial_period_days
   c. Stripe status: "trialing" (no invoice created yet)
   d. Local sub status: TRIALING
   e. Org plan updated to target plan (e.g., PRO)
4. User has FULL plan features for trial duration

TRIAL END — TWO OUTCOMES:

OUTCOME A: User added a payment method during trial
├─ Stripe automatically charges at trial end
├─ subscription.status → "active"
├─ Our webhook handler: update local sub to ACTIVE
├─ No interruption for the user
└─ First invoice created and paid

OUTCOME B: User did NOT add a payment method
├─ Stripe cannot charge → subscription.status → "past_due" or "canceled"
│  (depends on Stripe subscription settings — we configure "cancel")
├─ Our webhook handler:
│  a. Update local sub to CANCELED
│  b. Downgrade org to FREE
│  c. Clear feature flag cache
│  d. Send email: "Your trial ended. Subscribe to keep features."
└─ User can re-subscribe with a new subscription (card required this time)

TRIAL ABUSE PREVENTION:
├─ Each org can trial each product ONCE
├─ Track via: check if a CANCELED subscription exists for this product
├─ If org already trialed Pro → no trial on new Pro subscription
├─ They can still subscribe (no trial, card required immediately)
└─ Enterprise trials are managed by sales (override via platform admin)
```

```typescript
// src/billing/services/subscription.service.ts — trial check

private async canTrial(
  organizationId: string,
  productId: string,
): Promise<boolean> {
  const previousSub = await this.prisma.db.subscription.findFirst({
    where: {
      organizationId,
      productId,
      trialEnd: { not: null }, // had a trial
    },
  });
  return !previousSub; // can trial only if never trialed this product
}
```

---

## 6. Upgrade Flow — Moving to a Higher Plan

### Upgrade Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  UPGRADE FLOW                                                        │
│                                                                      │
│  Example: STARTER ($29/mo) → PRO ($99/mo), mid-cycle                │
│                                                                      │
│  DAY 1          DAY 15         DAY 30                                │
│  │──── STARTER ────│── PRO ──────│                                  │
│  $29 billed        upgrade       next invoice                       │
│                                                                      │
│  PRORATION (Stripe handles this):                                   │
│  ├─ Credit for unused STARTER time: 15/30 × $29 = $14.50 credit   │
│  ├─ Charge for remaining PRO time: 15/30 × $99 = $49.50 charge    │
│  ├─ Net charge on next invoice: $49.50 - $14.50 = $35.00           │
│  └─ From next period: full $99/mo                                  │
│                                                                      │
│  UPGRADE IS IMMEDIATE:                                               │
│  ├─ Stripe subscription item updated immediately                    │
│  ├─ proration_behavior: 'create_prorations'                        │
│  ├─ Org plan updated: STARTER → PRO                                │
│  ├─ Feature flags and quotas switch to PRO immediately              │
│  ├─ Proration invoice created (may be charged now or on next bill)  │
│  └─ User sees PRO features right away                              │
│                                                                      │
│  WHY IMMEDIATE (not end-of-period):                                 │
│  ├─ Upgrades should feel instant (user is paying MORE)              │
│  ├─ Delayed upgrades frustrate customers                            │
│  ├─ Stripe prorations handle the accounting fairly                  │
│  └─ Industry standard: Stripe, GitHub, Linear all upgrade immediately│
└──────────────────────────────────────────────────────────────────────┘
```

```typescript
async upgrade(orgId: string, newPriceId: string): Promise<Subscription> {
  const sub = await this.getActiveSubscription(orgId);
  if (!sub) throw new NotFoundException('No active subscription.');

  const newPrice = await this.prisma.db.billingPrice.findUnique({
    where: { id: newPriceId },
    include: { product: true },
  });
  if (!newPrice?.stripePriceId) throw new BadRequestException('Invalid price.');

  // Validate it's an upgrade
  const currentPlanOrder = PLAN_ORDER[sub.product.orgPlan];
  const newPlanOrder = PLAN_ORDER[newPrice.product.orgPlan];
  if (newPlanOrder <= currentPlanOrder) {
    throw new BadRequestException('Use the downgrade endpoint for lower plans.');
  }

  // Update Stripe subscription
  const stripeSubscription = await this.stripe.subscriptions.retrieve(
    sub.stripeSubscriptionId,
  );
  const itemId = stripeSubscription.items.data[0].id;

  const updated = await this.stripe.subscriptions.update(
    sub.stripeSubscriptionId,
    {
      items: [{ id: itemId, price: newPrice.stripePriceId }],
      proration_behavior: 'create_prorations',
      metadata: {
        org_plan: newPrice.product.orgPlan,
        internal_price_id: newPrice.id,
      },
    },
  );

  // Update local subscription
  await this.prisma.db.subscription.update({
    where: { id: sub.id },
    data: {
      priceId: newPrice.id,
      productId: newPrice.productId,
      currentPeriodStart: new Date(updated.current_period_start * 1000),
      currentPeriodEnd: new Date(updated.current_period_end * 1000),
    },
  });

  // Update org plan immediately
  await this.prisma.db.organization.update({
    where: { id: orgId },
    data: { plan: newPrice.product.orgPlan },
  });

  // Clear caches
  await this.featureFlagService.invalidateCache(orgId);
  await this.redis.del(`org:${orgId}`);

  this.eventEmitter.emit('subscription.upgraded', {
    organizationId: orgId,
    oldPlan: sub.product.orgPlan,
    newPlan: newPrice.product.orgPlan,
    oldPriceId: sub.priceId,
    newPriceId: newPrice.id,
  });

  return this.getActiveSubscription(orgId)!;
}

const PLAN_ORDER: Record<string, number> = {
  FREE: 0,
  STARTER: 1,
  PRO: 2,
  ENTERPRISE: 3,
};
```

---

## 7. Downgrade Flow — Moving to a Lower Plan

### Downgrade Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  DOWNGRADE FLOW                                                      │
│                                                                      │
│  Example: PRO ($99/mo) → STARTER ($29/mo)                          │
│                                                                      │
│  DOWNGRADE IS DEFERRED (takes effect at end of billing period):     │
│                                                                      │
│  DAY 1          DAY 15         DAY 30          DAY 1 (next)         │
│  │──── PRO ──────│──request───│── still PRO ──│── STARTER ──│      │
│  $99 billed      downgrade    period ends      $29 billed          │
│                  requested    plan changes                          │
│                                                                      │
│  WHY DEFERRED (not immediate):                                      │
│  ├─ User already PAID for the current period at PRO rate            │
│  ├─ Immediate downgrade would lose features they paid for           │
│  ├─ End-of-period transition is fair (they get what they paid for)  │
│  ├─ Stripe handles this via schedule: items change at period end    │
│  └─ Industry standard: Slack, GitHub, Linear all downgrade deferred │
│                                                                      │
│  DURING THE REMAINING PERIOD:                                       │
│  ├─ User keeps PRO features until period ends                       │
│  ├─ Dashboard shows: "Your plan will change to STARTER on [date]"  │
│  ├─ User can CANCEL the downgrade before period ends                │
│  └─ Subscription status stays ACTIVE                                │
│                                                                      │
│  AT PERIOD END (via webhook):                                       │
│  ├─ Stripe switches the subscription item to STARTER price          │
│  ├─ Our webhook handler:                                            │
│  │  a. Update local sub: priceId, productId                        │
│  │  b. Update org plan: PRO → STARTER                              │
│  │  c. Clear feature flag and quota caches                          │
│  │  d. Check for quota violations (too many tools, members, etc.)   │
│  │  e. If over limits: show banner, don't delete — user must fix    │
│  └─ Next invoice: $29                                               │
│                                                                      │
│  PRE-DOWNGRADE CHECKS (from MT Module 5):                           │
│  ├─ "You have 25 tools. STARTER allows 25. ✅"                     │
│  ├─ "You have 15 members. STARTER allows 10. ⚠️ Remove 5 first." │
│  ├─ We WARN but don't block (let user schedule the downgrade)      │
│  ├─ Actual enforcement at period end via QuotaGuard                │
│  └─ Over-limit resources become read-only, not deleted              │
└──────────────────────────────────────────────────────────────────────┘
```

```typescript
async downgrade(orgId: string, newPriceId: string): Promise<DowngradeResult> {
  const sub = await this.getActiveSubscription(orgId);
  if (!sub) throw new NotFoundException('No active subscription.');

  const newPrice = await this.prisma.db.billingPrice.findUnique({
    where: { id: newPriceId },
    include: { product: true },
  });
  if (!newPrice?.stripePriceId) throw new BadRequestException('Invalid price.');

  // Validate it's a downgrade
  const currentPlanOrder = PLAN_ORDER[sub.product.orgPlan];
  const newPlanOrder = PLAN_ORDER[newPrice.product.orgPlan];
  if (newPlanOrder >= currentPlanOrder) {
    throw new BadRequestException('Use the upgrade endpoint for higher plans.');
  }

  // Check violations (warning, not blocking)
  const violations = await this.quotaService.checkDowngradeViolations(
    orgId,
    newPrice.product.orgPlan,
  );

  // Schedule the downgrade at period end via Stripe Subscription Schedule
  const stripeSubscription = await this.stripe.subscriptions.retrieve(
    sub.stripeSubscriptionId,
  );
  const itemId = stripeSubscription.items.data[0].id;

  // Use subscription update with proration_behavior: 'none'
  // and billing_cycle_anchor: unchanged — change takes effect at renewal
  await this.stripe.subscriptions.update(sub.stripeSubscriptionId, {
    items: [{ id: itemId, price: newPrice.stripePriceId }],
    proration_behavior: 'none',
    // This changes the price but because of 'none' proration,
    // the new price takes effect at next billing cycle
  });

  // Record the pending downgrade
  await this.prisma.db.subscription.update({
    where: { id: sub.id },
    data: {
      metadata: JSON.stringify({
        ...JSON.parse(sub.metadata as string),
        pendingDowngrade: {
          newPriceId: newPrice.id,
          newProductId: newPrice.productId,
          newPlan: newPrice.product.orgPlan,
          effectiveAt: sub.currentPeriodEnd.toISOString(),
        },
      }),
    },
  });

  this.eventEmitter.emit('subscription.downgrade_scheduled', {
    organizationId: orgId,
    currentPlan: sub.product.orgPlan,
    newPlan: newPrice.product.orgPlan,
    effectiveAt: sub.currentPeriodEnd,
  });

  return {
    effectiveAt: sub.currentPeriodEnd,
    newPlan: newPrice.product.orgPlan,
    violations,
  };
}
```

---

## 8. Proration Logic — How Mid-Cycle Changes Work

### Proration Explained

```
STRIPE PRORATION BEHAVIORS:

1. create_prorations (our default for UPGRADES)
   ├─ Stripe creates proration line items on the NEXT invoice
   ├─ Credit for unused portion of old plan
   ├─ Charge for remaining portion of new plan
   ├─ Net difference charged on next invoice
   └─ Best for: upgrades (immediate benefit, fair billing)

2. none (our default for DOWNGRADES)
   ├─ No proration — price change takes effect at next billing cycle
   ├─ User keeps current plan features until period ends
   └─ Best for: downgrades (user already paid for current period)

3. always_invoice (alternative for upgrades)
   ├─ Immediately creates and charges a proration invoice
   ├─ User is charged the difference RIGHT NOW
   ├─ More aggressive — we DON'T use this
   └─ Can cause surprise charges

WE USE:
├─ Upgrades:   proration_behavior = 'create_prorations'
├─ Downgrades: proration_behavior = 'none'
├─ Interval changes (monthly → annual): 'create_prorations'
└─ Cancellation: no proration (access until period end)
```

---

## 9. Billing Interval Change — Monthly ↔ Annual

### Interval Switch

```
MONTHLY → ANNUAL:
├─ This is an upgrade (user commits for longer, gets discount)
├─ Effective: IMMEDIATELY
├─ Proration: credit remaining monthly, charge annual rate
├─ Example: 15 days into $99/month → switch to $950/year
│  Credit: 15/30 × $99 = $49.50
│  Charge: $950 - $49.50 = $900.50 (first annual invoice)
│  Next year: $950 (full annual price)
└─ Stripe handles the math via create_prorations

ANNUAL → MONTHLY:
├─ This is a downgrade (user loses discount)
├─ Effective: AT END OF ANNUAL PERIOD
├─ No proration (user already paid for the year)
├─ Monthly billing starts when annual period ends
└─ User keeps annual benefits until expiry
```

```typescript
async changeInterval(
  orgId: string,
  newInterval: 'MONTH' | 'YEAR',
): Promise<Subscription> {
  const sub = await this.getActiveSubscription(orgId);
  if (!sub) throw new NotFoundException('No active subscription.');

  // Find the price for the same product but different interval
  const newPrice = await this.prisma.db.billingPrice.findFirst({
    where: {
      productId: sub.productId,
      interval: newInterval,
      status: 'ACTIVE',
    },
  });
  if (!newPrice?.stripePriceId) {
    throw new NotFoundException('No active price for this interval.');
  }

  const currentInterval = sub.price?.interval;
  if (currentInterval === newInterval) {
    throw new BadRequestException('Already on this billing interval.');
  }

  const isUpgrade = newInterval === 'YEAR'; // annual is an "upgrade"

  const stripeSubscription = await this.stripe.subscriptions.retrieve(
    sub.stripeSubscriptionId,
  );
  const itemId = stripeSubscription.items.data[0].id;

  await this.stripe.subscriptions.update(sub.stripeSubscriptionId, {
    items: [{ id: itemId, price: newPrice.stripePriceId }],
    proration_behavior: isUpgrade ? 'create_prorations' : 'none',
  });

  await this.prisma.db.subscription.update({
    where: { id: sub.id },
    data: { priceId: newPrice.id },
  });

  return this.getActiveSubscription(orgId)!;
}
```

---

## 10. Cancellation Flow

### Cancellation Types

```
TWO CANCELLATION MODES:

1. CANCEL AT PERIOD END (default, recommended)
   ├─ User keeps access until current period expires
   ├─ No refund (they use what they paid for)
   ├─ Stripe: cancel_at_period_end = true
   ├─ Our DB: sub.cancelAtPeriodEnd = true, sub.canceledAt = now
   ├─ Dashboard shows: "Your plan will be canceled on [date]"
   ├─ User can REACTIVATE before period end (undo cancellation)
   ├─ At period end: Stripe fires webhook → sub.status → CANCELED
   │  → org.plan → FREE → caches cleared
   └─ Industry standard for most SaaS

2. CANCEL IMMEDIATELY (rare, upon request)
   ├─ Access revoked immediately
   ├─ Prorated refund for unused time (optional, configured per case)
   ├─ Stripe: subscription.cancel() (not update with cancel_at_period_end)
   ├─ Our DB: sub.status → CANCELED, sub.endedAt = now
   ├─ Org plan → FREE immediately
   └─ Used for: ToS violations, admin-initiated, user explicitly requests
```

```typescript
async cancel(orgId: string, immediate: boolean = false): Promise<CancelResult> {
  const sub = await this.getActiveSubscription(orgId);
  if (!sub) throw new NotFoundException('No active subscription.');

  if (sub.cancelAtPeriodEnd) {
    throw new ConflictException('Subscription is already scheduled for cancellation.');
  }

  if (immediate) {
    // Immediate cancellation
    await this.stripe.subscriptions.cancel(sub.stripeSubscriptionId, {
      prorate: true, // issue credit for unused time
    });

    await this.prisma.db.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'CANCELED',
        canceledAt: new Date(),
        endedAt: new Date(),
      },
    });

    // Downgrade to FREE immediately
    await this.applyFreeDowngrade(orgId);
  } else {
    // Cancel at period end
    await this.stripe.subscriptions.update(sub.stripeSubscriptionId, {
      cancel_at_period_end: true,
    });

    await this.prisma.db.subscription.update({
      where: { id: sub.id },
      data: {
        cancelAtPeriodEnd: true,
        canceledAt: new Date(),
      },
    });
    // Org keeps current plan until period end
  }

  this.eventEmitter.emit('subscription.canceled', {
    organizationId: orgId,
    immediate,
    effectiveAt: immediate ? new Date() : sub.currentPeriodEnd,
  });

  return {
    canceledAt: new Date(),
    effectiveAt: immediate ? new Date() : sub.currentPeriodEnd,
    immediate,
  };
}

private async applyFreeDowngrade(orgId: string): Promise<void> {
  await this.prisma.db.organization.update({
    where: { id: orgId },
    data: { plan: 'FREE' },
  });

  await this.featureFlagService.invalidateCache(orgId);
  await this.redis.del(`org:${orgId}`);

  this.eventEmitter.emit('org.plan_changed', {
    organizationId: orgId,
    oldPlan: 'CURRENT',
    newPlan: 'FREE',
  });
}
```

---

## 11. Reactivation — Undo a Pending Cancellation

```typescript
async reactivateSubscription(orgId: string): Promise<Subscription> {
  const sub = await this.prisma.db.subscription.findUnique({
    where: { organizationId: orgId },
  });

  if (!sub) throw new NotFoundException('No subscription found.');

  if (sub.status === 'CANCELED') {
    throw new ConflictException(
      'This subscription has already ended. Create a new subscription instead.',
    );
  }

  if (!sub.cancelAtPeriodEnd) {
    throw new ConflictException('Subscription is not pending cancellation.');
  }

  // Un-cancel in Stripe
  await this.stripe.subscriptions.update(sub.stripeSubscriptionId, {
    cancel_at_period_end: false,
  });

  await this.prisma.db.subscription.update({
    where: { id: sub.id },
    data: {
      cancelAtPeriodEnd: false,
      canceledAt: null,
    },
  });

  this.eventEmitter.emit('subscription.reactivated', { organizationId: orgId });

  return this.getActiveSubscription(orgId)!;
}
```

---

## 12. Dunning — Failed Payment Recovery

### Dunning Strategy

```
┌──────────────────────────────────────────────────────────────────────┐
│  DUNNING TIMELINE                                                    │
│                                                                      │
│  DAY 0: Payment fails                                                │
│  ├─ Stripe: subscription.status → "past_due"                       │
│  ├─ Our webhook: update local sub to PAST_DUE                      │
│  ├─ Email to OWNER: "Payment failed. Update your card."            │
│  ├─ Dashboard banner: "Payment failed — update your payment method" │
│  └─ Org keeps FULL plan access (grace period starts)               │
│                                                                      │
│  DAY 3: Stripe automatic retry #1                                   │
│  ├─ If succeeds: subscription.status → "active" → all clear       │
│  └─ If fails: email reminder #2                                    │
│                                                                      │
│  DAY 5: Stripe automatic retry #2                                   │
│  ├─ If succeeds: → "active"                                       │
│  └─ If fails: email reminder #3 (urgent tone)                     │
│                                                                      │
│  DAY 7: Stripe automatic retry #3                                   │
│  ├─ If succeeds: → "active"                                       │
│  └─ If fails: email final warning                                  │
│                                                                      │
│  DAY 14: Grace period ends                                          │
│  ├─ Our scheduled job: suspend the org                              │
│  ├─ OrgLifecycleService.suspend(orgId, 'payment_failure')           │
│  ├─ Org status: ACTIVE → SUSPENDED                                 │
│  ├─ All access: read-only                                          │
│  └─ Email: "Your org is suspended. Update payment to restore."     │
│                                                                      │
│  DAY 28: Stripe marks subscription as "unpaid" (all retries fail)  │
│  ├─ Our webhook: update local sub to UNPAID                        │
│  └─ Email: "Last chance — update payment or your plan will cancel" │
│                                                                      │
│  DAY 35: Auto-cancel                                                │
│  ├─ Our scheduled job: cancel the subscription                      │
│  ├─ Org plan → FREE                                                │
│  ├─ Sub status → CANCELED                                          │
│  └─ Email: "Your subscription has been canceled."                  │
│                                                                      │
│  STRIPE SETTINGS (configure in Stripe Dashboard → Billing):         │
│  ├─ Smart Retries: enabled (Stripe ML picks optimal retry times)   │
│  ├─ Retry schedule: 3 retries over 7 days                         │
│  ├─ After all retries: mark as "unpaid" (not "canceled")          │
│  ├─ Send dunning emails: Stripe handles basic emails               │
│  └─ We send ADDITIONAL custom emails for better UX                 │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 13. Invoice Management

### Invoice Sync from Stripe

```typescript
// src/billing/services/invoice-sync.service.ts

@Injectable()
export class InvoiceSyncService {
  constructor(private readonly prisma: PrismaService) {}

  async syncInvoice(stripeInvoice: Stripe.Invoice): Promise<Invoice> {
    const orgId = stripeInvoice.metadata?.org_id;
    if (!orgId) throw new Error('Invoice missing org_id metadata');

    // Find local subscription
    const sub = stripeInvoice.subscription
      ? await this.prisma.db.subscription.findUnique({
          where: { stripeSubscriptionId: stripeInvoice.subscription as string },
        })
      : null;

    const data = {
      organizationId: orgId,
      subscriptionId: sub?.id ?? null,
      stripeInvoiceId: stripeInvoice.id,
      number: stripeInvoice.number,
      status: this.mapInvoiceStatus(stripeInvoice.status),
      currency: stripeInvoice.currency,
      subtotal: stripeInvoice.subtotal,
      tax: stripeInvoice.tax ?? 0,
      total: stripeInvoice.total,
      amountPaid: stripeInvoice.amount_paid,
      amountDue: stripeInvoice.amount_due,
      periodStart: new Date(stripeInvoice.period_start * 1000),
      periodEnd: new Date(stripeInvoice.period_end * 1000),
      dueDate: stripeInvoice.due_date
        ? new Date(stripeInvoice.due_date * 1000)
        : null,
      paidAt: stripeInvoice.status_transitions?.paid_at
        ? new Date(stripeInvoice.status_transitions.paid_at * 1000)
        : null,
      hostedInvoiceUrl: stripeInvoice.hosted_invoice_url,
      invoicePdf: stripeInvoice.invoice_pdf,
    };

    return this.prisma.db.invoice.upsert({
      where: { stripeInvoiceId: stripeInvoice.id },
      update: data,
      create: data,
    });
  }

  private mapInvoiceStatus(status: string | null): InvoiceStatus {
    switch (status) {
      case 'draft':          return 'DRAFT';
      case 'open':           return 'OPEN';
      case 'paid':           return 'PAID';
      case 'void':           return 'VOID';
      case 'uncollectible':  return 'UNCOLLECTIBLE';
      default:               return 'DRAFT';
    }
  }
}
```

### Invoice List API

```typescript
// src/billing/controllers/invoice.controller.ts

@Controller('admin/billing/invoices')
@UseGuards(AuthGuard)
export class InvoiceController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Roles('ADMIN', 'OWNER')
  async listInvoices(
    @Query('limit') limit?: number,
    @Query('offset') offset?: number,
  ): Promise<PaginatedResponse<Invoice>> {
    const orgId = requireOrganizationId();

    const [invoices, total] = await Promise.all([
      this.prisma.db.invoice.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
        take: limit ?? 25,
        skip: offset ?? 0,
      }),
      this.prisma.db.invoice.count({ where: { organizationId: orgId } }),
    ]);

    return { data: invoices, total, limit: limit ?? 25, offset: offset ?? 0 };
  }

  @Get(':id')
  @Roles('ADMIN', 'OWNER')
  async getInvoice(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Invoice> {
    const orgId = requireOrganizationId();
    const invoice = await this.prisma.db.invoice.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!invoice) throw new NotFoundException('Invoice not found.');
    return invoice;
  }
}
```

---

## 14. Payment Method Management

### Payment Method Service

```typescript
// src/billing/services/payment-method.service.ts

@Injectable()
export class PaymentMethodService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: Stripe,
    private readonly stripeCatalogSync: StripeCatalogSyncService,
  ) {}

  async createSetupIntent(orgId: string): Promise<{ clientSecret: string }> {
    const customerId = await this.stripeCatalogSync.ensureCustomer(orgId);

    const setupIntent = await this.stripe.setupIntents.create({
      customer: customerId,
      payment_method_types: ['card'],
      metadata: { org_id: orgId },
    });

    return { clientSecret: setupIntent.client_secret! };
  }

  async listPaymentMethods(orgId: string): Promise<PaymentMethod[]> {
    return this.prisma.db.paymentMethod.findMany({
      where: { organizationId: orgId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async syncPaymentMethod(
    stripePaymentMethod: Stripe.PaymentMethod,
    orgId: string,
  ): Promise<PaymentMethod> {
    const data = {
      organizationId: orgId,
      stripePaymentMethodId: stripePaymentMethod.id,
      type: stripePaymentMethod.type,
      cardBrand: stripePaymentMethod.card?.brand ?? null,
      cardLast4: stripePaymentMethod.card?.last4 ?? null,
      cardExpMonth: stripePaymentMethod.card?.exp_month ?? null,
      cardExpYear: stripePaymentMethod.card?.exp_year ?? null,
    };

    return this.prisma.db.paymentMethod.upsert({
      where: { stripePaymentMethodId: stripePaymentMethod.id },
      update: data,
      create: data,
    });
  }

  async setDefault(orgId: string, paymentMethodId: string): Promise<void> {
    const pm = await this.prisma.db.paymentMethod.findFirst({
      where: { id: paymentMethodId, organizationId: orgId },
    });
    if (!pm) throw new NotFoundException('Payment method not found.');

    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { stripeCustomerId: true },
    });

    // Set as default in Stripe
    await this.stripe.customers.update(org!.stripeCustomerId!, {
      invoice_settings: {
        default_payment_method: pm.stripePaymentMethodId,
      },
    });

    // Update local records
    await this.prisma.db.$transaction([
      this.prisma.db.paymentMethod.updateMany({
        where: { organizationId: orgId },
        data: { isDefault: false },
      }),
      this.prisma.db.paymentMethod.update({
        where: { id: paymentMethodId },
        data: { isDefault: true },
      }),
    ]);
  }

  async detach(orgId: string, paymentMethodId: string): Promise<void> {
    const pm = await this.prisma.db.paymentMethod.findFirst({
      where: { id: paymentMethodId, organizationId: orgId },
    });
    if (!pm) throw new NotFoundException('Payment method not found.');

    if (pm.isDefault) {
      throw new BadRequestException(
        'Cannot remove the default payment method. Set another as default first.',
      );
    }

    // Detach from Stripe
    await this.stripe.paymentMethods.detach(pm.stripePaymentMethodId);

    // Delete local record
    await this.prisma.db.paymentMethod.delete({ where: { id: paymentMethodId } });
  }
}
```

---

## 15. Billing Portal — Stripe Customer Portal

### Stripe Customer Portal Session

```typescript
// src/billing/services/billing-portal.service.ts

@Injectable()
export class BillingPortalService {
  constructor(
    private readonly stripe: Stripe,
    private readonly stripeCatalogSync: StripeCatalogSyncService,
  ) {}

  async createPortalSession(orgId: string): Promise<{ url: string }> {
    const customerId = await this.stripeCatalogSync.ensureCustomer(orgId);

    const session = await this.stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${process.env.FRONTEND_URL}/settings/billing`,
    });

    return { url: session.url };
  }
}
```

### Portal Configuration

```
STRIPE CUSTOMER PORTAL CONFIGURATION:
(Set in Stripe Dashboard → Settings → Billing → Customer portal)

FEATURES ENABLED:
├─ Invoice history: ✅ (view and download past invoices)
├─ Update payment method: ✅
├─ Cancel subscription: ❌ (we handle this in our app for better UX)
├─ Switch plans: ❌ (we handle this — our proration logic is specific)
├─ Update billing address: ✅
├─ Update tax ID (VAT/GST): ✅
└─ Promo codes: ✅ (at renewal)

WHY WE DISABLE CANCEL/SWITCH IN PORTAL:
├─ Our cancel flow includes downgrade checks, warnings, confirmations
├─ Our switch flow has upgrade/downgrade-specific logic
├─ Portal cancel/switch would bypass our business rules
├─ We use the portal for invoices, payment methods, and address only
└─ All plan changes go through our API
```

---

## 16. Subscription → OrgPlan Sync — The Bridge

### The Sync Logic

```
THIS IS THE MOST CRITICAL PIECE OF THE BILLING SYSTEM.

It connects Stripe subscription status to our OrgPlan enum,
which drives all feature flags, quotas, and rate limits.

SYNC TRIGGERS (all via Stripe webhooks — handled in Module 4):

customer.subscription.created       → createLocalSubscription()
customer.subscription.updated       → updateLocalSubscription()
customer.subscription.deleted       → handleSubscriptionEnded()
customer.subscription.trial_will_end → sendTrialEndingNotification()
invoice.paid                         → syncInvoice() + confirm active
invoice.payment_failed               → handlePaymentFailed()
invoice.finalized                    → syncInvoice()

SYNC FUNCTION (called by webhook handler):
```

```typescript
// src/billing/services/subscription-sync.service.ts

@Injectable()
export class SubscriptionSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly featureFlagService: FeatureFlagService,
    private readonly orgLifecycleService: OrgLifecycleService,
    private readonly redis: RedisService,
    private readonly emailService: EmailService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async syncFromStripe(stripeSubscription: Stripe.Subscription): Promise<void> {
    const orgId = stripeSubscription.metadata.org_id;
    if (!orgId) throw new Error('Subscription missing org_id metadata');

    const status = this.mapStripeStatus(stripeSubscription.status);
    const stripePriceId = stripeSubscription.items.data[0]?.price.id;

    // Find our local price
    const price = await this.prisma.db.billingPrice.findUnique({
      where: { stripePriceId },
      include: { product: true },
    });

    if (!price) {
      throw new Error(`No local price for Stripe price ${stripePriceId}`);
    }

    // Upsert local subscription
    await this.prisma.db.subscription.upsert({
      where: { stripeSubscriptionId: stripeSubscription.id },
      update: {
        status,
        priceId: price.id,
        productId: price.productId,
        currentPeriodStart: new Date(stripeSubscription.current_period_start * 1000),
        currentPeriodEnd: new Date(stripeSubscription.current_period_end * 1000),
        trialStart: stripeSubscription.trial_start
          ? new Date(stripeSubscription.trial_start * 1000) : null,
        trialEnd: stripeSubscription.trial_end
          ? new Date(stripeSubscription.trial_end * 1000) : null,
        cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
        canceledAt: stripeSubscription.canceled_at
          ? new Date(stripeSubscription.canceled_at * 1000) : null,
        endedAt: stripeSubscription.ended_at
          ? new Date(stripeSubscription.ended_at * 1000) : null,
      },
      create: {
        organizationId: orgId,
        stripeSubscriptionId: stripeSubscription.id,
        stripeCustomerId: stripeSubscription.customer as string,
        status,
        priceId: price.id,
        productId: price.productId,
        currentPeriodStart: new Date(stripeSubscription.current_period_start * 1000),
        currentPeriodEnd: new Date(stripeSubscription.current_period_end * 1000),
        trialStart: stripeSubscription.trial_start
          ? new Date(stripeSubscription.trial_start * 1000) : null,
        trialEnd: stripeSubscription.trial_end
          ? new Date(stripeSubscription.trial_end * 1000) : null,
        cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
      },
    });

    // Sync OrgPlan based on subscription status
    await this.syncOrgPlan(orgId, status, price.product.orgPlan);
  }

  private async syncOrgPlan(
    orgId: string,
    subStatus: SubscriptionStatus,
    productPlan: OrgPlan,
  ): Promise<void> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { plan: true, status: true },
    });
    if (!org) return;

    let newPlan: OrgPlan;
    let newOrgStatus: OrgStatus | null = null;

    switch (subStatus) {
      case 'TRIALING':
      case 'ACTIVE':
        newPlan = productPlan;
        if (org.status === 'SUSPENDED') {
          newOrgStatus = 'ACTIVE'; // reactivate if was suspended
        }
        break;

      case 'PAST_DUE':
        newPlan = productPlan; // keep plan during grace period
        break;

      case 'UNPAID':
        newPlan = productPlan; // keep plan but org gets suspended
        if (org.status === 'ACTIVE') {
          await this.orgLifecycleService.suspend(orgId, 'payment_failure', 'system');
        }
        break;

      case 'CANCELED':
        newPlan = 'FREE';
        if (org.status === 'SUSPENDED') {
          newOrgStatus = 'ACTIVE'; // un-suspend when downgraded to free
        }
        break;

      default:
        return;
    }

    // Update plan
    if (org.plan !== newPlan) {
      await this.prisma.db.organization.update({
        where: { id: orgId },
        data: { plan: newPlan },
      });

      await this.featureFlagService.invalidateCache(orgId);
      await this.redis.del(`org:${orgId}`);

      this.eventEmitter.emit('org.plan_changed', {
        organizationId: orgId,
        oldPlan: org.plan,
        newPlan,
        trigger: 'subscription_sync',
      });
    }

    // Update org status if needed
    if (newOrgStatus && org.status !== newOrgStatus) {
      if (newOrgStatus === 'ACTIVE') {
        await this.orgLifecycleService.reactivate(orgId, 'system');
      }
    }
  }

  private mapStripeStatus(status: Stripe.Subscription.Status): SubscriptionStatus {
    switch (status) {
      case 'trialing':   return 'TRIALING';
      case 'active':     return 'ACTIVE';
      case 'past_due':   return 'PAST_DUE';
      case 'unpaid':     return 'UNPAID';
      case 'canceled':   return 'CANCELED';
      case 'paused':     return 'PAUSED';
      default:           return 'CANCELED';
    }
  }
}
```

---

## 17. Free Tier — No Subscription Required

```
FREE TIER RULES (unchanged from Module 1):
├─ No Subscription record exists
├─ No Stripe Customer exists (created on first upgrade)
├─ org.plan = 'FREE' is the default
├─ All feature flags and quotas from PLAN_FEATURE_MATRIX['FREE']
├─ When a paid subscription is canceled → org reverts to FREE
└─ When a trial ends without payment → org reverts to FREE

DETECTING FREE vs PAID:
├─ org.plan === 'FREE' AND no active Subscription → genuinely free
├─ org.plan === 'FREE' AND has a CANCELED Subscription → was paid, now free
└─ The distinction matters for "re-subscribe" vs "first subscription" UX
```

---

## 18. Enterprise Subscription — Custom Handling

```
ENTERPRISE SUBSCRIPTIONS ARE DIFFERENT:
├─ Created by platform admin (not self-serve)
├─ Custom BillingPrice per org (from Module 1, Section 16)
├─ Custom quotas via TenantQuotaOverride (from MT Module 5)
├─ Custom features via TenantFeatureOverride (from MT Module 5)
├─ Contract-based (annual, with custom terms)
├─ Invoice-based payment (not card — Stripe sends invoice, customer pays via wire/ACH)
├─ Manual renewal negotiation (not auto-renewal)
└─ Dedicated account manager

IMPLEMENTATION:
├─ Same Subscription model, but:
│  ├─ price links to a custom BillingPrice for this org
│  ├─ Stripe Subscription with collection_method: 'send_invoice'
│  ├─ days_until_due: 30 (net-30 payment terms)
│  └─ No automatic payment — invoice sent, customer pays manually
└─ Platform admin endpoint: POST /platform/subscriptions/create-enterprise
```

---

## 19. Subscription Service — Complete Implementation

```typescript
// src/billing/services/subscription.service.ts

@Injectable()
export class SubscriptionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject('STRIPE_CLIENT') private readonly stripe: Stripe,
    private readonly stripeCatalogSync: StripeCatalogSyncService,
    private readonly featureFlagService: FeatureFlagService,
    private readonly quotaService: QuotaService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async getActiveSubscription(orgId: string): Promise<SubscriptionWithRelations | null> {
    return this.prisma.db.subscription.findUnique({
      where: { organizationId: orgId },
      include: { price: true, product: true },
    });
  }

  async getSubscriptionStatus(orgId: string): Promise<SubscriptionStatusResponse> {
    const sub = await this.getActiveSubscription(orgId);
    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { plan: true, stripeCustomerId: true },
    });

    if (!sub) {
      return {
        hasSubscription: false,
        plan: org!.plan,
        status: null,
        isTrial: false,
        cancelAtPeriodEnd: false,
        currentPeriodEnd: null,
        trialEnd: null,
      };
    }

    return {
      hasSubscription: true,
      plan: org!.plan,
      status: sub.status,
      isTrial: sub.status === 'TRIALING',
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      currentPeriodEnd: sub.currentPeriodEnd,
      trialEnd: sub.trialEnd,
      trialDaysRemaining: sub.trialEnd
        ? Math.max(0, Math.ceil((sub.trialEnd.getTime() - Date.now()) / 86400000))
        : null,
      price: {
        amount: sub.price.unitAmount,
        currency: sub.price.currency,
        interval: sub.price.interval,
      },
    };
  }

  async create(dto: CreateSubscriptionDto): Promise<Subscription> {
    const orgId = requireOrganizationId();

    // Validate no existing active subscription
    const existing = await this.getActiveSubscription(orgId);
    if (existing && !['CANCELED'].includes(existing.status)) {
      throw new ConflictException('Organization already has an active subscription.');
    }

    // Find price
    const price = await this.prisma.db.billingPrice.findUnique({
      where: { id: dto.priceId },
      include: { product: true },
    });
    if (!price?.stripePriceId) throw new BadRequestException('Invalid price.');
    if (price.product.orgPlan === 'FREE') {
      throw new BadRequestException('Cannot create subscription for free plan.');
    }

    // Ensure Stripe customer
    const customerId = await this.stripeCatalogSync.ensureCustomer(orgId);

    // Check trial eligibility
    const canTrial = dto.withTrial !== false && await this.canTrial(orgId, price.productId);
    const trialDays = canTrial ? price.product.trialDays : undefined;

    // Create Stripe subscription
    const stripeParams: Stripe.SubscriptionCreateParams = {
      customer: customerId,
      items: [{ price: price.stripePriceId }],
      payment_behavior: trialDays ? 'default_incomplete' : 'default_incomplete',
      payment_settings: {
        save_default_payment_method: 'on_subscription',
      },
      automatic_tax: { enabled: true },
      metadata: {
        org_id: orgId,
        internal_price_id: price.id,
        org_plan: price.product.orgPlan,
      },
      expand: ['latest_invoice.payment_intent'],
    };

    if (trialDays) {
      stripeParams.trial_period_days = trialDays;
    }

    if (dto.couponCode) {
      const coupon = await this.prisma.db.billingCoupon.findUnique({
        where: { code: dto.couponCode.toUpperCase() },
      });
      if (coupon?.stripeCouponId) {
        stripeParams.coupon = coupon.stripeCouponId;
      }
    }

    const stripeSub = await this.stripe.subscriptions.create(stripeParams);

    // Create local record
    const subscription = await this.prisma.db.subscription.create({
      data: {
        organizationId: orgId,
        stripeSubscriptionId: stripeSub.id,
        stripeCustomerId: customerId,
        status: trialDays ? 'TRIALING' : 'ACTIVE',
        priceId: price.id,
        productId: price.productId,
        currentPeriodStart: new Date(stripeSub.current_period_start * 1000),
        currentPeriodEnd: new Date(stripeSub.current_period_end * 1000),
        trialStart: stripeSub.trial_start
          ? new Date(stripeSub.trial_start * 1000) : null,
        trialEnd: stripeSub.trial_end
          ? new Date(stripeSub.trial_end * 1000) : null,
      },
    });

    // Update org plan
    await this.prisma.db.organization.update({
      where: { id: orgId },
      data: { plan: price.product.orgPlan },
    });
    await this.featureFlagService.invalidateCache(orgId);
    await this.redis.del(`org:${orgId}`);

    this.eventEmitter.emit('subscription.created', {
      organizationId: orgId,
      plan: price.product.orgPlan,
      isTrial: !!trialDays,
    });

    return subscription;
  }

  // upgrade(), downgrade(), changeInterval(), cancel(), reactivateSubscription()
  // → defined in Sections 6, 7, 9, 10, 11 above
}
```

---

## 20. Subscription Controller — API Layer

```typescript
// src/billing/controllers/subscription.controller.ts

@Controller('admin/billing/subscription')
@UseGuards(AuthGuard)
export class SubscriptionController {
  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly paymentMethodService: PaymentMethodService,
    private readonly billingPortalService: BillingPortalService,
  ) {}

  @Get()
  @Roles('ADMIN', 'OWNER')
  async getStatus(): Promise<SubscriptionStatusResponse> {
    return this.subscriptionService.getSubscriptionStatus(requireOrganizationId());
  }

  @Post()
  @Roles('OWNER')
  async create(@Body() dto: CreateSubscriptionDto): Promise<Subscription> {
    return this.subscriptionService.create(dto);
  }

  @Post('upgrade')
  @Roles('OWNER')
  async upgrade(@Body() dto: ChangePlanDto): Promise<Subscription> {
    return this.subscriptionService.upgrade(requireOrganizationId(), dto.priceId);
  }

  @Post('downgrade')
  @Roles('OWNER')
  async downgrade(@Body() dto: ChangePlanDto): Promise<DowngradeResult> {
    return this.subscriptionService.downgrade(requireOrganizationId(), dto.priceId);
  }

  @Post('change-interval')
  @Roles('OWNER')
  async changeInterval(@Body() dto: ChangeIntervalDto): Promise<Subscription> {
    return this.subscriptionService.changeInterval(requireOrganizationId(), dto.interval);
  }

  @Post('cancel')
  @Roles('OWNER')
  async cancel(@Body() dto: CancelSubscriptionDto): Promise<CancelResult> {
    return this.subscriptionService.cancel(requireOrganizationId(), dto.immediate ?? false);
  }

  @Post('reactivate')
  @Roles('OWNER')
  async reactivate(): Promise<Subscription> {
    return this.subscriptionService.reactivateSubscription(requireOrganizationId());
  }

  @Post('portal')
  @Roles('ADMIN', 'OWNER')
  async createPortalSession(): Promise<{ url: string }> {
    return this.billingPortalService.createPortalSession(requireOrganizationId());
  }
}

// src/billing/controllers/payment-method.controller.ts

@Controller('admin/billing/payment-methods')
@UseGuards(AuthGuard)
export class PaymentMethodController {
  constructor(private readonly paymentMethodService: PaymentMethodService) {}

  @Get()
  @Roles('ADMIN', 'OWNER')
  async list(): Promise<PaymentMethod[]> {
    return this.paymentMethodService.listPaymentMethods(requireOrganizationId());
  }

  @Post('setup-intent')
  @Roles('OWNER')
  async createSetupIntent(): Promise<{ clientSecret: string }> {
    return this.paymentMethodService.createSetupIntent(requireOrganizationId());
  }

  @Post(':id/default')
  @Roles('OWNER')
  async setDefault(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.paymentMethodService.setDefault(requireOrganizationId(), id);
  }

  @Delete(':id')
  @Roles('OWNER')
  async detach(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.paymentMethodService.detach(requireOrganizationId(), id);
  }
}
```

---

## 21. Background Jobs

### Job Schedule

```
RECURRING JOBS:

1. Trial Ending Reminder — Daily
   ├─ Queue: billing-notifications
   ├─ Schedule: every day at 10:00 UTC
   ├─ Action: find subscriptions with trialEnd within 3 days
   ├─ Send email: "Your trial ends in X days. Add a payment method."
   └─ Deduplicated: one email per trial per day

2. Past-Due Suspension — Daily
   ├─ Queue: billing-enforcement
   ├─ Schedule: every day at 02:00 UTC
   ├─ Action: find subscriptions PAST_DUE for >14 days
   ├─ Suspend the org via OrgLifecycleService
   └─ Send email: "Your org is suspended due to payment failure."

3. Unpaid Auto-Cancel — Daily
   ├─ Queue: billing-enforcement
   ├─ Schedule: every day at 03:00 UTC
   ├─ Action: find subscriptions UNPAID for >30 days
   ├─ Cancel the subscription
   ├─ Downgrade org to FREE
   └─ Send email: "Your subscription has been canceled."

4. Subscription Period Sync — Hourly
   ├─ Queue: billing-sync
   ├─ Schedule: every hour at :30
   ├─ Action: reconcile local sub periods with Stripe
   └─ Catches any missed webhook events
```

```typescript
// src/billing/jobs/billing-cron.service.ts

@Injectable()
export class BillingCronService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionService: SubscriptionService,
    private readonly orgLifecycleService: OrgLifecycleService,
    private readonly emailService: EmailService,
  ) {}

  @Cron('0 10 * * *') // Daily at 10:00 UTC
  async sendTrialEndingReminders(): Promise<void> {
    const threeDaysFromNow = new Date(Date.now() + 3 * 86400000);

    const expiringTrials = await this.prisma.db.subscription.findMany({
      where: {
        status: 'TRIALING',
        trialEnd: { lte: threeDaysFromNow, gt: new Date() },
      },
      include: {
        organization: {
          include: {
            memberships: {
              where: { role: 'OWNER' },
              include: { user: { select: { email: true, name: true } } },
            },
          },
        },
        product: true,
      },
    });

    for (const sub of expiringTrials) {
      const owner = sub.organization.memberships[0]?.user;
      if (!owner) continue;

      const daysLeft = Math.ceil((sub.trialEnd!.getTime() - Date.now()) / 86400000);

      await this.emailService.send({
        to: owner.email,
        template: 'trial-ending',
        data: {
          userName: owner.name,
          planName: sub.product.name,
          daysLeft,
          addPaymentUrl: `${process.env.FRONTEND_URL}/settings/billing/payment`,
        },
      });
    }
  }

  @Cron('0 2 * * *') // Daily at 02:00 UTC
  async suspendPastDueOrgs(): Promise<void> {
    const fourteenDaysAgo = new Date(Date.now() - 14 * 86400000);

    const pastDueSubs = await this.prisma.db.subscription.findMany({
      where: {
        status: 'PAST_DUE',
        updatedAt: { lte: fourteenDaysAgo },
      },
      include: { organization: { select: { id: true, status: true } } },
    });

    for (const sub of pastDueSubs) {
      if (sub.organization.status === 'ACTIVE') {
        await this.orgLifecycleService.suspend(
          sub.organization.id,
          'payment_failure',
          'system',
        );
      }
    }
  }

  @Cron('0 3 * * *') // Daily at 03:00 UTC
  async cancelUnpaidSubscriptions(): Promise<void> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);

    const unpaidSubs = await this.prisma.db.subscription.findMany({
      where: {
        status: 'UNPAID',
        updatedAt: { lte: thirtyDaysAgo },
      },
    });

    for (const sub of unpaidSubs) {
      await this.subscriptionService.cancel(sub.organizationId, true);
    }
  }
}
```

---

## 22. API Endpoints — Complete Route Map

### Authenticated Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | `/admin/billing/subscription` | ADMIN+ | Get subscription status |
| POST | `/admin/billing/subscription` | OWNER | Create subscription (start trial or pay) |
| POST | `/admin/billing/subscription/upgrade` | OWNER | Upgrade plan (immediate) |
| POST | `/admin/billing/subscription/downgrade` | OWNER | Downgrade plan (at period end) |
| POST | `/admin/billing/subscription/change-interval` | OWNER | Switch monthly ↔ annual |
| POST | `/admin/billing/subscription/cancel` | OWNER | Cancel subscription |
| POST | `/admin/billing/subscription/reactivate` | OWNER | Undo pending cancellation |
| POST | `/admin/billing/subscription/portal` | ADMIN+ | Create Stripe portal session |
| GET | `/admin/billing/invoices` | ADMIN+ | List invoices |
| GET | `/admin/billing/invoices/:id` | ADMIN+ | Get invoice detail |
| GET | `/admin/billing/payment-methods` | ADMIN+ | List payment methods |
| POST | `/admin/billing/payment-methods/setup-intent` | OWNER | Create SetupIntent for adding card |
| POST | `/admin/billing/payment-methods/:id/default` | OWNER | Set default payment method |
| DELETE | `/admin/billing/payment-methods/:id` | OWNER | Remove payment method |

### Platform Admin Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/platform/subscriptions/create-enterprise` | Create enterprise subscription |
| GET | `/platform/subscriptions/:orgId` | Get subscription for any org |
| POST | `/platform/subscriptions/:orgId/cancel` | Force cancel any org |
| GET | `/platform/billing/revenue` | Revenue metrics |

---

## 23. NestJS Module Architecture

### Module Structure

```
src/billing/
├── billing.module.ts                    # Updated from Module 1
├── controllers/
│   ├── pricing.controller.ts            # (from Module 1)
│   ├── enterprise.controller.ts         # (from Module 1)
│   ├── catalog-admin.controller.ts      # (from Module 1)
│   ├── subscription.controller.ts       # NEW
│   ├── invoice.controller.ts            # NEW
│   └── payment-method.controller.ts     # NEW
├── services/
│   ├── catalog.service.ts               # (from Module 1)
│   ├── stripe-catalog-sync.service.ts   # (from Module 1)
│   ├── entitlement.service.ts           # (from Module 1)
│   ├── coupon.service.ts                # (from Module 1)
│   ├── price-change.service.ts          # (from Module 1)
│   ├── subscription.service.ts          # NEW — core subscription logic
│   ├── subscription-sync.service.ts     # NEW — Stripe→local sync
│   ├── invoice-sync.service.ts          # NEW — Stripe invoice→local
│   ├── payment-method.service.ts        # NEW — card management
│   └── billing-portal.service.ts        # NEW — Stripe portal
├── jobs/
│   └── billing-cron.service.ts          # NEW — trial reminders, dunning
├── dto/
│   ├── create-subscription.dto.ts       # NEW
│   ├── change-plan.dto.ts               # NEW
│   ├── change-interval.dto.ts           # NEW
│   └── cancel-subscription.dto.ts       # NEW
└── listeners/
    └── subscription-audit.listener.ts   # NEW — event → audit log
```

### Updated Module Registration

```typescript
// src/billing/billing.module.ts — additions for Module 2

@Module({
  imports: [
    BullModule.registerQueue(
      { name: 'stripe-sync' },
      { name: 'billing-notifications' },
      { name: 'billing-enforcement' },
    ),
    ScheduleModule.forRoot(),
    DatabaseModule,
    TenantModule,
    FeaturesModule, // for cache invalidation
    EmailModule,
    RedisModule,
  ],
  controllers: [
    // Module 1
    PricingController, CatalogAdminController, EnterpriseController,
    BillingEntitlementsController,
    // Module 2
    SubscriptionController, InvoiceController, PaymentMethodController,
  ],
  providers: [
    // Module 1
    CatalogService, StripeCatalogSyncService, EntitlementService,
    CouponService, PriceChangeService, CatalogAuditListener,
    // Module 2
    SubscriptionService, SubscriptionSyncService, InvoiceSyncService,
    PaymentMethodService, BillingPortalService, BillingCronService,
    SubscriptionAuditListener,
    // Shared
    { provide: 'STRIPE_CLIENT', useFactory: () => new Stripe(process.env.STRIPE_SECRET_KEY!, {
        apiVersion: '2025-04-30.basil', typescript: true, maxNetworkRetries: 3,
      }),
    },
  ],
  exports: [
    CatalogService, EntitlementService, SubscriptionService,
    SubscriptionSyncService, InvoiceSyncService, PaymentMethodService,
    'STRIPE_CLIENT',
  ],
})
export class BillingModule {}
```

---

## 24. Frontend — Billing Dashboard

### Billing Settings Page

```tsx
// Frontend: src/pages/settings/BillingPage.tsx

function BillingPage() {
  const [status, setStatus] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);

  useEffect(() => {
    Promise.all([
      fetch('/api/admin/billing/subscription').then(r => r.json()),
      fetch('/api/admin/billing/invoices?limit=10').then(r => r.json()),
      fetch('/api/admin/billing/payment-methods').then(r => r.json()),
    ]).then(([sub, inv, pm]) => {
      setStatus(sub);
      setInvoices(inv.data);
      setPaymentMethods(pm);
    });
  }, []);

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {/* Current Plan Card */}
      <Card title="Current Plan">
        <Descriptions>
          <Descriptions.Item label="Plan">{status?.plan}</Descriptions.Item>
          <Descriptions.Item label="Status">
            <SubscriptionStatusBadge status={status?.status} />
          </Descriptions.Item>
          {status?.isTrial && (
            <Descriptions.Item label="Trial Ends">
              {status.trialDaysRemaining} days remaining
            </Descriptions.Item>
          )}
          {status?.price && (
            <Descriptions.Item label="Price">
              {formatCurrency(status.price.amount, status.price.currency)}
              /{status.price.interval === 'MONTH' ? 'mo' : 'yr'}
            </Descriptions.Item>
          )}
          {status?.cancelAtPeriodEnd && (
            <Descriptions.Item label="Cancels On">
              <Tag color="red">
                {formatDate(status.currentPeriodEnd)}
              </Tag>
            </Descriptions.Item>
          )}
        </Descriptions>
        <Space style={{ marginTop: 16 }}>
          <Button type="primary" href="/settings/billing/change-plan">
            Change Plan
          </Button>
          {status?.cancelAtPeriodEnd ? (
            <Button onClick={handleReactivate}>Undo Cancellation</Button>
          ) : status?.hasSubscription ? (
            <Button danger onClick={handleCancel}>Cancel Subscription</Button>
          ) : null}
        </Space>
      </Card>

      {/* Payment Methods */}
      <Card title="Payment Methods">
        <List
          dataSource={paymentMethods}
          renderItem={pm => (
            <List.Item
              actions={[
                pm.isDefault
                  ? <Tag color="blue">Default</Tag>
                  : <Button size="small" onClick={() => setDefault(pm.id)}>
                      Set Default
                    </Button>,
                !pm.isDefault && (
                  <Button size="small" danger onClick={() => removePM(pm.id)}>
                    Remove
                  </Button>
                ),
              ]}
            >
              <List.Item.Meta
                title={`${pm.cardBrand?.toUpperCase()} •••• ${pm.cardLast4}`}
                description={`Expires ${pm.cardExpMonth}/${pm.cardExpYear}`}
              />
            </List.Item>
          )}
        />
        <Button onClick={addPaymentMethod} style={{ marginTop: 8 }}>
          Add Payment Method
        </Button>
      </Card>

      {/* Invoice History */}
      <Card title="Invoice History">
        <Table
          dataSource={invoices}
          columns={[
            { title: 'Date', dataIndex: 'createdAt', render: formatDate },
            { title: 'Amount', dataIndex: 'total',
              render: (v, r) => formatCurrency(v, r.currency) },
            { title: 'Status', dataIndex: 'status',
              render: s => <InvoiceStatusBadge status={s} /> },
            { title: '', render: (_, r) => (
              <Space>
                {r.hostedInvoiceUrl && <a href={r.hostedInvoiceUrl} target="_blank">View</a>}
                {r.invoicePdf && <a href={r.invoicePdf} target="_blank">PDF</a>}
              </Space>
            )},
          ]}
          pagination={false}
        />
        <Button onClick={openPortal} style={{ marginTop: 8 }}>
          Manage Billing in Stripe Portal
        </Button>
      </Card>
    </Space>
  );
}
```

---

## 25. Testing Strategy

### Test Categories

```
UNIT TESTS (~35 tests):
├─ SubscriptionService:
│  ├─ create: validates no duplicate, creates Stripe sub, updates org plan
│  ├─ create with trial: sets trial_period_days, status TRIALING
│  ├─ create without trial (already trialed): no trial_period_days
│  ├─ upgrade: validates higher plan, immediate proration, updates plan
│  ├─ downgrade: validates lower plan, deferred, records pending downgrade
│  ├─ changeInterval: monthly→annual is prorated, annual→monthly deferred
│  ├─ cancel at period end: sets cancelAtPeriodEnd, keeps current plan
│  ├─ cancel immediate: sets CANCELED, downgrades to FREE
│  ├─ reactivate: un-cancels, clears cancelAtPeriodEnd
│  └─ canTrial: returns false if product was trialed before
├─ SubscriptionSyncService:
│  ├─ syncFromStripe: creates local sub from Stripe data
│  ├─ syncOrgPlan: TRIALING/ACTIVE → sets product plan
│  ├─ syncOrgPlan: CANCELED → sets FREE
│  ├─ syncOrgPlan: UNPAID → suspends org
│  └─ maps all Stripe statuses correctly
├─ InvoiceSyncService:
│  ├─ syncInvoice: upserts from Stripe invoice object
│  └─ maps all invoice statuses correctly
├─ PaymentMethodService:
│  ├─ createSetupIntent: returns client secret
│  ├─ setDefault: updates Stripe customer + local records
│  ├─ detach: prevents removing default, detaches from Stripe
│  └─ syncPaymentMethod: creates local from Stripe PM object

INTEGRATION TESTS (~20 tests):
├─ Full subscription lifecycle: create → active → cancel → free
├─ Trial lifecycle: create trial → trial ends → active (card) or canceled (no card)
├─ Upgrade: starter → pro, verify proration, verify plan change
├─ Downgrade: pro → starter, verify deferred, verify plan at period end
├─ Interval change: monthly → annual, verify proration
├─ Cancel + reactivate: cancel at period end → reactivate → still active
├─ Dunning: past_due for 14 days → org suspended
├─ Invoice sync: Stripe invoice → local record with correct amounts
├─ Payment method: add → set default → remove old

E2E TESTS (~10 tests):
├─ Sign up → start trial → add card → trial converts → invoice paid
├─ Upgrade plan → verify features unlock immediately
├─ Downgrade plan → verify features retained until period end
├─ Cancel → verify access until period end → verify free after
├─ Payment failure → past_due banner → update card → payment succeeds
├─ Billing portal → opens Stripe portal → returns to our app
```

---

## 26. Security Considerations

```
SECURITY CHECKLIST:

□ All subscription mutations require OWNER role
□ Stripe webhook signature verified (Module 4)
□ stripeSubscriptionId is unique per org (prevents duplicate subs)
□ Payment method operations use Stripe SDK (PCI compliant — we never touch card numbers)
□ SetupIntent created server-side (client only gets clientSecret)
□ Stripe Customer Portal URL is session-based (expires, not reusable)
□ Invoice PDF URLs from Stripe are time-limited signed URLs
□ Cannot remove default payment method (must set another first)
□ Subscription create validates no existing active sub (prevents double-billing)
□ Trial abuse prevention: one trial per product per org
□ Downgrade checks warn about quota violations (prevent surprise feature loss)
□ Cancellation requires OWNER confirmation (not ADMIN)
□ Enterprise subscriptions are admin-only (not self-serve)
□ Stripe API key stored in environment variable, never logged
□ Local subscription status is reconciled hourly (catches missed webhooks)
□ Amount fields stored as integers in cents (no floating-point rounding)
```

---

## 27. Observability & Metrics

```
COUNTERS:
├─ subscription_created_total{plan, trial}          — new subscriptions
├─ subscription_upgraded_total{from_plan, to_plan}  — upgrades
├─ subscription_downgraded_total{from_plan, to_plan}— downgrades
├─ subscription_canceled_total{plan, immediate}     — cancellations
├─ subscription_reactivated_total                   — undo cancellations
├─ trial_converted_total{plan}                      — trial → paid
├─ trial_expired_total{plan}                        — trial → free (no card)
├─ payment_failed_total{plan}                       — invoice payment failures
├─ payment_succeeded_total{plan}                    — invoice payment successes
├─ dunning_suspension_total                         — orgs suspended for payment
├─ dunning_cancellation_total                       — orgs auto-canceled for non-payment

GAUGES:
├─ active_subscriptions_total{plan}                 — count by plan
├─ trialing_subscriptions_total{plan}               — count by plan
├─ past_due_subscriptions_total                     — total past due
├─ mrr_cents                                        — monthly recurring revenue

HISTOGRAMS:
├─ subscription_create_duration_seconds             — time to create sub
├─ stripe_api_duration_seconds{operation}           — Stripe API latency
```

---

## 28. Migration Path — Connecting Existing Orgs to Stripe

### Rollout Plan

```
PHASE 1: DEPLOY MODELS (no behavior change)
├─ Run Prisma migration: Subscription, Invoice, PaymentMethod tables
├─ Deploy subscription service (all endpoints exist but aren't called)
├─ Deploy billing cron jobs (no subs to process yet)
└─ NO changes to PlanService.changePlan() (still enum-only)

PHASE 2: NEW ORGS GET SUBSCRIPTIONS
├─ Update registration flow: new paid plan = create Stripe subscription
├─ New orgs on FREE: no subscription (unchanged)
├─ New orgs upgrading: go through subscription.create()
├─ Existing orgs: still use enum-only plan changes (unchanged)
└─ Test with new sign-ups only

PHASE 3: MIGRATE EXISTING PAID ORGS
├─ Script: for each org with plan != FREE:
│  a. Create Stripe Customer (ensureCustomer)
│  b. Contact org OWNER to add payment method (email campaign)
│  c. Create Stripe Subscription (matching current plan + billing cycle)
│  d. Create local Subscription record
│  e. Sync invoice history
├─ Grace period: 30 days for existing orgs to add payment methods
├─ After grace: orgs without payment are grandfathered (no charge)
│  until they make a plan change (then subscription required)
└─ This is a GRADUAL migration, not a big bang

PHASE 4: RETIRE ENUM-ONLY PLAN CHANGES
├─ PlanService.changePlan() → delegates to SubscriptionService
├─ All plan changes go through Stripe
├─ OrgPlan enum is now DERIVED from Subscription status
└─ Remove direct enum updates (except for admin overrides)
```

---

## 29. Execution Order

### Phase P1 — Schema & Core Service (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma migration: Subscription, Invoice, PaymentMethod | 2h | Module 1 |
| P1.2 | SubscriptionStatus, InvoiceStatus enums | 0.5h | — |
| P1.3 | SubscriptionService (create, getStatus, getActive) | 4h | P1.1 |
| P1.4 | SubscriptionSyncService (Stripe → local sync) | 3h | P1.1 |
| P1.5 | Trial eligibility check (canTrial) | 1h | P1.3 |
| P1.6 | Unit tests: subscription creation, sync, trial | 3h | P1.3-P1.5 |

### Phase P2 — Plan Changes (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | Upgrade flow (immediate, with proration) | 3h | P1.3 |
| P2.2 | Downgrade flow (deferred, no proration) | 3h | P1.3 |
| P2.3 | Interval change (monthly ↔ annual) | 2h | P1.3 |
| P2.4 | Integration tests: upgrade, downgrade, interval | 3h | P2.1-P2.3 |

### Phase P3 — Cancellation & Dunning (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | Cancel at period end + immediate cancel | 2.5h | P1.3 |
| P3.2 | Reactivation (undo pending cancel) | 1h | P3.1 |
| P3.3 | Dunning: past_due → suspend, unpaid → cancel jobs | 2.5h | P1.4 |
| P3.4 | Trial ending reminder job | 1.5h | P1.5 |
| P3.5 | Email templates: trial ending, payment failed, suspended, canceled | 2h | — |
| P3.6 | Integration tests: cancel, reactivate, dunning | 3h | P3.1-P3.4 |

### Phase P4 — Invoices & Payment Methods (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | InvoiceSyncService (Stripe invoice → local) | 2h | P1.1 |
| P4.2 | InvoiceController (list, get) | 1h | P4.1 |
| P4.3 | PaymentMethodService (setup intent, list, default, detach) | 3h | Module 1 |
| P4.4 | PaymentMethodController | 1h | P4.3 |
| P4.5 | BillingPortalService (Stripe Customer Portal) | 1h | Module 1 |
| P4.6 | Integration tests: invoices, payment methods, portal | 2.5h | P4.1-P4.5 |

### Phase P5 — API & Frontend (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | SubscriptionController (all endpoints) | 2h | P1.3, P2.1-P2.3, P3.1-P3.2 |
| P5.2 | DTOs: create, change plan, change interval, cancel | 1h | — |
| P5.3 | React BillingPage (plan status, payment methods, invoices) | 4h | P5.1 |
| P5.4 | React ChangePlanModal (upgrade/downgrade with comparison) | 2.5h | P5.3 |
| P5.5 | Subscription status badges (Ant Design) | 1h | P5.3 |

### Phase P6 — Hardening & Migration (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | Hourly reconciliation job (sync missed webhooks) | 1.5h | P1.4 |
| P6.2 | SubscriptionAuditListener (event → audit) | 1h | P1.3 |
| P6.3 | Prometheus metrics | 1.5h | All |
| P6.4 | Migration script: existing paid orgs → Stripe subscriptions | 3h | All |
| P6.5 | E2E tests: full lifecycle journey | 4h | All |
| P6.6 | BillingModule update + App module integration | 1h | All |

### Total Estimated Effort: ~72 hours (~9 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `stripe` | `^17.x` | Stripe SDK (subscriptions, invoices, payment methods, portal) | ✅ (from Module 1) |
| `@nestjs/schedule` | `^4.x` | Cron jobs (trial reminders, dunning, reconciliation) | ✅ (from MT Module 5) |
| `@nestjs/bullmq` | `^10.x` | Job queues (billing enforcement, notifications) | ✅ |
| `@nestjs/event-emitter` | `^2.x` | Event bus (subscription events → audit) | ✅ |

New npm dependencies: **0** (all already installed from prior modules).

---

> **Dependencies**: This module consumes the catalog from Module 1 (products, prices, Stripe sync, customer creation) and the org lifecycle from MT Module 4 (suspension on payment failure). It provides the subscription state that drives OrgPlan changes, which in turn drive all feature flags and quotas from MT Module 5.

> **Next Module**: Billing Module 3 — Checkout & Payment Processing Integration (Stripe Checkout Sessions, payment collection, upgrade/downgrade checkout flows, Stripe Elements for card input).

## Backend execution update — 2026-10-31

**Implementation status: In progress (B50.1/B50.2).** Added tenant-scoped subscription, invoice, billing-customer, provider-customer lookup, and payment-method persistence; owner-only current-subscription, invoice, plan-change, cancel/resume, payment-method, and billing portal operations; Stripe subscription and invoice event reconciliation; subscription status ordering; organization plan handoff; a bounded hourly provider reconciliation pass; and audit records. Billing is disabled by default and requires explicit Stripe API/webhook secrets plus durable jobs. `prisma validate`, Prisma Client generation and backend typecheck pass. Migration application, live event replay/idempotency evidence, dunning emails/grace enforcement, platform-operator APIs, and production recovery evidence remain open. This update covers backend work only; frontend billing screens are excluded.
