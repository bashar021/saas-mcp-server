# Webhook Delivery System (Outbound) — Delivering Events to Customer Endpoints

## Execution amendment — 2026-10-26

- **Plan ID / stage:** OUTHOOK / G; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** JOBS, TENANT, RBAC, AUDIT, QUOTA. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own subscriptions, signatures, endpoint delivery attempts and replay.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Consume JOBS event envelope/outbox; reuse destination security on every attempt with no redirect. Isolate tenant credentials and encrypt signing secrets.
- **Acceptance gate:** DNS changes, duplicate jobs, timeouts, endpoint deletion, rotation and replay retain tenant scope and do not leak secrets.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Outbound webhook delivery — letting tenants register HTTP endpoints and receive real-time event notifications when things happen in their organization (tool executed, subscription changed, member added, etc.). Covers endpoint registration, event type subscription, HMAC-SHA256 signing, reliable delivery with exponential backoff retry, delivery logs, manual retry/replay, webhook testing, signing secret rotation, and the frontend UI to manage it all.  
> **NOT to be confused with**: Billing Module 4 (Webhook & Event Processing Engine) which handles INBOUND webhooks FROM Stripe TO our server. This module is the opposite direction: FROM our server TO customer endpoints.  
> **Depends on**: JOBS, TENANT, RBAC, AUDIT, QUOTA; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · BullMQ · Redis · @nestjs/event-emitter · @nestjs/axios · crypto (HMAC-SHA256) · prom-client · React 19 · Ant Design 5

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Outbound Delivery Pipeline](#2-architecture-overview--the-outbound-delivery-pipeline)
3. [Design Decisions — Delivery Guarantees, Signing, Retry](#3-design-decisions--delivery-guarantees-signing-retry)
4. [Prisma Schema — WebhookEndpoint](#4-prisma-schema--webhookendpoint)
5. [Prisma Schema — WebhookDelivery](#5-prisma-schema--webhookdelivery)
6. [Prisma Schema — WebhookEvent Catalog](#6-prisma-schema--webhookevent-catalog)
7. [Event Type Catalog — What Customers Can Subscribe To](#7-event-type-catalog--what-customers-can-subscribe-to)
8. [Webhook Payload Format — The Event Envelope](#8-webhook-payload-format--the-event-envelope)
9. [HMAC-SHA256 Signing — How Customers Verify Authenticity](#9-hmac-sha256-signing--how-customers-verify-authenticity)
10. [WebhookEndpointService — Endpoint Registration & Management](#10-webhookendpointservice--endpoint-registration--management)
11. [WebhookDispatchService — Event Routing & Fan-Out](#11-webhookdispatchservice--event-routing--fan-out)
12. [WebhookDeliveryService — HTTP Delivery & Retry](#12-webhookdeliveryservice--http-delivery--retry)
13. [BullMQ Queue Architecture — Reliable Delivery](#13-bullmq-queue-architecture--reliable-delivery)
14. [Retry Strategy — Exponential Backoff with Jitter](#14-retry-strategy--exponential-backoff-with-jitter)
15. [Endpoint Disabling — Auto-Disable on Persistent Failure](#15-endpoint-disabling--auto-disable-on-persistent-failure)
16. [Signing Secret Rotation](#16-signing-secret-rotation)
17. [Webhook Testing — Send Test Event](#17-webhook-testing--send-test-event)
18. [Event Replay — Redeliver Past Events](#18-event-replay--redeliver-past-events)
19. [Controller & DTO Layer — Webhook Management API](#19-controller--dto-layer--webhook-management-api)
20. [Controller & DTO Layer — Delivery Logs API](#20-controller--dto-layer--delivery-logs-api)
21. [Frontend — Webhook Settings Page](#21-frontend--webhook-settings-page)
22. [Frontend — Delivery Log Viewer](#22-frontend--delivery-log-viewer)
23. [Platform Admin — Webhook Overview](#23-platform-admin--webhook-overview)
24. [How This Module Connects to All Others](#24-how-this-module-connects-to-all-others)
25. [NestJS Module Architecture](#25-nestjs-module-architecture)
26. [Testing Strategy](#26-testing-strategy)
27. [Security Considerations](#27-security-considerations)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW:
├─ ~45 domain events are emitted via EventEmitter2 across 10+ modules
├─ These events drive INTERNAL logic: audit logs, notifications, billing sync
├─ But customers have NO way to know when something happens in their org
│
│  WHAT CUSTOMERS NEED:
│  ├─ "Tell me when a tool is executed in my org" → build dashboards
│  ├─ "Tell me when a subscription changes" → update their billing system
│  ├─ "Tell me when a member is added" → sync with their user directory
│  ├─ "Tell me when an API key is revoked" → rotate credentials downstream
│  └─ "Tell me when a payment fails" → trigger their own alerting
│
│  WITHOUT THIS MODULE:
│  ├─ Customers must POLL our API to detect changes
│  │  ├─ Wasteful: 99% of poll requests return "nothing changed"
│  │  ├─ Slow: polling every 60s means up to 60s delay
│  │  ├─ Expensive: per-tenant rate limits burn on polling
│  │  └─ Unreliable: missed poll = missed event
│  ├─ No integration story: customers can't build automation on our platform
│  ├─ No M2M story: API key users have no event notification mechanism
│  └─ Every serious SaaS platform provides outbound webhooks
│     ├─ Stripe: webhooks are their PRIMARY integration mechanism
│     ├─ GitHub: webhooks for repos, orgs, apps
│     ├─ Slack: event subscriptions for workspace events
│     └─ Twilio: status callbacks for message/call events

THIS MODULE PROVIDES:
├─ Endpoint registration: customer provides a URL + selects event types
├─ Signing secrets: HMAC-SHA256 for customers to verify authenticity
├─ Reliable delivery: BullMQ queue → HTTP POST → exponential backoff retry
├─ Delivery logs: full history of every delivery attempt (status, timing, response)
├─ Manual retry: redeliver failed events from the UI
├─ Event replay: replay a time range of events (disaster recovery)
├─ Test events: send a test payload to verify endpoint before going live
├─ Auto-disable: endpoints that fail persistently are auto-disabled (with notification)
├─ Secret rotation: roll signing secret without downtime (dual-secret window)
├─ Quota enforcement: per-plan delivery limits (STARTER 500/hr, PRO 5K/hr, ENTERPRISE 50K/hr)
└─ The full Stripe-quality webhook experience for our customers
```

---

## 2. Architecture Overview — The Outbound Delivery Pipeline

```
┌──────────────────────────────────────────────────────────────────────┐
│  OUTBOUND WEBHOOK DELIVERY PIPELINE                                 │
│                                                                      │
│  Domain Event (any module)                                          │
│  ├─ org.created, tool.executed, subscription.upgraded, etc.        │
│  ├─ Emitted via: this.eventEmitter.emit('org.created', payload)    │
│  └─ ~45 event types across 10 categories                           │
│     │                                                                │
│     ▼                                                                │
│  WebhookDispatchService (event listener)                            │
│  ├─ @OnEvent('**') — listens to ALL events (wildcard)              │
│  ├─ Filters: is this event type in our outbound catalog?           │
│  ├─ Finds: which endpoints subscribe to this event type?           │
│  ├─ Checks: is org's webhook feature enabled? quota not exceeded?  │
│  └─ For each matching endpoint: enqueue a delivery job             │
│     │                                                                │
│     ▼                                                                │
│  BullMQ Queue: 'webhook-delivery'                                   │
│  ├─ Job data: { endpointId, eventType, payload, attemptNumber }    │
│  ├─ Priority: based on plan tier (ENTERPRISE first)                │
│  ├─ Concurrency: 20 workers (parallel HTTP deliveries)             │
│  └─ Deduplication: eventId + endpointId (no double-delivery)       │
│     │                                                                │
│     ▼                                                                │
│  WebhookDeliveryProcessor (BullMQ worker)                           │
│  ├─ 1. Build payload envelope (id, type, timestamp, data)          │
│  ├─ 2. JSON.stringify(payload)                                     │
│  ├─ 3. Sign: HMAC-SHA256(payload, signingSecret)                   │
│  ├─ 4. HTTP POST to endpoint URL                                   │
│  │     Headers:                                                     │
│  │     ├─ Content-Type: application/json                            │
│  │     ├─ X-Webhook-Id: evt_a1b2c3d4                              │
│  │     ├─ X-Webhook-Timestamp: 1729771200                         │
│  │     ├─ X-Webhook-Signature: sha256=abc123...                    │
│  │     └─ User-Agent: MCP-Server/1.0.0                             │
│  ├─ 5. Record delivery attempt (status, response code, duration)    │
│  └─ 6. If failed → schedule retry with backoff                     │
│     │                                                                │
│     ▼                                                                │
│  Customer's Server                                                   │
│  ├─ Receives HTTP POST                                              │
│  ├─ Verifies signature: HMAC-SHA256(body, their_secret)            │
│  ├─ Processes the event                                             │
│  └─ Returns 2xx within 30 seconds                                  │
│                                                                      │
│  RETRY ON FAILURE:                                                   │
│  ├─ Attempt 1: immediate                                           │
│  ├─ Attempt 2: 1 minute                                            │
│  ├─ Attempt 3: 5 minutes                                           │
│  ├─ Attempt 4: 30 minutes                                          │
│  ├─ Attempt 5: 2 hours                                             │
│  ├─ Attempt 6: 8 hours                                             │
│  ├─ Attempt 7: 24 hours                                            │
│  └─ After 7 failures: mark FAILED, increment endpoint failure count│
│                                                                      │
│  AUTO-DISABLE:                                                       │
│  ├─ 50 consecutive delivery failures → disable endpoint             │
│  ├─ Email admin: "Your webhook endpoint has been disabled"          │
│  └─ Admin can re-enable from UI (resets failure counter)            │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Delivery Guarantees, Signing, Retry

### At-Least-Once Delivery

```
DELIVERY GUARANTEE: AT-LEAST-ONCE

WHY NOT EXACTLY-ONCE:
├─ Exactly-once is impossible in distributed systems
├─ Network partition: we send, customer receives, ACK lost → we retry
├─ Customer must handle duplicates (idempotency key: X-Webhook-Id)
└─ Every major webhook provider uses at-least-once (Stripe, GitHub, Twilio)

HOW CUSTOMERS HANDLE DUPLICATES:
├─ Store the X-Webhook-Id (event ID)
├─ Before processing: check if this ID was already processed
├─ If yes → return 200 (acknowledge but don't reprocess)
├─ If no → process and store the ID
├─ TTL: keep processed IDs for 72 hours (matches our retry window)
└─ We document this pattern in our webhook docs
```

### Signing Strategy

```
OPTION A: SHARED SECRET (Stripe model) ← CHOSEN
├─ We generate a signing secret per endpoint: whsec_{base62(32)}
├─ Customer stores it on their server
├─ We sign: HMAC-SHA256(timestamp.payload, secret)
├─ Customer verifies by computing the same HMAC
├─ Pros: simple, no key management, widely understood
├─ Cons: secret must be shared (shown once, like API key)
└─ VERDICT: ✅ Industry standard, Stripe-proven

OPTION B: ASYMMETRIC (RSA/ECDSA)
├─ We sign with private key, customer verifies with our public key
├─ Pros: no shared secret, public key can be distributed
├─ Cons: more complex, key rotation harder, overkill for webhooks
└─ VERDICT: ❌ Over-engineered

OPTION C: JWT-SIGNED PAYLOAD
├─ Wrap payload in a JWT signed by our RS256 key
├─ Customer verifies with our JWKS endpoint
├─ Pros: standard token format, built-in expiry
├─ Cons: payload size increases, parsing overhead, not idiomatic for webhooks
└─ VERDICT: ❌ Not how webhooks work
```

### Queue vs Inline Delivery

```
DECISION: ALWAYS QUEUE — never deliver inline (synchronously)

WHY:
├─ Customer endpoint latency is UNKNOWN (could be 50ms or 29s)
├─ Inline delivery would block the original request
│  (e.g., tool.executed → wait 29s for customer endpoint → user waits 29s)
├─ Queue provides: retry, persistence, concurrency control, observability
├─ BullMQ is already used by 4 other modules (no new infra)
└─ Even "fast" customers can get slow (deploy, DNS, outage)

FLOW:
├─ Domain event → EventEmitter2 → WebhookDispatchService → enqueue job
├─ BullMQ worker → HTTP POST → record result
├─ Total latency: ~100ms event-to-enqueue + queue processing time
├─ Under normal load: events delivered within 1-3 seconds
└─ Under heavy load: queue depth grows, deliveries may take minutes
```

---

## 4. Prisma Schema — WebhookEndpoint

```prisma
// prisma/schema.prisma — Webhook Endpoint Registration

model WebhookEndpoint {
  id                String              @id @default(uuid()) @db.Uuid
  organizationId    String              @map("organization_id") @db.Uuid
  url               String              // https://api.customer.com/webhooks/mcp
  description       String?             // "Production webhook for tool events"
  signingSecret     String              @map("signing_secret") // Hashed: SHA-256 of whsec_...
  signingSecretHint String              @map("signing_secret_hint") // Last 4 chars: "...x9Kz"
  // Rotation: when rotating, new secret goes here; both are valid during rotation window
  previousSecret    String?             @map("previous_secret") // Hashed previous secret
  previousSecretExpiresAt DateTime?     @map("previous_secret_expires_at")
  events            String[]            // ["tool.executed", "subscription.*", "member.added"]
  status            WebhookEndpointStatus @default(ACTIVE)
  failureCount      Int                 @default(0) @map("failure_count") // Consecutive failures
  disabledAt        DateTime?           @map("disabled_at")
  disabledReason    String?             @map("disabled_reason")
  createdBy         String              @map("created_by") @db.Uuid
  createdAt         DateTime            @default(now()) @map("created_at")
  updatedAt         DateTime            @updatedAt @map("updated_at")

  organization Organization     @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  deliveries   WebhookDelivery[]

  @@index([organizationId])
  @@index([status])
  @@map("webhook_endpoints")
}

enum WebhookEndpointStatus {
  ACTIVE     // Receiving events
  DISABLED   // Manually disabled by admin
  AUTO_DISABLED // Disabled due to persistent failure (50 consecutive)
}
```

```
SCHEMA DESIGN DECISIONS:

SIGNING SECRET STORAGE:
├─ Stored as SHA-256 hash (like API keys — never store plaintext)
├─ signingSecretHint: "...x9Kz" (last 4 chars for identification)
├─ Shown ONCE at creation time → "Save this, you won't see it again"
├─ We don't need the plaintext for signing — WAIT, we do.
│
│  CORRECTION: Unlike API keys (where user sends us the key and we hash
│  to compare), HERE we need the plaintext secret to COMPUTE the HMAC
│  signature. So we MUST store it encrypted, not just hashed.
│
│  REVISED:
│  ├─ signingSecret: AES-256-GCM encrypted (key from env: WEBHOOK_ENCRYPTION_KEY)
│  ├─ We decrypt at delivery time to compute HMAC
│  ├─ Compromise of DB doesn't expose secrets (need encryption key)
│  ├─ signingSecretHint: last 4 chars (unencrypted, for display)
│  └─ Previous secret: same encryption (for rotation window)

EVENTS ARRAY:
├─ String[] — list of event types this endpoint subscribes to
├─ Supports wildcards: "tool.*" matches tool.created, tool.executed, etc.
├─ Empty array = subscribe to ALL events (not recommended)
├─ Validated against our event catalog on save
└─ Examples: ["tool.executed", "subscription.*", "member.added"]

FAILURE COUNT:
├─ Incremented on each consecutive delivery failure
├─ Reset to 0 on any successful delivery
├─ At 50 consecutive → auto-disable endpoint
├─ Why 50 (not 5 or 10): give flaky endpoints time to recover
│  With our retry schedule (7 attempts over ~35 hours), 50 consecutive
│  means ~7-8 different events all failed = endpoint is truly dead
└─ Admin notified at: 10, 25, and 50 failures
```

---

## 5. Prisma Schema — WebhookDelivery

```prisma
// prisma/schema.prisma — Delivery Attempt Log

model WebhookDelivery {
  id              String           @id @default(uuid()) @db.Uuid
  endpointId      String           @map("endpoint_id") @db.Uuid
  eventId         String           @map("event_id") // Unique per event: evt_{uuid}
  eventType       String           @map("event_type") // "tool.executed"
  payload         Json             // The full event payload sent
  status          DeliveryStatus   @default(PENDING)
  attemptCount    Int              @default(0) @map("attempt_count")
  lastAttemptAt   DateTime?        @map("last_attempt_at")
  nextRetryAt     DateTime?        @map("next_retry_at")
  completedAt     DateTime?        @map("completed_at")
  createdAt       DateTime         @default(now()) @map("created_at")

  // Latest attempt details (most recent)
  httpStatus      Int?             @map("http_status") // 200, 500, null (timeout/network error)
  responseBody    String?          @map("response_body") // First 1 KB of response (for debugging)
  responseTimeMs  Int?             @map("response_time_ms") // Round-trip time
  errorMessage    String?          @map("error_message") // "ECONNREFUSED", "TIMEOUT", etc.

  endpoint WebhookEndpoint @relation(fields: [endpointId], references: [id], onDelete: Cascade)

  @@unique([endpointId, eventId]) // No duplicate deliveries per endpoint
  @@index([endpointId, createdAt])
  @@index([status])
  @@index([eventType, createdAt])
  @@index([nextRetryAt]) // For retry scheduling
  @@map("webhook_deliveries")
}

enum DeliveryStatus {
  PENDING     // Queued, not yet attempted
  DELIVERING  // In-flight (HTTP request sent, awaiting response)
  DELIVERED   // 2xx received
  RETRYING    // Failed, scheduled for retry
  FAILED      // All retries exhausted
}

// Delivery attempt history (one row per HTTP request)
model WebhookDeliveryAttempt {
  id              String   @id @default(uuid()) @db.Uuid
  deliveryId      String   @map("delivery_id") @db.Uuid
  attemptNumber   Int      @map("attempt_number") // 1, 2, 3...
  httpStatus      Int?     @map("http_status")
  responseBody    String?  @map("response_body") @db.VarChar(1024) // First 1 KB
  responseTimeMs  Int?     @map("response_time_ms")
  errorMessage    String?  @map("error_message")
  requestHeaders  Json     @map("request_headers") // What we sent (for debugging)
  attemptedAt     DateTime @default(now()) @map("attempted_at")

  @@index([deliveryId])
  @@map("webhook_delivery_attempts")
}
```

```
WHY TWO TABLES (WebhookDelivery + WebhookDeliveryAttempt):

WebhookDelivery:
├─ One row per event+endpoint combination
├─ Tracks: overall status, latest attempt, retry schedule
├─ Used for: delivery log UI (list view), retry scheduling
├─ Query: "Show me all deliveries for this endpoint" → fast

WebhookDeliveryAttempt:
├─ One row per HTTP request (each retry is a new row)
├─ Tracks: individual attempt details (status, timing, response)
├─ Used for: debugging (detail view — "why did attempt 3 fail?")
├─ Query: "Show me all attempts for this delivery" → drill-down

ALTERNATIVE (single table with JSON attempts array):
├─ Rejected: JSONB arrays are hard to query, index, and paginate
├─ The two-table approach is what Stripe uses internally
└─ Trade-off: slightly more storage, much better queryability

RETENTION:
├─ WebhookDelivery: 30 days (all plans)
├─ WebhookDeliveryAttempt: 7 days (detail data is large, short-lived need)
├─ Delivered events: no need to keep attempt history long
└─ Failed events: kept 30 days for debugging, then purged
```

---

## 6. Prisma Schema — WebhookEvent Catalog

```
WHY NO SEPARATE MODEL:

The event catalog is defined as a CONSTANT (TypeScript enum/record),
not a database table, because:
├─ Event types don't change per-tenant (they're platform-defined)
├─ Adding a new event type = code change + migration, not data insertion
├─ No CRUD needed for event types (platform team defines them)
├─ Customers choose from the catalog when registering endpoints
└─ Catalog changes are versioned with code (not database rows)
```

---

## 7. Event Type Catalog — What Customers Can Subscribe To

```typescript
// src/webhook-delivery/constants/webhook-events.ts

export const WEBHOOK_EVENT_CATALOG = {
  // ─── Tool Events ───
  'tool.created': {
    description: 'A new tool was created in your organization.',
    category: 'tools',
    example: { toolId: 'uuid', name: 'weather-api', version: '1.0.0' },
  },
  'tool.updated': {
    description: 'A tool configuration was updated.',
    category: 'tools',
    example: { toolId: 'uuid', name: 'weather-api', changes: ['description', 'parameters'] },
  },
  'tool.deleted': {
    description: 'A tool was deleted from your organization.',
    category: 'tools',
    example: { toolId: 'uuid', name: 'weather-api' },
  },
  'tool.executed': {
    description: 'A tool was executed (invoked via MCP).',
    category: 'tools',
    example: { toolId: 'uuid', name: 'weather-api', executionId: 'uuid', durationMs: 142, outcome: 'success' },
  },
  'tool.published': {
    description: 'A tool was published to the marketplace.',
    category: 'tools',
    example: { toolId: 'uuid', name: 'weather-api', version: '1.0.0' },
  },

  // ─── Member Events ───
  'member.invited': {
    description: 'A new member was invited to your organization.',
    category: 'members',
    example: { userId: 'uuid', email: 'new@example.com', role: 'MEMBER', invitedBy: 'uuid' },
  },
  'member.joined': {
    description: 'An invited member accepted and joined your organization.',
    category: 'members',
    example: { userId: 'uuid', email: 'new@example.com', role: 'MEMBER' },
  },
  'member.role_changed': {
    description: 'A member\'s role was changed.',
    category: 'members',
    example: { userId: 'uuid', previousRole: 'MEMBER', newRole: 'ADMIN', changedBy: 'uuid' },
  },
  'member.removed': {
    description: 'A member was removed from your organization.',
    category: 'members',
    example: { userId: 'uuid', email: 'removed@example.com', removedBy: 'uuid' },
  },

  // ─── Subscription Events ───
  'subscription.created': {
    description: 'A new subscription was created.',
    category: 'billing',
    example: { plan: 'PRO', interval: 'MONTHLY', status: 'ACTIVE' },
  },
  'subscription.upgraded': {
    description: 'Your subscription was upgraded to a higher plan.',
    category: 'billing',
    example: { previousPlan: 'STARTER', newPlan: 'PRO' },
  },
  'subscription.downgraded': {
    description: 'Your subscription was downgraded (effective at period end).',
    category: 'billing',
    example: { currentPlan: 'PRO', scheduledPlan: 'STARTER', effectiveAt: '2026-11-01T00:00:00Z' },
  },
  'subscription.canceled': {
    description: 'Your subscription was canceled.',
    category: 'billing',
    example: { plan: 'PRO', canceledAt: '2026-10-24T12:00:00Z', effectiveAt: '2026-11-24T00:00:00Z' },
  },
  'subscription.reactivated': {
    description: 'A previously canceled subscription was reactivated.',
    category: 'billing',
    example: { plan: 'PRO' },
  },

  // ─── Invoice Events ───
  'invoice.paid': {
    description: 'An invoice was successfully paid.',
    category: 'billing',
    example: { invoiceId: 'uuid', amount: 9900, currency: 'usd', plan: 'PRO' },
  },
  'invoice.payment_failed': {
    description: 'An invoice payment failed.',
    category: 'billing',
    example: { invoiceId: 'uuid', amount: 9900, currency: 'usd', failureReason: 'card_declined' },
  },

  // ─── Organization Events ───
  'organization.updated': {
    description: 'Organization settings were updated.',
    category: 'organization',
    example: { changes: ['name', 'slug'] },
  },

  // ─── API Key Events ───
  'api_key.created': {
    description: 'A new API key was created.',
    category: 'security',
    example: { keyId: 'uuid', name: 'Production Key', prefix: 'mcp_live_...x9Kz', permissions: ['TOOLS_EXECUTE'] },
  },
  'api_key.revoked': {
    description: 'An API key was revoked.',
    category: 'security',
    example: { keyId: 'uuid', name: 'Production Key', revokedBy: 'uuid' },
  },

  // ─── Security Events ───
  'security.suspicious_login': {
    description: 'A suspicious login was detected on a member\'s account.',
    category: 'security',
    example: { userId: 'uuid', ipAddress: '198.51.100.42', country: 'RU', threatScore: 75, flags: ['new_country', 'new_device'] },
  },
  'security.ip_blocked': {
    description: 'An IP address was automatically blocked.',
    category: 'security',
    example: { ipAddress: '198.51.100.42', reason: 'Brute force', durationMinutes: 1440 },
  },

  // ─── Test Event ───
  'test.webhook': {
    description: 'A test event to verify your endpoint is working.',
    category: 'test',
    example: { message: 'This is a test webhook event.' },
  },
} as const;

export type WebhookEventType = keyof typeof WEBHOOK_EVENT_CATALOG;

export const WEBHOOK_EVENT_CATEGORIES = [
  { key: 'tools', label: 'Tools', description: 'Tool CRUD and execution events' },
  { key: 'members', label: 'Members', description: 'Team member changes' },
  { key: 'billing', label: 'Billing', description: 'Subscription, invoice, and payment events' },
  { key: 'organization', label: 'Organization', description: 'Organization setting changes' },
  { key: 'security', label: 'Security', description: 'Security alerts and API key events' },
  { key: 'test', label: 'Test', description: 'Test events for endpoint verification' },
] as const;

// Wildcard matching: "tool.*" matches "tool.created", "tool.executed", etc.
export function matchesEventFilter(eventType: string, filters: string[]): boolean {
  return filters.some((filter) => {
    if (filter === '*') return true;
    if (filter.endsWith('.*')) {
      const prefix = filter.slice(0, -2); // "tool.*" → "tool"
      return eventType.startsWith(prefix + '.');
    }
    return eventType === filter;
  });
}
```

```
EVENT CATALOG DESIGN:

NOT EVERY INTERNAL EVENT IS EXPOSED:
├─ Internal events (~45): everything modules emit for internal use
├─ Outbound events (~22): curated subset safe for customer consumption
├─ EXCLUDED from outbound:
│  ├─ auth.login_success/failed → security risk (expose login patterns)
│  ├─ auth.password_changed → security risk
│  ├─ auth.mfa_enabled/disabled → security risk
│  ├─ webhook.processed → meta/recursive (webhook about a webhook)
│  ├─ notification.email → internal routing
│  ├─ org.deleted → if org is deleted, no one to receive the webhook
│  ├─ org.suspended → admin action, not customer-facing
│  └─ All auth.* events → too granular, security-sensitive
├─ INCLUDED: events customers need to build integrations
└─ Each event has: description, category, example payload

WILDCARD SUBSCRIPTIONS:
├─ "tool.*" → subscribe to all tool events
├─ "billing.*" → all billing events (subscription + invoice)
├─ "*" → all events (not recommended but supported)
├─ Wildcards expand at dispatch time (not stored as individual events)
└─ New event types auto-included if wildcard matches
```

---

## 8. Webhook Payload Format — The Event Envelope

```json
{
  "id": "evt_a1b2c3d4e5f6g7h8",
  "type": "tool.executed",
  "api_version": "2026-10-01",
  "created": 1729771200,
  "organization_id": "org_uuid",
  "data": {
    "toolId": "uuid",
    "name": "weather-api",
    "executionId": "uuid",
    "durationMs": 142,
    "outcome": "success"
  }
}
```

```
ENVELOPE FIELDS:

id (string):
├─ Format: evt_{uuid-without-dashes} (24 chars)
├─ Unique per event (NOT per delivery — same event to multiple endpoints has same id)
├─ Used by customer for idempotency (deduplication)
└─ Included in X-Webhook-Id header too

type (string):
├─ Dot-notation event type: "tool.executed", "subscription.upgraded"
├─ Matches the catalog key
└─ Customer uses this to route to the right handler

api_version (string):
├─ The API version that defines the payload shape
├─ Format: "YYYY-MM-DD" (date-based, like Stripe)
├─ When we change payload shape → new version
├─ Endpoints can pin to a version (future)
└─ For now: single version "2026-10-01"

created (number):
├─ Unix timestamp (seconds) when the event occurred
├─ NOT when the delivery was attempted (can differ on retries)
└─ Included in signature computation (prevent replay attacks)

organization_id (string):
├─ The org where this event occurred
├─ Customer can verify this matches their expected org
└─ Included for multi-org API key users

data (object):
├─ Event-specific payload
├─ Shape defined in WEBHOOK_EVENT_CATALOG
├─ Always a flat or one-level-deep object (no deeply nested data)
└─ IDs are UUIDs, amounts are in cents, dates are ISO 8601
```

---

## 9. HMAC-SHA256 Signing — How Customers Verify Authenticity

```typescript
// src/webhook-delivery/services/webhook-signing.service.ts

import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class WebhookSigningService {
  private readonly encryptionKey: Buffer;

  constructor(private readonly config: ConfigService) {
    this.encryptionKey = Buffer.from(
      config.get<string>('WEBHOOK_ENCRYPTION_KEY')!,
      'hex',
    );
  }

  // ─── Generate a new signing secret ───
  generateSecret(): { raw: string; encrypted: string; hint: string } {
    const raw = `whsec_${this.generateBase62(32)}`;
    const encrypted = this.encrypt(raw);
    const hint = `...${raw.slice(-4)}`;
    return { raw, encrypted, hint };
  }

  // ─── Compute signature for a payload ───
  sign(payload: string, timestamp: number, secret: string): string {
    const signedContent = `${timestamp}.${payload}`;
    const signature = createHmac('sha256', secret)
      .update(signedContent)
      .digest('hex');
    return `sha256=${signature}`;
  }

  // ─── Decrypt a stored signing secret ───
  decrypt(encrypted: string): string {
    const [ivHex, authTagHex, cipherHex] = encrypted.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const cipher = Buffer.from(cipherHex, 'hex');

    const decipher = require('crypto').createDecipheriv(
      'aes-256-gcm',
      this.encryptionKey,
      iv,
    );
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(cipher);
    decrypted = Buffer.concat([decrypted, decipher.final()]);
    return decrypted.toString('utf8');
  }

  // ─── Encrypt a signing secret for storage ───
  private encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = require('crypto').createCipheriv(
      'aes-256-gcm',
      this.encryptionKey,
      iv,
    );

    let encrypted = cipher.update(plaintext, 'utf8');
    encrypted = Buffer.concat([encrypted, cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  private generateBase62(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = randomBytes(length);
    return Array.from(bytes)
      .map((b) => chars[b % chars.length])
      .join('');
  }
}
```

```
CUSTOMER VERIFICATION (what we document for customers):

// Node.js example (customer's server)
const crypto = require('crypto');

function verifyWebhookSignature(body, signature, timestamp, secret) {
  // 1. Check timestamp freshness (prevent replay attacks)
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > 300) { // 5 minute tolerance
    throw new Error('Webhook timestamp too old');
  }

  // 2. Compute expected signature
  const signedContent = `${timestamp}.${body}`;
  const expected = 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(signedContent)
    .digest('hex');

  // 3. Constant-time comparison (prevent timing attacks)
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    throw new Error('Invalid webhook signature');
  }

  return JSON.parse(body);
}

// Express middleware
app.post('/webhooks/mcp', express.raw({ type: 'application/json' }), (req, res) => {
  const signature = req.headers['x-webhook-signature'];
  const timestamp = parseInt(req.headers['x-webhook-timestamp']);
  const event = verifyWebhookSignature(req.body.toString(), signature, timestamp, WEBHOOK_SECRET);

  // Check idempotency
  const eventId = req.headers['x-webhook-id'];
  if (alreadyProcessed(eventId)) {
    return res.status(200).json({ received: true });
  }

  // Process event
  switch (event.type) {
    case 'tool.executed':
      handleToolExecuted(event.data);
      break;
    // ...
  }

  markProcessed(eventId);
  res.status(200).json({ received: true });
});

HEADERS SENT WITH EVERY WEBHOOK:
├─ Content-Type: application/json
├─ X-Webhook-Id: evt_a1b2c3d4e5f6g7h8 (idempotency key)
├─ X-Webhook-Timestamp: 1729771200 (unix seconds)
├─ X-Webhook-Signature: sha256=abc123def456... (HMAC)
├─ User-Agent: MCP-Server/1.0.0
└─ X-Webhook-Attempt: 1 (attempt number, 1-indexed)
```

---

## 10. WebhookEndpointService — Endpoint Registration & Management

```typescript
// src/webhook-delivery/services/webhook-endpoint.service.ts

import {
  Injectable, Logger, BadRequestException, NotFoundException,
  ConflictException, ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { WebhookSigningService } from './webhook-signing.service';
import { WEBHOOK_EVENT_CATALOG, WebhookEventType } from '../constants/webhook-events';
import { FeatureFlagService } from '../../tenant/services/feature-flag.service';
import { FeatureFlag } from '../../tenant/constants/feature-flags';
import { WebhookEndpointStatus } from '@prisma/client';

const MAX_ENDPOINTS_PER_ORG = 10;

@Injectable()
export class WebhookEndpointService {
  private readonly logger = new Logger(WebhookEndpointService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly signingService: WebhookSigningService,
    private readonly featureFlagService: FeatureFlagService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Create endpoint ───
  async createEndpoint(params: {
    organizationId: string;
    url: string;
    events: string[];
    description?: string;
    createdBy: string;
  }): Promise<{ id: string; url: string; signingSecret: string; hint: string }> {
    const { organizationId, url, events, description, createdBy } = params;

    // Feature gate
    const enabled = await this.featureFlagService.isEnabled(
      organizationId,
      FeatureFlag.WEBHOOKS,
    );
    if (!enabled) {
      throw new ForbiddenException('Webhooks are not available on your plan. Upgrade to Starter or above.');
    }

    // Validate URL
    this.validateEndpointUrl(url);

    // Validate event types
    this.validateEventTypes(events);

    // Check endpoint limit
    const count = await this.prisma.db.webhookEndpoint.count({
      where: { organizationId },
    });
    if (count >= MAX_ENDPOINTS_PER_ORG) {
      throw new BadRequestException(`Maximum ${MAX_ENDPOINTS_PER_ORG} webhook endpoints per organization.`);
    }

    // Check for duplicate URL
    const existing = await this.prisma.db.webhookEndpoint.findFirst({
      where: { organizationId, url },
    });
    if (existing) {
      throw new ConflictException('An endpoint with this URL already exists.');
    }

    // Generate signing secret
    const { raw, encrypted, hint } = this.signingService.generateSecret();

    const endpoint = await this.prisma.db.webhookEndpoint.create({
      data: {
        organizationId,
        url,
        description,
        events,
        signingSecret: encrypted,
        signingSecretHint: hint,
        createdBy,
      },
    });

    this.eventEmitter.emit('webhook_config.endpoint_created', {
      organizationId,
      endpointId: endpoint.id,
      url,
      events,
      actorId: createdBy,
    });

    return {
      id: endpoint.id,
      url: endpoint.url,
      signingSecret: raw, // Shown ONCE — customer must save it
      hint,
    };
  }

  // ─── Update endpoint (URL, events, description) ───
  async updateEndpoint(params: {
    organizationId: string;
    endpointId: string;
    url?: string;
    events?: string[];
    description?: string;
    updatedBy: string;
  }): Promise<void> {
    const { organizationId, endpointId, url, events, description, updatedBy } = params;

    const endpoint = await this.findEndpointOrThrow(endpointId, organizationId);

    if (url) this.validateEndpointUrl(url);
    if (events) this.validateEventTypes(events);

    await this.prisma.db.webhookEndpoint.update({
      where: { id: endpointId },
      data: {
        ...(url && { url }),
        ...(events && { events }),
        ...(description !== undefined && { description }),
      },
    });

    this.eventEmitter.emit('webhook_config.endpoint_updated', {
      organizationId,
      endpointId,
      changes: { url, events, description },
      actorId: updatedBy,
    });
  }

  // ─── Delete endpoint ───
  async deleteEndpoint(params: {
    organizationId: string;
    endpointId: string;
    deletedBy: string;
  }): Promise<void> {
    const endpoint = await this.findEndpointOrThrow(params.endpointId, params.organizationId);

    await this.prisma.db.webhookEndpoint.delete({
      where: { id: params.endpointId },
    });

    this.eventEmitter.emit('webhook_config.endpoint_deleted', {
      organizationId: params.organizationId,
      endpointId: params.endpointId,
      url: endpoint.url,
      actorId: params.deletedBy,
    });
  }

  // ─── Enable/Disable endpoint ───
  async setStatus(params: {
    organizationId: string;
    endpointId: string;
    status: 'ACTIVE' | 'DISABLED';
    actorId: string;
  }): Promise<void> {
    const endpoint = await this.findEndpointOrThrow(params.endpointId, params.organizationId);

    await this.prisma.db.webhookEndpoint.update({
      where: { id: params.endpointId },
      data: {
        status: params.status as WebhookEndpointStatus,
        failureCount: params.status === 'ACTIVE' ? 0 : undefined, // Reset on re-enable
        disabledAt: params.status === 'DISABLED' ? new Date() : null,
        disabledReason: params.status === 'DISABLED' ? 'Manually disabled' : null,
      },
    });

    this.eventEmitter.emit('webhook_config.endpoint_status_changed', {
      organizationId: params.organizationId,
      endpointId: params.endpointId,
      status: params.status,
      actorId: params.actorId,
    });
  }

  // ─── List endpoints for an org ───
  async listEndpoints(organizationId: string) {
    return this.prisma.db.webhookEndpoint.findMany({
      where: { organizationId },
      select: {
        id: true,
        url: true,
        description: true,
        events: true,
        status: true,
        failureCount: true,
        signingSecretHint: true,
        disabledAt: true,
        disabledReason: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ─── Get active endpoints that match an event type ───
  async getMatchingEndpoints(
    organizationId: string,
    eventType: string,
  ): Promise<Array<{ id: string; url: string; signingSecret: string }>> {
    const endpoints = await this.prisma.db.webhookEndpoint.findMany({
      where: {
        organizationId,
        status: WebhookEndpointStatus.ACTIVE,
      },
      select: { id: true, url: true, events: true, signingSecret: true },
    });

    return endpoints
      .filter((ep) => this.matchesEventFilter(eventType, ep.events))
      .map((ep) => ({
        id: ep.id,
        url: ep.url,
        signingSecret: ep.signingSecret,
      }));
  }

  // ─── Validation helpers ───
  private validateEndpointUrl(url: string): void {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        throw new BadRequestException('Webhook URL must use HTTPS.');
      }
      // Block localhost/private IPs (SSRF prevention)
      const hostname = parsed.hostname;
      if (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname.startsWith('10.') ||
        hostname.startsWith('192.168.') ||
        hostname.startsWith('172.16.') ||
        hostname.endsWith('.local')
      ) {
        throw new BadRequestException('Webhook URL must be a public endpoint.');
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Invalid webhook URL.');
    }
  }

  private validateEventTypes(events: string[]): void {
    if (events.length === 0) {
      throw new BadRequestException('At least one event type is required.');
    }
    for (const event of events) {
      if (event === '*') continue;
      if (event.endsWith('.*')) {
        const prefix = event.slice(0, -2);
        const hasMatch = Object.keys(WEBHOOK_EVENT_CATALOG).some((k) => k.startsWith(prefix + '.'));
        if (!hasMatch) {
          throw new BadRequestException(`Unknown event category: ${event}`);
        }
        continue;
      }
      if (!(event in WEBHOOK_EVENT_CATALOG)) {
        throw new BadRequestException(`Unknown event type: ${event}`);
      }
    }
  }

  private matchesEventFilter(eventType: string, filters: string[]): boolean {
    return filters.some((filter) => {
      if (filter === '*') return true;
      if (filter.endsWith('.*')) return eventType.startsWith(filter.slice(0, -2) + '.');
      return eventType === filter;
    });
  }

  private async findEndpointOrThrow(endpointId: string, organizationId: string) {
    const endpoint = await this.prisma.db.webhookEndpoint.findFirst({
      where: { id: endpointId, organizationId },
    });
    if (!endpoint) throw new NotFoundException('Webhook endpoint not found.');
    return endpoint;
  }
}
```

---

## 11. WebhookDispatchService — Event Routing & Fan-Out

```typescript
// src/webhook-delivery/services/webhook-dispatch.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { WebhookEndpointService } from './webhook-endpoint.service';
import { QuotaService } from '../../tenant/services/quota.service';
import { QuotaKey } from '../../tenant/constants/quotas';
import { WEBHOOK_EVENT_CATALOG } from '../constants/webhook-events';
import { randomUUID } from 'crypto';

@Injectable()
export class WebhookDispatchService {
  private readonly logger = new Logger(WebhookDispatchService.name);

  // Map internal event names to outbound event types
  private readonly EVENT_MAP: Record<string, string> = {
    'tool.created': 'tool.created',
    'tool.updated': 'tool.updated',
    'tool.deleted': 'tool.deleted',
    'tool.executed': 'tool.executed',
    'tool.published': 'tool.published',
    'member.invited': 'member.invited',
    'member.joined': 'member.joined',
    'member.role_changed': 'member.role_changed',
    'member.removed': 'member.removed',
    'subscription.created': 'subscription.created',
    'subscription.upgraded': 'subscription.upgraded',
    'subscription.downgrade_scheduled': 'subscription.downgraded',
    'subscription.canceled': 'subscription.canceled',
    'subscription.reactivated': 'subscription.reactivated',
    'invoice.paid': 'invoice.paid',
    'payment.failed': 'invoice.payment_failed',
    'org.settings_updated': 'organization.updated',
    'api_key.created': 'api_key.created',
    'api_key.revoked': 'api_key.revoked',
    'security.suspicious_activity': 'security.suspicious_login',
    'security.ip_auto_blocked': 'security.ip_blocked',
  };

  constructor(
    @InjectQueue('webhook-delivery') private readonly deliveryQueue: Queue,
    private readonly endpointService: WebhookEndpointService,
    private readonly quotaService: QuotaService,
  ) {}

  // Listen to ALL events with wildcard
  @OnEvent('**', { async: true })
  async onAnyEvent(payload: any): Promise<void> {
    // The event name is not passed to the handler in EventEmitter2 wildcard.
    // We need a different approach — see below.
  }

  // Instead of wildcard, register specific listeners for each outbound event.
  // This is more explicit and avoids the EventEmitter2 wildcard limitation.

  @OnEvent('tool.created', { async: true })
  async onToolCreated(payload: any) { await this.dispatch('tool.created', payload); }

  @OnEvent('tool.updated', { async: true })
  async onToolUpdated(payload: any) { await this.dispatch('tool.updated', payload); }

  @OnEvent('tool.deleted', { async: true })
  async onToolDeleted(payload: any) { await this.dispatch('tool.deleted', payload); }

  @OnEvent('tool.executed', { async: true })
  async onToolExecuted(payload: any) { await this.dispatch('tool.executed', payload); }

  @OnEvent('tool.published', { async: true })
  async onToolPublished(payload: any) { await this.dispatch('tool.published', payload); }

  @OnEvent('member.invited', { async: true })
  async onMemberInvited(payload: any) { await this.dispatch('member.invited', payload); }

  @OnEvent('member.joined', { async: true })
  async onMemberJoined(payload: any) { await this.dispatch('member.joined', payload); }

  @OnEvent('member.role_changed', { async: true })
  async onMemberRoleChanged(payload: any) { await this.dispatch('member.role_changed', payload); }

  @OnEvent('member.removed', { async: true })
  async onMemberRemoved(payload: any) { await this.dispatch('member.removed', payload); }

  @OnEvent('subscription.created', { async: true })
  async onSubCreated(payload: any) { await this.dispatch('subscription.created', payload); }

  @OnEvent('subscription.upgraded', { async: true })
  async onSubUpgraded(payload: any) { await this.dispatch('subscription.upgraded', payload); }

  @OnEvent('subscription.downgrade_scheduled', { async: true })
  async onSubDowngraded(payload: any) { await this.dispatch('subscription.downgraded', payload); }

  @OnEvent('subscription.canceled', { async: true })
  async onSubCanceled(payload: any) { await this.dispatch('subscription.canceled', payload); }

  @OnEvent('subscription.reactivated', { async: true })
  async onSubReactivated(payload: any) { await this.dispatch('subscription.reactivated', payload); }

  @OnEvent('invoice.paid', { async: true })
  async onInvoicePaid(payload: any) { await this.dispatch('invoice.paid', payload); }

  @OnEvent('payment.failed', { async: true })
  async onPaymentFailed(payload: any) { await this.dispatch('invoice.payment_failed', payload); }

  @OnEvent('org.settings_updated', { async: true })
  async onOrgUpdated(payload: any) { await this.dispatch('organization.updated', payload); }

  @OnEvent('api_key.created', { async: true })
  async onApiKeyCreated(payload: any) { await this.dispatch('api_key.created', payload); }

  @OnEvent('api_key.revoked', { async: true })
  async onApiKeyRevoked(payload: any) { await this.dispatch('api_key.revoked', payload); }

  @OnEvent('security.suspicious_activity', { async: true })
  async onSuspicious(payload: any) { await this.dispatch('security.suspicious_login', payload); }

  @OnEvent('security.ip_auto_blocked', { async: true })
  async onIpBlocked(payload: any) { await this.dispatch('security.ip_blocked', payload); }

  // ─── Core dispatch logic ───
  private async dispatch(eventType: string, payload: any): Promise<void> {
    const organizationId = payload.organizationId;
    if (!organizationId) return; // No org context = nothing to dispatch

    try {
      // 1. Find matching endpoints
      const endpoints = await this.endpointService.getMatchingEndpoints(
        organizationId,
        eventType,
      );

      if (endpoints.length === 0) return; // No subscribers

      // 2. Check quota
      const withinQuota = await this.quotaService.checkAndIncrement(
        organizationId,
        QuotaKey.WEBHOOK_DELIVERIES_PER_HOUR,
        endpoints.length,
      );

      if (!withinQuota) {
        this.logger.warn(
          `Org ${organizationId} exceeded webhook delivery quota. Dropping ${endpoints.length} deliveries for ${eventType}.`,
        );
        return;
      }

      // 3. Build event envelope
      const eventId = `evt_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const timestamp = Math.floor(Date.now() / 1000);
      const envelope = {
        id: eventId,
        type: eventType,
        api_version: '2026-10-01',
        created: timestamp,
        organization_id: organizationId,
        data: this.sanitizePayload(payload),
      };

      // 4. Enqueue delivery job for each endpoint
      const jobs = endpoints.map((endpoint) => ({
        name: 'deliver',
        data: {
          endpointId: endpoint.id,
          endpointUrl: endpoint.url,
          signingSecretEncrypted: endpoint.signingSecret,
          eventId,
          eventType,
          envelope,
          timestamp,
          attemptNumber: 1,
        },
        opts: {
          jobId: `${eventId}:${endpoint.id}`, // Dedup key
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      }));

      await this.deliveryQueue.addBulk(jobs);

      this.logger.debug(
        `Dispatched ${eventType} (${eventId}) to ${endpoints.length} endpoints for org ${organizationId}`,
      );
    } catch (error) {
      this.logger.error(`Failed to dispatch ${eventType}: ${error}`);
      // Don't throw — webhook dispatch failure must NOT affect the original operation
    }
  }

  // Remove internal fields before sending to customer
  private sanitizePayload(payload: any): Record<string, any> {
    const { organizationId, actorId, ...data } = payload;
    // Remove any fields prefixed with _ (internal metadata)
    return Object.fromEntries(
      Object.entries(data).filter(([key]) => !key.startsWith('_')),
    );
  }
}
```

---

## 12. WebhookDeliveryService — HTTP Delivery & Retry

```typescript
// src/webhook-delivery/processors/webhook-delivery.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { HttpService } from '@nestjs/axios';
import { PrismaService } from '../../database/prisma.service';
import { WebhookSigningService } from '../services/webhook-signing.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { firstValueFrom, timeout, catchError } from 'rxjs';
import { DeliveryStatus } from '@prisma/client';

const TIMEOUT_MS = 30_000; // 30 second timeout for customer endpoint
const MAX_RESPONSE_BODY = 1024; // Store first 1 KB of response

interface DeliveryJobData {
  endpointId: string;
  endpointUrl: string;
  signingSecretEncrypted: string;
  eventId: string;
  eventType: string;
  envelope: any;
  timestamp: number;
  attemptNumber: number;
}

@Processor('webhook-delivery', { concurrency: 20 })
export class WebhookDeliveryProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookDeliveryProcessor.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly prisma: PrismaService,
    private readonly signingService: WebhookSigningService,
    private readonly eventEmitter: EventEmitter2,
    @InjectQueue('webhook-delivery') private readonly deliveryQueue: Queue,
  ) {
    super();
  }

  async process(job: Job<DeliveryJobData>): Promise<void> {
    const {
      endpointId, endpointUrl, signingSecretEncrypted,
      eventId, eventType, envelope, timestamp, attemptNumber,
    } = job.data;

    const startTime = Date.now();

    // 1. Decrypt signing secret
    const signingSecret = this.signingService.decrypt(signingSecretEncrypted);

    // 2. Stringify payload
    const payloadString = JSON.stringify(envelope);

    // 3. Compute signature
    const signature = this.signingService.sign(payloadString, timestamp, signingSecret);

    // 4. Upsert delivery record (PENDING → DELIVERING)
    const delivery = await this.prisma.db.webhookDelivery.upsert({
      where: {
        endpointId_eventId: { endpointId, eventId },
      },
      update: {
        status: DeliveryStatus.DELIVERING,
        attemptCount: attemptNumber,
        lastAttemptAt: new Date(),
      },
      create: {
        endpointId,
        eventId,
        eventType,
        payload: envelope,
        status: DeliveryStatus.DELIVERING,
        attemptCount: attemptNumber,
        lastAttemptAt: new Date(),
      },
    });

    try {
      // 5. HTTP POST to customer endpoint
      const response = await firstValueFrom(
        this.httpService.post(endpointUrl, payloadString, {
          headers: {
            'Content-Type': 'application/json',
            'X-Webhook-Id': eventId,
            'X-Webhook-Timestamp': timestamp.toString(),
            'X-Webhook-Signature': signature,
            'X-Webhook-Attempt': attemptNumber.toString(),
            'User-Agent': 'MCP-Server/1.0.0',
          },
          timeout: TIMEOUT_MS,
          validateStatus: () => true, // Don't throw on non-2xx
          maxRedirects: 0, // Don't follow redirects (security)
          responseType: 'text',
        }).pipe(
          timeout(TIMEOUT_MS + 1000), // RxJS timeout as safety net
          catchError((error) => {
            throw error;
          }),
        ),
      );

      const responseTimeMs = Date.now() - startTime;
      const responseBody = typeof response.data === 'string'
        ? response.data.slice(0, MAX_RESPONSE_BODY)
        : JSON.stringify(response.data).slice(0, MAX_RESPONSE_BODY);

      // 6. Record attempt
      await this.recordAttempt(delivery.id, attemptNumber, {
        httpStatus: response.status,
        responseBody,
        responseTimeMs,
        requestHeaders: {
          'X-Webhook-Id': eventId,
          'X-Webhook-Timestamp': timestamp,
          'X-Webhook-Attempt': attemptNumber,
        },
      });

      // 7. Check if successful (2xx)
      if (response.status >= 200 && response.status < 300) {
        await this.markDelivered(delivery.id, response.status, responseBody, responseTimeMs);
        await this.resetEndpointFailureCount(endpointId);
        return;
      }

      // Non-2xx: treat as failure
      await this.handleFailure(delivery.id, endpointId, job.data, {
        httpStatus: response.status,
        errorMessage: `HTTP ${response.status}: ${responseBody.slice(0, 200)}`,
        responseTimeMs,
      });
    } catch (error: any) {
      const responseTimeMs = Date.now() - startTime;
      const errorMessage = error.code || error.message || 'Unknown error';

      await this.recordAttempt(delivery.id, attemptNumber, {
        httpStatus: null,
        responseBody: null,
        responseTimeMs,
        errorMessage,
        requestHeaders: { 'X-Webhook-Id': eventId },
      });

      await this.handleFailure(delivery.id, endpointId, job.data, {
        httpStatus: null,
        errorMessage,
        responseTimeMs,
      });
    }
  }

  private async handleFailure(
    deliveryId: string,
    endpointId: string,
    jobData: DeliveryJobData,
    result: { httpStatus: number | null; errorMessage: string; responseTimeMs: number },
  ): Promise<void> {
    const { attemptNumber } = jobData;

    if (attemptNumber < 7) {
      // Schedule retry
      const delayMs = this.getRetryDelay(attemptNumber);
      const nextRetryAt = new Date(Date.now() + delayMs);

      await this.prisma.db.webhookDelivery.update({
        where: { id: deliveryId },
        data: {
          status: DeliveryStatus.RETRYING,
          httpStatus: result.httpStatus,
          errorMessage: result.errorMessage,
          responseTimeMs: result.responseTimeMs,
          nextRetryAt,
        },
      });

      // Enqueue retry job
      await this.deliveryQueue.add('deliver', {
        ...jobData,
        attemptNumber: attemptNumber + 1,
      }, {
        delay: delayMs,
        jobId: `${jobData.eventId}:${endpointId}:retry${attemptNumber + 1}`,
        removeOnComplete: 100,
        removeOnFail: 100,
      });

      this.logger.warn(
        `Webhook delivery failed (attempt ${attemptNumber}/7). Retrying in ${Math.round(delayMs / 1000)}s. ` +
        `Endpoint: ${jobData.endpointUrl}, Event: ${jobData.eventType}`,
      );
    } else {
      // All retries exhausted
      await this.prisma.db.webhookDelivery.update({
        where: { id: deliveryId },
        data: {
          status: DeliveryStatus.FAILED,
          httpStatus: result.httpStatus,
          errorMessage: result.errorMessage,
          responseTimeMs: result.responseTimeMs,
          completedAt: new Date(),
          nextRetryAt: null,
        },
      });

      // Increment endpoint failure count
      await this.incrementEndpointFailureCount(endpointId);

      this.logger.error(
        `Webhook delivery FAILED after 7 attempts. Endpoint: ${jobData.endpointUrl}, Event: ${jobData.eventType}`,
      );
    }
  }

  private async markDelivered(
    deliveryId: string,
    httpStatus: number,
    responseBody: string,
    responseTimeMs: number,
  ): Promise<void> {
    await this.prisma.db.webhookDelivery.update({
      where: { id: deliveryId },
      data: {
        status: DeliveryStatus.DELIVERED,
        httpStatus,
        responseBody,
        responseTimeMs,
        completedAt: new Date(),
        nextRetryAt: null,
      },
    });
  }

  private async recordAttempt(
    deliveryId: string,
    attemptNumber: number,
    data: {
      httpStatus: number | null;
      responseBody: string | null;
      responseTimeMs: number;
      errorMessage?: string;
      requestHeaders: any;
    },
  ): Promise<void> {
    await this.prisma.db.webhookDeliveryAttempt.create({
      data: {
        deliveryId,
        attemptNumber,
        httpStatus: data.httpStatus,
        responseBody: data.responseBody,
        responseTimeMs: data.responseTimeMs,
        errorMessage: data.errorMessage,
        requestHeaders: data.requestHeaders,
      },
    });
  }

  private async resetEndpointFailureCount(endpointId: string): Promise<void> {
    await this.prisma.db.webhookEndpoint.update({
      where: { id: endpointId },
      data: { failureCount: 0 },
    });
  }

  private async incrementEndpointFailureCount(endpointId: string): Promise<void> {
    const endpoint = await this.prisma.db.webhookEndpoint.update({
      where: { id: endpointId },
      data: { failureCount: { increment: 1 } },
    });

    // Auto-disable at 50 consecutive failures
    if (endpoint.failureCount >= 50 && endpoint.status === 'ACTIVE') {
      await this.prisma.db.webhookEndpoint.update({
        where: { id: endpointId },
        data: {
          status: 'AUTO_DISABLED',
          disabledAt: new Date(),
          disabledReason: `Auto-disabled after ${endpoint.failureCount} consecutive delivery failures.`,
        },
      });

      this.eventEmitter.emit('webhook_config.endpoint_auto_disabled', {
        organizationId: endpoint.organizationId,
        endpointId: endpoint.id,
        url: endpoint.url,
        failureCount: endpoint.failureCount,
      });
    }

    // Warning notifications at 10 and 25
    if ([10, 25].includes(endpoint.failureCount)) {
      this.eventEmitter.emit('notification.admin', {
        organizationId: endpoint.organizationId,
        template: 'webhook-endpoint-failing',
        data: {
          url: endpoint.url,
          failureCount: endpoint.failureCount,
          disableThreshold: 50,
        },
      });
    }
  }

  // Retry delays: 1m, 5m, 30m, 2h, 8h, 24h
  private getRetryDelay(attemptNumber: number): number {
    const delays = [
      60_000,       // 1 minute
      300_000,      // 5 minutes
      1_800_000,    // 30 minutes
      7_200_000,    // 2 hours
      28_800_000,   // 8 hours
      86_400_000,   // 24 hours
    ];
    return delays[Math.min(attemptNumber - 1, delays.length - 1)];
  }
}
```

---

## 13. BullMQ Queue Architecture — Reliable Delivery

```
QUEUE: 'webhook-delivery'

CONFIGURATION:
├─ Concurrency: 20 workers
├─ Job deduplication: jobId = eventId:endpointId (prevents double-enqueue)
├─ Job retention: keep 100 completed, 100 failed (for monitoring)
├─ Priority: ENTERPRISE=1 (highest), PRO=2, STARTER=3
├─ No built-in BullMQ retry (we manage retries ourselves for fine-grained control)
└─ Redis persistence: jobs survive server restarts

WHY SELF-MANAGED RETRIES (not BullMQ backoff):
├─ BullMQ backoff is per-job, not per-event+endpoint
├─ We need: different delay schedule (1m, 5m, 30m, 2h, 8h, 24h)
├─ We need: per-attempt logging in WebhookDeliveryAttempt table
├─ We need: auto-disable logic that spans multiple events
├─ We need: manual retry from the UI (re-enqueue specific delivery)
├─ BullMQ's built-in retry doesn't give us this control
└─ We enqueue NEW jobs with delay for each retry (explicit, visible)

QUEUE HEALTH:
├─ Monitor: queue depth (waiting + active + delayed)
├─ Alert: if depth > 10,000 → scale workers
├─ Alert: if oldest job > 1 hour → processing is backed up
└─ Dashboard: BullMQ Board (or custom admin panel)
```

---

## 14. Retry Strategy — Exponential Backoff with Jitter

```
RETRY SCHEDULE:

Attempt 1: immediate (first delivery)
Attempt 2: ~1 minute later
Attempt 3: ~5 minutes later
Attempt 4: ~30 minutes later
Attempt 5: ~2 hours later
Attempt 6: ~8 hours later
Attempt 7: ~24 hours later

Total retry window: ~35 hours
After attempt 7: FAILED (no more retries)

JITTER:
├─ Each delay has ±10% jitter to prevent thundering herd
├─ If 1000 deliveries fail at the same time (customer outage)
│  → without jitter: 1000 retries at exactly the same time → overload
│  → with jitter: spread over a window → gradual recovery
└─ Implementation: delay * (0.9 + Math.random() * 0.2)

WHAT COUNTS AS FAILURE:
├─ HTTP status >= 300 (non-2xx)
├─ Connection refused (ECONNREFUSED)
├─ DNS resolution failure (ENOTFOUND)
├─ Timeout (> 30 seconds)
├─ TLS error (CERT_HAS_EXPIRED, etc.)
├─ Network error (ECONNRESET, EPIPE)
└─ Any exception during HTTP request

WHAT COUNTS AS SUCCESS:
├─ HTTP 2xx (200, 201, 202, 204, etc.)
├─ Response received within 30 seconds
└─ That's it — we don't inspect the response body
```

---

## 15. Endpoint Disabling — Auto-Disable on Persistent Failure

```
AUTO-DISABLE RULES:

FAILURE COUNTING:
├─ failureCount on WebhookEndpoint: consecutive delivery failures
├─ Incremented: when a delivery exhausts all 7 retries (FAILED status)
├─ Reset to 0: on ANY successful delivery to this endpoint
├─ NOT incremented: on individual retry attempts (only final FAILED)
└─ One delivery = one event. 7 failed events = failureCount 7.

NOTIFICATION THRESHOLDS:
├─ failureCount 10: email admin → "Your webhook endpoint is having issues"
│  Include: endpoint URL, recent error, suggestion to check endpoint health
├─ failureCount 25: email admin → "Your webhook endpoint continues to fail"
│  Include: same + warning about auto-disable at 50
├─ failureCount 50: AUTO-DISABLE
│  ├─ Set status = AUTO_DISABLED
│  ├─ Set disabledReason = "Auto-disabled after 50 consecutive delivery failures"
│  ├─ Email admin: "Your webhook endpoint has been disabled"
│  ├─ No more deliveries to this endpoint
│  └─ Events during disabled period are LOST (not queued)

RE-ENABLE:
├─ Admin goes to Settings → Webhooks → clicks "Re-enable"
├─ failureCount reset to 0
├─ status = ACTIVE
├─ Deliveries resume for NEW events (missed events not replayed automatically)
├─ Suggestion: "Send a test event to verify your endpoint works"
└─ If it fails again → same escalation (10 → 25 → 50 → disable)
```

---

## 16. Signing Secret Rotation

```typescript
// Rotation flow: roll to a new secret without downtime

async rotateSecret(params: {
  organizationId: string;
  endpointId: string;
  rotatedBy: string;
}): Promise<{ newSecret: string; hint: string; expiresAt: Date }> {
  const endpoint = await this.findEndpointOrThrow(params.endpointId, params.organizationId);

  // Generate new secret
  const { raw, encrypted, hint } = this.signingService.generateSecret();

  // Move current secret to previousSecret with 24-hour grace period
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await this.prisma.db.webhookEndpoint.update({
    where: { id: params.endpointId },
    data: {
      previousSecret: endpoint.signingSecret,      // Old secret → previous
      previousSecretExpiresAt: expiresAt,           // Valid for 24 more hours
      signingSecret: encrypted,                      // New secret → current
      signingSecretHint: hint,
    },
  });

  // During the 24-hour window: deliveries are signed with BOTH secrets
  // Customer updates their verification to use the new secret
  // After 24 hours: previousSecret is cleared by cleanup job

  this.eventEmitter.emit('webhook_config.secret_rotated', {
    organizationId: params.organizationId,
    endpointId: params.endpointId,
    actorId: params.rotatedBy,
  });

  return { newSecret: raw, hint, expiresAt };
}
```

```
DUAL-SECRET WINDOW:

Timeline:
├─ T+0: Admin rotates secret
│  ├─ New secret generated
│  ├─ Old secret moved to previousSecret (24h TTL)
│  └─ Deliveries now signed with NEW secret
│     AND include X-Webhook-Signature-Old header signed with OLD secret
├─ T+0 to T+24h: BOTH secrets are valid
│  ├─ Customer can verify with either secret
│  ├─ Customer updates their server to use new secret
│  └─ Old secret still works (no downtime)
├─ T+24h: Old secret expires
│  ├─ Cleanup job removes previousSecret
│  ├─ Only new secret is valid
│  └─ If customer didn't update → their verification fails
└─ Grace period is 24 hours (configurable)
```

---

## 17. Webhook Testing — Send Test Event

```typescript
async sendTestEvent(params: {
  organizationId: string;
  endpointId: string;
  testedBy: string;
}): Promise<{ deliveryId: string; status: string; httpStatus?: number; responseTimeMs?: number }> {
  const endpoint = await this.findEndpointOrThrow(params.endpointId, params.organizationId);

  if (endpoint.status !== 'ACTIVE') {
    throw new BadRequestException('Endpoint must be active to send a test event.');
  }

  const eventId = `evt_test_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const timestamp = Math.floor(Date.now() / 1000);

  const envelope = {
    id: eventId,
    type: 'test.webhook',
    api_version: '2026-10-01',
    created: timestamp,
    organization_id: params.organizationId,
    data: {
      message: 'This is a test webhook event. If you received this, your endpoint is working correctly.',
    },
  };

  // Deliver synchronously (not queued) so we can return the result immediately
  const signingSecret = this.signingService.decrypt(endpoint.signingSecret);
  const payloadString = JSON.stringify(envelope);
  const signature = this.signingService.sign(payloadString, timestamp, signingSecret);

  const startTime = Date.now();
  try {
    const response = await firstValueFrom(
      this.httpService.post(endpoint.url, payloadString, {
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Id': eventId,
          'X-Webhook-Timestamp': timestamp.toString(),
          'X-Webhook-Signature': signature,
          'X-Webhook-Attempt': '1',
          'User-Agent': 'MCP-Server/1.0.0',
        },
        timeout: TIMEOUT_MS,
        validateStatus: () => true,
        maxRedirects: 0,
      }),
    );

    const responseTimeMs = Date.now() - startTime;
    const success = response.status >= 200 && response.status < 300;

    return {
      deliveryId: eventId,
      status: success ? 'delivered' : 'failed',
      httpStatus: response.status,
      responseTimeMs,
    };
  } catch (error: any) {
    return {
      deliveryId: eventId,
      status: 'failed',
      responseTimeMs: Date.now() - startTime,
    };
  }
}
```

---

## 18. Event Replay — Redeliver Past Events

```typescript
async replayDeliveries(params: {
  organizationId: string;
  endpointId: string;
  deliveryIds: string[]; // Specific deliveries to retry
  replayedBy: string;
}): Promise<{ replayed: number }> {
  const endpoint = await this.findEndpointOrThrow(params.endpointId, params.organizationId);

  if (endpoint.status !== 'ACTIVE') {
    throw new BadRequestException('Endpoint must be active to replay events.');
  }

  const deliveries = await this.prisma.db.webhookDelivery.findMany({
    where: {
      id: { in: params.deliveryIds },
      endpointId: params.endpointId,
      status: { in: [DeliveryStatus.FAILED, DeliveryStatus.DELIVERED] },
    },
  });

  for (const delivery of deliveries) {
    // Reset delivery status
    await this.prisma.db.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: DeliveryStatus.PENDING,
        attemptCount: 0,
        nextRetryAt: null,
        completedAt: null,
      },
    });

    // Re-enqueue
    await this.deliveryQueue.add('deliver', {
      endpointId: endpoint.id,
      endpointUrl: endpoint.url,
      signingSecretEncrypted: endpoint.signingSecret,
      eventId: delivery.eventId,
      eventType: delivery.eventType,
      envelope: delivery.payload,
      timestamp: Math.floor(Date.now() / 1000),
      attemptNumber: 1,
    }, {
      jobId: `${delivery.eventId}:${endpoint.id}:replay`,
    });
  }

  this.eventEmitter.emit('webhook_config.events_replayed', {
    organizationId: params.organizationId,
    endpointId: params.endpointId,
    count: deliveries.length,
    actorId: params.replayedBy,
  });

  return { replayed: deliveries.length };
}
```

---

## 19. Controller & DTO Layer — Webhook Management API

```typescript
// src/webhook-delivery/controllers/webhook-endpoint.controller.ts

import {
  Controller, Get, Post, Patch, Delete, Param, Body, UseGuards, Req,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { WebhookEndpointService } from '../services/webhook-endpoint.service';
import { WEBHOOK_EVENT_CATALOG, WEBHOOK_EVENT_CATEGORIES } from '../constants/webhook-events';
import { Role } from '@prisma/client';

// DTOs
import {
  IsString, IsArray, IsOptional, IsUrl, ArrayMinSize,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

class CreateEndpointDto {
  @ApiProperty({ example: 'https://api.customer.com/webhooks/mcp' })
  @IsUrl({ protocols: ['https'], require_protocol: true })
  url: string;

  @ApiProperty({ example: ['tool.executed', 'subscription.*'] })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  events: string[];

  @ApiPropertyOptional({ example: 'Production webhook for tool events' })
  @IsOptional()
  @IsString()
  description?: string;
}

class UpdateEndpointDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  events?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;
}

@Controller('admin/webhooks')
@ApiTags('Webhooks')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.OWNER)
export class WebhookEndpointController {
  constructor(private readonly endpointService: WebhookEndpointService) {}

  @Get('events')
  @ApiOperation({ summary: 'List available webhook event types' })
  getEventCatalog() {
    return {
      categories: WEBHOOK_EVENT_CATEGORIES,
      events: Object.entries(WEBHOOK_EVENT_CATALOG).map(([type, info]) => ({
        type,
        ...info,
      })),
    };
  }

  @Get()
  @ApiOperation({ summary: 'List webhook endpoints for this organization' })
  async list(@Req() req: any) {
    return this.endpointService.listEndpoints(req.organizationId);
  }

  @Post()
  @ApiOperation({ summary: 'Create a webhook endpoint' })
  async create(@Req() req: any, @Body() dto: CreateEndpointDto) {
    return this.endpointService.createEndpoint({
      organizationId: req.organizationId,
      url: dto.url,
      events: dto.events,
      description: dto.description,
      createdBy: req.userId,
    });
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a webhook endpoint' })
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateEndpointDto) {
    await this.endpointService.updateEndpoint({
      organizationId: req.organizationId,
      endpointId: id,
      ...dto,
      updatedBy: req.userId,
    });
    return { success: true };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a webhook endpoint' })
  async delete(@Req() req: any, @Param('id') id: string) {
    await this.endpointService.deleteEndpoint({
      organizationId: req.organizationId,
      endpointId: id,
      deletedBy: req.userId,
    });
    return { success: true };
  }

  @Post(':id/enable')
  @ApiOperation({ summary: 'Enable a webhook endpoint' })
  async enable(@Req() req: any, @Param('id') id: string) {
    await this.endpointService.setStatus({
      organizationId: req.organizationId,
      endpointId: id,
      status: 'ACTIVE',
      actorId: req.userId,
    });
    return { success: true };
  }

  @Post(':id/disable')
  @ApiOperation({ summary: 'Disable a webhook endpoint' })
  async disable(@Req() req: any, @Param('id') id: string) {
    await this.endpointService.setStatus({
      organizationId: req.organizationId,
      endpointId: id,
      status: 'DISABLED',
      actorId: req.userId,
    });
    return { success: true };
  }

  @Post(':id/test')
  @ApiOperation({ summary: 'Send a test event to verify the endpoint' })
  async test(@Req() req: any, @Param('id') id: string) {
    return this.endpointService.sendTestEvent({
      organizationId: req.organizationId,
      endpointId: id,
      testedBy: req.userId,
    });
  }

  @Post(':id/rotate-secret')
  @ApiOperation({ summary: 'Rotate the signing secret (24h dual-secret window)' })
  async rotateSecret(@Req() req: any, @Param('id') id: string) {
    return this.endpointService.rotateSecret({
      organizationId: req.organizationId,
      endpointId: id,
      rotatedBy: req.userId,
    });
  }
}
```

---

## 20. Controller & DTO Layer — Delivery Logs API

```typescript
// src/webhook-delivery/controllers/webhook-delivery.controller.ts

@Controller('admin/webhooks/:endpointId/deliveries')
@ApiTags('Webhooks')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.OWNER)
export class WebhookDeliveryController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'List delivery logs for an endpoint' })
  async list(
    @Req() req: any,
    @Param('endpointId') endpointId: string,
    @Query('status') status?: string,
    @Query('eventType') eventType?: string,
    @Query('limit') limit: number = 50,
    @Query('offset') offset: number = 0,
  ) {
    // Verify endpoint belongs to this org
    await this.verifyEndpointOwnership(endpointId, req.organizationId);

    const where: any = { endpointId };
    if (status) where.status = status;
    if (eventType) where.eventType = eventType;

    const [data, total] = await Promise.all([
      this.prisma.db.webhookDelivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: Math.min(limit, 100),
        skip: offset,
        select: {
          id: true,
          eventId: true,
          eventType: true,
          status: true,
          attemptCount: true,
          httpStatus: true,
          responseTimeMs: true,
          errorMessage: true,
          lastAttemptAt: true,
          nextRetryAt: true,
          completedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.db.webhookDelivery.count({ where }),
    ]);

    return { data, total, limit, offset, hasMore: offset + limit < total };
  }

  @Get(':deliveryId')
  @ApiOperation({ summary: 'Get delivery details including all attempts' })
  async getDelivery(
    @Req() req: any,
    @Param('endpointId') endpointId: string,
    @Param('deliveryId') deliveryId: string,
  ) {
    await this.verifyEndpointOwnership(endpointId, req.organizationId);

    const delivery = await this.prisma.db.webhookDelivery.findFirst({
      where: { id: deliveryId, endpointId },
    });
    if (!delivery) throw new NotFoundException('Delivery not found.');

    const attempts = await this.prisma.db.webhookDeliveryAttempt.findMany({
      where: { deliveryId },
      orderBy: { attemptNumber: 'asc' },
    });

    return { ...delivery, attempts };
  }

  @Post('replay')
  @ApiOperation({ summary: 'Replay failed deliveries' })
  async replay(
    @Req() req: any,
    @Param('endpointId') endpointId: string,
    @Body() dto: { deliveryIds: string[] },
  ) {
    return this.endpointService.replayDeliveries({
      organizationId: req.organizationId,
      endpointId,
      deliveryIds: dto.deliveryIds,
      replayedBy: req.userId,
    });
  }

  private async verifyEndpointOwnership(endpointId: string, organizationId: string) {
    const endpoint = await this.prisma.db.webhookEndpoint.findFirst({
      where: { id: endpointId, organizationId },
    });
    if (!endpoint) throw new NotFoundException('Webhook endpoint not found.');
  }
}
```

---

## 21. Frontend — Webhook Settings Page

```typescript
// src/pages/settings/webhooks/WebhookSettingsPage.tsx

import React, { useState } from 'react';
import {
  Card, Table, Button, Modal, Form, Input, Select, Tag, Space,
  Typography, Alert, Popconfirm, Badge, Drawer, Descriptions, message,
  Tooltip,
} from 'antd';
import {
  PlusOutlined, DeleteOutlined, PlayCircleOutlined, PauseCircleOutlined,
  SyncOutlined, KeyOutlined, ApiOutlined, CopyOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { webhookApi } from '../../../api/webhook.api';

const { Text, Paragraph } = Typography;

export const WebhookSettingsPage: React.FC = () => {
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [form] = Form.useForm();
  const queryClient = useQueryClient();

  const { data: endpoints = [], isLoading } = useQuery({
    queryKey: ['webhook-endpoints'],
    queryFn: webhookApi.listEndpoints,
  });

  const { data: catalog } = useQuery({
    queryKey: ['webhook-events'],
    queryFn: webhookApi.getEventCatalog,
  });

  const createMutation = useMutation({
    mutationFn: webhookApi.createEndpoint,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['webhook-endpoints'] });
      setIsCreateOpen(false);
      form.resetFields();
      setNewSecret(data.signingSecret);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: webhookApi.deleteEndpoint,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['webhook-endpoints'] }),
  });

  const testMutation = useMutation({
    mutationFn: webhookApi.testEndpoint,
    onSuccess: (result) => {
      if (result.status === 'delivered') {
        message.success(`Test delivered! HTTP ${result.httpStatus} in ${result.responseTimeMs}ms`);
      } else {
        message.error(`Test failed! ${result.httpStatus ? `HTTP ${result.httpStatus}` : 'Connection error'}`);
      }
    },
  });

  const statusTag = (status: string, failureCount: number) => {
    switch (status) {
      case 'ACTIVE':
        return failureCount > 0
          ? <Badge count={failureCount} size="small"><Tag color="green">Active</Tag></Badge>
          : <Tag color="green">Active</Tag>;
      case 'DISABLED':
        return <Tag color="default">Disabled</Tag>;
      case 'AUTO_DISABLED':
        return <Tag color="red">Auto-Disabled</Tag>;
      default:
        return <Tag>{status}</Tag>;
    }
  };

  const columns = [
    {
      title: 'URL',
      dataIndex: 'url',
      key: 'url',
      render: (url: string) => (
        <Tooltip title={url}>
          <Text code style={{ maxWidth: 300, display: 'inline-block' }} ellipsis>
            {url}
          </Text>
        </Tooltip>
      ),
    },
    {
      title: 'Events',
      dataIndex: 'events',
      key: 'events',
      render: (events: string[]) => (
        <Space wrap>
          {events.slice(0, 3).map((e) => <Tag key={e}>{e}</Tag>)}
          {events.length > 3 && <Tag>+{events.length - 3} more</Tag>}
        </Space>
      ),
    },
    {
      title: 'Status',
      key: 'status',
      render: (_: any, r: any) => statusTag(r.status, r.failureCount),
    },
    {
      title: 'Secret',
      dataIndex: 'signingSecretHint',
      render: (hint: string) => <Text type="secondary">{hint}</Text>,
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_: any, record: any) => (
        <Space>
          <Tooltip title="Send test event">
            <Button
              type="text"
              icon={<PlayCircleOutlined />}
              onClick={() => testMutation.mutate(record.id)}
              loading={testMutation.isPending}
            />
          </Tooltip>
          <Popconfirm
            title="Delete this webhook endpoint?"
            onConfirm={() => deleteMutation.mutate(record.id)}
          >
            <Button type="text" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <Card
        title={<Space><ApiOutlined /> Webhook Endpoints</Space>}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setIsCreateOpen(true)}>
            Add Endpoint
          </Button>
        }
      >
        <Table columns={columns} dataSource={endpoints} rowKey="id" loading={isLoading} pagination={false} />
      </Card>

      {/* Secret reveal modal */}
      <Modal
        title="Signing Secret — Save This Now"
        open={!!newSecret}
        onOk={() => setNewSecret(null)}
        onCancel={() => setNewSecret(null)}
        cancelButtonProps={{ style: { display: 'none' } }}
      >
        <Alert
          type="warning"
          message="This secret will only be shown once. Save it securely."
          style={{ marginBottom: 16 }}
        />
        <Input.Group compact>
          <Input value={newSecret!} readOnly style={{ width: 'calc(100% - 40px)' }} />
          <Button
            icon={<CopyOutlined />}
            onClick={() => {
              navigator.clipboard.writeText(newSecret!);
              message.success('Copied!');
            }}
          />
        </Input.Group>
      </Modal>

      {/* Create modal */}
      <Modal
        title="Add Webhook Endpoint"
        open={isCreateOpen}
        onCancel={() => setIsCreateOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createMutation.isPending}
        width={600}
      >
        <Form form={form} layout="vertical" onFinish={(v) => createMutation.mutate(v)}>
          <Form.Item name="url" label="Endpoint URL" rules={[{ required: true }]}>
            <Input placeholder="https://api.yourapp.com/webhooks/mcp" />
          </Form.Item>
          <Form.Item name="events" label="Events" rules={[{ required: true }]}>
            <Select
              mode="multiple"
              placeholder="Select event types"
              options={catalog?.events?.map((e: any) => ({
                label: `${e.type} — ${e.description}`,
                value: e.type,
              }))}
            />
          </Form.Item>
          <Form.Item name="description" label="Description (optional)">
            <Input placeholder="Production webhook for tool events" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};
```

---

## 22. Frontend — Delivery Log Viewer

```typescript
// src/pages/settings/webhooks/DeliveryLogPage.tsx

import React, { useState } from 'react';
import {
  Card, Table, Tag, Button, Drawer, Descriptions, Typography, Space,
  Select, Timeline,
} from 'antd';
import { ReloadOutlined, EyeOutlined } from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { webhookApi } from '../../../api/webhook.api';
import dayjs from 'dayjs';

const { Text } = Typography;

export const DeliveryLogPage: React.FC<{ endpointId: string }> = ({ endpointId }) => {
  const [selectedDelivery, setSelectedDelivery] = useState<any>(null);
  const [statusFilter, setStatusFilter] = useState<string>();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['webhook-deliveries', endpointId, statusFilter],
    queryFn: () => webhookApi.listDeliveries(endpointId, { status: statusFilter }),
  });

  const { data: deliveryDetail } = useQuery({
    queryKey: ['webhook-delivery', selectedDelivery?.id],
    queryFn: () => webhookApi.getDelivery(endpointId, selectedDelivery.id),
    enabled: !!selectedDelivery,
  });

  const replayMutation = useMutation({
    mutationFn: (ids: string[]) => webhookApi.replayDeliveries(endpointId, ids),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['webhook-deliveries'] }),
  });

  const statusTag = (status: string) => {
    const map: Record<string, { color: string; label: string }> = {
      PENDING: { color: 'default', label: 'Pending' },
      DELIVERING: { color: 'processing', label: 'Delivering' },
      DELIVERED: { color: 'success', label: 'Delivered' },
      RETRYING: { color: 'warning', label: 'Retrying' },
      FAILED: { color: 'error', label: 'Failed' },
    };
    const { color, label } = map[status] || { color: 'default', label: status };
    return <Tag color={color}>{label}</Tag>;
  };

  return (
    <Card
      title="Delivery Log"
      extra={
        <Space>
          <Select
            placeholder="Filter by status"
            allowClear
            onChange={setStatusFilter}
            options={[
              { label: 'Delivered', value: 'DELIVERED' },
              { label: 'Failed', value: 'FAILED' },
              { label: 'Retrying', value: 'RETRYING' },
              { label: 'Pending', value: 'PENDING' },
            ]}
            style={{ width: 160 }}
          />
        </Space>
      }
    >
      <Table
        dataSource={data?.data || []}
        rowKey="id"
        loading={isLoading}
        pagination={{ total: data?.total, pageSize: 50 }}
        columns={[
          {
            title: 'Event',
            dataIndex: 'eventType',
            render: (type: string) => <Tag>{type}</Tag>,
          },
          {
            title: 'Status',
            dataIndex: 'status',
            render: statusTag,
          },
          {
            title: 'HTTP',
            dataIndex: 'httpStatus',
            render: (s: number | null) =>
              s ? <Text type={s < 300 ? 'success' : 'danger'}>{s}</Text> : <Text type="secondary">—</Text>,
          },
          {
            title: 'Duration',
            dataIndex: 'responseTimeMs',
            render: (ms: number | null) => ms ? `${ms}ms` : '—',
          },
          {
            title: 'Attempts',
            dataIndex: 'attemptCount',
          },
          {
            title: 'Time',
            dataIndex: 'createdAt',
            render: (d: string) => dayjs(d).format('MMM D, HH:mm:ss'),
          },
          {
            title: 'Actions',
            render: (_: any, record: any) => (
              <Space>
                <Button type="text" icon={<EyeOutlined />} onClick={() => setSelectedDelivery(record)} />
                {record.status === 'FAILED' && (
                  <Button
                    type="text"
                    icon={<ReloadOutlined />}
                    onClick={() => replayMutation.mutate([record.id])}
                  >
                    Retry
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />

      {/* Detail drawer */}
      <Drawer
        title="Delivery Details"
        open={!!selectedDelivery}
        onClose={() => setSelectedDelivery(null)}
        width={600}
      >
        {deliveryDetail && (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Event ID">{deliveryDetail.eventId}</Descriptions.Item>
              <Descriptions.Item label="Event Type">{deliveryDetail.eventType}</Descriptions.Item>
              <Descriptions.Item label="Status">{statusTag(deliveryDetail.status)}</Descriptions.Item>
              <Descriptions.Item label="Attempts">{deliveryDetail.attemptCount}</Descriptions.Item>
            </Descriptions>

            <Typography.Title level={5} style={{ marginTop: 24 }}>Payload</Typography.Title>
            <pre style={{ background: '#f5f5f5', padding: 12, borderRadius: 4, overflow: 'auto', maxHeight: 200 }}>
              {JSON.stringify(deliveryDetail.payload, null, 2)}
            </pre>

            <Typography.Title level={5} style={{ marginTop: 24 }}>Attempt History</Typography.Title>
            <Timeline
              items={deliveryDetail.attempts?.map((a: any) => ({
                color: a.httpStatus && a.httpStatus < 300 ? 'green' : 'red',
                children: (
                  <div>
                    <Text strong>Attempt {a.attemptNumber}</Text> — {dayjs(a.attemptedAt).format('HH:mm:ss')}
                    <br />
                    {a.httpStatus
                      ? <Text type={a.httpStatus < 300 ? 'success' : 'danger'}>HTTP {a.httpStatus}</Text>
                      : <Text type="danger">{a.errorMessage}</Text>
                    }
                    {a.responseTimeMs && <Text type="secondary"> ({a.responseTimeMs}ms)</Text>}
                    {a.responseBody && (
                      <pre style={{ fontSize: 11, maxHeight: 80, overflow: 'auto' }}>{a.responseBody}</pre>
                    )}
                  </div>
                ),
              }))}
            />
          </>
        )}
      </Drawer>
    </Card>
  );
};
```

---

## 23. Platform Admin — Webhook Overview

```typescript
// src/webhook-delivery/controllers/platform-webhook.controller.ts

@Controller('platform/webhooks')
@ApiTags('Platform Admin')
@UseGuards(PlatformAdminGuard)
export class PlatformWebhookController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('stats')
  @ApiOperation({ summary: 'Platform-wide webhook delivery statistics' })
  async stats() {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [totalEndpoints, activeEndpoints, disabledEndpoints, deliveries24h, failed24h] =
      await Promise.all([
        this.prisma.db.webhookEndpoint.count(),
        this.prisma.db.webhookEndpoint.count({ where: { status: 'ACTIVE' } }),
        this.prisma.db.webhookEndpoint.count({ where: { status: { in: ['DISABLED', 'AUTO_DISABLED'] } } }),
        this.prisma.db.webhookDelivery.count({ where: { createdAt: { gte: oneDayAgo } } }),
        this.prisma.db.webhookDelivery.count({
          where: { status: 'FAILED', createdAt: { gte: oneDayAgo } },
        }),
      ]);

    return {
      totalEndpoints,
      activeEndpoints,
      disabledEndpoints,
      deliveries24h,
      failed24h,
      successRate: deliveries24h > 0
        ? `${((deliveries24h - failed24h) / deliveries24h * 100).toFixed(1)}%`
        : '100%',
    };
  }

  @Get('auto-disabled')
  @ApiOperation({ summary: 'List all auto-disabled endpoints across tenants' })
  async autoDisabled() {
    return this.prisma.db.webhookEndpoint.findMany({
      where: { status: 'AUTO_DISABLED' },
      select: {
        id: true,
        organizationId: true,
        url: true,
        failureCount: true,
        disabledAt: true,
        disabledReason: true,
      },
      orderBy: { disabledAt: 'desc' },
    });
  }
}
```

---

## 24. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  THIS MODULE LISTENS TO EVERY OTHER MODULE'S EVENTS                │
│                                                                      │
│  Auth Module 2:                                                      │
│  ├─ api_key.created, api_key.revoked → outbound events             │
│  └─ API key customers = primary webhook consumers                   │
│                                                                      │
│  MT Module 5 (Feature Flags & Quotas):                              │
│  ├─ FeatureFlag.WEBHOOKS: STARTER+ (FREE cannot use)               │
│  ├─ WEBHOOK_DELIVERIES_PER_HOUR quota enforced per dispatch         │
│  └─ Quota exhaustion → events dropped (logged, not queued)          │
│                                                                      │
│  Tenant Provisioning:                                                │
│  ├─ org.created → not exposed (org just created, no endpoint yet)  │
│  ├─ member.* → exposed events                                      │
│  └─ WebhookService stub → THIS module provides it                  │
│                                                                      │
│  Billing Modules:                                                    │
│  ├─ subscription.*, invoice.*, payment.* → exposed events          │
│  └─ These let customers sync billing state to their own systems    │
│                                                                      │
│  Core Value (Tools):                                                 │
│  ├─ tool.created, tool.executed, tool.published → exposed          │
│  └─ Most valuable events for M2M/API customers                     │
│                                                                      │
│  Network Security:                                                   │
│  ├─ security.suspicious_login → exposed (admin awareness)          │
│  ├─ security.ip_blocked → exposed                                  │
│  └─ Webhook URL validation blocks private/internal IPs (SSRF)      │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ webhook_config.* events → audited (endpoint CRUD, rotation)    │
│  └─ Delivery logs are NOT in audit log (separate retention)        │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ AppHttpModule → outbound HTTP client used for delivery         │
│  └─ GlobalExceptionFilter → formats errors in webhook APIs         │
│                                                                      │
│  Email & Notification:                                               │
│  ├─ webhook-endpoint-failing template (at 10, 25 failures)         │
│  ├─ webhook-endpoint-disabled template (at 50 failures)            │
│  └─ These notify admins about webhook health                       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 25. NestJS Module Architecture

```
src/webhook-delivery/
├── webhook-delivery.module.ts
├── constants/
│   └── webhook-events.ts                # Event catalog + category list
├── controllers/
│   ├── webhook-endpoint.controller.ts   # Endpoint CRUD + test + rotate
│   ├── webhook-delivery.controller.ts   # Delivery logs + replay
│   └── platform-webhook.controller.ts   # Platform admin stats
├── services/
│   ├── webhook-endpoint.service.ts      # Endpoint registration + management
│   ├── webhook-dispatch.service.ts      # Event listener + fan-out + enqueue
│   ├── webhook-signing.service.ts       # HMAC-SHA256 + AES-256-GCM encryption
│   └── webhook-cleanup.service.ts       # Purge old deliveries + expired secrets
├── processors/
│   └── webhook-delivery.processor.ts    # BullMQ worker: HTTP POST + retry
└── dto/
    └── webhook.dto.ts                   # CreateEndpointDto, UpdateEndpointDto
```

```typescript
// src/webhook-delivery/webhook-delivery.module.ts

import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { HttpModule } from '@nestjs/axios';

import { WebhookEndpointService } from './services/webhook-endpoint.service';
import { WebhookDispatchService } from './services/webhook-dispatch.service';
import { WebhookSigningService } from './services/webhook-signing.service';
import { WebhookCleanupService } from './services/webhook-cleanup.service';
import { WebhookDeliveryProcessor } from './processors/webhook-delivery.processor';
import { WebhookEndpointController } from './controllers/webhook-endpoint.controller';
import { WebhookDeliveryController } from './controllers/webhook-delivery.controller';
import { PlatformWebhookController } from './controllers/platform-webhook.controller';

@Module({
  imports: [
    BullModule.registerQueue({ name: 'webhook-delivery' }),
    HttpModule.register({
      timeout: 30_000,
      maxRedirects: 0,
      headers: { 'User-Agent': 'MCP-Server/1.0.0' },
    }),
  ],
  controllers: [
    WebhookEndpointController,
    WebhookDeliveryController,
    PlatformWebhookController,
  ],
  providers: [
    WebhookEndpointService,
    WebhookDispatchService,
    WebhookSigningService,
    WebhookCleanupService,
    WebhookDeliveryProcessor,
  ],
  exports: [WebhookEndpointService],
})
export class WebhookDeliveryModule {}
```

---

## 26. Testing Strategy

```
UNIT TESTS (~35 tests):

WebhookSigningService:
├─ generateSecret: produces whsec_... format, 32+ chars
├─ sign: produces sha256=... format
├─ sign: timestamp.payload is the signed content
├─ encrypt/decrypt: roundtrip produces original secret
├─ decrypt: wrong key → throws

WebhookEndpointService:
├─ createEndpoint: valid URL + events → creates + returns raw secret
├─ createEndpoint: HTTP URL → rejects (HTTPS required)
├─ createEndpoint: localhost → rejects (SSRF prevention)
├─ createEndpoint: private IP → rejects
├─ createEndpoint: unknown event type → rejects
├─ createEndpoint: wildcard "tool.*" → accepted
├─ createEndpoint: 11th endpoint → rejects (limit 10)
├─ createEndpoint: duplicate URL → ConflictException
├─ createEndpoint: feature not enabled → ForbiddenException
├─ updateEndpoint: changes URL and events
├─ deleteEndpoint: removes endpoint and cascades deliveries
├─ setStatus: ACTIVE resets failureCount to 0
├─ getMatchingEndpoints: exact match
├─ getMatchingEndpoints: wildcard match
├─ getMatchingEndpoints: no match → empty array
├─ getMatchingEndpoints: disabled endpoints excluded

WebhookDispatchService:
├─ dispatch: event with matching endpoint → enqueues job
├─ dispatch: event with no matching endpoint → no job
├─ dispatch: quota exceeded → drops event (logged)
├─ dispatch: no organizationId → no dispatch
├─ sanitizePayload: removes internal fields (_prefixed, organizationId)

WebhookDeliveryProcessor:
├─ process: 200 response → DELIVERED, failureCount reset
├─ process: 500 response → RETRYING, retry enqueued
├─ process: timeout → RETRYING, retry enqueued
├─ process: ECONNREFUSED → RETRYING
├─ process: attempt 7 failure → FAILED, failureCount++
├─ process: failureCount 50 → endpoint AUTO_DISABLED
├─ process: failureCount 10 → notification emitted
├─ getRetryDelay: correct delays (1m, 5m, 30m, 2h, 8h, 24h)

matchesEventFilter:
├─ exact match: "tool.executed" matches ["tool.executed"]
├─ wildcard: "tool.executed" matches ["tool.*"]
├─ global wildcard: "tool.executed" matches ["*"]
├─ no match: "tool.executed" does not match ["member.*"]

INTEGRATION TESTS (~10 tests):
├─ Full pipeline: emit event → dispatch → enqueue → deliver (mock HTTP)
├─ Endpoint CRUD: create, list, update, delete via API
├─ Secret rotation: dual-secret window, old secret valid for 24h
├─ Test event: synchronous delivery and response
├─ Event replay: re-enqueue failed delivery
├─ Auto-disable: 50 failures → endpoint disabled, notification sent
├─ Quota enforcement: exceed limit → events dropped
├─ Feature gate: FREE plan → webhook APIs return 403
├─ Delivery log: list, filter by status, get detail with attempts
├─ SSRF prevention: private IPs rejected on create

E2E TESTS (~5 tests):
├─ Full bootstrap: WebhookDeliveryModule loads, BullMQ queue registered
├─ Create endpoint → emit tool.executed → delivery recorded
├─ Create endpoint → send test event → verify response
├─ Delivery retry: mock failing endpoint → 7 attempts → FAILED
├─ Platform admin: stats endpoint returns correct counts
```

---

## 27. Security Considerations

```
SECURITY CHECKLIST:

□ SSRF Prevention:
│  ├─ Webhook URLs must use HTTPS (no HTTP)
│  ├─ Localhost, 127.0.0.1, ::1 blocked
│  ├─ Private IP ranges blocked (10.x, 172.16-31.x, 192.168.x)
│  ├─ .local domains blocked
│  ├─ No redirect following (maxRedirects: 0)
│  └─ DNS rebinding: resolve hostname before connecting (future hardening)

□ Signing secrets:
│  ├─ Encrypted at rest (AES-256-GCM, key from WEBHOOK_ENCRYPTION_KEY env)
│  ├─ Shown once at creation (like API keys)
│  ├─ Not included in list/get responses (only hint)
│  └─ Rotation: dual-secret window (24h)

□ Payload security:
│  ├─ Internal fields stripped (organizationId, actorId, _prefixed)
│  ├─ No PII in payloads (email shown only in member events — by design)
│  ├─ Response body truncated to 1 KB (don't store customer data)
│  └─ Payload JSON.stringify prevents injection

□ Timing attacks:
│  ├─ Customer must use constant-time comparison for signature verification
│  ├─ Documented with crypto.timingSafeEqual() example
│  └─ Our signing uses standard createHmac (no timing leak on our side)

□ Replay attacks:
│  ├─ Timestamp in signature: customers should reject >5 min old
│  ├─ Event ID for idempotency: customers should dedup by X-Webhook-Id
│  └─ Both documented in customer verification guide

□ Denial of service:
│  ├─ Max 10 endpoints per org (prevent fan-out bomb)
│  ├─ Per-plan delivery quotas (500/5K/50K per hour)
│  ├─ 30s timeout per delivery (prevent slow-loris tying up workers)
│  └─ 20 concurrent workers (bounded resource usage)

□ Access control:
│  ├─ Endpoint CRUD: ADMIN and OWNER only
│  ├─ Delivery logs: ADMIN and OWNER only (contain event payloads)
│  ├─ Platform admin: separate guard
│  └─ Feature gate: STARTER+ only (FREE plan cannot create endpoints)
```

---

## 28. Observability & Metrics

```
PROMETHEUS COUNTERS:
├─ webhook_events_dispatched_total{event_type}    — events routed to endpoints
├─ webhook_deliveries_total{status}               — delivery outcomes
│  status: "delivered", "failed", "retrying"
├─ webhook_delivery_attempts_total{attempt}       — per-attempt number
├─ webhook_endpoints_auto_disabled_total          — auto-disable events
├─ webhook_quota_exceeded_total{org_plan}          — quota drops
├─ webhook_ssrf_blocked_total                     — blocked private IP URLs

HISTOGRAMS:
├─ webhook_delivery_duration_seconds{event_type}  — HTTP round-trip time
├─ webhook_dispatch_duration_seconds              — event → enqueue time
├─ webhook_queue_wait_seconds                     — time in queue before processing

GAUGES:
├─ webhook_queue_depth                            — current queue size
├─ webhook_active_endpoints                       — total active endpoints
├─ webhook_endpoints_by_status{status}            — active / disabled / auto-disabled

ALERTS:
├─ webhook_queue_depth > 5000 → warn (processing falling behind)
├─ webhook_delivery_duration_seconds p99 > 25s → warn (endpoints slow)
├─ webhook_endpoints_auto_disabled_total rate > 5/hour → alert
├─ webhook_deliveries_total{status="failed"} rate > 100/hour → alert
└─ webhook_queue_depth > 50000 → critical (need to scale workers)
```

---

## 29. Execution Order

### Phase P1 — Schema & Core Services (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma schema: WebhookEndpoint, WebhookDelivery, WebhookDeliveryAttempt + enums | 2.5h | — |
| P1.2 | WebhookSigningService (generate, sign, encrypt, decrypt) | 2h | — |
| P1.3 | Event type catalog (constants, categories, wildcard matching) | 1.5h | — |
| P1.4 | WebhookEndpointService (CRUD, validation, SSRF prevention, feature gate) | 3.5h | P1.1, P1.2 |
| P1.5 | Unit tests: signing service, endpoint service, event matching | 3h | P1.2-P1.4 |

### Phase P2 — Dispatch & Delivery (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | WebhookDispatchService (event listeners, fan-out, quota check, enqueue) | 3h | P1.3, P1.4 |
| P2.2 | WebhookDeliveryProcessor (HTTP POST, signature, retry, attempt logging) | 4h | P1.2 |
| P2.3 | Auto-disable logic (failure counting, notifications at 10/25/50) | 1.5h | P2.2 |
| P2.4 | Secret rotation (dual-secret window, previous secret expiry) | 1.5h | P1.2, P1.4 |
| P2.5 | Unit tests: dispatch, delivery processor, auto-disable, retry delays | 3h | P2.1-P2.4 |

### Phase P3 — API Layer (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | DTOs: CreateEndpointDto, UpdateEndpointDto | 0.5h | — |
| P3.2 | WebhookEndpointController (CRUD, test, rotate, enable/disable) | 2h | P1.4 |
| P3.3 | WebhookDeliveryController (list, detail, replay) | 2h | P2.2 |
| P3.4 | PlatformWebhookController (stats, auto-disabled list) | 1h | P2.3 |
| P3.5 | WebhookDeliveryModule definition (wire everything) | 0.5h | All |

### Phase P4 — Background Jobs & Cleanup (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | BullMQ queue registration + worker concurrency config | 0.5h | P2.2 |
| P4.2 | WebhookCleanupService (purge old deliveries, expired secrets) | 1.5h | P1.1 |
| P4.3 | Cron: daily cleanup job | 0.5h | P4.2 |

### Phase P5 — Frontend (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | webhookApi client (endpoints CRUD, deliveries, test, rotate, replay) | 1h | P3.2-P3.3 |
| P5.2 | WebhookSettingsPage (endpoint list, create modal, secret reveal, test) | 3.5h | P5.1 |
| P5.3 | DeliveryLogPage (table, filters, detail drawer with attempt timeline) | 3h | P5.1 |
| P5.4 | Platform admin webhook overview page | 1h | P5.1 |

### Phase P6 — Integration & E2E Testing (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | Integration tests: full pipeline, SSRF, quota, feature gate, auto-disable | 3.5h | All |
| P6.2 | E2E tests: bootstrap, create→emit→deliver, test event, retry chain | 2.5h | All |
| P6.3 | Customer verification docs (code examples in Node, Python, Go) | 1.5h | — |

### Total Estimated Effort: ~54 hours (~7 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/event-emitter` | `^2.x` | Listen to domain events from all modules | ✅ |
| `@nestjs/bullmq` | `^10.x` | Delivery queue (reliable, persistent) | ✅ |
| `bullmq` | `^5.x` | Queue implementation | ✅ |
| `@nestjs/axios` | `^3.x` | Outbound HTTP client for delivery | ✅ (API Gateway) |
| `@nestjs/swagger` | `^8.x` | API documentation | ✅ (API Gateway) |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `dayjs` | `^1.x` | Date formatting | ✅ |
| `crypto` | (built-in) | HMAC-SHA256 + AES-256-GCM | ✅ (Node.js) |

New npm dependencies: **0** — everything is already installed or built-in.

---

> **This module completes the integration story.** Without outbound webhooks, customers can only poll our API. With them, they get real-time event notifications delivered to their servers, signed for authenticity, retried on failure, and logged for debugging. It's the last piece needed for customers to build real automations on our MCP platform.

> **This is the opposite of Billing Module 4.** That module handles INBOUND webhooks (Stripe → us). This module handles OUTBOUND webhooks (us → customers). Same concept, opposite direction, completely separate implementation. The signing is mirrored: there, Stripe signs and we verify; here, we sign and the customer verifies.

> **Zero new dependencies.** Every library needed — BullMQ, event-emitter, axios, crypto — is already installed from prior modules. The only new env var is `WEBHOOK_ENCRYPTION_KEY` (AES-256 key for encrypting signing secrets at rest).
