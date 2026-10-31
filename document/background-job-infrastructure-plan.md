# Background Job Infrastructure — The Async Backbone

## Tenant context integration update — 2026-11-01

Worker execution trusts only a durable outbox row ID, reloads the event from PostgreSQL, validates active organization and actor membership, and creates `resolvedVia: job` context. The persisted event ID now follows the context as correlation metadata and is copied into audit records that do not provide an explicit correlation value. Separate process/DB-role deployment remains B30.4; B20.7 runtime integration checks remain open.

## B30.2 Redis operations update — 2026-11-01

The local Compose stack now scrapes a pinned Redis exporter over the internal network, with no host-published exporter port. Prometheus reports `redis_up=1`; alerts cover exporter loss, Redis memory above 80% of its configured maximum, and rejected connections. The exporter receives the existing Redis password from the Compose environment. A temporary Redis key survived a local Redis restart, the probe key was deleted, and a controlled outage returned bounded readiness with Redis unavailable; after recovery the API reconnected and readiness returned Redis `ok`. Production HA/alert routing and disk-full drills remain operational acceptance work; B30.2 stays in progress until those are recorded.

## Execution amendment — 2026-10-26

- **Plan ID / stage:** JOBS / D; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** REDIS, DB. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own typed events, transactional outbox, workers, retries and dead-letter operations.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** In-process EventEmitter is not durable delivery. Commit state and outbox event atomically; retry workers by stable event ID and tenant; Pub/Sub cannot replace the outbox.
- **Acceptance gate:** Crash after DB commit/before enqueue and after side effect/before acknowledgement causes replay without duplicate business effects; worker shutdown drains within a budget.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: B30.3 complete for the local backend runtime (2026-10-31). The outbox/receipt migration is applied; the running API worker recovered pending work after an API restart, completed an event with a durable receipt, replayed an expired lease idempotently, and retried a rejected event eight times before moving it to DEAD. The broader JOBS plan remains in progress for separate worker identity/context and provider/domain integrations.
> **Last updated**: 2026-10-26
> **Scope**: The foundational asynchronous processing layer that ALL modules depend on for deferred, scheduled, and event-driven work. Covers: `BackgroundJobModule` (BullMQ worker lifecycle, health, metrics, graceful shutdown), `BaseProcessor` (abstract worker with error handling, tracing, logging, retry, metrics), dead letter queue (DLQ) pattern, job deduplication, backpressure / circuit breaker, global concurrency governance, cron collision prevention (single-leader via Redis), stalled job recovery, job priority system, `EventBusModule` (@nestjs/event-emitter + EventEmitter2 configuration, typed event registry, ~45 domain events, wildcard routing), Bull Board dashboard (wired to all 20 queues), OpenTelemetry tracing for jobs, and graceful shutdown orchestration (drain workers → close connections). This module provides the async runtime that 28 other modules enqueue work into but none implement.  
> **NOT to be confused with**: Individual module processors (what each job does). Those modules define WHAT work to run asynchronously. This module defines HOW — the infrastructure, lifecycle, observability, and resilience layer beneath all of them.  
> **Depends on**: REDIS, DB; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: ALL modules that emit events or enqueue jobs — Tenant Provisioning, Billing (3), Webhook (2), Audit Log, IP Security, Compliance, Config/Quotas, Settings, Onboarding, Auth, Database Operations  
> **Tech stack**: BullMQ 5.x · @nestjs/event-emitter 3.x · EventEmitter2 · @nestjs/schedule 4.x · @bull-board/nestjs · @bull-board/api · @opentelemetry/instrumentation-bullmq · prom-client

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Three Async Patterns](#2-architecture-overview--three-async-patterns)
3. [Design Decisions — BullMQ + EventEmitter2 + @nestjs/schedule](#3-design-decisions--bullmq--eventemitter2--nestjsschedule)
4. [BackgroundJobModule — The Global Job Runtime](#4-backgroundjobmodule--the-global-job-runtime)
5. [EventBusModule — Domain Event Infrastructure](#5-eventbusmodule--domain-event-infrastructure)
6. [Typed Event Registry — All 45+ Domain Events](#6-typed-event-registry--all-45-domain-events)
7. [BaseProcessor — Abstract Worker Foundation](#7-baseprocessor--abstract-worker-foundation)
8. [All 20 BullMQ Queues — Configuration Registry](#8-all-20-bullmq-queues--configuration-registry)
9. [All 25+ Cron Jobs — Schedule Registry](#9-all-25-cron-jobs--schedule-registry)
10. [Job Deduplication](#10-job-deduplication)
11. [Dead Letter Queue (DLQ) Pattern](#11-dead-letter-queue-dlq-pattern)
12. [Backpressure & Circuit Breaker](#12-backpressure--circuit-breaker)
13. [Job Priority System](#13-job-priority-system)
14. [Cron Collision Prevention — Single-Leader Election](#14-cron-collision-prevention--single-leader-election)
15. [Stalled Job Recovery](#15-stalled-job-recovery)
16. [Global Concurrency Governance](#16-global-concurrency-governance)
17. [Graceful Shutdown Orchestration](#17-graceful-shutdown-orchestration)
18. [OpenTelemetry Tracing for Jobs](#18-opentelemetry-tracing-for-jobs)
19. [Bull Board Dashboard](#19-bull-board-dashboard)
20. [Prometheus Metrics — Job Observability](#20-prometheus-metrics--job-observability)
21. [Health Checks — Job System Health](#21-health-checks--job-system-health)
22. [Event → Job Flow — How Domain Events Become Background Work](#22-event--job-flow--how-domain-events-become-background-work)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [Error Handling Philosophy](#25-error-handling-philosophy)
26. [Security Considerations](#26-security-considerations)
27. [Testing Strategy](#27-testing-strategy)
28. [Failure Scenarios & Recovery Playbook](#28-failure-scenarios--recovery-playbook)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 20 QUEUES, 25+ CRON JOBS, 45+ EVENTS, AND NO ONE OWNS THE RUNTIME:

REDIS OPERATIONS PLAN says:   "BullMQConfig with shared connection factory" — config defined, runtime undefined
TENANT PROVISIONING says:     "org-provision queue, concurrency 3"          — processor assumed to exist
BILLING PLAN says:            "stripe-sync queue, rate limit 5/sec"        — rate limiter config defined, not wired
WEBHOOK OUTBOUND says:        "webhook-delivery queue, 10 concurrency"    — highest throughput queue, no base class
AUDIT LOG PLAN says:          "audit-write queue, 5 concurrency"          — fire-and-forget, no DLQ
COMPLIANCE PLAN says:         "dsar-processing, 2 workers"                — long-running (hours), no timeout config
CONFIG/QUOTAS says:           "@Cron('5 * * * *') usage aggregation"      — runs on EVERY pod, duplicates work
OBSERVABILITY PLAN says:      "BullMQ spans via OpenTelemetry"            — mentioned, not implemented
SECURITY HARDENING says:      "JWT key rotation check daily"              — @Cron, no collision prevention

RESULT:
├─ 20 BullMQ queues with NO shared worker lifecycle
├─ 25+ cron jobs with NO multi-pod collision prevention
├─ 45+ domain events with NO type definitions or registry
├─ ~49 concurrent workers per pod with NO global concurrency cap
├─ No BaseProcessor — each module reinvents: error handling, logging, metrics, retry
├─ No dead letter queue — failed jobs disappear after max retries
├─ No job deduplication — same event can enqueue same job twice
├─ No backpressure — if Stripe/email/webhook target is down, jobs retry blindly
├─ No circuit breaker — one slow downstream blocks queue for all tenants
├─ No graceful shutdown — SIGTERM kills mid-flight jobs, they become stalled
├─ No stalled job recovery — stalled jobs stay stalled forever
├─ No job priority — security-critical audit writes wait behind bulk email
├─ No Bull Board — queue dashboard referenced but not wired
├─ No OpenTelemetry spans — jobs are black boxes in traces
├─ No health checks — /health doesn't know if workers are alive
└─ EventEmitter2 imported but module config never defined

THIS MODULE PROVIDES:

                    ┌──────────────────────────────┐
                    │      DOMAIN EVENTS           │
                    │  org.created, auth.login,     │
                    │  subscription.upgraded, ...   │
                    │  (45+ typed events)           │
                    └──────────────┬───────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │      EVENT BUS MODULE         │
                    │  EventEmitter2 + typed events │
                    │  wildcard routing, ordering   │
                    └──────────────┬───────────────┘
                                   │
              ┌────────────────────┼────────────────────┐
              │                    │                    │
        ┌─────▼─────┐      ┌─────▼─────┐       ┌─────▼─────┐
        │ Sync       │      │ Enqueue   │       │ @Cron     │
        │ Listeners  │      │ to BullMQ │       │ Schedule  │
        │(AuditEvent │      │(webhook-  │       │(usage-agg,│
        │ Listener)  │      │ delivery) │       │ cleanup)  │
        └────────────┘      └─────┬─────┘       └─────┬─────┘
                                  │                    │
                    ┌─────────────▼────────────────────▼─────┐
                    │         BACKGROUND JOB MODULE          │
                    │  BullMQ runtime: BaseProcessor,        │
                    │  health, metrics, DLQ, dedup,          │
                    │  backpressure, graceful shutdown,       │
                    │  cron leader election, Bull Board       │
                    └─────────────────┬──────────────────────┘
                                      │
                    ┌─────────────────▼──────────────────────┐
                    │         REDIS (BullMQ connections)      │
                    │  REDIS_QUEUE connection (dedicated)     │
                    │  20 queues × 2 connections = 40 conns   │
                    └────────────────────────────────────────┘
```

---

## 2. Architecture Overview — Three Async Patterns

```
┌──────────────────────────────────────────────────────────────────────┐
│  ASYNC PROCESSING — THREE PATTERNS                                  │
│                                                                      │
│  PATTERN 1: DOMAIN EVENTS (EventEmitter2)                           │
│  ├─ In-process, synchronous (within same event loop tick)           │
│  ├─ Fire-and-forget: emitter doesn't wait for listeners            │
│  ├─ Use for: audit logging, cache invalidation, webhook dispatch    │
│  ├─ Listeners: @OnEvent('org.created') decorators                  │
│  ├─ Wildcard: @OnEvent('org.*'), @OnEvent('**')                    │
│  ├─ ~45 event types across 12 domains                              │
│  └─ IMPORTANT: runs in the request thread, must be fast (<50ms)    │
│                                                                      │
│  PATTERN 2: BACKGROUND JOBS (BullMQ)                                │
│  ├─ Out-of-process, asynchronous (Redis-backed queue)              │
│  ├─ Durable: survives pod restarts                                 │
│  ├─ Retriable: configurable retry with backoff                     │
│  ├─ Rate-limited: per-queue limiter (e.g., Stripe 5/sec)          │
│  ├─ Prioritizable: critical jobs run before bulk jobs              │
│  ├─ Use for: webhook delivery, email sending, data export,         │
│  │  org provisioning, Stripe sync, DSAR processing                 │
│  ├─ 20 queues, ~49 concurrent workers per pod                     │
│  └─ Jobs survive deployment: Redis persists queue state            │
│                                                                      │
│  PATTERN 3: SCHEDULED TASKS (@nestjs/schedule)                     │
│  ├─ Cron-based: runs at fixed intervals                            │
│  ├─ In-process: runs in NestJS process (like setInterval)          │
│  ├─ Use for: cleanup jobs, aggregation, health checks              │
│  ├─ 25+ scheduled jobs across all modules                          │
│  ├─ PROBLEM: @Cron runs on EVERY pod (multi-pod = duplicate)       │
│  └─ SOLUTION: leader election via Redis (only leader runs cron)    │
│                                                                      │
│  HOW THEY CONNECT:                                                   │
│                                                                      │
│  Request ──► Domain Event ──► Sync Listener (audit)                │
│                            ──► Enqueue Job (webhook delivery)       │
│                                                                      │
│  Cron ──► @Scheduled ──► Business Logic (aggregation)              │
│       ──► BullMQ.add() ──► Worker (batch cleanup)                  │
│                                                                      │
│  BullMQ Job ──► Worker ──► Domain Event (job.completed)            │
│                        ──► Enqueue another Job (chaining)           │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — BullMQ + EventEmitter2 + @nestjs/schedule

```
DECISION 1: BULLMQ 5.x (not Agenda, not pg-boss, not Temporal)

WHY BULLMQ:
├─ Redis-backed: we already have Redis 7.4 with dedicated REDIS_QUEUE connection
├─ NestJS integration: @nestjs/bullmq is official, mature
├─ Feature-complete: priorities, rate limiting, delayed jobs, repeatable, sandboxed
├─ Performance: Lua scripts for atomic operations, pipeline batching
├─ Dashboard: @bull-board/nestjs for real-time queue monitoring
├─ Scale: horizontal scaling by adding workers (pods)
├─ Battle-tested: 8K+ GitHub stars, used by large Node.js platforms
└─ Already selected: Redis Operations plan chose BullMQ, config defined

WHY NOT pg-boss:
├─ PostgreSQL-backed: adds load to already-busy primary database
├─ We use PgBouncer transaction mode: pg-boss uses LISTEN/NOTIFY (session-mode only)
├─ Less feature-rich than BullMQ (no rate limiting, no sandboxing)
└─ Would require separate PostgreSQL connection bypassing PgBouncer

WHY NOT Temporal:
├─ Overkill: Temporal is for multi-service workflow orchestration
├─ Separate server: requires Temporal server deployment (complex ops)
├─ Learning curve: workflow-as-code model is powerful but complex
├─ Scale threshold: worth considering at >100 workers, >50 queue types
└─ Our scale (20 queues, <50 workers): BullMQ is the right abstraction level

WHY NOT Agenda:
├─ MongoDB-dependent: we don't use MongoDB
└─ Less active than BullMQ

DECISION 2: EventEmitter2 (via @nestjs/event-emitter)

WHY:
├─ In-process: no network hop for event delivery (fast)
├─ Synchronous by default: listeners run before response returns
│  └─ Critical for: audit logging must capture before response
├─ Wildcard support: @OnEvent('org.*') catches all org events
├─ Namespaced: dot-separated event names (org.created, auth.login)
├─ NestJS integration: @OnEvent decorator, module-scoped
├─ Lightweight: no external dependency (in-memory only)
└─ Event → Job bridge: listeners can enqueue BullMQ jobs

WHY NOT Kafka/RabbitMQ:
├─ Our events are in-process (same NestJS app)
├─ No inter-service communication needed (monolith, not microservices)
├─ Kafka/RabbitMQ adds: broker deployment, consumer groups, offset management
├─ When to add: if we split into microservices, Kafka becomes justified
└─ Current: EventEmitter2 for in-process, BullMQ for durable async

DECISION 3: @nestjs/schedule (for cron triggers, NOT for job execution)

ROLE:
├─ Cron triggers: @Cron('0 3 * * *') fires the scheduling logic
├─ The @Cron handler ENQUEUES a BullMQ job or runs a lightweight check
├─ Heavy work always goes to BullMQ (durable, retriable, observable)
├─ Cron is the TRIGGER, BullMQ is the EXECUTOR
└─ Leader election ensures only 1 pod fires each cron trigger

WHY NOT BullMQ Repeatable Jobs:
├─ BullMQ repeatable jobs work but: more complex to manage, harder to inspect
├─ @Cron is declarative: schedule visible in code as decorator
├─ @Cron + leader election = simple, inspectable, single-execution
├─ BullMQ repeatable: use only for rate-limited recurring work (quota alerts)
└─ Trade-off: @Cron is simpler; BullMQ repeatable survives pod restarts
```

---

## 4. BackgroundJobModule — The Global Job Runtime

```typescript
// src/background-jobs/background-job.module.ts

import { Global, Module, OnApplicationShutdown } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { BullBoardModule } from '@bull-board/nestjs';
import { ExpressAdapter } from '@bull-board/express';
import { ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';

import { QUEUE_CONFIGS } from './queue-registry';
import { BaseProcessor } from './base-processor';
import { JobMetricsService } from './job-metrics.service';
import { JobHealthIndicator } from './job.health';
import { CronLeaderService } from './cron-leader.service';
import { DeadLetterService } from './dead-letter.service';
import { JobDeduplicationService } from './job-deduplication.service';
import { CircuitBreakerService } from './circuit-breaker.service';
import { GracefulShutdownService } from './graceful-shutdown.service';

@Global()
@Module({
  imports: [
    // Register all 20 queues from the registry
    ...QUEUE_CONFIGS.map((q) =>
      BullModule.registerQueueAsync({
        name: q.name,
        useFactory: (config: ConfigService) => ({
          connection: {
            host: config.getOrThrow('REDIS_HOST'),
            port: config.getOrThrow('REDIS_PORT'),
            password: config.get('REDIS_PASSWORD'),
            db: 0, // Same DB as REDIS_QUEUE connection
            maxRetriesPerRequest: null, // Required by BullMQ
            enableReadyCheck: false,
          },
          defaultJobOptions: {
            attempts: q.retries,
            backoff: q.backoff ?? { type: 'exponential', delay: 1000 },
            removeOnComplete: { count: q.completedRetention ?? 1000 },
            removeOnFail: { count: q.failedRetention ?? 500 },
          },
          ...(q.limiter ? { limiter: q.limiter } : {}),
        }),
        inject: [ConfigService],
      }),
    ),

    // Bull Board dashboard
    BullBoardModule.forRoot({
      route: '/admin/queues',
      adapter: ExpressAdapter,
    }),

    // Register each queue with Bull Board
    ...QUEUE_CONFIGS.map((q) =>
      BullBoardModule.forFeature({ name: q.name, adapter: require('@bull-board/api/bullMQAdapter').BullMQAdapter }),
    ),

    // NestJS scheduler
    ScheduleModule.forRoot(),
  ],
  providers: [
    JobMetricsService,
    JobHealthIndicator,
    CronLeaderService,
    DeadLetterService,
    JobDeduplicationService,
    CircuitBreakerService,
    GracefulShutdownService,
  ],
  exports: [
    BullModule,
    JobMetricsService,
    JobHealthIndicator,
    CronLeaderService,
    DeadLetterService,
    JobDeduplicationService,
    CircuitBreakerService,
  ],
})
export class BackgroundJobModule {}
```

---

## 5. EventBusModule — Domain Event Infrastructure

```typescript
// src/event-bus/event-bus.module.ts

import { Global, Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';

@Global()
@Module({
  imports: [
    EventEmitterModule.forRoot({
      // EventEmitter2 options
      wildcard: true,           // Enable org.* wildcard matching
      delimiter: '.',           // Use dot as namespace delimiter
      newListener: false,       // Don't emit newListener events (performance)
      removeListener: false,    // Don't emit removeListener events
      maxListeners: 20,         // Max listeners per event (detect leaks)
      verboseMemoryLeak: true,  // Warn in dev if maxListeners exceeded
      ignoreErrors: false,      // Don't swallow listener errors (we catch in BaseListener)
    }),
  ],
})
export class EventBusModule {}
```

```typescript
// src/event-bus/base-event-listener.ts

import { Logger } from '@nestjs/common';
import { Histogram, Counter } from 'prom-client';

const listenerDuration = new Histogram({
  name: 'event_listener_duration_seconds',
  help: 'Domain event listener processing time',
  labelNames: ['event', 'listener'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1],
});

const listenerErrors = new Counter({
  name: 'event_listener_errors_total',
  help: 'Domain event listener errors',
  labelNames: ['event', 'listener'],
});

export abstract class BaseEventListener {
  protected abstract readonly logger: Logger;
  protected abstract readonly listenerName: string;

  protected async handleEvent<T>(
    eventName: string,
    payload: T,
    handler: (payload: T) => Promise<void>,
  ): Promise<void> {
    const timer = listenerDuration.startTimer({
      event: eventName,
      listener: this.listenerName,
    });
    try {
      await handler(payload);
    } catch (err) {
      listenerErrors.inc({ event: eventName, listener: this.listenerName });
      this.logger.error({
        msg: `Event listener failed`,
        event: eventName,
        listener: this.listenerName,
        error: (err as Error).message,
      });
      // Listeners MUST NOT throw — they run in the request thread
      // Log and continue; the request must not fail because a listener failed
    } finally {
      timer();
    }
  }
}
```

```
EVENT LISTENER RULES:

1. NEVER THROW from an @OnEvent listener
   ├─ Listeners run in the request thread
   ├─ A thrown error propagates to the HTTP response (500)
   ├─ Wrap ALL listener logic in try/catch (BaseEventListener does this)
   └─ Log errors, emit metrics, but never crash the request

2. KEEP LISTENERS FAST (<50ms)
   ├─ Listeners block the event loop during execution
   ├─ Fast: write to audit queue (enqueue = ~1ms)
   ├─ Fast: invalidate cache (Redis DEL = ~1ms)
   ├─ SLOW: send email, call Stripe API, HTTP webhook
   ├─ Rule: if it involves network I/O → enqueue to BullMQ instead
   └─ Exception: in-memory operations (cache lookup, state check)

3. LISTENER ORDERING
   ├─ EventEmitter2 runs listeners in registration order
   ├─ NestJS registers by module import order in AppModule
   ├─ Critical order: AuditEventListener BEFORE WebhookDispatchListener
   │  (audit must capture event before webhook delivery enqueues)
   ├─ Order: EventBusModule → [consumer modules in import order]
   └─ Don't depend on ordering across independent listeners

4. WILDCARD LISTENERS
   ├─ @OnEvent('org.*'): catches org.created, org.deleted, etc.
   ├─ @OnEvent('**'): catches ALL events (use sparingly)
   ├─ WebhookDispatchListener uses @OnEvent('**') for universal dispatch
   └─ Performance: wildcard matching adds ~0.1ms overhead per event
```

---

## 6. Typed Event Registry — All 45+ Domain Events

```typescript
// src/event-bus/events/index.ts
// Central event type registry — ALL domain events in one place

// ─── AUTH DOMAIN ─────────────────────────────────────────────
export class AuthLoginSuccessEvent {
  static readonly event = 'auth.login_success' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly method: 'password' | 'oauth' | 'magic_link' | 'sso' | 'api_key',
    public readonly ip: string,
    public readonly userAgent: string,
    public readonly sessionId: string,
  ) {}
}

export class AuthLoginFailedEvent {
  static readonly event = 'auth.login_failed' as const;
  constructor(
    public readonly email: string,
    public readonly reason: 'invalid_credentials' | 'account_locked' | 'mfa_failed' | 'sso_failed',
    public readonly ip: string,
    public readonly userAgent: string,
  ) {}
}

export class AuthLogoutEvent {
  static readonly event = 'auth.logout' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly sessionId: string,
  ) {}
}

export class AuthPasswordChangedEvent {
  static readonly event = 'auth.password_changed' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly changedBy: 'self' | 'admin' | 'reset',
  ) {}
}

export class AuthMfaEnabledEvent {
  static readonly event = 'auth.mfa_enabled' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly method: 'totp' | 'webauthn',
  ) {}
}

export class AuthMfaDisabledEvent {
  static readonly event = 'auth.mfa_disabled' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly method: 'totp' | 'webauthn',
  ) {}
}

// ─── ORGANIZATION DOMAIN ─────────────────────────────────────
export class OrgCreatedEvent {
  static readonly event = 'org.created' as const;
  constructor(
    public readonly orgId: string,
    public readonly name: string,
    public readonly slug: string,
    public readonly plan: string,
    public readonly ownerId: string,
  ) {}
}

export class OrgDeletedEvent {
  static readonly event = 'org.deleted' as const;
  constructor(
    public readonly orgId: string,
    public readonly deletedBy: string,
    public readonly reason?: string,
  ) {}
}

export class OrgSuspendedEvent {
  static readonly event = 'org.suspended' as const;
  constructor(
    public readonly orgId: string,
    public readonly reason: 'billing' | 'abuse' | 'manual',
  ) {}
}

export class OrgReactivatedEvent {
  static readonly event = 'org.reactivated' as const;
  constructor(
    public readonly orgId: string,
    public readonly reactivatedBy: string,
  ) {}
}

export class OrgPlanChangedEvent {
  static readonly event = 'org.plan_changed' as const;
  constructor(
    public readonly orgId: string,
    public readonly previousPlan: string,
    public readonly newPlan: string,
    public readonly changedBy: 'subscription' | 'admin',
  ) {}
}

export class OrgDeletionInitiatedEvent {
  static readonly event = 'org.deletion_initiated' as const;
  constructor(
    public readonly orgId: string,
    public readonly scheduledAt: Date,
    public readonly initiatedBy: string,
  ) {}
}

export class OrgSettingsUpdatedEvent {
  static readonly event = 'org.settings_updated' as const;
  constructor(
    public readonly orgId: string,
    public readonly changedFields: string[],
    public readonly updatedBy: string,
  ) {}
}

export class OrgSecuritySettingsUpdatedEvent {
  static readonly event = 'org.security_settings_updated' as const;
  constructor(
    public readonly orgId: string,
    public readonly setting: string,
    public readonly value: unknown,
    public readonly updatedBy: string,
  ) {}
}

export class OrgMfaEnforcementEnabledEvent {
  static readonly event = 'org.mfa_enforcement_enabled' as const;
  constructor(
    public readonly orgId: string,
    public readonly enabledBy: string,
  ) {}
}

export class OrgOwnershipTransferredEvent {
  static readonly event = 'org.ownership_transferred' as const;
  constructor(
    public readonly orgId: string,
    public readonly fromUserId: string,
    public readonly toUserId: string,
  ) {}
}

// ─── MEMBER DOMAIN ───────────────────────────────────────────
export class MemberInvitedEvent {
  static readonly event = 'member.invited' as const;
  constructor(
    public readonly orgId: string,
    public readonly email: string,
    public readonly role: string,
    public readonly invitedBy: string,
  ) {}
}

export class MemberJoinedEvent {
  static readonly event = 'member.joined' as const;
  constructor(
    public readonly orgId: string,
    public readonly userId: string,
    public readonly role: string,
  ) {}
}

export class MemberRoleChangedEvent {
  static readonly event = 'member.role_changed' as const;
  constructor(
    public readonly orgId: string,
    public readonly userId: string,
    public readonly previousRole: string,
    public readonly newRole: string,
    public readonly changedBy: string,
  ) {}
}

export class MemberRemovedEvent {
  static readonly event = 'member.removed' as const;
  constructor(
    public readonly orgId: string,
    public readonly userId: string,
    public readonly removedBy: string,
  ) {}
}

export class MemberLeftEvent {
  static readonly event = 'member.left' as const;
  constructor(
    public readonly orgId: string,
    public readonly userId: string,
  ) {}
}

// ─── SUBSCRIPTION / BILLING DOMAIN ───────────────────────────
export class SubscriptionCreatedEvent {
  static readonly event = 'subscription.created' as const;
  constructor(
    public readonly orgId: string,
    public readonly planId: string,
    public readonly stripeSubscriptionId: string,
  ) {}
}

export class SubscriptionUpgradedEvent {
  static readonly event = 'subscription.upgraded' as const;
  constructor(
    public readonly orgId: string,
    public readonly fromPlan: string,
    public readonly toPlan: string,
  ) {}
}

export class SubscriptionDowngradeScheduledEvent {
  static readonly event = 'subscription.downgrade_scheduled' as const;
  constructor(
    public readonly orgId: string,
    public readonly fromPlan: string,
    public readonly toPlan: string,
    public readonly effectiveAt: Date,
  ) {}
}

export class SubscriptionCanceledEvent {
  static readonly event = 'subscription.canceled' as const;
  constructor(
    public readonly orgId: string,
    public readonly reason?: string,
  ) {}
}

export class SubscriptionReactivatedEvent {
  static readonly event = 'subscription.reactivated' as const;
  constructor(
    public readonly orgId: string,
  ) {}
}

export class InvoicePaidEvent {
  static readonly event = 'invoice.paid' as const;
  constructor(
    public readonly orgId: string,
    public readonly invoiceId: string,
    public readonly amountCents: number,
  ) {}
}

export class PaymentFailedEvent {
  static readonly event = 'payment.failed' as const;
  constructor(
    public readonly orgId: string,
    public readonly invoiceId: string,
    public readonly reason: string,
    public readonly attemptCount: number,
  ) {}
}

export class CheckoutSessionCreatedEvent {
  static readonly event = 'checkout.session_created' as const;
  constructor(
    public readonly orgId: string,
    public readonly sessionId: string,
    public readonly type: string,
  ) {}
}

// ─── TOOL DOMAIN ─────────────────────────────────────────────
export class ToolCreatedEvent {
  static readonly event = 'tool.created' as const;
  constructor(
    public readonly orgId: string,
    public readonly toolId: string,
    public readonly name: string,
  ) {}
}

export class ToolUpdatedEvent {
  static readonly event = 'tool.updated' as const;
  constructor(
    public readonly orgId: string,
    public readonly toolId: string,
    public readonly changedFields: string[],
  ) {}
}

export class ToolDeletedEvent {
  static readonly event = 'tool.deleted' as const;
  constructor(
    public readonly orgId: string,
    public readonly toolId: string,
  ) {}
}

export class ToolPublishedEvent {
  static readonly event = 'tool.published' as const;
  constructor(
    public readonly orgId: string,
    public readonly toolId: string,
    public readonly version: string,
  ) {}
}

export class ToolExecutedEvent {
  static readonly event = 'tool.executed' as const;
  constructor(
    public readonly orgId: string,
    public readonly toolId: string,
    public readonly durationMs: number,
    public readonly success: boolean,
  ) {}
}

// ─── WEBHOOK DOMAIN ──────────────────────────────────────────
export class WebhookProcessedEvent {
  static readonly event = 'webhook.processed' as const;
  constructor(
    public readonly source: string,
    public readonly eventType: string,
    public readonly stripeEventId?: string,
  ) {}
}

export class WebhookDeadLetterEvent {
  static readonly event = 'webhook.dead_letter' as const;
  constructor(
    public readonly source: string,
    public readonly eventType: string,
    public readonly reason: string,
    public readonly payload: unknown,
  ) {}
}

export class WebhookEndpointCreatedEvent {
  static readonly event = 'webhook_config.endpoint_created' as const;
  constructor(
    public readonly orgId: string,
    public readonly endpointId: string,
    public readonly url: string,
  ) {}
}

export class WebhookEndpointAutoDisabledEvent {
  static readonly event = 'webhook_config.endpoint_auto_disabled' as const;
  constructor(
    public readonly orgId: string,
    public readonly endpointId: string,
    public readonly reason: string,
    public readonly consecutiveFailures: number,
  ) {}
}

// ─── API KEY DOMAIN ──────────────────────────────────────────
export class ApiKeyCreatedEvent {
  static readonly event = 'api_key.created' as const;
  constructor(
    public readonly orgId: string,
    public readonly keyId: string,
    public readonly name: string,
    public readonly createdBy: string,
  ) {}
}

export class ApiKeyRevokedEvent {
  static readonly event = 'api_key.revoked' as const;
  constructor(
    public readonly orgId: string,
    public readonly keyId: string,
    public readonly revokedBy: string,
  ) {}
}

// ─── COMPLIANCE DOMAIN ───────────────────────────────────────
export class DsarSubmittedEvent {
  static readonly event = 'dsar.submitted' as const;
  constructor(
    public readonly orgId: string,
    public readonly dsarId: string,
    public readonly type: 'ACCESS' | 'ERASURE' | 'PORTABILITY' | 'RECTIFICATION',
    public readonly userId: string,
  ) {}
}

export class DsarFulfilledEvent {
  static readonly event = 'dsar.fulfilled' as const;
  constructor(
    public readonly orgId: string,
    public readonly dsarId: string,
    public readonly type: string,
  ) {}
}

// ─── USER DOMAIN ─────────────────────────────────────────────
export class UserProfileUpdatedEvent {
  static readonly event = 'user.profile_updated' as const;
  constructor(
    public readonly userId: string,
    public readonly changedFields: string[],
  ) {}
}

export class UserDeletionRequestedEvent {
  static readonly event = 'user.deletion_requested' as const;
  constructor(
    public readonly userId: string,
    public readonly scheduledAt: Date,
  ) {}
}

// ─── ONBOARDING DOMAIN ──────────────────────────────────────
export class OnboardingStepCompletedEvent {
  static readonly event = 'onboarding.step_completed' as const;
  constructor(
    public readonly orgId: string,
    public readonly step: string,
  ) {}
}

export class OnboardingCompletedEvent {
  static readonly event = 'onboarding.completed' as const;
  constructor(
    public readonly orgId: string,
  ) {}
}

// ─── SECURITY DOMAIN ────────────────────────────────────────
export class SecuritySuspiciousActivityEvent {
  static readonly event = 'security.suspicious_activity' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly type: string,
    public readonly ip: string,
    public readonly details: Record<string, unknown>,
  ) {}
}

export class SecurityIpAutoBlockedEvent {
  static readonly event = 'security.ip_auto_blocked' as const;
  constructor(
    public readonly ip: string,
    public readonly reason: string,
    public readonly duration: number,
  ) {}
}

export class AuthorizationDeniedEvent {
  static readonly event = 'authorization.denied' as const;
  constructor(
    public readonly userId: string,
    public readonly orgId: string,
    public readonly resource: string,
    public readonly action: string,
  ) {}
}

// ─── EVENT MAP (for type-safe emit/listen) ───────────────────
export const EVENT_MAP = {
  'auth.login_success': AuthLoginSuccessEvent,
  'auth.login_failed': AuthLoginFailedEvent,
  'auth.logout': AuthLogoutEvent,
  'auth.password_changed': AuthPasswordChangedEvent,
  'auth.mfa_enabled': AuthMfaEnabledEvent,
  'auth.mfa_disabled': AuthMfaDisabledEvent,
  'org.created': OrgCreatedEvent,
  'org.deleted': OrgDeletedEvent,
  'org.suspended': OrgSuspendedEvent,
  'org.reactivated': OrgReactivatedEvent,
  'org.plan_changed': OrgPlanChangedEvent,
  'org.deletion_initiated': OrgDeletionInitiatedEvent,
  'org.settings_updated': OrgSettingsUpdatedEvent,
  'org.security_settings_updated': OrgSecuritySettingsUpdatedEvent,
  'org.mfa_enforcement_enabled': OrgMfaEnforcementEnabledEvent,
  'org.ownership_transferred': OrgOwnershipTransferredEvent,
  'member.invited': MemberInvitedEvent,
  'member.joined': MemberJoinedEvent,
  'member.role_changed': MemberRoleChangedEvent,
  'member.removed': MemberRemovedEvent,
  'member.left': MemberLeftEvent,
  'subscription.created': SubscriptionCreatedEvent,
  'subscription.upgraded': SubscriptionUpgradedEvent,
  'subscription.downgrade_scheduled': SubscriptionDowngradeScheduledEvent,
  'subscription.canceled': SubscriptionCanceledEvent,
  'subscription.reactivated': SubscriptionReactivatedEvent,
  'invoice.paid': InvoicePaidEvent,
  'payment.failed': PaymentFailedEvent,
  'checkout.session_created': CheckoutSessionCreatedEvent,
  'tool.created': ToolCreatedEvent,
  'tool.updated': ToolUpdatedEvent,
  'tool.deleted': ToolDeletedEvent,
  'tool.published': ToolPublishedEvent,
  'tool.executed': ToolExecutedEvent,
  'webhook.processed': WebhookProcessedEvent,
  'webhook.dead_letter': WebhookDeadLetterEvent,
  'webhook_config.endpoint_created': WebhookEndpointCreatedEvent,
  'webhook_config.endpoint_auto_disabled': WebhookEndpointAutoDisabledEvent,
  'api_key.created': ApiKeyCreatedEvent,
  'api_key.revoked': ApiKeyRevokedEvent,
  'dsar.submitted': DsarSubmittedEvent,
  'dsar.fulfilled': DsarFulfilledEvent,
  'user.profile_updated': UserProfileUpdatedEvent,
  'user.deletion_requested': UserDeletionRequestedEvent,
  'onboarding.step_completed': OnboardingStepCompletedEvent,
  'onboarding.completed': OnboardingCompletedEvent,
  'security.suspicious_activity': SecuritySuspiciousActivityEvent,
  'security.ip_auto_blocked': SecurityIpAutoBlockedEvent,
  'authorization.denied': AuthorizationDeniedEvent,
} as const;

export type DomainEventName = keyof typeof EVENT_MAP;
export type DomainEventPayload<T extends DomainEventName> = InstanceType<(typeof EVENT_MAP)[T]>;
```

```
EVENT FLOW BY DOMAIN:

AUTH DOMAIN (6 events):
  auth.login_success   ──► AuditListener, WebhookListener, TrustedDeviceListener
  auth.login_failed    ──► AuditListener, IpBlocklistListener, LoginEventListener
  auth.logout          ──► AuditListener
  auth.password_changed──► AuditListener, WebhookListener, SessionRevokeListener
  auth.mfa_enabled     ──► AuditListener
  auth.mfa_disabled    ──► AuditListener

ORG DOMAIN (10 events):
  org.created          ──► AuditListener, WebhookListener, OnboardingListener, ProvisionQueue
  org.deleted          ──► AuditListener, WebhookListener, OrgPurgeQueue, CacheInvalidateListener
  org.suspended        ──► AuditListener, WebhookListener, SessionRevokeListener
  org.reactivated      ──► AuditListener, WebhookListener
  org.plan_changed     ──► AuditListener, WebhookListener, QuotaRecalcListener, CacheInvalidateListener
  org.deletion_initiated──► AuditListener, EmailQueue
  org.settings_updated ──► AuditListener, CacheInvalidateListener
  org.security_settings_updated ──► AuditListener, CacheInvalidateListener
  org.mfa_enforcement_enabled ──► AuditListener, EmailQueue
  org.ownership_transferred ──► AuditListener, WebhookListener

MEMBER DOMAIN (5 events):
  member.invited       ──► AuditListener, EmailQueue
  member.joined        ──► AuditListener, WebhookListener, OnboardingListener
  member.role_changed  ──► AuditListener, WebhookListener, CacheInvalidateListener
  member.removed       ──► AuditListener, WebhookListener, SessionRevokeListener
  member.left          ──► AuditListener

BILLING DOMAIN (7 events):
  subscription.created ──► AuditListener, WebhookListener, OnboardingListener
  subscription.upgraded──► AuditListener, WebhookListener, QuotaRecalcListener
  subscription.downgrade_scheduled ──► AuditListener, EmailQueue
  subscription.canceled──► AuditListener, WebhookListener
  subscription.reactivated ──► AuditListener, WebhookListener
  invoice.paid         ──► AuditListener, WebhookListener
  payment.failed       ──► AuditListener, WebhookListener, EmailQueue

TOOL DOMAIN (5 events):
  tool.created         ──► AuditListener, WebhookListener
  tool.updated         ──► AuditListener, WebhookListener, CacheInvalidateListener
  tool.deleted         ──► AuditListener, WebhookListener, CacheInvalidateListener
  tool.published       ──► AuditListener, WebhookListener
  tool.executed        ──► UsageRecordListener

COMPLIANCE DOMAIN (2 events):
  dsar.submitted       ──► AuditListener, DsarProcessingQueue
  dsar.fulfilled       ──► AuditListener, EmailQueue

SECURITY DOMAIN (3 events):
  security.suspicious_activity ──► AuditListener, EmailQueue
  security.ip_auto_blocked     ──► AuditListener
  authorization.denied         ──► AuthorizationLogListener
```

---

## 7. BaseProcessor — Abstract Worker Foundation

```typescript
// src/background-jobs/base-processor.ts

import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { Histogram, Counter, Gauge } from 'prom-client';
import { trace, SpanStatusCode, context as otelContext } from '@opentelemetry/api';

const jobDuration = new Histogram({
  name: 'bullmq_job_duration_seconds',
  help: 'BullMQ job processing duration',
  labelNames: ['queue', 'job_name', 'status'],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300],
});

const jobAttempts = new Counter({
  name: 'bullmq_job_attempts_total',
  help: 'BullMQ job attempt count',
  labelNames: ['queue', 'job_name', 'status'],
});

const jobsActive = new Gauge({
  name: 'bullmq_jobs_active',
  help: 'Currently processing jobs',
  labelNames: ['queue'],
});

export abstract class BaseProcessor {
  protected abstract readonly logger: Logger;
  protected abstract readonly queueName: string;

  protected async processWithInstrumentation(
    job: Job,
    handler: (job: Job) => Promise<void>,
  ): Promise<void> {
    const tracer = trace.getTracer('background-jobs');
    const span = tracer.startSpan(`job:${this.queueName}:${job.name}`, {
      attributes: {
        'job.id': job.id ?? 'unknown',
        'job.name': job.name,
        'job.queue': this.queueName,
        'job.attempt': job.attemptsMade,
        'job.data.orgId': (job.data as any)?.orgId ?? 'unknown',
      },
    });

    jobsActive.inc({ queue: this.queueName });
    const timer = jobDuration.startTimer({
      queue: this.queueName,
      job_name: job.name,
    });

    try {
      await otelContext.with(trace.setSpan(otelContext.active(), span), async () => {
        await handler(job);
      });

      timer({ status: 'completed' });
      jobAttempts.inc({ queue: this.queueName, job_name: job.name, status: 'completed' });
      span.setStatus({ code: SpanStatusCode.OK });

      this.logger.log({
        msg: 'Job completed',
        queue: this.queueName,
        jobId: job.id,
        jobName: job.name,
        attempt: job.attemptsMade,
        durationMs: Math.round((timer as any)._duration * 1000),
      });
    } catch (err) {
      timer({ status: 'failed' });
      jobAttempts.inc({ queue: this.queueName, job_name: job.name, status: 'failed' });
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      span.recordException(err as Error);

      this.logger.error({
        msg: 'Job failed',
        queue: this.queueName,
        jobId: job.id,
        jobName: job.name,
        attempt: job.attemptsMade,
        maxAttempts: job.opts.attempts,
        error: (err as Error).message,
        stack: (err as Error).stack,
      });

      throw err; // Re-throw for BullMQ retry logic
    } finally {
      jobsActive.dec({ queue: this.queueName });
      span.end();
    }
  }

  protected throwUnrecoverable(message: string): never {
    // UnrecoverableError tells BullMQ to NOT retry (skip straight to failed)
    // Use for: invalid data, missing resource, business logic rejection
    throw new UnrecoverableError(message);
  }
}
```

```typescript
// Example: how a module processor extends BaseProcessor

// src/webhook-outbound/webhook-delivery.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { BaseProcessor } from '../background-jobs/base-processor';
import { CircuitBreakerService } from '../background-jobs/circuit-breaker.service';

@Processor('webhook-delivery', { concurrency: 10 })
export class WebhookDeliveryProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookDeliveryProcessor.name);
  private readonly base = new (class extends BaseProcessor {
    logger = new Logger('WebhookDeliveryProcessor');
    queueName = 'webhook-delivery';
  })();

  constructor(
    private readonly circuitBreaker: CircuitBreakerService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    return this.base.processWithInstrumentation(job, async (j) => {
      const { endpointUrl, payload, endpointId } = j.data;

      // Check circuit breaker for this endpoint
      if (this.circuitBreaker.isOpen(`webhook:${endpointId}`)) {
        throw new Error(`Circuit open for endpoint ${endpointId}`);
      }

      // Actual delivery logic (defined in Webhook Outbound module)
      await this.deliverWebhook(endpointUrl, payload);

      this.circuitBreaker.recordSuccess(`webhook:${endpointId}`);
    });
  }

  private async deliverWebhook(url: string, payload: unknown): Promise<void> {
    // Implementation in Webhook Outbound plan
  }
}
```

---

## 8. All 20 BullMQ Queues — Configuration Registry

```typescript
// src/background-jobs/queue-registry.ts

export interface QueueConfig {
  name: string;
  module: string;
  concurrency: number;
  retries: number;
  backoff?: { type: 'exponential' | 'fixed'; delay: number };
  limiter?: { max: number; duration: number };
  priority?: 'critical' | 'high' | 'normal' | 'low';
  completedRetention?: number;
  failedRetention?: number;
  stalledInterval?: number;
  maxStalledCount?: number;
  lockDuration?: number;
  description: string;
}

export const QUEUE_CONFIGS: QueueConfig[] = [
  // ─── TENANT PROVISIONING ────────────────────────────────
  {
    name: 'org-provision',
    module: 'TenantProvisioning',
    concurrency: 3,
    retries: 3,
    backoff: { type: 'exponential', delay: 2000 },
    priority: 'high',
    lockDuration: 60000,       // 60s — provisioning is slow
    description: 'New org setup: create Stripe customer, default settings, feature flags',
  },
  {
    name: 'org-purge',
    module: 'TenantProvisioning',
    concurrency: 1,            // Serialize to avoid cascading deletes race
    retries: 2,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'low',
    lockDuration: 300000,      // 5min — purge touches many tables
    description: 'Hard-delete org 30 days after soft delete',
  },
  {
    name: 'data-export',
    module: 'TenantProvisioning',
    concurrency: 2,
    retries: 2,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'normal',
    lockDuration: 600000,      // 10min — exports can be large
    description: 'Per-tenant data export (DSAR ACCESS, manual download)',
  },
  {
    name: 'email',
    module: 'TenantProvisioning',
    concurrency: 5,
    retries: 3,
    backoff: { type: 'exponential', delay: 1000 },
    limiter: { max: 10, duration: 1000 },  // 10 emails/sec
    priority: 'normal',
    description: 'Transactional email (invitations, alerts, receipts)',
  },

  // ─── CONFIG / QUOTAS ────────────────────────────────────
  {
    name: 'usage-aggregation',
    module: 'ConfigQuotas',
    concurrency: 1,            // Serialize aggregation
    retries: 5,
    backoff: { type: 'exponential', delay: 2000 },
    priority: 'normal',
    description: 'Aggregate Redis minute counters → PostgreSQL hourly/daily/monthly',
  },
  {
    name: 'quota-alerts',
    module: 'ConfigQuotas',
    concurrency: 2,
    retries: 3,
    backoff: { type: 'exponential', delay: 1000 },
    priority: 'normal',
    description: 'Check 80%/100% quota thresholds, enqueue email notification',
  },

  // ─── BILLING ────────────────────────────────────────────
  {
    name: 'stripe-sync',
    module: 'Billing',
    concurrency: 2,
    retries: 3,
    backoff: { type: 'exponential', delay: 2000 },
    limiter: { max: 5, duration: 1000 },   // 5 Stripe API calls/sec
    priority: 'high',
    description: 'Sync Stripe state (subscription, invoice, payment method)',
  },
  {
    name: 'billing-notifications',
    module: 'Billing',
    concurrency: 3,
    retries: 3,
    backoff: { type: 'exponential', delay: 1000 },
    priority: 'normal',
    description: 'Trial ending reminders, payment failure notices, receipt emails',
  },
  {
    name: 'billing-enforcement',
    module: 'Billing',
    concurrency: 1,            // Serialize enforcement actions
    retries: 3,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'high',
    description: 'Suspend past-due orgs, cancel unpaid subscriptions',
  },

  // ─── WEBHOOK ────────────────────────────────────────────
  {
    name: 'webhook-retry',
    module: 'WebhookInbound',
    concurrency: 3,
    retries: 5,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'high',
    description: 'Retry failed inbound webhook processing (Stripe events)',
  },
  {
    name: 'webhook-delivery',
    module: 'WebhookOutbound',
    concurrency: 10,           // Highest concurrency — latency-sensitive
    retries: 5,
    backoff: { type: 'exponential', delay: 10000 },  // 10s, 20s, 40s, 80s, 160s
    limiter: { max: 50, duration: 1000 },  // 50 deliveries/sec
    priority: 'normal',
    stalledInterval: 30000,    // Check for stalled every 30s
    maxStalledCount: 2,
    description: 'Deliver outbound webhooks to tenant endpoints',
  },

  // ─── AUDIT LOG ──────────────────────────────────────────
  {
    name: 'audit-write',
    module: 'AuditLog',
    concurrency: 5,
    retries: 5,
    backoff: { type: 'fixed', delay: 500 },  // Fast retry for DB writes
    priority: 'high',          // Audit must not be lost
    description: 'Write audit log entries to partitioned PostgreSQL table',
  },
  {
    name: 'audit-retention',
    module: 'AuditLog',
    concurrency: 1,
    retries: 3,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'low',
    lockDuration: 300000,      // 5min — partition drops can be slow
    description: 'Drop audit log partitions past retention period',
  },
  {
    name: 'audit-partition',
    module: 'AuditLog',
    concurrency: 1,
    retries: 2,
    backoff: { type: 'exponential', delay: 10000 },
    priority: 'low',
    description: 'Pre-create future monthly audit log partitions',
  },

  // ─── IP SECURITY ────────────────────────────────────────
  {
    name: 'geoip-update',
    module: 'IpSecurity',
    concurrency: 1,
    retries: 3,
    backoff: { type: 'exponential', delay: 60000 }, // 1min backoff (external download)
    priority: 'low',
    lockDuration: 600000,      // 10min — large file download
    description: 'Download updated MaxMind GeoIP database',
  },
  {
    name: 'threat-cleanup',
    module: 'IpSecurity',
    concurrency: 1,
    retries: 3,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'low',
    description: 'Remove expired IP blocklist entries',
  },

  // ─── COMPLIANCE ─────────────────────────────────────────
  {
    name: 'dsar-processing',
    module: 'Compliance',
    concurrency: 2,
    retries: 3,
    backoff: { type: 'exponential', delay: 10000 },
    priority: 'normal',
    lockDuration: 3600000,     // 1 hour — DSAR can involve large data scans
    description: 'Process DSAR requests (ACCESS export, ERASURE deletion)',
  },
  {
    name: 'breach-notification',
    module: 'Compliance',
    concurrency: 3,
    retries: 3,
    backoff: { type: 'exponential', delay: 2000 },
    priority: 'critical',      // Regulatory deadline: 72 hours
    description: 'Send breach notification emails to affected users',
  },
  {
    name: 'retention-cleanup',
    module: 'Compliance',
    concurrency: 1,
    retries: 3,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 'low',
    lockDuration: 300000,
    description: 'Hard-delete soft-deleted records past 30-day retention',
  },
  {
    name: 'pii-scan',
    module: 'Compliance',
    concurrency: 1,
    retries: 2,
    backoff: { type: 'exponential', delay: 30000 },
    priority: 'low',
    lockDuration: 3600000,     // 1 hour — scans all tables
    description: 'Scan tables for unclassified PII fields',
  },
];
```

```
QUEUE RESOURCE SUMMARY:

Total queues:        20
Total concurrency:   49 workers per pod (across all queues)
Rate-limited:        3 queues (email: 10/s, webhook-delivery: 50/s, stripe-sync: 5/s)
Long-running:        4 queues (dsar-processing, pii-scan, geoip-update, org-purge)
High priority:       5 queues (audit-write, stripe-sync, billing-enforcement, org-provision, webhook-retry)
Critical priority:   1 queue (breach-notification)

Redis connections:   ~40 per pod (2 per queue: 1 client, 1 worker)
Redis memory:        ~19MB for BullMQ job metadata

PRIORITY LEVELS:
├─ critical (1): breach-notification — regulatory deadline
├─ high (5):     audit-write, stripe-sync, billing-enforcement, org-provision, webhook-retry
├─ normal (9):   data-export, email, usage-aggregation, quota-alerts, billing-notifications,
│                webhook-delivery, dsar-processing, checkout.session_created related
├─ low (5):      org-purge, audit-retention, audit-partition, geoip-update, threat-cleanup,
│                retention-cleanup, pii-scan
```

---

## 9. All 25+ Cron Jobs — Schedule Registry

```typescript
// src/background-jobs/cron-registry.ts

export interface CronJobConfig {
  name: string;
  schedule: string;          // Cron expression (6 fields: sec min hr dom mon dow)
  module: string;
  handler: string;           // Method name in the service
  description: string;
  runOnLeaderOnly: boolean;  // true = only cron leader pod runs this
  timeout: number;           // Max execution time in ms
}

export const CRON_REGISTRY: CronJobConfig[] = [
  // ─── AUTH / SESSION ──────────────────────────────────────
  {
    name: 'session-cleanup',
    schedule: '0 0 * * * *',         // Every hour, on the hour
    module: 'Auth',
    handler: 'cleanupExpiredSessions',
    description: 'Delete expired sessions and refresh tokens',
    runOnLeaderOnly: true,
    timeout: 60000,
  },
  {
    name: 'jwt-key-rotation-check',
    schedule: '0 0 0 * * *',         // Daily midnight UTC
    module: 'SecurityHardening',
    handler: 'checkKeyRotation',
    description: 'Rotate RS256 JWT signing keys older than 90 days',
    runOnLeaderOnly: true,
    timeout: 30000,
  },

  // ─── CONFIG / QUOTAS ────────────────────────────────────
  {
    name: 'usage-aggregation-hourly',
    schedule: '0 5 * * * *',         // 5 minutes past every hour
    module: 'ConfigQuotas',
    handler: 'aggregateHourly',
    description: 'Aggregate Redis minute counters → PostgreSQL hourly rows',
    runOnLeaderOnly: true,
    timeout: 120000,
  },
  {
    name: 'usage-aggregation-daily',
    schedule: '0 15 0 * * *',        // 12:15 AM UTC
    module: 'ConfigQuotas',
    handler: 'aggregateDaily',
    description: 'Roll up hourly usage → daily aggregates',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'usage-aggregation-monthly',
    schedule: '0 30 0 1 * *',        // 12:30 AM UTC, 1st of month
    module: 'ConfigQuotas',
    handler: 'aggregateMonthly',
    description: 'Roll up daily usage → monthly aggregates',
    runOnLeaderOnly: true,
    timeout: 600000,
  },
  {
    name: 'quota-alerts',
    schedule: '0 0 9 * * *',         // 9 AM UTC daily
    module: 'ConfigQuotas',
    handler: 'checkQuotaAlerts',
    description: 'Check 80%/100% quota thresholds, send alerts',
    runOnLeaderOnly: true,
    timeout: 120000,
  },
  {
    name: 'override-expiry-cleanup',
    schedule: '0 0 2 * * *',         // 2 AM UTC daily
    module: 'ConfigQuotas',
    handler: 'cleanupExpiredOverrides',
    description: 'Remove expired feature flag and quota overrides',
    runOnLeaderOnly: true,
    timeout: 60000,
  },
  {
    name: 'usage-records-retention',
    schedule: '0 0 3 * * 0',         // 3 AM UTC, Sundays
    module: 'ConfigQuotas',
    handler: 'cleanupOldUsageRecords',
    description: 'Delete HOURLY usage records older than 7 days',
    runOnLeaderOnly: true,
    timeout: 300000,
  },

  // ─── BILLING ────────────────────────────────────────────
  {
    name: 'trial-ending-reminders',
    schedule: '0 0 10 * * *',        // 10 AM UTC daily
    module: 'Billing',
    handler: 'sendTrialEndingReminders',
    description: 'Email owners 3 days before trial expires',
    runOnLeaderOnly: true,
    timeout: 120000,
  },
  {
    name: 'suspend-past-due-orgs',
    schedule: '0 0 2 * * *',         // 2 AM UTC daily
    module: 'Billing',
    handler: 'suspendPastDueOrgs',
    description: 'Suspend orgs with invoices past-due >14 days',
    runOnLeaderOnly: true,
    timeout: 120000,
  },
  {
    name: 'cancel-unpaid-subscriptions',
    schedule: '0 0 3 * * *',         // 3 AM UTC daily
    module: 'Billing',
    handler: 'cancelUnpaidSubscriptions',
    description: 'Cancel subscriptions unpaid >30 days',
    runOnLeaderOnly: true,
    timeout: 120000,
  },
  {
    name: 'checkout-session-cleanup',
    schedule: '0 0 4 * * *',         // 4 AM UTC daily
    module: 'Billing',
    handler: 'cleanupAbandonedCheckouts',
    description: 'Expire checkout sessions abandoned >24 hours',
    runOnLeaderOnly: true,
    timeout: 60000,
  },

  // ─── AUDIT LOG ──────────────────────────────────────────
  {
    name: 'audit-retention-cleanup',
    schedule: '0 0 3 * * *',         // 3 AM UTC daily
    module: 'AuditLog',
    handler: 'dropExpiredPartitions',
    description: 'Drop audit log partitions past retention period',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'audit-partition-creation',
    schedule: '0 0 4 * * 0',         // 4 AM UTC Sundays
    module: 'AuditLog',
    handler: 'createFuturePartitions',
    description: 'Pre-create next 3 monthly audit log partitions',
    runOnLeaderOnly: true,
    timeout: 60000,
  },

  // ─── IP SECURITY ────────────────────────────────────────
  {
    name: 'geoip-database-update',
    schedule: '0 0 3 * * 3',         // 3 AM UTC Wednesdays
    module: 'IpSecurity',
    handler: 'updateGeoIpDatabase',
    description: 'Download updated MaxMind GeoIP database',
    runOnLeaderOnly: true,
    timeout: 600000,
  },
  {
    name: 'threat-blocklist-cleanup',
    schedule: '0 0 2 * * *',         // 2 AM UTC daily
    module: 'IpSecurity',
    handler: 'cleanupExpiredBlocklistEntries',
    description: 'Remove expired IP blocklist entries',
    runOnLeaderOnly: true,
    timeout: 60000,
  },

  // ─── COMPLIANCE ─────────────────────────────────────────
  {
    name: 'retention-hard-delete',
    schedule: '0 0 4 * * *',         // 4 AM UTC daily
    module: 'Compliance',
    handler: 'hardDeleteExpiredRecords',
    description: 'Hard-delete soft-deleted records past 30-day retention',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'pii-weekly-scan',
    schedule: '0 0 2 * * 0',         // 2 AM UTC Sundays
    module: 'Compliance',
    handler: 'runPiiScan',
    description: 'Scan all tables for unclassified PII fields',
    runOnLeaderOnly: true,
    timeout: 3600000,
  },

  // ─── DATABASE OPERATIONS ────────────────────────────────
  {
    name: 'session-token-cleanup',
    schedule: '0 0 2 * * *',         // 2 AM UTC daily
    module: 'DatabaseOperations',
    handler: 'cleanupExpiredTokens',
    description: 'Batch delete expired sessions, refresh tokens, magic links',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'login-event-cleanup',
    schedule: '0 0 3 * * *',         // 3 AM UTC daily
    module: 'DatabaseOperations',
    handler: 'cleanupOldLoginEvents',
    description: 'Delete login events older than 90 days',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'delivery-attempt-cleanup',
    schedule: '0 30 3 * * *',        // 3:30 AM UTC daily
    module: 'DatabaseOperations',
    handler: 'cleanupOldDeliveryAttempts',
    description: 'Delete webhook delivery attempts older than 30 days',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'auth-audit-cleanup',
    schedule: '0 0 3 * * *',         // 3 AM UTC daily
    module: 'DatabaseOperations',
    handler: 'cleanupOldAuthAuditLogs',
    description: 'Delete auth audit logs older than 90 days',
    runOnLeaderOnly: true,
    timeout: 300000,
  },
  {
    name: 'blocklist-expiry-cleanup',
    schedule: '0 30 2 * * *',        // 2:30 AM UTC daily
    module: 'DatabaseOperations',
    handler: 'cleanupExpiredBlocklistEntries',
    description: 'Delete expired IP blocklist entries',
    runOnLeaderOnly: true,
    timeout: 60000,
  },
];
```

```
CRON SCHEDULE TIMELINE (UTC):

00:00  session-cleanup (hourly)
00:00  jwt-key-rotation-check (daily)
 ...   session-cleanup repeats every hour
02:00  override-expiry-cleanup, session-token-cleanup, threat-blocklist-cleanup
02:00  suspend-past-due-orgs (Sun: pii-weekly-scan)
02:30  blocklist-expiry-cleanup
03:00  cancel-unpaid-subscriptions, login-event-cleanup, auth-audit-cleanup
03:00  audit-retention-cleanup (Sun: usage-records-retention)
03:00  (Wed: geoip-database-update)
03:30  delivery-attempt-cleanup
04:00  checkout-session-cleanup, retention-hard-delete (Sun: audit-partition-creation)
05:00  usage-aggregation-hourly (at :05 past each hour)
09:00  quota-alerts
10:00  trial-ending-reminders
 ...

WINDOW: 2-4 AM UTC is the maintenance window (lowest traffic)
NO OVERLAPPING: each job runs sequentially on the leader pod
SPREAD: jobs staggered by 30min to avoid resource contention
```

---

## 10. Job Deduplication

```typescript
// src/background-jobs/job-deduplication.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { InjectRedis } from '../redis/redis.decorators';
import Redis from 'ioredis';

@Injectable()
export class JobDeduplicationService {
  private readonly logger = new Logger(JobDeduplicationService.name);

  constructor(@InjectRedis('REDIS_QUEUE') private readonly redis: Redis) {}

  /**
   * Check if a job with this dedup key was already enqueued within the TTL window.
   * Returns true if the job should be SKIPPED (duplicate).
   */
  async isDuplicate(dedupKey: string, ttlSeconds: number = 300): Promise<boolean> {
    const key = `dedup:${dedupKey}`;
    const result = await this.redis.set(key, '1', 'EX', ttlSeconds, 'NX');
    // NX = set only if not exists
    // result = 'OK' → first time, NOT a duplicate
    // result = null → key exists, IS a duplicate
    return result === null;
  }

  async clearDedup(dedupKey: string): Promise<void> {
    await this.redis.del(`dedup:${dedupKey}`);
  }
}
```

```
DEDUPLICATION STRATEGY PER QUEUE:

Queue              │ Dedup Key                          │ TTL    │ Why
───────────────────┼────────────────────────────────────┼────────┼─────────────
org-provision      │ org-provision:{orgId}              │ 5min   │ Prevent double-provisioning on retry
data-export        │ data-export:{orgId}:{type}         │ 24h    │ Rate limit: 1 export per org per 24h
email              │ email:{to}:{template}:{hash}       │ 5min   │ Prevent duplicate emails on event retry
stripe-sync        │ stripe-sync:{eventId}              │ 1h     │ Stripe may deliver same event twice
webhook-delivery   │ webhook-delivery:{deliveryId}      │ 5min   │ Prevent double-delivery
audit-write        │ (no dedup — every event is unique) │ —      │ Audit writes are always unique
dsar-processing    │ dsar:{dsarId}                      │ 24h    │ Prevent re-processing same DSAR

HOW TO USE:

// In the service that enqueues:
async enqueueOrgProvision(orgId: string) {
  const isDup = await this.dedup.isDuplicate(`org-provision:${orgId}`, 300);
  if (isDup) {
    this.logger.warn({ msg: 'Duplicate org provision skipped', orgId });
    return;
  }
  await this.orgProvisionQueue.add('provision', { orgId });
}

// Dedup happens at ENQUEUE time (not in the worker)
// This prevents the job from entering the queue at all
// vs. checking in the worker (job already consumed a slot)
```

---

## 11. Dead Letter Queue (DLQ) Pattern

```typescript
// src/background-jobs/dead-letter.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue, Job } from 'bullmq';
import { Counter } from 'prom-client';

const dlqCounter = new Counter({
  name: 'bullmq_dead_letter_total',
  help: 'Jobs moved to dead letter queue',
  labelNames: ['source_queue', 'job_name', 'reason'],
});

@Injectable()
export class DeadLetterService {
  private readonly logger = new Logger(DeadLetterService.name);

  // DLQ is a convention, not a separate queue:
  // Failed jobs stay in their queue's "failed" set
  // This service provides inspection, retry, and alerting

  async onJobFailed(queue: string, job: Job, error: Error): Promise<void> {
    const isLastAttempt = job.attemptsMade >= (job.opts.attempts ?? 3);

    if (isLastAttempt) {
      dlqCounter.inc({
        source_queue: queue,
        job_name: job.name,
        reason: error.message.substring(0, 100),
      });

      this.logger.error({
        msg: 'Job exhausted all retries — dead letter',
        queue,
        jobId: job.id,
        jobName: job.name,
        attempts: job.attemptsMade,
        error: error.message,
        data: this.sanitizeJobData(job.data),
      });

      // Emit domain event for alerting
      // Critical queues (audit-write, stripe-sync) trigger PagerDuty
      if (['audit-write', 'stripe-sync', 'breach-notification'].includes(queue)) {
        this.logger.fatal({
          msg: 'CRITICAL: Job dead-lettered on critical queue',
          queue,
          jobId: job.id,
        });
        // Sentry alert with critical severity
      }
    }
  }

  private sanitizeJobData(data: unknown): unknown {
    if (typeof data !== 'object' || data === null) return data;
    const sanitized = { ...data as Record<string, unknown> };
    // Remove sensitive fields from logged data
    delete sanitized['password'];
    delete sanitized['token'];
    delete sanitized['secret'];
    delete sanitized['apiKey'];
    return sanitized;
  }
}
```

```
DLQ BEHAVIOR PER QUEUE:

Queue              │ Max Retries │ After DLQ                          │ Alert Level
───────────────────┼─────────────┼────────────────────────────────────┼────────────
audit-write        │ 5           │ Sentry CRITICAL, manual re-enqueue│ PagerDuty
stripe-sync        │ 3           │ Sentry CRITICAL, Stripe dashboard │ PagerDuty
breach-notification│ 3           │ Sentry CRITICAL, regulatory risk  │ PagerDuty
webhook-delivery   │ 5           │ Mark endpoint unhealthy, disable  │ WARN log
email              │ 3           │ Log, human can resend from admin  │ WARN log
org-provision      │ 3           │ Sentry ERROR, manual provision    │ Slack alert
dsar-processing    │ 3           │ Sentry ERROR, regulatory risk     │ Slack alert
retention-cleanup  │ 3           │ Log, will retry next day          │ INFO log
pii-scan           │ 2           │ Log, will retry next week         │ INFO log

FAILED JOB INSPECTION (via Bull Board):
├─ Bull Board shows failed jobs per queue
├─ Each failed job shows: data, error, stack trace, attempt count
├─ Admin can: retry, delete, or bulk retry from dashboard
└─ Retention: keep last 500 failed jobs per queue (then auto-prune)
```

---

## 12. Backpressure & Circuit Breaker

```typescript
// src/background-jobs/circuit-breaker.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { InjectRedis } from '../redis/redis.decorators';
import Redis from 'ioredis';
import { Gauge } from 'prom-client';

const circuitState = new Gauge({
  name: 'circuit_breaker_state',
  help: 'Circuit breaker state (0=closed, 1=half-open, 2=open)',
  labelNames: ['circuit'],
});

interface CircuitConfig {
  failureThreshold: number;     // Failures before opening
  successThreshold: number;     // Successes in half-open before closing
  openDuration: number;         // Seconds to stay open before half-open
}

const DEFAULT_CONFIG: CircuitConfig = {
  failureThreshold: 5,
  successThreshold: 3,
  openDuration: 60,
};

@Injectable()
export class CircuitBreakerService {
  private readonly logger = new Logger(CircuitBreakerService.name);

  constructor(@InjectRedis('REDIS_CACHE') private readonly redis: Redis) {}

  async isOpen(circuitName: string): Promise<boolean> {
    const state = await this.redis.get(`circuit:${circuitName}:state`);
    return state === 'open';
  }

  async recordSuccess(circuitName: string, config = DEFAULT_CONFIG): Promise<void> {
    const state = await this.redis.get(`circuit:${circuitName}:state`);
    if (state === 'half-open') {
      const successes = await this.redis.incr(`circuit:${circuitName}:half_open_successes`);
      if (successes >= config.successThreshold) {
        await this.close(circuitName);
      }
    }
    // Reset failure counter on success
    await this.redis.del(`circuit:${circuitName}:failures`);
  }

  async recordFailure(circuitName: string, config = DEFAULT_CONFIG): Promise<void> {
    const failures = await this.redis.incr(`circuit:${circuitName}:failures`);
    await this.redis.expire(`circuit:${circuitName}:failures`, config.openDuration * 2);

    if (failures >= config.failureThreshold) {
      await this.open(circuitName, config);
    }
  }

  private async open(circuitName: string, config: CircuitConfig): Promise<void> {
    await this.redis.set(`circuit:${circuitName}:state`, 'open', 'EX', config.openDuration);
    circuitState.set({ circuit: circuitName }, 2);
    this.logger.warn({ msg: 'Circuit breaker OPENED', circuit: circuitName });

    // After openDuration, key expires → half-open
    // Next call to isOpen() returns false → half-open behavior
  }

  private async close(circuitName: string): Promise<void> {
    await this.redis.del(
      `circuit:${circuitName}:state`,
      `circuit:${circuitName}:failures`,
      `circuit:${circuitName}:half_open_successes`,
    );
    circuitState.set({ circuit: circuitName }, 0);
    this.logger.log({ msg: 'Circuit breaker CLOSED', circuit: circuitName });
  }
}
```

```
CIRCUIT BREAKER PER DOWNSTREAM:

Circuit Name              │ Threshold │ Open Duration │ Used By
──────────────────────────┼───────────┼───────────────┼─────────────────
stripe-api                │ 5 failures│ 60s           │ stripe-sync queue
email-provider            │ 5 failures│ 120s          │ email queue
webhook:{endpointId}      │ 3 failures│ 300s          │ webhook-delivery queue
geoip-download            │ 3 failures│ 600s          │ geoip-update queue

BEHAVIOR WHEN CIRCUIT IS OPEN:

stripe-api open:
├─ stripe-sync jobs get delayed (not failed)
├─ Job moved to delayed set with delay = openDuration
├─ When circuit closes → delayed jobs auto-resume
└─ Alert: Slack notification "Stripe API circuit open"

email-provider open:
├─ email jobs get delayed (not failed)
├─ Non-urgent emails: delay until circuit closes
├─ Urgent emails (breach notification): bypass circuit, try anyway
└─ Alert: Slack notification "Email provider circuit open"

webhook:{endpointId} open:
├─ Deliveries for THIS endpoint get delayed
├─ Other endpoints unaffected (per-endpoint circuit)
├─ After 3 consecutive circuit opens: auto-disable endpoint
├─ WebhookEndpointAutoDisabledEvent emitted
└─ User notification: "Your webhook endpoint has been disabled"

BACKPRESSURE (queue-level):

If a queue has >1000 waiting jobs:
├─ Log WARNING with queue depth
├─ Prometheus metric: bullmq_queue_depth{queue}
├─ Alert if depth > 5000: investigate throughput
├─ NOT: reject new jobs (we want durability)
├─ NOT: drop old jobs (they might be important)
└─ Response: scale workers (add pods) or increase concurrency
```

---

## 13. Job Priority System

```
BULLMQ PRIORITY:
├─ BullMQ supports numeric priorities (lower number = higher priority)
├─ Default priority: unset (normal)
├─ We use 4 levels mapped to numbers:

Level     │ Number │ Use Case
──────────┼────────┼──────────────────────────────────────
critical  │ 1      │ Breach notification (regulatory deadline)
high      │ 2      │ Audit write, Stripe sync, billing enforcement
normal    │ 5      │ Webhook delivery, email, data export
low       │ 10     │ Org purge, GeoIP update, PII scan, cleanup jobs

HOW TO SET PRIORITY:

// When enqueuing:
await queue.add('job-name', data, { priority: 2 });

// In the queue registry, each queue has a default priority
// Individual jobs can override when needed:
await auditWriteQueue.add('write', auditData, {
  priority: 1,  // Override to critical for security audit
});

PRIORITY BEHAVIOR:
├─ Workers pick highest-priority (lowest number) jobs first
├─ Within same priority: FIFO order
├─ Starvation prevention: BullMQ doesn't starve low-priority jobs
│  (it rounds among priority levels, not strict priority)
├─ Rate-limited queues: priority applies within rate limit window
└─ Different queues = different workers = independent priority
```

---

## 14. Cron Collision Prevention — Single-Leader Election

```typescript
// src/background-jobs/cron-leader.service.ts

import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { InjectRedis } from '../redis/redis.decorators';
import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { Gauge } from 'prom-client';

const isLeaderGauge = new Gauge({
  name: 'cron_leader',
  help: 'Whether this pod is the cron leader (1=yes, 0=no)',
});

@Injectable()
export class CronLeaderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CronLeaderService.name);
  private readonly instanceId = randomUUID();
  private readonly LEADER_KEY = 'cron:leader';
  private readonly LEADER_TTL = 30; // seconds
  private readonly HEARTBEAT_INTERVAL = 10_000; // 10 seconds
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private _isLeader = false;

  constructor(@InjectRedis('REDIS_CACHE') private readonly redis: Redis) {}

  get isLeader(): boolean {
    return this._isLeader;
  }

  async onModuleInit(): Promise<void> {
    await this.tryAcquireLeadership();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.HEARTBEAT_INTERVAL);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this._isLeader) {
      // Release leadership on graceful shutdown
      await this.redis.eval(
        `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
        1,
        this.LEADER_KEY,
        this.instanceId,
      );
      this.logger.log('Released cron leadership.');
    }
  }

  private async tryAcquireLeadership(): Promise<void> {
    const result = await this.redis.set(
      this.LEADER_KEY,
      this.instanceId,
      'EX',
      this.LEADER_TTL,
      'NX',
    );
    this._isLeader = result === 'OK';
    isLeaderGauge.set(this._isLeader ? 1 : 0);

    if (this._isLeader) {
      this.logger.log(`This pod is the cron leader (instance: ${this.instanceId.slice(0, 8)})`);
    }
  }

  private async heartbeat(): Promise<void> {
    if (this._isLeader) {
      // Renew leadership TTL
      const result = await this.redis.eval(
        `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end`,
        1,
        this.LEADER_KEY,
        this.instanceId,
        this.LEADER_TTL,
      );
      if (result === 0) {
        // Lost leadership (someone else took it)
        this._isLeader = false;
        isLeaderGauge.set(0);
        this.logger.warn('Lost cron leadership.');
      }
    } else {
      // Try to acquire if no current leader
      await this.tryAcquireLeadership();
    }
  }
}
```

```typescript
// Usage in a cron handler:

import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLeaderService } from '../background-jobs/cron-leader.service';

@Injectable()
export class UsageAggregationCron {
  constructor(
    private readonly cronLeader: CronLeaderService,
    private readonly usageService: UsageAggregationService,
  ) {}

  @Cron('0 5 * * * *') // 5 min past every hour
  async aggregateHourly(): Promise<void> {
    if (!this.cronLeader.isLeader) return; // Not the leader → skip

    await this.usageService.aggregateHourlyUsage();
  }
}
```

```
HOW LEADER ELECTION WORKS:

4 pods running:
├─ Pod A starts first → SET cron:leader pod-A-uuid NX EX 30 → OK (leader)
├─ Pod B starts → SET cron:leader pod-B-uuid NX EX 30 → null (not leader)
├─ Pod C starts → null (not leader)
├─ Pod D starts → null (not leader)

Every 10 seconds:
├─ Leader (A): renew TTL → EXPIRE cron:leader 30 (if still holds key)
├─ Others (B,C,D): try SET NX → fail → still not leader

Pod A crashes:
├─ No heartbeat → key expires after 30s
├─ Next heartbeat from B/C/D → SET NX succeeds → new leader
├─ Failover time: 10s (heartbeat) + 30s (TTL) = ~40s max

Pod A restarts:
├─ New instance ID → tries SET NX → key exists → not leader
├─ Eventually if current leader dies, this pod can become leader

GUARANTEES:
├─ AT MOST ONE leader at any time (Redis SET NX is atomic)
├─ TTL prevents zombie leaders (crashed pod's key expires)
├─ Heartbeat prevents premature leader loss (key renewed before TTL)
├─ Failover: 10-40 seconds (acceptable for cron — jobs run at most hourly)
├─ Split-brain: impossible (SET NX is atomic, single Redis)
└─ Redis down: all pods become non-leaders → cron stops → resumes when Redis returns
```

---

## 15. Stalled Job Recovery

```
WHAT IS A STALLED JOB:

Scenario: Worker picks up a job, starts processing, then:
├─ Pod is killed (SIGKILL, OOM)
├─ Worker hangs (infinite loop, deadlock, network timeout)
├─ Process crashes (unhandled exception outside try/catch)

RESULT: Job is "active" but no worker is processing it → STALLED

BULLMQ STALLED JOB DETECTION:

BullMQ uses a lock per job:
├─ Worker acquires lock when starting job
├─ Worker extends lock every `lockDuration / 2`
├─ If lock expires → job is considered stalled
├─ Stalled check runs every `stalledInterval`

CONFIGURATION:

const workerOptions = {
  lockDuration: 30000,       // 30s lock (default for most queues)
  stalledInterval: 30000,    // Check for stalled jobs every 30s
  maxStalledCount: 2,        // Allow 2 stalls before moving to failed
  // After maxStalledCount: job moves to "failed" (not retried further)
};

SPECIAL CASES:

Long-running jobs (dsar-processing, pii-scan, geoip-update, org-purge):
├─ lockDuration: 3600000 (1 hour) for dsar-processing, pii-scan
├─ lockDuration: 600000 (10 min) for geoip-update, data-export
├─ lockDuration: 300000 (5 min) for org-purge
├─ These jobs MUST extend lock periodically:

// In long-running processor:
async process(job: Job) {
  for (const batch of batches) {
    await this.processBatch(batch);
    await job.extendLock(this.worker.opts.lockDuration); // Extend lock
    await job.updateProgress(batch.index / batches.length * 100);
  }
}

MONITORING:
├─ bullmq_stalled_jobs_total{queue} — counter of stalled jobs
├─ Alert: stalled > 0 → investigate worker health
├─ Bull Board: shows stalled jobs per queue
└─ Recovery: BullMQ auto-retries stalled jobs (up to maxStalledCount)
```

---

## 16. Global Concurrency Governance

```
CONCURRENCY MODEL:

PER QUEUE (configured in queue registry):
├─ webhook-delivery: 10 workers (latency-sensitive, high throughput)
├─ audit-write: 5 workers (must keep up with event volume)
├─ email: 5 workers (rate-limited to 10/sec anyway)
├─ org-provision: 3 workers
├─ billing-notifications: 3 workers, breach-notification: 3
├─ stripe-sync: 2, dsar-processing: 2, data-export: 2, quota-alerts: 2
├─ webhook-retry: 3
├─ All others: 1 worker (serialized processing)

TOTAL PER POD: ~49 concurrent workers
TOTAL SYSTEM (4 pods): ~196 concurrent workers

RESOURCE IMPACT:
├─ Each worker = 1 Redis connection (for lock heartbeat)
├─ 49 workers × 2 connections (client + worker) = ~98 Redis connections per pod
├─ 4 pods × 98 = ~392 Redis connections (within Redis maxclients default of 10000)
├─ Memory: ~0.5MB per worker = ~25MB per pod for BullMQ workers
├─ CPU: workers are I/O-bound (waiting on DB, HTTP, Redis)
│  └─ CPU impact is minimal — bottleneck is external I/O
├─ Database connections: workers share PrismaService pool (20 connections)
│  └─ 49 workers sharing 20 DB connections = some will wait (acceptable)

SCALING STRATEGY:

IF queue depth grows (>1000 waiting):
├─ Option 1: Increase concurrency for that queue (config change, restart)
├─ Option 2: Add more pods (horizontal scaling — more workers)
├─ Option 3: Increase rate limiter (if downstream can handle it)
└─ NOT: reduce concurrency on other queues (robbing Peter to pay Paul)

CONCURRENCY LIMITS PER DOWNSTREAM:
├─ Stripe API: total 5/sec across all pods (rate limiter on stripe-sync queue)
├─ Email provider: total 10/sec across all pods (rate limiter on email queue)
├─ Webhook endpoints: total 50/sec across all pods (rate limiter)
├─ PostgreSQL: limited by PrismaService pool (20 connections × 4 pods = 80)
│  └─ PgBouncer multiplexes to 100 server connections
└─ Redis: limited by connection count (~392 across 4 pods, well under 10K)

NOTE: BullMQ rate limiters are PER QUEUE, not per pod.
Since all pods share the same Redis-backed queue, the rate limiter
is GLOBAL across all pods automatically.
```

---

## 17. Graceful Shutdown Orchestration

```typescript
// src/background-jobs/graceful-shutdown.service.ts

import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

@Injectable()
export class GracefulShutdownService implements OnApplicationShutdown {
  private readonly logger = new Logger(GracefulShutdownService.name);

  constructor(private readonly moduleRef: ModuleRef) {}

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.logger.log(`Shutdown signal received: ${signal}`);

    // Phase 1: Stop accepting new jobs (close BullMQ workers)
    // BullMQ workers registered via @Processor are auto-closed by NestJS
    // but we log the drain status
    this.logger.log('Phase 1: Draining active jobs...');

    // Phase 2: Wait for active jobs to complete (up to 30 seconds)
    // NestJS handles this via enableShutdownHooks() + module lifecycle
    // Workers will finish current job, then close

    // Phase 3: Close Redis connections (handled by Redis module)
    // Phase 4: Close DB connections (handled by Database module)

    this.logger.log('Shutdown complete.');
  }
}
```

```
SHUTDOWN ORDER:

Signal: SIGTERM (Kubernetes pre-stop, docker stop)

1. NestJS interceptsshutdown hook → onApplicationShutdown()
2. Stop HTTP server (stop accepting requests)
3. BullMQ workers: finish current job, don't pick new ones
   └─ Worker.close() waits for active jobs (default 5s timeout)
   └─ Configurable: worker.close(30000) = wait up to 30s
4. CronLeaderService: release leadership key
5. Redis connections: graceful close
6. PrismaService: disconnect ($disconnect())
7. Process exits

KUBERNETES CONFIG:

spec:
  containers:
    - name: mcp-server
      lifecycle:
        preStop:
          exec:
            command: ["/bin/sh", "-c", "sleep 5"]
            # 5-second grace period for in-flight requests to drain
      terminationGracePeriodSeconds: 60
      # Kubernetes waits up to 60s for graceful shutdown

NestJS main.ts:
  app.enableShutdownHooks(); // Enable SIGTERM/SIGINT handling

UNGRACEFUL SHUTDOWN (SIGKILL, OOM):
├─ Active jobs become "stalled"
├─ BullMQ stalled detection picks them up (within stalledInterval)
├─ Jobs are retried (up to maxStalledCount)
├─ Leadership key expires (within TTL = 30s)
├─ Other pod acquires leadership
└─ Recovery time: ~30-60 seconds
```

---

## 18. OpenTelemetry Tracing for Jobs

```typescript
// src/background-jobs/job-tracing.ts
// Automatic instrumentation via @opentelemetry/instrumentation-bullmq

// In OpenTelemetry SDK setup (src/observability/tracing.ts):
import { BullMQInstrumentation } from '@opentelemetry/instrumentation-bullmq';

const bullmqInstrumentation = new BullMQInstrumentation({
  // Automatically creates spans for:
  // - Queue.add() (producer span)
  // - Worker.process() (consumer span, linked to producer)
  // - Queue.addBulk() (batch producer span)
});

// Register with OpenTelemetry SDK:
// sdk.registerInstrumentations([bullmqInstrumentation]);
```

```
TRACE FLOW:

HTTP Request → Controller → Service → EventEmitter2 → @OnEvent Listener
    │                                                       │
    │                                                  enqueue job
    │                                                       │
    ▼                                                       ▼
[HTTP Span]                                          [Queue.add Span]
    │                                                       │
    │                                                  (async, later)
    │                                                       │
    │                                                       ▼
    │                                               [Worker.process Span]
    │                                                       │
    │                                               [DB Query Span]
    │                                               [HTTP Call Span]
    └───────────── linked via traceId ──────────────────────┘

The @opentelemetry/instrumentation-bullmq automatically:
├─ Creates a producer span when Queue.add() is called
├─ Propagates trace context through the job data
├─ Creates a consumer span when Worker.process() runs
├─ Links consumer span to producer span (same trace)
├─ Adds attributes: job.id, job.name, queue, attempt
└─ Records span events for: completed, failed, stalled

RESULT IN TEMPO (trace viewer):
├─ Single trace shows: HTTP request → event → job enqueue → job process
├─ Latency breakdown: how long in queue, how long processing
├─ Error pinpointing: which job failed, on which attempt
└─ Cross-pod: trace follows job from pod A (enqueue) to pod B (process)
```

---

## 19. Bull Board Dashboard

```
BULL BOARD SETUP:

Route: /admin/queues (protected by platform admin auth guard)

Features:
├─ Real-time queue stats per queue:
│  ├─ Waiting, Active, Completed, Failed, Delayed, Paused counts
│  ├─ Throughput (jobs/minute)
│  └─ Job completion rate
├─ Individual job inspection:
│  ├─ Job data (payload), result, error, stack trace
│  ├─ Attempt history (each retry)
│  ├─ Timeline: created → waiting → active → completed/failed
│  └─ Logs captured during processing
├─ Job actions:
│  ├─ Retry failed job
│  ├─ Delete job
│  ├─ Bulk retry all failed jobs in queue
│  └─ Pause / Resume queue
└─ No public access: behind PlatformAdminGuard

IMPLEMENTATION:

// Already in BackgroundJobModule:
BullBoardModule.forRoot({
  route: '/admin/queues',
  adapter: ExpressAdapter,
}),
// + BullBoardModule.forFeature for each queue

// Route protection (in main.ts or via middleware):
// The Bull Board route is mounted under /admin/*
// AdminGuard checks: user.isPlatformAdmin OR user role includes 'platform_admin'

MONITORING VS DASHBOARD:
├─ Bull Board: real-time inspection, manual retry, job details
├─ Grafana: historical trends, alerting, capacity planning
├─ Both needed: Bull Board for ops, Grafana for monitoring
└─ Overlap: both show queue depth, but Grafana has alerting
```

---

## 20. Prometheus Metrics — Job Observability

```
APPLICATION METRICS (registered by JobMetricsService):

Histograms:
├─ bullmq_job_duration_seconds{queue, job_name, status}
│  Buckets: 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300
│  Source: BaseProcessor (wraps every job)
├─ event_listener_duration_seconds{event, listener}
│  Buckets: 0.001, 0.005, 0.01, 0.025, 0.05, 0.1
│  Source: BaseEventListener (wraps every listener)

Counters:
├─ bullmq_job_attempts_total{queue, job_name, status}
│  Values: completed, failed
├─ bullmq_dead_letter_total{source_queue, job_name, reason}
├─ event_listener_errors_total{event, listener}
├─ bullmq_stalled_jobs_total{queue}

Gauges:
├─ bullmq_jobs_active{queue}          — currently processing
├─ bullmq_queue_depth{queue}          — waiting + delayed + paused
├─ bullmq_queue_failed_count{queue}   — failed job count
├─ cron_leader{} = 1 or 0             — is this pod the cron leader?
├─ circuit_breaker_state{circuit}     — 0=closed, 1=half-open, 2=open

GRAFANA DASHBOARD (4 rows):

Row 1: Overview
├─ Jobs processed/min (all queues) — time series
├─ Job success rate — gauge (should be >99%)
├─ Active workers — gauge
├─ Dead letter count (24h) — stat (should be 0)

Row 2: Per-Queue Detail
├─ Queue depth (waiting) — stacked bar by queue
├─ Job duration p50/p95/p99 — time series by queue
├─ Failed jobs/min — time series by queue
├─ Rate limiter utilization — time series (email, webhook, stripe)

Row 3: Events
├─ Events emitted/min — time series by domain (auth.*, org.*, billing.*)
├─ Listener duration p95 — time series by listener
├─ Listener errors — counter by event
└─ Event → Job latency — histogram (time in queue before processing)

Row 4: Infrastructure
├─ Circuit breaker states — state timeline by circuit
├─ Cron leader — state timeline (which pod is leader)
├─ BullMQ Redis connections — gauge
├─ Stalled job recovery — counter by queue

ALERTS:
├─ Queue depth > 1000 for 5min → WARN (processing falling behind)
├─ Queue depth > 5000 for 5min → CRITICAL (severe backlog)
├─ Dead letter > 0 in 5min → WARN (jobs exhausting retries)
├─ Dead letter on critical queue → CRITICAL (PagerDuty)
├─ Job success rate < 95% for 10min → WARN
├─ Job success rate < 80% for 5min → CRITICAL
├─ Circuit breaker open for > 10min → WARN
├─ No cron leader for > 2min → WARN (cron jobs not running)
├─ Stalled jobs > 3 in 5min → WARN (worker health issue)
└─ Event listener p95 > 100ms → WARN (listener too slow, should enqueue)
```

---

## 21. Health Checks — Job System Health

```typescript
// src/background-jobs/job.health.ts

import { Injectable, Logger } from '@nestjs/common';
import { HealthCheckError, HealthIndicator, HealthIndicatorResult } from '@nestjs/terminus';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { CronLeaderService } from './cron-leader.service';
import { QUEUE_CONFIGS } from './queue-registry';

@Injectable()
export class JobHealthIndicator extends HealthIndicator {
  private readonly logger = new Logger(JobHealthIndicator.name);
  private readonly queues: Map<string, Queue> = new Map();

  constructor(
    private readonly cronLeader: CronLeaderService,
    // Inject all 20 queues via dynamic injection
    // In practice, use ModuleRef to get queues by name
  ) {
    super();
  }

  async isHealthy(key = 'jobs'): Promise<HealthIndicatorResult> {
    try {
      const queueStats: Record<string, any> = {};
      let totalFailed = 0;
      let totalStalled = 0;

      for (const config of QUEUE_CONFIGS) {
        const queue = this.queues.get(config.name);
        if (!queue) continue;

        const counts = await queue.getJobCounts(
          'waiting', 'active', 'completed', 'failed', 'delayed',
        );
        queueStats[config.name] = counts;
        totalFailed += counts.failed;

        // Check for stalled
        const stalledCount = await queue.getJobCounts('active');
        // (Stalled detection is more nuanced in practice)
      }

      // Healthy if: no queue has > 5000 waiting AND total failed < 100
      const maxWaiting = Math.max(
        ...Object.values(queueStats).map((s: any) => s.waiting || 0),
      );

      if (maxWaiting > 5000) {
        throw new Error(`Queue backlog critical: ${maxWaiting} waiting jobs`);
      }

      return this.getStatus(key, true, {
        isLeader: this.cronLeader.isLeader,
        totalFailed,
        maxQueueDepth: maxWaiting,
      });
    } catch (err: any) {
      throw new HealthCheckError(
        `Job health check failed: ${err.message}`,
        this.getStatus(key, false, { error: err.message }),
      );
    }
  }
}
```

```
HEALTH CHECK RESPONSE:

{
  "status": "ok",
  "info": {
    "jobs": {
      "status": "up",
      "isLeader": true,
      "totalFailed": 3,
      "maxQueueDepth": 42
    }
  }
}

FAILURE CONDITIONS:
├─ Any queue depth > 5000 → unhealthy
├─ Redis connection lost → unhealthy (BullMQ can't process)
├─ All workers stalled → unhealthy (but hard to detect in health check)
└─ NOTE: failed jobs alone don't make system unhealthy (they're expected)
```

---

## 22. Event → Job Flow — How Domain Events Become Background Work

```
COMPLETE FLOW EXAMPLE: User creates an organization

1. HTTP Request: POST /api/v1/organizations
   └─ Controller → OrgService.createOrganization()

2. Service writes to database:
   └─ PrismaService.$transaction: create Organization + Membership + default settings

3. Service emits domain event:
   └─ this.eventEmitter.emit(OrgCreatedEvent.event, new OrgCreatedEvent(...))

4. EventEmitter2 delivers to ALL registered listeners (synchronous):

   Listener A: AuditEventListener (@OnEvent('org.created'))
   ├─ Creates AuditLog entry
   ├─ Enqueues to 'audit-write' BullMQ queue
   └─ Returns (fast: ~2ms)

   Listener B: WebhookDispatchListener (@OnEvent('org.created'))
   ├─ Loads org's webhook endpoints from cache
   ├─ For each endpoint subscribed to 'org.created':
   │   └─ Enqueues to 'webhook-delivery' BullMQ queue
   └─ Returns (fast: ~5ms)

   Listener C: OnboardingListener (@OnEvent('org.created'))
   ├─ Creates OnboardingState record (wizard + checklist)
   └─ Returns (fast: ~3ms)

   Listener D: OrgProvisionListener (@OnEvent('org.created'))
   ├─ Enqueues to 'org-provision' BullMQ queue
   └─ Returns (fast: ~1ms)

5. All listeners complete (~11ms total)
   └─ Response returns to client (org created)

6. BullMQ workers process jobs (asynchronous, independent):

   Worker: audit-write (on any pod)
   └─ INSERT INTO audit_logs (partitioned) with hash chain

   Worker: webhook-delivery (on any pod)
   └─ HTTP POST to each endpoint URL with HMAC signature

   Worker: org-provision (on any pod)
   ├─ Create Stripe customer
   ├─ Set default feature flags in Redis
   ├─ Set default quotas in Redis
   ├─ Send welcome email
   └─ Emit OrgProvisionedEvent (for further downstream)

TIMING:
├─ Synchronous (in request): ~11ms (all listeners)
├─ Asynchronous (BullMQ): seconds to minutes (depends on queue depth)
├─ Total response time: ~50ms (DB write + listeners)
└─ Background work: continues after response sent
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  BACKGROUND JOB INFRASTRUCTURE — THE ASYNC BACKBONE                 │
│                                                                      │
│  Auth (4 modules):                                                   │
│  ├─ Emits: auth.login_success/failed, auth.logout,                 │
│  │         auth.password_changed, auth.mfa_enabled/disabled        │
│  ├─ Cron: session-cleanup (hourly), jwt-key-rotation-check (daily) │
│  └─ Consumes: CronLeaderService (leader-only cron)                 │
│                                                                      │
│  Multi-Tenancy (5 modules):                                         │
│  ├─ Emits: org.created/deleted/suspended/reactivated/plan_changed, │
│  │         member.invited/joined/role_changed/removed/left         │
│  ├─ Queues: org-provision, org-purge, data-export, email           │
│  └─ Consumes: BaseProcessor, DeduplicationService                  │
│                                                                      │
│  Billing (4 modules):                                                │
│  ├─ Emits: subscription.*, invoice.paid, payment.failed,           │
│  │         checkout.session_created                                 │
│  ├─ Queues: stripe-sync, billing-notifications, billing-enforcement│
│  ├─ Cron: trial reminders, suspend past-due, cancel unpaid         │
│  └─ Consumes: CircuitBreakerService (Stripe API), CronLeaderService│
│                                                                      │
│  Webhook Inbound:                                                    │
│  ├─ Emits: webhook.processed, webhook.dead_letter                  │
│  ├─ Queue: webhook-retry                                            │
│  └─ Consumes: BaseProcessor, DeadLetterService                     │
│                                                                      │
│  Webhook Outbound:                                                   │
│  ├─ Listens: @OnEvent('**') → enqueues to webhook-delivery        │
│  ├─ Queue: webhook-delivery (highest throughput: 10 concurrency)   │
│  └─ Consumes: CircuitBreakerService (per-endpoint), BaseProcessor  │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ Listens: @OnEvent('*') → enqueues to audit-write              │
│  ├─ Queues: audit-write, audit-retention, audit-partition          │
│  ├─ Cron: audit-retention-cleanup, audit-partition-creation        │
│  └─ Consumes: BaseProcessor, CronLeaderService                    │
│                                                                      │
│  IP Security:                                                        │
│  ├─ Listens: auth.login_failed → IpBlocklistListener               │
│  ├─ Queues: geoip-update, threat-cleanup                           │
│  ├─ Cron: geoip-database-update, threat-blocklist-cleanup          │
│  └─ Consumes: CronLeaderService, CircuitBreakerService             │
│                                                                      │
│  Config / Quotas:                                                    │
│  ├─ Listens: org.plan_changed → QuotaRecalcListener                │
│  ├─ Queues: usage-aggregation, quota-alerts                        │
│  ├─ Cron: 3 usage aggregation levels, quota alerts, override expiry│
│  └─ Consumes: CronLeaderService                                    │
│                                                                      │
│  Compliance:                                                         │
│  ├─ Emits: dsar.submitted, dsar.fulfilled                          │
│  ├─ Queues: dsar-processing, breach-notification,                  │
│  │         retention-cleanup, pii-scan                              │
│  ├─ Cron: retention-hard-delete, pii-weekly-scan                   │
│  └─ Consumes: BaseProcessor, CronLeaderService                    │
│                                                                      │
│  Settings / Profile:                                                 │
│  ├─ Emits: user.profile_updated, org.settings_updated, etc.        │
│  └─ Consumes: EventBusModule (emit only, no queues)                │
│                                                                      │
│  Onboarding:                                                         │
│  ├─ Listens: org.created, member.joined, subscription.created      │
│  ├─ Emits: onboarding.step_completed, onboarding.completed         │
│  └─ Consumes: EventBusModule                                       │
│                                                                      │
│  Database Operations:                                                │
│  ├─ Cron: 5 cleanup jobs (sessions, tokens, login events, etc.)    │
│  └─ Consumes: CronLeaderService                                    │
│                                                                      │
│  Redis Operations:                                                   │
│  ├─ Provides: REDIS_QUEUE connection for all BullMQ queues         │
│  ├─ Provides: REDIS_CACHE connection for leader election, circuits │
│  └─ Provides: REDIS_PUBSUB for cache invalidation events          │
│                                                                      │
│  Observability:                                                      │
│  ├─ Collects: all Prometheus metrics from this module              │
│  ├─ Traces: OpenTelemetry spans via @opentelemetry/instrumentation │
│  └─ Dashboard: Grafana panels for job system                       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

```
src/background-jobs/
├── background-job.module.ts              # @Global: BullMQ registration, Bull Board, ScheduleModule
├── base-processor.ts                     # Abstract worker: tracing, metrics, logging, error handling
├── queue-registry.ts                     # All 20 queue configs (name, concurrency, retry, limiter)
├── cron-registry.ts                      # All 25+ cron job configs (name, schedule, module)
├── cron-leader.service.ts                # Redis SET NX leader election for cron collision prevention
├── dead-letter.service.ts                # DLQ handling: alerting, inspection, manual retry
├── job-deduplication.service.ts          # Redis SET NX dedup for enqueue-time duplicate prevention
├── circuit-breaker.service.ts            # Per-downstream circuit breaker (Stripe, email, webhooks)
├── graceful-shutdown.service.ts          # SIGTERM handler: drain workers, close connections
├── job-metrics.service.ts               # Registers all Prometheus metrics (histograms, counters, gauges)
├── job.health.ts                        # Health indicator: queue depth, failed count, leader status
└── constants.ts                         # Priority levels, default configs, timeout values

src/event-bus/
├── event-bus.module.ts                  # @Global: EventEmitterModule.forRoot with EventEmitter2 config
├── base-event-listener.ts              # Abstract listener: try/catch, metrics, logging
└── events/
    ├── index.ts                        # All 45+ typed event classes + EVENT_MAP + type utilities
    ├── auth.events.ts                  # Auth domain events (6)
    ├── org.events.ts                   # Organization domain events (10)
    ├── member.events.ts                # Member domain events (5)
    ├── billing.events.ts              # Billing/subscription domain events (7)
    ├── tool.events.ts                 # Tool domain events (5)
    ├── webhook.events.ts              # Webhook domain events (4)
    ├── compliance.events.ts           # Compliance domain events (2)
    ├── user.events.ts                 # User domain events (2)
    ├── onboarding.events.ts           # Onboarding domain events (2)
    └── security.events.ts            # Security domain events (3)
```

---

## 25. Error Handling Philosophy

```
THREE ERROR CATEGORIES:

1. TRANSIENT ERRORS (retry automatically):
   ├─ Network timeout (Stripe API, webhook endpoint, email provider)
   ├─ Database connection pool exhausted (temporary)
   ├─ Redis connection blip
   ├─ Rate limit (429 from downstream)
   └─ BullMQ retries with exponential backoff

2. PERMANENT ERRORS (do NOT retry — UnrecoverableError):
   ├─ Invalid job data (missing required fields, malformed payload)
   ├─ Resource not found (org deleted between enqueue and process)
   ├─ Business logic rejection (plan doesn't allow this action)
   ├─ Authentication failure (invalid API key for downstream)
   └─ BullMQ moves to "failed" immediately (no retry)

3. PARTIAL ERRORS (retry with modified data):
   ├─ Batch job where some items succeed and some fail
   ├─ Pattern: process batch, collect failures, re-enqueue only failures
   ├─ Example: bulk email (10 recipients, 2 bounce) → re-enqueue 2
   └─ Job stores partial progress (job.updateData with remaining items)

RETRY BACKOFF STRATEGIES:

Strategy     │ Pattern              │ Used By
─────────────┼──────────────────────┼──────────────────────────
Exponential  │ 1s, 2s, 4s, 8s, 16s │ Most queues (default)
Fixed        │ 500ms, 500ms, 500ms  │ audit-write (fast retry for DB writes)
Custom       │ 10s, 30s, 60s, 5m, 30m│ webhook-delivery (longer gaps for endpoints)

ERROR HANDLING IN WORKER:

async process(job: Job) {
  return this.base.processWithInstrumentation(job, async (j) => {
    // Validate data (permanent error if invalid)
    if (!j.data.orgId) {
      this.base.throwUnrecoverable('Missing orgId in job data');
    }

    // Check circuit breaker (transient — delay and retry)
    if (await this.circuitBreaker.isOpen('stripe-api')) {
      throw new Error('Stripe API circuit open');
    }

    try {
      await this.doWork(j.data);
    } catch (err) {
      // Record circuit breaker failure
      await this.circuitBreaker.recordFailure('stripe-api');

      // Classify error
      if (err.status === 400) {
        this.base.throwUnrecoverable(`Stripe rejected: ${err.message}`);
      }
      // All other errors: let BullMQ retry
      throw err;
    }
  });
}
```

---

## 26. Security Considerations

```
□ Job Data Sanitization:
│  ├─ NEVER store passwords, tokens, or secrets in job data
│  ├─ Job data is stored in Redis (plaintext, even with TLS)
│  ├─ Bull Board shows job data (visible to platform admins)
│  ├─ Store only IDs and references, not sensitive values
│  │  ├─ Bad: { email: "user@example.com", password: "..." }
│  │  └─ Good: { userId: "cuid123", action: "send_welcome" }
│  └─ DeadLetterService.sanitizeJobData strips sensitive fields from logs

□ Bull Board Access Control:
│  ├─ Route: /admin/queues
│  ├─ Protected by: PlatformAdminGuard (role-based access)
│  ├─ Not exposed publicly (internal admin only)
│  ├─ Rate limited: standard API rate limiting applies
│  └─ Audit logged: access to Bull Board is audit-logged

□ Event Data:
│  ├─ Domain events carry the minimum data needed by listeners
│  ├─ Sensitive data (credentials, tokens): pass by ID, not by value
│  ├─ Event data is in-memory (not persisted — unlike BullMQ job data)
│  └─ Listener errors are logged WITHOUT event payload (could contain PII)

□ Redis Security:
│  ├─ BullMQ connections use Redis ACL user (mcp-app) — see Redis Operations plan
│  ├─ TLS in production
│  ├─ maxmemory-policy: noeviction (BullMQ data must not be evicted)
│  └─ Dangerous command renaming: FLUSHDB, FLUSHALL disabled

□ Cron Leader:
│  ├─ Leader election key in Redis (cron:leader)
│  ├─ Only leader runs cron → prevents duplicate execution
│  ├─ Leader key expires if pod crashes → another pod takes over
│  └─ No security risk: cron jobs run with same app permissions
```

---

## 27. Testing Strategy

```
UNIT TESTS (~30 tests):

BaseProcessor:
├─ Creates OpenTelemetry span with correct attributes
├─ Records job duration histogram on success
├─ Records job error counter on failure
├─ Logs job completion with duration
├─ Logs job failure with error and stack trace
├─ throwUnrecoverable creates UnrecoverableError
├─ Decrements active gauge on completion and failure

CronLeaderService:
├─ Acquires leadership on first SET NX
├─ Does not acquire when key already exists
├─ Renews TTL on heartbeat when leader
├─ Loses leadership when renewal fails
├─ Tries to acquire on heartbeat when not leader
├─ Releases key on onModuleDestroy

JobDeduplicationService:
├─ First call returns false (not duplicate)
├─ Second call within TTL returns true (duplicate)
├─ Call after TTL returns false (expired)
├─ clearDedup removes the key

CircuitBreakerService:
├─ Starts closed (isOpen returns false)
├─ Opens after failureThreshold failures
├─ Returns true for isOpen when open
├─ Transitions to half-open after openDuration
├─ Closes after successThreshold successes in half-open
├─ Resets failure counter on success

DeadLetterService:
├─ Logs critical alert for critical queues (audit-write, stripe-sync)
├─ Logs warn for non-critical queues
├─ Sanitizes sensitive fields from job data
├─ Increments dead_letter counter

GracefulShutdownService:
├─ Logs shutdown signal
├─ Completes without error

BaseEventListener:
├─ Records duration histogram for successful handling
├─ Catches and logs errors without rethrowing
├─ Increments error counter on failure

INTEGRATION TESTS (~15 tests):

BullMQ Queue:
├─ Job enqueued and processed by worker
├─ Failed job retried with exponential backoff
├─ UnrecoverableError skips retry, moves to failed
├─ Rate limiter throttles job processing
├─ Priority: high-priority job processed before low-priority
├─ Job deduplication: duplicate enqueue is skipped
├─ Stalled job detection and recovery

EventEmitter2:
├─ Event emitted and received by @OnEvent listener
├─ Wildcard @OnEvent('org.*') catches all org events
├─ Listener error does not crash the event emitter
├─ Multiple listeners for same event all execute

Cron Leader:
├─ Only one of 2 simulated pods runs the cron handler
├─ Leader failover when leader disconnects

Circuit Breaker:
├─ Jobs delayed when circuit is open
├─ Jobs resume when circuit closes

End-to-End:
├─ HTTP request → domain event → BullMQ job → processed
├─ Cron trigger → leader check → BullMQ enqueue → processed
```

---

## 28. Failure Scenarios & Recovery Playbook

```
SCENARIO 1: Redis goes down

Impact:
├─ BullMQ: all queues stop processing (Redis-dependent)
├─ EventEmitter2: continues working (in-memory, no Redis)
├─ Cron leader: all pods lose leadership (cron stops)
├─ Dedup/Circuit breaker: fail-open (allow jobs, skip dedup)

Recovery:
├─ Redis Sentinel promotes replica (35-45s failover)
├─ ioredis auto-reconnects to new primary
├─ BullMQ workers resume processing (Redis persists queue state)
├─ New cron leader elected (~40s after Redis returns)
├─ No data loss: BullMQ jobs survive Redis restart (AOF + RDB)
└─ Alert: cron_leader=0 on all pods for > 2 minutes

SCENARIO 2: Queue backlog (downstream slow)

Symptoms:
├─ bullmq_queue_depth > 5000 on webhook-delivery
├─ webhook endpoint responding slowly (>5s per delivery)

Diagnosis:
├─ Check circuit_breaker_state for affected endpoint
├─ Check webhook endpoint health (is it actually slow or down?)
├─ Check bullmq_job_duration_seconds p95

Recovery:
├─ If one endpoint: circuit breaker auto-opens, delays that endpoint's jobs
├─ If many endpoints: increase concurrency (10 → 20), add pods
├─ If all endpoints: external issue → wait for recovery, jobs are durable
├─ Drastic: pause queue via Bull Board, investigate, resume
└─ Jobs don't expire — they wait in Redis indefinitely

SCENARIO 3: Worker pod OOM-killed

Impact:
├─ Active jobs on that pod become stalled
├─ Other pods continue processing their jobs

Recovery:
├─ Kubernetes restarts the pod (restartPolicy: Always)
├─ BullMQ stalled detection runs every 30s on other pods
├─ Stalled jobs are retried (up to maxStalledCount)
├─ If OOM repeats: investigate memory leak, increase pod memory
└─ Temporary: reduce concurrency on memory-heavy queues

SCENARIO 4: Duplicate events (event emitted twice)

Cause:
├─ Service emits event, transaction rolls back, re-executes, emits again
├─ BullMQ delivers same job twice (rare but possible with stalls)

Prevention:
├─ JobDeduplicationService: SET NX prevents duplicate enqueue
├─ Emit events AFTER transaction commits (not inside transaction)
├─ Workers should be idempotent (same job processed twice = same result)

Pattern for idempotent processing:
├─ Use unique constraint on result (e.g., delivery_id + endpoint_id)
├─ Check "already processed" before doing work
├─ Upsert instead of insert (create or update, never duplicate)

SCENARIO 5: Cron leader dies during long-running job

Impact:
├─ Cron job was running on leader pod (e.g., usage aggregation)
├─ Pod dies → job is lost (cron jobs are NOT BullMQ — in-memory)
├─ New leader elected → next cron trigger will run the job again

Prevention:
├─ Cron triggers should enqueue to BullMQ (durable)
├─ @Cron fires the trigger, BullMQ does the work
├─ If cron handler ITSELF does the work (simple tasks): idempotent
│  (re-running usage aggregation for same hour → upsert, not duplicate)
└─ Long-running cron work MUST go through BullMQ queue
```

---

## 29. Execution Order

### Phase P1 — Core Modules (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | EventBusModule: EventEmitterModule.forRoot with EventEmitter2 config | 1h | — |
| P1.2 | Typed event registry: all 45+ event classes with EVENT_MAP | 4h | — |
| P1.3 | BaseEventListener: try/catch wrapper, metrics, logging | 1.5h | P1.1 |
| P1.4 | Queue registry: all 20 queue configs (QueueConfig[] with name, concurrency, retry, limiter) | 2h | — |
| P1.5 | BackgroundJobModule: BullModule.registerQueueAsync for all 20 queues | 2h | P1.4 |
| P1.6 | BaseProcessor: abstract worker with tracing, metrics, logging, UnrecoverableError | 3h | P1.5 |
| P1.7 | JobMetricsService: register all Prometheus metrics | 1.5h | P1.6 |
| P1.8 | Unit tests: BaseProcessor, BaseEventListener, event types | 3h | P1.1-P1.7 |

### Phase P2 — Reliability Services (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | CronLeaderService: Redis SET NX leader election + heartbeat | 2h | P1.5 |
| P2.2 | Cron registry: all 25+ cron job configs with schedules | 1.5h | P2.1 |
| P2.3 | JobDeduplicationService: SET NX enqueue-time dedup | 1.5h | P1.5 |
| P2.4 | DeadLetterService: DLQ alerting, sanitization, critical queue escalation | 2h | P1.6 |
| P2.5 | CircuitBreakerService: Redis-backed per-downstream circuit breaker | 3h | P1.5 |
| P2.6 | GracefulShutdownService: SIGTERM drain orchestration | 1.5h | P1.5 |
| P2.7 | Stalled job configuration: per-queue lockDuration, stalledInterval, maxStalledCount | 1h | P1.4 |
| P2.8 | Unit tests: CronLeader, Dedup, DLQ, CircuitBreaker, Shutdown | 3h | P2.1-P2.6 |

### Phase P3 — Dashboard & Observability (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | Bull Board: wire all 20 queues + ExpressAdapter + PlatformAdminGuard | 2h | P1.5 |
| P3.2 | OpenTelemetry BullMQ instrumentation: @opentelemetry/instrumentation-bullmq setup | 1.5h | P1.6 |
| P3.3 | JobHealthIndicator: queue depth + failed count + leader status | 2h | P1.5, P2.1 |
| P3.4 | Grafana dashboard: 4-row job system dashboard (~16 panels) | 3h | P1.7 |
| P3.5 | Alerting rules: queue depth, dead letter, success rate, circuit breaker, leader | 1.5h | P3.4 |

### Phase P4 — Integration & Testing (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | Integration tests: BullMQ queue → worker → complete/fail/retry | 3h | All |
| P4.2 | Integration tests: EventEmitter2 → listener → BullMQ enqueue → process | 2h | All |
| P4.3 | Integration tests: cron leader election (2 simulated pods) | 2h | P2.1 |
| P4.4 | Integration tests: circuit breaker + backpressure | 1.5h | P2.5 |
| P4.5 | Integration tests: graceful shutdown (active jobs drain) | 1.5h | P2.6 |
| P4.6 | End-to-end: HTTP → event → job → completion with trace | 2h | All |

### Total Estimated Effort: ~60 hours (~7.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `bullmq` | `^5.x` | Redis-backed job queue | ❌ (planned in Redis Ops) |
| `@nestjs/bullmq` | `^11.x` | NestJS BullMQ integration | ❌ NEW |
| `@bull-board/nestjs` | `^6.x` | Bull Board NestJS module | ❌ (planned in Redis Ops) |
| `@bull-board/api` | `^6.x` | Bull Board core API | ❌ (planned in Redis Ops) |
| `@bull-board/express` | `^6.x` | Bull Board Express adapter | ❌ NEW |
| `@nestjs/event-emitter` | `^3.x` | NestJS EventEmitter2 wrapper | ❌ NEW |
| `@nestjs/schedule` | `^4.x` | NestJS cron/interval scheduling | ❌ NEW |
| `@opentelemetry/instrumentation-bullmq` | `^0.x` | OTel auto-instrumentation for BullMQ | ❌ NEW |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ (Observability) |
| `ioredis` | `^5.4.x` | Redis client (BullMQ dependency) | ✅ (Redis Ops) |

New npm dependencies: **6** — `@nestjs/bullmq`, `@bull-board/express`, `@nestjs/event-emitter`, `@nestjs/schedule`, `@opentelemetry/instrumentation-bullmq`, plus `bullmq`/`@bull-board/*` already planned in Redis Operations.

---

> **This module is the async backbone.** Every side-effect in the system — audit writes, webhook deliveries, email sends, Stripe syncs, data exports, cleanup tasks — flows through either EventEmitter2 (synchronous, in-process) or BullMQ (durable, asynchronous, retriable). Without this module, the application can only do synchronous request/response work.

> **45+ typed domain events, 20 BullMQ queues, 25+ cron jobs.** The event registry is the contract between modules. The queue registry is the async runtime. The cron registry is the scheduler. All three are defined centrally but consumed by individual modules.

> **Cron leader election solves the multi-pod problem.** Without it, every @Cron job runs on every pod — 4 pods means 4 duplicate usage aggregations, 4 duplicate cleanup runs, 4 duplicate emails. With Redis SET NX leader election, exactly one pod runs each cron trigger, with automatic failover if the leader dies.

> **BaseProcessor is the pattern multiplier.** Instead of each of 20 queue processors reimplementing error handling, OpenTelemetry tracing, Prometheus metrics, and structured logging, one abstract class provides all of it. Every new queue processor inherits observability for free.

> **6 new npm dependencies.** The async infrastructure is mostly NestJS wrappers around well-established libraries (BullMQ, EventEmitter2, node-cron). The reliability services (leader election, dedup, circuit breaker, DLQ) are lightweight Redis patterns, not heavy libraries.

### B30.3 live implementation evidence — 2026-10-31

The API container now receives `JOBS_ENABLED` through the root Compose file; local `backend/.env` enables it, and the API waits for healthy Redis. A pending `tenant.provision` event committed before an API restart was processed after restart. A second probe began with an expired `PROCESSING` receipt to model a side effect that completed before its acknowledgement; the handler replayed safely and advanced the receipt to `COMPLETE` on attempt 2. A suspended-tenant event was retried with the configured exponential backoff and reached `DEAD` after eight attempts. Successful, replay and failure probes were removed after inspection. `BackgroundJobsService` closes the worker and queue during application shutdown, and Compose gives the container a 40-second stop grace period. Prisma reports the outbox/receipt migration current on the local database; the API and Redis both report healthy. Provider-specific workers remain owned by their feature chunks.
