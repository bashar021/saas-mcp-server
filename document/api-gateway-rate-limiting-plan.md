# API Gateway & Rate Limiting — The Global Request Pipeline

## Execution amendment — 2026-10-26

- **Plan ID / stage:** GW / A; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** DEC. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own HTTP error/pagination contracts, explicit body limits, CORS and global throttling.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Reuse existing Swagger, health, validation and correlation middleware. Basic IP limits can start without identity; user limits wait for AUTH and distributed limits wait for REDIS.
- **Acceptance gate:** Preflight works for configured origins; forbidden origins fail; oversized JSON is rejected; 429 includes Retry-After; HTTP and MCP error contracts remain distinct.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Global request pipeline (NestJS lifecycle), API versioning, global error handling (exception filters), request/response logging, CORS configuration, security headers (Helmet), health checks & readiness probes, request ID propagation, global IP-based rate limiting (pre-auth, DDoS protection), Swagger/OpenAPI documentation, graceful shutdown, and the main.ts bootstrap that wires everything together  
> **Depends on**: DEC; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · @nestjs/swagger · @nestjs/terminus · helmet · nestjs-pino · cls-hooked · prom-client · @nestjs/throttler · compression

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [NestJS Request Lifecycle — The Execution Order](#2-nestjs-request-lifecycle--the-execution-order)
3. [The Complete Request Pipeline — Our Stack](#3-the-complete-request-pipeline--our-stack)
4. [main.ts — The Bootstrap Configuration](#4-maints--the-bootstrap-configuration)
5. [API Versioning Strategy](#5-api-versioning-strategy)
6. [CORS Configuration](#6-cors-configuration)
7. [Security Headers — Helmet](#7-security-headers--helmet)
8. [Global Exception Filter — Unified Error Format](#8-global-exception-filter--unified-error-format)
9. [Request Logging — Structured JSON Logs](#9-request-logging--structured-json-logs)
10. [Request ID Propagation — Tracing Across Services](#10-request-id-propagation--tracing-across-services)
11. [Global IP-Based Rate Limiting — DDoS Protection](#11-global-ip-based-rate-limiting--ddos-protection)
12. [Health Checks & Readiness Probes](#12-health-checks--readiness-probes)
13. [Response Compression](#13-response-compression)
14. [Request Timeout — Global Guard Against Slow Requests](#14-request-timeout--global-guard-against-slow-requests)
15. [Global Validation Pipe — DTO Enforcement](#15-global-validation-pipe--dto-enforcement)
16. [Swagger / OpenAPI Documentation](#16-swagger--openapi-documentation)
17. [Graceful Shutdown](#17-graceful-shutdown)
18. [Public vs Authenticated Route Separation](#18-public-vs-authenticated-route-separation)
19. [Webhook Endpoint Special Handling](#19-webhook-endpoint-special-handling)
20. [Response Envelope & Pagination Standards](#20-response-envelope--pagination-standards)
21. [HTTP Client — Outbound Request Configuration](#21-http-client--outbound-request-configuration)
22. [Environment Configuration & Validation](#22-environment-configuration--validation)
23. [NestJS Module Architecture](#23-nestjs-module-architecture)
24. [How This Module Connects to All Others](#24-how-this-module-connects-to-all-others)
25. [Testing Strategy](#25-testing-strategy)
26. [Security Considerations](#26-security-considerations)
27. [Observability & Metrics](#27-observability--metrics)
28. [Configuration Reference](#28-configuration-reference)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW (across 15 planned modules):
├─ AuthGuard defined in Auth Module 2 → but no global guard strategy
├─ TenantContextMiddleware in MT Module 1 → but no middleware ordering
├─ Per-tenant rate limiting in MT Module 5 → but no global DDoS protection
├─ rawBody enabled in Billing Module 4 → but no complete main.ts
├─ CORS: 'credentials: true' in Auth Module 3 → but no full CORS config
├─ ValidationPipe mentioned → but no global setup with options
├─ Error handling: each controller throws HttpException → no unified format
├─ Request logging: nothing planned anywhere
├─ Health checks: nothing planned anywhere
├─ API versioning: nothing planned anywhere
├─ Swagger docs: nothing planned anywhere
├─ Security headers: brief Helmet mention → no configuration
└─ Each module adds ONE piece. Nothing ties them into a pipeline.

THIS IS THE main.ts MODULE:
├─ It's not a feature — it's the foundation
├─ Every HTTP request passes through this layer FIRST
├─ A misconfigured gateway breaks EVERY feature
├─ A missing error filter means unhandled exceptions leak stack traces
├─ A missing health check means load balancers can't route traffic
├─ Missing request logging means zero production debugging
└─ This module makes the server production-ready

WITHOUT THIS MODULE:
├─ NestJS starts but has no production configuration
├─ Errors return raw stack traces to clients
├─ No request logs → can't debug production issues
├─ No health endpoint → load balancers can't check if server is alive
├─ No CORS → frontend can't call the API
├─ No security headers → vulnerable to clickjacking, MIME sniffing
├─ No API versioning → can't evolve API without breaking clients
├─ No Swagger → team has no API documentation
├─ No graceful shutdown → in-flight requests dropped on deploy
└─ It "works in dev" but fails in production

THIS MODULE PROVIDES:
├─ Complete main.ts bootstrap with production configuration
├─ Global exception filter (unified error JSON format)
├─ Structured request/response logging (JSON, with request ID)
├─ Request ID propagation (X-Request-Id header → logs → downstream)
├─ CORS configuration (frontend origin, credentials)
├─ Security headers (Helmet — CSP, HSTS, X-Frame-Options, etc.)
├─ Global IP-based rate limiting (DDoS protection layer)
├─ Health checks (liveness + readiness probes for Kubernetes/ECS)
├─ API versioning (/api/v1/ prefix with version negotiation)
├─ Swagger/OpenAPI documentation
├─ Response compression (gzip/brotli)
├─ Request timeout (30s global, configurable per route)
├─ Global validation pipe (whitelist, transform, forbidNonWhitelisted)
├─ Graceful shutdown (drain connections, finish in-flight requests)
├─ Environment variable validation (fail fast on misconfiguration)
└─ The glue that makes all 15+ modules work together as one server
```

---

## 2. NestJS Request Lifecycle — The Execution Order

```
┌──────────────────────────────────────────────────────────────────────┐
│  NestJS REQUEST LIFECYCLE (official order)                          │
│                                                                      │
│  HTTP Request arrives                                                │
│        │                                                             │
│        ▼                                                             │
│  1. MIDDLEWARE (Express-level, runs first)                           │
│     ├─ Helmet (security headers)                                    │
│     ├─ CORS (preflight handling)                                    │
│     ├─ Compression (response body)                                  │
│     ├─ cookie-parser (parse cookies)                                │
│     ├─ RequestIdMiddleware (generate/propagate X-Request-Id)        │
│     ├─ RequestLoggingMiddleware (log request start)                 │
│     └─ TenantContextMiddleware (extract orgId → AsyncLocalStorage)  │
│        │                                                             │
│        ▼                                                             │
│  2. GUARDS (authentication + authorization, runs per route)         │
│     ├─ GlobalIpRateLimitGuard (DDoS protection — IP-based)          │
│     ├─ AuthGuard (JWT or API Key — from Auth Module 2)              │
│     ├─ RolesGuard (RBAC — from Auth Module 4)                      │
│     ├─ FeatureFlagGuard (@RequireFeature — from MT Module 5)        │
│     └─ QuotaGuard (@CheckQuota — from MT Module 5)                  │
│        │                                                             │
│        ▼                                                             │
│  3. INTERCEPTORS (wraps the handler — before + after)               │
│     ├─ TimeoutInterceptor (abort if >30s)                          │
│     ├─ TenantRateLimitInterceptor (per-org limits — MT Module 5)    │
│     └─ ResponseLoggingInterceptor (log response status + duration)  │
│        │                                                             │
│        ▼                                                             │
│  4. PIPES (transform + validate input)                              │
│     └─ GlobalValidationPipe (class-validator + class-transformer)   │
│        │                                                             │
│        ▼                                                             │
│  5. CONTROLLER HANDLER (your business logic)                        │
│     └─ Returns data or throws HttpException                        │
│        │                                                             │
│        ▼                                                             │
│  6. EXCEPTION FILTER (catches errors, formats response)             │
│     └─ GlobalExceptionFilter (unified error JSON)                   │
│        │                                                             │
│        ▼                                                             │
│  HTTP Response sent                                                  │
│                                                                      │
│  KEY INSIGHT:                                                        │
│  ├─ Middleware runs for ALL requests (including 404s)               │
│  ├─ Guards run only for matched routes                               │
│  ├─ Interceptors wrap the handler (before + after)                  │
│  ├─ Pipes run on specific parameters                                │
│  └─ Exception filters catch ANY unhandled throw                     │
│                                                                      │
│  THIS MODULE PROVIDES: items marked with module name                │
│  OTHER MODULES PROVIDE: AuthGuard, RolesGuard, FeatureFlagGuard,   │
│  QuotaGuard, TenantRateLimitInterceptor, TenantContextMiddleware   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. The Complete Request Pipeline — Our Stack

```
┌──────────────────────────────────────────────────────────────────────┐
│  OUR COMPLETE PIPELINE (this module highlighted with ★)            │
│                                                                      │
│  Layer 0 — Express-Level (applied in main.ts):                      │
│  ★ helmet()                                                         │
│  ★ compression()                                                    │
│  ★ cors({ origin, credentials })                                   │
│    cookie-parser() (Auth Module 3)                                  │
│  ★ raw body for /webhooks/* (Billing Module 4)                     │
│                                                                      │
│  Layer 1 — NestJS Middleware (applied via AppModule):               │
│  ★ RequestIdMiddleware (generate X-Request-Id)                     │
│  ★ RequestLoggingMiddleware (log: method, url, IP, user-agent)     │
│    TenantContextMiddleware (MT Module 1 — extract orgId)            │
│                                                                      │
│  Layer 2 — NestJS Guards (global + per-route):                      │
│  ★ GlobalIpRateLimitGuard (100 req/s per IP — DDoS protection)    │
│    AuthGuard (Auth Module 2 — JWT || API Key)                      │
│    RolesGuard (Auth Module 4 — OWNER/ADMIN/MEMBER/VIEWER)          │
│    FeatureFlagGuard (MT Module 5 — @RequireFeature)                │
│    QuotaGuard (MT Module 5 — @CheckQuota)                          │
│                                                                      │
│  Layer 3 — NestJS Interceptors:                                     │
│  ★ TimeoutInterceptor (30s default)                                │
│    TenantRateLimitInterceptor (MT Module 5 — per-org sliding window)│
│  ★ ResponseLoggingInterceptor (log: status, duration)              │
│                                                                      │
│  Layer 4 — NestJS Pipes:                                            │
│  ★ GlobalValidationPipe (class-validator + whitelist)              │
│                                                                      │
│  Layer 5 — Controller Handler (each feature module)                 │
│                                                                      │
│  Layer 6 — NestJS Exception Filter:                                 │
│  ★ GlobalExceptionFilter (unified error JSON format)               │
│                                                                      │
│  ★ = defined and wired in THIS module                               │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 4. main.ts — The Bootstrap Configuration

```typescript
// src/main.ts — THE COMPLETE PRODUCTION BOOTSTRAP

import { NestFactory } from '@nestjs/core';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { TimeoutInterceptor } from './common/interceptors/timeout.interceptor';
import { ResponseLoggingInterceptor } from './common/interceptors/response-logging.interceptor';
import { ConfigService } from '@nestjs/config';

async function bootstrap() {
  // ─── Create Application ───
  const app = await NestFactory.create(AppModule, {
    rawBody: true,     // Required for Stripe webhook signature verification
    bufferLogs: true,  // Buffer logs until Pino logger is attached
  });

  const config = app.get(ConfigService);

  // ─── Logger (Pino — structured JSON) ───
  app.useLogger(app.get(Logger));

  // ─── Security Headers (Helmet) ───
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'", 'https://api.stripe.com'],
          frameSrc: ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: [],
        },
      },
      crossOriginEmbedderPolicy: false, // Allow Stripe.js iframe
    }),
  );

  // ─── Response Compression ───
  app.use(compression());

  // ─── Cookie Parser ───
  app.use(cookieParser(config.get('COOKIE_SECRET')));

  // ─── CORS ───
  app.enableCors({
    origin: config.get<string>('CORS_ORIGINS')!.split(','),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-Organization-Slug',
    ],
    exposedHeaders: [
      'X-Request-Id',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'Retry-After',
    ],
    maxAge: 86400, // Preflight cache: 24 hours
  });

  // ─── API Versioning ───
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
    prefix: 'v',
  });

  // ─── Global Prefix ───
  app.setGlobalPrefix('api', {
    exclude: [
      'health',          // GET /health (no prefix)
      'ready',           // GET /ready (no prefix)
      'webhooks/stripe', // POST /webhooks/stripe (no prefix — Stripe sends here)
    ],
  });

  // ─── Global Pipes ───
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,              // Strip unknown properties
      forbidNonWhitelisted: true,   // Throw on unknown properties
      transform: true,              // Auto-transform payloads to DTO instances
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // ─── Global Filters ───
  app.useGlobalFilters(new GlobalExceptionFilter(app.get(Logger)));

  // ─── Global Interceptors ───
  app.useGlobalInterceptors(
    new TimeoutInterceptor(30_000), // 30 second default timeout
    app.get(ResponseLoggingInterceptor),
  );

  // ─── Swagger / OpenAPI ───
  if (config.get('NODE_ENV') !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('MCP Server API')
      .setDescription('Model Context Protocol Server — SaaS Platform API')
      .setVersion('1.0')
      .addBearerAuth(
        { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        'JWT',
      )
      .addApiKey(
        { type: 'apiKey', in: 'header', name: 'Authorization' },
        'API-Key',
      )
      .addTag('Auth', 'Authentication & session management')
      .addTag('Organizations', 'Tenant management')
      .addTag('Billing', 'Subscription & payment management')
      .addTag('Tools', 'MCP tool management')
      .addTag('Admin', 'Platform administration')
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
        tagsSorter: 'alpha',
        operationsSorter: 'alpha',
      },
    });
  }

  // ─── Graceful Shutdown ───
  app.enableShutdownHooks();

  // ─── Start Listening ───
  const port = config.get<number>('PORT', 3000);
  await app.listen(port);

  const logger = app.get(Logger);
  logger.log(`MCP Server running on port ${port}`, 'Bootstrap');
  logger.log(`API prefix: /api/v1`, 'Bootstrap');
  if (config.get('NODE_ENV') !== 'production') {
    logger.log(`Swagger docs: http://localhost:${port}/docs`, 'Bootstrap');
  }
}

bootstrap();
```

---

## 5. API Versioning Strategy

```
┌──────────────────────────────────────────────────────────────────────┐
│  API VERSIONING                                                      │
│                                                                      │
│  STRATEGY: URI-based versioning (/api/v1/...)                       │
│                                                                      │
│  WHY URI (not header, not query param):                             │
│  ├─ Most visible: version is in the URL, can't be missed           │
│  ├─ Most cacheable: CDN/proxy can cache per URL path               │
│  ├─ Most debuggable: version visible in logs, browser, curl        │
│  ├─ Most common: Stripe (/v1/), GitHub (/v3/), Slack (/api/)      │
│  └─ Simplest: NestJS has built-in support via enableVersioning()   │
│                                                                      │
│  URL STRUCTURE:                                                      │
│  ├─ /api/v1/auth/login          → Auth endpoints                  │
│  ├─ /api/v1/admin/billing/...   → Billing endpoints (authed)      │
│  ├─ /api/v1/admin/tools/...     → Tool management (authed)        │
│  ├─ /api/v1/pricing             → Public pricing (no auth)        │
│  ├─ /health                     → Health check (no prefix)         │
│  ├─ /ready                      → Readiness probe (no prefix)     │
│  ├─ /webhooks/stripe            → Stripe webhooks (no prefix)      │
│  └─ /docs                       → Swagger UI (no prefix, dev only)│
│                                                                      │
│  WHEN TO CREATE V2:                                                  │
│  ├─ Breaking change to request/response shape                      │
│  ├─ Removing a field from a response                               │
│  ├─ Changing the meaning of a field                                │
│  ├─ Changing validation rules (stricter)                           │
│  └─ NOT for: adding new fields, adding new endpoints              │
│                                                                      │
│  V2 MIGRATION STRATEGY (future):                                    │
│  ├─ Run v1 and v2 simultaneously                                   │
│  ├─ v1 gets bug fixes only (no new features)                      │
│  ├─ Deprecation header: Sunset: <date>                             │
│  ├─ Announce deprecation 6 months before removal                   │
│  └─ For now: v1 only — don't version until you have to            │
└──────────────────────────────────────────────────────────────────────┘
```

```typescript
// Controller versioning example

@Controller('admin/tools')
@Version('1') // Default — can be omitted since defaultVersion is '1'
export class ToolsController {
  @Get()
  listTools() { /* v1 behavior */ }
}

// When v2 is needed (future):
@Controller('admin/tools')
@Version('2')
export class ToolsControllerV2 {
  @Get()
  listTools() { /* v2 behavior — different response shape */ }
}
```

---

## 6. CORS Configuration

```
CORS RULES:

ALLOWED ORIGINS:
├─ Development: http://localhost:5173 (Vite dev server)
├─ Staging: https://staging.ourapp.com
├─ Production: https://app.ourapp.com
├─ Configured via: CORS_ORIGINS env var (comma-separated)
└─ Dynamic: parsed at startup, NOT hardcoded

CREDENTIALS:
├─ credentials: true → allows cookies to be sent cross-origin
├─ Required for: HttpOnly refresh token cookie (Auth Module 3)
├─ When credentials: true → origin CANNOT be '*' (browser enforces)
└─ We always specify explicit origins

METHODS:
├─ GET, POST, PUT, PATCH, DELETE, OPTIONS
└─ HEAD excluded (not used by our API)

CUSTOM HEADERS:
├─ Allowed incoming: X-Request-Id, X-Organization-Slug, Authorization
├─ Exposed outgoing: X-Request-Id, X-RateLimit-*, Retry-After
└─ Exposed headers are needed for frontend to read rate limit info

PREFLIGHT CACHE:
├─ maxAge: 86400 (24 hours)
├─ Browser caches preflight OPTIONS response for this duration
├─ Reduces OPTIONS request volume significantly
└─ Safe because our CORS config rarely changes
```

---

## 7. Security Headers — Helmet

```typescript
// src/common/middleware/helmet.config.ts

export const helmetConfig = {
  // Content Security Policy — restrict where resources load from
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"], // Ant Design injects inline styles
      imgSrc: ["'self'", 'data:', 'https:'],   // Avatars from external URLs
      connectSrc: [
        "'self'",
        'https://api.stripe.com',              // Stripe.js API calls
      ],
      frameSrc: [
        "'self'",
        'https://js.stripe.com',               // Stripe Elements iframe
        'https://hooks.stripe.com',            // Stripe 3DS iframe
      ],
      objectSrc: ["'none'"],                   // Block Flash/Java plugins
      upgradeInsecureRequests: [],             // Force HTTPS for all resources
    },
  },

  // HSTS — force HTTPS for 1 year + include subdomains
  strictTransportSecurity: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },

  // Prevent clickjacking — page cannot be embedded in iframe
  frameguard: { action: 'deny' },

  // Prevent MIME type sniffing
  noSniff: true,

  // Referrer Policy — send origin only (no path)
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },

  // Allow Stripe Elements cross-origin embedding
  crossOriginEmbedderPolicy: false,

  // Permissions Policy — disable unused browser features
  permittedCrossDomainPolicies: { permittedPolicies: 'none' },
};
```

```
WHAT HELMET ADDS TO EVERY RESPONSE:

Content-Security-Policy: default-src 'self'; script-src 'self'; ...
Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
X-DNS-Prefetch-Control: off
X-Download-Options: noopen
X-Permitted-Cross-Domain-Policies: none
Referrer-Policy: strict-origin-when-cross-origin
```

---

## 8. Global Exception Filter — Unified Error Format

### The Error Contract

```
EVERY ERROR RESPONSE FROM OUR API FOLLOWS THIS FORMAT:

{
  "statusCode": 422,
  "error": "Unprocessable Entity",
  "message": "Validation failed",
  "details": [
    { "field": "email", "message": "must be a valid email" },
    { "field": "name", "message": "must be at least 2 characters" }
  ],
  "requestId": "req_a1b2c3d4",
  "timestamp": "2026-10-24T12:00:00.000Z"
}

RULES:
├─ statusCode: always present, matches HTTP status
├─ error: human-readable status name (not for parsing)
├─ message: one-sentence description of what went wrong
├─ details: optional array for field-level errors (validation)
├─ requestId: from X-Request-Id header (for support/debugging)
├─ timestamp: ISO 8601 string
├─ NEVER include: stack traces, internal paths, SQL queries, env vars
├─ In dev: stack trace is included (NODE_ENV !== 'production')
└─ In prod: stack trace is logged but NOT returned to the client
```

### The Filter

```typescript
// src/common/filters/global-exception.filter.ts

import {
  ExceptionFilter, Catch, ArgumentsHost, HttpException, HttpStatus, Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';

interface ErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  details?: any[];
  requestId?: string;
  timestamp: string;
  stack?: string;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();
    const requestId = request.headers['x-request-id'] as string;

    const { statusCode, body } = this.buildErrorResponse(exception, requestId);

    // Log the error
    const logPayload = {
      statusCode,
      message: body.message,
      requestId,
      method: request.method,
      url: request.url,
      ip: request.ip,
      userAgent: request.headers['user-agent'],
    };

    if (statusCode >= 500) {
      this.logger.error(
        { ...logPayload, stack: (exception as Error)?.stack },
        `[${requestId}] ${request.method} ${request.url} → ${statusCode}`,
      );
    } else if (statusCode >= 400) {
      this.logger.warn(
        logPayload,
        `[${requestId}] ${request.method} ${request.url} → ${statusCode}`,
      );
    }

    // Strip stack trace in production
    if (process.env.NODE_ENV === 'production') {
      delete body.stack;
    }

    response.status(statusCode).json(body);
  }

  private buildErrorResponse(
    exception: unknown,
    requestId?: string,
  ): { statusCode: number; body: ErrorResponse } {
    const timestamp = new Date().toISOString();

    // ─── NestJS HttpException (most common) ───
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const resp = exceptionResponse as any;
        return {
          statusCode: status,
          body: {
            statusCode: status,
            error: this.getStatusName(status),
            message: resp.message || exception.message,
            details: Array.isArray(resp.message) ? resp.message : resp.details,
            requestId,
            timestamp,
            stack: (exception as Error).stack,
          },
        };
      }

      return {
        statusCode: status,
        body: {
          statusCode: status,
          error: this.getStatusName(status),
          message: typeof exceptionResponse === 'string'
            ? exceptionResponse
            : exception.message,
          requestId,
          timestamp,
          stack: (exception as Error).stack,
        },
      };
    }

    // ─── Prisma Known Errors ───
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.handlePrismaError(exception, requestId, timestamp);
    }

    // ─── Prisma Validation Errors ───
    if (exception instanceof Prisma.PrismaClientValidationError) {
      return {
        statusCode: 400,
        body: {
          statusCode: 400,
          error: 'Bad Request',
          message: 'Invalid data provided.',
          requestId,
          timestamp,
        },
      };
    }

    // ─── Unknown Errors (500) ───
    const error = exception instanceof Error ? exception : new Error(String(exception));
    return {
      statusCode: 500,
      body: {
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'An unexpected error occurred.',
        requestId,
        timestamp,
        stack: error.stack,
      },
    };
  }

  private handlePrismaError(
    error: Prisma.PrismaClientKnownRequestError,
    requestId?: string,
    timestamp?: string,
  ): { statusCode: number; body: ErrorResponse } {
    switch (error.code) {
      case 'P2002': // Unique constraint violation
        const target = (error.meta?.target as string[])?.join(', ');
        return {
          statusCode: 409,
          body: {
            statusCode: 409,
            error: 'Conflict',
            message: `A record with this ${target || 'value'} already exists.`,
            requestId,
            timestamp: timestamp!,
          },
        };

      case 'P2025': // Record not found
        return {
          statusCode: 404,
          body: {
            statusCode: 404,
            error: 'Not Found',
            message: 'The requested resource was not found.',
            requestId,
            timestamp: timestamp!,
          },
        };

      case 'P2003': // Foreign key constraint violation
        return {
          statusCode: 400,
          body: {
            statusCode: 400,
            error: 'Bad Request',
            message: 'Referenced resource does not exist.',
            requestId,
            timestamp: timestamp!,
          },
        };

      default:
        return {
          statusCode: 500,
          body: {
            statusCode: 500,
            error: 'Internal Server Error',
            message: 'A database error occurred.',
            requestId,
            timestamp: timestamp!,
          },
        };
    }
  }

  private getStatusName(status: number): string {
    const names: Record<number, string> = {
      400: 'Bad Request',
      401: 'Unauthorized',
      403: 'Forbidden',
      404: 'Not Found',
      409: 'Conflict',
      422: 'Unprocessable Entity',
      429: 'Too Many Requests',
      500: 'Internal Server Error',
      503: 'Service Unavailable',
    };
    return names[status] || 'Error';
  }
}
```

---

## 9. Request Logging — Structured JSON Logs

### Why nestjs-pino

```
WHY PINO (not Winston, not morgan):
├─ 5x faster than Winston (Pino is the fastest Node.js logger)
├─ Structured JSON output by default (no regex parsing needed)
├─ nestjs-pino integrates directly with NestJS Logger interface
├─ Auto-logs HTTP request/response with timing (like morgan, but JSON)
├─ pino-pretty for readable dev output (pretty-print in terminal)
├─ pino-http handles request context (method, url, status, duration)
├─ Supports child loggers (add requestId, orgId, userId per request)
├─ Production standard: used by Fastify, Hapi, NestJS ecosystem
└─ Compatible with any log aggregator (Datadog, CloudWatch, ELK)
```

### Pino Module Configuration

```typescript
// src/common/logger/logger.module.ts

import { Module } from '@nestjs/common';
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';

@Module({
  imports: [
    PinoLoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', 'info'),

          // Generate request ID if not present
          genReqId: (req) => {
            return req.headers['x-request-id'] as string || `req_${randomUUID().slice(0, 12)}`;
          },

          // Custom log fields per request
          customProps: (req) => ({
            requestId: req.id,
            organizationId: (req as any).organizationId || undefined,
            userId: (req as any).userId || undefined,
          }),

          // Redact sensitive data from logs
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.body.password',
              'req.body.passwordHash',
              'req.body.token',
              'req.body.refreshToken',
              'req.body.cardNumber',
            ],
            censor: '[REDACTED]',
          },

          // Don't log health check noise
          autoLogging: {
            ignore: (req) => {
              const url = req.url || '';
              return url === '/health' || url === '/ready';
            },
          },

          // Pretty print in development
          transport: config.get('NODE_ENV') !== 'production'
            ? { target: 'pino-pretty', options: { colorize: true, singleLine: false } }
            : undefined,

          // Serializers — control what gets logged from req/res
          serializers: {
            req: (req) => ({
              id: req.id,
              method: req.method,
              url: req.url,
              query: req.query,
              remoteAddress: req.remoteAddress,
            }),
            res: (res) => ({
              statusCode: res.statusCode,
            }),
          },
        },
      }),
    }),
  ],
})
export class AppLoggerModule {}
```

### Log Output Examples

```json
// Production (JSON — machine-parseable):
{
  "level": 30,
  "time": 1729771200000,
  "msg": "request completed",
  "requestId": "req_a1b2c3d4",
  "req": { "method": "POST", "url": "/api/v1/admin/billing/subscription" },
  "res": { "statusCode": 201 },
  "responseTime": 142,
  "organizationId": "org_uuid",
  "userId": "user_uuid"
}

// Development (pretty-printed):
[12:00:00] INFO: request completed
    requestId: "req_a1b2c3d4"
    method: "POST"
    url: "/api/v1/admin/billing/subscription"
    statusCode: 201
    responseTime: 142ms
```

---

## 10. Request ID Propagation — Tracing Across Services

```typescript
// src/common/middleware/request-id.middleware.ts

import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    // Use existing X-Request-Id or generate one
    const requestId = (req.headers['x-request-id'] as string)
      || `req_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    // Set on request for downstream use
    req.headers['x-request-id'] = requestId;
    (req as any).requestId = requestId;

    // Echo back to client in response
    res.setHeader('X-Request-Id', requestId);

    next();
  }
}
```

```
REQUEST ID FLOW:

Client                  Our API                  Stripe / External
  │                       │                           │
  │ X-Request-Id: req_123 │                           │
  │──────────────────────▸│                           │
  │                       │ Logs: requestId=req_123   │
  │                       │                           │
  │                       │ Stripe metadata:          │
  │                       │ request_id=req_123        │
  │                       │──────────────────────────▸│
  │                       │                           │
  │◂──────────────────────│                           │
  │ X-Request-Id: req_123 │                           │

IF CLIENT DOESN'T SEND ONE:
├─ We generate: req_a1b2c3d4e5f6g7h8
├─ Format: req_ + 16 hex chars (from UUID)
├─ Returned in response header
├─ Included in every log line
├─ Used in error responses (requestId field)
└─ User can quote it to support: "My request req_123 failed"
```

---

## 11. Global IP-Based Rate Limiting — DDoS Protection

### Two Layers of Rate Limiting

```
LAYER 1 (THIS MODULE): IP-based, pre-auth, DDoS protection
├─ Applies to: ALL requests, even unauthenticated
├─ Key: client IP address
├─ Limit: 100 requests per 60 seconds per IP
├─ Purpose: prevent DDoS, brute force, credential stuffing
├─ Implementation: @nestjs/throttler (in-memory or Redis)
├─ Response: 429 Too Many Requests + Retry-After header
└─ This is a BLUNT instrument — catch obviously abusive traffic

LAYER 2 (MT Module 5): Org-based, post-auth, business logic
├─ Applies to: authenticated requests only
├─ Key: organizationId
├─ Limits: per plan (100/1K/10K/100K calls/min)
├─ Purpose: enforce plan quotas, fair usage
├─ Implementation: Redis ZSET sliding window (already planned)
├─ Response: 429 + X-RateLimit-* headers
└─ This is PRECISE — enforce business rules per tenant

WHY BOTH:
├─ Layer 1 catches attacks BEFORE auth runs (saves resources)
├─ Layer 2 enforces plan limits AFTER auth confirms identity
├─ An attacker hitting /api/v1/auth/login 1000x/s is stopped by Layer 1
├─ A legitimate org exceeding their plan quota is stopped by Layer 2
└─ Layer 1 is cheap (IP check); Layer 2 is business-critical (quota)
```

```typescript
// src/common/guards/ip-rate-limit.guard.ts

import { Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerException } from '@nestjs/throttler';
import { ExecutionContext } from '@nestjs/common';

@Injectable()
export class GlobalIpRateLimitGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    // Use client IP as the throttle key
    // Trust X-Forwarded-For behind a reverse proxy
    const forwarded = req.headers?.['x-forwarded-for'];
    const ip = forwarded
      ? (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : forwarded[0])
      : req.ip;
    return Promise.resolve(ip);
  }

  protected throwThrottlingException(): Promise<void> {
    throw new ThrottlerException('Too many requests from this IP. Please slow down.');
  }

  // Skip rate limiting for health checks
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    if (request.url === '/health' || request.url === '/ready') {
      return true;
    }
    return super.canActivate(context);
  }
}

// app.module.ts — throttler config
import { ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';

ThrottlerModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    throttlers: [
      {
        name: 'global',
        ttl: 60000,   // 60 seconds window
        limit: 100,   // 100 requests per window per IP
      },
      {
        name: 'auth',
        ttl: 900000,  // 15 minutes window
        limit: 15,    // 15 auth attempts per 15 min per IP (brute force protection)
      },
    ],
    storage: new ThrottlerStorageRedisService(config.get('REDIS_URL')),
  }),
}),
```

### Auth-Specific Tighter Limit

```typescript
// Applied to auth endpoints only
@Controller('auth')
@Throttle({ auth: { ttl: 900000, limit: 15 } })
export class AuthController {
  @Post('login')
  login() { /* 15 attempts per 15 min per IP */ }

  @Post('register')
  register() { /* 15 attempts per 15 min per IP */ }

  @Post('forgot-password')
  forgotPassword() { /* 15 attempts per 15 min per IP */ }
}
```

---

## 12. Health Checks & Readiness Probes

### The Two Probes

```
LIVENESS PROBE: GET /health
├─ "Is the process alive and accepting connections?"
├─ Returns 200 if NestJS is running
├─ Does NOT check database, Redis, or external services
├─ If this fails → container orchestrator RESTARTS the process
├─ Must be fast (<100ms) and never fail for transient reasons
└─ Used by: Kubernetes livenessProbe, ECS health check, load balancer

READINESS PROBE: GET /ready
├─ "Is the service ready to handle traffic?"
├─ Checks: PostgreSQL connected, Redis connected, Stripe reachable
├─ Returns 200 only if ALL dependencies are healthy
├─ If this fails → load balancer STOPS sending traffic (but no restart)
├─ Used during: startup (wait for DB), deploys (drain before shutdown)
└─ Used by: Kubernetes readinessProbe, ALB target group health check
```

```typescript
// src/common/health/health.controller.ts

import { Controller, Get } from '@nestjs/common';
import {
  HealthCheck, HealthCheckService, HealthCheckResult,
  PrismaHealthIndicator, MemoryHealthIndicator,
} from '@nestjs/terminus';
import { PrismaService } from '../../database/prisma.service';
import { RedisHealthIndicator } from './redis.health';

@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaHealth: PrismaHealthIndicator,
    private readonly redisHealth: RedisHealthIndicator,
    private readonly memoryHealth: MemoryHealthIndicator,
    private readonly prisma: PrismaService,
  ) {}

  @Get('health')
  @HealthCheck()
  liveness(): Promise<HealthCheckResult> {
    return this.health.check([
      // Only check that the process is alive
      () => this.memoryHealth.checkHeap('memory_heap', 300 * 1024 * 1024), // 300 MB
    ]);
  }

  @Get('ready')
  @HealthCheck()
  readiness(): Promise<HealthCheckResult> {
    return this.health.check([
      // Check all dependencies
      () => this.prismaHealth.pingCheck('database', this.prisma),
      () => this.redisHealth.check('redis'),
      () => this.memoryHealth.checkHeap('memory_heap', 300 * 1024 * 1024),
    ]);
  }
}

// src/common/health/redis.health.ts
import { Injectable } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';
import { RedisService } from '../../redis/redis.service';

@Injectable()
export class RedisHealthIndicator extends HealthIndicator {
  constructor(private readonly redis: RedisService) {
    super();
  }

  async check(key: string): Promise<HealthIndicatorResult> {
    try {
      await this.redis.ping();
      return this.getStatus(key, true);
    } catch (error) {
      throw new HealthCheckError('Redis check failed', this.getStatus(key, false));
    }
  }
}
```

---

## 13. Response Compression

```
COMPRESSION CONFIG:

app.use(compression({
  filter: (req, res) => {
    // Don't compress SSE streams (MCP uses SSE)
    if (req.headers['accept'] === 'text/event-stream') return false;
    // Don't compress webhook responses (Stripe doesn't need it)
    if (req.url?.startsWith('/webhooks/')) return false;
    // Default filter
    return compression.filter(req, res);
  },
  threshold: 1024,  // Only compress responses > 1 KB
  level: 6,         // Compression level (1-9, 6 is good balance)
}));

WHY:
├─ API responses (JSON) compress 60-80%
├─ Invoice list response: 12 KB → 3 KB (75% reduction)
├─ Plan listing: 8 KB → 2 KB
├─ Reduces bandwidth costs and page load time
├─ Minimal CPU cost at level 6
└─ SSE streams excluded (they need real-time delivery)
```

---

## 14. Request Timeout — Global Guard Against Slow Requests

```typescript
// src/common/interceptors/timeout.interceptor.ts

import {
  Injectable, NestInterceptor, ExecutionContext, CallHandler,
  RequestTimeoutException,
} from '@nestjs/common';
import { Observable, throwError, TimeoutError } from 'rxjs';
import { timeout, catchError } from 'rxjs/operators';
import { Reflector } from '@nestjs/core';

export const TIMEOUT_KEY = 'request_timeout';
export const SetTimeout = (ms: number) => SetMetadata(TIMEOUT_KEY, ms);

@Injectable()
export class TimeoutInterceptor implements NestInterceptor {
  constructor(
    private readonly defaultTimeout: number = 30_000,
    private readonly reflector?: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    // Allow per-route override via @SetTimeout(ms) decorator
    const routeTimeout = this.reflector?.get<number>(
      TIMEOUT_KEY,
      context.getHandler(),
    );
    const ms = routeTimeout ?? this.defaultTimeout;

    return next.handle().pipe(
      timeout(ms),
      catchError((err) => {
        if (err instanceof TimeoutError) {
          return throwError(
            () => new RequestTimeoutException(
              `Request timed out after ${ms}ms. Try a smaller payload or narrower query.`,
            ),
          );
        }
        return throwError(() => err);
      }),
    );
  }
}
```

```
TIMEOUT RULES:
├─ Default: 30 seconds (covers 99.9% of requests)
├─ Custom per-route:
│  @SetTimeout(60_000) // 60s for data export
│  @SetTimeout(5_000)  // 5s for health checks
├─ Webhook endpoint: 20s (Stripe waits 20s max)
├─ Checkout creation: 15s (Stripe Checkout Session creation)
├─ File upload: 120s (large file uploads)
└─ Background jobs: no timeout (handled by BullMQ)
```

---

## 15. Global Validation Pipe — DTO Enforcement

```
VALIDATION PIPE CONFIG:

new ValidationPipe({
  whitelist: true,              // Strip unknown properties silently
  forbidNonWhitelisted: true,   // Throw 400 on unknown properties
  transform: true,              // Auto-transform to DTO class instances
  transformOptions: {
    enableImplicitConversion: true, // "5" → 5 for @IsNumber() fields
  },
})

WHY THESE OPTIONS:
├─ whitelist + forbidNonWhitelisted: defense in depth
│  ├─ Prevents mass assignment attacks (extra fields ignored)
│  ├─ Client knows immediately if they sent the wrong field name
│  └─ Cleaner: never process data we didn't explicitly accept
├─ transform: lets us use class instances in handlers
│  ├─ @Query('limit') limit: number → actually a number, not a string
│  ├─ @Body() dto: CreateUserDto → fully typed and validated
│  └─ No manual parseInt(), no String() calls in handlers
└─ enableImplicitConversion:
   ├─ Query params are always strings in Express
   ├─ This converts "true" → true, "5" → 5 based on DTO types
   └─ Without it: @IsNumber() on a query param always fails

ERROR FORMAT (from ValidationPipe → GlobalExceptionFilter):
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "Validation failed",
  "details": [
    "email must be a valid email",
    "name must be at least 2 characters"
  ],
  "requestId": "req_a1b2c3d4",
  "timestamp": "2026-10-24T12:00:00.000Z"
}
```

---

## 16. Swagger / OpenAPI Documentation

### Configuration

```
SWAGGER SETUP:
├─ Available at: /docs (GET — HTML page)
├─ OpenAPI JSON: /docs-json (machine-readable)
├─ DISABLED in production (security — don't expose API surface)
├─ Enabled in: development, staging, test
└─ All DTOs auto-documented via class-validator decorators

FEATURES:
├─ Try-it-out: test endpoints directly from the browser
├─ JWT auth: "Authorize" button → paste Bearer token
├─ API key auth: "Authorize" button → paste mcp_live_... key
├─ Grouped by tag: Auth, Organizations, Billing, Tools, Admin
├─ Request/response examples from DTO decorators
├─ Persistent authorization (survives page reload)
└─ Sorted alphabetically for discoverability
```

```typescript
// DTO decoration for Swagger

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength, IsOptional } from 'class-validator';

export class CreateUserDto {
  @ApiProperty({ example: 'bashar@example.com', description: 'User email address' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'Bashar Alam', description: 'Full name', minLength: 2 })
  @IsString()
  @MinLength(2)
  name: string;

  @ApiProperty({ example: 'Str0ngP@ss!', description: 'Password', minLength: 8 })
  @IsString()
  @MinLength(8)
  password: string;

  @ApiPropertyOptional({ example: 'https://example.com/avatar.jpg' })
  @IsOptional()
  @IsString()
  avatarUrl?: string;
}
```

---

## 17. Graceful Shutdown

```typescript
// src/common/shutdown/graceful-shutdown.service.ts

import { Injectable, OnModuleDestroy, OnApplicationShutdown, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';

@Injectable()
export class GracefulShutdownService implements OnApplicationShutdown {
  private readonly logger = new Logger(GracefulShutdownService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async onApplicationShutdown(signal?: string): Promise<void> {
    this.logger.log(`Shutdown signal received: ${signal}`);

    // Step 1: Stop accepting new connections (NestJS does this)

    // Step 2: Wait for in-flight requests to complete (up to 30s)
    await this.waitForInflightRequests(30_000);

    // Step 3: Close database connections
    await this.prisma.$disconnect();
    this.logger.log('Database connections closed');

    // Step 4: Close Redis connections
    await this.redis.quit();
    this.logger.log('Redis connections closed');

    this.logger.log('Graceful shutdown complete');
  }

  private async waitForInflightRequests(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, Math.min(timeoutMs, 5000));
    });
  }
}
```

```
SHUTDOWN SEQUENCE:

1. SIGTERM received (from Kubernetes, Docker, process manager)
2. app.enableShutdownHooks() catches the signal
3. NestJS stops accepting NEW connections
4. In-flight requests continue processing (up to 30s)
5. onApplicationShutdown() fires:
   a. Prisma: $disconnect() → close DB pool
   b. Redis: quit() → close Redis connections
   c. BullMQ workers: close() → finish current job, stop polling
6. Process exits with code 0

WHY THIS MATTERS:
├─ Without graceful shutdown: in-flight requests get TCP RST (broken)
├─ Database connections are leaked (pool exhaustion over many deploys)
├─ BullMQ jobs are interrupted mid-processing (corrupt state)
├─ Kubernetes sends SIGTERM 30s before SIGKILL → we have 30s to clean up
└─ This is required for zero-downtime deployments
```

---

## 18. Public vs Authenticated Route Separation

```
ROUTE CATEGORIES:

PUBLIC (no auth required):
├─ GET  /health                         → Liveness probe
├─ GET  /ready                          → Readiness probe
├─ GET  /api/v1/pricing                 → Public pricing page
├─ POST /api/v1/auth/login              → Sign in
├─ POST /api/v1/auth/register           → Sign up
├─ POST /api/v1/auth/forgot-password    → Password reset
├─ POST /api/v1/auth/refresh            → Token refresh (cookie)
├─ POST /webhooks/stripe                → Stripe webhooks
├─ GET  /docs                           → Swagger UI (non-prod)
└─ GET  /docs-json                      → OpenAPI spec (non-prod)

AUTHENTICATED (JWT or API Key):
├─ /api/v1/admin/*                      → All admin endpoints
├─ /api/v1/tools/*                      → Tool management
├─ /api/v1/organizations/*              → Org management
└─ /api/v1/users/*                      → User profile

PLATFORM ADMIN (requires platform_admin role):
├─ /api/v1/platform/*                   → All platform endpoints
└─ Separated by PlatformAdminGuard

GUARD STRATEGY:
├─ AuthGuard is NOT global (to avoid applying to public routes)
├─ Instead: applied per-controller with @UseGuards(AuthGuard)
├─ Public routes: no guard decorator
├─ This is more explicit than @Public() decorator + global guard
└─ Each controller declares its auth requirement clearly
```

---

## 19. Webhook Endpoint Special Handling

```
THE WEBHOOK ENDPOINT IS SPECIAL:

POST /webhooks/stripe receives:
├─ Unauthenticated requests (no JWT, no API key)
├─ Raw body required (for signature verification)
├─ No CORS needed (Stripe doesn't send Origin)
├─ No CSRF protection (Stripe can't include a CSRF token)
├─ No cookie parsing needed
├─ No validation pipe (raw JSON, not a DTO)
├─ Different rate limiting (higher — Stripe can burst)
├─ No API versioning prefix (/webhooks/stripe, not /api/v1/webhooks/stripe)

HOW WE HANDLE THIS:

1. setGlobalPrefix('api', { exclude: ['webhooks/stripe'] })
   → Webhook endpoint has no /api prefix

2. rawBody: true in NestFactory.create()
   → Raw body available for signature verification

3. @SkipThrottle() on webhook controller
   → Skip IP rate limiting (Stripe IPs are trusted)

4. No @UseGuards(AuthGuard)
   → Signature verification is the auth mechanism

5. No validation pipe
   → We parse the raw event, not a DTO
```

---

## 20. Response Envelope & Pagination Standards

### Paginated Response

```typescript
// src/common/dto/paginated-response.dto.ts

import { ApiProperty } from '@nestjs/swagger';

export class PaginatedResponse<T> {
  @ApiProperty()
  data: T[];

  @ApiProperty({ example: 100 })
  total: number;

  @ApiProperty({ example: 25 })
  limit: number;

  @ApiProperty({ example: 0 })
  offset: number;

  @ApiProperty({ example: true })
  hasMore: boolean;
}

// Usage in controllers:
@Get()
async listInvoices(
  @Query('limit', new DefaultValuePipe(25), ParseIntPipe) limit: number,
  @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
): Promise<PaginatedResponse<Invoice>> {
  const [data, total] = await Promise.all([
    this.prisma.db.invoice.findMany({ take: limit, skip: offset, orderBy: { createdAt: 'desc' } }),
    this.prisma.db.invoice.count({ where: { organizationId: orgId } }),
  ]);
  return { data, total, limit, offset, hasMore: offset + limit < total };
}
```

### Standard Query Parameters

```
PAGINATION:
├─ limit: number of items (default 25, max 100)
├─ offset: skip N items (default 0)
├─ Response includes: total, limit, offset, hasMore

SORTING:
├─ sort: field name (e.g., "createdAt", "name")
├─ order: "asc" or "desc" (default "desc")

FILTERING:
├─ Per-endpoint specific query params
├─ Example: GET /tools?status=active&search=weather

THESE ARE CONVENTIONS — enforced by shared DTOs, not a central service.
```

---

## 21. HTTP Client — Outbound Request Configuration

```typescript
// src/common/http/http-client.module.ts

import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';

@Module({
  imports: [
    HttpModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        timeout: 10000,          // 10s timeout for outbound calls
        maxRedirects: 3,
        headers: {
          'User-Agent': `MCP-Server/${config.get('APP_VERSION', '1.0.0')}`,
        },
      }),
    }),
  ],
  exports: [HttpModule],
})
export class AppHttpModule {}
```

---

## 22. Environment Configuration & Validation

```typescript
// src/config/env.validation.ts

import { plainToInstance } from 'class-transformer';
import { IsString, IsNumber, IsEnum, IsOptional, validateSync, Min, Max } from 'class-validator';

enum Environment {
  Development = 'development',
  Staging = 'staging',
  Production = 'production',
  Test = 'test',
}

class EnvironmentVariables {
  @IsEnum(Environment)
  NODE_ENV: Environment;

  @IsNumber()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsString()
  DATABASE_URL: string;

  @IsString()
  REDIS_URL: string;

  @IsString()
  JWT_ACCESS_SECRET: string;

  @IsString()
  JWT_REFRESH_SECRET: string;

  @IsString()
  COOKIE_SECRET: string;

  @IsString()
  CORS_ORIGINS: string;

  @IsString()
  FRONTEND_URL: string;

  @IsString()
  STRIPE_SECRET_KEY: string;

  @IsString()
  STRIPE_WEBHOOK_SECRET: string;

  @IsOptional()
  @IsString()
  LOG_LEVEL: string = 'info';
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validated, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const messages = errors.map(
      (e) => `${e.property}: ${Object.values(e.constraints || {}).join(', ')}`,
    );
    throw new Error(`Environment validation failed:\n${messages.join('\n')}`);
  }

  return validated;
}
```

```typescript
// src/app.module.ts — ConfigModule with validation

import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env.validation';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      // Fail fast: if env vars are missing, the app won't start
      // This prevents "it works in dev but crashes in prod" scenarios
    }),
    // ... other modules ...
  ],
})
export class AppModule {}
```

---

## 23. NestJS Module Architecture

### Module Structure

```
src/common/
├── common.module.ts                     # Imports and exports all common pieces
├── filters/
│   └── global-exception.filter.ts       # Unified error format
├── guards/
│   └── ip-rate-limit.guard.ts           # Global DDoS protection
├── interceptors/
│   ├── timeout.interceptor.ts           # Request timeout
│   └── response-logging.interceptor.ts  # Log response status + duration
├── middleware/
│   └── request-id.middleware.ts         # X-Request-Id propagation
├── health/
│   ├── health.controller.ts             # /health + /ready endpoints
│   └── redis.health.ts                  # Redis health indicator
├── dto/
│   ├── paginated-response.dto.ts        # Standard pagination envelope
│   └── pagination-query.dto.ts          # Standard pagination query params
├── decorators/
│   └── set-timeout.decorator.ts         # Per-route timeout override
├── http/
│   └── http-client.module.ts            # Outbound HTTP client config
├── logger/
│   └── logger.module.ts                 # nestjs-pino configuration
├── shutdown/
│   └── graceful-shutdown.service.ts     # Connection cleanup on SIGTERM
└── config/
    └── env.validation.ts                # Environment variable validation

src/
├── main.ts                              # Complete bootstrap
└── app.module.ts                        # Root module — wires everything
```

### AppModule — The Root

```typescript
// src/app.module.ts

import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { TerminusModule } from '@nestjs/terminus';
import { APP_GUARD } from '@nestjs/core';

// Config
import { validateEnv } from './config/env.validation';

// Common modules
import { AppLoggerModule } from './common/logger/logger.module';
import { AppHttpModule } from './common/http/http-client.module';
import { HealthController } from './common/health/health.controller';
import { RedisHealthIndicator } from './common/health/redis.health';
import { GracefulShutdownService } from './common/shutdown/graceful-shutdown.service';
import { GlobalIpRateLimitGuard } from './common/guards/ip-rate-limit.guard';

// Middleware
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';

// Feature modules
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './redis/redis.module';
import { AuthModule } from './auth/auth.module';
import { TenantModule } from './tenant/tenant.module';
import { FeaturesModule } from './features/features.module';
import { BillingModule } from './billing/billing.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { EmailModule } from './email/email.module';

@Module({
  imports: [
    // Global config with env validation
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),

    // Structured logging
    AppLoggerModule,

    // IP-based rate limiting
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'global', ttl: 60000, limit: 100 },
        { name: 'auth', ttl: 900000, limit: 15 },
      ],
    }),

    // Health checks
    TerminusModule,

    // Infrastructure
    DatabaseModule,
    RedisModule,
    AppHttpModule,
    EmailModule,

    // Feature modules
    AuthModule,
    TenantModule,
    FeaturesModule,
    BillingModule,
    WebhooksModule,
  ],
  controllers: [HealthController],
  providers: [
    RedisHealthIndicator,
    GracefulShutdownService,
    // Register IP rate limit guard globally
    { provide: APP_GUARD, useClass: GlobalIpRateLimitGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(RequestIdMiddleware)
      .forRoutes('*');
  }
}
```

---

## 24. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  THIS MODULE IS THE FOUNDATION LAYER                                │
│                                                                      │
│  Every request passes through it. Every response exits through it.  │
│                                                                      │
│  Auth Module 2:                                                      │
│  ├─ AuthGuard runs AFTER our IP rate limit guard                   │
│  ├─ Cookie-parser (our middleware) provides refresh token cookie    │
│  ├─ @Throttle({ auth: ... }) uses our throttler for brute force    │
│  └─ Auth errors formatted by our GlobalExceptionFilter              │
│                                                                      │
│  MT Module 1 (Tenant Context):                                      │
│  ├─ TenantContextMiddleware runs AFTER our RequestIdMiddleware      │
│  ├─ Tenant context is available in request logging                  │
│  └─ Middleware ordering defined in AppModule.configure()             │
│                                                                      │
│  MT Module 5 (Rate Limiting):                                       │
│  ├─ TenantRateLimitInterceptor runs AFTER our TimeoutInterceptor    │
│  ├─ Per-org limits add X-RateLimit-* headers (we expose them CORS) │
│  └─ 429 responses formatted by our GlobalExceptionFilter            │
│                                                                      │
│  Billing Module 4 (Webhooks):                                       │
│  ├─ rawBody: true enables Stripe signature verification             │
│  ├─ Webhook endpoint excluded from global prefix and auth           │
│  ├─ @SkipThrottle() bypasses our IP rate limiting                  │
│  └─ Webhook errors still go through GlobalExceptionFilter           │
│                                                                      │
│  ALL Modules:                                                        │
│  ├─ Errors formatted by GlobalExceptionFilter (unified JSON)        │
│  ├─ DTOs validated by GlobalValidationPipe (class-validator)        │
│  ├─ Requests logged by nestjs-pino (structured JSON)                │
│  ├─ Request IDs propagated via X-Request-Id header                  │
│  ├─ Health checks expose dependency status                          │
│  └─ Graceful shutdown cleans up all connections                     │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 25. Testing Strategy

### Test Categories

```
UNIT TESTS (~25 tests):
├─ GlobalExceptionFilter:
│  ├─ HttpException → correct status + message format
│  ├─ ValidationPipe error → 400 with details array
│  ├─ Prisma P2002 → 409 Conflict
│  ├─ Prisma P2025 → 404 Not Found
│  ├─ Prisma P2003 → 400 Bad Request
│  ├─ Unknown error → 500 with generic message
│  ├─ Stack trace included in dev, excluded in prod
│  └─ requestId included in every response
├─ TimeoutInterceptor:
│  ├─ Fast request → passes through
│  ├─ Slow request → 408 after timeout
│  └─ Custom @SetTimeout overrides default
├─ RequestIdMiddleware:
│  ├─ Generates ID when none provided
│  ├─ Uses existing X-Request-Id when present
│  └─ Sets X-Request-Id on response
├─ GlobalIpRateLimitGuard:
│  ├─ Under limit → allows request
│  ├─ Over limit → 429 with Retry-After
│  ├─ Health check → always allowed
│  └─ Different IPs tracked independently
├─ Environment validation:
│  ├─ Valid env → passes
│  ├─ Missing required var → throws with field name
│  └─ Invalid format → throws with message

INTEGRATION TESTS (~12 tests):
├─ Full request pipeline: request → middleware → guard → handler → response
├─ Error formatting: throw in handler → correct JSON error format
├─ CORS: preflight OPTIONS → correct headers
├─ Health check: /health returns 200
├─ Readiness: /ready returns 200 (with DB + Redis)
├─ Readiness: /ready returns 503 when DB is down
├─ Rate limiting: 101st request from same IP → 429
├─ Rate limiting: different IPs → independent counters
├─ Validation pipe: missing required field → 400 with details
├─ Validation pipe: unknown field → 400
├─ Request ID: generated and returned in response
├─ Compression: response has Content-Encoding: gzip

E2E TESTS (~5 tests):
├─ Full bootstrap: app starts, /health returns 200
├─ Swagger: /docs returns HTML (non-prod only)
├─ API versioning: /api/v1/pricing works, /api/v2/pricing returns 404
├─ Graceful shutdown: SIGTERM → in-flight requests complete
├─ Environment validation: missing DATABASE_URL → app fails to start
```

---

## 26. Security Considerations

```
SECURITY CHECKLIST:

□ Helmet adds all security headers (CSP, HSTS, X-Frame-Options, etc.)
□ CORS restricted to explicit frontend origins (never wildcard with credentials)
□ Stack traces hidden in production responses
□ Sensitive fields redacted from logs (password, token, authorization, cookie)
□ Request body size limited (Express default: 100 KB — sufficient for API)
□ IP rate limiting prevents brute force on auth endpoints (15/15min)
□ Global IP rate limiting prevents DDoS (100/60s per IP)
□ Environment validation fails fast on missing secrets
□ Swagger disabled in production
□ Health endpoints excluded from auth and rate limiting
□ Webhook endpoint excluded from CORS and CSRF
□ X-Request-Id cannot be spoofed for privilege (it's for tracing only)
□ Global validation pipe strips unknown fields (mass assignment prevention)
□ forbidNonWhitelisted rejects payloads with extra fields
□ Response compression doesn't apply to SSE/webhook streams
□ Graceful shutdown prevents connection leaks
```

---

## 27. Observability & Metrics

```
COUNTERS:
├─ http_requests_total{method, path, status}           — all requests
├─ http_request_errors_total{method, path, status}     — 4xx + 5xx
├─ http_rate_limited_total{type}                       — IP rate limit hits
│  type: "global" or "auth"
├─ http_validation_errors_total{path}                  — DTO validation failures

HISTOGRAMS:
├─ http_request_duration_seconds{method, path, status} — request latency
├─ http_response_size_bytes{method, path}              — response body size

GAUGES:
├─ http_active_requests                                — in-flight requests
├─ nodejs_heap_used_bytes                              — memory usage
├─ nodejs_eventloop_lag_seconds                        — event loop health

LOG LEVELS:
├─ ERROR: unhandled exceptions, 500s, dependency failures
├─ WARN: 4xx client errors, rate limit near-misses
├─ INFO: request completed (method, url, status, duration)
├─ DEBUG: detailed request/response data (dev only)
└─ Health check requests excluded from INFO logging (noise)
```

---

## 28. Configuration Reference

### Environment Variables

| Variable | Required | Default | Description |
|----------|:--------:|---------|-------------|
| `NODE_ENV` | yes | — | `development` / `staging` / `production` / `test` |
| `PORT` | no | `3000` | Server listen port |
| `DATABASE_URL` | yes | — | PostgreSQL connection string |
| `REDIS_URL` | yes | — | Redis connection string |
| `JWT_ACCESS_SECRET` | yes | — | RS256 private key or HMAC secret |
| `JWT_REFRESH_SECRET` | yes | — | Refresh token signing secret |
| `COOKIE_SECRET` | yes | — | Cookie signing secret |
| `CORS_ORIGINS` | yes | — | Comma-separated allowed origins |
| `FRONTEND_URL` | yes | — | Frontend URL for redirects |
| `STRIPE_SECRET_KEY` | yes | — | Stripe API secret key |
| `STRIPE_WEBHOOK_SECRET` | yes | — | Stripe webhook signing secret |
| `LOG_LEVEL` | no | `info` | `debug` / `info` / `warn` / `error` |
| `APP_VERSION` | no | `1.0.0` | For User-Agent in outbound requests |

---

## 29. Execution Order

### Phase P1 — Bootstrap & Config (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Environment validation (env.validation.ts) | 1.5h | — |
| P1.2 | AppLoggerModule (nestjs-pino setup + redaction) | 2h | — |
| P1.3 | RequestIdMiddleware | 0.5h | — |
| P1.4 | main.ts bootstrap (complete production config) | 2h | P1.1-P1.3 |
| P1.5 | CORS configuration (from env) | 0.5h | P1.4 |
| P1.6 | Helmet security headers | 1h | P1.4 |
| P1.7 | Compression middleware | 0.5h | P1.4 |

### Phase P2 — Error Handling & Validation (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | GlobalExceptionFilter (all error types) | 3h | P1.3 |
| P2.2 | Prisma error mapping (P2002, P2025, P2003) | 1h | P2.1 |
| P2.3 | GlobalValidationPipe setup | 0.5h | P1.4 |
| P2.4 | PaginatedResponse DTO + PaginationQuery DTO | 1h | — |
| P2.5 | Unit tests: exception filter, validation pipe | 2.5h | P2.1-P2.3 |

### Phase P3 — Rate Limiting & Timeouts (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | ThrottlerModule config (global + auth tiers) | 1.5h | — |
| P3.2 | GlobalIpRateLimitGuard (IP extraction, skip health) | 1.5h | P3.1 |
| P3.3 | TimeoutInterceptor + @SetTimeout decorator | 1h | — |
| P3.4 | ResponseLoggingInterceptor | 1h | P1.2 |
| P3.5 | Unit tests: rate limiting, timeout | 2h | P3.2-P3.4 |

### Phase P4 — Health Checks & Swagger (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | HealthController (liveness + readiness) | 1.5h | — |
| P4.2 | RedisHealthIndicator | 0.5h | P4.1 |
| P4.3 | Swagger / OpenAPI configuration | 1.5h | P1.4 |
| P4.4 | API versioning setup | 0.5h | P1.4 |
| P4.5 | GracefulShutdownService | 1h | — |

### Phase P5 — Integration & Wiring (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | AppModule — wire all middleware, guards, interceptors | 1.5h | All |
| P5.2 | Webhook endpoint special handling (exclude from prefix, CORS, throttle) | 0.5h | P5.1 |
| P5.3 | AppHttpModule (outbound request config) | 0.5h | — |
| P5.4 | Integration tests: full pipeline | 3h | All |
| P5.5 | E2E tests: bootstrap, health, shutdown | 2h | All |

### Total Estimated Effort: ~36 hours (~4.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `helmet` | `^8.x` | Security headers (CSP, HSTS, X-Frame-Options) | ❌ NEW |
| `compression` | `^1.x` | Response gzip/brotli compression | ❌ NEW |
| `nestjs-pino` | `^4.x` | Structured JSON logging (Pino integration) | ❌ NEW |
| `pino-pretty` | `^13.x` | Dev-mode pretty log output | ❌ NEW (devDep) |
| `pino-http` | `^10.x` | HTTP request/response logging | ❌ NEW (peer dep of nestjs-pino) |
| `@nestjs/swagger` | `^8.x` | OpenAPI / Swagger documentation | ❌ NEW |
| `@nestjs/terminus` | `^10.x` | Health checks (liveness + readiness) | ❌ NEW |
| `@nestjs/throttler` | `^6.x` | IP-based rate limiting | ✅ (MT Module 5) |
| `@nest-lab/throttler-storage-redis` | `^0.5.x` | Redis storage for throttler | ❌ NEW |
| `@nestjs/config` | `^3.x` | Environment variable management | ✅ |
| `@nestjs/axios` | `^3.x` | Outbound HTTP client | ❌ NEW |
| `class-validator` | `^0.14.x` | DTO validation decorators | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |
| `cookie-parser` | `^1.x` | Parse cookies from requests | ✅ (Auth Module 3) |

New npm dependencies: **8** (5 production + 1 dev + 2 peer).

---

> **This module is the foundation.** It must be implemented BEFORE or alongside the first feature module. Every other module's controllers, guards, and interceptors plug into the pipeline defined here. The main.ts bootstrap, the global exception filter, the request logging, and the health checks are non-negotiable for production readiness.

> **What this module does NOT cover** (handled elsewhere): Per-tenant rate limiting (MT Module 5), authentication logic (Auth Module 2), tenant context resolution (MT Module 1), Stripe webhook signature verification (Billing Module 4). This module provides the GLOBAL layer; those modules provide the BUSINESS layer.
