# Module 2 — Authentication Methods (How Users Sign In)

## Execution amendment — 2026-10-26

- **Plan ID / stage:** AM / B; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own optional password, social, magic-link, MFA and SSO flows after the AUTH baseline.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Reuse AUTH tables and session APIs; do not create another user store or verifier. JWKS availability alone does not make arbitrary IdPs trusted.
- **Acceptance gate:** Replay, account linking, one-use token expiry, MFA recovery and failed login tests pass for each enabled method; unsupported methods remain disabled.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: Enterprise-grade authentication for MCP Server SaaS platform  
> **Depends on**: AUTH; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.

---

## Table of Contents

1. [Authentication Strategy Overview](#1-authentication-strategy-overview)
2. [Industry Standards & Compliance](#2-industry-standards--compliance)
3. [Authentication Methods Matrix](#3-authentication-methods-matrix)
4. [Method 1 — Email + Password (Credential Auth)](#4-method-1--email--password-credential-auth)
5. [Method 2 — OAuth 2.0 / Social Login](#5-method-2--oauth-20--social-login)
6. [Method 3 — SSO / SAML 2.0 / OIDC (Enterprise)](#6-method-3--sso--saml-20--oidc-enterprise)
7. [Method 4 — API Key Authentication (M2M)](#7-method-4--api-key-authentication-m2m)
8. [Method 5 — Magic Link / Passwordless](#8-method-5--magic-link--passwordless)
9. [Method 6 — Multi-Factor Authentication (MFA/2FA)](#9-method-6--multi-factor-authentication-mfa2fa)
10. [Token Architecture](#10-token-architecture)
11. [Password Policy & Credential Storage](#11-password-policy--credential-storage)
12. [Brute-Force & Abuse Protection](#12-brute-force--abuse-protection)
13. [Account Lifecycle](#13-account-lifecycle)
14. [Prisma Schema — Auth Entities](#14-prisma-schema--auth-entities)
15. [NestJS Module Architecture](#15-nestjs-module-architecture)
16. [API Routes](#16-api-routes)
17. [Request Flow Diagrams](#17-request-flow-diagrams)
18. [Frontend Auth Flows](#18-frontend-auth-flows)
19. [Security Hardening Checklist](#19-security-hardening-checklist)
20. [Build vs. Buy Decision](#20-build-vs-buy-decision)
21. [Execution Order](#21-execution-order)

---

## 1. Authentication Strategy Overview

### Design Principles (Followed by Google, Stripe, GitHub, AWS)

| Principle | Description |
|-----------|-------------|
| **Defense in Depth** | Multiple layers — guard → strategy → token verify → session validate |
| **Zero Trust** | Every request authenticated, no implicit trust between services |
| **Least Privilege** | Tokens carry minimum required claims; scoped per org |
| **Credential Isolation** | Secrets never logged, never in URLs, hashed at rest |
| **Fail Closed** | Auth failure → deny access (never fail open) |
| **Auditability** | Every auth event logged with actor, IP, user-agent, outcome |

### Authentication vs. Authorization Boundary

```
┌─────────────────────────────────────────────────────────────┐
│                    REQUEST LIFECYCLE                         │
│                                                             │
│  ┌──────────┐   ┌──────────────┐   ┌──────────────────┐    │
│  │ Identity │──▶│ Authenticate │──▶│    Authorize      │    │
│  │ Present  │   │ (WHO are you)│   │ (WHAT can you do) │    │
│  └──────────┘   └──────────────┘   └──────────────────┘    │
│       │                │                     │              │
│  JWT / API Key   Validate token        Check RBAC role      │
│  OAuth code      Verify signature      Check plan limits    │
│  SAML assertion  Load user context     Check resource owner │
│  Magic link      Set tenant scope      Check permissions    │
│                                                             │
│  ◀──── MODULE 2 (this plan) ────▶  ◀── MODULE 4 (RBAC) ──▶ │
└─────────────────────────────────────────────────────────────┘
```

---

## 2. Industry Standards & Compliance

### Standards Adopted

| Standard | Purpose | Where Used |
|----------|---------|------------|
| **OAuth 2.0** (RFC 6749) | Delegated authorization framework | Social login, third-party integrations |
| **OpenID Connect 1.0** | Identity layer on OAuth 2.0 | Google/Azure/Okta SSO |
| **SAML 2.0** | Enterprise SSO assertions | Okta, Azure AD, OneLogin |
| **PKCE** (RFC 7636) | Proof Key for Code Exchange | All OAuth flows (prevents code interception) |
| **JWT** (RFC 7519) | Stateless access tokens | Internal auth tokens |
| **JWE** (RFC 7516) | Encrypted JWT | Refresh tokens at rest |
| **TOTP** (RFC 6238) | Time-based one-time passwords | MFA via authenticator apps |
| **WebAuthn/FIDO2** | Hardware key / biometric auth | MFA via security keys |
| **Argon2id** (RFC 9106) | Password hashing | Credential storage |
| **HSTS** (RFC 6797) | HTTP Strict Transport Security | All endpoints |

### Compliance Alignment

| Framework | Requirements Met |
|-----------|-----------------|
| **SOC 2 Type II** | MFA enforcement, audit logging, session management, access reviews |
| **GDPR** | Consent tracking, data minimization, right to deletion, breach notification |
| **OWASP ASVS L2** | Credential security, session management, authentication verification |
| **NIST 800-63B** | Authenticator assurance levels, memorized secret guidelines |

---

## 3. Authentication Methods Matrix

### Method Availability by Plan

| Method | FREE | STARTER | PRO | ENTERPRISE |
|--------|:----:|:-------:|:---:|:----------:|
| Email + Password | ✅ | ✅ | ✅ | ✅ |
| OAuth 2.0 (Google, GitHub) | ✅ | ✅ | ✅ | ✅ |
| Magic Link (Passwordless) | ❌ | ✅ | ✅ | ✅ |
| API Key (M2M) | ✅ (1 key) | ✅ (5 keys) | ✅ (20 keys) | ✅ (unlimited) |
| TOTP MFA | ❌ | ✅ | ✅ | ✅ |
| WebAuthn/FIDO2 | ❌ | ❌ | ✅ | ✅ |
| SAML 2.0 SSO | ❌ | ❌ | ❌ | ✅ |
| OIDC SSO (custom IdP) | ❌ | ❌ | ✅ | ✅ |
| MFA enforcement (org-wide) | ❌ | ❌ | ✅ | ✅ |
| IP allowlist | ❌ | ❌ | ❌ | ✅ |
| Custom session policies | ❌ | ❌ | ❌ | ✅ |

### Method Selection Decision Tree

```
Is the caller a human or machine?
│
├─ Machine (service, script, CI/CD)
│  └─ API Key Authentication → Method 4
│
├─ Human — Enterprise org with SSO configured?
│  ├─ Yes → SAML 2.0 or OIDC SSO → Method 3
│  └─ No ↓
│
├─ Human — Wants passwordless?
│  ├─ Yes → Magic Link → Method 5
│  └─ No ↓
│
├─ Human — Prefers social login?
│  ├─ Yes → OAuth 2.0 (Google/GitHub/Microsoft) → Method 2
│  └─ No → Email + Password → Method 1
│
└─ All human methods → MFA required? → Method 6 (second factor)
```

---

## 4. Method 1 — Email + Password (Credential Auth)

### Flow Diagram

```
┌────────┐        ┌────────────┐        ┌──────────┐        ┌──────────┐
│ Client │──(1)──▶│  POST      │──(2)──▶│ Validate │──(3)──▶│  Check   │
│        │        │  /auth/    │        │ Input    │        │  Rate    │
│        │        │  login     │        │ (DTO)    │        │  Limit   │
└────────┘        └────────────┘        └──────────┘        └────┬─────┘
                                                                 │
    ┌────────────────────────────────────────────────────────────┘
    │
    ▼
┌──────────┐        ┌──────────────┐        ┌──────────────┐
│  Lookup  │──(4)──▶│   Verify     │──(5)──▶│  MFA         │
│  User by │        │   Password   │        │  Required?   │
│  Email   │        │  (Argon2id)  │        │              │
└──────────┘        └──────────────┘        └──────┬───────┘
                                                   │
                              ┌─────────────────────┼──────────────────┐
                              │                     │                  │
                              ▼                     ▼                  ▼
                        ┌──────────┐         ┌───────────┐     ┌────────────┐
                        │ No MFA   │         │ MFA       │     │ Return     │
                        │ → Issue  │         │ Challenge │     │ MFA        │
                        │ Tokens   │         │ → TOTP /  │     │ Challenge  │
                        │          │         │ WebAuthn  │     │ Token      │
                        └──────────┘         └───────────┘     └────────────┘
                              │                     │
                              ▼                     ▼
                        ┌──────────────────────────────────┐
                        │  Issue Token Pair                 │
                        │  { accessToken, refreshToken }    │
                        │  Set-Cookie: refresh (httpOnly)   │
                        │  + Create Session record          │
                        │  + Audit log entry                │
                        └──────────────────────────────────┘
```

### Registration Flow

```
POST /auth/register
│
├─ Validate: email format, password policy, duplicate check
├─ Hash password with Argon2id (m=65536, t=3, p=4)
├─ Create User record (status: PENDING_VERIFICATION)
├─ Send verification email with signed token (expires 24h)
├─ Audit log: ACCOUNT_CREATED
│
▼
GET /auth/verify-email?token=<signed-token>
│
├─ Verify token signature + expiry
├─ Update user status: PENDING_VERIFICATION → ACTIVE
├─ Create default personal organization (if no invitation context)
├─ Create Membership (OWNER of personal org)
├─ Audit log: EMAIL_VERIFIED
└─ Redirect to dashboard with auto-login
```

### Password Policy (NIST 800-63B Compliant)

```typescript
interface PasswordPolicy {
  minLength: 12;              // NIST minimum for memorized secrets
  maxLength: 128;             // prevent DoS via hash computation
  requireUppercase: false;    // NIST: composition rules NOT recommended
  requireNumbers: false;      // NIST: composition rules NOT recommended
  requireSpecialChars: false; // NIST: composition rules NOT recommended
  checkBreachedPasswords: true;  // NIST: check against known breach corpus
  checkCommonPasswords: true;    // NIST: block dictionary passwords
  checkContextSpecific: true;    // block email, name, org name in password
  historyCount: 5;               // prevent reuse of last N passwords
}
```

> **Why no composition rules?** NIST 800-63B Section 5.1.1.2 explicitly recommends AGAINST requiring uppercase, numbers, or special characters. Research shows they lead to predictable substitutions (P@ssw0rd!) and weaker passwords overall. Length + breach checking is more effective.

---

## 5. Method 2 — OAuth 2.0 / Social Login

### Supported Providers

| Provider | Protocol | Scopes | User Data Retrieved |
|----------|----------|--------|---------------------|
| **Google** | OIDC | `openid email profile` | email, name, avatar, email_verified |
| **GitHub** | OAuth 2.0 | `read:user user:email` | email, login, name, avatar_url |
| **Microsoft** | OIDC | `openid email profile` | email, displayName, mail |

### OAuth 2.0 + PKCE Flow (RFC 7636)

```
┌────────┐                          ┌──────────┐                    ┌──────────────┐
│ Client │                          │ MCP Auth │                    │   Provider   │
│ (SPA)  │                          │  Server  │                    │ (Google etc) │
└───┬────┘                          └────┬─────┘                    └──────┬───────┘
    │                                    │                                 │
    │  (1) Generate code_verifier        │                                 │
    │      + code_challenge (S256)       │                                 │
    │                                    │                                 │
    │  (2) GET /auth/oauth/google        │                                 │
    │      ?code_challenge=xxx           │                                 │
    │      &state=yyy                    │                                 │
    │──────────────────────────────────▶│                                 │
    │                                    │                                 │
    │  (3) 302 Redirect to provider      │                                 │
    │      authorize URL + PKCE          │                                 │
    │◀──────────────────────────────────│                                 │
    │                                    │                                 │
    │  (4) User authenticates            │                                 │
    │      at provider                   │                                 │
    │──────────────────────────────────────────────────────────────────▶│
    │                                    │                                 │
    │  (5) Provider redirects with       │                                 │
    │      authorization code            │                                 │
    │◀─────────────────────────────────────────────────────────────────│
    │                                    │                                 │
    │  (6) POST /auth/oauth/callback     │                                 │
    │      { code, state,                │                                 │
    │        code_verifier }             │                                 │
    │──────────────────────────────────▶│                                 │
    │                                    │                                 │
    │                                    │  (7) Exchange code + verifier   │
    │                                    │      for tokens                 │
    │                                    │──────────────────────────────▶│
    │                                    │                                 │
    │                                    │  (8) Provider returns           │
    │                                    │      access_token + id_token    │
    │                                    │◀──────────────────────────────│
    │                                    │                                 │
    │                                    │  (9) Verify id_token            │
    │                                    │      Fetch/verify user info     │
    │                                    │      Find-or-create user        │
    │                                    │      Link OAuthAccount          │
    │                                    │                                 │
    │  (10) Return MCP tokens            │                                 │
    │       (accessToken + refreshToken) │                                 │
    │◀──────────────────────────────────│                                 │
    │                                    │                                 │
```

### Account Linking Strategy

```
User signs in via Google (email: user@example.com)
│
├─ Does a User with this email already exist?
│  │
│  ├─ YES — Is there an OAuthAccount linked for Google?
│  │  │
│  │  ├─ YES → Sign in as that user
│  │  └─ NO  → Is the email verified on both sides?
│  │     │
│  │     ├─ YES → Auto-link Google account to existing user
│  │     │        Audit: OAUTH_ACCOUNT_LINKED
│  │     └─ NO  → Reject. Ask user to verify email first
│  │              (prevents account takeover via unverified email)
│  │
│  └─ NO → Create new User + OAuthAccount + personal Org
│          Status: ACTIVE (provider already verified email)
│          Audit: ACCOUNT_CREATED_VIA_OAUTH
```

### Security: State Parameter & CSRF Protection

```typescript
// State parameter structure (signed, not encrypted — it carries no secret)
interface OAuthState {
  nonce: string;           // random 32-byte value
  returnUrl: string;       // where to redirect after auth
  invitationId?: string;   // if signing in via invitation link
  timestamp: number;       // prevent replay (10-minute window)
}

// State is HMAC-signed, stored in httpOnly cookie, verified on callback
// This prevents CSRF + login-CSRF attacks
```

---

## 6. Method 3 — SSO / SAML 2.0 / OIDC (Enterprise)

### SAML 2.0 SP-Initiated Flow

```
┌────────┐         ┌──────────┐         ┌────────────┐         ┌──────────┐
│ User   │──(1)──▶│ MCP SP   │──(2)──▶│  IdP       │──(3)──▶│ User     │
│ Browser│        │ (NestJS) │        │ (Okta/AD)  │        │ Authn at │
│        │        │          │        │            │        │ IdP      │
└────────┘        └──────────┘        └────────────┘        └────┬─────┘
                                                                 │
    ┌────────────────────────────────────────────────────────────┘
    │  (4) SAML Response (signed assertion)
    ▼
┌──────────────────────────────────────────────────────────┐
│  MCP Auth Server                                         │
│                                                          │
│  (5) Validate SAML Response:                             │
│      ├─ Verify XML signature (IdP's X.509 cert)         │
│      ├─ Check assertion conditions (NotBefore, NotAfter) │
│      ├─ Check audience restriction (our SP entity ID)    │
│      ├─ Check InResponseTo (matches our AuthnRequest)    │
│      ├─ Extract NameID (user identifier)                 │
│      └─ Extract attributes (email, name, groups)         │
│                                                          │
│  (6) JIT Provisioning:                                   │
│      ├─ Find user by email                               │
│      ├─ If new → create User + Membership                │
│      ├─ If existing → update attributes                  │
│      └─ Map IdP groups to MCP roles                      │
│                                                          │
│  (7) Issue MCP tokens + create session                   │
└──────────────────────────────────────────────────────────┘
```

### OIDC Custom IdP Flow

```
Similar to OAuth 2.0 flow, but:
├─ IdP discovery via .well-known/openid-configuration
├─ id_token verified against IdP JWKS endpoint
├─ Supports dynamic client registration (optional)
└─ Group/role claims extracted from id_token or userinfo
```

### SSO Configuration (Per Organization)

```typescript
interface SsoConfig {
  // Common
  provider: 'saml' | 'oidc';
  enabled: boolean;
  enforced: boolean;             // if true, password login disabled for this org
  autoProvision: boolean;        // JIT user creation on first login
  defaultRole: MemberRole;       // role for auto-provisioned users

  // SAML 2.0
  saml?: {
    entityId: string;            // IdP entity ID
    ssoUrl: string;              // IdP SSO endpoint
    x509Certificate: string;     // IdP signing certificate
    signAuthnRequests: boolean;  // sign our AuthnRequest
    nameIdFormat: 'email' | 'persistent' | 'transient';
    attributeMapping: {
      email: string;             // e.g. "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"
      firstName: string;
      lastName: string;
      groups?: string;
    };
  };

  // OIDC
  oidc?: {
    issuer: string;              // IdP issuer URL
    clientId: string;
    clientSecret: string;        // encrypted at rest (AES-256-GCM)
    scopes: string[];            // e.g. ["openid", "email", "profile", "groups"]
    groupsClaim?: string;        // claim name for group membership
  };

  // Group → Role mapping
  groupRoleMapping?: Record<string, MemberRole>;
  // e.g. { "mcp-admins": "ADMIN", "mcp-users": "MEMBER" }
}
```

### SSO Enforcement Rules

| Scenario | Behavior |
|----------|----------|
| SSO enabled, not enforced | Users can choose SSO or password |
| SSO enabled + enforced | Password login blocked for org members |
| SSO enforced + user has no IdP account | User cannot sign in; admin must provision |
| SSO disabled after enforcement | Password reset required for all members |
| OWNER account | Always retains password login (break-glass) |

---

## 7. Method 4 — API Key Authentication (M2M)

### Key Format & Structure

```
Format:  mcp_{environment}_{base62(32 bytes)}

Examples:
  mcp_live_a4Bz9kL2mN8pQ5rT1vX3yA7cE0fG6hJ    (production)
  mcp_test_w2Yd5nP8qR3sU6tV9xB1zA4cF7eH0gI    (sandbox)
  mcp_dev_j6Kl3mO8pQ2rS5tU1vW4xY9zA0bC7dE     (development)

Prefix breakdown:
  mcp_     → identifies as MCP platform key
  live_    → environment indicator
  a4Bz...  → 32 random bytes, base62 encoded
```

### Key Lifecycle

```
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│   CREATE     │     │   ACTIVE     │     │   REVOKED    │
│              │────▶│              │────▶│              │
│ Show full    │     │ Hash stored  │     │ Hash kept    │
│ key ONCE     │     │ Prefix shown │     │ for audit    │
└──────────────┘     └──────┬───────┘     └──────────────┘
                            │
                     ┌──────▼───────┐
                     │   EXPIRED    │
                     │              │
                     │ TTL reached  │
                     └──────────────┘
```

### Key Storage & Verification

```typescript
// Creation
const rawKey = `mcp_live_${generateBase62(32)}`;
const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
const prefix = rawKey.slice(-4); // last 4 chars for display

await prisma.apiKey.create({
  data: {
    keyHash,
    prefix,             // "7dE" — for display as "mcp_live_...7dE"
    name: dto.name,
    organizationId: ctx.organizationId,
    permissions: dto.permissions,
    rateLimit: planLimits.apiKeyRateLimit,
    expiresAt: dto.expiresAt,
  },
});

// Return full key — ONLY TIME it's visible
return { key: rawKey, id: apiKey.id, prefix };


// Verification (on each request)
const rawKey = extractApiKey(request);           // from Authorization: Bearer mcp_live_...
const keyHash = sha256(rawKey);
const apiKey = await prisma.apiKey.findUnique({ where: { keyHash } });

if (!apiKey) throw new UnauthorizedException();
if (apiKey.expiresAt && apiKey.expiresAt < now) throw new UnauthorizedException('API key expired');
if (apiKey.revokedAt) throw new UnauthorizedException('API key revoked');

// Update last used timestamp (debounced — at most once per minute)
await updateLastUsed(apiKey.id);
```

### Scoped Permissions

```typescript
enum ApiKeyPermission {
  // Tool operations
  TOOLS_READ       = 'tools:read',
  TOOLS_WRITE      = 'tools:write',
  TOOLS_EXECUTE    = 'tools:execute',
  TOOLS_PUBLISH    = 'tools:publish',

  // Agent operations
  AGENTS_READ      = 'agents:read',
  AGENTS_WRITE     = 'agents:write',
  AGENTS_EXECUTE   = 'agents:execute',

  // MCP protocol
  MCP_CALL         = 'mcp:call',

  // Admin
  ADMIN_READ       = 'admin:read',
  ADMIN_WRITE      = 'admin:write',
}

// Verified in ApiKeyPermissionGuard:
@RequireApiKeyPermission(ApiKeyPermission.TOOLS_EXECUTE)
@Post('/mcp')
handleMcpCall() { ... }
```

### Rate Limiting Per Key

```typescript
interface RateLimitConfig {
  windowMs: 60_000;       // 1-minute sliding window
  maxRequests: number;    // per plan tier

  // Headers returned:
  // X-RateLimit-Limit: 1000
  // X-RateLimit-Remaining: 742
  // X-RateLimit-Reset: 1698345600 (Unix timestamp)
  // Retry-After: 23 (seconds, when limited)
}
```

---

## 8. Method 5 — Magic Link / Passwordless

### Flow

```
┌────────┐         ┌──────────┐         ┌──────────┐         ┌────────┐
│ User   │──(1)──▶│  POST    │──(2)──▶│  Create  │──(3)──▶│ Send   │
│ enters │        │  /auth/  │        │  Magic   │        │ Email  │
│ email  │        │  magic-  │        │  Token   │        │        │
│        │        │  link    │        │ (signed, │        │        │
│        │        │          │        │  15 min) │        │        │
└────────┘        └──────────┘        └──────────┘        └───┬────┘
                                                              │
    ┌─────────────────────────────────────────────────────────┘
    │  (4) User clicks link in email
    ▼
┌──────────────────────────────────────────────────────────────┐
│  GET /auth/magic-link/verify?token=<signed-token>            │
│                                                              │
│  (5) Verify:                                                 │
│      ├─ HMAC signature valid                                 │
│      ├─ Token not expired (15-minute window)                 │
│      ├─ Token not already used (single-use flag in DB)       │
│      └─ Token matches expected email                         │
│                                                              │
│  (6) Find-or-create user:                                    │
│      ├─ Existing user → sign in                              │
│      └─ New user → create account (ACTIVE, email verified)   │
│                                                              │
│  (7) Issue MCP tokens + create session                       │
│  (8) Mark token as consumed (prevents replay)                │
│  (9) Redirect to dashboard                                   │
└──────────────────────────────────────────────────────────────┘
```

### Magic Token Structure

```typescript
interface MagicLinkToken {
  email: string;
  nonce: string;         // random 32 bytes
  purpose: 'login';
  issuedAt: number;
  expiresAt: number;     // issuedAt + 900 (15 minutes)
}

// Token = base64url(JSON.stringify(payload)) + "." + HMAC-SHA256(payload, secret)
// Single-use: nonce stored in DB, deleted after verification
```

### Anti-Abuse Measures

| Attack | Mitigation |
|--------|------------|
| Email bombing | Rate limit: 3 magic links per email per hour |
| Token replay | Single-use nonce; marked consumed after first use |
| Token interception | 15-minute expiry; HTTPS only |
| Enumeration | Same response for existing & non-existing emails |
| Phishing | Link includes org slug for visual verification |

---

## 9. Method 6 — Multi-Factor Authentication (MFA/2FA)

### Supported Second Factors

| Factor | Type | Standard | Availability |
|--------|------|----------|-------------|
| **Authenticator App** | TOTP | RFC 6238 | STARTER+ |
| **Security Key** | WebAuthn | FIDO2/W3C | PRO+ |
| **Recovery Codes** | Backup | — | All MFA users |

### TOTP Setup Flow

```
┌────────┐         ┌──────────┐         ┌──────────────────┐
│ User   │──(1)──▶│  POST    │──(2)──▶│  Generate        │
│ clicks │        │  /auth/  │        │  TOTP Secret     │
│ Enable │        │  mfa/    │        │  (32 bytes,      │
│ MFA    │        │  totp/   │        │   base32)        │
│        │        │  setup   │        │                  │
└────────┘        └──────────┘        └────────┬─────────┘
                                               │
    ┌──────────────────────────────────────────┘
    │  (3) Return:
    │      - QR code (otpauth:// URI)
    │      - Secret (for manual entry)
    │      - Recovery codes (10x 8-char)
    ▼
┌──────────────────────────────────────────────────────────┐
│  User scans QR in authenticator app                      │
│  User enters 6-digit code to confirm                     │
│                                                          │
│  POST /auth/mfa/totp/verify                              │
│  { code: "482916" }                                      │
│                                                          │
│  Server verifies:                                        │
│  ├─ Code matches current or adjacent time window (±1)    │
│  ├─ Code not previously used (anti-replay)               │
│  └─ Clock drift within acceptable range (30s step)       │
│                                                          │
│  On success:                                             │
│  ├─ Mark TOTP as VERIFIED in DB                          │
│  ├─ Encrypt & store TOTP secret (AES-256-GCM)           │
│  ├─ Store recovery codes (Argon2id hashed)               │
│  └─ Audit: MFA_TOTP_ENABLED                             │
└──────────────────────────────────────────────────────────┘
```

### WebAuthn/FIDO2 Flow

```
Registration (one-time):
  Browser → navigator.credentials.create() → Authenticator
  Authenticator → signed attestation → Server
  Server → verify attestation, store credential public key

Authentication (each login):
  Server → challenge (random bytes)
  Browser → navigator.credentials.get() → Authenticator
  Authenticator → signed assertion → Server
  Server → verify signature with stored public key
```

### MFA During Login

```
POST /auth/login { email, password }
│
├─ Password valid?
│  ├─ NO → 401 Invalid credentials
│  └─ YES → Does user have MFA enabled?
│     │
│     ├─ NO → Issue tokens (normal flow)
│     └─ YES → Return MFA challenge
│              {
│                mfaRequired: true,
│                mfaToken: "<short-lived-token>",  // 5 min
│                methods: ["totp", "webauthn"],
│                challenge: "<webauthn-challenge>"  // if webauthn
│              }
│
▼
POST /auth/mfa/verify
{
  mfaToken: "<from-above>",
  method: "totp",
  code: "482916"
}
│
├─ Verify mfaToken (not expired, not used)
├─ Verify TOTP code (or WebAuthn assertion)
├─ Issue full token pair
└─ Audit: MFA_VERIFIED
```

### Recovery Codes

```
- Generated: 10 codes, each 8 characters (base32)
- Storage: Each code hashed individually with Argon2id
- Usage: Each code is single-use; consumed on verification
- Display: Shown ONCE at MFA setup (user must save)
- Regeneration: User can regenerate (invalidates all existing codes)
- Format:  ABCD-EFGH (displayed with hyphen for readability)
```

### Organization-Wide MFA Enforcement

```typescript
interface OrgMfaPolicy {
  required: boolean;           // all members must enable MFA
  gracePeriodDays: number;     // days before enforcement (default: 7)
  allowedMethods: ('totp' | 'webauthn')[];
  exemptRoles?: MemberRole[];  // e.g., VIEWER might be exempt
}

// Enforcement: on login, if org requires MFA and user hasn't set it up:
// → Allow login but redirect to MFA setup
// → Block all other API calls until MFA is configured
// → After grace period: block login entirely
```

---

## 10. Token Architecture

### Token Types & Relationships

```
┌─────────────────────────────────────────────────────────────┐
│                     Token Hierarchy                          │
│                                                             │
│  ┌──────────────┐    ┌───────────────┐    ┌──────────────┐ │
│  │ Access Token │    │ Refresh Token │    │  MFA Token   │ │
│  │ (JWT, signed)│    │ (opaque, DB)  │    │ (JWT, short) │ │
│  │              │    │               │    │              │ │
│  │ Lifetime:    │    │ Lifetime:     │    │ Lifetime:    │ │
│  │ 15 minutes   │    │ 7 days        │    │ 5 minutes    │ │
│  │              │    │ (30d remember │    │              │ │
│  │ Stateless    │    │  me)          │    │ Stateless    │ │
│  │ verification │    │               │    │ verification │ │
│  │              │    │ Server-side   │    │              │ │
│  │ Used for:    │    │ revocable     │    │ Used for:    │ │
│  │ API calls    │    │               │    │ MFA step     │ │
│  └──────────────┘    │ Used for:     │    └──────────────┘ │
│                      │ Get new       │                      │
│                      │ access token  │                      │
│                      └───────────────┘                      │
│                                                             │
│  ┌──────────────┐    ┌───────────────┐                     │
│  │  API Key     │    │ Magic Link    │                     │
│  │ (opaque, DB) │    │ Token         │                     │
│  │              │    │ (signed)      │                     │
│  │ Lifetime:    │    │               │                     │
│  │ Until revoked│    │ Lifetime:     │                     │
│  │ or expired   │    │ 15 minutes    │                     │
│  │              │    │               │                     │
│  │ Used for:    │    │ Single-use    │                     │
│  │ M2M / CI/CD  │    │               │                     │
│  │ integrations │    │ Used for:     │                     │
│  └──────────────┘    │ Passwordless  │                     │
│                      │ login         │                     │
│                      └───────────────┘                     │
└─────────────────────────────────────────────────────────────┘
```

### Access Token (JWT) Claims

```typescript
interface AccessTokenPayload {
  // Standard claims (RFC 7519)
  iss: string;           // "https://mcp.example.com"
  sub: string;           // userId (UUID)
  aud: string;           // "mcp-api"
  exp: number;           // issuedAt + 900 (15 min)
  iat: number;           // issued at
  jti: string;           // unique token ID (for revocation check)

  // Custom claims
  orgId: string;         // current organizationId
  role: MemberRole;      // OWNER | ADMIN | MEMBER | VIEWER
  type: 'access';        // token type discriminator
  mfa: boolean;          // was MFA completed for this session
  authMethod: string;    // 'password' | 'oauth:google' | 'saml' | 'api_key'
}
```

### Refresh Token Strategy

```typescript
// Refresh tokens are OPAQUE (not JWT) — stored server-side
interface RefreshTokenRecord {
  id: string;             // UUID
  tokenHash: string;      // SHA-256 hash of the opaque token
  userId: string;
  organizationId: string;
  sessionId: string;      // links to Session record
  familyId: string;       // rotation family (for theft detection)
  expiresAt: Date;
  createdAt: Date;
  consumedAt: Date | null; // set when used to get new pair
  revokedAt: Date | null;
}

// Rotation: every refresh issues a NEW refresh token (old one consumed)
// Theft detection: if a consumed token is reused → revoke entire family
```

### Token Refresh with Rotation

```
POST /auth/refresh { refreshToken: "opaque-token-value" }
│
├─ Hash the token, look up in DB
├─ Token not found → 401
├─ Token expired → 401 (user must re-login)
├─ Token already consumed?
│  │
│  ├─ YES → THEFT DETECTED
│  │   ├─ Revoke ALL tokens in this family
│  │   ├─ Revoke ALL sessions for this user
│  │   ├─ Audit: REFRESH_TOKEN_REUSE_DETECTED (critical)
│  │   ├─ Alert: notify user via email
│  │   └─ Return 401
│  │
│  └─ NO → Valid refresh
│     ├─ Mark current refresh token as consumed
│     ├─ Issue new access token (JWT)
│     ├─ Issue new refresh token (same family)
│     ├─ Return { accessToken, refreshToken }
│     └─ Audit: TOKEN_REFRESHED
```

### JWT Signing Strategy

```typescript
// Signing: RS256 (RSA + SHA-256) — asymmetric
// Why not HS256? RS256 allows public key verification without sharing the secret
// Services can verify tokens without knowing the private key

interface JwtKeyConfig {
  algorithm: 'RS256';
  privateKey: string;         // RSA 2048-bit private key (for signing)
  publicKey: string;          // RSA public key (for verification)
  keyId: string;              // key rotation identifier
  rotationIntervalDays: 90;   // rotate signing key quarterly
}

// JWKS endpoint for external verification:
// GET /.well-known/jwks.json
// Returns public keys in JWK format
```

---

## 11. Password Policy & Credential Storage

### Argon2id Configuration (RFC 9106)

```typescript
interface Argon2Config {
  type: 'argon2id';       // hybrid: side-channel + GPU resistant
  memoryCost: 65536;      // 64 MB (OWASP minimum recommendation)
  timeCost: 3;            // 3 iterations
  parallelism: 4;         // 4 threads
  hashLength: 32;         // 256-bit output
  saltLength: 16;         // 128-bit random salt
}

// Why Argon2id over bcrypt?
// - Memory-hard: resists GPU/ASIC attacks (bcrypt is CPU-only)
// - Winner of the Password Hashing Competition (2015)
// - OWASP 2024 primary recommendation
// - Configurable memory/time/parallelism tradeoffs
```

### Breached Password Detection

```typescript
// Integration: k-Anonymity model (same as haveibeenpwned.com)
// Privacy: NEVER send the full password hash to any external service

async function isPasswordBreached(password: string): Promise<boolean> {
  const sha1 = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);

  // Only the first 5 chars of SHA-1 are sent (k-anonymity)
  const response = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`);
  const hashes = await response.text();

  // Check if suffix exists in the returned list
  return hashes.split('\n').some(line => line.startsWith(suffix));
}
```

### Password Change & Reset

```
Password Change (authenticated):
  POST /auth/password/change
  { currentPassword, newPassword }
  ├─ Verify current password
  ├─ Validate new password against policy
  ├─ Check breach database
  ├─ Check password history (last 5)
  ├─ Hash with Argon2id + new salt
  ├─ Revoke all other sessions (optional, configurable)
  └─ Audit: PASSWORD_CHANGED

Password Reset (forgot password):
  POST /auth/password/forgot
  { email }
  ├─ Generate signed reset token (1 hour expiry)
  ├─ Send email with reset link
  ├─ SAME response whether email exists or not (anti-enumeration)
  └─ Rate limit: 3 per email per hour

  POST /auth/password/reset
  { token, newPassword }
  ├─ Verify token signature + expiry
  ├─ Verify token not already used
  ├─ Validate new password against policy
  ├─ Hash with Argon2id
  ├─ Revoke ALL sessions for this user
  ├─ Mark token as consumed
  └─ Audit: PASSWORD_RESET
```

---

## 12. Brute-Force & Abuse Protection

### Rate Limiting Architecture

```
┌──────────────────────────────────────────────────────────┐
│                  Rate Limiting Layers                     │
│                                                          │
│  Layer 1: Global (Nginx/LB)                              │
│  ├─ 100 req/s per IP across all endpoints                │
│  └─ 429 with Retry-After header                          │
│                                                          │
│  Layer 2: Endpoint-Specific (NestJS Guard)               │
│  ├─ /auth/login       → 5 attempts / 15 min / IP+email  │
│  ├─ /auth/register    → 3 attempts / hour / IP           │
│  ├─ /auth/magic-link  → 3 attempts / hour / email        │
│  ├─ /auth/password/*  → 3 attempts / hour / email        │
│  ├─ /auth/mfa/verify  → 5 attempts / 15 min / user      │
│  └─ /auth/refresh     → 10 attempts / min / user         │
│                                                          │
│  Layer 3: API Key (per key)                              │
│  ├─ Per plan tier limits (see Module 1)                   │
│  └─ Sliding window with Redis                            │
│                                                          │
│  Layer 4: Account Lockout                                │
│  ├─ 10 failed logins → account locked 30 min             │
│  ├─ 3 lockouts in 24h → account locked 24h              │
│  ├─ Admin can unlock manually                            │
│  └─ Audit: ACCOUNT_LOCKED / ACCOUNT_UNLOCKED             │
└──────────────────────────────────────────────────────────┘
```

### Timing Attack Prevention

```typescript
// ALWAYS compare in constant time — even if user doesn't exist
async function verifyLogin(email: string, password: string) {
  const user = await findUserByEmail(email);

  if (!user) {
    // Perform a dummy hash to prevent timing-based enumeration
    await argon2.hash('dummy-password-for-timing');
    throw new UnauthorizedException('Invalid credentials');
  }

  const valid = await argon2.verify(user.passwordHash, password);
  if (!valid) {
    await incrementFailedAttempts(user.id);
    throw new UnauthorizedException('Invalid credentials');
  }

  // Note: same error message for both cases (no enumeration)
}
```

### Suspicious Activity Detection

```typescript
interface SuspiciousActivityRules {
  // Geolocation anomaly
  newCountryLogin: 'notify';           // email user on new country
  impossibleTravel: 'block+notify';    // login from 2 countries within impossible time

  // Device anomaly
  newDeviceLogin: 'notify';            // email on new device fingerprint
  
  // Pattern anomaly
  bulkFailedLogins: 'block+alert';     // >50 failed across accounts from same IP
  credentialStuffing: 'captcha+alert'; // many different emails, same IP

  // Session anomaly
  concurrentSessions: 'warn';          // same user, >5 active sessions
  tokenReuseDetected: 'revoke+alert';  // refresh token replay (theft indicator)
}
```

---

## 13. Account Lifecycle

### State Machine

```
                    ┌──────────────┐
                    │   INVITED    │  (invitation sent, not yet accepted)
                    └──────┬───────┘
                           │ Accept invitation
                           ▼
┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│ REGISTERED   │───▶│   PENDING    │───▶│   ACTIVE     │
│ (form submit)│    │ VERIFICATION │    │              │
└──────────────┘    │ (email sent) │    │ (full access)│
                    └──────────────┘    └──────┬───────┘
                                               │
                              ┌────────────────┼────────────────┐
                              │                │                │
                              ▼                ▼                ▼
                     ┌──────────────┐  ┌──────────────┐  ┌────────────┐
                     │  SUSPENDED   │  │  LOCKED      │  │  DELETED   │
                     │              │  │              │  │ (soft)     │
                     │ Admin action │  │ Brute-force  │  │            │
                     │ Billing fail │  │ Auto-unlock  │  │ 30-day     │
                     │              │  │ after timeout │  │ grace then │
                     │ Reversible   │  │              │  │ hard delete│
                     └──────────────┘  └──────────────┘  └────────────┘
```

### Account Deletion (GDPR Compliant)

```
User requests deletion:
│
├─ Immediate:
│  ├─ Revoke all sessions
│  ├─ Revoke all API keys
│  ├─ Remove from all organizations (except sole OWNER)
│  ├─ Set status = DELETED
│  └─ Audit: ACCOUNT_DELETION_REQUESTED
│
├─ 30-day grace period:
│  ├─ User can reactivate by logging in
│  ├─ Data retained but inaccessible
│  └─ Automated email at day 1, 7, 25
│
├─ After 30 days (hard delete):
│  ├─ Delete PII: email, name, avatar
│  ├─ Anonymize audit logs: userId → "deleted-<hash>"
│  ├─ Delete password hash, MFA secrets, recovery codes
│  ├─ Keep: anonymized analytics, tool execution counts
│  └─ Audit: ACCOUNT_HARD_DELETED
│
└─ Sole OWNER exception:
   ├─ Must transfer ownership before deletion
   └─ Or delete the organization first
```

---

## 14. Prisma Schema — Auth Entities

```prisma
// ──────────────── Auth-specific models ────────────────

enum AuthMethod {
  PASSWORD
  OAUTH_GOOGLE
  OAUTH_GITHUB
  OAUTH_MICROSOFT
  SAML
  OIDC
  MAGIC_LINK
  API_KEY
}

model UserCredential {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String   @unique @db.Uuid @map("user_id")
  passwordHash   String   @map("password_hash")
  passwordHistory String[] @map("password_history")  // last N hashes
  failedAttempts Int      @default(0) @map("failed_attempts")
  lockedUntil    DateTime? @map("locked_until")
  lastChangedAt  DateTime @default(now()) @map("last_changed_at")
  createdAt      DateTime @default(now()) @map("created_at")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@map("user_credentials")
}

model OAuthAccount {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String   @db.Uuid @map("user_id")
  provider       String   // "google" | "github" | "microsoft"
  providerUserId String   @map("provider_user_id")
  accessToken    String?  @map("access_token")   // encrypted at rest
  refreshToken   String?  @map("refresh_token")  // encrypted at rest
  tokenExpiresAt DateTime? @map("token_expires_at")
  profile        Json     @default("{}") // raw provider profile
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerUserId])
  @@index([userId])
  @@map("oauth_accounts")
}

model MfaDevice {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String   @db.Uuid @map("user_id")
  type           String   // "totp" | "webauthn"
  name           String   // "Google Authenticator" or "YubiKey 5"
  verified       Boolean  @default(false)

  // TOTP
  totpSecret     String?  @map("totp_secret")  // AES-256-GCM encrypted

  // WebAuthn
  credentialId   String?  @map("credential_id")
  publicKey      String?  @map("public_key")
  signCount      Int?     @map("sign_count")
  transports     String[] // "usb", "ble", "nfc", "internal"

  lastUsedAt     DateTime? @map("last_used_at")
  createdAt      DateTime @default(now()) @map("created_at")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("mfa_devices")
}

model RecoveryCode {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String   @db.Uuid @map("user_id")
  codeHash  String   @map("code_hash")  // Argon2id hashed
  usedAt    DateTime? @map("used_at")
  createdAt DateTime @default(now()) @map("created_at")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("recovery_codes")
}

model RefreshToken {
  id             String   @id @default(uuid()) @db.Uuid
  tokenHash      String   @unique @map("token_hash")
  userId         String   @db.Uuid @map("user_id")
  organizationId String   @db.Uuid @map("organization_id")
  sessionId      String   @db.Uuid @map("session_id")
  familyId       String   @db.Uuid @map("family_id")  // rotation family
  expiresAt      DateTime @map("expires_at")
  consumedAt     DateTime? @map("consumed_at")
  revokedAt      DateTime? @map("revoked_at")
  createdAt      DateTime @default(now()) @map("created_at")

  user    User         @relation(fields: [userId], references: [id], onDelete: Cascade)
  session Session      @relation(fields: [sessionId], references: [id], onDelete: Cascade)

  @@index([familyId])
  @@index([userId])
  @@map("refresh_tokens")
}

model MagicLinkToken {
  id        String   @id @default(uuid()) @db.Uuid
  email     String
  tokenHash String   @unique @map("token_hash")
  expiresAt DateTime @map("expires_at")
  usedAt    DateTime? @map("used_at")
  ipAddress String?  @map("ip_address")
  createdAt DateTime @default(now()) @map("created_at")

  @@index([email])
  @@map("magic_link_tokens")
}

model SsoConfiguration {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @unique @db.Uuid @map("organization_id")
  provider       String   // "saml" | "oidc"
  enabled        Boolean  @default(false)
  enforced       Boolean  @default(false)
  autoProvision  Boolean  @default(true) @map("auto_provision")
  defaultRole    MemberRole @default(MEMBER) @map("default_role")
  config         Json     // SamlConfig | OidcConfig (encrypted sensitive fields)
  groupMapping   Json     @default("{}") @map("group_mapping")
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  organization Organization @relation(fields: [organizationId], references: [id])

  @@map("sso_configurations")
}

model AuthAuditLog {
  id             String   @id @default(uuid()) @db.Uuid
  userId         String?  @db.Uuid @map("user_id")
  organizationId String?  @db.Uuid @map("organization_id")
  eventType      String   @map("event_type")  // LOGIN_SUCCESS, LOGIN_FAILED, MFA_VERIFIED, etc.
  authMethod     AuthMethod @map("auth_method")
  ipAddress      String   @map("ip_address")
  userAgent      String   @map("user_agent")
  geoLocation    Json?    @map("geo_location")  // { country, city, lat, lon }
  metadata       Json     @default("{}")          // extra context
  outcome        String   // SUCCESS | FAILED | BLOCKED
  createdAt      DateTime @default(now()) @map("created_at")

  @@index([userId, createdAt])
  @@index([eventType, createdAt])
  @@index([ipAddress, createdAt])
  @@map("auth_audit_logs")
}
```

### User Model Updates (add relations)

```prisma
model User {
  // ... existing fields from Module 1 ...

  // Auth relations
  credential    UserCredential?
  oauthAccounts OAuthAccount[]
  mfaDevices    MfaDevice[]
  recoveryCodes RecoveryCode[]
  refreshTokens RefreshToken[]
}
```

---

## 15. NestJS Module Architecture

```
src/auth/
├── auth.module.ts                   (global module, registers guards + strategies)
│
├── controllers/
│   ├── auth.controller.ts           (login, register, refresh, logout)
│   ├── oauth.controller.ts          (OAuth initiate + callback)
│   ├── mfa.controller.ts            (TOTP setup, WebAuthn, verify, recovery)
│   ├── password.controller.ts       (change, forgot, reset)
│   ├── magic-link.controller.ts     (request, verify)
│   └── sso.controller.ts            (SAML ACS, OIDC callback, config CRUD)
│
├── services/
│   ├── auth.service.ts              (login, register, token issuance)
│   ├── token.service.ts             (JWT sign/verify, refresh rotation)
│   ├── password.service.ts          (hash, verify, policy check, breach check)
│   ├── oauth.service.ts             (provider flows, account linking)
│   ├── mfa.service.ts               (TOTP, WebAuthn, recovery codes)
│   ├── magic-link.service.ts        (create, verify, cleanup)
│   ├── sso.service.ts               (SAML, OIDC, JIT provisioning)
│   ├── session.service.ts           (create, list, revoke)
│   └── auth-audit.service.ts        (structured auth event logging)
│
├── strategies/
│   ├── jwt.strategy.ts              (Passport JWT — access token validation)
│   ├── jwt-refresh.strategy.ts      (Passport JWT — refresh token validation)
│   ├── api-key.strategy.ts          (custom Passport strategy — hash lookup)
│   ├── google.strategy.ts           (Passport Google OIDC)
│   ├── github.strategy.ts           (Passport GitHub OAuth 2.0)
│   ├── microsoft.strategy.ts        (Passport Microsoft OIDC)
│   └── saml.strategy.ts             (Passport SAML 2.0)
│
├── guards/
│   ├── auth.guard.ts                (composite: JWT || API Key)
│   ├── mfa-required.guard.ts        (checks mfa claim in token)
│   ├── rate-limit.guard.ts          (endpoint-specific rate limits)
│   ├── account-status.guard.ts      (blocks SUSPENDED, LOCKED, DELETED)
│   └── sso-enforced.guard.ts        (blocks password login when SSO enforced)
│
├── decorators/
│   ├── public.decorator.ts          (skip auth for endpoint)
│   ├── auth-method.decorator.ts     (require specific auth method)
│   ├── current-user.decorator.ts    (extract user from request)
│   └── require-mfa.decorator.ts     (require MFA for sensitive operations)
│
├── dto/
│   ├── register.dto.ts
│   ├── login.dto.ts
│   ├── refresh-token.dto.ts
│   ├── change-password.dto.ts
│   ├── forgot-password.dto.ts
│   ├── reset-password.dto.ts
│   ├── magic-link-request.dto.ts
│   ├── totp-setup.dto.ts
│   ├── totp-verify.dto.ts
│   ├── mfa-verify.dto.ts
│   ├── webauthn-register.dto.ts
│   ├── webauthn-verify.dto.ts
│   └── sso-config.dto.ts
│
├── interfaces/
│   ├── jwt-payload.interface.ts
│   ├── auth-result.interface.ts
│   ├── mfa-challenge.interface.ts
│   └── sso-config.interface.ts
│
├── crypto/
│   ├── encryption.service.ts        (AES-256-GCM for secrets at rest)
│   ├── hmac.service.ts              (HMAC-SHA256 for signed tokens)
│   └── key-rotation.service.ts      (JWT key + encryption key rotation)
│
└── constants/
    ├── auth-events.ts               (event type enum)
    ├── rate-limits.ts               (per-endpoint rate configs)
    └── password-policy.ts           (password rules)
```

---

## 16. API Routes

### Core Auth

```
POST   /auth/register                          Create account
POST   /auth/login                             Email + password login
POST   /auth/refresh                           Refresh access token
POST   /auth/logout                            Revoke session + refresh token
GET    /auth/me                                Get current user profile
PATCH  /auth/me                                Update profile
DELETE /auth/me                                Delete account (soft)
```

### Password Management

```
POST   /auth/password/change                   Change password (authenticated)
POST   /auth/password/forgot                   Request reset email
POST   /auth/password/reset                    Reset with token
GET    /auth/password/policy                   Get password policy rules
```

### OAuth 2.0

```
GET    /auth/oauth/:provider                   Initiate OAuth flow (google/github/microsoft)
GET    /auth/oauth/:provider/callback          OAuth callback handler
GET    /auth/oauth/accounts                    List linked OAuth accounts
DELETE /auth/oauth/accounts/:id                Unlink OAuth account
```

### Magic Link

```
POST   /auth/magic-link                        Request magic link email
GET    /auth/magic-link/verify                  Verify magic link token
```

### MFA

```
GET    /auth/mfa/status                        Get MFA status & enrolled methods
POST   /auth/mfa/totp/setup                    Generate TOTP secret + QR
POST   /auth/mfa/totp/verify                   Verify TOTP code (setup or login)
DELETE /auth/mfa/totp                           Disable TOTP
POST   /auth/mfa/webauthn/register/options      Get WebAuthn registration options
POST   /auth/mfa/webauthn/register/verify       Verify WebAuthn registration
POST   /auth/mfa/webauthn/authenticate/options  Get WebAuthn auth options
POST   /auth/mfa/webauthn/authenticate/verify   Verify WebAuthn assertion
DELETE /auth/mfa/webauthn/:id                   Remove security key
POST   /auth/mfa/verify                        Verify MFA during login
POST   /auth/mfa/recovery                      Use recovery code
POST   /auth/mfa/recovery/regenerate            Generate new recovery codes
```

### SSO (Enterprise)

```
GET    /auth/sso/:orgSlug                      Initiate SSO for organization
POST   /auth/sso/saml/acs                      SAML Assertion Consumer Service
GET    /auth/sso/oidc/callback                  OIDC callback
GET    /auth/sso/config                         Get SSO config (admin)
PUT    /auth/sso/config                         Set SSO config (admin)
DELETE /auth/sso/config                         Remove SSO config (admin)
POST   /auth/sso/config/test                    Test SSO connection
```

### Sessions

```
GET    /auth/sessions                           List active sessions
DELETE /auth/sessions/:id                       Revoke specific session
DELETE /auth/sessions                           Revoke all other sessions
```

### JWKS (Public)

```
GET    /.well-known/jwks.json                   Public keys for JWT verification
GET    /.well-known/openid-configuration        OIDC discovery document
```

---

## 17. Request Flow Diagrams

### Unified Authentication Guard

```
┌──────────────────────────────────────────────────────────────────┐
│                        Incoming Request                          │
└──────────────────────────────┬───────────────────────────────────┘
                               │
                        ┌──────▼──────┐
                        │  @Public()? │
                        └──────┬──────┘
                          Yes  │  No
                    ┌──────────┘  └──────────┐
                    ▼                        ▼
             ┌────────────┐         ┌────────────────┐
             │ Skip auth  │         │ Extract bearer │
             │ (health,   │         │ from header    │
             │  docs, etc)│         └────────┬───────┘
             └────────────┘                  │
                                    ┌────────▼────────┐
                                    │ Starts with     │
                                    │ "mcp_" prefix?  │
                                    └────────┬────────┘
                                       Yes   │  No
                                 ┌───────────┘  └───────────┐
                                 ▼                          ▼
                        ┌────────────────┐         ┌────────────────┐
                        │  API Key       │         │  JWT Access    │
                        │  Strategy      │         │  Token         │
                        │                │         │  Strategy      │
                        │ ├─ SHA-256     │         │                │
                        │ │  hash lookup │         │ ├─ Verify      │
                        │ ├─ Check exp   │         │ │  RS256 sig   │
                        │ ├─ Check       │         │ ├─ Check exp   │
                        │ │  permissions │         │ ├─ Check jti   │
                        │ ├─ Rate limit  │         │ │  (revocation)│
                        │ └─ Set context │         │ ├─ Extract     │
                        └────────┬───────┘         │ │  claims      │
                                 │                 │ └─ Set context │
                                 │                 └────────┬───────┘
                                 │                          │
                                 └────────────┬─────────────┘
                                              │
                                     ┌────────▼─────────┐
                                     │ Account Status   │
                                     │ Guard            │
                                     │                  │
                                     │ ACTIVE → pass    │
                                     │ SUSPENDED → 403  │
                                     │ LOCKED → 423     │
                                     │ DELETED → 401    │
                                     └────────┬─────────┘
                                              │
                                     ┌────────▼─────────┐
                                     │ MFA Required     │
                                     │ Guard            │
                                     │                  │
                                     │ Endpoint needs   │
                                     │ MFA? Check       │
                                     │ token.mfa claim  │
                                     └────────┬─────────┘
                                              │
                                     ┌────────▼─────────┐
                                     │ Tenant Context   │
                                     │ Middleware        │
                                     │                  │
                                     │ Set AsyncLocal   │
                                     │ + pg SET LOCAL   │
                                     └────────┬─────────┘
                                              │
                                     ┌────────▼─────────┐
                                     │ RBAC Guard       │
                                     │ (Module 4)       │
                                     └────────┬─────────┘
                                              │
                                              ▼
                                     ┌────────────────┐
                                     │   Controller   │
                                     └────────────────┘
```

### Session Management Flow

```
┌──────────────────────────────────────────────────────────────┐
│                     Session Lifecycle                         │
│                                                              │
│  Login ──▶ Create Session record ──▶ Track:                  │
│            │ userId                   │ IP address            │
│            │ organizationId           │ User-Agent            │
│            │ authMethod               │ Last active           │
│            │ mfaVerified              │ Geo location          │
│            │ expiresAt                │                       │
│            └──────────────────────────┘                       │
│                                                              │
│  Active Session:                                             │
│  ├─ Updated on each token refresh (lastActiveAt)             │
│  ├─ Validates refresh token belongs to this session          │
│  └─ Revoked if: logout, password change, admin action        │
│                                                              │
│  Session Limits (per plan):                                  │
│  ├─ FREE: 3 concurrent sessions                             │
│  ├─ STARTER: 5 concurrent sessions                          │
│  ├─ PRO: 10 concurrent sessions                             │
│  └─ ENTERPRISE: configurable                                │
│                                                              │
│  When limit exceeded:                                        │
│  └─ Oldest session automatically revoked (LRU)               │
└──────────────────────────────────────────────────────────────┘
```

---

## 18. Frontend Auth Flows

### Page Structure

```
/login                    Email + Password form
                          ├─ "Sign in with Google" button
                          ├─ "Sign in with GitHub" button
                          ├─ "Sign in with Microsoft" button
                          ├─ "Use magic link" option
                          ├─ "Sign in with SSO" (if org slug entered)
                          └─ "Forgot password?" link

/register                 Registration form
                          ├─ Name, email, password
                          ├─ Password strength meter (real-time)
                          ├─ Breach check indicator
                          ├─ "Or sign up with Google/GitHub" buttons
                          └─ Terms of service checkbox

/verify-email             Pending verification screen
                          └─ "Resend verification email" button

/mfa-challenge            MFA verification screen
                          ├─ TOTP code input (6 digits)
                          ├─ "Use security key" (WebAuthn)
                          └─ "Use recovery code" link

/forgot-password          Email input → sends reset link
/reset-password           New password form (from email link)

/settings/security        Auth settings page
                          ├─ Change password
                          ├─ MFA setup / manage devices
                          ├─ View active sessions
                          ├─ Linked OAuth accounts
                          └─ API key management

/settings/sso             SSO configuration (admin)
                          ├─ SAML configuration form
                          ├─ OIDC configuration form
                          ├─ Test connection button
                          ├─ Group → role mapping
                          └─ Enforcement toggle
```

### Token Storage in SPA (React)

```typescript
// Access token: in-memory only (NEVER localStorage)
// Why? XSS can't read a JS closure, but can read localStorage

let accessToken: string | null = null;

function setAccessToken(token: string) { accessToken = token; }
function getAccessToken() { return accessToken; }

// Refresh token: httpOnly secure cookie (set by server)
// Why? JS can't read httpOnly cookies → immune to XSS
// Cookie flags: httpOnly, Secure, SameSite=Strict, Path=/auth/refresh

// API call pattern:
async function apiCall(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);

  let response = await fetch(path, { ...options, headers });

  if (response.status === 401) {
    // Try refresh
    const refreshResponse = await fetch('/auth/refresh', {
      method: 'POST',
      credentials: 'include', // sends httpOnly cookie
    });

    if (refreshResponse.ok) {
      const { accessToken: newToken } = await refreshResponse.json();
      setAccessToken(newToken);
      headers.set('Authorization', `Bearer ${newToken}`);
      response = await fetch(path, { ...options, headers });
    } else {
      // Refresh failed → redirect to login
      window.location.href = '/login';
    }
  }

  return response;
}
```

---

## 19. Security Hardening Checklist

### Transport Security
- [ ] TLS 1.2+ required (TLS 1.3 preferred)
- [ ] HSTS header with `max-age=31536000; includeSubDomains; preload`
- [ ] Certificate pinning for mobile clients

### Token Security
- [ ] JWT signed with RS256 (2048-bit RSA)
- [ ] JWT signing key rotated every 90 days
- [ ] Access tokens: 15-minute max lifetime
- [ ] Refresh tokens: 7-day lifetime, single-use rotation
- [ ] Token revocation via `jti` check against blocklist
- [ ] Refresh token theft detection via family ID

### Cookie Security
- [ ] `HttpOnly` — prevents JS access
- [ ] `Secure` — HTTPS only
- [ ] `SameSite=Strict` — prevents CSRF
- [ ] `Path=/auth/refresh` — minimal scope
- [ ] `__Host-` prefix for strongest binding

### Password Security
- [ ] Argon2id with 64MB memory cost
- [ ] 12-character minimum, 128-character maximum
- [ ] Breached password check (k-Anonymity)
- [ ] No composition rules (NIST compliant)
- [ ] Password history: last 5 not reusable

### API Key Security
- [ ] SHA-256 hash stored (never plaintext)
- [ ] Shown once at creation, never retrievable
- [ ] Environment prefix prevents cross-env use
- [ ] Per-key permission scoping
- [ ] Per-key rate limiting

### MFA Security
- [ ] TOTP secret encrypted at rest (AES-256-GCM)
- [ ] TOTP code anti-replay (track last used code)
- [ ] WebAuthn assertion signature verification
- [ ] Recovery codes: Argon2id hashed, single-use
- [ ] Organization-wide MFA enforcement option

### SSO Security
- [ ] SAML response signature verification (IdP's X.509 cert)
- [ ] SAML assertion conditions validated (NotBefore, NotAfter, Audience)
- [ ] InResponseTo checked (prevents replay)
- [ ] OIDC id_token verified against JWKS
- [ ] Client secret encrypted at rest
- [ ] SSO enforcement with OWNER break-glass

### Session Security
- [ ] Session records stored server-side
- [ ] Concurrent session limits per plan
- [ ] Session revocation on password change
- [ ] Suspicious activity detection (geo, device, timing)
- [ ] Audit logging for all auth events

### Input Validation
- [ ] Email: RFC 5322 format + DNS MX check
- [ ] All DTOs validated with class-validator
- [ ] SQL injection prevented (Prisma parameterized queries)
- [ ] XSS prevented (no HTML in auth responses)
- [ ] CSRF prevented (SameSite cookies + state parameter)

---

## 20. Build vs. Buy Decision

### Evaluation Matrix

| Criteria | Build Custom | Auth0 | Clerk | Supabase Auth | **Decision** |
|----------|:----------:|:-----:|:-----:|:-------------:|:------------:|
| **Cost at 10K users** | Server cost | ~$230/mo | ~$250/mo | ~$25/mo | Build |
| **Cost at 100K users** | Server cost | ~$2,300/mo | ~$2,000/mo | ~$250/mo | Build |
| **SAML/OIDC SSO** | Build (2-3 weeks) | ✅ Built-in | ✅ Built-in | ❌ Limited | Buy saves time |
| **MFA** | Build (1-2 weeks) | ✅ Built-in | ✅ Built-in | ✅ Built-in | Buy saves time |
| **Customization** | Full control | Limited UI | Good UI | Good | Build wins |
| **Data sovereignty** | Full control | US/EU regions | US/EU | Self-host option | Build wins |
| **Vendor lock-in** | None | High | High | Medium | Build wins |
| **Integration depth** | Native | Webhook/API | Webhook/API | Native (PG) | Build wins |
| **Time to implement** | 6-8 weeks | 1-2 weeks | 1-2 weeks | 1-2 weeks | Buy wins |
| **Ongoing maintenance** | Team owns | Vendor | Vendor | Vendor | Buy wins |

### Recommendation

```
Phase 1 (MVP):        BUILD custom auth
                      ├─ Email + Password (Argon2id)
                      ├─ JWT + Refresh token rotation
                      ├─ API Key authentication
                      └─ Basic rate limiting

Phase 2 (Growth):     BUILD custom
                      ├─ OAuth 2.0 (Google, GitHub)
                      ├─ Magic Link
                      ├─ TOTP MFA
                      └─ Session management

Phase 3 (Enterprise): EVALUATE buy for SSO
                      ├─ Option A: Build SAML/OIDC (2-3 weeks)
                      ├─ Option B: WorkOS ($125/mo for SSO only)
                      └─ Option C: Auth0 Enterprise (negotiate)

Rationale:
├─ Core auth (password, JWT, API key) must be native for control
├─ OAuth is well-documented, reasonable to build
├─ SSO (SAML/OIDC) is complex and error-prone — evaluate WorkOS
├─ At scale, SaaS auth costs exceed engineering cost
└─ Data sovereignty and deep integration favor build
```

---

## 21. Execution Order

### Phase A — Foundation (Week 1-2)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| A1 | Prisma schema: `UserCredential`, `RefreshToken`, `AuthAuditLog` | Module 1 User model | 1 day |
| A2 | `PasswordService`: Argon2id hash, verify, policy check, breach check | — | 2 days |
| A3 | `TokenService`: RS256 JWT sign/verify, JWKS endpoint | — | 2 days |
| A4 | `AuthService`: register, login, refresh, logout | A1, A2, A3 | 2 days |
| A5 | `AuthController` + DTOs + validation | A4 | 1 day |
| A6 | Replace `RequestTokenGuard` with composite `AuthGuard` | A3 | 1 day |
| A7 | `AuthAuditService`: structured event logging | A1 | 1 day |

### Phase B — API Keys (Week 2-3)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| B1 | Prisma schema: `ApiKey` model | Module 1 | 0.5 day |
| B2 | `ApiKeyStrategy`: hash lookup, permission check, rate limit | B1 | 2 days |
| B3 | `ApiKeyController`: CRUD, key generation, revocation | B2 | 1 day |
| B4 | Integrate into composite `AuthGuard` (JWT || API Key) | A6, B2 | 0.5 day |
| B5 | Rate limiting infrastructure (Redis sliding window) | — | 1 day |

### Phase C — OAuth 2.0 (Week 3-4)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| C1 | Prisma schema: `OAuthAccount` model | A1 | 0.5 day |
| C2 | Google OIDC strategy + account linking | C1 | 2 days |
| C3 | GitHub OAuth 2.0 strategy | C1 | 1 day |
| C4 | Microsoft OIDC strategy | C1 | 1 day |
| C5 | `OAuthController`: initiate, callback, PKCE, state | C2 | 1 day |
| C6 | Account linking logic (verify email match) | C1 | 1 day |

### Phase D — MFA (Week 4-5)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| D1 | Prisma schema: `MfaDevice`, `RecoveryCode` | A1 | 0.5 day |
| D2 | TOTP service: setup, verify, anti-replay | D1 | 2 days |
| D3 | Recovery codes: generate, hash, verify | D1 | 1 day |
| D4 | WebAuthn: registration + authentication | D1 | 2 days |
| D5 | MFA challenge in login flow | A4, D2 | 1 day |
| D6 | `MfaController` + DTOs | D2, D3, D4, D5 | 1 day |
| D7 | Org-wide MFA enforcement guard | D5 | 0.5 day |

### Phase E — Magic Link (Week 5)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| E1 | Prisma schema: `MagicLinkToken` | — | 0.5 day |
| E2 | `MagicLinkService`: create, verify, cleanup | E1 | 1 day |
| E3 | `MagicLinkController` + email template | E2 | 1 day |

### Phase F — SSO (Week 5-7)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| F1 | Prisma schema: `SsoConfiguration` | Module 1 | 0.5 day |
| F2 | SAML 2.0 SP: AuthnRequest, ACS, signature validation | F1 | 3 days |
| F3 | OIDC custom IdP: discovery, auth flow, token verification | F1 | 2 days |
| F4 | JIT provisioning + group-role mapping | F2, F3 | 1 day |
| F5 | `SsoController`: config CRUD, initiate, callback | F2, F3 | 1 day |
| F6 | SSO enforcement guard + OWNER break-glass | F5 | 0.5 day |
| F7 | Connection test endpoint | F5 | 0.5 day |

### Phase G — Frontend (Week 6-8)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| G1 | Login page (email/password + social buttons) | A5 | 2 days |
| G2 | Registration page + email verification | A5 | 1 day |
| G3 | Token management (in-memory access, httpOnly refresh) | A5 | 1 day |
| G4 | MFA challenge page | D6 | 1 day |
| G5 | Security settings page (password, MFA, sessions, OAuth) | All backend | 2 days |
| G6 | SSO admin config page | F5 | 2 days |
| G7 | API key management UI | B3 | 1 day |
| G8 | Protected route wrapper + auto-refresh | G3 | 1 day |

### Phase H — Hardening (Week 8)

| # | Task | Dependencies | Effort |
|---|------|-------------|--------|
| H1 | Brute-force protection: account lockout, IP blocking | B5 | 1 day |
| H2 | Suspicious activity detection rules | A7 | 1 day |
| H3 | Security headers (HSTS, CSP, etc.) | — | 0.5 day |
| H4 | Penetration testing: auth bypass attempts | All | 2 days |
| H5 | Load testing: auth endpoints under traffic | All | 1 day |
| H6 | GDPR: account deletion flow | A4 | 1 day |

---

## Appendix: Auth Event Types

```typescript
enum AuthEvent {
  // Registration
  ACCOUNT_CREATED             = 'account.created',
  ACCOUNT_CREATED_VIA_OAUTH   = 'account.created_via_oauth',
  EMAIL_VERIFICATION_SENT     = 'email.verification_sent',
  EMAIL_VERIFIED              = 'email.verified',

  // Login
  LOGIN_SUCCESS               = 'login.success',
  LOGIN_FAILED                = 'login.failed',
  LOGIN_BLOCKED               = 'login.blocked',

  // Logout
  LOGOUT                      = 'logout',
  SESSION_REVOKED             = 'session.revoked',
  ALL_SESSIONS_REVOKED        = 'session.all_revoked',

  // Password
  PASSWORD_CHANGED            = 'password.changed',
  PASSWORD_RESET_REQUESTED    = 'password.reset_requested',
  PASSWORD_RESET              = 'password.reset',

  // MFA
  MFA_TOTP_ENABLED            = 'mfa.totp_enabled',
  MFA_TOTP_DISABLED           = 'mfa.totp_disabled',
  MFA_WEBAUTHN_REGISTERED     = 'mfa.webauthn_registered',
  MFA_WEBAUTHN_REMOVED        = 'mfa.webauthn_removed',
  MFA_VERIFIED                = 'mfa.verified',
  MFA_FAILED                  = 'mfa.failed',
  RECOVERY_CODE_USED          = 'mfa.recovery_code_used',
  RECOVERY_CODES_REGENERATED  = 'mfa.recovery_codes_regenerated',

  // OAuth
  OAUTH_ACCOUNT_LINKED        = 'oauth.account_linked',
  OAUTH_ACCOUNT_UNLINKED      = 'oauth.account_unlinked',

  // SSO
  SSO_LOGIN_SUCCESS           = 'sso.login_success',
  SSO_LOGIN_FAILED            = 'sso.login_failed',
  SSO_CONFIG_UPDATED          = 'sso.config_updated',
  SSO_ENFORCEMENT_ENABLED     = 'sso.enforcement_enabled',

  // API Key
  API_KEY_CREATED             = 'api_key.created',
  API_KEY_REVOKED             = 'api_key.revoked',
  API_KEY_USED                = 'api_key.used',

  // Security
  ACCOUNT_LOCKED              = 'account.locked',
  ACCOUNT_UNLOCKED            = 'account.unlocked',
  ACCOUNT_SUSPENDED           = 'account.suspended',
  ACCOUNT_DELETION_REQUESTED  = 'account.deletion_requested',
  ACCOUNT_HARD_DELETED        = 'account.hard_deleted',
  REFRESH_TOKEN_REUSE         = 'token.refresh_reuse_detected',
  SUSPICIOUS_ACTIVITY         = 'security.suspicious_activity',
}
```

---

> **Next Steps**: Review this plan alongside Module 1 (Multi-Tenancy), then proceed with Phase A implementation. The existing `RequestTokenGuard` will be replaced by the composite `AuthGuard` in Phase A6.
