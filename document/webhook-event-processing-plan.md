# Billing Module 4 — Webhook & Event Processing Engine (The Async Backbone)

## Execution amendment — 2026-10-26

- **Plan ID / stage:** INHOOK / F; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** SUB, JOBS. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own inbound signature verification, durable receipt, deduplication and reconciliation routing.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Delivery is at least once. Unique provider event ID and transactional state transitions provide idempotent processing, not an exactly-once guarantee for external effects.
- **Acceptance gate:** Invalid signature fails before parsing side effects; acknowledge only after durable receipt; concurrent duplicates, delayed events and DLQ replay are tested.
- **B50.4 implementation update — 2026-11-01:** Added an MFA-protected platform-admin replay route scoped by organization and provider event ID. It accepts only failed/dead receipts, serializes concurrent replay, resets the receipt and enqueues a fresh durable outbox event in one transaction, and writes tenant plus platform audit records using a reason code. Hosted Stripe signature, delivery and replay-drill evidence remain open.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress (2026-11-01). Signed receipt/outbox handling and MFA-gated platform replay are implemented; live provider signature and replay/delivery drills remain open.
> **Last updated**: 2026-10-26
> **Scope**: Stripe webhook reception, signature verification, event deduplication, idempotent handler dispatch, every Stripe event type our system consumes, internal event bus architecture, dead letter queue, retry strategy, event replay, observability, and the integration surface that connects Stripe's async events to Modules 1–3 and the Multi-Tenancy layer  
> **Depends on**: SUB, JOBS; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Stripe API (stripe@17.x) · BullMQ · Redis · prom-client

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Decision: Webhook Processing Pattern](#2-architecture-decision-webhook-processing-pattern)
3. [The Complete Stripe Event Catalog](#3-the-complete-stripe-event-catalog)
4. [Webhook Reception — The HTTP Endpoint](#4-webhook-reception--the-http-endpoint)
5. [Signature Verification — Preventing Forgery](#5-signature-verification--preventing-forgery)
6. [Event Deduplication — Idempotent Processing](#6-event-deduplication--idempotent-processing)
7. [Prisma Schema — Event Log & Dead Letter Queue](#7-prisma-schema--event-log--dead-letter-queue)
8. [Event Router — Dispatching to Handlers](#8-event-router--dispatching-to-handlers)
9. [Handler: checkout.session.completed](#9-handler-checkoutsessioncompleted)
10. [Handler: checkout.session.expired](#10-handler-checkoutsessionexpired)
11. [Handler: customer.subscription.created](#11-handler-customersubscriptioncreated)
12. [Handler: customer.subscription.updated](#12-handler-customersubscriptionupdated)
13. [Handler: customer.subscription.deleted](#13-handler-customersubscriptiondeleted)
14. [Handler: customer.subscription.trial_will_end](#14-handler-customersubscriptiontrial_will_end)
15. [Handler: invoice.finalized](#15-handler-invoicefinalized)
16. [Handler: invoice.paid](#16-handler-invoicepaid)
17. [Handler: invoice.payment_failed](#17-handler-invoicepayment_failed)
18. [Handler: setup_intent.succeeded](#18-handler-setup_intentsucceeded)
19. [Handler: payment_method.attached / detached](#19-handler-payment_methodattached--detached)
20. [Handler: customer.updated / customer.deleted](#20-handler-customerupdated--customerdeleted)
21. [Internal Event Bus — NestJS EventEmitter](#21-internal-event-bus--nestjs-eventemitter)
22. [Dead Letter Queue — Failed Event Recovery](#22-dead-letter-queue--failed-event-recovery)
23. [Retry Strategy](#23-retry-strategy)
24. [Event Replay — Re-Processing Past Events](#24-event-replay--re-processing-past-events)
25. [NestJS Module Architecture](#25-nestjs-module-architecture)
26. [Testing Strategy](#26-testing-strategy)
27. [Security Considerations](#27-security-considerations)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
AFTER MODULES 1 + 2 + 3, WE HAVE:
├─ Products and prices in our DB and Stripe (Module 1)
├─ Subscription lifecycle logic: create, upgrade, downgrade, cancel (Module 2)
├─ SubscriptionSyncService: knows HOW to sync a Stripe sub to our DB (Module 2)
├─ InvoiceSyncService: knows HOW to sync a Stripe invoice to our DB (Module 2)
├─ PaymentMethodService: knows HOW to sync a payment method (Module 2)
├─ CheckoutSessionService: knows HOW to mark a session complete (Module 3)
├─ OrgLifecycleService: knows HOW to suspend/reactivate an org (MT Module 4)
└─ All the HOW. None of the WHEN.

THE MISSING PIECE — WHEN:
├─ WHEN does a subscription become active? → Stripe tells us
├─ WHEN does an invoice get paid? → Stripe tells us
├─ WHEN does a payment fail? → Stripe tells us
├─ WHEN does a trial end? → Stripe tells us
├─ WHEN does a checkout session complete? → Stripe tells us
├─ WHEN does a payment method get attached? → Stripe tells us
└─ All of these arrive as WEBHOOKS — HTTP POST events from Stripe

WITHOUT THIS MODULE:
├─ Subscriptions are created but never confirmed
├─ Invoices are never recorded
├─ Payment failures go undetected → no dunning → no suspension
├─ Trials end silently (no notification, no conversion)
├─ Checkout sessions complete but nothing happens
├─ Payment methods are saved in Stripe but invisible to us
└─ The billing system is deaf

THIS MODULE IS THE EARS:
├─ Receives every Stripe event via a single webhook endpoint
├─ Verifies the signature (prevents forgery)
├─ Deduplicates events (Stripe may resend — we process once)
├─ Routes each event type to the correct handler
├─ Each handler calls the appropriate service from Modules 1-3
├─ Failed events go to a dead letter queue for retry
├─ Event log for debugging and audit trail
└─ The async backbone that makes the entire billing system work
```

### The Event Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  THE ASYNC BACKBONE                                                  │
│                                                                      │
│  STRIPE                    THIS MODULE               MODULES 1-3    │
│                                                                      │
│  ┌─────────┐               ┌──────────┐              ┌──────────┐  │
│  │ Checkout │──webhook──→  │ Receive  │──dispatch──→ │ Module 3 │  │
│  │ complete │               │ Verify   │              │ markDone │  │
│  └─────────┘               │ Dedup    │              └──────────┘  │
│                             │ Route    │                            │
│  ┌─────────┐               │ Handle   │              ┌──────────┐  │
│  │ Invoice │──webhook──→  │          │──dispatch──→ │ Module 2 │  │
│  │ paid    │               │          │              │ syncInv  │  │
│  └─────────┘               │          │              └──────────┘  │
│                             │          │                            │
│  ┌─────────┐               │          │              ┌──────────┐  │
│  │ Sub     │──webhook──→  │          │──dispatch──→ │ Module 2 │  │
│  │ updated │               │          │              │ syncSub  │  │
│  └─────────┘               │          │              └──────────┘  │
│                             │          │                            │
│  ┌─────────┐               │          │              ┌──────────┐  │
│  │ Payment │──webhook──→  │          │──dispatch──→ │ MT Mod 4 │  │
│  │ failed  │               │          │              │ suspend  │  │
│  └─────────┘               └──────────┘              └──────────┘  │
│                                 │                                   │
│                                 ▼                                   │
│                          ┌──────────┐                               │
│                          │ Event Log│  (PostgreSQL)                 │
│                          │ + DLQ    │  (for debugging + retry)      │
│                          └──────────┘                               │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. Architecture Decision: Webhook Processing Pattern

### Two Approaches

```
┌──────────────────────────────────────────────────────────────────────┐
│  APPROACH 1: SYNCHRONOUS (process in the request handler)           │
│                                                                      │
│  Stripe POST → verify → process handler → return 200                │
│                                                                      │
│  PROS:                                                               │
│  ├─ Simple: one function, no queues                                 │
│  ├─ Immediate: event processed right away                           │
│  ├─ Easy debugging: error happens in the request                    │
│  └─ Good for: small scale, few event types                          │
│                                                                      │
│  CONS:                                                               │
│  ├─ If handler takes > 20s: Stripe retries (thinking we failed)    │
│  ├─ If handler throws: Stripe gets a 5xx → retries → duplicates   │
│  ├─ No retry for OUR failures (DB down, service error)             │
│  ├─ Blocks the webhook endpoint during processing                   │
│  └─ At scale: can overwhelm the service                            │
│                                                                      │
│  ────────────────────────────────────────────────────────────────    │
│                                                                      │
│  APPROACH 2: ASYNC (enqueue + process in background)                │
│                                                                      │
│  Stripe POST → verify → dedup → enqueue → return 200               │
│  BullMQ worker → process handler → success or → DLQ                │
│                                                                      │
│  PROS:                                                               │
│  ├─ Always returns 200 fast (Stripe never retries unnecessarily)   │
│  ├─ Handler failures → automatic retry via BullMQ                  │
│  ├─ Dead letter queue for persistent failures                       │
│  ├─ Scales independently (add more workers)                         │
│  ├─ Event ordering within a subscription (BullMQ job groups)       │
│  └─ Industry standard for webhook processing                       │
│                                                                      │
│  CONS:                                                               │
│  ├─ More infrastructure: Redis + BullMQ                             │
│  ├─ Slight delay between event arrival and processing               │
│  ├─ More debugging surface area                                     │
│  └─ More complex than needed at very small scale                   │
│                                                                      │
│  ────────────────────────────────────────────────────────────────    │
│                                                                      │
│  OUR DECISION: HYBRID — Fast Sync + Async Fallback                  │
│                                                                      │
│  STEP 1: Receive + verify + dedup + log (synchronous — fast)       │
│  STEP 2: Try processing inline (synchronous — most events are fast)│
│  STEP 3: If inline fails or takes too long → enqueue to BullMQ    │
│  STEP 4: Return 200 to Stripe (always, after Step 1)              │
│                                                                      │
│  WHY HYBRID:                                                        │
│  ├─ Most handlers complete in <100ms (DB upsert + cache clear)     │
│  ├─ Inline processing gives immediate consistency                   │
│  ├─ BullMQ is the safety net for failures, not the primary path    │
│  ├─ We already have BullMQ from MT Module 4 (org-provision queue)  │
│  ├─ Simpler than pure-async for our scale                          │
│  └─ Can migrate to pure-async later if volume requires it          │
│                                                                      │
│  AT OUR SCALE (~100s of events/day), hybrid is right.              │
│  At 10K+ events/day, move to pure-async.                           │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. The Complete Stripe Event Catalog

### Every Event We Handle

```
┌──────────────────────────────────────────────────────────────────────┐
│  STRIPE EVENTS WE SUBSCRIBE TO                                      │
│                                                                      │
│  CHECKOUT EVENTS (Module 3 handlers):                               │
│  ├─ checkout.session.completed    → finalize checkout               │
│  └─ checkout.session.expired      → mark session expired            │
│                                                                      │
│  SUBSCRIPTION EVENTS (Module 2 handlers):                           │
│  ├─ customer.subscription.created → create local subscription      │
│  ├─ customer.subscription.updated → sync subscription state        │
│  ├─ customer.subscription.deleted → handle cancellation/expiry     │
│  └─ customer.subscription.trial_will_end → send trial reminder    │
│                                                                      │
│  INVOICE EVENTS (Module 2 handlers):                                │
│  ├─ invoice.finalized             → sync invoice to local DB       │
│  ├─ invoice.paid                  → confirm payment, sync invoice   │
│  └─ invoice.payment_failed        → trigger dunning flow           │
│                                                                      │
│  PAYMENT METHOD EVENTS (Module 2 handlers):                         │
│  ├─ payment_method.attached       → sync new payment method        │
│  └─ payment_method.detached       → remove local payment method    │
│                                                                      │
│  SETUP INTENT EVENTS (Module 2 handlers):                           │
│  └─ setup_intent.succeeded        → sync saved card from setup     │
│                                                                      │
│  CUSTOMER EVENTS (Module 1 handlers):                               │
│  ├─ customer.updated              → sync customer data (address)   │
│  └─ customer.deleted              → clear stripeCustomerId         │
│                                                                      │
│  TOTAL: 14 event types                                              │
│                                                                      │
│  EVENTS WE EXPLICITLY IGNORE (received but logged, not processed): │
│  ├─ charge.*                      → covered by invoice events      │
│  ├─ payment_intent.*              → covered by invoice/checkout     │
│  ├─ customer.source.*             → we use PaymentMethods, not src │
│  ├─ plan.*, price.*, product.*    → we push TO Stripe, not pull   │
│  ├─ invoice.created               → too early, wait for finalized  │
│  ├─ invoice.updated               → covered by finalized/paid     │
│  └─ subscription_schedule.*       → we don't use schedules yet    │
│                                                                      │
│  CONFIGURE IN STRIPE DASHBOARD:                                     │
│  Settings → Webhooks → Add endpoint                                │
│  URL: https://api.ourapp.com/webhooks/stripe                       │
│  Events: select only the 14 types above                            │
│  API version: 2025-04-30.basil (match our SDK)                     │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 4. Webhook Reception — The HTTP Endpoint

### The Controller

```typescript
// src/webhooks/controllers/stripe-webhook.controller.ts

import { Controller, Post, Req, Res, Headers, RawBodyRequest, HttpCode } from '@nestjs/common';
import { Request, Response } from 'express';
import { StripeWebhookService } from '../services/stripe-webhook.service';

@Controller('webhooks')
export class StripeWebhookController {
  constructor(private readonly webhookService: StripeWebhookService) {}

  @Post('stripe')
  @HttpCode(200)
  async handleStripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string,
    @Res() res: Response,
  ): Promise<void> {
    // CRITICAL: Return 200 as fast as possible.
    // Stripe waits max 20 seconds, then retries.
    // We acknowledge receipt immediately, then process.

    try {
      // Step 1: Verify signature + parse event (sync, fast)
      const event = this.webhookService.verifyAndParse(req.rawBody!, signature);

      // Step 2: Deduplicate (sync, fast — Redis check)
      const isDuplicate = await this.webhookService.isDuplicate(event.id);
      if (isDuplicate) {
        res.status(200).json({ received: true, duplicate: true });
        return;
      }

      // Step 3: Log event (sync, fast — DB insert)
      await this.webhookService.logEvent(event);

      // Step 4: Return 200 to Stripe BEFORE processing
      res.status(200).json({ received: true });

      // Step 5: Process the event (async — after response sent)
      // Using setImmediate to process after the response is flushed
      setImmediate(async () => {
        await this.webhookService.processEvent(event);
      });
    } catch (error) {
      if (error.message?.includes('signature')) {
        res.status(400).json({ error: 'Invalid signature' });
      } else {
        // Log the error but still return 200 to prevent Stripe retries
        // The event is logged and can be replayed
        console.error('Webhook processing error:', error);
        res.status(200).json({ received: true, processing: 'deferred' });
      }
    }
  }
}
```

### Raw Body Configuration

```typescript
// src/main.ts — CRITICAL: Enable raw body for webhook signature verification

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true, // Enable raw body parsing
  });

  // Configure raw body for the webhook endpoint
  // Stripe requires the EXACT raw body for signature verification
  // If the body is parsed (JSON.parse) before verification, it fails

  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  await app.listen(3000);
}
bootstrap();
```

### Why Raw Body Matters

```
THE RAW BODY TRAP (most common Stripe webhook bug):

PROBLEM:
├─ NestJS (Express) auto-parses JSON request bodies
├─ The parsed-and-re-serialized body ≠ the original raw body
├─ Stripe's signature is computed over the ORIGINAL raw bytes
├─ If we verify against the parsed body → signature mismatch → 400
└─ This breaks silently: everything looks right but verification fails

SOLUTION:
├─ NestFactory.create({ rawBody: true }) — NestJS 10+ built-in
├─ Access via req.rawBody (Buffer) in the controller
├─ Pass req.rawBody to stripe.webhooks.constructEvent()
├─ The raw body is the untouched bytes from the HTTP request
└─ This is the #1 gotcha in Stripe webhook integration

ALTERNATIVE (if rawBody option doesn't work):
├─ Use body-parser with verify callback:
│  app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));
├─ This skips JSON parsing for the webhook endpoint only
└─ All other endpoints still get parsed JSON
```

---

## 5. Signature Verification — Preventing Forgery

### How It Works

```
STRIPE WEBHOOK SIGNATURE VERIFICATION:

WHAT STRIPE SENDS:
├─ Header: stripe-signature: t=1234567890,v1=abc123...
├─ t: Unix timestamp of the event
├─ v1: HMAC-SHA256(timestamp + "." + rawBody, webhookSecret)

WHAT WE VERIFY:
├─ Compute our own HMAC using the webhook endpoint secret
├─ Compare our HMAC to Stripe's v1 value
├─ Also check timestamp is within tolerance (default 300 seconds)
├─ This proves:
│  a. The event came from Stripe (not a forged request)
│  b. The payload was not tampered with in transit
│  c. The event is recent (not a replay from months ago)
└─ stripe.webhooks.constructEvent() does all of this

THE SECRET:
├─ Each webhook endpoint has its own secret: whsec_...
├─ Generated by Stripe when you create the endpoint
├─ Stored in our env: STRIPE_WEBHOOK_SECRET=whsec_...
├─ NEVER logged, NEVER in version control
├─ Different for test mode vs live mode
└─ Can be rotated in Stripe Dashboard if compromised
```

```typescript
// src/webhooks/services/stripe-webhook.service.ts — verification

import Stripe from 'stripe';

verifyAndParse(rawBody: Buffer, signature: string): Stripe.Event {
  try {
    return this.stripe.webhooks.constructEvent(
      rawBody,
      signature,
      this.webhookSecret,
    );
  } catch (err) {
    throw new Error(`Stripe signature verification failed: ${err.message}`);
  }
}
```

---

## 6. Event Deduplication — Idempotent Processing

### Why Deduplication Is Necessary

```
STRIPE SENDS EVENTS MORE THAN ONCE:

REASONS:
├─ Stripe retries on non-2xx responses (up to 72 hours, ~16 attempts)
├─ Network issues cause Stripe to retry
├─ Our 200 response may not reach Stripe → retry
├─ Manual replay from Stripe Dashboard
├─ Customer actions that fire overlapping events
└─ Stripe explicitly says: "your webhook handlers must be idempotent"

WITHOUT DEDUPLICATION:
├─ subscription.updated fires → we update org plan
├─ Stripe retries → we update org plan AGAIN (wasteful but harmless)
├─ invoice.paid fires → we sync invoice
├─ Stripe retries → we sync invoice AGAIN (upsert — harmless)
├─ BUT: some handlers send emails or trigger side effects
│  ├─ Trial ending reminder → sent twice → user annoyed
│  ├─ Payment failed email → sent twice → user panics
│  └─ Org suspended → suspended twice → race condition
└─ Deduplication prevents ALL of this

OUR STRATEGY: REDIS SET + DB LOG

FAST PATH (Redis — check before processing):
├─ Key: stripe:event:{eventId}
├─ Value: 1 (exists = already processed)
├─ TTL: 72 hours (matches Stripe's retry window)
├─ Check: SETNX returns 0 if key exists → duplicate
└─ ~0.1ms per check

DURABLE PATH (PostgreSQL — permanent log):
├─ StripeEvent table: stores every event we receive
├─ stripeEventId: unique index → insert fails on duplicate
├─ Used for: audit trail, event replay, debugging
└─ The Redis check prevents us from hitting the DB for retries
```

```typescript
// src/webhooks/services/stripe-webhook.service.ts — deduplication

async isDuplicate(eventId: string): Promise<boolean> {
  // Fast path: Redis check
  const key = `stripe:event:${eventId}`;
  const wasSet = await this.redis.set(key, '1', 'EX', 259200, 'NX'); // 72h TTL, NX = only if not exists
  // wasSet === 'OK' → first time (not duplicate)
  // wasSet === null → already exists (duplicate)
  return wasSet === null;
}
```

---

## 7. Prisma Schema — Event Log & Dead Letter Queue

```prisma
// ─── Enums ───

enum WebhookEventStatus {
  RECEIVED     // Logged, not yet processed
  PROCESSING   // Handler is running
  PROCESSED    // Handler completed successfully
  FAILED       // Handler threw an error (will retry or go to DLQ)
  DEAD         // All retries exhausted — in dead letter queue
  SKIPPED      // Event type not handled (logged only)
}

// ─── Models ───

model StripeEvent {
  id             String             @id @default(uuid()) @db.Uuid
  stripeEventId  String             @unique @map("stripe_event_id")
  type           String             // "checkout.session.completed"
  apiVersion     String?            @map("api_version")
  status         WebhookEventStatus @default(RECEIVED)
  payload        Json               // Full Stripe event object
  organizationId String?            @map("organization_id") @db.Uuid
  error          String?            // Error message if FAILED
  retryCount     Int                @default(0) @map("retry_count")
  processedAt    DateTime?          @map("processed_at")
  createdAt      DateTime           @default(now()) @map("created_at")
  updatedAt      DateTime           @updatedAt @map("updated_at")

  @@index([type, status])
  @@index([organizationId])
  @@index([status, createdAt])
  @@index([stripeEventId])
  @@map("stripe_events")
}
```

### Why We Store the Full Payload

```
REASONS FOR STORING THE COMPLETE STRIPE EVENT:

├─ DEBUGGING: When something goes wrong, we can see EXACTLY what
│  Stripe sent without going to the Stripe Dashboard
│
├─ REPLAY: If a handler had a bug, we can fix the code and
│  re-process the event from our DB (no Stripe dependency)
│
├─ AUDIT: Compliance may require proof of what data we received
│  and when we processed it
│
├─ RECOVERY: If our handler services are temporarily broken,
│  the events are safely stored for later processing
│
├─ INVESTIGATION: Support can look up "what happened to org X's
│  subscription" by querying events for that org
│
└─ COST: A single Stripe event is ~1-3 KB of JSON.
   At 1,000 events/day, that's ~3 MB/day = ~90 MB/month.
   Storage is cheap. Information loss is expensive.
```

---

## 8. Event Router — Dispatching to Handlers

### The Router Pattern

```typescript
// src/webhooks/services/stripe-webhook.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import Stripe from 'stripe';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { EventEmitter2 } from '@nestjs/event-emitter';

// Handler imports
import { CheckoutEventHandler } from '../handlers/checkout-event.handler';
import { SubscriptionEventHandler } from '../handlers/subscription-event.handler';
import { InvoiceEventHandler } from '../handlers/invoice-event.handler';
import { PaymentMethodEventHandler } from '../handlers/payment-method-event.handler';
import { CustomerEventHandler } from '../handlers/customer-event.handler';

@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);
  private readonly webhookSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject('STRIPE_CLIENT') private readonly stripe: Stripe,
    private readonly redis: RedisService,
    @InjectQueue('webhook-retry') private readonly retryQueue: Queue,
    private readonly eventEmitter: EventEmitter2,
    private readonly checkoutHandler: CheckoutEventHandler,
    private readonly subscriptionHandler: SubscriptionEventHandler,
    private readonly invoiceHandler: InvoiceEventHandler,
    private readonly paymentMethodHandler: PaymentMethodEventHandler,
    private readonly customerHandler: CustomerEventHandler,
  ) {
    this.webhookSecret = process.env.STRIPE_WEBHOOK_SECRET!;
  }

  verifyAndParse(rawBody: Buffer, signature: string): Stripe.Event {
    return this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
  }

  async isDuplicate(eventId: string): Promise<boolean> {
    const key = `stripe:event:${eventId}`;
    const result = await this.redis.set(key, '1', 'EX', 259200, 'NX');
    return result === null;
  }

  async logEvent(event: Stripe.Event): Promise<void> {
    const orgId = this.extractOrgId(event);

    await this.prisma.db.stripeEvent.upsert({
      where: { stripeEventId: event.id },
      update: {},
      create: {
        stripeEventId: event.id,
        type: event.type,
        apiVersion: event.api_version,
        status: 'RECEIVED',
        payload: event as unknown as Prisma.JsonObject,
        organizationId: orgId,
      },
    });
  }

  async processEvent(event: Stripe.Event): Promise<void> {
    const startTime = Date.now();

    try {
      // Mark as processing
      await this.prisma.db.stripeEvent.updateMany({
        where: { stripeEventId: event.id },
        data: { status: 'PROCESSING' },
      });

      // Route to handler
      await this.routeEvent(event);

      // Mark as processed
      await this.prisma.db.stripeEvent.updateMany({
        where: { stripeEventId: event.id },
        data: {
          status: 'PROCESSED',
          processedAt: new Date(),
        },
      });

      // Metrics
      const duration = (Date.now() - startTime) / 1000;
      this.eventEmitter.emit('webhook.processed', {
        type: event.type,
        duration,
        eventId: event.id,
      });

      this.logger.log(`Processed ${event.type} (${event.id}) in ${duration}s`);
    } catch (error) {
      this.logger.error(`Failed to process ${event.type} (${event.id}): ${error.message}`);

      // Update event record with error
      await this.prisma.db.stripeEvent.updateMany({
        where: { stripeEventId: event.id },
        data: {
          status: 'FAILED',
          error: error.message,
          retryCount: { increment: 1 },
        },
      });

      // Enqueue for retry
      await this.enqueueRetry(event);
    }
  }

  private async routeEvent(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      // ─── Checkout ───
      case 'checkout.session.completed':
        return this.checkoutHandler.handleCompleted(event);
      case 'checkout.session.expired':
        return this.checkoutHandler.handleExpired(event);

      // ─── Subscription ───
      case 'customer.subscription.created':
        return this.subscriptionHandler.handleCreated(event);
      case 'customer.subscription.updated':
        return this.subscriptionHandler.handleUpdated(event);
      case 'customer.subscription.deleted':
        return this.subscriptionHandler.handleDeleted(event);
      case 'customer.subscription.trial_will_end':
        return this.subscriptionHandler.handleTrialWillEnd(event);

      // ─── Invoice ───
      case 'invoice.finalized':
        return this.invoiceHandler.handleFinalized(event);
      case 'invoice.paid':
        return this.invoiceHandler.handlePaid(event);
      case 'invoice.payment_failed':
        return this.invoiceHandler.handlePaymentFailed(event);

      // ─── Payment Method ───
      case 'payment_method.attached':
        return this.paymentMethodHandler.handleAttached(event);
      case 'payment_method.detached':
        return this.paymentMethodHandler.handleDetached(event);

      // ─── Setup Intent ───
      case 'setup_intent.succeeded':
        return this.paymentMethodHandler.handleSetupSucceeded(event);

      // ─── Customer ───
      case 'customer.updated':
        return this.customerHandler.handleUpdated(event);
      case 'customer.deleted':
        return this.customerHandler.handleDeleted(event);

      // ─── Unhandled ───
      default:
        this.logger.warn(`Unhandled event type: ${event.type}`);
        await this.prisma.db.stripeEvent.updateMany({
          where: { stripeEventId: event.id },
          data: { status: 'SKIPPED' },
        });
    }
  }

  private extractOrgId(event: Stripe.Event): string | null {
    const obj = event.data.object as any;
    return obj?.metadata?.org_id
      ?? obj?.subscription_data?.metadata?.org_id
      ?? null;
  }

  private async enqueueRetry(event: Stripe.Event): Promise<void> {
    const eventRecord = await this.prisma.db.stripeEvent.findUnique({
      where: { stripeEventId: event.id },
      select: { retryCount: true },
    });

    const retryCount = eventRecord?.retryCount ?? 0;
    const maxRetries = 5;

    if (retryCount >= maxRetries) {
      // Move to dead letter queue
      await this.prisma.db.stripeEvent.updateMany({
        where: { stripeEventId: event.id },
        data: { status: 'DEAD' },
      });
      this.eventEmitter.emit('webhook.dead_letter', {
        eventId: event.id,
        type: event.type,
        retryCount,
      });
      return;
    }

    // Exponential backoff: 10s, 30s, 90s, 270s, 810s
    const delay = Math.pow(3, retryCount) * 10 * 1000;

    await this.retryQueue.add(
      'retry-webhook',
      { stripeEventId: event.id, payload: event },
      {
        delay,
        attempts: 1,
        removeOnComplete: true,
      },
    );
  }
}
```

---

## 9. Handler: checkout.session.completed

```typescript
// src/webhooks/handlers/checkout-event.handler.ts

import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { CheckoutSessionService } from '../../billing/services/checkout-session.service';
import { SubscriptionSyncService } from '../../billing/services/subscription-sync.service';
import { PaymentMethodService } from '../../billing/services/payment-method.service';
import { Inject } from '@nestjs/common';

@Injectable()
export class CheckoutEventHandler {
  private readonly logger = new Logger(CheckoutEventHandler.name);

  constructor(
    private readonly checkoutService: CheckoutSessionService,
    private readonly subscriptionSync: SubscriptionSyncService,
    private readonly paymentMethodService: PaymentMethodService,
    @Inject('STRIPE_CLIENT') private readonly stripe: Stripe,
  ) {}

  async handleCompleted(event: Stripe.Event): Promise<void> {
    const session = event.data.object as Stripe.Checkout.Session;

    this.logger.log(
      `Checkout completed: ${session.id}, mode: ${session.mode}, ` +
      `org: ${session.metadata?.org_id}`,
    );

    // Mark our local CheckoutSession as COMPLETE
    await this.checkoutService.markCompleted(session.id);

    if (session.mode === 'subscription') {
      // Stripe already created the subscription.
      // Retrieve it and sync to our DB.
      const subscriptionId = session.subscription as string;
      const stripeSubscription = await this.stripe.subscriptions.retrieve(
        subscriptionId,
        { expand: ['items.data.price.product'] },
      );

      await this.subscriptionSync.syncFromStripe(stripeSubscription);

      // If this was an upgrade checkout (replaces an old subscription)
      const oldSubId = session.metadata?.old_subscription_id
        ?? stripeSubscription.metadata?.replaces_subscription;
      if (oldSubId) {
        await this.stripe.subscriptions.cancel(oldSubId);
        this.logger.log(`Canceled old subscription ${oldSubId} after upgrade checkout`);
      }
    }

    if (session.mode === 'setup') {
      // Card was saved via SetupIntent (trial conversion)
      const setupIntentId = session.setup_intent as string;
      const setupIntent = await this.stripe.setupIntents.retrieve(setupIntentId);

      if (setupIntent.payment_method) {
        const pmId = setupIntent.payment_method as string;
        const pm = await this.stripe.paymentMethods.retrieve(pmId);
        const orgId = session.metadata?.org_id;

        if (orgId) {
          await this.paymentMethodService.syncPaymentMethod(pm, orgId);
          // Set as default on the customer
          await this.stripe.customers.update(session.customer as string, {
            invoice_settings: { default_payment_method: pmId },
          });
          // Mark as default locally
          const localPm = await this.paymentMethodService.findByStripeId(pmId);
          if (localPm) {
            await this.paymentMethodService.setDefault(orgId, localPm.id);
          }
        }
      }
    }
  }

  async handleExpired(event: Stripe.Event): Promise<void> {
    const session = event.data.object as Stripe.Checkout.Session;
    this.logger.log(`Checkout expired: ${session.id}`);
    await this.checkoutService.markExpired(session.id);
  }
}
```

---

## 10. Handler: checkout.session.expired

Handled in `CheckoutEventHandler.handleExpired()` above.

```
FLOW:
├─ Stripe fires when a Checkout Session expires (30 minutes for us)
├─ We mark our local CheckoutSession as EXPIRED
├─ No further action needed
├─ Analytics: track abandonment rate
└─ Optional: trigger follow-up email to OWNER
   "You didn't finish subscribing. Ready to try again?"
```

---

## 11. Handler: customer.subscription.created

```typescript
// src/webhooks/handlers/subscription-event.handler.ts

import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { SubscriptionSyncService } from '../../billing/services/subscription-sync.service';
import { EmailService } from '../../email/email.service';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class SubscriptionEventHandler {
  private readonly logger = new Logger(SubscriptionEventHandler.name);

  constructor(
    private readonly subscriptionSync: SubscriptionSyncService,
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
  ) {}

  async handleCreated(event: Stripe.Event): Promise<void> {
    const sub = event.data.object as Stripe.Subscription;

    this.logger.log(
      `Subscription created: ${sub.id}, status: ${sub.status}, ` +
      `org: ${sub.metadata?.org_id}`,
    );

    // SubscriptionSyncService handles:
    // - Upsert local Subscription record
    // - Update OrgPlan based on subscription status
    // - Clear feature flag and quota caches
    // - Emit org.plan_changed event
    await this.subscriptionSync.syncFromStripe(sub);

    // Send welcome email based on status
    const orgId = sub.metadata?.org_id;
    if (orgId) {
      const owner = await this.findOrgOwner(orgId);
      if (owner) {
        if (sub.status === 'trialing') {
          await this.emailService.send({
            to: owner.email,
            template: 'trial-started',
            data: {
              userName: owner.name,
              planName: sub.metadata?.org_plan,
              trialEndDate: new Date(sub.trial_end! * 1000),
            },
          });
        } else if (sub.status === 'active') {
          await this.emailService.send({
            to: owner.email,
            template: 'subscription-activated',
            data: {
              userName: owner.name,
              planName: sub.metadata?.org_plan,
            },
          });
        }
      }
    }
  }

  async handleUpdated(event: Stripe.Event): Promise<void> {
    const sub = event.data.object as Stripe.Subscription;
    const previousAttributes = event.data.previous_attributes as Partial<Stripe.Subscription> | undefined;

    this.logger.log(
      `Subscription updated: ${sub.id}, status: ${sub.status}, ` +
      `changed: ${Object.keys(previousAttributes || {}).join(', ')}`,
    );

    // Sync all subscription changes
    await this.subscriptionSync.syncFromStripe(sub);

    // Detect specific transitions for targeted actions
    if (previousAttributes?.status && previousAttributes.status !== sub.status) {
      await this.handleStatusTransition(
        sub,
        previousAttributes.status,
        sub.status,
      );
    }
  }

  async handleDeleted(event: Stripe.Event): Promise<void> {
    const sub = event.data.object as Stripe.Subscription;

    this.logger.log(`Subscription deleted: ${sub.id}, org: ${sub.metadata?.org_id}`);

    // Sync with status = 'canceled'
    await this.subscriptionSync.syncFromStripe(sub);

    // Send cancellation email
    const orgId = sub.metadata?.org_id;
    if (orgId) {
      const owner = await this.findOrgOwner(orgId);
      if (owner) {
        await this.emailService.send({
          to: owner.email,
          template: 'subscription-canceled',
          data: { userName: owner.name, planName: sub.metadata?.org_plan },
        });
      }
    }
  }

  async handleTrialWillEnd(event: Stripe.Event): Promise<void> {
    const sub = event.data.object as Stripe.Subscription;

    // Stripe fires this 3 days before trial ends
    this.logger.log(`Trial ending soon: ${sub.id}, org: ${sub.metadata?.org_id}`);

    const orgId = sub.metadata?.org_id;
    if (!orgId) return;

    // Check if user has a payment method
    const paymentMethods = await this.prisma.db.paymentMethod.findMany({
      where: { organizationId: orgId },
    });

    const owner = await this.findOrgOwner(orgId);
    if (!owner) return;

    const trialEnd = new Date(sub.trial_end! * 1000);
    const daysLeft = Math.ceil((trialEnd.getTime() - Date.now()) / 86400000);

    if (paymentMethods.length === 0) {
      // No card: send urgent email
      await this.emailService.send({
        to: owner.email,
        template: 'trial-ending-no-card',
        data: {
          userName: owner.name,
          planName: sub.metadata?.org_plan,
          daysLeft,
          addPaymentUrl: `${process.env.FRONTEND_URL}/settings/billing/payment`,
        },
      });
    } else {
      // Has card: send informational email
      await this.emailService.send({
        to: owner.email,
        template: 'trial-ending-has-card',
        data: {
          userName: owner.name,
          planName: sub.metadata?.org_plan,
          daysLeft,
          billingUrl: `${process.env.FRONTEND_URL}/settings/billing`,
        },
      });
    }
  }

  private async handleStatusTransition(
    sub: Stripe.Subscription,
    from: string,
    to: string,
  ): Promise<void> {
    const orgId = sub.metadata?.org_id;
    if (!orgId) return;
    const owner = await this.findOrgOwner(orgId);

    this.logger.log(`Subscription ${sub.id} transitioned: ${from} → ${to}`);

    switch (to) {
      case 'active':
        if (from === 'trialing') {
          // Trial converted to paid
          if (owner) {
            await this.emailService.send({
              to: owner.email,
              template: 'trial-converted',
              data: { userName: owner.name, planName: sub.metadata?.org_plan },
            });
          }
        } else if (from === 'past_due') {
          // Payment recovered
          if (owner) {
            await this.emailService.send({
              to: owner.email,
              template: 'payment-recovered',
              data: { userName: owner.name },
            });
          }
        }
        break;

      case 'past_due':
        // First payment failure — email is handled by invoice.payment_failed
        break;

      case 'unpaid':
        // All retries exhausted — org will be suspended by Module 2's cron job
        if (owner) {
          await this.emailService.send({
            to: owner.email,
            template: 'subscription-unpaid',
            data: {
              userName: owner.name,
              billingUrl: `${process.env.FRONTEND_URL}/settings/billing`,
            },
          });
        }
        break;

      case 'canceled':
        // Handled by handleDeleted (Stripe fires both updated and deleted)
        break;
    }
  }

  private async findOrgOwner(orgId: string) {
    const membership = await this.prisma.db.membership.findFirst({
      where: { organizationId: orgId, role: 'OWNER' },
      include: { user: { select: { email: true, name: true } } },
    });
    return membership?.user ?? null;
  }
}
```

---

## 12. Handler: customer.subscription.updated

Handled in `SubscriptionEventHandler.handleUpdated()` above (Section 11).

```
KEY BEHAVIORS:

customer.subscription.updated fires for:
├─ Status changes (trialing → active, active → past_due, etc.)
├─ Plan changes (upgrade/downgrade)
├─ Interval changes (monthly → annual)
├─ cancel_at_period_end changes (cancellation scheduled/unscheduled)
├─ Trial end changes
├─ Payment method changes on the subscription
└─ Any metadata changes

PREVIOUS_ATTRIBUTES:
├─ event.data.previous_attributes contains ONLY the fields that changed
├─ If status changed: previous_attributes.status = old status
├─ If items changed: previous_attributes.items = old items
├─ We use this to detect WHICH transition happened
└─ This is how we know it's trialing→active vs active→past_due

IDEMPOTENCY:
├─ SubscriptionSyncService.syncFromStripe() uses upsert
├─ Multiple calls with the same data = same result
├─ Status changes are compared: if org.plan already matches, no-op
└─ Cache invalidation is idempotent (clearing an empty cache is fine)
```

---

## 13. Handler: customer.subscription.deleted

Handled in `SubscriptionEventHandler.handleDeleted()` above (Section 11).

```
WHEN THIS FIRES:
├─ Subscription is fully canceled (end of period reached)
├─ Subscription is immediately canceled (admin or API)
├─ Trial ended without payment method (auto-cancel)
├─ All payment retries failed and Stripe cancels
└─ Manual cancellation from Stripe Dashboard

ACTION:
├─ syncFromStripe() sets local status → CANCELED
├─ syncOrgPlan() sets org.plan → FREE
├─ Feature flag and quota caches cleared
├─ Cancellation email sent to OWNER
└─ Resources above FREE limits become read-only (not deleted)
```

---

## 14. Handler: customer.subscription.trial_will_end

Handled in `SubscriptionEventHandler.handleTrialWillEnd()` above (Section 11).

```
WHEN THIS FIRES:
├─ Exactly 3 days before the trial ends
├─ Fired by Stripe automatically (we don't schedule this)
└─ One of the most conversion-critical moments in the product

TWO EMAIL VARIANTS:
├─ HAS CARD: "Your trial converts to paid in 3 days. All good!"
└─ NO CARD: "Your trial ends in 3 days. Add a card to keep features."
   ├─ Includes direct link to add payment method
   └─ This email drives trial → paid conversion
```

---

## 15. Handler: invoice.finalized

```typescript
// src/webhooks/handlers/invoice-event.handler.ts

import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { InvoiceSyncService } from '../../billing/services/invoice-sync.service';
import { EmailService } from '../../email/email.service';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class InvoiceEventHandler {
  private readonly logger = new Logger(InvoiceEventHandler.name);

  constructor(
    private readonly invoiceSync: InvoiceSyncService,
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
  ) {}

  async handleFinalized(event: Stripe.Event): Promise<void> {
    const invoice = event.data.object as Stripe.Invoice;
    this.logger.log(`Invoice finalized: ${invoice.id}, total: ${invoice.total}`);

    // Sync to local DB (upsert)
    await this.invoiceSync.syncInvoice(invoice);
  }

  async handlePaid(event: Stripe.Event): Promise<void> {
    const invoice = event.data.object as Stripe.Invoice;
    this.logger.log(`Invoice paid: ${invoice.id}, amount: ${invoice.amount_paid}`);

    // Sync to local DB (updates status to PAID, sets paidAt)
    await this.invoiceSync.syncInvoice(invoice);

    // Send receipt email
    const orgId = invoice.metadata?.org_id
      ?? (invoice.subscription
        ? await this.getOrgIdFromSubscription(invoice.subscription as string)
        : null);

    if (orgId) {
      const owner = await this.findOrgOwner(orgId);
      if (owner) {
        await this.emailService.send({
          to: owner.email,
          template: 'payment-receipt',
          data: {
            userName: owner.name,
            amount: invoice.amount_paid,
            currency: invoice.currency,
            invoiceNumber: invoice.number,
            invoiceUrl: invoice.hosted_invoice_url,
            invoicePdf: invoice.invoice_pdf,
          },
        });
      }
    }
  }

  async handlePaymentFailed(event: Stripe.Event): Promise<void> {
    const invoice = event.data.object as Stripe.Invoice;
    this.logger.log(
      `Invoice payment failed: ${invoice.id}, attempt: ${invoice.attempt_count}`,
    );

    // Sync to local DB
    await this.invoiceSync.syncInvoice(invoice);

    // Send payment failure email
    const orgId = invoice.metadata?.org_id
      ?? (invoice.subscription
        ? await this.getOrgIdFromSubscription(invoice.subscription as string)
        : null);

    if (orgId) {
      const owner = await this.findOrgOwner(orgId);
      if (owner) {
        const isFirstAttempt = invoice.attempt_count === 1;
        await this.emailService.send({
          to: owner.email,
          template: isFirstAttempt ? 'payment-failed' : 'payment-failed-retry',
          data: {
            userName: owner.name,
            amount: invoice.amount_due,
            currency: invoice.currency,
            attemptCount: invoice.attempt_count,
            nextRetryDate: invoice.next_payment_attempt
              ? new Date(invoice.next_payment_attempt * 1000)
              : null,
            updatePaymentUrl: `${process.env.FRONTEND_URL}/settings/billing/payment`,
          },
        });
      }
    }
  }

  private async getOrgIdFromSubscription(stripeSubId: string): Promise<string | null> {
    const sub = await this.prisma.db.subscription.findUnique({
      where: { stripeSubscriptionId: stripeSubId },
      select: { organizationId: true },
    });
    return sub?.organizationId ?? null;
  }

  private async findOrgOwner(orgId: string) {
    const membership = await this.prisma.db.membership.findFirst({
      where: { organizationId: orgId, role: 'OWNER' },
      include: { user: { select: { email: true, name: true } } },
    });
    return membership?.user ?? null;
  }
}
```

---

## 16. Handler: invoice.paid

Handled in `InvoiceEventHandler.handlePaid()` above (Section 15).

```
WHAT THIS EVENT MEANS:
├─ A subscription invoice was successfully charged
├─ Could be: first payment, renewal, or proration charge
├─ The invoice amount has been collected from the card
├─ Stripe has created a Charge and a PaymentIntent (we don't need to track those)

OUR ACTION:
├─ Sync the invoice: upsert with status PAID, paidAt timestamp
├─ Send payment receipt email with:
│  ├─ Amount paid
│  ├─ Invoice number
│  ├─ Link to hosted invoice page (Stripe)
│  └─ Link to PDF download (Stripe)
└─ No plan changes — the subscription status drives plan changes,
   not individual invoice payments
```

---

## 17. Handler: invoice.payment_failed

Handled in `InvoiceEventHandler.handlePaymentFailed()` above (Section 15).

```
THE DUNNING TRIGGER:
├─ This is the START of the dunning timeline from Module 2, Section 12
├─ Day 0: invoice.payment_failed → email "Update your payment method"
├─ Stripe Smart Retries handle the retry schedule automatically
├─ Each retry that fails fires another invoice.payment_failed
│  (attempt_count increments: 1, 2, 3...)
├─ Meanwhile, customer.subscription.updated fires with status: "past_due"
│  → SubscriptionSyncService keeps our local sub in sync
├─ After all retries fail: customer.subscription.updated → status: "unpaid"
│  → SubscriptionSyncService → OrgLifecycleService.suspend()
├─ Module 2's cron job (BillingCronService) handles:
│  → suspendPastDueOrgs() after 14 days past_due
│  → cancelUnpaidSubscriptions() after 30 days unpaid
└─ This webhook handler sends the EMAIL. Module 2 handles the ENFORCEMENT.
```

---

## 18. Handler: setup_intent.succeeded

```typescript
// src/webhooks/handlers/payment-method-event.handler.ts

import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { PaymentMethodService } from '../../billing/services/payment-method.service';
import { PrismaService } from '../../database/prisma.service';
import { Inject } from '@nestjs/common';

@Injectable()
export class PaymentMethodEventHandler {
  private readonly logger = new Logger(PaymentMethodEventHandler.name);

  constructor(
    private readonly paymentMethodService: PaymentMethodService,
    private readonly prisma: PrismaService,
    @Inject('STRIPE_CLIENT') private readonly stripe: Stripe,
  ) {}

  async handleSetupSucceeded(event: Stripe.Event): Promise<void> {
    const setupIntent = event.data.object as Stripe.SetupIntent;
    const orgId = setupIntent.metadata?.org_id;

    this.logger.log(`SetupIntent succeeded: ${setupIntent.id}, org: ${orgId}`);

    if (!orgId || !setupIntent.payment_method) return;

    const pmId = setupIntent.payment_method as string;
    const pm = await this.stripe.paymentMethods.retrieve(pmId);

    // Sync payment method to our DB
    await this.paymentMethodService.syncPaymentMethod(pm, orgId);

    // If this is the first/only card, set as default
    const existingMethods = await this.prisma.db.paymentMethod.findMany({
      where: { organizationId: orgId },
    });

    if (existingMethods.length <= 1) {
      // Set as default on Stripe customer
      const org = await this.prisma.db.organization.findUnique({
        where: { id: orgId },
        select: { stripeCustomerId: true },
      });
      if (org?.stripeCustomerId) {
        await this.stripe.customers.update(org.stripeCustomerId, {
          invoice_settings: { default_payment_method: pmId },
        });
      }
      // Set as default locally
      const localPm = await this.paymentMethodService.findByStripeId(pmId);
      if (localPm) {
        await this.paymentMethodService.setDefault(orgId, localPm.id);
      }
    }
  }

  async handleAttached(event: Stripe.Event): Promise<void> {
    const pm = event.data.object as Stripe.PaymentMethod;
    const customerId = pm.customer as string;

    this.logger.log(`PaymentMethod attached: ${pm.id}, customer: ${customerId}`);

    // Find org by stripeCustomerId
    const org = await this.prisma.db.organization.findFirst({
      where: { stripeCustomerId: customerId },
      select: { id: true },
    });

    if (org) {
      await this.paymentMethodService.syncPaymentMethod(pm, org.id);
    }
  }

  async handleDetached(event: Stripe.Event): Promise<void> {
    const pm = event.data.object as Stripe.PaymentMethod;

    this.logger.log(`PaymentMethod detached: ${pm.id}`);

    // Remove from our DB
    await this.prisma.db.paymentMethod.deleteMany({
      where: { stripePaymentMethodId: pm.id },
    });
  }
}
```

---

## 19. Handler: payment_method.attached / detached

Handled in `PaymentMethodEventHandler` above (Section 18).

```
ATTACHED:
├─ Fires when a PaymentMethod is attached to a Customer
├─ Can happen via: Checkout Session, SetupIntent, Stripe Dashboard
├─ We sync it to our PaymentMethod table
└─ If first card → set as default

DETACHED:
├─ Fires when a PaymentMethod is removed from a Customer
├─ Can happen via: our API (detach), Stripe Dashboard
├─ We delete from our PaymentMethod table
└─ Idempotent: deleteMany with condition (safe if already gone)
```

---

## 20. Handler: customer.updated / customer.deleted

```typescript
// src/webhooks/handlers/customer-event.handler.ts

import { Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class CustomerEventHandler {
  private readonly logger = new Logger(CustomerEventHandler.name);

  constructor(private readonly prisma: PrismaService) {}

  async handleUpdated(event: Stripe.Event): Promise<void> {
    const customer = event.data.object as Stripe.Customer;
    this.logger.log(`Customer updated: ${customer.id}`);

    // We primarily track stripeCustomerId on Organization.
    // If Stripe customer data changes (address, email), we don't mirror it —
    // our Organization model is the source of truth for org data.
    // The customer.updated event is logged for audit only.
  }

  async handleDeleted(event: Stripe.Event): Promise<void> {
    const customer = event.data.object as Stripe.DeletedCustomer;

    this.logger.log(`Customer deleted: ${customer.id}`);

    // Clear stripeCustomerId on the Organization
    // This is a safety measure — customers should not be deleted in Stripe
    // while they have active subscriptions. But if it happens:
    await this.prisma.db.organization.updateMany({
      where: { stripeCustomerId: customer.id },
      data: { stripeCustomerId: null },
    });

    // Next time ensureCustomer() is called, it will create a new one.
  }
}
```

---

## 21. Internal Event Bus — NestJS EventEmitter

### Internal Events (Not Stripe Webhooks)

```
THE TWO EVENT SYSTEMS:

1. STRIPE WEBHOOKS (external → our system):
   ├─ Source: Stripe
   ├─ Transport: HTTP POST to /webhooks/stripe
   ├─ Processing: This module (Module 4)
   └─ Events: checkout.session.completed, invoice.paid, etc.

2. INTERNAL EVENTS (our system → our system):
   ├─ Source: Our services (Modules 1-4, MT Modules)
   ├─ Transport: @nestjs/event-emitter (in-process)
   ├─ Processing: Listeners registered across the application
   └─ Events: org.plan_changed, subscription.created, checkout.completed, etc.

INTERNAL EVENTS EMITTED BY WEBHOOK HANDLERS:

webhook.processed          → Metrics counter + duration histogram
webhook.dead_letter        → Alert channel (PagerDuty/Slack)
subscription.created       → Audit log, analytics
subscription.upgraded      → Audit log, usage tracking
subscription.downgrade_scheduled → Audit log
subscription.canceled      → Audit log, churn tracking
checkout.completed         → Analytics, conversion tracking
org.plan_changed           → Feature flag/quota cache invalidation
                              (already handled by SubscriptionSyncService,
                               emitted for additional listeners)

THESE ARE FIRE-AND-FORGET:
├─ EventEmitter2 is synchronous within the process
├─ Listener errors do NOT affect the webhook handler
├─ Listeners are for side effects: logging, metrics, emails
├─ Business logic stays in the services, not in event listeners
└─ If a listener fails, the webhook handler still succeeds
```

### Audit Listener

```typescript
// src/webhooks/listeners/webhook-audit.listener.ts

import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Counter, Histogram } from 'prom-client';

@Injectable()
export class WebhookAuditListener {
  private readonly processedCounter = new Counter({
    name: 'stripe_webhook_processed_total',
    help: 'Total Stripe webhooks processed',
    labelNames: ['type', 'status'],
  });

  private readonly durationHistogram = new Histogram({
    name: 'stripe_webhook_processing_duration_seconds',
    help: 'Stripe webhook processing duration',
    labelNames: ['type'],
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 10],
  });

  @OnEvent('webhook.processed')
  handleProcessed(data: { type: string; duration: number; eventId: string }) {
    this.processedCounter.inc({ type: data.type, status: 'success' });
    this.durationHistogram.observe({ type: data.type }, data.duration);
  }

  @OnEvent('webhook.dead_letter')
  handleDeadLetter(data: { eventId: string; type: string; retryCount: number }) {
    this.processedCounter.inc({ type: data.type, status: 'dead' });
    // TODO: Send alert to PagerDuty/Slack
  }
}
```

---

## 22. Dead Letter Queue — Failed Event Recovery

### DLQ Architecture

```
WHAT IS THE DLQ:

StripeEvent records with status = DEAD.

These are events that:
├─ Were received and verified (signature OK)
├─ Failed processing (handler threw an error)
├─ Were retried 5 times (exponential backoff: 10s, 30s, 90s, 270s, 810s)
├─ STILL failed after all retries
└─ Are now waiting for human intervention

WHY EVENTS FAIL:
├─ Database temporarily down
├─ Stripe API temporarily unavailable (when handler calls Stripe)
├─ Bug in handler code (most common — needs code fix + replay)
├─ Data integrity issue (e.g., org was deleted, subscription doesn't exist)
├─ Race condition (two events for same resource processed simultaneously)
└─ Timeout (handler took too long)

DLQ RECOVERY OPTIONS:

1. PLATFORM ADMIN API (manual):
   GET  /platform/webhooks/dead-letters       → list failed events
   POST /platform/webhooks/dead-letters/:id/retry  → retry a single event
   POST /platform/webhooks/dead-letters/retry-all  → retry all DLQ events

2. AUTOMATED RECOVERY (cron):
   ├─ Daily at 05:00 UTC: scan DLQ for events that might succeed now
   ├─ If the original failure was "connection refused" or "timeout":
   │  → auto-retry (infrastructure was down, may be up now)
   ├─ If the original failure was a code error (TypeError, etc.):
   │  → leave in DLQ (code fix needed first)
   └─ This recovers from transient infrastructure failures automatically

3. EVENT REPLAY (bulk):
   POST /platform/webhooks/replay { fromDate, toDate, eventType }
   ├─ Re-process all events matching the criteria
   ├─ Used after deploying a bug fix
   └─ Handlers are idempotent, so replay is safe
```

### Platform Admin Endpoints

```typescript
// src/webhooks/controllers/webhook-admin.controller.ts

@Controller('platform/webhooks')
@UseGuards(PlatformAdminGuard)
export class WebhookAdminController {
  constructor(private readonly webhookService: StripeWebhookService) {}

  @Get('events')
  async listEvents(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('orgId') orgId?: string,
    @Query('limit') limit?: number,
    @Query('offset') offset?: number,
  ) {
    return this.webhookService.listEvents({ status, type, orgId, limit, offset });
  }

  @Get('dead-letters')
  async listDeadLetters(
    @Query('limit') limit?: number,
    @Query('offset') offset?: number,
  ) {
    return this.webhookService.listEvents({ status: 'DEAD', limit, offset });
  }

  @Post('dead-letters/:id/retry')
  async retryDeadLetter(@Param('id', ParseUUIDPipe) id: string) {
    return this.webhookService.retryEvent(id);
  }

  @Post('dead-letters/retry-all')
  async retryAllDeadLetters() {
    return this.webhookService.retryAllDeadLetters();
  }

  @Post('replay')
  async replayEvents(@Body() dto: ReplayEventsDto) {
    return this.webhookService.replayEvents(dto);
  }

  @Get('stats')
  async getStats() {
    return this.webhookService.getEventStats();
  }
}
```

---

## 23. Retry Strategy

### Retry Configuration

```
RETRY STRATEGY:

LEVEL 1: STRIPE'S OWN RETRIES
├─ If we return non-2xx → Stripe retries up to 16 times over 72 hours
├─ We ALWAYS return 200 (even on error) to prevent Stripe retries
├─ Reason: Stripe's retry timing is not in our control
└─ We handle our own retries for better control

LEVEL 2: OUR BullMQ RETRY QUEUE
├─ Queue: webhook-retry
├─ Max retries: 5
├─ Backoff: exponential, base 10s, multiplier 3x
│  ├─ Retry 1: after 10 seconds
│  ├─ Retry 2: after 30 seconds
│  ├─ Retry 3: after 90 seconds (1.5 min)
│  ├─ Retry 4: after 270 seconds (4.5 min)
│  └─ Retry 5: after 810 seconds (13.5 min)
├─ Total retry window: ~20 minutes
├─ After 5 retries: event moves to DLQ (status: DEAD)
└─ Each retry re-processes the full event payload

LEVEL 3: DLQ MANUAL/AUTO RECOVERY
├─ Human reviews dead letters via platform admin API
├─ After code fix: replay events from DLQ
├─ Transient infrastructure failures: auto-retry next day
└─ Permanent failures: investigate and resolve manually
```

```typescript
// src/webhooks/jobs/webhook-retry.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { StripeWebhookService } from '../services/stripe-webhook.service';

@Processor('webhook-retry')
export class WebhookRetryProcessor extends WorkerHost {
  constructor(private readonly webhookService: StripeWebhookService) {
    super();
  }

  async process(job: Job<{ stripeEventId: string; payload: any }>): Promise<void> {
    const { payload } = job.data;
    await this.webhookService.processEvent(payload);
  }
}
```

---

## 24. Event Replay — Re-Processing Past Events

### Replay Service

```typescript
// Replay logic in StripeWebhookService

async replayEvents(dto: ReplayEventsDto): Promise<{ replayed: number; errors: number }> {
  const events = await this.prisma.db.stripeEvent.findMany({
    where: {
      type: dto.eventType || undefined,
      createdAt: {
        gte: dto.fromDate,
        lte: dto.toDate,
      },
      status: dto.status || undefined,
    },
    orderBy: { createdAt: 'asc' },
    take: dto.limit || 100,
  });

  let replayed = 0;
  let errors = 0;

  for (const event of events) {
    try {
      // Reset deduplication (allow reprocessing)
      await this.redis.del(`stripe:event:${event.stripeEventId}`);

      // Reset status to RECEIVED
      await this.prisma.db.stripeEvent.update({
        where: { id: event.id },
        data: { status: 'RECEIVED', retryCount: 0, error: null },
      });

      // Re-process
      await this.processEvent(event.payload as unknown as Stripe.Event);
      replayed++;
    } catch (err) {
      errors++;
    }
  }

  return { replayed, errors };
}

async retryEvent(eventId: string): Promise<void> {
  const event = await this.prisma.db.stripeEvent.findUnique({
    where: { id: eventId },
  });
  if (!event) throw new NotFoundException('Event not found.');

  // Reset dedup
  await this.redis.del(`stripe:event:${event.stripeEventId}`);
  await this.prisma.db.stripeEvent.update({
    where: { id: eventId },
    data: { status: 'RECEIVED', retryCount: 0, error: null },
  });

  await this.processEvent(event.payload as unknown as Stripe.Event);
}

async retryAllDeadLetters(): Promise<{ retried: number }> {
  const deadEvents = await this.prisma.db.stripeEvent.findMany({
    where: { status: 'DEAD' },
    orderBy: { createdAt: 'asc' },
  });

  let retried = 0;
  for (const event of deadEvents) {
    await this.redis.del(`stripe:event:${event.stripeEventId}`);
    await this.prisma.db.stripeEvent.update({
      where: { id: event.id },
      data: { status: 'RECEIVED', retryCount: 0, error: null },
    });
    await this.enqueueRetry(event.payload as unknown as Stripe.Event);
    retried++;
  }

  return { retried };
}
```

---

## 25. NestJS Module Architecture

### Module Structure

```
src/webhooks/
├── webhooks.module.ts                    # NEW MODULE
├── controllers/
│   ├── stripe-webhook.controller.ts      # POST /webhooks/stripe
│   └── webhook-admin.controller.ts       # Platform admin API
├── services/
│   └── stripe-webhook.service.ts         # Verify, dedup, route, retry
├── handlers/
│   ├── checkout-event.handler.ts         # checkout.session.* events
│   ├── subscription-event.handler.ts     # customer.subscription.* events
│   ├── invoice-event.handler.ts          # invoice.* events
│   ├── payment-method-event.handler.ts   # payment_method.*, setup_intent.* events
│   └── customer-event.handler.ts         # customer.* events
├── jobs/
│   └── webhook-retry.processor.ts        # BullMQ retry worker
├── listeners/
│   └── webhook-audit.listener.ts         # Metrics + alerting
└── dto/
    └── replay-events.dto.ts              # Replay API input
```

### Module Registration

```typescript
// src/webhooks/webhooks.module.ts

import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { EventEmitterModule } from '@nestjs/event-emitter';

// Controllers
import { StripeWebhookController } from './controllers/stripe-webhook.controller';
import { WebhookAdminController } from './controllers/webhook-admin.controller';

// Services
import { StripeWebhookService } from './services/stripe-webhook.service';

// Handlers
import { CheckoutEventHandler } from './handlers/checkout-event.handler';
import { SubscriptionEventHandler } from './handlers/subscription-event.handler';
import { InvoiceEventHandler } from './handlers/invoice-event.handler';
import { PaymentMethodEventHandler } from './handlers/payment-method-event.handler';
import { CustomerEventHandler } from './handlers/customer-event.handler';

// Jobs
import { WebhookRetryProcessor } from './jobs/webhook-retry.processor';

// Listeners
import { WebhookAuditListener } from './listeners/webhook-audit.listener';

// External modules
import { BillingModule } from '../billing/billing.module';
import { TenantModule } from '../tenant/tenant.module';
import { DatabaseModule } from '../database/database.module';
import { RedisModule } from '../redis/redis.module';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [
    BullModule.registerQueue({ name: 'webhook-retry' }),
    EventEmitterModule.forRoot(),
    BillingModule,
    TenantModule,
    DatabaseModule,
    RedisModule,
    EmailModule,
  ],
  controllers: [StripeWebhookController, WebhookAdminController],
  providers: [
    StripeWebhookService,
    CheckoutEventHandler,
    SubscriptionEventHandler,
    InvoiceEventHandler,
    PaymentMethodEventHandler,
    CustomerEventHandler,
    WebhookRetryProcessor,
    WebhookAuditListener,
    {
      provide: 'STRIPE_CLIENT',
      useFactory: () =>
        new (require('stripe').default)(process.env.STRIPE_SECRET_KEY, {
          apiVersion: '2025-04-30.basil',
          typescript: true,
          maxNetworkRetries: 3,
        }),
    },
  ],
  exports: [StripeWebhookService],
})
export class WebhooksModule {}
```

### App Module Integration

```typescript
// src/app.module.ts — add WebhooksModule

@Module({
  imports: [
    // ... existing modules ...
    BillingModule,
    WebhooksModule, // NEW — must come after BillingModule
  ],
})
export class AppModule {}
```

---

## 26. Testing Strategy

### Test Categories

```
UNIT TESTS (~30 tests):
├─ StripeWebhookService:
│  ├─ verifyAndParse: valid signature → returns event
│  ├─ verifyAndParse: invalid signature → throws
│  ├─ verifyAndParse: expired timestamp → throws
│  ├─ isDuplicate: first call → false (SETNX OK)
│  ├─ isDuplicate: second call → true (SETNX null)
│  ├─ logEvent: creates StripeEvent record
│  ├─ routeEvent: routes all 14 event types correctly
│  ├─ routeEvent: unhandled type → SKIPPED
│  ├─ processEvent: success → status PROCESSED
│  ├─ processEvent: failure → enqueue retry
│  ├─ enqueueRetry: adds to BullMQ with backoff
│  ├─ enqueueRetry: max retries → status DEAD
│  └─ extractOrgId: extracts from metadata at various depths
├─ CheckoutEventHandler:
│  ├─ handleCompleted (subscription mode): syncs subscription
│  ├─ handleCompleted (setup mode): syncs payment method
│  ├─ handleCompleted (upgrade): cancels old subscription
│  └─ handleExpired: marks session EXPIRED
├─ SubscriptionEventHandler:
│  ├─ handleCreated: syncs sub, sends welcome email
│  ├─ handleUpdated: syncs sub, detects status transitions
│  ├─ handleUpdated (trialing→active): sends trial-converted email
│  ├─ handleUpdated (active→past_due): no email (invoice handler does it)
│  ├─ handleDeleted: syncs sub, sends cancellation email
│  └─ handleTrialWillEnd: sends email (two variants based on card)
├─ InvoiceEventHandler:
│  ├─ handleFinalized: syncs invoice
│  ├─ handlePaid: syncs invoice, sends receipt
│  └─ handlePaymentFailed: syncs invoice, sends failure email (two variants)
├─ PaymentMethodEventHandler:
│  ├─ handleSetupSucceeded: syncs PM, sets default if first
│  ├─ handleAttached: syncs PM by customer ID
│  └─ handleDetached: deletes local PM

INTEGRATION TESTS (~12 tests):
├─ Full webhook flow: HTTP POST → verify → dedup → process → DB updated
├─ Signature verification: valid vs invalid vs expired
├─ Deduplication: same event ID → processed once
├─ Checkout completed → subscription created in DB + org plan updated
├─ Invoice paid → invoice record created + email sent
├─ Payment failed → invoice updated + failure email sent
├─ Subscription deleted → org plan → FREE + caches cleared
├─ Trial will end → email sent with correct variant
├─ DLQ: handler fails 5 times → event status DEAD
├─ Retry from DLQ: retryEvent → event reprocessed
├─ Replay: replayEvents → matching events reprocessed
├─ Event ordering: rapid successive events processed correctly

E2E TESTS (with Stripe CLI — ~6 tests):
├─ stripe trigger checkout.session.completed → sub created in our DB
├─ stripe trigger invoice.payment_failed → payment failure email sent
├─ stripe trigger customer.subscription.updated → plan synced
├─ stripe trigger payment_method.attached → PM created locally
├─ stripe trigger customer.subscription.trial_will_end → email sent
├─ Full lifecycle: checkout → paid → updated → canceled → free

STRIPE CLI FOR LOCAL TESTING:
  # Install
  brew install stripe/stripe-cli/stripe

  # Login
  stripe login

  # Forward webhooks to local server
  stripe listen --forward-to localhost:3000/webhooks/stripe

  # Trigger specific events
  stripe trigger checkout.session.completed
  stripe trigger invoice.payment_failed
  stripe trigger customer.subscription.updated --override subscription:status=past_due
```

---

## 27. Security Considerations

```
SECURITY CHECKLIST:

□ Webhook endpoint is UNAUTHENTICATED (Stripe cannot send a JWT)
  → Signature verification is the ONLY auth mechanism
□ Stripe webhook secret stored in STRIPE_WEBHOOK_SECRET env var
□ Secret NEVER logged, NEVER in version control
□ Different secrets for test mode vs live mode
□ Raw body preserved for signature verification (not re-serialized JSON)
□ Return 200 even on processing errors (prevents Stripe retries that
  could amplify a failing handler)
□ Event payload treated as UNTRUSTED data until signature verified
□ Webhook endpoint does NOT appear in OpenAPI/Swagger docs
□ Rate limiting on webhook endpoint: 1000 req/min (Stripe bursts)
□ IP filtering: Stripe's webhook IPs (optional, not required)
  → Stripe publishes IP ranges, but signature is sufficient
□ No sensitive data in StripeEvent.payload logging (card numbers
  are already redacted by Stripe — but verify in integration tests)
□ Platform admin API for DLQ/replay requires PlatformAdminGuard
□ Replay function resets deduplication key (prevents stale Redis entry
  from blocking legitimate reprocessing)
□ Event handlers are IDEMPOTENT (upsert, not create)
□ No direct database mutations from webhook payload values —
  always look up our records first, then update
□ Webhook endpoint excluded from CORS (Stripe doesn't send Origin)
□ Webhook endpoint excluded from CSRF protection
□ Maximum payload size: 64 KB (Stripe events are typically 1-3 KB)
```

### Stripe Webhook Endpoint Configuration

```
STRIPE DASHBOARD SETUP:

1. Go to: Developers → Webhooks → Add endpoint
2. Endpoint URL: https://api.ourapp.com/webhooks/stripe
3. API version: 2025-04-30.basil (match our SDK version!)
4. Events to subscribe:
   ├─ checkout.session.completed
   ├─ checkout.session.expired
   ├─ customer.subscription.created
   ├─ customer.subscription.updated
   ├─ customer.subscription.deleted
   ├─ customer.subscription.trial_will_end
   ├─ invoice.finalized
   ├─ invoice.paid
   ├─ invoice.payment_failed
   ├─ payment_method.attached
   ├─ payment_method.detached
   ├─ setup_intent.succeeded
   ├─ customer.updated
   └─ customer.deleted
5. Copy the webhook signing secret → STRIPE_WEBHOOK_SECRET env var

FOR LOCAL DEVELOPMENT:
├─ Use Stripe CLI: stripe listen --forward-to localhost:3000/webhooks/stripe
├─ The CLI provides a temporary webhook secret (whsec_...)
├─ Use this temporary secret in your .env for development
└─ The CLI proxies Stripe events to your local server
```

---

## 28. Observability & Metrics

```
COUNTERS:
├─ stripe_webhook_received_total{type}                — events received
├─ stripe_webhook_processed_total{type, status}       — events by outcome
│  status: success | failed | dead | skipped
├─ stripe_webhook_duplicate_total{type}               — deduplicated events
├─ stripe_webhook_retry_total{type, attempt}          — retries enqueued
├─ stripe_webhook_dead_letter_total{type}             — events sent to DLQ
├─ stripe_webhook_signature_failed_total              — signature verification failures
├─ stripe_webhook_email_sent_total{template}          — emails triggered by webhooks

GAUGES:
├─ stripe_webhook_dlq_size                            — current DLQ depth
├─ stripe_webhook_retry_queue_size                    — current retry queue depth
├─ stripe_webhook_pending_total                       — RECEIVED but not PROCESSED

HISTOGRAMS:
├─ stripe_webhook_processing_duration_seconds{type}   — per-event processing time
├─ stripe_webhook_receive_to_process_seconds{type}    — end-to-end latency
│  (Stripe created_at → our processedAt)

ALERTS:
├─ DLQ depth > 10: WARN → Slack channel
├─ DLQ depth > 50: CRITICAL → PagerDuty
├─ Processing time p99 > 5s: WARN
├─ Signature failures > 5/hour: CRITICAL (possible attack)
├─ No events received in 1 hour: WARN (Stripe may be down, or
│  webhook endpoint misconfigured)
└─ Event type received but no handler: INFO (new Stripe event we
   should consider handling)

DASHBOARD (Grafana):
├─ Panel 1: Webhook volume by type (time series)
├─ Panel 2: Processing success rate (percentage gauge)
├─ Panel 3: Processing latency p50/p95/p99 (histogram)
├─ Panel 4: DLQ depth over time (time series)
├─ Panel 5: Retry queue depth (time series)
├─ Panel 6: Events by outcome (pie chart: success/failed/dead/skipped)
├─ Panel 7: Recent failures (table: type, error, timestamp)
└─ Panel 8: Email delivery triggered (time series by template)
```

---

## 29. Execution Order

### Phase P1 — Infrastructure (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma migration: StripeEvent model + enums | 1h | — |
| P1.2 | Enable rawBody in NestJS (main.ts) | 0.5h | — |
| P1.3 | StripeWebhookService: verifyAndParse | 1h | P1.2 |
| P1.4 | StripeWebhookService: isDuplicate (Redis SETNX) | 1h | — |
| P1.5 | StripeWebhookService: logEvent (DB insert) | 0.5h | P1.1 |
| P1.6 | StripeWebhookController: POST /webhooks/stripe | 1.5h | P1.3-P1.5 |
| P1.7 | Event router: routeEvent switch statement | 1h | P1.6 |
| P1.8 | Unit tests: verification, dedup, logging, routing | 2.5h | P1.3-P1.7 |

### Phase P2 — Core Handlers (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | CheckoutEventHandler (completed + expired) | 2h | P1.7, Module 3 |
| P2.2 | SubscriptionEventHandler (created, updated, deleted) | 3h | P1.7, Module 2 |
| P2.3 | SubscriptionEventHandler: handleTrialWillEnd | 1h | P2.2 |
| P2.4 | SubscriptionEventHandler: status transition detection | 1.5h | P2.2 |
| P2.5 | InvoiceEventHandler (finalized, paid, payment_failed) | 2h | P1.7, Module 2 |
| P2.6 | PaymentMethodEventHandler (attached, detached, setup) | 1.5h | P1.7, Module 2 |
| P2.7 | CustomerEventHandler (updated, deleted) | 0.5h | P1.7 |
| P2.8 | Unit tests: all handlers | 3h | P2.1-P2.7 |

### Phase P3 — Retry & DLQ (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | BullMQ retry queue + exponential backoff | 1.5h | P1.7 |
| P3.2 | WebhookRetryProcessor (BullMQ worker) | 1h | P3.1 |
| P3.3 | DLQ: max retries → status DEAD transition | 0.5h | P3.1 |
| P3.4 | DLQ auto-recovery cron (daily) | 1h | P3.3 |
| P3.5 | Event replay service (replayEvents, retryEvent) | 2h | P1.5 |
| P3.6 | Integration tests: retry, DLQ, replay | 2h | P3.1-P3.5 |

### Phase P4 — Admin & Observability (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | WebhookAdminController (list, DLQ, retry, replay, stats) | 2h | P3.5 |
| P4.2 | ReplayEventsDto (validation) | 0.5h | — |
| P4.3 | WebhookAuditListener (Prometheus metrics) | 1.5h | P1.7 |
| P4.4 | Email templates: trial-ending (2 variants), payment-failed (2), receipt, cancellation, trial-converted, payment-recovered, subscription-unpaid | 3h | — |
| P4.5 | Stripe Dashboard: webhook endpoint configuration | 0.5h | — |

### Phase P5 — Integration & E2E (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | WebhooksModule registration + AppModule import | 0.5h | All |
| P5.2 | Integration tests: full webhook → service → DB flow | 3h | All |
| P5.3 | E2E tests with Stripe CLI (6 scenarios) | 2.5h | All |
| P5.4 | Stripe CLI dev setup documentation | 0.5h | — |
| P5.5 | Environment variable validation (STRIPE_WEBHOOK_SECRET) | 0.5h | — |

### Total Estimated Effort: ~48 hours (~6 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `stripe` | `^17.x` | Stripe SDK (webhook verification, API calls in handlers) | ✅ (Module 1) |
| `@nestjs/bullmq` | `^10.x` | Retry queue for failed webhooks | ✅ |
| `bullmq` | `^5.x` | BullMQ engine | ✅ |
| `@nestjs/event-emitter` | `^2.x` | Internal event bus (audit, metrics) | ✅ |
| `@nestjs/schedule` | `^4.x` | DLQ auto-recovery cron | ✅ |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ |
| `ioredis` | `^5.x` | Redis (deduplication, retry queue backend) | ✅ |

New npm dependencies: **0** (all already installed from prior modules).

---

## Environment Variables

```bash
# NEW for Module 4:
STRIPE_WEBHOOK_SECRET=whsec_...     # Stripe webhook signing secret
                                     # Get from: Stripe Dashboard → Developers → Webhooks
                                     # Different for test mode vs live mode

# For local development with Stripe CLI:
# Run: stripe listen --forward-to localhost:3000/webhooks/stripe
# The CLI prints a temporary whsec_... — use that in your .env
```

---

## Email Templates Summary

| Template | Trigger Event | Recipient | Content |
|----------|--------------|-----------|---------|
| `trial-started` | subscription.created (trialing) | OWNER | Welcome to your trial |
| `subscription-activated` | subscription.created (active) | OWNER | Subscription confirmed |
| `trial-ending-no-card` | trial_will_end (no PM) | OWNER | Add card to keep features |
| `trial-ending-has-card` | trial_will_end (has PM) | OWNER | Trial converts in X days |
| `trial-converted` | subscription.updated (trialing→active) | OWNER | Trial converted to paid |
| `payment-receipt` | invoice.paid | OWNER | Invoice paid + PDF link |
| `payment-failed` | invoice.payment_failed (1st) | OWNER | Update your payment method |
| `payment-failed-retry` | invoice.payment_failed (2nd+) | OWNER | Payment still failing |
| `payment-recovered` | subscription.updated (past_due→active) | OWNER | Payment recovered |
| `subscription-unpaid` | subscription.updated (→unpaid) | OWNER | All retries failed |
| `subscription-canceled` | subscription.deleted | OWNER | Subscription ended |

---

> **This module completes the Billing & Subscription system.** With Modules 1–4, the full billing lifecycle is operational: products and prices (Module 1) → subscription management (Module 2) → payment collection (Module 3) → async event processing (Module 4). The system can now charge customers, handle payment failures, manage trials, and keep our database in sync with Stripe — all driven by webhooks processed through this module.

## Backend execution update — 2026-10-31

**Implementation status: In progress (B50.4).** Added a dedicated 1 MB raw-body parser for the Stripe endpoint, signed timestamp/HMAC-SHA256 verification with constant-time comparison and a five-minute replay window, unique durable event receipts, transactional outbox enqueue, worker-based retries and dead-letter status propagation. Implemented subscription, checkout, invoice, payment-method and customer event handlers; unknown signed events are retained and acknowledged without granting entitlements. Stripe credentials are required only when `BILLING_ENABLED=true`, which also requires jobs/Redis. `prisma validate`, Prisma Client generation and typecheck pass. Live endpoint/signature proof, replay/admin APIs, external reconciliation, metrics, retention policy and provider delivery evidence remain open. Frontend excluded.
