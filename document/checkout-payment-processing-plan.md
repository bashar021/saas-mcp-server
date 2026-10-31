# Billing Module 3 — Checkout & Payment Processing Integration

## Execution amendment — 2026-10-26

- **Plan ID / stage:** CHECK / F; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** SUB. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own checkout initiation and UI handoff.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Success/cancel redirect is presentation only; access changes require verified server-side provider state. Idempotency keys bind tenant, operation and request hash.
- **Acceptance gate:** Repeated checkout cannot double-charge; altered redirect/session IDs cannot expose another tenant; abandoned/incomplete checkout grants no paid entitlement.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Stripe Checkout Sessions, embedded payment forms via Stripe Elements, PaymentIntents vs SetupIntents, 3D Secure / SCA compliance, checkout flows for new subscriptions / upgrades / trial conversions, coupon application during checkout, tax calculation, success/cancel handling, frontend checkout components, and the glue between the pricing page (Module 1) and the subscription service (Module 2)  
> **Depends on**: SUB; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Stripe API (stripe@17.x) · React 19 · Ant Design 5 · Vite 7 · @stripe/stripe-js@5.x · @stripe/react-stripe-js@3.x

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Decision: Stripe Checkout vs Stripe Elements](#2-architecture-decision-stripe-checkout-vs-stripe-elements)
3. [The Five Checkout Scenarios](#3-the-five-checkout-scenarios)
4. [Stripe Concepts — PaymentIntent vs SetupIntent vs Checkout Session](#4-stripe-concepts--paymentintent-vs-setupintent-vs-checkout-session)
5. [Prisma Schema — Checkout Session Tracking](#5-prisma-schema--checkout-session-tracking)
6. [Scenario 1: New Subscription Checkout (FREE → Paid)](#6-scenario-1-new-subscription-checkout-free--paid)
7. [Scenario 2: Trial Start (No Payment Required)](#7-scenario-2-trial-start-no-payment-required)
8. [Scenario 3: Trial Conversion (Add Card Before Trial Ends)](#8-scenario-3-trial-conversion-add-card-before-trial-ends)
9. [Scenario 4: Upgrade Checkout (Lower → Higher Plan)](#9-scenario-4-upgrade-checkout-lower--higher-plan)
10. [Scenario 5: Billing Interval Change (Monthly → Annual)](#10-scenario-5-billing-interval-change-monthly--annual)
11. [Checkout Session Service — Complete Implementation](#11-checkout-session-service--complete-implementation)
12. [Checkout Controller — API Layer](#12-checkout-controller--api-layer)
13. [Success & Cancel Handling — Post-Checkout Flow](#13-success--cancel-handling--post-checkout-flow)
14. [Coupon & Promo Code Application at Checkout](#14-coupon--promo-code-application-at-checkout)
15. [Tax Calculation During Checkout](#15-tax-calculation-during-checkout)
16. [3D Secure / SCA Compliance](#16-3d-secure--sca-compliance)
17. [Idempotency & Race Conditions](#17-idempotency--race-conditions)
18. [Stripe Elements — Embedded Card Form (Alternative Path)](#18-stripe-elements--embedded-card-form-alternative-path)
19. [Frontend — Stripe.js Integration](#19-frontend--stripejs-integration)
20. [Frontend — Checkout Flow Components](#20-frontend--checkout-flow-components)
21. [Frontend — Plan Selection & Comparison Page](#21-frontend--plan-selection--comparison-page)
22. [Frontend — Success & Cancel Pages](#22-frontend--success--cancel-pages)
23. [API Endpoints — Complete Route Map](#23-api-endpoints--complete-route-map)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [Testing Strategy](#25-testing-strategy)
26. [Security Considerations](#26-security-considerations)
27. [Observability & Metrics](#27-observability--metrics)
28. [Error Handling & Edge Cases](#28-error-handling--edge-cases)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
AFTER MODULES 1 + 2, WE HAVE:
├─ Products and prices in our DB and synced to Stripe
├─ Subscription creation logic (SubscriptionService.create())
├─ Subscription lifecycle (upgrade, downgrade, cancel, dunning)
├─ Payment method management (SetupIntent, list, default, detach)
├─ Invoice tracking synced from Stripe
├─ Billing portal via Stripe Customer Portal
└─ The Subscription→OrgPlan bridge

BUT WE STILL CANNOT:
├─ Actually COLLECT a payment (no card entry form exists)
├─ Show a checkout page (no frontend checkout flow)
├─ Handle 3D Secure authentication (required in EU/UK by law)
├─ Complete the payment_behavior: 'default_incomplete' flow
├─ Apply coupons during the checkout experience
├─ Redirect users back after successful payment
├─ Handle abandoned checkout sessions
├─ Render an embedded payment form (Stripe Elements)
├─ Let users compare plans and select one to buy
└─ Connect "Choose Plan" button → payment → subscription active

THIS IS THE "LAST MILE" OF BILLING:
├─ The moment money changes hands
├─ The moment a customer commits to paying
├─ The highest-friction point in the entire product
├─ Where PCI compliance matters most
└─ Where every UX detail affects conversion rate

THIS MODULE PROVIDES:
├─ Stripe Checkout Sessions — hosted payment page (primary)
├─ Stripe Elements — embedded card form (for in-app card collection)
├─ All five checkout scenarios covered end-to-end
├─ 3D Secure / SCA compliance (automatic via Stripe)
├─ Coupon application during checkout
├─ Tax calculation during checkout (Stripe Tax)
├─ Frontend: plan comparison → checkout → success page
├─ Idempotency: prevents double charges
└─ The full path: pricing page → choose plan → pay → subscription active
```

### How This Module Connects

```
┌──────────────────────────────────────────────────────────────────────┐
│  THE CHECKOUT PIPELINE                                               │
│                                                                      │
│  MODULE 1            MODULE 3 (THIS)        MODULE 2                │
│  (Catalog)           (Checkout)             (Subscription)          │
│                                                                      │
│  BillingProduct ──→  Plan Comparison   ──→  SubscriptionService     │
│  BillingPrice   ──→  Checkout Session  ──→  .create()               │
│  Coupon         ──→  Payment Form      ──→  .upgrade()              │
│  Entitlements   ──→  Success/Cancel    ──→  .changeInterval()       │
│                                                                      │
│  PUBLIC:             AUTHENTICATED:         WEBHOOK (MODULE 4):     │
│  GET /pricing        POST /checkout         checkout.session.        │
│  (no auth)           POST /checkout/portal  completed               │
│                      GET /checkout/status    invoice.paid            │
│                                                                      │
│  MODULE 4 (Webhooks) receives the CONFIRMATION that payment went    │
│  through. Module 3 INITIATES the checkout. The split:               │
│  ├─ Module 3: Create session, redirect user, handle return          │
│  └─ Module 4: Receive webhook, finalize subscription, sync invoice  │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. Architecture Decision: Stripe Checkout vs Stripe Elements

### The Two Approaches

```
┌──────────────────────────────────────────────────────────────────────┐
│  APPROACH 1: STRIPE CHECKOUT (Hosted Payment Page)                  │
│                                                                      │
│  HOW IT WORKS:                                                       │
│  ├─ Backend creates a Checkout Session via Stripe API               │
│  ├─ Frontend redirects user to checkout.stripe.com                  │
│  ├─ Stripe hosts the entire payment form                            │
│  ├─ User enters card, sees tax, applies promo code                  │
│  ├─ Stripe handles 3D Secure, SCA, card validation                  │
│  ├─ On success: Stripe redirects to our success_url                 │
│  ├─ Stripe fires webhook: checkout.session.completed                │
│  └─ Our webhook handler creates/updates the subscription            │
│                                                                      │
│  PROS:                                                               │
│  ├─ ZERO PCI burden (Stripe hosts the form entirely)                │
│  ├─ 3D Secure / SCA handled automatically                          │
│  ├─ Apple Pay, Google Pay, Link built-in                            │
│  ├─ 25+ payment methods supported automatically                     │
│  ├─ Tax calculation and display built-in                            │
│  ├─ Promo code input built-in                                       │
│  ├─ Localized in 35+ languages automatically                       │
│  ├─ Optimized for conversion (Stripe A/B tests this)               │
│  ├─ Mobile-optimized                                                │
│  └─ Fastest to implement (~4 hours for the backend)                │
│                                                                      │
│  CONS:                                                               │
│  ├─ User leaves your site (redirect to stripe.com)                  │
│  ├─ Limited design customization                                     │
│  ├─ Slight brand continuity break                                    │
│  └─ No in-page payment (it's always a redirect)                    │
│                                                                      │
│  ────────────────────────────────────────────────────────────────    │
│                                                                      │
│  APPROACH 2: STRIPE ELEMENTS (Embedded Card Form)                   │
│                                                                      │
│  HOW IT WORKS:                                                       │
│  ├─ Backend creates a PaymentIntent or SetupIntent                  │
│  ├─ Frontend renders Stripe Elements (iframe-based card inputs)     │
│  ├─ Card details go directly to Stripe (never touch our server)     │
│  ├─ Frontend calls stripe.confirmPayment() or stripe.confirmSetup() │
│  ├─ 3D Secure popup handled by Stripe.js                           │
│  ├─ On success: frontend calls our API to finalize                  │
│  └─ OR: webhook fires and we finalize server-side                   │
│                                                                      │
│  PROS:                                                               │
│  ├─ User stays on your site (no redirect)                           │
│  ├─ Full design control (CSS customization)                         │
│  ├─ Seamless brand experience                                       │
│  └─ More flexible for complex checkout flows                        │
│                                                                      │
│  CONS:                                                               │
│  ├─ More frontend code (~2x implementation effort)                  │
│  ├─ Must handle 3D Secure UI ourselves                              │
│  ├─ Must handle payment method types manually                       │
│  ├─ Must build promo code input ourselves                           │
│  ├─ Must build tax display ourselves                                │
│  ├─ PCI SAQ-A (lighter burden, but still paperwork)                │
│  └─ Must maintain payment form across browser updates               │
│                                                                      │
│  ────────────────────────────────────────────────────────────────    │
│                                                                      │
│  OUR DECISION: STRIPE CHECKOUT (PRIMARY) + ELEMENTS (SECONDARY)     │
│                                                                      │
│  ├─ PRIMARY: Stripe Checkout for all subscription creation flows    │
│  │  (new sub, upgrade with payment, trial-to-paid conversion)       │
│  │                                                                  │
│  ├─ SECONDARY: Stripe Elements for in-app card management           │
│  │  (add/update payment method without leaving the app)             │
│  │                                                                  │
│  ├─ WHY BOTH:                                                       │
│  │  ├─ Checkout: best for conversion, lowest implementation cost   │
│  │  ├─ Elements: needed for "update card" in billing settings      │
│  │  ├─ Users should not leave the app just to update a card        │
│  │  └─ Industry standard: Vercel, Linear, Notion do the same       │
│  │                                                                  │
│  └─ FUTURE: If conversion data shows checkout bounce, we can        │
│     move subscription creation to Elements (using the same          │
│     PaymentIntent/SetupIntent backend — only frontend changes)      │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. The Five Checkout Scenarios

```
┌──────────────────────────────────────────────────────────────────────┐
│  EVERY PATH MONEY CAN FLOW                                          │
│                                                                      │
│  SCENARIO 1: NEW SUBSCRIPTION (FREE → Paid)                        │
│  ├─ Trigger: User clicks "Upgrade to Pro" on pricing page           │
│  ├─ Payment: Card required NOW (or trial, see Scenario 2)          │
│  ├─ Method: Stripe Checkout Session (mode: 'subscription')         │
│  ├─ Result: Subscription created, first invoice paid                │
│  └─ Plan: Immediately updated (ACTIVE)                              │
│                                                                      │
│  SCENARIO 2: TRIAL START (No payment)                               │
│  ├─ Trigger: User clicks "Start Free Trial"                        │
│  ├─ Payment: NO card required at start                              │
│  ├─ Method: Direct API call (SubscriptionService.create + trial)   │
│  ├─ Result: Subscription created with status TRIALING               │
│  ├─ Plan: Immediately updated (TRIALING with full features)        │
│  └─ NO Checkout Session needed (no payment to collect)             │
│                                                                      │
│  SCENARIO 3: TRIAL CONVERSION (Add card before trial ends)         │
│  ├─ Trigger: User clicks "Add Payment Method" during trial         │
│  ├─ Payment: Card saved for trial-end charge (not charged now)     │
│  ├─ Method: Stripe Checkout Session (mode: 'setup')                │
│  │  OR: SetupIntent + Stripe Elements (inline card form)           │
│  ├─ Result: Payment method saved to customer                       │
│  └─ When trial ends: Stripe charges the saved card automatically   │
│                                                                      │
│  SCENARIO 4: UPGRADE (Lower → Higher plan)                         │
│  ├─ Trigger: User clicks "Upgrade" from plan management page       │
│  ├─ Payment: Proration charge (immediate or on next invoice)       │
│  ├─ Method: If card on file → direct API (Module 2)               │
│  │          If NO card → Stripe Checkout Session first             │
│  ├─ Result: Plan upgraded immediately                               │
│  └─ Proration: handled by Module 2's create_prorations             │
│                                                                      │
│  SCENARIO 5: BILLING INTERVAL CHANGE (Monthly → Annual)            │
│  ├─ Trigger: User clicks "Switch to Annual"                        │
│  ├─ Payment: Proration charge (immediate or on next invoice)       │
│  ├─ Method: If card on file → direct API (Module 2)               │
│  │          If NO card → Stripe Checkout Session first             │
│  ├─ Result: Interval changed immediately                            │
│  └─ Savings shown: "Save 20% with annual billing"                  │
│                                                                      │
│  SCENARIOS NOT HANDLED BY CHECKOUT:                                  │
│  ├─ Downgrade: No payment needed (deferred to period end, Module 2)│
│  ├─ Cancellation: No payment needed (Module 2)                     │
│  ├─ Renewal: Automatic (Stripe charges saved card, Module 4)       │
│  └─ Invoice payment: Via Stripe's hosted invoice page (Module 2)   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 4. Stripe Concepts — PaymentIntent vs SetupIntent vs Checkout Session

### Concept Map

```
┌──────────────────────────────────────────────────────────────────────┐
│  STRIPE PAYMENT BUILDING BLOCKS                                      │
│                                                                      │
│  PaymentIntent                                                       │
│  ├─ Represents: "Charge this customer $X right now"                 │
│  ├─ Used for: One-time payments, subscription first invoices        │
│  ├─ Creates: A charge on the customer's card                        │
│  ├─ 3D Secure: Triggers if required by card issuer                  │
│  ├─ States: requires_payment_method → requires_confirmation →       │
│  │          requires_action (3DS) → processing → succeeded          │
│  └─ We use it: Inside Checkout Sessions (Stripe manages it)        │
│                                                                      │
│  SetupIntent                                                         │
│  ├─ Represents: "Save this card for later (don't charge now)"       │
│  ├─ Used for: Saving cards during trials, updating payment methods  │
│  ├─ Creates: A PaymentMethod attached to the Customer               │
│  ├─ 3D Secure: May trigger for card verification                   │
│  ├─ States: requires_payment_method → requires_confirmation →       │
│  │          requires_action (3DS) → processing → succeeded          │
│  └─ We use it: Module 2's PaymentMethodService.createSetupIntent()  │
│     AND in Checkout Sessions with mode: 'setup'                     │
│                                                                      │
│  Checkout Session                                                    │
│  ├─ Represents: "A complete checkout experience"                    │
│  ├─ Wraps: PaymentIntent OR SetupIntent                            │
│  ├─ Hosts: Card form, tax, promo codes, 3DS, Apple Pay             │
│  ├─ Modes:                                                          │
│  │  ├─ 'subscription': Create or update a subscription + pay       │
│  │  ├─ 'setup': Save a card without charging                       │
│  │  └─ 'payment': One-time payment (not used by us)                │
│  ├─ We use it:                                                       │
│  │  ├─ mode 'subscription' for new paid subscriptions              │
│  │  └─ mode 'setup' for trial card collection                      │
│  └─ Output: URL to redirect user to Stripe's checkout page          │
│                                                                      │
│  Relationship:                                                       │
│  ├─ Checkout Session (mode: 'subscription')                         │
│  │  └─ Creates internally: PaymentIntent + Subscription             │
│  ├─ Checkout Session (mode: 'setup')                                │
│  │  └─ Creates internally: SetupIntent + PaymentMethod              │
│  ├─ Standalone SetupIntent (no Checkout Session)                    │
│  │  └─ Used with Stripe Elements in our billing settings page       │
│  └─ We NEVER create standalone PaymentIntents                       │
│     (Stripe creates them inside Checkout Sessions)                   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 5. Prisma Schema — Checkout Session Tracking

```prisma
// ─── Enums ───

enum CheckoutSessionStatus {
  OPEN        // Session created, user not yet completed
  COMPLETE    // Payment succeeded
  EXPIRED     // Session expired (24 hours default)
}

enum CheckoutSessionType {
  NEW_SUBSCRIPTION     // FREE → paid plan
  UPGRADE              // Lower plan → higher plan (no card on file)
  TRIAL_CONVERSION     // Save card during trial (mode: 'setup')
  INTERVAL_CHANGE      // Monthly → Annual (no card on file)
  ADD_PAYMENT_METHOD   // Add card via checkout (mode: 'setup')
}

// ─── Model ───

model CheckoutSession {
  id                      String                @id @default(uuid()) @db.Uuid
  organizationId          String                @map("organization_id") @db.Uuid
  userId                  String                @map("user_id") @db.Uuid
  stripeCheckoutSessionId String                @unique @map("stripe_checkout_session_id")
  type                    CheckoutSessionType
  status                  CheckoutSessionStatus @default(OPEN)
  priceId                 String?               @map("price_id") @db.Uuid
  couponCode              String?               @map("coupon_code")
  successUrl              String                @map("success_url")
  cancelUrl               String                @map("cancel_url")
  stripeUrl               String?               @map("stripe_url") // the checkout.stripe.com URL
  expiresAt               DateTime              @map("expires_at")
  completedAt             DateTime?             @map("completed_at")
  metadata                Json                  @default("{}")
  createdAt               DateTime              @default(now()) @map("created_at")
  updatedAt               DateTime              @updatedAt @map("updated_at")

  organization Organization  @relation(fields: [organizationId], references: [id])
  user         User          @relation(fields: [userId], references: [id])
  price        BillingPrice? @relation(fields: [priceId], references: [id])

  @@index([organizationId])
  @@index([status, expiresAt])
  @@map("checkout_sessions")
}
```

### Model Updates

```prisma
// ─── Organization ───
model Organization {
  // ... existing fields ...
  checkoutSessions CheckoutSession[]
}

// ─── User ───
model User {
  // ... existing fields ...
  checkoutSessions CheckoutSession[]
}

// ─── BillingPrice ───
model BillingPrice {
  // ... existing fields ...
  checkoutSessions CheckoutSession[]
}
```

### Why Track Checkout Sessions Locally?

```
REASONS:
├─ Idempotency: prevent duplicate sessions for the same action
├─ Abandoned checkout tracking: know which orgs started but didn't finish
├─ Analytics: checkout conversion rate (created vs completed)
├─ Debugging: link a Stripe Checkout Session back to our records
├─ User experience: if user navigates away, offer "Resume checkout" link
├─ Security: validate that the completing session matches what we created
└─ Audit trail: who initiated the checkout, for what price, with what coupon
```

---

## 6. Scenario 1: New Subscription Checkout (FREE → Paid)

### End-to-End Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  SCENARIO 1: NEW SUBSCRIPTION (most common checkout)                │
│                                                                      │
│  USER JOURNEY:                                                       │
│  1. User is on FREE plan                                            │
│  2. Clicks "Upgrade to Pro" on pricing page or plan comparison      │
│  3. Selects billing interval (monthly $99 or annual $950)           │
│  4. Optionally enters coupon code                                    │
│  5. → Redirected to checkout.stripe.com                             │
│  6. Enters card details, sees tax, confirms                         │
│  7. ← Redirected to /billing/checkout/success?session_id=cs_...    │
│  8. Success page shows: "Welcome to Pro! 🎉"                       │
│  9. Org plan is now PRO, all PRO features active                    │
│                                                                      │
│  BEHIND THE SCENES:                                                  │
│                                                                      │
│  STEP 1: Frontend → POST /admin/billing/checkout                    │
│  Body: { priceId: "uuid", couponCode?: "SAVE20" }                  │
│                                                                      │
│  STEP 2: Backend validates                                           │
│  ├─ Org is on FREE plan (or CANCELED subscription)                  │
│  ├─ No existing OPEN checkout session for this org                  │
│  ├─ Price is ACTIVE and not for FREE plan                           │
│  ├─ Coupon is valid (if provided)                                   │
│  └─ User has OWNER role                                             │
│                                                                      │
│  STEP 3: Backend creates Stripe Customer (if needed)                │
│  ├─ StripeCatalogSyncService.ensureCustomer(orgId)                  │
│  └─ Stores stripeCustomerId on Organization                        │
│                                                                      │
│  STEP 4: Backend creates Stripe Checkout Session                    │
│  ├─ stripe.checkout.sessions.create({                               │
│  │    mode: 'subscription',                                         │
│  │    customer: stripeCustomerId,                                   │
│  │    line_items: [{ price: stripePriceId, quantity: 1 }],         │
│  │    subscription_data: {                                          │
│  │      trial_period_days: canTrial ? trialDays : undefined,        │
│  │      metadata: { org_id, org_plan, internal_price_id },          │
│  │    },                                                            │
│  │    discounts: couponId ? [{ coupon: couponId }] : [],           │
│  │    allow_promotion_codes: !couponId,                             │
│  │    automatic_tax: { enabled: true },                             │
│  │    customer_update: { address: 'auto' },                        │
│  │    tax_id_collection: { enabled: true },                        │
│  │    success_url: '{FRONTEND}/billing/success?session_id={CSID}', │
│  │    cancel_url: '{FRONTEND}/billing/plans',                      │
│  │    expires_at: Math.floor(Date.now()/1000) + 1800, // 30 min   │
│  │    metadata: { org_id, user_id, checkout_type: 'new_sub' },     │
│  │  })                                                              │
│  │                                                                  │
│  │  KEY DECISIONS:                                                  │
│  │  ├─ trial_period_days: if eligible, starts trial (no charge)    │
│  │  ├─ discounts vs allow_promotion_codes: mutually exclusive      │
│  │  │  ├─ If backend coupon → use discounts[]                      │
│  │  │  └─ If no coupon → enable promotion code input on checkout   │
│  │  ├─ expires_at: 30 minutes (not Stripe's default 24 hours)     │
│  │  │  ├─ Shorter = fewer abandoned sessions                       │
│  │  │  ├─ Shorter = less chance of stale pricing                   │
│  │  │  └─ User can always start a new session                      │
│  │  ├─ customer_update.address: 'auto' lets Stripe collect address │
│  │  └─ tax_id_collection: lets business customers enter VAT/GST    │
│  └─                                                                 │
│                                                                      │
│  STEP 5: Backend saves local CheckoutSession record                 │
│  ├─ type: NEW_SUBSCRIPTION                                         │
│  ├─ status: OPEN                                                    │
│  ├─ stripeCheckoutSessionId, stripeUrl                              │
│  └─ expiresAt: now + 30 minutes                                    │
│                                                                      │
│  STEP 6: Backend returns { checkoutUrl: session.url }               │
│  STEP 7: Frontend → window.location.href = checkoutUrl              │
│                                                                      │
│  STEP 8: [User completes checkout on Stripe]                        │
│                                                                      │
│  STEP 9: Stripe fires webhook: checkout.session.completed           │
│  ├─ Module 4 (Webhook) receives this                                │
│  ├─ If mode was 'subscription':                                     │
│  │  ├─ Stripe already created the Subscription                     │
│  │  ├─ Module 4 calls SubscriptionSyncService.syncFromStripe()      │
│  │  └─ This triggers OrgPlan update, cache invalidation, events    │
│  ├─ Update local CheckoutSession: status → COMPLETE                │
│  └─ Emit: checkout.completed event                                  │
│                                                                      │
│  STEP 10: Stripe redirects to success_url                           │
│  ├─ Frontend: /billing/success?session_id=cs_...                   │
│  ├─ Frontend calls GET /admin/billing/checkout/:sessionId/status    │
│  ├─ Shows success confirmation with new plan details                │
│  └─ Redirects to dashboard after 5 seconds                         │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 7. Scenario 2: Trial Start (No Payment Required)

```
┌──────────────────────────────────────────────────────────────────────┐
│  SCENARIO 2: TRIAL START                                             │
│                                                                      │
│  IMPORTANT: NO CHECKOUT SESSION NEEDED                              │
│  ├─ Trials do not require payment                                   │
│  ├─ We do NOT collect a card at trial start                         │
│  ├─ This is a DIRECT API call, not a checkout flow                  │
│  └─ The checkout module provides the BUTTON but the logic is Module 2│
│                                                                      │
│  USER JOURNEY:                                                       │
│  1. User clicks "Start Free Trial" on pricing page                  │
│  2. Confirmation modal: "Start 14-day Pro trial?"                   │
│  3. Frontend → POST /admin/billing/subscription                     │
│     Body: { priceId: "uuid", withTrial: true }                     │
│  4. Module 2 creates Stripe subscription with trial_period_days     │
│  5. Frontend shows: "Your 14-day trial has started!"                │
│  6. User gets full PRO features immediately                         │
│  7. 3 days before trial ends: email "Add card to keep features"     │
│  8. User clicks link → Scenario 3 (trial conversion checkout)       │
│                                                                      │
│  WHY NO CARD AT TRIAL START:                                        │
│  ├─ Lower friction → higher trial conversion rate                  │
│  ├─ Users who provide cards at trial start often cancel immediately │
│  │  (they sign up just to "try" and immediately remove the card)   │
│  ├─ Cardless trials have HIGHER paid conversion long-term           │
│  │  (users who stay are genuinely interested, not just cautious)    │
│  ├─ Industry evidence: Slack, Notion, Linear all do cardless trials │
│  └─ If data shows otherwise, we can switch to "card required"      │
│     by changing payment_behavior in Module 2                        │
│                                                                      │
│  MODULE 3's ROLE HERE:                                              │
│  ├─ Provide the "Start Trial" button component                     │
│  ├─ Show trial comparison (what you get vs FREE)                   │
│  ├─ Handle the confirmation modal UX                                │
│  └─ After trial starts: show trial status in billing dashboard     │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 8. Scenario 3: Trial Conversion (Add Card Before Trial Ends)

```
┌──────────────────────────────────────────────────────────────────────┐
│  SCENARIO 3: TRIAL CONVERSION                                       │
│                                                                      │
│  USER JOURNEY:                                                       │
│  1. User is on TRIALING subscription (3 days left)                  │
│  2. Gets email: "Your trial ends in 3 days. Add a payment method."  │
│  3. Clicks link → /settings/billing/payment                        │
│  4. TWO OPTIONS:                                                     │
│  │                                                                  │
│  │  OPTION A: Stripe Elements (inline card form — preferred)        │
│  │  ├─ User stays on our billing settings page                     │
│  │  ├─ Stripe Elements renders an embedded card form                │
│  │  ├─ Behind the scenes:                                          │
│  │  │  a. POST /admin/billing/payment-methods/setup-intent         │
│  │  │  b. Frontend: stripe.confirmSetup(clientSecret, elements)    │
│  │  │  c. Card saved → attached to Stripe Customer                │
│  │  │  d. Set as default payment method                            │
│  │  │  e. When trial ends: Stripe charges this card automatically  │
│  │  └─ BEST UX: user never leaves the app                         │
│  │                                                                  │
│  │  OPTION B: Stripe Checkout (redirect — fallback)                │
│  │  ├─ POST /admin/billing/checkout/setup                          │
│  │  ├─ Backend creates Checkout Session with mode: 'setup'         │
│  │  ├─ User redirected to checkout.stripe.com                      │
│  │  ├─ Enters card on Stripe's hosted form                        │
│  │  ├─ Redirected back to success page                             │
│  │  └─ Card saved, set as default for the subscription             │
│  │                                                                  │
│  5. Success: "Card saved! Your Pro plan will continue after trial." │
│                                                                      │
│  WE DEFAULT TO OPTION A (Stripe Elements):                          │
│  ├─ Less friction (no redirect)                                    │
│  ├─ User is already in billing settings                            │
│  ├─ Card management is a settings action, not a purchase action    │
│  └─ Checkout Session is overkill for "just save a card"            │
│                                                                      │
│  OPTION B EXISTS FOR:                                               │
│  ├─ Email "Add card" link (can link directly to hosted checkout)   │
│  ├─ Fallback if Elements fails to load                             │
│  └─ Mobile users (Stripe Checkout has better mobile UX)            │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 9. Scenario 4: Upgrade Checkout (Lower → Higher Plan)

```
┌──────────────────────────────────────────────────────────────────────┐
│  SCENARIO 4: UPGRADE                                                 │
│                                                                      │
│  TWO PATHS DEPENDING ON PAYMENT METHOD:                             │
│                                                                      │
│  PATH A: CARD ON FILE (most common for existing subscribers)        │
│  ├─ User is on STARTER ($29/mo), wants PRO ($99/mo)                │
│  ├─ User clicks "Upgrade to Pro" on plan management page           │
│  ├─ Confirmation modal shows:                                       │
│  │  ├─ "Upgrade to Pro — $99/month"                                │
│  │  ├─ "Prorated charge for remaining period: ~$35"                │
│  │  ├─ Current card: Visa •••• 4242                                │
│  │  └─ [Confirm Upgrade] button                                    │
│  ├─ Frontend → POST /admin/billing/subscription/upgrade            │
│  │  Body: { priceId: "uuid" }                                      │
│  ├─ Module 2 updates Stripe subscription immediately               │
│  ├─ Proration line items added to next invoice                     │
│  ├─ Plan changes immediately                                       │
│  └─ NO Checkout Session needed (card already on file)              │
│                                                                      │
│  PATH B: NO CARD ON FILE (trial-only user, or card removed)        │
│  ├─ User is on TRIALING STARTER, wants to upgrade to PRO           │
│  ├─ User clicks "Upgrade to Pro"                                   │
│  ├─ We detect: no payment method on file                           │
│  ├─ Create Checkout Session (mode: 'subscription')                 │
│  │  with the new PRO price                                         │
│  ├─ Redirect to Stripe checkout to collect card + start new sub    │
│  ├─ On completion: old trial subscription canceled, new one created │
│  └─ This is effectively Scenario 1 but with an existing sub to swap│
│                                                                      │
│  DETECTING "CARD ON FILE":                                          │
│  const paymentMethods = await paymentMethodService.list(orgId);     │
│  const hasCard = paymentMethods.length > 0;                         │
│  if (hasCard) → Path A (direct API)                                │
│  if (!hasCard) → Path B (Checkout Session)                         │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 10. Scenario 5: Billing Interval Change (Monthly → Annual)

```
SAME LOGIC AS SCENARIO 4:
├─ If card on file → Module 2 handles directly (changeInterval)
├─ If no card → Checkout Session with mode: 'subscription'
│  using the annual price for the current product
├─ Confirmation shows savings: "Save $238/year with annual billing"
└─ Proration handled by Module 2's create_prorations

THE MODULE 3 CONTRIBUTION:
├─ Frontend interval toggle component
├─ Savings calculation display
├─ Checkout Session creation if no card on file
└─ Everything else is Module 2
```

---

## 11. Checkout Session Service — Complete Implementation

```typescript
// src/billing/services/checkout-session.service.ts

import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import Stripe from 'stripe';
import { PrismaService } from '../../database/prisma.service';
import { StripeCatalogSyncService } from './stripe-catalog-sync.service';
import { SubscriptionService } from './subscription.service';
import { PaymentMethodService } from './payment-method.service';
import { CouponService } from './coupon.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { requireOrganizationId, requireUserId } from '../../tenant/context';
import { CheckoutSessionStatus, CheckoutSessionType, type CheckoutSession } from '@prisma/client';

interface CreateCheckoutDto {
  priceId: string;
  couponCode?: string;
  successUrl?: string;
  cancelUrl?: string;
}

interface CheckoutResult {
  checkoutUrl: string;
  sessionId: string;
  expiresAt: Date;
}

interface SetupCheckoutDto {
  successUrl?: string;
  cancelUrl?: string;
}

@Injectable()
export class CheckoutSessionService {
  private readonly defaultSuccessUrl: string;
  private readonly defaultCancelUrl: string;
  private readonly sessionTtlSeconds = 1800; // 30 minutes

  constructor(
    private readonly prisma: PrismaService,
    @Inject('STRIPE_CLIENT') private readonly stripe: Stripe,
    private readonly stripeCatalogSync: StripeCatalogSyncService,
    private readonly subscriptionService: SubscriptionService,
    private readonly paymentMethodService: PaymentMethodService,
    private readonly couponService: CouponService,
    private readonly eventEmitter: EventEmitter2,
  ) {
    this.defaultSuccessUrl = `${process.env.FRONTEND_URL}/billing/success?session_id={CHECKOUT_SESSION_ID}`;
    this.defaultCancelUrl = `${process.env.FRONTEND_URL}/billing/plans`;
  }

  // ─────────────────────────────────────────────────
  // Scenario 1: New Subscription Checkout
  // ─────────────────────────────────────────────────

  async createSubscriptionCheckout(dto: CreateCheckoutDto): Promise<CheckoutResult> {
    const orgId = requireOrganizationId();
    const userId = requireUserId();

    // Validate
    await this.validateNewSubscription(orgId);
    const price = await this.validatePrice(dto.priceId);
    await this.preventDuplicateSession(orgId, 'NEW_SUBSCRIPTION');

    // Ensure Stripe Customer
    const customerId = await this.stripeCatalogSync.ensureCustomer(orgId);

    // Resolve coupon
    const stripeCouponId = dto.couponCode
      ? await this.resolveStripeCoupon(dto.couponCode, price.productId)
      : null;

    // Check trial eligibility
    const canTrial = await this.subscriptionService.canTrial(orgId, price.productId);
    const trialDays = canTrial ? price.product.trialDays : undefined;

    // Create Stripe Checkout Session
    const expiresAt = Math.floor(Date.now() / 1000) + this.sessionTtlSeconds;

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: price.stripePriceId, quantity: 1 }],
      subscription_data: {
        metadata: {
          org_id: orgId,
          org_slug: await this.getOrgSlug(orgId),
          org_plan: price.product.orgPlan,
          internal_price_id: price.id,
          internal_product_id: price.productId,
        },
        ...(trialDays ? { trial_period_days: trialDays } : {}),
      },
      automatic_tax: { enabled: true },
      customer_update: { address: 'auto' },
      tax_id_collection: { enabled: true },
      success_url: dto.successUrl || this.defaultSuccessUrl,
      cancel_url: dto.cancelUrl || this.defaultCancelUrl,
      expires_at: expiresAt,
      metadata: {
        org_id: orgId,
        user_id: userId,
        checkout_type: 'new_subscription',
        internal_price_id: price.id,
      },
    };

    // Coupon vs promo code: mutually exclusive in Stripe
    if (stripeCouponId) {
      sessionParams.discounts = [{ coupon: stripeCouponId }];
    } else {
      sessionParams.allow_promotion_codes = true;
    }

    const session = await this.stripe.checkout.sessions.create(sessionParams);

    // Save local record
    const checkoutSession = await this.prisma.db.checkoutSession.create({
      data: {
        organizationId: orgId,
        userId,
        stripeCheckoutSessionId: session.id,
        type: 'NEW_SUBSCRIPTION',
        status: 'OPEN',
        priceId: price.id,
        couponCode: dto.couponCode?.toUpperCase() || null,
        successUrl: dto.successUrl || this.defaultSuccessUrl,
        cancelUrl: dto.cancelUrl || this.defaultCancelUrl,
        stripeUrl: session.url,
        expiresAt: new Date(expiresAt * 1000),
      },
    });

    this.eventEmitter.emit('checkout.session_created', {
      organizationId: orgId,
      userId,
      type: 'NEW_SUBSCRIPTION',
      priceId: price.id,
      sessionId: checkoutSession.id,
    });

    return {
      checkoutUrl: session.url!,
      sessionId: checkoutSession.id,
      expiresAt: new Date(expiresAt * 1000),
    };
  }

  // ─────────────────────────────────────────────────
  // Scenario 3: Trial Conversion (Setup Mode)
  // ─────────────────────────────────────────────────

  async createSetupCheckout(dto: SetupCheckoutDto): Promise<CheckoutResult> {
    const orgId = requireOrganizationId();
    const userId = requireUserId();

    // Validate: must have an active/trialing subscription
    const sub = await this.subscriptionService.getActiveSubscription(orgId);
    if (!sub) throw new NotFoundException('No active subscription. Subscribe first.');

    await this.preventDuplicateSession(orgId, 'TRIAL_CONVERSION');

    const customerId = await this.stripeCatalogSync.ensureCustomer(orgId);
    const expiresAt = Math.floor(Date.now() / 1000) + this.sessionTtlSeconds;

    const session = await this.stripe.checkout.sessions.create({
      mode: 'setup',
      customer: customerId,
      setup_intent_data: {
        metadata: {
          org_id: orgId,
          subscription_id: sub.stripeSubscriptionId,
        },
      },
      success_url: dto.successUrl || `${process.env.FRONTEND_URL}/billing/payment-added?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: dto.cancelUrl || `${process.env.FRONTEND_URL}/settings/billing`,
      expires_at: expiresAt,
      metadata: {
        org_id: orgId,
        user_id: userId,
        checkout_type: 'trial_conversion',
      },
    });

    await this.prisma.db.checkoutSession.create({
      data: {
        organizationId: orgId,
        userId,
        stripeCheckoutSessionId: session.id,
        type: 'TRIAL_CONVERSION',
        status: 'OPEN',
        successUrl: dto.successUrl || this.defaultSuccessUrl,
        cancelUrl: dto.cancelUrl || this.defaultCancelUrl,
        stripeUrl: session.url,
        expiresAt: new Date(expiresAt * 1000),
      },
    });

    return {
      checkoutUrl: session.url!,
      sessionId: session.id,
      expiresAt: new Date(expiresAt * 1000),
    };
  }

  // ─────────────────────────────────────────────────
  // Scenario 4: Upgrade (no card on file)
  // ─────────────────────────────────────────────────

  async createUpgradeCheckout(dto: CreateCheckoutDto): Promise<CheckoutResult> {
    const orgId = requireOrganizationId();
    const userId = requireUserId();

    const price = await this.validatePrice(dto.priceId);
    const sub = await this.subscriptionService.getActiveSubscription(orgId);
    if (!sub) throw new NotFoundException('No active subscription to upgrade.');

    // Validate it's an upgrade
    const PLAN_ORDER: Record<string, number> = { FREE: 0, STARTER: 1, PRO: 2, ENTERPRISE: 3 };
    if (PLAN_ORDER[price.product.orgPlan] <= PLAN_ORDER[sub.product.orgPlan]) {
      throw new BadRequestException('Target plan is not higher than current plan.');
    }

    // Check if card on file → redirect to Module 2 direct API
    const paymentMethods = await this.paymentMethodService.listPaymentMethods(orgId);
    if (paymentMethods.length > 0) {
      throw new BadRequestException(
        'Payment method exists. Use POST /admin/billing/subscription/upgrade directly.',
      );
    }

    await this.preventDuplicateSession(orgId, 'UPGRADE');
    const customerId = await this.stripeCatalogSync.ensureCustomer(orgId);
    const expiresAt = Math.floor(Date.now() / 1000) + this.sessionTtlSeconds;

    // Cancel existing sub and create new one via checkout
    // Stripe Checkout in subscription mode creates a NEW subscription
    // We'll cancel the old one in the webhook handler
    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: price.stripePriceId, quantity: 1 }],
      subscription_data: {
        metadata: {
          org_id: orgId,
          org_plan: price.product.orgPlan,
          internal_price_id: price.id,
          replaces_subscription: sub.stripeSubscriptionId,
        },
      },
      automatic_tax: { enabled: true },
      customer_update: { address: 'auto' },
      success_url: dto.successUrl || this.defaultSuccessUrl,
      cancel_url: dto.cancelUrl || this.defaultCancelUrl,
      expires_at: expiresAt,
      metadata: {
        org_id: orgId,
        user_id: userId,
        checkout_type: 'upgrade',
        old_subscription_id: sub.stripeSubscriptionId,
      },
    });

    await this.prisma.db.checkoutSession.create({
      data: {
        organizationId: orgId,
        userId,
        stripeCheckoutSessionId: session.id,
        type: 'UPGRADE',
        status: 'OPEN',
        priceId: price.id,
        successUrl: dto.successUrl || this.defaultSuccessUrl,
        cancelUrl: dto.cancelUrl || this.defaultCancelUrl,
        stripeUrl: session.url,
        expiresAt: new Date(expiresAt * 1000),
      },
    });

    return {
      checkoutUrl: session.url!,
      sessionId: session.id,
      expiresAt: new Date(expiresAt * 1000),
    };
  }

  // ─────────────────────────────────────────────────
  // Session Status & Completion
  // ─────────────────────────────────────────────────

  async getSessionStatus(sessionId: string): Promise<CheckoutSession & { isComplete: boolean }> {
    const orgId = requireOrganizationId();
    const session = await this.prisma.db.checkoutSession.findFirst({
      where: { id: sessionId, organizationId: orgId },
      include: { price: { include: { product: true } } },
    });

    if (!session) throw new NotFoundException('Checkout session not found.');

    return { ...session, isComplete: session.status === 'COMPLETE' };
  }

  async markCompleted(stripeSessionId: string): Promise<void> {
    await this.prisma.db.checkoutSession.updateMany({
      where: { stripeCheckoutSessionId: stripeSessionId },
      data: { status: 'COMPLETE', completedAt: new Date() },
    });
  }

  async markExpired(stripeSessionId: string): Promise<void> {
    await this.prisma.db.checkoutSession.updateMany({
      where: { stripeCheckoutSessionId: stripeSessionId, status: 'OPEN' },
      data: { status: 'EXPIRED' },
    });
  }

  // ─────────────────────────────────────────────────
  // Validation Helpers
  // ─────────────────────────────────────────────────

  private async validateNewSubscription(orgId: string): Promise<void> {
    const existing = await this.subscriptionService.getActiveSubscription(orgId);
    if (existing && !['CANCELED'].includes(existing.status)) {
      throw new ConflictException(
        'Organization already has an active subscription. Use upgrade or interval change.',
      );
    }
  }

  private async validatePrice(priceId: string) {
    const price = await this.prisma.db.billingPrice.findUnique({
      where: { id: priceId },
      include: { product: true },
    });
    if (!price) throw new NotFoundException('Price not found.');
    if (price.status !== 'ACTIVE') throw new BadRequestException('Price is not active.');
    if (price.product.orgPlan === 'FREE') {
      throw new BadRequestException('Cannot create checkout for free plan.');
    }
    return price;
  }

  private async preventDuplicateSession(
    orgId: string,
    type: CheckoutSessionType,
  ): Promise<void> {
    const existing = await this.prisma.db.checkoutSession.findFirst({
      where: {
        organizationId: orgId,
        type,
        status: 'OPEN',
        expiresAt: { gt: new Date() },
      },
    });

    if (existing) {
      throw new ConflictException({
        message: 'An active checkout session already exists.',
        existingSessionUrl: existing.stripeUrl,
        expiresAt: existing.expiresAt,
      });
    }
  }

  private async resolveStripeCoupon(
    code: string,
    productId: string,
  ): Promise<string | null> {
    const coupon = await this.couponService.validate(code, productId);
    return coupon?.stripeCouponId ?? null;
  }

  private async getOrgSlug(orgId: string): Promise<string> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { slug: true },
    });
    return org?.slug ?? '';
  }
}
```

---

## 12. Checkout Controller — API Layer

```typescript
// src/billing/controllers/checkout.controller.ts

import {
  Controller, Post, Get, Body, Param, Query, UseGuards, ParseUUIDPipe,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CheckoutSessionService } from '../services/checkout-session.service';

@Controller('admin/billing/checkout')
@UseGuards(AuthGuard)
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutSessionService) {}

  @Post()
  @Roles('OWNER')
  async createSubscriptionCheckout(
    @Body() dto: CreateCheckoutDto,
  ): Promise<{ checkoutUrl: string; sessionId: string; expiresAt: Date }> {
    return this.checkoutService.createSubscriptionCheckout(dto);
  }

  @Post('setup')
  @Roles('OWNER')
  async createSetupCheckout(
    @Body() dto: SetupCheckoutDto,
  ): Promise<{ checkoutUrl: string; sessionId: string; expiresAt: Date }> {
    return this.checkoutService.createSetupCheckout(dto);
  }

  @Post('upgrade')
  @Roles('OWNER')
  async createUpgradeCheckout(
    @Body() dto: CreateCheckoutDto,
  ): Promise<{ checkoutUrl: string; sessionId: string; expiresAt: Date }> {
    return this.checkoutService.createUpgradeCheckout(dto);
  }

  @Get(':sessionId/status')
  @Roles('ADMIN', 'OWNER')
  async getSessionStatus(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.checkoutService.getSessionStatus(sessionId);
  }
}
```

### DTOs

```typescript
// src/billing/dto/create-checkout.dto.ts

import { IsUUID, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

export class CreateCheckoutDto {
  @IsUUID()
  priceId: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  couponCode?: string;

  @IsOptional()
  @IsUrl()
  successUrl?: string;

  @IsOptional()
  @IsUrl()
  cancelUrl?: string;
}

export class SetupCheckoutDto {
  @IsOptional()
  @IsUrl()
  successUrl?: string;

  @IsOptional()
  @IsUrl()
  cancelUrl?: string;
}
```

---

## 13. Success & Cancel Handling — Post-Checkout Flow

### Success Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  AFTER STRIPE CHECKOUT COMPLETES                                     │
│                                                                      │
│  TWO THINGS HAPPEN IN PARALLEL:                                     │
│                                                                      │
│  1. Stripe REDIRECTS the user to success_url                        │
│     /billing/success?session_id=cs_test_...                         │
│                                                                      │
│  2. Stripe sends WEBHOOK: checkout.session.completed                │
│     Module 4 processes this (not Module 3)                          │
│                                                                      │
│  RACE CONDITION:                                                    │
│  ├─ The redirect can arrive BEFORE the webhook                     │
│  ├─ This means the success page loads before the subscription       │
│  │  is created in our database                                     │
│  ├─ The success page MUST handle this gracefully                   │
│  └─ Solution: poll until the subscription is confirmed             │
│                                                                      │
│  SUCCESS PAGE LOGIC:                                                │
│  1. Extract session_id from URL query params                       │
│  2. Call GET /admin/billing/checkout/:sessionId/status              │
│  3. If status === 'COMPLETE' → show success                       │
│  4. If status === 'OPEN' → show "Processing..." with spinner      │
│  5. Poll every 2 seconds for up to 30 seconds                     │
│  6. If still OPEN after 30s → show:                               │
│     "Payment received! Your plan is being activated.               │
│      You'll receive a confirmation email shortly."                 │
│  7. (The webhook will eventually arrive and activate the plan)     │
└──────────────────────────────────────────────────────────────────────┘
```

### Cancel/Abandoned Flow

```
WHEN USER CLICKS "BACK" ON STRIPE CHECKOUT:
├─ Stripe redirects to cancel_url (/billing/plans)
├─ Stripe Checkout Session stays OPEN until it expires
├─ Our local CheckoutSession stays OPEN
├─ User can restart checkout (we expire the old session first)
└─ After 30 minutes: session expires → Stripe fires webhook →
   checkout.session.expired → we update local status to EXPIRED

ABANDONED SESSION CLEANUP:
├─ BullMQ job: runs daily at 04:00 UTC
├─ Finds all OPEN sessions where expiresAt < now
├─ Marks them as EXPIRED in our DB
├─ Stripe auto-expires them anyway, but we keep our DB in sync
├─ Analytics: track abandonment rate per plan/price
└─ Follow-up email: "You didn't finish subscribing. Complete checkout?"
```

---

## 14. Coupon & Promo Code Application at Checkout

### How Coupons Work in Checkout

```
TWO WAYS TO APPLY DISCOUNTS IN STRIPE CHECKOUT:

1. SERVER-SIDE COUPON (via our API):
   ├─ User enters coupon code in our UI before clicking "Subscribe"
   ├─ Frontend → POST /admin/billing/checkout { couponCode: "SAVE20" }
   ├─ Backend validates coupon (CouponService.validate from Module 1)
   ├─ Backend passes coupon to Checkout Session: discounts: [{ coupon: stripeCouponId }]
   ├─ Stripe shows the discount on the checkout page
   └─ allow_promotion_codes is DISABLED (they're mutually exclusive)

2. STRIPE-SIDE PROMO CODE (entered on Stripe's checkout page):
   ├─ No coupon passed from our API
   ├─ Backend passes: allow_promotion_codes: true
   ├─ Stripe shows a "Add promotion code" input on the checkout page
   ├─ User enters a Promotion Code (not a Coupon — different Stripe objects)
   └─ Promotion Code must be created in Stripe Dashboard or via API

WE SUPPORT BOTH:
├─ If frontend sends couponCode → use discounts[] (our validated coupon)
├─ If no couponCode → enable allow_promotion_codes (Stripe's input)
├─ Never BOTH (Stripe API rejects this combination)
└─ This gives users two chances to apply a discount

COUPON VALIDATION (from Module 1, CouponService):
├─ Code exists and is active
├─ Not expired (validFrom/validUntil)
├─ Not exceeded maxRedemptions
├─ Product restriction: coupon applies to the selected product
└─ Returns stripeCouponId for the Checkout Session
```

---

## 15. Tax Calculation During Checkout

### Stripe Tax Integration

```
TAX IS HANDLED BY STRIPE (configured in Module 1):
├─ automatic_tax: { enabled: true } on the Checkout Session
├─ Stripe collects address for tax jurisdiction detection
├─ customer_update.address: 'auto' saves the address to Customer
├─ tax_id_collection: { enabled: true } lets businesses enter VAT/GST
├─ Tax-exclusive pricing: our prices don't include tax
├─ Tax amount shown on checkout page before payment
└─ Tax included in invoice line items

STRIPE CHECKOUT SHOWS:
┌────────────────────────────────────┐
│  Pro Plan — Monthly               │
│  Subtotal:     $99.00             │
│  Tax (8.875%): $8.79              │
│  ─────────────────────            │
│  Total:        $107.79            │
│                                    │
│  Card: [____________________]     │
│  Exp: [__/__] CVC: [___]         │
│                                    │
│  [Subscribe]                       │
└────────────────────────────────────┘

TAX CONFIGURATION REQUIRED IN STRIPE DASHBOARD:
├─ Settings → Tax → Enable Stripe Tax
├─ Add tax registrations per region
├─ Set product tax code: 'txcd_10103001' (SaaS — electronic services)
├─ Set default tax behavior: 'exclusive'
└─ This was done in Module 1, Section 19
```

---

## 16. 3D Secure / SCA Compliance

### How 3D Secure Works in Our Flow

```
3D SECURE (3DS) / STRONG CUSTOMER AUTHENTICATION (SCA):

WHAT IT IS:
├─ EU/UK regulation requiring two-factor authentication for online payments
├─ The "Verified by Visa" or "Mastercard SecureCode" popup
├─ Required for EU-issued cards (PSD2 regulation)
├─ Recommended globally (reduces fraud, shifts liability to issuer)

HOW STRIPE HANDLES IT:

  WITH STRIPE CHECKOUT (our primary flow):
  ├─ 3D Secure is handled ENTIRELY by Stripe
  ├─ When the card issuer requires 3DS:
  │  a. Stripe shows the 3DS challenge within the checkout page
  │  b. User completes the challenge (password, SMS, biometric)
  │  c. If successful: payment proceeds
  │  d. If failed/abandoned: payment fails, session stays OPEN
  ├─ We do NOTHING — Stripe handles it all
  └─ This is the #1 reason we chose Stripe Checkout

  WITH STRIPE ELEMENTS (our secondary flow for card updates):
  ├─ After stripe.confirmSetup(clientSecret, elements):
  │  a. Stripe.js detects if 3DS is required
  │  b. If yes: opens a modal/redirect for the 3DS challenge
  │  c. If challenge succeeds: confirmSetup() promise resolves
  │  d. If challenge fails: promise rejects with error
  ├─ We must handle the rejection in frontend:
  │  if (error.type === 'card_error') {
  │    setError(error.message); // "Authentication failed"
  │  }
  └─ But the 3DS UI itself is still Stripe's (we don't build it)

STRIPE'S 3DS BEHAVIOR:
├─ Stripe Radar determines when 3DS is required
├─ radar_options.session is included automatically in Checkout
├─ Dynamic 3DS: only triggered when necessary (not every payment)
├─ Frictionless 3DS: some banks authenticate silently (no popup)
└─ We never need to make 3DS decisions — Stripe's ML handles it

OUR RESPONSIBILITY:
├─ Set payment_method_options.card.request_three_d_secure = 'automatic'
│  (this is the default — we don't need to change it)
├─ Handle the case where 3DS fails (card declined)
├─ Never store card data ourselves (PCI compliance)
└─ That's it. Stripe does the rest.
```

---

## 17. Idempotency & Race Conditions

### Preventing Double Charges

```
RACE CONDITION 1: Double-Click "Subscribe"
├─ Problem: User clicks "Subscribe" twice fast → two Checkout Sessions
├─ Solution: preventDuplicateSession() check before creating session
│  ├─ Find OPEN session for this org + type + not expired
│  ├─ If exists: return the existing session URL (ConflictException)
│  └─ Frontend: disable button after first click + show loading spinner

RACE CONDITION 2: Webhook Before Redirect
├─ Problem: Stripe webhook arrives before user is redirected to success page
├─ Solution: Webhook handler is idempotent (upsert, not create)
│  ├─ subscription.upsert → same result whether called once or twice
│  └─ checkoutSession.updateMany → safe on already-COMPLETE sessions

RACE CONDITION 3: User Opens Two Checkout Tabs
├─ Problem: User opens pricing in two tabs, starts checkout in both
├─ Solution: Organization can only have ONE OPEN session per type
│  ├─ Second attempt returns the existing session URL
│  └─ Only after first session expires can a new one be created

RACE CONDITION 4: Upgrade During Pending Checkout
├─ Problem: User starts subscription checkout, then tries upgrade checkout
├─ Solution: Different CheckoutSessionType values — each type has its own slot
│  ├─ NEW_SUBSCRIPTION and UPGRADE are separate types
│  ├─ Each org can have one OPEN session per type
│  └─ If new_subscription completes and then upgrade starts → that's fine

STRIPE IDEMPOTENCY:
├─ We DON'T use Stripe's idempotency_key on Checkout Sessions
│  (Checkout Sessions are designed to be created anew each time)
├─ We DO rely on our local preventDuplicateSession() check
├─ Stripe's own deduplication handles the webhook side
└─ The combination of our check + Stripe's handling = no double charges

FRONTEND PROTECTION:
├─ Disable "Subscribe" button immediately on click
├─ Show loading state: "Preparing checkout..."
├─ If API returns ConflictException with existingSessionUrl:
│  redirect to that URL (resume existing session)
├─ Set 30-second timeout: if no redirect, re-enable button
└─ Use React ref to track if redirect is in progress
```

---

## 18. Stripe Elements — Embedded Card Form (Alternative Path)

### When Elements Is Used

```
STRIPE ELEMENTS IS USED FOR:
├─ Adding a payment method in billing settings (Module 2's PaymentMethodService)
├─ Trial conversion inline card form (Scenario 3, Option A)
├─ Updating an existing card without leaving the app
└─ NOT for subscription creation (that uses Checkout)

THE STRIPE ELEMENTS FLOW:

1. Backend: POST /admin/billing/payment-methods/setup-intent
   → returns { clientSecret: "seti_xxx_secret_yyy" }

2. Frontend: renders <Elements> and <PaymentElement>

3. User: enters card details into the embedded form

4. Frontend: calls stripe.confirmSetup({
     elements,
     confirmParams: {
       return_url: `${window.location.origin}/settings/billing`,
     },
   })

5. Stripe: validates card, handles 3D Secure if needed

6. Stripe: redirects to return_url with setup_intent=seti_xxx

7. Frontend: on redirect, calls backend to sync the new payment method

8. Backend: webhook setup_intent.succeeded → paymentMethodService.sync()
```

### Stripe Elements Components

```typescript
// Frontend: src/components/billing/AddPaymentMethodForm.tsx

import { useState } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js';
import { Button, Alert, Spin } from 'antd';

const stripePromise = loadStripe(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY);

function PaymentForm({ clientSecret }: { clientSecret: string }) {
  const stripe = useStripe();
  const elements = useElements();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;

    setLoading(true);
    setError(null);

    const { error: submitError } = await stripe.confirmSetup({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/settings/billing?payment_added=true`,
      },
    });

    // confirmSetup redirects on success, so this only runs on error
    if (submitError) {
      setError(submitError.message ?? 'An error occurred.');
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <PaymentElement />
      {error && <Alert type="error" message={error} style={{ marginTop: 16 }} />}
      <Button
        type="primary"
        htmlType="submit"
        loading={loading}
        disabled={!stripe || !elements}
        style={{ marginTop: 16, width: '100%' }}
      >
        Save Payment Method
      </Button>
    </form>
  );
}

export function AddPaymentMethodForm() {
  const [clientSecret, setClientSecret] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/admin/billing/payment-methods/setup-intent', { method: 'POST' })
      .then(r => r.json())
      .then(data => setClientSecret(data.clientSecret));
  }, []);

  if (!clientSecret) return <Spin />;

  return (
    <Elements
      stripe={stripePromise}
      options={{
        clientSecret,
        appearance: {
          theme: 'stripe',
          variables: {
            colorPrimary: '#1677ff', // Ant Design primary blue
            borderRadius: '6px',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          },
        },
      }}
    >
      <PaymentForm clientSecret={clientSecret} />
    </Elements>
  );
}
```

---

## 19. Frontend — Stripe.js Integration

### Package Installation

```bash
npm install @stripe/stripe-js@5.x @stripe/react-stripe-js@3.x
```

### Stripe Provider Setup

```typescript
// Frontend: src/providers/StripeProvider.tsx

import { loadStripe } from '@stripe/stripe-js';
import { Elements } from '@stripe/react-stripe-js';

const stripePromise = loadStripe(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY);

// IMPORTANT: loadStripe is called ONCE at module level (not inside a component)
// This ensures the Stripe.js script is loaded once and reused

// <Elements> is only needed when using Stripe Elements (PaymentElement, CardElement)
// For Checkout Session redirects, we only need window.location.href = checkoutUrl
// No <Elements> wrapper needed for redirects

export { stripePromise };

// ─── Environment Variable ───
// VITE_STRIPE_PUBLISHABLE_KEY=pk_test_... (test mode)
// VITE_STRIPE_PUBLISHABLE_KEY=pk_live_... (production)
//
// NEVER use the secret key in the frontend.
// The publishable key is safe to embed in client-side code.
```

### Stripe.js Usage Map

```
WHERE STRIPE.JS IS USED IN THE FRONTEND:

1. Checkout redirect (no Elements needed):
   ├─ User clicks "Subscribe"
   ├─ Frontend calls backend → gets checkoutUrl
   ├─ window.location.href = checkoutUrl
   └─ Stripe.js not even needed for this (plain redirect)

2. Stripe Elements (for card management):
   ├─ <Elements stripe={stripePromise} options={{clientSecret}}>
   │  <PaymentElement />
   │  <button onClick={stripe.confirmSetup()}>
   └─ Used in: billing settings → add payment method

3. OPTIONAL future use:
   ├─ Embedded Checkout (Stripe's new embedded mode)
   │  stripe.initEmbeddedCheckout({ clientSecret })
   │  → renders checkout IN our page (no redirect)
   └─ We can add this later if conversion data suggests it
```

---

## 20. Frontend — Checkout Flow Components

### Checkout Initiation Component

```tsx
// Frontend: src/components/billing/CheckoutButton.tsx

import { useState } from 'react';
import { Button, message } from 'antd';

interface CheckoutButtonProps {
  priceId: string;
  planName: string;
  interval: 'MONTH' | 'YEAR';
  amount: number; // cents
  couponCode?: string;
  isTrial?: boolean;
  trialDays?: number;
}

export function CheckoutButton({
  priceId, planName, interval, amount, couponCode, isTrial, trialDays,
}: CheckoutButtonProps) {
  const [loading, setLoading] = useState(false);
  const redirectingRef = useRef(false);

  const handleCheckout = async () => {
    if (redirectingRef.current) return;
    setLoading(true);

    try {
      if (isTrial) {
        // Trial: direct API call (no checkout session)
        const res = await fetch('/api/admin/billing/subscription', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ priceId, withTrial: true }),
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.message);
        }

        message.success(`Your ${trialDays}-day ${planName} trial has started!`);
        window.location.href = '/settings/billing';
        return;
      }

      // Paid: create checkout session and redirect
      const res = await fetch('/api/admin/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priceId, couponCode }),
      });

      if (!res.ok) {
        const err = await res.json();
        if (err.existingSessionUrl) {
          // Existing session — redirect to it
          redirectingRef.current = true;
          window.location.href = err.existingSessionUrl;
          return;
        }
        throw new Error(err.message);
      }

      const { checkoutUrl } = await res.json();
      redirectingRef.current = true;
      window.location.href = checkoutUrl;
    } catch (error: any) {
      message.error(error.message || 'Failed to start checkout.');
      setLoading(false);
    }
  };

  return (
    <Button
      type="primary"
      size="large"
      loading={loading}
      onClick={handleCheckout}
      block
    >
      {isTrial
        ? `Start ${trialDays}-Day Free Trial`
        : `Subscribe — ${formatCurrency(amount)}/${interval === 'MONTH' ? 'mo' : 'yr'}`
      }
    </Button>
  );
}

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100);
}
```

---

## 21. Frontend — Plan Selection & Comparison Page

### Plan Comparison Component

```tsx
// Frontend: src/pages/billing/PlansPage.tsx

import { useState, useEffect } from 'react';
import { Card, Row, Col, Switch, Tag, List, Button, Typography, Space, Badge } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import { CheckoutButton } from '../../components/billing/CheckoutButton';

const { Title, Text } = Typography;

interface PlanData {
  product: {
    id: string;
    name: string;
    slug: string;
    orgPlan: string;
    description: string;
    highlighted: boolean;
    trialDays: number;
  };
  prices: {
    monthly?: { id: string; unitAmount: number };
    annual?: { id: string; unitAmount: number };
  };
  features: string[];
  quotas: Record<string, string>;
}

export function PlansPage() {
  const [plans, setPlans] = useState<PlanData[]>([]);
  const [isAnnual, setIsAnnual] = useState(false);
  const [currentPlan, setCurrentPlan] = useState<string>('FREE');
  const [couponCode, setCouponCode] = useState('');

  useEffect(() => {
    Promise.all([
      fetch('/api/pricing').then(r => r.json()),
      fetch('/api/admin/billing/subscription').then(r => r.json()),
    ]).then(([pricing, sub]) => {
      setPlans(pricing.plans);
      setCurrentPlan(sub.plan);
    });
  }, []);

  return (
    <div style={{ maxWidth: 1200, margin: '0 auto', padding: '40px 16px' }}>
      <Space direction="vertical" align="center" style={{ width: '100%', marginBottom: 40 }}>
        <Title level={2}>Choose Your Plan</Title>
        <Space>
          <Text>Monthly</Text>
          <Switch
            checked={isAnnual}
            onChange={setIsAnnual}
          />
          <Text>Annual</Text>
          <Tag color="green">Save 20%</Tag>
        </Space>
      </Space>

      <Row gutter={[24, 24]} justify="center">
        {plans.map(plan => {
          const price = isAnnual ? plan.prices.annual : plan.prices.monthly;
          const isCurrent = plan.product.orgPlan === currentPlan;
          const isEnterprise = plan.product.orgPlan === 'ENTERPRISE';

          return (
            <Col xs={24} sm={12} lg={6} key={plan.product.id}>
              <Badge.Ribbon
                text="Most Popular"
                color="blue"
                style={{ display: plan.product.highlighted ? 'block' : 'none' }}
              >
                <Card
                  hoverable
                  style={{
                    height: '100%',
                    border: plan.product.highlighted ? '2px solid #1677ff' : undefined,
                  }}
                >
                  <Space direction="vertical" style={{ width: '100%' }}>
                    <Title level={4}>{plan.product.name}</Title>
                    <Text type="secondary">{plan.product.description}</Text>

                    {/* Price */}
                    {price ? (
                      <div>
                        <Text style={{ fontSize: 36, fontWeight: 700 }}>
                          ${price.unitAmount / 100}
                        </Text>
                        <Text type="secondary">
                          /{isAnnual ? 'year' : 'month'}
                        </Text>
                      </div>
                    ) : isEnterprise ? (
                      <Text style={{ fontSize: 24, fontWeight: 700 }}>Custom</Text>
                    ) : (
                      <Text style={{ fontSize: 36, fontWeight: 700 }}>Free</Text>
                    )}

                    {/* CTA Button */}
                    {isCurrent ? (
                      <Button disabled block>Current Plan</Button>
                    ) : isEnterprise ? (
                      <Button type="primary" block href="/contact-sales">
                        Contact Sales
                      </Button>
                    ) : price ? (
                      <CheckoutButton
                        priceId={price.id}
                        planName={plan.product.name}
                        interval={isAnnual ? 'YEAR' : 'MONTH'}
                        amount={price.unitAmount}
                        couponCode={couponCode || undefined}
                        isTrial={plan.product.trialDays > 0}
                        trialDays={plan.product.trialDays}
                      />
                    ) : null}

                    {/* Features */}
                    <List
                      size="small"
                      dataSource={plan.features}
                      renderItem={f => (
                        <List.Item style={{ border: 'none', padding: '4px 0' }}>
                          <CheckOutlined style={{ color: '#52c41a', marginRight: 8 }} />
                          {f}
                        </List.Item>
                      )}
                    />

                    {/* Quotas */}
                    <List
                      size="small"
                      dataSource={Object.entries(plan.quotas)}
                      renderItem={([key, value]) => (
                        <List.Item style={{ border: 'none', padding: '4px 0' }}>
                          <Text type="secondary">{key}: </Text>
                          <Text strong>{value}</Text>
                        </List.Item>
                      )}
                    />
                  </Space>
                </Card>
              </Badge.Ribbon>
            </Col>
          );
        })}
      </Row>
    </div>
  );
}
```

---

## 22. Frontend — Success & Cancel Pages

### Success Page

```tsx
// Frontend: src/pages/billing/CheckoutSuccessPage.tsx

import { useState, useEffect, useRef } from 'react';
import { Result, Button, Spin, Typography } from 'antd';
import { CheckCircleFilled, LoadingOutlined } from '@ant-design/icons';
import { useSearchParams, useNavigate } from 'react-router-dom';

const { Text } = Typography;

export function CheckoutSuccessPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const sessionId = searchParams.get('session_id');
  const [status, setStatus] = useState<'loading' | 'success' | 'pending'>('loading');
  const [planName, setPlanName] = useState('');
  const pollCount = useRef(0);
  const maxPolls = 15; // 15 × 2s = 30 seconds

  useEffect(() => {
    if (!sessionId) {
      navigate('/settings/billing');
      return;
    }

    const checkStatus = async () => {
      try {
        const res = await fetch(`/api/admin/billing/checkout/${sessionId}/status`);
        const data = await res.json();

        if (data.isComplete) {
          setStatus('success');
          setPlanName(data.price?.product?.name || 'your new plan');
          return true;
        }

        pollCount.current++;
        if (pollCount.current >= maxPolls) {
          setStatus('pending');
          return true;
        }

        return false;
      } catch {
        setStatus('pending');
        return true;
      }
    };

    const poll = async () => {
      const done = await checkStatus();
      if (!done) {
        setTimeout(poll, 2000);
      }
    };

    poll();
  }, [sessionId]);

  if (status === 'loading') {
    return (
      <div style={{ textAlign: 'center', paddingTop: 120 }}>
        <Spin indicator={<LoadingOutlined style={{ fontSize: 48 }} />} />
        <Text style={{ display: 'block', marginTop: 24 }}>
          Confirming your payment...
        </Text>
      </div>
    );
  }

  if (status === 'pending') {
    return (
      <Result
        icon={<LoadingOutlined style={{ color: '#1677ff' }} />}
        title="Payment Received!"
        subTitle="Your plan is being activated. You'll receive a confirmation email shortly."
        extra={
          <Button type="primary" onClick={() => navigate('/settings/billing')}>
            Go to Billing Settings
          </Button>
        }
      />
    );
  }

  return (
    <Result
      icon={<CheckCircleFilled style={{ color: '#52c41a' }} />}
      title={`Welcome to ${planName}!`}
      subTitle="Your subscription is now active. All features are unlocked."
      extra={[
        <Button type="primary" key="dashboard" onClick={() => navigate('/')}>
          Go to Dashboard
        </Button>,
        <Button key="billing" onClick={() => navigate('/settings/billing')}>
          View Billing
        </Button>,
      ]}
    />
  );
}
```

### Payment Method Added Page

```tsx
// Frontend: src/pages/billing/PaymentAddedPage.tsx

import { Result, Button } from 'antd';
import { CheckCircleFilled } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';

export function PaymentAddedPage() {
  const navigate = useNavigate();

  return (
    <Result
      icon={<CheckCircleFilled style={{ color: '#52c41a' }} />}
      title="Payment Method Saved!"
      subTitle="Your card is on file. Your subscription will continue automatically when the trial ends."
      extra={
        <Button type="primary" onClick={() => navigate('/settings/billing')}>
          Back to Billing Settings
        </Button>
      }
    />
  );
}
```

---

## 23. API Endpoints — Complete Route Map

### Module 3 Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | `/admin/billing/checkout` | OWNER | Create Checkout Session for new subscription |
| POST | `/admin/billing/checkout/setup` | OWNER | Create Setup-mode Checkout (save card, no charge) |
| POST | `/admin/billing/checkout/upgrade` | OWNER | Create Checkout for upgrade (no card on file) |
| GET | `/admin/billing/checkout/:sessionId/status` | ADMIN+ | Get checkout session status |

### Endpoints Used FROM Other Modules (Not Created Here)

| Method | Path | Module | Used For |
|--------|------|--------|----------|
| POST | `/admin/billing/subscription` | Module 2 | Direct subscription create (for trials) |
| POST | `/admin/billing/subscription/upgrade` | Module 2 | Direct upgrade (card on file) |
| POST | `/admin/billing/subscription/change-interval` | Module 2 | Direct interval change (card on file) |
| POST | `/admin/billing/payment-methods/setup-intent` | Module 2 | SetupIntent for Elements card form |
| GET | `/pricing` | Module 1 | Public pricing data for plan comparison |

---

## 24. NestJS Module Architecture

### Module Structure

```
src/billing/
├── billing.module.ts                    # Updated (adds checkout)
├── controllers/
│   ├── pricing.controller.ts            # (Module 1)
│   ├── enterprise.controller.ts         # (Module 1)
│   ├── catalog-admin.controller.ts      # (Module 1)
│   ├── subscription.controller.ts       # (Module 2)
│   ├── invoice.controller.ts            # (Module 2)
│   ├── payment-method.controller.ts     # (Module 2)
│   └── checkout.controller.ts           # NEW
├── services/
│   ├── catalog.service.ts               # (Module 1)
│   ├── stripe-catalog-sync.service.ts   # (Module 1)
│   ├── entitlement.service.ts           # (Module 1)
│   ├── coupon.service.ts                # (Module 1)
│   ├── price-change.service.ts          # (Module 1)
│   ├── subscription.service.ts          # (Module 2)
│   ├── subscription-sync.service.ts     # (Module 2)
│   ├── invoice-sync.service.ts          # (Module 2)
│   ├── payment-method.service.ts        # (Module 2)
│   ├── billing-portal.service.ts        # (Module 2)
│   └── checkout-session.service.ts      # NEW
├── jobs/
│   ├── billing-cron.service.ts          # (Module 2)
│   └── checkout-cleanup.job.ts          # NEW — expire abandoned sessions
├── dto/
│   ├── create-subscription.dto.ts       # (Module 2)
│   ├── change-plan.dto.ts               # (Module 2)
│   ├── change-interval.dto.ts           # (Module 2)
│   ├── cancel-subscription.dto.ts       # (Module 2)
│   ├── create-checkout.dto.ts           # NEW
│   └── setup-checkout.dto.ts            # NEW
└── listeners/
    ├── subscription-audit.listener.ts   # (Module 2)
    └── checkout-audit.listener.ts       # NEW — log checkout events
```

### Frontend Structure

```
src/
├── providers/
│   └── StripeProvider.tsx               # NEW — loadStripe + Elements
├── components/billing/
│   ├── CheckoutButton.tsx               # NEW — subscribe/trial CTA button
│   ├── AddPaymentMethodForm.tsx         # NEW — Stripe Elements card form
│   ├── SubscriptionStatusBadge.tsx      # (Module 2)
│   └── InvoiceStatusBadge.tsx           # (Module 2)
├── pages/billing/
│   ├── PlansPage.tsx                    # NEW — plan comparison + checkout
│   ├── CheckoutSuccessPage.tsx          # NEW — post-checkout success
│   ├── PaymentAddedPage.tsx             # NEW — post-setup success
│   └── BillingPage.tsx                  # (Module 2 — billing dashboard)
└── routes.tsx                           # Add billing routes
```

### Updated Module Registration

```typescript
// src/billing/billing.module.ts — additions for Module 3

@Module({
  // ... existing imports from Modules 1 + 2 ...
  controllers: [
    // Modules 1 + 2
    PricingController, CatalogAdminController, EnterpriseController,
    BillingEntitlementsController, SubscriptionController,
    InvoiceController, PaymentMethodController,
    // Module 3
    CheckoutController,
  ],
  providers: [
    // Modules 1 + 2 (unchanged)
    // ...
    // Module 3
    CheckoutSessionService,
    CheckoutCleanupJob,
    CheckoutAuditListener,
  ],
  exports: [
    // ... existing exports ...
    CheckoutSessionService,
  ],
})
export class BillingModule {}
```

### Frontend Routes

```tsx
// src/routes.tsx — add billing routes

import { PlansPage } from './pages/billing/PlansPage';
import { CheckoutSuccessPage } from './pages/billing/CheckoutSuccessPage';
import { PaymentAddedPage } from './pages/billing/PaymentAddedPage';
import { BillingPage } from './pages/billing/BillingPage';

// Inside route configuration:
{ path: '/billing/plans', element: <PlansPage /> },
{ path: '/billing/success', element: <CheckoutSuccessPage /> },
{ path: '/billing/payment-added', element: <PaymentAddedPage /> },
{ path: '/settings/billing', element: <BillingPage /> },
```

---

## 25. Testing Strategy

### Test Categories

```
UNIT TESTS (~25 tests):
├─ CheckoutSessionService:
│  ├─ createSubscriptionCheckout: validates org, price, creates Stripe session
│  ├─ createSubscriptionCheckout with coupon: passes discounts to Stripe
│  ├─ createSubscriptionCheckout without coupon: enables allow_promotion_codes
│  ├─ createSubscriptionCheckout with trial: sets trial_period_days in subscription_data
│  ├─ createSetupCheckout: validates active sub, creates setup-mode session
│  ├─ createUpgradeCheckout: validates higher plan, creates subscription-mode session
│  ├─ createUpgradeCheckout with card on file: rejects (use direct API)
│  ├─ preventDuplicateSession: returns existing URL on conflict
│  ├─ preventDuplicateSession: allows new session after expiry
│  ├─ markCompleted: updates status to COMPLETE
│  ├─ markExpired: updates OPEN→EXPIRED, ignores COMPLETE
│  └─ getSessionStatus: returns session with isComplete flag
├─ Validation:
│  ├─ validateNewSubscription: rejects if active sub exists
│  ├─ validatePrice: rejects inactive/free prices
│  ├─ resolveStripeCoupon: returns stripeCouponId or null
│  └─ OWNER role required for all mutations

INTEGRATION TESTS (~15 tests):
├─ Full checkout flow: create session → complete → subscription active
├─ Trial start flow: direct API → subscription TRIALING
├─ Trial conversion: setup session → card saved → trial continues
├─ Upgrade without card: checkout session → new sub → old sub canceled
├─ Coupon application: session with discount → correct invoice amount
├─ Duplicate session prevention: second create → returns existing URL
├─ Session expiry: after 30 min → status EXPIRED
├─ Success page polling: OPEN → poll → COMPLETE → show success
├─ Cancel URL: user backs out → redirected to plans page

E2E TESTS (~8 tests):
├─ Free user → select Pro → checkout → pay → Pro features active
├─ Free user → start trial → billing shows "Trialing" → add card
├─ Starter user → upgrade to Pro → direct API (card on file) → Pro active
├─ Starter user (no card) → upgrade → checkout → pay → Pro active
├─ Monthly → annual switch → direct API → interval changed
├─ Checkout → 3D Secure → complete → subscription active
├─ Abandoned checkout → session expires → can create new session
├─ Plans page renders correctly with pricing data

STRIPE TEST MODE:
├─ All tests use Stripe test mode (pk_test_... / sk_test_...)
├─ Test card numbers:
│  ├─ 4242 4242 4242 4242: succeeds
│  ├─ 4000 0025 0000 3155: requires 3D Secure
│  ├─ 4000 0000 0000 9995: declines
│  └─ 4000 0000 0000 0341: attaches but fails on charge
├─ Stripe CLI for webhook testing:
│  stripe listen --forward-to localhost:3000/webhooks/stripe
└─ Integration tests mock Stripe SDK (unit) or use test mode (integration)
```

---

## 26. Security Considerations

```
SECURITY CHECKLIST:

□ All checkout mutations require OWNER role
□ Stripe publishable key in frontend — NEVER the secret key
□ SetupIntent clientSecret sent only to authenticated users
□ Checkout Session URLs are one-time use per session
□ Session expires after 30 minutes (not Stripe's 24-hour default)
□ Duplicate session prevention (one per org per type)
□ success_url validated: must match FRONTEND_URL origin
□ cancel_url validated: must match FRONTEND_URL origin
□ Stripe Checkout handles PCI compliance entirely
□ Card data NEVER touches our server (Stripe.js → Stripe API directly)
□ Webhook signature verification (Module 4 — not here)
□ Session status endpoint validates organizationId (no cross-org access)
□ checkout_type metadata prevents session type confusion
□ Frontend disables submit button to prevent double-click
□ No sensitive data in Checkout Session metadata (only IDs)
□ Stripe Customer Portal URL is session-scoped (not reusable)
□ CORS configured: only our frontend domain can call our API
□ Rate limiting on checkout creation: max 5 sessions per org per hour
```

---

## 27. Observability & Metrics

```
COUNTERS:
├─ checkout_session_created_total{type, plan}       — sessions created
├─ checkout_session_completed_total{type, plan}     — sessions completed
├─ checkout_session_expired_total{type}             — sessions expired
├─ checkout_session_abandoned_total{type}           — navigated away (inferred)
├─ checkout_coupon_applied_total{coupon_code}       — coupons used at checkout
├─ checkout_trial_started_total{plan}               — trials started via button
├─ checkout_3ds_triggered_total                     — 3D Secure challenges
├─ checkout_3ds_succeeded_total                     — 3D Secure completed
├─ checkout_3ds_failed_total                        — 3D Secure failed

GAUGES:
├─ checkout_sessions_open_total                     — currently open sessions

HISTOGRAMS:
├─ checkout_session_duration_seconds                — time from create → complete
├─ checkout_redirect_latency_seconds                — time from API call → redirect
├─ stripe_api_checkout_duration_seconds             — Stripe session creation latency

CONVERSION FUNNEL (for analytics dashboard):
├─ Views: pricing page views (frontend analytics)
├─ Clicks: "Subscribe" button clicks
├─ Sessions: checkout sessions created (checkout_session_created_total)
├─ Completions: sessions completed (checkout_session_completed_total)
├─ Conversion rate: completions / clicks
├─ Drop-off: sessions - completions (expired + abandoned)
└─ This data drives pricing and UX decisions
```

---

## 28. Error Handling & Edge Cases

### Error Scenarios

```
ERROR 1: Stripe API Unavailable
├─ Symptom: stripe.checkout.sessions.create() throws
├─ Handling: Return 503 with "Payment service temporarily unavailable"
├─ Frontend: Show error alert, offer "Try again" button
├─ No local session created (no cleanup needed)
└─ Retry: user manually retries (no automatic retry)

ERROR 2: Price Changed While Checkout Was Open
├─ Symptom: User starts checkout with $99/mo, we change price to $109/mo
├─ Stripe behavior: Checkout Session locked to the price at creation time
├─ User pays the ORIGINAL price ($99)
├─ Next renewal: Stripe charges the updated price ($109)
│  (unless we pin via lookupKey — we DO pin, so same price until we change)
├─ Our behavior: this is fine — session was valid when created
└─ Mitigation: 30-minute session expiry limits the window

ERROR 3: Customer Deleted in Stripe
├─ Symptom: ensureCustomer() creates customer, but Stripe admin deleted it
├─ Handling: StripeCatalogSyncService detects 404, creates new customer
├─ Our DB: stripeCustomerId updated to new value
└─ Checkout proceeds with new customer

ERROR 4: Coupon Expired During Checkout
├─ Symptom: Coupon valid when session created, expired when user pays
├─ Stripe behavior: Stripe validates coupon at charge time
├─ If expired: checkout fails with coupon-specific error
├─ User sees: "Promotion code expired" on Stripe checkout page
└─ User can remove the code and pay full price on the same session

ERROR 5: User's Card Declined
├─ Symptom: Card fails on Stripe checkout page
├─ Stripe behavior: Shows error on checkout page, user can retry
├─ No webhook fired (payment didn't succeed)
├─ Our session stays OPEN until user succeeds or session expires
└─ We do nothing — Stripe handles the retry UX

ERROR 6: Webhook Delivery Delayed
├─ Symptom: Success redirect arrives but subscription not created yet
├─ Handling: Success page polls for up to 30 seconds
├─ If webhook arrives during polling: status → COMPLETE → show success
├─ If 30s timeout: show "Payment received, activating..." message
├─ Webhook WILL arrive eventually (Stripe retries for up to 3 days)
└─ Hourly reconciliation job (Module 2) catches any missed webhooks

ERROR 7: Network Error During Redirect
├─ Symptom: User's browser fails to reach success_url after payment
├─ Payment is ALREADY processed (webhook will fire regardless)
├─ User can check billing settings to see their new plan
├─ Email confirmation sent (regardless of redirect success)
└─ No money lost — worst case is a confused user (fixable via support)
```

---

## 29. Execution Order

### Phase P1 — Schema & Service (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma migration: CheckoutSession model + enums | 1.5h | Module 2 |
| P1.2 | CheckoutSessionService: createSubscriptionCheckout | 3h | P1.1, Module 1, Module 2 |
| P1.3 | CheckoutSessionService: createSetupCheckout | 1.5h | P1.1 |
| P1.4 | CheckoutSessionService: createUpgradeCheckout | 2h | P1.2 |
| P1.5 | Session status, markCompleted, markExpired helpers | 1h | P1.1 |
| P1.6 | Duplicate session prevention logic | 1h | P1.1 |
| P1.7 | Unit tests: all checkout service methods | 3h | P1.2-P1.6 |

### Phase P2 — Controller & DTOs (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | CheckoutController (all endpoints) | 1.5h | P1.2-P1.5 |
| P2.2 | DTOs: CreateCheckoutDto, SetupCheckoutDto | 0.5h | — |
| P2.3 | Checkout audit listener (event logging) | 1h | P1.2 |
| P2.4 | Abandoned session cleanup job (daily cron) | 1h | P1.5 |
| P2.5 | Integration tests: controller endpoints | 2h | P2.1 |

### Phase P3 — Frontend Foundation (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | Install @stripe/stripe-js, @stripe/react-stripe-js | 0.5h | — |
| P3.2 | StripeProvider: loadStripe with publishable key | 0.5h | P3.1 |
| P3.3 | CheckoutButton component (subscribe + trial CTA) | 2h | P3.2 |
| P3.4 | AddPaymentMethodForm (Stripe Elements) | 2.5h | P3.2 |
| P3.5 | Frontend routes: /billing/* | 0.5h | — |

### Phase P4 — Frontend Pages (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | PlansPage: plan comparison with pricing toggle | 3h | P3.3 |
| P4.2 | CheckoutSuccessPage: polling + success/pending states | 2h | P3.5 |
| P4.3 | PaymentAddedPage: setup-mode success | 0.5h | P3.5 |
| P4.4 | Update BillingPage to include "Add Card" with Elements | 1.5h | P3.4 |
| P4.5 | Responsive testing: all billing pages at phone width | 1h | P4.1-P4.4 |

### Phase P5 — Hardening & Testing (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Stripe test mode: verify all card scenarios | 2h | All |
| P5.2 | Stripe CLI webhook forwarding: test checkout.session.completed | 1.5h | P2.1 |
| P5.3 | 3D Secure flow: test with 3DS-required test card | 1h | P3.4 |
| P5.4 | Coupon flow: apply coupon in checkout, verify invoice | 1h | P1.2 |
| P5.5 | E2E tests: full checkout journeys | 3h | All |
| P5.6 | Prometheus metrics for checkout events | 1h | P1.2 |
| P5.7 | Rate limiting on checkout creation endpoint | 0.5h | P2.1 |
| P5.8 | BillingModule update + environment variable docs | 0.5h | All |

### Total Estimated Effort: ~45 hours (~6 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `stripe` | `^17.x` | Stripe SDK (checkout sessions, setup intents) | ✅ (Module 1) |
| `@stripe/stripe-js` | `^5.x` | Stripe.js browser SDK (Elements, confirmSetup) | ❌ NEW (frontend) |
| `@stripe/react-stripe-js` | `^3.x` | React bindings for Stripe Elements | ❌ NEW (frontend) |
| `class-validator` | `^0.14.x` | DTO validation | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |
| `@nestjs/schedule` | `^4.x` | Cron (abandoned session cleanup) | ✅ |
| `@nestjs/event-emitter` | `^2.x` | Event bus (checkout events) | ✅ |
| `antd` | `^5.x` | UI components (Card, Button, Result, etc.) | ✅ |
| `react-router-dom` | `^7.x` | Routing (success/cancel pages) | ✅ |

New npm dependencies: **2** (`@stripe/stripe-js`, `@stripe/react-stripe-js` — frontend only).

---

## Environment Variables

```bash
# Backend (already exist from Module 1):
STRIPE_SECRET_KEY=sk_test_...              # Stripe secret key
FRONTEND_URL=http://localhost:5173         # Frontend URL for redirects

# Frontend (NEW for Module 3):
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_...    # Stripe publishable key (safe for frontend)
```

---

> **Dependencies**: This module consumes the catalog from Module 1 (products, prices, coupons, Stripe sync) and the subscription lifecycle from Module 2 (subscription creation, upgrade, payment methods). It provides the checkout UI and payment collection mechanism that makes the subscription active. Without this module, there is no way to collect payment.

> **Next Module**: Billing Module 4 — Webhook & Event Processing Engine (receives Stripe webhooks: checkout.session.completed, invoice.paid, invoice.payment_failed, customer.subscription.updated, and routes them to the appropriate services defined in Modules 2 and 3).

## Backend execution update — 2026-10-31

**Implementation status: In progress (B50.3).** Added owner-only hosted Stripe Checkout for active recurring non-Enterprise prices, provider-side product/price/customer creation, same-tenant idempotency keys, a partial unique open-checkout guard, plan changes using provider proration, cancel/resume, payment-method default/detach, and Stripe Billing Portal sessions. Checkout return URLs come only from configured `BILLING_APP_URL`; redirects never update local subscription access. Verified subscription webhooks own the entitlement handoff. Billing is off by default; production needs live Stripe secrets, HTTPS return URL, migrations and a live payment/webhook rehearsal. Coupon, tax, checkout trial edge cases and all frontend work remain outside the implemented backend slice.
