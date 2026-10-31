# Redis Operations — The In-Memory Nervous System

## Execution amendment — 2026-10-26

- **Plan ID / stage:** ROPS / D; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** REDIS. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own HA, persistence, memory budgets, backups and operational drills.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Reuse the REDIS connection factory and cache API. Separate logical connections do not isolate memory/eviction; use separate deployments or a documented noeviction capacity policy.
- **Acceptance gate:** Restart/failover and disk-full drills verify job durability and cache recovery; dashboard/admin interfaces require authorization.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress — local persistence, metrics and outage recovery verified (2026-11-01). Redis Compose configuration uses AOF/RDB and noeviction; Redis exporter is scraped by Prometheus. A key survived restart; a Redis outage returned bounded readiness (`redis: unavailable`) without hanging; the API reconnected and returned `redis: ok` after recovery. Production HA/alert routing and disk-full drills remain open.
> **Last updated**: 2026-10-26
> **Scope**: The foundational Redis infrastructure layer that EVERY other module depends on. Covers: `RedisModule` + `RedisService` (connection management, reconnection, graceful shutdown, pipeline helpers), `CacheService` (typed get/set/del with JSON serialization, TTL, cache-aside pattern, stampede protection), key namespacing strategy (unified prefix convention for 30+ key patterns), memory architecture (estimation, eviction policy, key expiry hygiene), connection topology (separate connections for cache vs. BullMQ vs. pub/sub), Redis pub/sub for cross-pod L1 cache invalidation, Lua scripts for atomic operations (sliding window rate limiting, distributed locks), health checks (readiness probe, slow log monitoring), Redis Sentinel for production HA (automatic failover, read replicas), persistence strategy (RDB + AOF for production), Redis monitoring (redis_exporter for Prometheus, memory fragmentation alerts, keyspace hit/miss ratio, slow query detection), failure mode policy (which services fail-open vs. fail-closed when Redis is down), and BullMQ shared configuration (connection factory, default job options, global event handlers). This module provides the implementation that 27 other modules reference but none define.  
> **NOT to be confused with**: Individual module cache logic (tenant cache keys, rate limit algorithms, blocklist semantics). Those modules define WHAT to cache and WHY. This module defines HOW — the infrastructure, connection, resilience, and operations layer beneath all of them.  
> **Depends on**: REDIS; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: ALL modules — Auth, Session, Tenant Context, RBAC, Config/Quotas, Billing (4 modules), Webhook Inbound, Webhook Outbound, Audit Log, IP Allowlisting, Settings, Compliance, Onboarding, Platform Admin, Security Hardening  
> **Tech stack**: Redis 7.4 · ioredis@^5.4.x · @nestjs-modules/ioredis · BullMQ@^5.x · @bull-board/nestjs · redis_exporter (Prometheus) · Redis Sentinel

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Redis as Infrastructure](#2-architecture-overview--redis-as-infrastructure)
3. [Design Decisions — One Redis, Many Roles](#3-design-decisions--one-redis-many-roles)
4. [RedisModule — Connection Management](#4-redismodule--connection-management)
5. [RedisService — Low-Level Operations](#5-redisservice--low-level-operations)
6. [CacheService — High-Level Cache Abstraction](#6-cacheservice--high-level-cache-abstraction)
7. [Key Namespacing Strategy — Unified Convention](#7-key-namespacing-strategy--unified-convention)
8. [Memory Architecture — Estimation & Budgeting](#8-memory-architecture--estimation--budgeting)
9. [Connection Topology — Separation of Concerns](#9-connection-topology--separation-of-concerns)
10. [BullMQ Shared Configuration](#10-bullmq-shared-configuration)
11. [Redis Pub/Sub — Cross-Pod Cache Invalidation](#11-redis-pubsub--cross-pod-cache-invalidation)
12. [Lua Scripts — Atomic Operations](#12-lua-scripts--atomic-operations)
13. [Distributed Locking — Redlock Pattern](#13-distributed-locking--redlock-pattern)
14. [Cache Stampede Protection](#14-cache-stampede-protection)
15. [Failure Mode Policy — Fail-Open vs. Fail-Closed](#15-failure-mode-policy--fail-open-vs-fail-closed)
16. [Redis Sentinel — Production HA](#16-redis-sentinel--production-ha)
17. [Persistence Strategy — RDB + AOF](#17-persistence-strategy--rdb--aof)
18. [Health Checks & Readiness Probes](#18-health-checks--readiness-probes)
19. [Monitoring & Alerting — redis_exporter](#19-monitoring--alerting--redis_exporter)
20. [Graceful Shutdown — Connection Draining](#20-graceful-shutdown--connection-draining)
21. [Key Expiry Hygiene & Eviction](#21-key-expiry-hygiene--eviction)
22. [Security — Redis Auth, TLS, Network](#22-security--redis-auth-tls-network)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [Complete Key Pattern Registry](#25-complete-key-pattern-registry)
26. [Complete BullMQ Queue Registry](#26-complete-bullmq-queue-registry)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 27 MODULES DEPEND ON REDIS, BUT NOBODY OWNS IT:

SESSION/TOKEN PLAN says:    "Create RedisModule + RedisService (3h)"     — but doesn't implement it
TENANT CONTEXT PLAN says:   "Inject RedisService"                        — assumes it exists
CONFIG/QUOTAS PLAN says:    "Redis ZSET sliding window"                  — assumes connection is there
COMPLIANCE PLAN says:       "CacheService.get/set"                       — CacheService is undefined
ONBOARDING PLAN says:       "CacheService with 60s TTL"                  — same undefined service
IP ALLOWLISTING PLAN says:  "Redis cache per org"                        — no shared cache abstraction
AUDIT LOG PLAN says:        "Redis hash chain per org"                   — persistent key, no eviction plan
WEBHOOK INBOUND PLAN says:  "Redis SETNX for deduplication"              — no connection config
WEBHOOK OUTBOUND PLAN says: "BullMQ queue"                               — no shared BullMQ config

RESULT:
├─ 27 modules that IMPORT RedisService, but no module PROVIDES it
├─ 30+ key patterns with NO unified namespacing convention
├─ 20 BullMQ queues with NO shared configuration or connection factory
├─ 11 planned services that wrap Redis, but NO implementation
├─ Memory estimation: session plan says <10MB, tenant says ~5MB, rest = ???
├─ No HA: single Redis instance for cache + queues + blocklist + rate limiting
├─ No failure policy: what happens when Redis goes down?
├─ No monitoring: Observability plan mentions redis_exporter but doesn't deploy it
├─ No persistence plan: dev uses AOF, production = ???
└─ No cache invalidation across pods: stale L1 cache up to 60 seconds

THIS MODULE IS THE FOUNDATION:

                          ┌─────────────────┐
                          │   ALL MODULES    │
                          │  (27 consumers)  │
                          └────────┬────────┘
                                   │
                    ┌──────────────┼──────────────┐
                    │              │              │
              ┌─────▼─────┐ ┌─────▼─────┐ ┌─────▼─────┐
              │CacheService│ │BullMQ     │ │Pub/Sub    │
              │(cache-aside│ │(20 queues)│ │(invalidate│
              │ + stampede)│ │           │ │ L1 cache) │
              └─────┬─────┘ └─────┬─────┘ └─────┬─────┘
                    │              │              │
              ┌─────▼──────────────▼──────────────▼─────┐
              │            RedisService                  │
              │   (get/set/del/pipeline/lua/lock)        │
              └─────────────────┬────────────────────────┘
                                │
              ┌─────────────────▼────────────────────────┐
              │             RedisModule                   │
              │  (connections, reconnect, shutdown)       │
              └─────────────────┬────────────────────────┘
                                │
              ┌─────────────────▼────────────────────────┐
              │          Redis 7.4 (Sentinel HA)          │
              │  3 connections: cache │ queue │ pubsub    │
              └──────────────────────────────────────────┘
```

---

## 2. Architecture Overview — Redis as Infrastructure

```
┌──────────────────────────────────────────────────────────────────────┐
│  REDIS INFRASTRUCTURE — 5 LAYERS                                    │
│                                                                      │
│  LAYER 1: REDIS SERVER                                              │
│  ├─ Redis 7.4 Alpine                                                │
│  ├─ Sentinel (production): 3 sentinels, 1 primary + 1 replica      │
│  ├─ Persistence: RDB snapshots (5min) + AOF (everysec)             │
│  ├─ Memory: 512MB (production), 128MB (dev)                        │
│  ├─ Eviction: allkeys-lru (cache keys) + noeviction (critical)     │
│  └─ Auth: requirepass + ACL users (Redis 7 ACL)                    │
│                                                                      │
│  LAYER 2: CONNECTION MANAGEMENT (RedisModule)                       │
│  ├─ 3 named connections: 'cache', 'queue', 'pubsub'               │
│  ├─ ioredis@^5.4.x with auto-reconnect                            │
│  ├─ Connection events: connect, ready, error, close, reconnecting  │
│  ├─ Graceful shutdown: QUIT + drain + timeout                      │
│  └─ OpenTelemetry auto-instrumentation                             │
│                                                                      │
│  LAYER 3: LOW-LEVEL OPS (RedisService)                             │
│  ├─ get/set/del/exists/expire/ttl                                  │
│  ├─ mget/mset (batch)                                              │
│  ├─ incr/decr (counters)                                           │
│  ├─ pipeline (multi-command batch)                                  │
│  ├─ Lua script execution (evalsha + script cache)                  │
│  ├─ Key prefix enforcement (mcp: namespace)                        │
│  ├─ Serialization: JSON.stringify/parse for objects                 │
│  └─ Prometheus instrumentation (command latency, errors)           │
│                                                                      │
│  LAYER 4: HIGH-LEVEL ABSTRACTIONS                                   │
│  ├─ CacheService: typed cache-aside with stampede protection       │
│  ├─ LockService: distributed Redlock                               │
│  ├─ PubSubService: publish/subscribe for cache invalidation        │
│  └─ BullMQ config: shared connection factory + default job options  │
│                                                                      │
│  LAYER 5: OPERATIONS                                                │
│  ├─ Health check: PING + INFO memory + latency                    │
│  ├─ Monitoring: redis_exporter → Prometheus → Grafana              │
│  ├─ Alerting: memory, connections, slow queries, replication lag    │
│  ├─ Key expiry audit: cron job to detect missing TTLs              │
│  └─ Failure mode policy: per-service fail-open / fail-closed       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — One Redis, Many Roles

```
DECISION 1: ioredis (not node-redis)

WHY ioredis:
├─ TypeScript-first (built-in type definitions)
├─ NestJS ecosystem standard (@nestjs-modules/ioredis)
├─ Native Cluster + Sentinel support
├─ Pipeline API (batch commands, reduce round trips)
├─ Lua scripting support (EVALSHA with script caching)
├─ Auto-reconnect with exponential backoff (built-in)
├─ BullMQ requires ioredis (not node-redis)
└─ Mature: 11K+ GitHub stars, actively maintained

WHY NOT node-redis:
├─ BullMQ doesn't support it (hard blocker)
├─ Cluster/Sentinel support is newer, less battle-tested
├─ Pipeline API is less ergonomic
└─ No advantage for our use case

DECISION 2: 3 CONNECTIONS (not 1)

WHY SEPARATE CONNECTIONS:
├─ cache: short-lived get/set, high throughput, latency-sensitive
│  └─ If BullMQ BRPOP blocks, cache reads are delayed → auth latency spike
├─ queue: BullMQ workers use BRPOP (blocking) → holds connection open
│  └─ Must be isolated from cache reads
├─ pubsub: Redis Pub/Sub uses SUBSCRIBE → connection is dedicated
│  └─ Cannot issue other commands while subscribed
│
│  TOTAL: 3 connections per NestJS pod
│  With 4 pods: 12 connections to Redis (well within Redis 10K limit)
│
│  NOTE: BullMQ creates its own connections internally.
│  Our 'queue' connection is for BullMQ's shared config.
│  BullMQ will create ~2 connections per queue worker (receiver + event).
│  With 20 queues: ~40 BullMQ connections per pod.
│  Total per pod: ~43 connections. With 4 pods: ~172. Still fine.

DECISION 3: SINGLE REDIS INSTANCE (Phase 1)

WHY NOT SEPARATE INSTANCES (cache vs. queue):
├─ Simplicity: one instance to operate, monitor, back up
├─ Cost: $0 (Docker) or ~$25/mo (AWS ElastiCache t4g.small)
├─ Memory: estimated 80-120MB total (well within 512MB)
├─ At our scale (< 10K orgs): no contention between cache and queues
├─ Sentinel provides HA without adding operational complexity

WHEN TO SPLIT:
├─ When memory exceeds 70% of max (>358MB of 512MB)
├─ When BullMQ queue depth causes cache latency > 5ms p99
├─ When we need different persistence for cache (none) vs. queues (AOF)
├─ Estimated threshold: ~50K active orgs, ~500K requests/minute
└─ SPLIT: cache Redis (no persistence, allkeys-lru) + queue Redis (AOF, noeviction)

DECISION 4: allkeys-lru EVICTION (not volatile-lru)

WHY allkeys-lru:
├─ ALL our cache keys have TTL → eligible for LRU eviction
├─ If we miss a TTL on a key, allkeys-lru still evicts it (safety net)
├─ volatile-lru ONLY evicts keys WITH TTL → a missing TTL = memory leak
├─ CRITICAL EXCEPTION: audit:last_hash:{orgId} has NO TTL (persistent)
│  └─ This key must NEVER be evicted (hash chain breaks)
│  └─ Solution: move to DB if Redis memory pressure, or use separate DB

WHY NOT noeviction:
├─ noeviction returns OOM error when full → cache writes fail → cascading errors
├─ allkeys-lru gracefully evicts least-recently-used keys
└─ For a CACHE, eviction is the correct behavior

EXCEPTION KEYS (must NOT be evicted):
├─ audit:last_hash:{orgId} — hash chain anchor (moved to DB in this plan)
├─ sessions:count:{userId} — session tracking (has lifecycle management)
├─ sessions:org:{orgId} — org session index (has lifecycle management)
└─ These are managed by application logic, not TTL-based eviction
```

---

## 4. RedisModule — Connection Management

```typescript
// src/redis/redis.module.ts

import { Global, Module, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { RedisOptions } from 'ioredis';
import { RedisService } from './redis.service';
import { CacheService } from './cache.service';
import { PubSubService } from './pubsub.service';
import { LockService } from './lock.service';
import { RedisHealthIndicator } from './redis.health';

export const REDIS_CACHE = 'REDIS_CACHE';
export const REDIS_QUEUE = 'REDIS_QUEUE';
export const REDIS_PUBSUB = 'REDIS_PUBSUB';

@Global()
@Module({
  providers: [
    // --- Connection: Cache (get/set/pipeline) ---
    {
      provide: REDIS_CACHE,
      useFactory: (config: ConfigService) => {
        return createRedisClient(config, 'cache');
      },
      inject: [ConfigService],
    },

    // --- Connection: Queue (BullMQ shared) ---
    {
      provide: REDIS_QUEUE,
      useFactory: (config: ConfigService) => {
        return createRedisClient(config, 'queue');
      },
      inject: [ConfigService],
    },

    // --- Connection: Pub/Sub (dedicated subscriber) ---
    {
      provide: REDIS_PUBSUB,
      useFactory: (config: ConfigService) => {
        return createRedisClient(config, 'pubsub');
      },
      inject: [ConfigService],
    },

    RedisService,
    CacheService,
    PubSubService,
    LockService,
    RedisHealthIndicator,
  ],
  exports: [
    REDIS_CACHE,
    REDIS_QUEUE,
    REDIS_PUBSUB,
    RedisService,
    CacheService,
    PubSubService,
    LockService,
    RedisHealthIndicator,
  ],
})
export class RedisModule implements OnModuleDestroy {
  private readonly logger = new Logger(RedisModule.name);

  constructor(
    @Inject(REDIS_CACHE) private readonly cacheClient: Redis,
    @Inject(REDIS_QUEUE) private readonly queueClient: Redis,
    @Inject(REDIS_PUBSUB) private readonly pubsubClient: Redis,
  ) {}

  async onModuleDestroy() {
    this.logger.log('Shutting down Redis connections...');
    await Promise.allSettled([
      this.cacheClient.quit(),
      this.queueClient.quit(),
      this.pubsubClient.quit(),
    ]);
    this.logger.log('All Redis connections closed.');
  }
}

// --- Connection Factory ---

function createRedisClient(config: ConfigService, name: string): Redis {
  const logger = new Logger(`Redis:${name}`);

  const options: RedisOptions = {
    host: config.getOrThrow<string>('REDIS_HOST'),
    port: config.get<number>('REDIS_PORT', 6379),
    password: config.get<string>('REDIS_PASSWORD'),
    db: config.get<number>('REDIS_DB', 0),

    // Key prefix: all keys are namespaced
    keyPrefix: config.get<string>('REDIS_KEY_PREFIX', 'mcp:'),

    // Connection
    connectTimeout: 5_000,           // 5s to connect
    commandTimeout: 3_000,           // 3s per command (prevents hung commands)
    enableReadyCheck: true,          // Wait for LOADING to complete
    lazyConnect: false,              // Connect immediately on module init
    enableOfflineQueue: true,        // Queue commands while reconnecting

    // Reconnection
    retryStrategy: (times: number) => {
      if (times > 20) {
        logger.error(`Redis ${name}: max reconnect attempts (20) exhausted.`);
        return null; // Stop retrying → emit 'end' event
      }
      const delay = Math.min(times * 200, 5_000); // 200ms, 400ms, ... 5s max
      logger.warn(`Redis ${name}: reconnecting in ${delay}ms (attempt ${times})`);
      return delay;
    },
    maxRetriesPerRequest: 3,         // Fail fast: 3 retries per get/set/etc.

    // Sentinel (production) — see Section 16
    // sentinels: [
    //   { host: 'sentinel-1', port: 26379 },
    //   { host: 'sentinel-2', port: 26379 },
    //   { host: 'sentinel-3', port: 26379 },
    // ],
    // name: 'mcp-primary',
  };

  const client = new Redis(options);

  client.on('connect', () => logger.log(`Redis ${name}: connecting...`));
  client.on('ready', () => logger.log(`Redis ${name}: ready.`));
  client.on('error', (err) => logger.error(`Redis ${name}: error — ${err.message}`));
  client.on('close', () => logger.warn(`Redis ${name}: connection closed.`));
  client.on('reconnecting', () => logger.warn(`Redis ${name}: reconnecting...`));
  client.on('end', () => logger.warn(`Redis ${name}: connection ended (no more retries).`));

  return client;
}
```

```
ENVIRONMENT VARIABLES:

Variable          │ Default         │ Production Example
──────────────────┼─────────────────┼────────────────────
REDIS_HOST        │ localhost       │ redis-sentinel-1.internal
REDIS_PORT        │ 6379            │ 6379
REDIS_PASSWORD    │ (empty)         │ (from AWS Secrets Manager)
REDIS_DB          │ 0               │ 0
REDIS_KEY_PREFIX  │ mcp:            │ mcp:
REDIS_USE_TLS     │ false           │ true (ElastiCache)
```

---

## 5. RedisService — Low-Level Operations

```typescript
// src/redis/redis.service.ts

import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis, { Pipeline } from 'ioredis';
import { REDIS_CACHE } from './redis.module';
import { Counter, Histogram } from 'prom-client';

@Injectable()
export class RedisService {
  private readonly logger = new Logger(RedisService.name);

  // Prometheus metrics
  private readonly commandDuration: Histogram;
  private readonly commandErrors: Counter;

  constructor(@Inject(REDIS_CACHE) private readonly redis: Redis) {
    this.commandDuration = new Histogram({
      name: 'redis_command_duration_seconds',
      help: 'Redis command duration in seconds',
      labelNames: ['command'],
      buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.5],
    });
    this.commandErrors = new Counter({
      name: 'redis_command_errors_total',
      help: 'Redis command errors',
      labelNames: ['command'],
    });
  }

  // --- Basic Operations ---

  async get(key: string): Promise<string | null> {
    const timer = this.commandDuration.startTimer({ command: 'get' });
    try {
      return await this.redis.get(key);
    } catch (err) {
      this.commandErrors.inc({ command: 'get' });
      throw err;
    } finally {
      timer();
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const timer = this.commandDuration.startTimer({ command: 'set' });
    try {
      if (ttlSeconds) {
        await this.redis.set(key, value, 'EX', ttlSeconds);
      } else {
        await this.redis.set(key, value);
      }
    } catch (err) {
      this.commandErrors.inc({ command: 'set' });
      throw err;
    } finally {
      timer();
    }
  }

  async del(...keys: string[]): Promise<number> {
    return this.redis.del(...keys);
  }

  async exists(key: string): Promise<boolean> {
    return (await this.redis.exists(key)) === 1;
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    return (await this.redis.expire(key, ttlSeconds)) === 1;
  }

  async ttl(key: string): Promise<number> {
    return this.redis.ttl(key);
  }

  // --- Batch Operations ---

  async mget(...keys: string[]): Promise<(string | null)[]> {
    return this.redis.mget(...keys);
  }

  async mset(entries: Record<string, string>): Promise<void> {
    const flat: string[] = [];
    for (const [k, v] of Object.entries(entries)) {
      flat.push(k, v);
    }
    await this.redis.mset(...flat);
  }

  // --- Counter Operations ---

  async incr(key: string): Promise<number> {
    return this.redis.incr(key);
  }

  async incrBy(key: string, amount: number): Promise<number> {
    return this.redis.incrby(key, amount);
  }

  // --- Set Operations ---

  async sadd(key: string, ...members: string[]): Promise<number> {
    return this.redis.sadd(key, ...members);
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    return this.redis.srem(key, ...members);
  }

  async smembers(key: string): Promise<string[]> {
    return this.redis.smembers(key);
  }

  async scard(key: string): Promise<number> {
    return this.redis.scard(key);
  }

  // --- Sorted Set Operations (Rate Limiting) ---

  async zadd(key: string, score: number, member: string): Promise<number> {
    return this.redis.zadd(key, score, member);
  }

  async zrangebyscore(key: string, min: number, max: number): Promise<string[]> {
    return this.redis.zrangebyscore(key, min, max);
  }

  async zremrangebyscore(key: string, min: number, max: number): Promise<number> {
    return this.redis.zremrangebyscore(key, min, max);
  }

  async zcard(key: string): Promise<number> {
    return this.redis.zcard(key);
  }

  // --- Atomic Set-If-Not-Exists (Deduplication) ---

  async setnx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.redis.set(key, value, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  // --- Pipeline (batch commands, single round trip) ---

  pipeline(): Pipeline {
    return this.redis.pipeline();
  }

  // --- Lua Script Execution ---

  async evalLua(script: string, keys: string[], args: (string | number)[]): Promise<unknown> {
    return this.redis.eval(script, keys.length, ...keys, ...args);
  }

  // --- Connection Info ---

  isReady(): boolean {
    return this.redis.status === 'ready';
  }

  async ping(): Promise<string> {
    return this.redis.ping();
  }

  async info(section?: string): Promise<string> {
    return section ? this.redis.info(section) : this.redis.info();
  }

  // --- Key Scanning (for admin/debug, NOT hot path) ---

  async scanKeys(pattern: string, count = 100): Promise<string[]> {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [nextCursor, batch] = await this.redis.scan(
        cursor, 'MATCH', pattern, 'COUNT', count,
      );
      cursor = nextCursor;
      keys.push(...batch);
    } while (cursor !== '0');
    return keys;
  }
}
```

```
WHY WRAP IOREDIS (instead of using it directly):

1. KEY PREFIX: ioredis applies keyPrefix automatically, but not for all commands
   (KEYS, SCAN patterns need manual prefix). RedisService handles this.

2. METRICS: every command tracked (latency histogram, error counter).
   Without wrapper: 27 modules each add their own instrumentation (or don't).

3. FAILURE HANDLING: consistent error logging + metric increment.

4. ABSTRACTION: if we switch to Redis Cluster, only RedisService changes.
   27 modules don't need to know about cluster slots, redirections, etc.

5. TESTING: mock RedisService in unit tests instead of mocking ioredis.
```

---

## 6. CacheService — High-Level Cache Abstraction

```typescript
// src/redis/cache.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from './redis.service';
import { Counter } from 'prom-client';
import { LockService } from './lock.service';

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  private readonly hits: Counter;
  private readonly misses: Counter;

  constructor(
    private readonly redis: RedisService,
    private readonly lock: LockService,
  ) {
    this.hits = new Counter({
      name: 'cache_hits_total',
      help: 'Cache hits',
      labelNames: ['key_prefix'],
    });
    this.misses = new Counter({
      name: 'cache_misses_total',
      help: 'Cache misses',
      labelNames: ['key_prefix'],
    });
  }

  // --- Typed Get/Set ---

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.redis.get(key);
    if (raw === null) {
      this.misses.inc({ key_prefix: this.extractPrefix(key) });
      return null;
    }
    this.hits.inc({ key_prefix: this.extractPrefix(key) });
    return JSON.parse(raw) as T;
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), ttlSeconds);
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key);
  }

  // --- Cache-Aside with Stampede Protection ---

  async getOrSet<T>(
    key: string,
    factory: () => Promise<T>,
    ttlSeconds: number,
    options?: { lockTimeout?: number; staleWhileRevalidate?: number },
  ): Promise<T> {
    // 1. Try cache first
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;

    // 2. Cache miss — acquire lock to prevent stampede
    const lockKey = `lock:cache:${key}`;
    const lockTimeout = options?.lockTimeout ?? 5_000;

    const acquired = await this.lock.acquire(lockKey, lockTimeout);
    if (!acquired) {
      // Another pod is refreshing — wait briefly and retry cache
      await new Promise((r) => setTimeout(r, 200));
      const retried = await this.get<T>(key);
      if (retried !== null) return retried;
      // Still null — proceed without lock (degrade gracefully)
    }

    try {
      // 3. Double-check after acquiring lock (another thread may have populated)
      const doubleCheck = await this.get<T>(key);
      if (doubleCheck !== null) return doubleCheck;

      // 4. Call factory (DB query, API call, etc.)
      const value = await factory();

      // 5. Store in cache
      await this.set(key, value, ttlSeconds);

      return value;
    } finally {
      if (acquired) {
        await this.lock.release(lockKey);
      }
    }
  }

  // --- Batch Invalidation ---

  async invalidatePattern(pattern: string): Promise<number> {
    const keys = await this.redis.scanKeys(pattern);
    if (keys.length === 0) return 0;
    return this.redis.del(...keys);
  }

  async invalidateOrg(orgId: string): Promise<void> {
    await this.invalidatePattern(`tenant:org:${orgId}*`);
    await this.invalidatePattern(`ff:${orgId}:*`);
    await this.invalidatePattern(`quota:${orgId}:*`);
    await this.invalidatePattern(`rl:${orgId}:*`);
    await this.invalidatePattern(`org-settings:${orgId}`);
    await this.invalidatePattern(`ip_allowlist:${orgId}`);
    await this.invalidatePattern(`ip_blocklist:tenant:${orgId}`);
    await this.invalidatePattern(`org:${orgId}:*`);
    this.logger.log(`Invalidated all cache keys for org ${orgId}`);
  }

  // --- Helper ---

  private extractPrefix(key: string): string {
    const colon = key.indexOf(':');
    return colon > 0 ? key.substring(0, colon) : key;
  }
}
```

```
CacheService API SUMMARY:

Method                 │ Purpose                                  │ Used By
───────────────────────┼──────────────────────────────────────────┼────────────────────
get<T>(key)            │ Get typed value from cache               │ All modules
set<T>(key, val, ttl)  │ Store typed value with TTL               │ All modules
del(key)               │ Delete single key                        │ All modules
getOrSet<T>(key, fn)   │ Cache-aside + stampede protection        │ Tenant, RBAC, Settings
invalidatePattern(p)   │ Delete all matching keys (SCAN + DEL)    │ Admin actions
invalidateOrg(orgId)   │ Delete ALL cache for an org              │ Plan change, org suspend

WHY getOrSet (not manual get + miss + set):
├─ Prevents cache stampede: 100 concurrent requests for same key
│  → without lock: 100 DB queries, 100 cache sets (thundering herd)
│  → with getOrSet: 1 DB query, 1 cache set, 99 wait for result
├─ Double-check pattern: check again after acquiring lock
├─ Graceful degradation: if lock fails, proceed anyway (cache miss, not error)
└─ Consistent metrics: hit/miss tracked automatically with key_prefix label
```

---

## 7. Key Namespacing Strategy — Unified Convention

```
NAMING CONVENTION:

Format: {domain}:{scope}:{identifier}[:{sub-key}]

├─ domain: logical area (tenant, auth, ff, rate, usage, audit, ip, stripe, platform)
├─ scope: what it identifies (org, user, session, jti, global)
├─ identifier: the ID (orgId, userId, sessionId, etc.)
├─ sub-key: optional refinement

Examples:
  tenant:org:{orgId}              → tenant context JSON
  tenant:slug:{slug}              → orgId resolution
  tenant:apikey:{keyHash}         → orgId resolution
  auth:blocklist:jti:{uuid}       → revoked JWT
  auth:blocklist:session:{uuid}   → revoked session
  auth:sessions:user:{userId}     → SET of session IDs
  auth:sessions:org:{orgId}       → SET of session IDs
  ff:{orgId}:{featureKey}         → feature flag value
  quota:{orgId}:{quotaKey}        → quota limit
  rate:limit:{orgId}:{limitKey}   → rate limit override
  rate:window:{orgId}:{limitKey}  → ZSET sliding window
  usage:{orgId}:{metric}:min:{ts} → minute counter
  usage:{orgId}:{metric}:hr:{ts}  → hour counter
  ip:allowlist:{orgId}            → CIDR array JSON
  ip:blocklist:global             → global blocklist JSON
  ip:blocklist:tenant:{orgId}     → per-tenant blocklist JSON
  ip:reputation:{ip}              → IP reputation JSON
  stripe:event:{eventId}          → deduplication flag
  audit:last_hash:{orgId}         → (MOVED TO DB — see note)
  settings:org:{orgId}            → org settings JSON
  settings:security:{orgId}       → security settings JSON
  consent:user:{userId}           → consent status JSON
  compliance:score:{orgId}        → compliance score JSON
  onboarding:org:{orgId}          → onboarding state JSON
  platform:overview               → admin overview stats JSON
  jwks:public                     → JWKS JSON
  lock:cache:{key}                → stampede prevention lock
  lock:dist:{resource}            → application distributed lock

ALL KEYS EXCEPT SESSION SETS HAVE A TTL.

KEY PREFIX:
├─ Global prefix: mcp: (via ioredis keyPrefix option)
├─ Applied automatically by ioredis to all commands
├─ Actual Redis key: mcp:tenant:org:abc123
├─ Application code uses: tenant:org:abc123 (prefix is transparent)
└─ BullMQ uses its own prefix: bull: (configured separately)

NAMING RULES:
├─ Use colons as delimiters (Redis convention, enables SCAN patterns)
├─ Domain names are lowercase, singular
├─ No underscores in domain names (use colons to separate hierarchy)
├─ IDs are verbatim (UUIDs, slugs, hashes — no encoding)
├─ Timestamp keys use epoch (minutes or hours) not ISO format
└─ Boolean flags stored as "1" (not "true") for consistency
```

```
MIGRATION FROM CURRENT INCONSISTENCIES:

Current (across plans)        │ Unified (this plan)
──────────────────────────────┼───────────────────────────────
blocklist:jti:{uuid}          │ auth:blocklist:jti:{uuid}
blocklist:session:{uuid}      │ auth:blocklist:session:{uuid}
sessions:count:{userId}       │ auth:sessions:user:{userId}
sessions:org:{orgId}          │ auth:sessions:org:{orgId}
ratelimit:{endpoint}:{id}     │ rate:endpoint:{endpoint}:{id}
org-settings:{orgId}          │ settings:org:{orgId}
org:{orgId}:security_settings │ settings:security:{orgId}
platform:onboarding:{orgId}   │ onboarding:org:{orgId}
platform:overview_stats       │ platform:overview

WHY MIGRATE:
├─ Consistent SCAN patterns: SCAN 0 MATCH auth:* → all auth keys
├─ Consistent invalidation: invalidateOrg knows all key patterns
├─ Consistent monitoring: group key metrics by domain
└─ No functional change: just key names, same data, same TTLs
```

---

## 8. Memory Architecture — Estimation & Budgeting

```
MEMORY ESTIMATION (at scale: 1,000 orgs, 10,000 users, 100K daily requests):

Domain             │ Keys        │ Avg Size  │ Total     │ TTL
───────────────────┼─────────────┼───────────┼───────────┼─────
tenant:org:*       │ 1,000       │ 500B      │ ~0.5 MB   │ 5min
tenant:slug:*      │ 1,000       │ 100B      │ ~0.1 MB   │ 5min
tenant:apikey:*    │ 2,000       │ 100B      │ ~0.2 MB   │ 5min
auth:blocklist:*   │ ~500 active │ 50B       │ ~0.025 MB │ 15min max
auth:sessions:*    │ 11,000      │ 200B avg  │ ~2.2 MB   │ managed
ff:*               │ 20,000      │ 10B       │ ~0.2 MB   │ 5min
quota:*            │ 5,000       │ 20B       │ ~0.1 MB   │ 5min
rate:limit:*       │ 5,000       │ 20B       │ ~0.1 MB   │ 5min
rate:window:*      │ 10,000      │ 500B avg  │ ~5.0 MB   │ window
usage:*:min:*      │ 20,000      │ 20B       │ ~0.4 MB   │ 2min
usage:*:hr:*       │ 10,000      │ 20B       │ ~0.2 MB   │ 2hr
ip:allowlist:*     │ 1,000       │ 200B      │ ~0.2 MB   │ 5min
ip:blocklist:*     │ 1,010       │ 500B      │ ~0.5 MB   │ 5min
ip:reputation:*    │ 5,000       │ 100B      │ ~0.5 MB   │ 1hr
stripe:event:*     │ ~1,000      │ 50B       │ ~0.05 MB  │ 72hr
settings:*         │ 2,000       │ 300B      │ ~0.6 MB   │ 5min
consent:*          │ 5,000       │ 200B      │ ~1.0 MB   │ 5min
compliance:*       │ 1,000       │ 300B      │ ~0.3 MB   │ 5min
onboarding:*       │ 500         │ 300B      │ ~0.15 MB  │ 60s
platform:*         │ 1           │ 2KB       │ ~0.002 MB │ varies
jwks:*             │ 1           │ 2KB       │ ~0.002 MB │ 1hr
locks:*            │ ~100 active │ 50B       │ ~0.005 MB │ <30s
───────────────────┼─────────────┼───────────┼───────────┼─────
SUBTOTAL (cache)   │ ~101,000    │           │ ~12 MB    │

BullMQ queues:
├─ Active jobs: ~200 at any time                         │ ~2 MB
├─ Completed jobs (retained 1000 per queue × 20 queues)  │ ~10 MB
├─ Failed jobs (retained 500 per queue × 20 queues)      │ ~5 MB
├─ Delayed jobs: ~5,000                                  │ ~2 MB
└─ BullMQ metadata (events, stalled checks)              │ ~1 MB
SUBTOTAL (BullMQ)  │                                     │ ~20 MB

REDIS OVERHEAD (data structures, fragmentation ~1.5x):   │ ~18 MB

TOTAL ESTIMATED:                                          ~50 MB

MEMORY BUDGET:
├─ Development:  128 MB (--maxmemory 128mb) → ~39% utilization
├─ Production:   512 MB (--maxmemory 512mb) → ~10% utilization
├─ Alert at:     70% utilization (358 MB prod)
├─ Scale trigger: 80% utilization (410 MB prod) → add memory or split instance
└─ Headroom: 4-5x growth before action needed (~5,000 orgs, ~50,000 users)

NOTE ON audit:last_hash:{orgId}:
├─ This key has NO TTL and must NEVER be evicted
├─ With allkeys-lru, it COULD be evicted under memory pressure
├─ DECISION: move audit hash chain anchor to PostgreSQL
│  └─ AuditHashChain table: orgId (PK), lastHash, updatedAt
│  └─ Read on first audit write per org per process (cached in-memory)
│  └─ Write on each audit batch (already writing to DB)
├─ This removes the ONLY persistent Redis key
└─ ALL Redis keys now have TTL → allkeys-lru is safe
```

---

## 9. Connection Topology — Separation of Concerns

```
THREE CONNECTIONS — WHY AND HOW:

┌─────────────────────────────────────────────────────────────────┐
│ NestJS Pod                                                      │
│                                                                  │
│  ┌─────────────┐    ┌─ CacheService (getOrSet, invalidate)     │
│  │ REDIS_CACHE  │◄───┤─ RedisService (get/set/pipeline/lua)    │
│  │ (connection) │    ├─ TenantCacheService                      │
│  └──────┬───────┘    ├─ TokenBlocklistService                   │
│         │            ├─ FeatureFlagService                      │
│         │            ├─ RateLimiterService                      │
│         │            └─ All other cache consumers               │
│         │                                                        │
│  ┌──────┴───────┐    ┌─ BullMQ Queue (addJob, addBulk)         │
│  │ REDIS_QUEUE  │◄───┤─ BullMQ Worker (process, concurrency)   │
│  │ (connection) │    ├─ @bull-board/nestjs (dashboard)          │
│  └──────┬───────┘    └─ 20 queues × ~2 conn each (BullMQ own) │
│         │                                                        │
│  ┌──────┴───────┐    ┌─ PubSubService.publish()                │
│  │ REDIS_PUBSUB │◄───┤─ PubSubService.subscribe()              │
│  │ (connection) │    └─ L1 cache invalidation listener          │
│  └──────┬───────┘                                               │
│         │                                                        │
└─────────┼────────────────────────────────────────────────────────┘
          │
          ▼
    ┌──────────┐
    │ Redis 7.4│
    └──────────┘

CONNECTION COUNT PER POD:
├─ Our connections: 3 (cache + queue + pubsub)
├─ BullMQ connections: ~40 (2 per queue worker: receiver + event)
├─ Total per pod: ~43
├─ With 4 pods: ~172 connections
├─ Redis default maxclients: 10,000
└─ Utilization: 1.7% → no concern

WHY PUBSUB NEEDS ITS OWN CONNECTION:
├─ After SUBSCRIBE, the connection is "subscriber mode"
├─ In subscriber mode: ONLY SUBSCRIBE, UNSUBSCRIBE, PSUBSCRIBE, PUNSUBSCRIBE allowed
├─ Cannot issue GET, SET, or any other command
├─ ioredis detects this and throws: "Connection in subscriber mode"
└─ Therefore: pubsub MUST be a separate connection
```

---

## 10. BullMQ Shared Configuration

```typescript
// src/redis/bullmq.config.ts

import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_QUEUE } from './redis.module';
import { DefaultJobOptions, QueueOptions, WorkerOptions } from 'bullmq';

@Injectable()
export class BullMQConfig {
  constructor(@Inject(REDIS_QUEUE) private readonly redis: Redis) {}

  getQueueOptions(queueName: string): QueueOptions {
    return {
      connection: this.redis.duplicate(), // BullMQ needs its own connection
      prefix: 'bull',
      defaultJobOptions: this.getDefaultJobOptions(queueName),
    };
  }

  getWorkerOptions(queueName: string, concurrency: number): WorkerOptions {
    return {
      connection: this.redis.duplicate(),
      prefix: 'bull',
      concurrency,
      limiter: this.getQueueLimiter(queueName),
      removeOnComplete: { count: 1000 },   // Keep last 1000 completed
      removeOnFail: { count: 500 },         // Keep last 500 failed
      stalledInterval: 30_000,              // Check for stalled jobs every 30s
      maxStalledCount: 2,                   // Retry stalled job max 2 times
      lockDuration: 60_000,                 // Job lock: 60s (extend on long jobs)
    };
  }

  private getDefaultJobOptions(queueName: string): DefaultJobOptions {
    const defaults: DefaultJobOptions = {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2_000,   // 2s, 4s, 8s
      },
      removeOnComplete: true,
      removeOnFail: false,  // Keep failed jobs for debugging
    };

    // Queue-specific overrides
    const overrides: Record<string, Partial<DefaultJobOptions>> = {
      'webhook-delivery': {
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 }, // 30s, 1m, 2m, 4m, 8m
      },
      'email': {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },  // 5s, 10s, 20s
      },
      'audit-write': {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },  // 1s, 2s, 4s, 8s, 16s
      },
      'data-export': {
        attempts: 2,
        backoff: { type: 'fixed', delay: 60_000 },       // Retry once after 1min
      },
    };

    return { ...defaults, ...overrides[queueName] };
  }

  private getQueueLimiter(queueName: string): { max: number; duration: number } | undefined {
    const limiters: Record<string, { max: number; duration: number }> = {
      'email': { max: 10, duration: 1_000 },          // 10 emails/second
      'webhook-delivery': { max: 50, duration: 1_000 }, // 50 deliveries/second
      'stripe-sync': { max: 5, duration: 1_000 },     // 5 Stripe calls/second
    };
    return limiters[queueName];
  }
}
```

```
BULLMQ REGISTRATION PATTERN:

// Each module registers its own queues using the shared config:

// src/audit/audit.module.ts
@Module({
  providers: [
    {
      provide: 'AUDIT_WRITE_QUEUE',
      useFactory: (config: BullMQConfig) => {
        return new Queue('audit-write', config.getQueueOptions('audit-write'));
      },
      inject: [BullMQConfig],
    },
    {
      provide: 'AUDIT_WRITE_WORKER',
      useFactory: (config: BullMQConfig) => {
        return new Worker('audit-write', auditWriteProcessor, config.getWorkerOptions('audit-write', 5));
      },
      inject: [BullMQConfig],
    },
  ],
})

BullMQ DASHBOARD:

// @bull-board/nestjs integration
// Platform admin can view queue status at /platform/queues
// Shows: active, waiting, completed, failed, delayed per queue
// See Platform Admin Dashboard plan for UI

import { BullBoardModule } from '@bull-board/nestjs';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';

BullBoardModule.forFeature({
  name: 'audit-write',
  adapter: BullMQAdapter,
});

ALL 20 QUEUES USE THIS SHARED CONFIG.
├─ Connection: from BullMQConfig (duplicated from REDIS_QUEUE)
├─ Prefix: bull: (separate from mcp: cache prefix)
├─ Default retries: 3 (overridden per queue)
├─ Completed job retention: 1000 per queue
├─ Failed job retention: 500 per queue
├─ Stalled check: every 30s
└─ Rate limiters: per queue (email, webhook, Stripe)
```

---

## 11. Redis Pub/Sub — Cross-Pod Cache Invalidation

```
THE PROBLEM:

Pod A updates org plan in DB → invalidates Redis cache → ✅
Pod B still has org context in L1 memory cache (60s TTL) → ❌ STALE

For up to 60 seconds, Pod B serves stale org context.

In most cases: acceptable (feature flags, settings are not mission-critical).
In some cases: dangerous (plan downgrade, org suspension, rate limit change).

THE FIX: Redis Pub/Sub for L1 cache invalidation
```

```typescript
// src/redis/pubsub.service.ts

import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CACHE, REDIS_PUBSUB } from './redis.module';

type InvalidationHandler = (key: string, orgId?: string) => void;

const INVALIDATION_CHANNEL = 'cache:invalidate';

@Injectable()
export class PubSubService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PubSubService.name);
  private readonly handlers = new Map<string, InvalidationHandler[]>();

  constructor(
    @Inject(REDIS_PUBSUB) private readonly subscriber: Redis,
    @Inject(REDIS_CACHE) private readonly publisher: Redis,
  ) {}

  async onModuleInit() {
    await this.subscriber.subscribe(INVALIDATION_CHANNEL);
    this.subscriber.on('message', (channel, message) => {
      if (channel !== INVALIDATION_CHANNEL) return;
      this.handleInvalidation(message);
    });
    this.logger.log('Subscribed to cache invalidation channel.');
  }

  async onModuleDestroy() {
    await this.subscriber.unsubscribe(INVALIDATION_CHANNEL);
  }

  async publishInvalidation(domain: string, orgId?: string): Promise<void> {
    const message = JSON.stringify({ domain, orgId, ts: Date.now() });
    await this.publisher.publish(INVALIDATION_CHANNEL, message);
  }

  onInvalidation(domain: string, handler: InvalidationHandler): void {
    const existing = this.handlers.get(domain) ?? [];
    existing.push(handler);
    this.handlers.set(domain, existing);
  }

  private handleInvalidation(raw: string): void {
    try {
      const { domain, orgId } = JSON.parse(raw);
      const handlers = this.handlers.get(domain) ?? [];
      for (const handler of handlers) {
        handler(domain, orgId);
      }
    } catch (err) {
      this.logger.error('Failed to process invalidation message', err);
    }
  }
}
```

```
USAGE EXAMPLE:

// In FeatureFlagService (Config/Quotas module):
constructor(private readonly pubsub: PubSubService) {
  // Listen for flag invalidation from other pods
  this.pubsub.onInvalidation('ff', (domain, orgId) => {
    if (orgId) {
      this.l1Cache.delete(`ff:${orgId}`);  // Clear in-memory Map
    } else {
      this.l1Cache.clear();
    }
  });
}

async updateFlag(orgId: string, key: string, value: boolean) {
  await this.db.update(...);
  await this.cache.del(`ff:${orgId}:${key}`);
  // Tell other pods to clear their L1 cache
  await this.pubsub.publishInvalidation('ff', orgId);
}

EVENTS THAT TRIGGER CROSS-POD INVALIDATION:
├─ ff: feature flag change (org-specific)
├─ tenant: org plan change, org suspension, org settings update
├─ rate: rate limit override change
├─ quota: quota limit change
├─ settings: org settings or security settings update
├─ ip: allowlist or blocklist change
└─ auth: session revocation (all sessions for org)

LATENCY:
├─ Redis Pub/Sub: < 1ms within same network
├─ After invalidation: next request to that pod will cache-miss → fresh data
├─ Worst case: 1 stale request per pod (the one in-flight during invalidation)
└─ Much better than 60s stale window
```

---

## 12. Lua Scripts — Atomic Operations

```
WHY LUA SCRIPTS:

Redis commands in a pipeline execute sequentially but NOT atomically.
Between ZADD and ZCARD, another client could modify the ZSET.
Lua scripts run atomically on the Redis server — no interleaving.

For rate limiting (ZSET sliding window), atomicity prevents:
├─ Race condition: two requests both check count=99, both proceed (limit=100)
├─ Result: 101 requests allowed (off-by-one violation)
└─ Lua script: check + add + trim in single atomic operation
```

```typescript
// src/redis/lua-scripts.ts

export const SLIDING_WINDOW_RATE_LIMIT = `
  -- KEYS[1]: the rate limit key (e.g., rate:window:{orgId}:{limitKey})
  -- ARGV[1]: current timestamp (ms)
  -- ARGV[2]: window size (ms)
  -- ARGV[3]: max requests in window
  -- ARGV[4]: unique request ID (member to add)
  -- Returns: { allowed (0/1), current_count, ttl_ms }

  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])
  local member = ARGV[4]

  local window_start = now - window

  -- 1. Remove expired entries
  redis.call('ZREMRANGEBYSCORE', key, '-inf', window_start)

  -- 2. Count current entries
  local count = redis.call('ZCARD', key)

  -- 3. Check limit
  if count >= limit then
    -- Get oldest entry to compute retry-after
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local retry_after = 0
    if #oldest > 0 then
      retry_after = tonumber(oldest[2]) + window - now
    end
    return {0, count, retry_after}
  end

  -- 4. Add new entry
  redis.call('ZADD', key, now, member)

  -- 5. Set TTL (window size + buffer)
  redis.call('PEXPIRE', key, window + 1000)

  return {1, count + 1, 0}
`;

export const ATOMIC_DEDUP = `
  -- KEYS[1]: dedup key
  -- ARGV[1]: TTL in seconds
  -- Returns: 1 if new (proceed), 0 if duplicate (skip)

  local result = redis.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[1])
  if result then
    return 1
  end
  return 0
`;
```

```typescript
// src/redis/lua-script.service.ts

import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { RedisService } from './redis.service';
import * as crypto from 'crypto';
import * as scripts from './lua-scripts';

@Injectable()
export class LuaScriptService implements OnModuleInit {
  private readonly logger = new Logger(LuaScriptService.name);
  private readonly shaCache = new Map<string, string>();

  constructor(private readonly redis: RedisService) {}

  async onModuleInit() {
    // Pre-load all scripts into Redis's script cache
    for (const [name, script] of Object.entries(scripts)) {
      const sha = crypto.createHash('sha1').update(script).digest('hex');
      this.shaCache.set(name, sha);
      this.logger.debug(`Lua script ${name}: SHA ${sha}`);
    }
  }

  async slidingWindowRateLimit(
    key: string,
    windowMs: number,
    maxRequests: number,
  ): Promise<{ allowed: boolean; count: number; retryAfterMs: number }> {
    const now = Date.now();
    const member = `${now}:${crypto.randomUUID()}`;

    const result = (await this.redis.evalLua(
      scripts.SLIDING_WINDOW_RATE_LIMIT,
      [key],
      [now, windowMs, maxRequests, member],
    )) as [number, number, number];

    return {
      allowed: result[0] === 1,
      count: result[1],
      retryAfterMs: result[2],
    };
  }

  async atomicDedup(key: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.redis.evalLua(
      scripts.ATOMIC_DEDUP,
      [key],
      [ttlSeconds],
    );
    return result === 1;
  }
}
```

---

## 13. Distributed Locking — Redlock Pattern

```typescript
// src/redis/lock.service.ts

import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CACHE } from './redis.module';
import { randomUUID } from 'crypto';
import { Counter } from 'prom-client';

@Injectable()
export class LockService {
  private readonly logger = new Logger(LockService.name);
  private readonly lockAcquired: Counter;
  private readonly lockFailed: Counter;
  private readonly lockValues = new Map<string, string>();

  private static readonly UNLOCK_LUA = `
    if redis.call("GET", KEYS[1]) == ARGV[1] then
      return redis.call("DEL", KEYS[1])
    else
      return 0
    end
  `;

  constructor(@Inject(REDIS_CACHE) private readonly redis: Redis) {
    this.lockAcquired = new Counter({
      name: 'redis_lock_acquired_total',
      help: 'Distributed locks acquired',
      labelNames: ['resource'],
    });
    this.lockFailed = new Counter({
      name: 'redis_lock_failed_total',
      help: 'Distributed lock acquisition failures',
      labelNames: ['resource'],
    });
  }

  async acquire(key: string, ttlMs: number): Promise<boolean> {
    const value = randomUUID();
    const ttlSeconds = Math.ceil(ttlMs / 1000);

    const result = await this.redis.set(
      key, value, 'EX', ttlSeconds, 'NX',
    );

    if (result === 'OK') {
      this.lockValues.set(key, value);
      this.lockAcquired.inc({ resource: this.extractResource(key) });
      return true;
    }

    this.lockFailed.inc({ resource: this.extractResource(key) });
    return false;
  }

  async release(key: string): Promise<boolean> {
    const value = this.lockValues.get(key);
    if (!value) return false;

    const result = await this.redis.eval(
      LockService.UNLOCK_LUA,
      1,
      key,
      value,
    );

    this.lockValues.delete(key);
    return result === 1;
  }

  async withLock<T>(
    key: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<T | null> {
    const acquired = await this.acquire(key, ttlMs);
    if (!acquired) return null;

    try {
      return await fn();
    } finally {
      await this.release(key);
    }
  }

  private extractResource(key: string): string {
    return key.split(':').slice(0, 2).join(':');
  }
}
```

```
LOCK USAGE ACROSS MODULES:

Lock Key                        │ TTL    │ Used For
────────────────────────────────┼────────┼──────────────────────────────
lock:cache:{key}                │ 5s     │ Cache stampede prevention
lock:key_rotation               │ 300s   │ JWT key rotation (one pod only)
lock:org_provision:{orgId}      │ 60s    │ Prevent duplicate org provisioning
lock:org_purge:{orgId}          │ 300s   │ Prevent concurrent org deletion
lock:data_export:{orgId}        │ 600s   │ One export at a time per org
lock:usage_aggregation:{period} │ 120s   │ One aggregation worker at a time
lock:geoip_update               │ 600s   │ One MaxMind download at a time
lock:retention_cleanup          │ 600s   │ One retention sweep at a time
lock:pii_scan                   │ 3600s  │ One PII scan at a time

WHY NOT REDLOCK (multi-instance):
├─ Redlock requires 3+ independent Redis instances
├─ We have 1 instance (+ Sentinel replica)
├─ Sentinel replica is a copy, not independent → Redlock doesn't apply
├─ Single-instance lock with SET NX EX is sufficient
├─ Lua-based release (check value before DEL) prevents accidental unlock
└─ If we move to Redis Cluster: still single logical instance → SET NX EX works
```

---

## 14. Cache Stampede Protection

```
WHAT IS A CACHE STAMPEDE:

1. Popular key expires (e.g., tenant:org:acme TTL=300s)
2. 100 concurrent requests arrive for org acme
3. All 100 find cache miss
4. All 100 query PostgreSQL for org context
5. PostgreSQL spikes to 100 concurrent queries
6. All 100 write to Redis cache
7. 99 redundant DB queries + 99 redundant cache writes

THIS IS THE #1 CAUSE OF "CACHE THAT MAKES THINGS WORSE":
├─ Without cache: 100 requests → 100 sequential DB queries
├─ With naive cache: 100 requests → 1 cache hit + then 100 concurrent DB queries on expiry
└─ With stampede protection: 100 requests → 1 cache hit + then 1 DB query on expiry

PROTECTION STRATEGY (already implemented in CacheService.getOrSet):

1. First request acquires lock: lock:cache:{key}
2. Remaining 99 requests try to acquire → fail → wait 200ms → retry cache
3. First request queries DB → stores in cache → releases lock
4. Remaining 99 requests: retry finds cache populated → return cached value

EARLY EXPIRATION (probabilistic):
├─ Alternative to locking: XFetch algorithm
├─ Key has TTL=300s, but at ~280s (within last 7%), some requests proactively refresh
├─ Probability of refresh increases as expiry approaches
├─ Result: key is refreshed before expiry → no stampede
├─ Trade-off: slightly more refreshes, but zero lock contention
├─ VERDICT: use locking for now (simpler). Add XFetch if lock contention appears.
```

---

## 15. Failure Mode Policy — Fail-Open vs. Fail-Closed

```
WHEN REDIS IS DOWN, WHAT HAPPENS?

This is the most important operational decision for Redis:
├─ Fail-OPEN: service continues without Redis (degraded, no cache, no rate limit)
├─ Fail-CLOSED: service returns error (safe, but unavailable)
├─ Which one depends on what Redis is doing for that service

POLICY:
```

```
Service                  │ Fail Mode │ Reason
─────────────────────────┼───────────┼─────────────────────────────────────
CacheService (general)   │ OPEN      │ Cache miss → DB query (slower, correct)
TokenBlocklistService    │ CLOSED    │ Cannot verify if JWT is revoked → must reject
                         │           │ (accepting a revoked JWT = security breach)
SessionCountService      │ OPEN      │ Can't count sessions → allow login (degraded)
RateLimiterService       │ OPEN      │ Can't rate limit → allow request (risk: abuse)
                         │           │ (Cloudflare WAF provides backup rate limiting)
FeatureFlagService       │ OPEN      │ Cache miss → DB query → still works
                         │           │ L1 in-memory cache covers brief Redis outage
QuotaService             │ OPEN      │ Can't check quota → allow (log for manual review)
TenantCacheService       │ OPEN      │ Cache miss → DB query (slower, correct)
IpAllowlistCache         │ OPEN      │ Can't check allowlist → allow (log, rely on auth)
                         │           │ NOTE: deliberate choice; WAF handles blocking
IpBlocklistCache         │ CLOSED    │ Can't check blocklist → must reject
                         │           │ (allowing a blocklisted IP = security breach)
StripeEventDedup         │ OPEN      │ Can't dedup → reprocess (idempotent handlers)
AuditBatchWriter         │ OPEN      │ BullMQ down → write audit inline (slower, correct)
WebhookDelivery          │ OPEN      │ BullMQ down → queue in DB fallback table
CSRFTokenValidation      │ OPEN      │ CSRF via double-submit cookie (no Redis needed)
JWKSCache                │ OPEN      │ Cache miss → read keys from DB directly
UsageMeterService        │ OPEN      │ Can't meter → log locally, aggregate later
PubSubService            │ OPEN      │ Can't invalidate → L1 cache stale (up to TTL)

FAIL-CLOSED SERVICES (2):
├─ TokenBlocklistService: security-critical (revoked JWT detection)
└─ IpBlocklistCache: security-critical (blocked IP enforcement)
```

```typescript
// Implementation pattern for fail-open:

// src/redis/redis-resilient.decorator.ts

export function FailOpen(defaultValue?: any) {
  return function (target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value;
    descriptor.value = async function (...args: any[]) {
      try {
        return await originalMethod.apply(this, args);
      } catch (err) {
        const logger = new Logger(target.constructor.name);
        logger.error(`Redis fail-open on ${propertyKey}: ${err.message}`);
        // Prometheus counter: redis_failopen_total{service, method}
        return defaultValue ?? null;
      }
    };
    return descriptor;
  };
}

// Usage:
@FailOpen(null) // Returns null on Redis failure → cache miss → DB query
async get<T>(key: string): Promise<T | null> { ... }

@FailOpen(true) // Returns true on Redis failure → allow request
async checkRateLimit(...): Promise<boolean> { ... }
```

```typescript
// Implementation pattern for fail-closed:

// In TokenBlocklistService:
async isRevoked(jti: string): Promise<boolean> {
  try {
    return await this.redis.exists(`auth:blocklist:jti:${jti}`);
  } catch (err) {
    this.logger.error(`Redis fail-CLOSED: cannot check JTI blocklist — rejecting token.`);
    // CRITICAL: when we can't verify, we MUST reject
    // A false positive (valid token rejected) is better than
    // a false negative (revoked token accepted)
    return true; // Treat as revoked → user must re-authenticate
  }
}
```

---

## 16. Redis Sentinel — Production HA

```
WHY SENTINEL (not Cluster):

Redis Sentinel:
├─ Automatic failover: primary dies → sentinel promotes replica → clients reconnect
├─ Monitoring: sentinels monitor all Redis nodes
├─ Notification: alerts on failover events
├─ Configuration: 3 sentinels, 1 primary, 1 replica
├─ Use case: single-shard HA (all data on one node)
├─ Complexity: low (no data sharding, no slot management)
└─ Our data fits in 512MB → single shard is sufficient

Redis Cluster:
├─ Data sharding across 3+ nodes (16384 hash slots)
├─ Use case: data > single node memory, or > single node throughput
├─ Complexity: high (cross-slot issues, MULTI/EXEC limitations, Lua key constraints)
├─ We don't need: our data is ~50MB (well within single node)
└─ VERDICT: premature. Migrate to Cluster when data exceeds ~4GB or 50K ops/sec.

SENTINEL ARCHITECTURE:

  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐
  │ Sentinel 1  │    │ Sentinel 2  │    │ Sentinel 3  │
  │ (port 26379)│    │ (port 26379)│    │ (port 26379)│
  └──────┬──────┘    └──────┬──────┘    └──────┬──────┘
         │                  │                  │
         └────────┬─────────┴────────┬─────────┘
                  ▼                  ▼
         ┌──────────────┐   ┌──────────────┐
         │ Redis Primary │──►│ Redis Replica │
         │ (port 6379)   │   │ (port 6380)   │
         │ read + write  │   │ read only     │
         └──────────────┘   └──────────────┘

IOREDIS SENTINEL CONFIG:

const client = new Redis({
  sentinels: [
    { host: 'sentinel-1.internal', port: 26379 },
    { host: 'sentinel-2.internal', port: 26379 },
    { host: 'sentinel-3.internal', port: 26379 },
  ],
  name: 'mcp-primary',       // Sentinel master name
  sentinelPassword: '...',   // If sentinels are password-protected
  password: '...',            // Redis auth password
  enableTLSForSentinelMode: true,
  db: 0,
  keyPrefix: 'mcp:',
  // ... all other options from Section 4
});

FAILOVER BEHAVIOR:
├─ Primary dies → Sentinel detects (default: 30s quorum)
├─ Sentinel promotes replica to primary (~5-10s)
├─ ioredis detects via Sentinel → reconnects to new primary (~1s)
├─ Total downtime: ~35-45 seconds
├─ During failover: commands queue in ioredis offline queue
├─ After failover: queued commands execute on new primary
├─ BullMQ: retries stalled jobs automatically
└─ Cache: misses during failover → DB queries (fail-open)

WHEN TO USE SENTINEL:
├─ Production: always (single Redis = single point of failure)
├─ Staging: optional (depends on SLA requirements)
├─ Development: never (single instance is fine)
└─ Controlled by: REDIS_MODE env var (standalone | sentinel)

CLOUD ALTERNATIVE:
├─ AWS ElastiCache Redis (Multi-AZ): built-in Sentinel-like failover
├─ No Sentinel configuration needed (AWS handles it)
├─ ioredis connects to primary endpoint (AWS handles redirection)
├─ app.set('trust proxy') works with ElastiCache
└─ If using ElastiCache: skip Sentinel, use primary endpoint + TLS
```

---

## 17. Persistence Strategy — RDB + AOF

```
REDIS PERSISTENCE — TWO MECHANISMS:

RDB (Redis Database):
├─ Point-in-time snapshots to disk
├─ Binary format, compact
├─ Configurable: save after N changes in M seconds
├─ Recovery: fast (load binary snapshot)
├─ Data loss: changes since last snapshot
└─ CPU: fork() for background save (brief spike)

AOF (Append Only File):
├─ Logs every write operation
├─ Text format, larger
├─ Configurable: fsync every second, every write, or never
├─ Recovery: replay all operations (slower for large files)
├─ Data loss: at most 1 second of writes (with everysec)
├─ CPU: minimal (append to file, periodic rewrite)

CONFIGURATION BY ENVIRONMENT:

Development:
├─ AOF only: --appendonly yes, --appendfsync everysec
├─ RDB disabled: --save ""
├─ Volume: redis_data:/data (persist across docker-compose restarts)
├─ Reason: minimal config, sufficient for dev

Production:
├─ BOTH RDB + AOF for maximum durability
├─ RDB: save 900 1, save 300 10, save 60 10000
│  (save if: 1 change in 15min, 10 changes in 5min, 10K changes in 1min)
├─ AOF: --appendonly yes, --appendfsync everysec
├─ AOF rewrite: auto-rewrite at 100% growth, min size 64MB
├─ Reason: RDB for fast recovery, AOF for minimal data loss

BACKUP STRATEGY:
├─ RDB snapshots: copy to S3 every hour (cron on Redis host)
├─ Retention: 24 hourly + 7 daily + 4 weekly snapshots
├─ AOF: no separate backup (restored from RDB + replayed from AOF)
├─ Recovery SLA: < 15 minutes (restore RDB, replay AOF)
├─ Test: monthly restore drill (restore to staging from production backup)

WHAT HAPPENS IF REDIS DATA IS LOST:
├─ Cache keys: self-healing (cache-aside pattern refreshes from DB)
├─ BullMQ jobs: delayed/waiting jobs are lost → manual requeue required
│  └─ Mitigation: audit-retention and usage-aggregation cron jobs re-enqueue on schedule
├─ Session blocklist: revoked tokens become valid until they naturally expire (15min max)
│  └─ Mitigation: short JWT access token lifetime (15min)
├─ Rate limit windows: reset to zero → brief window of unlimited access
│  └─ Mitigation: Cloudflare WAF rate limiting (Layer 7 backup)
├─ Usage counters: current period lost → gaps in usage metrics
│  └─ Mitigation: hourly DB aggregation captures most data
└─ VERDICT: Redis data loss is recoverable. DB is the source of truth for everything.
```

---

## 18. Health Checks & Readiness Probes

```typescript
// src/redis/redis.health.ts

import { Inject, Injectable, Logger } from '@nestjs/common';
import { HealthCheckError, HealthIndicator, HealthIndicatorResult } from '@nestjs/terminus';
import Redis from 'ioredis';
import { REDIS_CACHE } from './redis.module';

@Injectable()
export class RedisHealthIndicator extends HealthIndicator {
  private readonly logger = new Logger(RedisHealthIndicator.name);

  constructor(@Inject(REDIS_CACHE) private readonly redis: Redis) {
    super();
  }

  async isHealthy(key = 'redis'): Promise<HealthIndicatorResult> {
    try {
      // 1. PING — is Redis responding?
      const pingStart = Date.now();
      await this.redis.ping();
      const latencyMs = Date.now() - pingStart;

      // 2. INFO memory — is memory usage acceptable?
      const info = await this.redis.info('memory');
      const usedMemory = this.parseInfoField(info, 'used_memory');
      const maxMemory = this.parseInfoField(info, 'maxmemory');
      const memoryUsagePercent = maxMemory > 0 ? (usedMemory / maxMemory) * 100 : 0;

      // 3. INFO clients — connection count
      const clientInfo = await this.redis.info('clients');
      const connectedClients = this.parseInfoField(clientInfo, 'connected_clients');

      // Health check thresholds
      if (latencyMs > 100) {
        this.logger.warn(`Redis latency high: ${latencyMs}ms`);
      }
      if (memoryUsagePercent > 90) {
        throw new Error(`Redis memory critical: ${memoryUsagePercent.toFixed(1)}%`);
      }

      return this.getStatus(key, true, {
        latencyMs,
        memoryUsagePercent: parseFloat(memoryUsagePercent.toFixed(1)),
        connectedClients,
        status: this.redis.status,
      });
    } catch (err: any) {
      throw new HealthCheckError(
        `Redis health check failed: ${err.message}`,
        this.getStatus(key, false, { error: err.message }),
      );
    }
  }

  private parseInfoField(info: string, field: string): number {
    const match = info.match(new RegExp(`${field}:(\\d+)`));
    return match ? parseInt(match[1], 10) : 0;
  }
}
```

```
HEALTH CHECK ENDPOINTS:

GET /health/ready (Kubernetes readiness probe):
├─ Checks: Redis PING, PostgreSQL query, disk space
├─ If Redis DOWN: pod marked not-ready → traffic routed to other pods
├─ Timeout: 5 seconds
└─ Interval: 10 seconds

GET /health/live (Kubernetes liveness probe):
├─ Checks: process alive, event loop not blocked
├─ Does NOT check Redis (liveness ≠ dependency health)
├─ If fails: pod restarted
└─ Interval: 30 seconds

HEALTH RESPONSE:
{
  "status": "ok",
  "info": {
    "redis": {
      "status": "up",
      "latencyMs": 1,
      "memoryUsagePercent": 9.8,
      "connectedClients": 45,
      "status": "ready"
    }
  }
}
```

---

## 19. Monitoring & Alerting — redis_exporter

```
REDIS EXPORTER:

redis_exporter (oliver006/redis_exporter) — exposes Redis metrics as Prometheus endpoint

Docker Compose:
  redis-exporter:
    image: oliver006/redis_exporter:v1.62.0
    ports:
      - "9121:9121"
    environment:
      REDIS_ADDR: redis://redis:6379
      REDIS_PASSWORD: ${REDIS_PASSWORD}
    depends_on:
      - redis

Prometheus scrape config:
  - job_name: 'redis'
    static_configs:
      - targets: ['redis-exporter:9121']

KEY METRICS TO MONITOR:

Performance:
├─ redis_commands_processed_total         — throughput
├─ redis_commands_duration_seconds_total   — latency
├─ redis_slowlog_length                   — slow queries (>10ms)
├─ redis_keyspace_hits_total              — cache hits
├─ redis_keyspace_misses_total            — cache misses
├─ HIT RATIO = hits / (hits + misses)    — should be >90%
└─ redis_net_input_bytes_total            — network I/O

Memory:
├─ redis_memory_used_bytes                — current usage
├─ redis_memory_max_bytes                 — maxmemory config
├─ redis_memory_fragmentation_ratio       — should be 1.0-1.5
├─ redis_evicted_keys_total               — LRU evictions
└─ redis_expired_keys_total               — TTL expirations

Connections:
├─ redis_connected_clients                — current connections
├─ redis_rejected_connections_total       — maxclients reached
├─ redis_blocked_clients                  — BRPOP/BLPOP blocked
└─ redis_client_recent_max_input_buffer_bytes — largest request

Replication (Sentinel):
├─ redis_connected_slaves                 — should be 1 (primary)
├─ redis_master_repl_offset               — replication position
├─ redis_slave_repl_offset                — replica position
├─ replication_lag = master_offset - slave_offset — should be <1000
└─ redis_master_link_status               — up/down

Persistence:
├─ redis_rdb_last_save_timestamp_seconds  — last RDB save
├─ redis_rdb_changes_since_last_save      — pending changes
├─ redis_aof_rewrite_in_progress          — AOF rewrite
└─ redis_loading                          — loading data from disk

APPLICATION-LEVEL METRICS (from RedisService + CacheService):
├─ redis_command_duration_seconds{command} — per-command latency (ours)
├─ redis_command_errors_total{command}     — per-command errors (ours)
├─ cache_hits_total{key_prefix}            — cache hits by domain
├─ cache_misses_total{key_prefix}          — cache misses by domain
├─ redis_lock_acquired_total{resource}     — locks acquired
├─ redis_lock_failed_total{resource}       — lock contention
└─ redis_failopen_total{service,method}    — fail-open triggers

GRAFANA DASHBOARD:

Redis Operations Dashboard (6 rows):
├─ Row 1: Overview
│  ├─ Panel: Commands/sec (rate)
│  ├─ Panel: Hit Ratio (%) — gauge, green >95%, yellow >90%, red <90%
│  ├─ Panel: Memory Usage (%) — gauge
│  └─ Panel: Connected Clients — stat
├─ Row 2: Latency
│  ├─ Panel: Command Latency (p50, p95, p99 by command) — heatmap
│  ├─ Panel: Slow Log Count — time series
│  └─ Panel: Slow Log Entries — table
├─ Row 3: Memory
│  ├─ Panel: Memory Used vs Max — time series (area, with threshold)
│  ├─ Panel: Evictions/sec — time series
│  ├─ Panel: Fragmentation Ratio — time series
│  └─ Panel: Key Count by DB — stat
├─ Row 4: Cache (application-level)
│  ├─ Panel: Hit/Miss by Domain — stacked bar
│  ├─ Panel: Cache Stampede Locks — time series
│  ├─ Panel: Fail-Open Events — time series
│  └─ Panel: Invalidation Events — time series
├─ Row 5: BullMQ Queues
│  ├─ Panel: Active Jobs (per queue) — stacked area
│  ├─ Panel: Failed Jobs (per queue) — time series
│  ├─ Panel: Queue Depth (waiting) — time series
│  └─ Panel: Job Duration (p50, p95) — time series
└─ Row 6: Replication (Sentinel)
   ├─ Panel: Replication Lag — time series
   ├─ Panel: Master/Replica Status — state timeline
   └─ Panel: Failover Count — stat

ALERTS:
├─ redis_memory_used_bytes / redis_memory_max_bytes > 0.70 → WARN
├─ redis_memory_used_bytes / redis_memory_max_bytes > 0.85 → CRITICAL
├─ redis_fragmentation_ratio > 2.0 → WARN (excessive fragmentation)
├─ redis_fragmentation_ratio < 1.0 → WARN (swapping to disk)
├─ redis_slowlog_length > 10 → WARN (>10 slow queries)
├─ redis_rejected_connections_total increase > 0 → CRITICAL
├─ redis_connected_clients > 500 → WARN (connection leak?)
├─ redis_evicted_keys_total rate > 100/min → WARN (memory pressure)
├─ redis_keyspace_hits / (hits + misses) < 0.90 → WARN (low hit ratio)
├─ replication_lag > 10000 → WARN (replica falling behind)
├─ redis_master_link_status == 0 → CRITICAL (replica disconnected)
├─ redis_failopen_total rate > 10/min → CRITICAL (Redis connectivity issues)
└─ redis_rdb_last_save_timestamp > 2 hours ago → WARN (backup overdue)
```

---

## 20. Graceful Shutdown — Connection Draining

```typescript
// Graceful shutdown is coordinated between:
// 1. API Gateway (drain HTTP requests)
// 2. Redis Module (close connections)
// 3. BullMQ Workers (stop processing)

// SHUTDOWN ORDER (critical):

// Step 1: Stop accepting new HTTP requests (API Gateway plan)
// Step 2: Stop BullMQ workers (finish current jobs, don't take new ones)
// Step 3: Wait for in-flight jobs to complete (timeout: 30s)
// Step 4: Flush cache writes (pipeline.exec() for any buffered commands)
// Step 5: Unsubscribe pub/sub channels
// Step 6: Close Redis connections (QUIT — graceful, not DISCONNECT)
// Step 7: Process exits

// In AppModule:
enableShutdownHooks(); // NestJS calls onModuleDestroy in reverse dependency order

// BullMQ Worker shutdown:
// Each worker module:
async onModuleDestroy() {
  await this.worker.close(); // Finishes current job, stops taking new ones
}

// RedisModule.onModuleDestroy() (Section 4) runs AFTER all consumer modules
// because RedisModule is @Global and imported first → destroyed last

// TIMEOUT:
// Total graceful shutdown budget: 30 seconds
// After 30s: process.exit(1) (force kill)
// Kubernetes terminationGracePeriodSeconds: 35 (5s buffer)

// WHAT HAPPENS IF SHUTDOWN IS NOT GRACEFUL:
// ├─ In-flight BullMQ jobs: marked as stalled → retried by another pod
// ├─ In-flight Redis commands: connection dropped → client error
// ├─ Pub/sub subscriptions: cleaned up by Redis (client disconnect)
// ├─ Locks: TTL-based → auto-expire (no manual cleanup needed)
// └─ Cache: stale entries expire via TTL → no orphaned data
```

---

## 21. Key Expiry Hygiene & Eviction

```
EVERY KEY MUST HAVE A TTL (except managed lifecycle keys)

TTL TIERS:

Tier 1 — Hot (60s):
├─ onboarding:org:{orgId}  — changes rarely, read on every dashboard load
└─ In-memory L1 cache (not Redis — Map inside FeatureFlagService)

Tier 2 — Warm (300s / 5min):
├─ tenant:org:{orgId}      — read on every authenticated request
├─ tenant:slug:{slug}       — read on every slug-based request
├─ tenant:apikey:{hash}     — read on every API key request
├─ ff:{orgId}:{key}         — read on every feature-gated request
├─ quota:{orgId}:{key}      — read on quota enforcement
├─ rate:limit:{orgId}:{key} — read on rate limiting
├─ settings:org:{orgId}     — read on settings pages
├─ settings:security:{orgId}— read on every auth request
├─ ip:allowlist:{orgId}     — read on every request (if enabled)
├─ ip:blocklist:*           — read on every request
├─ consent:user:{userId}    — read on consent-gated pages
└─ compliance:score:{orgId} — read on compliance dashboard

Tier 3 — Cool (3600s / 1hr):
├─ ip:reputation:{ip}       — external API enrichment (slow to fetch)
├─ jwks:public              — JWKS rarely changes (90-day rotation)
└─ platform:overview        — admin stats (not time-critical)

Tier 4 — Long (24h-72h):
├─ quota:alert:{orgId}:{key} — dedup: one warning per 24h
└─ stripe:event:{eventId}    — dedup: 72h (Stripe retry window)

Tier 5 — Sliding Window:
├─ auth:blocklist:jti:{uuid} — remaining JWT lifetime (max 900s)
├─ auth:blocklist:session:*  — 900s (max access token lifetime)
├─ rate:window:{orgId}:{key} — window duration (e.g., 60s, 900s)
├─ usage:*:min:*             — 120s (2min, overlaps for aggregation)
└─ usage:*:hr:*              — 7200s (2hr, overlaps for aggregation)

NO-TTL KEYS (managed by application lifecycle):
├─ auth:sessions:user:{userId} — SET of session IDs
│  └─ Members added on login, removed on logout/expiry
│  └─ Empty set: auto-deleted (Redis removes empty sets)
│  └─ Safety net: if orphaned → no memory impact (tiny per user)
├─ auth:sessions:org:{orgId} — SET of session IDs
│  └─ Same lifecycle as sessions:user:*
└─ audit:last_hash:{orgId} — MOVED TO DB (no more persistent Redis keys)

KEY EXPIRY AUDIT (cron job, weekly):

@Cron('0 4 * * 0') // Sunday 4 AM UTC
async auditKeyTtls() {
  // SCAN all keys, check for missing TTL
  const noTtl = [];
  let cursor = '0';
  do {
    const [next, keys] = await this.redis.scan(cursor, 'COUNT', 100);
    cursor = next;
    for (const key of keys) {
      const ttl = await this.redis.ttl(key);
      if (ttl === -1) { // -1 means no TTL
        // Ignore known no-TTL keys (sessions:*)
        if (!key.startsWith('auth:sessions:')) {
          noTtl.push(key);
        }
      }
    }
  } while (cursor !== '0');

  if (noTtl.length > 0) {
    this.logger.warn(`Found ${noTtl.length} keys without TTL`, noTtl.slice(0, 10));
    // Alert: redis_keys_without_ttl gauge
  }
}
```

---

## 22. Security — Redis Auth, TLS, Network

```
REDIS AUTHENTICATION:

Development:
├─ No password (requirepass disabled)
├─ Accessible only from Docker network
└─ No TLS

Production:
├─ requirepass: strong password (32+ characters, from Secrets Manager)
├─ ACL users (Redis 7 ACL):
│
│  # Default user: disabled (no anonymous access)
│  user default off
│
│  # Application user: full access to keys with mcp: prefix
│  user mcp-app on >$REDIS_PASSWORD ~mcp:* ~bull:* +@all
│
│  # Exporter user: read-only for monitoring
│  user mcp-exporter on >$EXPORTER_PASSWORD ~* +info +ping +cluster +slowlog +config|get
│
│  # Sentinel user: replication commands
│  user mcp-sentinel on >$SENTINEL_PASSWORD +@all
│
├─ Password rotation: quarterly (with rolling restart)
└─ No KEYS, FLUSHALL, FLUSHDB for application user (add: -@dangerous)

NETWORK SECURITY:

Development:
├─ Docker network: redis not exposed to host (port mapping optional)
└─ bind: 0.0.0.0 (within Docker network only)

Production:
├─ VPC: Redis in private subnet (no public IP)
├─ Security group: allow inbound 6379 from NestJS pods only
├─ bind: private IP only (not 0.0.0.0)
├─ protected-mode: yes (reject connections without password)
└─ No SSH to Redis host (access via Session Manager or bastion)

TLS (production):

ioredis TLS config:
const client = new Redis({
  host: '...',
  port: 6380,           // TLS port (ElastiCache)
  tls: {
    rejectUnauthorized: true,
    ca: [fs.readFileSync('/path/to/redis-ca.pem')],
  },
  // ... other options
});

├─ ElastiCache: TLS enabled by default, uses AWS CA
├─ Self-managed: Redis 7 supports --tls-port, --tls-cert-file, --tls-key-file
├─ mTLS: optional (client certificate authentication)
└─ Performance: ~5% overhead (acceptable for security)

DANGEROUS COMMANDS (disable in production):

rename-command FLUSHALL ""     # Prevent accidental data loss
rename-command FLUSHDB ""      # Prevent accidental data loss
rename-command DEBUG ""        # Prevent debug probing
rename-command CONFIG ""       # Prevent runtime config changes
# NOTE: KEYS is used by our scanKeys() → keep enabled but monitor via slowlog
# SCAN is preferred over KEYS for production use (already used in CacheService)
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  REDIS OPERATIONS — CONSUMED BY EVERY MODULE                       │
│                                                                      │
│  Auth (Session/Token):                                              │
│  ├─ TokenBlocklistService → RedisService (auth:blocklist:jti:*)    │
│  ├─ SessionCountService → RedisService (auth:sessions:user:*)      │
│  └─ KeyRotationService → CacheService (jwks:public)                │
│                                                                      │
│  Tenant Context:                                                     │
│  ├─ TenantCacheService → CacheService.getOrSet (tenant:org:*)      │
│  ├─ Slug resolution → CacheService (tenant:slug:*)                 │
│  └─ API key resolution → CacheService (tenant:apikey:*)            │
│                                                                      │
│  Config/Quotas/Feature Flags:                                       │
│  ├─ FeatureFlagService → CacheService + L1 Map (ff:*)              │
│  ├─ QuotaService → CacheService (quota:*)                          │
│  ├─ RateLimiterService → LuaScriptService (rate:window:*)          │
│  ├─ UsageMeterService → RedisService.incr (usage:*)                │
│  └─ L1 invalidation → PubSubService (ff, quota, rate changes)      │
│                                                                      │
│  Billing (Webhook Inbound):                                         │
│  ├─ EventDedup → RedisService.setnx (stripe:event:*)               │
│  └─ WebhookRetryQueue → BullMQConfig (webhook-retry)               │
│                                                                      │
│  Webhook Outbound:                                                   │
│  └─ DeliveryQueue → BullMQConfig (webhook-delivery)                │
│                                                                      │
│  Audit Log:                                                         │
│  ├─ BatchWriter → BullMQConfig (audit-write)                       │
│  ├─ RetentionJob → BullMQConfig (audit-retention)                  │
│  └─ Hash chain → PostgreSQL (MOVED from Redis)                     │
│                                                                      │
│  IP Allowlisting:                                                    │
│  ├─ AllowlistCache → CacheService (ip:allowlist:*)                 │
│  ├─ BlocklistCache → CacheService (ip:blocklist:*)                 │
│  ├─ ReputationCache → CacheService (ip:reputation:*)               │
│  └─ GeoIPUpdate → BullMQConfig (geoip-update)                     │
│                                                                      │
│  Settings:                                                           │
│  └─ SettingsCache → CacheService (settings:org:*, settings:security:*)│
│                                                                      │
│  Compliance:                                                         │
│  ├─ ConsentCache → CacheService (consent:user:*)                   │
│  ├─ ComplianceScoreCache → CacheService (compliance:score:*)       │
│  ├─ DSARQueue → BullMQConfig (dsar-processing)                     │
│  ├─ BreachNotification → BullMQConfig (breach-notification)        │
│  ├─ RetentionCleanup → BullMQConfig (retention-cleanup)            │
│  └─ PIIScan → BullMQConfig (pii-scan)                              │
│                                                                      │
│  Onboarding:                                                         │
│  └─ OnboardingCache → CacheService (onboarding:org:*)              │
│                                                                      │
│  Platform Admin:                                                     │
│  ├─ OverviewCache → CacheService (platform:overview)               │
│  └─ BullBoard dashboard → BullMQConfig (all 20 queues)             │
│                                                                      │
│  Tenant Provisioning:                                                │
│  ├─ ProvisionQueue → BullMQConfig (org-provision)                  │
│  ├─ PurgeQueue → BullMQConfig (org-purge)                          │
│  ├─ ExportQueue → BullMQConfig (data-export)                       │
│  └─ EmailQueue → BullMQConfig (email)                              │
│                                                                      │
│  Subscription Lifecycle:                                             │
│  ├─ BillingNotifications → BullMQConfig (billing-notifications)    │
│  ├─ BillingEnforcement → BullMQConfig (billing-enforcement)        │
│  └─ Cache invalidation → CacheService.invalidateOrg (on plan change)│
│                                                                      │
│  Observability:                                                      │
│  ├─ RedisHealthIndicator → health endpoint                         │
│  └─ redis_exporter → Prometheus → Grafana                          │
│                                                                      │
│  Security Hardening:                                                 │
│  └─ JWKSCache → CacheService (jwks:public)                        │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ @nestjs/throttler → ThrottlerStorageRedisService               │
│  └─ Graceful shutdown → RedisModule.onModuleDestroy                │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

```
src/redis/
├── redis.module.ts              # @Global module — 3 connections, all providers
├── redis.service.ts             # Low-level: get/set/del/pipeline/lua/scan
├── cache.service.ts             # High-level: typed get/set, getOrSet (stampede), invalidateOrg
├── pubsub.service.ts            # Pub/Sub: publish/subscribe for L1 cache invalidation
├── lock.service.ts              # Distributed locking: acquire/release/withLock
├── bullmq.config.ts             # BullMQ shared config: queue/worker options, limiter
├── lua-scripts.ts               # Lua script constants (sliding window, atomic dedup)
├── lua-script.service.ts        # Lua script executor (evalsha with caching)
├── redis.health.ts              # Health indicator: PING + memory + latency
├── redis-resilient.decorator.ts # @FailOpen() decorator for fail-open services
└── redis.constants.ts           # Key prefix constants, TTL constants

DEPENDENCY GRAPH:

RedisModule (@Global)
├── provides: REDIS_CACHE, REDIS_QUEUE, REDIS_PUBSUB (ioredis connections)
├── provides: RedisService (uses REDIS_CACHE)
├── provides: CacheService (uses RedisService + LockService)
├── provides: PubSubService (uses REDIS_PUBSUB + REDIS_CACHE)
├── provides: LockService (uses REDIS_CACHE)
├── provides: BullMQConfig (uses REDIS_QUEUE)
├── provides: LuaScriptService (uses RedisService)
├── provides: RedisHealthIndicator (uses REDIS_CACHE)
└── exports: ALL of the above

All other modules simply @Inject the service they need.
No other module creates Redis connections.
```

---

## 25. Complete Key Pattern Registry

```
DOMAIN: auth (Session/Token)
├─ auth:blocklist:jti:{uuid}        │ STRING "1"    │ TTL: JWT remaining life (max 900s) │ FAIL: CLOSED
├─ auth:blocklist:session:{uuid}    │ STRING "1"    │ TTL: 900s                          │ FAIL: CLOSED
├─ auth:sessions:user:{userId}      │ SET (IDs)     │ TTL: managed                       │ FAIL: OPEN
└─ auth:sessions:org:{orgId}        │ SET (IDs)     │ TTL: managed                       │ FAIL: OPEN

DOMAIN: tenant (Context Resolution)
├─ tenant:org:{orgId}               │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN
├─ tenant:slug:{slug}               │ STRING        │ TTL: 300s                          │ FAIL: OPEN
├─ tenant:apikey:{keyHash}          │ STRING        │ TTL: 300s                          │ FAIL: OPEN
└─ tenant:mcp:{sessionId}           │ STRING        │ TTL: session TTL                   │ FAIL: OPEN

DOMAIN: ff (Feature Flags)
└─ ff:{orgId}:{featureKey}          │ STRING "0"/"1"│ TTL: 300s                          │ FAIL: OPEN

DOMAIN: quota (Quotas)
├─ quota:{orgId}:{quotaKey}         │ STRING number │ TTL: 300s                          │ FAIL: OPEN
└─ quota:alert:{orgId}:{quotaKey}   │ STRING "1"    │ TTL: 86400s (24h)                  │ FAIL: OPEN

DOMAIN: rate (Rate Limiting)
├─ rate:limit:{orgId}:{limitKey}    │ STRING number │ TTL: 300s                          │ FAIL: OPEN
├─ rate:window:{orgId}:{limitKey}   │ ZSET          │ TTL: window + 1s                   │ FAIL: OPEN
└─ rate:endpoint:{endpoint}:{id}    │ STRING counter│ TTL: window                        │ FAIL: OPEN

DOMAIN: usage (Metering)
├─ usage:{orgId}:{metric}:min:{ts}  │ STRING counter│ TTL: 120s                          │ FAIL: OPEN
└─ usage:{orgId}:{metric}:hr:{ts}   │ STRING counter│ TTL: 7200s                         │ FAIL: OPEN

DOMAIN: ip (IP Security)
├─ ip:allowlist:{orgId}             │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN
├─ ip:blocklist:global              │ STRING JSON   │ TTL: 300s                          │ FAIL: CLOSED
├─ ip:blocklist:tenant:{orgId}      │ STRING JSON   │ TTL: 300s                          │ FAIL: CLOSED
└─ ip:reputation:{ip}               │ STRING JSON   │ TTL: 3600s                         │ FAIL: OPEN

DOMAIN: stripe (Billing)
└─ stripe:event:{eventId}           │ STRING "1"    │ TTL: 259200s (72h)                 │ FAIL: OPEN

DOMAIN: settings
├─ settings:org:{orgId}             │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN
└─ settings:security:{orgId}        │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN

DOMAIN: consent (Compliance)
└─ consent:user:{userId}            │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN

DOMAIN: compliance
└─ compliance:score:{orgId}         │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN

DOMAIN: onboarding
└─ onboarding:org:{orgId}           │ STRING JSON   │ TTL: 60s                           │ FAIL: OPEN

DOMAIN: platform (Admin)
└─ platform:overview                │ STRING JSON   │ TTL: 300s                          │ FAIL: OPEN

DOMAIN: jwks (Security)
└─ jwks:public                      │ STRING JSON   │ TTL: 3600s                         │ FAIL: OPEN

DOMAIN: lock
├─ lock:cache:{key}                 │ STRING UUID   │ TTL: 5s                            │ FAIL: OPEN
└─ lock:dist:{resource}             │ STRING UUID   │ TTL: varies                        │ FAIL: OPEN

TOTAL: 32 key patterns across 14 domains
```

---

## 26. Complete BullMQ Queue Registry

```
Queue Name           │ Module              │ Concurrency │ Retry │ Limiter      │ Schedule
─────────────────────┼─────────────────────┼─────────────┼───────┼──────────────┼──────────
org-provision        │ Tenant Provisioning │ 3           │ 3     │ —            │ On event
org-purge            │ Tenant Provisioning │ 1           │ 2     │ —            │ Delayed
data-export          │ Tenant Provisioning │ 2           │ 2     │ —            │ On demand
email                │ Tenant Provisioning │ 5           │ 3     │ 10/sec       │ On event
usage-aggregation    │ Config/Quotas       │ 1           │ 5     │ —            │ Cron: hourly
quota-alerts         │ Config/Quotas       │ 2           │ 3     │ —            │ Cron: 15min
stripe-sync          │ Billing             │ 2           │ 3     │ 5/sec        │ On failure
billing-notifications│ Billing             │ 3           │ 3     │ —            │ On event
billing-enforcement  │ Billing             │ 1           │ 3     │ —            │ Scheduled
webhook-retry        │ Webhook Inbound     │ 3           │ 5     │ —            │ On failure
webhook-delivery     │ Webhook Outbound    │ 10          │ 5     │ 50/sec       │ On event
audit-write          │ Audit Log           │ 5           │ 5     │ —            │ On event
audit-retention      │ Audit Log           │ 1           │ 3     │ —            │ Cron: daily 3AM
audit-partition      │ Audit Log           │ 1           │ 2     │ —            │ Cron: weekly
geoip-update         │ IP Allowlisting     │ 1           │ 3     │ —            │ Cron: Wed 3AM
threat-cleanup       │ IP Allowlisting     │ 1           │ 3     │ —            │ Scheduled
dsar-processing      │ Compliance          │ 2           │ 3     │ —            │ On event
breach-notification  │ Compliance          │ 3           │ 3     │ —            │ On event
retention-cleanup    │ Compliance          │ 1           │ 3     │ —            │ Cron: daily 4AM
pii-scan             │ Compliance          │ 1           │ 2     │ —            │ Cron: Sun 2AM

TOTAL: 20 queues, aggregate concurrency: ~49 workers per pod

BULLMQ MEMORY PER QUEUE:
├─ Active jobs: ~10 per queue avg × 20 queues × 500B = ~100KB
├─ Completed (retained 1000): 20 queues × 1000 × 500B = ~10MB
├─ Failed (retained 500): 20 queues × 500 × 500B = ~5MB
├─ Delayed: ~5,000 total × 500B = ~2.5MB
├─ Queue metadata: ~50KB per queue × 20 = ~1MB
└─ TOTAL BullMQ: ~19MB
```

---

## 27. Security Considerations

```
□ Connection Security:
│  ├─ Redis password stored in environment variable (not hardcoded)
│  ├─ TLS in production (encrypted in transit)
│  ├─ VPC/private subnet (not internet-accessible)
│  ├─ ACL: application user limited to mcp:* and bull:* key patterns
│  └─ Dangerous commands renamed in production (FLUSHALL, FLUSHDB, DEBUG)

□ Data Security:
│  ├─ No PII stored in Redis (cache keys contain IDs, not names/emails)
│  ├─ Cached objects may contain org names → acceptable (same security boundary)
│  ├─ API key hashes in cache keys (not plaintext keys)
│  ├─ JWT blocklist stores JTI (UUID), not the JWT itself
│  ├─ Session sets store session IDs (UUIDs), not tokens
│  └─ Stripe event IDs (not payment details) in dedup keys

□ Availability:
│  ├─ Sentinel for automatic failover (production)
│  ├─ Fail-open policy: most services degrade gracefully
│  ├─ Fail-closed: only security-critical services (blocklist)
│  ├─ Circuit breaker: ioredis maxRetriesPerRequest=3
│  └─ Monitoring: alerts on connection failures, memory, latency

□ Integrity:
│  ├─ Lua scripts for atomic operations (rate limiting, dedup)
│  ├─ Distributed locks for exclusive operations
│  ├─ Key prefix prevents cross-application collision
│  ├─ TTL on all keys prevents unbounded growth
│  └─ Weekly key expiry audit detects orphaned keys
```

---

## 28. Testing Strategy

```
UNIT TESTS (~35 tests):

RedisService:
├─ get/set/del with string values
├─ set with TTL → expires
├─ mget/mset batch operations
├─ incr/incrBy counters
├─ sadd/srem/smembers/scard set operations
├─ zadd/zrangebyscore/zremrangebyscore sorted set operations
├─ setnx (dedup): first call → true, second → false
├─ pipeline: multiple commands in single round trip
├─ isReady: returns connection status

CacheService:
├─ get: cache miss → null
├─ set + get: round-trip JSON serialization
├─ del: removes key
├─ getOrSet: cache miss → factory called → result cached
├─ getOrSet: cache hit → factory NOT called
├─ getOrSet: concurrent calls → factory called ONCE (stampede protection)
├─ invalidatePattern: deletes matching keys
├─ invalidateOrg: deletes ALL keys for org across domains
├─ Metrics: hit/miss counters incremented correctly

LockService:
├─ acquire: returns true on success
├─ acquire: returns false if already locked
├─ release: unlocks the key
├─ release: does NOT unlock if value doesn't match (Lua script)
├─ withLock: executes function, releases lock
├─ withLock: returns null if lock not acquired

LuaScriptService:
├─ slidingWindowRateLimit: under limit → allowed
├─ slidingWindowRateLimit: at limit → blocked + retryAfterMs
├─ slidingWindowRateLimit: expired entries removed
├─ atomicDedup: first call → true, second → false

PubSubService:
├─ publishInvalidation: publishes to channel
├─ onInvalidation: handler called on matching domain
├─ onInvalidation: handler NOT called for different domain

BullMQConfig:
├─ getQueueOptions: returns connection + prefix + defaults
├─ getWorkerOptions: returns concurrency + retention + limiter
├─ Queue-specific overrides: webhook-delivery has 5 attempts

INTEGRATION TESTS (~10 tests):
├─ RedisModule: 3 connections established on module init
├─ CacheService: getOrSet end-to-end with real Redis
├─ LuaScriptService: sliding window rate limit with concurrent requests
├─ PubSubService: publish on one connection, receive on another
├─ LockService: two concurrent withLock → only one executes
├─ BullMQConfig: queue + worker created, job processed
├─ RedisHealthIndicator: returns memory + latency metrics
├─ Graceful shutdown: connections close on module destroy
├─ Fail-open: @FailOpen returns default when Redis is down
├─ Fail-closed: TokenBlocklistService rejects when Redis is down

LOAD TESTS (~3 scenarios):
├─ 1000 concurrent getOrSet on same key → 1 DB query (stampede protection)
├─ Sliding window: 1000 requests in 1s with limit=100 → exactly 100 allowed
└─ Connection pool: 200 concurrent operations → all succeed (no timeout)
```

---

## 29. Execution Order

### Phase P1 — Core Infrastructure (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | RedisModule: 3 named connections (cache, queue, pubsub) + connection factory | 3h | — |
| P1.2 | RedisService: full low-level API (get/set/del/pipeline/set operations/sorted sets) | 3h | P1.1 |
| P1.3 | redis.constants.ts: key prefix constants + TTL constants | 0.5h | — |
| P1.4 | Key namespacing migration: update all key patterns in existing modules | 2h | P1.3 |
| P1.5 | RedisHealthIndicator: PING + memory + latency + registration with @nestjs/terminus | 1h | P1.1 |
| P1.6 | Prometheus metrics: command duration histogram + error counter | 1h | P1.2 |
| P1.7 | Unit tests: RedisService + health indicator | 3h | P1.2, P1.5 |

### Phase P2 — High-Level Abstractions (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | LockService: acquire/release/withLock + Lua unlock script | 2h | P1.2 |
| P2.2 | CacheService: typed get/set/del + getOrSet with stampede protection | 3h | P1.2, P2.1 |
| P2.3 | CacheService.invalidateOrg: pattern-based bulk invalidation | 1h | P2.2 |
| P2.4 | @FailOpen decorator + fail-mode integration per service | 2h | P2.2 |
| P2.5 | LuaScriptService: sliding window rate limit + atomic dedup scripts | 2h | P1.2 |
| P2.6 | Unit tests: CacheService + LockService + LuaScriptService | 3h | P2.1-P2.5 |

### Phase P3 — BullMQ & Pub/Sub (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | BullMQConfig: shared connection factory + queue/worker options | 2h | P1.1 |
| P3.2 | BullMQ registration pattern: refactor existing queues to use BullMQConfig | 3h | P3.1 |
| P3.3 | PubSubService: publish/subscribe for cache invalidation channel | 2h | P1.1 |
| P3.4 | Integrate PubSubService with FeatureFlagService + TenantCacheService | 2h | P3.3 |
| P3.5 | Audit hash chain: migrate from Redis to PostgreSQL (AuditHashChain table) | 1.5h | P1.2 |
| P3.6 | Unit + integration tests: BullMQ + PubSub | 2h | P3.1-P3.4 |

### Phase P4 — Operations & Monitoring (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | redis_exporter: Docker Compose service + Prometheus scrape config | 1h | — |
| P4.2 | Grafana Redis dashboard (6 rows, ~20 panels) | 3h | P4.1 |
| P4.3 | Alerting rules: memory, connections, latency, hit ratio, failover | 1.5h | P4.1 |
| P4.4 | Graceful shutdown coordination: stop workers → flush → close | 1.5h | P1.1, P3.1 |
| P4.5 | Key expiry audit cron job (weekly SCAN for missing TTLs) | 1h | P1.2 |
| P4.6 | Redis security: ACL users, dangerous command renaming, TLS config | 1.5h | P1.1 |

### Phase P5 — Production Readiness (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Redis Sentinel configuration (3 sentinels + primary + replica) | 2h | P1.1 |
| P5.2 | ioredis Sentinel mode: connection factory update + failover test | 1.5h | P5.1 |
| P5.3 | Persistence configuration: RDB + AOF for production | 1h | P5.1 |
| P5.4 | S3 backup automation: hourly RDB snapshot upload | 1h | P5.3 |
| P5.5 | Integration tests: failover behavior, connection recovery | 2h | P5.2 |
| P5.6 | Load tests: stampede, rate limit concurrency, connection pool | 2h | All |
| P5.7 | Documentation: runbook (failover, memory pressure, data recovery) | 1h | All |

### Total Estimated Effort: ~60 hours (~7.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `ioredis` | `^5.4.x` | Redis client | ❌ NEW (planned, not installed) |
| `bullmq` | `^5.x` | Background job queues | ❌ NEW (planned, not installed) |
| `@bull-board/nestjs` | `^6.x` | BullMQ admin dashboard | ❌ NEW |
| `@bull-board/api` | `^6.x` | BullMQ dashboard adapter | ❌ NEW |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ (Observability plan) |
| `@nestjs/terminus` | `^11.x` | Health checks | ✅ |
| `@nestjs/schedule` | `^4.x` | Cron for key expiry audit | ✅ |
| `@opentelemetry/instrumentation-ioredis` | `^0.43.x` | Auto-instrumentation | ❌ NEW (Observability plan) |

New npm dependencies: **5** — `ioredis`, `bullmq`, `@bull-board/nestjs`, `@bull-board/api`, `@opentelemetry/instrumentation-ioredis`.

External tools: `redis_exporter` (Docker image, Prometheus metrics).

---

> **This module is the foundation.** 27 other modules import RedisService, CacheService, or BullMQ queues. Without this module, none of them work. It's the first module that should be implemented — every other module depends on it.

> **3 connections, 14 domains, 32 key patterns, 20 queues, ~50MB memory.** Every key has a TTL. Every connection has a purpose. Every failure mode is documented. Every metric is scraped.

> **The cache stampede protection alone justifies this module.** Without `getOrSet`, a single expired key on a popular tenant generates N×DB-queries (where N is concurrent requests). With it: 1 query, 1 cache write, N-1 served from cache. That's the difference between "cache makes it faster" and "cache makes it worse."

> **Fail-open by default, fail-closed for security.** If Redis goes down: auth still works (short JWT lifetime), rate limiting degrades (Cloudflare backup), cache misses hit DB (slower, correct). Only token blocklist and IP blocklist fail-closed — because accepting a revoked token or blocked IP is a security breach.

> **5 new npm dependencies. 0 new concepts.** ioredis and BullMQ are already assumed by every other plan. This module just provides the actual implementation, connection management, and operational tooling that makes them production-ready.
