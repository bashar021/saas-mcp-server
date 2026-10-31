# Redis Infrastructure Gap Resolution — From Zero to Operational

## Execution amendment — 2026-10-26

- **Plan ID / stage:** REDIS / D; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** GW. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own initial Redis connections, cache, namespace, shared limiter and queue connection factory.
- **Correction:** Depends on validated configuration, not complete auth/observability. Cache eviction and durable BullMQ queues must not share an evicting deployment.
- **Acceptance gate:** Redis outage has a tested per-consumer fail policy; queue keys are not evicted; cross-tenant keys cannot collide; readiness/reconnect are bounded.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress — partial implementation (2026-10-31). Validated Redis URL, authenticated ioredis connection factory, namespaced Redis service, readiness and command metrics exist. Production TLS endpoint and live connection/reconnect evidence remain open.
> **Last updated**: 2026-10-26
> **Scope**: The implementation bridge that takes the MCP SaaS codebase from "zero Redis" to "Redis fully operational." This plan covers: adding Redis 7.4 to Docker Compose, installing ioredis@^5.4.x + BullMQ@^5.x + @bull-board, creating `RedisModule` with three named connections (cache/queue/pubsub), implementing `RedisService` (low-level typed operations with key prefix enforcement), `CacheService` (cache-aside with stampede protection), `PubSubService` (cross-pod communication), BullMQ shared configuration + `QueueModule`, Lua scripts for atomic operations (sliding window rate limiter, distributed lock), failure mode policy (fail-open vs. fail-closed per module), key namespacing convention, memory budgeting, redis_exporter for Prometheus monitoring, graceful shutdown with connection draining, and integration with every existing module. This plan resolves the single largest infrastructure gap in the platform — 11+ plans hard-depend on Redis but nothing provides it.  
> **NOT to be confused with**: `redis-operations-plan.md` — that plan is the **reference architecture** defining Redis's role, HA strategy (Sentinel), persistence (RDB+AOF), and operational runbooks. THIS plan is the **implementation bridge** — the specific code, configuration, and migration steps to go from the current state (no Redis at all) to having Redis running and integrated into the NestJS application.  
> **Depends on**: GW; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: ALL modules — Auth/Session, RBAC, API Gateway/Rate Limiting, Background Jobs (21 queues), Email/Notification (pub/sub + SSE), Tenant Context/Config, Search/Filtering (query cache), Security Hardening (brute-force tracking), Compliance (DSAR job queue), Webhook Outbound (delivery queue), Webhook Inbound (deduplication), Settings (preference cache), Platform Admin (dashboard queue), Onboarding (setup wizard queue), Database Ops (maintenance jobs), File Storage (cleanup queue)  
> **Tech stack**: Redis 7.4 · ioredis@^5.4.x · BullMQ@^5.25.x · @bull-board/api@^6.4.x · @bull-board/nestjs@^6.4.x · @bull-board/express@^6.4.x · redis_exporter (oliver006/redis_exporter) · ioredis-mock@^8.9.x (testing)

---

## Table of Contents

1. [Why This Plan Exists](#1-why-this-plan-exists)
2. [Architecture Overview — From Zero to Redis](#2-architecture-overview--from-zero-to-redis)
3. [Design Decisions — Implementation Order](#3-design-decisions--implementation-order)
4. [compose.yaml — Adding Redis 7.4](#4-composeyaml--adding-redis-74)
5. [Package Installation](#5-package-installation)
6. [Environment Variables](#6-environment-variables)
7. [RedisModule — Connection Management](#7-redismodule--connection-management)
8. [RedisService — Low-Level Operations](#8-redisservice--low-level-operations)
9. [CacheService — High-Level Cache Abstraction](#9-cacheservice--high-level-cache-abstraction)
10. [Connection Health & Reconnection](#10-connection-health--reconnection)
11. [BullMQ Shared Configuration](#11-bullmq-shared-configuration)
12. [Bull Board Dashboard](#12-bull-board-dashboard)
13. [Redis Pub/Sub — Cross-Pod Communication](#13-redis-pubsub--cross-pod-communication)
14. [Key Namespacing Strategy](#14-key-namespacing-strategy)
15. [Failure Mode Policy](#15-failure-mode-policy)
16. [Memory Architecture](#16-memory-architecture)
17. [Lua Scripts — Atomic Operations](#17-lua-scripts--atomic-operations)
18. [Integration with Existing Modules](#18-integration-with-existing-modules)
19. [Docker Compose Full Update](#19-docker-compose-full-update)
20. [Monitoring Redis](#20-monitoring-redis)
21. [Redis Security](#21-redis-security)
22. [Graceful Shutdown](#22-graceful-shutdown)
23. [Testing Infrastructure](#23-testing-infrastructure)
24. [Migration Path — Existing Code Changes](#24-migration-path--existing-code-changes)
25. [Performance Benchmarks](#25-performance-benchmarks)
26. [How This Unblocks Other Plans](#26-how-this-unblocks-other-plans)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Plan Exists

### The Problem

```
CURRENT STATE — THE CODEBASE HAS ZERO REDIS:

compose.yaml services:
├─ mcp-postgres     ✅ running
├─ mcp-backend      ✅ running
├─ prometheus        ✅ running
├─ loki              ✅ running
├─ promtail          ✅ running
├─ grafana           ✅ running
├─ redis             ❌ DOES NOT EXIST
├─ redis_exporter    ❌ DOES NOT EXIST
└─ pgbouncer         ❌ DOES NOT EXIST

package.json dependencies:
├─ ioredis           ❌ NOT INSTALLED
├─ @nestjs-modules/ioredis  ❌ NOT INSTALLED
├─ bullmq            ❌ NOT INSTALLED
├─ @bull-board/*     ❌ NOT INSTALLED
└─ ioredis-mock      ❌ NOT INSTALLED

src/ directory:
├─ src/redis/        ❌ DOES NOT EXIST
├─ src/queue/        ❌ DOES NOT EXIST
├─ src/jobs/         ❌ DOES NOT EXIST
└─ RedisModule       ❌ NOT IN app.module.ts

YET 11+ PLANS DEPEND ON REDIS:

┌──────────────────────┐   ┌──────────────────────┐   ┌──────────────────────┐
│  Session/Token Plan  │   │    RBAC Plan          │   │  Rate Limiting Plan  │
│  "Inject Redis-      │   │  "CacheService for    │   │  "Redis ZSET sliding │
│   Service for        │   │   permission cache"   │   │   window counter"    │
│   session cache"     │   │                       │   │                      │
└──────────┬───────────┘   └──────────┬────────────┘   └──────────┬───────────┘
           │                          │                           │
           ▼                          ▼                           ▼
┌──────────────────────┐   ┌──────────────────────┐   ┌──────────────────────┐
│  Background Jobs     │   │  Email/Notification   │   │  Tenant Config Plan  │
│  "BullMQ@^5.x for   │   │  "Redis pub/sub for   │   │  "Redis cache for    │
│   21 queues"         │   │   SSE delivery"       │   │   feature flags"     │
│                      │   │                       │   │                      │
└──────────┬───────────┘   └──────────┬────────────┘   └──────────┬───────────┘
           │                          │                           │
           ▼                          ▼                           ▼
┌──────────────────────┐   ┌──────────────────────┐   ┌──────────────────────┐
│  Search/Filtering    │   │  Security Hardening   │   │  Webhook Outbound    │
│  "Redis query cache" │   │  "Redis brute-force   │   │  "BullMQ delivery    │
│                      │   │   tracking"           │   │   queue"             │
└──────────┬───────────┘   └──────────┬────────────┘   └──────────┬───────────┘
           │                          │                           │
           ▼                          ▼                           ▼
    ┌──────────────────────────────────────────────────────────────────┐
    │                                                                  │
    │                    ❌ RedisModule — DOES NOT EXIST                │
    │                                                                  │
    │    No RedisService.  No CacheService.  No PubSubService.        │
    │    No BullMQ config. No connection.    No ioredis package.      │
    │    No Redis container. No environment vars. NOTHING.            │
    │                                                                  │
    └──────────────────────────────────────────────────────────────────┘

ALSO DEPEND ON REDIS (not shown above):
├─ Observability Plan    → redis_exporter for Prometheus metrics
├─ API Gateway Plan      → rate limit store
├─ Audit Log Plan        → Redis hash chain per org
├─ Compliance Plan       → DSAR export job queue
├─ IP Allowlisting Plan  → Redis cache per org blocklist
├─ Onboarding Plan       → setup wizard job queue
└─ Database Ops Plan     → maintenance job scheduling

RESULT:
├─ 11+ modules that IMPORT RedisService, but no module PROVIDES it
├─ 21 BullMQ queues defined across plans, but NO BullMQ package installed
├─ 30+ Redis key patterns referenced, but NO key namespacing convention exists
├─ Cross-pod cache invalidation assumed by 5+ plans, but NO pub/sub layer exists
├─ Every background job plan is blocked — no queue infrastructure at all
├─ Rate limiting is impossible — no counter store
├─ Session caching is impossible — no in-memory store
└─ Real-time notifications are impossible — no pub/sub transport
```

### How This Plan Differs from redis-operations-plan.md

```
redis-operations-plan.md (REFERENCE ARCHITECTURE):
├─ Defines Redis's ROLE in the system
├─ Covers Sentinel HA, persistence strategy, memory estimation
├─ Defines CacheService API contract and key patterns
├─ Covers operational runbooks (failover, backup, scaling)
├─ Assumes Redis is already running — describes how to operate it
└─ ~3,500 lines of architecture and operational guidance

THIS PLAN (GAP RESOLUTION — IMPLEMENTATION BRIDGE):
├─ Gets Redis FROM zero TO running
├─ Exact compose.yaml changes with container configuration
├─ Exact npm packages to install with version pins
├─ Complete TypeScript code for RedisModule, RedisService, CacheService
├─ Complete BullMQ shared configuration with NestJS integration
├─ Migration path: which existing files change, in what order
├─ Testing infrastructure: mocks, test helpers, Docker test setup
└─ Unlocks the redis-operations-plan.md as the operational guide
```

The relationship is simple: **this plan builds it, redis-operations-plan.md runs it.**

---

## 2. Architecture Overview — From Zero to Redis

### Current State

```
                  ┌─────────────────────────┐
                  │      NestJS App          │
                  │                          │
                  │  ┌────────────────────┐  │
                  │  │   PrismaService    │  │
                  │  │   (bare client)    │  │
                  │  └────────┬───────────┘  │
                  │           │              │
                  └───────────┼──────────────┘
                              │
                              ▼
                  ┌─────────────────────────┐
                  │    PostgreSQL 17         │
                  │    (compose.yaml)        │
                  └─────────────────────────┘

                  That's it. One data store. No cache layer.
                  No job queue. No pub/sub. No rate limiting.
```

### Target State

```
                  ┌────────────────────────────────────────────────────────────┐
                  │                       NestJS App                           │
                  │                                                            │
                  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────────┐ │
                  │  │ AuthModule   │  │ TenantModule │  │ RateLimitModule  │ │
                  │  │ SessionSvc   │  │ ConfigCache  │  │ SlidingWindow    │ │
                  │  └──────┬───────┘  └──────┬───────┘  └──────┬───────────┘ │
                  │         │                 │                  │             │
                  │         ▼                 ▼                  ▼             │
                  │  ┌────────────────────────────────────────────────────┐    │
                  │  │                  CacheService                      │    │
                  │  │   cache-aside · stampede protection · TTL mgmt    │    │
                  │  └──────────────────────┬─────────────────────────────┘    │
                  │                         │                                  │
                  │  ┌──────────────┐  ┌────▼──────────┐  ┌──────────────────┐│
                  │  │ QueueModule  │  │ RedisService   │  │  PubSubService  ││
                  │  │ BullMQ@^5.x │  │ get/set/del    │  │  publish/sub    ││
                  │  │ 21 queues   │  │ pipeline/lua   │  │  invalidation   ││
                  │  └──────┬───────┘  └────┬──────────┘  └──────┬──────────┘│
                  │         │               │                     │           │
                  │         ▼               ▼                     ▼           │
                  │  ┌────────────────────────────────────────────────────┐    │
                  │  │                   RedisModule                      │    │
                  │  │  3 connections: CACHE (db0) · QUEUE (db1) · PUB   │    │
                  │  │  reconnection · health · graceful shutdown         │    │
                  │  └──────────────────────┬─────────────────────────────┘    │
                  │                         │                                  │
                  │  ┌──────────────────────┼──────────────────────────────┐   │
                  │  │   PrismaService      │                              │   │
                  │  │   (bare client)      │                              │   │
                  │  └──────────┬───────────┘                              │   │
                  │             │                                           │   │
                  └─────────────┼───────────┼──────────────────────────────┘   │
                                │           │                                  │
                                ▼           ▼                                  │
                  ┌──────────────────┐  ┌──────────────────────────┐           │
                  │  PostgreSQL 17   │  │     Redis 7.4            │           │
                  │  (compose.yaml)  │  │  maxmem 256MB · LRU      │           │
                  │                  │  │  requirepass · persist    │           │
                  └──────────────────┘  └──────────────────────────┘           │
                                                                               │
                  ┌──────────────────────────────────────────────────────────┐  │
                  │  redis_exporter → Prometheus → Grafana                   │  │
                  └──────────────────────────────────────────────────────────┘  │
```

### Module Dependency Graph

```
RedisModule (@Global)
├── exports: RedisService, CacheService, PubSubService
├── imports: ConfigModule (for connection config)
│
├── RedisService
│   ├── Injects: REDIS_CACHE connection (ioredis)
│   ├── Provides: get, set, del, exists, expire, pipeline, multi, lua
│   └── Used by: CacheService, direct Redis ops in any module
│
├── CacheService
│   ├── Injects: RedisService
│   ├── Provides: getOrSet, invalidate, warmCache
│   └── Used by: Session, RBAC, TenantConfig, Search, IP Allowlist
│
└── PubSubService
    ├── Injects: REDIS_PUBSUB connection (ioredis, dedicated)
    ├── Provides: publish, subscribe, unsubscribe
    └── Used by: Email/Notification SSE, cache invalidation, config broadcast

QueueModule (@Global)
├── exports: BullMQ connection factory, queue registration helpers
├── imports: RedisModule (for REDIS_QUEUE connection)
│
└── Used by: Background Jobs (21 queues), Email, Webhook, File Cleanup,
             Compliance DSAR, Database Maintenance, Onboarding
```

---

## 3. Design Decisions — Implementation Order

### Why This Specific Order?

The implementation follows a strict bottom-up dependency chain. Each phase builds on what the previous phase established:

```
Phase 1: Docker Compose + Packages + Env Vars
         ↓ (Redis container is running, packages are available)
Phase 2: RedisModule + RedisService
         ↓ (low-level Redis operations are available)
Phase 3: CacheService
         ↓ (high-level cache abstraction is available)
Phase 4: BullMQ + QueueModule
         ↓ (job queue infrastructure is available)
Phase 5: PubSubService
         ↓ (cross-pod communication is available)
Phase 6: Lua Scripts
         ↓ (atomic operations for rate limiting + locking)
Phase 7: Integration (AppModule, health, metrics)
         ↓ (Redis is wired into the application)
Phase 8: Bull Board Dashboard
         ↓ (admin visibility into queues)
Phase 9: Full Docker Compose Update + redis_exporter
         ↓ (production-like local environment)
Phase 10: Testing + Documentation
          ↓ (quality gate before marking complete)
```

### Decision: Three Separate Connections vs. One

**Decision**: Three separate ioredis connections — one for cache, one for BullMQ, one for pub/sub.

**Why**:
- **Pub/Sub blocks**: When an ioredis client enters subscriber mode (`subscribe()`), it can ONLY receive subscription messages. All other commands (GET, SET, etc.) throw an error. A dedicated connection is mandatory.
- **BullMQ isolation**: BullMQ manages its own connection lifecycle (workers, schedulers, queue events). Sharing with cache means a Redis hiccup in BullMQ could block cache reads. Isolation prevents cascading failures.
- **Cache performance**: The cache connection handles the highest throughput (GET/SET) and must never be blocked by a long-running BullMQ Lua script or a subscription message burst.

**Cost**: Three TCP connections per pod. At 10 pods, that's 30 connections — well within Redis's default `maxclients` of 10,000.

### Decision: ioredis Over node-redis

**Decision**: Use `ioredis@^5.4.x`, not `redis` (node-redis@^4.x).

**Why**:
- ioredis has superior cluster support, Lua scripting ergonomics, and pipeline API
- BullMQ uses ioredis internally — using the same driver avoids dual-driver complexity
- `@nestjs-modules/ioredis` provides NestJS-native DI integration
- ioredis's `defineCommand` for Lua is more ergonomic than node-redis's `EVALSHA` wrapper

### Decision: @nestjs-modules/ioredis Over Custom Provider

**Decision**: Use `@nestjs-modules/ioredis@^2.x` for connection management.

**Why**:
- Provides `InjectRedis()` decorator for clean DI
- Handles `forRootAsync` with ConfigService integration
- Manages connection lifecycle (connect on init, disconnect on destroy)
- Supports multiple named connections (CACHE, QUEUE, PUBSUB) via `connectionName`

We still wrap ioredis in our own `RedisService` for key prefixing, JSON serialization, and error handling — but connection lifecycle is delegated to the library.

### Decision: Separate Redis DB Indexes for Isolation

**Decision**: Use Redis database 0 for cache, database 1 for BullMQ.

**Why**:
- `FLUSHDB` on db0 (cache) during development doesn't destroy job queues
- Separate keyspaces reduce risk of key collision between cache keys and BullMQ internal keys
- Pub/sub is global (not scoped to DB index), so the pubsub connection can use db0

**Configuration**:
```
REDIS_CACHE_DB=0      (sessions, RBAC, tenant config, rate limits)
REDIS_QUEUE_DB=1      (BullMQ jobs, schedulers, repeat config)
REDIS_PUBSUB_DB=0     (pub/sub is global, DB is irrelevant)
```

---

## 4. compose.yaml — Adding Redis 7.4

### The Redis Service Block

Add this service to `compose.yaml` immediately after the `mcp-postgres` service:

```yaml
  mcp-redis:
    image: redis:7.4-bookworm
    restart: unless-stopped
    command:
      - redis-server
      - --requirepass
      - ${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}
      - --maxmemory
      - "256mb"
      - --maxmemory-policy
      - allkeys-lru
      - --save
      - "900 1"
      - --save
      - "300 10"
      - --save
      - "60 10000"
      - --appendonly
      - "yes"
      - --appendfsync
      - everysec
      - --tcp-backlog
      - "511"
      - --timeout
      - "0"
      - --tcp-keepalive
      - "300"
      - --databases
      - "4"
      - --loglevel
      - notice
      - --slowlog-log-slower-than
      - "10000"
      - --slowlog-max-len
      - "128"
      - --latency-monitor-threshold
      - "100"
    ports:
      - "127.0.0.1:${REDIS_PORT:-6379}:6379"
    volumes:
      - mcp-redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD}", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 5s
    networks: [mcp-private]
```

### Configuration Flags Explained

| Flag | Value | Rationale |
|------|-------|-----------|
| `--requirepass` | From env | AUTH enabled — no anonymous access |
| `--maxmemory 256mb` | 256MB | Generous for dev; production will tune higher |
| `--maxmemory-policy allkeys-lru` | LRU | Evict least-recently-used keys when memory is full — safe for cache + rate limit keys |
| `--save 900 1` | RDB snapshot | Save if 1 key changed in 900s |
| `--save 300 10` | RDB snapshot | Save if 10 keys changed in 300s |
| `--save 60 10000` | RDB snapshot | Save if 10,000 keys changed in 60s |
| `--appendonly yes` | AOF enabled | Write-ahead log for durability |
| `--appendfsync everysec` | fsync/sec | Balance between safety and performance |
| `--databases 4` | 4 databases | db0=cache, db1=BullMQ, db2=test, db3=spare |
| `--slowlog-log-slower-than 10000` | 10ms | Log commands slower than 10ms |
| `--latency-monitor-threshold 100` | 100ms | Monitor latency events above 100ms |
| `--tcp-keepalive 300` | 5 min | TCP keepalive for idle connections |

### Image Choice: `redis:7.4-bookworm`

Why `bookworm` and not `alpine`:
- **Extension compatibility**: Some Redis modules require glibc (alpine uses musl)
- **Debugging**: Full `bash`, `strace`, `gdb` available for production troubleshooting
- **Consistency**: Matches the PostgreSQL image (`postgres:17` is Debian-based)
- **Size difference**: ~130MB (bookworm) vs ~35MB (alpine) — negligible for a server image

### Volumes

Add to the `volumes` section at the bottom of `compose.yaml`:

```yaml
volumes:
  mcp-postgres-data:
  mcp-redis-data:       # ← ADD THIS
  prometheus-data:
  grafana-data:
  loki-data:
```

### Update mcp-backend Service

The `mcp-backend` service needs Redis as a dependency and the new environment variables:

```yaml
  mcp-backend:
    build: .
    environment:
      NODE_ENV: ${NODE_ENV:-development}
      PORT: "3005"
      DATABASE_URL: postgresql://mcp_user:${MCP_DB_PASSWORD}@mcp-postgres:5432/mcp_registry?schema=public
      LOG_LEVEL: info
      DEBUG_BACKEND_REQUESTS: ${DEBUG_BACKEND_REQUESTS:-true}
      CORS_ORIGINS: ${CORS_ORIGINS:-http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174}
      JWT_ISSUER: ${JWT_ISSUER:?Set JWT_ISSUER in .env}
      JWT_AUDIENCE: ${JWT_AUDIENCE:?Set JWT_AUDIENCE in .env}
      JWT_JWKS_URI: ${JWT_JWKS_URI:?Set JWT_JWKS_URI in .env}
      # ─── Redis (new) ───
      REDIS_HOST: mcp-redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}
      REDIS_CACHE_DB: "0"
      REDIS_QUEUE_DB: "1"
      REDIS_TLS_ENABLED: "false"
    depends_on:
      mcp-postgres:
        condition: service_healthy
      mcp-redis:                    # ← ADD THIS
        condition: service_healthy
    ports:
      - "127.0.0.1:${MCP_HOST_PORT:-4001}:3005"
    networks: [mcp-private]
```

---

## 5. Package Installation

### Production Dependencies

```bash
npm install ioredis@^5.4.1 bullmq@^5.25.0 @bull-board/api@^6.4.0 @bull-board/express@^6.4.0 @bull-board/nestjs@^6.4.0
```

### Dev Dependencies

```bash
npm install --save-dev ioredis-mock@^8.9.0 @types/ioredis-mock@^8.2.0
```

### package.json Diff

After installation, the `dependencies` section adds:

```json
{
  "dependencies": {
    "@bull-board/api": "^6.4.0",
    "@bull-board/express": "^6.4.0",
    "@bull-board/nestjs": "^6.4.0",
    "@modelcontextprotocol/server": "^2.4.0",
    "@modelcontextprotocol/node": "^2.1.2",
    "@modelcontextprotocol/express": "^2.0.2",
    "@nestjs/common": "^11.0.0",
    "@nestjs/core": "^11.0.0",
    "@nestjs/platform-express": "^11.0.0",
    "@nestjs/swagger": "^11.2.3",
    "@prisma/client": "^6.8.0",
    "ajv": "^8.20.0",
    "ajv-formats": "^3.0.1",
    "bullmq": "^5.25.0",
    "class-transformer": "^0.5.1",
    "class-validator": "^0.14.1",
    "dotenv": "^16.6.1",
    "ioredis": "^5.4.1",
    "ipaddr.js": "^2.5.0",
    "prom-client": "^15.1.3",
    "reflect-metadata": "^0.2.2",
    "rxjs": "^7.8.1",
    "swagger-ui-express": "^5.0.1",
    "zod": "^3.24.0"
  },
  "devDependencies": {
    "ioredis-mock": "^8.9.0",
    // ... existing dev deps unchanged
  }
}
```

### Why NOT @nestjs-modules/ioredis?

After review, `@nestjs-modules/ioredis@^2.x` adds thin sugar over raw ioredis. For our use case with three named connections, custom reconnection logic, and BullMQ integration, a custom `RedisModule` with manual ioredis instantiation gives us full control. The library's `InjectRedis()` decorator is convenient but can be replicated with a simple injection token pattern. Fewer dependencies = fewer upgrade risks.

### Why These Specific Versions?

| Package | Version | Reason |
|---------|---------|--------|
| `ioredis` | `^5.4.1` | Latest stable; required by BullMQ ^5.x |
| `bullmq` | `^5.25.0` | Latest stable; improved repeatable jobs, better TypeScript types |
| `@bull-board/*` | `^6.4.0` | Latest stable; NestJS adapter; dashboard UI |
| `ioredis-mock` | `^8.9.0` | In-memory ioredis mock for unit tests; supports Lua eval |

---

## 6. Environment Variables

### New Variables

| Variable | Default (dev) | Required (prod) | Description |
|----------|---------------|------------------|-------------|
| `REDIS_HOST` | `localhost` | Yes | Redis server hostname |
| `REDIS_PORT` | `6379` | Yes | Redis server port |
| `REDIS_PASSWORD` | (from .env) | Yes | Redis AUTH password |
| `REDIS_CACHE_DB` | `0` | No | Database index for cache operations |
| `REDIS_QUEUE_DB` | `1` | No | Database index for BullMQ |
| `REDIS_TLS_ENABLED` | `false` | Yes (prod) | Enable TLS for Redis connections |
| `REDIS_KEY_PREFIX` | `mcp` | No | Global key prefix for namespacing |

### .env.example Additions

```dotenv
# ─── Redis ───
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=your-redis-password
REDIS_CACHE_DB=0
REDIS_QUEUE_DB=1
REDIS_TLS_ENABLED=false
REDIS_KEY_PREFIX=mcp
```

### .env Additions (for local development)

```dotenv
REDIS_PASSWORD=dev-redis-password-change-me
```

### environment.ts — Zod Schema Update

```typescript
// Add to src/config/environment.ts

const redisSchema = z.object({
  REDIS_HOST: z.string().min(1).default('localhost'),
  REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
  REDIS_PASSWORD: z.string().min(1),
  REDIS_CACHE_DB: z.coerce.number().int().min(0).max(15).default(0),
  REDIS_QUEUE_DB: z.coerce.number().int().min(0).max(15).default(1),
  REDIS_TLS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  REDIS_KEY_PREFIX: z.string().min(1).default('mcp'),
});

// Merge into existing environment schema:
export type Environment = z.infer<typeof baseEnvironmentSchema> &
  z.infer<typeof optionalJwtSchema> &
  z.infer<typeof redisSchema>;

export function loadEnvironment(values: NodeJS.ProcessEnv = process.env): Environment {
  const base = baseEnvironmentSchema.safeParse(values);
  if (!base.success) {
    const issues = base.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const jwtSchemaToUse = base.data.NODE_ENV === 'production' ? requiredJwtSchema : optionalJwtSchema;
  const jwt = jwtSchemaToUse.safeParse(values);
  if (!jwt.success) {
    const issues = jwt.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const redis = redisSchema.safeParse(values);
  if (!redis.success) {
    const issues = redis.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid Redis configuration: ${issues}`);
  }

  return { ...base.data, ...jwt.data, ...redis.data };
}
```

---

## 7. RedisModule — Connection Management

### File: `src/redis/redis.module.ts`

```typescript
import { Global, Module, OnModuleDestroy, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { loadEnvironment } from '../config/environment';
import { RedisService } from './redis.service';
import { CacheService } from './cache.service';
import { PubSubService } from './pubsub.service';

export const REDIS_CACHE = 'REDIS_CACHE';
export const REDIS_QUEUE = 'REDIS_QUEUE';
export const REDIS_PUBSUB = 'REDIS_PUBSUB';

function createRedisConnection(name: string, db: number): Redis {
  const env = loadEnvironment();
  const logger = new Logger(`Redis:${name}`);

  const connection = new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD,
    db,
    tls: env.REDIS_TLS_ENABLED ? {} : undefined,
    maxRetriesPerRequest: 3,
    retryStrategy(times: number): number | null {
      if (times > 20) {
        logger.error(`Redis ${name}: max retries (20) exceeded — giving up`);
        return null; // stop retrying
      }
      const delay = Math.min(times * 100, 3000);
      logger.warn(`Redis ${name}: reconnecting in ${delay}ms (attempt ${times})`);
      return delay;
    },
    reconnectOnError(err: Error): boolean | 1 | 2 {
      const targetErrors = ['READONLY', 'ECONNRESET', 'ETIMEDOUT'];
      if (targetErrors.some((e) => err.message.includes(e))) {
        return 2; // reconnect and retry the failed command
      }
      return false;
    },
    lazyConnect: false,
    enableReadyCheck: true,
    connectTimeout: 10_000,
    commandTimeout: 5_000,
    keyPrefix: '', // We handle prefixing in RedisService, not at the connection level
  });

  connection.on('connect', () => logger.log(`Redis ${name}: connected`));
  connection.on('ready', () => logger.log(`Redis ${name}: ready`));
  connection.on('error', (err) => logger.error(`Redis ${name}: error — ${err.message}`));
  connection.on('close', () => logger.warn(`Redis ${name}: connection closed`));
  connection.on('reconnecting', () => logger.log(`Redis ${name}: reconnecting...`));

  return connection;
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CACHE,
      useFactory: (): Redis => {
        const env = loadEnvironment();
        return createRedisConnection('cache', env.REDIS_CACHE_DB);
      },
    },
    {
      provide: REDIS_QUEUE,
      useFactory: (): Redis => {
        const env = loadEnvironment();
        return createRedisConnection('queue', env.REDIS_QUEUE_DB);
      },
    },
    {
      provide: REDIS_PUBSUB,
      useFactory: (): Redis => {
        const env = loadEnvironment();
        return createRedisConnection('pubsub', env.REDIS_CACHE_DB);
      },
    },
    RedisService,
    CacheService,
    PubSubService,
  ],
  exports: [REDIS_CACHE, REDIS_QUEUE, REDIS_PUBSUB, RedisService, CacheService, PubSubService],
})
export class RedisModule implements OnModuleDestroy {
  private readonly logger = new Logger(RedisModule.name);

  constructor(
    @Inject(REDIS_CACHE) private readonly cacheConnection: Redis,
    @Inject(REDIS_QUEUE) private readonly queueConnection: Redis,
    @Inject(REDIS_PUBSUB) private readonly pubsubConnection: Redis,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.logger.log('Shutting down Redis connections...');

    const closeWithTimeout = async (conn: Redis, name: string, timeoutMs = 5000): Promise<void> => {
      try {
        await Promise.race([
          conn.quit(),
          new Promise<void>((_, reject) =>
            setTimeout(() => reject(new Error(`${name} close timeout`)), timeoutMs),
          ),
        ]);
        this.logger.log(`Redis ${name}: disconnected gracefully`);
      } catch (err) {
        this.logger.warn(`Redis ${name}: forced disconnect — ${(err as Error).message}`);
        conn.disconnect();
      }
    };

    // Close in reverse priority: pubsub first (least critical), cache last
    await closeWithTimeout(this.pubsubConnection, 'pubsub');
    await closeWithTimeout(this.queueConnection, 'queue');
    await closeWithTimeout(this.cacheConnection, 'cache');

    this.logger.log('All Redis connections closed');
  }
}
```

### Injection Token Pattern

Other modules inject Redis connections using the exported tokens:

```typescript
import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CACHE } from '../redis/redis.module';

@Injectable()
export class SomeService {
  constructor(@Inject(REDIS_CACHE) private readonly redis: Redis) {}
}
```

### Missing Import Fix

The `RedisModule` code above references `@Inject` in the constructor but the import is missing from the top. The complete import line should be:

```typescript
import { Global, Module, OnModuleDestroy, Logger, Inject } from '@nestjs/common';
```

---

## 8. RedisService — Low-Level Operations

### File: `src/redis/redis.service.ts`

```typescript
import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CACHE } from './redis.module';

export interface RedisSetOptions {
  ttlSeconds?: number;
  onlyIfNotExists?: boolean; // NX
  onlyIfExists?: boolean; // XX
}

@Injectable()
export class RedisService {
  private readonly logger = new Logger(RedisService.name);
  private readonly prefix: string;

  constructor(@Inject(REDIS_CACHE) private readonly redis: Redis) {
    this.prefix = process.env.REDIS_KEY_PREFIX ?? 'mcp';
  }

  // ─── Key Helpers ─────────────────────────────────────────────────────

  /** Build a fully-qualified key: `mcp:{namespace}:{segments}` */
  key(namespace: string, ...segments: string[]): string {
    return `${this.prefix}:${namespace}:${segments.join(':')}`;
  }

  // ─── Basic Operations ───────────────────────────────────────────────

  /** GET with JSON deserialization. Returns null if key does not exist. */
  async get<T = unknown>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.error(`GET ${key} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** GET raw string value without JSON parsing. */
  async getRaw(key: string): Promise<string | null> {
    try {
      return await this.redis.get(key);
    } catch (err) {
      this.logger.error(`GET(raw) ${key} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** SET with JSON serialization and optional TTL. */
  async set<T = unknown>(key: string, value: T, options?: RedisSetOptions): Promise<boolean> {
    try {
      const serialized = JSON.stringify(value);
      const args: (string | number)[] = [key, serialized];

      if (options?.onlyIfNotExists) args.push('NX');
      if (options?.onlyIfExists) args.push('XX');
      if (options?.ttlSeconds) {
        args.push('EX', options.ttlSeconds);
      }

      const result = await (this.redis as any).set(...args);
      return result === 'OK';
    } catch (err) {
      this.logger.error(`SET ${key} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** SET raw string value without JSON serialization. */
  async setRaw(key: string, value: string, options?: RedisSetOptions): Promise<boolean> {
    try {
      const args: (string | number)[] = [key, value];
      if (options?.onlyIfNotExists) args.push('NX');
      if (options?.onlyIfExists) args.push('XX');
      if (options?.ttlSeconds) args.push('EX', options.ttlSeconds);

      const result = await (this.redis as any).set(...args);
      return result === 'OK';
    } catch (err) {
      this.logger.error(`SET(raw) ${key} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** DEL one or more keys. Returns the number of keys deleted. */
  async del(...keys: string[]): Promise<number> {
    try {
      if (keys.length === 0) return 0;
      return await this.redis.del(...keys);
    } catch (err) {
      this.logger.error(`DEL ${keys.join(', ')} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  /** Check if a key exists. */
  async exists(key: string): Promise<boolean> {
    try {
      const result = await this.redis.exists(key);
      return result === 1;
    } catch (err) {
      this.logger.error(`EXISTS ${key} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** Set TTL on an existing key. Returns true if the timeout was set. */
  async expire(key: string, seconds: number): Promise<boolean> {
    try {
      const result = await this.redis.expire(key, seconds);
      return result === 1;
    } catch (err) {
      this.logger.error(`EXPIRE ${key} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** Get the remaining TTL of a key in seconds. Returns -2 if key doesn't exist, -1 if no expiry. */
  async ttl(key: string): Promise<number> {
    try {
      return await this.redis.ttl(key);
    } catch (err) {
      this.logger.error(`TTL ${key} failed: ${(err as Error).message}`);
      return -2;
    }
  }

  /** Increment a key's integer value. Returns the new value. */
  async incr(key: string): Promise<number> {
    try {
      return await this.redis.incr(key);
    } catch (err) {
      this.logger.error(`INCR ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  /** Increment and set expiry atomically using a pipeline. */
  async incrWithExpiry(key: string, ttlSeconds: number): Promise<number> {
    try {
      const results = await this.redis.pipeline().incr(key).expire(key, ttlSeconds).exec();
      if (!results) return 0;
      const [[incrErr, incrVal]] = results;
      if (incrErr) throw incrErr;
      return incrVal as number;
    } catch (err) {
      this.logger.error(`INCR+EXPIRE ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  // ─── Hash Operations ────────────────────────────────────────────────

  /** HSET — set a field in a hash. */
  async hset(key: string, field: string, value: unknown): Promise<boolean> {
    try {
      await this.redis.hset(key, field, JSON.stringify(value));
      return true;
    } catch (err) {
      this.logger.error(`HSET ${key}:${field} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** HGET — get a field from a hash. */
  async hget<T = unknown>(key: string, field: string): Promise<T | null> {
    try {
      const raw = await this.redis.hget(key, field);
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.error(`HGET ${key}:${field} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** HGETALL — get all fields from a hash, with JSON parsing. */
  async hgetall<T = unknown>(key: string): Promise<Record<string, T> | null> {
    try {
      const raw = await this.redis.hgetall(key);
      if (!raw || Object.keys(raw).length === 0) return null;
      const parsed: Record<string, T> = {};
      for (const [field, value] of Object.entries(raw)) {
        try {
          parsed[field] = JSON.parse(value) as T;
        } catch {
          parsed[field] = value as unknown as T;
        }
      }
      return parsed;
    } catch (err) {
      this.logger.error(`HGETALL ${key} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** HDEL — delete a field from a hash. */
  async hdel(key: string, ...fields: string[]): Promise<number> {
    try {
      return await this.redis.hdel(key, ...fields);
    } catch (err) {
      this.logger.error(`HDEL ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  // ─── Set Operations ─────────────────────────────────────────────────

  /** SADD — add members to a set. */
  async sadd(key: string, ...members: string[]): Promise<number> {
    try {
      return await this.redis.sadd(key, ...members);
    } catch (err) {
      this.logger.error(`SADD ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  /** SISMEMBER — check if a member is in a set. */
  async sismember(key: string, member: string): Promise<boolean> {
    try {
      const result = await this.redis.sismember(key, member);
      return result === 1;
    } catch (err) {
      this.logger.error(`SISMEMBER ${key} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** SMEMBERS — get all members of a set. */
  async smembers(key: string): Promise<string[]> {
    try {
      return await this.redis.smembers(key);
    } catch (err) {
      this.logger.error(`SMEMBERS ${key} failed: ${(err as Error).message}`);
      return [];
    }
  }

  // ─── Sorted Set Operations ──────────────────────────────────────────

  /** ZADD — add a member with score to a sorted set. */
  async zadd(key: string, score: number, member: string): Promise<number> {
    try {
      return await this.redis.zadd(key, score, member);
    } catch (err) {
      this.logger.error(`ZADD ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  /** ZCARD — get the number of members in a sorted set. */
  async zcard(key: string): Promise<number> {
    try {
      return await this.redis.zcard(key);
    } catch (err) {
      this.logger.error(`ZCARD ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  /** ZREMRANGEBYSCORE — remove members with scores between min and max. */
  async zremrangebyscore(key: string, min: number | string, max: number | string): Promise<number> {
    try {
      return await this.redis.zremrangebyscore(key, min, max);
    } catch (err) {
      this.logger.error(`ZREMRANGEBYSCORE ${key} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  // ─── Pipeline & Transaction ─────────────────────────────────────────

  /** Create a pipeline for batching commands. */
  pipeline(): ReturnType<Redis['pipeline']> {
    return this.redis.pipeline();
  }

  /** Create a transaction (MULTI). */
  multi(): ReturnType<Redis['multi']> {
    return this.redis.multi();
  }

  // ─── Scan (safe iteration) ──────────────────────────────────────────

  /** SCAN with pattern matching. Returns all matched keys. Never uses KEYS in production. */
  async scan(pattern: string, count = 100): Promise<string[]> {
    const keys: string[] = [];
    let cursor = '0';

    try {
      do {
        const [nextCursor, batch] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', count);
        cursor = nextCursor;
        keys.push(...batch);
      } while (cursor !== '0');
    } catch (err) {
      this.logger.error(`SCAN ${pattern} failed: ${(err as Error).message}`);
    }

    return keys;
  }

  // ─── Lua Script Execution ───────────────────────────────────────────

  /** Execute a Lua script. */
  async eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown> {
    try {
      return await this.redis.eval(script, keys.length, ...keys, ...args);
    } catch (err) {
      this.logger.error(`EVAL failed: ${(err as Error).message}`);
      throw err; // Lua errors should propagate — caller needs to handle
    }
  }

  // ─── Health ─────────────────────────────────────────────────────────

  /** Ping the Redis server. Returns true if Redis responds with PONG. */
  async ping(): Promise<boolean> {
    try {
      const result = await this.redis.ping();
      return result === 'PONG';
    } catch {
      return false;
    }
  }

  /** Get Redis server info for health/monitoring. */
  async info(section?: string): Promise<string> {
    try {
      return section ? await this.redis.info(section) : await this.redis.info();
    } catch (err) {
      this.logger.error(`INFO failed: ${(err as Error).message}`);
      return '';
    }
  }

  /** Get the underlying ioredis client (escape hatch for advanced operations). */
  get client(): Redis {
    return this.redis;
  }
}
```

### Key Design Choices

1. **Every operation is wrapped in try/catch**: Redis operations should never crash the application. Callers get `null`, `0`, `false`, or `[]` on failure — the failure mode policy (Section 15) determines whether this is acceptable per module.

2. **JSON serialization by default**: `get<T>` and `set<T>` handle JSON automatically. `getRaw`/`setRaw` are available for plain strings (e.g., tokens, session IDs).

3. **No connection-level key prefix**: We prefix in the `key()` method instead of ioredis's `keyPrefix` option. This allows BullMQ (which manages its own key naming) to use the same connection without prefix interference.

4. **SCAN instead of KEYS**: The `scan()` method uses cursor-based iteration. The `KEYS` command is O(N) and blocks Redis — it must never appear in production code.

---

## 9. CacheService — High-Level Cache Abstraction

### File: `src/redis/cache.service.ts`

```typescript
import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from './redis.service';

export enum CacheNamespace {
  SESSION = 'session',
  TENANT_CONFIG = 'tenant',
  RBAC_PERMISSION = 'rbac',
  RATE_LIMIT = 'rate',
  USER_PROFILE = 'user',
  SEARCH_QUERY = 'search',
  IP_BLOCKLIST = 'ipblock',
  FEATURE_FLAG = 'feature',
  GENERAL = 'cache',
}

export interface CacheOptions {
  ttlSeconds: number;
  namespace?: CacheNamespace;
}

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  /**
   * In-flight promise map for stampede protection.
   * Key: cache key. Value: pending factory promise.
   * Multiple concurrent callers for the same key share a single factory execution.
   */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly redis: RedisService) {}

  // ─── Cache-Aside Pattern ────────────────────────────────────────────

  /**
   * Get a value from cache. If it doesn't exist, call the factory function,
   * store the result, and return it. Includes stampede protection.
   *
   * Usage:
   *   const config = await cacheService.getOrSet(
   *     'tenant:org_123:config',
   *     { ttlSeconds: 300, namespace: CacheNamespace.TENANT_CONFIG },
   *     () => this.prisma.tenantConfig.findUnique({ where: { orgId } }),
   *   );
   */
  async getOrSet<T>(
    cacheKey: string,
    options: CacheOptions,
    factory: () => Promise<T>,
  ): Promise<T> {
    const fullKey = this.buildKey(cacheKey, options.namespace);

    // 1. Try cache first
    const cached = await this.redis.get<T>(fullKey);
    if (cached !== null) {
      return cached;
    }

    // 2. Stampede protection: if another caller is already fetching this key, wait for it
    const existing = this.inFlight.get(fullKey);
    if (existing) {
      this.logger.debug(`Cache stampede avoided for key: ${fullKey}`);
      return existing as Promise<T>;
    }

    // 3. Execute factory and cache result
    const promise = this.executeFactory<T>(fullKey, options.ttlSeconds, factory);
    this.inFlight.set(fullKey, promise);

    try {
      return await promise;
    } finally {
      this.inFlight.delete(fullKey);
    }
  }

  /**
   * Get a value from cache without the cache-aside pattern.
   * Returns null if the key doesn't exist.
   */
  async get<T>(cacheKey: string, namespace?: CacheNamespace): Promise<T | null> {
    const fullKey = this.buildKey(cacheKey, namespace);
    return this.redis.get<T>(fullKey);
  }

  /**
   * Set a value in cache with TTL.
   */
  async set<T>(
    cacheKey: string,
    value: T,
    options: CacheOptions,
  ): Promise<boolean> {
    const fullKey = this.buildKey(cacheKey, options.namespace);
    return this.redis.set(fullKey, value, { ttlSeconds: options.ttlSeconds });
  }

  // ─── Invalidation ──────────────────────────────────────────────────

  /**
   * Invalidate a specific cache key.
   */
  async invalidate(cacheKey: string, namespace?: CacheNamespace): Promise<void> {
    const fullKey = this.buildKey(cacheKey, namespace);
    await this.redis.del(fullKey);
  }

  /**
   * Invalidate all keys matching a pattern within a namespace.
   * Example: invalidatePattern('tenant:org_123:*', CacheNamespace.TENANT_CONFIG)
   * This clears all config cache for a specific organization.
   */
  async invalidatePattern(pattern: string, namespace?: CacheNamespace): Promise<number> {
    const fullPattern = this.buildKey(pattern, namespace);
    const keys = await this.redis.scan(fullPattern);
    if (keys.length === 0) return 0;
    return this.redis.del(...keys);
  }

  /**
   * Invalidate an entire namespace.
   * WARNING: This scans ALL keys in the namespace. Use sparingly.
   */
  async invalidateNamespace(namespace: CacheNamespace): Promise<number> {
    return this.invalidatePattern('*', namespace);
  }

  // ─── Cache Warming ─────────────────────────────────────────────────

  /**
   * Warm the cache with multiple key-value pairs.
   * Useful during application startup or after a deployment.
   */
  async warmMany<T>(
    entries: Array<{ key: string; value: T }>,
    options: CacheOptions,
  ): Promise<void> {
    const pipeline = this.redis.pipeline();
    for (const entry of entries) {
      const fullKey = this.buildKey(entry.key, options.namespace);
      const serialized = JSON.stringify(entry.value);
      if (options.ttlSeconds) {
        pipeline.set(fullKey, serialized, 'EX', options.ttlSeconds);
      } else {
        pipeline.set(fullKey, serialized);
      }
    }
    try {
      await pipeline.exec();
      this.logger.log(`Warmed ${entries.length} cache entries in namespace: ${options.namespace ?? 'default'}`);
    } catch (err) {
      this.logger.error(`Cache warming failed: ${(err as Error).message}`);
    }
  }

  // ─── TTL Management ─────────────────────────────────────────────────

  /**
   * Get the remaining TTL of a cached key.
   */
  async ttl(cacheKey: string, namespace?: CacheNamespace): Promise<number> {
    const fullKey = this.buildKey(cacheKey, namespace);
    return this.redis.ttl(fullKey);
  }

  /**
   * Refresh (extend) the TTL of an existing cache key.
   */
  async touch(cacheKey: string, ttlSeconds: number, namespace?: CacheNamespace): Promise<boolean> {
    const fullKey = this.buildKey(cacheKey, namespace);
    return this.redis.expire(fullKey, ttlSeconds);
  }

  // ─── Internals ──────────────────────────────────────────────────────

  private buildKey(cacheKey: string, namespace?: CacheNamespace): string {
    const ns = namespace ?? CacheNamespace.GENERAL;
    return this.redis.key(ns, cacheKey);
  }

  private async executeFactory<T>(
    fullKey: string,
    ttlSeconds: number,
    factory: () => Promise<T>,
  ): Promise<T> {
    try {
      const value = await factory();
      if (value !== null && value !== undefined) {
        await this.redis.set(fullKey, value, { ttlSeconds });
      }
      return value;
    } catch (err) {
      this.logger.error(`Cache factory failed for key ${fullKey}: ${(err as Error).message}`);
      throw err; // Factory errors should propagate — the caller needs to handle them
    }
  }
}
```

### Stampede Protection — How It Works

```
Without stampede protection:
  Request A → cache miss → DB query → write cache
  Request B → cache miss → DB query → write cache   ← DUPLICATE WORK
  Request C → cache miss → DB query → write cache   ← DUPLICATE WORK
  3 identical DB queries hit at once when a popular key expires.

With singleflight stampede protection:
  Request A → cache miss → DB query (in-flight promise registered) → write cache
  Request B → cache miss → shares Request A's promise → returns same result
  Request C → cache miss → shares Request A's promise → returns same result
  1 DB query. 3 callers served. Zero wasted work.
```

The `inFlight` Map stores the pending factory promise by cache key. Concurrent callers that miss the same key all receive the same promise. When the factory resolves, the result is cached and all callers get the value. The Map entry is cleaned up in the `finally` block regardless of success or failure.

### Usage Examples

```typescript
// Example 1: Tenant config cache (5-minute TTL)
const config = await this.cacheService.getOrSet(
  `${orgId}:config`,
  { ttlSeconds: 300, namespace: CacheNamespace.TENANT_CONFIG },
  () => this.prisma.tenantConfig.findUniqueOrThrow({ where: { organizationId: orgId } }),
);

// Example 2: RBAC permission cache (15-minute TTL)
const permissions = await this.cacheService.getOrSet(
  `${userId}:${orgId}`,
  { ttlSeconds: 900, namespace: CacheNamespace.RBAC_PERMISSION },
  () => this.rbacService.computePermissions(userId, orgId),
);

// Example 3: Invalidate all cache for a specific org
await this.cacheService.invalidatePattern(`${orgId}:*`, CacheNamespace.TENANT_CONFIG);
await this.cacheService.invalidatePattern(`*:${orgId}`, CacheNamespace.RBAC_PERMISSION);

// Example 4: Warm cache on startup
await this.cacheService.warmMany(
  tenantConfigs.map((tc) => ({ key: `${tc.orgId}:config`, value: tc })),
  { ttlSeconds: 300, namespace: CacheNamespace.TENANT_CONFIG },
);
```

---

## 10. Connection Health & Reconnection

### Reconnection Strategy

The `retryStrategy` in `RedisModule` (Section 7) implements exponential backoff:

```
Attempt 1:  100ms delay
Attempt 2:  200ms delay
Attempt 3:  300ms delay
...
Attempt 10: 1000ms delay
Attempt 20: 2000ms delay
Attempt 30: 3000ms delay (cap)
After 20 attempts: give up (null)
```

### Why `maxRetriesPerRequest: 3`

When a Redis command fails, ioredis retries it up to `maxRetriesPerRequest` times before rejecting the promise. The default is `null` (infinite retries), which means a single slow Redis can hang the entire request pipeline indefinitely. With `3`:

- A `GET` that fails retries 3 times over ~600ms, then rejects
- The `RedisService` try/catch returns `null` to the caller
- The caller's failure mode policy determines what happens next

### Health Check Integration

Add to `src/health/health.controller.ts`:

```typescript
import { Controller, Get } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly redis: RedisService, // add this injection
  ) {}

  @Get('live')
  liveness(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  async readiness(): Promise<{ status: string; checks: Record<string, boolean> }> {
    const [redisOk] = await Promise.all([
      this.redis.ping(),
      // future: prisma health check
    ]);

    const allOk = redisOk;
    return {
      status: allOk ? 'ok' : 'degraded',
      checks: {
        redis: redisOk,
      },
    };
  }
}
```

### Connection Event Monitoring

Each connection logs lifecycle events via `Logger`:

```
[Redis:cache] Redis cache: connected
[Redis:cache] Redis cache: ready
[Redis:queue] Redis queue: connected
[Redis:queue] Redis queue: ready
[Redis:pubsub] Redis pubsub: connected
[Redis:pubsub] Redis pubsub: ready
```

On disconnection:

```
[Redis:cache] Redis cache: connection closed
[Redis:cache] Redis cache: reconnecting in 100ms (attempt 1)
[Redis:cache] Redis cache: reconnecting in 200ms (attempt 2)
[Redis:cache] Redis cache: connected
[Redis:cache] Redis cache: ready
```

### Prometheus Metrics for Connection State

Add to `src/observability/metrics.ts`:

```typescript
import { Gauge } from 'prom-client';

export const redisConnectionStatus = new Gauge({
  name: 'redis_connection_status',
  help: 'Redis connection status (1=connected, 0=disconnected)',
  labelNames: ['connection_name'],
});

export const redisReconnectionsTotal = new Counter({
  name: 'redis_reconnections_total',
  help: 'Total number of Redis reconnection attempts',
  labelNames: ['connection_name'],
});
```

Wire these up in `RedisModule` connection event handlers:

```typescript
connection.on('ready', () => {
  redisConnectionStatus.set({ connection_name: name }, 1);
});
connection.on('close', () => {
  redisConnectionStatus.set({ connection_name: name }, 0);
});
connection.on('reconnecting', () => {
  redisReconnectionsTotal.inc({ connection_name: name });
});
```

---

## 11. BullMQ Shared Configuration

### File: `src/queue/queue.module.ts`

```typescript
import { Global, Module, DynamicModule, Provider } from '@nestjs/common';
import { Queue, Worker, QueueEvents, type ConnectionOptions, type DefaultJobOptions } from 'bullmq';
import Redis from 'ioredis';
import { REDIS_QUEUE } from '../redis/redis.module';

export const BULLMQ_CONNECTION = 'BULLMQ_CONNECTION';

/**
 * Default job options applied to ALL queues unless overridden per-queue.
 * Individual queues can override any of these in their processor module.
 */
export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 1000,
  },
};

/**
 * Registry of all BullMQ queues in the system.
 * Each queue is defined once here and registered in the QueueModule.
 * Individual processor modules create Workers for their queues.
 */
export enum QueueName {
  // ─── Auth & Session ──────────────────
  SESSION_CLEANUP = 'session-cleanup',

  // ─── Billing ─────────────────────────
  STRIPE_SYNC = 'stripe-sync',
  INVOICE_GENERATION = 'invoice-generation',
  USAGE_METERING = 'usage-metering',
  BILLING_ALERTS = 'billing-alerts',

  // ─── Email & Notification ────────────
  EMAIL = 'email',
  BILLING_NOTIFICATION = 'billing-notification',
  BREACH_NOTIFICATION = 'breach-notification',

  // ─── Webhook ─────────────────────────
  WEBHOOK_DELIVERY = 'webhook-delivery',
  WEBHOOK_CLEANUP = 'webhook-cleanup',

  // ─── Tenant ──────────────────────────
  TENANT_PROVISIONING = 'tenant-provisioning',
  TENANT_DEACTIVATION = 'tenant-deactivation',

  // ─── Compliance ──────────────────────
  DSAR_EXPORT = 'dsar-export',
  DATA_RETENTION = 'data-retention',

  // ─── File Storage ────────────────────
  FILE_CLEANUP = 'file-cleanup',

  // ─── Audit ───────────────────────────
  AUDIT_EXPORT = 'audit-export',
  AUDIT_ARCHIVAL = 'audit-archival',

  // ─── Database Maintenance ────────────
  DB_MAINTENANCE = 'db-maintenance',

  // ─── Onboarding ──────────────────────
  ONBOARDING_TASKS = 'onboarding-tasks',

  // ─── Platform Admin ──────────────────
  ADMIN_REPORTS = 'admin-reports',
}

/**
 * QueueModule provides the BullMQ connection factory and queue registration.
 * It is @Global so any module can inject queues without importing QueueModule.
 *
 * Usage in a processor module:
 *   @Module({
 *     imports: [],
 *     providers: [
 *       {
 *         provide: 'EMAIL_QUEUE',
 *         useFactory: (connection: Redis) => new Queue(QueueName.EMAIL, {
 *           connection: connection.duplicate(),
 *           defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, attempts: 5 },
 *         }),
 *         inject: [BULLMQ_CONNECTION],
 *       },
 *       EmailProcessor,
 *     ],
 *   })
 *   export class EmailJobModule {}
 */
@Global()
@Module({})
export class QueueModule {
  static register(): DynamicModule {
    const connectionProvider: Provider = {
      provide: BULLMQ_CONNECTION,
      useFactory: (queueRedis: Redis): Redis => {
        // BullMQ needs its own connection (it calls duplicate() internally for workers)
        // We provide the base connection; BullMQ duplicates as needed
        return queueRedis;
      },
      inject: [REDIS_QUEUE],
    };

    // Register a Queue instance for each queue name
    const queueProviders: Provider[] = Object.values(QueueName).map((name) => ({
      provide: `QUEUE_${name.toUpperCase().replace(/-/g, '_')}`,
      useFactory: (connection: Redis) =>
        new Queue(name, {
          connection: connection.duplicate(),
          defaultJobOptions: DEFAULT_JOB_OPTIONS,
        }),
      inject: [BULLMQ_CONNECTION],
    }));

    return {
      global: true,
      module: QueueModule,
      providers: [connectionProvider, ...queueProviders],
      exports: [BULLMQ_CONNECTION, ...queueProviders.map((p) => (p as any).provide)],
    };
  }
}
```

### Worker Creation Pattern

Individual modules create Workers for their queues. Example for an email processor:

```typescript
import { Injectable, OnModuleInit, OnModuleDestroy, Inject, Logger } from '@nestjs/common';
import { Worker, Job } from 'bullmq';
import Redis from 'ioredis';
import { BULLMQ_CONNECTION } from '../queue/queue.module';
import { QueueName } from '../queue/queue.module';

@Injectable()
export class EmailProcessor implements OnModuleInit, OnModuleDestroy {
  private worker!: Worker;
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(@Inject(BULLMQ_CONNECTION) private readonly connection: Redis) {}

  onModuleInit(): void {
    this.worker = new Worker(
      QueueName.EMAIL,
      async (job: Job) => {
        this.logger.log(`Processing email job ${job.id}: ${job.name}`);
        // Process the email job
        await this.processEmail(job.data);
      },
      {
        connection: this.connection.duplicate(),
        concurrency: 5,
        limiter: {
          max: 50,
          duration: 1000, // 50 emails/second
        },
      },
    );

    this.worker.on('completed', (job) => {
      this.logger.log(`Email job ${job.id} completed`);
    });

    this.worker.on('failed', (job, err) => {
      this.logger.error(`Email job ${job?.id} failed: ${err.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }

  private async processEmail(data: unknown): Promise<void> {
    // Implementation in email-notification-system-plan.md
  }
}
```

### Queue Injection in Controllers/Services

```typescript
import { Inject, Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';

@Injectable()
export class EmailService {
  constructor(
    @Inject('QUEUE_EMAIL') private readonly emailQueue: Queue,
  ) {}

  async sendEmail(to: string, template: string, data: Record<string, unknown>): Promise<void> {
    await this.emailQueue.add('send', { to, template, data }, {
      priority: 1,
      delay: 0,
    });
  }
}
```

---

## 12. Bull Board Dashboard

### File: `src/queue/bull-board.module.ts`

```typescript
import { Module } from '@nestjs/common';
import { BullBoardModule as BullBoardNestModule } from '@bull-board/nestjs';
import { ExpressAdapter } from '@bull-board/express';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { Queue } from 'bullmq';
import { QueueName } from './queue.module';

@Module({
  imports: [
    BullBoardNestModule.forRoot({
      route: '/admin/queues',
      adapter: ExpressAdapter,
    }),
    // Register each queue with Bull Board
    ...Object.values(QueueName).map((name) =>
      BullBoardNestModule.forFeature({
        name,
        adapter: BullMQAdapter,
      }),
    ),
  ],
})
export class BullBoardDashboardModule {}
```

### Dashboard Protection

The Bull Board dashboard at `/admin/queues` must be protected. Until RBAC is implemented, use basic middleware:

```typescript
// In main.ts, add before app.listen():
import { NextFunction, Request, Response } from 'express';

// Basic auth middleware for admin routes (temporary until RBAC is in place)
app.use('/admin', (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Admin"');
    res.status(401).send('Authentication required');
    return;
  }

  const credentials = Buffer.from(authHeader.split(' ')[1], 'base64').toString();
  const [username, password] = credentials.split(':');

  const adminUser = process.env.ADMIN_USER ?? 'admin';
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminPassword || username !== adminUser || password !== adminPassword) {
    res.status(403).send('Forbidden');
    return;
  }

  next();
});
```

Add to `.env.example`:

```dotenv
# Admin dashboard
ADMIN_USER=admin
ADMIN_PASSWORD=your-admin-password
```

### What the Dashboard Shows

Bull Board provides a web UI at `http://localhost:4001/admin/queues` that shows:

- All 21 registered queues with real-time status
- Active, waiting, completed, failed, delayed job counts
- Individual job inspection (data, stacktrace, attempt count)
- Retry failed jobs from the UI
- Clean all completed/failed jobs
- Pause/resume queues

---

## 13. Redis Pub/Sub — Cross-Pod Communication

### File: `src/redis/pubsub.service.ts`

```typescript
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_PUBSUB } from './redis.module';

export type PubSubHandler = (message: string, channel: string) => void | Promise<void>;

/**
 * Redis Pub/Sub channels used in the application.
 * Each channel has a specific purpose and message format.
 */
export enum PubSubChannel {
  /** Cache invalidation events. Message: JSON `{ namespace: string, key: string }` */
  CACHE_INVALIDATION = 'mcp:cache:invalidate',

  /** Tenant config changes. Message: JSON `{ orgId: string, configKey: string }` */
  TENANT_CONFIG_CHANGE = 'mcp:tenant:config-change',

  /** In-app notification delivery for SSE. Message: JSON `{ userId: string, notification: object }` */
  NOTIFICATION_PUSH = 'mcp:notification:push',

  /** Session revocation broadcast. Message: JSON `{ sessionId: string, userId: string }` */
  SESSION_REVOKE = 'mcp:session:revoke',

  /** Feature flag update broadcast. Message: JSON `{ flagKey: string, orgId?: string }` */
  FEATURE_FLAG_UPDATE = 'mcp:feature:update',
}

@Injectable()
export class PubSubService implements OnModuleDestroy {
  private readonly logger = new Logger(PubSubService.name);
  private readonly handlers = new Map<string, Set<PubSubHandler>>();

  /**
   * Dedicated subscriber connection.
   * IMPORTANT: Once subscribe() is called on a Redis connection,
   * it enters subscriber mode and can ONLY receive pub/sub messages.
   * That's why pub/sub needs its own dedicated connection.
   */
  private readonly subscriber: Redis;

  /**
   * We use the subscriber connection's duplicate for publishing.
   * Publishing doesn't require subscriber mode, so a duplicated connection works.
   */
  private readonly publisher: Redis;

  constructor(@Inject(REDIS_PUBSUB) private readonly pubsubConnection: Redis) {
    this.subscriber = pubsubConnection;
    this.publisher = pubsubConnection.duplicate();

    // Set up the global message handler
    this.subscriber.on('message', (channel: string, message: string) => {
      const channelHandlers = this.handlers.get(channel);
      if (!channelHandlers || channelHandlers.size === 0) return;

      for (const handler of channelHandlers) {
        try {
          const result = handler(message, channel);
          if (result instanceof Promise) {
            result.catch((err) =>
              this.logger.error(`Pub/sub handler error on ${channel}: ${(err as Error).message}`),
            );
          }
        } catch (err) {
          this.logger.error(`Pub/sub handler error on ${channel}: ${(err as Error).message}`);
        }
      }
    });
  }

  // ─── Publish ────────────────────────────────────────────────────────

  /**
   * Publish a message to a channel.
   * @param channel The channel to publish to (use PubSubChannel enum)
   * @param data The data to publish (will be JSON-serialized)
   * @returns The number of subscribers that received the message
   */
  async publish<T = unknown>(channel: string, data: T): Promise<number> {
    try {
      const message = JSON.stringify(data);
      return await this.publisher.publish(channel, message);
    } catch (err) {
      this.logger.error(`Publish to ${channel} failed: ${(err as Error).message}`);
      return 0;
    }
  }

  // ─── Subscribe ──────────────────────────────────────────────────────

  /**
   * Subscribe to a channel with a handler function.
   * Multiple handlers can be registered for the same channel.
   *
   * Usage:
   *   pubsub.subscribe(PubSubChannel.CACHE_INVALIDATION, (msg) => {
   *     const { namespace, key } = JSON.parse(msg);
   *     localCache.delete(`${namespace}:${key}`);
   *   });
   */
  async subscribe(channel: string, handler: PubSubHandler): Promise<void> {
    let channelHandlers = this.handlers.get(channel);
    if (!channelHandlers) {
      channelHandlers = new Set();
      this.handlers.set(channel, channelHandlers);
      // First handler for this channel — actually subscribe at Redis level
      try {
        await this.subscriber.subscribe(channel);
        this.logger.log(`Subscribed to channel: ${channel}`);
      } catch (err) {
        this.logger.error(`Subscribe to ${channel} failed: ${(err as Error).message}`);
        throw err;
      }
    }
    channelHandlers.add(handler);
  }

  // ─── Unsubscribe ────────────────────────────────────────────────────

  /**
   * Unsubscribe a specific handler from a channel.
   * If no handlers remain, unsubscribe from the Redis channel.
   */
  async unsubscribe(channel: string, handler: PubSubHandler): Promise<void> {
    const channelHandlers = this.handlers.get(channel);
    if (!channelHandlers) return;

    channelHandlers.delete(handler);

    if (channelHandlers.size === 0) {
      this.handlers.delete(channel);
      try {
        await this.subscriber.unsubscribe(channel);
        this.logger.log(`Unsubscribed from channel: ${channel}`);
      } catch (err) {
        this.logger.error(`Unsubscribe from ${channel} failed: ${(err as Error).message}`);
      }
    }
  }

  // ─── Convenience: Typed Publish ─────────────────────────────────────

  /** Broadcast a cache invalidation event to all pods. */
  async invalidateCache(namespace: string, key: string): Promise<void> {
    await this.publish(PubSubChannel.CACHE_INVALIDATION, { namespace, key });
  }

  /** Broadcast a tenant config change to all pods. */
  async broadcastConfigChange(orgId: string, configKey: string): Promise<void> {
    await this.publish(PubSubChannel.TENANT_CONFIG_CHANGE, { orgId, configKey });
  }

  /** Push a notification to a specific user (for SSE delivery). */
  async pushNotification(userId: string, notification: Record<string, unknown>): Promise<void> {
    await this.publish(PubSubChannel.NOTIFICATION_PUSH, { userId, notification });
  }

  /** Broadcast session revocation to all pods (force logout). */
  async broadcastSessionRevoke(sessionId: string, userId: string): Promise<void> {
    await this.publish(PubSubChannel.SESSION_REVOKE, { sessionId, userId });
  }

  // ─── Cleanup ────────────────────────────────────────────────────────

  async onModuleDestroy(): Promise<void> {
    // Unsubscribe from all channels
    for (const channel of this.handlers.keys()) {
      try {
        await this.subscriber.unsubscribe(channel);
      } catch {
        // ignore errors during shutdown
      }
    }
    this.handlers.clear();

    // Close the publisher duplicate connection
    try {
      await this.publisher.quit();
    } catch {
      this.publisher.disconnect();
    }
  }
}
```

### Multi-Pod Usage Pattern

```
Pod A                    Redis Pub/Sub               Pod B
┌────────────┐           ┌──────────┐           ┌────────────┐
│            │  PUBLISH   │          │  MESSAGE   │            │
│ invalidate ├───────────►│ channel: ├───────────►│ clear L1   │
│ RBAC cache │           │ mcp:     │           │ RBAC cache │
│ for user X │           │ cache:   │           │ for user X │
│            │           │ invalid  │           │            │
└────────────┘           │          │           └────────────┘
                          │          │
                          │          │  MESSAGE   ┌────────────┐
                          │          ├───────────►│ clear L1   │
                          │          │           │ RBAC cache │
                          └──────────┘           │ for user X │
                                                  └────────────┘

All pods subscribed to the same channel receive the invalidation.
The pod that published also receives the message (self-invalidation).
```

---

## 14. Key Namespacing Strategy

### Convention

```
{prefix}:{module}:{entity}:{identifier}

Where:
  prefix      = REDIS_KEY_PREFIX env var (default: "mcp")
  module      = the logical module that owns the key (matches CacheNamespace)
  entity      = the type of data stored
  identifier  = unique ID (orgId, userId, sessionId, etc.)
```

### Complete Key Registry

| Key Pattern | TTL | Module | Purpose |
|-------------|-----|--------|---------|
| `mcp:session:{sessionId}` | 900s (15 min) | Auth | Session data cache (claims, user profile) |
| `mcp:session:refresh:{tokenHash}` | 604800s (7d) | Auth | Refresh token lookup |
| `mcp:session:user:{userId}:sessions` | 604800s (7d) | Auth | Set of active session IDs for a user |
| `mcp:tenant:{orgId}:config` | 300s (5 min) | Tenant | Tenant configuration cache |
| `mcp:tenant:{orgId}:quotas` | 300s (5 min) | Tenant | Quota limits and current usage |
| `mcp:rbac:{userId}:{orgId}` | 900s (15 min) | RBAC | Computed permission set |
| `mcp:rate:api:{orgId}:{endpoint}` | 60s | Rate Limit | API rate limit sliding window (sorted set) |
| `mcp:rate:login:{email}` | 900s (15 min) | Auth | Login attempt counter |
| `mcp:rate:register:{ip}` | 3600s (1h) | Auth | Registration attempt counter |
| `mcp:feature:{orgId}:{flagKey}` | 60s | Feature | Feature flag cache |
| `mcp:feature:global:{flagKey}` | 60s | Feature | Global feature flag cache |
| `mcp:ipblock:{orgId}` | 300s (5 min) | IP Allow | Serialized IP allowlist for org |
| `mcp:search:{queryHash}` | 30s | Search | Search result cache |
| `mcp:user:{userId}:profile` | 300s (5 min) | User | User profile cache |
| `mcp:lock:{resource}` | 30s | Distributed Lock | Lock ownership (SET NX EX) |
| `mcp:bruteforce:{ip}` | 3600s (1h) | Security | Brute-force tracking counter |
| `mcp:webhook:dedup:{eventId}` | 86400s (24h) | Webhook | Idempotency key for deduplication |
| `mcp:audit:{orgId}:chain` | ∞ (persistent) | Audit | Hash chain for tamper detection |

### Key Naming Rules

1. **Always use the `RedisService.key()` method** — never construct keys manually with string concatenation
2. **All keys start with the global prefix** (`mcp` by default) — this allows multiple environments on the same Redis instance
3. **Use `:` as separator** — standard Redis convention, enables `SCAN` pattern matching
4. **No spaces, no special characters** — only lowercase alphanumeric, `:`, and `-`
5. **IDs are UUIDs** — always the full UUID, never truncated
6. **Persistent keys (no TTL) are exceptions** — only audit hash chains. Everything else MUST have a TTL.

### TTL Tiers

| Tier | TTL | Use Case |
|------|-----|----------|
| **Hot** | 30-60s | Search results, rate limit windows, feature flags |
| **Warm** | 300s (5 min) | Tenant config, user profiles, IP allowlists |
| **Session** | 900s (15 min) | Session data, RBAC permissions |
| **Extended** | 3600-86400s | Login counters, webhook dedup, brute-force tracking |
| **Persistent** | None | Audit hash chains (rare — must be explicitly justified) |

---

## 15. Failure Mode Policy

### When Redis Goes Down

Redis is a single point of failure for multiple system features. The failure mode policy defines what happens to each dependent module when Redis is unavailable:

```
┌───────────────────────┬──────────────┬────────────────────────────────────────┐
│ Module                │ Policy       │ Behavior When Redis Is Down            │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Auth / Session        │ FAIL-CLOSED  │ Reject requests. Cannot verify tokens  │
│                       │              │ without session cache → 503.           │
│                       │              │ JWT verification (JWKS) still works    │
│                       │              │ but session revocation is unsafe.      │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ RBAC Permission Cache │ FAIL-OPEN    │ Query PostgreSQL directly for          │
│                       │              │ permissions. Slower (20ms vs 1ms)      │
│                       │              │ but correct. Log degraded state.       │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Rate Limiting         │ FAIL-OPEN    │ Fall back to in-memory Map per pod.    │
│                       │              │ Rate limits are per-pod, not global.   │
│                       │              │ Better than blocking all requests.     │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Tenant Config Cache   │ FAIL-OPEN    │ Query PostgreSQL directly.             │
│                       │              │ Higher DB load but correct behavior.   │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ BullMQ (Job Queues)   │ FAIL-CLOSED  │ Jobs cannot be enqueued or processed.  │
│                       │              │ API returns 503 for async operations.  │
│                       │              │ Jobs are replayed when Redis returns.  │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Pub/Sub               │ FAIL-OPEN    │ Cache invalidation delayed.            │
│                       │              │ SSE notifications delayed.             │
│                       │              │ Stale data up to TTL expiry.           │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Search Query Cache    │ FAIL-OPEN    │ Every search hits PostgreSQL.          │
│                       │              │ Slower but correct.                    │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ IP Allowlist Cache    │ FAIL-OPEN    │ Query PostgreSQL for every request.    │
│                       │              │ Security is not degraded.              │
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Webhook Dedup         │ FAIL-OPEN    │ Process webhooks without dedup check.  │
│                       │              │ Risk: duplicate processing. Acceptable │
│                       │              │ because Stripe webhooks are idempotent.│
├───────────────────────┼──────────────┼────────────────────────────────────────┤
│ Brute-Force Tracking  │ FAIL-OPEN    │ No tracking. Log that tracking is off. │
│                       │              │ Short-term acceptable; alert ops.      │
└───────────────────────┴──────────────┴────────────────────────────────────────┘
```

### Implementation Pattern

```typescript
// FAIL-OPEN pattern: try Redis, fall back to database
async getPermissions(userId: string, orgId: string): Promise<Permission[]> {
  try {
    const cached = await this.cacheService.get<Permission[]>(
      `${userId}:${orgId}`,
      CacheNamespace.RBAC_PERMISSION,
    );
    if (cached) return cached;
  } catch {
    // Redis down — fall through to database
    this.logger.warn('Redis unavailable — falling back to database for permissions');
  }

  // Database fallback (always works if DB is up)
  const permissions = await this.prisma.membership.findUnique({
    where: { userId_organizationId: { userId, organizationId: orgId } },
    include: { role: { include: { permissions: true } } },
  });

  // Try to cache (best effort — don't fail if Redis is still down)
  try {
    await this.cacheService.set(
      `${userId}:${orgId}`,
      permissions,
      { ttlSeconds: 900, namespace: CacheNamespace.RBAC_PERMISSION },
    );
  } catch {
    // silent — Redis is still down, that's fine
  }

  return permissions;
}

// FAIL-CLOSED pattern: reject if Redis is unavailable
async validateSession(sessionId: string): Promise<Session> {
  const session = await this.cacheService.get<Session>(
    sessionId,
    CacheNamespace.SESSION,
  );

  if (!session) {
    // Could be cache miss OR Redis down — check database
    const dbSession = await this.prisma.session.findUnique({
      where: { id: sessionId, revokedAt: null },
    });

    if (!dbSession) {
      throw new UnauthorizedException('Session not found or revoked');
    }

    // Try to re-cache
    try {
      await this.cacheService.set(sessionId, dbSession, {
        ttlSeconds: 900,
        namespace: CacheNamespace.SESSION,
      });
    } catch {
      // Redis down — session is valid but not cached
      // This is acceptable but log it
      this.logger.warn('Session validated from DB — Redis unavailable for caching');
    }

    return dbSession;
  }

  return session;
}
```

### Health Endpoint Reporting

When Redis is down, the `/health/ready` endpoint returns `degraded` (not `unhealthy`), because the application can still serve many requests:

```json
{
  "status": "degraded",
  "checks": {
    "database": true,
    "redis": false
  },
  "degraded_features": [
    "rate_limiting",
    "job_queues",
    "cache_performance"
  ]
}
```

---

## 16. Memory Architecture

### Memory Budget

```
┌─────────────────────────────────┬────────────┬──────────────┬─────────────┐
│ Category                        │ Per-Item   │ Max Items    │ Estimated   │
├─────────────────────────────────┼────────────┼──────────────┼─────────────┤
│ Session cache                   │ ~500 B     │ 10,000       │ ~5 MB       │
│ Refresh token index             │ ~100 B     │ 10,000       │ ~1 MB       │
│ RBAC permission cache           │ ~1 KB      │ 5,000        │ ~5 MB       │
│ Tenant config cache             │ ~2 KB      │ 1,000        │ ~2 MB       │
│ Tenant quota cache              │ ~500 B     │ 1,000        │ ~0.5 MB     │
│ Feature flag cache              │ ~200 B     │ 5,000        │ ~1 MB       │
│ Rate limit sorted sets          │ ~100 B     │ 50,000       │ ~5 MB       │
│ IP allowlist cache              │ ~2 KB      │ 1,000        │ ~2 MB       │
│ Search query cache              │ ~5 KB      │ 10,000       │ ~50 MB      │
│ User profile cache              │ ~1 KB      │ 10,000       │ ~10 MB      │
│ Webhook dedup keys              │ ~64 B      │ 100,000      │ ~6 MB       │
│ Brute-force tracking            │ ~100 B     │ 10,000       │ ~1 MB       │
│ Distributed locks               │ ~64 B      │ 100          │ ~0.01 MB    │
│ Audit hash chains               │ ~128 B     │ 1,000        │ ~0.1 MB     │
├─────────────────────────────────┼────────────┼──────────────┼─────────────┤
│ Application keys subtotal       │            │              │ ~88 MB      │
├─────────────────────────────────┼────────────┼──────────────┼─────────────┤
│ BullMQ overhead (21 queues)     │            │              │ ~15 MB      │
│ BullMQ job data (in-flight)     │ ~2 KB      │ 5,000        │ ~10 MB      │
│ Redis internal overhead         │            │              │ ~10 MB      │
├─────────────────────────────────┼────────────┼──────────────┼─────────────┤
│ TOTAL ESTIMATED                 │            │              │ ~123 MB     │
│ maxmemory setting               │            │              │ 256 MB      │
│ Headroom                        │            │              │ ~133 MB     │
└─────────────────────────────────┴────────────┴──────────────┴─────────────┘
```

### Eviction Policy: `allkeys-lru`

**Why `allkeys-lru`** over `volatile-lru`:
- `volatile-lru` only evicts keys with TTL set. If a key without TTL exists (bug or audit hash chain), and memory is full, Redis returns OOM errors.
- `allkeys-lru` evicts the least-recently-used key regardless of TTL. This is safer — memory never fills to the point of refusal.
- With our TTL hygiene (Section 14), almost all keys have TTL, so `allkeys-lru` behaves like `volatile-lru` in practice, with a safety net for edge cases.

### Scaling Triggers

| Threshold | Action |
|-----------|--------|
| `used_memory > 75% of maxmemory` | Alert — investigate key growth |
| `used_memory > 90% of maxmemory` | Warning — reduce TTLs or increase maxmemory |
| `evicted_keys > 100/minute` | Critical — memory pressure is too high, scale up |
| `keyspace_misses / (hits+misses) > 20%` | Investigate — cache is not effective |

---

## 17. Lua Scripts — Atomic Operations

### Script 1: Sliding Window Rate Limiter

Used by: API Gateway rate limiting, auth login throttling, brute-force prevention.

```lua
-- sliding_window_rate_limit.lua
-- Implements a sliding window rate limiter using a sorted set.
--
-- KEYS[1] = rate limit key (e.g., "mcp:rate:api:org_123:/api/tools")
-- ARGV[1] = window size in milliseconds (e.g., 60000 for 1 minute)
-- ARGV[2] = maximum allowed requests in the window
-- ARGV[3] = current timestamp in milliseconds
-- ARGV[4] = unique request ID (UUID)
--
-- Returns: { allowed (0 or 1), current_count, ttl_ms }

local key = KEYS[1]
local window_ms = tonumber(ARGV[1])
local max_requests = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local request_id = ARGV[4]

-- Remove expired entries outside the window
local window_start = now_ms - window_ms
redis.call('ZREMRANGEBYSCORE', key, '-inf', window_start)

-- Count current entries in the window
local current_count = redis.call('ZCARD', key)

if current_count < max_requests then
  -- Under limit: add the new request
  redis.call('ZADD', key, now_ms, request_id)
  -- Set expiry on the key to auto-cleanup (window size + 1 second buffer)
  redis.call('PEXPIRE', key, window_ms + 1000)
  return { 1, current_count + 1, 0 }
else
  -- Over limit: find when the oldest entry expires
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry_after_ms = 0
  if #oldest >= 2 then
    retry_after_ms = tonumber(oldest[2]) + window_ms - now_ms
  end
  return { 0, current_count, retry_after_ms }
end
```

### Registering Lua Scripts in RedisService

```typescript
// Add to src/redis/redis.service.ts

export interface RateLimitResult {
  allowed: boolean;
  currentCount: number;
  retryAfterMs: number;
}

// Lua scripts as string constants
const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local window_ms = tonumber(ARGV[1])
local max_requests = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local request_id = ARGV[4]
local window_start = now_ms - window_ms
redis.call('ZREMRANGEBYSCORE', key, '-inf', window_start)
local current_count = redis.call('ZCARD', key)
if current_count < max_requests then
  redis.call('ZADD', key, now_ms, request_id)
  redis.call('PEXPIRE', key, window_ms + 1000)
  return { 1, current_count + 1, 0 }
else
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry_after_ms = 0
  if #oldest >= 2 then
    retry_after_ms = tonumber(oldest[2]) + window_ms - now_ms
  end
  return { 0, current_count, retry_after_ms }
end
`;

const LOCK_ACQUIRE_SCRIPT = `
local key = KEYS[1]
local value = ARGV[1]
local ttl = tonumber(ARGV[2])
local result = redis.call('SET', key, value, 'NX', 'EX', ttl)
if result then
  return 1
else
  return 0
end
`;

const LOCK_RELEASE_SCRIPT = `
local key = KEYS[1]
local value = ARGV[1]
if redis.call('GET', key) == value then
  return redis.call('DEL', key)
else
  return 0
end
`;

// Add these methods to RedisService class:

/**
 * Sliding window rate limiter.
 * Returns whether the request is allowed and the current count.
 */
async checkRateLimit(
  key: string,
  windowMs: number,
  maxRequests: number,
): Promise<RateLimitResult> {
  const now = Date.now();
  const requestId = `${now}:${Math.random().toString(36).slice(2, 10)}`;

  try {
    const result = (await this.redis.eval(
      SLIDING_WINDOW_SCRIPT,
      1,
      key,
      String(windowMs),
      String(maxRequests),
      String(now),
      requestId,
    )) as [number, number, number];

    return {
      allowed: result[0] === 1,
      currentCount: result[1],
      retryAfterMs: result[2],
    };
  } catch (err) {
    this.logger.error(`Rate limit check failed: ${(err as Error).message}`);
    // FAIL-OPEN: allow the request if Redis is down
    return { allowed: true, currentCount: 0, retryAfterMs: 0 };
  }
}

/**
 * Acquire a distributed lock.
 * @param resource The resource to lock (e.g., "tenant-provision:org_123")
 * @param ttlSeconds Lock expiry (auto-release safety net)
 * @returns Lock value (UUID) if acquired, null if already locked
 */
async acquireLock(resource: string, ttlSeconds = 30): Promise<string | null> {
  const lockKey = this.key('lock', resource);
  const lockValue = crypto.randomUUID();

  try {
    const result = (await this.redis.eval(
      LOCK_ACQUIRE_SCRIPT,
      1,
      lockKey,
      lockValue,
      String(ttlSeconds),
    )) as number;

    return result === 1 ? lockValue : null;
  } catch (err) {
    this.logger.error(`Lock acquire failed for ${resource}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Release a distributed lock.
 * Only releases if the lock value matches (prevents releasing someone else's lock).
 */
async releaseLock(resource: string, lockValue: string): Promise<boolean> {
  const lockKey = this.key('lock', resource);

  try {
    const result = (await this.redis.eval(
      LOCK_RELEASE_SCRIPT,
      1,
      lockKey,
      lockValue,
    )) as number;

    return result === 1;
  } catch (err) {
    this.logger.error(`Lock release failed for ${resource}: ${(err as Error).message}`);
    return false;
  }
}
```

### Script 2: Distributed Lock (Acquire + Release)

The lock scripts above use the safe pattern:
- **Acquire**: `SET key value NX EX ttl` — only sets if key doesn't exist, with automatic expiry
- **Release**: Check-and-delete via Lua — atomically verifies the lock value matches before deleting

This prevents the classic bug where:
1. Process A acquires lock
2. Process A stalls (GC, network)
3. Lock expires
4. Process B acquires lock
5. Process A resumes and deletes Process B's lock ← BUG

The Lua release script ensures Process A can only delete its own lock (matching value).

---

## 18. Integration with Existing Modules

### File: `src/app.module.ts` — Updated

```typescript
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { BackendServicesModule } from './backend-services/backend-services.module';
import { CorrelationIdMiddleware } from './common/correlation-id/correlation-id.middleware';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { McpRuntimeModule } from './mcp-runtime/mcp-runtime.module';
import { ToolsModule } from './tools/tools.module';
import { SchemaModule } from './schema/schema.module';
import { AuditModule } from './audit/audit.module';
import { ObservabilityModule } from './observability/observability.module';
import { PrivacyModule } from './privacy/privacy.module';
import { RedisModule } from './redis/redis.module';             // ← ADD
import { QueueModule } from './queue/queue.module';              // ← ADD

@Module({
  imports: [
    RedisModule,                    // ← ADD (must be before modules that use it)
    QueueModule.register(),         // ← ADD (must be after RedisModule)
    AuthModule,
    DatabaseModule,
    HealthModule,
    McpRuntimeModule,
    BackendServicesModule,
    ToolsModule,
    SchemaModule,
    AuditModule,
    ObservabilityModule,
    PrivacyModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*');
  }
}
```

### File: `src/main.ts` — No Changes Required

Redis connects via the NestJS module lifecycle (`onModuleInit` → connection). No changes to `main.ts` are needed for basic Redis integration. The Bull Board dashboard middleware (Section 12) is added later.

### File: `src/observability/metrics.ts` — Add Redis Metrics

```typescript
// Add these metric definitions:

import { Counter, Gauge } from 'prom-client';

export const redisConnectionStatus = new Gauge({
  name: 'mcp_redis_connection_status',
  help: 'Redis connection status (1=connected, 0=disconnected)',
  labelNames: ['connection_name'] as const,
});

export const redisReconnectionsTotal = new Counter({
  name: 'mcp_redis_reconnections_total',
  help: 'Total Redis reconnection attempts',
  labelNames: ['connection_name'] as const,
});

export const redisCommandDurationSeconds = new Histogram({
  name: 'mcp_redis_command_duration_seconds',
  help: 'Redis command execution duration',
  labelNames: ['command'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25],
});

export const cacheHitsTotal = new Counter({
  name: 'mcp_cache_hits_total',
  help: 'Total cache hits',
  labelNames: ['namespace'] as const,
});

export const cacheMissesTotal = new Counter({
  name: 'mcp_cache_misses_total',
  help: 'Total cache misses',
  labelNames: ['namespace'] as const,
});

export const cacheStampedesAvoided = new Counter({
  name: 'mcp_cache_stampedes_avoided_total',
  help: 'Total cache stampede avoidances via singleflight',
  labelNames: ['namespace'] as const,
});
```

### File: `src/health/health.controller.ts` — Add Redis Check

```typescript
import { Controller, Get } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

@Controller('health')
export class HealthController {
  constructor(private readonly redis: RedisService) {}

  @Get('live')
  liveness(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  async readiness(): Promise<{
    status: string;
    checks: Record<string, boolean>;
  }> {
    const redisOk = await this.redis.ping();

    return {
      status: redisOk ? 'ok' : 'degraded',
      checks: {
        redis: redisOk,
      },
    };
  }
}
```

The `HealthModule` needs to import nothing extra — `RedisModule` is `@Global`, so `RedisService` is available everywhere.

---

## 19. Docker Compose Full Update

### Complete Updated `compose.yaml`

```yaml
services:
  mcp-postgres:
    image: postgres:17
    restart: unless-stopped
    environment:
      POSTGRES_DB: mcp_registry
      POSTGRES_USER: mcp_user
      POSTGRES_PASSWORD: ${MCP_DB_PASSWORD:?Set MCP_DB_PASSWORD in .env}
    ports:
      - "127.0.0.1:${POSTGRES_PORT:-4006}:5432"
    volumes:
      - mcp-postgres-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U mcp_user -d mcp_registry"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks: [mcp-private]

  mcp-redis:
    image: redis:7.4-bookworm
    restart: unless-stopped
    command:
      - redis-server
      - --requirepass
      - ${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}
      - --maxmemory
      - "256mb"
      - --maxmemory-policy
      - allkeys-lru
      - --save
      - "900 1"
      - --save
      - "300 10"
      - --save
      - "60 10000"
      - --appendonly
      - "yes"
      - --appendfsync
      - everysec
      - --databases
      - "4"
      - --slowlog-log-slower-than
      - "10000"
      - --slowlog-max-len
      - "128"
      - --latency-monitor-threshold
      - "100"
    ports:
      - "127.0.0.1:${REDIS_PORT:-6379}:6379"
    volumes:
      - mcp-redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD}", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 5s
    networks: [mcp-private]

  mcp-backend:
    build: .
    environment:
      NODE_ENV: ${NODE_ENV:-development}
      PORT: "3005"
      DATABASE_URL: postgresql://mcp_user:${MCP_DB_PASSWORD}@mcp-postgres:5432/mcp_registry?schema=public
      LOG_LEVEL: info
      DEBUG_BACKEND_REQUESTS: ${DEBUG_BACKEND_REQUESTS:-true}
      CORS_ORIGINS: ${CORS_ORIGINS:-http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174}
      JWT_ISSUER: ${JWT_ISSUER:?Set JWT_ISSUER in .env}
      JWT_AUDIENCE: ${JWT_AUDIENCE:?Set JWT_AUDIENCE in .env}
      JWT_JWKS_URI: ${JWT_JWKS_URI:?Set JWT_JWKS_URI in .env}
      REDIS_HOST: mcp-redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD:?Set REDIS_PASSWORD in .env}
      REDIS_CACHE_DB: "0"
      REDIS_QUEUE_DB: "1"
      REDIS_TLS_ENABLED: "false"
    depends_on:
      mcp-postgres:
        condition: service_healthy
      mcp-redis:
        condition: service_healthy
    ports:
      - "127.0.0.1:${MCP_HOST_PORT:-4001}:3005"
    networks: [mcp-private]

  redis-exporter:
    image: oliver006/redis_exporter:v1.63.0
    restart: unless-stopped
    environment:
      REDIS_ADDR: redis://mcp-redis:6379
      REDIS_PASSWORD: ${REDIS_PASSWORD}
    ports:
      - "127.0.0.1:9121:9121"
    depends_on:
      mcp-redis:
        condition: service_healthy
    networks: [mcp-private]

  prometheus:
    image: prom/prometheus:v2.55.1
    restart: unless-stopped
    command:
      - --config.file=/etc/prometheus/prometheus.yml
      - --storage.tsdb.path=/prometheus
      - --storage.tsdb.retention.time=15d
    volumes:
      - ./monitoring/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - prometheus-data:/prometheus
    ports:
      - "127.0.0.1:${PROMETHEUS_PORT:-4004}:9090"
    extra_hosts:
      - "host.docker.internal:host-gateway"
    depends_on:
      mcp-backend:
        condition: service_started
      redis-exporter:
        condition: service_started
    networks: [mcp-private]

  loki:
    image: grafana/loki:3.0.0
    restart: unless-stopped
    command: -config.file=/etc/loki/loki-config.yml
    volumes:
      - ./monitoring/loki/loki-config.yml:/etc/loki/loki-config.yml:ro
      - loki-data:/loki
    ports:
      - "127.0.0.1:${LOKI_PORT:-4007}:3100"
    networks: [mcp-private]

  promtail:
    image: grafana/promtail:3.0.0
    restart: unless-stopped
    command: -config.file=/etc/promtail/promtail-config.yml
    volumes:
      - ./monitoring/promtail/promtail-config.yml:/etc/promtail/promtail-config.yml:ro
      - ../.run/logs:/var/log/project:ro
      - /var/run/docker.sock:/var/run/docker.sock:ro
    depends_on:
      loki:
        condition: service_started
    networks: [mcp-private]

  grafana:
    image: grafana/grafana:11.3.0
    restart: unless-stopped
    environment:
      GF_SECURITY_ADMIN_USER: ${GRAFANA_ADMIN_USER:-admin}
      GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_ADMIN_PASSWORD:-admin}
      GF_USERS_ALLOW_SIGN_UP: "false"
    volumes:
      - grafana-data:/var/lib/grafana
      - ./monitoring/grafana/provisioning:/etc/grafana/provisioning:ro
      - ./monitoring/grafana/dashboards:/var/lib/grafana/dashboards:ro
    ports:
      - "127.0.0.1:${GRAFANA_PORT:-4003}:3000"
    depends_on:
      prometheus:
        condition: service_started
      loki:
        condition: service_started
    networks: [mcp-private]

networks:
  mcp-private:

volumes:
  mcp-postgres-data:
  mcp-redis-data:
  prometheus-data:
  grafana-data:
  loki-data:
```

### Service Count: 6 → 8

| Service | Status |
|---------|--------|
| mcp-postgres | Existing |
| mcp-redis | **NEW** |
| mcp-backend | Updated (new env vars + Redis dependency) |
| redis-exporter | **NEW** |
| prometheus | Updated (depends_on redis-exporter) |
| loki | Existing |
| promtail | Existing |
| grafana | Existing |

---

## 20. Monitoring Redis

### Prometheus Scrape Config Update

Add to `monitoring/prometheus/prometheus.yml`:

```yaml
scrape_configs:
  # ... existing scrape configs ...

  - job_name: 'redis'
    static_configs:
      - targets: ['redis-exporter:9121']
    scrape_interval: 15s
```

### Key Metrics from redis_exporter

| Metric | Type | Alert Threshold | Description |
|--------|------|-----------------|-------------|
| `redis_up` | Gauge | `== 0` → Critical | Redis is reachable |
| `redis_connected_clients` | Gauge | `> 500` → Warning | Current client connections |
| `redis_used_memory_bytes` | Gauge | `> 0.9 * maxmemory` → Critical | Memory usage |
| `redis_used_memory_rss_bytes` | Gauge | `> 2x used_memory` → Warning | RSS vs logical (fragmentation) |
| `redis_mem_fragmentation_ratio` | Gauge | `> 1.5` → Warning | Memory fragmentation |
| `redis_keyspace_hits_total` | Counter | — | Cache hits |
| `redis_keyspace_misses_total` | Counter | `miss_rate > 20%` → Warning | Cache misses |
| `redis_evicted_keys_total` | Counter | `> 100/min` → Critical | Keys evicted due to memory pressure |
| `redis_commands_processed_total` | Counter | — | Total commands processed |
| `redis_commands_duration_seconds_total` | Counter | — | Total command execution time |
| `redis_rejected_connections_total` | Counter | `> 0` → Warning | Connection rejections |
| `redis_connected_slaves` | Gauge | `== 0` (if replicas expected) | Replica count |
| `redis_slowlog_length` | Gauge | `> 50` → Warning | Commands in slow log |

### Application-Level Metrics

In addition to redis_exporter metrics, the application tracks:

```
mcp_redis_connection_status{connection_name="cache|queue|pubsub"}  → 1 or 0
mcp_redis_reconnections_total{connection_name="cache|queue|pubsub"} → counter
mcp_redis_command_duration_seconds{command="get|set|del|eval"}     → histogram
mcp_cache_hits_total{namespace="session|rbac|tenant|..."}          → counter
mcp_cache_misses_total{namespace="session|rbac|tenant|..."}        → counter
mcp_cache_stampedes_avoided_total{namespace="..."}                 → counter
mcp_bullmq_active_jobs{queue="email|webhook|..."}                  → gauge
mcp_bullmq_waiting_jobs{queue="email|webhook|..."}                 → gauge
mcp_bullmq_completed_total{queue="email|webhook|..."}              → counter
mcp_bullmq_failed_total{queue="email|webhook|..."}                 → counter
```

### Grafana Dashboard

Create `monitoring/grafana/dashboards/redis.json` with panels for:

1. **Redis Overview** — Connection count, memory usage, commands/sec, hit rate
2. **Memory** — used_memory vs maxmemory, fragmentation ratio, evicted keys
3. **Performance** — Latency percentiles, slow log entries, commands/sec by type
4. **Cache Effectiveness** — Hit rate (hits / (hits + misses)), stampede avoidance count
5. **BullMQ** — Active/waiting/completed/failed by queue, processing rate
6. **Connections** — Connected clients, rejected connections, reconnection events

---

## 21. Redis Security

### Authentication

```
Development:
  REDIS_PASSWORD=dev-redis-password-change-me    # In .env (gitignored)
  --requirepass flag in compose.yaml              # Forces AUTH on every connection

Production:
  REDIS_PASSWORD from secrets manager (AWS Secrets Manager / K8s external-secrets)
  ACL users with least-privilege commands
  Default user disabled
```

### Network Isolation

```
Development (Docker Compose):
  - Redis binds to mcp-private Docker network ONLY
  - Port 6379 exposed to 127.0.0.1 only (not 0.0.0.0)
  - No external access possible

Production (Kubernetes):
  - Redis runs as a StatefulSet with NetworkPolicy
  - Only mcp-backend pods can reach port 6379
  - No Ingress or LoadBalancer for Redis
  - TLS enabled (--tls-port 6379 --tls-cert-file --tls-key-file)
```

### Production ACL Configuration

```
# redis-acl.conf (production only)

# Disable default user
user default off

# Application user: limited to safe commands
user mcp_app on >${REDIS_PASSWORD} ~mcp:* &* +@read +@write +@set +@sortedset +@hash +@list +@string +@pubsub +@scripting +ping +info +scan +hscan +sscan +zscan -keys -flushall -flushdb -config -debug -shutdown -bgsave -bgrewriteaof -slaveof -replicaof

# Admin user: full access (for redis-cli, maintenance)
user mcp_admin on >${REDIS_ADMIN_PASSWORD} ~* &* +@all
```

### What NOT to Do

- **Never use `KEYS *` in application code** — O(N), blocks Redis. Use `SCAN` instead.
- **Never store secrets as Redis values** — Redis data is not encrypted at rest (unless using Redis Enterprise). Session data should contain only claims, never passwords.
- **Never expose Redis port to the internet** — Redis has no built-in TLS by default, and AUTH alone is not sufficient security.
- **Never use `FLUSHALL`/`FLUSHDB` in application code** — reserved for admin tools only.

---

## 22. Graceful Shutdown

### Shutdown Order

```
Application receives SIGTERM
    │
    ▼
1. Stop accepting new HTTP requests (NestJS default)
    │
    ▼
2. BullMQ workers: stop picking new jobs
    │
    ▼
3. Wait for active BullMQ jobs (30s timeout)
    │  ┌─ Active jobs complete naturally
    │  └─ After 30s: force-close (jobs will retry on restart)
    │
    ▼
4. Close Pub/Sub subscriber (unsubscribe all channels)
    │
    ▼
5. Close Pub/Sub publisher duplicate connection
    │
    ▼
6. Close BullMQ/Queue Redis connection (QUIT)
    │
    ▼
7. Close Cache Redis connection (QUIT)
    │
    ▼
8. Close Prisma database connection
    │
    ▼
Application exits
```

### Implementation

The `RedisModule.onModuleDestroy()` (Section 7) handles steps 4-7. BullMQ worker shutdown is handled by each processor's `onModuleDestroy()`:

```typescript
// In each processor (e.g., EmailProcessor)
async onModuleDestroy(): Promise<void> {
  if (this.worker) {
    // Stop picking new jobs
    await this.worker.pause();

    // Wait for active jobs to complete (30s timeout)
    try {
      await Promise.race([
        this.worker.close(),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('Worker close timeout')), 30_000),
        ),
      ]);
    } catch {
      // Force close after timeout — active jobs will be retried on restart
      await this.worker.close(true);
    }
  }
}
```

### NestJS Shutdown Hook Order

NestJS calls `onModuleDestroy()` in reverse import order. Since `RedisModule` is imported first in `AppModule`, it is destroyed last — which is correct: processors close their workers first, then the underlying Redis connections close.

```
Destroy order:
  1. PrivacyModule
  2. ObservabilityModule
  3. AuditModule
  4. SchemaModule
  5. ToolsModule
  6. BackendServicesModule
  7. McpRuntimeModule
  8. HealthModule
  9. DatabaseModule      ← Prisma disconnects
  10. AuthModule
  11. QueueModule        ← BullMQ queues close
  12. RedisModule        ← Redis connections close (last)
```

---

## 23. Testing Infrastructure

### Unit Tests with ioredis-mock

```typescript
// test/helpers/redis-test.module.ts

import { Module, Global } from '@nestjs/common';
import RedisMock from 'ioredis-mock';
import { REDIS_CACHE, REDIS_QUEUE, REDIS_PUBSUB } from '../../src/redis/redis.module';
import { RedisService } from '../../src/redis/redis.service';
import { CacheService } from '../../src/redis/cache.service';
import { PubSubService } from '../../src/redis/pubsub.service';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CACHE,
      useFactory: () => new RedisMock(),
    },
    {
      provide: REDIS_QUEUE,
      useFactory: () => new RedisMock(),
    },
    {
      provide: REDIS_PUBSUB,
      useFactory: () => new RedisMock(),
    },
    RedisService,
    CacheService,
    PubSubService,
  ],
  exports: [REDIS_CACHE, REDIS_QUEUE, REDIS_PUBSUB, RedisService, CacheService, PubSubService],
})
export class RedisTestModule {}
```

### Usage in Tests

```typescript
import { Test, TestingModule } from '@nestjs/testing';
import { RedisTestModule } from '../helpers/redis-test.module';
import { CacheService, CacheNamespace } from '../../src/redis/cache.service';

describe('CacheService', () => {
  let cacheService: CacheService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [RedisTestModule],
    }).compile();

    cacheService = module.get<CacheService>(CacheService);
  });

  it('should cache and retrieve a value', async () => {
    await cacheService.set('test-key', { name: 'test' }, {
      ttlSeconds: 60,
      namespace: CacheNamespace.GENERAL,
    });

    const result = await cacheService.get<{ name: string }>('test-key', CacheNamespace.GENERAL);
    expect(result).toEqual({ name: 'test' });
  });

  it('should return null for missing keys', async () => {
    const result = await cacheService.get('nonexistent', CacheNamespace.GENERAL);
    expect(result).toBeNull();
  });

  it('should execute factory on cache miss (getOrSet)', async () => {
    const factory = jest.fn().mockResolvedValue({ name: 'from-factory' });

    const result = await cacheService.getOrSet(
      'factory-key',
      { ttlSeconds: 60, namespace: CacheNamespace.GENERAL },
      factory,
    );

    expect(result).toEqual({ name: 'from-factory' });
    expect(factory).toHaveBeenCalledTimes(1);

    // Second call should hit cache
    const cached = await cacheService.getOrSet(
      'factory-key',
      { ttlSeconds: 60, namespace: CacheNamespace.GENERAL },
      factory,
    );

    expect(cached).toEqual({ name: 'from-factory' });
    expect(factory).toHaveBeenCalledTimes(1); // Not called again
  });

  it('should invalidate keys by pattern', async () => {
    await cacheService.set('org_1:config', { a: 1 }, {
      ttlSeconds: 60,
      namespace: CacheNamespace.TENANT_CONFIG,
    });
    await cacheService.set('org_1:quotas', { b: 2 }, {
      ttlSeconds: 60,
      namespace: CacheNamespace.TENANT_CONFIG,
    });

    await cacheService.invalidatePattern('org_1:*', CacheNamespace.TENANT_CONFIG);

    const config = await cacheService.get('org_1:config', CacheNamespace.TENANT_CONFIG);
    const quotas = await cacheService.get('org_1:quotas', CacheNamespace.TENANT_CONFIG);

    expect(config).toBeNull();
    expect(quotas).toBeNull();
  });
});
```

### BullMQ Test Utilities

```typescript
// test/helpers/queue-test.helpers.ts

import { Queue, Worker, Job } from 'bullmq';
import RedisMock from 'ioredis-mock';

export function createTestQueue(name: string): Queue {
  return new Queue(name, {
    connection: new RedisMock() as any,
  });
}

export async function waitForJobCompletion(
  queue: Queue,
  jobId: string,
  timeoutMs = 5000,
): Promise<Job | undefined> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const job = await queue.getJob(jobId);
    if (job && (await job.isCompleted())) return job;
    if (job && (await job.isFailed())) throw new Error(`Job ${jobId} failed: ${job.failedReason}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Job ${jobId} did not complete within ${timeoutMs}ms`);
}

export function createTestWorker(
  name: string,
  processor: (job: Job) => Promise<void>,
): Worker {
  return new Worker(name, processor, {
    connection: new RedisMock() as any,
    concurrency: 1,
  });
}
```

### Integration Tests with Real Redis (Docker)

For integration tests that need real Redis behavior (Lua scripts, pub/sub, BullMQ):

```typescript
// test/integration/redis.integration.spec.ts

import { Test, TestingModule } from '@nestjs/testing';
import { RedisModule } from '../../src/redis/redis.module';
import { RedisService } from '../../src/redis/redis.service';

describe('RedisService (integration)', () => {
  let redisService: RedisService;
  let module: TestingModule;

  beforeAll(async () => {
    // Requires Redis running on localhost:6379
    // In CI: use GitHub Actions services or docker-compose
    process.env.REDIS_HOST = 'localhost';
    process.env.REDIS_PORT = '6379';
    process.env.REDIS_PASSWORD = 'test-password';
    process.env.REDIS_CACHE_DB = '2'; // Use db2 for tests
    process.env.REDIS_QUEUE_DB = '3';
    process.env.REDIS_KEY_PREFIX = 'test';

    module = await Test.createTestingModule({
      imports: [RedisModule],
    }).compile();

    redisService = module.get<RedisService>(RedisService);
  });

  afterAll(async () => {
    // Clean up test keys
    const keys = await redisService.scan('test:*');
    if (keys.length > 0) await redisService.del(...keys);
    await module.close();
  });

  it('should execute sliding window rate limit Lua script', async () => {
    const key = redisService.key('rate', 'test-endpoint', '127.0.0.1');

    // First 5 requests should be allowed
    for (let i = 0; i < 5; i++) {
      const result = await redisService.checkRateLimit(key, 60000, 5);
      expect(result.allowed).toBe(true);
      expect(result.currentCount).toBe(i + 1);
    }

    // 6th request should be denied
    const denied = await redisService.checkRateLimit(key, 60000, 5);
    expect(denied.allowed).toBe(false);
    expect(denied.currentCount).toBe(5);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
  });

  it('should acquire and release distributed locks', async () => {
    const lockValue = await redisService.acquireLock('test-resource', 10);
    expect(lockValue).toBeTruthy();

    // Second acquire should fail
    const secondLock = await redisService.acquireLock('test-resource', 10);
    expect(secondLock).toBeNull();

    // Release should succeed with correct value
    const released = await redisService.releaseLock('test-resource', lockValue!);
    expect(released).toBe(true);

    // Now another acquire should succeed
    const thirdLock = await redisService.acquireLock('test-resource', 10);
    expect(thirdLock).toBeTruthy();

    await redisService.releaseLock('test-resource', thirdLock!);
  });
});
```

---

## 24. Migration Path — Existing Code Changes

### Step-by-Step Migration

This migration is **additive** — no existing functionality is removed or broken. Redis is a new capability layer.

```
Step 1: Update .env and .env.example
  Files: .env, .env.example
  Change: Add REDIS_* variables
  Risk: None — new variables, no existing code reads them yet

Step 2: Update compose.yaml
  Files: compose.yaml
  Change: Add mcp-redis service, redis-exporter, update mcp-backend
  Risk: Low — existing services unchanged, new services are additive
  Test: docker compose up -d → verify redis responds to PING

Step 3: Install npm packages
  Command: npm install ioredis@^5.4.1 bullmq@^5.25.0 @bull-board/*
  Risk: None — new packages, no code uses them yet
  Test: npm run build → verify no type errors

Step 4: Create src/redis/ directory and files
  Files: src/redis/redis.module.ts, redis.service.ts, cache.service.ts, pubsub.service.ts
  Risk: None — new files, not imported yet

Step 5: Create src/queue/ directory and files
  Files: src/queue/queue.module.ts, bull-board.module.ts
  Risk: None — new files, not imported yet

Step 6: Update environment.ts
  Files: src/config/environment.ts
  Change: Add redisSchema to zod validation
  Risk: Low — new env vars have defaults, won't break existing startup
  Test: npm run start:dev → verify startup with new validation

Step 7: Update app.module.ts
  Files: src/app.module.ts
  Change: Import RedisModule and QueueModule.register()
  Risk: Medium — this wires Redis into the application. If Redis is not running, startup will log connection errors but shouldn't crash (lazyConnect + reconnection strategy)
  Test: docker compose up → verify "Redis cache: ready" in logs

Step 8: Update health controller
  Files: src/health/health.controller.ts
  Change: Inject RedisService, add Redis to readiness check
  Risk: Low — adds redis check to /health/ready
  Test: curl localhost:4001/health/ready → verify redis: true

Step 9: Update observability metrics
  Files: src/observability/metrics.ts
  Change: Add Redis metric definitions
  Risk: None — new metrics, no existing metrics changed

Step 10: Update Prometheus scrape config
  Files: monitoring/prometheus/prometheus.yml
  Change: Add redis-exporter scrape target
  Risk: None — additive
  Test: localhost:4004 → verify redis metrics in Prometheus
```

### Rollback Plan

If Redis integration causes issues:

1. **Quick rollback**: Remove `RedisModule` and `QueueModule.register()` from `app.module.ts`. The app works exactly as before.
2. **Full rollback**: Revert the git commit. `docker compose down && docker compose up -d` to remove the Redis container.

No data migration is involved. No schema changes. No existing functionality depends on Redis. The rollback is clean.

---

## 25. Performance Benchmarks

### Expected Latency

| Operation | Expected Latency | Notes |
|-----------|-----------------|-------|
| `GET` (cache hit) | < 0.5ms | Single key, local network |
| `SET` with TTL | < 0.5ms | Single key, local network |
| `DEL` | < 0.5ms | Single key |
| Pipeline (10 commands) | < 2ms | Batched, single round-trip |
| `EVAL` (Lua rate limiter) | < 1ms | 4 Redis commands in one Lua script |
| `EVAL` (Lua lock acquire) | < 0.5ms | Single SET NX |
| `PUBLISH` | < 0.5ms | Async, doesn't wait for subscribers |
| BullMQ `add()` (enqueue) | < 3ms | Writes job to Redis |
| BullMQ job pickup (dequeue) | < 5ms | BRPOPLPUSH internally |
| `SCAN` (100 keys) | < 5ms | Cursor-based, non-blocking |
| `HGETALL` (20 fields) | < 1ms | Single key, all fields |

### Throughput Estimates

| Workload | Operations/sec | Notes |
|----------|---------------|-------|
| Cache reads | 50,000+ | Single Redis instance, pipeline-optimized |
| Cache writes | 30,000+ | Serialization overhead |
| Rate limit checks | 20,000+ | Lua script is O(log N) |
| BullMQ enqueue | 10,000+ | Depends on job data size |
| Pub/sub messages | 100,000+ | Redis handles pub/sub very efficiently |

### Connection Pool Sizing

```
Per-pod connections:
  Cache connection:  1 (ioredis handles pipelining internally)
  Queue connection:  1 base + 1 per worker (BullMQ duplicates for workers)
  Pub/Sub:           1 subscriber + 1 publisher duplicate
  
  Total per pod:     ~5-8 connections (depends on worker count)

At 10 pods:
  Total connections: ~50-80
  Redis maxclients:  10,000 (default)
  Headroom:          99%+
```

---

## 26. How This Unblocks Other Plans

### Dependency Unlock Map

```
THIS PLAN COMPLETES
    │
    ├─► Session/Token Plan (Section 4-8)
    │   UNLOCKED: Redis session cache, refresh token store, session revocation broadcast
    │   SPECIFIC: SessionService can now inject CacheService + PubSubService
    │
    ├─► RBAC Plan (Section 6-8)
    │   UNLOCKED: Permission caching with CacheService.getOrSet()
    │   SPECIFIC: RbacService can cache computed permissions with 15-min TTL
    │
    ├─► API Gateway / Rate Limiting Plan (Section 4-6)
    │   UNLOCKED: Sliding window rate limiter via Lua script
    │   SPECIFIC: RateLimitGuard can call RedisService.checkRateLimit()
    │
    ├─► Background Jobs Plan (ALL sections)
    │   UNLOCKED: Complete BullMQ infrastructure, 21 queue definitions, worker pattern
    │   SPECIFIC: QueueModule.register() provides all queue injection tokens
    │
    ├─► Email / Notification Plan (Section 4-8, 14-16)
    │   UNLOCKED: Email queue processor, SSE notification via pub/sub
    │   SPECIFIC: EmailProcessor + PubSubService.pushNotification()
    │
    ├─► Tenant Config Plan (Section 3-5)
    │   UNLOCKED: Feature flag cache, config cache, cross-pod config broadcast
    │   SPECIFIC: CacheNamespace.FEATURE_FLAG + PubSubChannel.TENANT_CONFIG_CHANGE
    │
    ├─► Search / Filtering Plan (Section 7-8)
    │   UNLOCKED: Query result caching
    │   SPECIFIC: CacheNamespace.SEARCH_QUERY with 30s TTL
    │
    ├─► Security Hardening Plan (Section 5-7)
    │   UNLOCKED: Brute-force tracking, IP-based rate limiting
    │   SPECIFIC: RedisService.incrWithExpiry() for brute-force counters
    │
    ├─► Webhook Inbound Plan (Section 5)
    │   UNLOCKED: Idempotency key storage for webhook deduplication
    │   SPECIFIC: RedisService.set() with NX + 24h TTL
    │
    ├─► Webhook Outbound Plan (Section 4-6)
    │   UNLOCKED: Delivery retry queue via BullMQ
    │   SPECIFIC: QueueName.WEBHOOK_DELIVERY
    │
    ├─► IP Allowlisting Plan (Section 3-4)
    │   UNLOCKED: Per-org IP allowlist cache
    │   SPECIFIC: CacheNamespace.IP_BLOCKLIST with 5-min TTL
    │
    ├─► Compliance / DSAR Plan (Section 6)
    │   UNLOCKED: DSAR export job queue
    │   SPECIFIC: QueueName.DSAR_EXPORT
    │
    ├─► Database Operations Plan (Section 8-10)
    │   UNLOCKED: Maintenance job scheduling
    │   SPECIFIC: QueueName.DB_MAINTENANCE with cron repeat
    │
    ├─► Observability Plan (Section 12-14)
    │   UNLOCKED: Redis metrics in Prometheus + Grafana
    │   SPECIFIC: redis_exporter + application Redis metrics
    │
    └─► Onboarding Plan (Section 5)
        UNLOCKED: Setup wizard task queue
        SPECIFIC: QueueName.ONBOARDING_TASKS
```

### What Remains Blocked After This Plan

- Multi-tenancy (needs Auth + Prisma RLS — separate plans)
- Stripe billing (needs Auth + Tenant models — separate plans)
- Email sending (needs Email provider + React Email templates — email plan)
- File storage (needs S3 + multer — file storage plan)

Redis is foundational infrastructure. After this plan, the platform can cache, queue, rate-limit, lock, and communicate across pods. Module-specific logic is built on top of this foundation.

---

## 27. Security Considerations

### Authentication & Access Control

| Control | Implementation | Status |
|---------|---------------|--------|
| Redis AUTH | `--requirepass` via `REDIS_PASSWORD` env var | Required (compose.yaml) |
| ACL (production) | Per-user command restrictions | Planned (redis-operations-plan.md) |
| Network isolation | Docker `mcp-private` network; port bound to `127.0.0.1` | Required (compose.yaml) |
| TLS | `REDIS_TLS_ENABLED=true` in production | Planned (not in dev compose) |
| Password rotation | Via Kubernetes external-secrets-operator | Planned (devops-deployment-pipeline-plan.md) |

### Data Security

| Concern | Mitigation |
|---------|-----------|
| Sensitive data in Redis | Session cache stores claims (userId, orgId, role), NOT passwords or tokens. Refresh tokens stored as hashes (argon2/sha256). |
| Redis persistence to disk | RDB + AOF contain all cached data. Production volume is encrypted at rest (EBS encryption / K8s PV encryption). |
| Memory inspection | In production, Redis memory is not shared. Docker container isolation prevents cross-process memory access. |
| Key enumeration | Application uses `SCAN` (not `KEYS`). Slowlog detects unexpected KEYS usage. ACL prevents non-admin from running `KEYS`. |

### Operational Security

| Rule | Enforcement |
|------|-------------|
| Never use `KEYS *` in app code | Code review + ESLint custom rule (flag `redis.keys()` calls) |
| Never `FLUSHALL`/`FLUSHDB` in app code | ACL restriction in production |
| Never expose Redis port externally | Docker compose: `127.0.0.1:6379`; K8s: no Service of type LoadBalancer |
| Rotate Redis password regularly | External-secrets-operator syncs from AWS Secrets Manager |
| Monitor for anomalous connections | Alert on `redis_connected_clients` spike |

---

## 28. Testing Strategy

### Test Pyramid

```
                    ┌──────────┐
                    │   E2E    │  Integration test with real Redis + BullMQ
                    │  (few)   │  docker-compose -f compose.test.yaml
                    ├──────────┤
                    │ Integr.  │  Real Redis for Lua scripts, pub/sub, locking
                    │ (medium) │  Testcontainers or CI Redis service
                    ├──────────┤
                    │  Unit    │  ioredis-mock for service logic
                    │ (many)   │  Fast, no external dependencies
                    └──────────┘
```

### Unit Test Coverage

| Component | Test Focus | Mock |
|-----------|-----------|------|
| `RedisService` | get/set/del, key prefixing, error handling | ioredis-mock |
| `CacheService` | getOrSet, invalidation, stampede protection, TTL | ioredis-mock via RedisService |
| `PubSubService` | publish, subscribe, handler routing | ioredis-mock |
| Rate limiter | Sliding window correctness, boundary conditions | ioredis-mock (limited Lua support) |
| Lock | Acquire/release, competing acquires | ioredis-mock |

### Integration Test Coverage

| Scenario | Real Redis Required | Why |
|----------|-------------------|-----|
| Lua script execution | Yes | ioredis-mock Lua support is incomplete |
| Pub/sub message delivery | Yes | ioredis-mock pub/sub is unreliable |
| BullMQ job processing | Yes | BullMQ requires real Redis |
| Concurrent lock contention | Yes | Timing-dependent behavior |
| Connection failure + reconnection | Yes | Need to kill/restart Redis |

### Failure Mode Tests

```typescript
// Test: Redis down → cache service fails open
it('should fall through to factory when Redis is down', async () => {
  // Disconnect Redis
  await redisConnection.disconnect();

  const factory = jest.fn().mockResolvedValue({ fallback: true });
  const result = await cacheService.getOrSet(
    'test-key',
    { ttlSeconds: 60, namespace: CacheNamespace.GENERAL },
    factory,
  );

  expect(result).toEqual({ fallback: true });
  expect(factory).toHaveBeenCalled();
});

// Test: Redis down → rate limiter fails open
it('should allow requests when Redis is down', async () => {
  await redisConnection.disconnect();

  const result = await redisService.checkRateLimit('test-key', 60000, 5);
  expect(result.allowed).toBe(true); // fail-open
});
```

### CI Configuration

```yaml
# .github/workflows/test.yml (excerpt)
services:
  redis:
    image: redis:7.4-bookworm
    options: >-
      --health-cmd "redis-cli ping"
      --health-interval 10s
      --health-timeout 5s
      --health-retries 5
    ports:
      - 6379:6379

env:
  REDIS_HOST: localhost
  REDIS_PORT: 6379
  REDIS_PASSWORD: ''
  REDIS_CACHE_DB: 2
  REDIS_QUEUE_DB: 3
```

---

## 29. Execution Order

### Phased Implementation Plan

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 1: Container & Packages                                    2 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Add mcp-redis service to compose.yaml                                    │
│ • Add REDIS_* env vars to .env and .env.example                           │
│ • npm install ioredis bullmq @bull-board/*                                │
│ • npm install --save-dev ioredis-mock                                      │
│ • docker compose up -d → verify Redis PING                                │
│ • Verify: npm run build succeeds                                           │
│                                                                            │
│ Deliverable: Redis container running, packages available                   │
│ Dependencies: None                                                         │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 2: RedisModule + RedisService                              8 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Create src/redis/ directory                                              │
│ • Implement redis.module.ts (3 connections, lifecycle, shutdown)           │
│ • Implement redis.service.ts (all operations: get/set/del/hash/sorted/    │
│   pipeline/scan/lua/health)                                                │
│ • Update environment.ts with Redis zod schema                             │
│ • Unit tests for RedisService with ioredis-mock                           │
│ • Verify: RedisService.ping() returns true                                │
│                                                                            │
│ Deliverable: Low-level Redis operations available via DI                   │
│ Dependencies: Phase 1                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 3: CacheService + Stampede Protection                      6 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Implement cache.service.ts (getOrSet, invalidate, warmMany, patterns)   │
│ • Implement singleflight stampede protection                              │
│ • Define CacheNamespace enum with all namespace constants                 │
│ • Unit tests: cache hit/miss, stampede avoidance, pattern invalidation    │
│ • Verify: concurrent getOrSet calls → single factory execution            │
│                                                                            │
│ Deliverable: High-level cache abstraction ready for all modules           │
│ Dependencies: Phase 2                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 4: BullMQ + QueueModule                                    6 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Create src/queue/ directory                                              │
│ • Implement queue.module.ts (connection factory, queue registration,       │
│   QueueName enum with all 21 queues, DEFAULT_JOB_OPTIONS)                 │
│ • Create worker creation pattern (example EmailProcessor)                  │
│ • Unit test: queue creation, job addition, worker creation                 │
│ • Verify: BullMQ connects to Redis db1                                    │
│                                                                            │
│ Deliverable: Job queue infrastructure ready for all processor modules     │
│ Dependencies: Phase 2                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 5: Pub/Sub Service                                         4 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Implement pubsub.service.ts (subscribe, publish, typed channels)        │
│ • Define PubSubChannel enum                                                │
│ • Implement convenience methods (invalidateCache, pushNotification, etc.) │
│ • Unit tests: publish/subscribe, handler routing, cleanup                  │
│ • Integration test: cross-connection message delivery                      │
│                                                                            │
│ Deliverable: Cross-pod communication layer ready                          │
│ Dependencies: Phase 2                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 6: Lua Scripts                                             4 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Implement sliding window rate limiter Lua script                        │
│ • Implement distributed lock acquire/release Lua scripts                  │
│ • Add checkRateLimit(), acquireLock(), releaseLock() to RedisService      │
│ • Integration tests with real Redis (Lua requires real Redis)             │
│ • Verify: rate limiter blocks after N requests in window                  │
│                                                                            │
│ Deliverable: Atomic operations for rate limiting and locking              │
│ Dependencies: Phase 2                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 7: Integration (AppModule, Health, Metrics)                4 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Update app.module.ts: import RedisModule, QueueModule.register()        │
│ • Update health.controller.ts: add Redis readiness check                  │
│ • Update observability/metrics.ts: add Redis + cache + BullMQ metrics     │
│ • Wire connection event handlers to Prometheus gauges                      │
│ • Verify: app starts cleanly with Redis, /health/ready reports redis:true │
│                                                                            │
│ Deliverable: Redis fully integrated into the NestJS application           │
│ Dependencies: Phases 2-6                                                   │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 8: Bull Board Dashboard                                    2 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Implement bull-board.module.ts                                           │
│ • Add basic auth middleware for /admin/queues                              │
│ • Register all 21 queues with Bull Board                                   │
│ • Add ADMIN_USER, ADMIN_PASSWORD to .env.example                          │
│ • Verify: localhost:4001/admin/queues shows all queues                     │
│                                                                            │
│ Deliverable: Admin visibility into job queue status                       │
│ Dependencies: Phase 4, Phase 7                                             │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 9: Docker Compose + redis_exporter                         3 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Add redis-exporter service to compose.yaml                               │
│ • Update Prometheus scrape config for redis-exporter                       │
│ • Create Grafana Redis dashboard JSON                                      │
│ • Update Prometheus depends_on to include redis-exporter                   │
│ • Verify: Grafana shows Redis metrics                                      │
│                                                                            │
│ Deliverable: Production-like monitoring for Redis                         │
│ Dependencies: Phase 7                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ Phase 10: Testing + Documentation                                8 hours   │
├─────────────────────────────────────────────────────────────────────────────┤
│ • Create test/helpers/redis-test.module.ts                                 │
│ • Create test/helpers/queue-test.helpers.ts                                │
│ • Write unit tests for all services (RedisService, CacheService, PubSub)  │
│ • Write integration tests (Lua, pub/sub, BullMQ, locking)                 │
│ • Write failure mode tests (Redis down → verify fail-open/closed)         │
│ • Update CI workflow to include Redis service                              │
│ • Verify: all tests pass in CI with real Redis                             │
│                                                                            │
│ Deliverable: Quality gate — all tests green, CI configured                │
│ Dependencies: Phase 7                                                      │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Total Effort

| Phase | Hours | Can Parallel With |
|-------|-------|-------------------|
| Phase 1: Container & Packages | 2h | — |
| Phase 2: RedisModule + RedisService | 8h | — |
| Phase 3: CacheService | 6h | Phase 4, 5, 6 |
| Phase 4: BullMQ + QueueModule | 6h | Phase 3, 5, 6 |
| Phase 5: Pub/Sub Service | 4h | Phase 3, 4, 6 |
| Phase 6: Lua Scripts | 4h | Phase 3, 4, 5 |
| Phase 7: Integration | 4h | — |
| Phase 8: Bull Board Dashboard | 2h | Phase 9 |
| Phase 9: Docker Compose + Monitoring | 3h | Phase 8 |
| Phase 10: Testing | 8h | — |
| **Total** | **47h** | |

### Critical Path

```
Phase 1 (2h) → Phase 2 (8h) → Phase 7 (4h) → Phase 10 (8h)
                                                = 22 hours on critical path

Phases 3-6 can run in parallel after Phase 2 completes.
Phases 8-9 can run in parallel after Phase 7 completes.
```

### Prerequisites

| Prerequisite | Status | Blocking? |
|-------------|--------|-----------|
| Docker Compose working | ✅ Already working | No |
| Node 22 | ✅ Already installed | No |
| NestJS 11 | ✅ Already installed | No |
| ConfigModule (@nestjs/config) | ❌ Not installed | Soft blocker — current env.ts pattern works but should migrate to ConfigModule (see authentication-infrastructure-gap-plan.md Phase 1) |
| PostgreSQL 17 | ✅ Already running | No |

### Success Criteria

```
✅ docker compose up → Redis container starts and passes health check
✅ npm run build → no type errors
✅ npm run start:dev → logs show "Redis cache: ready", "Redis queue: ready", "Redis pubsub: ready"
✅ curl localhost:4001/health/ready → { "status": "ok", "checks": { "redis": true } }
✅ RedisService.ping() → true
✅ CacheService.getOrSet() → stores and retrieves values
✅ BullMQ queue creation → job can be enqueued and dequeued
✅ PubSubService.publish() + subscribe() → message delivered
✅ Rate limiter → blocks after N requests in window
✅ Distributed lock → acquire + release works correctly
✅ Bull Board dashboard → accessible at /admin/queues
✅ redis_exporter → metrics visible in Prometheus
✅ All unit tests pass with ioredis-mock
✅ All integration tests pass with real Redis
✅ Failure mode tests verify fail-open/fail-closed behavior
```

## B30.1 implementation update — 2026-10-31

**B30.1 is complete for the local backend foundation.** The root `compose.yaml` starts a Redis 7.4 service with AOF persistence, bounded memory and `noeviction`, password authentication, a persistent volume, a health check, and a loopback-only host port (6380 by default). The API container receives an authenticated Redis URL; `REDIS_PASSWORD` can override the local-only development default. The running `mcp-redis-1` service reports healthy, and an authenticated ioredis `PING` returned `PONG`. Production secret injection/TLS and jobs/worker usage remain deployment and later B30.x acceptance gates; they are not claimed complete by B30.1.
