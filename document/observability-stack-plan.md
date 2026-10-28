# Observability Stack — Metrics, Logging, Tracing & Alerting

## Execution amendment — 2026-10-26

- **Plan ID / stage:** OBS / A; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** GW. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own collection, dashboards and alerts; each domain owns its emitted metrics.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Prometheus/Grafana/Loki/Promtail and basic HTTP metrics exist. Structured logging, tracing and most business metrics are planned. Bootstrap does not depend on Redis/jobs.
- **Acceptance gate:** Configured Prometheus scrape returns metrics with an explicitly authorized scrape identity or protected network route; no public bypass is introduced; tokens and payload secrets are redacted.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: The unified observability infrastructure that collects, ships, stores, and visualizes all telemetry from the MCP server. Covers three pillars: Metrics (Prometheus + Grafana), Logging (nestjs-pino + Loki), and Tracing (OpenTelemetry + Tempo). Also covers alerting (Grafana Alerting → Slack/PagerDuty/email), error tracking (Sentry), uptime monitoring, SLO tracking, and the Grafana dashboards that give both engineers and the platform admin real-time visibility. This module does NOT create new metrics or logs — every other module already defines its own (~110 metrics, structured JSON logs). This module provides the infrastructure to collect, ship, store, query, and alert on all of it.  
> **NOT to be confused with**: The Audit Log module (user-facing activity trail stored in PostgreSQL). Observability is for ENGINEERS — operational visibility, debugging, alerting. Audit Log is for CUSTOMERS — compliance, accountability, activity history.  
> **Depends on**: GW; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · prom-client 15 · nestjs-pino · Pino · OpenTelemetry (@opentelemetry/sdk-node, @opentelemetry/auto-instrumentations-node) · @sentry/nestjs · Prometheus · Grafana · Grafana Loki · Grafana Tempo · Grafana Alerting · Docker Compose (local stack)

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Three Pillars](#2-architecture-overview--the-three-pillars)
3. [Design Decisions — Grafana Stack vs. Alternatives](#3-design-decisions--grafana-stack-vs-alternatives)
4. [Pillar 1: Metrics — Prometheus + Grafana](#4-pillar-1-metrics--prometheus--grafana)
5. [Metrics Endpoint — /metrics Configuration](#5-metrics-endpoint--metrics-configuration)
6. [Default Process Metrics & Custom Collectors](#6-default-process-metrics--custom-collectors)
7. [Metrics Registry — Centralized MetricsService](#7-metrics-registry--centralized-metricsservice)
8. [Metrics Catalog — All 110+ Metrics Across 13 Modules](#8-metrics-catalog--all-110-metrics-across-13-modules)
9. [Pillar 2: Logging — Pino + Loki](#9-pillar-2-logging--pino--loki)
10. [Structured Log Format & Correlation](#10-structured-log-format--correlation)
11. [Log Levels & Sampling Strategy](#11-log-levels--sampling-strategy)
12. [Log Shipping — Pino → Loki via pino-loki](#12-log-shipping--pino--loki-via-pino-loki)
13. [Pillar 3: Tracing — OpenTelemetry + Tempo](#13-pillar-3-tracing--opentelemetry--tempo)
14. [OpenTelemetry SDK Bootstrap](#14-opentelemetry-sdk-bootstrap)
15. [Auto-Instrumentation — What Gets Traced Automatically](#15-auto-instrumentation--what-gets-traced-automatically)
16. [Custom Spans — Manual Instrumentation for Business Logic](#16-custom-spans--manual-instrumentation-for-business-logic)
17. [Trace-Log Correlation — Linking Traces to Logs](#17-trace-log-correlation--linking-traces-to-logs)
18. [Error Tracking — Sentry Integration](#18-error-tracking--sentry-integration)
19. [Alerting — Grafana Alerting Rules](#19-alerting--grafana-alerting-rules)
20. [Alert Routing — Slack, PagerDuty, Email](#20-alert-routing--slack-pagerduty-email)
21. [SLO Tracking — Defining & Monitoring Service Level Objectives](#21-slo-tracking--defining--monitoring-service-level-objectives)
22. [Grafana Dashboards — What We Build](#22-grafana-dashboards--what-we-build)
23. [Dashboard: API Overview (The Golden Signals)](#23-dashboard-api-overview-the-golden-signals)
24. [Dashboard: Business Metrics](#24-dashboard-business-metrics)
25. [Dashboard: Infrastructure & Dependencies](#25-dashboard-infrastructure--dependencies)
26. [Local Development Stack — Docker Compose](#26-local-development-stack--docker-compose)
27. [NestJS Module Architecture](#27-nestjs-module-architecture)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW:
├─ 13 modules define ~110 Prometheus metrics via prom-client
│  ├─ But NO Prometheus server is scraping them
│  ├─ The /metrics endpoint exists (API Gateway plan) but goes nowhere
│  └─ Metrics are emitted into the void
│
├─ nestjs-pino is configured with structured JSON logging
│  ├─ But logs go to stdout only
│  ├─ No aggregation — logs from multiple instances are separate
│  ├─ No search — grep through files is the only option
│  ├─ No retention policy — logs fill up disk until someone notices
│  └─ No correlation — requestId is in logs but not queryable
│
├─ RequestIdMiddleware generates X-Request-Id per request
│  ├─ But no distributed tracing — can't follow a request across services
│  ├─ No spans — can't see WHERE time is spent inside a request
│  └─ No trace context propagation (if we add more services later)
│
├─ ~70 alerting rules are defined across plans
│  ├─ But NO alerting infrastructure to evaluate them
│  ├─ No notification channels (Slack, PagerDuty, email)
│  └─ Rules exist as comments in plan files, not as running config
│
├─ GlobalExceptionFilter logs errors
│  ├─ But no error TRACKING — how many users hit this error?
│  ├─ No error GROUPING — same error from different callers = separate log lines
│  ├─ No error ALERTING — nobody knows until a user complains
│  └─ No stack trace ANALYSIS — raw stack traces in JSON logs
│
├─ /health and /ready exist
│  ├─ But no UPTIME MONITORING — is the service actually up?
│  └─ No historical uptime data — "were we down last Tuesday?"
│
│  IN SUMMARY:
│  ├─ We EMIT telemetry (metrics, logs, request IDs)
│  ├─ But we don't COLLECT, STORE, QUERY, VISUALIZE, or ALERT on it
│  └─ It's like having smoke detectors with no fire station

THIS MODULE PROVIDES:
├─ Metrics Pipeline: /metrics → Prometheus → Grafana (dashboards + alerts)
├─ Logging Pipeline: pino → Loki → Grafana (search + correlation)
├─ Tracing Pipeline: OpenTelemetry → Tempo → Grafana (distributed traces)
├─ Error Tracking: Sentry (grouping, alerting, stack trace analysis)
├─ Alerting: Grafana Alerting → Slack/PagerDuty/email
├─ SLO Tracking: availability, latency, error rate objectives
├─ Dashboards: API overview, business metrics, infrastructure health
├─ Local Dev Stack: Docker Compose with full Grafana stack
└─ The infrastructure that makes all 110+ metrics actually useful
```

---

## 2. Architecture Overview — The Three Pillars

```
┌──────────────────────────────────────────────────────────────────────┐
│  THE THREE PILLARS OF OBSERVABILITY                                 │
│                                                                      │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐     │
│  │    METRICS       │  │    LOGGING       │  │    TRACING       │    │
│  │  (What happened) │  │  (Why it happened│  │  (Where it       │    │
│  │                  │  │   in detail)     │  │   happened)      │    │
│  ├─────────────────┤  ├─────────────────┤  ├─────────────────┤     │
│  │ prom-client      │  │ nestjs-pino      │  │ OpenTelemetry    │    │
│  │ ~110 metrics     │  │ JSON logs        │  │ auto-instrument  │    │
│  │ counters/hist/   │  │ requestId        │  │ HTTP + Prisma +  │    │
│  │ gauges           │  │ orgId/userId     │  │ Redis + BullMQ   │    │
│  ├─────────────────┤  ├─────────────────┤  ├─────────────────┤     │
│  │     ↓ scrape     │  │     ↓ push       │  │     ↓ push       │    │
│  │  Prometheus      │  │  Grafana Loki    │  │  Grafana Tempo   │    │
│  │  (TSDB)          │  │  (log store)     │  │  (trace store)   │    │
│  └────────┬────────┘  └────────┬────────┘  └────────┬────────┘     │
│           │                     │                     │              │
│           └─────────────┬───────┴─────────────────────┘              │
│                         ▼                                            │
│                   ┌───────────┐                                      │
│                   │  GRAFANA  │  ← Unified query + visualization    │
│                   │           │                                      │
│                   │ Dashboards│  ← 5 pre-built dashboards           │
│                   │ Alerting  │  ← ~70 alert rules                  │
│                   │ SLOs      │  ← availability + latency targets   │
│                   │ Explore   │  ← ad-hoc log/trace search          │
│                   └─────┬─────┘                                      │
│                         │                                            │
│              ┌──────────┴──────────┐                                │
│              ▼                     ▼                                 │
│         Slack/Email           PagerDuty                              │
│         (warnings)            (critical)                             │
│                                                                      │
│  FOURTH PILLAR (separate):                                          │
│  ┌─────────────────┐                                                │
│  │  ERROR TRACKING  │                                                │
│  │  Sentry          │  ← Unhandled exceptions, error grouping       │
│  │  @sentry/nestjs  │  ← Stack traces, breadcrumbs, release tracking│
│  └─────────────────┘                                                │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Grafana Stack vs. Alternatives

### Why Grafana Stack (Prometheus + Loki + Tempo)

```
OPTION A: GRAFANA STACK (Prometheus + Loki + Tempo) ← CHOSEN
├─ Cost: FREE (open-source, self-hosted) or Grafana Cloud free tier
├─ Metrics: Prometheus — industry standard, PromQL, prom-client native
├─ Logging: Loki — log aggregation designed for Grafana, label-based indexing
├─ Tracing: Tempo — trace storage, integrates with Loki/Prometheus
├─ Unified: ONE UI (Grafana) for metrics + logs + traces
├─ Correlation: click from metric spike → logs → trace → span
├─ Alerting: built-in Grafana Alerting (replaces Alertmanager)
├─ Docker Compose: all components run locally in dev
├─ Cloud option: Grafana Cloud has a generous free tier
│  (10K metrics, 50GB logs, 50GB traces per month)
└─ VERDICT: ✅ Best value, best integration, best DX

OPTION B: DATADOG (SaaS)
├─ Cost: $15-23/host/month for infra + APM + logs
├─ All-in-one: metrics, logs, traces, errors, dashboards
├─ Pros: zero infrastructure, best APM, RUM
├─ Cons: expensive at scale ($500+/month for a small team)
├─ Cons: vendor lock-in (proprietary query language)
└─ VERDICT: ❌ Too expensive for early-stage SaaS

OPTION C: ELK STACK (Elasticsearch + Logstash + Kibana)
├─ Cost: FREE (self-hosted) but resource-heavy
├─ Logging: excellent (Elasticsearch full-text search)
├─ Metrics: poor (Elastic Metrics is an afterthought)
├─ Tracing: Elastic APM exists but complex setup
├─ Cons: Elasticsearch is a RAM-hungry beast (~2GB minimum)
├─ Cons: three separate products to manage
└─ VERDICT: ❌ Over-engineered for our needs

OPTION D: AWS NATIVE (CloudWatch + X-Ray)
├─ Cost: pay-per-use (can get expensive with high log volume)
├─ Tight AWS integration
├─ Cons: mediocre dashboards, limited PromQL
├─ Cons: vendor lock-in to AWS
├─ Cons: no local dev story (everything is cloud)
└─ VERDICT: ❌ Poor DX, lock-in
```

### Why Sentry for Error Tracking (not just Grafana alerts)

```
DECISION: SENTRY + GRAFANA (not either/or)

GRAFANA ALERTING:
├─ Fires on metric thresholds (error_rate > 5%)
├─ Good for: "something is wrong with the system"
├─ Bad for: "what specific error, in what function, with what stack trace?"
└─ Metric-level, not error-level

SENTRY:
├─ Captures individual exceptions with full context
├─ Groups identical errors (same stack trace = one issue)
├─ Shows: error count, affected users, first/last seen, release
├─ Breadcrumbs: what happened before the error
├─ Stack traces: with source maps
├─ Performance monitoring: slow transactions
└─ VERDICT: Sentry for error DETAIL, Grafana for system HEALTH

SENTRY FREE TIER:
├─ 5K errors/month, 10K transactions/month
├─ 1 user, 30-day retention
├─ Enough for early-stage (upgrade when you need to)
└─ Self-hosted Sentry is also an option (Docker)
```

---

## 4. Pillar 1: Metrics — Prometheus + Grafana

```
HOW METRICS FLOW:

NestJS Application
├─ Each module registers its own metrics via prom-client
│  (counters, histograms, gauges — ~110 total)
├─ MetricsService provides a centralized registry
├─ GET /metrics → Prometheus text exposition format
│
│  Example output:
│  # HELP http_requests_total Total HTTP requests
│  # TYPE http_requests_total counter
│  http_requests_total{method="GET",path="/api/v1/tools",status="200"} 4523
│  http_requests_total{method="POST",path="/api/v1/tools",status="201"} 89
│  
│  # HELP http_request_duration_seconds HTTP request duration
│  # TYPE http_request_duration_seconds histogram
│  http_request_duration_seconds_bucket{le="0.01"} 3200
│  http_request_duration_seconds_bucket{le="0.05"} 4100
│  http_request_duration_seconds_bucket{le="0.1"} 4400
│  ...
│
└── Prometheus (scraper)
    ├─ Scrapes /metrics every 15 seconds
    ├─ Stores time-series data (TSDB)
    ├─ Retention: 15 days local (then Grafana Cloud or S3 for long-term)
    └─ PromQL queries available in Grafana
```

---

## 5. Metrics Endpoint — /metrics Configuration

```typescript
// src/observability/controllers/metrics.controller.ts

import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { register } from 'prom-client';
import { ApiExcludeController } from '@nestjs/swagger';

@ApiExcludeController()
@Controller()
export class MetricsController {
  @Get('metrics')
  async getMetrics(@Res() res: Response) {
    res.set('Content-Type', register.contentType);
    res.send(await register.metrics());
  }
}
```

```
ENDPOINT CONFIGURATION:

PATH: GET /metrics
├─ Returns: Prometheus text exposition format
├─ Content-Type: text/plain; version=0.0.4; charset=utf-8
├─ Auth: NONE (Prometheus scraper has no auth by default)
│  In production: restrict by IP or use basic auth via reverse proxy
├─ Excluded from: rate limiting, request logging, Swagger docs
├─ Latency: ~5-20ms (serializing ~110 metrics)
└─ Scrape interval: 15 seconds (Prometheus default)

SECURITY:
├─ /metrics MUST NOT be publicly accessible (exposes internal state)
├─ Options:
│  ├─ IP allowlist in Nginx/ALB (only Prometheus server IP)
│  ├─ Basic auth header required (Prometheus supports this)
│  ├─ Separate port (run metrics server on :9090, app on :3000)
│  └─ VPC-internal endpoint (Prometheus and app on same network)
├─ For local dev: no auth needed (localhost only)
└─ For production: IP allowlist or separate internal port
```

---

## 6. Default Process Metrics & Custom Collectors

```typescript
// src/observability/observability.bootstrap.ts
// Called once in main.ts before NestFactory.create()

import { collectDefaultMetrics, register } from 'prom-client';

export function bootstrapMetrics() {
  // Collect Node.js process metrics (CPU, memory, event loop, GC)
  collectDefaultMetrics({
    register,
    prefix: 'mcp_',
    labels: { app: 'mcp-server' },
  });
}
```

```
DEFAULT METRICS (collectDefaultMetrics provides):

PROCESS:
├─ mcp_process_cpu_user_seconds_total        — CPU time in user mode
├─ mcp_process_cpu_system_seconds_total      — CPU time in kernel mode
├─ mcp_process_resident_memory_bytes         — RSS memory
├─ mcp_process_heap_bytes                    — V8 heap total vs. used
├─ mcp_process_open_fds                      — Open file descriptors
├─ mcp_process_start_time_seconds            — Process start timestamp
└─ mcp_process_max_fds                       — Max file descriptors (ulimit)

EVENT LOOP:
├─ mcp_nodejs_eventloop_lag_seconds          — Event loop lag (p50, p99)
├─ mcp_nodejs_eventloop_lag_min_seconds      — Min lag
├─ mcp_nodejs_eventloop_lag_max_seconds      — Max lag
├─ mcp_nodejs_eventloop_lag_mean_seconds     — Mean lag
└─ mcp_nodejs_eventloop_lag_p99_seconds      — p99 lag

GC:
├─ mcp_nodejs_gc_duration_seconds            — GC pause duration (by type)
└─ mcp_nodejs_gc_runs_total                  — GC run count

ACTIVE HANDLES/REQUESTS:
├─ mcp_nodejs_active_handles_total           — Open sockets, timers, etc.
├─ mcp_nodejs_active_requests_total          — Pending async requests
└─ mcp_nodejs_version_info                   — Node.js version label

THESE ARE FREE — collectDefaultMetrics emits ~20 process metrics
with zero application code changes.
```

---

## 7. Metrics Registry — Centralized MetricsService

```typescript
// src/observability/services/metrics.service.ts

import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import {
  Counter, Histogram, Gauge, Registry, register,
  collectDefaultMetrics,
} from 'prom-client';

@Injectable()
export class MetricsService implements OnModuleInit {
  private readonly logger = new Logger(MetricsService.name);
  readonly registry: Registry = register;

  onModuleInit() {
    collectDefaultMetrics({
      register: this.registry,
      prefix: 'mcp_',
    });
    this.logger.log(`Metrics registry initialized. ${this.registry.getMetricsAsArray().length} metrics registered.`);
  }

  // ─── Factory methods for modules to create their metrics ───

  createCounter(config: {
    name: string;
    help: string;
    labelNames?: string[];
  }): Counter {
    const existing = this.registry.getSingleMetric(config.name);
    if (existing) return existing as Counter;
    return new Counter({
      ...config,
      registers: [this.registry],
    });
  }

  createHistogram(config: {
    name: string;
    help: string;
    labelNames?: string[];
    buckets?: number[];
  }): Histogram {
    const existing = this.registry.getSingleMetric(config.name);
    if (existing) return existing as Histogram;
    return new Histogram({
      ...config,
      registers: [this.registry],
    });
  }

  createGauge(config: {
    name: string;
    help: string;
    labelNames?: string[];
  }): Gauge {
    const existing = this.registry.getSingleMetric(config.name);
    if (existing) return existing as Gauge;
    return new Gauge({
      ...config,
      registers: [this.registry],
    });
  }
}
```

```
WHY A CENTRALIZED MetricsService:

PROBLEM WITHOUT IT:
├─ Each module creates metrics with `new Counter(...)` directly
├─ If two modules accidentally use the same metric name → crash
│  (prom-client throws "A metric with the name X has already been registered")
├─ No single place to see all registered metrics
├─ No way to add global labels (app, environment, instance)
└─ No way to share a metric across modules

WITH MetricsService:
├─ Factory methods check for existing metric before creating
├─ Single registry instance shared across all modules
├─ Global labels added once (app, environment)
├─ Modules inject MetricsService and call createCounter/Histogram/Gauge
├─ Metric deduplication: if same name exists, return existing instance
└─ Logging: on startup, log total metric count for verification
```

---

## 8. Metrics Catalog — All 110+ Metrics Across 13 Modules

```
COMPLETE METRICS INVENTORY (what already exists in other plans):

═══════════════════════════════════════════════════════════════════
 MODULE                    │ COUNTERS │ HISTOGRAMS │ GAUGES │ TOTAL
═══════════════════════════════════════════════════════════════════
 API Gateway               │    4     │     2      │   2    │   8
 Session & Token            │    3     │     1      │   1    │   5
 RLS & Query Scoping        │    1     │     1      │   0    │   2
 Data Isolation             │    0     │     1      │   0    │   1
 Product & Price Catalog    │    5     │     3      │   3    │  11
 Subscription Lifecycle     │   11     │     2      │   3    │  16
 Checkout & Payment         │    8     │     3      │   1    │  12
 Webhook Processing (In)    │    7     │     2      │   1    │  10
 Tenant Config & Quotas     │   10     │     3      │   0    │  13
 Tenant Provisioning        │    9     │     4      │   3    │  16
 Audit Log                  │    7     │     3      │   1    │  11
 IP Allowlisting & Security │    5     │     3      │   1    │   9
 Webhook Delivery (Out)     │    6     │     3      │   0    │   9
 Settings & Profile         │    8     │     2      │   0    │  10
───────────────────────────┼──────────┼────────────┼────────┼──────
 TOTAL                      │   84     │    33      │  16    │ 133
═══════════════════════════════════════════════════════════════════

PLUS ~20 default Node.js process metrics = ~153 total time series.

THIS MODULE ADDS NO NEW BUSINESS METRICS.
It provides the INFRASTRUCTURE to collect, store, and query all of them.
```

---

## 9. Pillar 2: Logging — Pino + Loki

```
LOGGING PIPELINE:

NestJS Application
├─ nestjs-pino (already configured in API Gateway plan)
│  ├─ Request/response logging via pino-http
│  ├─ Child loggers per request: requestId, orgId, userId
│  ├─ JSON structured output to stdout
│  └─ pino-pretty for local dev (human-readable)
│
├─ Application logs via @Logger()
│  ├─ this.logger.info('Tool executed', { toolId, durationMs })
│  ├─ this.logger.warn('Quota exceeded', { orgId, quota })
│  ├─ this.logger.error('Delivery failed', { endpointId, error })
│  └─ All logs include: timestamp, level, pid, hostname, msg, context
│
└── Log shipping to Loki:
    ├─ OPTION A: pino-loki transport (push from app) ← CHOSEN FOR DEV
    ├─ OPTION B: Promtail agent (reads stdout, pushes to Loki) ← PRODUCTION
    └─ OPTION C: Fluentd/Fluent Bit sidecar ← PRODUCTION ALTERNATIVE

WHY LOKI (not Elasticsearch):
├─ Loki indexes LABELS only (not full text) → 10x less storage
├─ Labels: {app="mcp-server", level="error", orgId="uuid"}
├─ Full text searchable via LogQL (grep-like, not inverted index)
├─ Native Grafana integration (same dashboard as metrics)
├─ Much lower resource footprint (~256MB RAM vs. 2GB+ for Elasticsearch)
└─ Trade-off: slightly slower full-text search, but label queries are instant
```

---

## 10. Structured Log Format & Correlation

```json
{
  "level": 30,
  "time": 1729771200000,
  "pid": 12345,
  "hostname": "mcp-server-abc123",
  "msg": "Tool executed successfully",
  "context": "ToolExecutionService",
  "requestId": "req_a1b2c3d4",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7",
  "orgId": "org_uuid",
  "userId": "user_uuid",
  "toolId": "tool_uuid",
  "durationMs": 142,
  "environment": "production",
  "version": "1.0.0"
}
```

```
CORRELATION FIELDS (present in every log line):

requestId (string):
├─ Generated by RequestIdMiddleware (already exists in API Gateway)
├─ Format: req_{uuid}
├─ Propagated to all child loggers within the request
├─ Allows: "show me all logs for this request" → LogQL query
└─ Included in error responses (customer can report it)

traceId (string):
├─ NEW: generated by OpenTelemetry SDK
├─ 32-char hex (W3C Trace Context format)
├─ Links log lines to distributed traces in Tempo
├─ Allows: click log line in Grafana → jump to full trace
└─ Injected into Pino context by OTel-Pino instrumentation

spanId (string):
├─ NEW: current span within the trace
├─ 16-char hex
├─ Shows which operation within the request produced this log
└─ Allows: correlate log with specific span in trace view

orgId (string):
├─ Tenant context (from AsyncLocalStorage)
├─ Allows: "show me all logs for this org" → debugging tenant issues
└─ Critical for multi-tenant debugging

userId (string):
├─ Authenticated user (from JWT/session)
├─ Allows: "show me all logs for this user's session"
└─ Privacy: userId is internal UUID, not PII

CORRELATION FLOW:
Request → RequestIdMiddleware sets requestId
       → OTel creates traceId + spanId
       → TenantContextMiddleware sets orgId
       → AuthGuard sets userId
       → All four propagated via AsyncLocalStorage → Pino child logger
       → Every log line within this request has all four fields
       → In Grafana: search by any of these → see everything related
```

---

## 11. Log Levels & Sampling Strategy

```
LOG LEVELS (Pino numeric levels):

10 = TRACE:
├─ Most verbose — individual function calls, intermediate values
├─ NEVER enabled in production
├─ Use: local debugging only
└─ Example: "Resolving tenant context from header X-Org-Id"

20 = DEBUG:
├─ Detailed operational info
├─ Disabled in production by default, enabled per-request via header
├─ Use: development, staging, on-demand debugging
└─ Example: "Cache miss for feature flag WEBHOOKS, org org_uuid"

30 = INFO:
├─ Normal operational events (the default production level)
├─ One log line per request (pino-http), plus key business events
├─ Use: production monitoring, audit trail
└─ Example: "Tool executed successfully", "Subscription upgraded"

40 = WARN:
├─ Something unexpected but recoverable
├─ Always logged in production
├─ Use: degraded service, approaching limits, retry
└─ Example: "Quota at 80%", "Webhook delivery retry #3"

50 = ERROR:
├─ Something failed and needs attention
├─ Always logged + triggers alert
├─ Use: unhandled exceptions, failed operations, broken integrations
└─ Example: "Stripe API call failed", "Database connection lost"

60 = FATAL:
├─ Application is crashing
├─ Always logged + triggers immediate page
├─ Use: unrecoverable errors, process exit
└─ Example: "Cannot connect to database on startup"

PRODUCTION LOG LEVEL: INFO (30)
├─ All INFO, WARN, ERROR, FATAL are logged
├─ DEBUG and TRACE are suppressed
├─ Override per-request: X-Debug-Level: debug header (internal only)
└─ Override per-instance: LOG_LEVEL env var

SAMPLING STRATEGY:
├─ Health check requests (/health, /ready): NOT LOGGED (excluded in pino-http)
├─ Metrics endpoint (/metrics): NOT LOGGED
├─ Successful requests (2xx): logged at INFO (1 line per request)
├─ Error requests (4xx/5xx): logged at WARN/ERROR (with body/stack)
├─ High-volume events (tool.executed): logged at INFO but sampled at 10% in production
│  ├─ Why: tool execution can be 1000+ req/min in busy orgs
│  ├─ Full logging would overwhelm Loki storage
│  ├─ Sampled via: if (Math.random() < 0.1) logger.info(...)
│  ├─ Metric is ALWAYS incremented (counter, not sampled)
│  └─ Errors are NEVER sampled (always logged)
└─ Audit events: ALWAYS logged (compliance requirement, not sampled)
```

---

## 12. Log Shipping — Pino → Loki via pino-loki

```typescript
// src/observability/logging/pino-loki.transport.ts
// Custom Pino transport that pushes logs to Grafana Loki

// In development: use pino-loki npm package as a Pino transport
// In production: use Promtail sidecar (reads stdout, pushes to Loki)

// ─── Development: pino-loki transport ───
// Configured in LoggerModule (API Gateway plan extension)

// logger.module.ts (extended configuration)
import { LoggerModule } from 'nestjs-pino';

export const ObservabilityLoggerConfig = {
  pinoHttp: {
    level: process.env.LOG_LEVEL || 'info',
    transport: process.env.NODE_ENV === 'development'
      ? {
          targets: [
            {
              target: 'pino-pretty',
              options: { colorize: true, singleLine: false },
              level: 'debug',
            },
            {
              target: 'pino-loki',
              options: {
                host: process.env.LOKI_URL || 'http://localhost:3100',
                labels: { app: 'mcp-server', environment: process.env.NODE_ENV || 'development' },
                batching: true,
                interval: 5, // seconds
              },
              level: 'info',
            },
          ],
        }
      : undefined, // Production: stdout only → Promtail reads it
    autoLogging: {
      ignore: (req: any) => {
        const path = req.url;
        return path === '/health' || path === '/ready' || path === '/metrics';
      },
    },
  },
};
```

```
LOG SHIPPING OPTIONS:

DEVELOPMENT (Docker Compose):
├─ pino-loki transport: app pushes directly to Loki
├─ Pros: zero config, works out of the box
├─ Cons: slightly slower (HTTP push per batch)
└─ Good enough for local dev

STAGING / PRODUCTION:
├─ OPTION A: Promtail sidecar (RECOMMENDED)
│  ├─ App writes to stdout (standard 12-factor)
│  ├─ Container runtime captures stdout → log file
│  ├─ Promtail reads log file → pushes to Loki
│  ├─ Pros: decoupled (app doesn't need Loki dependency)
│  ├─ Pros: handles backpressure, retries, buffering
│  └─ Standard in Kubernetes (DaemonSet) and Docker (sidecar)
│
├─ OPTION B: Fluent Bit sidecar
│  ├─ Lightweight alternative to Promtail
│  ├─ Used when Loki isn't the only destination
│  └─ Can split logs to Loki + S3 + CloudWatch simultaneously
│
└─ OPTION C: Docker log driver
   ├─ docker-compose.yml: logging.driver = loki
   ├─ Simplest for Docker deployments
   └─ Limited label support

RETENTION:
├─ Development: 3 days (minimal storage)
├─ Staging: 7 days
├─ Production: 30 days in Loki, 90 days in S3 (cold storage)
└─ Configurable via Loki retention policies
```

---

## 13. Pillar 3: Tracing — OpenTelemetry + Tempo

```
WHY OPENTELEMETRY:

OPENTELEMETRY IS THE INDUSTRY STANDARD:
├─ Vendor-neutral: works with Tempo, Jaeger, Zipkin, Datadog, New Relic
├─ Auto-instrumentation: HTTP, database, Redis, BullMQ traced automatically
├─ W3C Trace Context: standard propagation headers
├─ CNCF project: backed by Google, Microsoft, AWS, Splunk
├─ One SDK, any backend: switch from Tempo to Jaeger = change one config
└─ No vendor lock-in (unlike Datadog APM or New Relic agents)

WHAT A TRACE LOOKS LIKE:

Request: POST /api/v1/tools/execute
├─ Trace ID: 4bf92f3577b34da6a3ce929d0e0e4736
│
├─ Span: HTTP POST /api/v1/tools/execute (250ms total)
│  ├─ Span: AuthGuard.canActivate (5ms)
│  │  └─ Span: JWT verify (2ms)
│  ├─ Span: TenantContextMiddleware (1ms)
│  │  └─ Span: Redis GET org:context (0.5ms)
│  ├─ Span: ToolExecutionService.execute (200ms)
│  │  ├─ Span: Prisma findUnique tools (3ms)
│  │  ├─ Span: External API call to tool endpoint (180ms) ← THE BOTTLENECK
│  │  ├─ Span: Prisma create tool_audit_events (5ms)
│  │  └─ Span: Redis INCR usage counter (0.5ms)
│  ├─ Span: WebhookDispatchService.dispatch (10ms)
│  │  ├─ Span: Prisma findMany webhook_endpoints (3ms)
│  │  └─ Span: BullMQ add jobs (7ms)
│  └─ Span: AuditLogService.write (5ms)
│     └─ Span: Prisma create audit_logs (4ms)
│
└── Total: 250ms — external API call is 72% of latency

WITHOUT TRACING: "the request took 250ms but I don't know why"
WITH TRACING: "180ms was the external tool API — everything else is fast"
```

---

## 14. OpenTelemetry SDK Bootstrap

```typescript
// src/observability/tracing/tracing.bootstrap.ts
// MUST be imported BEFORE NestFactory.create() in main.ts

import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { Resource } from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from '@opentelemetry/semantic-conventions';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';

const sdk = new NodeSDK({
  resource: new Resource({
    [ATTR_SERVICE_NAME]: 'mcp-server',
    [ATTR_SERVICE_VERSION]: process.env.APP_VERSION || '1.0.0',
    [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: process.env.NODE_ENV || 'development',
  }),
  spanProcessors: [
    new BatchSpanProcessor(
      new OTLPTraceExporter({
        url: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces',
      }),
    ),
  ],
  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (req) => {
          const url = req.url || '';
          return url === '/health' || url === '/ready' || url === '/metrics';
        },
      },
      '@opentelemetry/instrumentation-fs': { enabled: false },
      '@opentelemetry/instrumentation-dns': { enabled: false },
    }),
    new PinoInstrumentation(),
  ],
});

sdk.start();

process.on('SIGTERM', () => {
  sdk.shutdown().then(() => process.exit(0));
});

export { sdk };
```

```
BOOTSTRAP ORDER IN main.ts:

// 1. FIRST: import tracing (before any NestJS imports)
import './observability/tracing/tracing.bootstrap';

// 2. Then NestJS
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  // ... rest of bootstrap
}

WHY FIRST:
├─ OpenTelemetry monkey-patches Node.js modules (http, pg, ioredis)
├─ Patches must be applied BEFORE the modules are first imported
├─ If NestJS imports `pg` before OTel patches it → no database tracing
├─ This is a universal OTel requirement, not NestJS-specific
└─ The import at the top of main.ts ensures correct order
```

---

## 15. Auto-Instrumentation — What Gets Traced Automatically

```
AUTO-INSTRUMENTED (zero code changes):

@opentelemetry/instrumentation-http:
├─ All inbound HTTP requests → one span per request
├─ All outbound HTTP requests (Axios) → one span per call
├─ Captures: method, URL, status code, duration
├─ Labels: http.method, http.target, http.status_code
└─ Excludes: /health, /ready, /metrics (configured above)

@opentelemetry/instrumentation-pg (via Prisma):
├─ All PostgreSQL queries → one span per query
├─ Captures: query text (parameterized), duration
├─ Labels: db.system=postgresql, db.statement
└─ Shows: "this Prisma findMany took 45ms"

@opentelemetry/instrumentation-ioredis:
├─ All Redis commands → one span per command
├─ Captures: command name (GET, SET, INCR, etc.), key, duration
├─ Labels: db.system=redis, db.statement
└─ Shows: "this Redis GET took 0.3ms"

@opentelemetry/instrumentation-bullmq:
├─ BullMQ job enqueue → one span
├─ BullMQ job processing → one span (linked to enqueue span)
├─ Captures: queue name, job name, duration
└─ Shows: "webhook delivery job took 2.3s (including HTTP POST)"

@opentelemetry/instrumentation-pino (PinoInstrumentation):
├─ Injects traceId + spanId into every Pino log line
├─ Zero code changes: just add PinoInstrumentation to the SDK
└─ Enables: click log line in Grafana → jump to trace

NOT AUTO-INSTRUMENTED (need manual spans):
├─ Business logic within a function (e.g., HMAC signing, payload building)
├─ Internal service-to-service calls within the same process
├─ Feature flag lookups (in-memory, no external call)
└─ Event emission (EventEmitter2 is in-process, not an I/O call)
```

---

## 16. Custom Spans — Manual Instrumentation for Business Logic

```typescript
// src/observability/tracing/tracing.util.ts

import { trace, SpanStatusCode, Span } from '@opentelemetry/api';

const tracer = trace.getTracer('mcp-server');

export function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attributes?: Record<string, string | number | boolean>,
): Promise<T> {
  return tracer.startActiveSpan(name, async (span) => {
    try {
      if (attributes) {
        span.setAttributes(attributes);
      }
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error: any) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
      span.recordException(error);
      throw error;
    } finally {
      span.end();
    }
  });
}

// ─── Usage example in a service ───
// 
// import { withSpan } from '../observability/tracing/tracing.util';
//
// async executeToolCall(toolId: string, params: any) {
//   return withSpan('tool.execute', async (span) => {
//     span.setAttribute('tool.id', toolId);
//
//     const tool = await this.prisma.db.tool.findUnique({ where: { id: toolId } });
//     span.setAttribute('tool.name', tool.name);
//
//     const result = await withSpan('tool.external_call', async () => {
//       return this.httpService.post(tool.endpoint, params).toPromise();
//     }, { 'tool.endpoint': tool.endpoint });
//
//     return result;
//   }, { 'tool.id': toolId });
// }
```

```
WHERE TO ADD CUSTOM SPANS:

HIGH-VALUE (add these):
├─ Tool execution (external API call — the core value path)
├─ Webhook delivery (HTTP POST to customer endpoint)
├─ Stripe API calls (checkout, subscription create)
├─ Auth flows (login, token refresh, MFA verification)
├─ Tenant context resolution (the hot path)
└─ Audit log writes (sync vs. async path)

LOW-VALUE (skip these):
├─ In-memory calculations (hashing, JSON parsing)
├─ Feature flag lookups (sub-millisecond)
├─ Event emission (EventEmitter2, in-process)
└─ DTO validation (class-validator)

RULE: Add a custom span when the operation has VARIABLE latency
and you need to know HOW LONG it took for debugging.
Don't add spans for sub-millisecond deterministic operations.
```

---

## 17. Trace-Log Correlation — Linking Traces to Logs

```
HOW CORRELATION WORKS IN GRAFANA:

1. LOG → TRACE:
   In Grafana Loki, a log line contains traceId field.
   Grafana auto-detects it and shows a "View Trace" button.
   Click → jumps to the full trace in Tempo.

2. TRACE → LOGS:
   In Grafana Tempo, a trace span shows its traceId.
   Click "Logs for this span" → queries Loki for {traceId="..."}
   Shows all log lines emitted during that span.

3. METRIC → TRACES:
   In a Grafana dashboard, click a spike in http_request_duration_seconds.
   "Exemplars" link → shows example trace IDs from that time window.
   Click → jumps to the trace that caused the spike.

4. METRIC → LOGS:
   Click a spike in error_count → link to Loki query for errors in that window.
   See the actual error messages and stack traces.

CONFIGURATION FOR CORRELATION:

Grafana Data Sources:
├─ Prometheus: URL=http://prometheus:9090
│  └─ Exemplars: link to Tempo by traceId
├─ Loki: URL=http://loki:3100
│  └─ Derived fields: traceId → link to Tempo
├─ Tempo: URL=http://tempo:3200
│  └─ Trace to logs: Loki query by traceId
│  └─ Trace to metrics: Prometheus query by span attributes
└─ All three connected: any pillar can jump to any other
```

---

## 18. Error Tracking — Sentry Integration

```typescript
// src/observability/sentry/sentry.bootstrap.ts

import * as Sentry from '@sentry/nestjs';
import { nodeProfilingIntegration } from '@sentry/profiling-node';

export function bootstrapSentry() {
  if (!process.env.SENTRY_DSN) return;

  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    release: process.env.APP_VERSION || '1.0.0',

    // Performance Monitoring
    tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,

    // Profiling (optional)
    profilesSampleRate: process.env.NODE_ENV === 'production' ? 0.01 : 0,

    integrations: [
      nodeProfilingIntegration(),
    ],

    // Don't send PII
    sendDefaultPii: false,

    // Filter out health check transactions
    tracesSampler: (samplingContext) => {
      const name = samplingContext.name;
      if (name?.includes('/health') || name?.includes('/ready') || name?.includes('/metrics')) {
        return 0;
      }
      return process.env.NODE_ENV === 'production' ? 0.1 : 1.0;
    },

    // Scrub sensitive data
    beforeSend(event) {
      if (event.request?.headers) {
        delete event.request.headers['authorization'];
        delete event.request.headers['cookie'];
        delete event.request.headers['x-api-key'];
      }
      return event;
    },
  });
}
```

```typescript
// Integration with NestJS GlobalExceptionFilter (extend existing)
// src/common/filters/global-exception.filter.ts — ADDITION

import * as Sentry from '@sentry/nestjs';

// Inside the catch() method, add:
if (status >= 500) {
  Sentry.captureException(exception, {
    extra: {
      requestId,
      path: request.url,
      method: request.method,
      orgId: request['organizationId'],
      userId: request['userId'],
    },
  });
}
```

```
SENTRY PROVIDES (what Grafana alerts don't):

ERROR GROUPING:
├─ Same stack trace from different requests = ONE issue
├─ "NullPointerException in ToolService.execute line 42" = 1 issue
├─ Even if it happens 1000 times → 1 issue with count=1000
└─ Grafana: each occurrence is a separate log line (no grouping)

CONTEXT & BREADCRUMBS:
├─ What happened before the error (HTTP requests, DB queries, logs)
├─ Request payload, headers (scrubbed), user ID
├─ Environment: Node version, OS, memory
└─ Grafana: you see the error log but not what led to it

RELEASE TRACKING:
├─ "This error was introduced in release v1.2.3"
├─ "This error was fixed in release v1.2.4"
├─ Regression detection: "this was fixed but came back"
└─ Grafana: no concept of releases

ISSUE MANAGEMENT:
├─ Assign to team member, set priority
├─ Link to Jira/Linear/GitHub issue
├─ Resolve/ignore/snooze
└─ Grafana: alerts fire, no issue lifecycle

ALERTING:
├─ "New error in production" → Slack notification
├─ "Error count spike (10x normal)" → Slack notification
├─ Per-issue alerts (not per-error-type)
└─ Complements (not replaces) Grafana alerting
```

---

## 19. Alerting — Grafana Alerting Rules

```
ALERT CATALOG (consolidated from all plans):

═══════════════════════════════════════════════════════════════════
 SEVERITY │ ALERT NAME                  │ CONDITION            │ SOURCE
═══════════════════════════════════════════════════════════════════

CRITICAL (PAGE — immediate human response):
├─ AppDown           │ up == 0 for 1m                    │ Process
├─ DatabaseDown      │ /ready returns unhealthy for 30s  │ Health check
├─ RedisDown         │ Redis health check fails for 30s  │ Health check
├─ ErrorRateSpike    │ 5xx rate > 10% for 5m             │ API Gateway
├─ LatencyP99High    │ p99 > 5s for 5m                   │ API Gateway
├─ DiskFull          │ disk usage > 90%                  │ Infrastructure
├─ OOMKill           │ process killed (container restart) │ Process
└─ DataBreachSuspect │ >100 auth failures/min from 1 IP  │ IP Security

HIGH (ALERT — respond within 1 hour):
├─ ErrorRateElevated │ 5xx rate > 2% for 15m             │ API Gateway
├─ LatencyP99Warn    │ p99 > 2s for 15m                  │ API Gateway
├─ QueueBacklog      │ BullMQ queue > 5000 for 10m       │ Webhooks
├─ WebhookFailRate   │ delivery fail > 100/hr            │ Webhooks
├─ StripeAPIErrors   │ Stripe 5xx > 10/hr                │ Billing
├─ AuditWriteErrors  │ audit write errors > 100/min      │ Audit Log
├─ TokenTheftSpike   │ refresh reuse > 5/min             │ Session
├─ GeoIPDBStale      │ GeoIP DB age > 14 days            │ IP Security
├─ MemoryHigh        │ RSS > 80% of limit for 10m        │ Process
└─ EventLoopLag      │ event loop lag p99 > 500ms        │ Process

MEDIUM (NOTIFY — review within 4 hours):
├─ QuotaWarning80    │ any tenant at 80% quota           │ Quotas
├─ EndpointDisabled  │ auto-disable > 5/hr               │ Webhooks
├─ HighRateLimit     │ rate-limited requests > 1000/hr   │ API Gateway
├─ CertExpiringSoon  │ TLS cert expires in <14 days      │ Infrastructure
├─ LoginAnomalies    │ impossible travel > 5/hr          │ IP Security
├─ SlowQueries       │ Prisma query p99 > 1s             │ Database
├─ PendingDeletions  │ org deletions > 5/day             │ Settings
└─ SubscriptionChurn │ cancel rate > 10%/week            │ Billing

LOW (LOG — review in daily standup):
├─ NewErrorInSentry  │ new Sentry issue created          │ Sentry
├─ HighCacheEviction │ Redis eviction > 100/hr           │ Redis
├─ TrialExpiring     │ trials expiring this week         │ Billing
└─ BackgroundJobSlow │ BullMQ job p99 > 30s              │ Jobs
```

---

## 20. Alert Routing — Slack, PagerDuty, Email

```
NOTIFICATION CHANNELS:

CRITICAL → PagerDuty (pages on-call engineer)
├─ Channel: pagerduty-mcp-oncall
├─ Escalation: 5 min → page primary, 15 min → page secondary
├─ Auto-resolve: when alert condition clears
└─ Examples: AppDown, DatabaseDown, ErrorRateSpike

HIGH → Slack #mcp-alerts + PagerDuty (low urgency)
├─ Slack channel: #mcp-alerts
├─ PagerDuty: low urgency (no phone call, just notification)
├─ Auto-resolve: when alert condition clears
└─ Examples: ErrorRateElevated, QueueBacklog, MemoryHigh

MEDIUM → Slack #mcp-alerts
├─ Slack channel: #mcp-alerts
├─ No PagerDuty (not urgent enough to page)
├─ Auto-resolve: when condition clears
└─ Examples: QuotaWarning80, SlowQueries

LOW → Slack #mcp-engineering (daily digest)
├─ Slack channel: #mcp-engineering
├─ Batched: sent as daily digest, not per-alert
├─ No auto-resolve needed
└─ Examples: NewErrorInSentry, TrialExpiring

GRAFANA ALERTING CONFIGURATION:
├─ Contact points: PagerDuty, Slack (two channels), Email
├─ Notification policies: route by severity label
├─ Silence/mute: during maintenance windows
├─ Repeat interval: CRITICAL 5m, HIGH 30m, MEDIUM 4h, LOW 24h
└─ Grouping: by alertname (don't spam 100 alerts for same issue)
```

```yaml
# grafana/provisioning/alerting/notification-policies.yaml

apiVersion: 1
policies:
  - orgId: 1
    receiver: slack-mcp-alerts
    group_by: ['alertname']
    group_wait: 30s
    group_interval: 5m
    repeat_interval: 4h
    routes:
      - receiver: pagerduty-critical
        matchers:
          - severity = critical
        repeat_interval: 5m
        continue: true
      - receiver: slack-mcp-alerts
        matchers:
          - severity =~ "critical|high|medium"
      - receiver: slack-mcp-engineering
        matchers:
          - severity = low
        group_interval: 24h
```

---

## 21. SLO Tracking — Defining & Monitoring Service Level Objectives

```
SERVICE LEVEL OBJECTIVES:

SLO 1: AVAILABILITY
├─ Target: 99.9% uptime (monthly)
├─ Measurement: (1 - (5xx_count / total_count)) * 100
├─ Error budget: 43.2 minutes of downtime per month
├─ Prometheus query:
│  1 - (
│    sum(rate(http_requests_total{status=~"5.."}[30d]))
│    /
│    sum(rate(http_requests_total[30d]))
│  )
├─ Alert: when error budget < 25% remaining → HIGH
├─ Alert: when error budget < 10% remaining → CRITICAL
└─ Dashboard: burn rate chart (how fast are we consuming error budget?)

SLO 2: LATENCY
├─ Target: 99% of requests complete in < 500ms
├─ Measurement: http_request_duration_seconds p99
├─ Prometheus query:
│  histogram_quantile(0.99,
│    sum(rate(http_request_duration_seconds_bucket[5m])) by (le)
│  ) < 0.5
├─ Exclude: /health, /ready, /metrics
├─ Alert: when p99 > 500ms for 15m → HIGH
└─ Dashboard: latency percentile chart (p50, p90, p95, p99)

SLO 3: WEBHOOK DELIVERY SUCCESS RATE
├─ Target: 99% of webhook deliveries succeed (first attempt)
├─ Measurement: delivered_total / (delivered_total + failed_total)
├─ Prometheus query:
│  sum(rate(webhook_deliveries_total{status="delivered"}[1h]))
│  /
│  sum(rate(webhook_deliveries_total[1h]))
├─ Alert: when < 99% for 1h → MEDIUM
└─ Dashboard: delivery success rate over time

SLO 4: STRIPE API RELIABILITY
├─ Target: 99.5% Stripe API calls succeed
├─ Measurement: Stripe 2xx / total Stripe calls
├─ Alert: when < 99.5% for 30m → HIGH
└─ Dashboard: Stripe API success rate + latency

ERROR BUDGET TRACKING:
├─ Monthly error budget = (1 - SLO_target) × total_requests
├─ Dashboard shows: budget remaining (%), budget burn rate
├─ If burning too fast: freeze deployments, investigate
├─ Reset monthly (aligned with billing cycle)
└─ This is how Google SRE tracks reliability
```

---

## 22. Grafana Dashboards — What We Build

```
DASHBOARD INVENTORY:

1. API OVERVIEW (The Golden Signals)
   ├─ Request rate (QPS)
   ├─ Error rate (4xx, 5xx)
   ├─ Latency (p50, p90, p95, p99)
   ├─ Saturation (CPU, memory, event loop lag)
   └─ The ONE dashboard every engineer checks first

2. BUSINESS METRICS
   ├─ Active subscriptions by plan
   ├─ Checkout funnel (created → completed → abandoned)
   ├─ Tool executions per hour
   ├─ Webhook delivery success rate
   ├─ Tenant activity (active orgs, new signups)
   └─ The dashboard the PM/CEO checks

3. INFRASTRUCTURE & DEPENDENCIES
   ├─ PostgreSQL: connection pool, query duration, errors
   ├─ Redis: memory, connections, hit rate, evictions
   ├─ BullMQ: queue depth, processing rate, failed jobs
   ├─ Node.js: heap, GC, event loop lag, active handles
   └─ The dashboard the on-call engineer checks at 3 AM

4. SECURITY
   ├─ Auth failures by IP/country
   ├─ Suspicious login detections
   ├─ IP auto-blocks
   ├─ API key usage
   ├─ Rate limit triggers
   └─ The dashboard security team reviews weekly

5. SLO STATUS
   ├─ All 4 SLOs with current status (meeting/at risk/breached)
   ├─ Error budget remaining (% and minutes)
   ├─ Burn rate over time
   └─ The dashboard shown in weekly engineering review
```

---

## 23. Dashboard: API Overview (The Golden Signals)

```
GOOGLE SRE'S FOUR GOLDEN SIGNALS:

ROW 1: REQUEST RATE
├─ Panel: Time series "Requests per Second"
│  Query: sum(rate(http_requests_total[5m]))
│  Breakdown: by method (GET, POST, PATCH, DELETE)
│
├─ Panel: Stat "Total Requests (24h)"
│  Query: sum(increase(http_requests_total[24h]))
│
└─ Panel: Stat "Current QPS"
   Query: sum(rate(http_requests_total[1m]))

ROW 2: ERROR RATE
├─ Panel: Time series "Error Rate %"
│  Query: sum(rate(http_requests_total{status=~"5.."}[5m]))
│          / sum(rate(http_requests_total[5m])) * 100
│  Threshold: green <1%, yellow 1-5%, red >5%
│
├─ Panel: Stat "5xx Errors (24h)"
│  Query: sum(increase(http_requests_total{status=~"5.."}[24h]))
│
└─ Panel: Table "Top 5 Error Endpoints"
   Query: topk(5, sum by (path, status)
          (increase(http_requests_total{status=~"[45].."}[1h])))

ROW 3: LATENCY
├─ Panel: Time series "Request Latency Percentiles"
│  Queries:
│  ├─ p50: histogram_quantile(0.5, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))
│  ├─ p90: histogram_quantile(0.9, ...)
│  ├─ p95: histogram_quantile(0.95, ...)
│  └─ p99: histogram_quantile(0.99, ...)
│  Thresholds: p99 green <200ms, yellow <500ms, red >500ms
│
└─ Panel: Heatmap "Request Duration Distribution"
   Query: sum(rate(http_request_duration_seconds_bucket[5m])) by (le)

ROW 4: SATURATION
├─ Panel: Gauge "CPU Usage"
│  Query: rate(mcp_process_cpu_user_seconds_total[5m]) * 100
│  Thresholds: green <60%, yellow <80%, red >80%
│
├─ Panel: Gauge "Memory (RSS)"
│  Query: mcp_process_resident_memory_bytes / 1024 / 1024
│
├─ Panel: Time series "Event Loop Lag"
│  Query: mcp_nodejs_eventloop_lag_p99_seconds
│  Threshold: green <50ms, yellow <200ms, red >200ms
│
└─ Panel: Gauge "Open File Descriptors"
   Query: mcp_process_open_fds / mcp_process_max_fds * 100
```

---

## 24. Dashboard: Business Metrics

```
ROW 1: SUBSCRIPTIONS
├─ Panel: Stat tiles (4x)
│  ├─ Active Subscriptions: active_subscriptions_total
│  ├─ Trialing: trialing_subscriptions_total
│  ├─ Past Due: past_due_subscriptions_total
│  └─ MRR Proxy: active_subscriptions_total broken down by plan weight
│
├─ Panel: Time series "Subscription Events"
│  Queries: rate of subscription_created, upgraded, downgraded, canceled
└─ Panel: Pie "Subscriptions by Plan"
   Query: active_subscriptions_total by plan label

ROW 2: CHECKOUT & PAYMENTS
├─ Panel: Funnel "Checkout Flow"
│  ├─ Created: checkout_session_created_total
│  ├─ Completed: checkout_session_completed_total
│  ├─ Abandoned: checkout_session_abandoned_total
│  └─ Expired: checkout_session_expired_total
│
└─ Panel: Time series "Payment Success vs. Failure"
   Queries: payment_succeeded_total, payment_failed_total

ROW 3: TOOL EXECUTION
├─ Panel: Time series "Tool Executions per Hour"
│  Query: sum(rate(tool_executions_total[1h])) * 3600
│
├─ Panel: Stat "Avg Execution Time"
│  Query: histogram_quantile(0.5, rate(tool_execution_duration_seconds_bucket[5m]))
│
└─ Panel: Table "Top 10 Tools by Execution Count"

ROW 4: TENANTS & ACTIVITY
├─ Panel: Stat tiles
│  ├─ Active Orgs: orgs_active_total
│  ├─ New Orgs (24h): increase(org_created_total[24h])
│  └─ Pending Invitations: invitations_pending_total
│
└─ Panel: Time series "Member Join/Leave Rate"
   Queries: member_joined_total, member_removed_total
```

---

## 25. Dashboard: Infrastructure & Dependencies

```
ROW 1: POSTGRESQL
├─ Panel: Gauge "Connection Pool Usage"
│  Query: pg_pool_active / pg_pool_max * 100
├─ Panel: Histogram "Query Duration (p95)"
│  Query: histogram_quantile(0.95, rate(prisma_query_duration_seconds_bucket[5m]))
├─ Panel: Counter "Query Errors"
│  Query: rate(prisma_query_errors_total[5m])
└─ Panel: Stat "DB Size"

ROW 2: REDIS
├─ Panel: Gauge "Memory Usage"
│  Query: redis_memory_used_bytes / redis_memory_max_bytes * 100
├─ Panel: Stat "Connected Clients"
├─ Panel: Time series "Cache Hit Rate"
│  Query: rate(redis_keyspace_hits_total[5m]) /
│         (rate(redis_keyspace_hits_total[5m]) + rate(redis_keyspace_misses_total[5m]))
└─ Panel: Counter "Evictions"
   Query: rate(redis_evicted_keys_total[5m])

ROW 3: BULLMQ QUEUES
├─ Panel: Table "Queue Status" (one row per queue)
│  Columns: queue, waiting, active, delayed, failed, completed
│  Queues: webhook-delivery, audit-log-batch, email, cleanup
├─ Panel: Time series "Job Processing Rate"
│  Query: rate(bullmq_jobs_completed_total[5m]) by queue
└─ Panel: Time series "Job Failure Rate"
   Query: rate(bullmq_jobs_failed_total[5m]) by queue

ROW 4: NODE.JS RUNTIME
├─ Panel: Time series "Heap Usage"
│  Queries: heap_used, heap_total, external
├─ Panel: Time series "GC Pauses"
│  Query: rate(mcp_nodejs_gc_duration_seconds_sum[5m]) by type
├─ Panel: Gauge "Active Handles"
│  Query: mcp_nodejs_active_handles_total
└─ Panel: Time series "Event Loop Lag (all percentiles)"
```

---

## 26. Local Development Stack — Docker Compose

```yaml
# docker-compose.observability.yml
# Run: docker compose -f docker-compose.observability.yml up

services:
  prometheus:
    image: prom/prometheus:v2.53.0
    volumes:
      - ./infra/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml
      - prometheus_data:/prometheus
    ports:
      - '9090:9090'
    command:
      - '--config.file=/etc/prometheus/prometheus.yml'
      - '--storage.tsdb.retention.time=15d'
      - '--web.enable-lifecycle'

  loki:
    image: grafana/loki:3.1.0
    volumes:
      - ./infra/loki/loki-config.yml:/etc/loki/config.yml
      - loki_data:/loki
    ports:
      - '3100:3100'
    command: -config.file=/etc/loki/config.yml

  tempo:
    image: grafana/tempo:2.5.0
    volumes:
      - ./infra/tempo/tempo-config.yml:/etc/tempo/config.yml
      - tempo_data:/var/tempo
    ports:
      - '3200:3200'   # Tempo HTTP
      - '4318:4318'   # OTLP HTTP receiver
    command: -config.file=/etc/tempo/config.yml

  grafana:
    image: grafana/grafana:11.1.0
    volumes:
      - ./infra/grafana/provisioning:/etc/grafana/provisioning
      - ./infra/grafana/dashboards:/var/lib/grafana/dashboards
      - grafana_data:/var/lib/grafana
    ports:
      - '3001:3000'  # Grafana on 3001 (3000 is NestJS)
    environment:
      GF_SECURITY_ADMIN_USER: admin
      GF_SECURITY_ADMIN_PASSWORD: admin
      GF_AUTH_ANONYMOUS_ENABLED: 'true'
      GF_AUTH_ANONYMOUS_ORG_ROLE: Admin
    depends_on:
      - prometheus
      - loki
      - tempo

volumes:
  prometheus_data:
  loki_data:
  tempo_data:
  grafana_data:
```

```yaml
# infra/prometheus/prometheus.yml

global:
  scrape_interval: 15s
  evaluation_interval: 15s

scrape_configs:
  - job_name: 'mcp-server'
    static_configs:
      - targets: ['host.docker.internal:3000']
    metrics_path: '/metrics'
    scrape_interval: 15s
```

```yaml
# infra/loki/loki-config.yml

auth_enabled: false
server:
  http_listen_port: 3100

common:
  ring:
    kvstore:
      store: inmemory
  replication_factor: 1
  path_prefix: /loki

schema_config:
  configs:
    - from: 2024-01-01
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h

storage_config:
  filesystem:
    directory: /loki/chunks

limits_config:
  retention_period: 72h
```

```yaml
# infra/tempo/tempo-config.yml

server:
  http_listen_port: 3200

distributor:
  receivers:
    otlp:
      protocols:
        http:
          endpoint: 0.0.0.0:4318

storage:
  trace:
    backend: local
    local:
      path: /var/tempo/traces

metrics_generator:
  storage:
    path: /var/tempo/generator/wal
  traces_storage:
    path: /var/tempo/generator/traces
```

```yaml
# infra/grafana/provisioning/datasources/datasources.yml

apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
    jsonData:
      exemplarTraceIdDestinations:
        - name: traceId
          datasourceUid: tempo

  - name: Loki
    type: loki
    access: proxy
    url: http://loki:3100
    jsonData:
      derivedFields:
        - datasourceUid: tempo
          matcherRegex: '"traceId":"(\w+)"'
          name: TraceID
          url: '$${__value.raw}'

  - name: Tempo
    type: tempo
    access: proxy
    url: http://tempo:3200
    uid: tempo
    jsonData:
      tracesToLogs:
        datasourceUid: loki
        filterByTraceID: true
      tracesToMetrics:
        datasourceUid: prometheus
```

```
LOCAL DEV EXPERIENCE:

$ docker compose -f docker-compose.observability.yml up -d
$ npm run start:dev

Open:
├─ http://localhost:3000    → MCP Server (NestJS)
├─ http://localhost:3001    → Grafana (dashboards, alerts, explore)
├─ http://localhost:9090    → Prometheus (raw metrics, PromQL)
├─ http://localhost:3100    → Loki API (raw log queries)
└─ http://localhost:3200    → Tempo API (raw trace queries)

WORKFLOW:
1. Make a request to the MCP server
2. See the request in Grafana → Explore → Loki (by requestId)
3. Click "View Trace" → jump to Tempo → see spans
4. See metrics update in Grafana dashboards
5. Trigger an error → see it in Sentry (if configured)

TOTAL RESOURCES:
├─ Prometheus: ~100MB RAM
├─ Loki: ~100MB RAM
├─ Tempo: ~100MB RAM
├─ Grafana: ~100MB RAM
└─ Total: ~400MB RAM (much less than ELK's ~3GB)
```

---

## 27. NestJS Module Architecture

```
src/observability/
├── observability.module.ts
├── observability.bootstrap.ts           # collectDefaultMetrics (called in main.ts)
├── controllers/
│   └── metrics.controller.ts            # GET /metrics endpoint
├── services/
│   └── metrics.service.ts               # Centralized metric registry + factories
├── tracing/
│   ├── tracing.bootstrap.ts             # OpenTelemetry SDK init (imported first in main.ts)
│   └── tracing.util.ts                  # withSpan() helper for custom spans
├── sentry/
│   └── sentry.bootstrap.ts             # Sentry.init() (called in main.ts)
└── logging/
    └── pino-loki.transport.ts           # Pino transport config for Loki

infra/
├── prometheus/
│   └── prometheus.yml                   # Scrape config
├── loki/
│   └── loki-config.yml                  # Loki storage + retention
├── tempo/
│   └── tempo-config.yml                 # Tempo OTLP receiver + storage
└── grafana/
    ├── provisioning/
    │   ├── datasources/
    │   │   └── datasources.yml          # Prometheus + Loki + Tempo connections
    │   └── alerting/
    │       └── notification-policies.yml # Alert routing rules
    └── dashboards/
        ├── api-overview.json            # Golden signals dashboard
        ├── business-metrics.json        # Subscription, checkout, tools
        ├── infrastructure.json          # PostgreSQL, Redis, BullMQ, Node.js
        ├── security.json                # Auth, IP, rate limits
        └── slo-status.json              # SLO tracking + error budgets
```

```typescript
// src/observability/observability.module.ts

import { Global, Module } from '@nestjs/common';
import { MetricsService } from './services/metrics.service';
import { MetricsController } from './controllers/metrics.controller';

@Global() // MetricsService available everywhere without importing
@Module({
  controllers: [MetricsController],
  providers: [MetricsService],
  exports: [MetricsService],
})
export class ObservabilityModule {}
```

```typescript
// main.ts — Updated bootstrap order

// 1. Tracing FIRST (before any other imports)
import './observability/tracing/tracing.bootstrap';

// 2. Sentry
import { bootstrapSentry } from './observability/sentry/sentry.bootstrap';
bootstrapSentry();

// 3. NestJS
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Logger } from 'nestjs-pino';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  
  // ... existing bootstrap code (from API Gateway plan)
  
  await app.listen(3000);
}

bootstrap();
```

---

## 28. Testing Strategy

```
UNIT TESTS (~20 tests):

MetricsService:
├─ createCounter: returns new Counter
├─ createCounter: same name twice → returns same instance (no crash)
├─ createHistogram: returns Histogram with custom buckets
├─ createGauge: returns Gauge
├─ registry: contains default process metrics after onModuleInit

MetricsController:
├─ GET /metrics: returns Prometheus text format
├─ GET /metrics: Content-Type is text/plain with correct version
├─ GET /metrics: includes registered custom metrics
├─ GET /metrics: includes default process metrics

WebhookSigningService (tracing.util.ts):
├─ withSpan: wraps function, sets OK status on success
├─ withSpan: sets ERROR status and records exception on failure
├─ withSpan: passes attributes to span
├─ withSpan: ends span even on error

Sentry integration:
├─ bootstrapSentry: no-op when SENTRY_DSN not set
├─ beforeSend: strips authorization header
├─ beforeSend: strips cookie header
├─ beforeSend: strips x-api-key header
├─ tracesSampler: returns 0 for health check paths

Log correlation:
├─ Pino log includes requestId from middleware
├─ Pino log includes traceId when OTel is active
├─ Pino log includes orgId from tenant context
├─ Pino log includes userId from auth context

INTEGRATION TESTS (~8 tests):
├─ /metrics endpoint returns valid Prometheus format
├─ /metrics is excluded from request logging
├─ /metrics is excluded from rate limiting
├─ OTel SDK starts without error
├─ OTel creates spans for HTTP requests
├─ Pino-Loki transport sends logs (mock Loki endpoint)
├─ Sentry captures 500 errors (mock Sentry transport)
├─ MetricsService survives hot-reload (NestJS watch mode)

E2E TESTS (~3 tests):
├─ ObservabilityModule bootstraps in correct order
├─ Full request: HTTP → span created → log includes traceId → metric incremented
├─ Docker Compose stack starts (Prometheus scrapes /metrics successfully)
```

---

## 29. Execution Order

### Phase P1 — Metrics Infrastructure (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | MetricsService (registry, factory methods, dedup) | 2h | — |
| P1.2 | MetricsController (GET /metrics) | 0.5h | P1.1 |
| P1.3 | observability.bootstrap.ts (collectDefaultMetrics) | 0.5h | P1.1 |
| P1.4 | ObservabilityModule (@Global, exports MetricsService) | 0.5h | P1.1 |
| P1.5 | Prometheus config (prometheus.yml, scrape config) | 1h | — |
| P1.6 | Unit tests: MetricsService, MetricsController | 2h | P1.1-P1.4 |

### Phase P2 — Tracing Infrastructure (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | OpenTelemetry SDK bootstrap (tracing.bootstrap.ts) | 2h | — |
| P2.2 | Auto-instrumentation config (HTTP, PG, Redis, BullMQ) | 1h | P2.1 |
| P2.3 | PinoInstrumentation (inject traceId into logs) | 1h | P2.1 |
| P2.4 | withSpan() utility for custom spans | 1h | P2.1 |
| P2.5 | Tempo config (tempo-config.yml, OTLP receiver) | 1h | — |
| P2.6 | Update main.ts bootstrap order (tracing first) | 0.5h | P2.1 |
| P2.7 | Unit tests: withSpan, tracing bootstrap | 1.5h | P2.4 |

### Phase P3 — Logging Pipeline (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | pino-loki transport config (dev mode) | 1.5h | — |
| P3.2 | Log correlation fields (traceId, spanId injection) | 1h | P2.3 |
| P3.3 | Log sampling strategy (high-volume events) | 1h | — |
| P3.4 | Loki config (loki-config.yml, retention) | 1h | — |
| P3.5 | Unit tests: log format, correlation, sampling | 1.5h | P3.1-P3.3 |

### Phase P4 — Error Tracking (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | Sentry bootstrap (sentry.bootstrap.ts) | 1.5h | — |
| P4.2 | GlobalExceptionFilter extension (Sentry.captureException) | 1h | P4.1 |
| P4.3 | PII scrubbing (beforeSend hook) | 0.5h | P4.1 |
| P4.4 | Unit tests: Sentry integration | 1h | P4.1-P4.3 |

### Phase P5 — Grafana & Dashboards (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Grafana provisioning (datasources, correlations) | 2h | P1.5, P3.4, P2.5 |
| P5.2 | Dashboard: API Overview (Golden Signals) | 3h | P5.1 |
| P5.3 | Dashboard: Business Metrics | 2.5h | P5.1 |
| P5.4 | Dashboard: Infrastructure & Dependencies | 2.5h | P5.1 |
| P5.5 | Dashboard: Security | 1.5h | P5.1 |
| P5.6 | Dashboard: SLO Status | 2h | P5.1 |

### Phase P6 — Alerting (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | Grafana alert rules (all ~30 rules from catalog) | 3h | P5.1 |
| P6.2 | Notification policies (routing by severity) | 1h | P6.1 |
| P6.3 | Contact points (Slack, PagerDuty, email) | 1h | P6.2 |
| P6.4 | Alert documentation (runbooks for each critical alert) | 2h | P6.1 |

### Phase P7 — Docker Compose & Integration (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P7.1 | docker-compose.observability.yml (all 4 services) | 1.5h | All infra configs |
| P7.2 | Integration tests (metrics, tracing, logging, Sentry) | 3h | All |
| P7.3 | E2E test: full observability pipeline | 1.5h | All |
| P7.4 | README: local dev setup, dashboard access, runbooks | 1.5h | All |

### Total Estimated Effort: ~52 hours (~6.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `prom-client` | `^15.x` | Prometheus metrics (counters, histograms, gauges) | ✅ |
| `nestjs-pino` | `^4.x` | Structured JSON logging | ✅ (API Gateway) |
| `pino` | `^9.x` | Logger core | ✅ (API Gateway) |
| `pino-pretty` | `^11.x` | Dev log formatting | ✅ (API Gateway) |
| `pino-loki` | `^2.x` | Push logs to Grafana Loki | ❌ NEW |
| `@opentelemetry/sdk-node` | `^0.52.x` | OpenTelemetry Node SDK | ❌ NEW |
| `@opentelemetry/auto-instrumentations-node` | `^0.48.x` | Auto-instrument HTTP, PG, Redis, BullMQ | ❌ NEW |
| `@opentelemetry/exporter-trace-otlp-http` | `^0.52.x` | Export traces to Tempo via OTLP | ❌ NEW |
| `@opentelemetry/resources` | `^1.25.x` | Resource attributes (service name, version) | ❌ NEW |
| `@opentelemetry/semantic-conventions` | `^1.25.x` | Standard attribute names | ❌ NEW |
| `@opentelemetry/sdk-trace-base` | `^1.25.x` | Span processor (batch export) | ❌ NEW |
| `@opentelemetry/instrumentation-pino` | `^0.41.x` | Inject traceId into Pino logs | ❌ NEW |
| `@sentry/nestjs` | `^8.x` | Sentry NestJS SDK (error tracking) | ❌ NEW |
| `@sentry/profiling-node` | `^8.x` | Sentry CPU profiling (optional) | ❌ NEW |

New npm dependencies: **10** — 7 OpenTelemetry packages (they're modular), 1 log shipping (pino-loki), 2 Sentry packages.

New infrastructure: **4 Docker containers** — Prometheus, Loki, Tempo, Grafana (all via `docker-compose.observability.yml`, ~400MB total RAM).

New env vars: `OTEL_EXPORTER_OTLP_ENDPOINT`, `LOKI_URL`, `SENTRY_DSN`, `APP_VERSION`.

---

> **This module makes all 110+ metrics, all structured logs, and all request traces actually useful.** Without it, telemetry is emitted into the void. With it, every spike, every error, every slow request is visible, searchable, and alertable — from a single Grafana UI.

> **The three pillars are connected.** Click a metric spike → see the traces that caused it → see the logs within those traces → see the error in Sentry. This is the "correlation" that separates real observability from "we have some graphs."

> **Zero changes to existing modules.** Every module already emits metrics via prom-client and logs via nestjs-pino. This module provides the infrastructure to collect, store, query, visualize, and alert on all of it. The only application code changes are: import tracing bootstrap first in main.ts, add Sentry.captureException in the GlobalExceptionFilter, and optionally add custom spans with withSpan() in hot paths.
