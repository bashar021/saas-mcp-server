# Multi-Tenancy Module 4 — Tenant Provisioning & Lifecycle Management

## Execution amendment — 2026-10-26

### Dependency scope revision — 2026-10-31

Lifecycle code depends on the durable outbox/worker contract (B30.3), tenant ownership contract (B20.4), current permission evaluator/route boundary (B22.1/B22.2), audit writer (B22.3), catalogue/quota inputs as used, and the generic email transport only for notifications. Auth-specific email integration (B30.6/B13.3), global B20.6 completion, and all future-domain audit coverage are not prerequisites for the lifecycle state machine. The lifecycle slice owns tenant transaction, authorization, audit and model-policy checks for its own rows. See [modules.md](modules.md).

- **Plan ID / stage:** LIFE / E; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** TENANT, RBAC, JOBS, EMAIL, QUOTA. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own org lifecycle, invitations, transfer and offboarding workflows.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Create pending organization and owner in one transaction using AUTH enums; provisioning advances status idempotently. Billing cannot overwrite an unrelated security suspension.
- **Acceptance gate:** Repeated provisioning/invitation acceptance creates one result; owner transfer cannot remove the last owner; suspension blocks runtime and queued work.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress (2026-11-01). Platform-admin suspension recovery and durable lifecycle event emission are implemented; owner self-service recovery and downstream delivery verification remain open.
> **Last updated**: 2026-10-26
> **Scope**: Organization creation, onboarding, member management, plan changes, suspension, deletion, and the full tenant lifecycle state machine  
> **Depends on**: TENANT, RBAC, JOBS, EMAIL, QUOTA; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Redis · BullMQ · Resend/AWS SES · Handlebars · nanoid · argon2

## B40.4 implementation update — 2026-11-01

- Added a platform-admin/MFA-gated recovery action to reactivate a suspended organization after ordinary sessions were revoked. It accepts only a bounded reason code, updates the tenant row under its tenant transaction, writes tenant and platform audit records, and emits the existing durable `tenant.reactivated` event.
- Recovery never resurrects a deactivated/deleted organization or restores revoked sessions/API keys; owners must authenticate again after reactivation.
- Lifecycle state changes already emit `tenant.*` outbox events; the registered wildcard webhook consumer forwards only subscribed allowlisted events. Separate operational delivery verification and owner recovery UX remain open.

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Tenant Lifecycle State Machine](#2-tenant-lifecycle-state-machine)
3. [Organization Creation — The Provisioning Pipeline](#3-organization-creation--the-provisioning-pipeline)
4. [Sign-Up Flow — User + Organization in One Transaction](#4-sign-up-flow--user--organization-in-one-transaction)
5. [Slug Generation & Validation](#5-slug-generation--validation)
6. [Post-Provisioning Setup — Seeding Default Resources](#6-post-provisioning-setup--seeding-default-resources)
7. [Invitation System — Complete Implementation](#7-invitation-system--complete-implementation)
8. [Invitation Token Security](#8-invitation-token-security)
9. [Invitation Acceptance Flow](#9-invitation-acceptance-flow)
10. [Member Management — CRUD + Role Changes](#10-member-management--crud--role-changes)
11. [Member Removal & Ownership Transfer](#11-member-removal--ownership-transfer)
12. [Plan Changes — Upgrade & Downgrade](#12-plan-changes--upgrade--downgrade)
13. [Organization Settings — Tenant Configuration](#13-organization-settings--tenant-configuration)
14. [Organization Suspension](#14-organization-suspension)
15. [Organization Reactivation](#15-organization-reactivation)
16. [Organization Deletion — Soft & Hard](#16-organization-deletion--soft--hard)
17. [Organization Data Export (GDPR Article 20)](#17-organization-data-export-gdpr-article-20)
18. [Multi-Organization Users — Org Switching](#18-multi-organization-users--org-switching)
19. [Platform Admin Operations](#19-platform-admin-operations)
20. [Webhook Events — Tenant Lifecycle](#20-webhook-events--tenant-lifecycle)
21. [Email Templates — Transactional Emails](#21-email-templates--transactional-emails)
22. [Background Jobs — BullMQ Queues](#22-background-jobs--bullmq-queues)
23. [API Endpoints — Complete Route Map](#23-api-endpoints--complete-route-map)
24. [Prisma Schema Additions](#24-prisma-schema-additions)
25. [NestJS Module Architecture](#25-nestjs-module-architecture)
26. [Testing Strategy](#26-testing-strategy)
27. [Security Considerations](#27-security-considerations)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Lifecycle Problem

```
Without this module, there is no way to:

├─ CREATE an organization (sign up)
├─ INVITE team members
├─ CHANGE someone's role
├─ UPGRADE or DOWNGRADE a plan
├─ SUSPEND a misbehaving tenant
├─ DELETE a tenant (and all their data)
├─ SWITCH between organizations (multi-org users)
├─ EXPORT data (GDPR compliance)
└─ Any administrative operation on tenants

This module provides EVERY operation in the tenant lifecycle:
from the moment someone signs up to the moment their data is purged.
```

### How Industry Leaders Handle Tenant Provisioning

| Company | Sign-Up | Invitations | Plan Changes | Deletion |
|---------|---------|-------------|-------------|----------|
| **Slack** | Create workspace + first user atomically | Email invite with token, 30-day expiry | Self-serve upgrade, admin-only downgrade | Workspace deletion by primary owner, 30-day grace |
| **GitHub** | Create org from existing user account | Invite by username or email, role assignment | Upgrade via billing page, immediate | Org transfer or delete, 90-day retention for repos |
| **Stripe** | Account creation via API or dashboard | Team invites with role (admin/developer/analyst) | Plan change prorated, immediate effect | Account deactivation, data retention per legal requirements |
| **Linear** | Create workspace, invite team during onboarding | Email + link invitations, auto-join for domain | Per-seat billing, upgrade/downgrade immediate | Workspace deletion with data export option |
| **Us** | Create org + first user as OWNER, slug auto-generated | Email invitation with secure token, role assignment, 7-day expiry | Plan change via admin UI, enforced by feature gates | Soft delete → 30-day grace → hard purge with data export |

---

## 2. Tenant Lifecycle State Machine

### States

```
┌─────────────────────────────────────────────────────────────────────┐
│  ORGANIZATION LIFECYCLE STATE MACHINE                                │
│                                                                     │
│  ┌───────────┐     ┌───────────┐     ┌───────────┐                 │
│  │           │     │           │     │           │                 │
│  │ CREATING  │────▸│  ACTIVE   │────▸│ SUSPENDED │                 │
│  │           │     │           │     │           │                 │
│  └───────────┘     └─────┬─────┘     └─────┬─────┘                 │
│       │                  │                  │                       │
│       │ provisioning     │ owner deletes    │ admin reactivates     │
│       │ failed           │ OR auto-purge    │ OR owner deletes      │
│       ▼                  ▼                  │                       │
│  ┌───────────┐     ┌───────────┐            │                       │
│  │  FAILED   │     │  DELETED  │◂───────────┘                       │
│  │ (cleanup) │     │ (soft)    │                                    │
│  └───────────┘     └─────┬─────┘                                    │
│                          │ 30-day grace expires                     │
│                          ▼                                          │
│                    ┌───────────┐                                    │
│                    │  PURGED   │                                    │
│                    │ (hard)    │                                    │
│                    └───────────┘                                    │
│                                                                     │
│  TRANSITIONS:                                                       │
│  CREATING → ACTIVE:     Provisioning succeeded                      │
│  CREATING → FAILED:     Provisioning error (cleanup triggered)      │
│  ACTIVE → SUSPENDED:    Admin action or payment failure             │
│  ACTIVE → DELETED:      Owner requests deletion                     │
│  SUSPENDED → ACTIVE:    Platform admin or payment resolved          │
│  SUSPENDED → DELETED:   Owner/admin requests deletion               │
│  DELETED → ACTIVE:      Owner reactivates within 30-day grace       │
│  DELETED → PURGED:      Scheduled job after 30 days (irreversible)  │
└─────────────────────────────────────────────────────────────────────┘
```

### State Effects on System Behavior

```
STATE: ACTIVE
├─ All API access: ✅ Full access
├─ Tool execution: ✅ Allowed
├─ Member invitations: ✅ Allowed
├─ Billing: ✅ Active subscription
└─ Data: ✅ Fully accessible

STATE: SUSPENDED
├─ All API access: ⚠️ Read-only (RLS WITH CHECK blocks writes)
├─ Tool execution: ❌ Blocked (MCP runtime checks org status)
├─ Member invitations: ❌ Blocked
├─ Billing: ⚠️ Subscription paused
├─ Data: ✅ Readable (for data export)
├─ Login: ✅ Allowed (to see suspension notice)
└─ Banner: "Your organization is suspended. Contact support."

STATE: DELETED (soft)
├─ All API access: ❌ Returns 404 "Organization not found"
├─ Tool execution: ❌ Blocked
├─ Member invitations: ❌ Blocked
├─ Billing: ❌ Cancelled
├─ Data: ⏸️ Still in database (30-day grace period)
├─ Login: ❌ Org context rejected
├─ Reactivation: ✅ OWNER can reactivate within 30 days
│  (via special reactivation endpoint with email verification)
└─ Export: ✅ Data export available during grace period

STATE: PURGED (hard delete)
├─ All data: ❌ Permanently deleted
├─ Reactivation: ❌ Impossible
├─ Audit logs: ⏸️ Retained 90 days post-purge (compliance)
└─ Irreversible. No recovery.
```

---

## 3. Organization Creation — The Provisioning Pipeline

### Pipeline Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│  PROVISIONING PIPELINE — "Organization Factory"                     │
│                                                                    │
│  INPUT: { orgName, ownerEmail, ownerName, ownerPassword, plan? }   │
│                                                                    │
│  Step 1: VALIDATE                                                  │
│  ├─ Validate org name (2-50 chars, no special chars)               │
│  ├─ Validate email (RFC 5321, disposable email check)              │
│  ├─ Validate password (min 8 chars, strength check)                │
│  ├─ Generate slug from orgName (slugify + uniqueness check)        │
│  └─ Time: < 50ms                                                  │
│                                                                    │
│  Step 2: TRANSACT (single DB transaction)                          │
│  ├─ Create User (if not exists — may already have account)         │
│  ├─ Create Organization (status: CREATING)                         │
│  ├─ Create Membership (role: OWNER)                                │
│  ├─ Create default settings (JSON)                                 │
│  └─ Time: < 100ms                                                 │
│                                                                    │
│  Step 3: PROVISION (async background jobs)                         │
│  ├─ Seed default resources (privacy rules, etc.)                   │
│  ├─ Set up billing (create Stripe customer)                        │
│  ├─ Send welcome email                                             │
│  ├─ Create audit log entry                                         │
│  └─ Time: 1-5 seconds                                             │
│                                                                    │
│  Step 4: ACTIVATE                                                  │
│  ├─ Update org status: CREATING → ACTIVE                           │
│  ├─ Emit event: org.activated                                      │
│  └─ Time: < 10ms                                                  │
│                                                                    │
│  TOTAL: < 200ms for the API response (Steps 1-2 are synchronous)  │
│  Steps 3-4 run in background. User sees their org immediately.     │
│                                                                    │
│  ERROR HANDLING:                                                   │
│  ├─ Step 2 fails (DB error): Transaction rolls back. No partial state.
│  ├─ Step 3 fails (email/billing): Org is CREATING. Retry via queue. │
│  │  After 3 retries: mark org FAILED, notify user, clean up.       │
│  └─ Idempotent: retry-safe at every step (idempotency keys).      │
└────────────────────────────────────────────────────────────────────┘
```

### Implementation

```typescript
// src/organizations/services/org-provisioning.service.ts

@Injectable()
export class OrgProvisioningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly slugService: SlugService,
    private readonly passwordService: PasswordService,
    private readonly provisionQueue: InjectQueue('org-provision'),
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async createOrganization(dto: CreateOrganizationDto): Promise<ProvisioningResult> {
    // ─── Step 1: Validate ───
    const slug = await this.slugService.generate(dto.orgName);

    // ─── Step 2: Transact ───
    const result = await this.prisma.db.$transaction(async (tx) => {
      // Create or find user
      let user = await tx.user.findUnique({ where: { email: dto.ownerEmail } });

      if (user) {
        // User exists — verify they don't already own too many orgs
        const orgCount = await tx.membership.count({
          where: { userId: user.id, role: 'OWNER' },
        });
        if (orgCount >= 5) {
          throw new ConflictException('Maximum of 5 owned organizations reached.');
        }
      } else {
        // New user
        const passwordHash = await this.passwordService.hash(dto.ownerPassword);
        user = await tx.user.create({
          data: {
            email: dto.ownerEmail,
            passwordHash,
            name: dto.ownerName,
            status: 'ACTIVE',
          },
        });
      }

      // Create organization
      const org = await tx.organization.create({
        data: {
          name: dto.orgName,
          slug,
          plan: dto.plan ?? 'FREE',
          status: 'ACTIVE', // Skip CREATING for simplicity in MVP
          settings: JSON.stringify(defaultOrgSettings()),
        },
      });

      // Create OWNER membership
      const membership = await tx.membership.create({
        data: {
          userId: user.id,
          organizationId: org.id,
          role: 'OWNER',
          acceptedAt: new Date(),
        },
      });

      return { user, org, membership };
    });

    // ─── Step 3: Background provisioning ───
    await this.provisionQueue.add('provision', {
      organizationId: result.org.id,
      ownerId: result.user.id,
    }, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    });

    // ─── Emit event ───
    this.eventEmitter.emit('org.created', {
      organizationId: result.org.id,
      ownerId: result.user.id,
      plan: result.org.plan,
      slug: result.org.slug,
    });

    return {
      organization: result.org,
      user: result.user,
      membership: result.membership,
    };
  }
}
```

### Default Organization Settings

```typescript
// src/organizations/constants/default-settings.ts

export function defaultOrgSettings(): OrgSettings {
  return {
    // ─── Security ───
    security: {
      mfaRequired: false,            // require MFA for all members
      sessionTimeout: 7 * 24 * 60,   // 7 days in minutes
      ipAllowlist: [],                // empty = allow all
      apiKeyMaxAge: 365,              // days until API key expires
      passwordPolicy: {
        minLength: 8,
        requireUppercase: true,
        requireNumber: true,
        requireSpecial: false,
      },
    },
    // ─── Notifications ───
    notifications: {
      emailOnMemberJoin: true,
      emailOnMemberLeave: true,
      emailOnToolPublish: false,
      emailOnSecurityAlert: true,
    },
    // ─── Defaults ───
    defaults: {
      memberRole: 'MEMBER',          // default role for new invitations
      toolVisibility: 'PRIVATE',     // or 'ORG_WIDE'
      auditRetentionDays: 90,
    },
    // ─── Branding (future) ───
    branding: {
      logoUrl: null,
      primaryColor: null,
      displayName: null,
    },
  };
}

interface OrgSettings {
  security: {
    mfaRequired: boolean;
    sessionTimeout: number;
    ipAllowlist: string[];
    apiKeyMaxAge: number;
    passwordPolicy: {
      minLength: number;
      requireUppercase: boolean;
      requireNumber: boolean;
      requireSpecial: boolean;
    };
  };
  notifications: {
    emailOnMemberJoin: boolean;
    emailOnMemberLeave: boolean;
    emailOnToolPublish: boolean;
    emailOnSecurityAlert: boolean;
  };
  defaults: {
    memberRole: string;
    toolVisibility: string;
    auditRetentionDays: number;
  };
  branding: {
    logoUrl: string | null;
    primaryColor: string | null;
    displayName: string | null;
  };
}
```

---

## 4. Sign-Up Flow — User + Organization in One Transaction

### Flow Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│  FRONTEND SIGN-UP FORM                                               │
│                                                                      │
│  ┌─────────────────────────────────┐                                │
│  │ Your name:    [Bashar Alam    ] │                                │
│  │ Email:        [bashar@co.in   ] │                                │
│  │ Password:     [••••••••       ] │                                │
│  │ Org name:     [Acme Corp      ] │                                │
│  │ [Create Organization]           │                                │
│  └─────────────────────────────────┘                                │
│                                                                      │
│  POST /auth/register                                                 │
│  {                                                                   │
│    "name": "Bashar Alam",                                           │
│    "email": "bashar@co.in",                                         │
│    "password": "SecureP@ss123",                                     │
│    "organizationName": "Acme Corp"                                   │
│  }                                                                   │
│                                                                      │
│  ─── BACKEND ───                                                    │
│                                                                      │
│  1. Validate all inputs                                              │
│  2. Check: does user with this email already exist?                  │
│     YES → Return error "Email already registered. Please log in."    │
│     NO  → Continue                                                   │
│  3. BEGIN TRANSACTION                                                │
│     a. Create User (email, passwordHash, name, status: ACTIVE)       │
│     b. Generate slug: "acme-corp"                                    │
│     c. Create Organization (name, slug, plan: FREE, status: ACTIVE)  │
│     d. Create Membership (userId, orgId, role: OWNER, acceptedAt)    │
│  4. COMMIT                                                           │
│  5. Issue JWT: { sub: userId, orgId, role: OWNER }                   │
│  6. Set refresh token cookie                                         │
│  7. Enqueue: welcome email, provisioning tasks                       │
│                                                                      │
│  RESPONSE: 201                                                       │
│  {                                                                   │
│    "user": { "id": "...", "email": "bashar@co.in", "name": "..." }, │
│    "organization": { "id": "...", "slug": "acme-corp", "plan": "FREE" },
│    "accessToken": "eyJ...",                                          │
│    "expiresIn": 900                                                  │
│  }                                                                   │
│                                                                      │
│  The user is IMMEDIATELY logged in with their new org context.       │
│  No email verification required for initial access (verify later).   │
└──────────────────────────────────────────────────────────────────────┘
```

### Registration Controller

```typescript
// src/auth/controllers/auth.controller.ts

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly orgProvisioningService: OrgProvisioningService,
    private readonly tokenService: TokenService,
  ) {}

  @Post('register')
  @Public() // No auth required for registration
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 5 registrations/min per IP
  async register(
    @Body() dto: RegisterDto,
    @Res({ passthrough: true }) response: Response,
    @Ip() ip: string,
    @Headers('user-agent') userAgent: string,
  ): Promise<RegisterResponse> {
    // Existing user check
    const existing = await this.authService.findUserByEmail(dto.email);
    if (existing) {
      throw new ConflictException(
        'An account with this email already exists. Please sign in.',
      );
    }

    // Create org + user + membership
    const { user, organization, membership } = await this.orgProvisioningService
      .createOrganization({
        ownerEmail: dto.email,
        ownerName: dto.name,
        ownerPassword: dto.password,
        orgName: dto.organizationName,
      });

    // Issue tokens
    const { accessToken, refreshToken, expiresIn } = await this.tokenService
      .issueTokenPair({
        userId: user.id,
        organizationId: organization.id,
        orgSlug: organization.slug,
        role: membership.role,
        ip,
        userAgent,
      });

    // Set refresh token as httpOnly cookie
    response.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/auth/refresh',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    });

    return {
      user: { id: user.id, email: user.email, name: user.name },
      organization: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        plan: organization.plan,
      },
      accessToken,
      expiresIn,
    };
  }
}
```

### DTO Validation

```typescript
// src/auth/dto/register.dto.ts

import { IsEmail, IsString, MinLength, MaxLength, Matches } from 'class-validator';

export class RegisterDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsEmail()
  @MaxLength(255)
  email: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password: string;

  @IsString()
  @MinLength(2)
  @MaxLength(50)
  @Matches(/^[a-zA-Z0-9\s\-_.]+$/, {
    message: 'Organization name can only contain letters, numbers, spaces, hyphens, underscores, and dots',
  })
  organizationName: string;
}
```

---

## 5. Slug Generation & Validation

### Slug Rules

```
SLUG PURPOSE: URL-safe, human-readable identifier for the organization.
Used in: subdomains (acme-corp.app.com), API paths (/orgs/acme-corp), JWT claims.

RULES:
├─ Lowercase alphanumeric + hyphens only
├─ 2-50 characters
├─ No leading/trailing hyphens
├─ No consecutive hyphens
├─ Unique across ALL organizations (even deleted ones, to prevent confusion)
├─ Cannot be a reserved word

GENERATION FROM ORG NAME:
├─ "Acme Corp" → "acme-corp"
├─ "My App 2.0" → "my-app-20"
├─ "Über Ünternehmen" → "uber-unternehmen"
├─ "acme-corp" (taken) → "acme-corp-7k3x"

RESERVED SLUGS (cannot be used):
├─ admin, api, app, auth, billing, dashboard, docs, health,
│  help, login, logout, metrics, platform, register, settings,
│  signup, status, support, system, www
└─ Prevents collision with platform routes
```

### Implementation

```typescript
// src/organizations/services/slug.service.ts

import slugify from 'slugify';
import { nanoid } from 'nanoid';

const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'auth', 'billing', 'dashboard', 'docs',
  'health', 'help', 'login', 'logout', 'metrics', 'platform',
  'register', 'settings', 'signup', 'status', 'support', 'system', 'www',
]);

@Injectable()
export class SlugService {
  constructor(private readonly prisma: PrismaService) {}

  async generate(orgName: string): Promise<string> {
    // Step 1: Slugify the name
    let slug = slugify(orgName, {
      lower: true,
      strict: true,    // remove special characters
      trim: true,
    });

    // Step 2: Enforce length limits
    slug = slug.substring(0, 40); // leave room for suffix

    // Step 3: Check reserved words
    if (RESERVED_SLUGS.has(slug)) {
      slug = `${slug}-${nanoid(4).toLowerCase()}`;
    }

    // Step 4: Check uniqueness (including deleted orgs)
    const exists = await this.prisma.db.organization.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (exists) {
      // Append random suffix
      slug = `${slug}-${nanoid(4).toLowerCase()}`;

      // Double-check the suffixed version
      const existsAgain = await this.prisma.db.organization.findUnique({
        where: { slug },
        select: { id: true },
      });

      if (existsAgain) {
        // Extremely unlikely. Use longer suffix.
        slug = `${slug.substring(0, 36)}-${nanoid(8).toLowerCase()}`;
      }
    }

    return slug;
  }

  validate(slug: string): string[] {
    const errors: string[] = [];

    if (slug.length < 2) errors.push('Slug must be at least 2 characters');
    if (slug.length > 50) errors.push('Slug must be at most 50 characters');
    if (!/^[a-z0-9]/.test(slug)) errors.push('Slug must start with a letter or number');
    if (!/[a-z0-9]$/.test(slug)) errors.push('Slug must end with a letter or number');
    if (/--/.test(slug)) errors.push('Slug cannot contain consecutive hyphens');
    if (!/^[a-z0-9-]+$/.test(slug)) errors.push('Slug can only contain lowercase letters, numbers, and hyphens');
    if (RESERVED_SLUGS.has(slug)) errors.push(`"${slug}" is a reserved name`);

    return errors;
  }
}
```

---

## 6. Post-Provisioning Setup — Seeding Default Resources

### What Gets Seeded

```
When a new organization is created, seed these DEFAULT resources:

1. DEFAULT PRIVACY RULES (organization-scoped, not global)
├─ SSN pattern: \d{3}-\d{2}-\d{4}
├─ Credit card: \d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}
├─ Email: [a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}
├─ Phone: \+?\d{1,3}[-. ]?\(?\d{1,4}\)?[-. ]?\d{1,4}[-. ]?\d{1,9}
├─ API key pattern: (sk_|pk_|api_)[a-zA-Z0-9]{20,}
└─ These are org-level defaults. Users can modify or disable them.

2. DEFAULT API KEY (for getting started quickly)
├─ Name: "Default Key"
├─ Permissions: ["tools:read", "tools:execute"]
├─ Rate limit: 100/min (FREE tier default)
├─ Expiry: 90 days from creation
├─ NOTE: The raw key is shown ONCE in the onboarding response.
│  After that, only the prefix (last 4 chars) is visible.
└─ User can delete and create new keys.

3. AUDIT LOG ENTRY
├─ eventType: "ORG_CREATED"
├─ actorId: owner's userId
├─ metadata: { plan, slug, source: "registration" }
└─ This starts the audit trail from day 1.
```

### Provisioning Job Processor

```typescript
// src/organizations/jobs/org-provision.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('org-provision')
export class OrgProvisionProcessor extends WorkerHost {
  constructor(
    private readonly tenantService: TenantService,
    private readonly privacyRuleSeeder: PrivacyRuleSeeder,
    private readonly apiKeyService: ApiKeyService,
    private readonly emailService: EmailService,
    private readonly auditService: AuditService,
  ) {
    super();
  }

  async process(job: Job<OrgProvisionPayload>): Promise<void> {
    const { organizationId, ownerId } = job.data;

    // Run within the org's tenant context
    await this.tenantService.runForOrg(organizationId, async () => {
      // 1. Seed default privacy rules
      await this.privacyRuleSeeder.seedDefaults(organizationId);

      // 2. Create audit entry
      await this.auditService.log({
        eventType: 'ORG_CREATED',
        actorId: ownerId,
        metadata: { source: 'registration' },
      });
    });

    // 3. Send welcome email (outside tenant context — email is global)
    const owner = await this.prisma.db.user.findUnique({
      where: { id: ownerId },
      select: { email: true, name: true },
    });

    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { name: true, slug: true },
    });

    await this.emailService.send({
      to: owner!.email,
      template: 'welcome',
      data: {
        userName: owner!.name,
        orgName: org!.name,
        orgSlug: org!.slug,
        dashboardUrl: `${process.env.FRONTEND_URL}/orgs/${org!.slug}`,
      },
    });
  }
}

interface OrgProvisionPayload {
  organizationId: string;
  ownerId: string;
}
```

---

## 7. Invitation System — Complete Implementation

### Invitation Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  INVITATION LIFECYCLE                                                │
│                                                                      │
│  1. ADMIN/OWNER creates invitation:                                  │
│     POST /admin/invitations                                          │
│     { "email": "new@user.com", "role": "MEMBER" }                   │
│                                                                      │
│  2. System creates Invitation record:                                │
│     ├─ Generate 32-byte random token                                 │
│     ├─ Store SHA-256 hash of token (never store raw token)           │
│     ├─ Set expiresAt = now + 7 days                                  │
│     ├─ Store email, role, organizationId, invitedBy                  │
│     └─ Send invitation email with raw token in URL                   │
│                                                                      │
│  3. Invitee clicks email link:                                       │
│     https://app.example.com/invitations/accept?token=<raw-token>     │
│                                                                      │
│  4. Frontend sends to API:                                           │
│     POST /auth/invitations/accept                                    │
│     { "token": "<raw-token>", "name": "New User", "password": "..." }
│                                                                      │
│  5. System processes acceptance:                                     │
│     ├─ Hash the provided token                                       │
│     ├─ Find invitation by tokenHash                                  │
│     ├─ Validate: not expired, not already accepted                   │
│     ├─ Create User (if not exists)                                   │
│     ├─ Create Membership (with invitation's role)                    │
│     ├─ Mark invitation as accepted (set acceptedAt)                  │
│     ├─ Issue JWT for the new org                                     │
│     └─ Redirect to dashboard                                        │
│                                                                      │
│  EDGE CASES:                                                         │
│  ├─ Existing user (already has account):                             │
│  │  Skip user creation. Create Membership only.                     │
│  │  Password not required (they already have one).                   │
│  ├─ Already a member of this org:                                    │
│  │  Return 409 "Already a member"                                    │
│  ├─ Expired invitation:                                              │
│  │  Return 410 "Invitation expired. Request a new one."             │
│  ├─ Already accepted:                                                │
│  │  Return 409 "Invitation already accepted."                        │
│  └─ Email mismatch (token used by different email):                  │
│     Only the invited email can accept. Validate email matches.       │
└──────────────────────────────────────────────────────────────────────┘
```

### Invitation Service

```typescript
// src/organizations/services/invitation.service.ts

import { randomBytes, createHash } from 'node:crypto';

@Injectable()
export class InvitationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly membershipService: MembershipService,
  ) {}

  async create(dto: CreateInvitationDto, invitedById: string): Promise<InvitationResult> {
    const orgId = requireOrganizationId(); // from AsyncLocalStorage

    // ─── Validations ───

    // Check: user is not already a member
    const existingMember = await this.prisma.db.membership.findFirst({
      where: {
        user: { email: dto.email },
        organizationId: orgId,
      },
    });
    if (existingMember) {
      throw new ConflictException('This user is already a member of this organization.');
    }

    // Check: no pending invitation for this email
    const pendingInvite = await this.prisma.db.invitation.findFirst({
      where: {
        email: dto.email,
        organizationId: orgId,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (pendingInvite) {
      throw new ConflictException(
        'A pending invitation already exists for this email. ' +
        'Resend it or cancel and create a new one.',
      );
    }

    // Check: plan-based member limit
    const memberCount = await this.prisma.db.membership.count({
      where: { organizationId: orgId },
    });
    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { plan: true, name: true, slug: true },
    });
    const limit = getMemberLimit(org!.plan);
    if (memberCount >= limit) {
      throw new ForbiddenException(
        `Your ${org!.plan} plan allows up to ${limit} members. Upgrade to add more.`,
      );
    }

    // Check: OWNER role can only be assigned by current OWNER
    // (RBAC guard handles this, but double-check)
    if (dto.role === 'OWNER') {
      throw new ForbiddenException('Cannot invite someone as OWNER. Transfer ownership instead.');
    }

    // ─── Create invitation ───
    const rawToken = randomBytes(32).toString('hex'); // 64-char hex string
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    const invitation = await this.prisma.db.invitation.create({
      data: {
        email: dto.email.toLowerCase(),
        organizationId: orgId,
        role: dto.role ?? 'MEMBER',
        invitedBy: invitedById,
        tokenHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
      },
    });

    // ─── Send email ───
    await this.emailService.send({
      to: dto.email,
      template: 'invitation',
      data: {
        orgName: org!.name,
        inviteUrl: `${process.env.FRONTEND_URL}/invitations/accept?token=${rawToken}`,
        expiresIn: '7 days',
        role: dto.role ?? 'MEMBER',
      },
    });

    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
      // NOTE: raw token is NOT returned in API response.
      // It's only sent via email.
    };
  }

  async accept(dto: AcceptInvitationDto): Promise<AcceptResult> {
    const tokenHash = createHash('sha256').update(dto.token).digest('hex');

    const invitation = await this.prisma.db.invitation.findUnique({
      where: { tokenHash },
      include: { organization: { select: { id: true, name: true, slug: true, status: true } } },
    });

    if (!invitation) {
      throw new NotFoundException('Invalid invitation token.');
    }

    if (invitation.acceptedAt) {
      throw new ConflictException('This invitation has already been accepted.');
    }

    if (invitation.expiresAt < new Date()) {
      throw new GoneException('This invitation has expired. Request a new one.');
    }

    if (invitation.organization.status !== 'ACTIVE') {
      throw new ForbiddenException('This organization is no longer active.');
    }

    // ─── Create or find user ───
    let user = await this.prisma.db.user.findUnique({
      where: { email: invitation.email },
    });

    if (!user) {
      // New user — require name and password
      if (!dto.name || !dto.password) {
        throw new BadRequestException('Name and password are required for new users.');
      }

      const passwordHash = await this.passwordService.hash(dto.password);
      user = await this.prisma.db.user.create({
        data: {
          email: invitation.email,
          passwordHash,
          name: dto.name,
          status: 'ACTIVE',
        },
      });
    }

    // ─── Create membership ───
    const membership = await this.prisma.db.membership.create({
      data: {
        userId: user.id,
        organizationId: invitation.organizationId,
        role: invitation.role,
        invitedBy: invitation.invitedBy,
        acceptedAt: new Date(),
      },
    });

    // ─── Mark invitation as accepted ───
    await this.prisma.db.invitation.update({
      where: { id: invitation.id },
      data: { acceptedAt: new Date() },
    });

    return {
      user,
      organization: invitation.organization,
      membership,
    };
  }

  async resend(invitationId: string): Promise<void> {
    const orgId = requireOrganizationId();

    const invitation = await this.prisma.db.invitation.findFirst({
      where: { id: invitationId, organizationId: orgId, acceptedAt: null },
      include: { organization: { select: { name: true } } },
    });

    if (!invitation) {
      throw new NotFoundException('Invitation not found.');
    }

    if (invitation.expiresAt < new Date()) {
      throw new GoneException('This invitation has expired. Create a new one.');
    }

    // Generate new token (invalidates old one)
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    await this.prisma.db.invitation.update({
      where: { id: invitationId },
      data: {
        tokenHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    await this.emailService.send({
      to: invitation.email,
      template: 'invitation',
      data: {
        orgName: invitation.organization.name,
        inviteUrl: `${process.env.FRONTEND_URL}/invitations/accept?token=${rawToken}`,
        expiresIn: '7 days',
        role: invitation.role,
      },
    });
  }

  async revoke(invitationId: string): Promise<void> {
    const orgId = requireOrganizationId();

    const result = await this.prisma.db.invitation.deleteMany({
      where: { id: invitationId, organizationId: orgId, acceptedAt: null },
    });

    if (result.count === 0) {
      throw new NotFoundException('Invitation not found or already accepted.');
    }
  }
}

function getMemberLimit(plan: string): number {
  switch (plan) {
    case 'FREE':       return 3;
    case 'STARTER':    return 10;
    case 'PRO':        return 50;
    case 'ENTERPRISE': return 500;
    default:           return 3;
  }
}
```

---

## 8. Invitation Token Security

### Token Design

```
TOKEN LIFECYCLE:
├─ Generated: 32 bytes of crypto random → 64-char hex string
├─ Stored: SHA-256 hash (not the raw token)
├─ Emailed: raw token embedded in URL
├─ Accepted: raw token sent to API → hashed → looked up by hash
├─ After acceptance: invitation record kept (audit trail) with acceptedAt set
└─ Cleanup: expired unaccepted invitations purged after 30 days

WHY SHA-256 (NOT argon2):
├─ Invitation tokens are HIGH-ENTROPY (256 bits of randomness)
├─ Brute-force is infeasible even with fast SHA-256
├─ Argon2 is for LOW-ENTROPY secrets (passwords) — overkill here
├─ SHA-256 lookup is fast → no performance impact on acceptance
├─ Same approach as password reset tokens, email verification tokens
└─ This is the OWASP-recommended pattern for high-entropy tokens

SECURITY PROPERTIES:
├─ Token is single-use (acceptedAt marks it used)
├─ Token expires in 7 days
├─ Token is transmitted only via email (not in API responses)
├─ Database never stores the raw token
├─ Even a database leak doesn't expose usable tokens
├─ Rate limiting on acceptance endpoint (10 attempts/min)
└─ Failed acceptance attempts are logged
```

---

## 9. Invitation Acceptance Flow

### Frontend Flow

```typescript
// Frontend: /invitations/accept page (React)

function InvitationAcceptPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const [invitation, setInvitation] = useState(null);
  const [isNewUser, setIsNewUser] = useState(false);

  // Step 1: Validate token (pre-check without accepting)
  useEffect(() => {
    fetch(`/api/auth/invitations/preview?token=${token}`)
      .then(res => res.json())
      .then(data => {
        setInvitation(data);        // { orgName, role, email }
        setIsNewUser(!data.hasAccount);
      });
  }, [token]);

  // Step 2: Accept form
  // If existing user: just confirm (no password needed)
  // If new user: collect name + password
  const handleAccept = async (formData) => {
    const response = await fetch('/api/auth/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({
        token,
        name: formData.name,       // only for new users
        password: formData.password, // only for new users
      }),
    });
    // Response includes JWT → redirect to org dashboard
  };

  return (
    <div>
      <h1>Join {invitation?.orgName}</h1>
      <p>You've been invited as <strong>{invitation?.role}</strong></p>
      {isNewUser ? (
        <NewUserForm onSubmit={handleAccept} email={invitation?.email} />
      ) : (
        <ExistingUserConfirm onSubmit={handleAccept} />
      )}
    </div>
  );
}
```

---

## 10. Member Management — CRUD + Role Changes

### Member Operations

```
┌──────────────────────────────────────────────────────────────────────┐
│  MEMBER MANAGEMENT OPERATIONS                                        │
│                                                                      │
│  LIST MEMBERS                                                        │
│  GET /admin/members                                                  │
│  Permission: members:read (MEMBER+ can see the list)                │
│  Returns: [{ userId, email, name, role, joinedAt }]                  │
│                                                                      │
│  CHANGE ROLE                                                         │
│  PATCH /admin/members/:userId/role                                   │
│  Permission: members:manage (ADMIN+ only)                           │
│  Body: { "role": "ADMIN" }                                          │
│  Rules:                                                              │
│  ├─ Cannot change OWNER's role (use ownership transfer instead)      │
│  ├─ Cannot promote to OWNER (use ownership transfer instead)         │
│  ├─ ADMIN can change MEMBER↔VIEWER                                  │
│  ├─ OWNER can change any non-OWNER role                             │
│  └─ Cannot change your own role                                     │
│                                                                      │
│  REMOVE MEMBER                                                       │
│  DELETE /admin/members/:userId                                       │
│  Permission: members:manage (ADMIN+ only)                           │
│  Rules:                                                              │
│  ├─ Cannot remove the OWNER (must transfer ownership first)          │
│  ├─ Cannot remove yourself (use leave org instead)                   │
│  ├─ ADMIN can remove MEMBER and VIEWER                              │
│  ├─ OWNER can remove anyone except themselves                        │
│  └─ Removing a member invalidates their sessions for this org       │
│                                                                      │
│  LEAVE ORGANIZATION                                                  │
│  POST /admin/members/me/leave                                       │
│  Permission: any member                                              │
│  Rules:                                                              │
│  ├─ OWNER cannot leave (must transfer ownership first or delete org) │
│  ├─ If last non-OWNER member: allowed (only OWNER remains)          │
│  └─ Invalidates all sessions for this org                           │
└──────────────────────────────────────────────────────────────────────┘
```

### Membership Service

```typescript
// src/organizations/services/membership.service.ts

@Injectable()
export class MembershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessionService: SessionService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async listMembers(): Promise<MemberListItem[]> {
    const members = await this.prisma.db.membership.findMany({
      include: {
        user: { select: { id: true, email: true, name: true, avatarUrl: true, lastLoginAt: true } },
      },
      orderBy: [
        { role: 'asc' }, // OWNER first, then ADMIN, MEMBER, VIEWER
        { createdAt: 'asc' },
      ],
    });

    return members.map(m => ({
      userId: m.user.id,
      email: m.user.email,
      name: m.user.name,
      avatarUrl: m.user.avatarUrl,
      role: m.role,
      joinedAt: m.acceptedAt ?? m.createdAt,
      lastLoginAt: m.user.lastLoginAt,
    }));
  }

  async changeRole(
    targetUserId: string,
    newRole: MemberRole,
    actorId: string,
  ): Promise<void> {
    const orgId = requireOrganizationId();

    // Find target membership
    const target = await this.prisma.db.membership.findUnique({
      where: { userId_organizationId: { userId: targetUserId, organizationId: orgId } },
    });

    if (!target) {
      throw new NotFoundException('Member not found in this organization.');
    }

    // Business rules
    if (target.role === 'OWNER') {
      throw new ForbiddenException('Cannot change the OWNER\'s role. Use ownership transfer.');
    }
    if (newRole === 'OWNER') {
      throw new ForbiddenException('Cannot promote to OWNER. Use ownership transfer.');
    }
    if (targetUserId === actorId) {
      throw new ForbiddenException('Cannot change your own role.');
    }

    // Update role
    await this.prisma.db.membership.update({
      where: { userId_organizationId: { userId: targetUserId, organizationId: orgId } },
      data: { role: newRole },
    });

    // Invalidate target's sessions (they'll get a new JWT with updated role)
    await this.sessionService.invalidateForUser(targetUserId, orgId);

    this.eventEmitter.emit('member.role_changed', {
      organizationId: orgId,
      userId: targetUserId,
      oldRole: target.role,
      newRole,
      changedBy: actorId,
    });
  }

  async removeMember(targetUserId: string, actorId: string): Promise<void> {
    const orgId = requireOrganizationId();

    const target = await this.prisma.db.membership.findUnique({
      where: { userId_organizationId: { userId: targetUserId, organizationId: orgId } },
    });

    if (!target) {
      throw new NotFoundException('Member not found.');
    }

    if (target.role === 'OWNER') {
      throw new ForbiddenException('Cannot remove the OWNER. Transfer ownership first.');
    }

    if (targetUserId === actorId) {
      throw new ForbiddenException('Cannot remove yourself. Use the leave endpoint.');
    }

    await this.prisma.db.membership.delete({
      where: { userId_organizationId: { userId: targetUserId, organizationId: orgId } },
    });

    await this.sessionService.invalidateForUser(targetUserId, orgId);

    this.eventEmitter.emit('member.removed', {
      organizationId: orgId,
      userId: targetUserId,
      removedBy: actorId,
    });
  }

  async leaveOrganization(userId: string): Promise<void> {
    const orgId = requireOrganizationId();

    const membership = await this.prisma.db.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId: orgId } },
    });

    if (!membership) {
      throw new NotFoundException('Not a member of this organization.');
    }

    if (membership.role === 'OWNER') {
      throw new ForbiddenException(
        'Organization owners cannot leave. Transfer ownership first, or delete the organization.',
      );
    }

    await this.prisma.db.membership.delete({
      where: { userId_organizationId: { userId, organizationId: orgId } },
    });

    await this.sessionService.invalidateForUser(userId, orgId);

    this.eventEmitter.emit('member.left', {
      organizationId: orgId,
      userId,
    });
  }
}
```

---

## 11. Member Removal & Ownership Transfer

### Ownership Transfer

```
OWNERSHIP TRANSFER — the most sensitive operation in the system.

RULES:
├─ Only the current OWNER can transfer ownership
├─ Target must be an existing member of the org
├─ Target must have MFA enabled (if org requires MFA)
├─ OWNER must confirm with their password (re-authentication)
├─ After transfer: old OWNER becomes ADMIN (not removed)
├─ Transfer is ATOMIC (single transaction)
└─ Audit log captures: who transferred to whom, when
```

```typescript
// src/organizations/services/ownership.service.ts

@Injectable()
export class OwnershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly sessionService: SessionService,
  ) {}

  async transferOwnership(
    dto: TransferOwnershipDto,
    currentOwnerId: string,
  ): Promise<void> {
    const orgId = requireOrganizationId();

    // Re-authenticate current owner
    const owner = await this.prisma.db.user.findUnique({
      where: { id: currentOwnerId },
    });

    const passwordValid = await this.passwordService.verify(
      dto.currentPassword,
      owner!.passwordHash,
    );

    if (!passwordValid) {
      throw new UnauthorizedException('Invalid password.');
    }

    // Verify target is a member
    const targetMembership = await this.prisma.db.membership.findUnique({
      where: {
        userId_organizationId: {
          userId: dto.newOwnerId,
          organizationId: orgId,
        },
      },
    });

    if (!targetMembership) {
      throw new NotFoundException('Target user is not a member of this organization.');
    }

    if (dto.newOwnerId === currentOwnerId) {
      throw new BadRequestException('Cannot transfer ownership to yourself.');
    }

    // Atomic transfer
    await this.prisma.db.$transaction([
      // Demote current owner to ADMIN
      this.prisma.db.membership.update({
        where: {
          userId_organizationId: { userId: currentOwnerId, organizationId: orgId },
        },
        data: { role: 'ADMIN' },
      }),
      // Promote target to OWNER
      this.prisma.db.membership.update({
        where: {
          userId_organizationId: { userId: dto.newOwnerId, organizationId: orgId },
        },
        data: { role: 'OWNER' },
      }),
    ]);

    // Invalidate all sessions for both users (they get new JWTs with updated roles)
    await this.sessionService.invalidateForUser(currentOwnerId, orgId);
    await this.sessionService.invalidateForUser(dto.newOwnerId, orgId);
  }
}
```

---

## 12. Plan Changes — Upgrade & Downgrade

### Plan Tier Matrix

```
┌──────────────┬─────────┬──────────┬──────────┬──────────────┐
│  Limit       │ FREE    │ STARTER  │ PRO      │ ENTERPRISE   │
├──────────────┼─────────┼──────────┼──────────┼──────────────┤
│ Members      │ 3       │ 10       │ 50       │ 500          │
│ Tools        │ 5       │ 25       │ 100      │ Unlimited    │
│ API keys     │ 1       │ 5        │ 20       │ Unlimited    │
│ Tool calls/m │ 100     │ 1,000    │ 10,000   │ Custom       │
│ Audit days   │ 7       │ 30       │ 90       │ 365          │
│ SSO          │ ❌      │ ❌       │ ✅       │ ✅           │
│ MFA          │ Optional│ Optional │ Optional │ Required     │
│ IP allowlist │ ❌      │ ❌       │ ✅       │ ✅           │
│ Webhook      │ ❌      │ ✅       │ ✅       │ ✅           │
│ Support      │ Community│ Email   │ Priority │ Dedicated    │
│ Price/month  │ $0      │ $29     │ $99      │ Custom       │
└──────────────┴─────────┴──────────┴──────────┴──────────────┘
```

### Plan Change Service

```typescript
// src/organizations/services/plan.service.ts

@Injectable()
export class PlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async changePlan(newPlan: OrgPlan): Promise<PlanChangeResult> {
    const orgId = requireOrganizationId();

    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { plan: true, slug: true },
    });

    if (org!.plan === newPlan) {
      throw new BadRequestException('Already on this plan.');
    }

    // ─── Downgrade checks ───
    if (isPlanDowngrade(org!.plan, newPlan)) {
      const violations = await this.checkDowngradeViolations(orgId, newPlan);
      if (violations.length > 0) {
        throw new ForbiddenException({
          message: 'Cannot downgrade: your usage exceeds the target plan limits.',
          violations,
        });
      }
    }

    // ─── Update plan ───
    await this.prisma.db.organization.update({
      where: { id: orgId },
      data: { plan: newPlan },
    });

    // Clear cached org settings in Redis
    await this.redis.del(`org:${orgId}`);

    this.eventEmitter.emit('org.plan_changed', {
      organizationId: orgId,
      oldPlan: org!.plan,
      newPlan,
    });

    return { oldPlan: org!.plan, newPlan };
  }

  private async checkDowngradeViolations(
    orgId: string,
    targetPlan: OrgPlan,
  ): Promise<PlanViolation[]> {
    const violations: PlanViolation[] = [];
    const limits = getPlanLimits(targetPlan);

    // Check member count
    const memberCount = await this.prisma.db.membership.count({
      where: { organizationId: orgId },
    });
    if (memberCount > limits.maxMembers) {
      violations.push({
        resource: 'members',
        current: memberCount,
        limit: limits.maxMembers,
        action: `Remove ${memberCount - limits.maxMembers} members before downgrading.`,
      });
    }

    // Check tool count
    const toolCount = await this.prisma.db.mcpTool.count();
    if (toolCount > limits.maxTools) {
      violations.push({
        resource: 'tools',
        current: toolCount,
        limit: limits.maxTools,
        action: `Delete ${toolCount - limits.maxTools} tools before downgrading.`,
      });
    }

    // Check API key count
    const keyCount = await this.prisma.db.apiKey.count();
    if (keyCount > limits.maxApiKeys) {
      violations.push({
        resource: 'api_keys',
        current: keyCount,
        limit: limits.maxApiKeys,
        action: `Delete ${keyCount - limits.maxApiKeys} API keys before downgrading.`,
      });
    }

    return violations;
  }
}

function getPlanLimits(plan: OrgPlan): PlanLimits {
  const LIMITS: Record<string, PlanLimits> = {
    FREE:       { maxMembers: 3, maxTools: 5, maxApiKeys: 1, maxCallsPerMin: 100, auditRetentionDays: 7 },
    STARTER:    { maxMembers: 10, maxTools: 25, maxApiKeys: 5, maxCallsPerMin: 1000, auditRetentionDays: 30 },
    PRO:        { maxMembers: 50, maxTools: 100, maxApiKeys: 20, maxCallsPerMin: 10000, auditRetentionDays: 90 },
    ENTERPRISE: { maxMembers: 500, maxTools: Infinity, maxApiKeys: Infinity, maxCallsPerMin: 100000, auditRetentionDays: 365 },
  };
  return LIMITS[plan] ?? LIMITS.FREE;
}

interface PlanLimits {
  maxMembers: number;
  maxTools: number;
  maxApiKeys: number;
  maxCallsPerMin: number;
  auditRetentionDays: number;
}
```

---

## 13. Organization Settings — Tenant Configuration

### Settings Update Service

```typescript
// src/organizations/services/org-settings.service.ts

@Injectable()
export class OrgSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getSettings(): Promise<OrgSettings> {
    const orgId = requireOrganizationId();
    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { settings: true },
    });
    return JSON.parse(org!.settings as string);
  }

  async updateSettings(patch: Partial<OrgSettings>): Promise<OrgSettings> {
    const orgId = requireOrganizationId();

    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { settings: true, plan: true },
    });

    const current = JSON.parse(org!.settings as string) as OrgSettings;

    // Plan-based feature gates
    if (patch.security?.ipAllowlist && !['PRO', 'ENTERPRISE'].includes(org!.plan)) {
      throw new ForbiddenException('IP allowlist requires PRO plan or higher.');
    }
    if (patch.security?.mfaRequired && org!.plan !== 'ENTERPRISE') {
      // Allow setting MFA requirement on any plan, but only ENTERPRISE enforces it
    }

    // Deep merge the patch
    const updated = deepMerge(current, patch);

    await this.prisma.db.organization.update({
      where: { id: orgId },
      data: { settings: JSON.stringify(updated) },
    });

    // Invalidate cache
    await this.redis.del(`org:${orgId}`);
    await this.redis.del(`org-settings:${orgId}`);

    return updated;
  }
}

function deepMerge(target: any, source: any): any {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      result[key] = deepMerge(result[key] ?? {}, source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}
```

---

## 14. Organization Suspension

### Suspension Triggers

```
AUTOMATIC SUSPENSION:
├─ Payment failure: Stripe webhook → subscription.past_due → suspend
├─ Plan limit exceeded: 30 days over limit with no upgrade → suspend
├─ Abuse detection: rate limit violations, ToS violations → suspend
└─ Implementation: background job checks conditions daily

MANUAL SUSPENSION:
├─ Platform admin action: POST /platform/orgs/:id/suspend
├─ Reason required (stored in audit log)
└─ Notification email sent to OWNER and all ADMINs
```

### Suspension Service

```typescript
// src/organizations/services/org-lifecycle.service.ts

@Injectable()
export class OrgLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessionService: SessionService,
    private readonly emailService: EmailService,
    private readonly redis: RedisService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async suspend(orgId: string, reason: string, suspendedBy: string): Promise<void> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: orgId },
      select: { status: true, name: true, slug: true },
    });

    if (!org) throw new NotFoundException('Organization not found.');
    if (org.status !== 'ACTIVE') {
      throw new ConflictException(`Cannot suspend: org is ${org.status}.`);
    }

    // Update status
    await this.prisma.db.organization.update({
      where: { id: orgId },
      data: { status: 'SUSPENDED' },
    });

    // Invalidate all sessions for this org
    await this.sessionService.invalidateForOrg(orgId);

    // Clear caches
    await this.redis.del(`org:${orgId}`);

    // Notify OWNER and ADMINs
    const admins = await this.prisma.db.membership.findMany({
      where: { organizationId: orgId, role: { in: ['OWNER', 'ADMIN'] } },
      include: { user: { select: { email: true, name: true } } },
    });

    for (const admin of admins) {
      await this.emailService.send({
        to: admin.user.email,
        template: 'org-suspended',
        data: {
          userName: admin.user.name,
          orgName: org.name,
          reason,
          supportUrl: `${process.env.FRONTEND_URL}/support`,
        },
      });
    }

    this.eventEmitter.emit('org.suspended', { organizationId: orgId, reason, suspendedBy });
  }
}
```

---

## 15. Organization Reactivation

### Reactivation Flows

```
FROM SUSPENDED → ACTIVE:
├─ Trigger: platform admin or payment resolved
├─ Process:
│   1. Verify suspension reason is resolved
│   2. Update status: SUSPENDED → ACTIVE
│   3. Clear session cache (users get new JWTs on login)
│   4. Notify OWNER + ADMINs via email
│   5. Emit event: org.reactivated
└─ All data is immediately accessible again

FROM DELETED (soft) → ACTIVE:
├─ Trigger: OWNER requests reactivation within 30-day grace period
├─ Process:
│   1. OWNER must verify via email (magic link sent to OWNER's email)
│   2. Update status: DELETED → ACTIVE
│   3. Restore billing subscription
│   4. Notify all members via email
│   5. Emit event: org.reactivated
└─ All data was preserved during grace period
```

```typescript
async reactivate(orgId: string, reactivatedBy: string): Promise<void> {
  const org = await this.prisma.db.organization.findUnique({
    where: { id: orgId },
    select: { status: true },
  });

  if (!org) throw new NotFoundException('Organization not found.');
  if (org.status === 'ACTIVE') {
    throw new ConflictException('Organization is already active.');
  }
  if (org.status !== 'SUSPENDED' && org.status !== 'DELETED') {
    throw new ConflictException(`Cannot reactivate: org is ${org.status}.`);
  }

  await this.prisma.db.organization.update({
    where: { id: orgId },
    data: { status: 'ACTIVE' },
  });

  await this.redis.del(`org:${orgId}`);

  this.eventEmitter.emit('org.reactivated', { organizationId: orgId, reactivatedBy });
}
```

---

## 16. Organization Deletion — Soft & Hard

### Soft Delete (User-Initiated)

```typescript
async softDelete(orgId: string, deletedBy: string, password: string): Promise<void> {
  // Re-authenticate (password confirmation required)
  const user = await this.prisma.db.user.findUnique({ where: { id: deletedBy } });
  const valid = await this.passwordService.verify(password, user!.passwordHash);
  if (!valid) throw new UnauthorizedException('Invalid password.');

  // Verify caller is OWNER
  const membership = await this.prisma.db.membership.findUnique({
    where: { userId_organizationId: { userId: deletedBy, organizationId: orgId } },
  });
  if (membership?.role !== 'OWNER') {
    throw new ForbiddenException('Only the organization OWNER can delete the organization.');
  }

  await this.prisma.db.organization.update({
    where: { id: orgId },
    data: { status: 'DELETED' },
  });

  // Invalidate all sessions
  await this.sessionService.invalidateForOrg(orgId);
  await this.redis.del(`org:${orgId}`);

  // Notify all members
  const members = await this.prisma.db.membership.findMany({
    where: { organizationId: orgId },
    include: { user: { select: { email: true, name: true } } },
  });

  for (const member of members) {
    await this.emailService.send({
      to: member.user.email,
      template: 'org-deleted',
      data: {
        userName: member.user.name,
        orgName: org.name,
        gracePeriodDays: 30,
        reactivateUrl: `${process.env.FRONTEND_URL}/orgs/reactivate?id=${orgId}`,
      },
    });
  }

  // Schedule hard delete after 30 days
  await this.purgeQueue.add('hard-delete', { organizationId: orgId }, {
    delay: 30 * 24 * 60 * 60 * 1000, // 30 days
  });

  this.eventEmitter.emit('org.deleted', { organizationId: orgId, deletedBy });
}
```

### Hard Delete (Scheduled Job)

```typescript
// src/organizations/jobs/org-purge.processor.ts

@Processor('org-purge')
export class OrgPurgeProcessor extends WorkerHost {
  async process(job: Job<{ organizationId: string }>): Promise<void> {
    const { organizationId } = job.data;

    // Re-check: org might have been reactivated during grace period
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { status: true },
    });

    if (!org || org.status !== 'DELETED') {
      // Org was reactivated or already purged. Skip.
      return;
    }

    // Export data for compliance before deletion
    await this.tenantExportService.exportForCompliance(organizationId);

    // Hard delete — cascade SQL from Module 2 Section 15
    await this.prisma.db.$executeRaw`SET LOCAL ROLE mcp_platform_admin`;

    await this.prisma.db.$transaction(async (tx) => {
      // Delete in FK-safe order (Module 2 Section 15)
      await tx.$executeRaw`DELETE FROM privacy_allowed_fields WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM privacy_policies WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM privacy_rules WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM tool_access_policies WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`UPDATE tool_audit_events SET tool_id = NULL WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM tool_publications WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM mcp_tool_versions WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM mcp_tools WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM backend_services WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM api_keys WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM sessions WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM invitations WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM memberships WHERE organization_id = ${organizationId}::uuid`;
      await tx.$executeRaw`DELETE FROM organizations WHERE id = ${organizationId}::uuid`;
    });

    await this.prisma.db.$executeRaw`RESET ROLE`;

    // Audit log for deletion is retained separately (90 days)
  }
}
```

---

## 17. Organization Data Export (GDPR Article 20)

### Export Service

```typescript
// src/organizations/services/data-export.service.ts

@Injectable()
export class DataExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantService: TenantService,
    private readonly exportQueue: InjectQueue('data-export'),
  ) {}

  async requestExport(requestedBy: string): Promise<{ jobId: string }> {
    const orgId = requireOrganizationId();

    const job = await this.exportQueue.add('export', {
      organizationId: orgId,
      requestedBy,
      format: 'json',
    }, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    });

    return { jobId: job.id! };
  }

  async processExport(payload: ExportPayload): Promise<string> {
    const { organizationId, requestedBy } = payload;

    return this.tenantService.runForOrg(organizationId, async () => {
      const data: TenantExport = {
        metadata: {
          format: 'mcp-platform-export-v1',
          exportedAt: new Date().toISOString(),
          organizationId,
          requestedBy,
        },
        organization: await this.prisma.db.organization.findUnique({
          where: { id: organizationId },
          select: { id: true, name: true, slug: true, plan: true, createdAt: true },
        }),
        members: await this.prisma.db.membership.findMany({
          include: { user: { select: { email: true, name: true } } },
        }),
        tools: await this.prisma.db.mcpTool.findMany({
          include: {
            versions: true,
            publication: true,
            accessPolicies: true,
            privacyPolicy: { include: { allowedFields: true } },
          },
        }),
        services: await this.prisma.db.backendService.findMany({
          select: { id: true, key: true, name: true, status: true, createdAt: true },
          // EXCLUDE: baseUrl, authMode (credentials)
        }),
        privacyRules: await this.prisma.db.privacyRule.findMany(),
        auditEvents: await this.prisma.db.toolAuditEvent.findMany({
          where: { createdAt: { gte: ninetyDaysAgo() } },
          orderBy: { createdAt: 'desc' },
          take: 100000, // cap at 100K events
        }),
      };

      // Store export (S3 or local file system)
      const exportPath = `exports/${organizationId}/${Date.now()}.json`;
      await this.storageService.putObject(
        exportPath,
        JSON.stringify(data, null, 2),
        'application/json',
      );

      // Generate signed download URL (24-hour expiry)
      const downloadUrl = await this.storageService.getSignedUrl(exportPath, 86400);

      // Notify requester
      const requester = await this.prisma.db.user.findUnique({
        where: { id: requestedBy },
        select: { email: true, name: true },
      });

      await this.emailService.send({
        to: requester!.email,
        template: 'data-export-ready',
        data: {
          userName: requester!.name,
          downloadUrl,
          expiresIn: '24 hours',
        },
      });

      return downloadUrl;
    });
  }
}
```

---

## 18. Multi-Organization Users — Org Switching

### Switching Flow

```
┌──────────────────────────────────────────────────────────────────────┐
│  ORG SWITCHING                                                       │
│                                                                      │
│  A user can be a member of MULTIPLE organizations.                  │
│  The JWT contains the CURRENT org context.                           │
│  Switching orgs = issuing a NEW JWT for the target org.              │
│                                                                      │
│  FLOW:                                                               │
│  1. User clicks org switcher in UI                                   │
│  2. Frontend calls: GET /auth/organizations                          │
│     Returns: [{ id, name, slug, role, plan }] for user's orgs       │
│  3. User selects target org                                          │
│  4. Frontend calls: POST /auth/organizations/:orgId/switch            │
│  5. Backend:                                                         │
│     a. Verify user has membership in target org                      │
│     b. Verify target org is ACTIVE                                   │
│     c. Create new session for (userId, orgId)                        │
│     d. Issue new JWT: { sub: userId, orgId: newOrg, role: newRole }  │
│     e. Set new refresh token cookie                                  │
│  6. Frontend: replace token, reload dashboard                        │
│                                                                      │
│  IMPORTANT: The OLD org's JWT is still valid until it expires.        │
│  But the frontend discards it. The refresh token is replaced.        │
│  Old sessions for the previous org are NOT invalidated               │
│  (user may switch back).                                             │
└──────────────────────────────────────────────────────────────────────┘
```

```typescript
// src/auth/services/org-switch.service.ts

@Injectable()
export class OrgSwitchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
  ) {}

  async listUserOrganizations(userId: string): Promise<UserOrgListItem[]> {
    const memberships = await this.prisma.db.membership.findMany({
      where: { userId },
      include: {
        organization: {
          select: { id: true, name: true, slug: true, plan: true, status: true },
        },
      },
    });

    return memberships
      .filter(m => m.organization.status === 'ACTIVE')
      .map(m => ({
        id: m.organization.id,
        name: m.organization.name,
        slug: m.organization.slug,
        plan: m.organization.plan,
        role: m.role,
      }));
  }

  async switchOrg(
    userId: string,
    targetOrgId: string,
    ip: string,
    userAgent: string,
  ): Promise<SwitchResult> {
    const membership = await this.prisma.db.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId: targetOrgId } },
      include: {
        organization: { select: { id: true, slug: true, status: true, plan: true } },
      },
    });

    if (!membership) {
      throw new ForbiddenException('You are not a member of this organization.');
    }

    if (membership.organization.status !== 'ACTIVE') {
      throw new ForbiddenException('This organization is not active.');
    }

    const { accessToken, refreshToken, expiresIn } = await this.tokenService
      .issueTokenPair({
        userId,
        organizationId: membership.organization.id,
        orgSlug: membership.organization.slug,
        role: membership.role,
        ip,
        userAgent,
      });

    return { accessToken, refreshToken, expiresIn, organization: membership.organization };
  }
}
```

---

## 19. Platform Admin Operations

### Platform Admin API

```
PLATFORM ADMIN ENDPOINTS (separate route prefix, superadmin role required):

GET    /platform/orgs           → List all orgs (paginated, filterable)
GET    /platform/orgs/:id       → Get org details (members, usage, plan)
POST   /platform/orgs/:id/suspend   → Suspend org
POST   /platform/orgs/:id/reactivate → Reactivate org
POST   /platform/orgs/:id/change-plan → Force plan change
DELETE /platform/orgs/:id       → Force hard delete (bypasses grace period)
GET    /platform/stats          → System-wide stats (total orgs, users, tools)
```

```typescript
// src/platform/controllers/platform-orgs.controller.ts

@Controller('platform/orgs')
@UseGuards(AuthGuard, PlatformAdminGuard)
export class PlatformOrgsController {
  constructor(
    private readonly orgLifecycle: OrgLifecycleService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  async listOrgs(
    @Query() query: ListOrgsQueryDto,
  ): Promise<PaginatedResponse<OrgListItem>> {
    // Platform admin bypasses tenant scoping
    const [orgs, total] = await Promise.all([
      this.prisma.db.organization.findMany({
        where: {
          ...(query.status && { status: query.status }),
          ...(query.plan && { plan: query.plan }),
          ...(query.search && {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { slug: { contains: query.search, mode: 'insensitive' } },
            ],
          }),
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit ?? 25,
        skip: query.offset ?? 0,
        include: {
          _count: { select: { memberships: true } },
        },
      }),
      this.prisma.db.organization.count(),
    ]);

    return { data: orgs, total, limit: query.limit ?? 25, offset: query.offset ?? 0 };
  }

  @Post(':id/suspend')
  async suspendOrg(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SuspendOrgDto,
    @CurrentUser() admin: JwtPayload,
  ): Promise<void> {
    await this.orgLifecycle.suspend(id, dto.reason, admin.sub);
  }

  @Post(':id/reactivate')
  async reactivateOrg(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin: JwtPayload,
  ): Promise<void> {
    await this.orgLifecycle.reactivate(id, admin.sub);
  }
}
```

---

## 20. Webhook Events — Tenant Lifecycle

### Event Catalog

```
EVENTS EMITTED DURING LIFECYCLE:

org.created         → { organizationId, ownerId, plan, slug }
org.activated       → { organizationId }
org.plan_changed    → { organizationId, oldPlan, newPlan }
org.settings_updated → { organizationId, changedFields }
org.suspended       → { organizationId, reason, suspendedBy }
org.reactivated     → { organizationId, reactivatedBy }
org.deleted         → { organizationId, deletedBy }
org.purged          → { organizationId }

member.invited      → { organizationId, email, role, invitedBy }
member.joined       → { organizationId, userId, role }
member.role_changed → { organizationId, userId, oldRole, newRole, changedBy }
member.removed      → { organizationId, userId, removedBy }
member.left         → { organizationId, userId }
owner.transferred   → { organizationId, fromUserId, toUserId }

CONSUMPTION:
├─ Internal: AuditService listens to ALL events → creates audit log entries
├─ Internal: BillingService listens to plan_changed → updates Stripe
├─ Internal: NotificationService listens → sends emails per org settings
├─ External: WebhookService (future) → delivers to customer webhook URLs
└─ Pattern: NestJS EventEmitter2 (in-process, synchronous + async listeners)
```

### Event Listener — Audit Trail

```typescript
// src/audit/listeners/lifecycle-audit.listener.ts

@Injectable()
export class LifecycleAuditListener {
  constructor(private readonly auditService: AuditService) {}

  @OnEvent('org.*')
  async handleOrgEvent(event: any): Promise<void> {
    await this.auditService.log({
      eventType: event.constructor?.name ?? 'ORG_EVENT',
      organizationId: event.organizationId,
      actorId: event.ownerId ?? event.deletedBy ?? event.suspendedBy ?? event.reactivatedBy,
      metadata: event,
    });
  }

  @OnEvent('member.*')
  async handleMemberEvent(event: any): Promise<void> {
    await this.auditService.log({
      eventType: event.constructor?.name ?? 'MEMBER_EVENT',
      organizationId: event.organizationId,
      actorId: event.changedBy ?? event.removedBy ?? event.invitedBy ?? event.userId,
      metadata: event,
    });
  }
}
```

---

## 21. Email Templates — Transactional Emails

### Template List

| Template | Trigger | Recipient | Subject |
|----------|---------|-----------|---------|
| `welcome` | Org created | Owner | "Welcome to {orgName}" |
| `invitation` | Member invited | Invitee | "You've been invited to join {orgName}" |
| `invitation-accepted` | Invitation accepted | Inviter | "{name} joined {orgName}" |
| `member-removed` | Member removed | Removed user | "You've been removed from {orgName}" |
| `org-suspended` | Org suspended | Owner + Admins | "Action required: {orgName} has been suspended" |
| `org-deleted` | Org soft deleted | All members | "{orgName} has been scheduled for deletion" |
| `org-reactivated` | Org reactivated | All members | "{orgName} has been reactivated" |
| `data-export-ready` | Export completed | Requester | "Your data export is ready" |
| `plan-upgraded` | Plan changed up | Owner | "Your plan has been upgraded to {plan}" |
| `ownership-transferred` | Ownership moved | Both parties | "Ownership of {orgName} has been transferred" |

### Email Service

```typescript
// src/common/email/email.service.ts

import { Resend } from 'resend';
import Handlebars from 'handlebars';

@Injectable()
export class EmailService {
  private readonly resend: Resend;
  private readonly templates: Map<string, HandlebarsTemplateDelegate>;

  constructor() {
    this.resend = new Resend(process.env.RESEND_API_KEY);
    this.templates = this.loadTemplates();
  }

  async send(options: SendEmailOptions): Promise<void> {
    const template = this.templates.get(options.template);
    if (!template) throw new Error(`Email template "${options.template}" not found`);

    const html = template(options.data);

    await this.resend.emails.send({
      from: process.env.EMAIL_FROM ?? 'MCP Platform <noreply@mcpplatform.com>',
      to: options.to,
      subject: this.getSubject(options.template, options.data),
      html,
    });
  }

  private getSubject(template: string, data: any): string {
    const subjects: Record<string, string> = {
      welcome: `Welcome to ${data.orgName}`,
      invitation: `You've been invited to join ${data.orgName}`,
      'org-suspended': `Action required: ${data.orgName} has been suspended`,
      'org-deleted': `${data.orgName} has been scheduled for deletion`,
      'data-export-ready': 'Your data export is ready',
    };
    return subjects[template] ?? 'MCP Platform Notification';
  }

  private loadTemplates(): Map<string, HandlebarsTemplateDelegate> {
    const templates = new Map<string, HandlebarsTemplateDelegate>();
    // Templates loaded from src/common/email/templates/*.hbs
    // Compiled once at startup with Handlebars.compile()
    return templates;
  }
}

interface SendEmailOptions {
  to: string;
  template: string;
  data: Record<string, any>;
}
```

---

## 22. Background Jobs — BullMQ Queues

### Queue Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│  BULLMQ QUEUE ARCHITECTURE                                           │
│                                                                      │
│  Queue: org-provision                                                │
│  ├─ Job: provision (seed defaults, send welcome email)               │
│  ├─ Attempts: 3 (exponential backoff: 2s, 4s, 8s)                  │
│  └─ Concurrency: 5                                                  │
│                                                                      │
│  Queue: org-purge                                                    │
│  ├─ Job: hard-delete (cascade delete after 30-day grace)             │
│  ├─ Delay: 30 days                                                  │
│  ├─ Attempts: 3                                                      │
│  └─ Concurrency: 1 (serial — heavy operation)                       │
│                                                                      │
│  Queue: data-export                                                  │
│  ├─ Job: export (full tenant data export to S3)                      │
│  ├─ Attempts: 3                                                      │
│  └─ Concurrency: 2 (I/O heavy)                                      │
│                                                                      │
│  Queue: email                                                        │
│  ├─ Job: send (send transactional email via Resend)                  │
│  ├─ Attempts: 5 (email delivery can be flaky)                       │
│  ├─ Backoff: exponential (1s → 2s → 4s → 8s → 16s)                │
│  └─ Concurrency: 10                                                 │
│                                                                      │
│  CONNECTION: All queues share a single Redis connection              │
│  ├─ REDIS_URL from environment                                       │
│  ├─ Same Redis instance used for caching and sessions                │
│  └─ BullMQ prefix: "bull:" (to namespace keys)                      │
└──────────────────────────────────────────────────────────────────────┘
```

### NestJS BullMQ Setup

```typescript
// src/app.module.ts — queue registration

import { BullModule } from '@nestjs/bullmq';

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: process.env.REDIS_HOST ?? 'localhost',
        port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
      },
      defaultJobOptions: {
        removeOnComplete: 1000, // keep last 1000 completed jobs
        removeOnFail: 5000,     // keep last 5000 failed jobs
      },
    }),
    BullModule.registerQueue(
      { name: 'org-provision' },
      { name: 'org-purge' },
      { name: 'data-export' },
      { name: 'email' },
    ),
    // ... other modules
  ],
})
```

---

## 23. API Endpoints — Complete Route Map

### Public Endpoints (No Auth)

| Method | Path | Handler | Description |
|--------|------|---------|-------------|
| POST | `/auth/register` | AuthController.register | Create user + org |
| POST | `/auth/invitations/accept` | InvitationController.accept | Accept invitation |
| GET | `/auth/invitations/preview` | InvitationController.preview | Preview invitation (validate token) |

### Authenticated Endpoints

| Method | Path | Role | Handler | Description |
|--------|------|------|---------|-------------|
| GET | `/auth/organizations` | Any | OrgSwitchController.list | List user's orgs |
| POST | `/auth/organizations/:id/switch` | Any | OrgSwitchController.switch | Switch org context |
| GET | `/admin/org` | VIEWER+ | OrgController.getCurrent | Get current org details |
| PATCH | `/admin/org` | ADMIN+ | OrgController.update | Update org name |
| PATCH | `/admin/org/settings` | ADMIN+ | OrgSettingsController.update | Update org settings |
| DELETE | `/admin/org` | OWNER | OrgController.delete | Soft delete org |
| POST | `/admin/org/reactivate` | OWNER | OrgController.reactivate | Reactivate deleted org |
| GET | `/admin/org/export` | OWNER | DataExportController.request | Request data export |
| GET | `/admin/members` | MEMBER+ | MemberController.list | List members |
| PATCH | `/admin/members/:userId/role` | ADMIN+ | MemberController.changeRole | Change member role |
| DELETE | `/admin/members/:userId` | ADMIN+ | MemberController.remove | Remove member |
| POST | `/admin/members/me/leave` | Any | MemberController.leave | Leave org |
| POST | `/admin/ownership/transfer` | OWNER | OwnershipController.transfer | Transfer ownership |
| GET | `/admin/invitations` | ADMIN+ | InvitationController.list | List pending invitations |
| POST | `/admin/invitations` | ADMIN+ | InvitationController.create | Create invitation |
| POST | `/admin/invitations/:id/resend` | ADMIN+ | InvitationController.resend | Resend invitation |
| DELETE | `/admin/invitations/:id` | ADMIN+ | InvitationController.revoke | Revoke invitation |
| POST | `/admin/plan/change` | OWNER | PlanController.change | Change plan |

### Platform Admin Endpoints

| Method | Path | Role | Handler | Description |
|--------|------|------|---------|-------------|
| GET | `/platform/orgs` | PLATFORM_ADMIN | PlatformOrgsController.list | List all orgs |
| GET | `/platform/orgs/:id` | PLATFORM_ADMIN | PlatformOrgsController.get | Get org detail |
| POST | `/platform/orgs/:id/suspend` | PLATFORM_ADMIN | PlatformOrgsController.suspend | Suspend org |
| POST | `/platform/orgs/:id/reactivate` | PLATFORM_ADMIN | PlatformOrgsController.reactivate | Reactivate org |
| POST | `/platform/orgs/:id/change-plan` | PLATFORM_ADMIN | PlatformOrgsController.changePlan | Force plan change |
| DELETE | `/platform/orgs/:id` | PLATFORM_ADMIN | PlatformOrgsController.hardDelete | Force delete |
| GET | `/platform/stats` | PLATFORM_ADMIN | PlatformStatsController.get | System-wide stats |

---

## 24. Prisma Schema Additions

### New Enums and Model Updates

```prisma
// These models were defined in Auth Module 1.
// This section shows the COMPLETE models with all fields needed
// for the provisioning and lifecycle features in this module.

enum OrgPlan {
  FREE
  STARTER
  PRO
  ENTERPRISE
}

enum OrgStatus {
  ACTIVE
  SUSPENDED
  DELETED
}

enum UserStatus {
  ACTIVE
  SUSPENDED
  DELETED
}

enum MemberRole {
  OWNER
  ADMIN
  MEMBER
  VIEWER
}

model Organization {
  id        String    @id @default(uuid()) @db.Uuid
  name      String
  slug      String    @unique
  plan      OrgPlan   @default(FREE)
  status    OrgStatus @default(ACTIVE)
  settings  Json      @default("{}")
  createdAt DateTime  @default(now()) @map("created_at")
  updatedAt DateTime  @updatedAt @map("updated_at")

  memberships      Membership[]
  invitations      Invitation[]
  apiKeys          ApiKey[]
  sessions         Session[]
  backendServices  BackendService[]
  mcpTools         McpTool[]
  privacyRules     PrivacyRule[]
  auditEvents      ToolAuditEvent[]

  @@index([slug])
  @@index([status])
  @@map("organizations")
}

model User {
  id           String     @id @default(uuid()) @db.Uuid
  email        String     @unique
  passwordHash String     @map("password_hash")
  name         String?
  avatarUrl    String?    @map("avatar_url")
  status       UserStatus @default(ACTIVE)
  lastLoginAt  DateTime?  @map("last_login_at")
  createdAt    DateTime   @default(now()) @map("created_at")
  updatedAt    DateTime   @updatedAt @map("updated_at")

  memberships  Membership[]
  sessions     Session[]

  @@index([email])
  @@map("users")
}

model Membership {
  id             String     @id @default(uuid()) @db.Uuid
  userId         String     @map("user_id") @db.Uuid
  organizationId String     @map("organization_id") @db.Uuid
  role           MemberRole @default(MEMBER)
  invitedBy      String?    @map("invited_by") @db.Uuid
  acceptedAt     DateTime?  @map("accepted_at")
  createdAt      DateTime   @default(now()) @map("created_at")

  user         User         @relation(fields: [userId], references: [id])
  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([userId, organizationId])
  @@index([organizationId])
  @@map("memberships")
}

model Invitation {
  id             String     @id @default(uuid()) @db.Uuid
  email          String
  organizationId String     @map("organization_id") @db.Uuid
  role           MemberRole @default(MEMBER)
  invitedBy      String     @map("invited_by") @db.Uuid
  tokenHash      String     @unique @map("token_hash")
  expiresAt      DateTime   @map("expires_at")
  acceptedAt     DateTime?  @map("accepted_at")
  createdAt      DateTime   @default(now()) @map("created_at")

  organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@index([email, organizationId])
  @@index([expiresAt])
  @@map("invitations")
}
```

---

## 25. NestJS Module Architecture

### Module Structure

```
src/organizations/
├── organizations.module.ts
├── controllers/
│   ├── org.controller.ts              # CRUD on current org
│   ├── org-settings.controller.ts     # Settings management
│   ├── member.controller.ts           # Member CRUD + roles
│   ├── invitation.controller.ts       # Invitation CRUD
│   ├── ownership.controller.ts        # Ownership transfer
│   ├── plan.controller.ts             # Plan changes
│   └── data-export.controller.ts      # Data export
├── services/
│   ├── org-provisioning.service.ts    # Create org pipeline
│   ├── org-lifecycle.service.ts       # Suspend/reactivate/delete
│   ├── org-settings.service.ts        # Settings read/update
│   ├── membership.service.ts          # Members CRUD
│   ├── invitation.service.ts          # Invitation CRUD + acceptance
│   ├── ownership.service.ts           # Ownership transfer
│   ├── plan.service.ts                # Plan changes + limit checks
│   ├── slug.service.ts                # Slug generation/validation
│   └── data-export.service.ts         # Data export
├── jobs/
│   ├── org-provision.processor.ts     # BullMQ: seed defaults
│   ├── org-purge.processor.ts         # BullMQ: hard delete after grace
│   └── data-export.processor.ts       # BullMQ: export to storage
├── dto/
│   ├── create-organization.dto.ts
│   ├── update-organization.dto.ts
│   ├── create-invitation.dto.ts
│   ├── accept-invitation.dto.ts
│   ├── change-role.dto.ts
│   ├── transfer-ownership.dto.ts
│   ├── change-plan.dto.ts
│   └── update-settings.dto.ts
├── constants/
│   ├── default-settings.ts
│   ├── plan-limits.ts
│   └── reserved-slugs.ts
├── guards/
│   └── org-status.guard.ts            # Blocks writes for SUSPENDED orgs
└── listeners/
    └── lifecycle-audit.listener.ts     # Event → audit log
```

### Module Registration

```typescript
// src/organizations/organizations.module.ts

@Module({
  imports: [
    BullModule.registerQueue(
      { name: 'org-provision' },
      { name: 'org-purge' },
      { name: 'data-export' },
    ),
    DatabaseModule,
    TenantModule,
    AuthModule,
    EmailModule,
  ],
  controllers: [
    OrgController,
    OrgSettingsController,
    MemberController,
    InvitationController,
    OwnershipController,
    PlanController,
    DataExportController,
  ],
  providers: [
    OrgProvisioningService,
    OrgLifecycleService,
    OrgSettingsService,
    MembershipService,
    InvitationService,
    OwnershipService,
    PlanService,
    SlugService,
    DataExportService,
    OrgProvisionProcessor,
    OrgPurgeProcessor,
    DataExportProcessor,
    LifecycleAuditListener,
  ],
  exports: [
    OrgProvisioningService,
    MembershipService,
    PlanService,
  ],
})
export class OrganizationsModule {}
```

---

## 26. Testing Strategy

### Test Categories

```
UNIT TESTS (~30 tests):
├─ SlugService: generation, validation, reserved words, collision handling
├─ PlanService: limits, downgrade violations, upgrade paths
├─ InvitationService: token hashing, expiry, duplicate detection
├─ MembershipService: role change rules, OWNER restrictions
├─ OrgLifecycleService: state transitions, invalid transitions

INTEGRATION TESTS (~25 tests):
├─ Registration: create user + org + membership atomically
├─ Registration: existing email returns 409
├─ Invitation: create → email → accept → membership created
├─ Invitation: expired token returns 410
├─ Invitation: existing member returns 409
├─ Member management: list, change role, remove
├─ OWNER cannot be removed
├─ Ownership transfer: atomic role swap
├─ Plan change: upgrade succeeds, downgrade with violations fails
├─ Soft delete → grace period → hard purge
├─ Reactivation during grace period
├─ Org switching: list user's orgs, switch issues new JWT

E2E TESTS (~15 tests):
├─ Full sign-up → first tool → invite member → member logs in
├─ Plan upgrade → increased limits → create more tools
├─ Suspension → read-only → reactivation → full access
├─ Delete → 404 responses → reactivate → access restored
├─ Data export → download → verify content
```

---

## 27. Security Considerations

```
SECURITY CHECKLIST:

□ Registration rate limited (5/min per IP)
□ Invitation token is high-entropy (256 bits) and hashed (SHA-256)
□ Invitation token is single-use (acceptedAt marks consumption)
□ Invitation expires after 7 days
□ Password re-required for: org deletion, ownership transfer
□ OWNER role cannot be assigned via invitation (only transfer)
□ OWNER cannot be removed (must transfer first)
□ Cannot change your own role (prevents privilege escalation)
□ Plan limits enforced on invite creation (not just at login)
□ Slug cannot be a reserved platform route name
□ Email addresses normalized to lowercase before storage
□ Organization deletion has 30-day grace period (prevents accidents)
□ Hard delete requires re-check of status (idempotent)
□ Data export excludes credentials (baseUrl, authMode omitted)
□ Session invalidation on: role change, member removal, org suspension
□ Disposable email detection on registration (optional, via library)
□ Org switcher only shows ACTIVE orgs (SUSPENDED shown with notice)
□ Platform admin operations require separate PLATFORM_ADMIN role
□ All lifecycle events create audit log entries
□ Background jobs run with tenant context (runForOrg)
```

---

## 28. Observability & Metrics

### Key Metrics

```
COUNTERS:
├─ org_created_total (by plan)
├─ org_deleted_total (by plan, soft vs hard)
├─ org_suspended_total (by reason)
├─ invitation_created_total
├─ invitation_accepted_total
├─ invitation_expired_total
├─ member_joined_total
├─ member_removed_total
├─ plan_change_total (by from_plan, to_plan)

GAUGES:
├─ orgs_active_total (by plan)
├─ orgs_suspended_total
├─ orgs_deleted_grace_period
├─ members_per_org (histogram/percentile)
├─ invitations_pending_total

HISTOGRAMS:
├─ org_provisioning_duration_seconds
├─ invitation_acceptance_duration_seconds
├─ data_export_duration_seconds
├─ hard_delete_duration_seconds
```

---

## 29. Execution Order

### Phase P1 — Core Org CRUD (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma migration: Organization, User, Membership models | 2h | — |
| P1.2 | SlugService (generate, validate, reserved list) | 1.5h | — |
| P1.3 | OrgProvisioningService (create org + user + membership) | 3h | P1.1, P1.2 |
| P1.4 | RegisterDto + validation | 1h | — |
| P1.5 | AuthController.register endpoint | 2h | P1.3, P1.4 |
| P1.6 | Default org settings (constants + types) | 1h | — |
| P1.7 | OrgSettingsService (read, update, plan gates) | 2h | P1.6 |
| P1.8 | OrgController + OrgSettingsController | 1.5h | P1.3, P1.7 |
| P1.9 | Unit tests: slug, provisioning, settings | 3h | P1.2-P1.7 |

### Phase P2 — Invitations (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | Prisma migration: Invitation model | 0.5h | P1.1 |
| P2.2 | InvitationService (create, accept, resend, revoke) | 4h | P2.1 |
| P2.3 | Invitation token security (SHA-256, expiry) | 1h | P2.2 |
| P2.4 | InvitationController (all endpoints) | 2h | P2.2 |
| P2.5 | Email service (Resend SDK, Handlebars templates) | 3h | — |
| P2.6 | Invitation + welcome email templates | 2h | P2.5 |
| P2.7 | Integration tests: full invitation flow | 3h | P2.2-P2.4 |

### Phase P3 — Member Management (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | MembershipService (list, changeRole, remove, leave) | 3h | P1.1 |
| P3.2 | OwnershipService (transfer with password confirmation) | 2h | P3.1 |
| P3.3 | MemberController + OwnershipController | 2h | P3.1, P3.2 |
| P3.4 | Session invalidation on role change / removal | 1.5h | P3.1 |
| P3.5 | Unit + integration tests: member management | 3h | P3.1-P3.3 |

### Phase P4 — Lifecycle & Plans (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | PlanService (change, limits, downgrade validation) | 2h | P1.1 |
| P4.2 | PlanController endpoint | 1h | P4.1 |
| P4.3 | OrgLifecycleService (suspend, reactivate, softDelete) | 3h | P1.1 |
| P4.4 | OrgStatusGuard (block writes for SUSPENDED orgs) | 1.5h | P4.3 |
| P4.5 | OrgSwitchService (list orgs, switch context) | 2h | P1.1 |
| P4.6 | OrgSwitchController endpoint | 1h | P4.5 |
| P4.7 | Integration tests: plan changes, suspension, switching | 3h | P4.1-P4.6 |

### Phase P5 — Background Jobs & Cleanup (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | BullMQ setup (Redis connection, queues) | 1.5h | — |
| P5.2 | OrgProvisionProcessor (seed defaults, welcome email) | 2h | P1.3, P2.5 |
| P5.3 | OrgPurgeProcessor (hard delete after grace period) | 2.5h | P4.3 |
| P5.4 | DataExportService + DataExportProcessor | 3h | P1.1 |
| P5.5 | DataExportController endpoint | 1h | P5.4 |
| P5.6 | LifecycleAuditListener (event → audit log) | 1.5h | P4.3 |
| P5.7 | Expired invitation cleanup job (daily) | 1h | P2.1 |

### Phase P6 — Platform Admin & Hardening (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P6.1 | PlatformOrgsController (list, suspend, reactivate) | 2h | P4.3 |
| P6.2 | PlatformAdminGuard (separate from RBAC) | 1h | — |
| P6.3 | PlatformStatsController (system-wide metrics) | 1.5h | — |
| P6.4 | Email templates: all 10 lifecycle templates | 3h | P2.5 |
| P6.5 | E2E tests: full lifecycle journey | 4h | All |
| P6.6 | Prometheus metrics integration | 1.5h | — |

### Total Estimated Effort: ~82 hours (~10.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/bullmq` | `^10.x` | Job queue for async provisioning | Install |
| `bullmq` | `^5.x` | BullMQ engine (Redis-backed queue) | Install |
| `resend` | `^4.x` | Transactional email delivery (or AWS SES) | Install |
| `handlebars` | `^4.x` | Email template engine | Install |
| `slugify` | `^1.x` | Org name → URL slug conversion | Install |
| `nanoid` | `^5.x` | Short random ID generation (slug suffixes) | Install |
| `@nestjs/event-emitter` | `^2.x` | In-process event bus for lifecycle events | Install |
| `class-validator` | `^0.14.x` | DTO validation (already used in existing modules) | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |
| `argon2` | `^0.41.x` | Password hashing (from Auth Module 2) | ✅ |
| `node:crypto` | (built-in) | Invitation token generation + SHA-256 | ✅ |

New npm dependencies: 6 (`@nestjs/bullmq`, `bullmq`, `resend`, `handlebars`, `slugify`, `nanoid`, `@nestjs/event-emitter`).

---

> **Dependencies**: This module consumes the tenant context (MT Module 1), data isolation (MT Module 2), and RLS query scoping (MT Module 3). It provides the Organization entity and lifecycle operations that all other modules depend on — no tool can be created without an org, no user can act without a membership, and no billing can start without a plan.

> **Next Module**: Module 5 — Tenant Configuration, Quotas, and Feature Flags (plan-based rate limiting, feature gates per tier, tenant-level overrides, usage tracking and enforcement).
# Backend execution update — 2026-10-31

**Current status (2026-11-01): B40.4 code implemented; acceptance evidence remains open.** Tenant creation persists an idempotent `tenant.provision` outbox event and can start in `PENDING_SETUP` when workers are enabled. Owner suspend/reactivate/deactivate operations write audit and durable lifecycle events and revoke affected sessions, API keys, invitations and pending auth challenges. MFA-gated platform-admin recovery reactivates only suspended organizations; it does not restore revoked credentials or recover deactivated/deleted organizations. Lifecycle outbox events are handled by the wildcard webhook dispatcher and delivered only to subscribed endpoints. Local behavior for recovery, delivery and suspension of queued work still needs acceptance verification before B40.4 can be marked Complete. B40.5 separately owns bounded tenant export, deletion holds, legal/retention policy and recovery; hard erase stays disabled pending approved policy. Backend-only.
