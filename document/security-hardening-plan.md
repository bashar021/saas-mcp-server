# Security Hardening — The Defense-in-Depth Perimeter

## Execution amendment — 2026-10-26

- **Plan ID / stage:** CORE / C; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH, RBAC, GW. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own hardening; the immediate MCP runtime work is specified in mcp-runtime-hardening-plan.md.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Do not wait for billing, IP intelligence or every future module to secure the current executor. Do not log raw upstream error bodies.
- **Acceptance gate:** SSRF rebinding, redirect, timeout, cancellation, size limits, credential separation, regex abuse and no-secret-log regression tests pass.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partially implemented in backend; completion gates remain — see implementation-status.html
> **Last updated**: 2026-10-31
> **Scope**: The technical security hardening layer that closes every gap between "we have auth and encryption" and "we are production-hardened against OWASP Top 10, bot abuse, supply chain attacks, and infrastructure probes." Covers: HTTP security headers (helmet + CSP reporting + Permissions-Policy + SRI), request hardening (payload size limits, Content-Type enforcement, HTTP method restriction, header size limits, slow POST protection), SSRF protection (URL validation for all outbound requests), open redirect prevention, session fixation protection, DNS rebinding guards, automated dependency scanning (npm audit + Snyk in CI), SAST tooling (ESLint security plugin + semgrep), secret scanning (git-secrets + gitleaks in pre-commit), WAF/CDN layer (Cloudflare), request ID integrity, Express trust proxy configuration, security.txt (RFC 9116), automated JWT key rotation, server fingerprint removal, and the security response runbook. This module hardens EVERYTHING that the other 25 modules built.  
> **NOT to be confused with**: Compliance & Data Privacy (legal/regulatory — GDPR, CCPA, consent). This module is TECHNICAL security — headers, middleware, scanning, hardening. The two are complementary.  
> **Depends on**: AUTH, RBAC, GW; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · helmet · csurf · express · Cloudflare (WAF/CDN) · gitleaks · eslint-plugin-security · semgrep · npm audit · Snyk

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Defense in Depth](#2-architecture-overview--defense-in-depth)
3. [Design Decisions — Layers, Not Silver Bullets](#3-design-decisions--layers-not-silver-bullets)
4. [HTTP Security Headers — The First Line](#4-http-security-headers--the-first-line)
5. [Content Security Policy — Reporting & Enforcement](#5-content-security-policy--reporting--enforcement)
6. [Permissions-Policy Header](#6-permissions-policy-header)
7. [Subresource Integrity (SRI)](#7-subresource-integrity-sri)
8. [Request Hardening — Payload & Content Controls](#8-request-hardening--payload--content-controls)
9. [SSRF Protection — Outbound Request Validation](#9-ssrf-protection--outbound-request-validation)
10. [Open Redirect Prevention](#10-open-redirect-prevention)
11. [Session Fixation & Cookie Hardening](#11-session-fixation--cookie-hardening)
12. [DNS Rebinding Protection](#12-dns-rebinding-protection)
13. [Express Trust Proxy & Request ID Integrity](#13-express-trust-proxy--request-id-integrity)
14. [Server Fingerprint Removal](#14-server-fingerprint-removal)
15. [WAF & CDN Layer — Cloudflare](#15-waf--cdn-layer--cloudflare)
16. [Automated Dependency Scanning — npm audit & Snyk](#16-automated-dependency-scanning--npm-audit--snyk)
17. [SAST — Static Analysis Security Testing](#17-sast--static-analysis-security-testing)
18. [Secret Scanning — Pre-Commit & CI](#18-secret-scanning--pre-commit--ci)
19. [Automated JWT Key Rotation](#19-automated-jwt-key-rotation)
20. [Security.txt — RFC 9116 Responsible Disclosure](#20-securitytxt--rfc-9116-responsible-disclosure)
21. [Security Response Runbook](#21-security-response-runbook)
22. [Secure Defaults Middleware Stack](#22-secure-defaults-middleware-stack)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [OWASP Top 10 Coverage Map](#25-owasp-top-10-coverage-map)
26. [Security Considerations — Meta-Security](#26-security-considerations--meta-security)
27. [Testing Strategy](#27-testing-strategy)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — SECURITY IS STRONG BUT INCOMPLETE:

WHAT EXISTS (across 12+ modules):
├─ Auth: Argon2id passwords, JWT RS256, MFA (TOTP + WebAuthn), brute force lockout
├─ Sessions: HttpOnly Secure SameSite=Strict cookies, CSRF double-submit
├─ Encryption: 4-layer (at-rest, in-transit, app-level AES-256-GCM, column-level)
├─ Input validation: class-validator + forbidNonWhitelisted
├─ Rate limiting: 4-layer (global IP, endpoint, per-tenant, account lockout)
├─ IP security: allowlist, blocklist, anomaly detection, GeoIP
├─ Error handling: no stack traces in prod, anti-enumeration
├─ Logging: PII redaction in pino + Sentry
├─ Headers: helmet planned (CSP, HSTS, X-Frame-Options, etc.)
├─ Timeouts: 30s default, per-route override
├─ Webhook security: HMAC-SHA256 both inbound + outbound
└─ API keys: SHA-256 hashed, shown once, max-age enforcement

WHAT IS MISSING (this module fills):
├─ ❌ No CSP violation reporting (policy exists but violations go undetected)
├─ ❌ No Permissions-Policy header (camera, microphone, geolocation unrestricted)
├─ ❌ No SRI on CDN scripts (Ant Design, React loaded without integrity checks)
├─ ❌ No explicit payload size limits (Express 100KB default, undocumented)
├─ ❌ No Content-Type enforcement (server accepts any content type)
├─ ❌ No HTTP method restriction (TRACE, OPTIONS abuse possible)
├─ ❌ No header size limits (oversized headers → memory pressure)
├─ ❌ No SSRF protection on outbound requests (backend service URLs, data export)
├─ ❌ No open redirect protection (redirect_to parameter could be external)
├─ ❌ No DNS rebinding guards (Host header validation missing)
├─ ❌ No trust proxy config documented (IP extraction may be wrong)
├─ ❌ No request ID spoofing prevention (X-Request-Id accepted from clients)
├─ ❌ No server fingerprint removal (NestJS version leaks)
├─ ❌ No WAF/CDN layer (no Cloudflare, no AWS WAF)
├─ ❌ No automated dependency scanning in CI (npm audit manual)
├─ ❌ No SAST tooling (no eslint-plugin-security, no semgrep, no CodeQL)
├─ ❌ No secret scanning (no gitleaks, no git-secrets in pre-commit)
├─ ❌ No automated JWT key rotation (planned but not implemented)
├─ ❌ No security.txt (RFC 9116 — responsible disclosure contact)
├─ ❌ No security response runbook (what to do when something happens)
├─ ❌ No slow POST / slowloris mitigation beyond timeout
└─ ❌ No formal OWASP coverage map (which attack → which defense)

THIS IS NOT OPTIONAL:
├─ OWASP Top 10 covers 90% of real-world attacks
├─ Supply chain attacks (npm packages) are the #1 growing vector
├─ SSRF is the #1 server-side vulnerability in cloud-native apps
├─ Missing headers = automatic failure in security audits
├─ Enterprise customers run automated scanners (Qualys, Nessus, Detectify)
├─ One missing header = "your platform failed our security review"
└─ This module ensures we PASS automated security scans
```

---

## 2. Architecture Overview — Defense in Depth

```
┌──────────────────────────────────────────────────────────────────────┐
│  DEFENSE IN DEPTH — 7 LAYERS                                       │
│                                                                      │
│  LAYER 1: EDGE (Cloudflare)                                        │
│  ├─ DDoS protection (L3/L4/L7)                                    │
│  ├─ WAF rules (OWASP Core Rule Set)                               │
│  ├─ Bot management (challenge page for suspicious traffic)         │
│  ├─ SSL termination (TLS 1.3)                                     │
│  ├─ Rate limiting (global, before our server)                      │
│  └─ GeoIP blocking (block entire countries if needed)              │
│                                                                      │
│  LAYER 2: TRANSPORT                                                 │
│  ├─ TLS 1.2+ (sslmode=require for DB, HTTPS only for API)        │
│  ├─ HSTS (max-age=31536000, includeSubDomains, preload)           │
│  ├─ Certificate pinning (Cloudflare origin cert)                   │
│  └─ HTTP → HTTPS redirect (at Cloudflare edge)                    │
│                                                                      │
│  LAYER 3: HTTP HEADERS (helmet + custom)                           │
│  ├─ CSP (with violation reporting)                                 │
│  ├─ X-Frame-Options: DENY                                          │
│  ├─ X-Content-Type-Options: nosniff                                │
│  ├─ Referrer-Policy: strict-origin-when-cross-origin               │
│  ├─ Permissions-Policy (restrict browser APIs)                     │
│  └─ Cross-Origin-* headers (CORP, COEP, COOP)                    │
│                                                                      │
│  LAYER 4: REQUEST VALIDATION                                       │
│  ├─ Content-Type enforcement (application/json only)               │
│  ├─ Payload size limits (1MB default, 5MB file upload)            │
│  ├─ Header size limits (8KB)                                       │
│  ├─ HTTP method restriction (GET, POST, PATCH, PUT, DELETE only)  │
│  ├─ Request ID integrity (generate, don't trust client)           │
│  ├─ Host header validation (DNS rebinding protection)              │
│  └─ class-validator + whitelist: true + forbidNonWhitelisted       │
│                                                                      │
│  LAYER 5: APPLICATION SECURITY                                     │
│  ├─ CSRF (double-submit cookie)                                    │
│  ├─ SSRF protection (outbound URL validation)                     │
│  ├─ Open redirect prevention                                       │
│  ├─ Session fixation protection                                    │
│  ├─ Rate limiting (4-layer)                                        │
│  ├─ Brute force protection (account lockout)                      │
│  └─ Error response sanitization (no stack traces)                  │
│                                                                      │
│  LAYER 6: DATA SECURITY                                            │
│  ├─ Encryption at rest (AES-256)                                   │
│  ├─ Application encryption (AES-256-GCM)                           │
│  ├─ Password hashing (Argon2id)                                    │
│  ├─ RLS (row-level security in PostgreSQL)                         │
│  ├─ PII redaction in logs                                          │
│  └─ Key rotation (JWT RS256 keys, webhook secrets)                │
│                                                                      │
│  LAYER 7: SUPPLY CHAIN & CI                                       │
│  ├─ npm audit (automated in CI)                                    │
│  ├─ Snyk scanning (automated in CI)                                │
│  ├─ Secret scanning (gitleaks pre-commit + CI)                    │
│  ├─ SAST (eslint-plugin-security + semgrep)                       │
│  ├─ Dependency lockfile integrity (package-lock.json)              │
│  └─ Docker image scanning (trivy)                                  │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Layers, Not Silver Bullets

```
PRINCIPLE: NO SINGLE DEFENSE IS SUFFICIENT

Every attack vector has AT LEAST 2 mitigations:
├─ XSS: CSP + input sanitization + output encoding
├─ CSRF: SameSite=Strict cookies + double-submit token + origin check
├─ SQL injection: Prisma parameterized queries + RLS + input validation
├─ SSRF: URL validation + private IP block + DNS resolution check
├─ Brute force: rate limiting + account lockout + MFA
├─ Session hijacking: HttpOnly cookies + device fingerprint + short JWT expiry
├─ Supply chain: npm audit + Snyk + lockfile integrity + SRI
└─ DDoS: Cloudflare + server-side rate limiting + timeout + graceful degradation

WHAT WE BUILD vs. WHAT WE BUY:

BUILD (in-app middleware + guards):
├─ Request hardening middleware (Content-Type, size, method, headers)
├─ SSRF protection service (URL validation for outbound requests)
├─ Open redirect guard
├─ DNS rebinding guard (Host header validation)
├─ Request ID generator (replace client-supplied IDs)
├─ JWT key rotation automation (key-rotation.service.ts)
├─ Security response runbook
└─ All NestJS guards, interceptors, middleware

BUY / USE EXTERNAL (not in-app code):
├─ Cloudflare: WAF, DDoS, bot management, SSL, CDN
├─ Snyk: dependency vulnerability scanning
├─ gitleaks: secret scanning
├─ semgrep: SAST rules
├─ npm audit: built into npm (free)
└─ trivy: Docker image scanning (free)

WHY NOT AWS WAF (instead of Cloudflare):
├─ Cloudflare: $20/mo pro plan includes WAF + DDoS + CDN + SSL + analytics
├─ AWS WAF: $5/mo base + $1/M requests + rule costs → more expensive at scale
├─ Cloudflare: simpler setup (DNS change), no AWS coupling
├─ Cloudflare: better bot management, faster global edge
├─ If already deep in AWS: AWS WAF is fine too (same rules)
└─ VERDICT: Cloudflare Pro for now; re-evaluate at >10M req/month
```

---

## 4. HTTP Security Headers — The First Line

```typescript
// src/common/middleware/security-headers.middleware.ts
// This EXTENDS the existing helmet config from API Gateway plan

import helmet from 'helmet';
import { NestExpressApplication } from '@nestjs/platform-express';

export function configureSecurityHeaders(app: NestExpressApplication) {
  app.use(
    helmet({
      // Content-Security-Policy (detailed in Section 5)
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'", 'https://api.stripe.com'],
          frameSrc: ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: [],
          reportUri: '/api/csp-report',
        },
      },

      // Strict Transport Security
      strictTransportSecurity: {
        maxAge: 31536000,       // 1 year
        includeSubDomains: true,
        preload: true,          // Submit to HSTS preload list
      },

      // Prevent clickjacking
      frameguard: { action: 'deny' },

      // Prevent MIME sniffing
      noSniff: true,

      // Control referrer information
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },

      // Prevent cross-origin embedding (except Stripe iframes)
      crossOriginEmbedderPolicy: false, // disabled — Stripe iframes need cross-origin

      // Cross-origin resource policy
      crossOriginResourcePolicy: { policy: 'same-origin' },

      // Cross-origin opener policy
      crossOriginOpenerPolicy: { policy: 'same-origin' },

      // Prevent Adobe Flash/PDF cross-domain requests
      permittedCrossDomainPolicies: { permittedPolicies: 'none' },

      // Disable DNS prefetching
      dnsPrefetchControl: { allow: false },

      // Prevent IE from executing downloads in site context
      ieNoOpen: true,

      // Remove X-Powered-By header (see Section 14)
      hidePoweredBy: true,
    }),
  );
}
```

```
HEADER SUMMARY:

Header                              │ Value                                    │ Purpose
────────────────────────────────────┼──────────────────────────────────────────┼────────────────────
Content-Security-Policy             │ (see Section 5)                          │ Prevent XSS, injection
Strict-Transport-Security           │ max-age=31536000; includeSubDomains; pre │ Force HTTPS
X-Frame-Options                     │ DENY                                     │ Prevent clickjacking
X-Content-Type-Options              │ nosniff                                  │ Prevent MIME sniffing
Referrer-Policy                     │ strict-origin-when-cross-origin          │ Control referrer leaks
Permissions-Policy                  │ (see Section 6)                          │ Restrict browser APIs
Cross-Origin-Resource-Policy        │ same-origin                              │ Prevent cross-origin reads
Cross-Origin-Opener-Policy          │ same-origin                              │ Isolate browsing context
X-DNS-Prefetch-Control              │ off                                      │ Prevent DNS info leaks
X-Permitted-Cross-Domain-Policies   │ none                                     │ Block Flash/PDF loading
X-Download-Options                  │ noopen                                   │ IE download safety
X-Powered-By                        │ (removed)                                │ Hide server tech stack
```

---

## 5. Content Security Policy — Reporting & Enforcement

```
CSP REPORTING:

WHY:
├─ CSP blocks malicious scripts — but we need to KNOW when it blocks something
├─ CSP violations may indicate: XSS attempt, broken feature, misconfigured CDN
├─ Without reporting: CSP fails silently (you never know it's working)
├─ With reporting: every violation is logged → analyzed → triaged
└─ CSP report-uri is REQUIRED for security audits (SOC 2, pentests)

HOW:

1. CSP directive includes: reportUri: '/api/csp-report'

2. Browser sends violation report as POST with Content-Type: application/csp-report

3. Backend endpoint receives, validates, logs, and alerts:
```

```typescript
// src/security/controllers/csp-report.controller.ts

import { Controller, Post, Body, Req, HttpCode, Logger } from '@nestjs/common';

interface CspViolationReport {
  'csp-report': {
    'document-uri': string;
    'referrer': string;
    'violated-directive': string;
    'effective-directive': string;
    'original-policy': string;
    'blocked-uri': string;
    'status-code': number;
    'source-file'?: string;
    'line-number'?: number;
    'column-number'?: number;
  };
}

@Controller('api/csp-report')
export class CspReportController {
  private readonly logger = new Logger(CspReportController.name);

  @Post()
  @HttpCode(204)
  async receiveReport(@Body() body: CspViolationReport, @Req() req: any) {
    const report = body['csp-report'];
    if (!report) return;

    // Log the violation
    this.logger.warn({
      type: 'csp_violation',
      documentUri: report['document-uri'],
      violatedDirective: report['violated-directive'],
      blockedUri: report['blocked-uri'],
      sourceFile: report['source-file'],
      lineNumber: report['line-number'],
      ip: req.ip,
    });

    // Prometheus counter
    // csp_violations_total{directive, blocked_uri_domain}
  }
}
```

```
CSP REPORT-ONLY MODE (for rollout):

Phase 1: Content-Security-Policy-Report-Only (doesn't block, just reports)
├─ Deploy CSP in report-only mode
├─ Collect violations for 2 weeks
├─ Fix false positives (legitimate resources being reported)
└─ Tune directives based on real traffic

Phase 2: Content-Security-Policy (enforcing, with reporting)
├─ Switch from report-only to enforcing
├─ Keep reporting active for ongoing monitoring
└─ Alert on spike in violations (may indicate attack)

RATE LIMITING CSP REPORTS:
├─ Browsers can send MANY reports per page (one per violation)
├─ Rate limit: max 100 reports / minute per IP
├─ Deduplicate: same violation from same IP within 5 minutes → count, don't store
└─ This prevents report flooding from a single user with a broken extension
```

---

## 6. Permissions-Policy Header

```
WHAT:

Permissions-Policy (formerly Feature-Policy) restricts which browser APIs
can be used on the page. A SaaS admin dashboard has NO reason to access
the camera, microphone, geolocation, USB, or other device APIs.

CONFIGURATION:

Permissions-Policy:
  camera=(),
  microphone=(),
  geolocation=(),
  payment=(self "https://js.stripe.com"),
  usb=(),
  bluetooth=(),
  magnetometer=(),
  gyroscope=(),
  accelerometer=(),
  autoplay=(),
  fullscreen=(self),
  picture-in-picture=()
```

```typescript
// Added as custom middleware (helmet doesn't set Permissions-Policy)

// src/common/middleware/permissions-policy.middleware.ts

import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

@Injectable()
export class PermissionsPolicyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    res.setHeader(
      'Permissions-Policy',
      [
        'camera=()',
        'microphone=()',
        'geolocation=()',
        'payment=(self "https://js.stripe.com")',
        'usb=()',
        'bluetooth=()',
        'magnetometer=()',
        'gyroscope=()',
        'accelerometer=()',
        'autoplay=()',
        'fullscreen=(self)',
        'picture-in-picture=()',
        'display-capture=()',
        'screen-wake-lock=()',
      ].join(', '),
    );
    next();
  }
}
```

```
WHY EACH RESTRICTION:
├─ camera=(): no webcam access (we don't need it)
├─ microphone=(): no mic access (we don't need it)
├─ geolocation=(): no GPS (IP-based geo is sufficient)
├─ payment=(self "js.stripe.com"): only Stripe can use Payment Request API
├─ usb=(): no WebUSB (no hardware integrations)
├─ display-capture=(): no screen sharing/capture
└─ If we add a feature needing these → add to policy, don't remove it
```

---

## 7. Subresource Integrity (SRI)

```
WHAT:

SRI ensures that scripts loaded from CDNs haven't been tampered with.
If an attacker compromises a CDN and modifies a script, the browser will
refuse to execute it because the hash won't match.

WHERE:

Frontend (Vite build):
├─ Ant Design (loaded from CDN? No — bundled by Vite)
├─ React (loaded from CDN? No — bundled by Vite)
├─ Most of our scripts are bundled → SRI is automatic via Vite hashing
├─ External CDN scripts (if any): add integrity attribute
└─ Vite plugin: vite-plugin-sri (generates integrity hashes for built chunks)

HOW:

// vite.config.ts
import sri from 'vite-plugin-sri';

export default defineConfig({
  plugins: [
    react(),
    sri(),  // Adds integrity="sha384-..." to all <script> and <link> tags
  ],
});

FOR MANUALLY LOADED CDN SCRIPTS (if any):
<script
  src="https://cdnjs.cloudflare.com/ajax/libs/some-lib/1.0.0/lib.min.js"
  integrity="sha384-[hash]"
  crossorigin="anonymous"
></script>

GENERATING SRI HASHES:
├─ Command: npx ssri --algorithms sha384 < file.js
├─ Or: openssl dgst -sha384 -binary file.js | openssl base64 -A
├─ Store hashes in a config file for auditing
└─ Verify on each dependency update

NOTE:
├─ SRI only applies to scripts loaded via <script src="...">
├─ Inline scripts don't need SRI (they're part of the document)
├─ Bundled scripts (Vite output) → use content hash filenames (equivalent protection)
└─ SRI + CSP together = belt and suspenders for script integrity
```

---

## 8. Request Hardening — Payload & Content Controls

```typescript
// src/common/middleware/request-hardening.middleware.ts

import { Injectable, NestMiddleware, BadRequestException } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

// --- 1. CONTENT-TYPE ENFORCEMENT ---

@Injectable()
export class ContentTypeMiddleware implements NestMiddleware {
  private readonly ALLOWED_CONTENT_TYPES = [
    'application/json',
    'multipart/form-data',         // File uploads
    'application/x-www-form-urlencoded', // Stripe webhooks
    'application/csp-report',      // CSP violation reports
  ];

  use(req: Request, res: Response, next: NextFunction) {
    // Skip for requests without body
    if (['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(req.method)) {
      return next();
    }

    const contentType = req.headers['content-type']?.split(';')[0]?.trim();

    if (contentType && !this.ALLOWED_CONTENT_TYPES.includes(contentType)) {
      throw new BadRequestException(`Unsupported Content-Type: ${contentType}`);
    }

    next();
  }
}

// --- 2. HTTP METHOD RESTRICTION ---

@Injectable()
export class HttpMethodMiddleware implements NestMiddleware {
  private readonly ALLOWED_METHODS = new Set([
    'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD',
  ]);

  use(req: Request, res: Response, next: NextFunction) {
    if (!this.ALLOWED_METHODS.has(req.method)) {
      res.status(405).json({ message: 'Method Not Allowed' });
      return;
    }
    next();
  }
}
```

```typescript
// src/main.ts — bootstrap additions

import express from 'express';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // For Stripe webhook signature verification
  });

  // --- PAYLOAD SIZE LIMITS ---
  // Must be set BEFORE any body parser middleware
  app.use(express.json({
    limit: '1mb',    // API requests: 1MB max
  }));
  app.use(express.urlencoded({
    extended: true,
    limit: '1mb',
  }));

  // File upload limits handled by multer per-route:
  // avatars: 5MB (Settings plan)
  // data exports: no upload (download only)
  // Webhook payloads (inbound): 64KB (Stripe's max)

  // --- HEADER SIZE LIMITS ---
  // Node.js/Express default maxHeadersCount: 2000
  // Node.js default maxHeaderSize: 16KB
  // We tighten to 8KB:
  // Set via: node --max-http-header-size=8192 dist/main.js
  // Or in Dockerfile: CMD ["node", "--max-http-header-size=8192", "dist/main.js"]

  // --- PARAMETER POLLUTION PREVENTION ---
  // Handled by class-validator: DTOs accept only defined fields
  // forbidNonWhitelisted rejects extra query/body parameters

  // --- REQUEST TIMEOUT (already exists) ---
  // TimeoutInterceptor: 30s default, 120s file upload, 5s health

  // --- SLOW POST / SLOWLORIS ---
  // Node.js default: server.headersTimeout = 60s, server.requestTimeout = 300s
  // Tighten:
  const server = app.getHttpServer();
  server.headersTimeout = 30_000;   // 30 seconds to send headers
  server.requestTimeout = 120_000;  // 120 seconds for full request
  server.keepAliveTimeout = 65_000; // 65 seconds (slightly > Cloudflare's 60s)
  server.maxRequestsPerSocket = 1000; // Prevent single connection abuse

  // --- TRUST PROXY (see Section 13) ---
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');

  // ... existing bootstrap code ...
}
```

```
PAYLOAD SIZE MATRIX:

Endpoint Pattern         │ Max Body Size │ Reason
─────────────────────────┼───────────────┼──────────────────
API (default)            │ 1 MB          │ No API request should exceed this
File upload (avatar)     │ 5 MB          │ Sharp processes to 256x256 WebP
Stripe webhook (inbound) │ 64 KB         │ Stripe's maximum payload size
CSP report               │ 10 KB         │ Violation reports are small
SSE endpoint             │ 0 (no body)   │ Server-sent events have no request body
Health checks            │ 0 (no body)   │ GET only

WHY 1MB DEFAULT (not Express's 100KB):
├─ Tool definitions with complex JSON schemas can exceed 100KB
├─ Batch operations (invite 10 members) need more room
├─ 1MB is generous for API but blocks multi-GB abuse uploads
├─ File uploads use per-route multer config (not this limit)
└─ NEVER increase this without security review
```

---

## 9. SSRF Protection — Outbound Request Validation

```
WHAT IS SSRF:

Server-Side Request Forgery — an attacker tricks the server into
making HTTP requests to INTERNAL resources (databases, cloud metadata,
admin panels) by supplying a malicious URL.

WHERE WE ARE VULNERABLE:
├─ Wizard Step 4: "Test Connection" → user supplies backend service URL
├─ Webhook delivery: tenant registers a webhook endpoint URL
├─ OAuth callbacks: redirect URIs (already validated by OAuth providers)
├─ Data export: S3 URL generation (internal, not user-supplied)
└─ ANY endpoint that fetches a user-supplied URL

THE FIX:
```

```typescript
// src/common/security/ssrf-guard.service.ts

import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { lookup } from 'dns/promises';
import { URL } from 'url';
import * as net from 'net';

@Injectable()
export class SsrfGuardService {
  private readonly logger = new Logger(SsrfGuardService.name);

  // RFC 1918 + RFC 6598 + loopback + link-local + metadata
  private readonly BLOCKED_CIDRS = [
    '10.0.0.0/8',         // Private (Class A)
    '172.16.0.0/12',      // Private (Class B)
    '192.168.0.0/16',     // Private (Class C)
    '127.0.0.0/8',        // Loopback
    '0.0.0.0/8',          // "This" network
    '169.254.0.0/16',     // Link-local + AWS metadata (169.254.169.254)
    '100.64.0.0/10',      // Carrier-grade NAT (RFC 6598)
    '192.0.0.0/24',       // IETF protocol assignments
    '192.0.2.0/24',       // Documentation (TEST-NET-1)
    '198.51.100.0/24',    // Documentation (TEST-NET-2)
    '203.0.113.0/24',     // Documentation (TEST-NET-3)
    '224.0.0.0/4',        // Multicast
    '240.0.0.0/4',        // Reserved
    '255.255.255.255/32', // Broadcast
  ];

  private readonly BLOCKED_IPV6 = [
    '::1/128',       // Loopback
    'fc00::/7',      // Unique local
    'fe80::/10',     // Link-local
    '::ffff:0:0/96', // IPv4-mapped (catches IPv4 private ranges in IPv6)
  ];

  private readonly BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'metadata.google.internal',       // GCP metadata
    'metadata.google.com',
    'kubernetes.default.svc',         // K8s service
    'kubernetes.default',
  ]);

  private readonly ALLOWED_SCHEMES = new Set(['http:', 'https:']);

  async validateUrl(rawUrl: string): Promise<URL> {
    // 1. Parse URL
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new BadRequestException('Invalid URL format.');
    }

    // 2. Check scheme (only HTTP/HTTPS)
    if (!this.ALLOWED_SCHEMES.has(url.protocol)) {
      throw new BadRequestException('Only HTTP and HTTPS URLs are allowed.');
    }

    // 3. Block known dangerous hostnames
    const hostname = url.hostname.toLowerCase();
    if (this.BLOCKED_HOSTNAMES.has(hostname)) {
      throw new BadRequestException('This hostname is not allowed.');
    }

    // 4. Block IP addresses in URL (force DNS resolution for validation)
    if (net.isIP(hostname)) {
      if (this.isPrivateIp(hostname)) {
        throw new BadRequestException('Private IP addresses are not allowed.');
      }
    }

    // 5. DNS resolution check (the critical step)
    // Resolve hostname → IP, then check if IP is private
    // This prevents DNS rebinding: attacker's domain resolves to 169.254.169.254
    try {
      const { address } = await lookup(hostname);
      if (this.isPrivateIp(address)) {
        this.logger.warn(
          `SSRF blocked: ${hostname} resolved to private IP ${address}`,
        );
        throw new BadRequestException('This URL resolves to a private network address.');
      }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Could not resolve hostname.');
    }

    // 6. Block dangerous ports
    const port = parseInt(url.port || (url.protocol === 'https:' ? '443' : '80'));
    const BLOCKED_PORTS = new Set([25, 465, 587, 22, 23, 3306, 5432, 6379, 27017]);
    if (BLOCKED_PORTS.has(port)) {
      throw new BadRequestException('This port is not allowed.');
    }

    return url;
  }

  private isPrivateIp(ip: string): boolean {
    // Check IPv4
    if (net.isIPv4(ip)) {
      return this.BLOCKED_CIDRS.some((cidr) => this.ipInCidr(ip, cidr));
    }
    // Check IPv6
    if (net.isIPv6(ip)) {
      // Simplified: block all non-global IPv6
      return ip === '::1' || ip.startsWith('fc') || ip.startsWith('fe80') || ip.startsWith('::ffff:');
    }
    return false;
  }

  private ipInCidr(ip: string, cidr: string): boolean {
    const [range, bits] = cidr.split('/');
    const mask = ~(2 ** (32 - parseInt(bits)) - 1);
    const ipNum = this.ipToNum(ip);
    const rangeNum = this.ipToNum(range);
    return (ipNum & mask) === (rangeNum & mask);
  }

  private ipToNum(ip: string): number {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + parseInt(octet), 0) >>> 0;
  }
}
```

```
WHERE TO USE SsrfGuardService:

1. Backend service test connection (Onboarding wizard Step 4):
   const url = await this.ssrfGuard.validateUrl(dto.serviceUrl);
   const response = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });

2. Webhook endpoint registration (Webhook Delivery plan):
   const url = await this.ssrfGuard.validateUrl(dto.endpointUrl);
   // Store validated URL

3. Webhook delivery (outbound):
   // Re-validate on each delivery (DNS may have changed — DNS rebinding)
   const url = await this.ssrfGuard.validateUrl(endpoint.url);

4. Any future feature that fetches a user-supplied URL

DOUBLE VALIDATION:
├─ Validate at REGISTRATION time (immediate feedback to user)
├─ Re-validate at DELIVERY time (DNS may change between registration and use)
├─ This is CRITICAL: attacker registers legit URL → changes DNS to 169.254.169.254
└─ Re-validation on delivery prevents time-of-check-to-time-of-use (TOCTOU) attacks
```

---

## 10. Open Redirect Prevention

```
WHAT:

Open redirect: an attacker crafts a URL like:
  https://app.mcp.com/auth/callback?redirect_to=https://evil.com/phishing
The server redirects the user to the attacker's site.
Users trust the mcp.com domain → click → get phished.

WHERE WE ARE VULNERABLE:
├─ Post-login redirect (redirect_to query parameter)
├─ Post-registration redirect
├─ OAuth callback → redirect to original page
├─ Email verification → redirect to dashboard
├─ Invitation accept → redirect to org
└─ Any ?redirect_to=, ?next=, ?return_to= parameter

THE FIX:
```

```typescript
// src/common/security/redirect-guard.service.ts

import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class RedirectGuardService {
  private readonly allowedHosts: Set<string>;

  constructor(private readonly config: ConfigService) {
    const appUrl = new URL(this.config.getOrThrow('APP_URL'));
    this.allowedHosts = new Set([
      appUrl.hostname,
      // Add any other allowed redirect domains here
    ]);
  }

  validateRedirectUrl(redirectTo: string | undefined): string {
    if (!redirectTo) return '/';

    // 1. Only allow relative paths (most common, safest)
    if (redirectTo.startsWith('/') && !redirectTo.startsWith('//')) {
      // Block path traversal
      if (redirectTo.includes('..')) return '/';
      return redirectTo;
    }

    // 2. If absolute URL, validate hostname
    try {
      const url = new URL(redirectTo);
      if (!this.allowedHosts.has(url.hostname)) {
        return '/'; // Silently redirect to home (don't throw — could be a bookmark)
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        return '/'; // Block javascript: , data: , etc.
      }
      return redirectTo;
    } catch {
      return '/'; // Invalid URL → home
    }
  }
}
```

```
USAGE:

// In auth callback controller:
@Get('callback')
async handleCallback(@Query('redirect_to') redirectTo: string, @Res() res: Response) {
  const safeUrl = this.redirectGuard.validateRedirectUrl(redirectTo);
  return res.redirect(safeUrl);
}

RULES:
├─ Relative paths (/dashboard, /settings) → always allowed
├─ Absolute URLs with our hostname → allowed
├─ Absolute URLs with unknown hostname → redirect to /
├─ Protocol-relative URLs (//evil.com) → blocked
├─ javascript:, data:, vbscript: → blocked
├─ Path traversal (/../../../etc/passwd) → blocked
└─ Invalid URLs → redirect to /
```

---

## 11. Session Fixation & Cookie Hardening

```
SESSION FIXATION PROTECTION:

WHAT:
├─ Session fixation: attacker sets a known session ID in the victim's browser
├─ Victim logs in → session is now authenticated → attacker has the session ID
├─ Classic attack on session-cookie-based auth

HOW WE PREVENT IT:
├─ 1. We use JWT (not server-side sessions) → no session ID to fixate
├─ 2. Refresh token is generated server-side on login (never from client)
├─ 3. Refresh token changes on every rotation (one-time use)
├─ 4. __Host- cookie prefix → browser enforces: Secure, no Domain, Path=/
│     __Host- prefix means: the cookie is pinned to the exact origin
│     Attacker can't set __Host- cookies from a subdomain or HTTP
├─ 5. On login: revoke any existing sessions for same device (configurable)
└─ 6. On password change: revoke all other sessions

COOKIE HARDENING CHECKLIST:

Cookie                │ Flags
──────────────────────┼──────────────────────────────────────────
__Host-mcp_refresh    │ HttpOnly, Secure, SameSite=Strict, Path=/auth/refresh
mcp_csrf              │ Secure, SameSite=Strict (NOT HttpOnly — JS needs to read it)
mcp_cookie_consent    │ Secure, SameSite=Lax, Max-Age=31536000 (1 year)
(no other cookies)    │ We don't set any other cookies

__Host- PREFIX RULES (enforced by browser):
├─ Must be set with Secure flag
├─ Must NOT have a Domain attribute (pinned to exact origin)
├─ Must have Path=/ (or specific path)
├─ Cannot be set from a subdomain
├─ Cannot be set over HTTP
└─ Prevents subdomain cookie injection attacks

ADDITIONAL COOKIE HARDENING:
├─ Set-Cookie headers stripped from error responses
├─ No cookies on OPTIONS (preflight) responses
├─ Cookie value size: max 4KB (enforced by browser, no server check needed)
└─ Cookie count: we set max 3 cookies (refresh, CSRF, consent)
```

---

## 12. DNS Rebinding Protection

```
WHAT:

DNS rebinding: attacker's domain resolves to their server (passes initial checks),
then re-resolves to an internal IP (169.254.169.254) on subsequent requests.
If the server doesn't validate the Host header, the request reaches the internal IP.

PROTECTION:
```

```typescript
// src/common/middleware/host-validation.middleware.ts

import { Injectable, NestMiddleware, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request, Response, NextFunction } from 'express';

@Injectable()
export class HostValidationMiddleware implements NestMiddleware {
  private readonly allowedHosts: Set<string>;

  constructor(private readonly config: ConfigService) {
    const appUrl = new URL(this.config.getOrThrow('APP_URL'));
    this.allowedHosts = new Set([
      appUrl.host,           // e.g., "app.mcp.com" or "app.mcp.com:3000"
      appUrl.hostname,       // e.g., "app.mcp.com"
      'localhost',           // Development
      '127.0.0.1',          // Development
    ]);

    // Add custom domains if configured
    const customDomains = this.config.get<string>('ALLOWED_HOSTS');
    if (customDomains) {
      customDomains.split(',').forEach((h) => this.allowedHosts.add(h.trim()));
    }
  }

  use(req: Request, res: Response, next: NextFunction) {
    const host = req.headers.host;

    if (!host || !this.allowedHosts.has(host.split(':')[0])) {
      throw new ForbiddenException();
    }

    next();
  }
}
```

```
WHY THIS MATTERS:
├─ Without Host validation: attacker's domain resolves to our server
├─ Our server processes the request thinking it's from app.mcp.com
├─ Attacker can make authenticated requests (cookies are sent for our IP)
├─ Host validation ensures: only requests with valid Host header are processed
└─ This is defense-in-depth on top of SSRF protection (Section 9)
```

---

## 13. Express Trust Proxy & Request ID Integrity

```
TRUST PROXY:

WHY IT MATTERS:
├─ Behind Cloudflare/load balancer: req.ip returns the proxy's IP, not the client's
├─ Rate limiting, IP allowlisting, audit logging — all need the REAL client IP
├─ Express trust proxy tells Express which X-Forwarded-For entries to trust
└─ Misconfigured trust proxy → IP spoofing → rate limit bypass → security failure

CONFIGURATION:
```

```typescript
// In bootstrap (main.ts):

// OPTION 1: Trust specific proxy IPs (most secure)
app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
// Trusts: 127.0.0.1, ::1, 10.x, 172.16.x, 192.168.x, 169.254.x, fe80::

// OPTION 2: Trust Cloudflare IPs (if using Cloudflare)
// Cloudflare publishes their IP ranges: https://www.cloudflare.com/ips/
// Fetch and configure at boot (or use 'trust proxy' = 1 for single proxy)
app.set('trust proxy', 1); // Trust only the first proxy (Cloudflare)

// OPTION 3: Behind AWS ALB/ECS
app.set('trust proxy', true); // Trust all (only if every hop is trusted)
```

```
REQUEST ID INTEGRITY:

PROBLEM:
├─ Client sends: X-Request-Id: attacker-controlled-value
├─ Our logs use this request ID for correlation
├─ Attacker crafts request IDs that look like legitimate internal requests
├─ Log injection: attacker's request ID could contain log-breaking characters
└─ Solution: ALWAYS generate our own request ID, ignore client-supplied

IMPLEMENTATION:
```

```typescript
// src/common/middleware/request-id.middleware.ts

import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    // Generate our own request ID — NEVER trust the client's
    const requestId = randomUUID();
    req.headers['x-request-id'] = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
  }
}
```

```
RULES:
├─ X-Request-Id is ALWAYS server-generated (crypto.randomUUID())
├─ Client-supplied X-Request-Id is overwritten (never trusted)
├─ Request ID is returned in response header (for client-side correlation)
├─ Request ID propagated to: logs (pino), Sentry (tags), downstream services
└─ Format: UUID v4 (36 characters, safe for all log formats)
```

---

## 14. Server Fingerprint Removal

```
WHAT TO HIDE:

1. X-Powered-By header → removed by helmet.hidePoweredBy()
   ├─ Express/NestJS sets: X-Powered-By: Express
   └─ Attacker knows: server is Node.js + Express → targets known vulnerabilities

2. Server header → removed or generic
   ├─ Default: varies by deployment (Express doesn't set it, but proxies might)
   ├─ Cloudflare sets: Server: cloudflare (acceptable — reveals CDN, not app)
   └─ If running without CDN: explicitly set to empty or generic

3. Error response format → standardized
   ├─ NestJS default errors include { statusCode, message, error }
   ├─ This format reveals "it's a NestJS server"
   ├─ GlobalExceptionFilter already standardizes (API Gateway plan)
   └─ Never include framework-specific error types in responses

4. Swagger/API Docs → disabled in production
   ├─ /docs endpoint exposes: all endpoints, DTOs, auth requirements
   ├─ Disable: if (process.env.NODE_ENV !== 'production') setupSwagger(app);
   └─ In staging: protect with Basic Auth or IP whitelist

5. Stack traces → never in production responses
   ├─ Already handled by GlobalExceptionFilter
   ├─ Stack traces logged to observability stack (not returned to client)
   └─ Even 500 errors return generic: { statusCode: 500, message: "Internal Server Error" }

6. Version headers → none
   ├─ Never return: X-NestJS-Version, X-Prisma-Version, X-Node-Version
   └─ These leak exact version numbers → targeted CVE attacks
```

---

## 15. WAF & CDN Layer — Cloudflare

```
CLOUDFLARE CONFIGURATION:

PLAN: Pro ($20/mo) — includes WAF, DDoS protection, CDN

DNS:
├─ A record: app.mcp.com → origin server IP (proxied through Cloudflare)
├─ AAAA record: if IPv6 enabled
├─ All DNS records proxied (orange cloud) — origin IP never exposed
└─ API subdomain: api.mcp.com (same origin, proxied)

SSL/TLS:
├─ Mode: Full (Strict) — Cloudflare ↔ origin uses valid cert
├─ Origin certificate: Cloudflare origin cert (15-year, free)
├─ Minimum TLS version: 1.2
├─ TLS 1.3: enabled
├─ HSTS: enabled (via Cloudflare + our header)
├─ Opportunistic Encryption: on
├─ Automatic HTTPS Rewrites: on
└─ Always Use HTTPS: on

WAF (Web Application Firewall):
├─ Managed rules: OWASP Core Rule Set (CRS) — enabled
├─ Custom rules:
│  ├─ Block: User-Agent containing "sqlmap", "nikto", "nmap", "dirbuster"
│  ├─ Block: URI containing "../", ".env", ".git/", "wp-admin"
│  ├─ Challenge: >100 requests/10s from single IP
│  └─ Block: countries with >90% bot traffic (configurable)
├─ Sensitivity: Medium (avoid false positives)
└─ Action: Block (not challenge) for OWASP violations

DDoS PROTECTION:
├─ L3/L4: always-on, automatic (Cloudflare Spectrum)
├─ L7: HTTP flood detection, automatic mitigation
├─ Rate limiting: 100 req/s per IP before challenge page
└─ Under Attack Mode: manual toggle (shows JS challenge to all visitors)

BOT MANAGEMENT:
├─ Verified bots (Googlebot, etc.): allowed
├─ Automated threats: challenged or blocked
├─ Super Bot Fight Mode: enabled (Pro feature)
└─ JavaScript challenge for suspicious browser fingerprints

CACHING:
├─ Static assets: Cache Everything (HTML excluded)
├─ API responses: Bypass (Cache-Control: no-store from our server)
├─ CSS/JS/images: Edge cache with SRI validation
└─ Purge: API-triggered on deploy

PAGE RULES:
├─ /api/*: Cache Level = Bypass, Security Level = High
├─ /health: Cache Level = Bypass (must always hit origin)
├─ /legal/*: Cache Level = Standard (public pages, cacheable)
└─ /.well-known/*: Cache Level = Standard

SECURITY HEADERS (via Cloudflare Transform Rules):
├─ Add: Expect-CT (deprecated but still checked by some scanners)
├─ Add: X-Content-Type-Options: nosniff (defense-in-depth with helmet)
└─ Remove: Server header from origin (if present)

ORIGIN SERVER:
├─ Accept connections ONLY from Cloudflare IPs
├─ iptables / security group: allow only Cloudflare IP ranges
├─ Cloudflare publishes IP ranges: /ips-v4, /ips-v6
├─ Origin IP never exposed publicly
└─ Direct-to-origin bypass → rejected (no valid CF headers)
```

---

## 16. Automated Dependency Scanning — npm audit & Snyk

```
CI PIPELINE INTEGRATION:

STEP 1: npm audit (built-in, free)

# In CI pipeline (GitHub Actions):
- name: Security audit
  run: npm audit --audit-level=high
  # Fails CI if any HIGH or CRITICAL vulnerabilities found
  # LOW and MODERATE: logged but don't block merge

# Scheduled: daily at 6 AM UTC (not just on PR)
# Catches new CVEs published after the code was merged

STEP 2: Snyk (free tier: 200 tests/month)

# In CI pipeline:
- name: Snyk security scan
  uses: snyk/actions/node@master
  with:
    command: test
    args: --severity-threshold=high
  env:
    SNYK_TOKEN: ${{ secrets.SNYK_TOKEN }}

# Snyk provides:
├─ Vulnerability database (more comprehensive than npm audit)
├─ Fix recommendations (specific version to upgrade to)
├─ License compliance checking
├─ Snyk monitor: continuous monitoring (alerts on new CVEs)
└─ Snyk PR checks: automatic PRs for vulnerable dependencies

POLICY:
├─ HIGH/CRITICAL: must be fixed before merge (blocks CI)
├─ MEDIUM: must be fixed within 7 days (tracked in issue tracker)
├─ LOW: must be fixed within 30 days (or explicitly accepted with justification)
├─ Accepted vulnerabilities: documented in .snyk policy file with reason + expiry
├─ Review cadence: weekly security triage meeting
└─ Lockfile integrity: package-lock.json committed, npm ci in CI (not npm install)

LOCKFILE INTEGRITY:

# In CI:
- name: Verify lockfile integrity
  run: |
    npm ci  # Fails if package-lock.json is out of sync with package.json
    # npm ci does NOT modify lockfile (unlike npm install)
    # This prevents: attacker modifies package.json → lockfile diverges

# Pre-commit hook (via husky):
# Warns if package-lock.json is modified without package.json changes
```

---

## 17. SAST — Static Analysis Security Testing

```
ESLINT SECURITY PLUGIN:

// .eslintrc.js additions:
{
  plugins: ['security'],
  extends: ['plugin:security/recommended-legacy'],
  rules: {
    'security/detect-object-injection': 'warn',
    'security/detect-non-literal-regexp': 'warn',
    'security/detect-non-literal-require': 'error',
    'security/detect-non-literal-fs-filename': 'warn',
    'security/detect-eval-with-expression': 'error',
    'security/detect-child-process': 'warn',
    'security/detect-no-csrf-before-method-override': 'error',
    'security/detect-possible-timing-attacks': 'warn',
    'security/detect-pseudoRandomBytes': 'error',  // Must use crypto.randomBytes
    'security/detect-unsafe-regex': 'error',        // ReDoS prevention
    'security/detect-buffer-noassert': 'error',
    'security/detect-new-buffer': 'error',          // Use Buffer.alloc()
  },
}

WHAT EACH RULE CATCHES:
├─ detect-eval-with-expression: eval() with user input → RCE
├─ detect-non-literal-require: require(userInput) → arbitrary module load
├─ detect-pseudoRandomBytes: Math.random() for security → predictable
├─ detect-unsafe-regex: /^(a+)+$/ → ReDoS (exponential backtracking)
├─ detect-possible-timing-attacks: if (a === b) for secrets → timing leak
├─ detect-child-process: exec(userInput) → command injection
├─ detect-object-injection: obj[userInput] → prototype pollution
└─ detect-new-buffer: new Buffer() → uninitialized memory exposure

SEMGREP (CI):

# .github/workflows/security.yml
- name: Semgrep SAST
  uses: returntocorp/semgrep-action@v1
  with:
    config: >
      p/security-audit
      p/nodejs
      p/typescript
      p/owasp-top-ten

SEMGREP RULES:
├─ p/security-audit: general security anti-patterns
├─ p/nodejs: Node.js-specific issues (path traversal, command injection)
├─ p/typescript: TypeScript-specific issues
├─ p/owasp-top-ten: OWASP Top 10 patterns
└─ Custom rules: .semgrep/custom-rules.yml for project-specific patterns

CUSTOM SEMGREP RULES:

# .semgrep/custom-rules.yml
rules:
  - id: no-raw-sql
    pattern: $PRISMA.$queryRawUnsafe(...)
    message: "Use $queryRaw with tagged template literals for parameterized queries"
    severity: ERROR
    languages: [typescript]

  - id: no-console-log
    pattern: console.log(...)
    message: "Use the Logger service instead of console.log"
    severity: WARNING
    languages: [typescript]

  - id: no-hardcoded-secrets
    pattern-regex: "(password|secret|key|token)\\s*[:=]\\s*['\"][^'\"]{8,}['\"]"
    message: "Possible hardcoded secret — use environment variables"
    severity: ERROR
    languages: [typescript]

  - id: no-plaintext-password-storage
    pattern: |
      $X.password = $Y
    message: "Never store passwords in plaintext — use Argon2id hashing"
    severity: ERROR
    languages: [typescript]
```

---

## 18. Secret Scanning — Pre-Commit & CI

```
GITLEAKS (pre-commit + CI):

# Install: brew install gitleaks (or via npm/pip)
# Config: .gitleaks.toml

# .gitleaks.toml
title = "MCP Secret Scanning"

[extend]
useDefault = true  # Includes 100+ built-in patterns for:
# AWS keys, GCP keys, Azure keys, Stripe keys, JWT secrets,
# generic passwords, private keys, database URLs, API tokens

[[rules]]
id = "mcp-encryption-key"
description = "MCP application encryption key"
regex = '''APP_ENCRYPTION_KEY\s*=\s*[0-9a-fA-F]{64}'''
secretGroup = 0

[[rules]]
id = "mcp-webhook-key"
description = "MCP webhook encryption key"
regex = '''WEBHOOK_ENCRYPTION_KEY\s*=\s*[0-9a-fA-F]{64}'''
secretGroup = 0

[allowlist]
paths = [
  '''\.env\.example''',    # Example files (no real secrets)
  '''\.gitleaks\.toml''',  # This config file
  '''test/.*''',           # Test files (may have test secrets)
]

PRE-COMMIT HOOK (via husky):

# .husky/pre-commit
#!/bin/sh
gitleaks protect --staged --verbose
# Fails commit if ANY secret is detected in staged files

CI PIPELINE:

# .github/workflows/security.yml
- name: Secret scanning
  uses: gitleaks/gitleaks-action@v2
  with:
    args: detect --source=. --verbose
  env:
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    GITLEAKS_LICENSE: ${{ secrets.GITLEAKS_LICENSE }}  # Optional for enterprise

# Also: scan git history for previously committed secrets
- name: Historical secret scan
  run: gitleaks detect --source=. --verbose --log-opts="--all"
  # Run monthly (not on every PR — too slow for full history)

WHAT TO DO WHEN A SECRET IS DETECTED:
├─ 1. IMMEDIATELY: rotate the exposed credential
├─ 2. Remove from git history: git filter-repo (NOT git rebase — incomplete)
├─ 3. Document: create incident report
├─ 4. Force push: new history without the secret
├─ 5. Verify: re-scan to confirm removal
└─ 6. Post-mortem: how did it get committed? Improve .gitignore / .env handling

.gitignore ESSENTIALS:
├─ .env (all environment-specific files)
├─ .env.local, .env.production, .env.*.local
├─ *.pem, *.key (private keys)
├─ credentials.json, service-account.json
├─ .aws/, .gcloud/, .azure/
└─ node_modules/ (supply chain risk if committed)
```

---

## 19. Automated JWT Key Rotation

```
CURRENT STATE (Auth plans):
├─ JWT RS256: private key signs, public key verifies
├─ 90-day rotation cycle planned but NOT automated
├─ JWKS endpoint: /.well-known/jwks.json (serves public keys)
├─ 7-day overlap window (old key still valid for verification)
└─ Key ID (kid) in JWT header selects which key to verify with
```

```typescript
// src/auth/services/key-rotation.service.ts

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { generateKeyPairSync, randomUUID } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { CacheService } from '../../cache/cache.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

const KEY_ROTATION_INTERVAL_DAYS = 90;
const KEY_OVERLAP_DAYS = 7;

interface JwkKey {
  kid: string;
  kty: string;
  alg: string;
  use: string;
  n: string;    // RSA modulus (base64url)
  e: string;    // RSA exponent (base64url)
}

@Injectable()
export class KeyRotationService implements OnModuleInit {
  private readonly logger = new Logger(KeyRotationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit() {
    const activeKeys = await this.getActiveKeys();
    if (activeKeys.length === 0) {
      this.logger.warn('No signing keys found — generating initial key pair.');
      await this.generateNewKeyPair();
    }
  }

  // Check daily if rotation is needed
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async checkRotation() {
    const currentKey = await this.getCurrentSigningKey();
    if (!currentKey) return;

    const ageMs = Date.now() - currentKey.createdAt.getTime();
    const ageDays = ageMs / (1000 * 60 * 60 * 24);

    if (ageDays >= KEY_ROTATION_INTERVAL_DAYS) {
      this.logger.warn(`Signing key ${currentKey.kid} is ${Math.floor(ageDays)} days old — rotating.`);
      await this.rotateKeys();
    }
  }

  async rotateKeys() {
    // 1. Generate new key pair
    const newKey = await this.generateNewKeyPair();

    // 2. Old key remains valid for verification (7-day overlap)
    const retireDate = new Date();
    retireDate.setDate(retireDate.getDate() + KEY_OVERLAP_DAYS);

    await this.prisma.db.signingKey.updateMany({
      where: {
        kid: { not: newKey.kid },
        retiredAt: null,
      },
      data: { retiredAt: retireDate },
    });

    // 3. Invalidate JWKS cache
    await this.cache.del('jwks:public');

    // 4. Emit event for audit
    this.eventEmitter.emit('security.key_rotated', {
      newKid: newKey.kid,
      rotationReason: 'scheduled',
    });

    this.logger.warn(`JWT signing key rotated. New kid: ${newKey.kid}`);
  }

  private async generateNewKeyPair() {
    const kid = randomUUID();
    const { publicKey, privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 4096,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });

    return this.prisma.db.signingKey.create({
      data: {
        kid,
        publicKey,
        privateKey, // Encrypted at rest via DB-level encryption
        algorithm: 'RS256',
        createdAt: new Date(),
      },
    });
  }

  async getJwks(): Promise<{ keys: JwkKey[] }> {
    const cached = await this.cache.get('jwks:public');
    if (cached) return JSON.parse(cached);

    const keys = await this.getActiveKeys();
    const jwks = {
      keys: keys.map((k) => this.pemToJwk(k.kid, k.publicKey)),
    };

    await this.cache.set('jwks:public', JSON.stringify(jwks), 3600);
    return jwks;
  }

  private async getActiveKeys() {
    return this.prisma.db.signingKey.findMany({
      where: {
        OR: [
          { retiredAt: null },
          { retiredAt: { gt: new Date() } }, // Overlap period
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async getCurrentSigningKey() {
    return this.prisma.db.signingKey.findFirst({
      where: { retiredAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  private pemToJwk(kid: string, publicKeyPem: string): JwkKey {
    const keyObject = require('crypto').createPublicKey(publicKeyPem);
    const jwk = keyObject.export({ format: 'jwk' });
    return { kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e };
  }
}
```

```prisma
model SigningKey {
  id          String    @id @default(cuid())
  kid         String    @unique
  publicKey   String
  privateKey  String    // Encrypted at rest
  algorithm   String    @default("RS256")
  retiredAt   DateTime? // null = active, future = in overlap period
  createdAt   DateTime  @default(now())

  @@map("signing_keys")
}
```

```
JWKS ENDPOINT:

GET /.well-known/jwks.json

{
  "keys": [
    { "kid": "abc-123", "kty": "RSA", "alg": "RS256", "use": "sig", "n": "...", "e": "AQAB" },
    { "kid": "def-456", "kty": "RSA", "alg": "RS256", "use": "sig", "n": "...", "e": "AQAB" }
  ]
}

├─ Returns ALL active keys (current + overlap)
├─ Cached for 1 hour (cache invalidated on rotation)
├─ No auth required (public endpoint — verifiers need this)
├─ JWT header contains kid → verifier selects matching key
└─ Clients should cache JWKS and refresh on kid-not-found
```

---

## 20. Security.txt — RFC 9116 Responsible Disclosure

```
FILE: /.well-known/security.txt
Served as static file (no auth required)

CONTENT:

# MCP Platform Security
# https://securitytxt.org/

Contact: mailto:security@mcp.com
Expires: 2027-12-31T23:59:59.000Z
Encryption: https://mcp.com/.well-known/pgp-key.txt
Preferred-Languages: en
Canonical: https://app.mcp.com/.well-known/security.txt
Policy: https://mcp.com/legal/security-policy
Acknowledgments: https://mcp.com/legal/security-hall-of-fame

WHAT EACH FIELD MEANS:
├─ Contact: where to report vulnerabilities (email, URL, or both)
├─ Expires: when this file should be considered stale (update annually)
├─ Encryption: PGP public key for encrypted reports
├─ Preferred-Languages: languages accepted for reports
├─ Canonical: the authoritative URL for this file
├─ Policy: link to our vulnerability disclosure policy
└─ Acknowledgments: hall of fame for responsible disclosure

IMPLEMENTATION:
├─ Static file served by NestJS: ServeStaticModule or manual controller
├─ Content-Type: text/plain
├─ Cache: 24 hours
├─ Also available at: /security.txt (redirect to /.well-known/security.txt)
└─ PGP key generated for security@mcp.com (ed25519)

VULNERABILITY DISCLOSURE POLICY (at /legal/security-policy):
├─ We welcome responsible disclosure
├─ Report to: security@mcp.com
├─ Response SLA: acknowledge within 2 business days
├─ Fix SLA: critical within 7 days, high within 30 days
├─ Safe harbor: no legal action for good-faith research
├─ Scope: *.mcp.com, MCP API, MCP frontend
├─ Out of scope: social engineering, DDoS, physical attacks
├─ Rewards: case-by-case (no formal bug bounty yet)
└─ Hall of fame: researchers credited (with permission)
```

---

## 21. Security Response Runbook

```
INCIDENT SEVERITY LEVELS:

SEV 1 — CRITICAL (active exploitation):
├─ Data breach (PII exposed)
├─ Remote code execution
├─ Authentication bypass
├─ Complete service compromise
├─ Response: ALL HANDS, 15-min war room
└─ Target: contain within 1 hour, remediate within 4 hours

SEV 2 — HIGH (imminent threat):
├─ SQL injection (not yet exploited)
├─ SSRF to internal services
├─ Privilege escalation
├─ Credential exposure (keys in logs/git)
├─ Response: security team + on-call, 30-min response
└─ Target: contain within 4 hours, remediate within 24 hours

SEV 3 — MEDIUM (vulnerability found):
├─ XSS (stored or reflected)
├─ CSRF (on sensitive action)
├─ Missing security header
├─ Dependency with known CVE (HIGH)
├─ Response: security team, next business day
└─ Target: remediate within 7 days

SEV 4 — LOW (improvement opportunity):
├─ Informational disclosure (server version)
├─ Missing best practice
├─ Dependency with known CVE (MEDIUM/LOW)
├─ Response: tracked in backlog
└─ Target: remediate within 30 days

RESPONSE PROCESS:

1. DETECT
   ├─ Source: Cloudflare alerts, Sentry, monitoring, user report, security.txt, pen test
   └─ On-call: acknowledge within 15 minutes (SEV 1/2)

2. TRIAGE
   ├─ Confirm: is this real? (not a false positive)
   ├─ Classify: severity level (SEV 1-4)
   ├─ Scope: what systems/data are affected?
   └─ Owner: who handles this?

3. CONTAIN
   ├─ SEV 1: isolate affected system, revoke compromised credentials
   ├─ SEV 2: block attack vector (WAF rule, rate limit, IP block)
   ├─ Preserve evidence (logs, screenshots, request captures)
   └─ Notify: internal team via Slack #security-incidents

4. REMEDIATE
   ├─ Fix the vulnerability (code change)
   ├─ Test the fix (verify the attack no longer works)
   ├─ Deploy the fix (emergency deploy process if SEV 1)
   └─ Verify: re-scan/re-test to confirm

5. RECOVER
   ├─ Restore affected data (if corrupted)
   ├─ Rotate affected credentials
   ├─ Notify affected users (if breach — see Compliance module)
   └─ Update monitoring to detect similar attacks

6. POST-MORTEM
   ├─ Document: what happened, timeline, impact
   ├─ Root cause: why it happened
   ├─ Action items: what to do to prevent recurrence
   ├─ Share: with team (blameless post-mortem)
   └─ Update: security controls, monitoring, runbook

EMERGENCY DEPLOY:
├─ For SEV 1/2: bypass normal PR review
├─ Single reviewer (security-qualified) approval
├─ Deploy to staging → verify fix → deploy to production
├─ Post-deploy: full PR review within 24 hours
└─ Document: emergency deploy audit log entry
```

---

## 22. Secure Defaults Middleware Stack

```typescript
// src/common/security/security.module.ts
// Registers ALL security middleware in correct order

import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { RequestIdMiddleware } from '../middleware/request-id.middleware';
import { HostValidationMiddleware } from '../middleware/host-validation.middleware';
import { ContentTypeMiddleware } from '../middleware/request-hardening.middleware';
import { HttpMethodMiddleware } from '../middleware/request-hardening.middleware';
import { PermissionsPolicyMiddleware } from '../middleware/permissions-policy.middleware';
import { SsrfGuardService } from './ssrf-guard.service';
import { RedirectGuardService } from './redirect-guard.service';
import { KeyRotationService } from '../../auth/services/key-rotation.service';
import { CspReportController } from '../controllers/csp-report.controller';

@Module({
  controllers: [CspReportController],
  providers: [
    SsrfGuardService,
    RedirectGuardService,
    KeyRotationService,
  ],
  exports: [SsrfGuardService, RedirectGuardService],
})
export class SecurityModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(
        RequestIdMiddleware,         // 1. Generate request ID (before everything)
        HostValidationMiddleware,    // 2. Validate Host header (DNS rebinding)
        HttpMethodMiddleware,        // 3. Block unsupported HTTP methods
        ContentTypeMiddleware,       // 4. Enforce Content-Type
        PermissionsPolicyMiddleware, // 5. Set Permissions-Policy header
      )
      .forRoutes('*');
  }
}

// ORDER MATTERS:
// 1. Request ID → assigned first, used in all subsequent logs
// 2. Host validation → reject DNS rebinding before any processing
// 3. HTTP method → reject TRACE/etc before body parsing
// 4. Content-Type → reject wrong content types before body parsing
// 5. Permissions-Policy → response header, safe to add last
//
// Helmet runs separately via app.use(helmet(...)) in bootstrap
// Rate limiting runs via NestJS guards (after middleware)
// Validation runs via NestJS pipes (after guards)
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  SECURITY HARDENING — WRAPS EVERY MODULE                           │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ Extends helmet config (CSP reporting, Permissions-Policy)       │
│  ├─ Adds Content-Type enforcement middleware                        │
│  ├─ Adds HTTP method restriction middleware                        │
│  ├─ Adds payload size limits (express.json({ limit: '1mb' }))     │
│  ├─ Adds slow POST protection (headersTimeout, requestTimeout)     │
│  ├─ Configures trust proxy (correct IP extraction)                 │
│  └─ Adds request ID generation (replaces client-supplied)          │
│                                                                      │
│  Auth Module:                                                        │
│  ├─ JWT key rotation automated (KeyRotationService)                │
│  ├─ JWKS endpoint (/.well-known/jwks.json) implemented            │
│  ├─ Open redirect prevention on auth callbacks                     │
│  ├─ Session fixation protection (__Host- prefix enforcement)       │
│  └─ SigningKey Prisma model for key storage                        │
│                                                                      │
│  Data Isolation:                                                     │
│  ├─ SSRF protection for any outbound request                       │
│  └─ DNS rebinding guard (Host header validation)                   │
│                                                                      │
│  Webhook Delivery (Outbound):                                       │
│  ├─ SsrfGuardService.validateUrl() on endpoint registration       │
│  └─ Re-validation on each delivery (TOCTOU prevention)            │
│                                                                      │
│  Onboarding (Wizard Step 4):                                       │
│  ├─ SsrfGuardService.validateUrl() on test connection              │
│  └─ Timeout: 10s for outbound test requests                       │
│                                                                      │
│  Observability:                                                      │
│  ├─ CSP violation reporting → logged as security events            │
│  ├─ SSRF blocks → logged + alerted                                 │
│  └─ Key rotation → audit event + metric                            │
│                                                                      │
│  Frontend (Vite):                                                    │
│  ├─ SRI via vite-plugin-sri                                         │
│  └─ CSP meta tag aligned with server headers                       │
│                                                                      │
│  CI/CD Pipeline:                                                     │
│  ├─ npm audit in CI (blocks on HIGH+)                              │
│  ├─ Snyk scanning (blocks on HIGH+)                                │
│  ├─ gitleaks in pre-commit + CI (blocks on any secret)             │
│  ├─ eslint-plugin-security (blocks on ERROR)                       │
│  ├─ semgrep (blocks on ERROR)                                      │
│  └─ Docker image scanning via trivy                                │
│                                                                      │
│  Compliance:                                                         │
│  ├─ security.txt for responsible disclosure                        │
│  ├─ Security response runbook for incident handling                │
│  └─ OWASP Top 10 coverage map for audit readiness                 │
│                                                                      │
│  Platform Admin:                                                    │
│  ├─ CSP violation dashboard (aggregate violations)                 │
│  ├─ SSRF block log (what was blocked and why)                     │
│  └─ Key rotation status (current key age, next rotation)          │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

```
src/common/security/
├── security.module.ts                  # Registers all security middleware + services
├── ssrf-guard.service.ts              # SSRF URL validation (DNS check, private IP block)
├── redirect-guard.service.ts          # Open redirect prevention

src/common/middleware/
├── security-headers.middleware.ts      # helmet configuration (extended)
├── permissions-policy.middleware.ts    # Permissions-Policy header
├── request-id.middleware.ts           # Server-generated X-Request-Id
├── host-validation.middleware.ts      # DNS rebinding protection
└── request-hardening.middleware.ts    # Content-Type + HTTP method enforcement

src/security/
├── controllers/
│   ├── csp-report.controller.ts       # POST /api/csp-report (CSP violation receiver)
│   └── well-known.controller.ts       # /.well-known/security.txt, /.well-known/jwks.json
└── (no services — security services are in src/common/security/)

src/auth/services/
└── key-rotation.service.ts            # Automated JWT RS256 key rotation

CI/CD:
.github/workflows/security.yml         # npm audit + Snyk + gitleaks + semgrep
.gitleaks.toml                         # Secret scanning configuration
.semgrep/custom-rules.yml             # Custom SAST rules
.eslintrc.js                           # + eslint-plugin-security rules

Infrastructure:
.well-known/security.txt               # Responsible disclosure (RFC 9116)
cloudflare/                            # WAF rules, page rules (Terraform/manual)

Frontend:
vite.config.ts                         # + vite-plugin-sri
```

---

## 25. OWASP Top 10 Coverage Map

```
OWASP TOP 10 (2021) — COVERAGE:

A01: BROKEN ACCESS CONTROL ✅
├─ RBAC with CASL (Auth Module 4)
├─ RLS row-level security (Data Isolation Module 3)
├─ PlatformAdminGuard for admin routes
├─ CORS configuration (API Gateway)
├─ Open redirect prevention (this module)
├─ Directory traversal: not applicable (no file serving from user paths)
└─ IDOR: RLS prevents accessing other tenants' data

A02: CRYPTOGRAPHIC FAILURES ✅
├─ Argon2id for passwords (Auth Module 2)
├─ AES-256-GCM for secrets (Data Isolation)
├─ TLS 1.2+ in transit
├─ AES-256 at rest (AWS RDS)
├─ JWT RS256 with key rotation (this module)
├─ SHA-256 for API key hashing
└─ No MD5, SHA-1, or DES anywhere

A03: INJECTION ✅
├─ SQL: Prisma parameterized queries (never raw SQL with user input)
├─ XSS: CSP + React escaping + input validation
├─ NoSQL: N/A (PostgreSQL only)
├─ Command injection: no shell exec with user input
├─ LDAP: N/A
├─ Log injection: pino structured logging (no string interpolation)
└─ eslint-plugin-security detects injection patterns (this module)

A04: INSECURE DESIGN ✅
├─ Threat modeling: each module has security considerations
├─ Defense in depth: 7 layers (this module)
├─ Rate limiting: 4 layers
├─ Principle of least privilege: RBAC roles
└─ Security by default: strictest settings out of the box

A05: SECURITY MISCONFIGURATION ✅
├─ Helmet security headers (API Gateway + this module)
├─ Swagger disabled in production
├─ Default credentials: none (no default admin password)
├─ Error messages: no stack traces in production
├─ Server fingerprint: removed (this module)
├─ Unnecessary features: disabled (TRACE, OPTIONS abuse blocked)
└─ CSP, HSTS, X-Frame-Options all configured

A06: VULNERABLE AND OUTDATED COMPONENTS ✅
├─ npm audit in CI (this module)
├─ Snyk scanning in CI (this module)
├─ Lockfile integrity (npm ci)
├─ SRI for CDN scripts (this module)
├─ Monthly dependency review cadence
└─ Policy: HIGH/CRITICAL blocked, MEDIUM within 7 days

A07: IDENTIFICATION AND AUTHENTICATION FAILURES ✅
├─ Argon2id with NIST parameters (Auth Module 2)
├─ Breached password detection (HaveIBeenPwned k-anonymity)
├─ MFA support: TOTP + WebAuthn (Auth Module 2)
├─ Account lockout after 10 failures
├─ Session timeout: configurable (7 days default)
├─ JWT RS256 with key rotation
└─ Timing-safe password comparison

A08: SOFTWARE AND DATA INTEGRITY FAILURES ✅
├─ SRI for CDN scripts (this module)
├─ npm lockfile integrity (npm ci in CI)
├─ Secret scanning (gitleaks, this module)
├─ Webhook signature verification (HMAC-SHA256)
├─ Audit log hash chain (tamper detection)
└─ CI pipeline integrity (protected branches, required reviews)

A09: SECURITY LOGGING AND MONITORING FAILURES ✅
├─ Audit log for all security events (Audit Log module)
├─ PII redaction in logs (Observability)
├─ Sentry error tracking with PII controls
├─ Prometheus metrics for security events
├─ Grafana alerting on anomalies
├─ CSP violation reporting (this module)
└─ SSRF block logging (this module)

A10: SERVER-SIDE REQUEST FORGERY (SSRF) ✅
├─ SsrfGuardService: URL validation + DNS resolution check (this module)
├─ Private IP blocking (RFC 1918, link-local, metadata)
├─ Port blocking (database, Redis, SMTP ports)
├─ Double validation: registration + delivery time (TOCTOU)
├─ Hostname blocklist (localhost, metadata endpoints)
└─ DNS rebinding protection (Host header validation, this module)
```

---

## 26. Security Considerations — Meta-Security

```
SECURITY OF THE SECURITY LAYER:

□ CSP Report Endpoint:
│  ├─ Rate limited: 100 reports/min per IP (prevent report flooding)
│  ├─ No auth required (browsers send reports without cookies)
│  ├─ Validates Content-Type: application/csp-report
│  ├─ Max body: 10KB (CSP reports are small)
│  └─ Does NOT process report data as code (JSON parse only)

□ SSRF Guard:
│  ├─ Runs BEFORE the outbound request (not after)
│  ├─ DNS lookup is cached for validation only (not reused for request)
│  │  This prevents: validate → DNS changes → request hits different IP
│  │  Solution: re-resolve DNS on EACH request (not just registration)
│  ├─ Timeout on DNS lookup: 5 seconds
│  └─ SSRF guard itself never makes external requests (validation only)

□ Key Rotation:
│  ├─ Private keys stored in DB (encrypted at rest via AWS RDS)
│  ├─ Private keys NEVER logged, NEVER in API responses
│  ├─ Key rotation is idempotent (re-running doesn't create duplicates)
│  └─ Failed rotation: retries next day (doesn't leave system without keys)

□ Secret Scanning:
│  ├─ gitleaks runs on STAGED files (pre-commit) → no secrets reach remote
│  ├─ False positives: allowlisted in .gitleaks.toml with reason
│  ├─ Test secrets: allowed in test/ directory only
│  └─ Historical scan: monthly (catches secrets committed before gitleaks)

□ Middleware Order:
│  ├─ Request ID → FIRST (all subsequent logs include it)
│  ├─ Host validation → BEFORE body parsing (reject early)
│  ├─ Method restriction → BEFORE body parsing
│  ├─ Content-Type → BEFORE body parsing
│  ├─ Body parsing → standard Express middleware
│  ├─ Authentication → NestJS guards
│  ├─ Authorization → NestJS guards (RBAC)
│  └─ Validation → NestJS pipes (class-validator)
│  WRONG ORDER = SECURITY BYPASS
```

---

## 27. Testing Strategy

```
UNIT TESTS (~30 tests):

SsrfGuardService:
├─ Valid public URL → passes
├─ Private IP (10.x) → BadRequestException
├─ Private IP (172.16.x) → BadRequestException
├─ Private IP (192.168.x) → BadRequestException
├─ Loopback (127.0.0.1) → BadRequestException
├─ Link-local (169.254.169.254) → BadRequestException (AWS metadata)
├─ IPv6 loopback (::1) → BadRequestException
├─ Hostname "localhost" → BadRequestException
├─ Hostname resolves to private IP → BadRequestException (DNS rebinding)
├─ Invalid URL format → BadRequestException
├─ Non-HTTP scheme (ftp://) → BadRequestException
├─ Blocked port (5432 PostgreSQL) → BadRequestException
├─ Valid HTTPS URL → passes

RedirectGuardService:
├─ Relative path (/dashboard) → allowed
├─ Absolute URL (our domain) → allowed
├─ Absolute URL (external domain) → redirects to /
├─ Protocol-relative (//evil.com) → redirects to /
├─ javascript: scheme → redirects to /
├─ Path traversal (/../..) → redirects to /
├─ Empty/null → redirects to /

HostValidationMiddleware:
├─ Valid host (app.mcp.com) → passes
├─ Invalid host (evil.com) → ForbiddenException
├─ Missing Host header → ForbiddenException
├─ localhost → passes (development)

ContentTypeMiddleware:
├─ application/json → passes
├─ multipart/form-data → passes
├─ text/xml → BadRequestException
├─ No Content-Type on GET → passes (no body)

KeyRotationService:
├─ Initial boot: generates key if none exist
├─ checkRotation: key under 90 days → no rotation
├─ checkRotation: key over 90 days → rotates
├─ rotateKeys: new key created, old key retiredAt set
├─ getJwks: returns all active keys (including overlap)
├─ Overlap: retired key valid for 7 days after rotation

INTEGRATION TESTS (~8 tests):
├─ Full request with all middleware → headers present, request ID generated
├─ SSRF: webhook registration with private IP → blocked
├─ SSRF: webhook delivery to DNS-rebinding domain → blocked on re-validation
├─ CSP report: POST /api/csp-report → 204 (logged)
├─ Key rotation: full cycle (generate → sign JWT → rotate → verify with old key → verify with new key)
├─ JWKS endpoint: returns valid JWK format
├─ Open redirect: auth callback with external redirect_to → redirects to /
├─ Payload size: 2MB body → 413 (too large)

E2E / SECURITY TESTS (~5 tests):
├─ Scanner test: all expected headers present (use response-header assertions)
├─ Scanner test: X-Powered-By absent
├─ Scanner test: TRACE method → 405
├─ OWASP ZAP baseline scan: no HIGH findings
└─ security.txt: accessible at /.well-known/security.txt
```

---

## 28. Observability & Metrics

```
PROMETHEUS COUNTERS:
├─ security_csp_violations_total{directive}              — CSP violations by directive
├─ security_ssrf_blocks_total{reason}                    — SSRF blocks (private_ip, blocked_host, dns_rebinding)
├─ security_open_redirect_blocks_total                   — Open redirect prevention triggers
├─ security_host_validation_blocks_total                 — DNS rebinding blocks
├─ security_content_type_rejections_total{content_type}  — Rejected content types
├─ security_method_rejections_total{method}              — Rejected HTTP methods
├─ security_payload_too_large_total                      — 413 responses
├─ security_key_rotation_total                           — JWT key rotations
├─ security_dependency_vulnerabilities{severity}         — From CI scans (pushed to Prometheus)
├─ security_secret_scan_findings_total                   — Secrets detected (should be 0)

GAUGES:
├─ security_signing_key_age_days                         — Current signing key age
├─ security_active_signing_keys                          — Number of active keys

ALERTS:
├─ security_csp_violations_total rate > 100/hr → WARN (possible XSS attack or broken feature)
├─ security_ssrf_blocks_total rate > 10/hr → WARN (possible SSRF probe)
├─ security_signing_key_age_days > 95 → CRITICAL (key rotation overdue)
├─ security_signing_key_age_days > 85 → WARN (rotation approaching)
├─ security_secret_scan_findings_total > 0 → CRITICAL (secret leaked)
├─ security_dependency_vulnerabilities{severity="critical"} > 0 → CRITICAL
└─ security_host_validation_blocks_total rate > 50/hr → WARN (DNS rebinding attempt)
```

---

## 29. Execution Order

### Phase P1 — HTTP Headers & Request Hardening (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Extend helmet config (CSP reporting, full directives) | 1h | — |
| P1.2 | PermissionsPolicyMiddleware | 0.5h | — |
| P1.3 | CspReportController (POST /api/csp-report) | 1h | P1.1 |
| P1.4 | ContentTypeMiddleware + HttpMethodMiddleware | 1h | — |
| P1.5 | RequestIdMiddleware (server-generated, override client) | 0.5h | — |
| P1.6 | HostValidationMiddleware (DNS rebinding) | 1h | — |
| P1.7 | Express payload size limits + slow POST config | 0.5h | — |
| P1.8 | Trust proxy configuration + documentation | 0.5h | — |
| P1.9 | Server fingerprint removal (verify helmet + Swagger prod disable) | 0.5h | — |
| P1.10 | SecurityModule: register all middleware in order | 1h | P1.1-P1.9 |
| P1.11 | Unit tests: middleware + host validation | 2h | P1.4-P1.6 |

### Phase P2 — Application Security Services (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | SsrfGuardService (URL validation, DNS check, private IP block) | 3h | — |
| P2.2 | Integrate SsrfGuardService in webhook registration + delivery | 1h | P2.1 |
| P2.3 | Integrate SsrfGuardService in backend service test connection | 0.5h | P2.1 |
| P2.4 | RedirectGuardService (open redirect prevention) | 1h | — |
| P2.5 | Integrate RedirectGuardService in auth callbacks | 0.5h | P2.4 |
| P2.6 | Unit tests: SSRF guard + redirect guard | 3h | P2.1, P2.4 |

### Phase P3 — Key Rotation & SRI (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | SigningKey Prisma model + migration | 0.5h | — |
| P3.2 | KeyRotationService (generate, rotate, JWKS, cron check) | 3h | P3.1 |
| P3.3 | JWKS endpoint (/.well-known/jwks.json) | 1h | P3.2 |
| P3.4 | Integrate KeyRotationService with JwtModule | 1.5h | P3.2 |
| P3.5 | vite-plugin-sri for frontend SRI | 0.5h | — |
| P3.6 | Unit tests: key rotation, JWKS | 2h | P3.2, P3.3 |

### Phase P4 — CI Security Pipeline (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | GitHub Actions: npm audit step (block on HIGH+) | 0.5h | — |
| P4.2 | GitHub Actions: Snyk scanning step | 1h | — |
| P4.3 | .gitleaks.toml + gitleaks in pre-commit (husky) + CI | 1.5h | — |
| P4.4 | eslint-plugin-security: install + configure rules | 1h | — |
| P4.5 | semgrep: GitHub Action + custom rules | 1.5h | — |
| P4.6 | security.txt + /.well-known controller | 0.5h | — |

### Phase P5 — WAF, Runbook, Testing (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Cloudflare setup: DNS, SSL, WAF rules, page rules | 2h | — |
| P5.2 | Origin server lockdown (accept only Cloudflare IPs) | 1h | P5.1 |
| P5.3 | Security response runbook document | 1.5h | — |
| P5.4 | Integration tests: full request lifecycle, SSRF, redirect | 3h | All |
| P5.5 | E2E security scan: OWASP ZAP baseline | 1h | All |
| P5.6 | Verify OWASP Top 10 coverage (manual audit against map) | 1h | All |

### Total Estimated Effort: ~43 hours (~5.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `helmet` | `^8.x` | HTTP security headers | ❌ NEW (planned in API Gateway, not installed) |
| `compression` | `^1.x` | Response compression | ❌ NEW (planned in API Gateway, not installed) |
| `eslint-plugin-security` | `^3.x` | ESLint security rules | ❌ NEW |
| `vite-plugin-sri` | `^0.1.x` | Subresource integrity for Vite builds | ❌ NEW |
| `@nestjs/schedule` | `^4.x` | Cron for key rotation check | ✅ |
| `@nestjs/terminus` | `^11.x` | Health checks | ✅ |
| `class-validator` | `^0.14.x` | Input validation | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |
| `@nestjs/throttler` | `^6.x` | Rate limiting | ✅ |

New npm dependencies: **4** — `helmet` (security headers), `compression` (response compression), `eslint-plugin-security` (SAST ESLint rules), `vite-plugin-sri` (frontend SRI).

External tools (not npm — CI/dev): `gitleaks`, `semgrep`, `snyk` (CLI), `trivy`.

---

> **This module hardens everything the other 25 modules built.** It doesn't add features — it closes gaps. Every missing header, every unvalidated outbound URL, every accepted-but-dangerous Content-Type is a door left open. This module locks them all.

> **OWASP Top 10: 10/10 covered.** Each attack category has at least 2 mitigations (defense in depth). The coverage map in Section 25 is the artifact you hand to auditors, pentesters, and Enterprise security reviewers.

> **The CI pipeline is the real force multiplier.** npm audit + Snyk + gitleaks + eslint-plugin-security + semgrep running on EVERY PR means vulnerabilities are caught BEFORE they reach production. The pre-commit hook (gitleaks) catches secrets BEFORE they reach the remote. This is shift-left security.

> **4 new npm dependencies, 4 external tools.** The security layer is mostly middleware, guards, and configuration — not heavy libraries. The external tools (gitleaks, semgrep, Snyk, trivy) run in CI, not in the application.
