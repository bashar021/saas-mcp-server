# Settings & Profile Management — The Central Control Panel

## Execution amendment — 2026-10-26

- **Plan ID / stage:** SET / G; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** LIFE, RBAC, AUDIT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own profile/settings APIs and preference UI; AUTH/LIFE own identity and lifecycle state.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Do not redefine password/session/billing services. Security settings are enforced server-side; use optimistic concurrency for simultaneous edits.
- **Acceptance gate:** Unauthorized and stale writes fail; audit records contain safe change metadata; notification settings cannot suppress mandatory security notices.
- **B60.1 enforcement update — 2026-11-01:** Security settings now cap absolute session lifetime, apply organization password minimum/character rules to reset/change using the strictest active membership policy, and cap API-key expiry when configured. `mfaRequired` enforcement and live behavior/isolation verification remain open; do not mark B60.1 complete yet.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress (2026-11-01). Tenant/user settings APIs are implemented and session/password/API-key security settings are enforced; MFA-required login, danger-zone flows and integration evidence remain open.
> **Last updated**: 2026-10-26
> **Scope**: The unified settings experience for both individual users and organization admins. Covers user profile management (name, avatar, timezone, locale, notification preferences), organization general settings (name, slug, branding), organization security settings (password policy, MFA enforcement, session timeout), the settings layout shell with sidebar navigation, and the API layer that ties it together. This module is the UI and API hub — the actual enforcement of security policies lives in Auth Modules, the actual billing settings live in Billing Modules, the actual webhook settings live in the Webhook Module. This module provides the cohesive container that navigates between all of them.  
> **NOT to be confused with**: The individual settings pages already planned in other modules (billing, webhooks, IP allowlisting, SSO). Those pages are rendered INSIDE this module's layout shell but are owned by their respective modules.  
> **Depends on**: LIFE, RBAC, AUDIT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · Redis · multer · sharp · React 19 · Ant Design 5 · @tanstack/react-query · react-router-dom v6 · Vite 7

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Settings Hub](#2-architecture-overview--the-settings-hub)
3. [Design Decisions — What Lives Where](#3-design-decisions--what-lives-where)
4. [Prisma Schema Changes — User Profile Extensions](#4-prisma-schema-changes--user-profile-extensions)
5. [Prisma Schema — UserNotificationPreference](#5-prisma-schema--usernotificationpreference)
6. [User Profile Service — Read & Update](#6-user-profile-service--read--update)
7. [Avatar Upload — Processing Pipeline](#7-avatar-upload--processing-pipeline)
8. [User Notification Preference Service](#8-user-notification-preference-service)
9. [Organization General Settings — Name, Slug, Branding](#9-organization-general-settings--name-slug-branding)
10. [Organization Security Settings — Policies & Enforcement](#10-organization-security-settings--policies--enforcement)
11. [Organization Danger Zone — Transfer & Delete](#11-organization-danger-zone--transfer--delete)
12. [Controller & DTO Layer — User Profile API](#12-controller--dto-layer--user-profile-api)
13. [Controller & DTO Layer — Organization Settings API](#13-controller--dto-layer--organization-settings-api)
14. [How Settings Permissions Work (RBAC Integration)](#14-how-settings-permissions-work-rbac-integration)
15. [Frontend — Settings Layout Shell](#15-frontend--settings-layout-shell)
16. [Frontend — User Profile Page](#16-frontend--user-profile-page)
17. [Frontend — User Notification Preferences Page](#17-frontend--user-notification-preferences-page)
18. [Frontend — Organization General Settings Page](#18-frontend--organization-general-settings-page)
19. [Frontend — Organization Security Settings Page](#19-frontend--organization-security-settings-page)
20. [Frontend — Organization Danger Zone Page](#20-frontend--organization-danger-zone-page)
21. [Frontend — Account Security Page (Password, MFA, Sessions)](#21-frontend--account-security-page-password-mfa-sessions)
22. [Frontend — Settings Navigation Map](#22-frontend--settings-navigation-map)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [Caching Strategy](#25-caching-strategy)
26. [Testing Strategy](#26-testing-strategy)
27. [Security Considerations](#27-security-considerations)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW:
├─ The User model has name, email, avatarUrl — but NO API to update them
├─ No timezone or locale on the User model — all dates render in UTC
├─ Organization.settings Json column exists with an OrgSettings interface
│  ├─ OrgSettingsService + OrgSettingsController exist (MT Module 4)
│  ├─ But the controller is a single PATCH endpoint
│  └─ No structured UI to configure individual setting groups
├─ Multiple settings pages already planned across modules:
│  ├─ /settings/security → Auth Module 2 (password, MFA)
│  ├─ /settings/sso → Auth Module 2 (SSO config)
│  ├─ /settings/billing → Billing Modules (subscription, payment)
│  ├─ /settings/webhooks → Webhook Module (endpoint management)
│  └─ /settings/security → IP Allowlisting (IP rules, blocklist)
│  BUT: no layout shell, no sidebar, no navigation between them
├─ No user notification preferences (only org-level notification flags)
├─ No avatar upload/resize pipeline
├─ No organization branding (logo, color — ENTERPRISE feature)
├─ No organization danger zone (transfer ownership, delete org)
└─ No account deletion flow (GDPR — referenced but not implemented)

THIS MODULE PROVIDES:
├─ Settings Layout Shell: sidebar navigation + content area
│  ├─ All settings pages render inside this shell
│  ├─ Consistent navigation between user and org settings
│  └─ Mobile-responsive: sidebar collapses to drawer
├─ User Profile API + UI:
│  ├─ Update name, avatar, timezone, locale
│  ├─ Avatar upload with resize (sharp: 256x256, WebP, <100KB)
│  └─ Profile visible to other org members
├─ User Notification Preferences:
│  ├─ Per-user email/in-app preferences
│  ├─ Channels: email, in-app (future: Slack, mobile push)
│  └─ Categories: security, billing, team, tools
├─ Organization General Settings:
│  ├─ Name, slug (URL), branding (ENTERPRISE)
│  └─ Organization avatar/logo upload
├─ Organization Security Settings UI:
│  ├─ Password policy, MFA enforcement, session timeout
│  ├─ Reads/writes to OrgSettings.security (already defined)
│  └─ Changes enforced by Auth Modules (this module is config UI only)
├─ Organization Danger Zone:
│  ├─ Transfer ownership (OWNER only)
│  ├─ Delete organization (OWNER only, requires confirmation)
│  └─ Account deletion (GDPR: self-service, 30-day soft-delete)
└─ The glue that makes all settings pages feel like one product
```

---

## 2. Architecture Overview — The Settings Hub

```
┌──────────────────────────────────────────────────────────────────────┐
│  SETTINGS HUB — THE UNIFIED CONTROL PANEL                          │
│                                                                      │
│  /settings (Layout Shell)                                           │
│  ├─ Sidebar navigation (always visible on desktop, drawer on mobile)│
│  │                                                                   │
│  │  ─── YOUR ACCOUNT ───                                            │
│  │  ├─ Profile            → /settings/profile      (THIS MODULE)   │
│  │  ├─ Notifications      → /settings/notifications (THIS MODULE)  │
│  │  └─ Account Security   → /settings/account-security (THIS MOD.) │
│  │                                                                   │
│  │  ─── ORGANIZATION ─── (visible to all, editable by ADMIN+)      │
│  │  ├─ General            → /settings/org/general   (THIS MODULE)  │
│  │  ├─ Members            → /settings/org/members   (SEPARATE MOD.)│
│  │  ├─ Security           → /settings/org/security  (THIS MODULE)  │
│  │  ├─ SSO                → /settings/org/sso       (Auth Module 2)│
│  │  ├─ IP Allowlist       → /settings/org/ip-rules  (Network Sec.) │
│  │  ├─ API Keys           → /settings/org/api-keys  (SEPARATE MOD.)│
│  │  ├─ Webhooks           → /settings/org/webhooks  (Webhook Mod.) │
│  │  ├─ Audit Log          → /settings/org/audit-log (Audit Module) │
│  │  └─ Billing            → /settings/org/billing   (Billing Mod.) │
│  │                                                                   │
│  │  ─── DANGER ZONE ─── (OWNER only)                               │
│  │  └─ Danger Zone        → /settings/org/danger    (THIS MODULE)  │
│  │                                                                   │
│  └─ Content area: renders the selected page                         │
│                                                                      │
│  OWNERSHIP MODEL:                                                    │
│  ├─ This module OWNS: profile, notifications, account-security,    │
│  │   org/general, org/security, org/danger                          │
│  ├─ This module HOSTS: members, SSO, IP rules, API keys, webhooks, │
│  │   audit log, billing (they render in our layout shell)           │
│  └─ Those modules export their page components, we import them      │
│                                                                      │
│  BACKEND:                                                            │
│  ├─ ProfileController: GET/PATCH /me/profile, POST /me/avatar      │
│  ├─ NotificationPrefController: GET/PATCH /me/notifications        │
│  ├─ OrgSettingsController: already exists (MT Module 4) — extended  │
│  ├─ OrgDangerController: POST /admin/org/transfer, DELETE /admin/org│
│  └─ All changes → EventEmitter2 → audit log                        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — What Lives Where

### Settings Hub vs. Scattered Pages

```
DECISION: CENTRALIZED SETTINGS HUB (not scattered pages)

OPTION A: Each module has its own settings route ← REJECTED
├─ Billing: /billing/settings
├─ Webhooks: /webhooks/settings
├─ Security: /security/settings
├─ Problem: user hunts across the app for settings
├─ Problem: no consistent navigation
├─ Problem: every module reinvents the settings layout
└─ This is what early-stage products do → refactored later

OPTION B: Unified settings shell, modules plug in ← CHOSEN
├─ One route: /settings/* with sidebar navigation
├─ Each module exports a React component (its settings page)
├─ This module provides the layout shell + sidebar
├─ Consistent look, consistent navigation, one mental model
├─ User knows: "everything configuration = /settings"
├─ This is what Stripe, GitHub, Slack, Linear all do
└─ VERDICT: ✅ Professional, scalable, user-friendly

TRADE-OFF:
├─ This module has a dependency on every settings-page module
├─ But it's a LOOSE coupling: lazy-loaded React components
├─ Each module remains independently deployable
└─ The shell just wraps — it doesn't own the page logic
```

### User Settings vs. Organization Settings

```
DECISION: SEPARATE SECTIONS (not mixed)

USER SETTINGS (Your Account):
├─ Affect only YOU across ALL organizations you belong to
├─ Profile: your name, avatar, timezone, locale
├─ Notifications: YOUR email/in-app preferences
├─ Account Security: YOUR password, YOUR MFA, YOUR sessions
└─ Accessible by: the user themselves (no role check)

ORGANIZATION SETTINGS (Organization):
├─ Affect the ENTIRE organization for ALL members
├─ General: org name, slug, branding
├─ Security: password policy, MFA enforcement, session timeout
├─ Members, API keys, webhooks, billing, etc.
├─ Readable by: all members (transparency)
├─ Writable by: ADMIN and OWNER (RBAC enforced)
└─ Some settings (danger zone): OWNER only
```

### Timezone & Locale — User-Level, Not Org-Level

```
DECISION: TIMEZONE AND LOCALE ARE PER-USER

WHY:
├─ An organization has members in NYC, London, and Tokyo
├─ Org-level timezone makes no sense (whose timezone?)
├─ User picks their timezone → all dates/times rendered in it
├─ If user doesn't set timezone → browser timezone (from Intl API)
├─ Locale affects: date format, number format, language (future i18n)
└─ Stored on User model, sent to frontend in session

DEFAULT:
├─ timezone: null → frontend uses Intl.DateTimeFormat().resolvedOptions().timeZone
├─ locale: null → frontend uses navigator.language
└─ Explicit setting overrides browser detection
```

---

## 4. Prisma Schema Changes — User Profile Extensions

```prisma
// prisma/schema.prisma — Additions to existing User model

model User {
  // ─── EXISTING FIELDS (from Auth Module 1) ───
  id              String       @id @default(uuid()) @db.Uuid
  email           String       @unique
  passwordHash    String?      @map("password_hash")
  name            String?
  avatarUrl       String?      @map("avatar_url")
  status          UserStatus   @default(ACTIVE)
  lastLoginAt     DateTime?    @map("last_login_at")
  createdAt       DateTime     @default(now()) @map("created_at")
  updatedAt       DateTime     @updatedAt @map("updated_at")

  // ─── NEW FIELDS (this module) ───
  timezone        String?      // IANA timezone: "America/New_York", "Asia/Tokyo"
  locale          String?      // BCP 47: "en-US", "ja-JP", "de-DE"
  bio             String?      @db.VarChar(500) // Short bio (visible to org members)
  phoneNumber     String?      @map("phone_number") // Optional, for MFA recovery (E.164)
  deletionRequestedAt DateTime? @map("deletion_requested_at") // GDPR soft-delete

  // ─── EXISTING RELATIONS ───
  memberships     OrganizationMember[]
  sessions        Session[]
  oauthAccounts   OauthAccount[]

  // ─── NEW RELATIONS ───
  notificationPreferences UserNotificationPreference?

  @@map("users")
}
```

```
MIGRATION:

ALTER TABLE users ADD COLUMN timezone VARCHAR(64);
ALTER TABLE users ADD COLUMN locale VARCHAR(16);
ALTER TABLE users ADD COLUMN bio VARCHAR(500);
ALTER TABLE users ADD COLUMN phone_number VARCHAR(32);
ALTER TABLE users ADD COLUMN deletion_requested_at TIMESTAMPTZ;

FIELD DESIGN:

timezone (String | null):
├─ IANA timezone database identifier
├─ Examples: "America/New_York", "Europe/London", "Asia/Tokyo"
├─ Validated against Intl.supportedValuesOf('timeZone') on backend
├─ null = use browser timezone (frontend reads Intl API)
├─ ~590 valid values (IANA database)
└─ Stored as string (not enum — IANA updates regularly)

locale (String | null):
├─ BCP 47 language tag
├─ Examples: "en-US", "en-GB", "ja-JP", "de-DE", "fr-FR"
├─ For now: affects date/number formatting only (not full i18n)
├─ Future: when i18n is implemented, this selects the UI language
├─ null = use browser locale (navigator.language)
└─ Validated against a known list of supported locales

bio (String | null):
├─ Short bio / job title / team description
├─ Max 500 chars (plenty for a sentence or two)
├─ Visible to other members of the same organization
├─ Displayed in: member list, activity feed, mentions
└─ No markdown, no HTML — plain text only (XSS prevention)

phoneNumber (String | null):
├─ E.164 format: "+14155551234"
├─ Optional: for MFA recovery and account verification
├─ NOT used for SMS notifications (no SMS channel yet)
├─ Validated with regex: /^\+[1-9]\d{6,14}$/
└─ Encrypted at rest? No — it's not a credential. Visible to the user only.

deletionRequestedAt (DateTime | null):
├─ GDPR account deletion: user requests deletion
├─ Non-null = deletion is pending
├─ After 30 days: background job hard-deletes the account
├─ User can cancel within 30 days (sets back to null)
├─ During pending period: account is SUSPENDED, cannot log in
└─ Referenced in Auth Module 2, implemented HERE
```

---

## 5. Prisma Schema — UserNotificationPreference

```prisma
// prisma/schema.prisma — Per-user notification preferences

model UserNotificationPreference {
  id        String @id @default(uuid()) @db.Uuid
  userId    String @unique @map("user_id") @db.Uuid

  // ─── Security Notifications ───
  emailOnSuspiciousLogin   Boolean @default(true) @map("email_on_suspicious_login")
  emailOnNewDevice         Boolean @default(true) @map("email_on_new_device")
  emailOnPasswordChange    Boolean @default(true) @map("email_on_password_change")
  emailOnApiKeyCreated     Boolean @default(true) @map("email_on_api_key_created")

  // ─── Billing Notifications ───
  emailOnInvoicePaid       Boolean @default(true) @map("email_on_invoice_paid")
  emailOnPaymentFailed     Boolean @default(true) @map("email_on_payment_failed")
  emailOnSubscriptionChange Boolean @default(true) @map("email_on_subscription_change")

  // ─── Team Notifications ───
  emailOnMemberJoined      Boolean @default(true) @map("email_on_member_joined")
  emailOnMemberRemoved     Boolean @default(false) @map("email_on_member_removed")
  emailOnRoleChanged       Boolean @default(true) @map("email_on_role_changed")

  // ─── Tool Notifications ───
  emailOnToolPublished     Boolean @default(true) @map("email_on_tool_published")
  emailOnToolExecutionFail Boolean @default(false) @map("email_on_tool_execution_fail")

  // ─── Webhook Notifications ───
  emailOnWebhookDisabled   Boolean @default(true) @map("email_on_webhook_disabled")

  // ─── System Notifications ───
  emailProductUpdates      Boolean @default(true) @map("email_product_updates")
  emailMaintenanceAlerts   Boolean @default(true) @map("email_maintenance_alerts")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@map("user_notification_preferences")
}
```

```
DESIGN DECISIONS:

WHY BOOLEAN COLUMNS (not Json or EAV):
├─ Each preference is a known, typed field
├─ SQL queries: "find all users who want emailOnPaymentFailed" → simple WHERE
├─ Type safety: no runtime parsing of Json blobs
├─ Schema migration when adding a new pref = one ALTER TABLE ADD COLUMN
├─ ~15 preferences = 15 boolean columns = tiny table, fast queries
└─ Trade-off: adding a new pref requires a migration
│  But preferences change rarely (yearly at most)
│  And migrations are cheap for boolean columns (default, not null)

WHY PER-USER (not per-membership):
├─ A user who belongs to 3 orgs wants ONE notification setting
├─ "I never want product update emails" → applies to all orgs
├─ Security notifications are always per-user (it's YOUR account)
├─ Exception: org-level notification flags (OrgSettings.notifications)
│  override per-user prefs. Example:
│  ├─ Org says emailOnMemberJoin: false → nobody in that org gets it
│  ├─ Org says emailOnMemberJoin: true → each user's pref decides
│  └─ Org flag is a MASTER SWITCH, user flag is fine-grained
└─ This is how Slack, GitHub, Linear handle it

DEFAULT VALUES:
├─ Security notifications: all default TRUE (never miss a security alert)
├─ Billing notifications: all default TRUE (never miss a payment issue)
├─ Team notifications: most TRUE, memberRemoved FALSE (noisy for large orgs)
├─ Tool notifications: published TRUE, execution fail FALSE (high volume)
├─ Product updates: TRUE (new features), maintenance: TRUE (downtime)
└─ User can turn off anything except: account compromise alerts (forced on)
```

---

## 6. User Profile Service — Read & Update

```typescript
// src/settings/services/user-profile.service.ts

import {
  Injectable, Logger, BadRequestException, NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

const SUPPORTED_TIMEZONES = Intl.supportedValuesOf('timeZone');
const SUPPORTED_LOCALES = [
  'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN',
  'de-DE', 'fr-FR', 'es-ES', 'pt-BR', 'ja-JP',
  'ko-KR', 'zh-CN', 'zh-TW', 'ar-SA', 'hi-IN',
  'it-IT', 'nl-NL', 'pl-PL', 'ru-RU', 'sv-SE',
  'tr-TR', 'uk-UA', 'vi-VN', 'th-TH', 'id-ID',
];

@Injectable()
export class UserProfileService {
  private readonly logger = new Logger(UserProfileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Get profile ───
  async getProfile(userId: string) {
    const user = await this.prisma.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        timezone: true,
        locale: true,
        bio: true,
        phoneNumber: true,
        createdAt: true,
        deletionRequestedAt: true,
      },
    });

    if (!user) throw new NotFoundException('User not found.');
    return user;
  }

  // ─── Update profile ───
  async updateProfile(
    userId: string,
    data: {
      name?: string;
      timezone?: string | null;
      locale?: string | null;
      bio?: string | null;
      phoneNumber?: string | null;
    },
  ) {
    // Validate timezone
    if (data.timezone !== undefined && data.timezone !== null) {
      if (!SUPPORTED_TIMEZONES.includes(data.timezone)) {
        throw new BadRequestException(`Invalid timezone: ${data.timezone}`);
      }
    }

    // Validate locale
    if (data.locale !== undefined && data.locale !== null) {
      if (!SUPPORTED_LOCALES.includes(data.locale)) {
        throw new BadRequestException(`Unsupported locale: ${data.locale}. Supported: ${SUPPORTED_LOCALES.join(', ')}`);
      }
    }

    // Validate name
    if (data.name !== undefined) {
      if (!data.name || data.name.trim().length < 1) {
        throw new BadRequestException('Name cannot be empty.');
      }
      if (data.name.length > 100) {
        throw new BadRequestException('Name must be 100 characters or fewer.');
      }
    }

    // Validate bio
    if (data.bio !== undefined && data.bio !== null && data.bio.length > 500) {
      throw new BadRequestException('Bio must be 500 characters or fewer.');
    }

    // Validate phone number (E.164)
    if (data.phoneNumber !== undefined && data.phoneNumber !== null) {
      if (!/^\+[1-9]\d{6,14}$/.test(data.phoneNumber)) {
        throw new BadRequestException('Phone number must be in E.164 format (e.g., +14155551234).');
      }
    }

    const updated = await this.prisma.db.user.update({
      where: { id: userId },
      data: {
        ...(data.name !== undefined && { name: data.name.trim() }),
        ...(data.timezone !== undefined && { timezone: data.timezone }),
        ...(data.locale !== undefined && { locale: data.locale }),
        ...(data.bio !== undefined && { bio: data.bio }),
        ...(data.phoneNumber !== undefined && { phoneNumber: data.phoneNumber }),
      },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        timezone: true,
        locale: true,
        bio: true,
        phoneNumber: true,
      },
    });

    this.eventEmitter.emit('user.profile_updated', {
      userId,
      changes: Object.keys(data).filter((k) => data[k as keyof typeof data] !== undefined),
    });

    return updated;
  }

  // ─── Update avatar URL (called after upload) ───
  async updateAvatarUrl(userId: string, avatarUrl: string): Promise<void> {
    await this.prisma.db.user.update({
      where: { id: userId },
      data: { avatarUrl },
    });

    this.eventEmitter.emit('user.avatar_updated', { userId });
  }

  // ─── Get member profile (visible to org members) ───
  async getMemberProfile(viewerId: string, targetUserId: string, organizationId: string) {
    // Verify both users are in the same org
    const [viewerMembership, targetMembership] = await Promise.all([
      this.prisma.db.organizationMember.findFirst({
        where: { userId: viewerId, organizationId },
      }),
      this.prisma.db.organizationMember.findFirst({
        where: { userId: targetUserId, organizationId },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              avatarUrl: true,
              bio: true,
              timezone: true,
              lastLoginAt: true,
            },
          },
        },
      }),
    ]);

    if (!viewerMembership || !targetMembership) {
      throw new NotFoundException('Member not found in this organization.');
    }

    return {
      ...targetMembership.user,
      role: targetMembership.role,
      joinedAt: targetMembership.createdAt,
    };
  }
}
```

---

## 7. Avatar Upload — Processing Pipeline

```typescript
// src/settings/services/avatar-upload.service.ts

import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserProfileService } from './user-profile.service';
import * as sharp from 'sharp';
import { randomUUID } from 'crypto';
import { writeFile, mkdir, unlink } from 'fs/promises';
import { join } from 'path';

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB upload limit
const OUTPUT_SIZE = 256; // 256x256 pixels
const OUTPUT_FORMAT = 'webp';
const OUTPUT_QUALITY = 80;
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

@Injectable()
export class AvatarUploadService {
  private readonly logger = new Logger(AvatarUploadService.name);
  private readonly uploadDir: string;
  private readonly publicUrl: string;

  constructor(
    private readonly config: ConfigService,
    private readonly profileService: UserProfileService,
  ) {
    this.uploadDir = config.get<string>('UPLOAD_DIR', './uploads/avatars');
    this.publicUrl = config.get<string>('PUBLIC_URL', 'http://localhost:3000');
  }

  async uploadAvatar(
    userId: string,
    file: Express.Multer.File,
  ): Promise<{ avatarUrl: string }> {
    // 1. Validate file
    if (!file) {
      throw new BadRequestException('No file uploaded.');
    }

    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException(`File too large. Maximum size is ${MAX_FILE_SIZE / 1024 / 1024} MB.`);
    }

    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      throw new BadRequestException(
        `Unsupported file type: ${file.mimetype}. Allowed: ${ALLOWED_MIME_TYPES.join(', ')}`,
      );
    }

    // 2. Process with sharp: resize, crop, convert to WebP
    const filename = `${userId}-${randomUUID().slice(0, 8)}.${OUTPUT_FORMAT}`;
    const outputPath = join(this.uploadDir, filename);

    try {
      await mkdir(this.uploadDir, { recursive: true });

      await sharp(file.buffer)
        .resize(OUTPUT_SIZE, OUTPUT_SIZE, {
          fit: 'cover',        // Crop to fill 256x256 (no letterboxing)
          position: 'centre',  // Center crop (face detection is overkill)
        })
        .webp({ quality: OUTPUT_QUALITY })
        .toFile(outputPath);

      // 3. Build public URL
      const avatarUrl = `${this.publicUrl}/uploads/avatars/${filename}`;

      // 4. Delete old avatar if it exists
      const profile = await this.profileService.getProfile(userId);
      if (profile.avatarUrl && profile.avatarUrl.startsWith(this.publicUrl)) {
        const oldFilename = profile.avatarUrl.split('/').pop();
        if (oldFilename) {
          try {
            await unlink(join(this.uploadDir, oldFilename));
          } catch {
            // Old file already deleted or never existed — fine
          }
        }
      }

      // 5. Update user record
      await this.profileService.updateAvatarUrl(userId, avatarUrl);

      return { avatarUrl };
    } catch (error: any) {
      this.logger.error(`Avatar processing failed for user ${userId}: ${error.message}`);
      throw new BadRequestException('Failed to process image. Please try a different file.');
    }
  }
}
```

```
AVATAR PIPELINE DESIGN:

INPUT:
├─ User uploads JPEG, PNG, WebP, or GIF (max 5 MB)
├─ Received as multipart/form-data via multer (memory storage)
└─ Buffer passed to sharp (never written to disk as original)

PROCESSING (sharp):
├─ Resize to 256x256 pixels
│  ├─ fit: 'cover' → crops to fill square (no white bars)
│  ├─ position: 'centre' → crops from center
│  └─ Non-square images get their shortest dimension scaled to 256
├─ Convert to WebP format
│  ├─ quality: 80 → good visual quality, ~20-60 KB output
│  ├─ WebP is ~30% smaller than JPEG at same quality
│  └─ Universal browser support (2024+)
├─ Strip EXIF metadata (sharp does this by default)
│  └─ Prevents leaking GPS, camera model, etc.
└─ Write to disk: {userId}-{random8}.webp

OUTPUT:
├─ File: ./uploads/avatars/{userId}-{rand}.webp
├─ URL: https://api.example.com/uploads/avatars/{userId}-{rand}.webp
├─ Served by: express.static() in main.ts or Nginx in production
└─ Random suffix prevents caching stale avatar (cache busting)

WHY sharp:
├─ Fastest Node.js image processing library (libvips backend)
├─ ~50ms for resize+convert (vs. ~500ms for Jimp/canvas)
├─ Streaming, low memory (doesn't load full image into RAM)
├─ Production-proven: used by Next.js Image Optimization
└─ Zero external binary deps (prebuilt binaries via npm)

FUTURE: S3/CloudFront
├─ For production: upload to S3, serve via CloudFront CDN
├─ The URL format stays the same — just swap the upload destination
├─ For now: local filesystem is fine for dev/early production
└─ Migration path: UPLOAD_DRIVER env var: 'local' | 's3'
```

---

## 8. User Notification Preference Service

```typescript
// src/settings/services/notification-preference.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

// The full set of preference fields
const PREFERENCE_FIELDS = [
  'emailOnSuspiciousLogin', 'emailOnNewDevice', 'emailOnPasswordChange', 'emailOnApiKeyCreated',
  'emailOnInvoicePaid', 'emailOnPaymentFailed', 'emailOnSubscriptionChange',
  'emailOnMemberJoined', 'emailOnMemberRemoved', 'emailOnRoleChanged',
  'emailOnToolPublished', 'emailOnToolExecutionFail',
  'emailOnWebhookDisabled',
  'emailProductUpdates', 'emailMaintenanceAlerts',
] as const;

type PreferenceField = (typeof PREFERENCE_FIELDS)[number];

// Fields that CANNOT be turned off (security-critical)
const FORCED_ON_FIELDS: PreferenceField[] = [
  'emailOnSuspiciousLogin',
  'emailOnPasswordChange',
];

@Injectable()
export class NotificationPreferenceService {
  private readonly logger = new Logger(NotificationPreferenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Get preferences (create default row if missing) ───
  async getPreferences(userId: string) {
    let prefs = await this.prisma.db.userNotificationPreference.findUnique({
      where: { userId },
    });

    if (!prefs) {
      prefs = await this.prisma.db.userNotificationPreference.create({
        data: { userId },
      });
    }

    const { id, userId: _, ...preferences } = prefs;
    return {
      preferences,
      forcedOn: FORCED_ON_FIELDS,
      categories: this.categorize(preferences),
    };
  }

  // ─── Update preferences ───
  async updatePreferences(
    userId: string,
    updates: Partial<Record<PreferenceField, boolean>>,
  ) {
    // Filter out forced-on fields
    const safeUpdates: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(updates)) {
      if (!PREFERENCE_FIELDS.includes(key as PreferenceField)) continue;
      if (FORCED_ON_FIELDS.includes(key as PreferenceField) && value === false) {
        continue; // Silently ignore attempts to turn off forced-on fields
      }
      safeUpdates[key] = value;
    }

    await this.prisma.db.userNotificationPreference.upsert({
      where: { userId },
      update: safeUpdates,
      create: { userId, ...safeUpdates },
    });

    this.eventEmitter.emit('user.notification_preferences_updated', {
      userId,
      changes: Object.keys(safeUpdates),
    });

    return this.getPreferences(userId);
  }

  // ─── Check if user wants a specific notification ───
  async shouldNotify(
    userId: string,
    field: PreferenceField,
  ): Promise<boolean> {
    if (FORCED_ON_FIELDS.includes(field)) return true;

    const prefs = await this.prisma.db.userNotificationPreference.findUnique({
      where: { userId },
    });

    if (!prefs) return true; // No prefs = all defaults = all true
    return prefs[field] ?? true;
  }

  // ─── Categorize for frontend display ───
  private categorize(prefs: Record<string, any>) {
    return [
      {
        key: 'security',
        label: 'Security',
        description: 'Alerts about your account security',
        items: [
          { key: 'emailOnSuspiciousLogin', label: 'Suspicious login detected', value: prefs.emailOnSuspiciousLogin, forced: true },
          { key: 'emailOnNewDevice', label: 'New device login', value: prefs.emailOnNewDevice },
          { key: 'emailOnPasswordChange', label: 'Password changed', value: prefs.emailOnPasswordChange, forced: true },
          { key: 'emailOnApiKeyCreated', label: 'API key created', value: prefs.emailOnApiKeyCreated },
        ],
      },
      {
        key: 'billing',
        label: 'Billing',
        description: 'Payment and subscription updates',
        items: [
          { key: 'emailOnInvoicePaid', label: 'Invoice paid', value: prefs.emailOnInvoicePaid },
          { key: 'emailOnPaymentFailed', label: 'Payment failed', value: prefs.emailOnPaymentFailed },
          { key: 'emailOnSubscriptionChange', label: 'Subscription changed', value: prefs.emailOnSubscriptionChange },
        ],
      },
      {
        key: 'team',
        label: 'Team',
        description: 'Team membership changes',
        items: [
          { key: 'emailOnMemberJoined', label: 'Member joined', value: prefs.emailOnMemberJoined },
          { key: 'emailOnMemberRemoved', label: 'Member removed', value: prefs.emailOnMemberRemoved },
          { key: 'emailOnRoleChanged', label: 'Role changed', value: prefs.emailOnRoleChanged },
        ],
      },
      {
        key: 'tools',
        label: 'Tools',
        description: 'Tool activity notifications',
        items: [
          { key: 'emailOnToolPublished', label: 'Tool published', value: prefs.emailOnToolPublished },
          { key: 'emailOnToolExecutionFail', label: 'Tool execution failed', value: prefs.emailOnToolExecutionFail },
        ],
      },
      {
        key: 'webhooks',
        label: 'Webhooks',
        description: 'Webhook delivery issues',
        items: [
          { key: 'emailOnWebhookDisabled', label: 'Webhook endpoint disabled', value: prefs.emailOnWebhookDisabled },
        ],
      },
      {
        key: 'system',
        label: 'System',
        description: 'Product updates and maintenance',
        items: [
          { key: 'emailProductUpdates', label: 'Product updates & new features', value: prefs.emailProductUpdates },
          { key: 'emailMaintenanceAlerts', label: 'Scheduled maintenance alerts', value: prefs.emailMaintenanceAlerts },
        ],
      },
    ];
  }
}
```

---

## 9. Organization General Settings — Name, Slug, Branding

```typescript
// src/settings/services/org-general-settings.service.ts

import {
  Injectable, Logger, BadRequestException, ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const RESERVED_SLUGS = [
  'admin', 'api', 'app', 'auth', 'billing', 'dashboard', 'docs',
  'help', 'login', 'platform', 'settings', 'signup', 'status',
  'support', 'www', 'webhook', 'webhooks', 'health', 'ready',
];

@Injectable()
export class OrgGeneralSettingsService {
  private readonly logger = new Logger(OrgGeneralSettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Get organization details ───
  async getOrgDetails(organizationId: string) {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        slug: true,
        settings: true,
        plan: true,
        createdAt: true,
        _count: { select: { members: true } },
      },
    });

    if (!org) throw new BadRequestException('Organization not found.');

    const settings = org.settings as Record<string, any> || {};

    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      plan: org.plan,
      memberCount: org._count.members,
      createdAt: org.createdAt,
      branding: {
        logoUrl: settings.branding?.logoUrl || null,
        primaryColor: settings.branding?.primaryColor || null,
        displayName: settings.branding?.displayName || null,
      },
    };
  }

  // ─── Update org name ───
  async updateName(
    organizationId: string,
    name: string,
    actorId: string,
  ) {
    if (!name || name.trim().length < 2) {
      throw new BadRequestException('Organization name must be at least 2 characters.');
    }
    if (name.length > 100) {
      throw new BadRequestException('Organization name must be 100 characters or fewer.');
    }

    await this.prisma.db.organization.update({
      where: { id: organizationId },
      data: { name: name.trim() },
    });

    this.eventEmitter.emit('org.settings_updated', {
      organizationId,
      changes: ['name'],
      actorId,
    });
  }

  // ─── Update org slug ───
  async updateSlug(
    organizationId: string,
    slug: string,
    actorId: string,
  ) {
    slug = slug.toLowerCase().trim();

    if (!SLUG_REGEX.test(slug)) {
      throw new BadRequestException(
        'Slug must be 2-40 characters, lowercase letters, numbers, and hyphens. Must start and end with a letter or number.',
      );
    }

    if (RESERVED_SLUGS.includes(slug)) {
      throw new BadRequestException(`"${slug}" is a reserved name and cannot be used.`);
    }

    // Check uniqueness
    const existing = await this.prisma.db.organization.findFirst({
      where: { slug, id: { not: organizationId } },
    });
    if (existing) {
      throw new ConflictException(`The slug "${slug}" is already taken.`);
    }

    await this.prisma.db.organization.update({
      where: { id: organizationId },
      data: { slug },
    });

    this.eventEmitter.emit('org.settings_updated', {
      organizationId,
      changes: ['slug'],
      actorId,
    });
  }

  // ─── Update branding (ENTERPRISE only) ───
  async updateBranding(
    organizationId: string,
    branding: { logoUrl?: string; primaryColor?: string; displayName?: string },
    actorId: string,
  ) {
    // Validate color
    if (branding.primaryColor && !/^#[0-9a-fA-F]{6}$/.test(branding.primaryColor)) {
      throw new BadRequestException('Primary color must be a valid hex color (e.g., #1A73E8).');
    }

    // Validate displayName
    if (branding.displayName && branding.displayName.length > 50) {
      throw new BadRequestException('Display name must be 50 characters or fewer.');
    }

    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { settings: true },
    });

    const currentSettings = (org?.settings as Record<string, any>) || {};

    await this.prisma.db.organization.update({
      where: { id: organizationId },
      data: {
        settings: {
          ...currentSettings,
          branding: {
            ...(currentSettings.branding || {}),
            ...(branding.logoUrl !== undefined && { logoUrl: branding.logoUrl }),
            ...(branding.primaryColor !== undefined && { primaryColor: branding.primaryColor }),
            ...(branding.displayName !== undefined && { displayName: branding.displayName }),
          },
        },
      },
    });

    this.eventEmitter.emit('org.settings_updated', {
      organizationId,
      changes: ['branding'],
      actorId,
    });
  }
}
```

---

## 10. Organization Security Settings — Policies & Enforcement

```typescript
// src/settings/services/org-security-settings.service.ts

import {
  Injectable, Logger, BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Redis } from 'ioredis';
import { InjectRedis } from '@nestjs-modules/ioredis';

interface SecuritySettings {
  mfaRequired: boolean;
  sessionTimeoutMinutes: number;
  passwordPolicy: {
    minLength: number;
    requireUppercase: boolean;
    requireNumber: boolean;
    requireSpecialChar: boolean;
  };
  ipAllowlistEnabled: boolean;
  apiKeyMaxAgeDays: number | null;
}

const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  mfaRequired: false,
  sessionTimeoutMinutes: 1440, // 24 hours
  passwordPolicy: {
    minLength: 8,
    requireUppercase: false,
    requireNumber: false,
    requireSpecialChar: false,
  },
  ipAllowlistEnabled: false,
  apiKeyMaxAgeDays: null,
};

const CONSTRAINTS = {
  sessionTimeoutMinutes: { min: 15, max: 43200 }, // 15 min to 30 days
  passwordMinLength: { min: 8, max: 128 },
  apiKeyMaxAgeDays: { min: 1, max: 365 },
};

@Injectable()
export class OrgSecuritySettingsService {
  private readonly logger = new Logger(OrgSecuritySettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    @InjectRedis() private readonly redis: Redis,
  ) {}

  // ─── Get security settings ───
  async getSecuritySettings(organizationId: string): Promise<SecuritySettings> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { settings: true },
    });

    const settings = (org?.settings as Record<string, any>) || {};
    return {
      ...DEFAULT_SECURITY_SETTINGS,
      ...settings.security,
      passwordPolicy: {
        ...DEFAULT_SECURITY_SETTINGS.passwordPolicy,
        ...(settings.security?.passwordPolicy || {}),
      },
    };
  }

  // ─── Update security settings ───
  async updateSecuritySettings(
    organizationId: string,
    updates: Partial<SecuritySettings>,
    actorId: string,
  ): Promise<SecuritySettings> {
    // Validate session timeout
    if (updates.sessionTimeoutMinutes !== undefined) {
      const { min, max } = CONSTRAINTS.sessionTimeoutMinutes;
      if (updates.sessionTimeoutMinutes < min || updates.sessionTimeoutMinutes > max) {
        throw new BadRequestException(`Session timeout must be between ${min} and ${max} minutes.`);
      }
    }

    // Validate password policy
    if (updates.passwordPolicy) {
      const { min, max } = CONSTRAINTS.passwordMinLength;
      if (updates.passwordPolicy.minLength !== undefined) {
        if (updates.passwordPolicy.minLength < min || updates.passwordPolicy.minLength > max) {
          throw new BadRequestException(`Password minimum length must be between ${min} and ${max}.`);
        }
      }
    }

    // Validate API key max age
    if (updates.apiKeyMaxAgeDays !== undefined && updates.apiKeyMaxAgeDays !== null) {
      const { min, max } = CONSTRAINTS.apiKeyMaxAgeDays;
      if (updates.apiKeyMaxAgeDays < min || updates.apiKeyMaxAgeDays > max) {
        throw new BadRequestException(`API key max age must be between ${min} and ${max} days.`);
      }
    }

    // Merge with existing settings
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { settings: true },
    });

    const currentSettings = (org?.settings as Record<string, any>) || {};
    const currentSecurity = currentSettings.security || {};

    const newSecurity = {
      ...currentSecurity,
      ...(updates.mfaRequired !== undefined && { mfaRequired: updates.mfaRequired }),
      ...(updates.sessionTimeoutMinutes !== undefined && { sessionTimeoutMinutes: updates.sessionTimeoutMinutes }),
      ...(updates.ipAllowlistEnabled !== undefined && { ipAllowlistEnabled: updates.ipAllowlistEnabled }),
      ...(updates.apiKeyMaxAgeDays !== undefined && { apiKeyMaxAgeDays: updates.apiKeyMaxAgeDays }),
      ...(updates.passwordPolicy && {
        passwordPolicy: {
          ...(currentSecurity.passwordPolicy || {}),
          ...updates.passwordPolicy,
        },
      }),
    };

    await this.prisma.db.organization.update({
      where: { id: organizationId },
      data: {
        settings: { ...currentSettings, security: newSecurity },
      },
    });

    // Invalidate cached security settings
    await this.redis.del(`org:${organizationId}:security_settings`);

    this.eventEmitter.emit('org.security_settings_updated', {
      organizationId,
      changes: Object.keys(updates),
      actorId,
    });

    // If MFA was just enforced, notify all members
    if (updates.mfaRequired === true && !currentSecurity.mfaRequired) {
      this.eventEmitter.emit('org.mfa_enforcement_enabled', {
        organizationId,
        actorId,
      });
    }

    return this.getSecuritySettings(organizationId);
  }
}
```

---

## 11. Organization Danger Zone — Transfer & Delete

```typescript
// src/settings/services/org-danger.service.ts

import {
  Injectable, Logger, BadRequestException, ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';

@Injectable()
export class OrgDangerService {
  private readonly logger = new Logger(OrgDangerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Transfer ownership ───
  async transferOwnership(params: {
    organizationId: string;
    currentOwnerId: string;
    newOwnerId: string;
    confirmationPhrase: string; // Must type org name to confirm
  }): Promise<void> {
    const { organizationId, currentOwnerId, newOwnerId, confirmationPhrase } = params;

    // 1. Verify current owner
    const currentMembership = await this.prisma.db.organizationMember.findFirst({
      where: { userId: currentOwnerId, organizationId, role: Role.OWNER },
    });
    if (!currentMembership) {
      throw new ForbiddenException('Only the organization owner can transfer ownership.');
    }

    // 2. Verify new owner is an existing member
    const newMembership = await this.prisma.db.organizationMember.findFirst({
      where: { userId: newOwnerId, organizationId },
    });
    if (!newMembership) {
      throw new NotFoundException('The selected user is not a member of this organization.');
    }

    // 3. Verify confirmation phrase
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
    });
    if (!org || confirmationPhrase !== org.name) {
      throw new BadRequestException('Confirmation phrase does not match the organization name.');
    }

    // 4. Transfer in transaction
    await this.prisma.db.$transaction([
      // Demote current owner to ADMIN
      this.prisma.db.organizationMember.update({
        where: { id: currentMembership.id },
        data: { role: Role.ADMIN },
      }),
      // Promote new owner to OWNER
      this.prisma.db.organizationMember.update({
        where: { id: newMembership.id },
        data: { role: Role.OWNER },
      }),
    ]);

    this.eventEmitter.emit('org.ownership_transferred', {
      organizationId,
      previousOwnerId: currentOwnerId,
      newOwnerId,
      actorId: currentOwnerId,
    });
  }

  // ─── Delete organization ───
  async deleteOrganization(params: {
    organizationId: string;
    ownerId: string;
    confirmationPhrase: string;
  }): Promise<void> {
    const { organizationId, ownerId, confirmationPhrase } = params;

    // 1. Verify owner
    const membership = await this.prisma.db.organizationMember.findFirst({
      where: { userId: ownerId, organizationId, role: Role.OWNER },
    });
    if (!membership) {
      throw new ForbiddenException('Only the organization owner can delete the organization.');
    }

    // 2. Verify confirmation
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
    });
    if (!org || confirmationPhrase !== org.name) {
      throw new BadRequestException('Confirmation phrase does not match the organization name.');
    }

    // 3. Soft-delete: mark as deleted, schedule hard-delete in 30 days
    await this.prisma.db.organization.update({
      where: { id: organizationId },
      data: {
        status: 'DELETED',
        deletedAt: new Date(),
      },
    });

    this.eventEmitter.emit('org.deleted', {
      organizationId,
      actorId: ownerId,
    });

    // Cancel active subscription (if any)
    this.eventEmitter.emit('org.deletion_initiated', {
      organizationId,
      actorId: ownerId,
      hardDeleteAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
  }

  // ─── Request account deletion (GDPR) ───
  async requestAccountDeletion(params: {
    userId: string;
    confirmationPhrase: string; // Must type their email
  }): Promise<{ deletionDate: Date }> {
    const { userId, confirmationPhrase } = params;

    const user = await this.prisma.db.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found.');

    if (confirmationPhrase !== user.email) {
      throw new BadRequestException('Confirmation phrase does not match your email address.');
    }

    // Check if user is OWNER of any org
    const ownerships = await this.prisma.db.organizationMember.findMany({
      where: { userId, role: Role.OWNER },
      include: { organization: { select: { name: true } } },
    });

    if (ownerships.length > 0) {
      const orgNames = ownerships.map((m) => m.organization.name).join(', ');
      throw new BadRequestException(
        `You must transfer ownership of these organizations before deleting your account: ${orgNames}`,
      );
    }

    const deletionDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    await this.prisma.db.user.update({
      where: { id: userId },
      data: {
        deletionRequestedAt: new Date(),
        status: 'SUSPENDED',
      },
    });

    this.eventEmitter.emit('user.deletion_requested', {
      userId,
      deletionDate,
    });

    return { deletionDate };
  }

  // ─── Cancel account deletion ───
  async cancelAccountDeletion(userId: string): Promise<void> {
    const user = await this.prisma.db.user.findUnique({ where: { id: userId } });
    if (!user || !user.deletionRequestedAt) {
      throw new BadRequestException('No pending account deletion found.');
    }

    await this.prisma.db.user.update({
      where: { id: userId },
      data: {
        deletionRequestedAt: null,
        status: 'ACTIVE',
      },
    });

    this.eventEmitter.emit('user.deletion_canceled', { userId });
  }
}
```

---

## 12. Controller & DTO Layer — User Profile API

```typescript
// src/settings/controllers/profile.controller.ts

import {
  Controller, Get, Patch, Post, Body, Req, UseGuards,
  UseInterceptors, UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiConsumes } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { UserProfileService } from '../services/user-profile.service';
import { AvatarUploadService } from '../services/avatar-upload.service';
import {
  IsString, IsOptional, MaxLength, MinLength, Matches,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Bashar Alam' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: 'America/New_York' })
  @IsOptional()
  @IsString()
  timezone?: string | null;

  @ApiPropertyOptional({ example: 'en-US' })
  @IsOptional()
  @IsString()
  locale?: string | null;

  @ApiPropertyOptional({ example: 'Full-stack engineer building MCP tools.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string | null;

  @ApiPropertyOptional({ example: '+14155551234' })
  @IsOptional()
  @IsString()
  @Matches(/^\+[1-9]\d{6,14}$/, { message: 'Phone number must be in E.164 format.' })
  phoneNumber?: string | null;
}

@Controller('me')
@ApiTags('Profile')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard)
export class ProfileController {
  constructor(
    private readonly profileService: UserProfileService,
    private readonly avatarService: AvatarUploadService,
  ) {}

  @Get('profile')
  @ApiOperation({ summary: 'Get your profile' })
  async getProfile(@Req() req: any) {
    return this.profileService.getProfile(req.userId);
  }

  @Patch('profile')
  @ApiOperation({ summary: 'Update your profile' })
  async updateProfile(@Req() req: any, @Body() dto: UpdateProfileDto) {
    return this.profileService.updateProfile(req.userId, dto);
  }

  @Post('avatar')
  @ApiOperation({ summary: 'Upload a new avatar' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('avatar', {
    limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  }))
  async uploadAvatar(@Req() req: any, @UploadedFile() file: Express.Multer.File) {
    return this.avatarService.uploadAvatar(req.userId, file);
  }
}
```

```typescript
// src/settings/controllers/notification-preference.controller.ts

@Controller('me/notifications')
@ApiTags('Profile')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard)
export class NotificationPreferenceController {
  constructor(private readonly notifService: NotificationPreferenceService) {}

  @Get()
  @ApiOperation({ summary: 'Get your notification preferences' })
  async get(@Req() req: any) {
    return this.notifService.getPreferences(req.userId);
  }

  @Patch()
  @ApiOperation({ summary: 'Update notification preferences' })
  async update(@Req() req: any, @Body() dto: Record<string, boolean>) {
    return this.notifService.updatePreferences(req.userId, dto);
  }
}
```

---

## 13. Controller & DTO Layer — Organization Settings API

```typescript
// src/settings/controllers/org-settings.controller.ts

import {
  Controller, Get, Patch, Post, Delete, Body, Req, UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { OrgGeneralSettingsService } from '../services/org-general-settings.service';
import { OrgSecuritySettingsService } from '../services/org-security-settings.service';
import { OrgDangerService } from '../services/org-danger.service';
import { FeatureFlagService } from '../../tenant/services/feature-flag.service';
import { FeatureFlag } from '../../tenant/constants/feature-flags';
import { Role } from '@prisma/client';
import {
  IsString, IsOptional, IsBoolean, IsNumber, Min, Max,
  ValidateNested, MaxLength, MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

// ─── DTOs ───

class UpdateOrgNameDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;
}

class UpdateOrgSlugDto {
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  slug: string;
}

class PasswordPolicyDto {
  @IsOptional() @IsNumber() @Min(8) @Max(128) minLength?: number;
  @IsOptional() @IsBoolean() requireUppercase?: boolean;
  @IsOptional() @IsBoolean() requireNumber?: boolean;
  @IsOptional() @IsBoolean() requireSpecialChar?: boolean;
}

class UpdateSecuritySettingsDto {
  @IsOptional() @IsBoolean() mfaRequired?: boolean;
  @IsOptional() @IsNumber() @Min(15) @Max(43200) sessionTimeoutMinutes?: number;
  @IsOptional() @ValidateNested() @Type(() => PasswordPolicyDto) passwordPolicy?: PasswordPolicyDto;
  @IsOptional() @IsNumber() @Min(1) @Max(365) apiKeyMaxAgeDays?: number | null;
}

class UpdateBrandingDto {
  @IsOptional() @IsString() logoUrl?: string;
  @IsOptional() @IsString() @MaxLength(7) primaryColor?: string;
  @IsOptional() @IsString() @MaxLength(50) displayName?: string;
}

class TransferOwnershipDto {
  @IsString() newOwnerId: string;
  @IsString() confirmationPhrase: string;
}

class DeleteOrgDto {
  @IsString() confirmationPhrase: string;
}

class DeleteAccountDto {
  @IsString() confirmationPhrase: string;
}

// ─── Organization General ───

@Controller('admin/org')
@ApiTags('Organization Settings')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, RolesGuard)
export class OrgSettingsController {
  constructor(
    private readonly generalService: OrgGeneralSettingsService,
    private readonly securityService: OrgSecuritySettingsService,
    private readonly dangerService: OrgDangerService,
    private readonly featureFlagService: FeatureFlagService,
  ) {}

  // ─── General ───

  @Get('general')
  @ApiOperation({ summary: 'Get organization details' })
  @Roles(Role.VIEWER, Role.MEMBER, Role.ADMIN, Role.OWNER)
  async getGeneral(@Req() req: any) {
    return this.generalService.getOrgDetails(req.organizationId);
  }

  @Patch('name')
  @ApiOperation({ summary: 'Update organization name' })
  @Roles(Role.ADMIN, Role.OWNER)
  async updateName(@Req() req: any, @Body() dto: UpdateOrgNameDto) {
    await this.generalService.updateName(req.organizationId, dto.name, req.userId);
    return { success: true };
  }

  @Patch('slug')
  @ApiOperation({ summary: 'Update organization slug (URL)' })
  @Roles(Role.ADMIN, Role.OWNER)
  async updateSlug(@Req() req: any, @Body() dto: UpdateOrgSlugDto) {
    await this.generalService.updateSlug(req.organizationId, dto.slug, req.userId);
    return { success: true };
  }

  @Patch('branding')
  @ApiOperation({ summary: 'Update organization branding (ENTERPRISE only)' })
  @Roles(Role.ADMIN, Role.OWNER)
  async updateBranding(@Req() req: any, @Body() dto: UpdateBrandingDto) {
    const enabled = await this.featureFlagService.isEnabled(
      req.organizationId,
      FeatureFlag.CUSTOM_BRANDING,
    );
    if (!enabled) {
      throw new ForbiddenException('Custom branding is an Enterprise feature.');
    }
    await this.generalService.updateBranding(req.organizationId, dto, req.userId);
    return { success: true };
  }

  // ─── Security ───

  @Get('security')
  @ApiOperation({ summary: 'Get organization security settings' })
  @Roles(Role.VIEWER, Role.MEMBER, Role.ADMIN, Role.OWNER)
  async getSecurity(@Req() req: any) {
    return this.securityService.getSecuritySettings(req.organizationId);
  }

  @Patch('security')
  @ApiOperation({ summary: 'Update organization security settings' })
  @Roles(Role.ADMIN, Role.OWNER)
  async updateSecurity(@Req() req: any, @Body() dto: UpdateSecuritySettingsDto) {
    return this.securityService.updateSecuritySettings(req.organizationId, dto, req.userId);
  }

  // ─── Danger Zone ───

  @Post('transfer')
  @ApiOperation({ summary: 'Transfer ownership to another member (OWNER only)' })
  @Roles(Role.OWNER)
  async transfer(@Req() req: any, @Body() dto: TransferOwnershipDto) {
    await this.dangerService.transferOwnership({
      organizationId: req.organizationId,
      currentOwnerId: req.userId,
      newOwnerId: dto.newOwnerId,
      confirmationPhrase: dto.confirmationPhrase,
    });
    return { success: true };
  }

  @Delete()
  @ApiOperation({ summary: 'Delete organization (OWNER only, 30-day grace period)' })
  @Roles(Role.OWNER)
  async deleteOrg(@Req() req: any, @Body() dto: DeleteOrgDto) {
    await this.dangerService.deleteOrganization({
      organizationId: req.organizationId,
      ownerId: req.userId,
      confirmationPhrase: dto.confirmationPhrase,
    });
    return { success: true, message: 'Organization deletion initiated. 30-day grace period before permanent deletion.' };
  }
}

// ─── Account Deletion (separate controller, no org context) ───

@Controller('me/account')
@ApiTags('Profile')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard)
export class AccountDeletionController {
  constructor(private readonly dangerService: OrgDangerService) {}

  @Post('delete')
  @ApiOperation({ summary: 'Request account deletion (GDPR, 30-day grace period)' })
  async requestDeletion(@Req() req: any, @Body() dto: DeleteAccountDto) {
    return this.dangerService.requestAccountDeletion({
      userId: req.userId,
      confirmationPhrase: dto.confirmationPhrase,
    });
  }

  @Post('cancel-deletion')
  @ApiOperation({ summary: 'Cancel pending account deletion' })
  async cancelDeletion(@Req() req: any) {
    await this.dangerService.cancelAccountDeletion(req.userId);
    return { success: true };
  }
}
```

---

## 14. How Settings Permissions Work (RBAC Integration)

```
PERMISSION MODEL:

USER SETTINGS (Your Account):
├─ Profile: ANY authenticated user can edit THEIR OWN profile
├─ Notifications: ANY authenticated user can edit THEIR OWN preferences
├─ Account Security: ANY authenticated user can change THEIR OWN password/MFA
└─ No org-level role check needed — it's your account

ORGANIZATION SETTINGS:
├─ READ (view settings):
│  └─ ALL roles: VIEWER, MEMBER, ADMIN, OWNER
│     ├─ Security settings are visible to all (transparency)
│     ├─ Members list is visible to all
│     └─ Billing info is visible to all (plan, not payment details)
│
├─ WRITE (change settings):
│  ├─ ADMIN + OWNER:
│  │  ├─ Organization name, slug
│  │  ├─ Security policies (password, MFA, session)
│  │  ├─ Notification settings (org-level)
│  │  └─ Branding (ENTERPRISE)
│  │
│  └─ OWNER ONLY:
│     ├─ Transfer ownership
│     ├─ Delete organization
│     └─ Certain ENTERPRISE settings (future)

CASL INTEGRATION:
├─ Frontend: useAbility('update', 'Organization') → show/hide edit buttons
├─ Backend: @Roles(Role.ADMIN, Role.OWNER) → guard on write endpoints
├─ Read endpoints: all roles pass (or no role guard)
└─ Danger zone: @Roles(Role.OWNER) → only owner sees this section in sidebar

FRONTEND HANDLING:
├─ Sidebar shows all sections to all users
├─ VIEWER/MEMBER: settings pages render as READ-ONLY
│  ├─ Form fields are disabled
│  ├─ Save buttons hidden
│  └─ Info banner: "Contact an admin to change these settings"
├─ ADMIN/OWNER: full edit access
└─ Danger Zone sidebar item: hidden unless OWNER
```

---

## 15. Frontend — Settings Layout Shell

```typescript
// src/pages/settings/SettingsLayout.tsx

import React, { useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Layout, Menu, Typography, Drawer, Button, Grid } from 'antd';
import {
  UserOutlined, BellOutlined, LockOutlined, SettingOutlined,
  TeamOutlined, SafetyOutlined, ApiOutlined, AuditOutlined,
  DollarOutlined, WarningOutlined, KeyOutlined, GlobalOutlined,
} from '@ant-design/icons';
import { useAbility } from '../../hooks/useAbility';

const { Sider, Content } = Layout;
const { useBreakpoint } = Grid;

const MENU_SECTIONS = [
  {
    key: 'account',
    label: 'Your Account',
    items: [
      { key: '/settings/profile', icon: <UserOutlined />, label: 'Profile' },
      { key: '/settings/notifications', icon: <BellOutlined />, label: 'Notifications' },
      { key: '/settings/account-security', icon: <LockOutlined />, label: 'Account Security' },
    ],
  },
  {
    key: 'organization',
    label: 'Organization',
    items: [
      { key: '/settings/org/general', icon: <SettingOutlined />, label: 'General' },
      { key: '/settings/org/members', icon: <TeamOutlined />, label: 'Members' },
      { key: '/settings/org/security', icon: <SafetyOutlined />, label: 'Security' },
      { key: '/settings/org/sso', icon: <GlobalOutlined />, label: 'SSO', minPlan: 'ENTERPRISE' },
      { key: '/settings/org/ip-rules', icon: <SafetyOutlined />, label: 'IP Rules', minPlan: 'PRO' },
      { key: '/settings/org/api-keys', icon: <KeyOutlined />, label: 'API Keys' },
      { key: '/settings/org/webhooks', icon: <ApiOutlined />, label: 'Webhooks', minPlan: 'STARTER' },
      { key: '/settings/org/audit-log', icon: <AuditOutlined />, label: 'Audit Log' },
      { key: '/settings/org/billing', icon: <DollarOutlined />, label: 'Billing' },
    ],
  },
];

const DANGER_ITEM = {
  key: '/settings/org/danger',
  icon: <WarningOutlined />,
  label: 'Danger Zone',
};

export const SettingsLayout: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const screens = useBreakpoint();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const ability = useAbility();
  const isOwner = ability.can('manage', 'Organization');

  const menuItems = MENU_SECTIONS.map((section) => ({
    type: 'group' as const,
    key: section.key,
    label: section.label,
    children: section.items.map((item) => ({
      key: item.key,
      icon: item.icon,
      label: item.label,
    })),
  }));

  // Add danger zone for owners
  if (isOwner) {
    menuItems.push({
      type: 'group' as const,
      key: 'danger',
      label: 'Danger Zone',
      children: [DANGER_ITEM],
    });
  }

  const sidebar = (
    <Menu
      mode="inline"
      selectedKeys={[location.pathname]}
      items={menuItems}
      onClick={({ key }) => {
        navigate(key);
        setDrawerOpen(false);
      }}
      style={{ borderRight: 0 }}
    />
  );

  const isMobile = !screens.lg;

  return (
    <Layout style={{ minHeight: '100vh', background: 'transparent' }}>
      {isMobile ? (
        <>
          <Button
            type="text"
            icon={<SettingOutlined />}
            onClick={() => setDrawerOpen(true)}
            style={{ position: 'fixed', top: 72, left: 16, zIndex: 10 }}
          />
          <Drawer
            placement="left"
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            width={260}
            title="Settings"
          >
            {sidebar}
          </Drawer>
        </>
      ) : (
        <Sider width={260} style={{ background: '#fff' }}>
          <Typography.Title level={4} style={{ padding: '24px 24px 8px' }}>
            Settings
          </Typography.Title>
          {sidebar}
        </Sider>
      )}

      <Content style={{ padding: isMobile ? '16px' : '24px 40px', maxWidth: 800 }}>
        <Outlet />
      </Content>
    </Layout>
  );
};
```

---

## 16. Frontend — User Profile Page

```typescript
// src/pages/settings/profile/ProfilePage.tsx

import React, { useState } from 'react';
import {
  Card, Form, Input, Select, Button, Avatar, Upload, Typography,
  Space, message, Divider,
} from 'antd';
import { UserOutlined, UploadOutlined } from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { profileApi } from '../../../api/profile.api';

const { TextArea } = Input;

const TIMEZONE_OPTIONS = Intl.supportedValuesOf('timeZone').map((tz) => ({
  label: tz.replace(/_/g, ' '),
  value: tz,
}));

const LOCALE_OPTIONS = [
  { label: 'English (US)', value: 'en-US' },
  { label: 'English (UK)', value: 'en-GB' },
  { label: 'German', value: 'de-DE' },
  { label: 'French', value: 'fr-FR' },
  { label: 'Spanish', value: 'es-ES' },
  { label: 'Portuguese (Brazil)', value: 'pt-BR' },
  { label: 'Japanese', value: 'ja-JP' },
  { label: 'Korean', value: 'ko-KR' },
  { label: 'Chinese (Simplified)', value: 'zh-CN' },
  { label: 'Hindi', value: 'hi-IN' },
];

export const ProfilePage: React.FC = () => {
  const [form] = Form.useForm();
  const queryClient = useQueryClient();

  const { data: profile, isLoading } = useQuery({
    queryKey: ['profile'],
    queryFn: profileApi.getProfile,
  });

  const updateMutation = useMutation({
    mutationFn: profileApi.updateProfile,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile'] });
      message.success('Profile updated.');
    },
  });

  const avatarMutation = useMutation({
    mutationFn: profileApi.uploadAvatar,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['profile'] });
      message.success('Avatar updated.');
    },
  });

  if (isLoading) return null;

  return (
    <div>
      <Typography.Title level={3}>Profile</Typography.Title>
      <Typography.Paragraph type="secondary">
        Your personal information. Visible to members of your organization.
      </Typography.Paragraph>

      <Card>
        {/* Avatar */}
        <Space direction="vertical" align="center" style={{ width: '100%', marginBottom: 24 }}>
          <Avatar src={profile?.avatarUrl} icon={<UserOutlined />} size={96} />
          <Upload
            showUploadList={false}
            accept="image/jpeg,image/png,image/webp,image/gif"
            beforeUpload={(file) => {
              const formData = new FormData();
              formData.append('avatar', file);
              avatarMutation.mutate(formData);
              return false;
            }}
          >
            <Button icon={<UploadOutlined />} loading={avatarMutation.isPending}>
              Change Avatar
            </Button>
          </Upload>
        </Space>

        <Divider />

        {/* Profile form */}
        <Form
          form={form}
          layout="vertical"
          initialValues={profile}
          onFinish={(values) => updateMutation.mutate(values)}
          style={{ maxWidth: 480 }}
        >
          <Form.Item label="Email">
            <Input value={profile?.email} disabled />
          </Form.Item>

          <Form.Item name="name" label="Display Name" rules={[{ required: true }]}>
            <Input />
          </Form.Item>

          <Form.Item name="bio" label="Bio">
            <TextArea rows={3} maxLength={500} showCount placeholder="Tell your team a bit about yourself" />
          </Form.Item>

          <Form.Item name="phoneNumber" label="Phone Number">
            <Input placeholder="+14155551234" />
          </Form.Item>

          <Divider />

          <Form.Item name="timezone" label="Timezone">
            <Select
              showSearch
              allowClear
              placeholder="Use browser default"
              options={TIMEZONE_OPTIONS}
              filterOption={(input, option) =>
                (option?.label as string)?.toLowerCase().includes(input.toLowerCase())
              }
            />
          </Form.Item>

          <Form.Item name="locale" label="Language & Region">
            <Select
              allowClear
              placeholder="Use browser default"
              options={LOCALE_OPTIONS}
            />
          </Form.Item>

          <Form.Item>
            <Button type="primary" htmlType="submit" loading={updateMutation.isPending}>
              Save Changes
            </Button>
          </Form.Item>
        </Form>
      </Card>
    </div>
  );
};
```

---

## 17. Frontend — User Notification Preferences Page

```typescript
// src/pages/settings/notifications/NotificationPreferencesPage.tsx

import React from 'react';
import { Card, Switch, Typography, Space, Tag, Divider, message } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { profileApi } from '../../../api/profile.api';

export const NotificationPreferencesPage: React.FC = () => {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: profileApi.getNotificationPreferences,
  });

  const updateMutation = useMutation({
    mutationFn: profileApi.updateNotificationPreferences,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notification-preferences'] });
    },
  });

  const handleToggle = (key: string, value: boolean) => {
    updateMutation.mutate({ [key]: value });
  };

  if (isLoading || !data) return null;

  return (
    <div>
      <Typography.Title level={3}>Notification Preferences</Typography.Title>
      <Typography.Paragraph type="secondary">
        Choose which email notifications you receive. Security-critical notifications cannot be disabled.
      </Typography.Paragraph>

      {data.categories.map((category: any) => (
        <Card
          key={category.key}
          title={category.label}
          size="small"
          style={{ marginBottom: 16 }}
        >
          <Typography.Text type="secondary">{category.description}</Typography.Text>
          <Divider style={{ margin: '12px 0' }} />
          {category.items.map((item: any) => (
            <div
              key={item.key}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '8px 0',
              }}
            >
              <Space>
                <Typography.Text>{item.label}</Typography.Text>
                {item.forced && (
                  <Tag icon={<LockOutlined />} color="default">
                    Always on
                  </Tag>
                )}
              </Space>
              <Switch
                checked={item.value}
                disabled={item.forced}
                onChange={(checked) => handleToggle(item.key, checked)}
                loading={updateMutation.isPending}
              />
            </div>
          ))}
        </Card>
      ))}
    </div>
  );
};
```

---

## 18. Frontend — Organization General Settings Page

```typescript
// src/pages/settings/org/OrgGeneralPage.tsx

import React from 'react';
import {
  Card, Form, Input, Button, Typography, Space, Descriptions,
  Tag, message, Divider, Alert,
} from 'antd';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { orgSettingsApi } from '../../../api/org-settings.api';
import { useAbility } from '../../../hooks/useAbility';

export const OrgGeneralPage: React.FC = () => {
  const [nameForm] = Form.useForm();
  const [slugForm] = Form.useForm();
  const queryClient = useQueryClient();
  const ability = useAbility();
  const canEdit = ability.can('update', 'Organization');

  const { data: org, isLoading } = useQuery({
    queryKey: ['org-general'],
    queryFn: orgSettingsApi.getGeneral,
  });

  const updateNameMutation = useMutation({
    mutationFn: (v: { name: string }) => orgSettingsApi.updateName(v.name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-general'] });
      message.success('Organization name updated.');
    },
  });

  const updateSlugMutation = useMutation({
    mutationFn: (v: { slug: string }) => orgSettingsApi.updateSlug(v.slug),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-general'] });
      message.success('Organization URL updated.');
    },
  });

  if (isLoading) return null;

  return (
    <div>
      <Typography.Title level={3}>General</Typography.Title>

      {!canEdit && (
        <Alert
          type="info"
          message="You don't have permission to edit organization settings. Contact an admin."
          style={{ marginBottom: 16 }}
        />
      )}

      <Card title="Organization Details" style={{ marginBottom: 16 }}>
        <Descriptions column={1} size="small">
          <Descriptions.Item label="Plan"><Tag color="blue">{org?.plan}</Tag></Descriptions.Item>
          <Descriptions.Item label="Members">{org?.memberCount}</Descriptions.Item>
          <Descriptions.Item label="Created">{new Date(org?.createdAt).toLocaleDateString()}</Descriptions.Item>
        </Descriptions>
      </Card>

      <Card title="Organization Name" style={{ marginBottom: 16 }}>
        <Form
          form={nameForm}
          layout="vertical"
          initialValues={{ name: org?.name }}
          onFinish={(v) => updateNameMutation.mutate(v)}
          disabled={!canEdit}
        >
          <Form.Item name="name" rules={[{ required: true, min: 2, max: 100 }]}>
            <Input />
          </Form.Item>
          {canEdit && (
            <Button type="primary" htmlType="submit" loading={updateNameMutation.isPending}>
              Update Name
            </Button>
          )}
        </Form>
      </Card>

      <Card title="Organization URL" style={{ marginBottom: 16 }}>
        <Form
          form={slugForm}
          layout="vertical"
          initialValues={{ slug: org?.slug }}
          onFinish={(v) => updateSlugMutation.mutate(v)}
          disabled={!canEdit}
        >
          <Form.Item
            name="slug"
            extra={`Your organization URL: ${window.location.origin}/${org?.slug || '...'}`}
            rules={[{ required: true, min: 2, max: 40 }]}
          >
            <Input addonBefore={`${window.location.origin}/`} />
          </Form.Item>
          {canEdit && (
            <Button type="primary" htmlType="submit" loading={updateSlugMutation.isPending}>
              Update URL
            </Button>
          )}
        </Form>
      </Card>
    </div>
  );
};
```

---

## 19. Frontend — Organization Security Settings Page

```typescript
// src/pages/settings/org/OrgSecurityPage.tsx

import React from 'react';
import {
  Card, Form, Switch, InputNumber, Typography, Button, Space,
  Divider, Alert, message,
} from 'antd';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { orgSettingsApi } from '../../../api/org-settings.api';
import { useAbility } from '../../../hooks/useAbility';

export const OrgSecurityPage: React.FC = () => {
  const [form] = Form.useForm();
  const queryClient = useQueryClient();
  const ability = useAbility();
  const canEdit = ability.can('update', 'Organization');

  const { data: settings, isLoading } = useQuery({
    queryKey: ['org-security'],
    queryFn: orgSettingsApi.getSecurity,
  });

  const updateMutation = useMutation({
    mutationFn: orgSettingsApi.updateSecurity,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-security'] });
      message.success('Security settings updated.');
    },
  });

  if (isLoading || !settings) return null;

  return (
    <div>
      <Typography.Title level={3}>Security</Typography.Title>
      <Typography.Paragraph type="secondary">
        Security policies that apply to all members of your organization.
      </Typography.Paragraph>

      {!canEdit && (
        <Alert type="info" message="Contact an admin to change security settings." style={{ marginBottom: 16 }} />
      )}

      <Form
        form={form}
        layout="vertical"
        initialValues={settings}
        onFinish={(v) => updateMutation.mutate(v)}
        disabled={!canEdit}
      >
        {/* MFA */}
        <Card title="Multi-Factor Authentication" style={{ marginBottom: 16 }}>
          <Form.Item
            name="mfaRequired"
            label="Require MFA for all members"
            valuePropName="checked"
            extra="When enabled, all members must set up MFA to access the organization."
          >
            <Switch />
          </Form.Item>
        </Card>

        {/* Session */}
        <Card title="Session" style={{ marginBottom: 16 }}>
          <Form.Item
            name="sessionTimeoutMinutes"
            label="Session timeout (minutes)"
            extra="Members will be signed out after this period of inactivity. Min: 15 min, Max: 30 days."
          >
            <InputNumber min={15} max={43200} style={{ width: 200 }} />
          </Form.Item>
        </Card>

        {/* Password Policy */}
        <Card title="Password Policy" style={{ marginBottom: 16 }}>
          <Form.Item name={['passwordPolicy', 'minLength']} label="Minimum password length">
            <InputNumber min={8} max={128} style={{ width: 200 }} />
          </Form.Item>
          <Form.Item name={['passwordPolicy', 'requireUppercase']} label="Require uppercase letter" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name={['passwordPolicy', 'requireNumber']} label="Require number" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name={['passwordPolicy', 'requireSpecialChar']} label="Require special character" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Card>

        {/* API Key Policy */}
        <Card title="API Key Policy" style={{ marginBottom: 16 }}>
          <Form.Item
            name="apiKeyMaxAgeDays"
            label="Maximum API key age (days)"
            extra="Leave empty for no expiration. When set, API keys older than this are auto-revoked."
          >
            <InputNumber min={1} max={365} style={{ width: 200 }} placeholder="No limit" />
          </Form.Item>
        </Card>

        {canEdit && (
          <Button type="primary" htmlType="submit" loading={updateMutation.isPending}>
            Save Security Settings
          </Button>
        )}
      </Form>
    </div>
  );
};
```

---

## 20. Frontend — Organization Danger Zone Page

```typescript
// src/pages/settings/org/OrgDangerPage.tsx

import React, { useState } from 'react';
import {
  Card, Typography, Button, Modal, Input, Select, Alert, Space,
  message,
} from 'antd';
import { ExclamationCircleOutlined, WarningOutlined } from '@ant-design/icons';
import { useQuery, useMutation } from '@tanstack/react-query';
import { orgSettingsApi } from '../../../api/org-settings.api';
import { profileApi } from '../../../api/profile.api';

export const OrgDangerPage: React.FC = () => {
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteAccountModalOpen, setDeleteAccountModalOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [newOwner, setNewOwner] = useState('');

  const { data: org } = useQuery({
    queryKey: ['org-general'],
    queryFn: orgSettingsApi.getGeneral,
  });

  const { data: members } = useQuery({
    queryKey: ['org-members'],
    queryFn: orgSettingsApi.getMembers,
  });

  const transferMutation = useMutation({
    mutationFn: orgSettingsApi.transferOwnership,
    onSuccess: () => {
      setTransferModalOpen(false);
      message.success('Ownership transferred.');
    },
  });

  const deleteOrgMutation = useMutation({
    mutationFn: orgSettingsApi.deleteOrg,
    onSuccess: () => {
      message.success('Organization deletion initiated.');
      window.location.href = '/';
    },
  });

  const deleteAccountMutation = useMutation({
    mutationFn: profileApi.requestAccountDeletion,
    onSuccess: (data) => {
      message.info(`Account will be permanently deleted on ${new Date(data.deletionDate).toLocaleDateString()}.`);
    },
  });

  return (
    <div>
      <Typography.Title level={3} type="danger">
        <WarningOutlined /> Danger Zone
      </Typography.Title>

      <Alert
        type="error"
        message="Actions on this page are destructive and may not be reversible."
        style={{ marginBottom: 24 }}
      />

      {/* Transfer Ownership */}
      <Card
        title="Transfer Ownership"
        style={{ marginBottom: 16, borderColor: '#ff4d4f' }}
      >
        <Typography.Paragraph>
          Transfer this organization to another member. You will be demoted to Admin.
        </Typography.Paragraph>
        <Button danger onClick={() => setTransferModalOpen(true)}>
          Transfer Ownership
        </Button>
      </Card>

      {/* Delete Organization */}
      <Card
        title="Delete Organization"
        style={{ marginBottom: 16, borderColor: '#ff4d4f' }}
      >
        <Typography.Paragraph>
          Permanently delete this organization and all its data.
          There is a 30-day grace period during which you can contact support to reverse this.
        </Typography.Paragraph>
        <Button danger type="primary" onClick={() => setDeleteModalOpen(true)}>
          Delete Organization
        </Button>
      </Card>

      {/* Delete Account */}
      <Card
        title="Delete Your Account"
        style={{ borderColor: '#ff4d4f' }}
      >
        <Typography.Paragraph>
          Permanently delete your user account and all associated data.
          You must transfer ownership of any organizations you own first.
          30-day grace period with option to cancel.
        </Typography.Paragraph>
        <Button danger onClick={() => setDeleteAccountModalOpen(true)}>
          Delete Account
        </Button>
      </Card>

      {/* Transfer Modal */}
      <Modal
        title={<><ExclamationCircleOutlined /> Transfer Ownership</>}
        open={transferModalOpen}
        onCancel={() => { setTransferModalOpen(false); setConfirmation(''); }}
        onOk={() => transferMutation.mutate({ newOwnerId: newOwner, confirmationPhrase: confirmation })}
        confirmLoading={transferMutation.isPending}
        okButtonProps={{ danger: true, disabled: confirmation !== org?.name }}
        okText="Transfer"
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <Select
            placeholder="Select new owner"
            style={{ width: '100%' }}
            onChange={setNewOwner}
            options={members?.filter((m: any) => m.role !== 'OWNER').map((m: any) => ({
              label: `${m.user.name} (${m.user.email}) — ${m.role}`,
              value: m.userId,
            }))}
          />
          <Typography.Text>
            Type <Typography.Text strong>{org?.name}</Typography.Text> to confirm:
          </Typography.Text>
          <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
        </Space>
      </Modal>

      {/* Delete Org Modal */}
      <Modal
        title={<><ExclamationCircleOutlined /> Delete Organization</>}
        open={deleteModalOpen}
        onCancel={() => { setDeleteModalOpen(false); setConfirmation(''); }}
        onOk={() => deleteOrgMutation.mutate({ confirmationPhrase: confirmation })}
        confirmLoading={deleteOrgMutation.isPending}
        okButtonProps={{ danger: true, disabled: confirmation !== org?.name }}
        okText="Delete Organization"
      >
        <Alert
          type="error"
          message="This will delete all tools, members, API keys, and data. This action has a 30-day grace period."
          style={{ marginBottom: 16 }}
        />
        <Typography.Text>
          Type <Typography.Text strong>{org?.name}</Typography.Text> to confirm:
        </Typography.Text>
        <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} style={{ marginTop: 8 }} />
      </Modal>

      {/* Delete Account Modal */}
      <Modal
        title={<><ExclamationCircleOutlined /> Delete Your Account</>}
        open={deleteAccountModalOpen}
        onCancel={() => { setDeleteAccountModalOpen(false); setConfirmation(''); }}
        onOk={() => deleteAccountMutation.mutate({ confirmationPhrase: confirmation })}
        confirmLoading={deleteAccountMutation.isPending}
        okButtonProps={{ danger: true, disabled: !confirmation }}
        okText="Delete My Account"
      >
        <Alert
          type="error"
          message="Your account will be suspended immediately and permanently deleted after 30 days. You can cancel within that period."
          style={{ marginBottom: 16 }}
        />
        <Typography.Text>Type your email address to confirm:</Typography.Text>
        <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} style={{ marginTop: 8 }} />
      </Modal>
    </div>
  );
};
```

---

## 21. Frontend — Account Security Page (Password, MFA, Sessions)

```typescript
// src/pages/settings/account-security/AccountSecurityPage.tsx

import React, { useState } from 'react';
import {
  Card, Form, Input, Button, Typography, Table, Tag, Space,
  Popconfirm, message, Divider, Badge, Alert,
} from 'antd';
import {
  LockOutlined, MobileOutlined, DesktopOutlined,
  LogoutOutlined, SafetyOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authApi } from '../../../api/auth.api';
import dayjs from 'dayjs';

export const AccountSecurityPage: React.FC = () => {
  const [passwordForm] = Form.useForm();
  const queryClient = useQueryClient();

  const { data: sessions } = useQuery({
    queryKey: ['sessions'],
    queryFn: authApi.listSessions,
  });

  const { data: mfaStatus } = useQuery({
    queryKey: ['mfa-status'],
    queryFn: authApi.getMfaStatus,
  });

  const changePasswordMutation = useMutation({
    mutationFn: authApi.changePassword,
    onSuccess: () => {
      passwordForm.resetFields();
      message.success('Password changed. All other sessions have been revoked.');
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: authApi.revokeSession,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sessions'] }),
  });

  const revokeAllSessionsMutation = useMutation({
    mutationFn: authApi.revokeAllOtherSessions,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      message.success('All other sessions revoked.');
    },
  });

  return (
    <div>
      <Typography.Title level={3}>Account Security</Typography.Title>

      {/* Password */}
      <Card title={<><LockOutlined /> Change Password</>} style={{ marginBottom: 16 }}>
        <Form
          form={passwordForm}
          layout="vertical"
          onFinish={(v) => changePasswordMutation.mutate(v)}
          style={{ maxWidth: 400 }}
        >
          <Form.Item name="currentPassword" label="Current Password" rules={[{ required: true }]}>
            <Input.Password />
          </Form.Item>
          <Form.Item name="newPassword" label="New Password" rules={[{ required: true, min: 8 }]}>
            <Input.Password />
          </Form.Item>
          <Form.Item
            name="confirmPassword"
            label="Confirm New Password"
            dependencies={['newPassword']}
            rules={[
              { required: true },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                  return Promise.reject(new Error('Passwords do not match.'));
                },
              }),
            ]}
          >
            <Input.Password />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={changePasswordMutation.isPending}>
            Change Password
          </Button>
        </Form>
      </Card>

      {/* MFA */}
      <Card title={<><SafetyOutlined /> Two-Factor Authentication</>} style={{ marginBottom: 16 }}>
        <Space>
          <Badge
            status={mfaStatus?.enabled ? 'success' : 'default'}
            text={mfaStatus?.enabled ? 'Enabled' : 'Not enabled'}
          />
          <Button
            type={mfaStatus?.enabled ? 'default' : 'primary'}
            onClick={() => window.location.href = '/settings/account-security/mfa'}
          >
            {mfaStatus?.enabled ? 'Manage MFA' : 'Enable MFA'}
          </Button>
        </Space>
      </Card>

      {/* Active Sessions */}
      <Card
        title="Active Sessions"
        extra={
          <Popconfirm
            title="Revoke all other sessions?"
            onConfirm={() => revokeAllSessionsMutation.mutate()}
          >
            <Button danger icon={<LogoutOutlined />}>
              Sign Out All Others
            </Button>
          </Popconfirm>
        }
      >
        <Table
          dataSource={sessions || []}
          rowKey="id"
          pagination={false}
          columns={[
            {
              title: 'Device',
              key: 'device',
              render: (_, r: any) => (
                <Space>
                  {r.deviceType === 'mobile' ? <MobileOutlined /> : <DesktopOutlined />}
                  {r.userAgent ? r.userAgent.split('/')[0] : 'Unknown'}
                  {r.isCurrent && <Tag color="green">Current</Tag>}
                </Space>
              ),
            },
            {
              title: 'IP Address',
              dataIndex: 'ipAddress',
            },
            {
              title: 'Last Active',
              dataIndex: 'lastActiveAt',
              render: (d: string) => dayjs(d).fromNow(),
            },
            {
              title: '',
              render: (_, r: any) =>
                !r.isCurrent && (
                  <Popconfirm title="Revoke this session?" onConfirm={() => revokeSessionMutation.mutate(r.id)}>
                    <Button type="text" danger size="small">Revoke</Button>
                  </Popconfirm>
                ),
            },
          ]}
        />
      </Card>
    </div>
  );
};
```

---

## 22. Frontend — Settings Navigation Map

```
REACT ROUTER CONFIGURATION:

<Route path="/settings" element={<SettingsLayout />}>
  {/* Your Account */}
  <Route index element={<Navigate to="profile" />} />
  <Route path="profile" element={<ProfilePage />} />
  <Route path="notifications" element={<NotificationPreferencesPage />} />
  <Route path="account-security" element={<AccountSecurityPage />} />
  <Route path="account-security/mfa" element={<MfaSetupPage />} />

  {/* Organization */}
  <Route path="org/general" element={<OrgGeneralPage />} />
  <Route path="org/members" element={<MembersPage />} />            {/* Separate module */}
  <Route path="org/security" element={<OrgSecurityPage />} />
  <Route path="org/sso" element={<SsoSettingsPage />} />            {/* Auth Module 2 */}
  <Route path="org/ip-rules" element={<IpAllowlistSettings />} />   {/* Network Security */}
  <Route path="org/api-keys" element={<ApiKeysPage />} />           {/* Separate module */}
  <Route path="org/webhooks" element={<WebhookSettingsPage />} />   {/* Webhook Module */}
  <Route path="org/webhooks/:id/deliveries" element={<DeliveryLogPage />} />
  <Route path="org/audit-log" element={<AuditLogPage />} />         {/* Audit Module */}
  <Route path="org/billing" element={<BillingPage />} />            {/* Billing Module */}

  {/* Danger Zone */}
  <Route path="org/danger" element={<OrgDangerPage />} />
</Route>

PAGES THIS MODULE OWNS (implements):
├─ ProfilePage
├─ NotificationPreferencesPage
├─ AccountSecurityPage (+ MfaSetupPage)
├─ OrgGeneralPage
├─ OrgSecurityPage
└─ OrgDangerPage

PAGES THIS MODULE HOSTS (imports from other modules):
├─ MembersPage → from member management module (future)
├─ SsoSettingsPage → from Auth Module 2
├─ IpAllowlistSettings → from Network Security module
├─ ApiKeysPage → from API key management module (future)
├─ WebhookSettingsPage → from Webhook Module
├─ DeliveryLogPage → from Webhook Module
├─ AuditLogPage → from Audit Module
└─ BillingPage → from Billing Module

LAZY LOADING:
├─ All pages under /settings are React.lazy() loaded
├─ Each page is a separate chunk (code splitting)
├─ Sidebar is always loaded (part of SettingsLayout)
├─ Content area: <React.Suspense fallback={<Skeleton />}> wraps <Outlet />
└─ First paint: ~15 KB (layout + sidebar), page content loads on navigation
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  SETTINGS MODULE — THE HUB THAT CONNECTS EVERYTHING                │
│                                                                      │
│  Auth Module 1 (Multi-Tenancy):                                     │
│  ├─ User model → we ADD fields: timezone, locale, bio, phoneNumber │
│  ├─ Organization model → Organization.settings Json already exists  │
│  └─ OrganizationMember → role checks for settings access            │
│                                                                      │
│  Auth Module 2 (Authentication):                                     │
│  ├─ POST /auth/password/change → called from AccountSecurityPage   │
│  ├─ MFA enable/disable → called from AccountSecurityPage           │
│  ├─ SsoSettingsPage → hosted in our layout shell                   │
│  └─ Password policy settings → written here, enforced by Auth      │
│                                                                      │
│  Auth Module 3 (Session):                                           │
│  ├─ List sessions → displayed in AccountSecurityPage               │
│  ├─ Revoke session → called from AccountSecurityPage               │
│  └─ Session timeout setting → written here, enforced by Auth       │
│                                                                      │
│  Auth Module 4 (RBAC):                                              │
│  ├─ @Roles guard on org settings endpoints → ADMIN/OWNER           │
│  ├─ CASL useAbility → show/hide edit buttons in frontend           │
│  └─ Danger zone → OWNER only                                       │
│                                                                      │
│  MT Module 4 (Tenant Provisioning):                                 │
│  ├─ OrgSettingsService → we call it for reads                      │
│  ├─ OrgSettingsController → we extend with more endpoints          │
│  └─ OrgSettings interface → we consume security, branding sections │
│                                                                      │
│  MT Module 5 (Feature Flags):                                       │
│  ├─ FeatureFlag.CUSTOM_BRANDING → gate branding settings           │
│  ├─ FeatureFlag.SSO → gate SSO sidebar item visibility             │
│  └─ Plan-based sidebar items (PRO+, ENTERPRISE)                    │
│                                                                      │
│  Billing Modules:                                                    │
│  ├─ BillingPage → hosted in our layout shell at /settings/billing  │
│  └─ Subscription plan displayed in org general settings             │
│                                                                      │
│  Webhook Module:                                                     │
│  ├─ WebhookSettingsPage → hosted at /settings/org/webhooks         │
│  └─ DeliveryLogPage → hosted at /settings/org/webhooks/:id         │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ AuditLogPage → hosted at /settings/org/audit-log              │
│  ├─ All settings changes emit events → audited                     │
│  └─ Events: user.profile_updated, org.settings_updated,            │
│     org.ownership_transferred, org.deleted, user.deletion_requested │
│                                                                      │
│  Network Security:                                                   │
│  ├─ IpAllowlistSettings → hosted at /settings/org/ip-rules        │
│  └─ ipAllowlistEnabled in security settings → toggles the feature  │
│                                                                      │
│  Email & Notification:                                               │
│  ├─ NotificationPreferenceService.shouldNotify() → called by Email │
│  │   module before sending any notification email                   │
│  └─ Org-level notification flags → master switch per org           │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

```
src/settings/
├── settings.module.ts
├── controllers/
│   ├── profile.controller.ts              # GET/PATCH /me/profile, POST /me/avatar
│   ├── notification-preference.controller.ts # GET/PATCH /me/notifications
│   ├── org-settings.controller.ts         # Org general, security, danger zone
│   └── account-deletion.controller.ts     # POST /me/account/delete, cancel-deletion
├── services/
│   ├── user-profile.service.ts            # Profile CRUD, member profile
│   ├── avatar-upload.service.ts           # Image resize (sharp), file storage
│   ├── notification-preference.service.ts # Per-user notification toggles
│   ├── org-general-settings.service.ts    # Org name, slug, branding
│   ├── org-security-settings.service.ts   # Password policy, MFA enforcement, session timeout
│   └── org-danger.service.ts              # Transfer ownership, delete org, delete account
└── dto/
    └── settings.dto.ts                    # All DTOs
```

```typescript
// src/settings/settings.module.ts

import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

import { ProfileController } from './controllers/profile.controller';
import { NotificationPreferenceController } from './controllers/notification-preference.controller';
import { OrgSettingsController } from './controllers/org-settings.controller';
import { AccountDeletionController } from './controllers/account-deletion.controller';

import { UserProfileService } from './services/user-profile.service';
import { AvatarUploadService } from './services/avatar-upload.service';
import { NotificationPreferenceService } from './services/notification-preference.service';
import { OrgGeneralSettingsService } from './services/org-general-settings.service';
import { OrgSecuritySettingsService } from './services/org-security-settings.service';
import { OrgDangerService } from './services/org-danger.service';

@Module({
  imports: [
    MulterModule.register({
      storage: memoryStorage(),
    }),
  ],
  controllers: [
    ProfileController,
    NotificationPreferenceController,
    OrgSettingsController,
    AccountDeletionController,
  ],
  providers: [
    UserProfileService,
    AvatarUploadService,
    NotificationPreferenceService,
    OrgGeneralSettingsService,
    OrgSecuritySettingsService,
    OrgDangerService,
  ],
  exports: [
    UserProfileService,
    NotificationPreferenceService,
    OrgSecuritySettingsService,
  ],
})
export class SettingsModule {}
```

---

## 25. Caching Strategy

```
CACHE LAYERS:

USER PROFILE:
├─ NOT cached in Redis (updated rarely, queried with DB call)
├─ Frontend: @tanstack/react-query with staleTime: 5 * 60 * 1000 (5 min)
└─ Rationale: profile is read mostly by the owner, low-QPS

NOTIFICATION PREFERENCES:
├─ NOT cached in Redis (queried per-email-send, low frequency)
├─ Frontend: staleTime: 10 * 60 * 1000 (10 min)
└─ Rationale: notification service calls shouldNotify() per email, which
│  is low-frequency (not per-request). DB lookup is fine.

ORGANIZATION SECURITY SETTINGS:
├─ CACHED in Redis: org:{orgId}:security_settings
├─ TTL: 5 minutes
├─ Invalidated on: org.security_settings_updated event
├─ WHY: security settings are read on EVERY auth request
│  (password policy check, session timeout check, MFA enforcement check)
│  This is a hot path — Redis lookup is 0.1ms vs. 5ms Prisma
└─ Cache-aside pattern: read Redis → miss → read DB → write Redis

ORGANIZATION GENERAL:
├─ NOT cached (read only on settings page, low-QPS)
└─ Frontend: staleTime: 5 * 60 * 1000 (5 min)
```

---

## 26. Testing Strategy

```
UNIT TESTS (~40 tests):

UserProfileService:
├─ getProfile: returns all fields
├─ updateProfile: valid timezone → accepted
├─ updateProfile: invalid timezone → BadRequestException
├─ updateProfile: valid locale → accepted
├─ updateProfile: unsupported locale → BadRequestException
├─ updateProfile: name too long → BadRequestException
├─ updateProfile: bio > 500 chars → BadRequestException
├─ updateProfile: invalid E.164 phone → BadRequestException
├─ updateProfile: null timezone → clears (use browser default)
├─ getMemberProfile: same org → returns profile
├─ getMemberProfile: different org → NotFoundException

AvatarUploadService:
├─ uploadAvatar: valid JPEG → resized, WebP, 256x256, URL returned
├─ uploadAvatar: valid PNG → same
├─ uploadAvatar: GIF → same
├─ uploadAvatar: >5 MB → BadRequestException
├─ uploadAvatar: unsupported MIME → BadRequestException
├─ uploadAvatar: no file → BadRequestException
├─ uploadAvatar: corrupt image → BadRequestException
├─ uploadAvatar: old avatar deleted

NotificationPreferenceService:
├─ getPreferences: no existing row → creates defaults (all true)
├─ getPreferences: returns categorized structure
├─ updatePreferences: toggle field → updated
├─ updatePreferences: forced-on field set false → silently ignored
├─ shouldNotify: forced-on field → always true
├─ shouldNotify: no prefs row → true (defaults)
├─ shouldNotify: field set false → false

OrgGeneralSettingsService:
├─ updateName: valid → updated, event emitted
├─ updateName: <2 chars → BadRequestException
├─ updateSlug: valid → updated
├─ updateSlug: reserved slug → BadRequestException
├─ updateSlug: taken slug → ConflictException
├─ updateSlug: invalid chars → BadRequestException
├─ updateBranding: valid hex color → accepted
├─ updateBranding: invalid color → BadRequestException

OrgSecuritySettingsService:
├─ getSecuritySettings: merges defaults with stored
├─ updateSecuritySettings: valid session timeout → stored
├─ updateSecuritySettings: <15 min timeout → BadRequestException
├─ updateSecuritySettings: MFA enabled → event emitted
├─ updateSecuritySettings: Redis cache invalidated

OrgDangerService:
├─ transferOwnership: valid → roles swapped, event emitted
├─ transferOwnership: non-owner → ForbiddenException
├─ transferOwnership: wrong confirmation → BadRequestException
├─ transferOwnership: target not member → NotFoundException
├─ deleteOrganization: valid → soft-deleted
├─ deleteOrganization: wrong confirmation → BadRequestException
├─ requestAccountDeletion: owns org → must transfer first
├─ requestAccountDeletion: valid → suspended, deletion date set
├─ cancelAccountDeletion: valid → reactivated

INTEGRATION TESTS (~12 tests):
├─ Profile CRUD via API (create, read, update)
├─ Avatar upload via multipart POST → file exists on disk
├─ Notification preferences CRUD via API
├─ Org settings update with RBAC (ADMIN succeeds, MEMBER fails)
├─ Ownership transfer end-to-end
├─ Org deletion end-to-end (soft-delete)
├─ Account deletion request + cancel
├─ Security settings cache invalidation (Redis cleared)
├─ Branding update with feature flag check (ENTERPRISE passes, PRO fails)
├─ Slug uniqueness enforcement

E2E TESTS (~5 tests):
├─ SettingsModule bootstraps successfully
├─ Navigate /settings → sidebar renders, profile page loads
├─ Update profile → changes reflected in re-fetch
├─ Org security settings → toggle MFA enforcement → persisted
├─ Danger zone → transfer ownership flow with confirmation
```

---

## 27. Security Considerations

```
SECURITY CHECKLIST:

□ Avatar upload:
│  ├─ File type validated by MIME type AND magic bytes (sharp rejects non-images)
│  ├─ Max 5 MB upload (prevent DoS via large files)
│  ├─ EXIF stripped (prevent GPS/metadata leaks)
│  ├─ Output is always WebP (no SVG — prevents XSS via SVG scripts)
│  ├─ Memory storage (original never written to disk)
│  └─ Filename: userId-random.webp (no user-controlled filenames)

□ Profile updates:
│  ├─ Name: plain text, max 100 chars
│  ├─ Bio: plain text, max 500 chars, no HTML/markdown
│  ├─ Phone: E.164 regex validation
│  ├─ Timezone: validated against IANA database
│  ├─ Locale: validated against supported list
│  └─ All strings sanitized by NestJS validation pipe

□ Slug updates:
│  ├─ Lowercase alphanumeric + hyphens only
│  ├─ Reserved words blocked (admin, api, app, etc.)
│  ├─ Uniqueness checked in DB
│  └─ Prevents path traversal and URL injection

□ Danger zone:
│  ├─ Confirmation phrase required (type org name / email)
│  ├─ Ownership transfer: only OWNER role
│  ├─ Org deletion: only OWNER role, 30-day soft-delete
│  ├─ Account deletion: must transfer orgs first
│  └─ All actions fully audited

□ Security settings:
│  ├─ Changes emit events → enforced by Auth module
│  ├─ MFA enforcement: existing members get grace period
│  ├─ Session timeout: enforced on NEXT request (not retroactive)
│  └─ Redis cache invalidated immediately on change

□ Notification preferences:
│  ├─ Security-critical notifications cannot be disabled
│  │   (emailOnSuspiciousLogin, emailOnPasswordChange)
│  ├─ Forced-on fields: update silently ignored (no error)
│  └─ Frontend shows "Always on" lock icon

□ RBAC:
│  ├─ User settings: no role check (it's YOUR account)
│  ├─ Org read: ALL roles (transparency)
│  ├─ Org write: ADMIN + OWNER
│  ├─ Danger zone: OWNER only
│  └─ Frontend disables fields + hides buttons for insufficient role
```

---

## 28. Observability & Metrics

```
PROMETHEUS COUNTERS:
├─ profile_updates_total                          — profile save count
├─ avatar_uploads_total{status}                   — success/failure
├─ notification_preferences_updates_total         — notification pref changes
├─ org_settings_updates_total{section}            — general/security/branding
├─ ownership_transfers_total                      — ownership transfers
├─ org_deletions_total                            — org soft-deletes
├─ account_deletions_requested_total              — GDPR requests
├─ account_deletions_canceled_total               — GDPR cancellations

HISTOGRAMS:
├─ avatar_processing_duration_seconds             — sharp resize time
├─ settings_api_duration_seconds{endpoint}        — API response time

ALERTS:
├─ avatar_uploads_total{status="error"} rate > 10/hour → image processing issues
├─ org_deletions_total rate > 5/day → unusual deletion activity
├─ account_deletions_requested_total rate > 10/day → investigate
└─ org_settings_updates_total{section="security"} rate > 20/hour → settings thrashing
```

---

## 29. Execution Order

### Phase P1 — Schema & Profile Service (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Migration: add timezone, locale, bio, phoneNumber, deletionRequestedAt to User | 1h | — |
| P1.2 | Prisma schema: UserNotificationPreference model | 1h | — |
| P1.3 | UserProfileService (get, update, member profile) | 2h | P1.1 |
| P1.4 | AvatarUploadService (sharp resize, file storage) | 2h | P1.3 |
| P1.5 | NotificationPreferenceService (get, update, shouldNotify, categorize) | 2h | P1.2 |
| P1.6 | Unit tests: profile, avatar, notification prefs | 3h | P1.3-P1.5 |

### Phase P2 — Org Settings Services (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | OrgGeneralSettingsService (name, slug, branding) | 2h | — |
| P2.2 | OrgSecuritySettingsService (policies, Redis cache invalidation) | 2.5h | — |
| P2.3 | OrgDangerService (transfer, delete org, delete account) | 3h | — |
| P2.4 | Unit tests: org general, security, danger | 3h | P2.1-P2.3 |

### Phase P3 — API Layer (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | DTOs: all validation classes | 1h | — |
| P3.2 | ProfileController + NotificationPreferenceController | 1.5h | P1.3, P1.5 |
| P3.3 | OrgSettingsController (general, security, danger zone) | 2h | P2.1-P2.3 |
| P3.4 | AccountDeletionController | 0.5h | P2.3 |
| P3.5 | SettingsModule definition (wire everything) | 0.5h | All |

### Phase P4 — Frontend (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | API clients: profileApi, orgSettingsApi, authApi | 1.5h | P3.2-P3.3 |
| P4.2 | SettingsLayout (sidebar, mobile drawer, Outlet) | 2h | — |
| P4.3 | ProfilePage (form, avatar upload, timezone/locale) | 2.5h | P4.1 |
| P4.4 | NotificationPreferencesPage (categorized switches) | 1.5h | P4.1 |
| P4.5 | AccountSecurityPage (password, MFA, sessions) | 2.5h | P4.1 |
| P4.6 | OrgGeneralPage (name, slug, branding) | 2h | P4.1 |
| P4.7 | OrgSecurityPage (policies form) | 2h | P4.1 |
| P4.8 | OrgDangerPage (transfer, delete org, delete account) | 2.5h | P4.1 |
| P4.9 | React Router wiring (all settings routes, lazy loading) | 1h | P4.2-P4.8 |

### Phase P5 — Integration & E2E Testing (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | Integration tests: APIs, RBAC, avatar upload, cache invalidation | 3.5h | All |
| P5.2 | E2E tests: module bootstrap, navigation, flows | 2h | All |

### Total Estimated Effort: ~50 hours (~6.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `sharp` | `^0.33.x` | Image resize, crop, format conversion (avatar) | ❌ NEW |
| `multer` | `^1.4.x` | Multipart file upload handling | ❌ NEW (via @nestjs/platform-express) |
| `@nestjs/platform-express` | `^11.x` | NestJS HTTP adapter (includes multer types) | ✅ |
| `@nestjs/event-emitter` | `^2.x` | Domain event emission | ✅ |
| `@nestjs/swagger` | `^8.x` | API docs | ✅ |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `react-router-dom` | `^6.x` | Routing (settings routes) | ✅ |
| `dayjs` | `^1.x` | Date formatting | ✅ |
| `class-validator` | `^0.14.x` | DTO validation | ✅ |
| `class-transformer` | `^0.5.x` | DTO transformation | ✅ |
| `ioredis` | `^5.x` | Redis for security settings cache | ✅ |

New npm dependencies: **2** — `sharp` (image processing) and `multer` (file upload, typically bundled with `@nestjs/platform-express` which is already installed — may only need `@types/multer`).

---

> **This is the settings hub that ties the entire product together.** Every other module has its own settings page — this module provides the shell they all live in, plus the user-facing features no other module covers: profile management, notification preferences, security policy configuration, and the dangerous but necessary ownership transfer and deletion flows.

> **The pattern is "hub and spoke."** This module owns the sidebar, the layout, and the pages listed above. Every other settings page (billing, webhooks, IP rules, SSO, audit log) is imported from its own module and rendered inside this layout. Adding a new settings page = add one route + one sidebar item. No other changes needed.

> **2 new npm dependencies** (sharp + multer types). Everything else is already installed from prior modules.
