# Authentication Infrastructure Gap — From Stub to Production Auth

## Execution amendment — 2026-10-26

- **Plan ID / stage:** AUTH / B; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** DEC, DB, GW. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own User, Organization, Membership, Session and initial identity enums; use section 9 as the base schema, with security amendments in the execution contract.
- **Correction:** Keep management and MCP protected during guard rollout. Do not mark all endpoints public. Separate platform credentials from upstream backend credentials.
- **Scope:** The MCP SaaS is no longer coupled to the Carrum backend or identity provider (decision 2026-10-26, recorded in [plan-execution-contract.md](plan-execution-contract.md#scope-decision--carrum-decoupling-2026-10-26)). `JWT_ISSUER` points at the project's own identity provider; the executor contains no destination-specific auth-mode branches.
- **Acceptance gate:** Invalid signature/issuer/audience/expiry fails; valid identity succeeds; body-supplied actor IDs cannot override principal; each registered BackendService receives its own configured credential — no platform JWT is forwarded to any upstream backend.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: The critical-path authentication infrastructure that transforms the current stub `RequestTokenGuard` (checks header shape only) into a production-grade authentication pipeline. Covers: `@nestjs/config` ConfigModule (foundation for ALL modules), `jose@^5.x` JWT RS256 verification with JWKS endpoint caching, Prisma models for User + Organization + Membership + Session, complete auth flows (sign-in, token refresh, sign-out, password reset, email verification), `@CurrentUser()` decorator for request user extraction, `@Public()` decorator for guard bypass, cookie-based refresh tokens via `cookie-parser`, `helmet` security headers, CSRF protection, argon2id password hashing, device fingerprinting, pre-Redis in-memory rate limiting for auth endpoints, auth-specific Prometheus metrics, and integration touchpoints with all 10 existing NestJS modules. This plan is the #1 blocker — every other module assumes `request.user` carries `userId`, `organizationId`, and `role`, none of which exist today.  
> **NOT to be confused with**: The existing auth plans (authentication-methods-plan.md, session-token-architecture-plan.md, rbac-authorization-plan.md) which define the WHAT and WHY. This plan defines the HOW — the concrete gap between the current stub codebase and what those plans specify. It is the bridge document.  
> **Depends on**: DEC, DB, GW; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: EVERY module — Multi-Tenancy (tenant context requires authenticated user), RBAC (role requires auth), Billing (subscription owner), Settings (user profile), Audit Log (actorId), Tools (createdBy), MCP Runtime (tool invocation auth), Backend Services (admin endpoints), Privacy (admin config), Observability (metrics auth)  
> **Tech stack**: jose@^5.9.x · @nestjs/config@^4.x · argon2@^0.41.x · cookie-parser@^1.4.x · helmet@^8.x · prom-client@^15.x (already installed) · Prisma 6 (already installed) · zod@^3.24.x (already installed)

---

## Table of Contents

1. [Why This Plan Exists](#1-why-this-plan-exists)
2. [Architecture Overview — From Stub to Production Auth](#2-architecture-overview--from-stub-to-production-auth)
3. [Design Decisions — Build vs. Buy Resolution](#3-design-decisions--build-vs-buy-resolution)
4. [ConfigModule — Foundation Before Auth](#4-configmodule--foundation-before-auth)
5. [JWT Verification Service](#5-jwt-verification-service)
6. [JWKS Management](#6-jwks-management)
7. [Access Token & Refresh Token Architecture](#7-access-token--refresh-token-architecture)
8. [RequestTokenGuard Upgrade](#8-requesttokenguard-upgrade)
9. [User & Session Prisma Models](#9-user--session-prisma-models)
10. [Authentication Flow — Sign-In](#10-authentication-flow--sign-in)
11. [Authentication Flow — Token Refresh](#11-authentication-flow--token-refresh)
12. [Authentication Flow — Sign-Out](#12-authentication-flow--sign-out)
13. [Authentication Flow — Password Reset](#13-authentication-flow--password-reset)
14. [Authentication Flow — Email Verification](#14-authentication-flow--email-verification)
15. [Request User Extraction](#15-request-user-extraction)
16. [Public Routes & Guard Bypass](#16-public-routes--guard-bypass)
17. [Middleware Stack for Auth](#17-middleware-stack-for-auth)
18. [Integration with Existing Modules](#18-integration-with-existing-modules)
19. [Password Security](#19-password-security)
20. [Device Fingerprinting](#20-device-fingerprinting)
21. [Rate Limiting Auth Endpoints](#21-rate-limiting-auth-endpoints)
22. [NestJS Module Architecture](#22-nestjs-module-architecture)
23. [API Endpoints](#23-api-endpoints)
24. [Error Handling](#24-error-handling)
25. [Observability & Metrics](#25-observability--metrics)
26. [How This Connects to Other Plans](#26-how-this-connects-to-other-plans)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Plan Exists

### The Problem

```
RIGHT NOW — EVERY MODULE ASSUMES AUTHENTICATED USER, BUT AUTH IS A STUB:

┌──────────────────────────────────────────────────────────────────────────┐
│                        CURRENT AUTH FLOW                                 │
│                                                                          │
│  Client Request                                                          │
│       │                                                                  │
│       ▼                                                                  │
│  ┌─────────────────────────┐                                             │
│  │   RequestTokenGuard     │                                             │
│  │                         │                                             │
│  │  1. Check header exists │  ◄─── That's it. No verification.           │
│  │  2. Regex: /^Bearer \S+/│       Any string passes.                    │
│  │  3. return true         │       "Bearer potato" is valid.             │
│  │                         │                                             │
│  └────────┬────────────────┘                                             │
│           │                                                              │
│           ▼                                                              │
│  ┌─────────────────────────┐                                             │
│  │   Controller            │                                             │
│  │                         │                                             │
│  │  request.user = ???     │  ◄─── UNDEFINED. No userId, no orgId,       │
│  │  request.userId = ???   │       no role, no sessionId.                │
│  │  request.orgId = ???    │       Every module that reads these          │
│  │                         │       will crash or produce wrong data.     │
│  └─────────────────────────┘                                             │
│                                                                          │
│  WHAT EVERY OTHER MODULE EXPECTS:                                        │
│                                                                          │
│  ToolsService:       createdBy = request.user.userId      ── UNDEFINED   │
│  AuditService:       actorId = request.user.userId        ── UNDEFINED   │
│  McpRuntime:         tenantId = request.user.orgId        ── UNDEFINED   │
│  BackendServices:    admin check = request.user.role      ── UNDEFINED   │
│  Settings:           profileOwner = request.user.userId   ── UNDEFINED   │
│  Billing:            orgOwner = request.user.orgId        ── UNDEFINED   │
│  RBAC:               abilities = buildFor(request.user)   ── CRASH       │
│  Multi-Tenancy:      tenantContext from request.user.orgId── UNDEFINED   │
│  Compliance:         DSAR actor = request.user.userId     ── UNDEFINED   │
│  Webhooks:           signing = per org from request.user   ── UNDEFINED   │
└──────────────────────────────────────────────────────────────────────────┘
```

### What the Codebase Actually Has Today

| Component | Exists? | State |
|-----------|---------|-------|
| `RequestTokenGuard` | Yes | Checks header shape only. No JWT verification. |
| `request-token.ts` helper | Yes | Extracts raw Bearer string. No decoding. |
| `environment.ts` JWT vars | Yes | Defines `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_JWKS_URI` — but nothing reads them. |
| `.env.example` JWT placeholders | Yes | Points to `identity.example.internal` — not real. |
| JWT verification library | **No** | No `jose`, no `jsonwebtoken`, no `passport` in `package.json`. |
| User model | **No** | No `User`, `Organization`, `Membership`, or `Session` in Prisma schema. |
| ConfigModule | **No** | No `@nestjs/config`. Uses raw `loadEnvironment()` function. |
| Redis for sessions | **No** | No `ioredis`, no Redis container in compose. |
| Password hashing | **No** | No `argon2`, no `bcrypt`. |
| Cookie parser | **No** | No `cookie-parser`. Refresh tokens can't be HttpOnly cookies. |
| Security headers | **No** | No `helmet`. |
| CSRF protection | **No** | No CSRF middleware. |
| `@CurrentUser()` decorator | **No** | No way to extract authenticated user from request. |
| `@Public()` decorator | **No** | No way to mark routes as public. |

### The Required Auth Flow

```
REQUIRED AUTH PIPELINE (what this plan implements):

  Client Request
       │
       ▼
  ┌─────────────────────────────────────────────────────────┐
  │  Middleware Stack (registered in main.ts)                │
  │                                                         │
  │  1. helmet()              — Security headers            │
  │  2. cookieParser()        — Parse refresh token cookie  │
  │  3. CorrelationIdMiddleware — Already exists             │
  │  4. CsrfMiddleware        — Double-submit cookie        │
  │  5. Prometheus middleware  — Already exists (inline)     │
  └────────────┬────────────────────────────────────────────┘
               │
               ▼
  ┌─────────────────────────────────────────────────────────┐
  │  RequestTokenGuard (upgraded, global APP_GUARD)         │
  │                                                         │
  │  1. Check @Public() via Reflector → skip if public      │
  │  2. Extract Bearer token from Authorization header      │
  │  3. Call JwtVerificationService.verify(token)           │
  │     ├─ Fetch JWKS from cached remote keyset             │
  │     ├─ Verify RS256 signature                           │
  │     ├─ Validate iss, aud, exp, iat                      │
  │     └─ Return decoded claims payload                    │
  │  4. Build AuthenticatedUser from claims                 │
  │  5. Attach to request: request.user = authenticatedUser │
  │  6. return true                                         │
  └────────────┬────────────────────────────────────────────┘
               │
               ▼
  ┌─────────────────────────────────────────────────────────┐
  │  Controller                                             │
  │                                                         │
  │  @CurrentUser() user: AuthenticatedUser                 │
  │  ├─ user.userId        → "uuid-string"                  │
  │  ├─ user.organizationId → "uuid-string"                 │
  │  ├─ user.role          → "OWNER" | "ADMIN" | "MEMBER"  │
  │  ├─ user.sessionId     → "uuid-string"                  │
  │  └─ user.email         → "user@example.com"            │
  │                                                         │
  │  Every downstream module can now read request.user      │
  └─────────────────────────────────────────────────────────┘
```

### Why This Is Blocking Everything

This plan is the **#1 critical-path blocker** in the entire project. The dependency chain is:

```
Auth Infrastructure (THIS PLAN)
  └─► Multi-Tenancy (needs request.user.organizationId for tenant context)
       └─► RLS (needs tenant_id from tenant context)
            └─► ALL data modules (every query scoped by tenant)
  └─► RBAC (needs request.user.role to build CASL abilities)
       └─► Every controller that checks permissions
  └─► Billing (needs organizationId for subscription ownership)
  └─► Settings (needs userId for profile ownership)
  └─► Audit Log (needs userId for actorId attribution)
  └─► Email/Notification (needs userId for recipient resolution)
```

Without this plan implemented, the project cannot move past the current MCP registry prototype.

---

## 2. Architecture Overview — From Stub to Production Auth

### High-Level Component Architecture

```
┌───────────────────────────────────────────────────────────────────────┐
│                        AUTH INFRASTRUCTURE                             │
│                                                                       │
│  ┌─────────────────────────────────────────────────────────────────┐  │
│  │                        AppModule                                │  │
│  │                                                                 │  │
│  │  imports: [                                                     │  │
│  │    ConfigModule.forRoot({ isGlobal: true, validate }),  ← NEW   │  │
│  │    DatabaseModule,                                              │  │
│  │    AuthModule,              ← UPGRADED                          │  │
│  │    UsersModule,             ← NEW                               │  │
│  │    SessionModule,           ← NEW                               │  │
│  │    HealthModule,                                                │  │
│  │    McpRuntimeModule,                                            │  │
│  │    BackendServicesModule,                                       │  │
│  │    ToolsModule,                                                 │  │
│  │    SchemaModule,                                                │  │
│  │    AuditModule,                                                 │  │
│  │    ObservabilityModule,                                         │  │
│  │    PrivacyModule,                                               │  │
│  │  ]                                                              │  │
│  └─────────────────────────────────────────────────────────────────┘  │
│                                                                       │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────┐                 │
│  │ AuthModule   │  │ UsersModule  │  │SessionModule │                 │
│  │ (Global)     │  │              │  │              │                 │
│  │              │  │              │  │              │                 │
│  │ Providers:   │  │ Providers:   │  │ Providers:   │                 │
│  │ ─────────── │  │ ─────────── │  │ ─────────── │                 │
│  │ RequestToken │  │ UsersService │  │ SessionSvc  │                 │
│  │   Guard      │  │ PasswordSvc  │  │              │                 │
│  │ JwtVerify    │  │              │  │              │                 │
│  │   Service    │  │ Exports:     │  │ Exports:     │                 │
│  │ AuthService  │  │ ─────────── │  │ ─────────── │                 │
│  │ AuthCtrl     │  │ UsersService │  │ SessionSvc  │                 │
│  │              │  │ PasswordSvc  │  │              │                 │
│  │ Exports:     │  │              │  │              │                 │
│  │ ─────────── │  └──────────────┘  └──────────────┘                 │
│  │ JwtVerify    │                                                     │
│  │   Service    │                                                     │
│  └─────────────┘                                                      │
│                                                                       │
│  Service Dependency Graph:                                            │
│                                                                       │
│  AuthController                                                       │
│       │                                                               │
│       ├──► AuthService                                                │
│       │       │                                                       │
│       │       ├──► UsersService (find/create users)                   │
│       │       │       │                                               │
│       │       │       ├──► PrismaService (User CRUD)                  │
│       │       │       └──► PasswordService (hash/verify)              │
│       │       │                                                       │
│       │       ├──► SessionService (create/revoke sessions)            │
│       │       │       │                                               │
│       │       │       └──► PrismaService (Session CRUD)               │
│       │       │                                                       │
│       │       ├──► JwtVerificationService (verify tokens)             │
│       │       │       │                                               │
│       │       │       └──► ConfigService (JWT_ISSUER, etc.)           │
│       │       │                                                       │
│       │       └──► TokenService (sign access + refresh tokens)        │
│       │               │                                               │
│       │               └──► ConfigService (JWT private key)            │
│       │                                                               │
│       └──► RateLimitService (pre-Redis in-memory)                     │
│                                                                       │
│  RequestTokenGuard (global, runs on every request)                    │
│       │                                                               │
│       ├──► Reflector (check @Public metadata)                         │
│       └──► JwtVerificationService (verify access token)               │
└───────────────────────────────────────────────────────────────────────┘
```

### Request Lifecycle After Implementation

```
HTTP Request arrives
    │
    ├─ 1. Express middleware stack (helmet, cookieParser, correlation-id, CSRF)
    │
    ├─ 2. NestJS global guard: RequestTokenGuard
    │     │
    │     ├─ Is @Public()? → YES → skip auth, proceed
    │     │
    │     └─ NO →
    │         ├─ Extract Bearer token
    │         ├─ JwtVerificationService.verify(token)
    │         │     ├─ createRemoteJWKSet(JWKS_URI) [cached]
    │         │     ├─ jwtVerify(token, JWKS, { issuer, audience, algorithms: ['RS256'] })
    │         │     └─ Return JwtPayload { sub, org_id, role, sid, email, iat, exp }
    │         │
    │         ├─ Build AuthenticatedUser from payload
    │         └─ Attach to request.user
    │
    ├─ 3. NestJS interceptors (logging, timing)
    │
    ├─ 4. NestJS pipes (ValidationPipe — already exists)
    │
    ├─ 5. Controller handler
    │     │
    │     ├─ @CurrentUser() user: AuthenticatedUser  ← new decorator
    │     └─ Execute business logic with user context
    │
    └─ 6. Response
```

---

## 3. Design Decisions — Build vs. Buy Resolution

### Decision Matrix

The existing `implementation-strategy-build-vs-buy-plan.md` concluded: **build custom auth**. This section maps that strategic decision to concrete tactical choices.

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Auth framework | Custom (no Passport.js) | Passport adds abstraction without value for JWT-only auth. NestJS guards are sufficient. |
| JWT library | `jose@^5.9.x` | Web Crypto API native, zero deps, actively maintained, ESM-first, built-in JWKS support. |
| Why NOT `jsonwebtoken` | Legacy | CommonJS, depends on `node-jws` + `node-jwa`, no built-in JWKS, callback-based API. |
| Why NOT `@nestjs/jwt` | Thin wrapper | Just wraps `jsonwebtoken`. Adds NestJS DI but no real value over using `jose` directly. |
| Why NOT Passport.js | Overhead | Strategy pattern is overkill for single-method (JWT) auth. NestJS CanActivate guards are simpler. |
| Password hashing | `argon2@^0.41.x` | Winner of Password Hashing Competition. More secure than bcrypt. Configurable memory/time/parallelism. |
| Why NOT `bcrypt` | Weaker | Fixed cost factor only. Argon2id adds memory-hardness (resists GPU attacks). |
| Config module | `@nestjs/config@^4.x` | Official NestJS config. Integrates with DI. Replaces raw `loadEnvironment()`. |
| CSRF protection | Double-submit cookie | Stateless. No session storage needed. Works with SPA + API pattern. |
| Session storage | PostgreSQL (Phase 1) | Redis not available yet. PostgreSQL is sufficient for session table at current scale. Migrate to Redis cache later. |

### jose@^5.x — Why This Library

```typescript
// jose is the modern choice for JWT in Node.js:
//
// 1. ZERO dependencies — no supply chain risk
// 2. Web Crypto API native — uses Node's built-in crypto, not OpenSSL bindings
// 3. ESM-first with CJS fallback — aligns with project direction
// 4. Built-in JWKS support — createRemoteJWKSet handles caching + rotation
// 5. TypeScript-first — full type definitions, no @types package needed
// 6. Actively maintained — regular releases, security patches
// 7. Compliant — JOSE (RFC 7515-7519), JWK (RFC 7517), JWKS (RFC 7517)
//
// Bundle size comparison:
//   jose@5.x         →  ~45 KB (zero deps)
//   jsonwebtoken@9.x →  ~180 KB (6 transitive deps)
//   passport-jwt     →  ~350 KB (12 transitive deps)
```

### Key Pair Management — RS256

```
ACCESS TOKEN SIGNING ARCHITECTURE:

  ┌──────────────────────────────────────────────────────┐
  │  Identity Provider (your auth server or external)     │
  │                                                      │
  │  Private Key (RS256)                                 │
  │  ├─ Used to SIGN access tokens                       │
  │  ├─ Stored securely (env var or secrets manager)     │
  │  └─ Rotated on schedule (every 90 days)              │
  │                                                      │
  │  Public Key (exposed via JWKS endpoint)              │
  │  ├─ Used to VERIFY access tokens                     │
  │  ├─ Served at /.well-known/jwks.json                 │
  │  └─ Multiple keys supported for rotation             │
  └──────────────────────────────────────────────────────┘

  TWO OPERATING MODES:

  Mode A — External Identity Provider (production):
  ┌──────────┐ signs  ┌───────────┐  presents  ┌──────────┐
  │ Auth0 /  │───────►│  JWT      │───────────►│ MCP API  │
  │ Keycloak │        │  (RS256)  │            │ verifies │
  └──────────┘        └───────────┘            │ via JWKS │
                                                └──────────┘

  Mode B — Self-Issued (this plan, for MVP):
  ┌──────────┐ signs  ┌───────────┐  presents  ┌──────────┐
  │ MCP Auth │───────►│  JWT      │───────────►│ MCP API  │
  │ Service  │        │  (RS256)  │            │ verifies │
  └──────────┘        └───────────┘            │ via JWKS │
       │                                        └─────┬────┘
       │              serves JWKS                      │
       └──────────────────────────────────────────────┘
```

The MCP server will support both modes:
- **Mode B (self-issued)** is implemented first for MVP — the MCP server signs its own JWTs
- **Mode A (external)** is supported from day one via the JWKS URI configuration — any IdP that exposes a JWKS endpoint works

This means the `JwtVerificationService` always verifies via JWKS (regardless of who issued the token), while the `TokenService` handles self-issued signing for Mode B.

---

## 4. ConfigModule — Foundation Before Auth

### The Problem with Current Config

```typescript
// CURRENT: src/config/environment.ts
// This works but has critical limitations:
//
// 1. Not integrated with NestJS DI — can't inject ConfigService into providers
// 2. Called once at bootstrap — no per-request config access
// 3. Returns plain object — no type-safe nested config
// 4. No config namespaces — all vars are flat
// 5. Other modules can't declare their own config schemas
// 6. No .env file loading (dotenv is imported manually in main.ts)

export function loadEnvironment(values: NodeJS.ProcessEnv = process.env): Environment {
  // ... zod validation ...
}
```

### The Solution: @nestjs/config with Zod Validation

```
npm install @nestjs/config@^4.0.0
```

### New File: `src/config/config.module.ts`

```typescript
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { z } from 'zod';

// ─── Master Configuration Schema ─────────────────────────────────────
// Single source of truth for ALL environment variables.
// Each module's config is a namespace (app, auth, database, cors).

const configSchema = z.object({
  // ─── App ───
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3005),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // ─── Database ───
  DATABASE_URL: z.string().url(),

  // ─── Auth / JWT ───
  JWT_ISSUER: z.string().url().default('https://localhost:3005/'),
  JWT_AUDIENCE: z.string().min(1).default('mcp-runtime'),
  JWT_JWKS_URI: z.string().url().optional(),
  JWT_PRIVATE_KEY_PEM: z.string().optional(),
  JWT_PUBLIC_KEY_PEM: z.string().optional(),
  JWT_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  JWT_REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),

  // ─── CORS ───
  CORS_ORIGINS: z.string().default(''),

  // ─── Backend Services ───
  BACKEND_ALLOWED_HOSTS: z.string().default(''),
  BACKEND_ALLOW_HTTP: z.coerce.boolean().default(false),
  BACKEND_MAX_RESPONSE_BYTES: z.coerce.number().default(1_048_576),
  BACKEND_MAX_TIMEOUT_MS: z.coerce.number().default(30_000),

  // ─── Debug ───
  DEBUG_BACKEND_REQUESTS: z.coerce.boolean().default(false),
});

export type AppConfig = z.infer<typeof configSchema>;

function validate(config: Record<string, unknown>): AppConfig {
  const result = configSchema.safeParse(config);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  // Production-specific validations
  if (result.data.NODE_ENV === 'production') {
    if (!result.data.JWT_JWKS_URI && !result.data.JWT_PUBLIC_KEY_PEM) {
      throw new Error('Production requires JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM');
    }
  }

  return result.data;
}

// ─── Config Namespaces ───────────────────────────────────────────────
// Each returns a subset of config under a namespace key.

export const appConfig = () => ({
  app: {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: Number(process.env.PORT ?? 3005),
    logLevel: process.env.LOG_LEVEL ?? 'info',
  },
});

export const authConfig = () => ({
  auth: {
    jwtIssuer: process.env.JWT_ISSUER ?? 'https://localhost:3005/',
    jwtAudience: process.env.JWT_AUDIENCE ?? 'mcp-runtime',
    jwksUri: process.env.JWT_JWKS_URI,
    privateKeyPem: process.env.JWT_PRIVATE_KEY_PEM,
    publicKeyPem: process.env.JWT_PUBLIC_KEY_PEM,
    accessTokenTtlSeconds: Number(process.env.JWT_ACCESS_TOKEN_TTL_SECONDS ?? 900),
    refreshTokenTtlDays: Number(process.env.JWT_REFRESH_TOKEN_TTL_DAYS ?? 7),
  },
});

export const databaseConfig = () => ({
  database: {
    url: process.env.DATABASE_URL,
  },
});

// ─── Module Registration ─────────────────────────────────────────────
// Used in AppModule imports array.

export const ConfigModuleRegistration = NestConfigModule.forRoot({
  isGlobal: true,
  validate,
  load: [appConfig, authConfig, databaseConfig],
  // .env file loading replaces manual 'import dotenv/config' in main.ts
  envFilePath: ['.env.local', '.env'],
});
```

### Updated `app.module.ts`

```typescript
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModuleRegistration } from './config/config.module';
import { AuthModule } from './auth/auth.module';
// ... other imports ...

@Module({
  imports: [
    ConfigModuleRegistration,  // ← FIRST — all other modules depend on ConfigService
    DatabaseModule,
    AuthModule,
    // ... rest of imports ...
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*');
  }
}
```

### Updated `main.ts` — Remove Manual dotenv

```typescript
// REMOVE this line:
// import 'dotenv/config';

// ConfigModule now handles .env loading.
// The rest of main.ts stays the same initially.
// Middleware additions (helmet, cookieParser) come in Phase 7.
```

### Migration Path from `loadEnvironment()`

```
MIGRATION STRATEGY:

Phase 1: Add ConfigModule alongside loadEnvironment()
  ├─ Install @nestjs/config@^4.0.0
  ├─ Create config.module.ts with validation
  ├─ Register in AppModule BEFORE all other modules
  ├─ Keep loadEnvironment() in main.ts temporarily
  └─ Both work in parallel — no breaking changes

Phase 2: Migrate consumers to ConfigService
  ├─ Replace loadEnvironment() calls with ConfigService.get()
  ├─ Update main.ts to use ConfigService for PORT
  └─ Remove 'import dotenv/config' from main.ts

Phase 3: Remove loadEnvironment()
  ├─ Delete src/config/environment.ts
  └─ All config access goes through ConfigService
```

---

## 5. JWT Verification Service

### Package Installation

```bash
npm install jose@^5.9.6
```

### Core Service: `src/auth/jwt-verification.service.ts`

```typescript
import { Injectable, Logger, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createRemoteJWKSet,
  importSPKI,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyResult,
  type KeyLike,
  type ResolvedKey,
  errors as joseErrors,
} from 'jose';

/**
 * Shape of claims expected in a verified MCP access token.
 * Custom claims use the `org_id`, `role`, and `sid` keys.
 */
export interface McpAccessTokenClaims extends JWTPayload {
  /** Subject — the user's UUID */
  sub: string;
  /** Organization UUID the token was issued for */
  org_id: string;
  /** Role within the organization */
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
  /** Session UUID that issued this token */
  sid: string;
  /** User's email at time of token issuance */
  email: string;
}

@Injectable()
export class JwtVerificationService implements OnModuleInit {
  private readonly logger = new Logger(JwtVerificationService.name);

  /** JWKS remote keyset — auto-caches keys, handles rotation */
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  /** Fallback: inline public key (for self-issued mode or when JWKS URI is unavailable) */
  private inlinePublicKey: KeyLike | null = null;

  /** Expected issuer claim */
  private issuer: string;

  /** Expected audience claim */
  private audience: string;

  constructor(private readonly config: ConfigService) {
    this.issuer = this.config.getOrThrow<string>('auth.jwtIssuer');
    this.audience = this.config.getOrThrow<string>('auth.jwtAudience');
  }

  async onModuleInit(): Promise<void> {
    const jwksUri = this.config.get<string>('auth.jwksUri');
    const publicKeyPem = this.config.get<string>('auth.publicKeyPem');

    if (jwksUri) {
      this.jwks = createRemoteJWKSet(new URL(jwksUri), {
        // Cache keys for up to 10 minutes before re-fetching
        cooldownDuration: 30_000,   // 30s cooldown between retries on failure
        cacheMaxAge: 600_000,       // 10 min max cache age
      });
      this.logger.log(`JWKS endpoint configured: ${jwksUri}`);
    }

    if (publicKeyPem) {
      this.inlinePublicKey = await importSPKI(publicKeyPem, 'RS256');
      this.logger.log('Inline public key configured');
    }

    if (!this.jwks && !this.inlinePublicKey) {
      const nodeEnv = this.config.get<string>('app.nodeEnv');
      if (nodeEnv === 'production') {
        throw new Error(
          'No JWT verification key configured. Set JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM.',
        );
      }
      this.logger.warn(
        'No JWT verification key configured. Auth verification will reject all tokens. ' +
        'Set JWT_JWKS_URI or JWT_PUBLIC_KEY_PEM in .env',
      );
    }
  }

  /**
   * Verify an access token and return typed claims.
   *
   * @throws UnauthorizedException on any verification failure
   */
  async verify(token: string): Promise<McpAccessTokenClaims> {
    if (!this.jwks && !this.inlinePublicKey) {
      throw new UnauthorizedException('JWT verification not configured');
    }

    try {
      let result: JWTVerifyResult & ResolvedKey;

      if (this.jwks) {
        result = await jwtVerify(token, this.jwks, {
          issuer: this.issuer,
          audience: this.audience,
          algorithms: ['RS256'],
          // Clock tolerance: 30 seconds for clock skew between servers
          clockTolerance: 30,
        }) as JWTVerifyResult & ResolvedKey;
      } else {
        result = await jwtVerify(token, this.inlinePublicKey!, {
          issuer: this.issuer,
          audience: this.audience,
          algorithms: ['RS256'],
          clockTolerance: 30,
        }) as JWTVerifyResult & ResolvedKey;
      }

      const payload = result.payload;

      // Validate required custom claims
      if (typeof payload.sub !== 'string' || !payload.sub) {
        throw new UnauthorizedException('Token missing sub claim');
      }

      const claims = payload as McpAccessTokenClaims;

      if (!claims.org_id || typeof claims.org_id !== 'string') {
        throw new UnauthorizedException('Token missing org_id claim');
      }

      if (!claims.role || !['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'].includes(claims.role)) {
        throw new UnauthorizedException('Token missing or invalid role claim');
      }

      if (!claims.sid || typeof claims.sid !== 'string') {
        throw new UnauthorizedException('Token missing sid (session) claim');
      }

      if (!claims.email || typeof claims.email !== 'string') {
        throw new UnauthorizedException('Token missing email claim');
      }

      return claims;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      // Map jose errors to user-friendly messages
      if (error instanceof joseErrors.JWTExpired) {
        throw new UnauthorizedException('Token expired');
      }
      if (error instanceof joseErrors.JWTClaimValidationFailed) {
        throw new UnauthorizedException('Token claims validation failed');
      }
      if (error instanceof joseErrors.JWSSignatureVerificationFailed) {
        throw new UnauthorizedException('Token signature invalid');
      }
      if (error instanceof joseErrors.JWKSNoMatchingKey) {
        // This can happen during key rotation — log it
        this.logger.warn('No matching key found in JWKS for token kid');
        throw new UnauthorizedException('Token verification failed');
      }
      if (error instanceof joseErrors.JOSEError) {
        this.logger.warn(`JOSE error during token verification: ${error.message}`);
        throw new UnauthorizedException('Token verification failed');
      }

      // Unexpected error
      this.logger.error('Unexpected error during token verification', error);
      throw new UnauthorizedException('Token verification failed');
    }
  }
}
```

### Key Design Choices in the Verification Service

```
VERIFICATION FLOW:

  Token string
       │
       ▼
  ┌────────────────────────────────┐
  │  1. Check keyset is configured │
  │     ├─ JWKS remote? → use it   │
  │     └─ Inline PEM? → use it    │
  │     └─ Neither? → reject       │
  └───────────┬────────────────────┘
              │
              ▼
  ┌────────────────────────────────┐
  │  2. jose.jwtVerify()           │
  │     ├─ Decode header (alg+kid) │
  │     ├─ Fetch matching key      │
  │     │   (JWKS: from cache or   │
  │     │    remote endpoint)      │
  │     ├─ Verify RS256 signature  │
  │     ├─ Validate exp (+ 30s)    │
  │     ├─ Validate iss            │
  │     ├─ Validate aud            │
  │     └─ Return decoded payload  │
  └───────────┬────────────────────┘
              │
              ▼
  ┌────────────────────────────────┐
  │  3. Validate custom claims     │
  │     ├─ sub (userId) required   │
  │     ├─ org_id required         │
  │     ├─ role in enum            │
  │     ├─ sid (sessionId) required│
  │     └─ email required          │
  └───────────┬────────────────────┘
              │
              ▼
  McpAccessTokenClaims (typed object)
```

---

## 6. JWKS Management

### How jose Handles JWKS Caching

```
jose's createRemoteJWKSet() manages the full JWKS lifecycle:

  ┌─────────────────────────────────────────────────────────────────┐
  │  createRemoteJWKSet(url, options)                               │
  │                                                                 │
  │  Internal State:                                                │
  │  ├─ cachedKeys: Map<kid, KeyLike>    — in-memory key cache      │
  │  ├─ lastFetchedAt: number            — timestamp of last fetch  │
  │  ├─ cooldownUntil: number            — backoff after failure    │
  │  └─ pending: Promise | null          — dedup concurrent fetches │
  │                                                                 │
  │  Behavior:                                                      │
  │  1. First call → fetch JWKS from URL → cache all keys           │
  │  2. Subsequent calls → return cached key by kid                 │
  │  3. Unknown kid → refetch JWKS (key rotation happened)          │
  │  4. Fetch failure → cooldown period before retry                │
  │  5. Concurrent requests → single fetch, all await same promise  │
  │  6. Cache expires → next verify triggers background refetch     │
  └─────────────────────────────────────────────────────────────────┘
```

### JWKS Configuration Options

```typescript
createRemoteJWKSet(new URL(jwksUri), {
  // ─── cooldownDuration (default: 30_000 ms) ─────────────────────
  // After a failed JWKS fetch, wait this long before retrying.
  // Prevents hammering a down endpoint.
  cooldownDuration: 30_000,

  // ─── cacheMaxAge (default: 600_000 ms = 10 min) ───────────────
  // Maximum age of cached JWKS before a refetch is triggered.
  // Set to 10 minutes — balances freshness vs. latency.
  // Key rotation takes effect within 10 minutes.
  cacheMaxAge: 600_000,

  // ─── timeoutDuration (default: 5_000 ms) ───────────────────────
  // HTTP request timeout for fetching the JWKS endpoint.
  timeoutDuration: 5_000,

  // ─── headers (optional) ────────────────────────────────────────
  // Custom headers for JWKS fetch (e.g., auth for private endpoints).
  // Typically not needed for standard /.well-known/jwks.json
});
```

### Key Rotation Handling

```
KEY ROTATION SCENARIO:

  Time T+0: IdP generates new key pair (kid=key-2)
  Time T+0: IdP adds key-2 to JWKS endpoint alongside key-1
  Time T+0: IdP starts signing new tokens with key-2

  ┌──────────────────────────────────────────────────────────────┐
  │  MCP Server Cache State:                                     │
  │                                                              │
  │  T+0: cache = { kid=key-1 }                                  │
  │  T+1: Token with kid=key-2 arrives                           │
  │        → cache miss on kid=key-2                             │
  │        → jose refetches JWKS endpoint                        │
  │        → cache = { kid=key-1, kid=key-2 }                    │
  │        → verify with key-2 succeeds                          │
  │                                                              │
  │  T+30d: IdP removes key-1 from JWKS (rotation complete)     │
  │  T+30d+10m: cache refreshes → cache = { kid=key-2 }         │
  │  T+30d+10m: Old tokens with kid=key-1 → JWKSNoMatchingKey   │
  │             → These tokens should already be expired anyway  │
  └──────────────────────────────────────────────────────────────┘
```

### Self-Issued JWKS Endpoint (Mode B)

For MVP where the MCP server is its own identity provider, it must serve its own JWKS:

```typescript
// src/auth/jwks.controller.ts

import { Controller, Get } from '@nestjs/common';
import { Public } from './decorators/public.decorator';
import { TokenService } from './token.service';

@Controller('.well-known')
export class JwksController {
  constructor(private readonly tokenService: TokenService) {}

  @Public()
  @Get('jwks.json')
  getJwks() {
    return this.tokenService.getPublicJwks();
  }
}
```

### Fallback Strategy When JWKS Is Down

```
JWKS UNAVAILABILITY HANDLING:

  ┌──────────────────────────────────────────────────┐
  │  JWKS Fetch Attempt                              │
  │                                                  │
  │  Success:                                        │
  │  └─ Cache keys, reset cooldown timer             │
  │                                                  │
  │  Failure (network error, 5xx, timeout):          │
  │  ├─ IF cached keys exist:                        │
  │  │   └─ Use cached keys (stale-while-revalidate) │
  │  │      Tokens with known kids still verify.     │
  │  │      Unknown kids fail (acceptable).          │
  │  │                                               │
  │  └─ IF no cached keys:                           │
  │      └─ Reject ALL tokens                        │
  │         Log ERROR: "JWKS endpoint unreachable     │
  │         and no cached keys available"             │
  │         Return 503 (Service Unavailable)          │
  │         NOT 401 — this is a server issue,         │
  │         not a client auth issue.                  │
  └──────────────────────────────────────────────────┘
```

---

## 7. Access Token & Refresh Token Architecture

### Token Pair Design

```
TOKEN ARCHITECTURE:

  ┌─────────────────────────────────────────────────────────────────┐
  │                     ACCESS TOKEN (JWT)                          │
  │                                                                 │
  │  Format:   JWT, signed with RS256                               │
  │  TTL:      15 minutes (900 seconds, configurable)               │
  │  Storage:  Client-side (memory or localStorage in SPA)          │
  │  Sent as:  Authorization: Bearer <token>                        │
  │  Content:  Stateless claims — no database lookup per request    │
  │                                                                 │
  │  Payload:                                                       │
  │  {                                                              │
  │    "iss": "https://mcp.example.com/",                           │
  │    "aud": "mcp-runtime",                                        │
  │    "sub": "550e8400-e29b-41d4-a716-446655440000",  // userId    │
  │    "org_id": "660e8400-e29b-41d4-a716-446655440001", // orgId   │
  │    "role": "ADMIN",                                             │
  │    "sid": "770e8400-e29b-41d4-a716-446655440002",  // sessionId │
  │    "email": "user@example.com",                                 │
  │    "iat": 1698307200,                                           │
  │    "exp": 1698308100      // iat + 900 seconds                  │
  │  }                                                              │
  └─────────────────────────────────────────────────────────────────┘

  ┌─────────────────────────────────────────────────────────────────┐
  │                    REFRESH TOKEN (Opaque)                       │
  │                                                                 │
  │  Format:   Random 64-byte hex string (NOT a JWT)                │
  │  TTL:      7 days (configurable)                                │
  │  Storage:  HttpOnly Secure cookie (server-managed)              │
  │  Sent as:  Cookie: __mcp_refresh=<token>                        │
  │  Content:  Opaque — requires database lookup to validate        │
  │                                                                 │
  │  Database record (Session table):                               │
  │  {                                                              │
  │    id: "session-uuid",                                          │
  │    userId: "user-uuid",                                         │
  │    refreshTokenHash: "sha256(token)",  // NEVER store raw token │
  │    deviceFingerprint: "hash-of-device-attrs",                   │
  │    ipAddress: "192.168.1.x",                                    │
  │    userAgent: "Mozilla/5.0 ...",                                │
  │    expiresAt: "2026-11-01T00:00:00Z",  // iat + 7 days         │
  │    revokedAt: null,                    // set on logout         │
  │    createdAt: "2026-10-25T00:00:00Z"                            │
  │  }                                                              │
  └─────────────────────────────────────────────────────────────────┘
```

### Token Service: `src/auth/token.service.ts`

```typescript
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  exportJWK,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  SignJWT,
  type JWK,
  type KeyLike,
} from 'jose';
import { randomBytes, createHash } from 'node:crypto';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
}

export interface AccessTokenPayload {
  sub: string;       // userId
  org_id: string;    // organizationId
  role: string;      // OWNER | ADMIN | MEMBER | VIEWER
  sid: string;       // sessionId
  email: string;
}

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  private privateKey: KeyLike | null = null;
  private publicKey: KeyLike | null = null;
  private publicJwk: JWK | null = null;
  private keyId: string = 'mcp-key-1';

  private readonly issuer: string;
  private readonly audience: string;
  private readonly accessTokenTtlSeconds: number;
  private readonly refreshTokenTtlDays: number;

  constructor(private readonly config: ConfigService) {
    this.issuer = this.config.getOrThrow<string>('auth.jwtIssuer');
    this.audience = this.config.getOrThrow<string>('auth.jwtAudience');
    this.accessTokenTtlSeconds = this.config.get<number>('auth.accessTokenTtlSeconds', 900);
    this.refreshTokenTtlDays = this.config.get<number>('auth.refreshTokenTtlDays', 7);
  }

  async onModuleInit(): Promise<void> {
    const privateKeyPem = this.config.get<string>('auth.privateKeyPem');
    const publicKeyPem = this.config.get<string>('auth.publicKeyPem');

    if (privateKeyPem && publicKeyPem) {
      this.privateKey = await importPKCS8(privateKeyPem, 'RS256');
      this.publicKey = await importSPKI(publicKeyPem, 'RS256');
      this.logger.log('Loaded RS256 key pair from environment');
    } else {
      // Development mode: generate ephemeral key pair
      const nodeEnv = this.config.get<string>('app.nodeEnv');
      if (nodeEnv === 'production') {
        throw new Error(
          'Production requires JWT_PRIVATE_KEY_PEM and JWT_PUBLIC_KEY_PEM',
        );
      }
      const { privateKey, publicKey } = await generateKeyPair('RS256', {
        modulusLength: 2048,
      });
      this.privateKey = privateKey;
      this.publicKey = publicKey;
      this.logger.warn('Generated ephemeral RS256 key pair (development only)');
    }

    this.publicJwk = await exportJWK(this.publicKey!);
    this.publicJwk.kid = this.keyId;
    this.publicJwk.use = 'sig';
    this.publicJwk.alg = 'RS256';
  }

  /**
   * Sign an access token JWT with the configured RS256 private key.
   */
  async signAccessToken(payload: AccessTokenPayload): Promise<string> {
    if (!this.privateKey) {
      throw new Error('Token signing key not initialized');
    }

    const now = Math.floor(Date.now() / 1000);

    return new SignJWT({
      org_id: payload.org_id,
      role: payload.role,
      sid: payload.sid,
      email: payload.email,
    })
      .setProtectedHeader({ alg: 'RS256', kid: this.keyId })
      .setSubject(payload.sub)
      .setIssuer(this.issuer)
      .setAudience(this.audience)
      .setIssuedAt(now)
      .setExpirationTime(now + this.accessTokenTtlSeconds)
      .sign(this.privateKey);
  }

  /**
   * Generate a cryptographically random opaque refresh token.
   * Returns the raw token (for the client) and its SHA-256 hash (for storage).
   */
  generateRefreshToken(): { raw: string; hash: string } {
    const raw = randomBytes(64).toString('hex');
    const hash = createHash('sha256').update(raw).digest('hex');
    return { raw, hash };
  }

  /**
   * Hash a refresh token for comparison.
   */
  hashRefreshToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Generate a complete token pair (access + refresh).
   */
  async generateTokenPair(payload: AccessTokenPayload): Promise<TokenPair> {
    const accessToken = await this.signAccessToken(payload);
    const { raw: refreshToken, hash: _refreshTokenHash } = this.generateRefreshToken();

    const now = new Date();
    const accessTokenExpiresAt = new Date(now.getTime() + this.accessTokenTtlSeconds * 1000);
    const refreshTokenExpiresAt = new Date(
      now.getTime() + this.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );

    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt,
      refreshTokenExpiresAt,
    };
  }

  /**
   * Return the public JWKS for the /.well-known/jwks.json endpoint.
   * Only the public key components are included.
   */
  getPublicJwks(): { keys: JWK[] } {
    if (!this.publicJwk) {
      return { keys: [] };
    }
    return { keys: [this.publicJwk] };
  }

  get refreshTokenTtlMs(): number {
    return this.refreshTokenTtlDays * 24 * 60 * 60 * 1000;
  }
}
```

### Cookie Configuration for Refresh Tokens

```typescript
// Used by AuthService when setting the refresh token cookie

export const REFRESH_TOKEN_COOKIE_NAME = '__mcp_refresh';

export function refreshTokenCookieOptions(
  ttlMs: number,
  isProduction: boolean,
): {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'strict' | 'lax' | 'none';
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,           // Not accessible via JavaScript
    secure: isProduction,     // HTTPS only in production
    sameSite: 'strict',       // No cross-site sending
    path: '/auth/refresh',    // Only sent to the refresh endpoint
    maxAge: ttlMs,            // Cookie expires with the refresh token
  };
}

// Usage in AuthService:
// response.cookie(
//   REFRESH_TOKEN_COOKIE_NAME,
//   refreshToken,
//   refreshTokenCookieOptions(tokenService.refreshTokenTtlMs, isProduction),
// );
```

### Why Opaque Refresh Tokens (Not JWTs)

```
DECISION: Refresh tokens are opaque random strings, NOT JWTs.

Reasons:
1. REVOCABILITY — JWTs can't be revoked until expiry. Opaque tokens can be
   revoked instantly by deleting/flagging the Session record.

2. SERVER-SIDE ONLY — Refresh tokens are sent as HttpOnly cookies to a single
   endpoint (/auth/refresh). They never need to be decoded client-side.

3. SMALLER — 128 chars (64 bytes hex) vs ~800+ chars for a JWT.
   Cookie size matters.

4. NO CLAIMS LEAK — If a refresh token is stolen, the attacker gets an opaque
   string. A JWT refresh token would leak userId, orgId, role.

5. TOKEN ROTATION — When a refresh token is used, a new one is issued and the
   old one is invalidated. This is simpler with opaque tokens + DB lookup.
```

---

## 8. RequestTokenGuard Upgrade

### Current Guard (to be replaced)

```typescript
// CURRENT: src/auth/request-token.guard.ts
// This guard does:
//   1. Skip /health/ routes
//   2. Check Authorization header exists and matches Bearer pattern
//   3. return true (always passes)
//
// It does NOT:
//   - Verify JWT signature
//   - Decode JWT claims
//   - Attach user to request
//   - Support @Public() decorator
//   - Handle token expiration

@Injectable()
export class RequestTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.path.startsWith('/health/')) return true;
    request.headers.authorization = getRequestAuthorization(request);
    return true;
  }
}
```

### Upgraded Guard: `src/auth/request-token.guard.ts`

```typescript
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { JwtVerificationService, McpAccessTokenClaims } from './jwt-verification.service';
import { AuthenticatedUser } from './interfaces/authenticated-user.interface';

@Injectable()
export class RequestTokenGuard implements CanActivate {
  private readonly logger = new Logger(RequestTokenGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwtVerificationService: JwtVerificationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // ─── 1. Check @Public() decorator ────────────────────────────
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    // ─── 2. Extract Bearer token ─────────────────────────────────
    const request = context.switchToHttp().getRequest<Request>();
    const authorization = request.header('authorization')?.trim();

    if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) {
      throw new UnauthorizedException('Bearer token is required');
    }

    const token = authorization.replace(/^Bearer\s+/i, '');

    // ─── 3. Verify JWT and extract claims ────────────────────────
    let claims: McpAccessTokenClaims;
    try {
      claims = await this.jwtVerificationService.verify(token);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      this.logger.error('Unexpected error during JWT verification', error);
      throw new UnauthorizedException('Token verification failed');
    }

    // ─── 4. Build AuthenticatedUser and attach to request ────────
    const user: AuthenticatedUser = {
      userId: claims.sub,
      organizationId: claims.org_id,
      role: claims.role,
      sessionId: claims.sid,
      email: claims.email,
    };

    (request as Request & { user: AuthenticatedUser }).user = user;

    return true;
  }
}
```

### Backward Compatibility During Migration

```
MIGRATION STRATEGY — Guard Upgrade:

  ┌─────────────────────────────────────────────────────────┐
  │  Phase 1: Add infrastructure, keep stub behavior         │
  │                                                         │
  │  The guard upgrade happens in Phase 4, AFTER:           │
  │  - ConfigModule is installed (Phase 1)                  │
  │  - Prisma models exist (Phase 2)                        │
  │  - JwtVerificationService is built (Phase 3)            │
  │                                                         │
  │  During Phases 1-3, the old guard stays:                │
  │  - Still checks header shape only                       │
  │  - No JWT verification                                  │
  │  - Existing modules continue working                    │
  │                                                         │
  │  Phase 4: Swap the guard                                │
  │  1. Add @Public() to all routes that need it            │
  │  2. Replace guard implementation                        │
  │  3. Keep management and MCP routes protected throughout     │
  │  4. Enable verification per tested route group as they       │
  │     integrate with the new auth                         │
  └─────────────────────────────────────────────────────────┘
```

---

## 9. User & Session Prisma Models

### New Enums

```prisma
// Add to prisma/schema.prisma

enum UserStatus {
  ACTIVE
  SUSPENDED
  DEACTIVATED
  PENDING_VERIFICATION
}

enum OrganizationStatus {
  ACTIVE
  SUSPENDED
  DEACTIVATED
  PENDING_SETUP
}

enum OrganizationPlan {
  FREE
  STARTER
  PROFESSIONAL
  ENTERPRISE
}

enum MembershipRole {
  OWNER
  ADMIN
  MEMBER
  VIEWER
}

enum MembershipStatus {
  ACTIVE
  INVITED
  SUSPENDED
  REMOVED
}
```

### New Models

```prisma
// ─── User ─────────────────────────────────────────────────────────────
// Represents an individual human who can authenticate and belong to
// one or more organizations. This is the identity table.

model User {
  id                 String             @id @default(uuid()) @db.Uuid
  email              String             @unique
  normalizedEmail    String             @unique @map("normalized_email")
  name               String
  avatarUrl          String?            @map("avatar_url")
  passwordHash       String?            @map("password_hash")
  emailVerified      Boolean            @default(false) @map("email_verified")
  emailVerifiedAt    DateTime?          @map("email_verified_at")
  verificationToken  String?            @map("verification_token")
  verificationExpiry DateTime?          @map("verification_expiry")
  passwordResetToken String?            @map("password_reset_token")
  passwordResetExpiry DateTime?         @map("password_reset_expiry")
  lastLoginAt        DateTime?          @map("last_login_at")
  failedLoginAttempts Int               @default(0) @map("failed_login_attempts")
  lockedUntil        DateTime?          @map("locked_until")
  status             UserStatus         @default(PENDING_VERIFICATION)
  createdAt          DateTime           @default(now()) @map("created_at")
  updatedAt          DateTime           @updatedAt @map("updated_at")

  memberships        Membership[]
  sessions           Session[]
  passwordHistory    PasswordHistory[]

  @@index([normalizedEmail])
  @@index([status])
  @@index([verificationToken])
  @@index([passwordResetToken])
  @@map("users")
}

// ─── Organization ─────────────────────────────────────────────────────
// A tenant in the multi-tenant system. Every resource is owned by an
// organization. Users access organizations through memberships.

model Organization {
  id              String             @id @default(uuid()) @db.Uuid
  name            String
  slug            String             @unique
  logoUrl         String?            @map("logo_url")
  plan            OrganizationPlan   @default(FREE)
  status          OrganizationStatus @default(PENDING_SETUP)
  metadata        Json?              @db.JsonB
  createdAt       DateTime           @default(now()) @map("created_at")
  updatedAt       DateTime           @updatedAt @map("updated_at")

  memberships     Membership[]

  @@index([slug])
  @@index([status])
  @@index([plan])
  @@map("organizations")
}

// ─── Membership ───────────────────────────────────────────────────────
// Junction table between User and Organization. Carries the role.
// A user can belong to multiple organizations with different roles.

model Membership {
  id               String           @id @default(uuid()) @db.Uuid
  userId           String           @map("user_id") @db.Uuid
  organizationId   String           @map("organization_id") @db.Uuid
  role             MembershipRole   @default(MEMBER)
  status           MembershipStatus @default(ACTIVE)
  invitedBy        String?          @map("invited_by") @db.Uuid
  invitedAt        DateTime?        @map("invited_at")
  joinedAt         DateTime?        @map("joined_at")
  createdAt        DateTime         @default(now()) @map("created_at")
  updatedAt        DateTime         @updatedAt @map("updated_at")

  user             User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  organization     Organization     @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([userId, organizationId])
  @@index([organizationId])
  @@index([userId])
  @@index([status])
  @@map("memberships")
}

// ─── Session ──────────────────────────────────────────────────────────
// Represents an authenticated session. Each login creates a new session.
// Refresh tokens are bound to sessions. Revoking a session invalidates
// the refresh token and effectively logs out that device.

model Session {
  id                  String    @id @default(uuid()) @db.Uuid
  userId              String    @map("user_id") @db.Uuid
  refreshTokenHash    String    @map("refresh_token_hash")
  deviceFingerprint   String?   @map("device_fingerprint")
  ipAddress           String?   @map("ip_address")
  userAgent           String?   @map("user_agent")
  lastActiveAt        DateTime  @default(now()) @map("last_active_at")
  expiresAt           DateTime  @map("expires_at")
  revokedAt           DateTime? @map("revoked_at")
  revokedReason       String?   @map("revoked_reason")
  createdAt           DateTime  @default(now()) @map("created_at")

  user                User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([refreshTokenHash])
  @@index([expiresAt])
  @@index([userId, revokedAt])
  @@map("sessions")
}

// ─── PasswordHistory ──────────────────────────────────────────────────
// Stores hashed passwords to prevent reuse. Keeps the last 5.

model PasswordHistory {
  id           String   @id @default(uuid()) @db.Uuid
  userId       String   @map("user_id") @db.Uuid
  passwordHash String   @map("password_hash")
  createdAt    DateTime @default(now()) @map("created_at")

  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, createdAt])
  @@map("password_history")
}
```

### Model Count Impact

```
PRISMA MODEL REGISTRY:

Before this plan:  9 models,  6 enums
After this plan:  14 models, 12 enums (+5 models, +6 enums)

New Models:
  1. User               — identity table
  2. Organization        — tenant table
  3. Membership          — user ↔ org junction with role
  4. Session             — authenticated session with refresh token
  5. PasswordHistory     — password reuse prevention

New Enums:
  1. UserStatus          — ACTIVE, SUSPENDED, DEACTIVATED, PENDING_VERIFICATION
  2. OrganizationStatus  — ACTIVE, SUSPENDED, DEACTIVATED, PENDING_SETUP
  3. OrganizationPlan    — FREE, STARTER, PROFESSIONAL, ENTERPRISE
  4. MembershipRole      — OWNER, ADMIN, MEMBER, VIEWER
  5. MembershipStatus    — ACTIVE, INVITED, SUSPENDED, REMOVED
  6. (reserved slot for future auth enums)

Index Count:
  Before: ~12 indexes
  After:  ~24 indexes (+12)
```

### Migration Script

```bash
# Generate the migration after adding models to schema.prisma
npx prisma migrate dev --name add_auth_models

# This produces:
# prisma/migrations/YYYYMMDDHHMMSS_add_auth_models/migration.sql
#
# The migration SQL will:
# 1. CREATE TYPE "UserStatus" AS ENUM (...)
# 2. CREATE TYPE "OrganizationStatus" AS ENUM (...)
# 3. CREATE TYPE "OrganizationPlan" AS ENUM (...)
# 4. CREATE TYPE "MembershipRole" AS ENUM (...)
# 5. CREATE TYPE "MembershipStatus" AS ENUM (...)
# 6. CREATE TABLE "users" (...)
# 7. CREATE TABLE "organizations" (...)
# 8. CREATE TABLE "memberships" (...)
# 9. CREATE TABLE "sessions" (...)
# 10. CREATE TABLE "password_history" (...)
# 11. CREATE UNIQUE INDEX ... (5 unique indexes)
# 12. CREATE INDEX ... (12 non-unique indexes)
```

---

## 10. Authentication Flow — Sign-In

### Flow Diagram

```
SIGN-IN FLOW:

  Client                          MCP Server                        Database
    │                                │                                │
    │  POST /auth/login              │                                │
    │  { email, password }           │                                │
    │──────────────────────────────►│                                │
    │                                │                                │
    │                                │  1. Rate limit check            │
    │                                │     (in-memory, pre-Redis)      │
    │                                │                                │
    │                                │  2. Normalize email             │
    │                                │     (lowercase, trim)           │
    │                                │                                │
    │                                │  3. Find user by email ────────►│
    │                                │                                │◄─── User record (or null)
    │                                │                                │
    │                                │  4. If not found:               │
    │                                │     - Hash dummy password       │
    │                                │       (timing-safe)             │
    │                                │     - Return 401                │
    │                                │                                │
    │                                │  5. Check account status        │
    │                                │     - SUSPENDED → 403           │
    │                                │     - DEACTIVATED → 401         │
    │                                │     - PENDING → 403             │
    │                                │       "Email not verified"      │
    │                                │                                │
    │                                │  6. Check lockout               │
    │                                │     - lockedUntil > now → 429   │
    │                                │                                │
    │                                │  7. Verify password             │
    │                                │     argon2.verify(hash, input)  │
    │                                │                                │
    │                                │  8. If wrong password:          │
    │                                │     - Increment failedAttempts  │
    │                                │     - If >= 5: lock for 15 min  │
    │                                │     - Return 401                │
    │                                │                                │
    │                                │  9. Password correct!           │
    │                                │     - Reset failedAttempts      │
    │                                │     - Update lastLoginAt        │
    │                                │                                │
    │                                │  10. Find default membership ──►│
    │                                │      (first active org)        │◄─── Membership + Org
    │                                │                                │
    │                                │  11. Generate token pair        │
    │                                │      - signAccessToken(claims)  │
    │                                │      - generateRefreshToken()   │
    │                                │                                │
    │                                │  12. Create Session record ────►│
    │                                │      (with hashed refresh)     │◄─── Session created
    │                                │                                │
    │  200 OK                        │                                │
    │  {                             │                                │
    │    accessToken: "eyJ...",      │                                │
    │    expiresAt: "2026-...",      │                                │
    │    user: { id, name, email },  │                                │
    │    organization: { id, name }  │                                │
    │  }                             │                                │
    │  Set-Cookie: __mcp_refresh=... │                                │
    │◄──────────────────────────────│                                │
    │                                │                                │
```

### Auth Service Implementation: `src/auth/auth.service.ts`

```typescript
import {
  Injectable,
  Logger,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service';
import { TokenService, type AccessTokenPayload, type TokenPair } from './token.service';
import { PasswordService } from '../users/password.service';
import { SessionService } from '../session/session.service';
import { type AuthenticatedUser } from './interfaces/authenticated-user.interface';
import { type MembershipRole } from '@prisma/client';

export interface LoginResult {
  accessToken: string;
  expiresAt: Date;
  user: { id: string; name: string; email: string };
  organization: { id: string; name: string; slug: string; role: MembershipRole };
}

export interface RegisterResult {
  user: { id: string; name: string; email: string };
  message: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    private readonly passwordService: PasswordService,
    private readonly sessionService: SessionService,
    private readonly config: ConfigService,
  ) {}

  async login(
    email: string,
    password: string,
    meta: { ipAddress: string; userAgent: string },
  ): Promise<{ loginResult: LoginResult; refreshToken: string }> {
    const normalizedEmail = this.normalizeEmail(email);

    // ─── Find user ─────────────────────────────────────────────
    const user = await this.prisma.user.findUnique({
      where: { normalizedEmail },
      include: {
        memberships: {
          where: { status: 'ACTIVE' },
          include: { organization: true },
          take: 1,
          orderBy: { joinedAt: 'asc' },
        },
      },
    });

    // Timing-safe: always hash even when user not found
    if (!user || !user.passwordHash) {
      await this.passwordService.dummyVerify();
      throw new UnauthorizedException('Invalid email or password');
    }

    // ─── Check account status ──────────────────────────────────
    if (user.status === 'SUSPENDED') {
      throw new ForbiddenException('Account suspended. Contact support.');
    }
    if (user.status === 'DEACTIVATED') {
      throw new UnauthorizedException('Invalid email or password');
    }
    if (user.status === 'PENDING_VERIFICATION') {
      throw new ForbiddenException('Please verify your email before logging in');
    }

    // ─── Check lockout ─────────────────────────────────────────
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutesLeft = Math.ceil(
        (user.lockedUntil.getTime() - Date.now()) / 60_000,
      );
      throw new UnauthorizedException(
        `Account temporarily locked. Try again in ${minutesLeft} minutes.`,
      );
    }

    // ─── Verify password ───────────────────────────────────────
    const isValid = await this.passwordService.verify(user.passwordHash, password);

    if (!isValid) {
      const newAttempts = user.failedLoginAttempts + 1;
      const lockUntil = newAttempts >= 5
        ? new Date(Date.now() + 15 * 60 * 1000) // 15 minutes
        : null;

      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: newAttempts,
          lockedUntil: lockUntil,
        },
      });

      throw new UnauthorizedException('Invalid email or password');
    }

    // ─── Login success ─────────────────────────────────────────
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
    });

    // ─── Get default organization ──────────────────────────────
    const membership = user.memberships[0];
    if (!membership) {
      throw new ForbiddenException('No active organization membership');
    }

    // ─── Generate tokens ───────────────────────────────────────
    const tokenPayload: AccessTokenPayload = {
      sub: user.id,
      org_id: membership.organizationId,
      role: membership.role,
      sid: '', // will be set after session creation
      email: user.email,
    };

    const tokenPair = await this.tokenService.generateTokenPair(tokenPayload);

    // ─── Create session ────────────────────────────────────────
    const session = await this.sessionService.create({
      userId: user.id,
      refreshTokenHash: this.tokenService.hashRefreshToken(tokenPair.refreshToken),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt: tokenPair.refreshTokenExpiresAt,
    });

    // Re-sign the access token with the actual session ID
    tokenPayload.sid = session.id;
    const accessToken = await this.tokenService.signAccessToken(tokenPayload);

    return {
      loginResult: {
        accessToken,
        expiresAt: tokenPair.accessTokenExpiresAt,
        user: { id: user.id, name: user.name, email: user.email },
        organization: {
          id: membership.organizationId,
          name: membership.organization.name,
          slug: membership.organization.slug,
          role: membership.role,
        },
      },
      refreshToken: tokenPair.refreshToken,
    };
  }

  async register(
    email: string,
    password: string,
    name: string,
  ): Promise<RegisterResult> {
    const normalizedEmail = this.normalizeEmail(email);

    // Check for existing user
    const existing = await this.prisma.user.findUnique({
      where: { normalizedEmail },
    });

    if (existing) {
      // Don't reveal whether email exists — return generic message
      // but log for monitoring
      this.logger.warn(`Registration attempt for existing email: ${normalizedEmail}`);
      return {
        user: { id: 'redacted', name, email },
        message: 'If this email is not already registered, a verification email has been sent.',
      };
    }

    // Validate password strength
    this.passwordService.validateStrength(password);

    const passwordHash = await this.passwordService.hash(password);
    const verificationToken = this.generateSecureToken();

    const user = await this.prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          email,
          normalizedEmail,
          name,
          passwordHash,
          status: 'PENDING_VERIFICATION',
          verificationToken: this.hashToken(verificationToken),
          verificationExpiry: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
        },
      });

      // Create default organization
      const orgSlug = this.generateOrgSlug(name);
      const org = await tx.organization.create({
        data: {
          name: `${name}'s Organization`,
          slug: orgSlug,
          status: 'PENDING_SETUP',
          plan: 'FREE',
        },
      });

      // Create owner membership
      await tx.membership.create({
        data: {
          userId: newUser.id,
          organizationId: org.id,
          role: 'OWNER',
          status: 'ACTIVE',
          joinedAt: new Date(),
        },
      });

      // Store initial password in history
      await tx.passwordHistory.create({
        data: {
          userId: newUser.id,
          passwordHash,
        },
      });

      return newUser;
    });

    // TODO: Send verification email (Email/Notification plan not yet implemented)
    // For now, log the verification URL
    this.logger.log(
      `Verification token for ${email}: ${verificationToken}`,
    );

    return {
      user: { id: user.id, name: user.name, email: user.email },
      message: 'If this email is not already registered, a verification email has been sent.',
    };
  }

  private normalizeEmail(email: string): string {
    return email.toLowerCase().trim();
  }

  private generateSecureToken(): string {
    const { randomBytes } = require('node:crypto');
    return randomBytes(32).toString('hex');
  }

  private hashToken(token: string): string {
    const { createHash } = require('node:crypto');
    return createHash('sha256').update(token).digest('hex');
  }

  private generateOrgSlug(name: string): string {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50);
    const suffix = Math.random().toString(36).slice(2, 8);
    return `${base}-${suffix}`;
  }
}
```

---

## 11. Authentication Flow — Token Refresh

### Flow Diagram

```
TOKEN REFRESH FLOW:

  Client                        MCP Server                         Database
    │                              │                                  │
    │  POST /auth/refresh          │                                  │
    │  Cookie: __mcp_refresh=abc.. │                                  │
    │────────────────────────────►│                                  │
    │                              │                                  │
    │                              │  1. Extract refresh token         │
    │                              │     from cookie                   │
    │                              │                                  │
    │                              │  2. Hash the token               │
    │                              │     sha256(rawToken)              │
    │                              │                                  │
    │                              │  3. Find session by hash ────────►│
    │                              │                                  │◄── Session + User
    │                              │                                  │     + Membership
    │                              │                                  │
    │                              │  4. Validate session:             │
    │                              │     ├─ exists? (not found → 401)  │
    │                              │     ├─ revokedAt null? (→ 401*)   │
    │                              │     └─ expiresAt > now? (→ 401)   │
    │                              │                                  │
    │                              │  * If revoked session used:       │
    │                              │    SECURITY ALERT — token reuse!  │
    │                              │    Revoke ALL user sessions ──────►│
    │                              │    Return 401                    │◄── All sessions revoked
    │                              │                                  │
    │                              │  5. Generate new token pair       │
    │                              │     - new access token            │
    │                              │     - new refresh token           │
    │                              │                                  │
    │                              │  6. Rotate refresh token          │
    │                              │     - Update session with         │
    │                              │       new hash ──────────────────►│
    │                              │     - Update expiresAt           │◄── Session updated
    │                              │                                  │
    │  200 OK                      │                                  │
    │  { accessToken, expiresAt }  │                                  │
    │  Set-Cookie: __mcp_refresh=  │                                  │
    │    (new refresh token)       │                                  │
    │◄────────────────────────────│                                  │
```

### Refresh Token Reuse Detection

```
SECURITY: REFRESH TOKEN REUSE ATTACK DETECTION

  Normal Flow:
  ┌──────┐  refresh_v1  ┌────────┐  rotate  ┌──────────┐
  │Client│─────────────►│ Server │─────────►│Session DB│
  └──────┘              └────────┘          └──────────┘
                         returns refresh_v2
                         invalidates refresh_v1

  Attack Scenario — Stolen Token Reuse:
  ┌──────────┐  refresh_v1 (stolen)  ┌────────┐
  │ Attacker │──────────────────────►│ Server │
  └──────────┘                       └────┬───┘
                                          │
                    Session stores hash of refresh_v2 (not v1).
                    refresh_v1 hash does NOT match current session.
                    But refresh_v1 hash DID match at some point.
                                          │
                    ┌─────────────────────▼──────────────────────┐
                    │  DETECTION LOGIC:                           │
                    │                                            │
                    │  1. Hash(refresh_v1) != session.hash → ✗   │
                    │  2. But a session DID exist for this user  │
                    │     with a different hash → token was       │
                    │     rotated, meaning v1 was already used   │
                    │                                            │
                    │  ACTION:                                   │
                    │  ├─ Revoke ALL sessions for this user      │
                    │  ├─ Log security event                     │
                    │  ├─ (Future: send alert notification)      │
                    │  └─ Return 401                             │
                    └────────────────────────────────────────────┘
```

### Implementation: Token Refresh in AuthService

```typescript
// Added to AuthService

async refreshTokens(
  rawRefreshToken: string,
  meta: { ipAddress: string; userAgent: string },
): Promise<{ loginResult: LoginResult; refreshToken: string }> {
  const tokenHash = this.tokenService.hashRefreshToken(rawRefreshToken);

  // Find session by refresh token hash
  const session = await this.prisma.session.findFirst({
    where: { refreshTokenHash: tokenHash },
    include: {
      user: {
        include: {
          memberships: {
            where: { status: 'ACTIVE' },
            include: { organization: true },
            take: 1,
            orderBy: { joinedAt: 'asc' },
          },
        },
      },
    },
  });

  if (!session) {
    // Check if this token hash was previously used (reuse detection)
    // In a production system, you'd check an audit log or a revoked-tokens table
    this.logger.warn('Refresh token not found — possible token reuse attack');
    throw new UnauthorizedException('Invalid refresh token');
  }

  // Check if session is revoked (token reuse attack)
  if (session.revokedAt) {
    // SECURITY: Token reuse detected! Revoke ALL sessions for this user.
    this.logger.error(
      `Refresh token reuse detected for user ${session.userId}. ` +
      `Revoking all sessions.`,
    );
    await this.sessionService.revokeAllForUser(
      session.userId,
      'Token reuse detected — security precaution',
    );
    throw new UnauthorizedException('Session revoked due to security concern');
  }

  // Check expiry
  if (session.expiresAt < new Date()) {
    throw new UnauthorizedException('Refresh token expired');
  }

  // Check user status
  if (session.user.status !== 'ACTIVE') {
    await this.sessionService.revoke(session.id, 'User account not active');
    throw new UnauthorizedException('Account not active');
  }

  const membership = session.user.memberships[0];
  if (!membership) {
    throw new ForbiddenException('No active organization membership');
  }

  // ─── Rotate refresh token ───────────────────────────────────
  const newTokenPair = await this.tokenService.generateTokenPair({
    sub: session.userId,
    org_id: membership.organizationId,
    role: membership.role,
    sid: session.id,
    email: session.user.email,
  });

  const newRefreshHash = this.tokenService.hashRefreshToken(
    newTokenPair.refreshToken,
  );

  // Atomically update session with new refresh token hash
  await this.prisma.session.update({
    where: { id: session.id },
    data: {
      refreshTokenHash: newRefreshHash,
      lastActiveAt: new Date(),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt: newTokenPair.refreshTokenExpiresAt,
    },
  });

  return {
    loginResult: {
      accessToken: newTokenPair.accessToken,
      expiresAt: newTokenPair.accessTokenExpiresAt,
      user: {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      },
      organization: {
        id: membership.organizationId,
        name: membership.organization.name,
        slug: membership.organization.slug,
        role: membership.role,
      },
    },
    refreshToken: newTokenPair.refreshToken,
  };
}
```

---

## 12. Authentication Flow — Sign-Out

### Flow Diagram

```
SINGLE SESSION LOGOUT:

  POST /auth/logout
  Authorization: Bearer <accessToken>
  Cookie: __mcp_refresh=<token>

  1. Extract session ID from access token claims (sid)
  2. Revoke session: SET revoked_at = NOW(), revoked_reason = 'user_logout'
  3. Clear refresh cookie: Set-Cookie: __mcp_refresh=; Max-Age=0
  4. Return 200 { message: "Logged out successfully" }


ALL-DEVICE LOGOUT:

  POST /auth/logout-all
  Authorization: Bearer <accessToken>

  1. Extract user ID from access token claims (sub)
  2. Revoke ALL sessions for user:
     UPDATE sessions SET revoked_at = NOW(), revoked_reason = 'user_logout_all'
     WHERE user_id = :userId AND revoked_at IS NULL
  3. Clear refresh cookie
  4. Return 200 { message: "Logged out from all devices", sessionsRevoked: N }
```

### Implementation

```typescript
// Added to AuthService

async logout(user: AuthenticatedUser): Promise<void> {
  await this.sessionService.revoke(user.sessionId, 'user_logout');
}

async logoutAll(user: AuthenticatedUser): Promise<number> {
  return this.sessionService.revokeAllForUser(user.userId, 'user_logout_all');
}
```

### Session Service: `src/session/session.service.ts`

```typescript
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { type Session } from '@prisma/client';

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(data: {
    userId: string;
    refreshTokenHash: string;
    ipAddress?: string;
    userAgent?: string;
    deviceFingerprint?: string;
    expiresAt: Date;
  }): Promise<Session> {
    return this.prisma.session.create({ data });
  }

  async findByRefreshTokenHash(hash: string): Promise<Session | null> {
    return this.prisma.session.findFirst({
      where: { refreshTokenHash: hash },
    });
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    await this.prisma.session.update({
      where: { id: sessionId },
      data: {
        revokedAt: new Date(),
        revokedReason: reason,
      },
    });
    this.logger.log(`Session ${sessionId} revoked: ${reason}`);
  }

  async revokeAllForUser(userId: string, reason: string): Promise<number> {
    const result = await this.prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
        revokedReason: reason,
      },
    });
    this.logger.log(
      `Revoked ${result.count} sessions for user ${userId}: ${reason}`,
    );
    return result.count;
  }

  async getActiveSessionsForUser(userId: string): Promise<Session[]> {
    return this.prisma.session.findMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { lastActiveAt: 'desc' },
    });
  }

  async cleanupExpiredSessions(): Promise<number> {
    const result = await this.prisma.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: new Date() } },
          {
            revokedAt: {
              lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), // 30 days ago
            },
          },
        ],
      },
    });
    this.logger.log(`Cleaned up ${result.count} expired/revoked sessions`);
    return result.count;
  }
}
```

---

## 13. Authentication Flow — Password Reset

### Flow Diagram

```
PASSWORD RESET FLOW:

  Step 1: Request Reset

  Client                              Server                          Database
    │                                    │                              │
    │  POST /auth/forgot-password        │                              │
    │  { email: "user@example.com" }     │                              │
    │──────────────────────────────────►│                              │
    │                                    │                              │
    │                                    │  Find user by email ─────────►│
    │                                    │                              │◄── User or null
    │                                    │                              │
    │                                    │  Generate reset token         │
    │                                    │  (32 bytes random hex)       │
    │                                    │                              │
    │                                    │  Store hashed token ─────────►│
    │                                    │  + expiry (1 hour)           │◄── Updated
    │                                    │                              │
    │                                    │  Send email (or log in dev)  │
    │                                    │  with link:                  │
    │                                    │  /reset-password?token=abc.. │
    │                                    │                              │
    │  200 { message: "If registered,    │                              │
    │    a reset link was sent" }        │                              │
    │◄──────────────────────────────────│                              │
    │                                    │                              │
    │  NOTE: Same response whether user  │                              │
    │  exists or not (prevents enum)     │                              │


  Step 2: Complete Reset

  Client                              Server                          Database
    │                                    │                              │
    │  POST /auth/reset-password         │                              │
    │  { token, newPassword }            │                              │
    │──────────────────────────────────►│                              │
    │                                    │                              │
    │                                    │  Hash token                  │
    │                                    │  Find user by hashed token ──►│
    │                                    │                              │◄── User or null
    │                                    │                              │
    │                                    │  Validate:                    │
    │                                    │  ├─ token matches?            │
    │                                    │  ├─ not expired?              │
    │                                    │  └─ password not reused?      │
    │                                    │                              │
    │                                    │  Update password ────────────►│
    │                                    │  Clear reset token           │◄── Updated
    │                                    │  Add to password history     │
    │                                    │  Revoke ALL sessions         │
    │                                    │                              │
    │  200 { message: "Password reset    │                              │
    │    successful. Please log in." }   │                              │
    │◄──────────────────────────────────│                              │
```

### Implementation

```typescript
// Added to AuthService

async forgotPassword(email: string): Promise<void> {
  const normalizedEmail = this.normalizeEmail(email);
  const user = await this.prisma.user.findUnique({
    where: { normalizedEmail },
  });

  // Always return success (prevents email enumeration)
  if (!user) {
    this.logger.debug(`Password reset requested for unknown email: ${normalizedEmail}`);
    return;
  }

  if (user.status === 'DEACTIVATED') {
    return; // Don't send reset for deactivated accounts
  }

  const resetToken = this.generateSecureToken();
  const resetTokenHash = this.hashToken(resetToken);

  await this.prisma.user.update({
    where: { id: user.id },
    data: {
      passwordResetToken: resetTokenHash,
      passwordResetExpiry: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
    },
  });

  // TODO: Send reset email via EmailService (not yet implemented)
  // For now, log the token in development
  this.logger.log(
    `Password reset token for ${email}: ${resetToken}`,
  );
}

async resetPassword(token: string, newPassword: string): Promise<void> {
  const tokenHash = this.hashToken(token);

  const user = await this.prisma.user.findFirst({
    where: {
      passwordResetToken: tokenHash,
      passwordResetExpiry: { gt: new Date() },
    },
    include: {
      passwordHistory: {
        orderBy: { createdAt: 'desc' },
        take: 5,
      },
    },
  });

  if (!user) {
    throw new UnauthorizedException('Invalid or expired reset token');
  }

  // Validate password strength
  this.passwordService.validateStrength(newPassword);

  // Check password history (prevent reuse of last 5)
  for (const entry of user.passwordHistory) {
    const isReused = await this.passwordService.verify(entry.passwordHash, newPassword);
    if (isReused) {
      throw new ConflictException(
        'Cannot reuse any of your last 5 passwords',
      );
    }
  }

  const newPasswordHash = await this.passwordService.hash(newPassword);

  await this.prisma.$transaction(async (tx) => {
    // Update password and clear reset token
    await tx.user.update({
      where: { id: user.id },
      data: {
        passwordHash: newPasswordHash,
        passwordResetToken: null,
        passwordResetExpiry: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });

    // Add to password history
    await tx.passwordHistory.create({
      data: {
        userId: user.id,
        passwordHash: newPasswordHash,
      },
    });

    // Trim password history to last 5
    const allHistory = await tx.passwordHistory.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      skip: 5,
    });
    if (allHistory.length > 0) {
      await tx.passwordHistory.deleteMany({
        where: { id: { in: allHistory.map((h) => h.id) } },
      });
    }

    // Revoke all sessions (force re-login with new password)
    await tx.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: {
        revokedAt: new Date(),
        revokedReason: 'password_reset',
      },
    });
  });
}
```

---

## 14. Authentication Flow — Email Verification

### Flow Diagram

```
EMAIL VERIFICATION FLOW:

  Step 1: Registration sends verification email (see Section 10)

  Step 2: User clicks verification link

  Client                              Server                          Database
    │                                    │                              │
    │  POST /auth/verify-email           │                              │
    │  { token: "abc123..." }            │                              │
    │──────────────────────────────────►│                              │
    │                                    │                              │
    │                                    │  Hash token                  │
    │                                    │  Find user by hashed token ──►│
    │                                    │                              │◄── User or null
    │                                    │                              │
    │                                    │  Validate:                    │
    │                                    │  ├─ token matches?            │
    │                                    │  └─ not expired? (24h)        │
    │                                    │                              │
    │                                    │  Activate account ───────────►│
    │                                    │  ├─ status → ACTIVE          │◄── Updated
    │                                    │  ├─ emailVerified → true     │
    │                                    │  ├─ emailVerifiedAt → now    │
    │                                    │  └─ clear verification token │
    │                                    │                              │
    │  200 { message: "Email verified.   │                              │
    │    You can now log in." }          │                              │
    │◄──────────────────────────────────│                              │


  Resend Verification:

  POST /auth/resend-verification
  { email: "user@example.com" }

  Rate limited: 3 per hour per email
  Only works for PENDING_VERIFICATION status
  Generates new token, invalidates old one
```

### Implementation

```typescript
// Added to AuthService

async verifyEmail(token: string): Promise<void> {
  const tokenHash = this.hashToken(token);

  const user = await this.prisma.user.findFirst({
    where: {
      verificationToken: tokenHash,
      verificationExpiry: { gt: new Date() },
      status: 'PENDING_VERIFICATION',
    },
  });

  if (!user) {
    throw new UnauthorizedException('Invalid or expired verification token');
  }

  await this.prisma.user.update({
    where: { id: user.id },
    data: {
      status: 'ACTIVE',
      emailVerified: true,
      emailVerifiedAt: new Date(),
      verificationToken: null,
      verificationExpiry: null,
    },
  });

  // Also activate the organization if it's PENDING_SETUP
  const membership = await this.prisma.membership.findFirst({
    where: { userId: user.id, role: 'OWNER', status: 'ACTIVE' },
  });
  if (membership) {
    await this.prisma.organization.update({
      where: { id: membership.organizationId },
      data: { status: 'ACTIVE' },
    });
  }
}

async resendVerification(email: string): Promise<void> {
  const normalizedEmail = this.normalizeEmail(email);
  const user = await this.prisma.user.findUnique({
    where: { normalizedEmail },
  });

  if (!user || user.status !== 'PENDING_VERIFICATION') {
    return; // Don't reveal whether email exists
  }

  const verificationToken = this.generateSecureToken();

  await this.prisma.user.update({
    where: { id: user.id },
    data: {
      verificationToken: this.hashToken(verificationToken),
      verificationExpiry: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  });

  // TODO: Send email
  this.logger.log(`Resend verification token for ${email}: ${verificationToken}`);
}
```

---

## 15. Request User Extraction

### AuthenticatedUser Interface

```typescript
// src/auth/interfaces/authenticated-user.interface.ts

export interface AuthenticatedUser {
  /** User UUID from JWT sub claim */
  userId: string;

  /** Organization UUID from JWT org_id claim */
  organizationId: string;

  /** Role within the organization from JWT role claim */
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

  /** Session UUID from JWT sid claim */
  sessionId: string;

  /** User email from JWT email claim */
  email: string;
}
```

### @CurrentUser() Decorator

```typescript
// src/auth/decorators/current-user.decorator.ts

import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { type AuthenticatedUser } from '../interfaces/authenticated-user.interface';

export const CurrentUser = createParamDecorator(
  (data: keyof AuthenticatedUser | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;

    if (!user) {
      return undefined;
    }

    // If a specific field is requested, return just that field
    return data ? user[data] : user;
  },
);
```

### Express Request Type Augmentation

```typescript
// src/auth/types/express.d.ts

import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}
```

### Usage in Controllers

```typescript
// Example: ToolsController — how existing controllers adopt the new auth

import { Controller, Post, Body, Get, Param } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

@Controller('tools')
export class ToolsController {
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() createToolDto: CreateToolDto,
  ) {
    // Before: createdBy was a raw string from nowhere
    // After:  createdBy comes from verified JWT claims
    return this.toolsService.create({
      ...createToolDto,
      createdBy: user.userId,
      // organizationId available for future tenant scoping
    });
  }

  @Get()
  findAll(@CurrentUser('organizationId') orgId: string) {
    // Can extract specific fields
    return this.toolsService.findAllForOrg(orgId);
  }
}
```

---

## 16. Public Routes & Guard Bypass

### @Public() Decorator

```typescript
// src/auth/decorators/public.decorator.ts

import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Mark a route or controller as publicly accessible.
 * The RequestTokenGuard will skip JWT verification for these routes.
 *
 * @example
 * @Public()
 * @Get('health')
 * healthCheck() { ... }
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
```

### Routes That Must Be Public

```
PUBLIC ROUTES (no auth required):

  Auth Endpoints:
  ├─ POST   /auth/login              — obviously pre-auth
  ├─ POST   /auth/register           — obviously pre-auth
  ├─ POST   /auth/refresh            — uses cookie, not Bearer token
  ├─ POST   /auth/forgot-password    — pre-auth
  ├─ POST   /auth/reset-password     — uses token from email
  ├─ POST   /auth/verify-email       — uses token from email
  └─ POST   /auth/resend-verification— pre-auth

  Infrastructure Endpoints:
  ├─ GET    /health/*                — Kubernetes probes
  ├─ GET    /metrics                 — Prometheus scraping
  └─ GET    /.well-known/jwks.json   — JWKS endpoint

  MCP Protocol Endpoints (conditional):
  ├─ GET    /mcp/sse                 — SSE connection (auth via query token)
  └─ POST   /mcp/messages            — JSON-RPC (has own auth in message)

  API Documentation:
  ├─ GET    /docs                    — Swagger UI
  └─ GET    /docs/openapi.json       — OpenAPI spec
```

### Guard Reflector Logic (already shown in Section 8)

The key change in `RequestTokenGuard.canActivate()`:

```typescript
const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
  context.getHandler(),  // Check method-level decorator first
  context.getClass(),    // Then check class-level decorator
]);
if (isPublic) {
  return true;
}
```

---

## 17. Middleware Stack for Auth

### Package Installation

```bash
npm install cookie-parser@^1.4.7 helmet@^8.0.0
npm install -D @types/cookie-parser@^1.4.7
```

### Updated `main.ts`

```typescript
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { NextFunction, Request, Response } from 'express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { PrismaService } from './database/prisma.service';
import { httpRequestDurationSeconds, httpRequestsTotal, metricRoute } from './observability/metrics';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    // TODO: Replace with nestjs-pino when Observability plan is implemented
    logger: process.env.NODE_ENV === 'production' ? ['log', 'warn', 'error'] : undefined,
  });

  const config = app.get(ConfigService);
  const port = config.get<number>('app.port', 3005);
  const nodeEnv = config.get<string>('app.nodeEnv', 'development');
  const isProduction = nodeEnv === 'production';

  // ─── Middleware Stack (ORDER MATTERS) ────────────────────────

  // 1. Security headers — first, before any response is sent
  app.use(helmet({
    contentSecurityPolicy: isProduction ? undefined : false, // Disable CSP in dev for Swagger
    crossOriginEmbedderPolicy: false, // Required for Swagger UI
  }));

  // 2. Cookie parser — needed for refresh token cookies
  app.use(cookieParser());

  // 3. Prometheus metrics middleware (inline, already exists)
  app.use((request: Request, response: Response, next: NextFunction) => {
    const startedAt = process.hrtime.bigint();
    response.on('finish', () => {
      const labels = {
        method: request.method,
        route: metricRoute(request),
        status_code: String(response.statusCode),
      };
      httpRequestsTotal.inc(labels);
      httpRequestDurationSeconds.observe(
        labels,
        Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
      );
    });
    next();
  });

  // 4. CorrelationIdMiddleware is registered via AppModule.configure()

  // ─── Shutdown Hooks ──────────────────────────────────────────
  app.enableShutdownHooks();

  // ─── CORS ────────────────────────────────────────────────────
  const configuredOrigins = (config.get<string>('CORS_ORIGINS', '') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.enableCors({
    origin: !isProduction ? true : configuredOrigins,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type', 'Authorization', 'Accept',
      'Mcp-Session-Id', 'Last-Event-ID', 'X-Correlation-Id',
      'X-CSRF-Token',  // NEW: for CSRF protection
    ],
    exposedHeaders: ['Mcp-Session-Id', 'X-Correlation-Id'],
    credentials: true,  // CHANGED: now true for refresh token cookies
    optionsSuccessStatus: 204,
  });

  // ─── Validation ──────────────────────────────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  // ─── Swagger (development only in production) ────────────────
  const openApiConfig = new DocumentBuilder()
    .setTitle('Business MCP Service API')
    .setDescription('Management and operational endpoints for the Business MCP service.')
    .setVersion('0.1.0')
    .addBearerAuth()  // NEW: adds auth to Swagger UI
    .addServer(`http://localhost:${port}`, 'Local development')
    .build();
  const openApiDocument = SwaggerModule.createDocument(app, openApiConfig);
  SwaggerModule.setup('docs', app, openApiDocument, {
    customSiteTitle: 'Business MCP Service API docs',
    jsonDocumentUrl: 'docs/openapi.json',
  });

  // ─── Prisma shutdown ─────────────────────────────────────────
  const prisma = app.get(PrismaService);
  await prisma.enableShutdownHooks(app);

  // ─── Start ───────────────────────────────────────────────────
  await app.listen(port, '0.0.0.0');
  Logger.log(`MCP service listening on port ${port} [${nodeEnv}]`, 'Bootstrap');
}

void bootstrap();
```

### CSRF Protection — Double-Submit Cookie Pattern

```typescript
// src/common/csrf/csrf.middleware.ts

import { Injectable, NestMiddleware, ForbiddenException } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { randomBytes } from 'node:crypto';

const CSRF_COOKIE_NAME = '__mcp_csrf';
const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class CsrfMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    // Safe methods don't need CSRF protection
    if (SAFE_METHODS.has(req.method)) {
      // Set CSRF cookie if not present
      if (!req.cookies?.[CSRF_COOKIE_NAME]) {
        const token = randomBytes(32).toString('hex');
        res.cookie(CSRF_COOKIE_NAME, token, {
          httpOnly: false, // Must be readable by JavaScript
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'strict',
          path: '/',
        });
      }
      return next();
    }

    // Skip CSRF for API routes that use Bearer auth (stateless)
    // CSRF only matters for cookie-authenticated endpoints
    if (req.headers.authorization?.startsWith('Bearer ')) {
      return next();
    }

    // Mutation with cookie auth (refresh endpoint): verify CSRF
    const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
    const headerToken = req.headers[CSRF_HEADER_NAME] as string | undefined;

    if (!cookieToken || !headerToken || cookieToken !== headerToken) {
      throw new ForbiddenException('CSRF token mismatch');
    }

    next();
  }
}
```

---

## 18. Integration with Existing Modules

### Module-by-Module Impact Assessment

```
INTEGRATION IMPACT MAP:

┌────────────────────┬─────────────┬─────────────────────────────────────────────┐
│ Module             │ Change Size │ What Changes                                 │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ McpRuntimeModule   │ Medium      │ MCP SSE endpoint needs @Public or query-    │
│                    │             │ token auth. Tool calls need user context     │
│                    │             │ for audit trail. Add @CurrentUser to         │
│                    │             │ McpHttpController.                           │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ ToolsModule        │ Medium      │ ToolsController.create() uses createdBy     │
│                    │             │ from @CurrentUser. ToolsService gets orgId   │
│                    │             │ for future tenant scoping.                   │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ BackendServicesModule│ Small     │ Add @Roles('ADMIN', 'OWNER') guard to all   │
│                    │             │ endpoints. Service registration is admin-    │
│                    │             │ only.                                        │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ AuditModule        │ Small       │ AuditService.log() receives actorId from    │
│                    │             │ @CurrentUser.userId instead of undefined.    │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ PrivacyModule      │ Small       │ Privacy configuration endpoints become      │
│                    │             │ admin-only. No structural change.            │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ ObservabilityModule│ Tiny        │ /metrics endpoint marked @Public (scraped   │
│                    │             │ by Prometheus without auth).                 │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ HealthModule       │ None        │ Already skipped via path check. Convert to  │
│                    │             │ @Public() decorator for consistency.         │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ SchemaModule       │ None        │ Internal service, no HTTP endpoints.         │
├────────────────────┼─────────────┼─────────────────────────────────────────────┤
│ DatabaseModule     │ None        │ Infrastructure module, no HTTP endpoints.    │
└────────────────────┴─────────────┴─────────────────────────────────────────────┘
```

### Phased Integration Strategy

```
INTEGRATION ROLLOUT:

Phase A: Mark everything @Public initially
  └─ All existing controllers get @Public() on their class
  └─ Auth is enforced only for new /auth/* endpoints
  └─ ZERO breaking changes to existing functionality

Phase B: Remove @Public from admin endpoints
  └─ BackendServicesController — admin only
  └─ PrivacyController — admin only
  └─ Test with real JWT tokens

Phase C: Remove @Public from user endpoints
  └─ ToolsController — authenticated users
  └─ AuditModule endpoints — authenticated users
  └─ Pass @CurrentUser to service methods

Phase D: Integrate MCP runtime
  └─ MCP SSE: support auth via query parameter
  └─ MCP JSON-RPC: extract user from Bearer token
  └─ Audit trail includes user context
```

---

## 19. Password Security

### Argon2id Configuration

```bash
npm install argon2@^0.41.1
```

### Password Service: `src/users/password.service.ts`

```typescript
import { Injectable, BadRequestException } from '@nestjs/common';
import * as argon2 from 'argon2';

@Injectable()
export class PasswordService {
  // Argon2id configuration per OWASP recommendations
  private readonly hashOptions: argon2.Options = {
    type: argon2.argon2id,     // Hybrid: resists side-channel AND GPU attacks
    memoryCost: 65536,          // 64 MB — high memory makes GPU attacks expensive
    timeCost: 3,                // 3 iterations — balances speed vs security
    parallelism: 4,             // 4 threads — matches typical server core count
    hashLength: 32,             // 256-bit hash output
  };

  /**
   * Hash a password using Argon2id.
   * Returns a PHC-format string including algorithm, params, salt, and hash.
   */
  async hash(password: string): Promise<string> {
    return argon2.hash(password, this.hashOptions);
  }

  /**
   * Verify a password against a stored hash.
   * Uses constant-time comparison internally.
   */
  async verify(storedHash: string, candidatePassword: string): Promise<boolean> {
    try {
      return await argon2.verify(storedHash, candidatePassword);
    } catch {
      return false;
    }
  }

  /**
   * Perform a dummy hash to maintain constant timing when user is not found.
   * Prevents timing-based user enumeration.
   */
  async dummyVerify(): Promise<void> {
    await argon2.hash('dummy-password-for-timing', this.hashOptions);
  }

  /**
   * Validate password strength before hashing.
   * Throws BadRequestException with specific guidance.
   */
  validateStrength(password: string): void {
    const errors: string[] = [];

    if (password.length < 8) {
      errors.push('Password must be at least 8 characters');
    }
    if (password.length > 128) {
      errors.push('Password must be at most 128 characters');
    }
    if (!/[a-z]/.test(password)) {
      errors.push('Password must contain at least one lowercase letter');
    }
    if (!/[A-Z]/.test(password)) {
      errors.push('Password must contain at least one uppercase letter');
    }
    if (!/[0-9]/.test(password)) {
      errors.push('Password must contain at least one digit');
    }

    if (errors.length > 0) {
      throw new BadRequestException(errors);
    }
  }
}
```

### Why Argon2id Over Bcrypt

```
ARGON2id vs BCRYPT:

  ┌─────────────────┬──────────────────┬──────────────────┐
  │ Property        │ Argon2id         │ bcrypt           │
  ├─────────────────┼──────────────────┼──────────────────┤
  │ GPU resistance  │ Memory-hard      │ Not memory-hard  │
  │ ASIC resistance │ Memory-hard      │ Moderate         │
  │ Configuration   │ Memory + Time    │ Cost factor only │
  │                 │ + Parallelism    │                  │
  │ Side-channel    │ Protected (id)   │ Not considered   │
  │ Standard        │ PHC winner 2015  │ 1999 design      │
  │ Node.js binding │ argon2@0.41.x    │ bcrypt@5.x       │
  │ Hash output     │ PHC format       │ Modular crypt    │
  │ Max input       │ 4 GB             │ 72 bytes         │
  │ Recommended by  │ OWASP 2024       │ Legacy option    │
  └─────────────────┴──────────────────┴──────────────────┘

  COST OF ATTACK (estimated):
  bcrypt cost=12:    ~$10K for 1 billion hashes on GPU farm
  argon2id 64MB/3:   ~$1M for 1 billion hashes (memory bottleneck)
```

---

## 20. Device Fingerprinting

### Purpose and Limitations

```
DEVICE FINGERPRINTING STRATEGY:

  Purpose:    Anomaly detection, NOT blocking
  Precision:  Low — fingerprints change frequently
  Use case:   "New device" alerts, suspicious login detection

  Components:
  ┌──────────────────────────────────────────────────────────────┐
  │  Fingerprint = SHA-256(                                      │
  │    userAgent.normalize()     +  // Browser/OS identification │
  │    ipPrefix(/24 for IPv4)    +  // Network neighborhood      │
  │    acceptLanguage.primary       // Locale preference         │
  │  )                                                           │
  │                                                              │
  │  NOTE: This is NOT a security boundary.                      │
  │  It is advisory — helps detect stolen sessions.              │
  │  A sophisticated attacker can spoof all components.          │
  └──────────────────────────────────────────────────────────────┘
```

### Implementation

```typescript
// src/auth/device-fingerprint.service.ts

import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Request } from 'express';

@Injectable()
export class DeviceFingerprintService {
  /**
   * Generate a device fingerprint from request attributes.
   * Used for anomaly detection, not security enforcement.
   */
  generate(request: Request): string {
    const userAgent = this.normalizeUserAgent(
      request.header('user-agent') ?? '',
    );
    const ipPrefix = this.extractIpPrefix(
      request.ip ?? request.socket.remoteAddress ?? '',
    );
    const language = this.extractPrimaryLanguage(
      request.header('accept-language') ?? '',
    );

    const components = `${userAgent}|${ipPrefix}|${language}`;
    return createHash('sha256').update(components).digest('hex').slice(0, 32);
  }

  /**
   * Normalize user-agent: strip version-specific parts that change on updates.
   * Keep browser family + OS family.
   */
  private normalizeUserAgent(ua: string): string {
    // Extract browser family and OS — ignore minor versions
    const browser = ua.match(/(Chrome|Firefox|Safari|Edge|Opera)/)?.[1] ?? 'Unknown';
    const os = ua.match(/(Windows|Mac OS|Linux|Android|iOS)/)?.[1] ?? 'Unknown';
    return `${browser}/${os}`;
  }

  /**
   * Extract /24 prefix for IPv4, /48 for IPv6.
   * Groups requests from the same network.
   */
  private extractIpPrefix(ip: string): string {
    // Handle IPv4-mapped IPv6 (::ffff:192.168.1.1)
    const cleaned = ip.replace(/^::ffff:/, '');

    if (cleaned.includes('.')) {
      // IPv4: keep first 3 octets
      const parts = cleaned.split('.');
      return parts.slice(0, 3).join('.') + '.0';
    }

    // IPv6: keep first 3 groups (48-bit prefix)
    const parts = cleaned.split(':');
    return parts.slice(0, 3).join(':');
  }

  private extractPrimaryLanguage(acceptLanguage: string): string {
    return acceptLanguage.split(',')[0]?.split(';')[0]?.trim() ?? 'en';
  }
}
```

---

## 21. Rate Limiting Auth Endpoints

### Pre-Redis In-Memory Rate Limiter

```
RATE LIMITING STRATEGY:

  ┌────────────────────────────────────────────────────────────────┐
  │  WHY IN-MEMORY (not Redis)?                                    │
  │                                                                │
  │  Redis is not available yet (separate critical gap plan).      │
  │  Auth endpoints need rate limiting NOW — before Redis exists.  │
  │  In-memory rate limiting works for single-pod deployments.     │
  │  When Redis is added (Redis Operations plan), migrate to       │
  │  Redis-backed rate limiting for multi-pod consistency.         │
  │                                                                │
  │  LIMITATION: In-memory rate limits are per-pod.                │
  │  With 3 pods, an attacker gets 3x the rate limit.             │
  │  This is acceptable for MVP; Redis migration fixes it.         │
  └────────────────────────────────────────────────────────────────┘
```

### Rate Limit Configuration

```
ENDPOINT RATE LIMITS:

  ┌──────────────────────────────┬─────────────┬──────────────┐
  │ Endpoint                     │ Limit       │ Key           │
  ├──────────────────────────────┼─────────────┼──────────────┤
  │ POST /auth/login             │ 5 / 15 min  │ email + IP    │
  │ POST /auth/register          │ 3 / 1 hour  │ IP            │
  │ POST /auth/forgot-password   │ 3 / 1 hour  │ email         │
  │ POST /auth/resend-verification│ 3 / 1 hour │ email         │
  │ POST /auth/refresh           │ 30 / 1 hour │ session ID    │
  │ POST /auth/reset-password    │ 5 / 1 hour  │ IP            │
  │ POST /auth/verify-email      │ 10 / 1 hour │ IP            │
  └──────────────────────────────┴─────────────┴──────────────┘
```

### Implementation: `src/auth/rate-limit.service.ts`

```typescript
import { Injectable, HttpException, HttpStatus, Logger } from '@nestjs/common';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);
  private readonly buckets = new Map<string, RateLimitEntry>();
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor() {
    // Clean up expired entries every 5 minutes
    this.cleanupInterval = setInterval(() => this.cleanup(), 5 * 60 * 1000);
  }

  onModuleDestroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }
  }

  /**
   * Check and increment the rate limit for a key.
   * Throws 429 if the limit is exceeded.
   *
   * @param key - Unique identifier (e.g., "login:user@example.com:192.168.1.0")
   * @param limit - Maximum number of requests allowed
   * @param windowMs - Time window in milliseconds
   */
  check(key: string, limit: number, windowMs: number): void {
    const now = Date.now();
    const entry = this.buckets.get(key);

    if (!entry || entry.resetAt <= now) {
      // New window
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }

    if (entry.count >= limit) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      this.logger.warn(`Rate limit exceeded for key: ${key}`);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
          retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    entry.count++;
  }

  private cleanup(): void {
    const now = Date.now();
    let cleaned = 0;
    for (const [key, entry] of this.buckets) {
      if (entry.resetAt <= now) {
        this.buckets.delete(key);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      this.logger.debug(`Rate limit cleanup: removed ${cleaned} expired entries`);
    }
  }
}
```

### Usage in AuthController

```typescript
// In auth.controller.ts login handler:

@Public()
@Post('login')
@HttpCode(HttpStatus.OK)
async login(
  @Body() dto: LoginDto,
  @Req() req: Request,
  @Res({ passthrough: true }) res: Response,
) {
  const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';

  // Rate limit by email + IP
  this.rateLimitService.check(
    `login:${dto.email.toLowerCase()}:${ip}`,
    5,              // 5 attempts
    15 * 60 * 1000, // per 15 minutes
  );

  const { loginResult, refreshToken } = await this.authService.login(
    dto.email,
    dto.password,
    { ipAddress: ip, userAgent: req.header('user-agent') ?? '' },
  );

  // Set refresh token cookie
  res.cookie(
    REFRESH_TOKEN_COOKIE_NAME,
    refreshToken,
    refreshTokenCookieOptions(
      this.tokenService.refreshTokenTtlMs,
      this.config.get('app.nodeEnv') === 'production',
    ),
  );

  return loginResult;
}
```

---

## 22. NestJS Module Architecture

### Complete Module Structure

```
src/
├── auth/
│   ├── auth.module.ts              ← UPGRADED (providers, imports, exports)
│   ├── auth.controller.ts          ← NEW (login, register, refresh, etc.)
│   ├── auth.service.ts             ← NEW (auth flow orchestration)
│   ├── jwt-verification.service.ts ← NEW (jose JWKS verification)
│   ├── token.service.ts            ← NEW (JWT signing + refresh gen)
│   ├── request-token.guard.ts      ← UPGRADED (JWT verify + @Public)
│   ├── request-token.ts            ← KEPT (backward compat, deprecated)
│   ├── rate-limit.service.ts       ← NEW (in-memory pre-Redis)
│   ├── device-fingerprint.service.ts ← NEW (anomaly detection)
│   ├── jwks.controller.ts          ← NEW (/.well-known/jwks.json)
│   ├── decorators/
│   │   ├── current-user.decorator.ts  ← NEW
│   │   └── public.decorator.ts        ← NEW
│   ├── interfaces/
│   │   └── authenticated-user.interface.ts ← NEW
│   ├── dto/
│   │   ├── login.dto.ts               ← NEW
│   │   ├── register.dto.ts            ← NEW
│   │   ├── forgot-password.dto.ts     ← NEW
│   │   ├── reset-password.dto.ts      ← NEW
│   │   ├── verify-email.dto.ts        ← NEW
│   │   └── resend-verification.dto.ts ← NEW
│   └── types/
│       └── express.d.ts               ← NEW (Request type augment)
│
├── users/
│   ├── users.module.ts             ← NEW
│   ├── users.service.ts            ← NEW
│   └── password.service.ts         ← NEW (argon2)
│
├── session/
│   ├── session.module.ts           ← NEW
│   └── session.service.ts          ← NEW
│
├── config/
│   ├── config.module.ts            ← NEW (@nestjs/config wrapper)
│   └── environment.ts              ← DEPRECATED (kept for migration)
│
└── ... (existing modules unchanged)
```

### AuthModule Definition

```typescript
// src/auth/auth.module.ts (UPGRADED)

import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RequestTokenGuard } from './request-token.guard';
import { JwtVerificationService } from './jwt-verification.service';
import { TokenService } from './token.service';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwksController } from './jwks.controller';
import { RateLimitService } from './rate-limit.service';
import { DeviceFingerprintService } from './device-fingerprint.service';
import { UsersModule } from '../users/users.module';
import { SessionModule } from '../session/session.module';

@Global()
@Module({
  imports: [UsersModule, SessionModule],
  controllers: [AuthController, JwksController],
  providers: [
    { provide: APP_GUARD, useClass: RequestTokenGuard },
    JwtVerificationService,
    TokenService,
    AuthService,
    RateLimitService,
    DeviceFingerprintService,
  ],
  exports: [JwtVerificationService, TokenService],
})
export class AuthModule {}
```

### UsersModule Definition

```typescript
// src/users/users.module.ts

import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { PasswordService } from './password.service';

@Module({
  providers: [UsersService, PasswordService],
  exports: [UsersService, PasswordService],
})
export class UsersModule {}
```

### SessionModule Definition

```typescript
// src/session/session.module.ts

import { Module } from '@nestjs/common';
import { SessionService } from './session.service';

@Module({
  providers: [SessionService],
  exports: [SessionService],
})
export class SessionModule {}
```

---

## 23. API Endpoints

### Complete Endpoint Specification

```
┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/login                                                        │
│                                                                          │
│  Description: Authenticate with email and password                       │
│  Auth:        @Public (no Bearer token required)                         │
│  Rate limit:  5 per 15 min per (email + IP)                             │
│                                                                          │
│  Request Body:                                                           │
│  {                                                                       │
│    "email": "user@example.com",    // string, required, valid email      │
│    "password": "MyP@ssw0rd"        // string, required, min 8 chars      │
│  }                                                                       │
│                                                                          │
│  Success Response (200):                                                 │
│  {                                                                       │
│    "accessToken": "eyJhbGciOiJSUzI1NiIs...",                            │
│    "expiresAt": "2026-10-25T12:15:00.000Z",                             │
│    "user": { "id": "uuid", "name": "John", "email": "user@ex.com" },   │
│    "organization": { "id": "uuid", "name": "Acme", "slug": "acme",     │
│      "role": "ADMIN" }                                                   │
│  }                                                                       │
│  + Set-Cookie: __mcp_refresh=<opaque>; HttpOnly; Secure; SameSite=Strict │
│                                                                          │
│  Error Responses:                                                        │
│  401 — Invalid email or password                                         │
│  403 — Account suspended / Email not verified                            │
│  429 — Rate limit exceeded (includes Retry-After)                        │
│  422 — Validation error (malformed email, missing fields)                │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/register                                                     │
│                                                                          │
│  Description: Create a new account                                       │
│  Auth:        @Public                                                    │
│  Rate limit:  3 per hour per IP                                          │
│                                                                          │
│  Request Body:                                                           │
│  {                                                                       │
│    "email": "user@example.com",     // valid email                       │
│    "password": "MyP@ssw0rd",        // min 8, upper+lower+digit         │
│    "name": "John Doe"               // string, 1-100 chars              │
│  }                                                                       │
│                                                                          │
│  Success Response (201):                                                 │
│  {                                                                       │
│    "user": { "id": "uuid", "name": "John Doe", "email": "..." },       │
│    "message": "If this email is not already registered, ..."             │
│  }                                                                       │
│                                                                          │
│  Error Responses:                                                        │
│  400 — Password does not meet requirements                               │
│  422 — Validation error                                                  │
│  429 — Rate limit exceeded                                               │
│                                                                          │
│  NOTE: Same 201 response whether email exists or not (prevents enum)     │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/refresh                                                      │
│                                                                          │
│  Description: Rotate access + refresh tokens                             │
│  Auth:        @Public (uses cookie, not Bearer)                          │
│  Rate limit:  30 per hour per session                                    │
│                                                                          │
│  Request:     Cookie: __mcp_refresh=<opaque>                             │
│                                                                          │
│  Success Response (200):                                                 │
│  {                                                                       │
│    "accessToken": "eyJhbGciOiJSUzI1NiIs...",                            │
│    "expiresAt": "2026-10-25T12:15:00.000Z",                             │
│    "user": { ... },                                                      │
│    "organization": { ... }                                               │
│  }                                                                       │
│  + Set-Cookie: __mcp_refresh=<new opaque>;                               │
│                                                                          │
│  Error Responses:                                                        │
│  401 — Invalid/expired/revoked refresh token                             │
│  429 — Rate limit exceeded                                               │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/logout                                                       │
│                                                                          │
│  Description: Revoke current session                                     │
│  Auth:        Bearer token required                                      │
│                                                                          │
│  Success Response (200):                                                 │
│  { "message": "Logged out successfully" }                                │
│  + Set-Cookie: __mcp_refresh=; Max-Age=0                                 │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/logout-all                                                   │
│                                                                          │
│  Description: Revoke all sessions for current user                       │
│  Auth:        Bearer token required                                      │
│                                                                          │
│  Success Response (200):                                                 │
│  { "message": "Logged out from all devices", "sessionsRevoked": 3 }     │
│  + Set-Cookie: __mcp_refresh=; Max-Age=0                                 │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/forgot-password                                              │
│                                                                          │
│  Description: Request password reset email                               │
│  Auth:        @Public                                                    │
│  Rate limit:  3 per hour per email                                       │
│                                                                          │
│  Request Body:  { "email": "user@example.com" }                         │
│                                                                          │
│  Success Response (200):                                                 │
│  { "message": "If registered, a reset link was sent" }                  │
│  (always 200, even if email doesn't exist — prevents enumeration)        │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/reset-password                                               │
│                                                                          │
│  Description: Set new password using reset token                         │
│  Auth:        @Public (uses token from email)                            │
│  Rate limit:  5 per hour per IP                                          │
│                                                                          │
│  Request Body:                                                           │
│  {                                                                       │
│    "token": "abc123...",            // from reset email link             │
│    "newPassword": "NewP@ssw0rd"     // min 8, upper+lower+digit         │
│  }                                                                       │
│                                                                          │
│  Success Response (200):                                                 │
│  { "message": "Password reset successful. Please log in." }             │
│                                                                          │
│  Error Responses:                                                        │
│  401 — Invalid or expired reset token                                    │
│  409 — Cannot reuse recent passwords                                     │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  POST /auth/verify-email                                                 │
│                                                                          │
│  Description: Verify email using token from registration email           │
│  Auth:        @Public                                                    │
│  Rate limit:  10 per hour per IP                                         │
│                                                                          │
│  Request Body:  { "token": "abc123..." }                                │
│                                                                          │
│  Success Response (200):                                                 │
│  { "message": "Email verified. You can now log in." }                   │
│                                                                          │
│  Error Responses:                                                        │
│  401 — Invalid or expired verification token                             │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  GET /auth/me                                                            │
│                                                                          │
│  Description: Get current user profile and organization                  │
│  Auth:        Bearer token required                                      │
│                                                                          │
│  Success Response (200):                                                 │
│  {                                                                       │
│    "user": { "id": "uuid", "name": "John", "email": "..." },           │
│    "organization": { "id": "uuid", "name": "Acme", "role": "ADMIN" },  │
│    "session": { "id": "uuid", "createdAt": "...",                       │
│      "ipAddress": "192.168.1.x", "userAgent": "..." }                  │
│  }                                                                       │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 24. Error Handling

### Auth-Specific Error Codes

```typescript
// src/auth/auth-error-codes.ts

export enum AuthErrorCode {
  // 401 Unauthorized
  INVALID_CREDENTIALS = 'AUTH_001',
  TOKEN_EXPIRED = 'AUTH_002',
  TOKEN_INVALID = 'AUTH_003',
  TOKEN_MALFORMED = 'AUTH_004',
  REFRESH_TOKEN_INVALID = 'AUTH_005',
  REFRESH_TOKEN_EXPIRED = 'AUTH_006',
  REFRESH_TOKEN_REUSE = 'AUTH_007',
  VERIFICATION_TOKEN_INVALID = 'AUTH_008',
  RESET_TOKEN_INVALID = 'AUTH_009',
  JWKS_UNAVAILABLE = 'AUTH_010',

  // 403 Forbidden
  ACCOUNT_SUSPENDED = 'AUTH_020',
  EMAIL_NOT_VERIFIED = 'AUTH_021',
  NO_ORGANIZATION = 'AUTH_022',
  INSUFFICIENT_ROLE = 'AUTH_023',

  // 409 Conflict
  PASSWORD_REUSE = 'AUTH_030',
  EMAIL_ALREADY_REGISTERED = 'AUTH_031',

  // 429 Too Many Requests
  RATE_LIMIT_LOGIN = 'AUTH_040',
  RATE_LIMIT_REGISTER = 'AUTH_041',
  RATE_LIMIT_RESET = 'AUTH_042',
  ACCOUNT_LOCKED = 'AUTH_043',
}
```

### Error Response Envelope

```typescript
// All auth errors follow this shape:

interface AuthErrorResponse {
  statusCode: number;
  error: string;         // HTTP status text
  message: string;       // Human-readable description
  code: AuthErrorCode;   // Machine-readable code for client handling
  retryAfter?: number;   // Seconds until retry (for 429 responses)
}

// Example:
// {
//   "statusCode": 401,
//   "error": "Unauthorized",
//   "message": "Token expired",
//   "code": "AUTH_002"
// }
```

### 401 vs 403 Decision Matrix

```
WHEN TO USE 401 vs 403:

  401 Unauthorized:
  ├─ No token provided
  ├─ Token signature invalid
  ├─ Token expired
  ├─ Token claims invalid
  ├─ Invalid credentials (wrong email/password)
  ├─ Invalid refresh token
  ├─ Account deactivated (don't reveal exists)
  └─ Reset/verification token invalid

  403 Forbidden:
  ├─ Account suspended (user knows they have an account)
  ├─ Email not verified (user knows they registered)
  ├─ No organization membership
  ├─ Insufficient role for operation
  └─ CSRF token mismatch

  KEY PRINCIPLE:
  401 = "I don't know who you are" or "prove yourself again"
  403 = "I know who you are, but you can't do this"
```

---

## 25. Observability & Metrics

### Auth-Specific Prometheus Metrics

```typescript
// Added to src/observability/metrics.ts or a new auth-metrics.ts

import { Counter, Gauge, Histogram } from 'prom-client';

// ─── Counters ────────────────────────────────────────────────

export const authLoginTotal = new Counter({
  name: 'auth_login_total',
  help: 'Total login attempts',
  labelNames: ['status'] as const,
  // status: 'success' | 'invalid_credentials' | 'account_locked' | 'account_suspended' | 'rate_limited'
});

export const authRegistrationTotal = new Counter({
  name: 'auth_registration_total',
  help: 'Total registration attempts',
  labelNames: ['status'] as const,
  // status: 'success' | 'duplicate' | 'rate_limited' | 'validation_error'
});

export const authTokenRefreshTotal = new Counter({
  name: 'auth_token_refresh_total',
  help: 'Total token refresh attempts',
  labelNames: ['status'] as const,
  // status: 'success' | 'expired' | 'revoked' | 'reuse_detected' | 'rate_limited'
});

export const authTokenVerificationTotal = new Counter({
  name: 'auth_token_verification_total',
  help: 'Total JWT verification attempts (per request)',
  labelNames: ['status'] as const,
  // status: 'success' | 'expired' | 'invalid_signature' | 'missing_claims' | 'jwks_error'
});

export const authLogoutTotal = new Counter({
  name: 'auth_logout_total',
  help: 'Total logout operations',
  labelNames: ['type'] as const,
  // type: 'single' | 'all_devices'
});

export const authPasswordResetTotal = new Counter({
  name: 'auth_password_reset_total',
  help: 'Total password reset operations',
  labelNames: ['stage'] as const,
  // stage: 'requested' | 'completed' | 'failed'
});

export const authSecurityEventTotal = new Counter({
  name: 'auth_security_event_total',
  help: 'Security-relevant auth events',
  labelNames: ['event'] as const,
  // event: 'token_reuse_detected' | 'account_locked' | 'new_device_login' | 'brute_force_attempt'
});

// ─── Gauges ──────────────────────────────────────────────────

export const authActiveSessionsGauge = new Gauge({
  name: 'auth_active_sessions',
  help: 'Current number of active (non-revoked, non-expired) sessions',
});

// ─── Histograms ──────────────────────────────────────────────

export const authTokenVerificationDuration = new Histogram({
  name: 'auth_token_verification_duration_seconds',
  help: 'JWT verification latency including JWKS fetch',
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
});

export const authPasswordHashDuration = new Histogram({
  name: 'auth_password_hash_duration_seconds',
  help: 'Password hashing latency (argon2id)',
  buckets: [0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 2],
});
```

### Structured Logging for Auth Events

```typescript
// Log events that are important for security audit and debugging.
// These integrate with the Observability plan's nestjs-pino structured logging
// (when implemented). For now, use NestJS Logger which will be swapped later.

// Login success
this.logger.log({
  event: 'auth.login.success',
  userId: user.id,
  organizationId: membership.organizationId,
  ip: meta.ipAddress,
  fingerprint: deviceFingerprint,
});

// Login failure
this.logger.warn({
  event: 'auth.login.failure',
  email: normalizedEmail,
  reason: 'invalid_password',
  attemptNumber: user.failedLoginAttempts + 1,
  ip: meta.ipAddress,
});

// Token reuse detected
this.logger.error({
  event: 'auth.security.token_reuse',
  userId: session.userId,
  sessionId: session.id,
  ip: meta.ipAddress,
  action: 'all_sessions_revoked',
});

// Account locked
this.logger.warn({
  event: 'auth.security.account_locked',
  userId: user.id,
  email: normalizedEmail,
  lockedUntil: lockUntil.toISOString(),
  reason: 'excessive_failed_attempts',
});
```

---

## 26. How This Connects to Other Plans

### Dependency Graph

```
THIS PLAN (Auth Infrastructure Gap)
│
├──► Multi-Tenancy: Tenant Context Resolution Plan
│    │  UNBLOCKED: request.user.organizationId provides the tenant ID
│    │  for AsyncLocalStorage propagation and RLS set_config().
│    │
│    └──► RLS: Automated Query Scoping Plan
│         │  UNBLOCKED: tenant_id is available in every request context
│         │
│         └──► ALL data modules (every query is now tenant-scoped)
│
├──► RBAC: Authorization Plan
│    │  UNBLOCKED: request.user.role enables CASL ability building.
│    │  The Membership.role enum (OWNER/ADMIN/MEMBER/VIEWER) is defined
│    │  in the Prisma models created by this plan.
│    │
│    └──► Every controller that needs permission checks
│
├──► Billing: Subscription Lifecycle Plan
│    │  UNBLOCKED: Organization model (created here) is the billing entity.
│    │  organizationId links to Stripe customer.
│    │  Membership.role determines who can manage billing.
│    │
│    └──► Product/Price Catalog, Checkout, Webhooks
│
├──► Settings: Profile Management Plan
│    │  UNBLOCKED: User model (created here) owns profile data.
│    │  userId from @CurrentUser enables profile CRUD.
│    │
│    └──► Avatar upload, notification preferences
│
├──► Audit Log: Activity Trail Plan
│    │  UNBLOCKED: actorId in audit events comes from request.user.userId.
│    │  organizationId scopes audit logs to tenants.
│    │
│    └──► Compliance reporting, DSAR
│
├──► Email: Notification System Plan
│    │  UNBLOCKED: User.email for email delivery.
│    │  User + Organization models for template personalization.
│    │
│    └──► Verification emails, password reset emails
│
├──► Onboarding: Setup Wizard Plan
│    │  UNBLOCKED: Organization model with PENDING_SETUP status
│    │  drives the onboarding flow state machine.
│    │
│    └──► Tenant provisioning
│
└──► Platform Admin: Dashboard Plan
     │  UNBLOCKED: Super-admin role (future addition to MembershipRole)
     │  enables platform-level management.
     │
     └──► User management, organization management
```

### What This Plan Does NOT Cover

```
EXPLICITLY OUT OF SCOPE:

  1. OAuth/SSO (Google, GitHub, SAML) → authentication-methods-plan.md
     This plan implements email/password only. OAuth is Phase 2.

  2. RBAC permission checking → rbac-authorization-plan.md
     This plan provides the role. RBAC defines what each role can do.

  3. Redis session caching → redis-operations-plan.md
     Sessions are in PostgreSQL for now. Redis caching is a future optimization.

  4. Multi-tenancy context propagation → tenant-context-resolution-plan.md
     This plan provides organizationId. MT plan consumes it.

  5. Email delivery → email-notification-system-plan.md
     Verification/reset emails are logged to console. Real delivery comes later.

  6. API key authentication → separate concern
     This plan covers JWT human auth. API keys for machine access are separate.
```

---

## 27. Security Considerations

### OWASP Authentication Checklist

```
OWASP ASVS 4.0 — Authentication Requirements Applied:

  ✅ V2.1.1  Passwords at least 8 characters → validateStrength()
  ✅ V2.1.2  Passwords at most 128 characters → max length check
  ✅ V2.1.4  No password composition hints → generic error messages
  ✅ V2.1.7  Breached password check → HaveIBeenPwned (future, placeholder)
  ✅ V2.1.9  No password change without current password → TBD (settings)
  ✅ V2.1.10 Minimum password entropy → upper + lower + digit required
  ✅ V2.2.1  Anti-automation on auth endpoints → rate limiting
  ✅ V2.2.2  Account lockout after failed attempts → 5 attempts → 15 min lock
  ✅ V2.2.3  Lockout notification → log event, future email alert
  ✅ V2.4.1  Password stored with bcrypt/argon2 → argon2id
  ✅ V2.4.4  Password stored with at least 128-bit salt → argon2 auto-generates
  ✅ V2.5.2  Password reset token single-use → cleared after use
  ✅ V2.5.3  Password reset token has expiry → 1 hour
  ✅ V2.5.5  Password reset doesn't reveal if email exists → generic response
  ✅ V2.7.1  Email verification → required before account activation
  ✅ V2.8.1  Timing-safe token comparison → argon2.verify is constant-time
  ✅ V2.8.4  Token reuse detection → refresh token rotation with reuse check
  ✅ V3.2.1  Session bound to user → Session model with userId FK
  ✅ V3.3.1  Logout invalidates session → revokedAt set on logout
  ✅ V3.3.2  Logout invalidates token → all sessions revokable
  ✅ V3.5.1  Token-based session → JWT access + opaque refresh
  ✅ V3.5.2  Token uses approved algorithm → RS256 only
  ✅ V3.5.3  Token validated at server → JWKS verification
```

### Timing Attack Prevention

```typescript
// CRITICAL: All credential checks must be constant-time.

// Password verification:
// argon2.verify() is inherently constant-time.
// When user is not found, we still hash a dummy password
// to prevent timing-based user enumeration.

// Token comparison:
// Refresh tokens are compared via database lookup on their SHA-256 hash.
// SHA-256 is constant-time for same-length inputs.
// The database query time is the dominant factor, making timing attacks impractical.

// NEVER do this:
// ❌ if (storedToken === submittedToken)  // Variable-time string comparison

// ALWAYS do this:
// ✅ import { timingSafeEqual } from 'crypto';
// ✅ timingSafeEqual(Buffer.from(a), Buffer.from(b))
// OR
// ✅ Compare hashes via database query (what we do)
```

### Cookie Security

```
COOKIE SECURITY CHECKLIST:

  Refresh Token Cookie (__mcp_refresh):
  ├─ HttpOnly: true     → Not accessible via document.cookie (XSS protected)
  ├─ Secure: true       → Only sent over HTTPS (production)
  ├─ SameSite: Strict   → Not sent on cross-site requests (CSRF protected)
  ├─ Path: /auth/refresh → Only sent to the refresh endpoint
  └─ Max-Age: 7 days    → Expires with the refresh token

  CSRF Token Cookie (__mcp_csrf):
  ├─ HttpOnly: false     → Must be readable by JavaScript (that's the point)
  ├─ Secure: true        → Only sent over HTTPS (production)
  ├─ SameSite: Strict    → Not sent on cross-site requests
  └─ Path: /             → Available for all endpoints
```

---

## 28. Testing Strategy

### Test Infrastructure

```
TEST PYRAMID FOR AUTH:

  ┌─────────────────────────────┐
  │    E2E Tests (5 tests)      │  Full HTTP request/response cycle
  │    Login → Refresh → Logout │  Tests cookie handling, CORS, headers
  └──────────┬──────────────────┘
             │
  ┌──────────▼──────────────────┐
  │  Integration Tests (20 tests)│  Service + Database
  │  Auth flows against test DB  │  Tests Prisma queries, transactions
  └──────────┬──────────────────┘
             │
  ┌──────────▼──────────────────┐
  │  Unit Tests (40 tests)       │  Isolated service logic
  │  JWT verify, password hash,  │  Mock dependencies
  │  rate limiting, fingerprint  │
  └─────────────────────────────┘
```

### Unit Test Examples

```typescript
// src/auth/__tests__/jwt-verification.service.spec.ts

import { JwtVerificationService } from '../jwt-verification.service';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';

describe('JwtVerificationService', () => {
  let service: JwtVerificationService;
  let privateKey: CryptoKey;

  beforeAll(async () => {
    const keyPair = await generateKeyPair('RS256');
    privateKey = keyPair.privateKey;
    // Setup mock JWKS endpoint or inline public key
  });

  it('should verify a valid access token', async () => {
    const token = await new SignJWT({
      org_id: 'org-uuid',
      role: 'ADMIN',
      sid: 'session-uuid',
      email: 'test@example.com',
    })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject('user-uuid')
      .setIssuer('https://test.example.com/')
      .setAudience('mcp-runtime')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(privateKey);

    const claims = await service.verify(token);
    expect(claims.sub).toBe('user-uuid');
    expect(claims.org_id).toBe('org-uuid');
    expect(claims.role).toBe('ADMIN');
  });

  it('should reject an expired token', async () => {
    const token = await new SignJWT({ /* ... */ })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60) // expired 1 min ago
      .sign(privateKey);

    await expect(service.verify(token)).rejects.toThrow('Token expired');
  });

  it('should reject a token with wrong audience', async () => {
    const token = await new SignJWT({ /* ... */ })
      .setAudience('wrong-audience')
      .sign(privateKey);

    await expect(service.verify(token)).rejects.toThrow('claims validation failed');
  });

  it('should reject a token missing org_id claim', async () => {
    const token = await new SignJWT({ role: 'ADMIN', sid: 'x', email: 'x' })
      .setSubject('user-uuid')
      .sign(privateKey);

    await expect(service.verify(token)).rejects.toThrow('missing org_id');
  });
});

// src/users/__tests__/password.service.spec.ts

describe('PasswordService', () => {
  let service: PasswordService;

  it('should hash and verify a password', async () => {
    const hash = await service.hash('MyP@ssw0rd');
    expect(hash).not.toBe('MyP@ssw0rd');
    expect(hash).toMatch(/^\$argon2id\$/); // PHC format

    const isValid = await service.verify(hash, 'MyP@ssw0rd');
    expect(isValid).toBe(true);

    const isInvalid = await service.verify(hash, 'WrongPassword');
    expect(isInvalid).toBe(false);
  });

  it('should reject weak passwords', () => {
    expect(() => service.validateStrength('short')).toThrow();
    expect(() => service.validateStrength('nouppercase1')).toThrow();
    expect(() => service.validateStrength('NOLOWERCASE1')).toThrow();
    expect(() => service.validateStrength('NoDigitsHere')).toThrow();
    expect(() => service.validateStrength('ValidP@ss1')).not.toThrow();
  });
});

// src/auth/__tests__/rate-limit.service.spec.ts

describe('RateLimitService', () => {
  let service: RateLimitService;

  it('should allow requests within the limit', () => {
    for (let i = 0; i < 5; i++) {
      expect(() => service.check('test-key', 5, 60000)).not.toThrow();
    }
  });

  it('should block requests exceeding the limit', () => {
    for (let i = 0; i < 5; i++) {
      service.check('test-key-2', 5, 60000);
    }
    expect(() => service.check('test-key-2', 5, 60000)).toThrow('Rate limit exceeded');
  });
});
```

### Integration Test Setup

```typescript
// test/auth.e2e-spec.ts

import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';

describe('Auth (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Apply same middleware as main.ts
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    // Clean up test data
    await prisma.session.deleteMany();
    await prisma.membership.deleteMany();
    await prisma.organization.deleteMany();
    await prisma.user.deleteMany();
    await app.close();
  });

  it('should register, verify, login, refresh, and logout', async () => {
    // 1. Register
    const registerRes = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'test@example.com', password: 'TestP@ss1', name: 'Test User' })
      .expect(201);
    expect(registerRes.body.message).toContain('verification');

    // 2. Verify email (extract token from DB for testing)
    const user = await prisma.user.findUnique({
      where: { normalizedEmail: 'test@example.com' },
    });
    // In tests, we'd need to extract the unhashed token or mock the email

    // 3. Login
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'test@example.com', password: 'TestP@ss1' })
      .expect(200);
    expect(loginRes.body.accessToken).toBeDefined();
    const cookies = loginRes.headers['set-cookie'];
    expect(cookies).toBeDefined();

    // 4. Access protected route
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`)
      .expect(200);

    // 5. Refresh
    const refreshRes = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', cookies)
      .expect(200);
    expect(refreshRes.body.accessToken).toBeDefined();

    // 6. Logout
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Authorization', `Bearer ${refreshRes.body.accessToken}`)
      .expect(200);
  });
});
```

---

## 29. Execution Order

### Phased Implementation

```
┌──────────────────────────────────────────────────────────────────────────┐
│  PHASE 1: ConfigModule Foundation                               ~4 hours │
│                                                                          │
│  ├─ npm install @nestjs/config@^4.0.0                                    │
│  ├─ Create src/config/config.module.ts with zod validation              │
│  ├─ Register ConfigModuleRegistration in AppModule (FIRST import)        │
│  ├─ Add auth config namespace (JWT vars)                                │
│  ├─ Keep loadEnvironment() in parallel (no breaking changes)            │
│  └─ Verify: app starts, ConfigService injectable in any provider        │
│                                                                          │
│  Deliverables: ConfigModule, config namespaces, env validation          │
│  Risk: Low — additive change, no existing code breaks                   │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 2: Prisma Models                                         ~6 hours │
│                                                                          │
│  ├─ Add 5 enums to schema.prisma (UserStatus, etc.)                     │
│  ├─ Add 5 models to schema.prisma (User, Org, Membership, Session, PwH)│
│  ├─ Add all indexes (12 new)                                            │
│  ├─ Run prisma migrate dev --name add_auth_models                       │
│  ├─ Verify migration SQL is correct                                     │
│  └─ Run prisma generate → verify client types                           │
│                                                                          │
│  Deliverables: 5 new models, 5 new enums, migration file               │
│  Risk: Low — additive schema change, no existing tables modified        │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 3: JWT Verification + Token Signing                      ~8 hours │
│                                                                          │
│  ├─ npm install jose@^5.9.6                                             │
│  ├─ Create JwtVerificationService (JWKS + inline key support)           │
│  ├─ Create TokenService (sign access + generate refresh)                │
│  ├─ Create JwksController (/.well-known/jwks.json)                      │
│  ├─ Add ephemeral key generation for development mode                   │
│  ├─ Unit tests for JWT verify (valid, expired, wrong aud, missing claims)│
│  └─ Verify: JwtVerificationService can verify self-signed tokens        │
│                                                                          │
│  Deliverables: JwtVerificationService, TokenService, JwksController     │
│  Risk: Medium — jose API surface is clean but JWKS caching needs testing│
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 4: Guard Upgrade + Decorators                            ~6 hours │
│                                                                          │
│  ├─ Create @Public() decorator                                          │
│  ├─ Create @CurrentUser() decorator                                     │
│  ├─ Create AuthenticatedUser interface + Express type augment           │
│  ├─ Upgrade RequestTokenGuard (Reflector + JWT verify + user attach)    │
│  ├─ Mark ALL existing controllers @Public() (no breaking changes)       │
│  ├─ Unit tests for guard (public skip, valid token, invalid token)      │
│  └─ Verify: existing routes still work, new guard rejects bad tokens    │
│                                                                          │
│  Deliverables: Upgraded guard, decorators, type augmentation            │
│  Risk: Medium — global guard change affects every request               │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 5: Auth Flows                                           ~16 hours │
│                                                                          │
│  ├─ npm install argon2@^0.41.1                                          │
│  ├─ Create PasswordService (argon2id hash/verify/validate)              │
│  ├─ Create UsersService + UsersModule                                   │
│  ├─ Create SessionService + SessionModule                               │
│  ├─ Create AuthService (login, register, refreshTokens, logout)         │
│  ├─ Create AuthController with all endpoints                            │
│  ├─ Create DTOs (LoginDto, RegisterDto, etc.)                           │
│  ├─ Integration tests: register → verify → login → refresh → logout    │
│  └─ Verify: complete auth cycle works end-to-end                        │
│                                                                          │
│  Deliverables: Full auth flow, all /auth/* endpoints working            │
│  Risk: High — core business logic, many edge cases                      │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 6: Password Reset + Email Verification                   ~8 hours │
│                                                                          │
│  ├─ Implement forgotPassword flow (token gen, hash, store)              │
│  ├─ Implement resetPassword flow (validate, hash, update, revoke all)   │
│  ├─ Implement verifyEmail flow (activate account + org)                 │
│  ├─ Implement resendVerification flow                                   │
│  ├─ Password history checking (prevent last 5 reuse)                    │
│  ├─ Console logging for emails (real email delivery comes later)        │
│  └─ Integration tests for reset and verification flows                  │
│                                                                          │
│  Deliverables: Password reset, email verification, password history     │
│  Risk: Medium — cryptographic token handling needs care                 │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 7: Middleware Stack                                      ~4 hours │
│                                                                          │
│  ├─ npm install cookie-parser@^1.4.7 helmet@^8.0.0                     │
│  ├─ npm install -D @types/cookie-parser@^1.4.7                          │
│  ├─ Add helmet() to main.ts                                            │
│  ├─ Add cookieParser() to main.ts                                       │
│  ├─ Update CORS: credentials: true                                      │
│  ├─ Create CsrfMiddleware (double-submit cookie)                        │
│  ├─ Update Swagger config: addBearerAuth()                              │
│  └─ Verify: cookies work, security headers present, CSRF functional     │
│                                                                          │
│  Deliverables: Production middleware stack in main.ts                   │
│  Risk: Low — standard middleware, well-documented                       │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 8: Rate Limiting                                         ~4 hours │
│                                                                          │
│  ├─ Create RateLimitService (in-memory Map with TTL)                    │
│  ├─ Create DeviceFingerprintService                                     │
│  ├─ Wire rate limiting into AuthController (all endpoints)              │
│  ├─ Unit tests for rate limiting (within limit, exceeded, window reset) │
│  └─ Verify: rate limits enforced, 429 responses correct                 │
│                                                                          │
│  Deliverables: Rate limiting on all auth endpoints                      │
│  Risk: Low — simple in-memory implementation                            │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 9: Integration with Existing Modules                     ~8 hours │
│                                                                          │
│  ├─ Add @Public() to HealthController, ObservabilityController          │
│  ├─ Add @CurrentUser to ToolsController (replace raw createdBy)         │
│  ├─ Add @CurrentUser to McpHttpController (audit trail)                 │
│  ├─ Mark BackendServicesController as admin-only (guard + role check)   │
│  ├─ Mark PrivacyController as admin-only                                │
│  ├─ Update AuditService to receive actorId from controller              │
│  ├─ Remove @Public() from modules one at a time, test each              │
│  └─ Verify: all existing endpoints work with real JWT auth              │
│                                                                          │
│  Deliverables: All existing modules use real auth                       │
│  Risk: High — touching every module, regression risk                    │
├──────────────────────────────────────────────────────────────────────────┤
│  PHASE 10: Testing + Security Review                           ~12 hours │
│                                                                          │
│  ├─ Expand unit test coverage to 90%+ for auth services                 │
│  ├─ E2E test suite: full registration → usage → logout cycle            │
│  ├─ Security review: OWASP ASVS checklist verification                  │
│  ├─ Penetration test: timing attacks, token reuse, brute force          │
│  ├─ Prometheus metrics verification: all auth counters increment        │
│  ├─ Load test: token verification latency under concurrent requests     │
│  ├─ Documentation: update API docs, add auth section to README          │
│  └─ Remove deprecated loadEnvironment() (migration complete)            │
│                                                                          │
│  Deliverables: Comprehensive test suite, security audit passed          │
│  Risk: Medium — finding and fixing issues uncovered during testing      │
└──────────────────────────────────────────────────────────────────────────┘

TOTAL ESTIMATED EFFORT: ~76 hours

CRITICAL PATH:
Phase 1 (4h) → Phase 2 (6h) → Phase 3 (8h) → Phase 4 (6h) → Phase 5 (16h)
                                                                      │
The first 5 phases (40h) are sequential and represent the minimum     │
viable auth infrastructure. Phases 6-10 can partially overlap.        │
                                                                      ▼
MVP AUTH (usable by other modules): after Phase 5 (~40 hours)
PRODUCTION AUTH: after Phase 10 (~76 hours)
```

### Dependencies Between Phases

```
Phase 1: ConfigModule
    │
    ▼
Phase 2: Prisma Models ──────────┐
    │                            │
    ▼                            │
Phase 3: JWT + Token Services    │
    │                            │
    ▼                            ▼
Phase 4: Guard Upgrade ◄── Phase 5: Auth Flows
    │                            │
    │                            ▼
    │                     Phase 6: Reset + Verify
    │
    ▼
Phase 7: Middleware (can run parallel with Phase 6)
    │
    ▼
Phase 8: Rate Limiting (can run parallel with Phase 7)
    │
    └──────────────────► Phase 9: Module Integration
                              │
                              ▼
                         Phase 10: Testing + Security
```

### New Dependencies Added to package.json

```json
{
  "dependencies": {
    "@nestjs/config": "^4.0.0",
    "jose": "^5.9.6",
    "argon2": "^0.41.1",
    "cookie-parser": "^1.4.7",
    "helmet": "^8.0.0"
  },
  "devDependencies": {
    "@types/cookie-parser": "^1.4.7"
  }
}
```

### New Files Created

```
NEW FILES (27 files):

  src/config/config.module.ts
  src/auth/auth.controller.ts
  src/auth/auth.service.ts
  src/auth/jwt-verification.service.ts
  src/auth/token.service.ts
  src/auth/rate-limit.service.ts
  src/auth/device-fingerprint.service.ts
  src/auth/jwks.controller.ts
  src/auth/auth-error-codes.ts
  src/auth/decorators/public.decorator.ts
  src/auth/decorators/current-user.decorator.ts
  src/auth/interfaces/authenticated-user.interface.ts
  src/auth/dto/login.dto.ts
  src/auth/dto/register.dto.ts
  src/auth/dto/forgot-password.dto.ts
  src/auth/dto/reset-password.dto.ts
  src/auth/dto/verify-email.dto.ts
  src/auth/dto/resend-verification.dto.ts
  src/auth/types/express.d.ts
  src/users/users.module.ts
  src/users/users.service.ts
  src/users/password.service.ts
  src/session/session.module.ts
  src/session/session.service.ts
  src/common/csrf/csrf.middleware.ts

MODIFIED FILES (5 files):

  prisma/schema.prisma      ← 5 models, 5 enums added
  src/app.module.ts          ← ConfigModule + UsersModule + SessionModule imports
  src/auth/auth.module.ts    ← expanded providers/imports/exports
  src/auth/request-token.guard.ts ← full JWT verification
  src/main.ts                ← middleware stack (helmet, cookieParser, CORS)

DEPRECATED FILES (1 file):

  src/config/environment.ts  ← replaced by ConfigModule, removed in Phase 10
```
