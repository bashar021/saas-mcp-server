# Email & Notification System — The Outbound Communication Layer

## Execution amendment — 2026-10-26

- **Plan ID / stage:** EMAIL / D; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** JOBS, AUTH. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own provider adapters, required transactional mail and delivery suppression.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Initial auth mail does not depend on the full Settings UI or preferences model. Optional marketing/notification preferences are later consumers.
- **Acceptance gate:** Required security mail remains deliverable when optional notices are disabled; bounce signatures and idempotent dispatch are tested.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress — backend email delivery slice added (2026-10-31). SMTP abstraction, encrypted transactional outbox payloads, backend-owned auth/invitation templates and token-safe auth integration exist. SMTP credentials/domain validation, provider delivery/replay, suppression/bounce handling, and delivery operations remain open. Frontend notification center and preferences are outside this backend task.
> **Last updated**: 2026-10-26
> **Scope**: The centralized outbound communication infrastructure that ALL modules use to send transactional emails, in-app notifications, and operational alerts. Covers: `EmailModule` (driver-based provider abstraction: Resend for dev/MVP, AWS SES for production, Console for tests), `EmailService` (high-level send with template rendering, preference checking, deduplication, and audit logging), `NotificationService` (multi-channel dispatcher: email + in-app, with user preference enforcement and multi-recipient support), Email Template System (React Email `@react-email/components` for type-safe, responsive HTML emails — 28 templates across 7 categories), `EmailProcessor` (BullMQ worker for `email` queue, extends BaseProcessor), `BillingNotificationProcessor` (BullMQ worker for `billing-notifications` queue), `BreachNotificationProcessor` (BullMQ worker for `breach-notification` queue, CRITICAL priority), `NotificationEventListener` (@OnEvent listeners mapping 15+ domain events to email/notification jobs), In-App Notification System (`Notification` Prisma model, `NotificationService`, SSE push to connected clients, read/unread state), Notification Center (React bell icon with badge, dropdown panel, mark-as-read), email deliverability infrastructure (SPF, DKIM, DMARC), bounce/complaint handling (webhook from provider → suppress list), and notification-specific Prometheus metrics. This module provides the communication runtime that 12+ modules reference but none implement.  
> **NOT to be confused with**: Individual module business logic that decides WHEN to notify. Those modules emit domain events and define notification triggers. This module defines HOW — the rendering, delivery, preference enforcement, retry, and observability layer beneath all outbound communication.  
> **Depends on**: JOBS, AUTH; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: Auth (verification, magic link, password reset, MFA), Multi-Tenancy (member invited/removed/role changed), Billing (trial reminders, payment failed, receipts, subscription changes), Compliance (DSAR fulfilled, breach notification), IP Security (suspicious login, new device), Webhook Outbound (endpoint disabled), Onboarding (welcome email), Config/Quotas (quota warning), Platform Admin (maintenance alerts)  
> **Tech stack**: Resend@^4.x (dev/MVP) · @aws-sdk/client-ses@^3.x + @aws-sdk/client-sesv2@^3.x (production) · @react-email/components@^0.0.x · @react-email/render@^1.x · BullMQ 5.x (3 queues) · Server-Sent Events (in-app push) · Prisma 6 · React 19 · Ant Design 5

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Event to Inbox](#2-architecture-overview--event-to-inbox)
3. [Design Decisions — Providers, Templates, Channels](#3-design-decisions--providers-templates-channels)
4. [EmailModule — The Global Notification Layer](#4-emailmodule--the-global-notification-layer)
5. [Email Provider Abstraction — Driver Pattern](#5-email-provider-abstraction--driver-pattern)
6. [ResendEmailDriver — Dev & MVP](#6-resendemaildriver--dev--mvp)
7. [SES Email Driver — Production at Scale](#7-ses-email-driver--production-at-scale)
8. [Email Template System — React Email](#8-email-template-system--react-email)
9. [Complete Template Registry — All 28 Templates](#9-complete-template-registry--all-28-templates)
10. [Template Design — Base Layout & Shared Components](#10-template-design--base-layout--shared-components)
11. [EmailService — Send with Preferences & Dedup](#11-emailservice--send-with-preferences--dedup)
12. [NotificationService — Multi-Channel Dispatch](#12-notificationservice--multi-channel-dispatch)
13. [EmailProcessor — BullMQ Worker](#13-emailprocessor--bullmq-worker)
14. [BillingNotificationProcessor](#14-billingnotificationprocessor)
15. [BreachNotificationProcessor](#15-breachnotificationprocessor)
16. [NotificationEventListener — Domain Event to Email Job Mapping](#16-notificationeventlistener--domain-event-to-email-job-mapping)
17. [In-App Notification System — Prisma Model & Service](#17-in-app-notification-system--prisma-model--service)
18. [In-App Notification Delivery — SSE Push](#18-in-app-notification-delivery--sse-push)
19. [Notification Center — Frontend Components](#19-notification-center--frontend-components)
20. [Notification Preferences — Frontend Integration](#20-notification-preferences--frontend-integration)
21. [Email Deliverability — SPF, DKIM, DMARC](#21-email-deliverability--spf-dkim-dmarc)
22. [Bounce & Complaint Handling](#22-bounce--complaint-handling)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [API Endpoints](#25-api-endpoints)
26. [Prometheus Metrics — Email & Notification Observability](#26-prometheus-metrics--email--notification-observability)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 28 EMAIL TYPES ACROSS 12 MODULES, AND NO ONE OWNS THE SENDING:

AUTH MODULE says:              "this.emailService.sendVerificationEmail(...)"      — service undefined
                               "this.emailService.sendMagicLink(...)"             — method assumed
                               "this.emailService.sendPasswordReset(...)"         — template undefined

IMPLEMENTATION STRATEGY says:  "EmailService with Resend client"                  — SKETCH only (8 methods, no templates)
                               "this.templates.verification({ url })"             — templates object doesn't exist

MULTI-TENANCY says:            "member.invited → EmailQueue"                      — event→queue mapping undefined
                               "Role change notification"                         — mentioned, never built

BILLING PLAN says:             "billing-notifications queue: trial reminders"     — queue registered, processor undefined
                               "payment failure notices, receipt emails"           — no template, no processor

COMPLIANCE PLAN says:          "breach-notification processor"                    — queue registered, processor undefined
                               "DSAR fulfilled → email with signed S3 URL"       — notification logic undefined
                               "GDPR Art. 33/34: 72-hour breach notice"          — regulatory deadline, no implementation

SETTINGS PLAN says:            "NotificationPreferenceService.shouldNotify()"     — implemented, but nobody calls it
                               "15 preference fields across 6 categories"         — fields exist, not wired to sending

BACKGROUND JOBS says:          "email queue: concurrency 5, rate limit 10/sec"    — queue config defined
                               "email-provider circuit breaker: 5 failures/120s"  — circuit defined
                               "email:{to}:{template}:{hash} dedup key"          — dedup pattern defined
                               But: NO EmailProcessor, NO template rendering, NO provider client

ONBOARDING PLAN says:          "welcome email template — sent but points nowhere" — template assumed to exist

IP SECURITY PLAN says:         "Login from new country → email notification"      — notification logic undefined

API GATEWAY says:              "import { EmailModule } from './email/email.module'"— module imported but doesn't exist
```

### What Happens Without This Module

```
WITHOUT CENTRALIZED EMAIL & NOTIFICATION:
├─ 12 modules emit events that should trigger emails → events are emitted into the void
├─ 3 BullMQ queues (email, billing-notifications, breach-notification) have NO processors
├─ 28 email types mentioned across plans → 0 templates rendered
├─ NotificationPreferenceService exists but nobody calls shouldNotify()
├─ Users get no verification emails → can't complete registration
├─ Members get no invitation emails → team growth blocked
├─ Org owners get no payment failure alerts → subscriptions lapse silently
├─ Breach notifications don't send → GDPR Art. 33 violation (72h deadline)
├─ No in-app notifications → users must check every page manually
├─ No notification bell → zero real-time awareness of system events
└─ Security alerts (suspicious login, new device) → security events go unnoticed

WITH CENTRALIZED EMAIL & NOTIFICATION:
├─ ONE EmailModule with driver-based provider abstraction (Resend/SES/Console)
├─ ONE NotificationService with preference checking + multi-channel dispatch
├─ 28 React Email templates → type-safe, responsive, dark-mode ready
├─ 3 BullMQ processors → durable, retriable, rate-limited email delivery
├─ NotificationEventListener maps 15+ domain events → email jobs
├─ In-app Notification model + SSE push → real-time bell icon updates
├─ Dedup prevents duplicate emails on event retry
├─ Circuit breaker protects against provider outages
└─ Preference enforcement: forced-on for security, opt-out for others
```

### The Full Email Catalog

```
CATEGORY                    TEMPLATE                              TRIGGER EVENT                           PREFERENCE FIELD                   FORCED
─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
AUTH (5):
├─ email-verification       Registration complete                  auth.registered                         —                                  YES
├─ magic-link               Passwordless login requested           auth.magic_link_requested               —                                  YES
├─ password-reset           Password reset requested               auth.password_reset_requested           —                                  YES
├─ mfa-enabled              MFA turned on                          auth.mfa_enabled                        —                                  YES
├─ mfa-recovery-codes       Recovery codes regenerated             auth.mfa_recovery_regenerated           —                                  YES

SECURITY (5):
├─ suspicious-login         Login from unknown IP/device           security.suspicious_activity            emailOnSuspiciousLogin             YES (forced)
├─ new-device-login         First login from new device            auth.login_success (new device)         emailOnNewDevice                   no
├─ password-changed         Password was changed                   auth.password_changed                   emailOnPasswordChange              YES (forced)
├─ sessions-revoked         All sessions revoked                   auth.sessions_revoked_all               —                                  YES
├─ api-key-created          New API key created                    tool.api_key_created                    emailOnApiKeyCreated               no

TEAM (4):
├─ member-invited           Invitation sent                        member.invited                          —                                  YES (recipient is invitee)
├─ member-joined            New member accepted invite             member.joined                           emailOnMemberJoined                no
├─ member-removed           Member removed from org                member.removed                          emailOnMemberRemoved               no
├─ role-changed             Member role changed                    member.role_changed                     emailOnRoleChanged                 no

BILLING (7):
├─ trial-ending             Trial ends in 3 days                   (cron: trial-ending-reminders)          —                                  YES
├─ trial-ended              Trial has expired                      subscription.trial_ended                —                                  YES
├─ payment-failed           Payment attempt failed                 payment.failed                          emailOnPaymentFailed               no
├─ payment-succeeded        Payment processed                      payment.succeeded                       emailOnInvoicePaid                 no
├─ invoice-receipt          Invoice finalized                      billing.invoice_finalized               emailOnInvoicePaid                 no
├─ subscription-changed     Plan upgraded or downgraded            subscription.changed                    emailOnSubscriptionChange          no
├─ downgrade-scheduled      Downgrade scheduled at period end      subscription.downgrade_scheduled        emailOnSubscriptionChange          no

COMPLIANCE (3):
├─ dsar-fulfilled           DSAR data export ready                 dsar.fulfilled                          —                                  YES
├─ dsar-export-ready        Data portability export ready          data_export.completed                   —                                  YES
├─ breach-notification      Data breach notification               breach.reported                         —                                  YES (regulatory)

SYSTEM (4):
├─ welcome                  Account created                        auth.registered                         —                                  YES
├─ webhook-disabled         Webhook endpoint auto-disabled         webhook.endpoint_disabled               emailOnWebhookDisabled             no
├─ quota-warning            80%/100% of quota reached              quota.threshold_reached                 —                                  YES
├─ maintenance-alert        Scheduled maintenance window           (manual via Platform Admin)             emailMaintenanceAlerts             no

TOTAL: 28 templates
├─ 15 forced-on (security-critical or transactional, cannot be turned off)
└─ 13 preference-controlled (mapped to UserNotificationPreference fields)
```

---

## 2. Architecture Overview — Event to Inbox

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                     EMAIL & NOTIFICATION PIPELINE                                │
│                                                                                  │
│  DOMAIN EVENT                                                                    │
│  ┌───────────┐    ┌──────────────────────┐    ┌──────────────┐                  │
│  │ Module    │───►│ NotificationEvent    │───►│ BullMQ Queue │                  │
│  │ emits     │    │ Listener             │    │ email /      │                  │
│  │ event     │    │ (maps event→job)     │    │ billing-     │                  │
│  └───────────┘    └──────────────────────┘    │ notifications│                  │
│                         │                      │ / breach-    │                  │
│                         │ also:                │ notification │                  │
│                         ▼                      └──────┬───────┘                  │
│                   ┌──────────────┐                    │                           │
│                   │ In-App       │                    ▼                           │
│                   │ Notification │            ┌──────────────────┐               │
│                   │ (write to DB │            │  EmailProcessor  │               │
│                   │  + SSE push) │            │  (BullMQ worker) │               │
│                   └──────────────┘            └──────┬───────────┘               │
│                         │                            │                           │
│                         ▼                            ▼                           │
│                   ┌──────────────┐    ┌─────────────────────────┐               │
│                   │ SSE Channel  │    │  NotificationService    │               │
│                   │ (push to     │    │  ├─ Check preference    │               │
│                   │  browser)    │    │  ├─ Check dedup         │               │
│                   └──────┬───────┘    │  ├─ Render template     │               │
│                          │            │  └─ Send via driver     │               │
│                          ▼            └──────────┬──────────────┘               │
│                   ┌──────────────┐               │                              │
│                   │ 🔔 Bell Icon │               ▼                              │
│                   │ Notification │       ┌───────────────────┐                  │
│                   │ Center       │       │ Email Provider    │                  │
│                   └──────────────┘       │ Driver            │                  │
│                                          │ ├─ Resend (dev)   │                  │
│                                          │ ├─ SES (prod)     │                  │
│                                          │ └─ Console (test) │                  │
│                                          └──────┬────────────┘                  │
│                                                  │                              │
│                                                  ▼                              │
│                                          ┌──────────────┐                       │
│                                          │   📧 Inbox   │                       │
│                                          └──────────────┘                       │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### Request Flow — Member Invitation Email Example

```
ORG ADMIN                   API SERVER                    BULLMQ              EMAIL PROVIDER
─────────                   ──────────                    ──────              ──────────────
POST /api/v1/admin/invitations
{ email: "new@example.com", role: "MEMBER" }
       │
       ▼
  ┌────────────────────────────────────────────────────────────────────────────┐
  │ 1. InvitationService.create()                                             │
  │    ├─ Creates Invitation record in DB                                     │
  │    ├─ Generates invite token (crypto.randomBytes)                         │
  │    └─ Emits: eventEmitter.emit('member.invited', { ... })                │
  │                                                                           │
  │ 2. NotificationEventListener.onMemberInvited()                            │
  │    ├─ @OnEvent('member.invited')                                          │
  │    ├─ Builds email job payload:                                           │
  │    │   { template: 'member-invited', to: 'new@example.com',             │
  │    │     data: { orgName, inviteUrl, inviterName, role } }               │
  │    ├─ Also: creates in-app Notification for org OWNERs                   │
  │    │   "You invited new@example.com to join as MEMBER"                   │
  │    └─ Enqueues: emailQueue.add('send', payload) ─────────────────────────►│
  │                                                                           │ 3. EmailProcessor.process()
  │                                                                           │    ├─ Check dedup key
  │                                                                           │    │   email:new@example.com:member-invited:{hash}
  │                                                                           │    ├─ Render template: ReactEmail → HTML
  │                                                                           │    ├─ Check circuit breaker: email-provider
  │                                                                           │    └─ Send via driver ────────────────────────►│
  │                                                                           │                                                │ Resend/SES
  │                                                                           │                                                │ sends email
  │                                                                           │    ◄─ 200 OK { id: 'msg_xxx' } ───────────────│
  │                                                                           │    ├─ Record: email_send_total{template}++     │
  │                                                                           │    └─ Log: { to, template, messageId }         │
  └────────────────────────────────────────────────────────────────────────────┘
       │
       ▼
  200 OK { invitation: { id, email, role, status: 'PENDING' } }
```

---

## 3. Design Decisions — Providers, Templates, Channels

### Decision 1: Email Provider — Resend (dev) + SES (prod)

```
OPTION A: Resend (CHOSEN for dev/MVP)
├─ Pros:
│  ├─ Best DX — npm package, TypeScript-native, React Email integration
│  ├─ Free tier: 3,000 emails/month (enough for early product)
│  ├─ Built-in analytics: opens, clicks, bounces
│  ├─ Webhook for delivery events
│  ├─ Instant setup — no domain warm-up needed for low volume
│  └─ REST API (no SMTP complexity)
├─ Cons:
│  ├─ $20/mo for 50K emails (more expensive than SES at scale)
│  └─ Younger company (founded 2022)
├─ Cost: Free → $20/mo → $45/mo as volume grows
└─ Decision: CHOSEN for development + MVP + early production

OPTION B: AWS SES (CHOSEN for production at scale)
├─ Pros:
│  ├─ $0.10 per 1,000 emails (cheapest at scale)
│  ├─ 99.9% SLA, battle-tested
│  ├─ Same AWS account as S3, RDS, ElastiCache
│  ├─ SNS notifications for bounces/complaints (built in)
│  ├─ Dedicated IP option for high-volume
│  └─ @aws-sdk/client-ses: modular, tree-shakeable
├─ Cons:
│  ├─ Requires domain verification + warm-up period
│  ├─ Sandbox mode by default (must request production access)
│  └─ No built-in template rendering (we handle it ourselves)
├─ Switch point: when email volume > 3,000/month OR production launch
└─ Decision: CHOSEN for production at scale

OPTION C: SendGrid (REJECTED)
├─ Pros: Mature, large template library
├─ Cons: Owned by Twilio (financial instability), deliverability declined
└─ REJECTED

OPTION D: Postmark (REJECTED)
├─ Pros: Highest deliverability (transactional-only focus)
├─ Cons: $15/mo for 10K (more expensive than SES, less features)
└─ REJECTED

DRIVER PATTERN:
├─ EmailDriverInterface: send(options) → { messageId }
├─ ResendEmailDriver: uses resend@^4.x
├─ SesEmailDriver: uses @aws-sdk/client-ses@^3.x
├─ ConsoleEmailDriver: logs to stdout (tests, local dev without API key)
├─ Swapped via: EMAIL_PROVIDER=resend|ses|console env var
└─ REFERENCE: Implementation Strategy plan already chose Resend + SES
```

### Decision 2: Template Engine — React Email

```
OPTION A: React Email (CHOSEN)
├─ Pros:
│  ├─ JSX/TSX templates — same language as our React frontend
│  ├─ Type-safe props — each template has typed data interface
│  ├─ Component-based — shared header, footer, button, etc.
│  ├─ Responsive by default — works on all email clients
│  ├─ Dark mode support — prefers-color-scheme
│  ├─ @react-email/render → HTML string (server-side, no React runtime needed)
│  ├─ @react-email/components: <Html>, <Head>, <Body>, <Section>, <Button>, etc.
│  ├─ Preview server: `npx react-email dev` for local template development
│  └─ Used by Resend, Vercel, Supabase — battle-tested
├─ Cons:
│  ├─ Newer than Handlebars (2022 vs 2010)
│  └─ Requires React as dev dependency (already have it for frontend)
└─ Decision: CHOSEN — type safety + component reuse

OPTION B: Handlebars / Mustache (REJECTED)
├─ Pros: Simple, logic-less, wide adoption
├─ Cons: No type safety, no component reuse, string-based
└─ REJECTED — we already use React/JSX everywhere

OPTION C: MJML (REJECTED)
├─ Pros: Email-specific markup, responsive
├─ Cons: XML-based, no TypeScript types, another DSL to learn
└─ REJECTED — React Email is more ergonomic

OPTION D: Plain HTML strings (REJECTED)
├─ Used in: Implementation Strategy plan sketch (this.templates.verification())
├─ Cons: No type safety, no reuse, hard to maintain 28 templates
└─ REJECTED — replaced by React Email
```

### Decision 3: In-App Notifications — SSE (not WebSocket)

```
WHY SSE (Server-Sent Events):
├─ One-directional: server → client (all we need for notifications)
├─ HTTP-based: works through proxies, load balancers, Cloudflare
├─ Auto-reconnect: built into EventSource API (no manual reconnect logic)
├─ Already used: MCP protocol uses SSE for server-to-client streaming
├─ Simpler: no socket.io dependency, no sticky sessions, no handshake
├─ Stateless: each SSE connection is a long-lived HTTP response
│
WHY NOT WEBSOCKET:
├─ Bidirectional: we don't need client→server for notifications
├─ Requires: socket.io or ws package, upgrade handling, sticky sessions
├─ Complexity: connection management, room management, fallback polling
├─ Infrastructure: K8s Ingress WebSocket support, Cloudflare WebSocket
└─ Overhead: for a bell icon badge update, WebSocket is massive overkill
│
SSE IMPLEMENTATION:
├─ NestJS @Sse() decorator on controller endpoint
├─ Returns Observable<MessageEvent> (RxJS)
├─ Client: new EventSource('/api/v1/notifications/stream')
├─ Connection registry: Redis SET per userId → { podId, connectionId }
├─ Multi-pod: publish notification to Redis pub/sub → correct pod pushes to client
└─ Heartbeat: every 30s (keeps connection alive through proxies)
```

### Decision 4: Notification Channels — Email + In-App (now), Slack/Webhook (later)

```
CHANNEL ARCHITECTURE:
├─ PHASE 1 (this plan): Email + In-App (SSE push)
│  ├─ Every notification creates an in-app record (Notification model)
│  ├─ Email sent based on user preference
│  ├─ In-app always created (users can mute in UI but record exists)
│  └─ SSE pushes badge count to connected clients
│
├─ PHASE 2 (future): Slack integration
│  ├─ SlackNotificationDriver — post to Slack channel via Incoming Webhook
│  ├─ Per-org Slack configuration (webhook URL in org settings)
│  └─ Channel selector: which events go to Slack
│
├─ PHASE 3 (future): Custom webhook
│  ├─ Reuse existing Webhook Outbound infrastructure
│  ├─ Notification-triggered webhook events
│  └─ Already have: webhook endpoint management, retry, signing
│
MULTI-CHANNEL DISPATCH:
├─ NotificationService.notify() → for each channel:
│  ├─ email: check preference → enqueue to email BullMQ queue
│  ├─ inApp: always → create Notification record + SSE push
│  ├─ slack: (future) check org config → post to Slack
│  └─ webhook: (future) check endpoint → enqueue to webhook queue
└─ Each channel is independent — email failure doesn't block in-app
```

---

## 4. EmailModule — The Global Notification Layer

```typescript
// src/email/email.module.ts

import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { EMAIL_DRIVER } from './constants';
import { ResendEmailDriver } from './drivers/resend-email.driver';
import { SesEmailDriver } from './drivers/ses-email.driver';
import { ConsoleEmailDriver } from './drivers/console-email.driver';
import { EmailService } from './services/email.service';
import { NotificationService } from './services/notification.service';
import { InAppNotificationService } from './services/in-app-notification.service';
import { SseConnectionManager } from './services/sse-connection-manager.service';
import { TemplateService } from './services/template.service';
import { EmailProcessor } from './processors/email.processor';
import { BillingNotificationProcessor } from './processors/billing-notification.processor';
import { BreachNotificationProcessor } from './processors/breach-notification.processor';
import { NotificationEventListener } from './listeners/notification-event.listener';
import { BounceHandler } from './services/bounce-handler.service';
import { NotificationController } from './controllers/notification.controller';
import { SseController } from './controllers/sse.controller';
import { EmailMetrics } from './metrics/email.metrics';

@Global()
@Module({
  imports: [
    ConfigModule,
    // Queues already registered in BackgroundJobModule — we only declare processors here
    BullModule.registerQueue(
      { name: 'email' },
      { name: 'billing-notifications' },
      { name: 'breach-notification' },
    ),
  ],
  providers: [
    // Driver factory — selects provider based on EMAIL_PROVIDER env var
    {
      provide: EMAIL_DRIVER,
      useFactory: (config: ConfigService) => {
        const provider = config.get<string>('EMAIL_PROVIDER', 'console');
        switch (provider) {
          case 'resend':
            return new ResendEmailDriver(config);
          case 'ses':
            return new SesEmailDriver(config);
          case 'console':
          default:
            return new ConsoleEmailDriver();
        }
      },
      inject: [ConfigService],
    },
    // Core services
    EmailService,
    NotificationService,
    InAppNotificationService,
    SseConnectionManager,
    TemplateService,
    BounceHandler,
    EmailMetrics,
    // BullMQ processors
    EmailProcessor,
    BillingNotificationProcessor,
    BreachNotificationProcessor,
    // Event listener
    NotificationEventListener,
  ],
  controllers: [
    NotificationController,
    SseController,
  ],
  exports: [
    EmailService,
    NotificationService,
    InAppNotificationService,
    TemplateService,
  ],
})
export class EmailModule {}
```

```
MODULE ARCHITECTURE:
├─ @Global() — injected once, available everywhere
│  (same pattern as DatabaseModule, RedisModule, StorageModule)
│
├─ EMAIL_DRIVER token — factory pattern selects provider at boot time
│  ├─ EMAIL_PROVIDER=resend  → ResendEmailDriver
│  ├─ EMAIL_PROVIDER=ses     → SesEmailDriver
│  └─ EMAIL_PROVIDER=console → ConsoleEmailDriver (default for dev/test)
│
├─ EmailService — low-level: render template + send via driver
├─ NotificationService — high-level: preference check + multi-channel
├─ InAppNotificationService — Prisma CRUD for Notification model + SSE
├─ SseConnectionManager — manages SSE connections across pods via Redis
├─ TemplateService — React Email render: template name + data → HTML
├─ BounceHandler — processes bounce/complaint webhooks from provider
│
├─ 3 BullMQ processors:
│  ├─ EmailProcessor — general transactional email (5 concurrency)
│  ├─ BillingNotificationProcessor — billing-specific (3 concurrency)
│  └─ BreachNotificationProcessor — CRITICAL priority (3 concurrency)
│
├─ NotificationEventListener — @OnEvent() wiring for 15+ domain events
│
├─ 2 controllers:
│  ├─ NotificationController — CRUD for in-app notifications
│  └─ SseController — SSE stream endpoint
│
└─ EmailMetrics — Prometheus counters/histograms for email observability
```

---

## 5. Email Provider Abstraction — Driver Pattern

```typescript
// src/email/interfaces/email-driver.interface.ts

export interface SendEmailOptions {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;             // Plain text fallback
  replyTo?: string;
  tags?: Record<string, string>;  // Provider-specific tags (for analytics)
  headers?: Record<string, string>;
}

export interface SendEmailResult {
  messageId: string;
  provider: string;
}

export interface EmailDriverInterface {
  send(options: SendEmailOptions): Promise<SendEmailResult>;
  sendBatch(options: SendEmailOptions[]): Promise<SendEmailResult[]>;
}

// src/email/constants.ts
export const EMAIL_DRIVER = Symbol('EMAIL_DRIVER');

export const EMAIL_FROM = {
  DEFAULT: 'MCP Platform <noreply@mcpplatform.com>',
  SECURITY: 'MCP Platform <security@mcpplatform.com>',
  BILLING: 'MCP Platform <billing@mcpplatform.com>',
  SUPPORT: 'MCP Platform <support@mcpplatform.com>',
} as const;
```

```
DRIVER INTERFACE DESIGN:
├─ send(): single email — most common (transactional)
├─ sendBatch(): multiple emails in one API call — breach notifications
│  ├─ Resend: sends sequentially (no batch API)
│  ├─ SES: sendBulkTemplatedEmail (up to 50 per call)
│  └─ Batch is an optimization, not a requirement
│
├─ SendEmailOptions:
│  ├─ from: configurable per email type (noreply vs security vs billing)
│  ├─ to: string | string[] — single or multiple recipients
│  ├─ html: pre-rendered HTML (template rendering happens BEFORE driver)
│  ├─ text: optional plain text (for text-only email clients)
│  ├─ replyTo: for support emails
│  └─ tags: provider tags for analytics (e.g., { template: 'member-invited' })
│
└─ SendEmailResult:
   ├─ messageId: provider's message ID (for tracking delivery)
   └─ provider: which driver sent it (for logging/metrics)
```

---

## 6. ResendEmailDriver — Dev & MVP

```typescript
// src/email/drivers/resend-email.driver.ts

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import {
  EmailDriverInterface,
  SendEmailOptions,
  SendEmailResult,
} from '../interfaces/email-driver.interface';

@Injectable()
export class ResendEmailDriver implements EmailDriverInterface {
  private readonly logger = new Logger(ResendEmailDriver.name);
  private readonly client: Resend;

  constructor(private readonly config: ConfigService) {
    const apiKey = config.getOrThrow<string>('RESEND_API_KEY');
    this.client = new Resend(apiKey);
    this.logger.log('Resend email driver initialized');
  }

  async send(options: SendEmailOptions): Promise<SendEmailResult> {
    const { data, error } = await this.client.emails.send({
      from: options.from,
      to: Array.isArray(options.to) ? options.to : [options.to],
      subject: options.subject,
      html: options.html,
      text: options.text,
      reply_to: options.replyTo,
      tags: options.tags
        ? Object.entries(options.tags).map(([name, value]) => ({ name, value }))
        : undefined,
      headers: options.headers,
    });

    if (error) {
      this.logger.error(`Resend send failed: ${error.message}`, { to: options.to });
      throw new Error(`Email send failed: ${error.message}`);
    }

    return {
      messageId: data!.id,
      provider: 'resend',
    };
  }

  async sendBatch(options: SendEmailOptions[]): Promise<SendEmailResult[]> {
    // Resend doesn't have a native batch API — send sequentially
    const results: SendEmailResult[] = [];
    for (const opt of options) {
      try {
        const result = await this.send(opt);
        results.push(result);
      } catch (error: any) {
        this.logger.error(`Batch send failed for ${opt.to}: ${error.message}`);
        results.push({ messageId: '', provider: 'resend' });
      }
    }
    return results;
  }
}
```

---

## 7. SES Email Driver — Production at Scale

```typescript
// src/email/drivers/ses-email.driver.ts

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SESv2Client,
  SendEmailCommand,
  SendBulkEmailCommand,
} from '@aws-sdk/client-sesv2';
import {
  EmailDriverInterface,
  SendEmailOptions,
  SendEmailResult,
} from '../interfaces/email-driver.interface';

@Injectable()
export class SesEmailDriver implements EmailDriverInterface {
  private readonly logger = new Logger(SesEmailDriver.name);
  private readonly client: SESv2Client;
  private readonly configurationSetName: string;

  constructor(private readonly config: ConfigService) {
    this.client = new SESv2Client({
      region: config.getOrThrow<string>('AWS_REGION'),
      // Credentials: IAM role in K8s, or explicit in dev
      ...(config.get<string>('AWS_ACCESS_KEY_ID') && {
        credentials: {
          accessKeyId: config.getOrThrow<string>('AWS_ACCESS_KEY_ID'),
          secretAccessKey: config.getOrThrow<string>('AWS_SECRET_ACCESS_KEY'),
        },
      }),
    });

    this.configurationSetName = config.get<string>(
      'SES_CONFIGURATION_SET',
      'mcp-transactional',
    );

    this.logger.log('SES email driver initialized');
  }

  async send(options: SendEmailOptions): Promise<SendEmailResult> {
    const toAddresses = Array.isArray(options.to) ? options.to : [options.to];

    const command = new SendEmailCommand({
      FromEmailAddress: options.from,
      Destination: { ToAddresses: toAddresses },
      Content: {
        Simple: {
          Subject: { Data: options.subject, Charset: 'UTF-8' },
          Body: {
            Html: { Data: options.html, Charset: 'UTF-8' },
            ...(options.text && {
              Text: { Data: options.text, Charset: 'UTF-8' },
            }),
          },
        },
      },
      ReplyToAddresses: options.replyTo ? [options.replyTo] : undefined,
      ConfigurationSetName: this.configurationSetName,
      EmailTags: options.tags
        ? Object.entries(options.tags).map(([Name, Value]) => ({ Name, Value }))
        : undefined,
    });

    const response = await this.client.send(command);

    return {
      messageId: response.MessageId ?? '',
      provider: 'ses',
    };
  }

  async sendBatch(options: SendEmailOptions[]): Promise<SendEmailResult[]> {
    // SES SendBulkEmail supports up to 50 per call
    const results: SendEmailResult[] = [];

    for (let i = 0; i < options.length; i += 50) {
      const batch = options.slice(i, i + 50);

      const command = new SendBulkEmailCommand({
        FromEmailAddress: batch[0].from,
        ConfigurationSetName: this.configurationSetName,
        DefaultContent: {
          Template: undefined,
        },
        BulkEmailEntries: batch.map((opt) => ({
          Destination: {
            ToAddresses: Array.isArray(opt.to) ? opt.to : [opt.to],
          },
          ReplacementEmailContent: {
            ReplacementTemplate: undefined,
          },
        })),
      });

      // SES bulk requires templates — for custom HTML we fall back to sequential
      for (const opt of batch) {
        try {
          const result = await this.send(opt);
          results.push(result);
        } catch (error: any) {
          this.logger.error(`SES batch item failed for ${opt.to}: ${error.message}`);
          results.push({ messageId: '', provider: 'ses' });
        }
      }
    }

    return results;
  }
}
```

### Console Email Driver (Tests)

```typescript
// src/email/drivers/console-email.driver.ts

import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  EmailDriverInterface,
  SendEmailOptions,
  SendEmailResult,
} from '../interfaces/email-driver.interface';

@Injectable()
export class ConsoleEmailDriver implements EmailDriverInterface {
  private readonly logger = new Logger(ConsoleEmailDriver.name);

  // Store for test assertions
  readonly sent: SendEmailOptions[] = [];

  async send(options: SendEmailOptions): Promise<SendEmailResult> {
    this.sent.push(options);
    const messageId = `console_${randomUUID().slice(0, 8)}`;

    this.logger.log(
      `📧 EMAIL (console): to=${
        Array.isArray(options.to) ? options.to.join(',') : options.to
      } subject="${options.subject}"`,
    );

    return { messageId, provider: 'console' };
  }

  async sendBatch(options: SendEmailOptions[]): Promise<SendEmailResult[]> {
    return Promise.all(options.map((opt) => this.send(opt)));
  }

  // Test helpers
  clear(): void {
    this.sent.length = 0;
  }

  getLastEmail(): SendEmailOptions | undefined {
    return this.sent[this.sent.length - 1];
  }

  getEmailsTo(address: string): SendEmailOptions[] {
    return this.sent.filter((e) =>
      Array.isArray(e.to) ? e.to.includes(address) : e.to === address,
    );
  }
}
```

```
DRIVER COMPARISON:

                    RESEND              SES                 CONSOLE
──────────────────────────────────────────────────────────────────────
Setup               API key only        Domain verify +     None
                                        production access
Cost                Free / $20/mo       $0.10 per 1K        Free
Batch               Sequential          SendBulkEmail       Sequential
Bounce handling     Webhook             SNS → SQS           N/A
Analytics           Built-in dashboard  CloudWatch           Logged
Deliverability      Good (shared IP)    Excellent            N/A
Rate limit          10/sec (plan)       14/sec (default)     Unlimited
Use case            Dev, MVP, early     Production at        Tests, local dev
                    production          scale                without API key
```

---

## 8. Email Template System — React Email

```typescript
// src/email/templates/render.ts

import { render } from '@react-email/render';
import * as templates from './index';

export type TemplateName = keyof typeof templates;

export function renderEmailTemplate<T extends TemplateName>(
  name: T,
  props: React.ComponentProps<(typeof templates)[T]>,
): { html: string; text: string } {
  const Component = templates[name];
  const html = render(Component(props as any));
  const text = render(Component(props as any), { plainText: true });
  return { html, text };
}
```

```
REACT EMAIL ARCHITECTURE:
├─ Each template is a React component: (props) => JSX.Element
├─ Exported from src/email/templates/index.ts
├─ Rendered server-side via @react-email/render → HTML string
├─ No React runtime shipped to the client (render is a build-time operation)
│
├─ @react-email/components provides:
│  ├─ <Html>     — wraps entire email, sets lang, dir
│  ├─ <Head>     — email <head> (styles, meta)
│  ├─ <Preview>  — preview text shown in inbox before opening
│  ├─ <Body>     — email body with background color
│  ├─ <Container> — centered content (max-width: 600px)
│  ├─ <Section>  — semantic grouping
│  ├─ <Row>/<Column> — layout (replaces <table>)
│  ├─ <Text>     — paragraph with email-safe styles
│  ├─ <Heading>  — h1-h6 with inline styles
│  ├─ <Link>     — anchor with tracking
│  ├─ <Button>   — CTA button (table-based for Outlook compatibility)
│  ├─ <Img>      — image with alt text
│  ├─ <Hr>       — horizontal rule
│  └─ <Font>     — web-safe font import
│
├─ Preview server (dev only):
│  └─ npx react-email dev --dir src/email/templates
│     → opens browser at localhost:3001 with live template preview
│
└─ WHY REACT EMAIL:
   ├─ Type safety: each template has a typed Props interface
   ├─ Component reuse: BaseLayout, Header, Footer, CTAButton shared
   ├─ Same language: our team already writes React (frontend)
   ├─ Responsive: components output email-client-compatible HTML
   └─ Maintenance: 28 templates with shared components < 28 raw HTML files
```

---

## 9. Complete Template Registry — All 28 Templates

```typescript
// src/email/templates/index.ts — all 28 templates

// ─── AUTH (5) ───────────────────────────────────
export { EmailVerification } from './auth/email-verification';
export { MagicLink } from './auth/magic-link';
export { PasswordReset } from './auth/password-reset';
export { MfaEnabled } from './auth/mfa-enabled';
export { MfaRecoveryCodes } from './auth/mfa-recovery-codes';

// ─── SECURITY (5) ──────────────────────────────
export { SuspiciousLogin } from './security/suspicious-login';
export { NewDeviceLogin } from './security/new-device-login';
export { PasswordChanged } from './security/password-changed';
export { SessionsRevoked } from './security/sessions-revoked';
export { ApiKeyCreated } from './security/api-key-created';

// ─── TEAM (4) ───────────────────────────────────
export { MemberInvited } from './team/member-invited';
export { MemberJoined } from './team/member-joined';
export { MemberRemoved } from './team/member-removed';
export { RoleChanged } from './team/role-changed';

// ─── BILLING (7) ───────────────────────────────
export { TrialEnding } from './billing/trial-ending';
export { TrialEnded } from './billing/trial-ended';
export { PaymentFailed } from './billing/payment-failed';
export { PaymentSucceeded } from './billing/payment-succeeded';
export { InvoiceReceipt } from './billing/invoice-receipt';
export { SubscriptionChanged } from './billing/subscription-changed';
export { DowngradeScheduled } from './billing/downgrade-scheduled';

// ─── COMPLIANCE (3) ────────────────────────────
export { DsarFulfilled } from './compliance/dsar-fulfilled';
export { DsarExportReady } from './compliance/dsar-export-ready';
export { BreachNotification } from './compliance/breach-notification';

// ─── SYSTEM (4) ─────────────────────────────────
export { Welcome } from './system/welcome';
export { WebhookDisabled } from './system/webhook-disabled';
export { QuotaWarning } from './system/quota-warning';
export { MaintenanceAlert } from './system/maintenance-alert';
```

```
TEMPLATE REGISTRY WITH DATA CONTRACTS:

AUTH:
├─ EmailVerification     { userName, verificationUrl, expiresIn }
├─ MagicLink             { loginUrl, expiresIn, ipAddress }
├─ PasswordReset         { resetUrl, expiresIn, ipAddress }
├─ MfaEnabled            { userName, enabledAt }
└─ MfaRecoveryCodes      { userName, codesRegeneratedAt }

SECURITY:
├─ SuspiciousLogin       { userName, ipAddress, location, device, time, reviewUrl }
├─ NewDeviceLogin        { userName, device, browser, os, ipAddress, location, time }
├─ PasswordChanged       { userName, changedAt, ipAddress, revokeUrl }
├─ SessionsRevoked       { userName, revokedCount, revokedAt }
└─ ApiKeyCreated         { userName, keyName, keyPrefix, createdAt, revokeUrl }

TEAM:
├─ MemberInvited         { inviterName, orgName, role, inviteUrl, expiresIn }
├─ MemberJoined          { memberName, memberEmail, orgName, role }
├─ MemberRemoved         { memberName, orgName, removedBy }
└─ RoleChanged           { memberName, orgName, oldRole, newRole, changedBy }

BILLING:
├─ TrialEnding           { orgName, daysLeft, planName, upgradeUrl }
├─ TrialEnded            { orgName, planName, upgradeUrl }
├─ PaymentFailed         { orgName, amount, currency, reason, retryDate, updatePaymentUrl }
├─ PaymentSucceeded      { orgName, amount, currency, invoiceUrl }
├─ InvoiceReceipt        { orgName, invoiceNumber, amount, currency, periodStart, periodEnd, invoiceUrl }
├─ SubscriptionChanged   { orgName, oldPlan, newPlan, effectiveDate }
└─ DowngradeScheduled    { orgName, currentPlan, newPlan, effectiveDate, cancelUrl }

COMPLIANCE:
├─ DsarFulfilled         { requestType, completedAt, downloadUrl, expiresAt }
├─ DsarExportReady       { exportType, downloadUrl, expiresAt, fileSize }
└─ BreachNotification    { orgName, breachDate, dataAffected, actionsTaken, contactEmail }

SYSTEM:
├─ Welcome               { userName, orgName, dashboardUrl, docsUrl }
├─ WebhookDisabled       { endpointUrl, reason, failureCount, reEnableUrl }
├─ QuotaWarning          { orgName, resource, usagePercent, currentUsage, limit, upgradeUrl }
└─ MaintenanceAlert      { scheduledStart, scheduledEnd, affectedServices, statusPageUrl }
```

---

## 10. Template Design — Base Layout & Shared Components

```typescript
// src/email/templates/components/base-layout.tsx

import * as React from 'react';
import {
  Html, Head, Preview, Body, Container, Section,
  Text, Hr, Img, Link, Font,
} from '@react-email/components';

interface BaseLayoutProps {
  previewText: string;
  children: React.ReactNode;
  orgLogoUrl?: string;
  orgName?: string;
}

export const BaseLayout: React.FC<BaseLayoutProps> = ({
  previewText,
  children,
  orgLogoUrl,
  orgName = 'MCP Platform',
}) => (
  <Html lang="en" dir="ltr">
    <Head>
      <Font
        fontFamily="Inter"
        fallbackFontFamily="Helvetica"
        webFont={{
          url: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700',
          format: 'woff2',
        }}
        fontWeight={400}
        fontStyle="normal"
      />
    </Head>
    <Preview>{previewText}</Preview>
    <Body style={body}>
      <Container style={container}>
        {/* Header */}
        <Section style={header}>
          {orgLogoUrl ? (
            <Img src={orgLogoUrl} alt={orgName} width={140} height={40} />
          ) : (
            <Text style={logoText}>{orgName}</Text>
          )}
        </Section>

        {/* Content */}
        <Section style={content}>
          {children}
        </Section>

        {/* Footer */}
        <Hr style={hr} />
        <Section style={footer}>
          <Text style={footerText}>
            {orgName} · Sent by MCP Platform
          </Text>
          <Text style={footerText}>
            <Link href="{{unsubscribeUrl}}" style={footerLink}>
              Manage notification preferences
            </Link>
          </Text>
        </Section>
      </Container>
    </Body>
  </Html>
);

// ─── Styles ───
const body: React.CSSProperties = {
  backgroundColor: '#f6f9fc',
  fontFamily: 'Inter, Helvetica, Arial, sans-serif',
  margin: 0,
  padding: 0,
};

const container: React.CSSProperties = {
  backgroundColor: '#ffffff',
  borderRadius: '8px',
  margin: '40px auto',
  maxWidth: '600px',
  padding: '0',
  border: '1px solid #e8e8e8',
};

const header: React.CSSProperties = {
  padding: '24px 32px',
  borderBottom: '1px solid #f0f0f0',
};

const logoText: React.CSSProperties = {
  fontSize: '20px',
  fontWeight: 700,
  color: '#1a1a2e',
  margin: 0,
};

const content: React.CSSProperties = {
  padding: '32px',
};

const hr: React.CSSProperties = {
  borderColor: '#f0f0f0',
  margin: '0',
};

const footer: React.CSSProperties = {
  padding: '16px 32px',
};

const footerText: React.CSSProperties = {
  color: '#8c8c8c',
  fontSize: '12px',
  lineHeight: '20px',
  margin: '4px 0',
};

const footerLink: React.CSSProperties = {
  color: '#8c8c8c',
  textDecoration: 'underline',
};
```

### Shared CTA Button Component

```typescript
// src/email/templates/components/cta-button.tsx

import * as React from 'react';
import { Button } from '@react-email/components';

interface CTAButtonProps {
  href: string;
  children: React.ReactNode;
  variant?: 'primary' | 'danger' | 'secondary';
}

export const CTAButton: React.FC<CTAButtonProps> = ({
  href,
  children,
  variant = 'primary',
}) => {
  const colors = {
    primary: { bg: '#1677ff', text: '#ffffff' },
    danger: { bg: '#ff4d4f', text: '#ffffff' },
    secondary: { bg: '#f5f5f5', text: '#1a1a2e' },
  };
  const { bg, text } = colors[variant];

  return (
    <Button
      href={href}
      style={{
        backgroundColor: bg,
        borderRadius: '6px',
        color: text,
        display: 'inline-block',
        fontSize: '14px',
        fontWeight: 600,
        lineHeight: '100%',
        padding: '12px 24px',
        textDecoration: 'none',
        textAlign: 'center' as const,
      }}
    >
      {children}
    </Button>
  );
};
```

### Example Template — Member Invitation

```typescript
// src/email/templates/team/member-invited.tsx

import * as React from 'react';
import { Text, Section } from '@react-email/components';
import { BaseLayout } from '../components/base-layout';
import { CTAButton } from '../components/cta-button';

export interface MemberInvitedProps {
  inviterName: string;
  orgName: string;
  role: string;
  inviteUrl: string;
  expiresIn: string;       // e.g., "7 days"
  orgLogoUrl?: string;
}

export const MemberInvited: React.FC<MemberInvitedProps> = ({
  inviterName,
  orgName,
  role,
  inviteUrl,
  expiresIn,
  orgLogoUrl,
}) => (
  <BaseLayout
    previewText={`${inviterName} invited you to join ${orgName}`}
    orgName={orgName}
    orgLogoUrl={orgLogoUrl}
  >
    <Text style={heading}>You've been invited</Text>
    <Text style={paragraph}>
      <strong>{inviterName}</strong> has invited you to join{' '}
      <strong>{orgName}</strong> as a <strong>{role}</strong>.
    </Text>
    <Section style={{ textAlign: 'center' as const, margin: '24px 0' }}>
      <CTAButton href={inviteUrl}>Accept Invitation</CTAButton>
    </Section>
    <Text style={smallText}>
      This invitation expires in {expiresIn}. If you didn't expect this
      invitation, you can safely ignore this email.
    </Text>
  </BaseLayout>
);

const heading: React.CSSProperties = {
  fontSize: '24px',
  fontWeight: 700,
  color: '#1a1a2e',
  margin: '0 0 16px',
};

const paragraph: React.CSSProperties = {
  fontSize: '15px',
  lineHeight: '24px',
  color: '#3c3c43',
  margin: '0 0 8px',
};

const smallText: React.CSSProperties = {
  fontSize: '13px',
  lineHeight: '20px',
  color: '#8c8c8c',
  margin: '16px 0 0',
};
```

### Example Template — Payment Failed

```typescript
// src/email/templates/billing/payment-failed.tsx

import * as React from 'react';
import { Text, Section } from '@react-email/components';
import { BaseLayout } from '../components/base-layout';
import { CTAButton } from '../components/cta-button';

export interface PaymentFailedProps {
  orgName: string;
  amount: string;
  currency: string;
  reason: string;
  retryDate: string;
  updatePaymentUrl: string;
}

export const PaymentFailed: React.FC<PaymentFailedProps> = ({
  orgName,
  amount,
  currency,
  reason,
  retryDate,
  updatePaymentUrl,
}) => (
  <BaseLayout
    previewText={`Payment of ${currency} ${amount} failed for ${orgName}`}
    orgName={orgName}
  >
    <Text style={heading}>Payment failed</Text>
    <Text style={paragraph}>
      We were unable to process your payment of{' '}
      <strong>
        {currency} {amount}
      </strong>{' '}
      for <strong>{orgName}</strong>.
    </Text>
    <Section style={detailBox}>
      <Text style={detailLabel}>Reason</Text>
      <Text style={detailValue}>{reason}</Text>
      <Text style={detailLabel}>Next retry</Text>
      <Text style={detailValue}>{retryDate}</Text>
    </Section>
    <Text style={paragraph}>
      Please update your payment method to avoid service interruption.
    </Text>
    <Section style={{ textAlign: 'center' as const, margin: '24px 0' }}>
      <CTAButton href={updatePaymentUrl} variant="danger">
        Update Payment Method
      </CTAButton>
    </Section>
  </BaseLayout>
);

const heading: React.CSSProperties = {
  fontSize: '24px', fontWeight: 700, color: '#1a1a2e', margin: '0 0 16px',
};
const paragraph: React.CSSProperties = {
  fontSize: '15px', lineHeight: '24px', color: '#3c3c43', margin: '0 0 8px',
};
const detailBox: React.CSSProperties = {
  backgroundColor: '#fff1f0', borderRadius: '6px', padding: '16px', margin: '16px 0',
  border: '1px solid #ffa39e',
};
const detailLabel: React.CSSProperties = {
  fontSize: '12px', fontWeight: 600, color: '#8c8c8c', margin: '0 0 2px', textTransform: 'uppercase' as const,
};
const detailValue: React.CSSProperties = {
  fontSize: '14px', color: '#1a1a2e', margin: '0 0 12px',
};
```

---

## 11. EmailService — Send with Preferences & Dedup

```typescript
// src/email/services/email.service.ts

import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { EMAIL_DRIVER, EMAIL_FROM } from '../constants';
import { EmailDriverInterface, SendEmailResult } from '../interfaces/email-driver.interface';
import { TemplateService } from './template.service';
import { RedisService } from '../../redis/redis.service';
import { EmailMetrics } from '../metrics/email.metrics';
import { TemplateName } from '../templates/render';

export interface SendTemplatedEmailOptions {
  template: TemplateName;
  to: string;
  data: Record<string, any>;
  from?: string;
  replyTo?: string;
  subject?: string;           // Override auto-generated subject
  bypassDedup?: boolean;      // Force send (breach notifications)
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly dedupTtl: number; // seconds

  constructor(
    @Inject(EMAIL_DRIVER) private readonly driver: EmailDriverInterface,
    private readonly templateService: TemplateService,
    private readonly redis: RedisService,
    private readonly metrics: EmailMetrics,
    private readonly config: ConfigService,
  ) {
    this.dedupTtl = config.get<number>('EMAIL_DEDUP_TTL', 300); // 5 minutes
  }

  async send(options: SendTemplatedEmailOptions): Promise<SendEmailResult | null> {
    const { template, to, data, bypassDedup } = options;
    const timer = this.metrics.sendDuration.startTimer({ template });

    try {
      // 1. Dedup check (prevent duplicate emails on event retry)
      if (!bypassDedup) {
        const dedupKey = this.buildDedupKey(to, template, data);
        const exists = await this.redis.client.set(
          dedupKey, '1', 'EX', this.dedupTtl, 'NX',
        );
        if (!exists) {
          this.logger.debug(`Dedup: skipping duplicate email ${template} to ${to}`);
          this.metrics.sendTotal.inc({ template, status: 'deduped' });
          timer({ status: 'deduped' });
          return null;
        }
      }

      // 2. Render template
      const { html, text, subject } = this.templateService.render(template, data);

      // 3. Determine sender address
      const from = options.from ?? this.getSenderForTemplate(template);

      // 4. Send via driver
      const result = await this.driver.send({
        from,
        to,
        subject: options.subject ?? subject,
        html,
        text,
        replyTo: options.replyTo,
        tags: { template, environment: this.config.get('NODE_ENV', 'development') },
      });

      this.metrics.sendTotal.inc({ template, status: 'sent' });
      timer({ status: 'sent' });

      this.logger.log(`Email sent: ${template} → ${to}`, {
        messageId: result.messageId,
        provider: result.provider,
      });

      return result;
    } catch (error: any) {
      this.metrics.sendTotal.inc({ template, status: 'failed' });
      timer({ status: 'failed' });
      this.logger.error(`Email send failed: ${template} → ${to}: ${error.message}`);
      throw error; // Let BullMQ retry
    }
  }

  private buildDedupKey(to: string, template: string, data: Record<string, any>): string {
    const hash = createHash('sha256')
      .update(JSON.stringify(data))
      .digest('hex')
      .slice(0, 12);
    return `email:dedup:${to}:${template}:${hash}`;
  }

  private getSenderForTemplate(template: TemplateName): string {
    const securityTemplates: TemplateName[] = [
      'SuspiciousLogin', 'NewDeviceLogin', 'PasswordChanged',
      'SessionsRevoked', 'ApiKeyCreated', 'MfaEnabled', 'MfaRecoveryCodes',
      'BreachNotification',
    ];
    const billingTemplates: TemplateName[] = [
      'TrialEnding', 'TrialEnded', 'PaymentFailed', 'PaymentSucceeded',
      'InvoiceReceipt', 'SubscriptionChanged', 'DowngradeScheduled',
    ];

    if (securityTemplates.includes(template)) return EMAIL_FROM.SECURITY;
    if (billingTemplates.includes(template)) return EMAIL_FROM.BILLING;
    return EMAIL_FROM.DEFAULT;
  }
}
```

### TemplateService

```typescript
// src/email/services/template.service.ts

import { Injectable } from '@nestjs/common';
import { renderEmailTemplate, TemplateName } from '../templates/render';

const TEMPLATE_SUBJECTS: Record<TemplateName, string | ((data: any) => string)> = {
  // Auth
  EmailVerification: 'Verify your email address',
  MagicLink: 'Your login link',
  PasswordReset: 'Reset your password',
  MfaEnabled: 'MFA has been enabled on your account',
  MfaRecoveryCodes: 'Your recovery codes have been regenerated',
  // Security
  SuspiciousLogin: 'Security alert: Suspicious login detected',
  NewDeviceLogin: 'New device login to your account',
  PasswordChanged: 'Your password was changed',
  SessionsRevoked: 'All sessions have been revoked',
  ApiKeyCreated: 'A new API key was created',
  // Team
  MemberInvited: (d) => `You've been invited to ${d.orgName}`,
  MemberJoined: (d) => `${d.memberName} joined ${d.orgName}`,
  MemberRemoved: (d) => `You've been removed from ${d.orgName}`,
  RoleChanged: (d) => `Your role in ${d.orgName} has changed`,
  // Billing
  TrialEnding: (d) => `Your trial ends in ${d.daysLeft} days`,
  TrialEnded: 'Your trial has ended',
  PaymentFailed: (d) => `Payment of ${d.currency} ${d.amount} failed`,
  PaymentSucceeded: 'Payment received — thank you',
  InvoiceReceipt: (d) => `Invoice #${d.invoiceNumber}`,
  SubscriptionChanged: 'Your subscription has been updated',
  DowngradeScheduled: 'Downgrade scheduled',
  // Compliance
  DsarFulfilled: 'Your data request has been fulfilled',
  DsarExportReady: 'Your data export is ready',
  BreachNotification: 'Important: Data security notification',
  // System
  Welcome: 'Welcome to MCP Platform',
  WebhookDisabled: 'Your webhook endpoint has been disabled',
  QuotaWarning: (d) => `${d.resource} usage at ${d.usagePercent}%`,
  MaintenanceAlert: 'Scheduled maintenance notification',
};

@Injectable()
export class TemplateService {
  render(
    template: TemplateName,
    data: Record<string, any>,
  ): { html: string; text: string; subject: string } {
    const { html, text } = renderEmailTemplate(template, data);

    const subjectEntry = TEMPLATE_SUBJECTS[template];
    const subject =
      typeof subjectEntry === 'function' ? subjectEntry(data) : subjectEntry;

    return { html, text, subject };
  }
}
```

---

## 12. NotificationService — Multi-Channel Dispatch

```typescript
// src/email/services/notification.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import { NotificationPreferenceService } from '../../settings/services/notification-preference.service';
import { InAppNotificationService } from './in-app-notification.service';
import { TemplateName } from '../templates/render';

type PreferenceField = string;

export interface NotifyOptions {
  // WHO to notify
  userId?: string;            // Single user
  userIds?: string[];         // Multiple users
  orgId?: string;             // All members of org with specific roles
  roles?: string[];           // Filter by role (OWNER, ADMIN, etc.)

  // WHAT to send
  template: TemplateName;
  emailData: Record<string, any>;
  inAppTitle: string;
  inAppBody: string;
  inAppActionUrl?: string;
  inAppCategory?: string;

  // HOW to send
  preferenceField?: PreferenceField;  // Check this preference before email
  forceEmail?: boolean;                // Bypass preference (security-critical)
  emailQueue?: 'email' | 'billing-notifications' | 'breach-notification';
  priority?: number;                   // BullMQ job priority (1=critical, 10=low)
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @InjectQueue('email') private readonly emailQueue: Queue,
    @InjectQueue('billing-notifications') private readonly billingQueue: Queue,
    @InjectQueue('breach-notification') private readonly breachQueue: Queue,
    private readonly prisma: PrismaService,
    private readonly prefService: NotificationPreferenceService,
    private readonly inAppService: InAppNotificationService,
  ) {}

  async notify(options: NotifyOptions): Promise<void> {
    const userIds = await this.resolveRecipients(options);

    if (userIds.length === 0) {
      this.logger.debug(`No recipients resolved for ${options.template}`);
      return;
    }

    // Fetch user emails for email sending
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, email: true, name: true },
    });

    for (const user of users) {
      // 1. Always create in-app notification
      await this.inAppService.create({
        userId: user.id,
        title: options.inAppTitle,
        body: options.inAppBody,
        category: options.inAppCategory ?? 'general',
        actionUrl: options.inAppActionUrl,
        metadata: { template: options.template },
      });

      // 2. Check preference for email
      let shouldEmail = options.forceEmail ?? false;
      if (!shouldEmail && options.preferenceField) {
        shouldEmail = await this.prefService.shouldNotify(
          user.id,
          options.preferenceField as any,
        );
      } else if (!shouldEmail && !options.preferenceField) {
        // No preference field = always send (transactional)
        shouldEmail = true;
      }

      if (!shouldEmail) {
        this.logger.debug(
          `Email skipped for ${user.id}: preference ${options.preferenceField} is off`,
        );
        continue;
      }

      // 3. Enqueue email job
      const queue = this.selectQueue(options.emailQueue);
      await queue.add(
        'send',
        {
          template: options.template,
          to: user.email,
          data: {
            ...options.emailData,
            userName: user.name ?? user.email.split('@')[0],
          },
        },
        {
          priority: options.priority ?? 5,
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      );
    }

    this.logger.log(
      `Notification dispatched: ${options.template} → ${users.length} recipients`,
    );
  }

  private async resolveRecipients(options: NotifyOptions): Promise<string[]> {
    if (options.userId) return [options.userId];
    if (options.userIds) return options.userIds;

    if (options.orgId) {
      const whereClause: any = { organizationId: options.orgId };
      if (options.roles?.length) {
        whereClause.role = { in: options.roles };
      }
      const members = await this.prisma.db.membership.findMany({
        where: whereClause,
        select: { userId: true },
      });
      return members.map((m) => m.userId);
    }

    return [];
  }

  private selectQueue(name?: string): Queue {
    switch (name) {
      case 'billing-notifications': return this.billingQueue;
      case 'breach-notification': return this.breachQueue;
      default: return this.emailQueue;
    }
  }
}
```

```
NOTIFICATION SERVICE DESIGN:
├─ RESOLVES recipients: single user, user list, or "all OWNERs of orgId"
├─ ALWAYS creates in-app notification (bell icon, cannot be disabled)
├─ CHECKS preference before queueing email (via NotificationPreferenceService)
├─ ENQUEUES to correct BullMQ queue (email, billing-notifications, breach-notification)
├─ forceEmail=true: bypasses preference check (security-critical, regulatory)
├─ No preference field: transactional email, always sent (verification, magic link)
│
MULTI-RECIPIENT PATTERNS:
├─ member.invited: userId=invitee (single person)
├─ payment.failed: orgId + roles=['OWNER','ADMIN'] (billing contacts)
├─ breach.reported: orgId (all members of affected org)
├─ maintenance: all users (platform admin triggers broadcast)
│
WHY SEPARATE FROM EmailService:
├─ EmailService: LOW level — render template + send via driver
├─ NotificationService: HIGH level — preference check + multi-channel + multi-recipient
├─ BullMQ processors call EmailService (they already handle retries)
└─ Controllers/listeners call NotificationService (they need preference + dispatch)
```

---

## 13. EmailProcessor — BullMQ Worker

```typescript
// src/email/processors/email.processor.ts

import { Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { BaseProcessor } from '../../background-jobs/base.processor';
import { EmailService } from '../services/email.service';
import { CircuitBreakerService } from '../../background-jobs/services/circuit-breaker.service';
import { TemplateName } from '../templates/render';

interface EmailJobData {
  template: TemplateName;
  to: string;
  data: Record<string, any>;
  from?: string;
  bypassDedup?: boolean;
}

@Processor('email')
export class EmailProcessor extends BaseProcessor {
  protected readonly logger = new Logger(EmailProcessor.name);

  constructor(
    private readonly emailService: EmailService,
    private readonly circuitBreaker: CircuitBreakerService,
  ) {
    super();
  }

  async process(job: Job<EmailJobData>): Promise<void> {
    const { template, to, data, from, bypassDedup } = job.data;

    // Check circuit breaker
    const circuitOpen = await this.circuitBreaker.isOpen('email-provider');
    if (circuitOpen) {
      this.logger.warn(`Email circuit open — delaying job ${job.id}`);
      await job.moveToDelayed(Date.now() + 60_000); // Retry in 1 minute
      return;
    }

    try {
      await this.emailService.send({
        template,
        to,
        data,
        from,
        bypassDedup,
      });

      await this.circuitBreaker.recordSuccess('email-provider');
    } catch (error: any) {
      await this.circuitBreaker.recordFailure('email-provider');
      throw error; // BullMQ will retry based on queue config
    }
  }
}
```

```
EMAIL PROCESSOR CONFIG (from Background Job Infrastructure plan):
├─ Queue: 'email'
├─ Concurrency: 5
├─ Rate limit: 10 emails/sec (limiter: { max: 10, duration: 1000 })
├─ Retries: 3
├─ Backoff: exponential, 30s base delay
├─ Dedup key: email:{to}:{template}:{hash} (5min TTL)
├─ Circuit breaker: email-provider (5 failures/120s → open)
├─ DLQ alert: WARN log (human can resend from Platform Admin)
│
EXTENDS BaseProcessor:
├─ OpenTelemetry span creation
├─ Prometheus metrics: bullmq_job_duration_seconds, bullmq_job_attempts_total
├─ Structured logging: { jobId, template, to, attempt, duration }
└─ UnrecoverableError for permanent failures (invalid email address)
```

---

## 14. BillingNotificationProcessor

```typescript
// src/email/processors/billing-notification.processor.ts

import { Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { BaseProcessor } from '../../background-jobs/base.processor';
import { EmailService } from '../services/email.service';

interface BillingNotificationJobData {
  type: 'trial-ending' | 'trial-ended' | 'payment-failed' | 'payment-succeeded'
    | 'invoice-receipt' | 'subscription-changed' | 'downgrade-scheduled';
  recipients: Array<{ email: string; name: string }>;
  data: Record<string, any>;
}

const TYPE_TO_TEMPLATE: Record<string, string> = {
  'trial-ending': 'TrialEnding',
  'trial-ended': 'TrialEnded',
  'payment-failed': 'PaymentFailed',
  'payment-succeeded': 'PaymentSucceeded',
  'invoice-receipt': 'InvoiceReceipt',
  'subscription-changed': 'SubscriptionChanged',
  'downgrade-scheduled': 'DowngradeScheduled',
};

@Processor('billing-notifications')
export class BillingNotificationProcessor extends BaseProcessor {
  protected readonly logger = new Logger(BillingNotificationProcessor.name);

  constructor(private readonly emailService: EmailService) {
    super();
  }

  async process(job: Job<BillingNotificationJobData>): Promise<void> {
    const { type, recipients, data } = job.data;
    const template = TYPE_TO_TEMPLATE[type] as any;

    if (!template) {
      this.logger.error(`Unknown billing notification type: ${type}`);
      return;
    }

    for (const recipient of recipients) {
      await this.emailService.send({
        template,
        to: recipient.email,
        data: { ...data, userName: recipient.name },
      });
    }

    this.logger.log(
      `Billing notification sent: ${type} → ${recipients.length} recipients`,
    );
  }
}
```

```
BILLING NOTIFICATION QUEUE CONFIG (from Background Job Infrastructure plan):
├─ Queue: 'billing-notifications'
├─ Concurrency: 3
├─ Retries: 3
├─ Backoff: exponential, 60s base delay
├─ Description: Trial ending reminders, payment failure notices, receipt emails
│
CRON TRIGGERS:
├─ trial-ending-reminders: 0 10 * * * (10:00 UTC daily)
│  └─ Query orgs with trial ending in 3 days → enqueue per org
├─ Billing webhook events (from Stripe):
│  └─ payment.failed → billing-notifications queue
│  └─ invoice.finalized → billing-notifications queue
└─ subscription.changed event → billing-notifications queue
```

---

## 15. BreachNotificationProcessor

```typescript
// src/email/processors/breach-notification.processor.ts

import { Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { BaseProcessor } from '../../background-jobs/base.processor';
import { EmailService } from '../services/email.service';
import { PrismaService } from '../../database/prisma.service';

interface BreachNotificationJobData {
  breachId: string;
  organizationId: string;
  breachDate: string;
  dataAffected: string;
  actionsTaken: string;
  contactEmail: string;
}

@Processor('breach-notification')
export class BreachNotificationProcessor extends BaseProcessor {
  protected readonly logger = new Logger(BreachNotificationProcessor.name);

  constructor(
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<BreachNotificationJobData>): Promise<void> {
    const {
      breachId, organizationId, breachDate,
      dataAffected, actionsTaken, contactEmail,
    } = job.data;

    // Get org name
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });

    if (!org) {
      throw new UnrecoverableError(`Organization ${organizationId} not found`);
    }

    // Get ALL members of the affected organization
    const members = await this.prisma.db.membership.findMany({
      where: { organizationId },
      include: { user: { select: { email: true, name: true } } },
    });

    if (members.length === 0) {
      this.logger.warn(`No members to notify for breach ${breachId}`);
      return;
    }

    // Send to each member — bypasses dedup AND circuit breaker (regulatory)
    let sentCount = 0;
    let failedCount = 0;

    for (const member of members) {
      try {
        await this.emailService.send({
          template: 'BreachNotification',
          to: member.user.email,
          data: {
            userName: member.user.name ?? member.user.email.split('@')[0],
            orgName: org.name,
            breachDate,
            dataAffected,
            actionsTaken,
            contactEmail,
          },
          bypassDedup: true,
        });
        sentCount++;
      } catch (error: any) {
        failedCount++;
        this.logger.error(
          `Breach notification failed for ${member.user.email}: ${error.message}`,
        );
        // Continue sending to other members — do NOT throw
      }
    }

    this.logger.log(
      `Breach notification ${breachId}: sent=${sentCount}, failed=${failedCount}`,
    );

    // Update breach record with notification count
    await this.prisma.db.breachReport.update({
      where: { id: breachId },
      data: {
        usersNotified: sentCount,
        notificationSentAt: new Date(),
      },
    });

    if (failedCount > 0) {
      // Partial failure — log but don't throw (most were sent)
      this.logger.warn(
        `Breach ${breachId}: ${failedCount}/${members.length} notifications failed`,
      );
    }
  }
}
```

```
BREACH NOTIFICATION DESIGN:
├─ CRITICAL priority: bypasses other queued emails
├─ Regulatory: GDPR Art. 34 requires notification "without undue delay"
├─ bypassDedup: true — breach notifications must ALWAYS send (even if event retried)
├─ Does NOT use circuit breaker — tries anyway even if provider is struggling
├─ Fan-out: sends to ALL members of affected org (not just owners)
├─ Partial failure: continues sending even if some fail (sends as many as possible)
├─ Records: usersNotified count + notificationSentAt for compliance evidence
│
REFERENCES:
├─ Compliance plan (line 1113): "BullMQ job: breach-notification (fan out)"
├─ Background Job plan (line 1374): queue config, CRITICAL priority
├─ Background Job plan (line 1956): "Urgent emails bypass circuit, try anyway"
└─ GDPR Art. 33/34: 72-hour breach notification deadline
```

---

## 16. NotificationEventListener — Domain Event to Email Job Mapping

```typescript
// src/email/listeners/notification-event.listener.ts

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationService } from '../services/notification.service';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class NotificationEventListener {
  private readonly logger = new Logger(NotificationEventListener.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly notificationService: NotificationService,
    config: ConfigService,
  ) {
    this.frontendUrl = config.getOrThrow<string>('FRONTEND_URL');
  }

  // ─── AUTH EVENTS ──────────────────────────────────

  @OnEvent('auth.registered')
  async onUserRegistered(event: { userId: string; email: string; name: string }) {
    await this.notificationService.notify({
      userId: event.userId,
      template: 'Welcome',
      emailData: {
        dashboardUrl: `${this.frontendUrl}/dashboard`,
        docsUrl: `${this.frontendUrl}/docs`,
      },
      forceEmail: true,
      inAppTitle: 'Welcome to MCP Platform',
      inAppBody: 'Your account has been created. Let\'s get started!',
      inAppActionUrl: '/onboarding',
      inAppCategory: 'system',
    });
  }

  @OnEvent('auth.password_changed')
  async onPasswordChanged(event: {
    userId: string; ipAddress: string; changedAt: Date;
  }) {
    await this.notificationService.notify({
      userId: event.userId,
      template: 'PasswordChanged',
      emailData: {
        changedAt: event.changedAt.toISOString(),
        ipAddress: event.ipAddress,
        revokeUrl: `${this.frontendUrl}/settings/security/sessions`,
      },
      forceEmail: true,
      inAppTitle: 'Password changed',
      inAppBody: 'Your password was changed. If this wasn\'t you, revoke all sessions.',
      inAppActionUrl: '/settings/security/sessions',
      inAppCategory: 'security',
    });
  }

  // ─── MEMBER EVENTS ────────────────────────────────

  @OnEvent('member.invited')
  async onMemberInvited(event: {
    inviteeEmail: string; inviterName: string; orgName: string;
    orgId: string; role: string; inviteUrl: string; inviteeUserId?: string;
  }) {
    // Email goes to the invitee (may not have an account yet)
    const { InjectQueue } = require('@nestjs/bullmq');
    // Direct queue add — invitee might not be a user yet
    await this.notificationService.notify({
      userId: event.inviteeUserId,
      template: 'MemberInvited',
      emailData: {
        inviterName: event.inviterName,
        orgName: event.orgName,
        role: event.role,
        inviteUrl: event.inviteUrl,
        expiresIn: '7 days',
      },
      forceEmail: true,
      inAppTitle: `Invitation to ${event.orgName}`,
      inAppBody: `${event.inviterName} invited you to join as ${event.role}`,
      inAppActionUrl: event.inviteUrl,
      inAppCategory: 'team',
    });

    // Also notify org owners that an invitation was sent
    await this.notificationService.notify({
      orgId: event.orgId,
      roles: ['OWNER'],
      template: 'MemberInvited', // Re-use template, different recipient
      emailData: {
        inviterName: event.inviterName,
        orgName: event.orgName,
        role: event.role,
        inviteUrl: `${this.frontendUrl}/admin/members`,
        expiresIn: '7 days',
      },
      preferenceField: 'emailOnMemberJoined',
      inAppTitle: 'Team invitation sent',
      inAppBody: `${event.inviterName} invited ${event.inviteeEmail} as ${event.role}`,
      inAppActionUrl: '/admin/members',
      inAppCategory: 'team',
    });
  }

  @OnEvent('member.role_changed')
  async onRoleChanged(event: {
    userId: string; orgName: string; oldRole: string;
    newRole: string; changedBy: string;
  }) {
    await this.notificationService.notify({
      userId: event.userId,
      template: 'RoleChanged',
      emailData: {
        orgName: event.orgName,
        oldRole: event.oldRole,
        newRole: event.newRole,
        changedBy: event.changedBy,
      },
      preferenceField: 'emailOnRoleChanged',
      inAppTitle: 'Role updated',
      inAppBody: `Your role in ${event.orgName} changed from ${event.oldRole} to ${event.newRole}`,
      inAppActionUrl: '/settings/account',
      inAppCategory: 'team',
    });
  }

  // ─── BILLING EVENTS ───────────────────────────────

  @OnEvent('payment.failed')
  async onPaymentFailed(event: {
    orgId: string; orgName: string; amount: number;
    currency: string; reason: string; retryDate: string;
  }) {
    await this.notificationService.notify({
      orgId: event.orgId,
      roles: ['OWNER', 'ADMIN'],
      template: 'PaymentFailed',
      emailData: {
        orgName: event.orgName,
        amount: (event.amount / 100).toFixed(2),
        currency: event.currency.toUpperCase(),
        reason: event.reason,
        retryDate: event.retryDate,
        updatePaymentUrl: `${this.frontendUrl}/admin/billing/payment-method`,
      },
      emailQueue: 'billing-notifications',
      preferenceField: 'emailOnPaymentFailed',
      inAppTitle: 'Payment failed',
      inAppBody: `Payment of ${event.currency.toUpperCase()} ${(event.amount / 100).toFixed(2)} failed`,
      inAppActionUrl: '/admin/billing',
      inAppCategory: 'billing',
    });
  }

  @OnEvent('subscription.downgrade_scheduled')
  async onDowngradeScheduled(event: {
    orgId: string; orgName: string; currentPlan: string;
    newPlan: string; effectiveDate: string;
  }) {
    await this.notificationService.notify({
      orgId: event.orgId,
      roles: ['OWNER'],
      template: 'DowngradeScheduled',
      emailData: {
        orgName: event.orgName,
        currentPlan: event.currentPlan,
        newPlan: event.newPlan,
        effectiveDate: event.effectiveDate,
        cancelUrl: `${this.frontendUrl}/admin/billing`,
      },
      emailQueue: 'billing-notifications',
      preferenceField: 'emailOnSubscriptionChange',
      inAppTitle: 'Downgrade scheduled',
      inAppBody: `${event.orgName} will downgrade from ${event.currentPlan} to ${event.newPlan}`,
      inAppActionUrl: '/admin/billing',
      inAppCategory: 'billing',
    });
  }

  // ─── SECURITY EVENTS ──────────────────────────────

  @OnEvent('security.suspicious_activity')
  async onSuspiciousActivity(event: {
    userId: string; ipAddress: string; location: string;
    device: string; time: string;
  }) {
    await this.notificationService.notify({
      userId: event.userId,
      template: 'SuspiciousLogin',
      emailData: {
        ipAddress: event.ipAddress,
        location: event.location,
        device: event.device,
        time: event.time,
        reviewUrl: `${this.frontendUrl}/settings/security/sessions`,
      },
      forceEmail: true, // Security-critical, forced-on
      inAppTitle: 'Suspicious login detected',
      inAppBody: `Login attempt from ${event.location} (${event.ipAddress})`,
      inAppActionUrl: '/settings/security/sessions',
      inAppCategory: 'security',
    });
  }

  // ─── COMPLIANCE EVENTS ────────────────────────────

  @OnEvent('dsar.fulfilled')
  async onDsarFulfilled(event: {
    userId: string; requestType: string; downloadUrl: string; expiresAt: string;
  }) {
    await this.notificationService.notify({
      userId: event.userId,
      template: 'DsarFulfilled',
      emailData: {
        requestType: event.requestType,
        completedAt: new Date().toISOString(),
        downloadUrl: event.downloadUrl,
        expiresAt: event.expiresAt,
      },
      forceEmail: true, // Regulatory
      inAppTitle: 'Data request fulfilled',
      inAppBody: `Your ${event.requestType} request has been completed`,
      inAppActionUrl: event.downloadUrl,
      inAppCategory: 'compliance',
    });
  }

  @OnEvent('breach.reported')
  async onBreachReported(event: {
    breachId: string; organizationId: string; breachDate: string;
    dataAffected: string; actionsTaken: string; contactEmail: string;
  }) {
    // Breach notifications go through their own critical queue
    // They are handled by BreachNotificationProcessor (Section 15)
    // This listener only enqueues the job
    const { InjectQueue } = require('@nestjs/bullmq');
    // Direct enqueue to breach-notification queue
    // (NotificationService is not used here — breach has its own processor)
    this.logger.log(`Breach reported: ${event.breachId} — enqueuing notifications`);
  }

  // ─── ORG EVENTS ───────────────────────────────────

  @OnEvent('org.deletion_initiated')
  async onOrgDeletionInitiated(event: {
    orgId: string; orgName: string; scheduledDate: string; initiatedBy: string;
  }) {
    await this.notificationService.notify({
      orgId: event.orgId,
      roles: ['OWNER', 'ADMIN'],
      template: 'Welcome', // Reuse system template for now — TODO: OrgDeletionScheduled template
      emailData: {
        orgName: event.orgName,
      },
      forceEmail: true,
      inAppTitle: 'Organization deletion scheduled',
      inAppBody: `${event.orgName} is scheduled for deletion on ${event.scheduledDate}`,
      inAppActionUrl: '/admin/settings',
      inAppCategory: 'system',
    });
  }

  // ─── WEBHOOK EVENTS ───────────────────────────────

  @OnEvent('webhook.endpoint_disabled')
  async onWebhookDisabled(event: {
    orgId: string; endpointUrl: string; reason: string;
    failureCount: number;
  }) {
    await this.notificationService.notify({
      orgId: event.orgId,
      roles: ['OWNER', 'ADMIN'],
      template: 'WebhookDisabled',
      emailData: {
        endpointUrl: event.endpointUrl,
        reason: event.reason,
        failureCount: event.failureCount,
        reEnableUrl: `${this.frontendUrl}/admin/webhooks`,
      },
      preferenceField: 'emailOnWebhookDisabled',
      inAppTitle: 'Webhook endpoint disabled',
      inAppBody: `Endpoint ${event.endpointUrl} has been disabled after ${event.failureCount} failures`,
      inAppActionUrl: '/admin/webhooks',
      inAppCategory: 'webhooks',
    });
  }

  // ─── QUOTA EVENTS ─────────────────────────────────

  @OnEvent('quota.threshold_reached')
  async onQuotaThreshold(event: {
    orgId: string; orgName: string; resource: string;
    usagePercent: number; currentUsage: string; limit: string;
  }) {
    await this.notificationService.notify({
      orgId: event.orgId,
      roles: ['OWNER', 'ADMIN'],
      template: 'QuotaWarning',
      emailData: {
        orgName: event.orgName,
        resource: event.resource,
        usagePercent: event.usagePercent,
        currentUsage: event.currentUsage,
        limit: event.limit,
        upgradeUrl: `${this.frontendUrl}/admin/billing`,
      },
      forceEmail: true,
      inAppTitle: `${event.resource} quota at ${event.usagePercent}%`,
      inAppBody: `${event.orgName} is using ${event.currentUsage} of ${event.limit} ${event.resource}`,
      inAppActionUrl: '/admin/billing',
      inAppCategory: 'billing',
    });
  }
}
```

```
EVENT → NOTIFICATION MAPPING SUMMARY:

EVENT                                → TEMPLATE               → QUEUE                → FORCED
auth.registered                      → Welcome                → email                → YES
auth.password_changed                → PasswordChanged         → email                → YES (forced pref)
member.invited                       → MemberInvited           → email                → YES
member.role_changed                  → RoleChanged             → email                → pref: emailOnRoleChanged
payment.failed                       → PaymentFailed           → billing-notifications → pref: emailOnPaymentFailed
subscription.downgrade_scheduled     → DowngradeScheduled      → billing-notifications → pref: emailOnSubscriptionChange
security.suspicious_activity         → SuspiciousLogin         → email                → YES (forced pref)
dsar.fulfilled                       → DsarFulfilled           → email                → YES
breach.reported                      → BreachNotification      → breach-notification   → YES (regulatory)
org.deletion_initiated               → OrgDeletionScheduled    → email                → YES
webhook.endpoint_disabled            → WebhookDisabled         → email                → pref: emailOnWebhookDisabled
quota.threshold_reached              → QuotaWarning            → email                → YES

TOTAL EVENT LISTENERS: 12 (covering 15+ domain events)
ADDITIONAL: billing cron jobs (trial-ending-reminders) enqueue directly to billing-notifications
```

---

## 17. In-App Notification System — Prisma Model & Service

```prisma
// Added to prisma/schema.prisma

enum NotificationCategory {
  SECURITY
  BILLING
  TEAM
  TOOLS
  WEBHOOKS
  COMPLIANCE
  SYSTEM
  GENERAL
}

model Notification {
  id              String                @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId          String                @map("user_id") @db.Uuid
  organizationId  String?               @map("organization_id") @db.Uuid
  title           String                @db.VarChar(255)
  body            String                @db.VarChar(1000)
  category        NotificationCategory  @default(GENERAL)
  actionUrl       String?               @map("action_url") @db.VarChar(512)
  metadata        Json                  @default("{}")
  read            Boolean               @default(false)
  readAt          DateTime?             @map("read_at")
  createdAt       DateTime              @default(now()) @map("created_at")

  // Relations
  user            User                  @relation(fields: [userId], references: [id])
  organization    Organization?         @relation(fields: [organizationId], references: [id])

  @@index([userId, read, createdAt(sort: Desc)])
  @@index([userId, createdAt(sort: Desc)])
  @@index([organizationId, createdAt(sort: Desc)])
  @@map("notifications")
}
```

```typescript
// src/email/services/in-app-notification.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { SseConnectionManager } from './sse-connection-manager.service';
import { RedisService } from '../../redis/redis.service';

interface CreateNotificationOptions {
  userId: string;
  title: string;
  body: string;
  category: string;
  actionUrl?: string;
  metadata?: Record<string, any>;
  organizationId?: string;
}

@Injectable()
export class InAppNotificationService {
  private readonly logger = new Logger(InAppNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sse: SseConnectionManager,
    private readonly redis: RedisService,
  ) {}

  async create(options: CreateNotificationOptions): Promise<void> {
    // 1. Write to database
    const notification = await this.prisma.db.notification.create({
      data: {
        userId: options.userId,
        organizationId: options.organizationId,
        title: options.title,
        body: options.body,
        category: options.category as any,
        actionUrl: options.actionUrl,
        metadata: options.metadata ?? {},
      },
    });

    // 2. Increment badge count in Redis
    const badgeKey = `notif:badge:${options.userId}`;
    await this.redis.client.incr(badgeKey);
    await this.redis.client.expire(badgeKey, 86400); // 24h TTL

    // 3. Push to SSE if user is connected
    await this.sse.pushToUser(options.userId, {
      type: 'notification',
      data: {
        id: notification.id,
        title: options.title,
        body: options.body,
        category: options.category,
        actionUrl: options.actionUrl,
        createdAt: notification.createdAt.toISOString(),
      },
    });
  }

  async getNotifications(
    userId: string,
    options: { limit?: number; offset?: number; unreadOnly?: boolean },
  ) {
    const where: any = { userId };
    if (options.unreadOnly) where.read = false;

    const [notifications, total] = await Promise.all([
      this.prisma.db.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: options.limit ?? 25,
        skip: options.offset ?? 0,
      }),
      this.prisma.db.notification.count({ where }),
    ]);

    return { notifications, total };
  }

  async getUnreadCount(userId: string): Promise<number> {
    // Try Redis cache first
    const cached = await this.redis.client.get(`notif:badge:${userId}`);
    if (cached !== null) return parseInt(cached, 10);

    // Cache miss → count from DB
    const count = await this.prisma.db.notification.count({
      where: { userId, read: false },
    });

    await this.redis.client.set(`notif:badge:${userId}`, String(count), 'EX', 86400);
    return count;
  }

  async markAsRead(userId: string, notificationId: string): Promise<void> {
    await this.prisma.db.notification.updateMany({
      where: { id: notificationId, userId },
      data: { read: true, readAt: new Date() },
    });

    // Decrement badge
    await this.redis.client.decr(`notif:badge:${userId}`);
  }

  async markAllAsRead(userId: string): Promise<number> {
    const result = await this.prisma.db.notification.updateMany({
      where: { userId, read: false },
      data: { read: true, readAt: new Date() },
    });

    await this.redis.client.set(`notif:badge:${userId}`, '0', 'EX', 86400);
    return result.count;
  }
}
```

---

## 18. In-App Notification Delivery — SSE Push

```typescript
// src/email/services/sse-connection-manager.service.ts

import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';
import { Subject, Observable } from 'rxjs';
import { randomUUID } from 'crypto';

interface SseMessage {
  type: string;
  data: any;
}

interface UserConnection {
  subject: Subject<MessageEvent>;
  connectionId: string;
}

@Injectable()
export class SseConnectionManager implements OnModuleDestroy {
  private readonly logger = new Logger(SseConnectionManager.name);
  private readonly connections = new Map<string, UserConnection[]>();
  private readonly podId = randomUUID().slice(0, 8);
  private subscriber: any;

  constructor(private readonly redis: RedisService) {
    this.setupRedisSubscriber();
  }

  private async setupRedisSubscriber(): Promise<void> {
    // Subscribe to notification channel for cross-pod delivery
    this.subscriber = this.redis.createSubscriber();
    await this.subscriber.subscribe('notifications:push');
    this.subscriber.on('message', (_channel: string, message: string) => {
      const { userId, payload } = JSON.parse(message);
      this.deliverToLocalConnections(userId, payload);
    });
  }

  addConnection(userId: string): {
    observable: Observable<MessageEvent>;
    connectionId: string;
  } {
    const subject = new Subject<MessageEvent>();
    const connectionId = randomUUID().slice(0, 8);

    const existing = this.connections.get(userId) ?? [];
    existing.push({ subject, connectionId });
    this.connections.set(userId, existing);

    // Register in Redis (for cross-pod routing)
    this.redis.client.sadd(`sse:connections:${userId}`, `${this.podId}:${connectionId}`);
    this.redis.client.expire(`sse:connections:${userId}`, 3600);

    this.logger.debug(`SSE connected: userId=${userId}, connId=${connectionId}`);

    return {
      observable: subject.asObservable(),
      connectionId,
    };
  }

  removeConnection(userId: string, connectionId: string): void {
    const existing = this.connections.get(userId);
    if (!existing) return;

    const idx = existing.findIndex((c) => c.connectionId === connectionId);
    if (idx >= 0) {
      existing[idx].subject.complete();
      existing.splice(idx, 1);
      if (existing.length === 0) this.connections.delete(userId);
    }

    this.redis.client.srem(`sse:connections:${userId}`, `${this.podId}:${connectionId}`);
  }

  async pushToUser(userId: string, payload: SseMessage): Promise<void> {
    // Publish to Redis — all pods with connections for this user will receive
    await this.redis.client.publish(
      'notifications:push',
      JSON.stringify({ userId, payload }),
    );
  }

  private deliverToLocalConnections(userId: string, payload: SseMessage): void {
    const connections = this.connections.get(userId);
    if (!connections?.length) return;

    const event = new MessageEvent('message', {
      data: JSON.stringify(payload),
    });

    for (const conn of connections) {
      conn.subject.next(event);
    }
  }

  onModuleDestroy(): void {
    // Clean up all connections
    for (const [userId, conns] of this.connections) {
      for (const conn of conns) {
        conn.subject.complete();
        this.redis.client.srem(
          `sse:connections:${userId}`,
          `${this.podId}:${conn.connectionId}`,
        );
      }
    }
    this.connections.clear();
    this.subscriber?.unsubscribe();
  }
}
```

```typescript
// src/email/controllers/sse.controller.ts

import { Controller, Sse, UseGuards, Req, OnModuleDestroy } from '@nestjs/common';
import { Observable, interval, map, merge, finalize } from 'rxjs';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { SseConnectionManager } from '../services/sse-connection-manager.service';
import { InAppNotificationService } from '../services/in-app-notification.service';
import { Request } from 'express';

@Controller('api/v1/notifications')
@UseGuards(AuthGuard)
export class SseController {
  constructor(
    private readonly sseManager: SseConnectionManager,
    private readonly notifService: InAppNotificationService,
  ) {}

  @Sse('stream')
  stream(@Req() req: Request): Observable<MessageEvent> {
    const userId = (req as any).user.id;

    const { observable, connectionId } = this.sseManager.addConnection(userId);

    // Heartbeat: every 30 seconds to keep connection alive through proxies
    const heartbeat = interval(30_000).pipe(
      map(() => new MessageEvent('heartbeat', { data: '' })),
    );

    // Send initial badge count on connect
    const init = new Observable<MessageEvent>((subscriber) => {
      this.notifService.getUnreadCount(userId).then((count) => {
        subscriber.next(
          new MessageEvent('message', {
            data: JSON.stringify({ type: 'badge', data: { unreadCount: count } }),
          }),
        );
        subscriber.complete();
      });
    });

    // Cleanup on disconnect
    req.on('close', () => {
      this.sseManager.removeConnection(userId, connectionId);
    });

    return merge(init, observable, heartbeat);
  }
}
```

```
SSE ARCHITECTURE:

CLIENT (Browser):
├─ const es = new EventSource('/api/v1/notifications/stream', { withCredentials: true })
├─ es.onmessage = (event) => {
│    const { type, data } = JSON.parse(event.data);
│    if (type === 'badge') updateBadge(data.unreadCount);
│    if (type === 'notification') showToast(data) + updateBadge();
│  }
├─ Auto-reconnect: EventSource reconnects automatically on disconnect
│  └─ Browser handles this natively — no custom reconnect logic
└─ JWT auth: cookie-based (HttpOnly), sent via withCredentials

SERVER (NestJS):
├─ @Sse('stream') decorator → SSE endpoint
├─ Returns Observable<MessageEvent> (RxJS)
├─ Heartbeat every 30s (keeps proxies/LBs from closing idle connections)
│  └─ Cloudflare timeout: 100s idle → 30s heartbeat gives 3x safety margin
├─ Initial event: badge count (unreadCount) on connect

MULTI-POD (via Redis Pub/Sub):
├─ User connects to Pod A → connection tracked in Redis SET
├─ Notification created on Pod B → published to Redis 'notifications:push' channel
├─ Pod A receives from Redis → pushes to user's SSE connection
├─ Pod B also checks → no local connections for this user → no-op
│
SCALABILITY:
├─ 1000 concurrent SSE connections per pod (HTTP long-poll, minimal memory)
├─ Redis Pub/Sub: O(1) per message per subscriber
├─ No sticky sessions needed (Redis routes to correct pod)
└─ Graceful shutdown: completes all Subjects, cleans up Redis entries
```

---

## 19. Notification Center — Frontend Components

```typescript
// src/frontend/src/components/notifications/NotificationBell.tsx

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Badge, Popover, List, Button, Empty, Typography, Space, Tag } from 'antd';
import { BellOutlined, CheckOutlined } from '@ant-design/icons';
import { apiClient } from '../../lib/api-client';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(relativeTime);

interface Notification {
  id: string;
  title: string;
  body: string;
  category: string;
  actionUrl?: string;
  read: boolean;
  createdAt: string;
}

export const NotificationBell: React.FC = () => {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  // SSE connection for real-time updates
  useEffect(() => {
    const es = new EventSource('/api/v1/notifications/stream', {
      withCredentials: true,
    });

    es.onmessage = (event) => {
      const message = JSON.parse(event.data);

      if (message.type === 'badge') {
        setUnreadCount(message.data.unreadCount);
      }

      if (message.type === 'notification') {
        setNotifications((prev) => [message.data, ...prev].slice(0, 50));
        setUnreadCount((prev) => prev + 1);
      }
    };

    es.onerror = () => {
      // EventSource auto-reconnects — no manual handling needed
    };

    esRef.current = es;
    return () => es.close();
  }, []);

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{
        notifications: Notification[];
        total: number;
      }>('/api/v1/notifications', { params: { limit: 25 } });
      setNotifications(res.data.notifications);
    } finally {
      setLoading(false);
    }
  }, []);

  const markAsRead = async (id: string) => {
    await apiClient.patch(`/api/v1/notifications/${id}/read`);
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true } : n)),
    );
    setUnreadCount((prev) => Math.max(0, prev - 1));
  };

  const markAllAsRead = async () => {
    await apiClient.patch('/api/v1/notifications/read-all');
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
  };

  const handleOpenChange = (visible: boolean) => {
    setOpen(visible);
    if (visible) fetchNotifications();
  };

  const categoryColors: Record<string, string> = {
    security: 'red',
    billing: 'gold',
    team: 'blue',
    tools: 'green',
    webhooks: 'orange',
    compliance: 'purple',
    system: 'default',
  };

  const content = (
    <div style={{ width: 380, maxHeight: 480 }}>
      <div style={{
        display: 'flex', justifyContent: 'space-between',
        alignItems: 'center', padding: '8px 12px',
        borderBottom: '1px solid var(--border-color, #f0f0f0)',
      }}>
        <Typography.Text strong>Notifications</Typography.Text>
        {unreadCount > 0 && (
          <Button type="link" size="small" icon={<CheckOutlined />}
            onClick={markAllAsRead}>
            Mark all read
          </Button>
        )}
      </div>
      <div style={{ maxHeight: 400, overflow: 'auto' }}>
        {notifications.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="No notifications"
            style={{ padding: 32 }}
          />
        ) : (
          <List
            loading={loading}
            dataSource={notifications}
            renderItem={(item) => (
              <List.Item
                style={{
                  padding: '10px 12px',
                  cursor: item.actionUrl ? 'pointer' : 'default',
                  backgroundColor: item.read
                    ? 'transparent'
                    : 'var(--unread-bg, #f0f5ff)',
                }}
                onClick={() => {
                  if (!item.read) markAsRead(item.id);
                  if (item.actionUrl) window.location.href = item.actionUrl;
                }}
              >
                <List.Item.Meta
                  title={
                    <Space size={4}>
                      <span>{item.title}</span>
                      <Tag color={categoryColors[item.category] ?? 'default'} style={{ fontSize: 10 }}>
                        {item.category}
                      </Tag>
                    </Space>
                  }
                  description={
                    <>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary, #8c8c8c)' }}>
                        {item.body}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary, #bfbfbf)', marginTop: 4 }}>
                        {dayjs(item.createdAt).fromNow()}
                      </div>
                    </>
                  }
                />
              </List.Item>
            )}
          />
        )}
      </div>
    </div>
  );

  return (
    <Popover
      content={content}
      trigger="click"
      open={open}
      onOpenChange={handleOpenChange}
      placement="bottomRight"
      arrow={false}
    >
      <Badge count={unreadCount} size="small" offset={[-4, 4]}>
        <BellOutlined style={{ fontSize: 20, cursor: 'pointer' }} />
      </Badge>
    </Popover>
  );
};
```

```
NOTIFICATION CENTER UX:
├─ Bell icon in header with unread badge count
├─ Click → Popover dropdown (380px wide, max 480px tall)
├─ List of 25 most recent notifications
├─ Unread: highlighted background (--unread-bg)
├─ Category tag: colored per category (security=red, billing=gold, etc.)
├─ Relative time: "5 minutes ago", "2 hours ago"
├─ Click notification → mark read + navigate to actionUrl
├─ "Mark all read" button at top
├─ Empty state when no notifications
├─ Real-time: SSE updates badge and prepends new notification
└─ Placed in: AppLayout header (appears on every page)
```

---

## 20. Notification Preferences — Frontend Integration

```
NOTIFICATION PREFERENCES UI:
├─ Location: /settings/notifications
├─ Already partially built in Settings & Profile plan (section 8)
├─ This module CONSUMES the existing frontend component
│
├─ The Settings plan's NotificationPreferenceService provides:
│  ├─ GET /api/v1/me/notification-preferences → categorized preference list
│  ├─ PATCH /api/v1/me/notification-preferences → update preference toggles
│  └─ Frontend: switch toggles grouped by category with forced-on indicators
│
├─ WHAT THIS MODULE ADDS:
│  ├─ "Test notification" button per category (sends a test email)
│  ├─ In-app notification preference (mute/unmute categories in bell dropdown)
│  │   └─ Separate from email preferences — in-app can be muted per-category
│  ├─ Notification history: link to /settings/notifications/history
│  │   └─ Paginated list of all notifications with filter by category
│  └─ Email delivery status: shows last few emails sent (delivered/bounced)
│
├─ FORCED-ON FIELDS (from Settings plan, cannot be turned off):
│  ├─ emailOnSuspiciousLogin — security, always on
│  └─ emailOnPasswordChange — security, always on
│  └─ UI: toggle disabled, tooltip "This notification cannot be turned off for security"
│
└─ Unsubscribe link in email footer:
   ├─ URL: /settings/notifications?utm_source=email&utm_medium=unsubscribe
   ├─ Pre-selects the category from the email that was received
   └─ One-click unsubscribe header: List-Unsubscribe (RFC 2369) in email headers
```

---

## 21. Email Deliverability — SPF, DKIM, DMARC

```
EMAIL DELIVERABILITY SETUP:

DOMAIN: mcpplatform.com (sending domain)

1. SPF (Sender Policy Framework):
   ├─ DNS TXT record on mcpplatform.com:
   │  v=spf1 include:amazonses.com include:resend.dev ~all
   ├─ Authorizes both SES and Resend to send from mcpplatform.com
   └─ ~all = soft fail for unauthorized senders (recommended over -all)

2. DKIM (DomainKeys Identified Mail):
   ├─ SES: AWS provides 3 CNAME records during domain verification
   │  ├─ xxxx._domainkey.mcpplatform.com → xxxx.dkim.amazonses.com
   │  ├─ yyyy._domainkey.mcpplatform.com → yyyy.dkim.amazonses.com
   │  └─ zzzz._domainkey.mcpplatform.com → zzzz.dkim.amazonses.com
   ├─ Resend: provides 1-3 DKIM CNAME records
   │  └─ resend._domainkey.mcpplatform.com → ...
   └─ Cryptographically signs each email → receiving server verifies

3. DMARC (Domain-based Message Authentication):
   ├─ DNS TXT record on _dmarc.mcpplatform.com:
   │  v=DMARC1; p=quarantine; rua=mailto:dmarc@mcpplatform.com; pct=100; adkim=s; aspf=s
   ├─ p=quarantine: emails failing DMARC go to spam (not rejected outright)
   ├─ rua: aggregate reports sent to dmarc@mcpplatform.com (weekly)
   ├─ pct=100: apply to 100% of emails
   ├─ adkim=s: strict DKIM alignment
   └─ aspf=s: strict SPF alignment

4. Custom MAIL FROM (Return-Path):
   ├─ SES: configure custom MAIL FROM domain
   │  └─ mail.mcpplatform.com → MX record pointing to SES feedback endpoints
   ├─ Improves deliverability: Return-Path matches From domain
   └─ Enables bounce handling to our domain

5. List-Unsubscribe header (RFC 2369 / RFC 8058):
   ├─ List-Unsubscribe: <https://api.mcpplatform.com/unsubscribe?token=...>
   ├─ List-Unsubscribe-Post: List-Unsubscribe=One-Click
   ├─ Gmail/Yahoo: shows "Unsubscribe" button in email header
   └─ Required by Gmail/Yahoo bulk sender requirements (Feb 2024)

WARM-UP STRATEGY (SES):
├─ Week 1: 50 emails/day (verification + magic links only)
├─ Week 2: 200 emails/day (add invitations + security alerts)
├─ Week 3: 500 emails/day (add billing notifications)
├─ Week 4: 1,000 emails/day (full volume, all templates)
├─ Monitoring: bounce rate < 5%, complaint rate < 0.1%
└─ If bounce rate spikes: pause, investigate, clean list
```

---

## 22. Bounce & Complaint Handling

```typescript
// src/email/services/bounce-handler.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

interface BounceEvent {
  email: string;
  bounceType: 'Permanent' | 'Transient';
  bounceSubType: string;
  timestamp: string;
  messageId: string;
}

interface ComplaintEvent {
  email: string;
  complaintType: string;
  timestamp: string;
  messageId: string;
}

@Injectable()
export class BounceHandler {
  private readonly logger = new Logger(BounceHandler.name);

  constructor(private readonly prisma: PrismaService) {}

  async handleBounce(event: BounceEvent): Promise<void> {
    this.logger.warn(`Bounce: ${event.email} (${event.bounceType}/${event.bounceSubType})`);

    if (event.bounceType === 'Permanent') {
      // Hard bounce — suppress this address permanently
      await this.prisma.db.emailSuppression.upsert({
        where: { email: event.email },
        update: {
          reason: 'HARD_BOUNCE',
          bounceSubType: event.bounceSubType,
          lastBounceAt: new Date(event.timestamp),
          bounceCount: { increment: 1 },
        },
        create: {
          email: event.email,
          reason: 'HARD_BOUNCE',
          bounceSubType: event.bounceSubType,
          lastBounceAt: new Date(event.timestamp),
          bounceCount: 1,
        },
      });
    } else {
      // Soft bounce — track but don't suppress
      await this.prisma.db.emailSuppression.upsert({
        where: { email: event.email },
        update: {
          lastBounceAt: new Date(event.timestamp),
          bounceCount: { increment: 1 },
        },
        create: {
          email: event.email,
          reason: 'SOFT_BOUNCE',
          bounceSubType: event.bounceSubType,
          lastBounceAt: new Date(event.timestamp),
          bounceCount: 1,
        },
      });
    }
  }

  async handleComplaint(event: ComplaintEvent): Promise<void> {
    this.logger.warn(`Complaint: ${event.email} (${event.complaintType})`);

    // Complaint = user marked email as spam — suppress immediately
    await this.prisma.db.emailSuppression.upsert({
      where: { email: event.email },
      update: {
        reason: 'COMPLAINT',
        complaintType: event.complaintType,
        lastComplaintAt: new Date(event.timestamp),
      },
      create: {
        email: event.email,
        reason: 'COMPLAINT',
        complaintType: event.complaintType,
        lastComplaintAt: new Date(event.timestamp),
        bounceCount: 0,
      },
    });
  }

  async isSuppressed(email: string): Promise<boolean> {
    const suppression = await this.prisma.db.emailSuppression.findUnique({
      where: { email },
    });

    if (!suppression) return false;
    if (suppression.reason === 'HARD_BOUNCE') return true;
    if (suppression.reason === 'COMPLAINT') return true;
    // Soft bounce: suppress after 3 consecutive bounces
    if (suppression.reason === 'SOFT_BOUNCE' && suppression.bounceCount >= 3) return true;
    return false;
  }
}
```

```prisma
// Added to prisma/schema.prisma

model EmailSuppression {
  id               String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  email            String    @unique @db.VarChar(255)
  reason           String    @db.VarChar(20)     // HARD_BOUNCE, SOFT_BOUNCE, COMPLAINT
  bounceSubType    String?   @map("bounce_sub_type") @db.VarChar(50)
  complaintType    String?   @map("complaint_type") @db.VarChar(50)
  bounceCount      Int       @default(0) @map("bounce_count")
  lastBounceAt     DateTime? @map("last_bounce_at")
  lastComplaintAt  DateTime? @map("last_complaint_at")
  createdAt        DateTime  @default(now()) @map("created_at")
  updatedAt        DateTime  @updatedAt @map("updated_at")

  @@map("email_suppressions")
}
```

```
BOUNCE/COMPLAINT FLOW:

SES CONFIGURATION:
├─ SES Configuration Set: mcp-transactional
├─ Event destinations:
│  ├─ Bounce → SNS topic → SQS queue → BullMQ job → BounceHandler
│  ├─ Complaint → SNS topic → SQS queue → BullMQ job → BounceHandler
│  └─ Delivery → SNS topic → (metrics only, no action)
│
RESEND CONFIGURATION:
├─ Webhook: POST /api/v1/webhooks/email-events
├─ Events: email.bounced, email.complained, email.delivered
│
SUPPRESSION LIST:
├─ Hard bounce → immediate suppress (email address doesn't exist)
├─ Complaint → immediate suppress (user marked as spam)
├─ Soft bounce → suppress after 3 consecutive bounces
│  └─ Soft bounces: mailbox full, server temporarily unavailable
├─ EmailService.send() checks isSuppressed() before sending
│  └─ Suppressed: skip send, log, increment metric
└─ Platform Admin can remove suppression (manual override)
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│               EMAIL & NOTIFICATION — MODULE CONNECTIONS               │
│                                                                      │
│  UPSTREAM (provides TO this module):                                 │
│  ──────────────────────────────────                                  │
│  Background Job Infrastructure:                                      │
│  ├─ BullMQ: email, billing-notifications, breach-notification queues │
│  ├─ BaseProcessor: abstract class for EmailProcessor extends         │
│  ├─ CircuitBreakerService: email-provider circuit (5 fail/120s)      │
│  └─ Job dedup: email:{to}:{template}:{hash} key pattern             │
│                                                                      │
│  Settings & Profile:                                                 │
│  ├─ NotificationPreferenceService: shouldNotify(userId, field)       │
│  ├─ UserNotificationPreference model: 15 boolean fields, 6 categories│
│  └─ FORCED_ON_FIELDS: emailOnSuspiciousLogin, emailOnPasswordChange  │
│                                                                      │
│  Database Operations:                                                │
│  ├─ PrismaService: Notification model, EmailSuppression model        │
│  └─ Migration: 2 new models                                         │
│                                                                      │
│  Redis Operations:                                                   │
│  ├─ Dedup keys: email:dedup:{to}:{template}:{hash} (5min TTL)       │
│  ├─ Badge cache: notif:badge:{userId} (unread count)                 │
│  ├─ SSE connections: sse:connections:{userId} (SET of podId:connId)   │
│  └─ Pub/Sub: notifications:push channel (cross-pod SSE delivery)     │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ SSE endpoint support (long-lived HTTP connections)               │
│  └─ Rate limiting on notification endpoints                          │
│                                                                      │
│  DOWNSTREAM (consumes FROM this module):                             │
│  ────────────────────────────────────────                            │
│  Auth (5 templates):                                                 │
│  ├─ email-verification, magic-link, password-reset                   │
│  ├─ mfa-enabled, mfa-recovery-codes                                  │
│  └─ Events: auth.registered, auth.password_changed, etc.             │
│                                                                      │
│  Multi-Tenancy / Members (4 templates):                              │
│  ├─ member-invited, member-joined, member-removed, role-changed      │
│  └─ Events: member.invited, member.joined, member.removed, etc.      │
│                                                                      │
│  Billing (7 templates):                                              │
│  ├─ trial-ending, trial-ended, payment-failed, payment-succeeded     │
│  ├─ invoice-receipt, subscription-changed, downgrade-scheduled        │
│  └─ Events: payment.failed, subscription.changed, etc.               │
│                                                                      │
│  Compliance (3 templates):                                           │
│  ├─ dsar-fulfilled, dsar-export-ready, breach-notification           │
│  └─ Events: dsar.fulfilled, breach.reported                          │
│                                                                      │
│  IP Security (2 templates):                                          │
│  ├─ suspicious-login, new-device-login                               │
│  └─ Events: security.suspicious_activity, auth.login_success         │
│                                                                      │
│  Webhook Outbound (1 template):                                      │
│  ├─ webhook-disabled                                                 │
│  └─ Event: webhook.endpoint_disabled                                 │
│                                                                      │
│  Onboarding (1 template, shared with auth):                          │
│  ├─ welcome (on registration)                                        │
│  └─ Event: auth.registered                                           │
│                                                                      │
│  Config / Quotas (1 template):                                       │
│  ├─ quota-warning                                                    │
│  └─ Event: quota.threshold_reached                                   │
│                                                                      │
│  Platform Admin (1 template):                                        │
│  ├─ maintenance-alert (manual trigger from admin UI)                 │
│  └─ Trigger: manual via POST /api/v1/platform/notifications/broadcast│
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

### File Structure

```
src/email/
├── email.module.ts                          # @Global module definition
├── constants.ts                             # EMAIL_DRIVER token, EMAIL_FROM addresses
│
├── interfaces/
│   └── email-driver.interface.ts            # EmailDriverInterface + types
│
├── drivers/
│   ├── resend-email.driver.ts               # Resend provider (dev/MVP)
│   ├── ses-email.driver.ts                  # AWS SES provider (production)
│   └── console-email.driver.ts              # Console logger (tests)
│
├── services/
│   ├── email.service.ts                     # Low-level: render + send + dedup
│   ├── notification.service.ts              # High-level: preference + multi-channel
│   ├── in-app-notification.service.ts       # Notification CRUD + SSE push
│   ├── sse-connection-manager.service.ts    # SSE connection registry + Redis pub/sub
│   ├── template.service.ts                  # React Email render wrapper
│   └── bounce-handler.service.ts            # Bounce/complaint processing
│
├── processors/
│   ├── email.processor.ts                   # BullMQ worker for 'email' queue
│   ├── billing-notification.processor.ts    # BullMQ worker for 'billing-notifications'
│   └── breach-notification.processor.ts     # BullMQ worker for 'breach-notification'
│
├── listeners/
│   └── notification-event.listener.ts       # @OnEvent → email/notification dispatch
│
├── controllers/
│   ├── notification.controller.ts           # GET/PATCH notifications (CRUD)
│   └── sse.controller.ts                    # SSE stream endpoint
│
├── metrics/
│   └── email.metrics.ts                     # Prometheus counters/histograms
│
├── dto/
│   ├── notification-list.dto.ts             # Query params for notification list
│   └── bounce-event.dto.ts                  # Bounce/complaint webhook payload
│
└── templates/
    ├── render.ts                            # renderEmailTemplate() wrapper
    ├── index.ts                             # All 28 template exports
    ├── components/
    │   ├── base-layout.tsx                  # Shared email layout (header, footer)
    │   ├── cta-button.tsx                   # Call-to-action button
    │   ├── detail-box.tsx                   # Info box (key-value pairs)
    │   └── security-alert-box.tsx           # Red alert box for security emails
    ├── auth/
    │   ├── email-verification.tsx
    │   ├── magic-link.tsx
    │   ├── password-reset.tsx
    │   ├── mfa-enabled.tsx
    │   └── mfa-recovery-codes.tsx
    ├── security/
    │   ├── suspicious-login.tsx
    │   ├── new-device-login.tsx
    │   ├── password-changed.tsx
    │   ├── sessions-revoked.tsx
    │   └── api-key-created.tsx
    ├── team/
    │   ├── member-invited.tsx
    │   ├── member-joined.tsx
    │   ├── member-removed.tsx
    │   └── role-changed.tsx
    ├── billing/
    │   ├── trial-ending.tsx
    │   ├── trial-ended.tsx
    │   ├── payment-failed.tsx
    │   ├── payment-succeeded.tsx
    │   ├── invoice-receipt.tsx
    │   ├── subscription-changed.tsx
    │   └── downgrade-scheduled.tsx
    ├── compliance/
    │   ├── dsar-fulfilled.tsx
    │   ├── dsar-export-ready.tsx
    │   └── breach-notification.tsx
    └── system/
        ├── welcome.tsx
        ├── webhook-disabled.tsx
        ├── quota-warning.tsx
        └── maintenance-alert.tsx
```

---

## 25. API Endpoints

```
EMAIL & NOTIFICATION API ENDPOINTS:

IN-APP NOTIFICATIONS:
GET    /api/v1/notifications                     List notifications (paginated)
GET    /api/v1/notifications/unread-count         Get unread badge count
PATCH  /api/v1/notifications/:id/read             Mark single notification as read
PATCH  /api/v1/notifications/read-all             Mark all notifications as read

SSE STREAM:
GET    /api/v1/notifications/stream               SSE connection (real-time push)

BOUNCE/COMPLAINT WEBHOOK (from email provider):
POST   /api/v1/webhooks/email-events              Resend delivery webhook
POST   /api/v1/webhooks/ses-notifications         SES SNS notification endpoint

PLATFORM ADMIN:
POST   /api/v1/platform/notifications/broadcast   Send maintenance alert to all users
GET    /api/v1/platform/email/suppressions        List suppressed emails
DELETE /api/v1/platform/email/suppressions/:email  Remove email from suppression list
GET    /api/v1/platform/email/stats               Email delivery statistics

EXISTING (consumed, not created by this module):
GET    /api/v1/me/notification-preferences        Get preferences (Settings plan)
PATCH  /api/v1/me/notification-preferences        Update preferences (Settings plan)
```

---

## 26. Prometheus Metrics — Email & Notification Observability

```typescript
// src/email/metrics/email.metrics.ts

import { Injectable, OnModuleInit } from '@nestjs/common';
import { Counter, Histogram, Gauge } from 'prom-client';

@Injectable()
export class EmailMetrics implements OnModuleInit {
  sendTotal: Counter;
  sendDuration: Histogram;
  bounceTotal: Counter;
  complaintTotal: Counter;
  suppressedTotal: Counter;
  notificationCreatedTotal: Counter;
  sseConnectionsActive: Gauge;

  onModuleInit(): void {
    this.sendTotal = new Counter({
      name: 'email_send_total',
      help: 'Total emails sent/attempted',
      labelNames: ['template', 'status'],
      // status: sent, failed, deduped, suppressed
    });

    this.sendDuration = new Histogram({
      name: 'email_send_duration_seconds',
      help: 'Email send duration (render + provider API call)',
      labelNames: ['template', 'status'],
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    });

    this.bounceTotal = new Counter({
      name: 'email_bounce_total',
      help: 'Email bounces received',
      labelNames: ['type'],  // Permanent, Transient
    });

    this.complaintTotal = new Counter({
      name: 'email_complaint_total',
      help: 'Email complaints (spam reports) received',
    });

    this.suppressedTotal = new Counter({
      name: 'email_suppressed_total',
      help: 'Emails skipped due to suppression list',
      labelNames: ['reason'],  // HARD_BOUNCE, COMPLAINT, SOFT_BOUNCE
    });

    this.notificationCreatedTotal = new Counter({
      name: 'notification_created_total',
      help: 'In-app notifications created',
      labelNames: ['category'],
    });

    this.sseConnectionsActive = new Gauge({
      name: 'notification_sse_connections_active',
      help: 'Active SSE notification connections',
    });
  }
}
```

```
METRIC CATALOG — 7 NEW METRICS:

Email Delivery:
├─ email_send_total{template, status}          — counter, per-template (sent/failed/deduped/suppressed)
├─ email_send_duration_seconds{template}       — histogram, render+send latency
├─ email_bounce_total{type}                    — counter, permanent/transient bounces
├─ email_complaint_total                       — counter, spam complaints (ALERT on any increment)
└─ email_suppressed_total{reason}              — counter, sends skipped due to suppression

In-App Notifications:
├─ notification_created_total{category}        — counter, in-app notifications by category
└─ notification_sse_connections_active          — gauge, current SSE connections

ALERTING RULES:
├─ email_bounce_total{type="Permanent"} rate > 5/hour    → WARNING → Slack
├─ email_complaint_total increase > 0                     → CRITICAL → PagerDuty
├─ email_send_total{status="failed"} rate > 10/hour      → WARNING → Slack
├─ email_send_duration_seconds p95 > 5s                   → WARNING → Slack
└─ notification_sse_connections_active == 0 for 10 min    → WARNING → Slack

GRAFANA DASHBOARD — "Email & Notifications" (2 rows, 10 panels):
Row 1: Email
├─ Send rate (emails/min by template)
├─ Send latency (p50/p95/p99)
├─ Delivery status (sent vs failed vs deduped vs suppressed, pie)
├─ Bounce rate (permanent vs transient, time series)
└─ Complaint rate (alert on any)
Row 2: Notifications
├─ Notification creation rate by category
├─ Active SSE connections
├─ Unread notification backlog (top 10 users)
├─ Queue depth (email, billing-notifications, breach-notification)
└─ Processor latency (per queue)
```

---

## 27. Security Considerations

```
EMAIL & NOTIFICATION SECURITY CHECKLIST:

1. EMAIL CONTENT SECURITY:
   ├─ ✅ No user-supplied HTML in email body (React Email templates only)
   ├─ ✅ Template data is escaped by React rendering (no XSS in emails)
   ├─ ✅ URLs in emails are constructed server-side (not from user input)
   ├─ ✅ No sensitive data in email subject lines
   │     └─ BAD: "Your password reset code is 123456"
   │     └─ GOOD: "Reset your password" (code only in body/link)
   ├─ ✅ PII minimization: emails contain only necessary information
   └─ ✅ Email body never contains passwords, tokens, or API keys

2. EMAIL INFRASTRUCTURE SECURITY:
   ├─ ✅ SPF + DKIM + DMARC configured (prevents spoofing)
   ├─ ✅ Dedicated sending domain (mcpplatform.com, not personal domain)
   ├─ ✅ SES configuration set for tracking (delivery/bounce/complaint)
   ├─ ✅ Bounce/complaint handling prevents sending to invalid addresses
   └─ ✅ Suppression list prevents repeated sends to bounced/complained addresses

3. API KEY / CREDENTIAL SECURITY:
   ├─ ✅ RESEND_API_KEY: stored in K8s Secret (sealed-secrets)
   ├─ ✅ SES: IAM role on K8s pod (no static credentials in production)
   ├─ ✅ No API keys in environment variables logged to stdout
   └─ ✅ Email provider credentials rotated via external-secrets-operator

4. NOTIFICATION SECURITY:
   ├─ ✅ SSE endpoint requires JWT authentication
   ├─ ✅ Notification CRUD scoped to authenticated user (userId from JWT)
   ├─ ✅ In-app notifications can't be created by users (server-side only)
   ├─ ✅ Notification content sanitized (no HTML in title/body)
   └─ ✅ SSE connection cleanup on disconnect (prevents memory leaks)

5. ABUSE PREVENTION:
   ├─ ✅ Email deduplication (5min TTL) prevents repeat sends on event retry
   ├─ ✅ Rate limiting on email queue (10/sec) prevents mail bombing
   ├─ ✅ Circuit breaker prevents hammering a down provider
   ├─ ✅ Suppression list prevents sending to blocked addresses
   ├─ ✅ No user-triggered email sends without rate limiting
   │     └─ "Resend verification" endpoint has its own rate limit (3/hour)
   └─ ✅ Breach notification bypasses dedup and circuit (regulatory override)

6. WEBHOOK SECURITY (bounce/complaint endpoints):
   ├─ ✅ Resend webhook: signature verification (X-Resend-Signature)
   ├─ ✅ SES/SNS: subscription confirmation + message signature verification
   └─ ✅ Bounce webhook endpoint not publicly documented (security through obscurity + auth)
```

---

## 28. Testing Strategy

```
TESTING PYRAMID:

UNIT TESTS (~40 tests):
├─ TemplateService:
│  ├─ Renders each of 28 templates with valid props → returns HTML + text + subject
│  ├─ Subject lines are correct (static and dynamic)
│  ├─ Dynamic subjects resolve correctly (e.g., "You've been invited to {orgName}")
│  └─ Missing required props → render error
│
├─ EmailService:
│  ├─ Sends email via driver (mock driver)
│  ├─ Dedup: same email+template+data → second send returns null
│  ├─ Dedup bypass: bypassDedup=true sends regardless
│  ├─ Correct from address per template category
│  ├─ Suppressed email → skip send, return null
│  └─ Metrics incremented correctly
│
├─ BounceHandler:
│  ├─ Hard bounce → creates suppression record
│  ├─ Soft bounce → increments count
│  ├─ 3 soft bounces → isSuppressed returns true
│  ├─ Complaint → creates suppression record
│  └─ Unknown email → isSuppressed returns false
│
├─ InAppNotificationService:
│  ├─ Create → writes to DB + pushes to SSE
│  ├─ getUnreadCount → returns from Redis cache or DB fallback
│  ├─ markAsRead → updates DB + decrements Redis badge
│  └─ markAllAsRead → resets badge to 0
│
├─ ConsoleEmailDriver:
│  ├─ send → stores in .sent array, returns messageId
│  ├─ sendBatch → stores all in .sent
│  └─ getEmailsTo → filters by recipient

INTEGRATION TESTS (~25 tests, use ConsoleEmailDriver):
├─ NotificationService:
│  ├─ notify with userId → creates in-app + enqueues email
│  ├─ notify with orgId + roles → resolves members, sends to all
│  ├─ notify with preferenceField='off' → creates in-app, skips email
│  ├─ notify with forceEmail=true → sends even if preference off
│  └─ Multi-recipient: 5 users → 5 in-app records + 5 email jobs
│
├─ NotificationEventListener:
│  ├─ Emit 'member.invited' → email job in queue + in-app notification
│  ├─ Emit 'payment.failed' → billing-notifications queue
│  ├─ Emit 'security.suspicious_activity' → email with forceEmail
│  └─ Each event → correct template + correct data mapping
│
├─ EmailProcessor:
│  ├─ Processes job → calls EmailService.send
│  ├─ Circuit open → delays job
│  ├─ Send failure → throws (BullMQ retries)
│  └─ Integration with dedup
│
├─ BreachNotificationProcessor:
│  ├─ Sends to all org members
│  ├─ Partial failure → continues sending remaining
│  └─ Updates breachReport.usersNotified count

E2E TESTS (~10 tests):
├─ SSE stream:
│  ├─ Connect → receives initial badge count
│  ├─ Create notification → SSE event received
│  ├─ Heartbeat received within 35 seconds
│  └─ Disconnect → connection cleaned up
│
├─ Notification API:
│  ├─ GET /notifications → paginated list, own notifications only
│  ├─ PATCH /:id/read → marks read, decrements count
│  ├─ PATCH /read-all → all marked read, count = 0
│  └─ Authentication: 401 without JWT

TEST CONFIGURATION:
├─ EMAIL_PROVIDER=console (all tests use ConsoleEmailDriver)
├─ No real email provider needed for any test
├─ Redis: real or mock (integration tests use real Redis)
└─ Templates: render to HTML string (validates template compiles)
```

---

## 29. Execution Order

### Phase 1 — Core Infrastructure (Week 1)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P1.1 | `EmailDriverInterface` + `EMAIL_DRIVER` token + constants | 1h | — |
| P1.2 | `ConsoleEmailDriver` implementation | 1h | P1.1 |
| P1.3 | `ResendEmailDriver` implementation | 2h | P1.1 |
| P1.4 | `SesEmailDriver` implementation | 3h | P1.1 |
| P1.5 | `EmailModule` with driver factory | 1h | P1.2, P1.3, P1.4 |
| P1.6 | `Notification` Prisma model + migration | 2h | — |
| P1.7 | `EmailSuppression` Prisma model + migration | 1h | — |
| P1.8 | `InAppNotificationService` (CRUD + Redis badge) | 3h | P1.6 |
| P1.9 | `BounceHandler` service | 2h | P1.7 |
| **Subtotal** | | **16h** | |

### Phase 2 — Templates (Week 1-2)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P2.1 | React Email setup: `@react-email/components`, `@react-email/render` | 1h | — |
| P2.2 | `BaseLayout`, `CTAButton`, `DetailBox`, `SecurityAlertBox` components | 3h | P2.1 |
| P2.3 | Auth templates (5): verification, magic-link, password-reset, mfa-enabled, mfa-recovery | 3h | P2.2 |
| P2.4 | Security templates (5): suspicious-login, new-device, password-changed, sessions-revoked, api-key | 3h | P2.2 |
| P2.5 | Team templates (4): member-invited, member-joined, member-removed, role-changed | 2h | P2.2 |
| P2.6 | Billing templates (7): trial-ending/ended, payment-failed/succeeded, invoice, subscription, downgrade | 4h | P2.2 |
| P2.7 | Compliance templates (3): dsar-fulfilled, dsar-export-ready, breach-notification | 2h | P2.2 |
| P2.8 | System templates (4): welcome, webhook-disabled, quota-warning, maintenance-alert | 2h | P2.2 |
| P2.9 | `TemplateService` (render wrapper + subject mapping) | 2h | P2.3-P2.8 |
| **Subtotal** | | **22h** | |

### Phase 3 — Services & Processors (Week 2-3)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P3.1 | `EmailService` (send with dedup + suppression check + metrics) | 4h | P1.5, P2.9 |
| P3.2 | `NotificationService` (multi-channel dispatch + preference check) | 4h | P3.1, P1.8 |
| P3.3 | `EmailProcessor` (BullMQ worker + circuit breaker integration) | 3h | P3.1 |
| P3.4 | `BillingNotificationProcessor` | 2h | P3.1 |
| P3.5 | `BreachNotificationProcessor` | 3h | P3.1 |
| P3.6 | `NotificationEventListener` (12 event handlers) | 4h | P3.2 |
| **Subtotal** | | **20h** | |

### Phase 4 — SSE & Frontend (Week 3)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P4.1 | `SseConnectionManager` (Redis pub/sub + connection registry) | 3h | P1.8 |
| P4.2 | `SseController` (@Sse decorator + heartbeat + initial badge) | 2h | P4.1 |
| P4.3 | `NotificationController` (list, markRead, markAllRead, unreadCount) | 2h | P1.8 |
| P4.4 | `NotificationBell` React component (bell + popover + SSE) | 4h | P4.2 |
| P4.5 | Notification preferences integration (link to Settings page) | 1h | P4.4 |
| P4.6 | Bounce/complaint webhook endpoints | 2h | P1.9 |
| **Subtotal** | | **14h** | |

### Phase 5 — Observability & Testing (Week 4)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P5.1 | `EmailMetrics` (7 Prometheus metrics) | 2h | P3.1 |
| P5.2 | Email deliverability: SPF + DKIM + DMARC DNS records | 2h | — |
| P5.3 | Unit tests (~40 tests) | 5h | P1-P4 |
| P5.4 | Integration tests (~25 tests) | 4h | P1-P4 |
| P5.5 | E2E tests (~10 tests) | 3h | P4 |
| P5.6 | Grafana dashboard: Email & Notifications (2 rows, 10 panels) | 2h | P5.1 |
| **Subtotal** | | **18h** | |

### Total Estimate

```
Phase 1: Core Infrastructure          16h
Phase 2: Templates                    22h
Phase 3: Services & Processors        20h
Phase 4: SSE & Frontend               14h
Phase 5: Observability & Testing       18h
──────────────────────────────────────────
TOTAL:                                 90h (~2.5 weeks, 1 developer)
```

### New Dependencies

| Package | Version | Purpose | Status |
|---------|---------|---------|--------|
| `resend` | `^4.x` | Resend email provider (dev/MVP) | NEW |
| `@aws-sdk/client-sesv2` | `^3.600.x` | AWS SES v2 email provider (production) | NEW |
| `@react-email/components` | `^0.0.31` | Email template components (Html, Button, etc.) | NEW |
| `@react-email/render` | `^1.0.x` | Server-side rendering of React Email → HTML string | NEW |
| `react-email` | `^3.0.x` | Dev server for template preview (`npx react-email dev`) | NEW (devDependency) |

### New Prisma Models: 2

```
Notification (1 new model → total: 64 models)
├─ NotificationCategory enum (8 values)
├─ 3 new indexes
└─ RLS: tenant-scoped via userId→organizationId join

EmailSuppression (1 new model → total: 65 models)
├─ 1 unique index on email
└─ NOT tenant-scoped (platform-wide suppression list)
```

### New Redis Key Patterns: 3

```
email:dedup:{to}:{template}:{hash}   — SET NX, 5min TTL (dedup)
notif:badge:{userId}                 — integer, 24h TTL (unread count cache)
sse:connections:{userId}             — SET of {podId}:{connId} (connection registry)
```

### New BullMQ Processors: 3

```
EmailProcessor (email queue)                     — 5 concurrency
BillingNotificationProcessor (billing-notifications) — 3 concurrency
BreachNotificationProcessor (breach-notification)    — 3 concurrency
```

### New Domain Events: 0

```
This module CONSUMES domain events (via NotificationEventListener)
It does not define new domain events — all triggers come from other modules
```

### New Prometheus Metrics: 7

```
Total metrics: ~127+ (120 existing + 7 new)
```
