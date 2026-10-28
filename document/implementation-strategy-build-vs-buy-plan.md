# Module 5 — Implementation Strategy: Build vs. Buy

## Execution amendment — 2026-10-26

- **Plan ID / stage:** DEC / A; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** None; start with the current repository baseline.. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own build/library/vendor decisions; retain the existing custom-auth MVP verdict, with external IdP integration as a separately tested mode.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Record issuer/audience/algorithm allowlists and map each auth method to one owner; never infer approval from package availability.
- **Acceptance gate:** A decision record names the selected mode, rejected alternatives, credential ownership, and migration boundary.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Strategic decision framework for every authentication & authorization component  
> **Depends on**: Current repository baseline; authoritative gates are listed above and in [modules.md](modules.md).
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL · React 19 · Python 3.14 FastAPI · Redis

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Decision Framework — How Top Companies Decide](#2-decision-framework--how-top-companies-decide)
3. [Component Inventory — What Needs a Decision](#3-component-inventory--what-needs-a-decision)
4. [Vendor Landscape — Deep Comparison](#4-vendor-landscape--deep-comparison)
5. [Decision Matrix — Weighted Scoring](#5-decision-matrix--weighted-scoring)
6. [Component-by-Component Verdict](#6-component-by-component-verdict)
7. [C1: User Identity Store — BUILD](#7-c1-user-identity-store--build)
8. [C2: Email + Password Authentication — BUILD](#8-c2-email--password-authentication--build)
9. [C3: OAuth 2.0 / Social Login — HYBRID (Library + Custom)](#9-c3-oauth-20--social-login--hybrid-library--custom)
10. [C4: SAML 2.0 / Enterprise SSO — BUY (Library)](#10-c4-saml-20--enterprise-sso--buy-library)
11. [C5: Magic Link / Passwordless — BUILD](#11-c5-magic-link--passwordless--build)
12. [C6: MFA (TOTP + WebAuthn) — HYBRID (Library + Custom)](#12-c6-mfa-totp--webauthn--hybrid-library--custom)
13. [C7: JWT Token Infrastructure — BUILD (with Library)](#13-c7-jwt-token-infrastructure--build-with-library)
14. [C8: Session Management — BUILD](#14-c8-session-management--build)
15. [C9: API Key System — BUILD](#15-c9-api-key-system--build)
16. [C10: RBAC & Authorization — BUILD (with Library)](#16-c10-rbac--authorization--build-with-library)
17. [C11: Multi-Tenancy — BUILD](#17-c11-multi-tenancy--build)
18. [C12: Rate Limiting & Abuse Prevention — BUY (Library)](#18-c12-rate-limiting--abuse-prevention--buy-library)
19. [C13: Email Delivery (Transactional) — BUY (Service)](#19-c13-email-delivery-transactional--buy-service)
20. [C14: Audit Logging — BUILD](#20-c14-audit-logging--build)
21. [C15: Cryptography Primitives — BUY (Library, NEVER Build)](#21-c15-cryptography-primitives--buy-library-never-build)
22. [Full Vendor vs. In-House: The Auth0/Clerk Question](#22-full-vendor-vs-in-house-the-auth0clerk-question)
23. [Hybrid Architecture — How the Pieces Fit Together](#23-hybrid-architecture--how-the-pieces-fit-together)
24. [Library Selection — Exact Packages and Versions](#24-library-selection--exact-packages-and-versions)
25. [Cost Analysis — 3-Year TCO Comparison](#25-cost-analysis--3-year-tco-comparison)
26. [Risk Register — What Can Go Wrong](#26-risk-register--what-can-go-wrong)
27. [Migration Path — If We Change Our Mind Later](#27-migration-path--if-we-change-our-mind-later)
28. [Vendor Lock-In Assessment](#28-vendor-lock-in-assessment)
29. [Compliance & Data Residency Considerations](#29-compliance--data-residency-considerations)
30. [Build Quality Gates — When Built Code is Production-Ready](#30-build-quality-gates--when-built-code-is-production-ready)
31. [Team Capability Assessment](#31-team-capability-assessment)
32. [Final Recommendation & Execution Order](#32-final-recommendation--execution-order)

---

## 1. Why This Module Exists

### The Strategic Question

```
For EVERY component in Modules 1-4, we must answer:

  ┌────────────────────────────────────────────────────────────────┐
  │  Should we BUILD it ourselves, BUY a managed service,          │
  │  or ADOPT a library and build around it?                       │
  │                                                                │
  │  BUILD  = Write from scratch. Full control, full responsibility│
  │  BUY    = Use a SaaS (Auth0, Clerk, WorkOS, etc.)             │
  │  HYBRID = Use open-source libraries for the hard crypto/       │
  │           protocol parts, build the integration ourselves      │
  └────────────────────────────────────────────────────────────────┘

  This is NOT a religious decision. It is a BUSINESS decision with
  quantifiable dimensions: cost, time, control, risk, compliance.
```

### What Goes Wrong Without This Analysis

```
SCENARIO 1: "Build everything" (the ego trap)
├─ Team of 3 builds custom SAML parser → 6 months wasted
├─ Ships with XML signature wrapping vulnerability
├─ First enterprise customer's pen test finds it in hour 2
├─ Cost: $300K engineering time + $0 reuse value

SCENARIO 2: "Buy everything" (the convenience trap)
├─ Sign Auth0 Enterprise contract at $50K/year
├─ 6 months later: can't customize MCP protocol auth flow
├─ Auth0 doesn't support JSON-RPC session binding
├─ Stuck: can't leave (data migration hell), can't extend (closed platform)
├─ Cost: $150K/3yr + custom escape hatch anyway

SCENARIO 3: "Hybrid" (what this module recommends)
├─ Build what's core to our product (MCP auth, multi-tenancy, RBAC)
├─ Use battle-tested libraries for crypto primitives (jose, argon2, etc.)
├─ Buy only commodity services (email delivery, SAML parsing)
├─ Cost: $40K/3yr services + $80K engineering time = $120K total
└─ Full control over the MCP-specific auth flows
```

### How This Module Relates to Modules 1-4

```
Module 1 (Multi-Tenancy):   DEFINES what we need   → org isolation, roles, plans
Module 2 (Authentication):  DEFINES what we need   → 6 auth methods
Module 3 (Session & Token): DEFINES what we need   → JWT, refresh, session management
Module 4 (RBAC):            DEFINES what we need   → permission engine, guards

Module 5 (This Module):     DECIDES how to deliver → build, buy, or hybrid for each
```

---

## 2. Decision Framework — How Top Companies Decide

### The Build vs. Buy Matrix (Used by Stripe, GitHub, Cloudflare)

```
                    HIGH differentiation
                    (competitive advantage)
                           │
                   BUILD   │   BUILD
                  (invest) │  (invest)
                           │
LOW complexity ────────────┼──────────── HIGH complexity
                           │
                   BUILD   │   BUY or HYBRID
                  (simple) │  (not worth the risk)
                           │
                    LOW differentiation
                    (commodity)
```

### Seven Decision Criteria

| # | Criterion | Weight | Question |
|---|----------|--------|----------|
| 1 | **Competitive Differentiation** | 25% | Does this component make our product uniquely valuable? |
| 2 | **Security Risk** | 20% | How catastrophic is a bug? Can we match vendor security teams? |
| 3 | **Implementation Complexity** | 15% | How many person-months? How many edge cases? |
| 4 | **Ongoing Maintenance** | 15% | Patches, upgrades, spec changes — who handles them? |
| 5 | **Cost (3-Year TCO)** | 10% | Engineering time + vendor fees + infrastructure |
| 6 | **Time to Market** | 10% | How fast must this ship? |
| 7 | **Vendor Lock-In Risk** | 5% | How painful is switching later? |

### Decision Rules (from Amazon's "two-way door" framework)

```
RULE 1: NEVER build cryptography primitives.
        Use libraries (argon2, jose, @simplewebauthn).
        One subtle bug = total compromise. Not worth the risk.

RULE 2: BUILD what touches your core product loop.
        MCP session binding, tool authorization, tenant scoping.
        A vendor can't know your product-specific requirements.

RULE 3: BUY commodity infrastructure.
        Email delivery, SMS sending, SAML XML parsing.
        These are solved problems with no competitive value.

RULE 4: HYBRID when the PROTOCOL is standard but the INTEGRATION is custom.
        OAuth 2.0: standard protocol → use library for token exchange
                   custom integration → build MCP-specific session binding

RULE 5: If in doubt, BUILD with the option to BUY later.
        It's easier to move FROM custom code TO a vendor
        than FROM a vendor TO custom code (data migration, API changes).
        This is a "two-way door" — we can reverse the decision.
```

---

## 3. Component Inventory — What Needs a Decision

### All 15 Components from Modules 1-4

```
┌─────┬──────────────────────────────────────┬──────────┬───────────────┐
│  #  │ Component                             │ Module   │ Preliminary   │
├─────┼──────────────────────────────────────┼──────────┼───────────────┤
│ C1  │ User Identity Store (User, Org,      │ M1       │ BUILD         │
│     │ Membership, Invitation models)        │          │               │
│ C2  │ Email + Password Authentication       │ M2       │ BUILD         │
│ C3  │ OAuth 2.0 / Social Login             │ M2       │ HYBRID        │
│ C4  │ SAML 2.0 / Enterprise SSO            │ M2       │ BUY (lib)     │
│ C5  │ Magic Link / Passwordless            │ M2       │ BUILD         │
│ C6  │ MFA (TOTP + WebAuthn)               │ M2       │ HYBRID        │
│ C7  │ JWT Token Infrastructure             │ M3       │ BUILD (lib)   │
│ C8  │ Session Management                   │ M3       │ BUILD         │
│ C9  │ API Key System                       │ M3       │ BUILD         │
│ C10 │ RBAC & Authorization Engine          │ M4       │ BUILD (lib)   │
│ C11 │ Multi-Tenancy (RLS, scoping)         │ M1       │ BUILD         │
│ C12 │ Rate Limiting & Abuse Prevention     │ M2       │ BUY (lib)     │
│ C13 │ Email Delivery (transactional)       │ M2       │ BUY (service) │
│ C14 │ Audit Logging                        │ M4       │ BUILD         │
│ C15 │ Cryptography Primitives              │ M2, M3   │ BUY (lib)     │
└─────┴──────────────────────────────────────┴──────────┴───────────────┘
```

---

## 4. Vendor Landscape — Deep Comparison

### Full-Stack Auth Vendors

```
┌──────────────────────────────────────────────────────────────────────────┐
│  AUTH0 (by Okta)                                                         │
│  ├─ WHAT: Full auth platform — login, SSO, MFA, user DB, RBAC           │
│  ├─ PRICING:                                                             │
│  │   Free: 25K MAU, 2 social, no MFA, no custom domains                │
│  │   Essential: $35/mo for 500 MAU (then $0.07/MAU)                     │
│  │   Professional: $240/mo for 500 MAU (then $0.48/MAU)                │
│  │   Enterprise: custom (starts ~$50K/yr)                                │
│  ├─ PROS:                                                                │
│  │   ✅ 20+ years of security hardening (acquired by Okta 2021)         │
│  │   ✅ 30+ social connections out of box                                │
│  │   ✅ Actions (serverless extensibility)                                │
│  │   ✅ Enterprise SSO (SAML, OIDC) built-in                             │
│  │   ✅ Compliance: SOC2, HIPAA BAA, GDPR, FedRAMP                      │
│  ├─ CONS:                                                                │
│  │   ❌ $23K+/yr at 5K MAU on Professional plan                         │
│  │   ❌ Opaque pricing (Enterprise quotes vary wildly)                   │
│  │   ❌ Actions have cold-start latency (200-400ms)                      │
│  │   ❌ Custom token claims require Actions pipeline                     │
│  │   ❌ No native MCP/JSON-RPC session support                           │
│  │   ❌ Data export: user profile only, no session/audit data            │
│  │   ❌ Complex migration: custom DB connections deprecated               │
│  └─ VERDICT: Over-engineered for our use case. Price + lock-in too high. │
│                                                                          │
│  CLERK                                                                   │
│  ├─ WHAT: Modern auth with React-first SDK                               │
│  ├─ PRICING:                                                             │
│  │   Free: 10K MAU, 5 social                                            │
│  │   Pro: $25/mo + $0.02/MAU after 10K                                  │
│  │   Enterprise: custom                                                  │
│  ├─ PROS:                                                                │
│  │   ✅ Beautiful pre-built React components                              │
│  │   ✅ Excellent DX (hooks, middleware)                                  │
│  │   ✅ Organizations + multi-tenancy built-in                            │
│  │   ✅ Cheaper than Auth0 at every tier                                  │
│  │   ✅ Webhook events for sync                                           │
│  ├─ CONS:                                                                │
│  │   ❌ React-focused (our backend is NestJS, agentic is Python)         │
│  │   ❌ Session management is Clerk-controlled (can't customize)          │
│  │   ❌ No native MCP session binding                                     │
│  │   ❌ Token format is Clerk-specific JWT                                │
│  │   ❌ Python SDK is community-maintained                                │
│  │   ❌ Vendor lock-in: user data in Clerk's DB                          │
│  │   ❌ Organization roles are fixed (admin/member/guest)                 │
│  └─ VERDICT: Best DX, but can't customize enough for MCP protocol.       │
│                                                                          │
│  WORKOS                                                                   │
│  ├─ WHAT: Enterprise SSO + Directory Sync specialist                     │
│  ├─ PRICING:                                                             │
│  │   SSO: $125/connection/month                                          │
│  │   Directory Sync: $125/connection/month                               │
│  │   AuthKit (full auth): $0.20/MAU after 1M free                       │
│  ├─ PROS:                                                                │
│  │   ✅ Best-in-class SAML/OIDC SSO implementation                       │
│  │   ✅ Admin Portal (self-service SSO config for your customers)         │
│  │   ✅ Directory Sync (SCIM, Okta, Azure AD, Google Workspace)          │
│  │   ✅ Clean API, good docs                                              │
│  ├─ CONS:                                                                │
│  │   ❌ SSO-focused — password auth, MFA are secondary                   │
│  │   ❌ $125/connection = expensive at scale (50 SSO customers = $6.25K) │
│  │   ❌ Organizations model less flexible than custom                     │
│  └─ VERDICT: Consider for Enterprise SSO ONLY if customer demand is high.│
│                                                                          │
│  SUPERTOKENS (open-source)                                               │
│  ├─ WHAT: Self-hosted auth solution                                      │
│  ├─ PRICING: Free (self-host), Managed: $0.02/MAU                       │
│  ├─ PROS:                                                                │
│  │   ✅ Open-source core (Apache 2.0)                                    │
│  │   ✅ Self-hosted: full data control                                    │
│  │   ✅ Session management with anti-CSRF, rotation                       │
│  │   ✅ Multi-tenancy support                                             │
│  ├─ CONS:                                                                │
│  │   ❌ Java backend (another runtime to operate)                         │
│  │   ❌ Smaller community than Auth0/Clerk                                │
│  │   ❌ SSO is paid feature                                               │
│  │   ❌ Still need custom MCP integration                                 │
│  └─ VERDICT: Interesting but adds Java dependency. Not worth the trade.  │
│                                                                          │
│  LUCIA (open-source library)                                             │
│  ├─ WHAT: Auth library (not a service) — session management              │
│  ├─ PRICING: Free (MIT license)                                          │
│  ├─ STATUS: Deprecated as of 2024-09 — author recommends                │
│  │          using their guide patterns directly                          │
│  └─ VERDICT: ❌ Deprecated. Do not use.                                  │
│                                                                          │
│  BETTER-AUTH (open-source library)                                       │
│  ├─ WHAT: TypeScript auth framework — bring-your-own-DB                  │
│  ├─ PRICING: Free (MIT license)                                          │
│  ├─ PROS:                                                                │
│  │   ✅ Works with any DB (Prisma adapter available)                      │
│  │   ✅ Plugin system: OAuth, MFA, organizations                          │
│  │   ✅ No external service needed                                        │
│  ├─ CONS:                                                                │
│  │   ❌ Young project (v1.0 in 2024)                                     │
│  │   ❌ Limited NestJS integration (framework-agnostic)                   │
│  │   ❌ Session model may not fit MCP protocol needs                      │
│  └─ VERDICT: Watch for v2. Too young for enterprise production.          │
└──────────────────────────────────────────────────────────────────────────┘
```

### Library-Level Options (What We Actually Use)

```
┌──────────────────────────────────────────────────────────────────────┐
│  LIBRARIES WE WILL USE (the "buy library" strategy)                  │
│                                                                      │
│  jose@5.x           — JWT sign/verify, JWKS, JWE                    │
│  argon2@0.41.x      — Password hashing (Argon2id)                   │
│  @simplewebauthn/*  — WebAuthn (FIDO2) registration + verification  │
│  otpauth@9.x        — TOTP generation and verification              │
│  openid-client@6.x  — OAuth 2.0 / OIDC client (token exchange)     │
│  samlify@2.x        — SAML 2.0 SP implementation                    │
│  @casl/ability@6.x  — Isomorphic authorization rules engine         │
│  @casl/prisma@1.x   — CASL → Prisma condition adapter               │
│  ioredis@5.x        — Redis client (rate limiting, cache, blocklist)│
│  nodemailer@6.x     — Email sending (SMTP transport to SES/Resend) │
│  @nestjs/throttler@6.x — NestJS rate limiting module                │
│  helmet@8.x         — HTTP security headers                         │
│  cookie-parser@1.x  — Cookie parsing for refresh tokens             │
│  csrf-csrf@3.x      — CSRF protection (double submit pattern)       │
│  zod@3.x            — Runtime schema validation (already installed) │
│                                                                      │
│  TOTAL LIBRARY COST: $0 (all MIT/ISC/Apache-2.0 licensed)           │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 5. Decision Matrix — Weighted Scoring

### Scoring: 1 (worst) → 5 (best) per criterion

```
Component          │Diff│SecR│Comp│Maint│Cost│Time│Lock│ SCORE │ Verdict
───────────────────┼────┼────┼────┼─────┼────┼────┼────┼───────┼────────
C1  Identity Store │ 5  │ 3  │ 2  │  2  │ 5  │ 4  │ 5  │ 3.85  │ BUILD
C2  Email+Password │ 3  │ 4  │ 2  │  2  │ 5  │ 4  │ 5  │ 3.45  │ BUILD
C3  OAuth 2.0      │ 2  │ 4  │ 4  │  3  │ 4  │ 3  │ 3  │ 3.15  │ HYBRID
C4  SAML SSO       │ 1  │ 5  │ 5  │  4  │ 4  │ 2  │ 2  │ 3.30  │ BUY lib
C5  Magic Link     │ 3  │ 2  │ 1  │  1  │ 5  │ 5  │ 5  │ 3.15  │ BUILD
C6  MFA            │ 2  │ 5  │ 4  │  3  │ 4  │ 3  │ 3  │ 3.40  │ HYBRID
C7  JWT Infra      │ 4  │ 5  │ 3  │  2  │ 5  │ 4  │ 5  │ 4.00  │ BUILD+lib
C8  Session Mgmt   │ 5  │ 3  │ 3  │  2  │ 5  │ 3  │ 5  │ 3.85  │ BUILD
C9  API Keys       │ 5  │ 3  │ 2  │  1  │ 5  │ 5  │ 5  │ 4.00  │ BUILD
C10 RBAC           │ 5  │ 3  │ 3  │  2  │ 4  │ 3  │ 4  │ 3.70  │ BUILD+lib
C11 Multi-Tenancy  │ 5  │ 4  │ 3  │  2  │ 5  │ 3  │ 5  │ 4.05  │ BUILD
C12 Rate Limiting  │ 1  │ 2  │ 2  │  2  │ 5  │ 5  │ 5  │ 2.85  │ BUY lib
C13 Email Delivery │ 1  │ 1  │ 1  │  1  │ 3  │ 5  │ 2  │ 1.75  │ BUY svc
C14 Audit Logging  │ 4  │ 2  │ 2  │  2  │ 5  │ 4  │ 5  │ 3.50  │ BUILD
C15 Crypto Prims   │ 1  │ 5  │ 5  │  5  │ 5  │ 5  │ 5  │ 4.00  │ BUY lib

Score formula: Diff×0.25 + SecRisk×0.20 + Comp×0.15 + Maint×0.15 
               + Cost×0.10 + Time×0.10 + Lock×0.05

Higher Diff    = more reason to BUILD (competitive advantage)
Higher SecRisk = more reason to BUY (don't risk crypto bugs)
Higher Comp    = more reason to BUY (too complex to build well)
Higher Maint   = more reason to BUY (ongoing burden)
Higher Cost    = more reason to BUILD (vendor cost avoided)
Higher Time    = more reason to BUILD (can ship fast enough)
Higher Lock    = more reason to BUILD (no lock-in)
```

---

## 6. Component-by-Component Verdict

### Summary Table

```
┌─────────────────────────────────────────────────────────────────────┐
│  FINAL VERDICTS                                                      │
│                                                                     │
│  🔨 BUILD (write ourselves, using standard libraries):              │
│  ├─ C1:  User Identity Store (Prisma models)                        │
│  ├─ C2:  Email + Password Auth (argon2 for hashing)                │
│  ├─ C5:  Magic Link (nodemailer + signed tokens)                   │
│  ├─ C7:  JWT Infrastructure (jose for crypto)                      │
│  ├─ C8:  Session Management (Redis + Prisma)                       │
│  ├─ C9:  API Key System (crypto.randomBytes + SHA-256)             │
│  ├─ C10: RBAC Engine (CASL for rules, NestJS guards for enforce)   │
│  ├─ C11: Multi-Tenancy (Prisma middleware + PostgreSQL RLS)        │
│  └─ C14: Audit Logging (Prisma + NestJS interceptor)               │
│                                                                     │
│  🔧 HYBRID (library does the hard part, we build integration):      │
│  ├─ C3:  OAuth 2.0 (openid-client for token exchange)             │
│  └─ C6:  MFA (otpauth for TOTP, @simplewebauthn for WebAuthn)     │
│                                                                     │
│  🛒 BUY (use library or service, don't touch internals):            │
│  ├─ C4:  SAML SSO (samlify handles XML signatures)                │
│  ├─ C12: Rate Limiting (@nestjs/throttler + ioredis)               │
│  ├─ C13: Email Delivery (AWS SES or Resend API)                    │
│  └─ C15: Cryptography (jose, argon2 — NEVER hand-roll)            │
│                                                                     │
│  ❌ NOT BUYING (Full-stack auth vendors):                           │
│  ├─ Auth0:  Too expensive, can't customize MCP auth flow           │
│  ├─ Clerk:  React-focused, fixed session model                     │
│  ├─ WorkOS:  Consider for Enterprise SSO only (future)             │
│  └─ SuperTokens: Adds Java runtime, not worth the complexity      │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 7. C1: User Identity Store — BUILD

### Verdict: BUILD

### Why Build

```
REASON 1: Core to our product
├─ User, Organization, Membership — these ARE our data model
├─ Every query, every controller, every guard references them
├─ Outsourcing them means outsourcing our schema design
└─ No vendor understands MCP tool ownership or privacy rules

REASON 2: Already using Prisma + PostgreSQL
├─ Adding 6 tables to existing schema is trivial
├─ No new infrastructure
├─ Prisma gives us type-safe queries, migrations, seeding
└─ Can add fields like `mfaSecret`, `planTier` without vendor limits

REASON 3: Data ownership
├─ User PII stays in OUR database, under OUR encryption
├─ No third-party data processing agreement needed
├─ Full control over retention, deletion, portability (GDPR)
└─ Customers control their data geography

REASON 4: Zero vendor cost
├─ PostgreSQL: already running
├─ Prisma: free (MIT)
├─ Cost: engineer-hours only
└─ No per-MAU pricing that scales with success
```

### Implementation Details

```typescript
// Already defined in Module 1 plan — Prisma schema:

model User {
  id                String       @id @default(uuid()) @db.Uuid
  email             String       @unique
  emailVerified     Boolean      @default(false) @map("email_verified")
  passwordHash      String?      @map("password_hash")  // null for OAuth-only
  mfaSecret         String?      @map("mfa_secret")     // encrypted TOTP secret
  mfaEnabled        Boolean      @default(false) @map("mfa_enabled")
  webauthnCredentials Json?      @map("webauthn_credentials") // FIDO2 keys
  status            UserStatus   @default(ACTIVE)
  isPlatformAdmin   Boolean      @default(false) @map("is_platform_admin")
  lastLoginAt       DateTime?    @map("last_login_at")
  createdAt         DateTime     @default(now()) @map("created_at")
  updatedAt         DateTime     @updatedAt @map("updated_at")

  memberships       Membership[]
  sessions          Session[]
  @@map("users")
}

model Organization {
  id        String   @id @default(uuid()) @db.Uuid
  name      String
  slug      String   @unique
  plan      PlanTier @default(FREE)
  settings  Json     @default("{}")
  // ... (full schema in Module 1)
}

model Membership {
  id             String     @id @default(uuid()) @db.Uuid
  userId         String     @db.Uuid @map("user_id")
  organizationId String     @db.Uuid @map("organization_id")
  role           MemberRole @default(MEMBER)
  // ... (full schema in Module 1)
  @@unique([userId, organizationId])
}

// Effort: 8 hours (Prisma schema + migration + seed data + unit tests)
```

### Risk: What If We're Wrong?

```
EXIT STRATEGY:
├─ Prisma schema is portable — can export to any PostgreSQL-compatible DB
├─ If we later adopt Clerk: sync Users to Clerk via webhook (Clerk allows)
├─ If we later adopt Auth0: use Auth0 Custom DB Connections (deprecated but works)
├─ Data is ours — worst case is writing a migration script
└─ RISK: LOW — identity store is the last thing you'd outsource
```

---

## 8. C2: Email + Password Authentication — BUILD

### Verdict: BUILD (with argon2 library for hashing)

### Why Build

```
REASON 1: Simple, well-understood pattern
├─ Register: validate email, hash password, insert User row
├─ Login: find user, verify hash, issue tokens (Module 3)
├─ Reset: generate secure token, send email, update hash
├─ Total: ~300 lines of service code

REASON 2: Full control over password policy
├─ Minimum length: 12 characters (NIST SP 800-63B)
├─ Check against breach database (HaveIBeenPwned k-anonymity API)
├─ No password rotation requirement (NIST no longer recommends it)
├─ Custom error messages for UX

REASON 3: Zero vendor overhead
├─ No SDK, no webhook sync, no API latency
├─ One DB query to authenticate
└─ Works offline (no external dependency)
```

### What We DON'T Build (use argon2 library)

```
CRITICAL: We DO NOT implement Argon2id ourselves.

We use the `argon2` npm package (v0.41.x), which:
├─ Wraps the reference C implementation via N-API
├─ Compiles to native code (no JS crypto)
├─ Parameters: time=3, memory=65536 (64 MB), parallelism=4
├─ Returns: $argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>
├─ Verify: argon2.verify(hash, password) → boolean
└─ WHY NOT bcrypt: Argon2id is memory-hard (resists GPU attacks)
                   bcrypt is 25 years old, compute-hard only
```

### Code-Level Detail

```typescript
// src/auth/services/password.service.ts

import * as argon2 from 'argon2';

@Injectable()
export class PasswordService {
  private readonly ARGON2_OPTIONS: argon2.Options = {
    type: argon2.argon2id,       // Argon2id (hybrid: side-channel + GPU resistant)
    memoryCost: 65536,            // 64 MB
    timeCost: 3,                  // 3 iterations
    parallelism: 4,               // 4 threads
    hashLength: 32,               // 256-bit hash
  };

  async hash(password: string): Promise<string> {
    return argon2.hash(password, this.ARGON2_OPTIONS);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    return argon2.verify(hash, password);
  }

  async needsRehash(hash: string): Promise<boolean> {
    return argon2.needsRehash(hash, this.ARGON2_OPTIONS);
  }

  validate(password: string): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    if (password.length < 12) errors.push('Minimum 12 characters');
    if (password.length > 128) errors.push('Maximum 128 characters');
    // NIST 800-63B: no composition rules, no rotation
    // DO check against breached passwords (k-anonymity API)
    return { valid: errors.length === 0, errors };
  }
}

// src/auth/services/auth.service.ts — register flow

async register(dto: RegisterDto): Promise<{ user: User; tokens: TokenPair }> {
  // 1. Validate password strength
  const validation = this.password.validate(dto.password);
  if (!validation.valid) {
    throw new BadRequestException(validation.errors);
  }

  // 2. Check breached password (HaveIBeenPwned k-anonymity)
  const breached = await this.hibp.isBreached(dto.password);
  if (breached) {
    throw new BadRequestException('This password has appeared in a data breach');
  }

  // 3. Hash password
  const passwordHash = await this.password.hash(dto.password);

  // 4. Create user + membership in transaction
  const { user, membership } = await this.prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: dto.email.toLowerCase().trim(),
        passwordHash,
      },
    });

    // Create default personal organization
    const org = await tx.organization.create({
      data: { name: `${dto.name}'s Org`, slug: generateSlug(dto.name) },
    });

    const membership = await tx.membership.create({
      data: {
        userId: user.id,
        organizationId: org.id,
        role: MemberRole.OWNER,
      },
    });

    return { user, membership };
  });

  // 5. Issue tokens (Module 3)
  const tokens = await this.tokenService.issueTokenPair(user, membership);

  // 6. Send verification email (async, don't block response)
  this.emailService.sendVerificationEmail(user.email, user.id).catch(
    (err) => this.logger.error('Verification email failed', err),
  );

  return { user, tokens };
}

// Effort: 16 hours (service, controller, DTOs, validation, tests)
```

---

## 9. C3: OAuth 2.0 / Social Login — HYBRID (Library + Custom)

### Verdict: HYBRID

```
WHAT WE BUY (library):
├─ openid-client@6.x handles:
│   ├─ Discovery document fetching (.well-known/openid-configuration)
│   ├─ Authorization URL construction with PKCE
│   ├─ Token exchange (code → tokens)
│   ├─ ID token signature verification
│   └─ UserInfo endpoint call
│
WHAT WE BUILD (custom):
├─ NestJS controller routes (/auth/oauth/:provider/start, /callback)
├─ Provider configuration management (client IDs, secrets per org)
├─ Account linking (OAuth identity → existing User)
├─ Org-level SSO enforcement ("only allow Google login for @company.com")
├─ MCP session binding after OAuth callback
└─ Frontend OAuth popup/redirect flow

WHY HYBRID (not full buy):
├─ Auth0's social login = $23K+/yr at scale
├─ openid-client = free, maintained by the OpenID Foundation
├─ We need custom session binding for MCP protocol
├─ We need per-org provider configuration (not global)
└─ 3 providers initially (Google, GitHub, Microsoft) — not 30
```

### Implementation Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│  OAuth 2.0 + PKCE Flow — Our Implementation                      │
│                                                                  │
│  Browser          NestJS (our code)         Google (example)     │
│    │                    │                        │                │
│    │ GET /oauth/google/start                     │                │
│    │ ─────────────────→│                         │                │
│    │                    │ openid-client:           │                │
│    │                    │ ├─ generate PKCE pair    │                │
│    │                    │ ├─ store verifier in     │                │
│    │                    │ │  encrypted cookie      │                │
│    │                    │ └─ build auth URL        │                │
│    │ ←─── 302 Redirect to Google ────────────────│                │
│    │                    │                        │                │
│    │ ────────────── User consents ──────────────→│                │
│    │                    │                        │                │
│    │ ←──── 302 /oauth/google/callback?code=xxx ──│                │
│    │                    │                        │                │
│    │ GET /oauth/google/callback?code=xxx         │                │
│    │ ─────────────────→│                         │                │
│    │                    │ openid-client:           │                │
│    │                    │ ├─ exchange code          │                │
│    │                    │ │  (sends PKCE verifier)  │                │
│    │                    │ ├─ verify ID token sig    │                │
│    │                    │ └─ return { sub, email }  │                │
│    │                    │                          │                │
│    │                    │ OUR CODE:                 │                │
│    │                    │ ├─ find/create User       │                │
│    │                    │ ├─ create Membership      │                │
│    │                    │ ├─ create Session          │                │
│    │                    │ └─ issue JWT + refresh     │                │
│    │                    │                           │                │
│    │ ←── Set-Cookie: refresh_token                  │                │
│    │ ←── Body: { accessToken, user }                │                │
└──────────────────────────────────────────────────────────────────┘
```

### Code-Level: openid-client Integration

```typescript
// src/auth/oauth/oauth.service.ts

import { Issuer, Client, generators } from 'openid-client';

interface OAuthProviderConfig {
  issuerUrl: string;     // https://accounts.google.com
  clientId: string;
  clientSecret: string;
  scopes: string[];
  callbackPath: string;
}

const PROVIDERS: Record<string, OAuthProviderConfig> = {
  google: {
    issuerUrl: 'https://accounts.google.com',
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    scopes: ['openid', 'email', 'profile'],
    callbackPath: '/auth/oauth/google/callback',
  },
  github: {
    issuerUrl: 'https://github.com', // GitHub uses manual config, not discovery
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    scopes: ['read:user', 'user:email'],
    callbackPath: '/auth/oauth/github/callback',
  },
  microsoft: {
    issuerUrl: 'https://login.microsoftonline.com/common/v2.0',
    clientId: process.env.MICROSOFT_CLIENT_ID,
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
    scopes: ['openid', 'email', 'profile'],
    callbackPath: '/auth/oauth/microsoft/callback',
  },
};

@Injectable()
export class OAuthService {
  private clients: Map<string, Client> = new Map();

  async onModuleInit(): Promise<void> {
    for (const [name, config] of Object.entries(PROVIDERS)) {
      const issuer = await Issuer.discover(config.issuerUrl);
      const client = new issuer.Client({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uris: [`${process.env.BASE_URL}${config.callbackPath}`],
        response_types: ['code'],
      });
      this.clients.set(name, client);
    }
  }

  getAuthorizationUrl(provider: string): { url: string; state: string; codeVerifier: string } {
    const client = this.clients.get(provider);
    const codeVerifier = generators.codeVerifier();
    const codeChallenge = generators.codeChallenge(codeVerifier);
    const state = generators.state();

    const url = client.authorizationUrl({
      scope: PROVIDERS[provider].scopes.join(' '),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    return { url, state, codeVerifier };
  }

  async handleCallback(
    provider: string,
    code: string,
    codeVerifier: string,
  ): Promise<{ email: string; sub: string; name?: string; picture?: string }> {
    const client = this.clients.get(provider);

    const tokenSet = await client.callback(
      `${process.env.BASE_URL}${PROVIDERS[provider].callbackPath}`,
      { code },
      { code_verifier: codeVerifier },
    );

    const claims = tokenSet.claims();
    const userinfo = await client.userinfo(tokenSet.access_token);

    return {
      email: userinfo.email || claims.email,
      sub: claims.sub,
      name: userinfo.name || claims.name,
      picture: userinfo.picture,
    };
  }
}

// Effort: 24 hours (3 providers × 8h: config, controller, account linking, tests)
```

---

## 10. C4: SAML 2.0 / Enterprise SSO — BUY (Library)

### Verdict: BUY (samlify library) — Do NOT build a SAML parser

### Why BUY (Library)

```
DANGER ZONE: SAML is the single most dangerous auth component to implement.

SAML XML Signature Wrapping Attacks (CVE-2017-11427, CVE-2018-0489):
├─ An attacker modifies the SAML assertion while preserving valid signature
├─ The signed element and the evaluated element are different
├─ This is NOT a coding mistake — it's a fundamental XML canonicalization issue
├─ Virtually every custom SAML implementation has had this vulnerability
├─ Including: OneLogin (CVE-2017-11427), Duo (CVE-2018-7340), Clever

THE RULE:
┌──────────────────────────────────────────────────────────────────────┐
│  NEVER parse SAML XML yourself. NEVER validate XML signatures       │
│  yourself. NEVER canonicalize XML yourself. Use a library that has  │
│  been through security audits and has a CVE disclosure history.     │
└──────────────────────────────────────────────────────────────────────┘
```

### Library Choice: samlify

```
samlify@2.x
├─ WHAT: SAML 2.0 Service Provider implementation for Node.js
├─ Handles: XML signing, signature verification, assertion parsing,
│           metadata generation, SP-initiated and IdP-initiated SSO
├─ License: MIT
├─ Maturity: 4+ years, 200+ GitHub stars, active maintenance
├─ Security: has processed CVE reports (sign of responsible disclosure)
├─ Alternative considered: passport-saml (more popular but tightly coupled
│  to Express/Passport middleware — we're NestJS, not Express-raw)

WHAT samlify DOES (we don't touch):
├─ XML canonicalization (C14N)
├─ XML digital signature verification (xmldsig)
├─ SAML assertion decryption (XMLEnc)
├─ Certificate chain validation
└─ Replay detection (InResponseTo, NotOnOrAfter)

WHAT WE BUILD (integration):
├─ NestJS controller routes (/auth/saml/:orgSlug/login, /acs)
├─ SP metadata endpoint per org (/auth/saml/:orgSlug/metadata)
├─ IdP configuration CRUD (admin UI to paste IdP metadata)
├─ Attribute mapping (IdP → our User model fields)
├─ Account provisioning (JIT: create user on first SAML login)
└─ MCP session binding after SAML assertion
```

### Code-Level: samlify Integration

```typescript
// src/auth/saml/saml.service.ts

import * as samlify from 'samlify';
import * as validator from '@authenio/samlify-xsd-schema-validator';

// Use schema validator to prevent XML wrapping attacks
samlify.setSchemaValidator(validator);

@Injectable()
export class SamlService {
  async createServiceProvider(orgSlug: string): Promise<samlify.ServiceProviderInstance> {
    const baseUrl = `${process.env.BASE_URL}/auth/saml/${orgSlug}`;

    return samlify.ServiceProvider({
      entityID: `${baseUrl}/metadata`,
      assertionConsumerService: [{
        Binding: samlify.Constants.namespace.binding.post,
        Location: `${baseUrl}/acs`,
      }],
      signingCert: await this.getSpCert(orgSlug),
      privateKey: await this.getSpPrivateKey(orgSlug),
      authnRequestsSigned: true,
      wantAssertionsSigned: true,
      wantMessageSigned: true,
    });
  }

  async createIdentityProvider(orgId: string): Promise<samlify.IdentityProviderInstance> {
    const config = await this.prisma.ssoConfig.findUnique({
      where: { organizationId: orgId },
    });

    return samlify.IdentityProvider({
      metadata: config.idpMetadataXml,
      // OR individual fields:
      // entityID: config.idpEntityId,
      // singleSignOnService: [{ Binding: ..., Location: config.idpSsoUrl }],
      // signingCert: config.idpCertificate,
    });
  }

  async parseAssertion(
    sp: samlify.ServiceProviderInstance,
    idp: samlify.IdentityProviderInstance,
    samlResponse: string,
  ): Promise<{ email: string; nameId: string; attributes: Record<string, string> }> {
    const { extract } = await sp.parseLoginResponse(idp, 'post', {
      body: { SAMLResponse: samlResponse },
    });

    return {
      email: extract.attributes.email
        || extract.attributes['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'],
      nameId: extract.nameID,
      attributes: extract.attributes,
    };
  }
}

// Effort: 32 hours (SP config, IdP config CRUD, JIT provisioning,
//                    attribute mapping, admin UI, testing with Okta/Azure AD)
```

### Future Option: WorkOS

```
IF enterprise SSO demand exceeds 20 connections:
├─ Consider WorkOS Admin Portal ($125/connection/mo)
├─ WorkOS handles IdP configuration UI (customer self-service)
├─ Saves us from building the IdP metadata upload UI
├─ Decision point: when SSO support tickets exceed 5/week
└─ Migration: replace samlify with WorkOS API calls (1-2 week effort)
```

---

## 11. C5: Magic Link / Passwordless — BUILD

### Verdict: BUILD

```
REASON: It's just an email with a signed token. 50 lines of code.

Flow:
1. User enters email
2. Generate cryptographically random token (crypto.randomBytes(32))
3. Store SHA-256(token) in DB with expiry (15 min) and email
4. Email the raw token in a URL: /auth/magic?token=<hex>
5. User clicks → look up SHA-256(token) → match → issue session
6. Delete the token row (one-time use)

Libraries needed:
├─ crypto (Node.js built-in) — token generation
├─ nodemailer — email delivery
└─ That's it. No SAML, no XML, no signatures.

Effort: 8 hours (service, controller, email template, tests)
```

### Code-Level

```typescript
// src/auth/services/magic-link.service.ts

import { randomBytes, createHash } from 'node:crypto';

@Injectable()
export class MagicLinkService {
  private readonly TOKEN_BYTES = 32;          // 256 bits
  private readonly EXPIRY_MINUTES = 15;

  async send(email: string): Promise<void> {
    const normalized = email.toLowerCase().trim();

    // Find or validate user exists (or allow registration)
    const user = await this.prisma.user.findUnique({
      where: { email: normalized },
    });
    if (!user) {
      // Don't reveal whether email exists — still return 200
      // But don't send an email
      return;
    }

    // Rate limit: max 3 magic links per email per 15 minutes
    const recentCount = await this.prisma.magicLink.count({
      where: {
        email: normalized,
        createdAt: { gt: new Date(Date.now() - 15 * 60_000) },
      },
    });
    if (recentCount >= 3) {
      return; // Silent rate limit — don't reveal
    }

    // Generate token
    const rawToken = randomBytes(this.TOKEN_BYTES).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    // Store hash (never store the raw token)
    await this.prisma.magicLink.create({
      data: {
        tokenHash,
        email: normalized,
        expiresAt: new Date(Date.now() + this.EXPIRY_MINUTES * 60_000),
      },
    });

    // Send email
    const url = `${process.env.FRONTEND_URL}/auth/magic?token=${rawToken}`;
    await this.emailService.sendMagicLink(normalized, url);
  }

  async verify(rawToken: string): Promise<User> {
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    const link = await this.prisma.magicLink.findUnique({
      where: { tokenHash },
    });

    if (!link) throw new UnauthorizedException('Invalid or expired link');
    if (link.expiresAt < new Date()) {
      await this.prisma.magicLink.delete({ where: { id: link.id } });
      throw new UnauthorizedException('Link expired');
    }

    // Delete token (one-time use)
    await this.prisma.magicLink.delete({ where: { id: link.id } });

    const user = await this.prisma.user.findUnique({
      where: { email: link.email },
    });

    // Mark email as verified (they proved ownership)
    if (!user.emailVerified) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: true },
      });
    }

    return user;
  }
}
```

---

## 12. C6: MFA (TOTP + WebAuthn) — HYBRID (Library + Custom)

### Verdict: HYBRID

```
WHAT WE BUY (libraries):
├─ otpauth@9.x — TOTP generation and verification (RFC 6238)
│   ├─ Generates TOTP secret + otpauth:// URI for QR code
│   ├─ Verifies 6-digit codes with time window tolerance
│   ├─ Handles time drift (±1 step = 30 seconds)
│   └─ WHY: TOTP math is simple but edge cases are tricky
│           (time drift, replay prevention, recovery codes)
│
├─ @simplewebauthn/server@11.x — WebAuthn/FIDO2 server
│   ├─ Generates registration options (challenge, rp info)
│   ├─ Verifies registration response (attestation)
│   ├─ Generates authentication options (challenge, allowCredentials)
│   ├─ Verifies authentication response (assertion)
│   └─ WHY: WebAuthn involves CBOR parsing, COSE key handling,
│           attestation format validation — way too complex to build
│
├─ @simplewebauthn/browser@11.x — WebAuthn browser API wrapper
│   ├─ navigator.credentials.create() with proper encoding
│   └─ navigator.credentials.get() with proper encoding
│
├─ qrcode@1.x — QR code generation for TOTP setup
│   └─ Generates QR from otpauth:// URI

WHAT WE BUILD (custom):
├─ NestJS MFA enrollment flow (enable, verify, disable)
├─ MFA challenge during login (second factor step)
├─ Recovery codes (12 single-use codes, stored as hashes)
├─ MFA enforcement per org (admin can require MFA for all members)
├─ "Remember this device" cookie (30 days, ties to device fingerprint)
├─ MFA required for sensitive operations (@RequireMfa() decorator)
└─ Frontend: TOTP setup wizard, WebAuthn enrollment, recovery flow
```

### Code-Level: TOTP with otpauth

```typescript
// src/auth/mfa/totp.service.ts

import { TOTP, Secret } from 'otpauth';

@Injectable()
export class TotpService {
  private readonly ISSUER = 'MCP Platform';
  private readonly PERIOD = 30;      // seconds
  private readonly DIGITS = 6;
  private readonly ALGORITHM = 'SHA1'; // SHA1 is standard for TOTP (RFC 6238)

  generateSecret(userEmail: string): { secret: string; uri: string } {
    const secret = new Secret({ size: 20 }); // 160-bit secret

    const totp = new TOTP({
      issuer: this.ISSUER,
      label: userEmail,
      algorithm: this.ALGORITHM,
      digits: this.DIGITS,
      period: this.PERIOD,
      secret,
    });

    return {
      secret: secret.base32,       // store this (encrypted) in DB
      uri: totp.toString(),         // otpauth://totp/... — render as QR
    };
  }

  verify(secret: string, token: string): boolean {
    const totp = new TOTP({
      algorithm: this.ALGORITHM,
      digits: this.DIGITS,
      period: this.PERIOD,
      secret: Secret.fromBase32(secret),
    });

    // window: 1 = allow ±1 period (±30 seconds) for time drift
    const delta = totp.validate({ token, window: 1 });
    return delta !== null; // null = invalid
  }

  generateRecoveryCodes(count: number = 12): string[] {
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
      // Format: XXXX-XXXX (8 alphanumeric characters)
      const raw = randomBytes(5).toString('hex').slice(0, 8).toUpperCase();
      codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
    }
    return codes;
  }
}

// Effort: 24 hours (TOTP service, WebAuthn service, enrollment flow,
//                    challenge flow, recovery codes, device trust, tests)
```

### Code-Level: WebAuthn with @simplewebauthn

```typescript
// src/auth/mfa/webauthn.service.ts

import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type {
  RegistrationResponseJSON,
  AuthenticationResponseJSON,
} from '@simplewebauthn/types';

@Injectable()
export class WebAuthnService {
  private readonly RP_NAME = 'MCP Platform';
  private readonly RP_ID = process.env.WEBAUTHN_RP_ID;  // e.g., 'app.mcpplatform.com'
  private readonly ORIGIN = process.env.WEBAUTHN_ORIGIN; // e.g., 'https://app.mcpplatform.com'

  async generateRegistration(user: User, existingCredentials: any[]) {
    return generateRegistrationOptions({
      rpName: this.RP_NAME,
      rpID: this.RP_ID,
      userID: new TextEncoder().encode(user.id),
      userName: user.email,
      attestationType: 'none',           // don't need attestation for 2FA
      excludeCredentials: existingCredentials.map(c => ({
        id: c.credentialId,
        type: 'public-key',
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
  ) {
    return verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.ORIGIN,
      expectedRPID: this.RP_ID,
    });
  }

  async generateAuthentication(credentials: any[]) {
    return generateAuthenticationOptions({
      rpID: this.RP_ID,
      allowCredentials: credentials.map(c => ({
        id: c.credentialId,
        type: 'public-key',
      })),
      userVerification: 'preferred',
    });
  }

  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    credential: any,
  ) {
    return verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: this.ORIGIN,
      expectedRPID: this.RP_ID,
      authenticator: {
        credentialID: credential.credentialId,
        credentialPublicKey: credential.publicKey,
        counter: credential.counter,
      },
    });
  }
}
```

---

## 13. C7: JWT Token Infrastructure — BUILD (with Library)

### Verdict: BUILD (with jose library for cryptographic operations)

```
WHAT WE BUY (jose@5.x):
├─ JWT signing (RS256) — private key operations
├─ JWT verification — public key + signature validation
├─ JWKS endpoint generation — JSON Web Key Set
├─ JWE encryption (if needed for sensitive claims)
├─ Key import/export (PEM, JWK formats)
└─ WHY jose: Web Crypto API based, zero native dependencies,
             maintained by the OpenID Foundation contributor

WHAT WE BUILD (custom):
├─ TokenService: issue access + refresh tokens with our claims
├─ Claim structure: { sub, orgId, orgSlug, role, sid, mfa, authMethod, type, jti }
├─ Token rotation: family-based refresh with theft detection
├─ Token blocklist: Redis SET with TTL (from Module 3)
├─ JWKS endpoint: /auth/.well-known/jwks.json (for Python service)
├─ Key rotation: scheduled RS256 key pair rotation (90-day cycle)
└─ Cross-service verification: Python agentic-ai verifies via JWKS

WHY NOT A VENDOR TOKEN SERVICE:
├─ Auth0 tokens have Auth0-specific claims (iss, aud, azp)
├─ We need custom claims: orgId, role, sid, mfa
├─ We need sub-second token issuance (no network hop)
├─ We need the JWKS endpoint for our Python service
└─ jose + 200 lines of code = complete token infrastructure
```

### Key Rotation Implementation

```typescript
// src/auth/token/key-rotation.service.ts

import { generateKeyPair, exportJWK, importSPKI, importPKCS8 } from 'jose';

interface KeyPair {
  kid: string;            // key ID (UUID)
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicJwk: any;         // for JWKS endpoint
  createdAt: Date;
  expiresAt: Date;
  status: 'active' | 'rotated';
}

@Injectable()
export class KeyRotationService {
  private keys: KeyPair[] = [];
  private readonly ROTATION_DAYS = 90;
  private readonly GRACE_PERIOD_DAYS = 7; // old key stays valid for verification

  async onModuleInit(): Promise<void> {
    // Load keys from encrypted storage (env var or Vault)
    await this.loadOrGenerateKeys();
  }

  async loadOrGenerateKeys(): Promise<void> {
    const stored = await this.loadFromStorage();

    if (stored.length === 0 || this.needsRotation(stored)) {
      const newPair = await this.generateNewKeyPair();
      this.keys = [newPair, ...stored.slice(0, 1)]; // current + previous
      await this.persistToStorage(this.keys);
    } else {
      this.keys = stored;
    }
  }

  private async generateNewKeyPair(): Promise<KeyPair> {
    const { publicKey, privateKey } = await generateKeyPair('RS256', {
      extractable: true,
    });

    const kid = randomUUID();
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = kid;
    publicJwk.use = 'sig';
    publicJwk.alg = 'RS256';

    return {
      kid,
      privateKey,
      publicKey,
      publicJwk,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + this.ROTATION_DAYS * 86400_000),
      status: 'active',
    };
  }

  getSigningKey(): { privateKey: CryptoKey; kid: string } {
    const active = this.keys.find(k => k.status === 'active');
    return { privateKey: active.privateKey, kid: active.kid };
  }

  getJwks(): { keys: any[] } {
    // JWKS includes all non-expired keys (current + grace period)
    return {
      keys: this.keys
        .filter(k => k.expiresAt > new Date(Date.now() - this.GRACE_PERIOD_DAYS * 86400_000))
        .map(k => k.publicJwk),
    };
  }

  private needsRotation(keys: KeyPair[]): boolean {
    const active = keys.find(k => k.status === 'active');
    return !active || active.expiresAt < new Date();
  }
}

// Effort: detailed in Module 3 plan (~40 hours for full token infrastructure)
```

---

## 14. C8: Session Management — BUILD

### Verdict: BUILD

```
WHY BUILD:
├─ MCP protocol requires server-side session binding
│   ├─ MCP sessions (Mcp-Session-Id header) must map to auth sessions
│   ├─ No vendor supports this — it's MCP-specific
│   └─ This is our CORE DIFFERENTIATOR
├─ Session model is tightly coupled to our Prisma schema
├─ Redis session store is simple (SET key TTL value)
├─ Vendor sessions (Auth0, Clerk) are opaque — can't customize
└─ Session management is ~200 lines of service code

WHAT WE BUILD:
├─ SessionService: create, validate, revoke, list by user/org
├─ Redis session cache (fast lookups) + Prisma session table (durability)
├─ Family-based refresh rotation (theft detection — Okta pattern)
├─ MCP session → auth session binding
├─ "Revoke all sessions" for role change / security events
├─ Session metadata: IP, user agent, device fingerprint, last active
└─ Concurrent session limits per plan tier

// Effort: detailed in Module 3 plan (~24 hours)
```

---

## 15. C9: API Key System — BUILD

### Verdict: BUILD

```
WHY BUILD:
├─ API keys are MCP-specific (scoped to tool permissions)
├─ No vendor provides MCP-aware API key scoping
├─ Implementation is straightforward:
│   ├─ Generate: crypto.randomBytes(32) → "mcp_" prefix
│   ├─ Store: SHA-256 hash of key (never store plaintext)
│   ├─ Verify: hash incoming key → DB lookup → check permissions
│   └─ Scope: permissions[] array from Module 4
├─ Zero dependencies beyond Node.js crypto
├─ Stripe's API key model is the reference implementation
└─ ~150 lines of code

// Effort: 12 hours (service, CRUD controller, scoping, tests)
```

### Code-Level

```typescript
// src/auth/api-key/api-key.service.ts

import { randomBytes, createHash } from 'node:crypto';

@Injectable()
export class ApiKeyService {
  private readonly PREFIX = 'mcp_';
  private readonly KEY_BYTES = 32;

  async create(dto: CreateApiKeyDto, orgId: string): Promise<{ key: string; record: ApiKey }> {
    // Generate key
    const rawKey = this.PREFIX + randomBytes(this.KEY_BYTES).toString('hex');
    const keyHash = createHash('sha256').update(rawKey).digest('hex');

    // Show only last 4 characters for display
    const lastFour = rawKey.slice(-4);

    // Validate permissions against assignable list
    validateApiKeyPermissions(dto.permissions);

    const record = await this.prisma.apiKey.create({
      data: {
        name: dto.name,
        keyHash,
        keyPreview: `mcp_...${lastFour}`,
        permissions: dto.permissions,
        organizationId: orgId,
        expiresAt: dto.expiresAt || null,
      },
    });

    // Return raw key ONCE — it's never retrievable again
    return { key: rawKey, record };
  }

  async verify(rawKey: string): Promise<ApiKey | null> {
    if (!rawKey.startsWith(this.PREFIX)) return null;

    const keyHash = createHash('sha256').update(rawKey).digest('hex');

    const apiKey = await this.prisma.apiKey.findUnique({
      where: { keyHash },
      include: { organization: true },
    });

    if (!apiKey) return null;
    if (apiKey.revokedAt) return null;
    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) return null;

    // Update last used timestamp (async, don't block response)
    this.prisma.apiKey.update({
      where: { id: apiKey.id },
      data: { lastUsedAt: new Date() },
    }).catch(() => {}); // fire and forget

    return apiKey;
  }
}
```

---

## 16. C10: RBAC & Authorization — BUILD (with Library)

### Verdict: BUILD (with CASL library for rule evaluation)

```
WHAT WE BUY (@casl/ability@6.x + @casl/prisma@1.x):
├─ Isomorphic rule engine (same rules on backend + frontend)
├─ Condition evaluation (user.id === resource.createdBy)
├─ Prisma integration (CASL conditions → Prisma WHERE clauses)
├─ Rule serialization (server → client JSON transfer)
└─ WHY: CASL is proven at scale, TypeScript-native, zero runtime cost

WHAT WE BUILD (the entire enforcement layer):
├─ Role hierarchy: MemberRole enum + numeric levels
├─ Permission catalog: 40+ permissions
├─ NestJS Guards: RolesGuard, PermissionsGuard, OwnershipGuard
├─ Decorators: @Roles(), @RequirePermissions(), @CheckOwnership()
├─ AbilityFactory: build CASL ability per user+role
├─ Permission resolver: role defaults + org overrides + API key intersection
├─ Frontend: PermissionProvider, usePermissions() hook
├─ Authorization audit logging

WHY NOT AN AUTHORIZATION SERVICE (SpiceDB, OPA, Cerbos):
├─ Our role model is 4 levels — not complex enough to justify
├─ Adding a separate service = new infrastructure + latency
├─ NestJS guards run in-process at <0.1ms
├─ CASL handles our ownership conditions elegantly
├─ Decision point: revisit if we exceed 50 distinct policies
│  or need cross-org resource sharing (Zanzibar territory)
└─ Migration path: CASL rules can be translated to OPA/Rego later

// Effort: detailed in Module 4 plan (~82 hours)
```

---

## 17. C11: Multi-Tenancy — BUILD

### Verdict: BUILD

```
WHY BUILD:
├─ Multi-tenancy is our CORE ARCHITECTURE
├─ No vendor provides MCP-aware tenant scoping
├─ Our approach (Shared DB + RLS) is a Prisma pattern:
│   ├─ AsyncLocalStorage: carries orgId through request lifecycle
│   ├─ Prisma middleware: auto-injects WHERE organizationId = X
│   ├─ PostgreSQL RLS: database-level enforcement (defense in depth)
│   └─ All 3 layers are standard patterns, well-documented
├─ Clerk/Auth0 organizations model is less flexible
│   (fixed roles, can't add custom fields, can't scope MCP tools)
└─ We own the data model — tenant isolation must match

// Effort: detailed in Module 1 plan (~48 hours)
```

---

## 18. C12: Rate Limiting & Abuse Prevention — BUY (Library)

### Verdict: BUY (NestJS Throttler + ioredis)

```
WHY BUY (library):
├─ @nestjs/throttler@6.x is the official NestJS rate limiter
├─ Uses Redis via ioredis (already in our stack for sessions/cache)
├─ Handles: IP-based, user-based, endpoint-based throttling
├─ Supports multiple limits (e.g., 10/min and 100/hr simultaneously)
├─ Zero custom code for basic rate limiting
├─ Extensible for custom strategies (MCP tool execution limits)
└─ Free (MIT license)

WHY NOT BUILD:
├─ Token bucket / sliding window is a solved problem
├─ Edge cases: distributed rate limiting across multiple NestJS instances
│   → Redis MULTI/INCR handles atomically
├─ Building our own → reinventing the wheel
└─ Building our own → risk of race conditions in distributed setting

WHY NOT Cloudflare / AWS WAF:
├─ We're early stage — don't need CDN-level rate limiting yet
├─ NestJS-level throttling is sufficient for API abuse prevention
├─ CDN rate limiting: consider when traffic exceeds 10K req/s
└─ Decision point: post-launch, when we add a CDN layer
```

### Code-Level

```typescript
// src/app.module.ts — add ThrottlerModule

import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nestjs/throttler/dist/throttler-storage-redis.service';

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'short', ttl: 60_000, limit: 30 },   // 30 req/min
        { name: 'medium', ttl: 600_000, limit: 200 }, // 200 req/10min
        { name: 'long', ttl: 3600_000, limit: 1000 }, // 1000 req/hr
      ],
      storage: new ThrottlerStorageRedisService(process.env.REDIS_URL),
    }),
    // ...
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // global
  ],
})
export class AppModule {}

// Custom: stricter limits for auth endpoints
@Controller('auth')
@Throttle({ short: { ttl: 60_000, limit: 5 } }) // 5 login attempts per minute
export class AuthController {
  @Post('login')
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  login() {}

  @Post('register')
  @Throttle({ short: { ttl: 3600_000, limit: 3 } }) // 3 registrations per hour per IP
  register() {}
}

// MCP tool execution: per-org limits based on plan
@Controller('mcp')
export class McpHttpController {
  @All()
  @Throttle({
    short: { ttl: 60_000, limit: 100 },  // 100 tool calls/min (overridden by plan)
  })
  handle() {}
}

// Effort: 8 hours (module config, custom strategies, per-endpoint overrides, tests)
```

---

## 19. C13: Email Delivery (Transactional) — BUY (Service)

### Verdict: BUY (AWS SES or Resend)

### Why BUY

```
RULE: NEVER operate your own email server.

Email delivery is:
├─ NOT a competitive advantage
├─ A massive operational burden (deliverability, SPF, DKIM, DMARC,
│   bounce handling, complaint handling, IP warming, ISP relations)
├─ A compliance requirement (CAN-SPAM, GDPR unsubscribe)
└─ Solved by AWS SES at $0.10 per 1,000 emails
```

### Vendor Comparison

```
┌─────────────────────────────────────────────────────────────────┐
│  AWS SES                                                         │
│  ├─ Price: $0.10 / 1,000 emails (+ $0.12/GB data)              │
│  ├─ Pro: Cheapest, highest deliverability, AWS ecosystem         │
│  ├─ Pro: Already on AWS (likely) — no new vendor relationship    │
│  ├─ Con: Requires verified domain + production access request    │
│  ├─ Con: Bare-bones API, no template designer                    │
│  └─ BEST FOR: High volume, cost-sensitive, already on AWS        │
│                                                                 │
│  Resend                                                          │
│  ├─ Price: Free up to 3,000/mo, then $20/mo for 50K              │
│  ├─ Pro: Modern API, React Email templates (JSX email)           │
│  ├─ Pro: Excellent developer experience                           │
│  ├─ Pro: Built-in analytics (opens, clicks, bounces)             │
│  ├─ Con: Newer company (2023) — less track record                │
│  └─ BEST FOR: Developer-friendly, modern stack, free tier         │
│                                                                 │
│  SendGrid (Twilio)                                               │
│  ├─ Price: Free up to 100/day, $19.95/mo for 50K                │
│  ├─ Pro: Battle-tested, huge template library                    │
│  ├─ Con: Owned by Twilio (Twilio's financials are rough)         │
│  ├─ Con: Deliverability has declined (shared IP reputation)       │
│  └─ VERDICT: Skip — SES or Resend are better choices.            │
│                                                                 │
│  Postmark                                                        │
│  ├─ Price: $15/mo for 10K emails                                 │
│  ├─ Pro: Highest deliverability (transactional-only focus)       │
│  ├─ Con: More expensive than SES at scale                        │
│  └─ VERDICT: Good but unnecessary if SES delivers well.          │
└─────────────────────────────────────────────────────────────────┘

RECOMMENDATION:
├─ Development + MVP: Resend (free tier, great DX)
├─ Production at scale: AWS SES (cheapest, most reliable)
├─ Switch point: when email volume exceeds Resend free tier
└─ Both use standard SMTP or REST API — switching is trivial
```

### Integration

```typescript
// src/email/email.service.ts

import { Resend } from 'resend'; // or @aws-sdk/client-ses

@Injectable()
export class EmailService {
  private readonly client: Resend;

  constructor() {
    this.client = new Resend(process.env.RESEND_API_KEY);
  }

  async sendVerificationEmail(to: string, token: string): Promise<void> {
    const url = `${process.env.FRONTEND_URL}/auth/verify?token=${token}`;

    await this.client.emails.send({
      from: 'MCP Platform <noreply@mcpplatform.com>',
      to,
      subject: 'Verify your email address',
      html: this.templates.verification({ url }),
    });
  }

  async sendMagicLink(to: string, url: string): Promise<void> {
    await this.client.emails.send({
      from: 'MCP Platform <noreply@mcpplatform.com>',
      to,
      subject: 'Your login link',
      html: this.templates.magicLink({ url }),
    });
  }

  async sendInvitation(to: string, orgName: string, inviteUrl: string): Promise<void> {
    await this.client.emails.send({
      from: 'MCP Platform <noreply@mcpplatform.com>',
      to,
      subject: `You've been invited to ${orgName}`,
      html: this.templates.invitation({ orgName, inviteUrl }),
    });
  }

  async sendPasswordReset(to: string, resetUrl: string): Promise<void> {
    await this.client.emails.send({
      from: 'MCP Platform <noreply@mcpplatform.com>',
      to,
      subject: 'Reset your password',
      html: this.templates.passwordReset({ resetUrl }),
    });
  }

  async sendMfaRecoveryCodes(to: string): Promise<void> {
    await this.client.emails.send({
      from: 'MCP Platform <security@mcpplatform.com>',
      to,
      subject: 'MFA has been enabled on your account',
      html: this.templates.mfaEnabled(),
    });
  }

  async sendSecurityAlert(to: string, event: string, metadata: any): Promise<void> {
    await this.client.emails.send({
      from: 'MCP Platform <security@mcpplatform.com>',
      to,
      subject: `Security alert: ${event}`,
      html: this.templates.securityAlert({ event, metadata }),
    });
  }
}

// Email types we send:
// 1. Verification email (registration)
// 2. Magic link (passwordless login)
// 3. Password reset
// 4. Organization invitation
// 5. MFA enabled/disabled notification
// 6. Security alerts (new device, password changed, sessions revoked)
// 7. Role change notification
// 8. API key created/revoked notification

// Effort: 12 hours (service, templates for 8 email types, tests)
```

---

## 20. C14: Audit Logging — BUILD

### Verdict: BUILD

```
WHY BUILD:
├─ Audit logs are product-specific (what actions, what metadata)
├─ Already have ToolAuditEvent model in Prisma schema
├─ Need to extend for auth events (login, role change, session revoke)
├─ NestJS interceptor pattern = ~100 lines for auto-logging
├─ PostgreSQL is excellent for time-series audit data (BRIN index)
├─ No vendor provides MCP-specific audit events
└─ Free — no log ingestion costs

WHY NOT BUY (Datadog, Splunk, etc.):
├─ Those are observability platforms, not auth audit systems
├─ Auth audit logs need to be queryable by customer admins
├─ Vendor log services = $1-3 per GB ingested (expensive at scale)
├─ We already have PostgreSQL + Prisma — audit is just another table
├─ Decision point: when audit log volume exceeds 100M rows,
│  consider partitioning or moving to TimescaleDB
└─ Export to Datadog/Splunk FOR monitoring is separate from storage

WHAT WE BUILD:
├─ AuthorizationLog model (Prisma — defined in Module 4)
├─ AuthAuditEvent model (login, logout, MFA, password change)
├─ NestJS AuthorizationLogInterceptor (auto-log on every auth decision)
├─ Audit query API (admin: filter by user, action, time range, outcome)
├─ Audit export (OWNER: CSV/JSON export for compliance)
├─ 90-day retention policy (configurable per plan tier)
└─ BRIN index on createdAt for efficient time-range queries

// Effort: 16 hours (model, interceptor, query API, export, retention policy)
```

---

## 21. C15: Cryptography Primitives — BUY (Library, NEVER Build)

### Verdict: BUY (Libraries) — The ONE Absolute Rule

```
┌──────────────────────────────────────────────────────────────────────┐
│                                                                      │
│   THE GOLDEN RULE OF AUTH ENGINEERING:                                │
│                                                                      │
│   ██████╗  ██████╗     ███╗   ██╗ ██████╗ ████████╗                │
│   ██╔══██╗██╔═══██╗    ████╗  ██║██╔═══██╗╚══██╔══╝                │
│   ██║  ██║██║   ██║    ██╔██╗ ██║██║   ██║   ██║                   │
│   ██║  ██║██║   ██║    ██║╚██╗██║██║   ██║   ██║                   │
│   ██████╔╝╚██████╔╝    ██║ ╚████║╚██████╔╝   ██║                   │
│   ╚═════╝  ╚═════╝     ╚═╝  ╚═══╝ ╚═════╝    ╚═╝                   │
│                                                                      │
│   IMPLEMENT YOUR OWN CRYPTOGRAPHY.                                   │
│                                                                      │
│   Not "be careful." Not "only if you're an expert."                  │
│   NEVER. Use audited, maintained libraries. Period.                  │
│                                                                      │
└──────────────────────────────────────────────────────────────────────┘
```

### Crypto Primitives We Use (All from Libraries)

| Primitive | Library | Use Case | Why This Library |
|-----------|---------|----------|-----------------|
| **Password hashing** | `argon2@0.41.x` | Hash + verify passwords | Wraps reference C implementation, memory-hard |
| **JWT signing** | `jose@5.x` | RS256 sign/verify, JWKS | Web Crypto API, zero native deps, OpenID Foundation contributor |
| **TOTP** | `otpauth@9.x` | Time-based one-time passwords | RFC 6238 compliant, time-drift handling |
| **WebAuthn** | `@simplewebauthn/server@11.x` | FIDO2 attestation/assertion | CBOR parsing, COSE keys — too complex to build |
| **SAML XML** | `samlify@2.x` | XML canonicalization + signature | XML signature wrapping attack prevention |
| **Random tokens** | `node:crypto` (built-in) | API keys, magic links, reset tokens | Node.js native, uses OS CSPRNG |
| **SHA-256 hashing** | `node:crypto` (built-in) | API key hash storage, HIBP k-anonymity | Node.js native, hardware-accelerated |
| **PKCE** | `openid-client@6.x` | S256 code challenge for OAuth | Part of the OAuth library's generators |

### What We NEVER Do

```
NEVER:
├─ Write our own hash function
├─ Write our own JWT library
├─ Write our own PRNG (pseudo-random number generator)
├─ Write our own XML signature verifier
├─ Write our own SAML assertion parser
├─ Roll our own "simple encryption" for secrets
├─ Use Math.random() for any security-sensitive value
├─ Store secrets in plaintext "temporarily"
├─ Use MD5 or SHA-1 for password hashing
├─ Use symmetric encryption (AES) where we need hashing (Argon2)
└─ Implement timing-safe comparison ourselves (use crypto.timingSafeEqual)
```

---

## 22. Full Vendor vs. In-House: The Auth0/Clerk Question

### The Strategic Argument

```
THE QUESTION EVERY INVESTOR AND CTO WILL ASK:
"Why not just use Auth0/Clerk and ship faster?"

THE ANSWER:

1. WE ARE AN MCP PLATFORM
   ├─ MCP protocol has specific auth requirements
   ├─ JSON-RPC sessions ≠ HTTP cookie sessions
   ├─ Tool-level access policies ≠ page-level access policies
   ├─ Agent authentication ≠ human authentication
   └─ No vendor supports these. We'd build the hard parts anyway.

2. MULTI-TENANCY IS OUR PRODUCT
   ├─ Organizations, tool ownership, privacy scoping — this IS the product
   ├─ Outsourcing identity = outsourcing our data model
   ├─ Clerk's organization model: admin/member/guest (fixed)
   │   Ours: OWNER/ADMIN/MEMBER/VIEWER (+ custom permissions)
   └─ We can't bend our product to fit a vendor's schema.

3. COST AT SCALE
   ├─ At 50K MAU:
   │   Auth0 Professional:  ~$24,000/year
   │   Clerk Pro:           ~$960/year + $20/mo base
   │   Our approach:         $0 (libraries) + ~$50/yr (SES email)
   ├─ At 500K MAU:
   │   Auth0 Enterprise:    ~$50,000+/year
   │   Clerk Pro:           ~$10,200/year
   │   Our approach:         ~$200/yr (SES email) + Redis ($15/mo)
   └─ The savings fund 1-2 engineers who build better auth than any vendor.

4. DATA SOVEREIGNTY
   ├─ Enterprise customers ASK: "where is our data?"
   ├─ Auth0: US-East, EU, AU regions (limited)
   ├─ Clerk: US only (as of 2025)
   ├─ Our approach: wherever we deploy PostgreSQL
   └─ This is a sales REQUIREMENT, not a nice-to-have.

5. VENDOR RISK
   ├─ Auth0: acquired by Okta (2021), then Okta breached (2023)
   ├─ Okta breach: support system compromised, customer tokens exposed
   ├─ If our auth vendor is breached, ALL our customers are affected
   ├─ If we own our auth, a breach in our system is OUR response
   └─ Control > convenience when security is your selling point.
```

### When WOULD We Use a Vendor?

```
SCENARIO 1: Team of 1-2 building an MVP (time > control)
├─ Use Clerk — ship in 2 days, not 2 months
├─ Migrate to custom later when product-market fit is proven
└─ BUT: we're past MVP. We're building enterprise infrastructure.

SCENARIO 2: Enterprise SSO demand exceeds 20 connections
├─ Consider WorkOS Admin Portal for customer self-service SSO config
├─ Cost: $125/connection/month
├─ Value: saves us building the IdP metadata upload UI
└─ Decision: when SSO support tickets exceed 5/week

SCENARIO 3: Regulatory requirement for certified auth (FedRAMP, etc.)
├─ FedRAMP requires approved auth providers in some contexts
├─ Auth0 has FedRAMP authorization
├─ Decision: if we pursue US government customers
└─ Until then: build + get our own SOC2 audit
```

---

## 23. Hybrid Architecture — How the Pieces Fit Together

```
┌─────────────────────────────────────────────────────────────────────────┐
│  FINAL ARCHITECTURE — What We Build vs. What Libraries/Services Do     │
│                                                                         │
│  ┌─── OUR CODE (NestJS Services, Guards, Controllers) ───────────────┐ │
│  │                                                                     │ │
│  │  AuthModule                                                         │ │
│  │  ├─ PasswordService ─── uses ──→ argon2 (library)                  │ │
│  │  ├─ OAuthService ────── uses ──→ openid-client (library)           │ │
│  │  ├─ SamlService ─────── uses ──→ samlify (library)                 │ │
│  │  ├─ MagicLinkService ── uses ──→ node:crypto (built-in)            │ │
│  │  ├─ TotpService ─────── uses ──→ otpauth (library)                 │ │
│  │  ├─ WebAuthnService ─── uses ──→ @simplewebauthn (library)         │ │
│  │  └─ EmailService ────── uses ──→ Resend / AWS SES (service)        │ │
│  │                                                                     │ │
│  │  TokenModule                                                        │ │
│  │  ├─ TokenService ────── uses ──→ jose (library)                     │ │
│  │  ├─ RefreshTokenService  (our code, Redis + Prisma)                │ │
│  │  ├─ SessionService       (our code, Redis + Prisma)                │ │
│  │  ├─ BlocklistService     (our code, Redis)                          │ │
│  │  └─ KeyRotationService   (our code, uses jose for key gen)         │ │
│  │                                                                     │ │
│  │  AuthorizationModule                                                │ │
│  │  ├─ RolesGuard           (our code)                                 │ │
│  │  ├─ PermissionsGuard     (our code)                                 │ │
│  │  ├─ OwnershipGuard       (our code)                                 │ │
│  │  ├─ AbilityFactory ──── uses ──→ @casl/ability (library)           │ │
│  │  └─ PermissionResolver   (our code, Redis cache)                   │ │
│  │                                                                     │ │
│  │  MultiTenancyModule                                                 │ │
│  │  ├─ TenantMiddleware     (our code, AsyncLocalStorage)              │ │
│  │  ├─ PrismaTenantExtension (our code, Prisma middleware)            │ │
│  │  └─ PostgreSQL RLS       (our SQL migrations)                       │ │
│  │                                                                     │ │
│  │  RateLimitModule                                                    │ │
│  │  └─ ThrottlerModule ── uses ──→ @nestjs/throttler (library)        │ │
│  │                                                                     │ │
│  │  AuditModule                                                        │ │
│  │  └─ AuditService         (our code, Prisma)                         │ │
│  │                                                                     │ │
│  └─────────────────────────────────────────────────────────────────────┘ │
│                                                                         │
│  LIBRARIES (free, in-process, no network hop):                          │
│  ├─ argon2@0.41.x          — password hashing                          │
│  ├─ jose@5.x               — JWT sign/verify/JWKS                      │
│  ├─ openid-client@6.x      — OAuth 2.0 / OIDC client                  │
│  ├─ samlify@2.x            — SAML 2.0 SP                               │
│  ├─ otpauth@9.x            — TOTP generation/verification              │
│  ├─ @simplewebauthn/*@11.x — WebAuthn/FIDO2                            │
│  ├─ @casl/ability@6.x      — authorization rules engine                │
│  ├─ @casl/prisma@1.x       — CASL → Prisma adapter                     │
│  ├─ @nestjs/throttler@6.x  — rate limiting                             │
│  ├─ helmet@8.x             — HTTP security headers                     │
│  ├─ cookie-parser@1.x      — cookie parsing                            │
│  ├─ csrf-csrf@3.x          — CSRF protection                           │
│  └─ qrcode@1.x             — QR code generation (MFA setup)            │
│                                                                         │
│  SERVICES (external, network call):                                     │
│  ├─ AWS SES or Resend       — transactional email delivery              │
│  └─ HaveIBeenPwned API      — breached password check (k-anonymity)    │
│                                                                         │
│  INFRASTRUCTURE (already have):                                         │
│  ├─ PostgreSQL              — user/org/session/audit storage            │
│  ├─ Redis                   — session cache, token blocklist, rate limit│
│  └─ Docker Compose          — local development orchestration           │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 24. Library Selection — Exact Packages and Versions

### NPM Packages to Install

```bash
# Auth & Crypto libraries
npm install argon2@0.41.1              # Password hashing (Argon2id)
npm install jose@5.9.6                 # JWT / JWKS / JWE
npm install openid-client@6.1.7        # OAuth 2.0 / OIDC
npm install samlify@2.9.1              # SAML 2.0 SP
npm install otpauth@9.3.5              # TOTP
npm install @simplewebauthn/server@11.0.0  # WebAuthn server
npm install qrcode@1.5.4              # QR code for TOTP setup

# Authorization
npm install @casl/ability@6.7.2        # Authorization rules
npm install @casl/prisma@1.5.0         # CASL → Prisma adapter

# Infrastructure
npm install ioredis@5.4.2              # Redis client
npm install cookie-parser@1.4.7        # Cookie parsing
npm install csrf-csrf@3.0.6            # CSRF protection
npm install helmet@8.0.0               # Security headers
npm install @nestjs/throttler@6.3.0    # Rate limiting

# Email (choose one)
npm install resend@4.1.0               # Resend (dev/MVP)
# OR
npm install @aws-sdk/client-ses@3.682.0  # AWS SES (production)

# Frontend
npm install @simplewebauthn/browser@11.0.0  # WebAuthn browser
npm install @casl/react@4.0.0          # CASL React integration (optional)
```

### Version Pinning Strategy

```
RULE: Pin EXACT versions in package.json (no ^ or ~)

WHY:
├─ Auth libraries are security-critical
├─ A minor version bump can change crypto behavior
├─ We want deterministic builds
├─ Update on OUR schedule after review, not auto-update

HOW:
├─ Use npm install --save-exact (configured in .npmrc)
├─ Review changelogs before updating
├─ Run security audit monthly: npm audit
├─ Dependabot/Renovate for automated PR on vulnerabilities
└─ Merge security patches within 24 hours of advisory
```

### .npmrc Configuration

```ini
# .npmrc
save-exact=true              # Always pin exact versions
engine-strict=true            # Enforce Node.js version
audit-level=moderate         # Fail on moderate+ vulnerabilities
```

---

## 25. Cost Analysis — 3-Year TCO Comparison

### Scenario: 10K MAU Year 1 → 50K MAU Year 2 → 200K MAU Year 3

```
┌─────────────────────────────────────────────────────────────────────────┐
│  OPTION A: Full Vendor (Auth0 Professional)                             │
│                                                                         │
│  Year 1 (10K MAU):                                                      │
│  ├─ Auth0: $240/mo base + 9500 × $0.48 = $4,800/mo     $57,600/yr     │
│  ├─ Engineering (integration): 2 weeks                    $8,000        │
│  └─ SUBTOTAL:                                            $65,600        │
│                                                                         │
│  Year 2 (50K MAU):                                                      │
│  ├─ Auth0: probably Enterprise tier                      ~$50,000/yr    │
│  ├─ Custom MCP integration (Auth0 can't do this):         $16,000      │
│  └─ SUBTOTAL:                                            $66,000        │
│                                                                         │
│  Year 3 (200K MAU):                                                     │
│  ├─ Auth0 Enterprise (negotiated):                       ~$80,000/yr    │
│  ├─ Maintenance:                                           $8,000       │
│  └─ SUBTOTAL:                                            $88,000        │
│                                                                         │
│  3-YEAR TOTAL:                                          ~$219,600       │
│  + Still need custom MCP auth flows                                     │
│  + Data locked in Auth0                                                 │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  OPTION B: Clerk Pro                                                     │
│                                                                         │
│  Year 1 (10K MAU):                                                      │
│  ├─ Clerk: $25/mo (10K included)                          $300/yr      │
│  ├─ Engineering (integration): 1 week                      $4,000       │
│  ├─ Custom MCP session binding:                            $8,000       │
│  └─ SUBTOTAL:                                             $12,300       │
│                                                                         │
│  Year 2 (50K MAU):                                                      │
│  ├─ Clerk: $25/mo + 40K × $0.02 = $825/mo                $9,900/yr    │
│  ├─ Custom MCP integration maintenance:                    $4,000       │
│  └─ SUBTOTAL:                                             $13,900       │
│                                                                         │
│  Year 3 (200K MAU):                                                     │
│  ├─ Clerk: $25/mo + 190K × $0.02 = $3,825/mo            $45,900/yr    │
│  ├─ Maintenance:                                           $4,000       │
│  └─ SUBTOTAL:                                             $49,900       │
│                                                                         │
│  3-YEAR TOTAL:                                           ~$76,100       │
│  + Still need custom MCP auth flows                                     │
│  + Data locked in Clerk                                                 │
│  + Python SDK is community-maintained                                   │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  OPTION C: Our Approach (Build + Libraries + SES) ★ RECOMMENDED        │
│                                                                         │
│  Year 1:                                                                │
│  ├─ Libraries: $0 (all MIT/ISC/Apache-2.0)                              │
│  ├─ AWS SES: ~1M emails/yr × $0.0001 =                    $100/yr      │
│  ├─ Redis (managed, small): $15/mo =                       $180/yr      │
│  ├─ Engineering (initial build): 6 weeks                   $24,000      │
│  └─ SUBTOTAL:                                             $24,280       │
│                                                                         │
│  Year 2:                                                                │
│  ├─ SES + Redis:                                            $600/yr     │
│  ├─ Engineering (maintenance + features): 2 weeks           $8,000      │
│  └─ SUBTOTAL:                                              $8,600       │
│                                                                         │
│  Year 3:                                                                │
│  ├─ SES + Redis (scaled):                                  $1,200/yr    │
│  ├─ Engineering (maintenance): 2 weeks                      $8,000      │
│  ├─ Security audit (annual):                                $5,000      │
│  └─ SUBTOTAL:                                             $14,200       │
│                                                                         │
│  3-YEAR TOTAL:                                           ~$47,080       │
│  ✅ Full control over MCP auth flows                                    │
│  ✅ Data in our database                                                │
│  ✅ No per-MAU scaling costs                                            │
│  ✅ Python service verifies via JWKS (no vendor SDK needed)             │
└─────────────────────────────────────────────────────────────────────────┘

SAVINGS vs. Auth0:  $172,520 over 3 years (78% less)
SAVINGS vs. Clerk:   $29,020 over 3 years (38% less)
```

---

## 26. Risk Register — What Can Go Wrong

### Build Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|------|-----------|--------|------------|
| R1 | **Security vulnerability in our auth code** | Medium | Critical | Use audited libraries for all crypto; annual pen test; bug bounty program |
| R2 | **Password hashing misconfigured** | Low | Critical | Argon2 with verified params; unit test verifies hash format; never custom crypto |
| R3 | **JWT signing key leaked** | Low | Critical | Key stored in env/Vault, never in code; key rotation every 90 days; JWKS endpoint |
| R4 | **Session fixation attack** | Low | High | Regenerate session ID on login; bind session to user agent + IP range |
| R5 | **SAML XML wrapping attack** | Medium | Critical | samlify + schema validator; never parse XML ourselves; test with evil SAML payloads |
| R6 | **Engineering team turnover** | Medium | Medium | Document everything (these plans); code review all auth changes; pair programming |
| R7 | **Scope creep in auth features** | High | Medium | Strict phased approach; ship MVP auth first; defer Enterprise features to Phase 2 |
| R8 | **OAuth provider changes their API** | Low | Low | openid-client abstracts provider differences; handle via library update |

### Buy Risks (If We Had Chosen a Vendor)

| # | Risk | Likelihood | Impact | Mitigation |
|---|------|-----------|--------|------------|
| B1 | **Vendor breach (Okta 2023 style)** | Medium | Critical | All customers affected simultaneously; no independent recovery possible |
| B2 | **Vendor price increase** | High | High | Auth0 increased prices 200% in 2023; contractual lock-in |
| B3 | **Vendor doesn't support MCP protocol** | Certain | Critical | Would need custom auth layer anyway — defeats purpose of buying |
| B4 | **Vendor rate limits hit at scale** | Medium | High | Auth0: 30 req/sec/tenant on Free; need Enterprise for higher |
| B5 | **Data migration (switching vendors)** | — | Critical | User passwords can't be exported from most vendors; users must reset |

---

## 27. Migration Path — If We Change Our Mind Later

### Build → Buy (Moving to a Vendor Later)

```
IF we decide to adopt Auth0/Clerk/WorkOS in the future:

Step 1: Export users from PostgreSQL → vendor import API
├─ User email, name, metadata → direct import
├─ Password hashes → CANNOT import (vendors don't accept hashes)
│   Option A: Force password reset for all users
│   Option B: Auth0 "Custom DB Connection" — proxy to our DB on first login
│   Option C: Gradual migration — new logins go to vendor, existing stay
├─ OAuth identities → re-link via vendor's account linking
└─ Effort: 2-3 weeks

Step 2: Update NestJS auth module
├─ Replace our AuthGuard with vendor SDK middleware
├─ Map vendor's JWT claims to our RequestUser interface
├─ Keep our RolesGuard + PermissionsGuard (vendor doesn't handle this)
└─ Effort: 1 week

Step 3: Update frontend
├─ Replace login/register forms with vendor's components
├─ Keep permission gating (vendor doesn't handle this)
└─ Effort: 1 week

Step 4: Update Python agentic-ai service
├─ Point JWKS verification at vendor's JWKS endpoint
├─ Map vendor's token claims to our authorization model
└─ Effort: 2-3 days

TOTAL MIGRATION: ~4-5 weeks
RISK: Medium (password migration is the hard part)
REVERSIBILITY: High (our DB still has all the data)
```

### Buy → Build (Moving Away from a Vendor)

```
IF we had started with Auth0/Clerk and wanted to leave:

Step 1: Export user data
├─ Auth0: Management API export — email, name, metadata, OAuth identities
├─ Clerk: Clerk API export — similar
├─ Password hashes: NOT EXPORTABLE from most vendors
│   → MUST force password reset for ALL users
│   → This is the single biggest reason to build auth in-house
└─ Effort: 1-2 weeks just for data migration

Step 2: Rebuild auth system from scratch (what we're building now)
├─ All of Modules 1-4
└─ Effort: 6-8 weeks (the same effort as building now, but now it's urgent)

Step 3: Coordinate cutover
├─ Run both systems in parallel for 2 weeks
├─ Gradually migrate sessions
├─ Turn off vendor after 30 days
└─ Effort: 2 weeks

TOTAL MIGRATION: ~10-12 weeks (2.5x harder than build → buy)
RISK: High (password reset = user friction, support tickets, churn)
REVERSIBILITY: Low (can't go back to vendor easily)

THIS IS WHY WE BUILD FIRST.
```

---

## 28. Vendor Lock-In Assessment

### Lock-In Dimensions

```
                        BUILD        CLERK       AUTH0
                       (ours)
User data               Own DB      Clerk DB    Auth0 DB
Password hashes         Own DB      NOT export  NOT export
OAuth identities        Own DB      Clerk DB    Auth0 DB
Session data            Own DB      Clerk       Auth0
JWT format              Custom      Clerk fmt   Auth0 fmt
Token claims            Custom      Fixed       Configurable
JWKS endpoint           Ours        Clerk's     Auth0's
Login UI                Custom      Clerk UI    Auth0 UI
Role model              Custom      Fixed 3     Custom (Actions)
API key system          Custom      None        None
MCP session binding     Custom      None        None
Python SDK              jose JWKS   Community   Official
Email templates         Custom      Clerk       Auth0
Webhook format          N/A         Clerk fmt   Auth0 fmt
Exit cost (effort)      N/A         10-12 weeks 10-12 weeks
Exit cost (user impact) None        Password    Password
                                    reset ALL   reset ALL
```

---

## 29. Compliance & Data Residency Considerations

### Compliance Posture by Approach

```
┌──────────────────────────────────────────────────────────────────────┐
│  SOC 2 Type II                                                        │
│  ├─ BUILD: We get our own SOC 2 audit ($20-50K for first audit)      │
│  │         + We have full audit trail (we built it)                   │
│  │         + Auditor can inspect all code                             │
│  ├─ VENDOR: Auth0 has SOC 2 → we inherit for auth component          │
│  │          But: we still need SOC 2 for everything else              │
│  └─ NET: Vendor saves ~$5K on auth-specific controls. Not decisive.  │
│                                                                      │
│  GDPR / Data Residency                                               │
│  ├─ BUILD: Data in our PostgreSQL → wherever we deploy               │
│  │         EU customer? Deploy in eu-west-1. Done.                    │
│  │         Full control over data deletion (Article 17)              │
│  ├─ VENDOR: Auth0 has EU region. Clerk: US only.                     │
│  │          Some Enterprise customers require "data never leaves X"  │
│  │          Vendor can't guarantee this for all processing            │
│  └─ NET: BUILD wins for data residency flexibility.                  │
│                                                                      │
│  HIPAA                                                                │
│  ├─ BUILD: We sign BAA with hosting provider (AWS)                    │
│  │         Auth data in our encrypted-at-rest PostgreSQL              │
│  ├─ VENDOR: Auth0 offers BAA on Enterprise plan ($$$)                │
│  │          Clerk: no BAA as of 2025                                  │
│  └─ NET: BUILD avoids vendor BAA dependency.                         │
│                                                                      │
│  PCI DSS (if handling payment auth)                                   │
│  ├─ Not applicable — we use Stripe for payments                      │
│  └─ Stripe handles PCI compliance                                    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 30. Build Quality Gates — When Built Code is Production-Ready

### Gate 1: Code Review Checklist for Auth Code

```
EVERY auth-related PR must pass:

□ No plaintext secrets in code, logs, or error messages
□ All password operations use argon2 (never SHA-256, bcrypt)
□ All JWT operations use jose (never jsonwebtoken, jwt-simple)
□ All random values use crypto.randomBytes (never Math.random)
□ All comparison of secrets uses crypto.timingSafeEqual
□ SQL queries use Prisma (no raw SQL with user input)
□ Error messages don't leak internal state (no stack traces, no DB errors)
□ Rate limiting is applied to all public endpoints
□ CORS is configured correctly (no wildcard origins in production)
□ All user input is validated (class-validator DTOs)
□ All auth state changes are audit-logged
□ Tests cover both positive and negative cases
□ Test covers the 403-vs-404 rule (don't leak resource existence)
```

### Gate 2: Security Test Suite

```
AUTOMATED SECURITY TESTS (run in CI):

Authentication:
├─ Brute force: 6th login attempt is rate-limited
├─ Password spray: same password, different users → rate-limited
├─ Credential stuffing: rapid attempts from different IPs → detected
├─ Token replay: used refresh token is rejected
├─ Token family theft: stolen refresh token invalidates family
├─ Expired token: 401 after access token TTL
├─ Malformed JWT: invalid signature → 401 (not 500)
├─ Missing token: 401 (not 500)
└─ Wrong token type: refresh token used as access → 401

Authorization:
├─ Horizontal: User A accesses User B's resource → 404
├─ Vertical: VIEWER accesses ADMIN endpoint → 403
├─ Cross-tenant: Org A user accesses Org B resource → 404
├─ Ownership: MEMBER edits another MEMBER's tool → 403
├─ API key scope: key without tools:publish → 403 on publish
└─ Disabled account: suspended user → 403

MANUAL SECURITY AUDIT (quarterly):
├─ Dependency audit: npm audit + Snyk scan
├─ OWASP Top 10 checklist for auth
├─ Pen test: hire third-party (annually, $5K-15K)
└─ Review all auth-related GitHub issues and PRs
```

### Gate 3: Operational Readiness

```
BEFORE auth goes to production:

□ Health check endpoint covers auth dependencies (Redis, DB)
□ Metrics: auth latency p50/p95/p99, error rates, token issuance rate
□ Alerts: >1% auth failure rate, Redis connection failure, key rotation overdue
□ Runbook: "user locked out", "mass token revocation", "key compromise"
□ Backup: PostgreSQL backup includes auth tables
□ Recovery: tested restore of auth data from backup
□ Key rotation: automated 90-day RS256 key rotation verified
□ Rate limit: verified under load (10K concurrent login attempts)
```

---

## 31. Team Capability Assessment

### Skills Required vs. Available

```
┌─────────────────────────────────────────────────────────────────┐
│  REQUIRED SKILL              │ NEEDED FOR           │ RISK      │
├──────────────────────────────┼──────────────────────┼───────────┤
│ NestJS Guards + Decorators   │ All authorization    │ Low       │
│ Prisma schema design         │ User/Org/Session     │ Low       │
│ Redis operations             │ Cache, blocklist     │ Low       │
│ JWT concepts (claims, sig)   │ Token infrastructure │ Medium    │
│ OAuth 2.0 + PKCE flow        │ Social login         │ Medium    │
│ SAML 2.0 (using library)     │ Enterprise SSO       │ Medium    │
│ WebAuthn concepts            │ MFA                  │ Medium    │
│ PostgreSQL RLS               │ Multi-tenancy        │ Medium    │
│ React Context + hooks        │ Frontend permissions │ Low       │
│ Security best practices      │ Everything           │ Medium    │
│ SAML XML internals           │ —                    │ NONE (lib)│
│ Crypto implementation        │ —                    │ NONE (lib)│
└──────────────────────────────┴──────────────────────┴───────────┘

MITIGATION FOR MEDIUM-RISK SKILLS:
├─ JWT: jose docs are excellent + Module 3 plan has full code
├─ OAuth: openid-client handles the protocol; we build integration
├─ SAML: samlify handles XML; we configure SP settings
├─ WebAuthn: @simplewebauthn has step-by-step guides
├─ RLS: PostgreSQL docs + we only need basic row filtering
└─ Security: follow OWASP guidelines + annual audit
```

---

## 32. Final Recommendation & Execution Order

### The One-Line Summary

```
BUILD the auth system using open-source libraries for crypto primitives,
a cloud service for email delivery, and our own code for everything else.
```

### Execution Phases (Aligned with Modules 1-4)

```
PHASE 1: Foundation (Weeks 1-2)                     [Module 1]
├─ Install all libraries (see Section 24)
├─ Prisma schema: User, Organization, Membership, Invitation
├─ PostgreSQL RLS policies
├─ Prisma tenant middleware (AsyncLocalStorage)
├─ Effort: ~48 hours

PHASE 2: Authentication Core (Weeks 3-5)             [Module 2]
├─ Email + Password (argon2)
├─ Magic Link (node:crypto + Resend)
├─ OAuth 2.0 — Google, GitHub (openid-client)
├─ Email delivery integration (Resend/SES)
├─ Effort: ~56 hours

PHASE 3: Token & Session (Weeks 5-7)                 [Module 3]
├─ JWT infrastructure (jose)
├─ Session management (Redis + Prisma)
├─ API key system (node:crypto)
├─ Refresh token rotation
├─ JWKS endpoint for Python service
├─ Effort: ~112 hours

PHASE 4: Authorization (Weeks 7-9)                    [Module 4]
├─ RBAC engine (CASL)
├─ NestJS Guards (Roles, Permissions, Ownership)
├─ Annotate all controllers
├─ Frontend permission gating
├─ Effort: ~82 hours

PHASE 5: Advanced Auth (Weeks 9-11)                   [Module 2 cont.]
├─ MFA: TOTP (otpauth) + WebAuthn (@simplewebauthn)
├─ SAML SSO (samlify) — for Enterprise customers
├─ Rate limiting (@nestjs/throttler)
├─ Audit logging
├─ Effort: ~64 hours

PHASE 6: Hardening (Week 12)
├─ Security test suite (automated)
├─ Penetration test (manual)
├─ Operational readiness checklist
├─ Documentation for API consumers
├─ Effort: ~32 hours

TOTAL: ~394 engineering hours (~10 weeks, 1 engineer)
       or ~5 weeks with 2 engineers

COST: Libraries ($0) + SES (~$100/yr) + Redis (~$180/yr) + Pen Test ($5K)
      = ~$5,280 Year 1 (excluding engineering salaries)
```

### Decision Review Cadence

```
QUARTERLY REVIEW: Re-evaluate build-vs-buy decisions

CHECK:
├─ Has engineering time on auth exceeded planned hours?
├─ Have we had any security incidents in auth code?
├─ Are customers requesting features we can't build?
├─ Has a vendor released MCP-specific auth features?
├─ Has our MAU crossed a pricing threshold that changes the math?

IF ANY RED FLAG: revisit this plan and recalculate TCO.
```

---

## Appendix A: Library License Audit

| Package | License | Commercial Use | Copyleft? |
|---------|---------|:--------------:|:---------:|
| argon2 | MIT | ✅ | ❌ |
| jose | MIT | ✅ | ❌ |
| openid-client | MIT | ✅ | ❌ |
| samlify | MIT | ✅ | ❌ |
| otpauth | MIT | ✅ | ❌ |
| @simplewebauthn/* | MIT | ✅ | ❌ |
| @casl/ability | MIT | ✅ | ❌ |
| @casl/prisma | MIT | ✅ | ❌ |
| ioredis | MIT | ✅ | ❌ |
| @nestjs/throttler | MIT | ✅ | ❌ |
| helmet | MIT | ✅ | ❌ |
| cookie-parser | MIT | ✅ | ❌ |
| csrf-csrf | MIT | ✅ | ❌ |
| qrcode | MIT | ✅ | ❌ |
| nodemailer | MIT | ✅ | ❌ |

**All libraries are MIT-licensed. No copyleft. No commercial restrictions.**

---

## Appendix B: Python (Agentic AI) Library Equivalents

```
The Python agentic-ai service (FastAPI) needs to VERIFY tokens,
not ISSUE them. It's a consumer, not a producer.

Python libraries:
├─ PyJWT@2.x + cryptography@43.x — JWT verification (RS256)
│   OR python-jose@3.x (JOSE implementation, includes JWK support)
├─ httpx@0.28.x — fetch JWKS from NestJS endpoint
├─ cachetools@5.x — cache JWKS keys in memory (10-min TTL)
└─ pydantic@2.x — validate JWT claims schema

Python verification flow:
1. On first request: fetch JWKS from http://mcp-backend:3005/auth/.well-known/jwks.json
2. Cache public keys in memory (refresh every 10 minutes)
3. On each request: extract Bearer token → verify signature with cached public key
4. Extract claims: { sub, orgId, role, permissions }
5. Pass claims to FastAPI dependency injection

Effort: 8 hours (middleware, JWKS client, claim validation, tests)
```

---

> **Dependencies**: Modules 1-4 plans define WHAT to build. This module defines HOW to build it (build, buy, or hybrid for each component). Implementation follows the phase order in Section 32.

> **Next Steps**: Begin Phase 1 — install all libraries (`npm install` command in Section 24), then implement Module 1 (Multi-Tenancy Prisma schema). The library installations have zero risk and can be done immediately.
