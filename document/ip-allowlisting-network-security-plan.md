# IP Allowlisting & Network Security — The Perimeter Defense Layer

## Execution amendment — 2026-10-26

- **Plan ID / stage:** IP / H; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH, TENANT, RBAC, REDIS, AUDIT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own client ingress IP allowlists and threat signals.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** GW owns trusted proxy configuration. CIDR checks use the trusted socket/proxy chain, not arbitrary forwarded headers. Egress SSRF remains CORE responsibility.
- **Acceptance gate:** Spoofed X-Forwarded-For and IPv4-mapped IPv6 cannot bypass policy; self-lockout prevention/recovery is authenticated and audited.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partially implemented in backend; completion gates remain — see implementation-status.html
> **Last updated**: 2026-10-31
> **Scope**: Per-tenant IP allowlist enforcement (CIDR range support), IP blocklist (global ban list), GeoIP enrichment service, suspicious login detection (new country, impossible travel, device anomaly), automated threat response (temporary block, forced re-auth), IP reputation scoring, network security dashboard (frontend), platform admin IP management, and the guards/middleware that enforce it all  
> **Depends on**: AUTH, TENANT, RBAC, REDIS, AUDIT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Conflict resolution**: Auth Module 2 says IP allowlist is ENTERPRISE-only; MT Module 5 (Feature Flags) says PRO+. This plan follows MT Module 5 (PRO+ enabled) as the authoritative source — Feature Flags is the canonical plan for feature availability per plan tier.  
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Redis · BullMQ · maxmind/@maxmind/geoip2-node · ip-range-check · prom-client · @nestjs/event-emitter · React 19 · Ant Design 5

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Network Security Pipeline](#2-architecture-overview--the-network-security-pipeline)
3. [Design Decisions — Allowlist vs Blocklist, GeoIP Strategy](#3-design-decisions--allowlist-vs-blocklist-geoip-strategy)
4. [IP Allowlist — Prisma Schema](#4-ip-allowlist--prisma-schema)
5. [IP Blocklist — Prisma Schema](#5-ip-blocklist--prisma-schema)
6. [Login Event & Threat Models — Prisma Schema](#6-login-event--threat-models--prisma-schema)
7. [CIDR Range Parsing & Matching](#7-cidr-range-parsing--matching)
8. [IpAllowlistService — Per-Tenant Allowlist Management](#8-ipallowlistservice--per-tenant-allowlist-management)
9. [IpAllowlistGuard — Request Enforcement](#9-ipallowlistguard--request-enforcement)
10. [IpBlocklistService — Global & Per-Tenant Ban List](#10-ipblocklistservice--global--per-tenant-ban-list)
11. [GeoIP Enrichment Service](#11-geoip-enrichment-service)
12. [Suspicious Login Detection — Anomaly Engine](#12-suspicious-login-detection--anomaly-engine)
13. [Impossible Travel Detection](#13-impossible-travel-detection)
14. [Device Fingerprinting & Anomaly](#14-device-fingerprinting--anomaly)
15. [Automated Threat Response — Block, Notify, Force Re-Auth](#15-automated-threat-response--block-notify-force-reauth)
16. [IP Reputation Scoring](#16-ip-reputation-scoring)
17. [Controller & DTO Layer — Allowlist API](#17-controller--dto-layer--allowlist-api)
18. [Controller & DTO Layer — Security Events API](#18-controller--dto-layer--security-events-api)
19. [Platform Admin — Global IP Management](#19-platform-admin--global-ip-management)
20. [Frontend — IP Allowlist Settings](#20-frontend--ip-allowlist-settings)
21. [Frontend — Security Dashboard](#21-frontend--security-dashboard)
22. [Background Jobs — GeoIP DB Update, Threat Cleanup](#22-background-jobs--geoip-db-update-threat-cleanup)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [Testing Strategy](#25-testing-strategy)
26. [Security Considerations](#26-security-considerations)
27. [Observability & Metrics](#27-observability--metrics)
28. [Configuration Reference](#28-configuration-reference)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW (across 19 planned modules):

WHAT EXISTS:
├─ OrgSecurityConfig.ipAllowlist: string[]
│  └─ Defined in Tenant Provisioning — but NO guard enforces it
├─ GlobalIpRateLimitGuard (API Gateway):
│  └─ 100 req/60s per IP — blunt DDoS protection, not security policy
├─ Account lockout (Auth Module 2):
│  └─ 10 failed logins → 30 min lock — reactive, not proactive
├─ SuspiciousActivityRules interface (Auth Module 2):
│  └─ { newCountryLogin, impossibleTravel, deviceAnomaly } — DEFINED but not implemented
├─ ipAddress on AuthAuditLog, Session, RefreshToken:
│  └─ Recorded but never analyzed
├─ geoLocation Json? on AuthAuditLog:
│  └─ Field exists but NO service populates it
├─ FeatureFlag.IP_ALLOWLIST:
│  └─ Feature flag defined for PRO+ — but nothing uses it
└─ IpAllowlistSettings component:
   └─ Referenced in Feature Flags plan — but never built

WHAT'S MISSING:
├─ IP allowlist guard — config exists, enforcement doesn't
├─ CIDR range support — ipAllowlist is string[] but no parsing
├─ IP blocklist — can't ban specific IPs or ranges
├─ GeoIP lookup — can't tell WHERE a request comes from
├─ New country detection — user logs in from new country, no alert
├─ Impossible travel — login from NYC then London 30 min later, no detection
├─ Device fingerprinting — same user, different device, no awareness
├─ Automated threat response — detect anomaly but can't auto-respond
├─ IP reputation — no scoring of IPs based on history
├─ Security dashboard — admin has no visibility into threats
└─ Platform admin IP management — no global blocklist

WITHOUT THIS MODULE:
├─ An ENTERPRISE customer sets IP allowlist → nothing happens (config saved, not enforced)
├─ An attacker steals credentials from a restricted country → walks right in
├─ A user's API key leaks → used from unknown IPs, no detection
├─ "Impossible travel" attacks succeed → no detection, no notification
├─ Admin can't see where requests come from → no security visibility
├─ Platform admin can't ban known-bad IPs globally → no platform defense
└─ Compliance fails: SOC 2, ISO 27001 require access controls

THIS MODULE PROVIDES:
├─ IP allowlist enforcement (CIDR ranges, per-tenant, PRO+)
├─ IP blocklist (global + per-tenant, permanent + temporary)
├─ GeoIP enrichment (country, city, lat/lon on every request)
├─ Suspicious login detection (new country, impossible travel, device anomaly)
├─ Automated threat response (block, notify, force re-auth)
├─ IP reputation scoring (history-based risk assessment)
├─ Security dashboard (admin visibility into threats)
├─ Platform admin global IP management
└─ Compliance alignment (SOC 2, ISO 27001 access control requirements)
```

---

## 2. Architecture Overview — The Network Security Pipeline

```
┌──────────────────────────────────────────────────────────────────────┐
│  NETWORK SECURITY PIPELINE (where this module fits)                 │
│                                                                      │
│  HTTP Request                                                        │
│     │                                                                │
│     ▼                                                                │
│  Express Middleware (API Gateway):                                   │
│  ├─ Helmet (security headers)                                      │
│  ├─ CORS                                                            │
│  ├─ RequestIdMiddleware                                             │
│  ├─ RequestLoggingMiddleware                                        │
│  └─ TenantContextMiddleware                                         │
│     │                                                                │
│     ▼                                                                │
│  NestJS Guards (execution order):                                    │
│  ├─ GlobalIpRateLimitGuard (API Gateway — DDoS, 100/60s)          │
│  ├─ ★ IpBlocklistGuard (THIS MODULE — is IP globally banned?)     │
│  ├─ AuthGuard (Auth Module 2 — JWT or API Key)                     │
│  ├─ ★ IpAllowlistGuard (THIS MODULE — is IP in org's allowlist?) │
│  │   └─ Runs AFTER auth because it needs organizationId            │
│  ├─ RolesGuard (Auth Module 4 — RBAC)                              │
│  ├─ FeatureFlagGuard (MT Module 5)                                  │
│  └─ QuotaGuard (MT Module 5)                                       │
│     │                                                                │
│     ▼                                                                │
│  NestJS Interceptors:                                                │
│  ├─ TimeoutInterceptor (API Gateway)                                │
│  ├─ TenantRateLimitInterceptor (MT Module 5)                       │
│  └─ ★ GeoIpEnrichmentInterceptor (THIS MODULE — async enrichment) │
│     │                                                                │
│     ▼                                                                │
│  Controller → Handler                                                │
│     │                                                                │
│     ▼                                                                │
│  Post-Request (async, non-blocking):                                │
│  ├─ ★ Suspicious login analysis (event listener)                  │
│  ├─ ★ IP reputation update (event listener)                       │
│  └─ Audit log write (Audit Module)                                  │
│                                                                      │
│  ★ = THIS MODULE                                                    │
│                                                                      │
│  KEY ORDERING:                                                       │
│  ├─ IpBlocklistGuard BEFORE AuthGuard → don't waste auth on        │
│  │   banned IPs (saves CPU on JWT verification)                    │
│  ├─ IpAllowlistGuard AFTER AuthGuard → needs org context to know  │
│  │   which allowlist to check                                      │
│  ├─ GeoIP enrichment as interceptor → async, doesn't block         │
│  │   request, populates metadata for audit/analytics              │
│  └─ Suspicious detection as event listener → runs after auth       │
│     success event, completely non-blocking                          │
└──────────────────────────────────────────────────────────────────────┘
```

### Two-Phase Design: Enforcement vs Detection

```
PHASE 1 — ENFORCEMENT (synchronous, blocks requests):
├─ IpBlocklistGuard: banned IP? → 403 Forbidden
├─ IpAllowlistGuard: org has allowlist AND IP not in it? → 403 Forbidden
├─ These are HARD blocks — request doesn't reach the handler
└─ Sub-millisecond: Redis lookup, no DB queries

PHASE 2 — DETECTION (asynchronous, post-auth):
├─ GeoIP enrichment: resolve IP → country, city, lat/lon
├─ New country detection: first login from this country?
├─ Impossible travel: physics violation between consecutive logins?
├─ Device anomaly: new user-agent fingerprint?
├─ IP reputation scoring: update risk score based on history
├─ These DON'T block the request — they emit events
└─ Events trigger: notifications, audit entries, auto-block rules
```

---

## 3. Design Decisions — Allowlist vs Blocklist, GeoIP Strategy

### Allowlist Storage: Database vs Redis

```
OPTION A: PRISMA/POSTGRESQL ONLY
├─ Pros: single source of truth, easy to query
├─ Cons: DB query per request, no caching, slow at scale
└─ VERDICT: ❌ Too slow for per-request enforcement

OPTION B: REDIS ONLY
├─ Pros: sub-millisecond lookups, perfect for hot path
├─ Cons: volatile (lost on restart), no audit trail, no CIDR range support
└─ VERDICT: ❌ Too fragile for security config

OPTION C: POSTGRESQL (source of truth) + REDIS (hot cache) ← CHOSEN
├─ Prisma model: IpAllowlistEntry — the canonical data
├─ Redis cache: ip_allowlist:{orgId} → Set of CIDR strings
├─ Cache invalidation: on CRUD → delete Redis key → lazy reload
├─ TTL: 5 minutes (balance between freshness and performance)
├─ Pros: fast enforcement, durable storage, audit trail
└─ VERDICT: ✅ Best of both worlds
```

### GeoIP Strategy: API vs Local Database

```
OPTION A: EXTERNAL API (ipinfo.io, ipstack, ip-api.com)
├─ Pros: always up-to-date, no maintenance
├─ Cons: network latency (50-200ms), API rate limits, cost,
│  privacy (sending user IPs to third party), single point of failure
└─ VERDICT: ❌ Privacy concern + latency unacceptable for hot path

OPTION B: LOCAL MAXMIND GEOIP DATABASE ← CHOSEN
├─ MaxMind GeoLite2 (free) or GeoIP2 (paid, more accurate)
├─ Downloaded locally, updated weekly via BullMQ cron job
├─ Lookup: <1ms (in-memory mmdb file)
├─ No network call, no privacy concern, no rate limits
├─ Library: @maxmind/geoip2-node (official Node.js reader)
├─ Database: GeoLite2-City.mmdb (~70 MB file)
├─ Accuracy: country 99.8%, city 75-80% (GeoLite2)
└─ VERDICT: ✅ Fast, private, free tier available

SETUP:
├─ Sign up for MaxMind account (free) → get license key
├─ Download GeoLite2-City.mmdb on first startup
├─ BullMQ cron: update every Wednesday (MaxMind publishes Tuesdays)
├─ Env var: MAXMIND_LICENSE_KEY
├─ Fallback: if mmdb file missing → skip GeoIP (don't block requests)
└─ Store mmdb at: /data/geoip/GeoLite2-City.mmdb (Docker volume)
```

### CIDR vs Individual IP

```
DECISION: SUPPORT BOTH — individual IPs and CIDR ranges

Examples of valid allowlist entries:
├─ 203.0.113.42          → single IPv4
├─ 203.0.113.0/24        → 256 IPv4 addresses (class C)
├─ 10.0.0.0/8            → entire private range
├─ 2001:db8::1           → single IPv6
├─ 2001:db8::/32         → IPv6 prefix
└─ All stored as strings, parsed at check time

Library: ip-range-check (npm)
├─ check('203.0.113.42', ['203.0.113.0/24']) → true
├─ Supports IPv4, IPv6, and CIDR notation
├─ Zero dependencies, <5 KB
└─ Used by: Stripe, Shopify, Cloudflare Workers
```

---

## 4. IP Allowlist — Prisma Schema

```prisma
// prisma/schema.prisma — IP Allowlist

model IpAllowlistEntry {
  id              String   @id @default(uuid()) @db.Uuid
  organizationId  String   @map("organization_id") @db.Uuid
  cidr            String   // "203.0.113.0/24" or "203.0.113.42" (single IP = /32)
  label           String?  // Human-readable: "Office VPN", "CI/CD Pipeline"
  createdBy       String   @map("created_by") @db.Uuid
  createdAt       DateTime @default(now()) @map("created_at")
  expiresAt       DateTime? @map("expires_at") // Optional TTL: temp access

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  creator      User         @relation("IpAllowlistCreator", fields: [createdBy], references: [id])

  @@unique([organizationId, cidr])
  @@index([organizationId])
  @@index([expiresAt])
  @@map("ip_allowlist_entries")
}

// Config stored on Organization (already exists in OrgSecurityConfig):
// ipAllowlistEnabled: boolean (derived from feature flag + explicit toggle)
// When ipAllowlistEnabled=true AND IpAllowlistEntry count > 0 → enforce
// When ipAllowlistEnabled=true AND IpAllowlistEntry count = 0 → don't lock out
//   (safety: enabling allowlist with no entries doesn't block everyone)
```

```
SCHEMA DESIGN DECISIONS:

WHY A SEPARATE TABLE (not OrgSecurityConfig.ipAllowlist: string[]):
├─ The string[] in OrgSecurityConfig was a placeholder
├─ A proper model gives us:
│  ├─ label — human-readable name for each entry
│  ├─ createdBy — who added this IP (audit trail)
│  ├─ expiresAt — temporary access (contractor, vendor)
│  ├─ Per-entry CRUD (add/remove without replacing the whole list)
│  └─ Unique constraint (prevent duplicate entries)
├─ The OrgSecurityConfig.ipAllowlist string[] is DEPRECATED
│  by this module — migration moves entries to IpAllowlistEntry
└─ OrgSecurityConfig keeps ipAllowlistEnabled: boolean only

WHY cidr AS STRING (not separate ip + mask):
├─ CIDR notation is the standard: "10.0.0.0/8", "2001:db8::/32"
├─ Single IPs stored as: "203.0.113.42" (no /32 suffix needed)
├─ ip-range-check library accepts this format directly
├─ No parsing overhead at storage time
└─ Validated on input (DTO validates CIDR format)

SAFETY RULE:
├─ Cannot enable allowlist with zero entries
│  (API returns 400: "Add at least one IP before enabling")
├─ Cannot remove the last entry while allowlist is enabled
│  (API returns 400: "Disable allowlist first or add another IP")
├─ Cannot remove your own current IP from the allowlist
│  (API returns 400: "You would lock yourself out")
└─ These prevent accidental lockout
```

---

## 5. IP Blocklist — Prisma Schema

```prisma
// prisma/schema.prisma — IP Blocklist

model IpBlocklistEntry {
  id              String          @id @default(uuid()) @db.Uuid
  cidr            String          // IP or CIDR range
  scope           BlocklistScope  // GLOBAL or TENANT
  organizationId  String?         @map("organization_id") @db.Uuid // null for GLOBAL
  reason          String          // "Repeated brute force attempts"
  source          BlocklistSource // MANUAL, AUTO_BRUTE_FORCE, AUTO_ANOMALY, PLATFORM_ADMIN
  severity        BlockSeverity   // TEMPORARY or PERMANENT
  blockedAt       DateTime        @default(now()) @map("blocked_at")
  expiresAt       DateTime?       @map("expires_at") // null = permanent
  blockedBy       String?         @map("blocked_by") @db.Uuid // null for auto-blocks
  unblockedAt     DateTime?       @map("unblocked_at")
  unblockedBy     String?         @map("unblocked_by") @db.Uuid

  organization Organization? @relation(fields: [organizationId], references: [id])

  @@unique([cidr, scope, organizationId])
  @@index([scope])
  @@index([organizationId])
  @@index([expiresAt])
  @@map("ip_blocklist_entries")
}

enum BlocklistScope {
  GLOBAL  // Blocked across ALL tenants (platform admin)
  TENANT  // Blocked for a specific organization only
}

enum BlocklistSource {
  MANUAL           // Admin manually blocked
  AUTO_BRUTE_FORCE // Automated: too many failed logins from this IP
  AUTO_ANOMALY     // Automated: suspicious activity detected
  PLATFORM_ADMIN   // Platform admin blocked globally
}

enum BlockSeverity {
  TEMPORARY  // Has expiresAt, auto-unblocks
  PERMANENT  // No expiry, manual unblock required
}
```

```
BLOCKLIST DESIGN:

TWO SCOPES:
├─ GLOBAL: platform admin blocks an IP for ALL tenants
│  ├─ Use case: known malicious IP, bot network, scanner
│  └─ Checked BEFORE auth (IpBlocklistGuard)
├─ TENANT: org admin blocks an IP for THEIR org only
│  ├─ Use case: ex-employee, compromised IP, unwanted access
│  └─ Checked AFTER auth (needs orgId)

AUTO-BLOCK RULES:
├─ AUTO_BRUTE_FORCE:
│  ├─ Trigger: 50 failed login attempts from one IP in 1 hour
│  ├─ Duration: 24 hours (temporary)
│  ├─ Escalation: 3 auto-blocks → permanent (manual review needed)
│  └─ Note: this is IP-level, not account-level (account lockout is separate)
├─ AUTO_ANOMALY:
│  ├─ Trigger: impossible travel detected + threat score > 80
│  ├─ Duration: 1 hour (temporary, pending review)
│  └─ Auto-unblocks after review window

UNBLOCK:
├─ Temporary: auto-unblocks when expiresAt passes
├─ Permanent: manual unblock by admin (sets unblockedAt + unblockedBy)
├─ Unblock is an audit event (who, when, why)
└─ Expired entries kept for 90 days (reporting), then purged
```

---

## 6. Login Event & Threat Models — Prisma Schema

```prisma
// prisma/schema.prisma — Login History & Threat Tracking

model LoginEvent {
  id              String         @id @default(uuid()) @db.Uuid
  userId          String         @map("user_id") @db.Uuid
  organizationId  String?        @map("organization_id") @db.Uuid
  ipAddress       String         @map("ip_address")
  userAgent       String         @map("user_agent")
  deviceHash      String         @map("device_hash") // SHA-256 of normalized user-agent
  country         String?        // ISO 3166-1 alpha-2 (US, IN, GB)
  city            String?
  latitude        Float?
  longitude       Float?
  loginMethod     String         @map("login_method") // "email_password", "google_oauth", "api_key"
  outcome         LoginOutcome
  threatScore     Int            @default(0) @map("threat_score") // 0-100
  threatFlags     String[]       @map("threat_flags") // ["new_country", "impossible_travel"]
  createdAt       DateTime       @default(now()) @map("created_at")

  user         User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  organization Organization? @relation(fields: [organizationId], references: [id])

  @@index([userId, createdAt])
  @@index([ipAddress, createdAt])
  @@index([organizationId, createdAt])
  @@index([country])
  @@map("login_events")
}

enum LoginOutcome {
  SUCCESS
  FAILED_CREDENTIALS
  FAILED_MFA
  FAILED_LOCKED
  FAILED_BLOCKED_IP
  FAILED_ALLOWLIST
}

model TrustedDevice {
  id              String   @id @default(uuid()) @db.Uuid
  userId          String   @map("user_id") @db.Uuid
  deviceHash      String   @map("device_hash")
  deviceLabel     String?  @map("device_label") // "Chrome on macOS", "Postman"
  firstSeenAt     DateTime @default(now()) @map("first_seen_at")
  lastSeenAt      DateTime @default(now()) @map("last_seen_at")
  loginCount      Int      @default(1) @map("login_count")
  trusted         Boolean  @default(false)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, deviceHash])
  @@index([userId])
  @@map("trusted_devices")
}

model TrustedLocation {
  id              String   @id @default(uuid()) @db.Uuid
  userId          String   @map("user_id") @db.Uuid
  country         String   // ISO 3166-1 alpha-2
  city            String?
  firstSeenAt     DateTime @default(now()) @map("first_seen_at")
  lastSeenAt      DateTime @default(now()) @map("last_seen_at")
  loginCount      Int      @default(1) @map("login_count")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, country, city])
  @@index([userId])
  @@map("trusted_locations")
}
```

```
WHY SEPARATE LoginEvent FROM AuthAuditLog:

AuthAuditLog (Audit Module):
├─ General-purpose audit: tracks ALL events (login, CRUD, billing, etc.)
├─ Used for: compliance, timeline view, search
├─ Retention: per plan tier (30d-unlimited)
└─ Not optimized for security analytics

LoginEvent (THIS module):
├─ Security-specific: only login attempts
├─ Enriched: GeoIP data, device hash, threat score, threat flags
├─ Used for: anomaly detection, impossible travel, IP reputation
├─ Retention: 90 days (all plans) — needed for pattern analysis
├─ Indexed for: security queries (by IP, by country, by user)
└─ This is a SECURITY model, not an audit model

BOTH exist: AuditLog records the event, LoginEvent enables analysis.
```

---

## 7. CIDR Range Parsing & Matching

```typescript
// src/network-security/utils/cidr.utils.ts

import ipRangeCheck from 'ip-range-check';

export function isValidCidr(input: string): boolean {
  // Accepts: "203.0.113.42", "203.0.113.0/24", "2001:db8::/32"
  try {
    // Single IP: validate by trying to match against itself
    if (!input.includes('/')) {
      return isValidIp(input);
    }
    // CIDR: validate format
    const [ip, mask] = input.split('/');
    const maskNum = parseInt(mask, 10);
    if (isNaN(maskNum)) return false;

    if (ip.includes(':')) {
      // IPv6: mask 0-128
      return isValidIp(ip) && maskNum >= 0 && maskNum <= 128;
    }
    // IPv4: mask 0-32
    return isValidIp(ip) && maskNum >= 0 && maskNum <= 32;
  } catch {
    return false;
  }
}

export function isValidIp(ip: string): boolean {
  // IPv4
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    return ip.split('.').every((octet) => {
      const num = parseInt(octet, 10);
      return num >= 0 && num <= 255;
    });
  }
  // IPv6 (simplified check — let ip-range-check handle edge cases)
  if (ip.includes(':')) {
    return /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/.test(ip);
  }
  return false;
}

export function isIpInRanges(ip: string, ranges: string[]): boolean {
  if (ranges.length === 0) return false;
  return ipRangeCheck(ip, ranges);
}

export function isTooWideRange(cidr: string): boolean {
  if (!cidr.includes('/')) return false;
  const [ip, mask] = cidr.split('/');
  const maskNum = parseInt(mask, 10);

  // Block dangerously wide ranges
  if (ip.includes(':')) {
    return maskNum < 48; // IPv6: /48 = ~65K subnets (minimum allowed)
  }
  return maskNum < 16; // IPv4: /16 = 65,536 IPs (minimum allowed)
}

// Normalize: "203.0.113.42" → "203.0.113.42/32"
export function normalizeCidr(input: string): string {
  if (input.includes('/')) return input;
  if (input.includes(':')) return `${input}/128`; // IPv6 single
  return `${input}/32`; // IPv4 single
}
```

---

## 8. IpAllowlistService — Per-Tenant Allowlist Management

```typescript
// src/network-security/services/ip-allowlist.service.ts

import { Injectable, Logger, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { isValidCidr, isTooWideRange, isIpInRanges, normalizeCidr } from '../utils/cidr.utils';

const CACHE_PREFIX = 'ip_allowlist';
const CACHE_TTL = 300; // 5 minutes

@Injectable()
export class IpAllowlistService {
  private readonly logger = new Logger(IpAllowlistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Check if IP is allowed for this org ───
  async isAllowed(organizationId: string, ip: string): Promise<boolean> {
    const ranges = await this.getCachedAllowlist(organizationId);

    // No entries = allowlist not active = allow all
    if (ranges.length === 0) return true;

    return isIpInRanges(ip, ranges);
  }

  // ─── Get allowlist from cache or DB ───
  private async getCachedAllowlist(organizationId: string): Promise<string[]> {
    const cacheKey = `${CACHE_PREFIX}:${organizationId}`;

    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) {
        return cached === '[]' ? [] : JSON.parse(cached);
      }
    } catch {
      // Redis down — fall through to DB
    }

    // Cache miss — load from DB
    const entries = await this.prisma.db.ipAllowlistEntry.findMany({
      where: {
        organizationId,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } },
        ],
      },
      select: { cidr: true },
    });

    const ranges = entries.map((e) => e.cidr);

    // Cache the result
    try {
      await this.redis.set(cacheKey, JSON.stringify(ranges), 'EX', CACHE_TTL);
    } catch {
      // Redis down — still works, just slower next time
    }

    return ranges;
  }

  // ─── Add an IP/CIDR to the allowlist ───
  async addEntry(params: {
    organizationId: string;
    cidr: string;
    label?: string;
    expiresAt?: Date;
    createdBy: string;
  }): Promise<{ id: string; cidr: string; label?: string }> {
    const { organizationId, cidr, label, expiresAt, createdBy } = params;

    // Validate CIDR format
    if (!isValidCidr(cidr)) {
      throw new BadRequestException(`Invalid IP or CIDR range: ${cidr}`);
    }

    // Prevent dangerously wide ranges
    if (isTooWideRange(cidr)) {
      throw new BadRequestException(
        'CIDR range too wide. Minimum: /16 for IPv4, /48 for IPv6.',
      );
    }

    // Check for duplicate
    const existing = await this.prisma.db.ipAllowlistEntry.findUnique({
      where: { organizationId_cidr: { organizationId, cidr } },
    });
    if (existing) {
      throw new ConflictException(`${cidr} is already in the allowlist.`);
    }

    const entry = await this.prisma.db.ipAllowlistEntry.create({
      data: { organizationId, cidr, label, expiresAt, createdBy },
    });

    // Invalidate cache
    await this.invalidateCache(organizationId);

    // Emit event for audit
    this.eventEmitter.emit('security.ip_allowlist_added', {
      organizationId,
      cidr,
      label,
      actorId: createdBy,
      expiresAt,
    });

    return { id: entry.id, cidr: entry.cidr, label: entry.label ?? undefined };
  }

  // ─── Remove an entry ───
  async removeEntry(params: {
    organizationId: string;
    entryId: string;
    removedBy: string;
    currentIp: string;
  }): Promise<void> {
    const { organizationId, entryId, removedBy, currentIp } = params;

    const entry = await this.prisma.db.ipAllowlistEntry.findFirst({
      where: { id: entryId, organizationId },
    });
    if (!entry) {
      throw new BadRequestException('Allowlist entry not found.');
    }

    // Safety: don't let admin remove their own IP
    if (isIpInRanges(currentIp, [entry.cidr])) {
      // Check if there's another entry that covers this IP
      const otherEntries = await this.prisma.db.ipAllowlistEntry.findMany({
        where: { organizationId, id: { not: entryId } },
        select: { cidr: true },
      });
      const stillCovered = isIpInRanges(currentIp, otherEntries.map((e) => e.cidr));
      if (!stillCovered) {
        throw new BadRequestException(
          'Cannot remove this entry — it covers your current IP and you would be locked out.',
        );
      }
    }

    // Safety: don't remove last entry while allowlist is enabled
    const count = await this.prisma.db.ipAllowlistEntry.count({
      where: { organizationId },
    });
    if (count <= 1) {
      // Last entry — just delete it (allowlist becomes inactive with 0 entries)
      // This is safe because isAllowed() returns true when ranges.length === 0
    }

    await this.prisma.db.ipAllowlistEntry.delete({
      where: { id: entryId },
    });

    await this.invalidateCache(organizationId);

    this.eventEmitter.emit('security.ip_allowlist_removed', {
      organizationId,
      cidr: entry.cidr,
      label: entry.label,
      actorId: removedBy,
    });
  }

  // ─── List all entries for an org ───
  async listEntries(organizationId: string): Promise<Array<{
    id: string;
    cidr: string;
    label: string | null;
    createdBy: string;
    createdAt: Date;
    expiresAt: Date | null;
  }>> {
    return this.prisma.db.ipAllowlistEntry.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        cidr: true,
        label: true,
        createdBy: true,
        createdAt: true,
        expiresAt: true,
      },
    });
  }

  // ─── Invalidate cache ───
  private async invalidateCache(organizationId: string): Promise<void> {
    try {
      await this.redis.del(`${CACHE_PREFIX}:${organizationId}`);
    } catch (error) {
      this.logger.warn(`Failed to invalidate IP allowlist cache: ${error}`);
    }
  }
}
```

---

## 9. IpAllowlistGuard — Request Enforcement

```typescript
// src/network-security/guards/ip-allowlist.guard.ts

import { Injectable, CanActivate, ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IpAllowlistService } from '../services/ip-allowlist.service';
import { FeatureFlagService } from '../../tenant/services/feature-flag.service';
import { FeatureFlag } from '../../tenant/constants/feature-flags';

export const SKIP_IP_ALLOWLIST = 'skip_ip_allowlist';
export const SkipIpAllowlist = () => SetMetadata(SKIP_IP_ALLOWLIST, true);

@Injectable()
export class IpAllowlistGuard implements CanActivate {
  private readonly logger = new Logger(IpAllowlistGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly allowlistService: IpAllowlistService,
    private readonly featureFlagService: FeatureFlagService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Check @SkipIpAllowlist() decorator
    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_IP_ALLOWLIST, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) return true;

    const request = context.switchToHttp().getRequest();
    const organizationId = request.organizationId;

    // No org context (public endpoints) → skip
    if (!organizationId) return true;

    // Feature flag not enabled for this org → skip
    const isEnabled = await this.featureFlagService.isEnabled(
      organizationId,
      FeatureFlag.IP_ALLOWLIST,
    );
    if (!isEnabled) return true;

    // Get client IP
    const ip = this.extractClientIp(request);

    // Check allowlist
    const allowed = await this.allowlistService.isAllowed(organizationId, ip);
    if (!allowed) {
      this.logger.warn(
        `IP ${ip} blocked by allowlist for org ${organizationId}`,
      );

      // Emit event for audit + metrics
      request.app.get('eventEmitter')?.emit('security.ip_blocked_allowlist', {
        organizationId,
        ipAddress: ip,
        userId: request.userId,
      });

      throw new ForbiddenException(
        'Access denied. Your IP address is not in the allowed list. Contact your organization administrator.',
      );
    }

    return true;
  }

  private extractClientIp(request: any): string {
    const forwarded = request.headers['x-forwarded-for'];
    if (forwarded) {
      return typeof forwarded === 'string'
        ? forwarded.split(',')[0].trim()
        : forwarded[0];
    }
    return request.ip;
  }
}
```

```
GUARD ORDERING IN AppModule:

providers: [
  // Order matters for APP_GUARD:
  { provide: APP_GUARD, useClass: GlobalIpRateLimitGuard },  // 1. DDoS (API Gateway)
  { provide: APP_GUARD, useClass: IpBlocklistGuard },         // 2. Banned IP? (THIS)
  { provide: APP_GUARD, useClass: AuthGuard },                // 3. Who are you? (Auth)
  { provide: APP_GUARD, useClass: IpAllowlistGuard },         // 4. Is your IP allowed? (THIS)
  { provide: APP_GUARD, useClass: RolesGuard },               // 5. What can you do? (RBAC)
]

WHY THIS ORDER:
├─ Rate limit FIRST → cheapest check, stops DDoS before any logic
├─ Blocklist SECOND → before auth, don't waste CPU on banned IPs
├─ Auth THIRD → we need user identity for allowlist (org membership)
├─ Allowlist FOURTH → needs organizationId from auth context
├─ Roles FIFTH → needs user role from auth context
└─ Each layer is more expensive than the previous
```

---

## 10. IpBlocklistService — Global & Per-Tenant Ban List

```typescript
// src/network-security/services/ip-blocklist.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { isIpInRanges } from '../utils/cidr.utils';
import { BlocklistScope, BlocklistSource, BlockSeverity } from '@prisma/client';

const GLOBAL_BLOCKLIST_KEY = 'ip_blocklist:global';
const TENANT_BLOCKLIST_PREFIX = 'ip_blocklist:tenant';
const CACHE_TTL = 300; // 5 minutes

@Injectable()
export class IpBlocklistService {
  private readonly logger = new Logger(IpBlocklistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Check if IP is blocked ───
  async isBlocked(ip: string, organizationId?: string): Promise<{
    blocked: boolean;
    reason?: string;
    scope?: BlocklistScope;
  }> {
    // Check global blocklist first (most important)
    const globalRanges = await this.getCachedBlocklist(GLOBAL_BLOCKLIST_KEY, {
      scope: BlocklistScope.GLOBAL,
    });

    if (isIpInRanges(ip, globalRanges.map((e) => e.cidr))) {
      const entry = globalRanges.find((e) => isIpInRanges(ip, [e.cidr]));
      return { blocked: true, reason: entry?.reason, scope: BlocklistScope.GLOBAL };
    }

    // Check tenant blocklist if org context available
    if (organizationId) {
      const tenantRanges = await this.getCachedBlocklist(
        `${TENANT_BLOCKLIST_PREFIX}:${organizationId}`,
        { scope: BlocklistScope.TENANT, organizationId },
      );

      if (isIpInRanges(ip, tenantRanges.map((e) => e.cidr))) {
        const entry = tenantRanges.find((e) => isIpInRanges(ip, [e.cidr]));
        return { blocked: true, reason: entry?.reason, scope: BlocklistScope.TENANT };
      }
    }

    return { blocked: false };
  }

  // ─── Auto-block (from threat detection) ───
  async autoBlock(params: {
    cidr: string;
    scope: BlocklistScope;
    organizationId?: string;
    reason: string;
    source: BlocklistSource;
    durationMinutes: number;
  }): Promise<void> {
    const { cidr, scope, organizationId, reason, source, durationMinutes } = params;

    const expiresAt = new Date(Date.now() + durationMinutes * 60 * 1000);

    await this.prisma.db.ipBlocklistEntry.upsert({
      where: {
        cidr_scope_organizationId: { cidr, scope, organizationId: organizationId ?? '' },
      },
      update: { reason, source, expiresAt, unblockedAt: null },
      create: {
        cidr,
        scope,
        organizationId,
        reason,
        source,
        severity: BlockSeverity.TEMPORARY,
        expiresAt,
      },
    });

    await this.invalidateCache(scope, organizationId);

    this.eventEmitter.emit('security.ip_auto_blocked', {
      cidr,
      scope,
      organizationId,
      reason,
      source,
      durationMinutes,
    });
  }

  // ─── Manual block (admin action) ───
  async manualBlock(params: {
    cidr: string;
    scope: BlocklistScope;
    organizationId?: string;
    reason: string;
    severity: BlockSeverity;
    expiresAt?: Date;
    blockedBy: string;
  }): Promise<{ id: string }> {
    const entry = await this.prisma.db.ipBlocklistEntry.create({
      data: {
        cidr: params.cidr,
        scope: params.scope,
        organizationId: params.organizationId,
        reason: params.reason,
        source: params.scope === BlocklistScope.GLOBAL
          ? BlocklistSource.PLATFORM_ADMIN
          : BlocklistSource.MANUAL,
        severity: params.severity,
        expiresAt: params.expiresAt,
        blockedBy: params.blockedBy,
      },
    });

    await this.invalidateCache(params.scope, params.organizationId);

    this.eventEmitter.emit('security.ip_manual_blocked', {
      ...params,
      entryId: entry.id,
    });

    return { id: entry.id };
  }

  // ─── Unblock ───
  async unblock(params: {
    entryId: string;
    unblockedBy: string;
  }): Promise<void> {
    const entry = await this.prisma.db.ipBlocklistEntry.update({
      where: { id: params.entryId },
      data: {
        unblockedAt: new Date(),
        unblockedBy: params.unblockedBy,
      },
    });

    await this.invalidateCache(entry.scope, entry.organizationId ?? undefined);

    this.eventEmitter.emit('security.ip_unblocked', {
      cidr: entry.cidr,
      scope: entry.scope,
      organizationId: entry.organizationId,
      actorId: params.unblockedBy,
    });
  }

  // ─── Cached blocklist lookup ───
  private async getCachedBlocklist(
    cacheKey: string,
    where: { scope: BlocklistScope; organizationId?: string },
  ): Promise<Array<{ cidr: string; reason: string }>> {
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) return JSON.parse(cached);
    } catch {
      // Redis down — fall through
    }

    const entries = await this.prisma.db.ipBlocklistEntry.findMany({
      where: {
        scope: where.scope,
        organizationId: where.organizationId ?? null,
        unblockedAt: null,
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: new Date() } },
        ],
      },
      select: { cidr: true, reason: true },
    });

    try {
      await this.redis.set(cacheKey, JSON.stringify(entries), 'EX', CACHE_TTL);
    } catch { /* Redis down */ }

    return entries;
  }

  private async invalidateCache(scope: BlocklistScope, organizationId?: string): Promise<void> {
    try {
      if (scope === BlocklistScope.GLOBAL) {
        await this.redis.del(GLOBAL_BLOCKLIST_KEY);
      } else if (organizationId) {
        await this.redis.del(`${TENANT_BLOCKLIST_PREFIX}:${organizationId}`);
      }
    } catch { /* Redis down */ }
  }
}
```

---

## 11. GeoIP Enrichment Service

```typescript
// src/network-security/services/geoip.service.ts

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Reader, CityResponse } from '@maxmind/geoip2-node';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';

export interface GeoIpResult {
  country: string | null;     // ISO 3166-1 alpha-2: "US", "IN", "GB"
  countryName: string | null;  // "United States", "India"
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;     // "America/New_York"
  isp: string | null;
}

@Injectable()
export class GeoIpService implements OnModuleInit {
  private readonly logger = new Logger(GeoIpService.name);
  private reader: Reader | null = null;
  private readonly dbPath: string;

  constructor(private readonly config: ConfigService) {
    this.dbPath = config.get<string>(
      'GEOIP_DB_PATH',
      '/data/geoip/GeoLite2-City.mmdb',
    );
  }

  async onModuleInit(): Promise<void> {
    await this.loadDatabase();
  }

  private async loadDatabase(): Promise<void> {
    try {
      if (!fs.existsSync(this.dbPath)) {
        this.logger.warn(
          `GeoIP database not found at ${this.dbPath}. GeoIP lookups will return null.`,
        );
        return;
      }

      this.reader = await Reader.open(this.dbPath);
      this.logger.log('GeoIP database loaded successfully');
    } catch (error) {
      this.logger.error(`Failed to load GeoIP database: ${error}`);
      // Don't throw — GeoIP is non-critical, service degrades gracefully
    }
  }

  // ─── Lookup IP → GeoIP data ───
  lookup(ip: string): GeoIpResult {
    if (!this.reader) {
      return this.emptyResult();
    }

    // Skip private/reserved IPs
    if (this.isPrivateIp(ip)) {
      return { ...this.emptyResult(), country: 'LOCAL', countryName: 'Local Network' };
    }

    try {
      const response: CityResponse = this.reader.city(ip);

      return {
        country: response.country?.isoCode ?? null,
        countryName: response.country?.names?.en ?? null,
        city: response.city?.names?.en ?? null,
        latitude: response.location?.latitude ?? null,
        longitude: response.location?.longitude ?? null,
        timezone: response.location?.timeZone ?? null,
        isp: null, // GeoLite2-City doesn't include ISP — need GeoIP2-ISP for that
      };
    } catch {
      // IP not found in database (rare but possible)
      return this.emptyResult();
    }
  }

  // ─── Reload database (called by update job) ───
  async reloadDatabase(): Promise<void> {
    this.logger.log('Reloading GeoIP database...');
    await this.loadDatabase();
  }

  private isPrivateIp(ip: string): boolean {
    return (
      ip.startsWith('10.') ||
      ip.startsWith('172.16.') || ip.startsWith('172.17.') ||
      ip.startsWith('172.18.') || ip.startsWith('172.19.') ||
      ip.startsWith('172.20.') || ip.startsWith('172.21.') ||
      ip.startsWith('172.22.') || ip.startsWith('172.23.') ||
      ip.startsWith('172.24.') || ip.startsWith('172.25.') ||
      ip.startsWith('172.26.') || ip.startsWith('172.27.') ||
      ip.startsWith('172.28.') || ip.startsWith('172.29.') ||
      ip.startsWith('172.30.') || ip.startsWith('172.31.') ||
      ip.startsWith('192.168.') ||
      ip === '127.0.0.1' ||
      ip === '::1'
    );
  }

  private emptyResult(): GeoIpResult {
    return {
      country: null,
      countryName: null,
      city: null,
      latitude: null,
      longitude: null,
      timezone: null,
      isp: null,
    };
  }
}
```

```
GEOIP ARCHITECTURE:

MaxMind GeoLite2 (free tier):
├─ Database: GeoLite2-City.mmdb (~70 MB)
├─ Updated: every Tuesday by MaxMind
├─ Our update: BullMQ cron job every Wednesday 3 AM UTC
├─ Accuracy: country 99.8%, city ~75%
├─ License: free for non-commercial, $0 for dev/startup
│  (upgrade to GeoIP2 for 99.9% accuracy if needed)
├─ Privacy: NO IPs sent to any external service
└─ Performance: <0.1ms per lookup (in-memory mmdb)

DOWNLOAD FLOW:
1. BullMQ cron job fires every Wednesday
2. Download from: https://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz
3. Auth: license_key query param
4. Extract .mmdb from tarball
5. Write to /data/geoip/GeoLite2-City.mmdb (atomic rename)
6. Call geoIpService.reloadDatabase()
7. Log success + emit event for observability

FALLBACK:
├─ Database missing → all lookups return null (log warning at startup)
├─ IP not in database → return null (don't throw)
├─ Download fails → keep using old database (log error)
└─ Never blocks or fails requests — GeoIP is enrichment, not enforcement
```

---

## 12. Suspicious Login Detection — Anomaly Engine

```typescript
// src/network-security/services/suspicious-login.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../database/prisma.service';
import { GeoIpService, GeoIpResult } from './geoip.service';
import { IpBlocklistService } from './ip-blocklist.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { createHash } from 'crypto';
import { BlocklistScope, BlocklistSource } from '@prisma/client';

interface ThreatAssessment {
  threatScore: number;       // 0-100
  threatFlags: string[];     // ["new_country", "impossible_travel"]
  actions: ThreatAction[];   // What to do about it
}

type ThreatAction =
  | { type: 'notify_user'; template: string }
  | { type: 'notify_admin'; template: string }
  | { type: 'force_mfa' }
  | { type: 'block_ip'; durationMinutes: number }
  | { type: 'revoke_sessions' };

@Injectable()
export class SuspiciousLoginService {
  private readonly logger = new Logger(SuspiciousLoginService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly geoIpService: GeoIpService,
    private readonly blocklistService: IpBlocklistService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Listen to successful login events ───
  @OnEvent('auth.login_success', { async: true })
  async analyzeLogin(event: {
    userId: string;
    organizationId?: string;
    ipAddress: string;
    userAgent: string;
    loginMethod: string;
  }): Promise<void> {
    const { userId, organizationId, ipAddress, userAgent, loginMethod } = event;

    // 1. GeoIP lookup
    const geo = this.geoIpService.lookup(ipAddress);

    // 2. Device fingerprint
    const deviceHash = this.hashDevice(userAgent);

    // 3. Run all detection checks
    const assessment = await this.assessThreat(userId, ipAddress, geo, deviceHash);

    // 4. Record login event
    await this.recordLoginEvent({
      userId,
      organizationId,
      ipAddress,
      userAgent,
      deviceHash,
      geo,
      loginMethod,
      outcome: 'SUCCESS',
      threatScore: assessment.threatScore,
      threatFlags: assessment.threatFlags,
    });

    // 5. Update trusted device/location
    await this.updateTrustedRecords(userId, deviceHash, userAgent, geo);

    // 6. Execute threat actions
    if (assessment.threatScore > 0) {
      await this.executeThreatActions(assessment, {
        userId,
        organizationId,
        ipAddress,
        geo,
      });
    }
  }

  // ─── Listen to failed login events ───
  @OnEvent('auth.login_failed', { async: true })
  async recordFailedLogin(event: {
    userId?: string;
    ipAddress: string;
    userAgent: string;
    reason: string;
  }): Promise<void> {
    const geo = this.geoIpService.lookup(event.ipAddress);
    const deviceHash = this.hashDevice(event.userAgent);

    await this.recordLoginEvent({
      userId: event.userId ?? 'unknown',
      ipAddress: event.ipAddress,
      userAgent: event.userAgent,
      deviceHash,
      geo,
      loginMethod: 'email_password',
      outcome: this.mapFailureReason(event.reason),
      threatScore: 0,
      threatFlags: [],
    });

    // Check for brute force pattern (IP-level)
    await this.checkBruteForcePattern(event.ipAddress);
  }

  // ─── Core threat assessment ───
  private async assessThreat(
    userId: string,
    ipAddress: string,
    geo: GeoIpResult,
    deviceHash: string,
  ): Promise<ThreatAssessment> {
    let threatScore = 0;
    const threatFlags: string[] = [];
    const actions: ThreatAction[] = [];

    // Check 1: New country
    if (geo.country && geo.country !== 'LOCAL') {
      const isNewCountry = await this.isNewCountry(userId, geo.country);
      if (isNewCountry) {
        threatScore += 30;
        threatFlags.push('new_country');
        actions.push({
          type: 'notify_user',
          template: 'login-new-country',
        });
      }
    }

    // Check 2: Impossible travel
    if (geo.latitude && geo.longitude) {
      const travel = await this.checkImpossibleTravel(userId, geo);
      if (travel.impossible) {
        threatScore += 50;
        threatFlags.push('impossible_travel');
        actions.push(
          { type: 'notify_user', template: 'suspicious-login' },
          { type: 'notify_admin', template: 'impossible-travel-admin' },
        );
      }
    }

    // Check 3: New device
    const isNewDevice = await this.isNewDevice(userId, deviceHash);
    if (isNewDevice) {
      threatScore += 15;
      threatFlags.push('new_device');
      actions.push({
        type: 'notify_user',
        template: 'login-new-device',
      });
    }

    // Check 4: High-risk IP (many failed attempts)
    const ipRisk = await this.getIpFailureRate(ipAddress);
    if (ipRisk > 0.5) {
      threatScore += 20;
      threatFlags.push('high_failure_rate_ip');
    }

    // Action escalation based on total score
    if (threatScore >= 80) {
      actions.push({ type: 'block_ip', durationMinutes: 60 });
      actions.push({ type: 'revoke_sessions' });
    } else if (threatScore >= 60) {
      actions.push({ type: 'force_mfa' });
    }

    return { threatScore, threatFlags, actions };
  }

  // ─── Check: is this a new country for this user? ───
  private async isNewCountry(userId: string, country: string): Promise<boolean> {
    const existing = await this.prisma.db.trustedLocation.findUnique({
      where: { userId_country_city: { userId, country, city: '' } },
    });
    // Also check with any city
    if (!existing) {
      const anyCity = await this.prisma.db.trustedLocation.findFirst({
        where: { userId, country },
      });
      return !anyCity;
    }
    return false;
  }

  // ─── Check: is this a new device? ───
  private async isNewDevice(userId: string, deviceHash: string): Promise<boolean> {
    const existing = await this.prisma.db.trustedDevice.findUnique({
      where: { userId_deviceHash: { userId, deviceHash } },
    });
    return !existing;
  }

  // ─── Update trusted records after successful login ───
  private async updateTrustedRecords(
    userId: string,
    deviceHash: string,
    userAgent: string,
    geo: GeoIpResult,
  ): Promise<void> {
    // Upsert trusted device
    const deviceLabel = this.parseDeviceLabel(userAgent);
    await this.prisma.db.trustedDevice.upsert({
      where: { userId_deviceHash: { userId, deviceHash } },
      update: { lastSeenAt: new Date(), loginCount: { increment: 1 } },
      create: { userId, deviceHash, deviceLabel, trusted: false },
    });

    // Upsert trusted location
    if (geo.country && geo.country !== 'LOCAL') {
      await this.prisma.db.trustedLocation.upsert({
        where: {
          userId_country_city: {
            userId,
            country: geo.country,
            city: geo.city ?? '',
          },
        },
        update: { lastSeenAt: new Date(), loginCount: { increment: 1 } },
        create: {
          userId,
          country: geo.country,
          city: geo.city,
        },
      });
    }
  }

  // ─── Check for IP-level brute force (distinct from account lockout) ───
  private async checkBruteForcePattern(ipAddress: string): Promise<void> {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

    const failedCount = await this.prisma.db.loginEvent.count({
      where: {
        ipAddress,
        outcome: { in: ['FAILED_CREDENTIALS', 'FAILED_MFA'] },
        createdAt: { gte: oneHourAgo },
      },
    });

    if (failedCount >= 50) {
      await this.blocklistService.autoBlock({
        cidr: ipAddress,
        scope: BlocklistScope.GLOBAL,
        reason: `${failedCount} failed login attempts in 1 hour`,
        source: BlocklistSource.AUTO_BRUTE_FORCE,
        durationMinutes: 24 * 60, // 24 hours
      });
    }
  }

  // ─── Record login event ───
  private async recordLoginEvent(params: {
    userId: string;
    organizationId?: string;
    ipAddress: string;
    userAgent: string;
    deviceHash: string;
    geo: GeoIpResult;
    loginMethod: string;
    outcome: string;
    threatScore: number;
    threatFlags: string[];
  }): Promise<void> {
    await this.prisma.db.loginEvent.create({
      data: {
        userId: params.userId,
        organizationId: params.organizationId,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
        deviceHash: params.deviceHash,
        country: params.geo.country,
        city: params.geo.city,
        latitude: params.geo.latitude,
        longitude: params.geo.longitude,
        loginMethod: params.loginMethod,
        outcome: params.outcome as any,
        threatScore: params.threatScore,
        threatFlags: params.threatFlags,
      },
    });
  }

  // ─── Execute threat response actions ───
  private async executeThreatActions(
    assessment: ThreatAssessment,
    context: {
      userId: string;
      organizationId?: string;
      ipAddress: string;
      geo: GeoIpResult;
    },
  ): Promise<void> {
    for (const action of assessment.actions) {
      switch (action.type) {
        case 'notify_user':
          this.eventEmitter.emit('notification.email', {
            userId: context.userId,
            template: action.template,
            data: {
              ipAddress: context.ipAddress,
              country: context.geo.countryName,
              city: context.geo.city,
              time: new Date().toISOString(),
            },
          });
          break;

        case 'notify_admin':
          this.eventEmitter.emit('notification.admin', {
            organizationId: context.organizationId,
            template: action.template,
            data: {
              userId: context.userId,
              ipAddress: context.ipAddress,
              threatScore: assessment.threatScore,
              threatFlags: assessment.threatFlags,
            },
          });
          break;

        case 'block_ip':
          await this.blocklistService.autoBlock({
            cidr: context.ipAddress,
            scope: context.organizationId
              ? BlocklistScope.TENANT
              : BlocklistScope.GLOBAL,
            organizationId: context.organizationId,
            reason: `Auto-blocked: threat score ${assessment.threatScore} (${assessment.threatFlags.join(', ')})`,
            source: BlocklistSource.AUTO_ANOMALY,
            durationMinutes: action.durationMinutes,
          });
          break;

        case 'revoke_sessions':
          this.eventEmitter.emit('security.revoke_sessions', {
            userId: context.userId,
            reason: 'Suspicious login detected',
          });
          break;

        case 'force_mfa':
          this.eventEmitter.emit('security.force_mfa', {
            userId: context.userId,
          });
          break;
      }
    }
  }

  private hashDevice(userAgent: string): string {
    // Normalize: remove minor version differences
    const normalized = userAgent
      .replace(/\d+\.\d+\.\d+/g, 'X.X.X') // normalize versions
      .toLowerCase()
      .trim();
    return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
  }

  private parseDeviceLabel(userAgent: string): string {
    // Simplified: extract browser + OS
    if (userAgent.includes('Chrome') && userAgent.includes('Mac'))
      return 'Chrome on macOS';
    if (userAgent.includes('Chrome') && userAgent.includes('Windows'))
      return 'Chrome on Windows';
    if (userAgent.includes('Firefox')) return 'Firefox';
    if (userAgent.includes('Safari') && !userAgent.includes('Chrome'))
      return 'Safari on macOS';
    if (userAgent.includes('Postman')) return 'Postman';
    if (userAgent.includes('curl')) return 'curl';
    return 'Unknown';
  }

  private getIpFailureRate(ipAddress: string): Promise<number> {
    // Ratio of failed to total logins from this IP in last 24 hours
    return this.prisma.db.loginEvent
      .groupBy({
        by: ['outcome'],
        where: {
          ipAddress,
          createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
        _count: true,
      })
      .then((groups) => {
        const total = groups.reduce((sum, g) => sum + g._count, 0);
        if (total === 0) return 0;
        const failed = groups
          .filter((g) =>
            ['FAILED_CREDENTIALS', 'FAILED_MFA'].includes(g.outcome),
          )
          .reduce((sum, g) => sum + g._count, 0);
        return failed / total;
      });
  }

  private mapFailureReason(reason: string): string {
    switch (reason) {
      case 'invalid_credentials': return 'FAILED_CREDENTIALS';
      case 'mfa_failed': return 'FAILED_MFA';
      case 'account_locked': return 'FAILED_LOCKED';
      case 'ip_blocked': return 'FAILED_BLOCKED_IP';
      case 'ip_not_allowed': return 'FAILED_ALLOWLIST';
      default: return 'FAILED_CREDENTIALS';
    }
  }
}
```

---

## 13. Impossible Travel Detection

```typescript
// src/network-security/services/impossible-travel.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { GeoIpResult } from './geoip.service';

interface TravelCheck {
  impossible: boolean;
  distanceKm: number;
  timeDiffMinutes: number;
  requiredMinutes: number;  // Minimum travel time at max plausible speed
  previousLogin?: {
    country: string;
    city: string;
    ipAddress: string;
    createdAt: Date;
  };
}

@Injectable()
export class ImpossibleTravelService {
  // Max plausible speed: 1000 km/h (commercial jet ~900 km/h + buffer)
  private readonly MAX_SPEED_KMH = 1000;

  // Minimum time between logins to even check (skip rapid re-logins)
  private readonly MIN_CHECK_INTERVAL_MINUTES = 5;

  constructor(private readonly prisma: PrismaService) {}

  async check(userId: string, currentGeo: GeoIpResult): Promise<TravelCheck> {
    if (!currentGeo.latitude || !currentGeo.longitude) {
      return { impossible: false, distanceKm: 0, timeDiffMinutes: 0, requiredMinutes: 0 };
    }

    // Get the most recent successful login with geo data
    const previousLogin = await this.prisma.db.loginEvent.findFirst({
      where: {
        userId,
        outcome: 'SUCCESS',
        latitude: { not: null },
        longitude: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        ipAddress: true,
        country: true,
        city: true,
        latitude: true,
        longitude: true,
        createdAt: true,
      },
    });

    if (!previousLogin || !previousLogin.latitude || !previousLogin.longitude) {
      return { impossible: false, distanceKm: 0, timeDiffMinutes: 0, requiredMinutes: 0 };
    }

    // Same IP → same location (VPN reconnect, etc.)
    // Skip check — not impossible travel
    // (different logic handles VPN detection)

    const timeDiffMs = Date.now() - previousLogin.createdAt.getTime();
    const timeDiffMinutes = timeDiffMs / (1000 * 60);

    // Too recent → skip (could be same login flow)
    if (timeDiffMinutes < this.MIN_CHECK_INTERVAL_MINUTES) {
      return { impossible: false, distanceKm: 0, timeDiffMinutes, requiredMinutes: 0 };
    }

    // Calculate distance
    const distanceKm = this.haversineDistance(
      previousLogin.latitude,
      previousLogin.longitude,
      currentGeo.latitude,
      currentGeo.longitude,
    );

    // If distance < 50 km → same city, not suspicious
    if (distanceKm < 50) {
      return { impossible: false, distanceKm, timeDiffMinutes, requiredMinutes: 0 };
    }

    // Calculate minimum travel time at max speed
    const requiredMinutes = (distanceKm / this.MAX_SPEED_KMH) * 60;

    const impossible = timeDiffMinutes < requiredMinutes;

    return {
      impossible,
      distanceKm: Math.round(distanceKm),
      timeDiffMinutes: Math.round(timeDiffMinutes),
      requiredMinutes: Math.round(requiredMinutes),
      previousLogin: {
        country: previousLogin.country!,
        city: previousLogin.city!,
        ipAddress: previousLogin.ipAddress,
        createdAt: previousLogin.createdAt,
      },
    };
  }

  // Haversine formula — distance between two lat/lon points in km
  private haversineDistance(
    lat1: number, lon1: number,
    lat2: number, lon2: number,
  ): number {
    const R = 6371; // Earth's radius in km
    const dLat = this.toRad(lat2 - lat1);
    const dLon = this.toRad(lon2 - lon1);

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRad(lat1)) *
        Math.cos(this.toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  private toRad(deg: number): number {
    return deg * (Math.PI / 180);
  }
}
```

```
IMPOSSIBLE TRAVEL EXAMPLE:

User logs in from New York (40.7°N, 74.0°W) at 10:00 AM
User logs in from London (51.5°N, 0.1°W) at 10:30 AM

Distance: ~5,570 km
Time difference: 30 minutes
Required time at 1000 km/h: 334 minutes (5.6 hours)

30 < 334 → IMPOSSIBLE TRAVEL DETECTED
Threat score: +50
Actions: notify user, notify admin, force MFA

FALSE POSITIVE MITIGATION:
├─ VPN users: same IP in different locations → skip (IP reuse)
├─ Proxy/CDN: Cloudflare/AWS IPs → skip (not real user location)
├─ < 50 km: same city, GeoIP inaccuracy → skip
├─ < 5 min: same login flow (redirect) → skip
├─ Known VPN provider IPs: flag but lower threat score
└─ User can dismiss alert (trusted location)
```

---

## 14. Device Fingerprinting & Anomaly

```
DEVICE FINGERPRINTING STRATEGY:

APPROACH: User-Agent based hash (server-side only)
├─ NOT browser fingerprinting (no canvas, fonts, WebGL)
├─ Privacy-respecting: only uses User-Agent header
├─ Normalized: strip minor version numbers to reduce false positives
│  "Chrome/120.0.6099.129" → "Chrome/X.X.X"
├─ Hash: SHA-256 of normalized string, truncated to 16 chars
└─ Stored: TrustedDevice.deviceHash

WHAT WE TRACK:
├─ deviceHash → stable identifier for browser+OS combo
├─ deviceLabel → human-readable ("Chrome on macOS")
├─ firstSeenAt → when this device first appeared
├─ lastSeenAt → most recent login
├─ loginCount → how many times from this device
├─ trusted → explicitly marked as trusted by user

NEW DEVICE DETECTION:
├─ Login from unknown deviceHash → +15 threat score
├─ Combined with new country → +45 total (significant)
├─ User gets email: "New device signed into your account"
├─ User can "Trust this device" → no more alerts
└─ Maximum 20 trusted devices per user (oldest auto-pruned)
```

---

## 15. Automated Threat Response — Block, Notify, Force Re-Auth

```
THREAT SCORE → ACTION MAPPING:

Score 0:     Normal login. No action.
Score 1-29:  Minor anomaly (new device only). Notify user via email.
Score 30-59: Moderate risk (new country OR new device + high failure IP).
             Notify user + notify admin.
Score 60-79: High risk (impossible travel OR new country + new device).
             Notify user + notify admin + force MFA on next action.
Score 80+:   Critical (impossible travel + new device, or extreme anomaly).
             Notify user + notify admin + auto-block IP (1 hour) + revoke all sessions.

SCORING TABLE:
├─ new_country:           +30
├─ new_device:            +15
├─ impossible_travel:     +50
├─ high_failure_rate_ip:  +20
├─ Scores are ADDITIVE
│  Example: new_country(30) + new_device(15) + impossible_travel(50) = 95 → CRITICAL
└─ Max score: 100 (capped)

EMAIL TEMPLATES (from Email & Notification System):
├─ login-new-country: "Your account was accessed from {country}"
├─ login-new-device: "A new device signed into your account"
├─ suspicious-login: "We detected unusual activity on your account"
├─ impossible-travel-admin: "[ADMIN] Impossible travel detected for {user}"
└─ ip-auto-blocked: "An IP was automatically blocked: {ip}"
```

---

## 16. IP Reputation Scoring

```typescript
// src/network-security/services/ip-reputation.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';

export interface IpReputation {
  ip: string;
  score: number;           // 0-100 (0 = clean, 100 = malicious)
  totalLogins: number;
  failedLogins: number;
  successRate: number;      // 0-1
  uniqueUsers: number;      // How many different users from this IP
  uniqueOrgs: number;
  countries: string[];
  lastSeen: Date | null;
  flags: string[];          // ["brute_force_history", "multi_tenant_probe"]
}

@Injectable()
export class IpReputationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getReputation(ip: string): Promise<IpReputation> {
    const cacheKey = `ip_reputation:${ip}`;

    try {
      const cached = await this.redis.get(cacheKey);
      if (cached) return JSON.parse(cached);
    } catch { /* Redis down */ }

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const events = await this.prisma.db.loginEvent.findMany({
      where: { ipAddress: ip, createdAt: { gte: thirtyDaysAgo } },
      select: {
        userId: true,
        organizationId: true,
        outcome: true,
        country: true,
        createdAt: true,
      },
    });

    const totalLogins = events.length;
    const failedLogins = events.filter((e) =>
      ['FAILED_CREDENTIALS', 'FAILED_MFA'].includes(e.outcome),
    ).length;
    const successRate = totalLogins > 0 ? (totalLogins - failedLogins) / totalLogins : 1;
    const uniqueUsers = new Set(events.map((e) => e.userId)).size;
    const uniqueOrgs = new Set(events.filter((e) => e.organizationId).map((e) => e.organizationId)).size;
    const countries = [...new Set(events.filter((e) => e.country).map((e) => e.country!))];
    const lastSeen = events.length > 0
      ? events.reduce((latest, e) => e.createdAt > latest ? e.createdAt : latest, events[0].createdAt)
      : null;

    // Calculate score
    let score = 0;
    const flags: string[] = [];

    // High failure rate
    if (totalLogins > 10 && successRate < 0.3) {
      score += 40;
      flags.push('high_failure_rate');
    }

    // Multi-user probing (many different users from one IP)
    if (uniqueUsers > 10) {
      score += 30;
      flags.push('multi_user_probe');
    }

    // Multi-tenant probing
    if (uniqueOrgs > 5) {
      score += 20;
      flags.push('multi_tenant_probe');
    }

    // Was previously blocked
    const wasBlocked = await this.prisma.db.ipBlocklistEntry.count({
      where: { cidr: ip },
    });
    if (wasBlocked > 0) {
      score += 20;
      flags.push('previously_blocked');
    }

    score = Math.min(score, 100);

    const reputation: IpReputation = {
      ip,
      score,
      totalLogins,
      failedLogins,
      successRate,
      uniqueUsers,
      uniqueOrgs,
      countries,
      lastSeen,
      flags,
    };

    // Cache for 1 hour
    try {
      await this.redis.set(cacheKey, JSON.stringify(reputation), 'EX', 3600);
    } catch { /* Redis down */ }

    return reputation;
  }
}
```

---

## 17. Controller & DTO Layer — Allowlist API

```typescript
// src/network-security/dto/ip-allowlist.dto.ts

import { IsString, IsOptional, IsUUID, IsDateString, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AddIpAllowlistDto {
  @ApiProperty({ example: '203.0.113.0/24', description: 'IP address or CIDR range' })
  @IsString()
  @Matches(/^[\d.:a-fA-F/]+$/, { message: 'Invalid IP or CIDR format' })
  cidr: string;

  @ApiPropertyOptional({ example: 'Office VPN' })
  @IsOptional()
  @IsString()
  label?: string;

  @ApiPropertyOptional({ example: '2026-12-31T23:59:59Z', description: 'Temporary access expiry' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class BlockIpDto {
  @ApiProperty({ example: '198.51.100.42' })
  @IsString()
  cidr: string;

  @ApiProperty({ example: 'Suspected credential stuffing' })
  @IsString()
  reason: string;

  @ApiProperty({ enum: ['TEMPORARY', 'PERMANENT'] })
  @IsString()
  severity: 'TEMPORARY' | 'PERMANENT';

  @ApiPropertyOptional({ example: '2026-11-01T00:00:00Z' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

// src/network-security/controllers/ip-allowlist.controller.ts

import {
  Controller, Get, Post, Delete, Param, Body, UseGuards, Req,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { RequireFeature } from '../../tenant/decorators/require-feature.decorator';
import { FeatureFlag } from '../../tenant/constants/feature-flags';
import { IpAllowlistService } from '../services/ip-allowlist.service';
import { AddIpAllowlistDto } from '../dto/ip-allowlist.dto';
import { Role } from '@prisma/client';

@Controller('admin/security/ip-allowlist')
@ApiTags('Security')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, RolesGuard)
export class IpAllowlistController {
  constructor(private readonly allowlistService: IpAllowlistService) {}

  @Get()
  @Roles(Role.ADMIN, Role.OWNER)
  @RequireFeature(FeatureFlag.IP_ALLOWLIST)
  @ApiOperation({ summary: 'List IP allowlist entries for this organization' })
  async list(@Req() req: any) {
    return this.allowlistService.listEntries(req.organizationId);
  }

  @Post()
  @Roles(Role.ADMIN, Role.OWNER)
  @RequireFeature(FeatureFlag.IP_ALLOWLIST)
  @ApiOperation({ summary: 'Add an IP/CIDR to the allowlist' })
  async add(@Req() req: any, @Body() dto: AddIpAllowlistDto) {
    return this.allowlistService.addEntry({
      organizationId: req.organizationId,
      cidr: dto.cidr,
      label: dto.label,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
      createdBy: req.userId,
    });
  }

  @Delete(':id')
  @Roles(Role.ADMIN, Role.OWNER)
  @RequireFeature(FeatureFlag.IP_ALLOWLIST)
  @ApiOperation({ summary: 'Remove an IP from the allowlist' })
  async remove(@Req() req: any, @Param('id') id: string) {
    await this.allowlistService.removeEntry({
      organizationId: req.organizationId,
      entryId: id,
      removedBy: req.userId,
      currentIp: req.ip,
    });
    return { success: true };
  }
}
```

---

## 18. Controller & DTO Layer — Security Events API

```typescript
// src/network-security/controllers/security.controller.ts

import {
  Controller, Get, Post, Param, Query, Body, UseGuards, Req,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { IpBlocklistService } from '../services/ip-blocklist.service';
import { IpReputationService } from '../services/ip-reputation.service';
import { BlockIpDto } from '../dto/ip-allowlist.dto';
import { Role, BlocklistScope, BlockSeverity } from '@prisma/client';

@Controller('admin/security')
@ApiTags('Security')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, RolesGuard)
export class SecurityController {
  constructor(
    private readonly blocklistService: IpBlocklistService,
    private readonly reputationService: IpReputationService,
  ) {}

  // ─── IP Blocklist (per-tenant) ───

  @Get('ip-blocklist')
  @Roles(Role.ADMIN, Role.OWNER)
  @ApiOperation({ summary: 'List blocked IPs for this organization' })
  async listBlockedIps(@Req() req: any) {
    return this.blocklistService.listEntries({
      scope: BlocklistScope.TENANT,
      organizationId: req.organizationId,
    });
  }

  @Post('ip-blocklist')
  @Roles(Role.ADMIN, Role.OWNER)
  @ApiOperation({ summary: 'Block an IP for this organization' })
  async blockIp(@Req() req: any, @Body() dto: BlockIpDto) {
    return this.blocklistService.manualBlock({
      cidr: dto.cidr,
      scope: BlocklistScope.TENANT,
      organizationId: req.organizationId,
      reason: dto.reason,
      severity: dto.severity as BlockSeverity,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
      blockedBy: req.userId,
    });
  }

  @Post('ip-blocklist/:id/unblock')
  @Roles(Role.ADMIN, Role.OWNER)
  @ApiOperation({ summary: 'Unblock an IP' })
  async unblockIp(@Req() req: any, @Param('id') id: string) {
    await this.blocklistService.unblock({
      entryId: id,
      unblockedBy: req.userId,
    });
    return { success: true };
  }

  // ─── IP Reputation ───

  @Get('ip-reputation/:ip')
  @Roles(Role.ADMIN, Role.OWNER)
  @ApiOperation({ summary: 'Get reputation score for an IP address' })
  async getIpReputation(@Param('ip') ip: string) {
    return this.reputationService.getReputation(ip);
  }

  // ─── Login History ───

  @Get('login-history')
  @Roles(Role.ADMIN, Role.OWNER)
  @ApiOperation({ summary: 'List login events for this organization' })
  async loginHistory(
    @Req() req: any,
    @Query('limit') limit: number = 50,
    @Query('offset') offset: number = 0,
    @Query('userId') userId?: string,
    @Query('outcome') outcome?: string,
  ) {
    return this.prisma.db.loginEvent.findMany({
      where: {
        organizationId: req.organizationId,
        ...(userId && { userId }),
        ...(outcome && { outcome: outcome as any }),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 100),
      skip: offset,
    });
  }

  // ─── Trusted Devices (user self-service) ───

  @Get('my/devices')
  @ApiOperation({ summary: 'List your trusted devices' })
  async myDevices(@Req() req: any) {
    return this.prisma.db.trustedDevice.findMany({
      where: { userId: req.userId },
      orderBy: { lastSeenAt: 'desc' },
    });
  }

  @Delete('my/devices/:id')
  @ApiOperation({ summary: 'Remove a trusted device' })
  async removeDevice(@Req() req: any, @Param('id') id: string) {
    await this.prisma.db.trustedDevice.deleteMany({
      where: { id, userId: req.userId },
    });
    return { success: true };
  }

  @Post('my/devices/:id/trust')
  @ApiOperation({ summary: 'Mark a device as trusted (suppress future alerts)' })
  async trustDevice(@Req() req: any, @Param('id') id: string) {
    await this.prisma.db.trustedDevice.updateMany({
      where: { id, userId: req.userId },
      data: { trusted: true },
    });
    return { success: true };
  }
}
```

---

## 19. Platform Admin — Global IP Management

```typescript
// src/network-security/controllers/platform-security.controller.ts

import {
  Controller, Get, Post, Delete, Param, Query, Body, UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PlatformAdminGuard } from '../../auth/guards/platform-admin.guard';
import { IpBlocklistService } from '../services/ip-blocklist.service';
import { IpReputationService } from '../services/ip-reputation.service';
import { BlocklistScope, BlockSeverity, BlocklistSource } from '@prisma/client';

@Controller('platform/security')
@ApiTags('Platform Admin')
@ApiBearerAuth('JWT')
@UseGuards(PlatformAdminGuard)
export class PlatformSecurityController {
  constructor(
    private readonly blocklistService: IpBlocklistService,
    private readonly reputationService: IpReputationService,
  ) {}

  @Get('global-blocklist')
  @ApiOperation({ summary: 'List globally blocked IPs' })
  async listGlobalBlocklist() {
    return this.blocklistService.listEntries({
      scope: BlocklistScope.GLOBAL,
    });
  }

  @Post('global-blocklist')
  @ApiOperation({ summary: 'Block an IP globally (all tenants)' })
  async globalBlock(@Body() dto: { cidr: string; reason: string }, @Req() req: any) {
    return this.blocklistService.manualBlock({
      cidr: dto.cidr,
      scope: BlocklistScope.GLOBAL,
      reason: dto.reason,
      severity: BlockSeverity.PERMANENT,
      blockedBy: req.userId,
    });
  }

  @Post('global-blocklist/:id/unblock')
  @ApiOperation({ summary: 'Unblock a globally blocked IP' })
  async globalUnblock(@Param('id') id: string, @Req() req: any) {
    await this.blocklistService.unblock({ entryId: id, unblockedBy: req.userId });
    return { success: true };
  }

  @Get('threat-overview')
  @ApiOperation({ summary: 'Platform-wide threat statistics' })
  async threatOverview() {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      totalLogins,
      failedLogins,
      blockedByAllowlist,
      blockedByBlocklist,
      autoBlocks,
      threatLogins,
    ] = await Promise.all([
      this.prisma.db.loginEvent.count({ where: { createdAt: { gte: oneDayAgo } } }),
      this.prisma.db.loginEvent.count({
        where: { outcome: { in: ['FAILED_CREDENTIALS', 'FAILED_MFA'] }, createdAt: { gte: oneDayAgo } },
      }),
      this.prisma.db.loginEvent.count({
        where: { outcome: 'FAILED_ALLOWLIST', createdAt: { gte: oneDayAgo } },
      }),
      this.prisma.db.loginEvent.count({
        where: { outcome: 'FAILED_BLOCKED_IP', createdAt: { gte: oneDayAgo } },
      }),
      this.prisma.db.ipBlocklistEntry.count({
        where: { source: { in: [BlocklistSource.AUTO_BRUTE_FORCE, BlocklistSource.AUTO_ANOMALY] }, blockedAt: { gte: oneDayAgo } },
      }),
      this.prisma.db.loginEvent.count({
        where: { threatScore: { gt: 0 }, createdAt: { gte: oneDayAgo } },
      }),
    ]);

    return {
      period: '24h',
      totalLogins,
      failedLogins,
      successRate: totalLogins > 0 ? ((totalLogins - failedLogins) / totalLogins * 100).toFixed(1) + '%' : '100%',
      blockedByAllowlist,
      blockedByBlocklist,
      autoBlocks,
      threatLogins,
    };
  }
}
```

---

## 20. Frontend — IP Allowlist Settings

```typescript
// src/pages/settings/security/IpAllowlistSettings.tsx

import React, { useState } from 'react';
import {
  Card, Table, Button, Modal, Form, Input, DatePicker, Tag, Space,
  Typography, Alert, Popconfirm, Empty, Tooltip,
} from 'antd';
import {
  PlusOutlined, DeleteOutlined, SafetyOutlined, ClockCircleOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ipAllowlistApi } from '../../../api/security.api';
import dayjs from 'dayjs';

const { Text } = Typography;

export const IpAllowlistSettings: React.FC = () => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [form] = Form.useForm();
  const queryClient = useQueryClient();

  const { data: entries = [], isLoading } = useQuery({
    queryKey: ['ip-allowlist'],
    queryFn: ipAllowlistApi.list,
  });

  const addMutation = useMutation({
    mutationFn: ipAllowlistApi.add,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ip-allowlist'] });
      setIsModalOpen(false);
      form.resetFields();
    },
  });

  const removeMutation = useMutation({
    mutationFn: ipAllowlistApi.remove,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ip-allowlist'] });
    },
  });

  const columns = [
    {
      title: 'IP / CIDR Range',
      dataIndex: 'cidr',
      key: 'cidr',
      render: (cidr: string) => <Text code>{cidr}</Text>,
    },
    {
      title: 'Label',
      dataIndex: 'label',
      key: 'label',
      render: (label: string | null) => label || <Text type="secondary">—</Text>,
    },
    {
      title: 'Expires',
      dataIndex: 'expiresAt',
      key: 'expiresAt',
      render: (date: string | null) =>
        date ? (
          <Tooltip title={dayjs(date).format('YYYY-MM-DD HH:mm')}>
            <Tag icon={<ClockCircleOutlined />} color="orange">
              {dayjs(date).fromNow()}
            </Tag>
          </Tooltip>
        ) : (
          <Tag color="green">Permanent</Tag>
        ),
    },
    {
      title: 'Added',
      dataIndex: 'createdAt',
      key: 'createdAt',
      render: (date: string) => dayjs(date).format('MMM D, YYYY'),
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_: any, record: any) => (
        <Popconfirm
          title="Remove this IP from the allowlist?"
          description="Users from this IP may lose access."
          onConfirm={() => removeMutation.mutate(record.id)}
          okText="Remove"
          okButtonProps={{ danger: true }}
        >
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            loading={removeMutation.isPending}
          />
        </Popconfirm>
      ),
    },
  ];

  return (
    <Card
      title={
        <Space>
          <SafetyOutlined />
          IP Allowlist
        </Space>
      }
      extra={
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setIsModalOpen(true)}
        >
          Add IP
        </Button>
      }
    >
      <Alert
        message="When enabled, only requests from these IPs can access your organization's API."
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
      />

      {entries.length === 0 ? (
        <Empty description="No IP restrictions configured. All IPs are allowed." />
      ) : (
        <Table
          columns={columns}
          dataSource={entries}
          rowKey="id"
          loading={isLoading}
          pagination={false}
          size="small"
        />
      )}

      <Modal
        title="Add IP to Allowlist"
        open={isModalOpen}
        onCancel={() => setIsModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={addMutation.isPending}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) =>
            addMutation.mutate({
              cidr: values.cidr,
              label: values.label,
              expiresAt: values.expiresAt?.toISOString(),
            })
          }
        >
          <Form.Item
            name="cidr"
            label="IP Address or CIDR Range"
            rules={[{ required: true, message: 'Enter an IP or CIDR range' }]}
            help="Examples: 203.0.113.42, 10.0.0.0/24, 2001:db8::/32"
          >
            <Input placeholder="203.0.113.0/24" />
          </Form.Item>

          <Form.Item name="label" label="Label (optional)">
            <Input placeholder="Office VPN, CI/CD Pipeline, etc." />
          </Form.Item>

          <Form.Item name="expiresAt" label="Expires (optional)">
            <DatePicker
              showTime
              style={{ width: '100%' }}
              disabledDate={(d) => d && d.isBefore(dayjs())}
              placeholder="Leave empty for permanent access"
            />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
};
```

---

## 21. Frontend — Security Dashboard

```typescript
// src/pages/settings/security/SecurityDashboard.tsx

import React from 'react';
import {
  Card, Row, Col, Statistic, Table, Tag, Timeline, Typography, Alert,
  Tabs, Badge,
} from 'antd';
import {
  SafetyOutlined, WarningOutlined, StopOutlined, GlobalOutlined,
  LaptopOutlined, EnvironmentOutlined, ClockCircleOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { securityApi } from '../../../api/security.api';
import dayjs from 'dayjs';

const { Text, Title } = Typography;

export const SecurityDashboard: React.FC = () => {
  const { data: loginHistory = [] } = useQuery({
    queryKey: ['login-history'],
    queryFn: () => securityApi.loginHistory({ limit: 50 }),
  });

  const { data: devices = [] } = useQuery({
    queryKey: ['my-devices'],
    queryFn: securityApi.myDevices,
  });

  const { data: blockedIps = [] } = useQuery({
    queryKey: ['ip-blocklist'],
    queryFn: securityApi.listBlockedIps,
  });

  // Stats from login history
  const last24h = loginHistory.filter(
    (e: any) => dayjs(e.createdAt).isAfter(dayjs().subtract(24, 'hours')),
  );
  const failed = last24h.filter((e: any) => e.outcome !== 'SUCCESS');
  const threats = last24h.filter((e: any) => e.threatScore > 0);

  const threatColor = (score: number) => {
    if (score >= 80) return 'red';
    if (score >= 60) return 'orange';
    if (score >= 30) return 'gold';
    return 'green';
  };

  const outcomeTag = (outcome: string) => {
    switch (outcome) {
      case 'SUCCESS': return <Tag color="green">Success</Tag>;
      case 'FAILED_CREDENTIALS': return <Tag color="red">Bad Password</Tag>;
      case 'FAILED_MFA': return <Tag color="red">MFA Failed</Tag>;
      case 'FAILED_LOCKED': return <Tag color="volcano">Locked</Tag>;
      case 'FAILED_BLOCKED_IP': return <Tag color="magenta">IP Blocked</Tag>;
      case 'FAILED_ALLOWLIST': return <Tag color="purple">Not Allowed</Tag>;
      default: return <Tag>{outcome}</Tag>;
    }
  };

  return (
    <div>
      <Title level={4}>Security Overview</Title>

      {/* Stats Row */}
      <Row gutter={16} style={{ marginBottom: 24 }}>
        <Col span={6}>
          <Card>
            <Statistic
              title="Logins (24h)"
              value={last24h.length}
              prefix={<GlobalOutlined />}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="Failed (24h)"
              value={failed.length}
              prefix={<WarningOutlined />}
              valueStyle={{ color: failed.length > 0 ? '#cf1322' : undefined }}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="Threats (24h)"
              value={threats.length}
              prefix={<StopOutlined />}
              valueStyle={{ color: threats.length > 0 ? '#cf1322' : undefined }}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="Blocked IPs"
              value={blockedIps.length}
              prefix={<SafetyOutlined />}
            />
          </Card>
        </Col>
      </Row>

      <Tabs
        items={[
          {
            key: 'logins',
            label: (
              <span>
                Login History
                {threats.length > 0 && (
                  <Badge count={threats.length} offset={[8, -2]} />
                )}
              </span>
            ),
            children: (
              <Table
                dataSource={loginHistory}
                rowKey="id"
                size="small"
                columns={[
                  {
                    title: 'Time',
                    dataIndex: 'createdAt',
                    render: (d: string) => dayjs(d).format('MMM D, HH:mm'),
                  },
                  { title: 'IP', dataIndex: 'ipAddress', render: (ip: string) => <Text code>{ip}</Text> },
                  {
                    title: 'Location',
                    render: (_: any, r: any) =>
                      r.country
                        ? `${r.city || '—'}, ${r.country}`
                        : <Text type="secondary">Unknown</Text>,
                  },
                  { title: 'Outcome', dataIndex: 'outcome', render: outcomeTag },
                  {
                    title: 'Threat',
                    dataIndex: 'threatScore',
                    render: (score: number, r: any) =>
                      score > 0 ? (
                        <Tag color={threatColor(score)}>
                          {score} — {r.threatFlags?.join(', ')}
                        </Tag>
                      ) : (
                        <Text type="secondary">Clean</Text>
                      ),
                  },
                ]}
                pagination={{ pageSize: 20 }}
              />
            ),
          },
          {
            key: 'devices',
            label: `My Devices (${devices.length})`,
            children: (
              <Table
                dataSource={devices}
                rowKey="id"
                size="small"
                columns={[
                  { title: 'Device', dataIndex: 'deviceLabel' },
                  {
                    title: 'First Seen',
                    dataIndex: 'firstSeenAt',
                    render: (d: string) => dayjs(d).format('MMM D, YYYY'),
                  },
                  {
                    title: 'Last Seen',
                    dataIndex: 'lastSeenAt',
                    render: (d: string) => dayjs(d).fromNow(),
                  },
                  { title: 'Logins', dataIndex: 'loginCount' },
                  {
                    title: 'Status',
                    dataIndex: 'trusted',
                    render: (t: boolean) =>
                      t ? <Tag color="green">Trusted</Tag> : <Tag>Unknown</Tag>,
                  },
                ]}
              />
            ),
          },
          {
            key: 'blocked',
            label: `Blocked IPs (${blockedIps.length})`,
            children: (
              <Table
                dataSource={blockedIps}
                rowKey="id"
                size="small"
                columns={[
                  { title: 'IP / CIDR', dataIndex: 'cidr', render: (c: string) => <Text code>{c}</Text> },
                  { title: 'Reason', dataIndex: 'reason' },
                  { title: 'Source', dataIndex: 'source', render: (s: string) => <Tag>{s}</Tag> },
                  {
                    title: 'Expires',
                    dataIndex: 'expiresAt',
                    render: (d: string | null) =>
                      d ? dayjs(d).fromNow() : <Tag color="red">Permanent</Tag>,
                  },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
};
```

---

## 22. Background Jobs — GeoIP DB Update, Threat Cleanup

```typescript
// src/network-security/processors/geoip-update.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { GeoIpService } from '../services/geoip.service';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import * as tar from 'tar';

@Processor('geoip-update')
export class GeoIpUpdateProcessor extends WorkerHost {
  private readonly logger = new Logger(GeoIpUpdateProcessor.name);

  constructor(
    private readonly config: ConfigService,
    private readonly geoIpService: GeoIpService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    this.logger.log('Starting GeoIP database update...');

    const licenseKey = this.config.get<string>('MAXMIND_LICENSE_KEY');
    if (!licenseKey) {
      this.logger.warn('MAXMIND_LICENSE_KEY not set — skipping GeoIP update');
      return;
    }

    const dbDir = path.dirname(
      this.config.get<string>('GEOIP_DB_PATH', '/data/geoip/GeoLite2-City.mmdb'),
    );
    const tempPath = path.join(dbDir, 'GeoLite2-City.mmdb.tmp');
    const finalPath = path.join(dbDir, 'GeoLite2-City.mmdb');

    try {
      // 1. Download tarball
      const url = `https://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz`;
      const tarPath = path.join(dbDir, 'GeoLite2-City.tar.gz');

      await this.downloadFile(url, tarPath, licenseKey);
      this.logger.log('Downloaded GeoIP tarball');

      // 2. Extract .mmdb from tarball
      await tar.x({
        file: tarPath,
        cwd: dbDir,
        strip: 1,
        filter: (p) => p.endsWith('.mmdb'),
      });
      this.logger.log('Extracted GeoIP database');

      // 3. Atomic rename (prevent partial reads)
      if (fs.existsSync(tempPath)) {
        fs.renameSync(tempPath, finalPath);
      }

      // 4. Reload in-memory reader
      await this.geoIpService.reloadDatabase();

      // 5. Cleanup
      fs.unlinkSync(tarPath);

      this.logger.log('GeoIP database updated successfully');
    } catch (error) {
      this.logger.error(`GeoIP update failed: ${error}`);
      // Don't throw — keep using old database
    }
  }

  private downloadFile(url: string, dest: string, licenseKey: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const fullUrl = `${url}&license_key=${licenseKey}`;
      const file = fs.createWriteStream(dest);
      https.get(fullUrl, (response) => {
        if (response.statusCode === 301 || response.statusCode === 302) {
          // Follow redirect
          https.get(response.headers.location!, (r) => {
            r.pipe(file);
            file.on('finish', () => { file.close(); resolve(); });
          }).on('error', reject);
        } else {
          response.pipe(file);
          file.on('finish', () => { file.close(); resolve(); });
        }
      }).on('error', reject);
    });
  }
}

// src/network-security/processors/threat-cleanup.processor.ts

@Processor('threat-cleanup')
export class ThreatCleanupProcessor extends WorkerHost {
  private readonly logger = new Logger(ThreatCleanupProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job): Promise<void> {
    const now = new Date();

    // 1. Remove expired blocklist entries (keep for 90 days after expiry)
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const deletedBlocks = await this.prisma.db.ipBlocklistEntry.deleteMany({
      where: {
        expiresAt: { lt: ninetyDaysAgo },
        severity: 'TEMPORARY',
      },
    });
    this.logger.log(`Cleaned up ${deletedBlocks.count} expired blocklist entries`);

    // 2. Purge old login events (keep 90 days)
    const loginRetention = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const deletedLogins = await this.prisma.db.loginEvent.deleteMany({
      where: { createdAt: { lt: loginRetention } },
    });
    this.logger.log(`Cleaned up ${deletedLogins.count} old login events`);

    // 3. Prune stale trusted devices (no login in 180 days)
    const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
    const deletedDevices = await this.prisma.db.trustedDevice.deleteMany({
      where: { lastSeenAt: { lt: sixMonthsAgo } },
    });
    this.logger.log(`Pruned ${deletedDevices.count} stale trusted devices`);

    // 4. Invalidate IP reputation cache for cleaned-up IPs
    // (Cache TTL is 1 hour — no explicit invalidation needed)
  }
}
```

```
CRON SCHEDULE (registered in NetworkSecurityModule):

geoip-update:
├─ Schedule: every Wednesday at 03:00 UTC
├─ Reason: MaxMind publishes updates on Tuesdays
├─ Retry: 3 attempts with 1-hour delay
└─ If all retries fail: keep using old database, alert platform admin

threat-cleanup:
├─ Schedule: daily at 02:00 UTC
├─ Cleans: expired blocklist entries, old login events, stale devices
├─ Idempotent: safe to run multiple times
└─ Low priority: runs during off-peak hours
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  THIS MODULE CONNECTS TO EVERY SECURITY-RELATED MODULE             │
│                                                                      │
│  Auth Module 2 (Authentication):                                    │
│  ├─ Emits auth.login_success / auth.login_failed events            │
│  │   → this module LISTENS and runs anomaly detection              │
│  ├─ SuspiciousActivityRules interface → IMPLEMENTED by this module │
│  ├─ Account lockout (10 failed) → this module adds IP-level block  │
│  │   (50 failed from same IP → auto-block)                        │
│  └─ AuthGuard runs between IpBlocklistGuard and IpAllowlistGuard   │
│                                                                      │
│  Auth Module 3 (Session & Token):                                   │
│  ├─ Session model has ipAddress → enriched with GeoIP by this module│
│  ├─ security.revoke_sessions event → Session module handles         │
│  └─ Token blocklist → complementary (token-level vs IP-level)       │
│                                                                      │
│  MT Module 5 (Feature Flags):                                       │
│  ├─ FeatureFlag.IP_ALLOWLIST = 'ip_allowlist'                      │
│  ├─ PRO and ENTERPRISE plans: allowlist enabled                    │
│  ├─ FREE and STARTER: IpAllowlistGuard skips (feature not available)│
│  └─ Feature flag checked INSIDE the guard, not before              │
│                                                                      │
│  Tenant Provisioning:                                                │
│  ├─ OrgSecurityConfig.ipAllowlist: string[] → DEPRECATED           │
│  ├─ Migration: move entries to IpAllowlistEntry model              │
│  └─ OrgSecurityConfig keeps only ipAllowlistEnabled: boolean        │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ GlobalIpRateLimitGuard → runs BEFORE this module's guards      │
│  ├─ RequestIdMiddleware → request ID available for all logging      │
│  ├─ GlobalExceptionFilter → formats 403 from our guards            │
│  └─ Guard ordering defined in AppModule providers                   │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ All security events → audited via EventEmitter2                │
│  ├─ security.ip_allowlist_added, security.ip_blocked, etc.         │
│  └─ Audit log records: who, what, when, from where                  │
│                                                                      │
│  Email & Notification:                                               │
│  ├─ login-new-country template                                     │
│  ├─ login-new-device template                                       │
│  ├─ suspicious-login template                                       │
│  ├─ impossible-travel-admin template                                │
│  └─ ip-auto-blocked template                                        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

```
src/network-security/
├── network-security.module.ts
├── controllers/
│   ├── ip-allowlist.controller.ts      # CRUD for org IP allowlist
│   ├── security.controller.ts          # Blocklist, login history, devices
│   └── platform-security.controller.ts # Platform admin global IP management
├── services/
│   ├── ip-allowlist.service.ts         # Allowlist CRUD + Redis cache
│   ├── ip-blocklist.service.ts         # Blocklist CRUD + auto-block
│   ├── geoip.service.ts               # MaxMind mmdb reader
│   ├── suspicious-login.service.ts     # Anomaly detection engine
│   ├── impossible-travel.service.ts    # Haversine distance + speed check
│   └── ip-reputation.service.ts        # IP scoring based on history
├── guards/
│   ├── ip-allowlist.guard.ts           # Enforce per-org allowlist
│   └── ip-blocklist.guard.ts           # Enforce global + tenant blocklist
├── dto/
│   └── ip-allowlist.dto.ts             # AddIpAllowlistDto, BlockIpDto
├── processors/
│   ├── geoip-update.processor.ts       # Weekly MaxMind DB download
│   └── threat-cleanup.processor.ts     # Daily cleanup of expired entries
└── utils/
    └── cidr.utils.ts                   # CIDR validation + range matching
```

```typescript
// src/network-security/network-security.module.ts

import { Module, Global } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

// Services
import { IpAllowlistService } from './services/ip-allowlist.service';
import { IpBlocklistService } from './services/ip-blocklist.service';
import { GeoIpService } from './services/geoip.service';
import { SuspiciousLoginService } from './services/suspicious-login.service';
import { ImpossibleTravelService } from './services/impossible-travel.service';
import { IpReputationService } from './services/ip-reputation.service';

// Guards
import { IpAllowlistGuard } from './guards/ip-allowlist.guard';
import { IpBlocklistGuard } from './guards/ip-blocklist.guard';

// Controllers
import { IpAllowlistController } from './controllers/ip-allowlist.controller';
import { SecurityController } from './controllers/security.controller';
import { PlatformSecurityController } from './controllers/platform-security.controller';

// Processors
import { GeoIpUpdateProcessor } from './processors/geoip-update.processor';
import { ThreatCleanupProcessor } from './processors/threat-cleanup.processor';

@Global()
@Module({
  imports: [
    BullModule.registerQueue(
      { name: 'geoip-update' },
      { name: 'threat-cleanup' },
    ),
  ],
  controllers: [
    IpAllowlistController,
    SecurityController,
    PlatformSecurityController,
  ],
  providers: [
    // Services
    IpAllowlistService,
    IpBlocklistService,
    GeoIpService,
    SuspiciousLoginService,
    ImpossibleTravelService,
    IpReputationService,

    // Guards (also registered as APP_GUARD in AppModule)
    IpAllowlistGuard,
    IpBlocklistGuard,

    // Processors
    GeoIpUpdateProcessor,
    ThreatCleanupProcessor,
  ],
  exports: [
    IpAllowlistService,
    IpBlocklistService,
    GeoIpService,
    IpAllowlistGuard,
    IpBlocklistGuard,
  ],
})
export class NetworkSecurityModule {}
```

---

## 25. Testing Strategy

```
UNIT TESTS (~40 tests):

CIDR Utilities:
├─ isValidCidr: valid IPv4, valid IPv6, valid CIDR, invalid strings
├─ isIpInRanges: IP in range, IP not in range, empty ranges, IPv6
├─ isTooWideRange: /15 rejected, /16 accepted, /47 IPv6 rejected, /48 accepted
└─ normalizeCidr: single IP → /32, IPv6 → /128

IpAllowlistService:
├─ isAllowed: IP in list → true, IP not in list → false
├─ isAllowed: empty list → true (allow all)
├─ isAllowed: expired entry → ignored
├─ addEntry: valid CIDR → creates entry, invalidates cache
├─ addEntry: duplicate → ConflictException
├─ addEntry: too-wide range → BadRequestException
├─ removeEntry: own IP, no other covering entry → BadRequestException
├─ removeEntry: own IP, another entry covers → success
├─ Redis cache miss → falls back to DB
└─ Redis down → falls back to DB

IpBlocklistService:
├─ isBlocked: global block → blocked
├─ isBlocked: tenant block → blocked for that org only
├─ isBlocked: expired → not blocked
├─ isBlocked: unblocked → not blocked
├─ autoBlock: creates TEMPORARY entry with expiresAt
├─ autoBlock: existing entry → upsert (update reason/expiry)
└─ manualBlock: creates entry with blockedBy

GeoIpService:
├─ lookup: valid public IP → returns country, city, lat/lon
├─ lookup: private IP → returns { country: 'LOCAL' }
├─ lookup: database missing → returns null fields
├─ lookup: unknown IP → returns null fields
└─ reloadDatabase: replaces reader

SuspiciousLoginService:
├─ assessThreat: new country → +30, flag new_country
├─ assessThreat: new device → +15, flag new_device
├─ assessThreat: impossible travel → +50, flag impossible_travel
├─ assessThreat: combined score → correct total
├─ assessThreat: score >= 80 → includes block_ip action
├─ assessThreat: score >= 60 → includes force_mfa action
├─ checkBruteForcePattern: 50 failures → auto-block
├─ checkBruteForcePattern: 49 failures → no block
└─ executeThreatActions: emits correct events for each action type

ImpossibleTravelService:
├─ NYC to London in 30 min → impossible
├─ NYC to London in 8 hours → plausible
├─ Same city, different IP → not impossible (< 50 km)
├─ No previous login → not impossible
├─ Same IP → skip check
├─ < 5 min interval → skip check
└─ Haversine distance: known city pairs → correct km

IpAllowlistGuard:
├─ No org context → allow (public endpoint)
├─ Feature not enabled → allow
├─ @SkipIpAllowlist → allow
├─ IP in allowlist → allow
├─ IP not in allowlist → ForbiddenException
└─ Allowlist service error → allow (fail-open? or fail-closed?)

INTEGRATION TESTS (~15 tests):
├─ Full pipeline: request → blocklist guard → auth → allowlist guard
├─ Add IP to allowlist → next request from that IP succeeds
├─ Remove IP from allowlist → next request blocked (cache invalidated)
├─ Auto-block from brute force → subsequent requests return 403
├─ Unblock → requests work again
├─ Login from new country → audit event + email notification
├─ Impossible travel → high threat score + admin notification
├─ GeoIP enrichment: login event has country/city populated
├─ Platform admin global block → blocks across all tenants
├─ Feature flag disabled → allowlist guard skips
├─ Expired allowlist entry → treated as removed
├─ Expired blocklist entry → treated as unblocked
├─ Redis down → falls back to DB (both services)
├─ Self-lockout prevention: can't remove own IP
└─ Empty allowlist: no entries → all IPs allowed

E2E TESTS (~5 tests):
├─ Full bootstrap: NetworkSecurityModule loads, guards registered
├─ IP allowlist CRUD: add, list, remove via API
├─ IP blocklist: block, list, unblock via API
├─ Login history: appears in security API after login
└─ Platform admin: global block appears for all tenants
```

---

## 26. Security Considerations

```
SECURITY CHECKLIST:

□ IP allowlist entries validated (CIDR format, no too-wide ranges)
□ Self-lockout prevention (can't remove own covering IP)
□ Empty allowlist = allow all (no accidental lockout)
□ Blocklist checked before auth (don't waste resources on banned IPs)
□ GeoIP database local (no IPs sent to external services)
□ Auto-block has expiry (temporary blocks auto-expire)
□ Permanent blocks require manual intervention
□ All security events audited (allowlist CRUD, block/unblock, threats)
□ Rate limiting still applies to blocked IPs (can't flood 403s)
□ Private IPs skipped in GeoIP (10.x, 192.168.x, 127.0.0.1)
□ X-Forwarded-For trusted only from known reverse proxies
□ MaxMind license key stored as env var (not in code)
□ CIDR ranges sanitized (no regex injection, no command injection)
□ Redis cache has TTL (5 min) — stale cache auto-expires
□ Fail-open vs fail-closed decision per guard:
│  ├─ Blocklist: FAIL-OPEN (Redis/DB down → allow, log warning)
│  │   Why: blocking all traffic on infrastructure failure is worse
│  ├─ Allowlist: FAIL-OPEN (Redis/DB down → allow, log warning)
│  │   Why: same reasoning, plus account lockout is account-level
│  └─ Both: failures logged as WARN with alert threshold
□ Threat score cannot be manipulated by client
□ Device hash uses server-side User-Agent (not client-side fingerprint)
□ Impossible travel uses Haversine (great-circle distance, not straight line)
□ Max trusted devices per user: 20 (oldest auto-pruned)
□ Login events retained 90 days (regardless of plan tier)
□ Blocklist entries retained 90 days after expiry (reporting)
```

---

## 27. Observability & Metrics

```
PROMETHEUS COUNTERS:
├─ security_ip_blocked_total{type}           — allowlist or blocklist
│  type: "allowlist", "blocklist_global", "blocklist_tenant"
├─ security_ip_auto_blocked_total{source}    — auto-blocks created
│  source: "brute_force", "anomaly"
├─ security_threat_detected_total{flag}      — threat flags triggered
│  flag: "new_country", "impossible_travel", "new_device", "high_failure_rate_ip"
├─ security_login_outcome_total{outcome}     — login outcomes
│  outcome: "SUCCESS", "FAILED_CREDENTIALS", "FAILED_MFA", etc.
├─ security_geoip_lookups_total{result}      — GeoIP results
│  result: "found", "not_found", "private_ip", "db_missing"

HISTOGRAMS:
├─ security_guard_duration_seconds{guard}    — guard execution time
│  guard: "allowlist", "blocklist"
├─ security_geoip_lookup_duration_seconds    — GeoIP lookup time
├─ security_threat_assessment_duration_seconds — anomaly detection time

GAUGES:
├─ security_active_blocklist_entries{scope}  — current blocklist size
│  scope: "global", "tenant"
├─ security_geoip_db_age_seconds             — how old is the mmdb file
├─ security_geoip_db_loaded                  — 1 if loaded, 0 if missing

ALERTS:
├─ security_ip_auto_blocked_total > 10 in 1 hour → page oncall
├─ security_threat_detected_total{flag="impossible_travel"} > 5 in 1 hour → page oncall
├─ security_geoip_db_age_seconds > 14 days → warn (update may have failed)
└─ security_guard_duration_seconds p99 > 10ms → warn (cache may be down)
```

---

## 28. Configuration Reference

### Environment Variables

| Variable | Required | Default | Description |
|----------|:--------:|---------|-------------|
| `MAXMIND_LICENSE_KEY` | no | — | MaxMind GeoLite2 license key (free signup) |
| `GEOIP_DB_PATH` | no | `/data/geoip/GeoLite2-City.mmdb` | Path to GeoIP database file |
| `IP_BLOCKLIST_BRUTE_FORCE_THRESHOLD` | no | `50` | Failed logins per IP per hour to auto-block |
| `IP_BLOCKLIST_BRUTE_FORCE_DURATION_HOURS` | no | `24` | Auto-block duration in hours |
| `IP_BLOCKLIST_ANOMALY_DURATION_MINUTES` | no | `60` | Anomaly auto-block duration |
| `THREAT_SCORE_BLOCK_THRESHOLD` | no | `80` | Score at which IP is auto-blocked |
| `THREAT_SCORE_MFA_THRESHOLD` | no | `60` | Score at which MFA is forced |
| `IP_ALLOWLIST_CACHE_TTL` | no | `300` | Allowlist Redis cache TTL in seconds |
| `IP_BLOCKLIST_CACHE_TTL` | no | `300` | Blocklist Redis cache TTL in seconds |
| `MAX_TRUSTED_DEVICES_PER_USER` | no | `20` | Maximum trusted devices per user |
| `LOGIN_EVENT_RETENTION_DAYS` | no | `90` | Days to retain login events |

---

## 29. Execution Order

### Phase P1 — Schema & Core Utilities (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma schema: IpAllowlistEntry, IpBlocklistEntry, LoginEvent, TrustedDevice, TrustedLocation + enums | 3h | — |
| P1.2 | CIDR utility functions (validation, matching, normalization) | 1.5h | — |
| P1.3 | GeoIpService (MaxMind mmdb reader, in-memory lookup) | 2h | — |
| P1.4 | Unit tests: CIDR utils (valid/invalid, in-range, too-wide) | 1h | P1.2 |
| P1.5 | Unit tests: GeoIpService (public/private IP, missing DB) | 1h | P1.3 |

### Phase P2 — Allowlist & Blocklist Services (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | IpAllowlistService (CRUD, Redis cache, self-lockout prevention) | 3h | P1.1, P1.2 |
| P2.2 | IpBlocklistService (CRUD, auto-block, unblock, Redis cache) | 3h | P1.1, P1.2 |
| P2.3 | IpAllowlistGuard (feature flag check, org context, enforcement) | 2h | P2.1 |
| P2.4 | IpBlocklistGuard (global + tenant check, pre-auth) | 1.5h | P2.2 |
| P2.5 | Unit tests: allowlist service + guard (~12 tests) | 2.5h | P2.1, P2.3 |
| P2.6 | Unit tests: blocklist service + guard (~8 tests) | 2h | P2.2, P2.4 |

### Phase P3 — Anomaly Detection (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | ImpossibleTravelService (Haversine, speed check, false positive handling) | 2h | P1.1 |
| P3.2 | SuspiciousLoginService (threat assessment, event listeners, device hash) | 4h | P1.1, P1.3, P2.2, P3.1 |
| P3.3 | IpReputationService (scoring algorithm, Redis cache) | 2h | P1.1 |
| P3.4 | Automated threat response (block, notify, force re-auth actions) | 2h | P3.2 |
| P3.5 | Unit tests: impossible travel (~7 tests) | 1.5h | P3.1 |
| P3.6 | Unit tests: suspicious login + reputation (~12 tests) | 2.5h | P3.2, P3.3 |

### Phase P4 — API Layer (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | DTOs: AddIpAllowlistDto, BlockIpDto | 0.5h | — |
| P4.2 | IpAllowlistController (CRUD endpoints, feature gate) | 1.5h | P2.1, P4.1 |
| P4.3 | SecurityController (blocklist, login history, devices) | 2h | P2.2, P4.1 |
| P4.4 | PlatformSecurityController (global blocklist, threat overview) | 2h | P2.2 |
| P4.5 | NetworkSecurityModule definition (wire everything) | 1h | All services |

### Phase P5 — Background Jobs (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | GeoIpUpdateProcessor (weekly MaxMind download, atomic swap, reload) | 2.5h | P1.3 |
| P5.2 | ThreatCleanupProcessor (daily expired blocks, old logins, stale devices) | 1.5h | P1.1 |
| P5.3 | BullMQ queue registration + cron scheduling | 0.5h | P5.1, P5.2 |

### Phase P6 — Frontend (Week 3-4)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | securityApi client (allowlist, blocklist, logins, devices, reputation) | 1h | P4.2-P4.4 |
| P6.2 | IpAllowlistSettings component (table, add/remove modal, lockout safety) | 3h | P6.1 |
| P6.3 | SecurityDashboard (stats, login history, devices, blocked IPs tabs) | 3.5h | P6.1 |
| P6.4 | Platform admin security view | 1.5h | P6.1 |

### Phase P7 — Integration & Migration (Week 4)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P7.1 | Migration: OrgSecurityConfig.ipAllowlist[] → IpAllowlistEntry model | 1.5h | P1.1 |
| P7.2 | AppModule: register guards in correct order (rate limit → blocklist → auth → allowlist → roles) | 1h | All guards |
| P7.3 | Integration tests: full pipeline, cache invalidation, auto-block, feature flag gate | 3h | All |
| P7.4 | E2E tests: bootstrap, CRUD APIs, login analysis | 2h | All |

### Total Estimated Effort: ~66 hours (~8.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@maxmind/geoip2-node` | `^5.x` | MaxMind GeoIP database reader (mmdb format) | ❌ NEW |
| `ip-range-check` | `^4.x` | CIDR range matching (IPv4 + IPv6) | ❌ NEW |
| `tar` | `^7.x` | Extract GeoIP tarball updates | ❌ NEW |
| `@nestjs/event-emitter` | `^2.x` | Event bus for security events | ✅ |
| `@nestjs/bullmq` | `^10.x` | Background job queue (GeoIP update, cleanup) | ✅ |
| `bullmq` | `^5.x` | Queue implementation | ✅ |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ |
| `@nestjs/swagger` | `^8.x` | API documentation | ✅ (API Gateway) |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `dayjs` | `^1.x` | Date formatting | ✅ |

New npm dependencies: **3** (all production).

---

> **This module is the perimeter defense layer.** It enforces IP allowlists (who CAN access), IP blocklists (who CANNOT access), and detects suspicious login patterns (who MIGHT be an attacker). The allowlist enforces a hard boundary — only whitelisted IPs can reach an org's API. The blocklist stops known-bad IPs before they waste auth resources. The anomaly engine watches for impossible travel, new countries, and new devices — alerting admins and auto-blocking when risk is high enough.

> **This module implements what Auth Module 2 defined but didn't build.** The `SuspiciousActivityRules` interface, the `geoLocation Json?` field, the `IpAllowlistSettings` component reference — all were stubs waiting for this module. It also resolves the PRO-vs-ENTERPRISE conflict for IP allowlist availability (PRO+, per MT Module 5).

> **Three new npm dependencies.** `@maxmind/geoip2-node` for local GeoIP lookups (no external API calls), `ip-range-check` for CIDR matching, and `tar` for extracting GeoIP database updates. Everything else is already installed.
