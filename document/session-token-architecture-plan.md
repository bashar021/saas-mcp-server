# Module 3 — Session & Token Architecture

## Execution amendment — 2026-10-26

- **Plan ID / stage:** SESSION / B; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own refresh rotation/revocation semantics; AUTH owns the initial Session table.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Use PostgreSQL initially as already allowed by the auth bridge. Redis is an optional revocation/cache accelerator with an explicit stale-cache policy.
- **Acceptance gate:** Concurrent refresh detects reuse without issuing two valid successor sessions; revoked/suspended membership loses access within a documented bound.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Enterprise-grade session management and token lifecycle for MCP Server SaaS  
> **Depends on**: AUTH; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL · Redis (new) · Node.js `crypto` module

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [System Design Decisions](#2-system-design-decisions)
3. [Token Taxonomy](#3-token-taxonomy)
4. [Access Token — Deep Dive](#4-access-token--deep-dive)
5. [Refresh Token — Deep Dive](#5-refresh-token--deep-dive)
6. [Token Rotation & Theft Detection](#6-token-rotation--theft-detection)
7. [Session Entity — Deep Dive](#7-session-entity--deep-dive)
8. [Session Lifecycle State Machine](#8-session-lifecycle-state-machine)
9. [Multi-Device & Multi-Org Session Model](#9-multi-device--multi-org-session-model)
10. [Redis Architecture — Token Blocklist & Rate Counters](#10-redis-architecture--token-blocklist--rate-counters)
11. [JWT Signing — Key Management & Rotation](#11-jwt-signing--key-management--rotation)
12. [JWKS Endpoint — Public Key Distribution](#12-jwks-endpoint--public-key-distribution)
13. [Cookie Strategy — Refresh Token Transport](#13-cookie-strategy--refresh-token-transport)
14. [CSRF Protection — Double-Submit Pattern](#14-csrf-protection--double-submit-pattern)
15. [Token Revocation Mechanisms](#15-token-revocation-mechanisms)
16. [Session Concurrency Control](#16-session-concurrency-control)
17. [Sliding vs. Absolute Expiry](#17-sliding-vs-absolute-expiry)
18. [Fingerprinting & Binding](#18-fingerprinting--binding)
19. [Idle Timeout & Keep-Alive](#19-idle-timeout--keep-alive)
20. [Cross-Service Token Verification (Agentic AI ↔ MCP)](#20-cross-service-token-verification-agentic-ai--mcp)
21. [Prisma Schema — Session & Token Entities](#21-prisma-schema--session--token-entities)
22. [NestJS Implementation — Code-Level Detail](#22-nestjs-implementation--code-level-detail)
23. [Redis Data Structures — Key-Level Detail](#23-redis-data-structures--key-level-detail)
24. [Frontend Token Management — Code-Level Detail](#24-frontend-token-management--code-level-detail)
25. [API Routes](#25-api-routes)
26. [Observability & Metrics](#26-observability--metrics)
27. [Failure Modes & Recovery](#27-failure-modes--recovery)
28. [Load Testing & Capacity Planning](#28-load-testing--capacity-planning)
29. [Libraries & Dependencies](#29-libraries--dependencies)
30. [Security Threat Model](#30-security-threat-model)
31. [Compliance & Audit Trail](#31-compliance--audit-trail)
32. [Migration from Current State](#32-migration-from-current-state)
33. [Execution Order](#33-execution-order)

---

## 1. Why This Module Exists

The current MCP server has **zero session management**. The `RequestTokenGuard` accepts any string as a bearer token without verification. This means:

- No user identity binding — any token string grants access
- No expiry enforcement — tokens live forever
- No revocation — compromised tokens cannot be invalidated
- No session tracking — no audit of who is connected, from where, or for how long
- No multi-org context — tokens carry no organization scope

This module builds the **stateful backbone** that every auth method (Module 2) issues tokens into and every authorization check (Module 4) reads tokens from.

### What MNCs Do (Google, Stripe, Okta, GitHub)

| Company | Access Token | Refresh Token | Session Store | Key Rotation |
|---------|-------------|---------------|---------------|-------------|
| **Google** | JWT (RS256), 1h | Opaque, server-side, rotated | Distributed (Spanner) | Automatic via JWKS |
| **Stripe** | API key (SHA-256 hash) | N/A (keys are long-lived) | PostgreSQL | Manual key roll |
| **Okta** | JWT (RS256), 5m–1h | Opaque, rotated, family-based theft detection | DynamoDB | JWKS auto-rotate |
| **GitHub** | JWT or PAT | OAuth refresh (90-day) | Redis + PostgreSQL | Periodic |

Our design follows the **Okta/Auth0 model**: short-lived JWT access + opaque rotating refresh + family-based theft detection + Redis blocklist + PostgreSQL session persistence.

---

## 2. System Design Decisions

### Decision 1: Stateless Access Token vs. Stateful Session Lookup

```
┌─────────────────────────────────────────────────────────────────┐
│  Option A: Fully Stateless JWT                                  │
│  ├─ Every request: verify signature + check exp                 │
│  ├─ Pro: No DB/Redis hit per request                            │
│  ├─ Con: Cannot revoke mid-lifetime (15 min window of risk)     │
│  └─ Con: Token bloat if too many claims                         │
│                                                                 │
│  Option B: Fully Stateful (session ID in cookie)                │
│  ├─ Every request: DB/Redis lookup                              │
│  ├─ Pro: Instant revocation                                     │
│  ├─ Con: Redis/DB becomes SPF (single point of failure)         │
│  └─ Con: Latency per request                                    │
│                                                                 │
│  Option C: Hybrid (our choice) ✅                               │
│  ├─ Access token: stateless JWT (15 min) — no DB hit            │
│  ├─ Refresh token: stateful (DB) — checked only on refresh      │
│  ├─ Redis blocklist: JTI revocation for critical events         │
│  ├─ Pro: Sub-millisecond auth on normal requests                │
│  ├─ Pro: Revocation for critical events (password change, etc.) │
│  └─ Pro: Graceful Redis failure (skip blocklist, tokens expire) │
└─────────────────────────────────────────────────────────────────┘
```

**Selected: Option C — Hybrid Stateless/Stateful**

### Decision 2: RS256 vs. HS256 vs. ES256

| Algorithm | Type | Key Distribution | Performance | Decision |
|-----------|------|-------------------|-------------|----------|
| **HS256** | Symmetric | Secret must be shared with all verifiers | Fastest (HMAC) | ❌ Sharing secret with Agentic AI is a risk |
| **RS256** | Asymmetric | Private signs, public verifies | Moderate (RSA 2048) | ✅ **Selected** |
| **ES256** | Asymmetric | Private signs, public verifies | Fastest asymmetric (P-256) | ⚠️ Future option |

**Selected: RS256** — The Agentic AI server (Python/FastAPI) and any future service can verify tokens using only the public key, fetched from the JWKS endpoint. No shared secrets.

### Decision 3: Refresh Token Format — JWT vs. Opaque

```
Opaque (random string, server-side lookup) ✅ Selected

Why NOT a JWT refresh token:
├─ A stolen refresh JWT can be used anywhere that knows the public key
├─ Revocation requires a blocklist anyway — negating statelessness
├─ Refresh events are infrequent — DB lookup cost is negligible
├─ Opaque tokens CANNOT be decoded by client or attacker
└─ Industry consensus: Google, Okta, Auth0 all use opaque refresh tokens
```

### Decision 4: Where to Store Sessions — PostgreSQL vs. Redis vs. Both

```
Both ✅ Selected

PostgreSQL (source of truth):
├─ Session record: userId, orgId, device info, createdAt, expiresAt
├─ Survives Redis failures
├─ Queryable for admin dashboards, audit
└─ Cleaned up by scheduled job (expired sessions)

Redis (hot cache):
├─ Token blocklist (JTI set with TTL)
├─ Rate limit counters (sliding window)
├─ Active session count per user (for concurrency limits)
├─ Refresh token family tracking (for theft detection)
└─ NOT used as sole session store — if Redis is down, auth still works
```

---

## 3. Token Taxonomy

```
┌─────────────────────────────────────────────────────────────────────┐
│                        TOKEN HIERARCHY                               │
│                                                                     │
│  ┌─────────────────┐                                                │
│  │  ACCESS TOKEN   │  Format: JWT (RS256 signed)                    │
│  │                 │  Lifetime: 15 minutes                          │
│  │                 │  Storage: Client memory (JS variable)          │
│  │                 │  Transport: Authorization: Bearer <jwt>        │
│  │                 │  Revocation: JTI blocklist in Redis            │
│  │                 │  Verification: Signature + exp + JTI check     │
│  │                 │  Purpose: Authenticate API requests            │
│  └────────┬────────┘                                                │
│           │ issued alongside                                        │
│  ┌────────▼────────┐                                                │
│  │  REFRESH TOKEN  │  Format: Opaque (crypto.randomBytes(32))      │
│  │                 │  Lifetime: 7 days (30 days with "remember me") │
│  │                 │  Storage: httpOnly Secure cookie               │
│  │                 │  Transport: Cookie (auto-sent on /auth/refresh)│
│  │                 │  Revocation: Mark consumed/revoked in DB       │
│  │                 │  Verification: SHA-256 hash lookup in DB       │
│  │                 │  Purpose: Get new access token silently        │
│  └────────┬────────┘                                                │
│           │ belongs to                                               │
│  ┌────────▼────────┐                                                │
│  │    SESSION      │  Format: DB record (PostgreSQL)                │
│  │                 │  Lifetime: Same as refresh token               │
│  │                 │  Contains: userId, orgId, device, IP, MFA flag │
│  │                 │  Purpose: Group all tokens for one login event  │
│  │                 │  Admin can: list, revoke, inspect               │
│  └─────────────────┘                                                │
│                                                                     │
│  ┌─────────────────┐                                                │
│  │   MFA TOKEN     │  Format: JWT (RS256 signed)                    │
│  │   (transient)   │  Lifetime: 5 minutes                          │
│  │                 │  Purpose: Bridge between password verification │
│  │                 │           and MFA completion                    │
│  │                 │  Claims: { sub, type: 'mfa_challenge', jti }   │
│  └─────────────────┘                                                │
│                                                                     │
│  ┌─────────────────┐                                                │
│  │  EMAIL TOKEN    │  Format: HMAC-signed payload (not JWT)         │
│  │  (transient)    │  Lifetime: 15 min (magic link), 24h (verify), │
│  │                 │            1h (password reset)                  │
│  │                 │  Purpose: One-time use email verification      │
│  │                 │  Transport: URL query parameter                │
│  │                 │  Single-use: nonce tracked in DB               │
│  └─────────────────┘                                                │
│                                                                     │
│  ┌─────────────────┐                                                │
│  │   API KEY       │  Format: Opaque (mcp_{env}_{base62(32)})      │
│  │   (long-lived)  │  Lifetime: Until revoked or expired            │
│  │                 │  Storage: SHA-256 hash in DB                   │
│  │                 │  Transport: Authorization: Bearer mcp_live_... │
│  │                 │  Purpose: Machine-to-machine auth              │
│  │                 │  Does NOT create a session                     │
│  └─────────────────┘                                                │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 4. Access Token — Deep Dive

### JWT Header

```json
{
  "alg": "RS256",
  "typ": "JWT",
  "kid": "mcp-2026-Q4-01"
}
```

- `kid` (Key ID): References the specific RSA key pair used. Critical for key rotation — verifiers fetch the matching public key from JWKS.

### JWT Payload (Claims)

```typescript
interface AccessTokenClaims {
  // ─── RFC 7519 Registered Claims ───
  iss: string;           // Issuer: "https://api.mcp.example.com"
  sub: string;           // Subject: userId UUID
  aud: string;           // Audience: "mcp-api"
  exp: number;           // Expiry: iat + 900 (15 minutes)
  nbf: number;           // Not Before: iat (prevents future-dated tokens)
  iat: number;           // Issued At: Unix timestamp
  jti: string;           // JWT ID: UUID v4 (for revocation blocklist)

  // ─── MCP Custom Claims ───
  orgId: string;         // Current organization UUID
  orgSlug: string;       // Organization slug (for routing/display)
  role: MemberRole;      // OWNER | ADMIN | MEMBER | VIEWER
  type: 'access';        // Discriminator (prevents cross-type misuse)
  sid: string;           // Session ID (links to Session record)
  mfa: boolean;          // Whether MFA was verified for this session
  authMethod: AuthMethod; // How the user authenticated
}
```

### Why Each Claim Exists

| Claim | Why | What Breaks Without It |
|-------|-----|----------------------|
| `iss` | Verifier rejects tokens from unknown issuers | Tokens from other services accepted |
| `sub` | Identifies the user for authorization checks | Can't determine who is making the request |
| `aud` | Prevents token meant for Service A being used at Service B | Cross-service token misuse |
| `exp` | Limits damage window of stolen tokens | Stolen tokens work forever |
| `nbf` | Prevents tokens issued for future use being used early | Time-travel attacks |
| `jti` | Unique ID for revocation blocklist lookup | Cannot revoke specific tokens |
| `orgId` | Prisma tenant middleware uses this for row-level scoping | Cross-tenant data leaks |
| `role` | RBAC guard reads this — no DB lookup needed per request | Role check requires DB call per request |
| `sid` | Links to server-side session for audit/revocation | Can't revoke all tokens for a session |
| `mfa` | Guards on sensitive endpoints check this | MFA bypass on sensitive operations |
| `type` | Prevents using a refresh/MFA token as an access token | Token type confusion attacks |

### Token Size Calculation

```
Header (base64url):    ~54 bytes
Payload (base64url):   ~380 bytes (all claims above)
Signature (RS256):     ~342 bytes
Separators:            2 bytes

Total JWT size:        ~778 bytes

Fits in: HTTP header (most proxies allow 8KB+)
Cookie: N/A (access token is NOT in a cookie)
```

### Signing — Code-Level Implementation

```typescript
// src/auth/services/token.service.ts

import { Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import * as jose from 'jose';  // jose@5.x — zero-dependency JOSE library

@Injectable()
export class TokenService {
  private signingKey: crypto.KeyObject;
  private verifyKey: crypto.KeyObject;
  private keyId: string;

  constructor(private readonly keyStore: KeyStoreService) {
    // Load current signing key on boot
    const { privateKey, publicKey, kid } = this.keyStore.getCurrentKey();
    this.signingKey = crypto.createPrivateKey(privateKey);
    this.verifyKey = crypto.createPublicKey(publicKey);
    this.keyId = kid;
  }

  async issueAccessToken(payload: Omit<AccessTokenClaims, 'iat' | 'exp' | 'nbf' | 'jti' | 'iss' | 'aud' | 'type'>): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const jti = crypto.randomUUID();

    return new jose.SignJWT({
      ...payload,
      type: 'access',
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: this.keyId })
      .setIssuer('https://api.mcp.example.com')
      .setAudience('mcp-api')
      .setSubject(payload.sub)
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 900) // 15 minutes
      .setJti(jti)
      .sign(this.signingKey);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    const { payload } = await jose.jwtVerify(token, this.verifyKey, {
      issuer: 'https://api.mcp.example.com',
      audience: 'mcp-api',
      algorithms: ['RS256'],
      clockTolerance: 30, // 30 seconds clock skew tolerance
    });

    // Type discriminator check — prevents using refresh/MFA tokens as access
    if (payload.type !== 'access') {
      throw new UnauthorizedException('Invalid token type');
    }

    return payload as AccessTokenClaims;
  }
}
```

### Clock Skew Handling

```
Problem: Server A issues token at 14:00:00, Server B's clock is 14:00:05.
         If exp = 14:15:00, Server B sees the token as 5 seconds closer to expiry.
         With 30s clockTolerance, tokens issued up to 30s in the future or
         expired up to 30s ago are still accepted.

NTP sync: All servers MUST use NTP (chrony/systemd-timesyncd).
Docker: Docker containers inherit host clock — ensure host is NTP-synced.
Kubernetes: Pod clocks are host clocks — same rule.

Implementation: jose library's clockTolerance option handles this automatically.
```

---

## 5. Refresh Token — Deep Dive

### Token Generation

```typescript
// src/auth/services/refresh-token.service.ts

import * as crypto from 'node:crypto';

@Injectable()
export class RefreshTokenService {
  /**
   * Generate a cryptographically secure opaque refresh token.
   * 
   * 32 random bytes = 256 bits of entropy.
   * Base64url encoding = 43 characters.
   * Prefix 'mrt_' (MCP Refresh Token) for easy identification in logs.
   * 
   * Total format: mrt_<43 chars> = 47 characters
   */
  generateToken(): { raw: string; hash: string } {
    const randomBytes = crypto.randomBytes(32);
    const raw = `mrt_${randomBytes.toString('base64url')}`;
    const hash = crypto
      .createHash('sha256')
      .update(raw, 'utf8')
      .digest('hex');

    return { raw, hash };
  }

  /**
   * Hash a raw refresh token for database lookup.
   * We store ONLY the hash — the raw token is returned to the client once.
   */
  hashToken(raw: string): string {
    return crypto
      .createHash('sha256')
      .update(raw, 'utf8')
      .digest('hex');
  }
}
```

### Why SHA-256 (Not Argon2id) for Refresh Tokens

```
Refresh tokens are NOT passwords.

Passwords:
├─ Chosen by humans → low entropy → brute-forceable
├─ Must use slow hash (Argon2id) to make brute-force expensive
└─ Hash verification happens rarely (login)

Refresh tokens:
├─ Generated by crypto.randomBytes(32) → 256 bits entropy
├─ Computationally infeasible to brute-force even with SHA-256
├─ Hash lookup happens on every refresh → must be fast
├─ SHA-256: ~2μs per hash vs Argon2id: ~200ms per hash
└─ At 100 refreshes/second, Argon2id would need 20 CPU seconds
   (that's 2000% CPU utilization for just refresh lookups)

Conclusion: SHA-256 is correct for high-entropy random tokens.
            Argon2id is correct for human-chosen passwords.
            Using Argon2id here would be an engineering mistake.
```

### Database Record Structure

```typescript
// What gets stored in PostgreSQL

interface RefreshTokenRecord {
  id: string;               // PK — UUID v4
  tokenHash: string;        // SHA-256(raw token) — lookup key, UNIQUE INDEX
  userId: string;           // FK → User
  organizationId: string;   // FK → Organization (tenant scope)
  sessionId: string;        // FK → Session (groups tokens per login)
  familyId: string;         // UUID — rotation family (theft detection)
  generation: number;       // Increments on each rotation (1, 2, 3, ...)
  expiresAt: Date;          // Absolute expiry
  consumedAt: Date | null;  // Set when used to issue a new pair
  revokedAt: Date | null;   // Set on explicit revocation
  revokeReason: string | null; // 'logout' | 'password_change' | 'admin' | 'theft_detected'
  createdAt: Date;          // When this specific token was issued
  ipAddress: string;        // IP at time of token creation
  userAgent: string;        // UA at time of token creation
}
```

### Refresh Flow — Step by Step

```
Client sends:  POST /auth/refresh
               Cookie: __Host-mcp_refresh=mrt_<43chars>; (httpOnly, Secure)
               Header: X-CSRF-Token: <csrf-token>

Step 1: Extract raw token from cookie
        ├─ Cookie missing? → 401 { error: 'refresh_token_missing' }
        └─ Continue with raw token

Step 2: Hash the raw token
        hash = SHA-256(raw)

Step 3: Database lookup
        SELECT * FROM refresh_tokens WHERE token_hash = hash

Step 4: Validate the record
        ├─ Not found?     → 401 { error: 'refresh_token_invalid' }
        ├─ revokedAt set? → 401 { error: 'refresh_token_revoked' }
        ├─ expiresAt < now? → 401 { error: 'refresh_token_expired' }
        ├─ consumedAt set? → THEFT DETECTED (see Section 6)
        └─ All valid → continue

Step 5: Mark current token as consumed
        UPDATE refresh_tokens SET consumed_at = NOW() WHERE id = record.id

Step 6: Issue new token pair
        ├─ New access token (JWT, 15 min)
        ├─ New refresh token (opaque, same familyId, generation + 1)
        └─ New refresh token record in DB

Step 7: Update session
        UPDATE sessions SET
          last_active_at = NOW(),
          last_ip = request.ip,
          last_user_agent = request.ua,
          token_generation = generation + 1

Step 8: Set new refresh cookie
        Set-Cookie: __Host-mcp_refresh=mrt_<new>; HttpOnly; Secure; SameSite=Strict; Path=/auth/refresh; Max-Age=604800

Step 9: Return response
        {
          accessToken: "eyJhbGciOiJSUzI1NiI...",
          expiresIn: 900,
          tokenType: "Bearer"
        }
        (Refresh token is in the cookie — NOT in the response body)
```

---

## 6. Token Rotation & Theft Detection

### The Family-Based Rotation Model (Okta Pattern)

```
Login creates Family F1:

  Login → RT-1 (family=F1, gen=1, consumed=null)
       ↓ refresh
  RT-1 consumed → RT-2 (family=F1, gen=2, consumed=null)
       ↓ refresh
  RT-2 consumed → RT-3 (family=F1, gen=3, consumed=null)
       ↓ refresh
  RT-3 consumed → RT-4 (family=F1, gen=4, consumed=null)
       ... and so on until logout or expiry

Each refresh:
  1. Current token marked consumed (consumed_at = NOW)
  2. New token created with same familyId, generation + 1
  3. Only the newest token is valid
```

### Theft Detection — Consumed Token Reuse

```
SCENARIO: Attacker steals RT-2 from the network.
          Legitimate user continues using RT-3, RT-4, etc.
          Attacker tries to use RT-2 (which is already consumed).

┌────────────────────────────────────────────────────────────────┐
│  POST /auth/refresh  { token: RT-2 }                          │
│                                                                │
│  Step 1: Hash RT-2, look up in DB                              │
│  Step 2: Found. Check consumed_at → IT'S SET (already used!)  │
│                                                                │
│  THEFT DETECTED:                                               │
│  ├─ Someone is replaying an old token                          │
│  ├─ Either the attacker or the user has a stolen token         │
│  ├─ We can't know which → revoke the ENTIRE family             │
│  │                                                             │
│  ├─ Action 1: Revoke ALL tokens in family F1                   │
│  │   UPDATE refresh_tokens                                     │
│  │   SET revoked_at = NOW(), revoke_reason = 'theft_detected'  │
│  │   WHERE family_id = 'F1' AND revoked_at IS NULL             │
│  │                                                             │
│  ├─ Action 2: Invalidate the session                           │
│  │   UPDATE sessions SET revoked_at = NOW() WHERE id = sid     │
│  │                                                             │
│  ├─ Action 3: Add session's JTIs to Redis blocklist            │
│  │   (Blocks any access tokens still in-flight)                │
│  │                                                             │
│  ├─ Action 4: Audit log (CRITICAL severity)                    │
│  │   { event: 'REFRESH_TOKEN_REUSE', familyId: 'F1',          │
│  │     reusedGeneration: 2, currentGeneration: 4,              │
│  │     attackerIp: request.ip, severity: 'CRITICAL' }          │
│  │                                                             │
│  ├─ Action 5: Notify user via email                            │
│  │   "Suspicious activity detected. All sessions have been     │
│  │    revoked. Please sign in again and consider changing       │
│  │    your password."                                           │
│  │                                                             │
│  └─ Return: 401 { error: 'token_reuse_detected' }             │
└────────────────────────────────────────────────────────────────┘
```

### Implementation

```typescript
// src/auth/services/refresh-token.service.ts

async refresh(rawToken: string, request: Request): Promise<TokenPair> {
  const hash = this.hashToken(rawToken);

  const record = await this.prisma.refreshToken.findUnique({
    where: { tokenHash: hash },
    include: { session: true },
  });

  if (!record) {
    throw new UnauthorizedException('Invalid refresh token');
  }

  if (record.revokedAt) {
    throw new UnauthorizedException('Refresh token has been revoked');
  }

  if (record.expiresAt < new Date()) {
    throw new UnauthorizedException('Refresh token has expired');
  }

  // ─── THEFT DETECTION ───
  if (record.consumedAt) {
    // This token was already used! Someone is replaying it.
    this.logger.warn(
      `Refresh token reuse detected: family=${record.familyId}, ` +
      `reusedGen=${record.generation}, ip=${request.ip}`,
    );

    // Revoke ENTIRE family
    await this.prisma.refreshToken.updateMany({
      where: { familyId: record.familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'theft_detected' },
    });

    // Revoke session
    await this.prisma.session.update({
      where: { id: record.sessionId },
      data: { revokedAt: new Date(), revokeReason: 'theft_detected' },
    });

    // Blocklist active JTIs for this session in Redis
    await this.redisBlocklist.blockSession(record.sessionId);

    // Audit
    await this.auditService.log({
      event: AuthEvent.REFRESH_TOKEN_REUSE,
      userId: record.userId,
      severity: 'CRITICAL',
      metadata: {
        familyId: record.familyId,
        reusedGeneration: record.generation,
        attackerIp: request.ip,
      },
    });

    // Notify user
    await this.notificationService.sendSecurityAlert(record.userId, 'token_reuse');

    throw new UnauthorizedException('Token reuse detected — all sessions revoked');
  }

  // ─── NORMAL ROTATION ───
  return this.prisma.$transaction(async (tx) => {
    // 1. Consume current token
    await tx.refreshToken.update({
      where: { id: record.id },
      data: { consumedAt: new Date() },
    });

    // 2. Generate new refresh token
    const { raw: newRaw, hash: newHash } = this.generateToken();
    const newExpiry = new Date(Date.now() + record.session.refreshLifetimeMs);

    await tx.refreshToken.create({
      data: {
        tokenHash: newHash,
        userId: record.userId,
        organizationId: record.organizationId,
        sessionId: record.sessionId,
        familyId: record.familyId,        // Same family
        generation: record.generation + 1, // Increment
        expiresAt: newExpiry,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? '',
      },
    });

    // 3. Update session activity
    await tx.session.update({
      where: { id: record.sessionId },
      data: {
        lastActiveAt: new Date(),
        lastIp: request.ip,
        lastUserAgent: request.headers['user-agent'] ?? '',
        tokenGeneration: record.generation + 1,
      },
    });

    // 4. Issue new access token
    const accessToken = await this.tokenService.issueAccessToken({
      sub: record.userId,
      orgId: record.organizationId,
      orgSlug: record.session.orgSlug,
      role: record.session.role,
      sid: record.sessionId,
      mfa: record.session.mfaVerified,
      authMethod: record.session.authMethod,
    });

    return {
      accessToken,
      refreshToken: newRaw,
      expiresIn: 900,
    };
  });
}
```

---

## 7. Session Entity — Deep Dive

### What a Session Represents

A **session** = one login event. When a user logs in (via password, OAuth, SSO, magic link), a session is created. That session persists until:

- The user logs out
- The session expires (absolute timeout)
- The session is idle too long (idle timeout)
- An admin revokes it
- A security event revokes it (password change, theft detection)

### Session Record — All Fields

```typescript
interface SessionRecord {
  // ─── Identity ───
  id: string;                // UUID v4 — primary key
  userId: string;            // FK → User
  organizationId: string;    // FK → Organization (which org was active at login)
  
  // ─── Authentication Context ───
  authMethod: AuthMethod;    // PASSWORD, OAUTH_GOOGLE, SAML, MAGIC_LINK, etc.
  mfaVerified: boolean;      // Was MFA completed during this login?
  mfaMethod: string | null;  // 'totp' | 'webauthn' | null
  
  // ─── RBAC Snapshot ───
  role: MemberRole;          // User's role at time of session creation
                             // (Re-evaluated on token refresh if role changes)
  
  // ─── Device & Location ───
  ipAddress: string;         // IP at login
  lastIp: string;            // IP at last refresh
  userAgent: string;         // Full UA string at login
  deviceFingerprint: string; // SHA-256(ua + screen + timezone + lang)
  geoCountry: string | null; // ISO 3166-1 alpha-2 (resolved from IP)
  geoCity: string | null;    // City (best effort)
  
  // ─── Token State ───
  familyId: string;          // Refresh token family (matches refresh_tokens.familyId)
  tokenGeneration: number;   // Current refresh token generation
  
  // ─── Lifecycle Timestamps ───
  createdAt: Date;           // Login time
  lastActiveAt: Date;        // Last token refresh time
  expiresAt: Date;           // Absolute expiry (createdAt + maxLifetime)
  idleExpiresAt: Date;       // Idle expiry (lastActiveAt + idleTimeout)
  revokedAt: Date | null;    // When session was terminated
  revokeReason: string | null; // 'logout' | 'password_change' | 'admin' | 'theft' | 'idle'
  
  // ─── Configuration ───
  rememberMe: boolean;       // Extended refresh lifetime
  refreshLifetimeMs: number; // 7d (normal) or 30d (remember me)
  idleTimeoutMs: number;     // 30 min (default, configurable per org)
}
```

### Session Display (Admin Dashboard)

```
┌──────────────────────────────────────────────────────────────────┐
│  Active Sessions for user@example.com                            │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ● Current Session                                               │
│    Chrome 120 on macOS · San Francisco, US                       │
│    Signed in via Google · MFA: ✓ TOTP                           │
│    Created: Oct 23, 2026 10:30 AM · Last active: 2 min ago     │
│    [This device]                                                │
│                                                                  │
│  ○ Other Session                                                │
│    Firefox 121 on Ubuntu · Berlin, DE                           │
│    Signed in via Password · MFA: ✓ TOTP                        │
│    Created: Oct 22, 2026 3:15 PM · Last active: 6 hours ago    │
│    [Revoke]                                                     │
│                                                                  │
│  ○ API Key                                                      │
│    mcp_live_...a4Bz · "CI/CD Pipeline"                          │
│    Last used: Oct 23, 2026 10:28 AM · 142 requests today       │
│    [Revoke Key]                                                 │
│                                                                  │
│  [Revoke All Other Sessions]                                     │
└──────────────────────────────────────────────────────────────────┘
```

---

## 8. Session Lifecycle State Machine

```
                         ┌─────────────────────────────────────┐
                         │          SESSION STATES              │
                         └─────────────────────────────────────┘

    Login (any method)
         │
         ▼
  ┌──────────────┐
  │   ACTIVE     │◄──────────────────────────────────────────┐
  │              │                                           │
  │ Access token │   Token refresh extends                   │
  │ is valid     │   idleExpiresAt                          │
  │              │──────────────────────────────────────────▶│
  └──────┬───────┘
         │
         ├───── User calls POST /auth/logout
         │      └─▶ REVOKED (reason: 'logout')
         │
         ├───── expiresAt reached (absolute timeout)
         │      └─▶ EXPIRED
         │
         ├───── idleExpiresAt reached (no refresh within window)
         │      └─▶ EXPIRED (reason: 'idle')
         │
         ├───── Admin revokes session
         │      └─▶ REVOKED (reason: 'admin')
         │
         ├───── User changes password
         │      └─▶ REVOKED (reason: 'password_change')
         │          (all OTHER sessions revoked, current stays if configured)
         │
         ├───── Token theft detected
         │      └─▶ REVOKED (reason: 'theft_detected')
         │          (all sessions in the family revoked)
         │
         ├───── User role changed by admin
         │      └─▶ ACTIVE (role updated on next refresh)
         │          (access token still has old role until expiry — 15 min max)
         │
         └───── Organization suspended
                └─▶ REVOKED (reason: 'org_suspended')
                    (all sessions for all users in org)

  ┌──────────────┐    ┌──────────────┐
  │   EXPIRED    │    │   REVOKED    │
  │              │    │              │
  │ Cleanup job  │    │ Immediate    │
  │ deletes after│    │ no further   │
  │ 30 days      │    │ token refresh│
  └──────────────┘    └──────────────┘
```

---

## 9. Multi-Device & Multi-Org Session Model

### The Problem

A user can:
- Be a member of **multiple organizations** (Org A, Org B, Org C)
- Be logged in from **multiple devices** (laptop, phone, tablet)
- Switch between organizations on the **same device**

### The Model

```
User: user@example.com
│
├─ Device: Chrome on MacBook
│  ├─ Session S1: Org A (ADMIN) — created via Google OAuth
│  │  ├─ Refresh Token Family F1
│  │  └─ Access Token claims: { orgId: A, role: ADMIN }
│  │
│  └─ Session S2: Org B (MEMBER) — created via org switch
│     ├─ Refresh Token Family F2
│     └─ Access Token claims: { orgId: B, role: MEMBER }
│
├─ Device: Safari on iPhone
│  └─ Session S3: Org A (ADMIN) — created via password + TOTP
│     ├─ Refresh Token Family F3
│     └─ Access Token claims: { orgId: A, role: ADMIN }
│
└─ API Key: mcp_live_...a4Bz (Org A, no session)
```

### Organization Switch Flow

```
User is on Org A, clicks "Switch to Org B":

POST /auth/switch-org
{ organizationId: "<Org B UUID>" }
Cookie: __Host-mcp_refresh=<current refresh token>

Step 1: Verify user is a member of Org B
        SELECT * FROM memberships
        WHERE user_id = <userId> AND organization_id = <Org B>

Step 2: Get user's role in Org B
        role = membership.role  // e.g., MEMBER

Step 3: Create NEW session for Org B
        Session S2: { userId, orgId: B, role: MEMBER, ... }

Step 4: Create NEW refresh token family
        Family F2: { sessionId: S2, gen: 1 }

Step 5: Issue new token pair
        Access: { orgId: B, role: MEMBER, sid: S2 }
        Refresh: new opaque token in new cookie

Step 6: Old session (S1 for Org A) remains ACTIVE
        (User can switch back without re-authenticating)

Frontend stores org list + active org in memory.
Cookie path is /auth/refresh — only one cookie domain.
```

### Cookie Isolation per Org

```
Option A: Single cookie, switch replaces it ✅ Selected
├─ Simple: one cookie at a time
├─ Org switch = new session + new cookie
├─ Old sessions still valid (can resume via explicit switch)
└─ Cookie: __Host-mcp_refresh (always one)

Option B: Cookie per org
├─ Multiple cookies: __Host-mcp_refresh_orgA, __Host-mcp_refresh_orgB
├─ Complex: cookie size limits, cleanup
└─ Unnecessary for our use case

Our SPA tracks which org is active in memory.
The cookie always carries the refresh token for the active org.
On org switch, a new session is created and the cookie is updated.
```

---

## 10. Redis Architecture — Token Blocklist & Rate Counters

### Why Redis

```
Without Redis:
├─ Every request → DB query to check if JTI is blocklisted
├─ At 1000 req/s → 1000 DB queries/s just for blocklist checks
├─ PostgreSQL: ~1ms per query → adds 1ms latency to EVERY request
└─ Under load, DB becomes bottleneck

With Redis:
├─ JTI blocklist check: ~0.1ms (SET membership check)
├─ Rate limit counter: ~0.1ms (INCR + PTTL)
├─ Session count: ~0.1ms (SCARD)
├─ Total auth overhead per request: <0.5ms
└─ Redis handles 100K+ ops/sec on a single instance
```

### Redis as Cache, Not Source of Truth

```
CRITICAL DESIGN RULE:

Redis is a CACHE. PostgreSQL is the SOURCE OF TRUTH.

If Redis is down:
├─ JTI blocklist check → SKIP (tokens still expire in 15 min)
├─ Rate limit → SKIP or use in-memory fallback
├─ Session count → SKIP (allow login, enforce later)
└─ Auth still works, just with reduced security features

If PostgreSQL is down:
├─ Token verification (JWT signature check) still works
├─ Refresh fails (needs DB lookup)
├─ New login fails
└─ Existing access tokens continue to work for up to 15 min

This means: a Redis outage degrades security slightly.
            a PostgreSQL outage degrades functionality.
            Neither causes a total auth outage for existing sessions.
```

---

## 11. JWT Signing — Key Management & Rotation

### Key Pair Generation

```typescript
// src/auth/crypto/key-store.service.ts

import * as crypto from 'node:crypto';

@Injectable()
export class KeyStoreService {
  /**
   * Generate a new RSA-2048 key pair for JWT signing.
   * 
   * Why RSA-2048?
   * - NIST approved through 2030
   * - Supported by ALL JWT libraries
   * - jose library verification: ~0.2ms (fast enough for inline checks)
   * - RS256 is the de facto standard for inter-service JWT
   * 
   * Why NOT RSA-4096?
   * - Signing is 8x slower than RSA-2048
   * - JWT signature is 512 bytes vs 256 bytes (doubles token size increase)
   * - 2048 is sufficient through 2030 per NIST SP 800-57
   * 
   * Why NOT Ed25519 (EdDSA)?
   * - Fastest option, smallest signatures
   * - BUT: not universally supported in JWT libraries
   * - Python's PyJWT added EdDSA support only recently
   * - RS256 is safer for cross-service compatibility
   */
  generateKeyPair(): { privateKey: string; publicKey: string; kid: string } {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: {
        type: 'spki',
        format: 'pem',
      },
      privateKeyEncoding: {
        type: 'pkcs8',
        format: 'pem',
      },
    });

    // Key ID: quarter-based rotation identifier
    const now = new Date();
    const quarter = Math.ceil((now.getMonth() + 1) / 3);
    const kid = `mcp-${now.getFullYear()}-Q${quarter}-${crypto.randomBytes(4).toString('hex')}`;

    return { privateKey, publicKey, kid };
  }
}
```

### Key Rotation Strategy

```
┌─────────────────────────────────────────────────────────────────┐
│                    KEY ROTATION TIMELINE                         │
│                                                                 │
│  Key A (current signer)    Key B (next signer)                  │
│  ════════════════════      ─ ─ ─ ─ ─ ─ ─ ─                    │
│                                                                 │
│  Day 0: Key A generated, Key A is signing key                   │
│         JWKS returns: [Key A (public)]                          │
│                                                                 │
│  Day 80: Key B generated (10 days before rotation)              │
│          JWKS returns: [Key A (public), Key B (public)]         │
│          Key A still signing                                    │
│          Verifiers cache Key B's public key                     │
│                                                                 │
│  Day 90: Rotation! Key B becomes signing key                    │
│          JWKS returns: [Key B (public), Key A (public)]         │
│          Key A kept for verification (existing tokens)          │
│                                                                 │
│  Day 91: All Key A access tokens have expired (max 15 min)      │
│          Key A remains in JWKS for refresh flows                │
│                                                                 │
│  Day 97: Key A removed from JWKS (7 days after rotation)       │
│          Any token signed by Key A is now rejected              │
│                                                                 │
│  Day 170: Key C generated...                                    │
│           (cycle repeats)                                       │
└─────────────────────────────────────────────────────────────────┘
```

### Key Storage

```
Development: .env file (PEM strings)
  JWT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIEv..."
  JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\nMIIBIj..."
  JWT_KEY_ID="mcp-2026-Q4-dev"

Production options (in priority order):
  1. AWS Secrets Manager / GCP Secret Manager / Azure Key Vault
     → Auto-rotation, audit trail, IAM-scoped access
  2. HashiCorp Vault
     → Transit secrets engine for signing operations
  3. Environment variables from orchestrator (K8s Secrets, ECS Task Definitions)
     → Encrypted at rest, injected at boot

NEVER:
  ├─ Commit keys to git
  ├─ Store in database
  ├─ Log key material
  └─ Pass via URL query parameters
```

---

## 12. JWKS Endpoint — Public Key Distribution

### Endpoint

```
GET /.well-known/jwks.json

Response:
{
  "keys": [
    {
      "kty": "RSA",
      "use": "sig",
      "alg": "RS256",
      "kid": "mcp-2026-Q4-01",
      "n": "<base64url RSA modulus>",
      "e": "AQAB"
    },
    {
      "kty": "RSA",
      "use": "sig",
      "alg": "RS256",
      "kid": "mcp-2026-Q3-01",
      "n": "<base64url RSA modulus (previous key)>",
      "e": "AQAB"
    }
  ]
}

Cache-Control: public, max-age=3600 (1 hour)
```

### How Agentic AI Server (Python) Verifies Tokens

```python
# agentic-ai/app/auth.py

import httpx
from jose import jwt, jwk
from functools import lru_cache
import time

JWKS_URL = "http://mcp-server:3005/.well-known/jwks.json"
JWKS_CACHE_TTL = 3600  # 1 hour

_jwks_cache = {"keys": [], "fetched_at": 0}

async def get_jwks() -> dict:
    """Fetch JWKS with caching. Re-fetches if cache expired or kid not found."""
    if time.time() - _jwks_cache["fetched_at"] < JWKS_CACHE_TTL:
        return _jwks_cache

    async with httpx.AsyncClient() as client:
        response = await client.get(JWKS_URL)
        response.raise_for_status()
        _jwks_cache["keys"] = response.json()["keys"]
        _jwks_cache["fetched_at"] = time.time()
        return _jwks_cache

async def verify_access_token(token: str) -> dict:
    """
    Verify JWT access token using public key from JWKS endpoint.
    
    The Agentic AI server NEVER has the private key.
    It only needs the public key to verify signatures.
    """
    # Decode header to get kid
    header = jwt.get_unverified_header(token)
    kid = header.get("kid")

    # Find matching key in JWKS
    jwks = await get_jwks()
    key = next((k for k in jwks["keys"] if k["kid"] == kid), None)

    if not key:
        # Key not found — might be newly rotated, force refresh
        _jwks_cache["fetched_at"] = 0
        jwks = await get_jwks()
        key = next((k for k in jwks["keys"] if k["kid"] == kid), None)
        if not key:
            raise ValueError(f"JWT signing key {kid} not found in JWKS")

    # Verify signature, expiry, issuer, audience
    claims = jwt.decode(
        token,
        key,
        algorithms=["RS256"],
        audience="mcp-api",
        issuer="https://api.mcp.example.com",
        options={"verify_exp": True, "leeway": 30},
    )

    if claims.get("type") != "access":
        raise ValueError("Not an access token")

    return claims
```

### NestJS Implementation

```typescript
// src/auth/controllers/jwks.controller.ts

import * as jose from 'jose';

@Controller('.well-known')
export class JwksController {
  constructor(private readonly keyStore: KeyStoreService) {}

  @Get('jwks.json')
  @Public() // No auth required — this is a public endpoint
  @Header('Cache-Control', 'public, max-age=3600')
  @Header('Content-Type', 'application/json')
  getJwks() {
    const keys = this.keyStore.getAllPublicKeys(); // current + previous

    return {
      keys: keys.map((key) => {
        const jwk = crypto.createPublicKey(key.publicKey).export({ format: 'jwk' });
        return {
          ...jwk,
          kid: key.kid,
          use: 'sig',
          alg: 'RS256',
        };
      }),
    };
  }

  @Get('openid-configuration')
  @Public()
  @Header('Cache-Control', 'public, max-age=86400')
  getOpenIdConfiguration() {
    const issuer = 'https://api.mcp.example.com';
    return {
      issuer,
      authorization_endpoint: `${issuer}/auth/oauth/authorize`,
      token_endpoint: `${issuer}/auth/token`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      scopes_supported: ['openid', 'email', 'profile'],
    };
  }
}
```

---

## 13. Cookie Strategy — Refresh Token Transport

### Cookie Configuration

```typescript
// src/auth/constants/cookie-config.ts

export const REFRESH_COOKIE_CONFIG = {
  name: '__Host-mcp_refresh',

  // HttpOnly: JavaScript CANNOT read this cookie
  // Prevents XSS from stealing the refresh token
  httpOnly: true,

  // Secure: Cookie sent only over HTTPS
  // Prevents network interception (MITM)
  secure: true, // Set to false ONLY in development with HTTP

  // SameSite=Strict: Cookie NOT sent on cross-site requests
  // Prevents CSRF attacks against /auth/refresh
  sameSite: 'strict' as const,

  // Path: Cookie sent ONLY to /auth/refresh endpoint
  // Minimizes attack surface — cookie not sent on other API calls
  path: '/auth/refresh',

  // Max-Age: 7 days (or 30 days for "remember me")
  // After this, cookie auto-deleted by browser
  maxAge: 7 * 24 * 60 * 60, // seconds

  // Domain: NOT set (cookie bound to exact origin)
  // __Host- prefix REQUIRES: Secure, no Domain, Path=/
  // We use Path=/auth/refresh which is more restrictive
  // domain: undefined,
};
```

### Why `__Host-` Prefix

```
Regular cookie:  mcp_refresh=<token>
__Host- cookie:  __Host-mcp_refresh=<token>

__Host- prefix enforces:
├─ Secure flag MUST be set (HTTPS only)
├─ Domain MUST NOT be set (exact origin binding)
├─ Path MUST be "/" (we override to /auth/refresh, which is more restrictive)
└─ Cannot be set by subdomains or other ports

Attack prevented:
├─ Subdomain takeover: attacker.mcp.example.com cannot set cookie for mcp.example.com
├─ Port confusion: localhost:8080 cannot set cookie for localhost:3005
└─ Insecure channel: HTTP pages cannot set or read the cookie
```

### Setting the Cookie — NestJS Code

```typescript
// src/auth/controllers/auth.controller.ts

import { Response } from 'express';

@Post('login')
async login(
  @Body() dto: LoginDto,
  @Res({ passthrough: true }) response: Response,
  @Req() request: Request,
) {
  const result = await this.authService.login(dto, request);

  if (result.mfaRequired) {
    // MFA challenge — no cookie yet
    return { mfaRequired: true, mfaToken: result.mfaToken };
  }

  // Set refresh token as httpOnly cookie
  this.setRefreshCookie(response, result.refreshToken, result.rememberMe);

  // Return access token in response body (stored in JS memory by frontend)
  return {
    accessToken: result.accessToken,
    expiresIn: 900,
    tokenType: 'Bearer',
    user: result.user,
    organization: result.organization,
  };
}

private setRefreshCookie(response: Response, token: string, rememberMe: boolean) {
  response.cookie(REFRESH_COOKIE_CONFIG.name, token, {
    ...REFRESH_COOKIE_CONFIG,
    maxAge: rememberMe
      ? 30 * 24 * 60 * 60 // 30 days
      : 7 * 24 * 60 * 60, // 7 days
  });
}

private clearRefreshCookie(response: Response) {
  response.clearCookie(REFRESH_COOKIE_CONFIG.name, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/auth/refresh',
  });
}
```

---

## 14. CSRF Protection — Double-Submit Pattern

### Why CSRF Protection for Cookies

```
Even though SameSite=Strict prevents most CSRF:

SameSite=Strict limitations:
├─ Only effective in modern browsers (>95% coverage, not 100%)
├─ Some browser bugs have bypassed SameSite in the past
├─ Defense in depth: one layer failing shouldn't break security
└─ OWASP recommends cookie-based auth always includes CSRF protection

Our approach: Double-Submit Cookie pattern
├─ On login: set a CSRF token in a non-httpOnly cookie
├─ On requests to /auth/refresh: client must send the CSRF token as a header
├─ Server compares header value with cookie value
└─ Attacker can't read the cookie value → can't set the header
```

### Implementation

```typescript
// CSRF token generation (set alongside refresh cookie)
private setCsrfCookie(response: Response) {
  const csrfToken = crypto.randomBytes(32).toString('base64url');

  response.cookie('mcp_csrf', csrfToken, {
    httpOnly: false,  // JavaScript CAN read this (it needs to for the header)
    secure: true,
    sameSite: 'strict',
    path: '/auth/refresh',
    maxAge: 7 * 24 * 60 * 60,
  });
}

// Validation middleware on /auth/refresh
@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    const cookieToken = request.cookies?.['mcp_csrf'];
    const headerToken = request.headers['x-csrf-token'];

    if (!cookieToken || !headerToken) {
      throw new ForbiddenException('CSRF token missing');
    }

    // Constant-time comparison to prevent timing attacks
    const cookieBuf = Buffer.from(cookieToken, 'utf8');
    const headerBuf = Buffer.from(headerToken, 'utf8');

    if (cookieBuf.length !== headerBuf.length || !crypto.timingSafeEqual(cookieBuf, headerBuf)) {
      throw new ForbiddenException('CSRF token mismatch');
    }

    return true;
  }
}
```

---

## 15. Token Revocation Mechanisms

### Revocation Matrix

| Trigger | What Gets Revoked | How | Speed |
|---------|-------------------|-----|-------|
| **User logout** | Current session's refresh tokens | DB: mark revoked | Instant |
| **Password change** | All other sessions' refresh tokens + JTI blocklist | DB + Redis | Instant |
| **Admin revokes session** | Target session's refresh tokens + JTI blocklist | DB + Redis | Instant |
| **MFA re-enrollment** | All sessions' refresh tokens | DB | Instant |
| **Account suspended** | All sessions + all refresh tokens | DB + Redis | Instant |
| **Org suspended** | All sessions for all org members | DB + Redis | Instant |
| **Token theft detected** | Entire family + session + JTI blocklist | DB + Redis | Instant |
| **Key rotation** | Nothing revoked; old key kept in JWKS for 7 days | JWKS | Gradual |
| **Access token natural expiry** | Self-invalidating (exp claim) | N/A | 15 min |

### JTI Blocklist — Redis Implementation

```typescript
// src/auth/services/token-blocklist.service.ts

@Injectable()
export class TokenBlocklistService {
  constructor(private readonly redis: RedisService) {}

  /**
   * Block a specific JWT by its JTI.
   * TTL = remaining lifetime of the token (max 15 min).
   * After TTL, the token would have expired anyway → Redis auto-cleans.
   */
  async blockJti(jti: string, expiresAt: number): Promise<void> {
    const ttl = expiresAt - Math.floor(Date.now() / 1000);
    if (ttl <= 0) return; // Already expired, no need to block

    try {
      await this.redis.set(`blocklist:jti:${jti}`, '1', 'EX', ttl);
    } catch (error) {
      // Redis failure: log warning but don't block the operation
      // Token will expire naturally in ≤15 min
      this.logger.warn(`Failed to blocklist JTI ${jti}: ${error.message}`);
    }
  }

  /**
   * Block ALL active JTIs for a session.
   * Used when a session is revoked mid-lifetime.
   */
  async blockSession(sessionId: string): Promise<void> {
    const ttl = 900; // 15 min — max lifetime of any access token
    try {
      await this.redis.set(`blocklist:session:${sessionId}`, '1', 'EX', ttl);
    } catch (error) {
      this.logger.warn(`Failed to blocklist session ${sessionId}: ${error.message}`);
    }
  }

  /**
   * Check if a JTI or its session is blocklisted.
   * Called on every authenticated request.
   */
  async isBlocked(jti: string, sessionId: string): Promise<boolean> {
    try {
      const pipeline = this.redis.pipeline();
      pipeline.exists(`blocklist:jti:${jti}`);
      pipeline.exists(`blocklist:session:${sessionId}`);
      const results = await pipeline.exec();

      return (results?.[0]?.[1] === 1) || (results?.[1]?.[1] === 1);
    } catch (error) {
      // Redis down → fail OPEN (skip blocklist check)
      // Tokens expire in ≤15 min anyway
      this.logger.warn(`Redis blocklist check failed: ${error.message}`);
      return false;
    }
  }
}
```

---

## 16. Session Concurrency Control

### Limits by Plan

| Plan | Max Concurrent Sessions | On Limit Exceeded |
|------|------------------------|-------------------|
| FREE | 3 | Oldest session auto-revoked (LRU) |
| STARTER | 5 | Oldest session auto-revoked (LRU) |
| PRO | 10 | Oldest session auto-revoked (LRU) |
| ENTERPRISE | Configurable (default 25) | Configurable: block or LRU |

### Enforcement Implementation

```typescript
// src/auth/services/session.service.ts

async enforceSessionLimit(userId: string, organizationId: string): Promise<void> {
  const org = await this.prisma.organization.findUnique({
    where: { id: organizationId },
    select: { plan: true, settings: true },
  });

  const maxSessions = PLAN_SESSION_LIMITS[org.plan];

  const activeSessions = await this.prisma.session.findMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { lastActiveAt: 'asc' }, // oldest first
  });

  if (activeSessions.length >= maxSessions) {
    // Revoke oldest session (LRU eviction)
    const oldest = activeSessions[0];

    await this.prisma.session.update({
      where: { id: oldest.id },
      data: { revokedAt: new Date(), revokeReason: 'session_limit' },
    });

    // Revoke all refresh tokens for that session
    await this.prisma.refreshToken.updateMany({
      where: { sessionId: oldest.id, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'session_limit' },
    });

    // Blocklist the session in Redis (blocks active access tokens)
    await this.blocklist.blockSession(oldest.id);

    this.logger.log(
      `Session limit (${maxSessions}) exceeded for user ${userId}. ` +
      `Revoked oldest session ${oldest.id} (last active: ${oldest.lastActiveAt.toISOString()})`,
    );
  }
}
```

---

## 17. Sliding vs. Absolute Expiry

### Dual-Expiry Model (Our Choice)

```
┌──────────────────────────────────────────────────────────────────┐
│                      DUAL EXPIRY MODEL                           │
│                                                                  │
│  ABSOLUTE EXPIRY: Hard cap on session lifetime                   │
│  ├─ Set at login: createdAt + maxSessionLifetime                 │
│  ├─ Cannot be extended by activity                               │
│  ├─ Default: 7 days (30 days with "remember me")                │
│  └─ Purpose: Limits total exposure window                        │
│                                                                  │
│  IDLE EXPIRY: Inactivity timeout                                 │
│  ├─ Set at each refresh: lastActiveAt + idleTimeout              │
│  ├─ Extended by every token refresh (sliding window)             │
│  ├─ Default: 30 minutes (configurable per org for Enterprise)    │
│  └─ Purpose: Protects unattended devices                         │
│                                                                  │
│  SESSION DIES WHEN: either expiry is reached (whichever first)   │
│                                                                  │
│  TIMELINE EXAMPLE (7-day absolute, 30-min idle):                 │
│                                                                  │
│  Day 1 10:00  Login          absExp=Day 8 10:00  idleExp=10:30  │
│  Day 1 10:15  Refresh        absExp=Day 8 10:00  idleExp=10:45  │
│  Day 1 10:25  Refresh        absExp=Day 8 10:00  idleExp=10:55  │
│  Day 1 11:30  (no activity)  → IDLE EXPIRED at 10:55            │
│                                                                  │
│  Day 7 23:59  Last refresh   absExp=Day 8 10:00  idleExp=00:29  │
│  Day 8 00:29  (no activity)  → IDLE EXPIRED at 00:29            │
│  Day 8 10:00  (even if active) → ABSOLUTE EXPIRED               │
└──────────────────────────────────────────────────────────────────┘
```

### Configuration per Organization (Enterprise)

```typescript
interface OrgSessionPolicy {
  maxSessionLifetimeHours: number;   // 1–720 (30 days), default 168 (7 days)
  idleTimeoutMinutes: number;        // 5–1440 (24 hours), default 30
  rememberMeEnabled: boolean;        // Allow "remember me" option, default true
  rememberMeLifetimeDays: number;    // 1–90, default 30
  requireReauthForSensitive: boolean; // Re-enter password for billing, delete, etc.
  reauthWindowMinutes: number;       // How recent the last login must be, default 15
}
```

---

## 18. Fingerprinting & Binding

### Device Fingerprint

```typescript
// Computed on the client, sent as a header on login and refresh

interface DeviceFingerprint {
  userAgent: string;
  screenResolution: string;     // "1920x1080"
  timezone: string;             // "America/Los_Angeles"
  language: string;             // "en-US"
  platform: string;             // "MacIntel"
  colorDepth: number;           // 24
  hardwareConcurrency: number;  // 8
}

// Client-side:
function computeFingerprint(): string {
  const raw = JSON.stringify({
    ua: navigator.userAgent,
    screen: `${screen.width}x${screen.height}`,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lang: navigator.language,
    platform: navigator.platform,
    color: screen.colorDepth,
    cores: navigator.hardwareConcurrency,
  });

  // SHA-256 hash → stable fingerprint
  return sha256(raw);
}

// Header: X-Device-Fingerprint: <sha256 hash>
```

### Fingerprint Binding Strategy

```
SOFT BINDING (our approach — not strict):

On login:  Store fingerprint in session record
On refresh: Compare fingerprint

If fingerprint changes:
├─ Minor change (UA version bump): ALLOW + update fingerprint
├─ Major change (different OS/browser): FLAG + require re-auth
│  └─ Return 401 { error: 'device_changed', requireReauth: true }
└─ No fingerprint header: ALLOW (graceful degradation for API clients)

WHY NOT STRICT BINDING:
├─ Browser updates change UA string (Firefox 120 → 121)
├─ Screen resolution changes (connect external monitor)
├─ VPN changes timezone
├─ Strict binding = user frustration = support tickets
└─ We use fingerprint as a SIGNAL, not a gate
```

---

## 19. Idle Timeout & Keep-Alive

### Frontend Keep-Alive Strategy

```typescript
// src/auth/hooks/useTokenRefresh.ts (React hook)

const REFRESH_INTERVAL = 12 * 60 * 1000; // 12 minutes (before 15-min access token expires)
const IDLE_THRESHOLD = 25 * 60 * 1000;   // 25 minutes (before 30-min idle timeout)

function useTokenRefresh() {
  const lastActivityRef = useRef(Date.now());
  const refreshTimerRef = useRef<number>();

  // Track user activity
  useEffect(() => {
    const onActivity = () => { lastActivityRef.current = Date.now(); };
    
    // Debounced activity tracking (don't fire on every keystroke)
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach(e => document.addEventListener(e, onActivity, { passive: true }));
    
    return () => {
      events.forEach(e => document.removeEventListener(e, onActivity));
    };
  }, []);

  // Periodic refresh
  useEffect(() => {
    const tick = async () => {
      const idleTime = Date.now() - lastActivityRef.current;
      
      if (idleTime > IDLE_THRESHOLD) {
        // User has been idle too long — don't refresh, let session expire
        // Show "Session expired" modal when they return
        return;
      }

      try {
        await refreshAccessToken();
      } catch (error) {
        if (error.status === 401) {
          // Session expired or revoked — redirect to login
          redirectToLogin();
        }
      }
    };

    refreshTimerRef.current = window.setInterval(tick, REFRESH_INTERVAL);
    return () => clearInterval(refreshTimerRef.current);
  }, []);
}
```

### Tab Visibility Optimization

```typescript
// Don't refresh when the tab is hidden (saves API calls)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // Tab became visible — check if access token is still valid
    const tokenAge = Date.now() - lastRefreshTime;
    if (tokenAge > REFRESH_INTERVAL) {
      refreshAccessToken(); // Immediate refresh
    }
  }
});

// BroadcastChannel: coordinate refresh across tabs
const channel = new BroadcastChannel('mcp_auth');
channel.onmessage = (event) => {
  if (event.data.type === 'TOKEN_REFRESHED') {
    // Another tab already refreshed — update our access token
    setAccessToken(event.data.accessToken);
    lastRefreshTime = Date.now();
  }
  if (event.data.type === 'LOGOUT') {
    redirectToLogin();
  }
};
```

---

## 20. Cross-Service Token Verification (Agentic AI ↔ MCP)

### Architecture

```
┌──────────────┐         ┌──────────────┐         ┌──────────────┐
│   Frontend   │         │  MCP Server  │         │  Agentic AI  │
│   (React)    │         │  (NestJS)    │         │  (FastAPI)   │
└──────┬───────┘         └──────┬───────┘         └──────┬───────┘
       │                        │                        │
       │  Authorization:        │                        │
       │  Bearer <JWT>          │                        │
       │──────────────────────▶│                        │
       │                        │                        │
       │                        │  Forward JWT or issue  │
       │                        │  internal service token│
       │                        │──────────────────────▶│
       │                        │                        │
       │                        │  Verify JWT via JWKS   │
       │                        │  (public key from MCP) │
       │                        │◀──────────────────────│
       │                        │                        │
```

### Service-to-Service Token Forwarding

```typescript
// Option A: Forward user's JWT to Agentic AI ✅ Selected for user context
// Agentic AI verifies using JWKS endpoint

// Option B: Service-to-service token (for background jobs)
// MCP issues a short-lived JWT with type: 'service'
// Claims: { iss, sub: 'mcp-server', aud: 'agentic-ai', type: 'service' }

async issueServiceToken(targetService: string): Promise<string> {
  return new jose.SignJWT({
    type: 'service',
    permissions: ['pipeline:execute', 'tools:call'],
  })
    .setProtectedHeader({ alg: 'RS256', kid: this.keyId })
    .setIssuer('https://api.mcp.example.com')
    .setSubject('mcp-server')
    .setAudience(targetService)
    .setExpirationTime('5m')
    .setJti(crypto.randomUUID())
    .sign(this.signingKey);
}
```

### Agentic AI FastAPI Middleware

```python
# agentic-ai/app/middleware/auth.py

from fastapi import Request, HTTPException
from starlette.middleware.base import BaseHTTPMiddleware

class JWTAuthMiddleware(BaseHTTPMiddleware):
    """
    Verify JWT from MCP Server on every request.
    Uses JWKS endpoint for public key — never has private key.
    """

    SKIP_PATHS = {"/health", "/metrics", "/docs", "/openapi.json"}

    async def dispatch(self, request: Request, call_next):
        if request.url.path in self.SKIP_PATHS:
            return await call_next(request)

        auth_header = request.headers.get("Authorization", "")
        if not auth_header.startswith("Bearer "):
            raise HTTPException(401, "Missing bearer token")

        token = auth_header[7:]

        try:
            claims = await verify_access_token(token)
            request.state.user_id = claims["sub"]
            request.state.org_id = claims["orgId"]
            request.state.role = claims["role"]
        except Exception as e:
            raise HTTPException(401, f"Invalid token: {e}")

        return await call_next(request)
```

---

## 21. Prisma Schema — Session & Token Entities

```prisma
// ──────────────── Sessions ────────────────

model Session {
  id               String    @id @default(uuid()) @db.Uuid
  userId           String    @db.Uuid @map("user_id")
  organizationId   String    @db.Uuid @map("organization_id")

  // Auth context
  authMethod       String    @map("auth_method")    // PASSWORD, OAUTH_GOOGLE, SAML, etc.
  mfaVerified      Boolean   @default(false) @map("mfa_verified")
  mfaMethod        String?   @map("mfa_method")     // totp, webauthn, null
  role             String                            // OWNER, ADMIN, MEMBER, VIEWER
  orgSlug          String    @map("org_slug")

  // Device & location
  ipAddress        String    @map("ip_address")
  lastIp           String    @map("last_ip")
  userAgent        String    @map("user_agent")
  deviceFingerprint String?  @map("device_fingerprint")
  geoCountry       String?  @map("geo_country")
  geoCity          String?  @map("geo_city")

  // Token state
  familyId         String    @db.Uuid @map("family_id")
  tokenGeneration  Int       @default(1) @map("token_generation")

  // Lifecycle
  rememberMe       Boolean   @default(false) @map("remember_me")
  refreshLifetimeMs BigInt   @map("refresh_lifetime_ms")   // 604800000 or 2592000000
  idleTimeoutMs    BigInt    @map("idle_timeout_ms")        // 1800000 (30 min default)
  createdAt        DateTime  @default(now()) @map("created_at")
  lastActiveAt     DateTime  @default(now()) @map("last_active_at")
  expiresAt        DateTime  @map("expires_at")
  idleExpiresAt    DateTime  @map("idle_expires_at")
  revokedAt        DateTime? @map("revoked_at")
  revokeReason     String?   @map("revoke_reason")

  // Relations
  user             User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  organization     Organization  @relation(fields: [organizationId], references: [id])
  refreshTokens    RefreshToken[]

  @@index([userId, revokedAt])
  @@index([organizationId])
  @@index([expiresAt])
  @@map("sessions")
}

// ──────────────── Refresh Tokens ────────────────

model RefreshToken {
  id               String    @id @default(uuid()) @db.Uuid
  tokenHash        String    @unique @map("token_hash")
  userId           String    @db.Uuid @map("user_id")
  organizationId   String    @db.Uuid @map("organization_id")
  sessionId        String    @db.Uuid @map("session_id")
  familyId         String    @db.Uuid @map("family_id")
  generation       Int       @default(1)
  expiresAt        DateTime  @map("expires_at")
  consumedAt       DateTime? @map("consumed_at")
  revokedAt        DateTime? @map("revoked_at")
  revokeReason     String?   @map("revoke_reason")
  ipAddress        String    @map("ip_address")
  userAgent        String    @map("user_agent")
  createdAt        DateTime  @default(now()) @map("created_at")

  user             User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  session          Session   @relation(fields: [sessionId], references: [id], onDelete: Cascade)

  @@index([familyId])
  @@index([userId])
  @@index([sessionId])
  @@index([expiresAt])
  @@map("refresh_tokens")
}

// ──────────────── JWT Signing Keys ────────────────

model JwtSigningKey {
  id          String    @id @default(uuid()) @db.Uuid
  kid         String    @unique             // e.g. "mcp-2026-Q4-01"
  algorithm   String    @default("RS256")
  publicKey   String    @map("public_key")  // PEM — safe to expose
  privateKey  String    @map("private_key") // PEM — encrypted at rest
  status      String    @default("ACTIVE")  // ACTIVE, ROTATED, RETIRED
  activatedAt DateTime  @map("activated_at")
  rotatedAt   DateTime? @map("rotated_at")  // When replaced by next key
  retiredAt   DateTime? @map("retired_at")  // When removed from JWKS
  createdAt   DateTime  @default(now()) @map("created_at")

  @@map("jwt_signing_keys")
}
```

---

## 22. NestJS Implementation — Code-Level Detail

### Module Registration

```typescript
// src/auth/auth.module.ts

import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

@Global()
@Module({
  imports: [
    RedisModule, // ioredis connection
  ],
  providers: [
    // ─── Core Services ───
    TokenService,          // JWT issue + verify (jose library)
    RefreshTokenService,   // Opaque refresh token lifecycle
    SessionService,        // Session CRUD + concurrency control
    KeyStoreService,       // RSA key management + rotation
    TokenBlocklistService, // Redis JTI blocklist

    // ─── Guards (execution order matters) ───
    { provide: APP_GUARD, useClass: AuthGuard },          // 1st: authenticate
    { provide: APP_GUARD, useClass: AccountStatusGuard },  // 2nd: check status
  ],
  controllers: [
    AuthController,      // login, register, refresh, logout
    JwksController,      // /.well-known/jwks.json
    SessionController,   // list/revoke sessions
  ],
  exports: [
    TokenService,
    RefreshTokenService,
    SessionService,
    TokenBlocklistService,
  ],
})
export class AuthModule {}
```

### Composite Auth Guard

```typescript
// src/auth/guards/auth.guard.ts

import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokenService: TokenService,
    private readonly apiKeyService: ApiKeyService,
    private readonly blocklist: TokenBlocklistService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Check for @Public() decorator
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Bearer token required');
    }

    const token = authHeader.slice(7);

    // ─── Route: API Key ───
    if (token.startsWith('mcp_')) {
      return this.authenticateApiKey(token, request);
    }

    // ─── Route: JWT Access Token ───
    return this.authenticateJwt(token, request);
  }

  private async authenticateJwt(token: string, request: any): Promise<boolean> {
    try {
      const claims = await this.tokenService.verifyAccessToken(token);

      // Check JTI blocklist (Redis)
      const blocked = await this.blocklist.isBlocked(claims.jti, claims.sid);
      if (blocked) {
        throw new UnauthorizedException('Token has been revoked');
      }

      // Attach to request for downstream use
      request.user = {
        id: claims.sub,
        organizationId: claims.orgId,
        orgSlug: claims.orgSlug,
        role: claims.role,
        sessionId: claims.sid,
        mfaVerified: claims.mfa,
        authMethod: claims.authMethod,
      };

      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Invalid access token');
    }
  }

  private async authenticateApiKey(rawKey: string, request: any): Promise<boolean> {
    const result = await this.apiKeyService.verify(rawKey);

    request.user = {
      id: result.organizationId, // API keys are org-scoped, not user-scoped
      organizationId: result.organizationId,
      role: 'API_KEY',
      permissions: result.permissions,
      authMethod: 'API_KEY',
      apiKeyId: result.id,
    };

    return true;
  }
}
```

### Session Cleanup — Scheduled Job

```typescript
// src/auth/services/session-cleanup.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

@Injectable()
export class SessionCleanupService {
  private readonly logger = new Logger(SessionCleanupService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Run every hour: clean up expired/revoked sessions and their refresh tokens.
   * 
   * Why not immediately on expiry?
   * - Session records are needed for audit queries
   * - Refresh tokens are needed for theft detection forensics
   * - Batch cleanup is more efficient than per-record triggers
   * 
   * Retention: 30 days after expiry/revocation
   */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanup() {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // 30 days ago

    // Delete old refresh tokens first (FK constraint)
    const deletedTokens = await this.prisma.refreshToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: cutoff } },
          { revokedAt: { lt: cutoff } },
        ],
      },
    });

    // Delete old sessions
    const deletedSessions = await this.prisma.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: cutoff } },
          { revokedAt: { lt: cutoff } },
        ],
      },
    });

    if (deletedTokens.count > 0 || deletedSessions.count > 0) {
      this.logger.log(
        `Session cleanup: removed ${deletedSessions.count} sessions, ` +
        `${deletedTokens.count} refresh tokens (older than ${cutoff.toISOString()})`,
      );
    }
  }
}
```

---

## 23. Redis Data Structures — Key-Level Detail

```
┌──────────────────────────────────────────────────────────────────┐
│  Redis Key Namespace                                             │
│                                                                  │
│  blocklist:jti:<uuid>                                            │
│  ├─ Type: STRING                                                 │
│  ├─ Value: "1"                                                   │
│  ├─ TTL: remaining seconds until JWT expiry (max 900)            │
│  └─ Purpose: Block a specific revoked JWT                        │
│                                                                  │
│  blocklist:session:<uuid>                                        │
│  ├─ Type: STRING                                                 │
│  ├─ Value: "1"                                                   │
│  ├─ TTL: 900 seconds (max access token lifetime)                 │
│  └─ Purpose: Block ALL JWTs for a revoked session                │
│                                                                  │
│  ratelimit:{endpoint}:{identifier}                               │
│  ├─ Type: STRING (counter)                                       │
│  ├─ Value: request count                                         │
│  ├─ TTL: window size (e.g., 900 for 15-min window)              │
│  ├─ Example: ratelimit:login:192.168.1.1:user@example.com        │
│  └─ Purpose: Endpoint-specific rate limiting                     │
│                                                                  │
│  sessions:count:{userId}                                         │
│  ├─ Type: SET                                                    │
│  ├─ Members: session IDs                                         │
│  ├─ TTL: None (managed by session lifecycle)                     │
│  └─ Purpose: Fast concurrent session counting (SCARD)            │
│                                                                  │
│  sessions:org:{orgId}                                            │
│  ├─ Type: SET                                                    │
│  ├─ Members: session IDs                                         │
│  └─ Purpose: Revoke all sessions for an org (SMEMBERS)           │
│                                                                  │
│  MEMORY ESTIMATION:                                              │
│  ├─ Per JTI blocklist entry: ~120 bytes (key + value + overhead) │
│  ├─ At 10K active users, ~3 JTIs each: ~3.6 MB                  │
│  ├─ Per rate limit counter: ~100 bytes                           │
│  ├─ At 10K active users: ~1 MB                                   │
│  └─ Total Redis memory for auth: <10 MB                          │
└──────────────────────────────────────────────────────────────────┘
```

---

## 24. Frontend Token Management — Code-Level Detail

### Token Store (In-Memory, Not localStorage)

```typescript
// src/auth/token-store.ts

/**
 * Access token lives ONLY in JavaScript memory.
 * 
 * WHY NOT localStorage:
 * - XSS can read localStorage → token theft
 * - XSS CANNOT read a JS closure → token safe
 * - Memory is cleared on page reload → user refreshes via cookie
 * - Memory is per-tab → no cross-tab leakage
 * 
 * WHY NOT sessionStorage:
 * - Same XSS vulnerability as localStorage
 * - Also cleared on tab close (too aggressive)
 * 
 * WHY NOT cookies for access token:
 * - Cookie sent on EVERY request (even non-API like images)
 * - Cookie size limits (4KB) vs Authorization header (unlimited)
 * - CSRF complications
 */

let _accessToken: string | null = null;
let _tokenExpiresAt: number = 0;

export function setAccessToken(token: string, expiresIn: number): void {
  _accessToken = token;
  _tokenExpiresAt = Date.now() + expiresIn * 1000;
}

export function getAccessToken(): string | null {
  if (!_accessToken) return null;
  if (Date.now() >= _tokenExpiresAt) {
    _accessToken = null;
    return null;
  }
  return _accessToken;
}

export function clearAccessToken(): void {
  _accessToken = null;
  _tokenExpiresAt = 0;
}
```

### API Client with Auto-Refresh

```typescript
// src/auth/api-client.ts

const AUTH_BASE = '/api/auth';

async function refreshAccessToken(): Promise<boolean> {
  try {
    const csrfToken = getCookie('mcp_csrf');

    const response = await fetch(`${AUTH_BASE}/refresh`, {
      method: 'POST',
      credentials: 'include', // sends httpOnly cookie
      headers: {
        'X-CSRF-Token': csrfToken || '',
      },
    });

    if (!response.ok) {
      clearAccessToken();
      return false;
    }

    const data = await response.json();
    setAccessToken(data.accessToken, data.expiresIn);

    // Notify other tabs
    try {
      const bc = new BroadcastChannel('mcp_auth');
      bc.postMessage({ type: 'TOKEN_REFRESHED', accessToken: data.accessToken });
      bc.close();
    } catch { /* BroadcastChannel not supported */ }

    return true;
  } catch {
    clearAccessToken();
    return false;
  }
}

/**
 * Authenticated fetch wrapper with automatic token refresh.
 * 
 * Flow:
 * 1. Try request with current access token
 * 2. If 401 → refresh access token via cookie
 * 3. Retry request with new access token
 * 4. If refresh fails → redirect to login
 */
export async function authFetch(path: string, options: RequestInit = {}): Promise<Response> {
  let token = getAccessToken();

  // If token is expired or missing, try refresh first
  if (!token) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) {
      window.location.href = '/login';
      throw new Error('Session expired');
    }
    token = getAccessToken();
  }

  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);

  let response = await fetch(path, { ...options, headers });

  // 401 → try refresh once
  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) {
      window.location.href = '/login';
      throw new Error('Session expired');
    }

    token = getAccessToken()!;
    headers.set('Authorization', `Bearer ${token}`);
    response = await fetch(path, { ...options, headers });
  }

  return response;
}

function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[2]) : null;
}
```

### Page Load — Bootstrap Auth

```typescript
// src/auth/bootstrap.ts

/**
 * Called once on app initialization (before React renders).
 * 
 * On page load, there is no access token in memory (JS variable is empty).
 * But the httpOnly refresh cookie may still be valid.
 * 
 * Flow:
 * 1. Try to refresh using the cookie
 * 2. If successful → user is logged in, render app
 * 3. If failed → user is not logged in, render login page
 */
export async function bootstrapAuth(): Promise<AuthState> {
  try {
    const response = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-CSRF-Token': getCookie('mcp_csrf') || '',
      },
    });

    if (!response.ok) {
      return { authenticated: false };
    }

    const data = await response.json();
    setAccessToken(data.accessToken, data.expiresIn);

    return {
      authenticated: true,
      user: data.user,
      organization: data.organization,
    };
  } catch {
    return { authenticated: false };
  }
}
```

---

## 25. API Routes

```
Session Management:
GET    /auth/sessions                   List active sessions (current user)
GET    /auth/sessions/:id               Get session details
DELETE /auth/sessions/:id               Revoke specific session
DELETE /auth/sessions                   Revoke all OTHER sessions
POST   /auth/switch-org                 Switch organization context

Token Operations:
POST   /auth/refresh                    Refresh access token (cookie-based)
POST   /auth/logout                     Revoke session + clear cookie

Public Key Distribution:
GET    /.well-known/jwks.json           RSA public keys (JWKS format)
GET    /.well-known/openid-configuration  OIDC discovery

Admin (org admins):
GET    /admin/sessions                  List all sessions in organization
DELETE /admin/sessions/:id              Revoke any session in organization
GET    /admin/sessions/stats            Session statistics (active, by method, by device)
POST   /admin/sessions/revoke-all       Revoke all sessions for a user
PATCH  /admin/session-policy            Update org session policy (Enterprise)
```

---

## 26. Observability & Metrics

### Prometheus Metrics

```typescript
// src/auth/observability/auth-metrics.ts

import { Counter, Histogram, Gauge } from 'prom-client';

// Token operations
export const tokenIssuedTotal = new Counter({
  name: 'mcp_auth_tokens_issued_total',
  help: 'Total tokens issued',
  labelNames: ['type', 'auth_method'], // type: access|refresh, method: password|oauth|saml
});

export const tokenRefreshTotal = new Counter({
  name: 'mcp_auth_token_refresh_total',
  help: 'Total token refresh attempts',
  labelNames: ['outcome'], // success, expired, revoked, theft_detected
});

export const tokenVerifyDuration = new Histogram({
  name: 'mcp_auth_token_verify_duration_seconds',
  help: 'Time to verify JWT (signature + blocklist check)',
  buckets: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05],
});

// Session metrics
export const activeSessionsGauge = new Gauge({
  name: 'mcp_auth_active_sessions',
  help: 'Current active sessions',
  labelNames: ['org_id'],
});

export const sessionCreatedTotal = new Counter({
  name: 'mcp_auth_sessions_created_total',
  help: 'Total sessions created',
  labelNames: ['auth_method'],
});

export const sessionRevokedTotal = new Counter({
  name: 'mcp_auth_sessions_revoked_total',
  help: 'Total sessions revoked',
  labelNames: ['reason'], // logout, password_change, admin, theft, idle, limit
});

// Security events
export const tokenTheftDetectedTotal = new Counter({
  name: 'mcp_auth_token_theft_detected_total',
  help: 'Refresh token reuse (theft) detections',
});

export const blockedRequestsTotal = new Counter({
  name: 'mcp_auth_blocked_requests_total',
  help: 'Requests blocked by auth system',
  labelNames: ['reason'], // invalid_token, revoked, expired, rate_limited, account_locked
});
```

### Alerting Rules (Grafana / PagerDuty)

```yaml
# Alert: Token theft spike (potential attack)
- alert: TokenTheftSpike
  expr: rate(mcp_auth_token_theft_detected_total[5m]) > 0.1
  for: 2m
  labels:
    severity: critical
  annotations:
    summary: "Token theft detection rate elevated"
    description: "More than 1 theft detection per 10 seconds for 2 minutes"

# Alert: JWT verification latency (Redis/key issue)
- alert: TokenVerifyLatencyHigh
  expr: histogram_quantile(0.99, mcp_auth_token_verify_duration_seconds) > 0.01
  for: 5m
  labels:
    severity: warning
  annotations:
    summary: "JWT verification p99 > 10ms"

# Alert: Refresh failure rate (session system issue)
- alert: RefreshFailureRateHigh
  expr: rate(mcp_auth_token_refresh_total{outcome!="success"}[5m]) / rate(mcp_auth_token_refresh_total[5m]) > 0.05
  for: 5m
  labels:
    severity: warning
  annotations:
    summary: "Token refresh failure rate > 5%"
```

---

## 27. Failure Modes & Recovery

| Failure | Impact | Automatic Recovery | Manual Recovery |
|---------|--------|-------------------|-----------------|
| **Redis down** | Blocklist + rate limit checks skipped | Tokens expire naturally (15 min) | Restart Redis, no data loss needed |
| **PostgreSQL down** | New logins fail, refreshes fail | Existing access tokens work for 15 min | Restore PostgreSQL |
| **JWT private key lost** | Cannot issue new tokens | Existing tokens still verifiable via public key | Generate new key pair, rotate |
| **JWT private key compromised** | Attacker can forge tokens | None — immediate response needed | Rotate key, revoke all sessions, force re-login |
| **Clock skew > 30s** | Token verification fails (nbf/exp) | NTP auto-correction | Manual NTP sync |
| **Cookie cleared by user** | Refresh fails, user logged out | User re-authenticates | None needed |
| **Refresh token family fully revoked** | User logged out of that session | User re-authenticates | None needed |

### Graceful Degradation Hierarchy

```
Level 0: Everything works
         → Full auth with blocklist + rate limit + fingerprint

Level 1: Redis down
         → Auth works, skip blocklist check (15-min risk window)
         → Rate limiting falls back to in-memory (per-instance, not distributed)

Level 2: Redis down + high traffic
         → Accept slightly higher risk of revoked token use
         → In-memory rate limit may allow more requests per-instance

Level 3: PostgreSQL read replica down
         → Switch to primary for reads (higher latency)
         → Session lookups slower

Level 4: PostgreSQL primary down
         → New logins impossible
         → Existing access tokens valid for ≤15 min
         → Refresh attempts fail
         → After 15 min: all users logged out
```

---

## 28. Load Testing & Capacity Planning

### Throughput Targets

| Operation | Target Throughput | Target Latency (p99) |
|-----------|-------------------|---------------------|
| JWT verification (per request) | 10,000 req/s | <2ms |
| Token refresh | 500 req/s | <50ms |
| Login (password) | 100 req/s | <500ms |
| Login (OAuth callback) | 50 req/s | <1000ms |
| Session creation | 100 req/s | <100ms |
| JTI blocklist check (Redis) | 10,000 req/s | <1ms |

### Capacity Calculation

```
Assumption: 100,000 Monthly Active Users (MAU)

Daily Active Users (DAU): ~30,000 (30% of MAU)
Concurrent sessions: ~5,000 (peak)
Access token refreshes per session per hour: ~4 (every 12 min)
Total refreshes per hour (peak): 5,000 × 4 = 20,000 req/h = ~5.5 req/s
API calls per session per hour: ~100
Total API calls per hour (peak): 5,000 × 100 = 500,000 req/h = ~139 req/s
JWT verifications per second (peak): ~139

PostgreSQL:
├─ Session table rows: ~100K (30-day retention)
├─ Refresh token rows: ~500K (multiple per session family)
├─ Index size: ~50 MB
└─ Query load: ~6 queries/s (mostly refresh lookups)

Redis:
├─ JTI blocklist entries: ~15K (5K sessions × 3 JTIs, 15-min TTL)
├─ Rate limit counters: ~10K
├─ Memory: ~5 MB
└─ Ops/s: ~280 (139 blocklist checks × 2 pipeline commands)

Single NestJS instance: handles all of the above with room to spare.
Scale at: >500 concurrent sessions per instance or >50ms p99 auth latency.
```

---

## 29. Libraries & Dependencies

### New npm Packages Required

```json
{
  "dependencies": {
    "jose": "^5.9.0",             // JWT sign/verify, JWKS — zero dependency, maintained by Panva
                                   // WHY: lighter than jsonwebtoken, supports all JOSE standards,
                                   // TypeScript-first, Web Crypto compatible

    "ioredis": "^5.4.0",          // Redis client — used by NestJS ecosystem, cluster support
                                   // WHY: best Node.js Redis client, Pipeline support,
                                   // Sentinel/Cluster mode, auto-reconnect

    "@nestjs/schedule": "^5.0.0", // Cron jobs — session cleanup, key rotation
                                   // WHY: built-in NestJS integration with declarative @Cron()

    "cookie-parser": "^1.4.7",    // Parse cookies in Express — needed for refresh cookie
                                   // WHY: required to read httpOnly cookies in NestJS

    "@types/cookie-parser": "^1.4.7" // TypeScript types
  }
}
```

### Why These Libraries (Not Alternatives)

| Chosen | Alternative | Why We Chose This |
|--------|-------------|-------------------|
| `jose` | `jsonwebtoken` | jose is actively maintained (2024+), zero deps, supports JWE/JWK/JWKS. jsonwebtoken hasn't had a major update in years. |
| `ioredis` | `redis` (node-redis) | ioredis has better TypeScript support, pipeline API, and is the standard in NestJS ecosystem. |
| `cookie-parser` | Manual parsing | Standard Express middleware, handles edge cases (encoding, special chars). |
| Node `crypto` | `bcrypt` for tokens | Native module, no native compilation issues. We use Argon2 for passwords (Module 2), crypto for token generation. |

### Python Dependencies (Agentic AI Server)

```
# Added to agentic-ai/requirements.txt
python-jose[cryptography]>=3.3,<4    # JWT verification with RSA support
httpx>=0.25,<1                       # Already present — used for JWKS fetch
```

---

## 30. Security Threat Model

### STRIDE Analysis

| Threat | Category | Attack Scenario | Mitigation |
|--------|----------|-----------------|------------|
| **Token theft via XSS** | Spoofing | Attacker injects script, reads access token | Access token in memory (not localStorage). Refresh token in httpOnly cookie. CSP headers. |
| **Token theft via MITM** | Tampering | Attacker intercepts token over network | HTTPS only. HSTS. Secure cookie flag. |
| **Token replay** | Repudiation | Attacker captures and replays a valid token | Short expiry (15 min). JTI for uniqueness. Refresh rotation with theft detection. |
| **Session hijacking** | Spoofing | Attacker steals session cookie | httpOnly + Secure + SameSite=Strict. Device fingerprint binding. |
| **CSRF on refresh** | Tampering | Cross-site request triggers refresh | SameSite=Strict cookie. Double-submit CSRF token. |
| **Brute-force refresh** | DoS | Attacker floods /auth/refresh | Rate limiting. Account lockout. Redis-based counters. |
| **Key compromise** | Information Disclosure | Private signing key leaked | Key rotation every 90 days. Key never in logs/git. Secrets manager storage. |
| **Token confusion** | Elevation | Using MFA token as access token | `type` claim discriminator. Guard checks type === 'access'. |
| **Cross-tenant access** | Elevation | Token from Org A used in Org B | `orgId` claim verified against tenant middleware. Prisma extension enforces scoping. |
| **Refresh token stuffing** | DoS | Attacker tries random tokens | SHA-256 hash lookup (O(1)). Rate limiting. No timing leak (constant-time). |

---

## 31. Compliance & Audit Trail

### Auth Events Logged

```typescript
// Every state change in the session/token lifecycle is logged

interface SessionAuditEntry {
  id: string;
  timestamp: Date;
  event: SessionEvent;
  userId: string | null;
  sessionId: string | null;
  organizationId: string | null;
  ipAddress: string;
  userAgent: string;
  metadata: Record<string, unknown>;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
}

enum SessionEvent {
  SESSION_CREATED         = 'session.created',
  SESSION_REFRESHED       = 'session.refreshed',
  SESSION_EXPIRED_IDLE    = 'session.expired_idle',
  SESSION_EXPIRED_ABSOLUTE = 'session.expired_absolute',
  SESSION_REVOKED_LOGOUT  = 'session.revoked_logout',
  SESSION_REVOKED_ADMIN   = 'session.revoked_admin',
  SESSION_REVOKED_PASSWORD = 'session.revoked_password_change',
  SESSION_REVOKED_THEFT   = 'session.revoked_theft_detected',
  SESSION_REVOKED_LIMIT   = 'session.revoked_session_limit',
  SESSION_REVOKED_ORG     = 'session.revoked_org_suspended',
  SESSION_ORG_SWITCHED    = 'session.org_switched',
  TOKEN_REFRESH_SUCCESS   = 'token.refresh_success',
  TOKEN_REFRESH_FAILED    = 'token.refresh_failed',
  TOKEN_REUSE_DETECTED    = 'token.reuse_detected',
  TOKEN_BLOCKLISTED       = 'token.blocklisted',
  KEY_ROTATED             = 'key.rotated',
  KEY_RETIRED             = 'key.retired',
}

// Retention per plan (from Module 1):
// FREE: 7 days, STARTER: 30 days, PRO: 90 days, ENTERPRISE: 1 year
```

---

## 32. Migration from Current State

### Current State Analysis

```
File: src/auth/request-token.guard.ts
├─ Accepts ANY bearer token string
├─ No signature verification
├─ No expiry check
├─ No session tracking
├─ No revocation
└─ No user/org context extraction

File: src/auth/request-token.ts
├─ Simple regex: /^Bearer\s+\S+$/i
└─ Returns the raw string unchanged

File: src/auth/auth.module.ts
├─ Global module
├─ APP_GUARD: RequestTokenGuard
└─ No services, no strategies
```

### Migration Plan (Zero Downtime)

```
Phase 1: Add new auth infrastructure alongside existing guard
├─ Install jose, ioredis, cookie-parser
├─ Create TokenService, RefreshTokenService, SessionService
├─ Create JwtSigningKey table + seed first key pair
├─ Create Session + RefreshToken tables
├─ Create JWKS endpoint (/.well-known/jwks.json)
├─ Existing RequestTokenGuard stays active
└─ Duration: 3 days

Phase 2: Create new AuthGuard (dormant)
├─ New AuthGuard supports both old bearer strings AND JWTs
├─ If token is a JWT → verify with jose
├─ If token is old-style string → pass through (backward compat)
├─ Deploy behind feature flag
└─ Duration: 2 days

Phase 3: Switch guards
├─ Replace APP_GUARD: RequestTokenGuard → AuthGuard
├─ Old bearer tokens still accepted (Phase 2 backward compat)
├─ New JWTs also accepted
├─ Frontend updated to use new login flow
└─ Duration: 1 day

Phase 4: Deprecate old tokens
├─ Log warning on old-style token usage
├─ Notify API key users to migrate
├─ Set deadline: 30 days
└─ Duration: 30-day grace period

Phase 5: Remove backward compatibility
├─ AuthGuard rejects non-JWT/non-API-key tokens
├─ Delete RequestTokenGuard
├─ Delete request-token.ts
└─ Duration: 1 day

TOTAL: ~37 days (including 30-day grace period)
```

### Docker Compose Changes

```yaml
# Add Redis service alongside existing PostgreSQL
services:
  redis:
    image: redis:7.4-alpine
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    command: redis-server --appendonly yes --maxmemory 128mb --maxmemory-policy allkeys-lru
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 3

volumes:
  redis_data:
```

### Environment Variables (New)

```env
# JWT
JWT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n..."
JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n..."
JWT_KEY_ID="mcp-2026-Q4-dev"
JWT_ACCESS_TOKEN_TTL=900        # 15 minutes (seconds)
JWT_ISSUER="https://api.mcp.example.com"

# Redis
REDIS_URL="redis://localhost:6379"
REDIS_PASSWORD=""                # Empty for dev
REDIS_KEY_PREFIX="mcp:"         # Namespace prefix

# Session
SESSION_IDLE_TIMEOUT_MS=1800000        # 30 minutes
SESSION_MAX_LIFETIME_MS=604800000      # 7 days
SESSION_REMEMBER_ME_LIFETIME_MS=2592000000  # 30 days

# Cookies
COOKIE_SECURE=false              # Set true in production
COOKIE_DOMAIN=""                 # Empty for exact origin binding
```

---

## 33. Execution Order

### Phase S1 — Redis + Token Service (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| S1.1 | Add `jose`, `ioredis`, `cookie-parser`, `@nestjs/schedule` to package.json | 0.5h | — |
| S1.2 | Docker Compose: add Redis service | 1h | — |
| S1.3 | Create `RedisModule` + `RedisService` (ioredis connection, health check) | 3h | S1.2 |
| S1.4 | Prisma migration: `Session`, `RefreshToken`, `JwtSigningKey` tables | 2h | — |
| S1.5 | `KeyStoreService`: RSA key generation, storage, loading, rotation tracking | 4h | S1.4 |
| S1.6 | Seed first JWT signing key pair (dev + CI) | 1h | S1.5 |
| S1.7 | `TokenService`: JWT issue + verify using `jose` library | 4h | S1.5 |
| S1.8 | Unit tests: JWT sign → verify → reject expired → reject wrong audience | 3h | S1.7 |

### Phase S2 — Refresh + Session (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| S2.1 | `RefreshTokenService`: generate, hash, rotate, theft detection | 6h | S1.4, S1.7 |
| S2.2 | `SessionService`: create, list, revoke, enforce concurrency limits | 6h | S1.4 |
| S2.3 | `TokenBlocklistService`: Redis JTI/session blocklist with TTL | 3h | S1.3 |
| S2.4 | `CsrfGuard`: double-submit cookie validation | 2h | — |
| S2.5 | Cookie configuration constants + helpers (set, clear, parse) | 2h | — |
| S2.6 | Integration test: full refresh flow (issue → consume → rotate → detect theft) | 4h | S2.1, S2.2, S2.3 |

### Phase S3 — Auth Guard + Controllers (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| S3.1 | New `AuthGuard`: composite JWT + API key + backward compat | 4h | S1.7, S2.3 |
| S3.2 | `AccountStatusGuard`: check ACTIVE/SUSPENDED/LOCKED/DELETED | 2h | — |
| S3.3 | `AuthController`: login, register, refresh, logout endpoints | 6h | S2.1, S2.2, S2.5 |
| S3.4 | `JwksController`: /.well-known/jwks.json + OIDC discovery | 2h | S1.5 |
| S3.5 | `SessionController`: list, revoke, revoke-all, switch-org | 4h | S2.2 |
| S3.6 | Add `cookie-parser` middleware to `main.ts` | 0.5h | — |
| S3.7 | Update CORS config: `credentials: true` for cookie support | 0.5h | — |
| S3.8 | Swap `APP_GUARD`: RequestTokenGuard → AuthGuard (feature flag) | 1h | S3.1 |

### Phase S4 — Frontend (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| S4.1 | Token store module (in-memory access token) | 2h | — |
| S4.2 | `authFetch()` wrapper with auto-refresh + retry | 4h | S4.1 |
| S4.3 | `bootstrapAuth()`: page load auth check via cookie refresh | 2h | S4.2 |
| S4.4 | `useTokenRefresh` hook: periodic refresh, idle detection, tab visibility | 4h | S4.2 |
| S4.5 | BroadcastChannel cross-tab sync | 2h | S4.4 |
| S4.6 | Replace existing `api()` function with `authFetch()` | 3h | S4.2 |
| S4.7 | Session management page (list, revoke, current device badge) | 4h | S3.5 |

### Phase S5 — Cross-Service + Cleanup (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| S5.1 | Agentic AI: JWT verification middleware using JWKS | 4h | S3.4 |
| S5.2 | Agentic AI: extract orgId/userId from token claims for pipeline scoping | 2h | S5.1 |
| S5.3 | `SessionCleanupService`: hourly cron job for expired sessions | 2h | S2.2 |
| S5.4 | Prometheus metrics: token_issued, token_refresh, session_created, theft_detected | 3h | — |
| S5.5 | Grafana dashboard: session overview, auth latency, security events | 2h | S5.4 |

### Phase S6 — Hardening (Week 4)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| S6.1 | Key rotation automation (90-day cron, dual-key JWKS window) | 3h | S1.5 |
| S6.2 | Device fingerprinting (compute, store, soft-bind) | 3h | S2.2 |
| S6.3 | Load test: 10K concurrent users, refresh flood, blocklist under load | 4h | All |
| S6.4 | Security review: OWASP session management verification | 4h | All |
| S6.5 | Remove backward compatibility for old bearer tokens | 1h | S3.8 (after grace period) |
| S6.6 | Delete `RequestTokenGuard` + `request-token.ts` | 0.5h | S6.5 |

### Total Estimated Effort: ~112 hours (~14 working days, ~3 weeks with buffer)

---

> **Dependencies**: Module 1 (Multi-Tenancy) must provide `User`, `Organization`, and `Membership` models before sessions can be created. Module 2 (Authentication Methods) provides the login flows that issue the tokens described here. This module provides the token infrastructure that both modules consume.

> **Next Steps**: Review this plan alongside Module 1 and Module 2 plans, then begin with Phase S1 (Redis + Token Service). The existing `RequestTokenGuard` remains active until Phase S3.8 swaps it behind a feature flag.

### Backend implementation note — key rotation (2026-10-31)

The backend supports a deployment-injected `JWT_KEY_RING_JSON` with one active private key and one or more public verification keys. Each entry has a unique `kid`; a previous key may specify `verifyUntil`. The same ring is loaded by the signer and local verifier, published at `/.well-known/jwks.json`, and checked at startup for active private/public key-pair consistency. All replicas must receive the same ring version. `JWT_JWKS_URI` remains available for external identity-provider verification.

Rotation is a secret-store deployment operation: generate a new key pair; first distribute a ring containing the old active key and new public key to every replica; confirm JWKS has both keys; switch `activeKid` and update the matching active private key across replicas; retain the old public key through the maximum access-token lifetime plus verifier cache/clock tolerance; then remove it. Roll back by restoring the prior ring version. Do not automate key generation in each app process: independent per-instance keys would cause intermittent token failures. Secret-manager provisioning, scheduled rotation, and a live multi-replica rotation/rollback drill remain deployment tasks. This supersedes the earlier in-process 90-day cron sketch.
