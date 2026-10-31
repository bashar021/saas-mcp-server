# Onboarding & Setup Wizard — The First Five Minutes

**Status:** In progress (2026-11-01). Ordered, versioned tenant progress and paid-plan validation are implemented; endpoint behavior/concurrency evidence remains open.

## Execution amendment — 2026-10-26

- **Plan ID / stage:** ONBOARD / H; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** LIFE, SET. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own resumable onboarding UX over existing tenant APIs.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Persist server-side completion per tenant; UI progress cannot grant entitlements or bypass runtime policy. Billing onboarding is optional until billing launch.
- **Acceptance gate:** Refresh, duplicate submission and two users editing onboarding recover consistently; users cannot complete steps for another organization.
- **B70.4 implementation update — 2026-11-01:** The paid-plan step now requires a tenant-owned TRIALING/ACTIVE/PAST_DUE/PAUSED subscription whose product plan matches the organization’s reconciled plan. FREE remains valid without a paid subscription. Behavior/concurrency evidence remains open.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partially implemented in backend; completion gates remain — see implementation-status.html
> **Last updated**: 2026-10-31
> **Scope**: The guided post-signup experience that converts a new registration into an activated, productive tenant. Covers: the multi-step setup wizard (org profile completion, invite teammates, create first tool, connect first backend, choose plan), the persistent onboarding checklist that tracks completion across sessions, the contextual product tour (tooltip walkthrough of the dashboard), onboarding state tracking (DB model + API), email verification nudge, profile completion prompt, and the "empty state" patterns that guide users when they have zero content. This is the single most impactful module for activation and retention.  
> **NOT to be confused with**: The registration flow itself (`POST /auth/register` — already defined in Auth Module 2). This module begins WHERE registration ends — after the user has an account and an org, but before they've done anything useful with it.  
> **Depends on**: LIFE, SET; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · BullMQ (async welcome jobs) · React 19 · Ant Design 5 · react-joyride (product tour) · framer-motion (step transitions) · react-router-dom v6

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Onboarding Pipeline](#2-architecture-overview--the-onboarding-pipeline)
3. [Design Decisions — Wizard vs. Checklist vs. Tour](#3-design-decisions--wizard-vs-checklist-vs-tour)
4. [Onboarding State Model — Tracking Completion](#4-onboarding-state-model--tracking-completion)
5. [The Setup Wizard — Step-by-Step Flow](#5-the-setup-wizard--step-by-step-flow)
6. [Wizard Step 1: Welcome & Org Profile](#6-wizard-step-1-welcome--org-profile)
7. [Wizard Step 2: Invite Your Team](#7-wizard-step-2-invite-your-team)
8. [Wizard Step 3: Create Your First Tool](#8-wizard-step-3-create-your-first-tool)
9. [Wizard Step 4: Connect a Backend Service](#9-wizard-step-4-connect-a-backend-service)
10. [Wizard Step 5: Choose Your Plan](#10-wizard-step-5-choose-your-plan)
11. [The Persistent Onboarding Checklist](#11-the-persistent-onboarding-checklist)
12. [The Product Tour — Contextual Tooltips](#12-the-product-tour--contextual-tooltips)
13. [Empty States — Guiding Users When Content is Zero](#13-empty-states--guiding-users-when-content-is-zero)
14. [Email Verification Nudge](#14-email-verification-nudge)
15. [Backend — OnboardingState Service](#15-backend--onboardingstate-service)
16. [Backend — Onboarding Controller](#16-backend--onboarding-controller)
17. [Backend — Onboarding Event Listeners](#17-backend--onboarding-event-listeners)
18. [Frontend — Wizard Shell & Step Components](#18-frontend--wizard-shell--step-components)
19. [Frontend — Onboarding Checklist Component](#19-frontend--onboarding-checklist-component)
20. [Frontend — Product Tour with react-joyride](#20-frontend--product-tour-with-react-joyride)
21. [Frontend — Empty State Components](#21-frontend--empty-state-components)
22. [How This Module Connects to All Others](#22-how-this-module-connects-to-all-others)
23. [NestJS Module Architecture](#23-nestjs-module-architecture)
24. [Activation Metrics & Analytics](#24-activation-metrics--analytics)
25. [Security Considerations](#25-security-considerations)
26. [Caching Strategy](#26-caching-strategy)
27. [Testing Strategy](#27-testing-strategy)
28. [Observability & Metrics](#28-observability--metrics)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — POST-SIGNUP EXPERIENCE:
├─ User fills out: name, email, password, organizationName
├─ POST /auth/register → creates User + Organization + Membership(OWNER)
├─ User is logged in, JWT issued, org context set
│
│  THEN WHAT?
│  ├─ User lands on dashboard
│  ├─ Dashboard has ZERO content (no tools, no members, no services)
│  ├─ No guidance on what to do next
│  ├─ No checklist, no wizard, no tour
│  ├─ User sees empty tables and blank pages
│  └─ User bounces → never comes back
│
│  INDUSTRY DATA (typical SaaS):
│  ├─ 40-60% of trial users never return after signup
│  ├─ Users who complete onboarding are 2-3x more likely to convert
│  ├─ Time-to-first-value is the #1 predictor of retention
│  ├─ Guided onboarding reduces support tickets by 30-50%
│  └─ "Aha moment" within first session = 80%+ retention
│
│  WHAT EXISTS BUT ISN'T CONNECTED:
│  ├─ Invitation system (POST /admin/invitations) — never prompted
│  ├─ Tool CRUD — never guided
│  ├─ Backend service endpoints — never introduced
│  ├─ Profile fields (timezone, avatar, bio) — never asked for
│  ├─ Plan upgrade flow — never surfaced during first session
│  ├─ Welcome email template — sent but points to empty dashboard
│  └─ All the building blocks exist; nobody assembled them

THIS MODULE PROVIDES:
├─ Setup Wizard: 5-step guided flow immediately after signup
│  ├─ Step 1: Complete org profile (logo, description, industry)
│  ├─ Step 2: Invite teammates (up to plan limit)
│  ├─ Step 3: Create first MCP tool (guided, with templates)
│  ├─ Step 4: Connect a backend service (the "aha moment")
│  └─ Step 5: Choose a plan (or stay on free)
├─ Persistent Checklist: survives sessions, visible until completed
├─ Product Tour: contextual tooltips on first dashboard visit
├─ Empty States: meaningful CTAs on every page with zero content
├─ Verification Nudge: gentle reminder to verify email
└─ Activation Tracking: know exactly where users drop off
```

---

## 2. Architecture Overview — The Onboarding Pipeline

```
┌──────────────────────────────────────────────────────────────────────┐
│  THE ONBOARDING PIPELINE                                            │
│                                                                      │
│  ┌──────────┐   ┌─────────────┐   ┌─────────────┐   ┌───────────┐ │
│  │ REGISTER │──▶│ SETUP       │──▶│ CHECKLIST   │──▶│ ACTIVATED │ │
│  │          │   │ WIZARD      │   │ (persistent)│   │           │ │
│  │ Auth     │   │ 5 steps     │   │ 8 items     │   │ Retained  │ │
│  │ Module 2 │   │ (skippable) │   │ track %     │   │ user      │ │
│  └──────────┘   └─────────────┘   └─────────────┘   └───────────┘ │
│       │              │                   │                  │       │
│       │              │                   │                  │       │
│       ▼              ▼                   ▼                  ▼       │
│  ┌──────────┐   ┌─────────────┐   ┌─────────────┐   ┌───────────┐ │
│  │ Welcome  │   │ Product     │   │ Empty State  │   │ Full      │ │
│  │ Email    │   │ Tour        │   │ CTAs         │   │ Dashboard │ │
│  │ (exists) │   │ (tooltips)  │   │ (guidance)   │   │ (content) │ │
│  └──────────┘   └─────────────┘   └─────────────┘   └───────────┘ │
│                                                                      │
│  STATE MACHINE:                                                      │
│                                                                      │
│  NOT_STARTED ──▶ WIZARD_IN_PROGRESS ──▶ WIZARD_COMPLETED           │
│       │               │                       │                     │
│       │               │(skip)                 │                     │
│       │               ▼                       ▼                     │
│       │          WIZARD_SKIPPED         CHECKLIST_ACTIVE            │
│       │               │                       │                     │
│       │               ▼                       │                     │
│       │          CHECKLIST_ACTIVE              │                     │
│       │               │                       │                     │
│       └───────────────┴───────────────────────┘                     │
│                       │                                              │
│                       ▼                                              │
│                  COMPLETED (all checklist items done)                │
│                       │                                              │
│                       ▼                                              │
│                  DISMISSED (user clicked "dismiss forever")          │
│                                                                      │
│  DB MODEL: OnboardingState (per-org, tracks wizard + checklist)     │
│  CACHE: Redis platform:onboarding:{orgId} (60s TTL)                │
│  EVENTS: onboarding.wizard_started, .step_completed, .completed    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Wizard vs. Checklist vs. Tour

### All Three — Layered Approach

```
OPTION A: WIZARD ONLY (linear, blocking)
├─ Pros: high completion rate (modal, focused)
├─ Cons: annoying if user wants to explore freely
├─ Cons: if user drops mid-wizard, progress lost
├─ Cons: can't come back to it later
└─ VERDICT: ❌ Too rigid alone

OPTION B: CHECKLIST ONLY (non-blocking, persistent)
├─ Pros: user can do things in any order
├─ Pros: survives sessions, always visible
├─ Cons: no guidance on HOW to do each item
├─ Cons: lower completion rate (easy to ignore)
└─ VERDICT: ❌ Not enough guidance alone

OPTION C: PRODUCT TOUR ONLY (tooltips, contextual)
├─ Pros: teaches the UI in-context
├─ Cons: doesn't drive ACTION (just shows features)
├─ Cons: dismissed once, gone forever
└─ VERDICT: ❌ Insufficient for activation alone

OPTION D: ALL THREE, LAYERED ← CHOSEN
├─ Layer 1: Setup Wizard (immediately after signup, 5 steps)
│  ├─ Runs ONCE, skippable at any step
│  ├─ Each step completes a checklist item automatically
│  ├─ Covers the critical first 5 minutes
│  └─ Goal: get user to "aha moment" (first tool connected)
│
├─ Layer 2: Persistent Checklist (after wizard, until completed/dismissed)
│  ├─ 8 items (wizard covers 5, plus 3 more)
│  ├─ Survives sessions, shows completion %
│  ├─ Collapsible card on dashboard
│  ├─ Auto-completed by event listeners
│  └─ Goal: drive adoption over first week
│
├─ Layer 3: Product Tour (on first dashboard visit after wizard)
│  ├─ 6-8 tooltip steps pointing at UI elements
│  ├─ Uses react-joyride for positioning + highlighting
│  ├─ Runs once, dismissable
│  └─ Goal: orient user in the dashboard layout
│
├─ Layer 4: Empty States (always, when content count = 0)
│  ├─ Every list page shows meaningful CTA when empty
│  ├─ "Create your first tool" instead of empty table
│  ├─ Not part of onboarding state — purely UI
│  └─ Goal: prevent dead-end pages

WHY THIS PATTERN:
├─ Slack: uses wizard (workspace setup) + checklist + tour
├─ Linear: uses wizard (team setup) + checklist
├─ Notion: uses wizard + empty states + templates
├─ GitHub: uses checklist (repo setup) + empty states
├─ Every successful SaaS uses 2-3 layers of onboarding
└─ Single-layer onboarding has <40% activation; multi-layer >60%
```

---

## 4. Onboarding State Model — Tracking Completion

### Prisma Schema

```prisma
// prisma/schema.prisma

enum OnboardingStatus {
  NOT_STARTED
  WIZARD_IN_PROGRESS
  WIZARD_COMPLETED
  WIZARD_SKIPPED
  CHECKLIST_ACTIVE
  COMPLETED
  DISMISSED
}

model OnboardingState {
  id               String            @id @default(cuid())
  organizationId   String            @unique
  organization     Organization      @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  status           OnboardingStatus  @default(NOT_STARTED)

  // Wizard progress
  wizardCurrentStep Int              @default(0)     // 0-4 (5 steps)
  wizardStartedAt   DateTime?
  wizardCompletedAt DateTime?
  wizardSkippedAt   DateTime?

  // Checklist items (8 booleans)
  orgProfileCompleted       Boolean @default(false)
  emailVerified             Boolean @default(false)
  teamInviteSent            Boolean @default(false)
  firstToolCreated          Boolean @default(false)
  firstBackendConnected     Boolean @default(false)
  planSelected              Boolean @default(false)
  firstToolExecuted         Boolean @default(false)
  apiKeyCreated             Boolean @default(false)

  // Tour
  productTourCompleted      Boolean @default(false)
  productTourDismissedAt    DateTime?

  // Metadata
  completedAt               DateTime?     // When all checklist items = true
  dismissedAt               DateTime?     // When user clicked "dismiss forever"
  completionPercentage      Int     @default(0)  // Cached 0-100

  createdAt                 DateTime @default(now())
  updatedAt                 DateTime @updatedAt

  @@map("onboarding_states")
}
```

```
WHY PER-ORG (NOT PER-USER):

├─ Onboarding tracks ORGANIZATION activation, not individual user setup
├─ The OWNER who registers is the one who onboards the org
├─ Other members (invited later) don't see the wizard — they have a lighter flow
├─ If the owner leaves, the org's onboarding state persists
├─ Per-org matches how Slack, Linear, Notion do it
│
│  EXCEPTION: personal onboarding items (email verification, profile)
│  ├─ These are tracked on the User model directly
│  ├─ emailVerified → already tracked as User.status (PENDING_VERIFICATION vs ACTIVE)
│  ├─ Profile completion → computed from non-null fields
│  └─ The OnboardingState checklist items MIRROR these for convenience

WHEN IS ONBOARDING STATE CREATED:
├─ Trigger: tenant.provisioned event (from Tenant Provisioning module)
├─ Created in the org-provision background job, alongside default settings
├─ Initial status: NOT_STARTED
├─ Wizard auto-starts on first dashboard load (frontend checks state)
└─ If status is NOT_STARTED or WIZARD_IN_PROGRESS → show wizard
```

---

## 5. The Setup Wizard — Step-by-Step Flow

```
THE FIVE STEPS:

┌─────────────────────────────────────────────────────────┐
│  SETUP WIZARD (modal overlay, 5 steps)                 │
│                                                         │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐  │
│  │ 1.       │ │ 2.       │ │ 3.       │ │ 4.       │  │
│  │ Welcome  │→│ Invite   │→│ First    │→│ Connect  │  │
│  │ & Org    │ │ Team     │ │ Tool     │→│ Backend  │  │
│  │ Profile  │ │          │ │          │ │          │  │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘  │
│       ↓                                       ↓        │
│  ┌──────────┐                                          │
│  │ 5.       │  [Skip for now] always visible           │
│  │ Choose   │  Skipping any step → marks wizard as     │
│  │ Plan     │  WIZARD_SKIPPED → opens CHECKLIST_ACTIVE │
│  └──────────┘                                          │
│                                                         │
│  PROGRESS BAR: ████░░░░░░ Step 2 of 5                  │
│                                                         │
│  Each step:                                             │
│  ├─ Has a primary CTA ("Continue" / "Create Tool")     │
│  ├─ Has a skip link ("Skip for now")                   │
│  ├─ Saves progress to backend on each step completion  │
│  ├─ Auto-completes the corresponding checklist item    │
│  └─ Can be resumed if user closes the browser mid-step │
└─────────────────────────────────────────────────────────┘

SKIP BEHAVIOR:
├─ "Skip for now" on any step → skip JUST that step (move to next)
├─ "Skip entire wizard" → skip ALL remaining steps
├─ Both mark status = WIZARD_SKIPPED
├─ Skipped items appear in the persistent checklist as incomplete
├─ User can always complete them later from the checklist
└─ NO penalty for skipping — wizard should feel helpful, not blocking

RESUME BEHAVIOR:
├─ If user closes browser during wizard → resume from last completed step
├─ wizardCurrentStep is persisted in DB on each step completion
├─ On next dashboard load: if WIZARD_IN_PROGRESS → open wizard at saved step
├─ If >7 days since wizard started → auto-skip to checklist (user isn't interested)
└─ Prevents annoying "finish the wizard!" on every login
```

---

## 6. Wizard Step 1: Welcome & Org Profile

```
STEP 1: WELCOME & ORG PROFILE COMPLETION
─────────────────────────────────────────

┌────────────────────────────────────────────────────────────────┐
│  Welcome to MCP, {userName}! 🎉                                │
│                                                                 │
│  Let's set up {orgName} in a few quick steps.                  │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  Organization Logo                                        │  │
│  │  [Upload Logo]  (drag & drop or click, 256x256 WebP)    │  │
│  │                                                           │  │
│  │  Organization Name: [Acme Corp          ] (pre-filled)   │  │
│  │  Slug:              [acme-corp          ] (pre-filled)    │  │
│  │                                                           │  │
│  │  Industry:          [Select...          ▼]               │  │
│  │     • Technology    • Finance    • Healthcare             │  │
│  │     • E-commerce    • Education  • Media                  │  │
│  │     • Government    • Other: ___________                  │  │
│  │                                                           │  │
│  │  Org Size:          [Select...          ▼]               │  │
│  │     • Just me       • 2-10      • 11-50                  │  │
│  │     • 51-200        • 201-1000  • 1000+                  │  │
│  │                                                           │  │
│  │  What will you use MCP for? (optional)                   │  │
│  │  [ ] API integration     [ ] AI tool hosting              │  │
│  │  [ ] Internal tools      [ ] Customer-facing tools        │  │
│  │  [ ] Data processing     [ ] Other: __________            │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                 │
│  [Continue →]                           [Skip for now]         │
└────────────────────────────────────────────────────────────────┘

BACKEND:
├─ Saves to: PATCH /organizations/:id (existing endpoint)
│  ├─ New fields on Organization model:
│  │  ├─ industry       String?   (enum-like but stored as string for flexibility)
│  │  ├─ orgSize        String?   (stored as string: "1", "2-10", "11-50", etc.)
│  │  └─ useCases       String[]  (array of use case strings)
│  └─ Logo upload: existing avatar upload flow from Settings plan (sharp → WebP)
│
├─ On completion:
│  ├─ PATCH /onboarding/step { step: 0, completed: true }
│  ├─ Sets orgProfileCompleted = true
│  ├─ Advances wizardCurrentStep to 1
│  └─ Emits: onboarding.step_completed { step: 'org_profile' }
│
├─ WHY COLLECT INDUSTRY + ORG SIZE:
│  ├─ Product analytics: know who uses the product
│  ├─ Sales qualification: prioritize Enterprise prospects
│  ├─ Feature prioritization: build what large segments need
│  ├─ Marketing segmentation: targeted content
│  └─ Support routing: different playbooks per segment
```

---

## 7. Wizard Step 2: Invite Your Team

```
STEP 2: INVITE YOUR TEAM
─────────────────────────

┌────────────────────────────────────────────────────────────────┐
│  Invite your team to {orgName}                                  │
│                                                                 │
│  MCP works best with your team. Invite them now or later.      │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  Email                          Role                      │  │
│  │  ┌─────────────────────────┐   ┌──────────┐              │  │
│  │  │ alice@acme.com          │   │ ADMIN  ▼ │  [✕ Remove]  │  │
│  │  └─────────────────────────┘   └──────────┘              │  │
│  │  ┌─────────────────────────┐   ┌──────────┐              │  │
│  │  │ bob@acme.com            │   │ MEMBER ▼ │  [✕ Remove]  │  │
│  │  └─────────────────────────┘   └──────────┘              │  │
│  │  ┌─────────────────────────┐   ┌──────────┐              │  │
│  │  │                         │   │ MEMBER ▼ │              │  │
│  │  └─────────────────────────┘   └──────────┘              │  │
│  │                                                           │  │
│  │  [+ Add another]                                          │  │
│  │                                                           │  │
│  │  Your plan: FREE (up to 3 members)                       │  │
│  │  ░░░░░░░░░░ 1/3 seats used                              │  │
│  │  Need more? Upgrade your plan in Step 5.                 │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                 │
│  Or share an invite link:                                       │
│  ┌──────────────────────────────────────────────┐              │
│  │ https://app.mcp.com/join/acme-corp/abc123    │ [Copy]      │
│  └──────────────────────────────────────────────┘              │
│                                                                 │
│  [Send Invites & Continue →]                [Skip for now]     │
└────────────────────────────────────────────────────────────────┘

BACKEND:
├─ Uses: POST /admin/invitations (existing endpoint from Tenant Provisioning)
│  ├─ Validates: plan-based member limit (FREE=3, STARTER=10, etc.)
│  ├─ Sends invitation email with signed token (7-day expiry)
│  ├─ Creates Invitation record in DB
│  └─ Deduplicates: won't send if invitation already pending for that email
│
├─ Invite link feature (NEW):
│  ├─ POST /admin/invitations/link → generates a shareable invite URL
│  ├─ Link contains: orgSlug + random token (32 bytes, URL-safe base64)
│  ├─ Stored in DB: InvitationLink model (orgId, token, role, expiresAt, maxUses)
│  ├─ Default: MEMBER role, expires in 7 days, max 10 uses
│  ├─ Anyone with the link can join (no email-specific)
│  └─ Can be revoked by ADMIN/OWNER
│
├─ On completion:
│  ├─ PATCH /onboarding/step { step: 1, completed: true }
│  ├─ Sets teamInviteSent = true (if ≥1 invite sent)
│  ├─ Advances wizardCurrentStep to 2
│  └─ Emits: onboarding.step_completed { step: 'invite_team', inviteCount: N }
│
├─ ROLE SELECTOR:
│  ├─ Only shows roles the inviter can assign (OWNER can assign ADMIN)
│  ├─ Default: MEMBER
│  ├─ No OWNER option (ownership transfer is a separate flow)
│  └─ No VIEWER option in wizard (too confusing for first-time users)
```

### InvitationLink Schema

```prisma
model InvitationLink {
  id               String       @id @default(cuid())
  organizationId   String
  organization     Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  token            String       @unique
  role             OrgRole      @default(MEMBER)
  maxUses          Int          @default(10)
  usedCount        Int          @default(0)
  expiresAt        DateTime
  createdById      String
  createdBy        User         @relation(fields: [createdById], references: [id])
  revokedAt        DateTime?
  createdAt        DateTime     @default(now())

  @@index([token])
  @@index([organizationId])
  @@map("invitation_links")
}
```

---

## 8. Wizard Step 3: Create Your First Tool

```
STEP 3: CREATE YOUR FIRST TOOL
───────────────────────────────

┌────────────────────────────────────────────────────────────────┐
│  Create your first MCP tool                                     │
│                                                                 │
│  Tools are what your AI agents can call. Start with a template │
│  or build from scratch.                                         │
│                                                                 │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │  START FROM A TEMPLATE:                                  │   │
│  │                                                          │   │
│  │  ┌────────────┐ ┌────────────┐ ┌────────────┐          │   │
│  │  │ 🔍         │ │ 📊         │ │ 📝         │          │   │
│  │  │ Data       │ │ Analytics  │ │ Content    │          │   │
│  │  │ Lookup     │ │ Query      │ │ Generator  │          │   │
│  │  │            │ │            │ │            │          │   │
│  │  │ Look up    │ │ Run an     │ │ Generate   │          │   │
│  │  │ records by │ │ analytics  │ │ text from  │          │   │
│  │  │ ID or      │ │ query and  │ │ a template │          │   │
│  │  │ search     │ │ return     │ │ with input │          │   │
│  │  │ criteria   │ │ results    │ │ params     │          │   │
│  │  │            │ │            │ │            │          │   │
│  │  │ [Use This] │ │ [Use This] │ │ [Use This] │          │   │
│  │  └────────────┘ └────────────┘ └────────────┘          │   │
│  │                                                          │   │
│  │  ┌────────────┐ ┌────────────┐ ┌────────────┐          │   │
│  │  │ 🔄         │ │ 📋         │ │ ⚡         │          │   │
│  │  │ CRUD       │ │ List       │ │ Action     │          │   │
│  │  │ Operations │ │ Resources  │ │ Trigger    │          │   │
│  │  │            │ │            │ │            │          │   │
│  │  │ [Use This] │ │ [Use This] │ │ [Use This] │          │   │
│  │  └────────────┘ └────────────┘ └────────────┘          │   │
│  │                                                          │   │
│  │  ─── or ───                                              │   │
│  │                                                          │   │
│  │  [Start from scratch →]                                  │   │
│  └─────────────────────────────────────────────────────────┘   │
│                                                                 │
│  [Continue →]                              [Skip for now]      │
└────────────────────────────────────────────────────────────────┘

AFTER SELECTING A TEMPLATE:
┌────────────────────────────────────────────────────────────────┐
│  Customize your tool                                            │
│                                                                 │
│  Template: Data Lookup                                         │
│                                                                 │
│  Tool Name:        [Customer Lookup        ]                   │
│  Description:      [Look up customer by ID or email  ]         │
│                                                                 │
│  Input Parameters:                                              │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  Name: [customerId    ]  Type: [string ▼]  Required: [✓]│  │
│  │  Name: [email         ]  Type: [string ▼]  Required: [ ]│  │
│  │  [+ Add parameter]                                        │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                 │
│  This tool will be created as a DRAFT. You'll connect it to   │
│  a backend service in the next step.                           │
│                                                                 │
│  [Create Tool & Continue →]                [Skip for now]      │
└────────────────────────────────────────────────────────────────┘

BACKEND:
├─ Templates: stored as static JSON, NOT in database
│  ├─ src/onboarding/templates/tool-templates.ts
│  ├─ Each template: { name, description, inputSchema, icon, category }
│  ├─ GET /onboarding/tool-templates → returns all templates
│  └─ Templates are SUGGESTIONS, user modifies before creating
│
├─ Tool creation: POST /tools (existing endpoint from Core Value Module)
│  ├─ Creates tool with status: DRAFT
│  ├─ Fills in name, description, inputSchema from wizard
│  ├─ Backend service connection happens in Step 4
│  └─ Validates against plan tool limit (FREE=5)
│
├─ On completion:
│  ├─ PATCH /onboarding/step { step: 2, completed: true }
│  ├─ Sets firstToolCreated = true
│  ├─ Advances wizardCurrentStep to 3
│  └─ Emits: onboarding.step_completed { step: 'first_tool', fromTemplate: true/false }
```

---

## 9. Wizard Step 4: Connect a Backend Service

```
STEP 4: CONNECT A BACKEND SERVICE — THE "AHA MOMENT"
─────────────────────────────────────────────────────

┌────────────────────────────────────────────────────────────────┐
│  Connect your tool to a backend                                 │
│                                                                 │
│  Your tool "Customer Lookup" needs a backend service to call   │
│  when an AI agent uses it.                                      │
│                                                                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  Service URL:  [https://api.acme.com/customers  ]        │  │
│  │  Method:       [GET ▼]                                    │  │
│  │                                                           │  │
│  │  Authentication:                                          │  │
│  │  ○ None                                                   │  │
│  │  ● API Key     Header: [Authorization] Value: [••••••••] │  │
│  │  ○ Bearer Token                                           │  │
│  │  ○ Basic Auth                                             │  │
│  │                                                           │  │
│  │  [Test Connection →]                                      │  │
│  │                                                           │  │
│  │  ✅ Connection successful! (200 OK, 142ms)                │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                 │
│  [Save & Continue →]                       [Skip for now]      │
└────────────────────────────────────────────────────────────────┘

WHY THIS IS THE "AHA MOMENT":
├─ This is the FIRST TIME the user sees their tool working
├─ The tool is connected to their real backend
├─ They can imagine an AI agent calling this tool
├─ "Oh, THAT's what MCP does!" — the lightbulb moment
├─ Every SaaS has an aha moment; this is ours
└─ Optimizing for this moment is the #1 activation lever

BACKEND:
├─ Backend service creation: POST /backend-services (existing endpoint)
│  ├─ Creates BackendService record
│  ├─ Links to the tool created in Step 3
│  └─ Validates URL format, stores auth credentials encrypted
│
├─ Connection test: POST /backend-services/test
│  ├─ Makes an actual HTTP request to the URL
│  ├─ Returns: status code, latency, body preview
│  ├─ Timeout: 10 seconds
│  ├─ Shows user whether their backend is reachable
│  └─ No data saved — this is a dry-run test
│
├─ On completion:
│  ├─ PATCH /onboarding/step { step: 3, completed: true }
│  ├─ Sets firstBackendConnected = true
│  ├─ Advances wizardCurrentStep to 4
│  └─ Emits: onboarding.step_completed { step: 'backend_connected' }
```

---

## 10. Wizard Step 5: Choose Your Plan

```
STEP 5: CHOOSE YOUR PLAN
─────────────────────────

┌────────────────────────────────────────────────────────────────┐
│  Choose the right plan for {orgName}                            │
│                                                                 │
│  You're currently on the FREE plan.                            │
│                                                                 │
│  ┌───────────┐ ┌───────────┐ ┌───────────┐ ┌───────────┐     │
│  │ FREE      │ │ STARTER   │ │ PRO       │ │ ENTERPRISE│     │
│  │           │ │           │ │ Popular   │ │           │     │
│  │ $0/mo     │ │ $29/mo    │ │ $99/mo    │ │ Custom    │     │
│  │           │ │           │ │           │ │           │     │
│  │ 3 members │ │ 10 members│ │ 50 members│ │ 500+      │     │
│  │ 5 tools   │ │ 25 tools  │ │ 100 tools │ │ Unlimited │     │
│  │ 1 API key │ │ 5 API keys│ │ 20 API    │ │ Unlimited │     │
│  │           │ │           │ │ keys      │ │           │     │
│  │ Community │ │ Webhooks  │ │ SSO/SAML  │ │ Dedicated │     │
│  │ support   │ │ API scop. │ │ IP allow  │ │ SLA       │     │
│  │           │ │           │ │ MFA req.  │ │           │     │
│  │           │ │           │ │ Audit ext.│ │           │     │
│  │           │ │           │ │           │ │           │     │
│  │ [Current] │ │ [Start    │ │ [Start    │ │ [Contact  │     │
│  │           │ │  14-day   │ │  14-day   │ │  Sales]   │     │
│  │           │ │  trial]   │ │  trial]   │ │           │     │
│  └───────────┘ └───────────┘ └───────────┘ └───────────┘     │
│                                                                 │
│  ✓ 14-day free trial, no credit card required                  │
│  ✓ Cancel anytime, keep your data                              │
│  ✓ Downgrade to FREE whenever you want                         │
│                                                                 │
│  Based on your team size ({orgSize}), we recommend:            │
│  [PRO] — fits teams of 11-50 with advanced security needs.     │
│                                                                 │
│  [Continue with {selectedPlan} →]          [Stay on FREE →]    │
└────────────────────────────────────────────────────────────────┘

PLAN RECOMMENDATION ENGINE:
├─ Based on orgSize (collected in Step 1):
│  ├─ "Just me" → "Start with FREE, upgrade when you add teammates"
│  ├─ "2-10" → "STARTER covers your team with room to grow"
│  ├─ "11-50" → "PRO includes SSO and advanced security for larger teams"
│  ├─ "51+" → "ENTERPRISE — let's talk about your needs"
│  └─ No orgSize → no recommendation (just show plans)
│
├─ Based on useCases (collected in Step 1):
│  ├─ "Customer-facing tools" → highlight PRO (SLA, advanced privacy)
│  ├─ "Internal tools" → highlight STARTER (simpler needs)
│  └─ Multiple use cases → highlight PRO
│
├─ Recommendation is a SUGGESTION, not a push
├─ "Stay on FREE" is always prominent (no dark patterns)
└─ Trial = 14 days, no card, one trial per product per org

BACKEND:
├─ If user selects a paid plan:
│  ├─ Calls: POST /billing/trials (start trial — Subscription Lifecycle module)
│  ├─ No checkout needed (trial is free)
│  ├─ Creates Subscription with status: TRIALING
│  ├─ Stripe Customer + Subscription created
│  └─ Plan limits updated immediately (more members, tools, etc.)
│
├─ If user selects "Stay on FREE":
│  ├─ No API call needed (already on FREE)
│  └─ Just advance the wizard
│
├─ On completion:
│  ├─ PATCH /onboarding/step { step: 4, completed: true }
│  ├─ Sets planSelected = true
│  ├─ Sets status = WIZARD_COMPLETED (or CHECKLIST_ACTIVE)
│  ├─ Advances wizardCurrentStep to 5 (done)
│  └─ Emits: onboarding.wizard_completed { planChosen: 'FREE'|'STARTER'|'PRO'|'ENTERPRISE' }

WIZARD COMPLETION:
├─ After Step 5, wizard closes
├─ Dashboard loads with confetti animation (micro-celebration)
├─ Persistent checklist appears (with completed items checked)
├─ Product tour auto-starts on next page load
└─ Emits: onboarding.wizard_completed event for analytics
```

---

## 11. The Persistent Onboarding Checklist

```
THE CHECKLIST (8 items):

┌────────────────────────────────────────────────────────────────┐
│  🚀 Get Started with MCP                        75% complete  │
│  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━░░░░░░░░░░          │
│                                                                 │
│  ✅ Complete your organization profile                          │
│  ✅ Verify your email address                                   │
│  ✅ Invite a team member                                        │
│  ✅ Create your first tool                                      │
│  ✅ Connect a backend service                                   │
│  ✅ Choose a plan                                                │
│  ⬜ Execute a tool for the first time              [Try it →]   │
│  ⬜ Create an API key                               [Create →]  │
│                                                                 │
│  [Dismiss checklist]                                            │
└────────────────────────────────────────────────────────────────┘

CHECKLIST ITEMS:
├─ Item 1: Complete org profile (wizard Step 1 or Settings)
│  ├─ Auto-completed when: org.industry AND org.logoUrl are set
│  ├─ CTA: "Complete profile" → /settings/general
│  └─ Listener: org.updated event
│
├─ Item 2: Verify email address
│  ├─ Auto-completed when: user.status = ACTIVE (was PENDING_VERIFICATION)
│  ├─ CTA: "Verify email" → resend verification email
│  └─ Listener: user.email_verified event
│
├─ Item 3: Invite a team member
│  ├─ Auto-completed when: org.memberCount >= 2
│  ├─ CTA: "Invite team" → wizard Step 2 or /settings/members
│  └─ Listener: invitation.accepted event
│
├─ Item 4: Create your first tool
│  ├─ Auto-completed when: org has ≥1 tool (any status)
│  ├─ CTA: "Create tool" → wizard Step 3 or /tools/new
│  └─ Listener: tool.created event
│
├─ Item 5: Connect a backend service
│  ├─ Auto-completed when: org has ≥1 backend service
│  ├─ CTA: "Connect backend" → wizard Step 4 or /services/new
│  └─ Listener: backend_service.created event
│
├─ Item 6: Choose a plan
│  ├─ Auto-completed when: user has viewed plans page OR upgraded
│  ├─ CTA: "View plans" → /settings/billing/plans
│  └─ Listener: subscription.created event
│
├─ Item 7: Execute a tool for the first time
│  ├─ Auto-completed when: org has ≥1 tool execution log entry
│  ├─ CTA: "Try it" → /tools/{firstToolId}/test
│  └─ Listener: tool.executed event
│
├─ Item 8: Create an API key
│  ├─ Auto-completed when: org has ≥1 API key
│  ├─ CTA: "Create key" → /settings/api-keys
│  └─ Listener: api_key.created event

COMPLETION:
├─ When ALL 8 items checked → status = COMPLETED
├─ Confetti animation on 100% completion
├─ Checklist auto-hides after completion (with brief celebration)
├─ "Dismiss checklist" → status = DISMISSED (hides forever)
└─ Cannot un-dismiss (would be annoying)

DISPLAY RULES:
├─ Shows on dashboard as a collapsible card
├─ Collapsed by default after first session (not annoying)
├─ Open by default on first visit after wizard
├─ Not shown when status = COMPLETED or DISMISSED
├─ Not shown for invited members (only for org OWNER)
└─ Completion % cached in Redis (recalculated on checklist item change)
```

---

## 12. The Product Tour — Contextual Tooltips

```
PRODUCT TOUR (react-joyride):

WHEN IT TRIGGERS:
├─ After wizard completion (or skip), on first dashboard visit
├─ productTourCompleted = false → show tour
├─ Auto-starts 500ms after dashboard renders (let UI settle)
├─ Dismissable at any step ("Skip tour")
└─ Never shown again after completion or dismissal

TOUR STEPS (8 tooltips):

Step 1: "Welcome to your dashboard"
├─ Target: main dashboard area
├─ "This is your command center. You'll see your tools, usage, and team activity here."
├─ Placement: center (spotlight)

Step 2: "Your tools"
├─ Target: tools sidebar link / tools section
├─ "Create and manage your MCP tools here. Each tool connects an AI agent to your backend."
├─ Placement: right

Step 3: "Backend services"
├─ Target: services sidebar link
├─ "Backend services are the APIs your tools call. Connect as many as you need."
├─ Placement: right

Step 4: "Team management"
├─ Target: members/team sidebar link
├─ "Invite teammates, assign roles, and manage access from here."
├─ Placement: right

Step 5: "API keys"
├─ Target: API keys section or sidebar link
├─ "Generate API keys for your AI agents to authenticate with MCP."
├─ Placement: right

Step 6: "Settings"
├─ Target: settings icon / sidebar link
├─ "Configure security, billing, notifications, and organization settings."
├─ Placement: right

Step 7: "Need help?"
├─ Target: help icon or documentation link
├─ "Check our documentation or reach out to support anytime."
├─ Placement: bottom

Step 8: "You're all set!"
├─ Target: center (spotlight)
├─ "You're ready to build amazing AI-powered tools. Start by creating a tool or inviting your team."
├─ Placement: center

REACT-JOYRIDE CONFIGURATION:
├─ Library: react-joyride@2.x (MIT license, 500KB gzipped)
├─ Continuous mode: true (user advances with "Next")
├─ Show progress: true ("Step 3 of 8")
├─ Show skip button: true
├─ Spotlight: true (dims everything except target)
├─ Scroll to element: true
├─ Disable overlay close: false (click outside to dismiss)
├─ Styles: match Ant Design theme tokens
├─ Callback: on FINISHED or SKIPPED → PATCH /onboarding/tour
│  ├─ Sets productTourCompleted = true
│  └─ Sets productTourDismissedAt = now() (if skipped)
```

---

## 13. Empty States — Guiding Users When Content is Zero

```
EMPTY STATE PATTERN:

Every list page (tools, members, services, API keys, webhooks, audit log)
shows a meaningful empty state when count = 0.

┌────────────────────────────────────────────────────────────────┐
│                                                                 │
│                          ┌──────┐                              │
│                          │ 🔧   │                              │
│                          └──────┘                              │
│                                                                 │
│                   No tools yet                                  │
│                                                                 │
│       Tools let AI agents interact with your backend           │
│       services. Create your first tool to get started.         │
│                                                                 │
│                  [Create Your First Tool →]                     │
│                                                                 │
│       📖 Learn about MCP tools in our docs                     │
│                                                                 │
└────────────────────────────────────────────────────────────────┘

IMPLEMENTATION:
├─ Shared component: <EmptyState icon title description cta ctaLink docsLink />
├─ Used across 8+ pages
├─ Not part of onboarding state — purely presentational
├─ Always shown when list is empty (regardless of onboarding status)
└─ CTA links to creation page (not the wizard)

EMPTY STATES PER PAGE:

Tools page:
├─ Icon: ToolOutlined
├─ Title: "No tools yet"
├─ Description: "Tools let AI agents interact with your backend services."
├─ CTA: "Create Your First Tool" → /tools/new
└─ Docs: "Learn about MCP tools"

Members page:
├─ Icon: TeamOutlined
├─ Title: "Just you so far"
├─ Description: "Invite teammates to collaborate on tools and services."
├─ CTA: "Invite Teammates" → invite modal
└─ Docs: "Managing your team"

Backend Services page:
├─ Icon: ApiOutlined
├─ Title: "No services connected"
├─ Description: "Connect your APIs so tools can call them."
├─ CTA: "Connect a Service" → /services/new
└─ Docs: "Connecting backend services"

API Keys page:
├─ Icon: KeyOutlined
├─ Title: "No API keys yet"
├─ Description: "API keys let AI agents authenticate with your MCP server."
├─ CTA: "Create API Key" → create modal
└─ Docs: "API key authentication"

Webhook Endpoints page:
├─ Icon: SendOutlined
├─ Title: "No webhook endpoints"
├─ Description: "Receive real-time notifications when events happen."
├─ CTA: "Add Endpoint" → /webhooks/new
└─ Docs: "Webhook integration guide"

Audit Log page:
├─ Icon: FileSearchOutlined
├─ Title: "No activity yet"
├─ Description: "Actions by your team will appear here automatically."
├─ CTA: none (auto-populated)
└─ Docs: "Understanding audit logs"
```

---

## 14. Email Verification Nudge

```
EMAIL VERIFICATION NUDGE:

CURRENT STATE:
├─ Auth Module: user status = PENDING_VERIFICATION after registration
├─ Verification email sent with 6-digit OTP (24h expiry)
├─ But: NO reminder, NO nudge in UI, NO enforcement
└─ Users can use the app indefinitely without verifying

THIS MODULE ADDS:

1. IN-APP BANNER (non-blocking):
┌────────────────────────────────────────────────────────────────┐
│ ⚠️ Please verify your email address. Check your inbox for a   │
│ verification code.  [Resend Email]  [Verify Now]  [✕ Dismiss] │
└────────────────────────────────────────────────────────────────┘
├─ Shows on every page if user.status = PENDING_VERIFICATION
├─ Dismissable for current session (reappears next session)
├─ "Verify Now" → opens inline verification input
├─ "Resend Email" → POST /auth/verify-email/resend

2. NUDGE EMAILS (background jobs via BullMQ):
├─ T+1 day: "Don't forget to verify your email"
│  ├─ Template: verification-reminder-1
│  ├─ Contains: new OTP (previous one might have expired)
│  └─ BullMQ delayed job: verification-nudge
│
├─ T+3 days: "Your account isn't verified yet"
│  ├─ Template: verification-reminder-2
│  ├─ Slightly more urgent tone
│  └─ Mentions: "some features require verification"
│
├─ T+7 days: Final reminder
│  ├─ Template: verification-reminder-final
│  └─ After this: no more nudges (respect the user)
│
├─ All nudge jobs cancelled when user verifies
│  ├─ Listener: user.email_verified → cancel pending nudge jobs
│  └─ Uses BullMQ job removal by custom ID

3. SOFT ENFORCEMENT (future, not this plan):
├─ After 30 days unverified: limit some features
├─ Can't invite members, can't create API keys
├─ Not implemented now — just nudge
└─ Flag: REQUIRE_VERIFICATION feature flag (default: false)
```

---

## 15. Backend — OnboardingState Service

```typescript
// src/onboarding/services/onboarding.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { CacheService } from '../../cache/cache.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OnboardingStatus } from '@prisma/client';

const CACHE_KEY = (orgId: string) => `platform:onboarding:${orgId}`;
const CACHE_TTL = 60; // 60 seconds

const CHECKLIST_FIELDS = [
  'orgProfileCompleted',
  'emailVerified',
  'teamInviteSent',
  'firstToolCreated',
  'firstBackendConnected',
  'planSelected',
  'firstToolExecuted',
  'apiKeyCreated',
] as const;

type ChecklistField = typeof CHECKLIST_FIELDS[number];

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async getState(organizationId: string) {
    const cached = await this.cache.get(CACHE_KEY(organizationId));
    if (cached) return JSON.parse(cached);

    const state = await this.prisma.db.onboardingState.findUnique({
      where: { organizationId },
    });

    if (state) {
      await this.cache.set(CACHE_KEY(organizationId), JSON.stringify(state), CACHE_TTL);
    }

    return state;
  }

  async createState(organizationId: string) {
    return this.prisma.db.onboardingState.create({
      data: { organizationId },
    });
  }

  async advanceWizardStep(organizationId: string, step: number) {
    const state = await this.prisma.db.onboardingState.update({
      where: { organizationId },
      data: {
        wizardCurrentStep: step + 1,
        status: OnboardingStatus.WIZARD_IN_PROGRESS,
        wizardStartedAt: step === 0 ? new Date() : undefined,
      },
    });

    await this.invalidateCache(organizationId);

    this.eventEmitter.emit('onboarding.step_completed', {
      organizationId,
      step,
    });

    return state;
  }

  async completeWizard(organizationId: string) {
    const state = await this.prisma.db.onboardingState.update({
      where: { organizationId },
      data: {
        status: OnboardingStatus.WIZARD_COMPLETED,
        wizardCompletedAt: new Date(),
      },
    });

    await this.invalidateCache(organizationId);

    this.eventEmitter.emit('onboarding.wizard_completed', { organizationId });

    return state;
  }

  async skipWizard(organizationId: string) {
    const state = await this.prisma.db.onboardingState.update({
      where: { organizationId },
      data: {
        status: OnboardingStatus.WIZARD_SKIPPED,
        wizardSkippedAt: new Date(),
      },
    });

    await this.invalidateCache(organizationId);

    this.eventEmitter.emit('onboarding.wizard_skipped', { organizationId });

    return state;
  }

  async completeChecklistItem(organizationId: string, field: ChecklistField) {
    const current = await this.getState(organizationId);
    if (!current || current[field]) return current; // Already completed

    const data: Record<string, any> = { [field]: true };

    // Recalculate completion percentage
    const completedCount = CHECKLIST_FIELDS.filter(
      (f) => f === field || current[f],
    ).length;
    const percentage = Math.round((completedCount / CHECKLIST_FIELDS.length) * 100);
    data.completionPercentage = percentage;

    // Check if all items are completed
    if (percentage === 100) {
      data.status = OnboardingStatus.COMPLETED;
      data.completedAt = new Date();
    } else if (
      current.status === OnboardingStatus.WIZARD_COMPLETED ||
      current.status === OnboardingStatus.WIZARD_SKIPPED
    ) {
      data.status = OnboardingStatus.CHECKLIST_ACTIVE;
    }

    const state = await this.prisma.db.onboardingState.update({
      where: { organizationId },
      data,
    });

    await this.invalidateCache(organizationId);

    this.eventEmitter.emit('onboarding.checklist_item_completed', {
      organizationId,
      field,
      completionPercentage: percentage,
    });

    if (percentage === 100) {
      this.eventEmitter.emit('onboarding.completed', { organizationId });
    }

    return state;
  }

  async completeProductTour(organizationId: string, dismissed: boolean) {
    const state = await this.prisma.db.onboardingState.update({
      where: { organizationId },
      data: {
        productTourCompleted: true,
        productTourDismissedAt: dismissed ? new Date() : undefined,
      },
    });

    await this.invalidateCache(organizationId);
    return state;
  }

  async dismiss(organizationId: string) {
    const state = await this.prisma.db.onboardingState.update({
      where: { organizationId },
      data: {
        status: OnboardingStatus.DISMISSED,
        dismissedAt: new Date(),
      },
    });

    await this.invalidateCache(organizationId);

    this.eventEmitter.emit('onboarding.dismissed', { organizationId });

    return state;
  }

  private async invalidateCache(organizationId: string) {
    await this.cache.del(CACHE_KEY(organizationId));
  }
}
```

---

## 16. Backend — Onboarding Controller

```typescript
// src/onboarding/controllers/onboarding.controller.ts

import {
  Controller, Get, Patch, Post, Body, Req, UseGuards, Query,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { TenantGuard } from '../../auth/guards/tenant.guard';
import { OnboardingService } from '../services/onboarding.service';
import { IsInt, IsBoolean, IsOptional, Min, Max } from 'class-validator';

class AdvanceStepDto {
  @IsInt()
  @Min(0)
  @Max(4)
  step: number;
}

class CompleteTourDto {
  @IsBoolean()
  dismissed: boolean;
}

@Controller('onboarding')
@ApiTags('Onboarding')
@ApiBearerAuth('JWT')
@UseGuards(AuthGuard, TenantGuard)
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Get('state')
  @ApiOperation({ summary: 'Get onboarding state for current org' })
  async getState(@Req() req: any) {
    return this.onboardingService.getState(req.organizationId);
  }

  @Patch('step')
  @ApiOperation({ summary: 'Advance wizard to next step' })
  async advanceStep(@Req() req: any, @Body() dto: AdvanceStepDto) {
    return this.onboardingService.advanceWizardStep(req.organizationId, dto.step);
  }

  @Post('complete-wizard')
  @ApiOperation({ summary: 'Mark wizard as completed' })
  async completeWizard(@Req() req: any) {
    return this.onboardingService.completeWizard(req.organizationId);
  }

  @Post('skip-wizard')
  @ApiOperation({ summary: 'Skip the setup wizard' })
  async skipWizard(@Req() req: any) {
    return this.onboardingService.skipWizard(req.organizationId);
  }

  @Post('complete-tour')
  @ApiOperation({ summary: 'Mark product tour as completed or dismissed' })
  async completeTour(@Req() req: any, @Body() dto: CompleteTourDto) {
    return this.onboardingService.completeProductTour(
      req.organizationId,
      dto.dismissed,
    );
  }

  @Post('dismiss')
  @ApiOperation({ summary: 'Dismiss the onboarding checklist permanently' })
  async dismiss(@Req() req: any) {
    return this.onboardingService.dismiss(req.organizationId);
  }

  @Get('tool-templates')
  @ApiOperation({ summary: 'Get tool creation templates for wizard' })
  async getToolTemplates() {
    return TOOL_TEMPLATES;
  }
}

// Static tool templates — not in database
const TOOL_TEMPLATES = [
  {
    id: 'data-lookup',
    name: 'Data Lookup',
    description: 'Look up records by ID or search criteria',
    icon: 'SearchOutlined',
    category: 'Read',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Record ID to look up' },
        query: { type: 'string', description: 'Search query' },
      },
    },
  },
  {
    id: 'analytics-query',
    name: 'Analytics Query',
    description: 'Run an analytics query and return results',
    icon: 'BarChartOutlined',
    category: 'Read',
    inputSchema: {
      type: 'object',
      properties: {
        metric: { type: 'string', description: 'Metric to query' },
        dateRange: { type: 'string', description: 'Date range (e.g., "last_7_days")' },
        groupBy: { type: 'string', description: 'Group by dimension' },
      },
      required: ['metric'],
    },
  },
  {
    id: 'content-generator',
    name: 'Content Generator',
    description: 'Generate text from a template with input parameters',
    icon: 'FileTextOutlined',
    category: 'Write',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: 'Template name' },
        variables: { type: 'object', description: 'Template variables' },
      },
      required: ['template'],
    },
  },
  {
    id: 'crud-operations',
    name: 'CRUD Operations',
    description: 'Create, read, update, or delete records',
    icon: 'DatabaseOutlined',
    category: 'Write',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['create', 'read', 'update', 'delete'] },
        resource: { type: 'string', description: 'Resource type' },
        id: { type: 'string', description: 'Record ID (for read/update/delete)' },
        data: { type: 'object', description: 'Data payload (for create/update)' },
      },
      required: ['operation', 'resource'],
    },
  },
  {
    id: 'list-resources',
    name: 'List Resources',
    description: 'List resources with filtering and pagination',
    icon: 'UnorderedListOutlined',
    category: 'Read',
    inputSchema: {
      type: 'object',
      properties: {
        resource: { type: 'string', description: 'Resource type to list' },
        filter: { type: 'object', description: 'Filter criteria' },
        page: { type: 'integer', description: 'Page number', default: 1 },
        limit: { type: 'integer', description: 'Items per page', default: 20 },
      },
      required: ['resource'],
    },
  },
  {
    id: 'action-trigger',
    name: 'Action Trigger',
    description: 'Trigger an action or workflow on your backend',
    icon: 'ThunderboltOutlined',
    category: 'Write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Action to trigger' },
        params: { type: 'object', description: 'Action parameters' },
      },
      required: ['action'],
    },
  },
];
```

---

## 17. Backend — Onboarding Event Listeners

```typescript
// src/onboarding/listeners/onboarding.listener.ts

import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { OnboardingService } from '../services/onboarding.service';

@Injectable()
export class OnboardingEventListener {
  private readonly logger = new Logger(OnboardingEventListener.name);

  constructor(private readonly onboardingService: OnboardingService) {}

  @OnEvent('tenant.provisioned')
  async onTenantProvisioned(payload: { organizationId: string }) {
    await this.onboardingService.createState(payload.organizationId);
    this.logger.log(`Onboarding state created for org ${payload.organizationId}`);
  }

  @OnEvent('org.updated')
  async onOrgUpdated(payload: { organizationId: string; fields: string[] }) {
    if (payload.fields.includes('industry') || payload.fields.includes('logoUrl')) {
      await this.onboardingService.completeChecklistItem(
        payload.organizationId,
        'orgProfileCompleted',
      );
    }
  }

  @OnEvent('user.email_verified')
  async onEmailVerified(payload: { userId: string; organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'emailVerified',
    );
  }

  @OnEvent('invitation.accepted')
  async onInvitationAccepted(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'teamInviteSent',
    );
  }

  @OnEvent('invitation.created')
  async onInvitationCreated(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'teamInviteSent',
    );
  }

  @OnEvent('tool.created')
  async onToolCreated(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'firstToolCreated',
    );
  }

  @OnEvent('backend_service.created')
  async onBackendServiceCreated(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'firstBackendConnected',
    );
  }

  @OnEvent('subscription.created')
  async onSubscriptionCreated(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'planSelected',
    );
  }

  @OnEvent('tool.executed')
  async onToolExecuted(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'firstToolExecuted',
    );
  }

  @OnEvent('api_key.created')
  async onApiKeyCreated(payload: { organizationId: string }) {
    await this.onboardingService.completeChecklistItem(
      payload.organizationId,
      'apiKeyCreated',
    );
  }
}
```

---

## 18. Frontend — Wizard Shell & Step Components

```typescript
// src/pages/onboarding/SetupWizard.tsx

import React, { useState, useEffect } from 'react';
import { Modal, Steps, Button, Space, Typography, Progress, theme } from 'antd';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import { onboardingApi } from '../../api/onboarding.api';
import { WelcomeStep } from './steps/WelcomeStep';
import { InviteStep } from './steps/InviteStep';
import { CreateToolStep } from './steps/CreateToolStep';
import { ConnectBackendStep } from './steps/ConnectBackendStep';
import { ChoosePlanStep } from './steps/ChoosePlanStep';

const STEPS = [
  { title: 'Organization', component: WelcomeStep },
  { title: 'Team', component: InviteStep },
  { title: 'First Tool', component: CreateToolStep },
  { title: 'Backend', component: ConnectBackendStep },
  { title: 'Plan', component: ChoosePlanStep },
];

interface SetupWizardProps {
  initialStep?: number;
  onComplete: () => void;
  onSkip: () => void;
}

export const SetupWizard: React.FC<SetupWizardProps> = ({
  initialStep = 0,
  onComplete,
  onSkip,
}) => {
  const [currentStep, setCurrentStep] = useState(initialStep);
  const queryClient = useQueryClient();
  const { token } = theme.useToken();

  const advanceStepMutation = useMutation({
    mutationFn: (step: number) => onboardingApi.advanceStep(step),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['onboarding'] }),
  });

  const completeWizardMutation = useMutation({
    mutationFn: onboardingApi.completeWizard,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['onboarding'] });
      onComplete();
    },
  });

  const skipWizardMutation = useMutation({
    mutationFn: onboardingApi.skipWizard,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['onboarding'] });
      onSkip();
    },
  });

  const handleStepComplete = async () => {
    await advanceStepMutation.mutateAsync(currentStep);

    if (currentStep === STEPS.length - 1) {
      await completeWizardMutation.mutateAsync();
    } else {
      setCurrentStep((prev) => prev + 1);
    }
  };

  const handleSkipStep = () => {
    if (currentStep === STEPS.length - 1) {
      completeWizardMutation.mutate();
    } else {
      setCurrentStep((prev) => prev + 1);
    }
  };

  const StepComponent = STEPS[currentStep].component;
  const progress = Math.round(((currentStep) / STEPS.length) * 100);

  return (
    <Modal
      open
      closable={false}
      footer={null}
      width={720}
      centered
      styles={{ body: { padding: 0 } }}
      maskClosable={false}
    >
      <div style={{ padding: 24 }}>
        {/* Progress */}
        <div style={{ marginBottom: 24 }}>
          <Steps
            current={currentStep}
            size="small"
            items={STEPS.map((s) => ({ title: s.title }))}
          />
          <Progress percent={progress} showInfo={false} strokeColor={token.colorPrimary} style={{ marginTop: 8 }} />
        </div>

        {/* Step Content */}
        <AnimatePresence mode="wait">
          <motion.div
            key={currentStep}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.2 }}
          >
            <StepComponent onComplete={handleStepComplete} />
          </motion.div>
        </AnimatePresence>

        {/* Footer */}
        <div style={{
          marginTop: 24,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <Button type="link" onClick={handleSkipStep}>
            Skip for now
          </Button>
          <Space>
            <Button type="link" danger onClick={() => skipWizardMutation.mutate()}>
              Skip entire setup
            </Button>
          </Space>
        </div>
      </div>
    </Modal>
  );
};
```

```typescript
// src/pages/onboarding/steps/WelcomeStep.tsx

import React from 'react';
import { Form, Input, Select, Upload, Checkbox, Typography, Space, Button, Avatar } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import { useMutation } from '@tanstack/react-query';
import { orgApi } from '../../../api/org.api';
import { useAuth } from '../../../hooks/useAuth';

const INDUSTRIES = [
  'Technology', 'Finance', 'Healthcare', 'E-commerce',
  'Education', 'Media', 'Government', 'Other',
];

const ORG_SIZES = ['Just me', '2-10', '11-50', '51-200', '201-1000', '1000+'];

const USE_CASES = [
  'API integration', 'AI tool hosting', 'Internal tools',
  'Customer-facing tools', 'Data processing', 'Other',
];

interface WelcomeStepProps {
  onComplete: () => void;
}

export const WelcomeStep: React.FC<WelcomeStepProps> = ({ onComplete }) => {
  const { user, org } = useAuth();
  const [form] = Form.useForm();

  const updateOrgMutation = useMutation({
    mutationFn: (data: any) => orgApi.update(org.id, data),
    onSuccess: () => onComplete(),
  });

  return (
    <div>
      <Typography.Title level={4}>
        Welcome, {user.name}!
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        Let's set up {org.name} in a few quick steps.
      </Typography.Paragraph>

      <Form
        form={form}
        layout="vertical"
        initialValues={{ name: org.name, slug: org.slug }}
        onFinish={(values) => updateOrgMutation.mutate(values)}
      >
        <Form.Item label="Organization Logo" name="logo">
          <Upload
            accept="image/png,image/jpeg,image/webp"
            maxCount={1}
            listType="picture-card"
            beforeUpload={() => false}
          >
            <Avatar size={64} style={{ cursor: 'pointer' }}>
              {org.name?.[0]}
            </Avatar>
          </Upload>
        </Form.Item>

        <Form.Item label="Organization Name" name="name" rules={[{ required: true }]}>
          <Input />
        </Form.Item>

        <Form.Item label="Industry" name="industry">
          <Select placeholder="Select your industry" options={INDUSTRIES.map((i) => ({ label: i, value: i }))} />
        </Form.Item>

        <Form.Item label="Team Size" name="orgSize">
          <Select placeholder="How big is your team?" options={ORG_SIZES.map((s) => ({ label: s, value: s }))} />
        </Form.Item>

        <Form.Item label="What will you use MCP for?" name="useCases">
          <Checkbox.Group options={USE_CASES} />
        </Form.Item>

        <Button type="primary" htmlType="submit" loading={updateOrgMutation.isPending} block size="large">
          Continue
        </Button>
      </Form>
    </div>
  );
};
```

---

## 19. Frontend — Onboarding Checklist Component

```typescript
// src/components/onboarding/OnboardingChecklist.tsx

import React, { useState } from 'react';
import { Card, Typography, Progress, Space, Button, List, Tag, Collapse } from 'antd';
import { CheckCircleFilled, RightOutlined } from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { onboardingApi } from '../../api/onboarding.api';
import { useNavigate } from 'react-router-dom';

interface ChecklistItem {
  key: string;
  label: string;
  completed: boolean;
  ctaLabel?: string;
  ctaPath?: string;
}

export const OnboardingChecklist: React.FC = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: state } = useQuery({
    queryKey: ['onboarding'],
    queryFn: onboardingApi.getState,
  });

  const dismissMutation = useMutation({
    mutationFn: onboardingApi.dismiss,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['onboarding'] }),
  });

  if (!state) return null;
  if (state.status === 'COMPLETED' || state.status === 'DISMISSED' || state.status === 'NOT_STARTED') {
    return null;
  }

  const items: ChecklistItem[] = [
    {
      key: 'orgProfileCompleted',
      label: 'Complete your organization profile',
      completed: state.orgProfileCompleted,
      ctaLabel: 'Complete',
      ctaPath: '/settings/general',
    },
    {
      key: 'emailVerified',
      label: 'Verify your email address',
      completed: state.emailVerified,
      ctaLabel: 'Verify',
      ctaPath: '/settings/security',
    },
    {
      key: 'teamInviteSent',
      label: 'Invite a team member',
      completed: state.teamInviteSent,
      ctaLabel: 'Invite',
      ctaPath: '/settings/members',
    },
    {
      key: 'firstToolCreated',
      label: 'Create your first tool',
      completed: state.firstToolCreated,
      ctaLabel: 'Create',
      ctaPath: '/tools/new',
    },
    {
      key: 'firstBackendConnected',
      label: 'Connect a backend service',
      completed: state.firstBackendConnected,
      ctaLabel: 'Connect',
      ctaPath: '/services/new',
    },
    {
      key: 'planSelected',
      label: 'Choose a plan',
      completed: state.planSelected,
      ctaLabel: 'View plans',
      ctaPath: '/settings/billing/plans',
    },
    {
      key: 'firstToolExecuted',
      label: 'Execute a tool for the first time',
      completed: state.firstToolExecuted,
      ctaLabel: 'Try it',
      ctaPath: '/tools',
    },
    {
      key: 'apiKeyCreated',
      label: 'Create an API key',
      completed: state.apiKeyCreated,
      ctaLabel: 'Create',
      ctaPath: '/settings/api-keys',
    },
  ];

  const completedCount = items.filter((i) => i.completed).length;

  return (
    <Card
      title={
        <Space>
          <Typography.Text strong>Get Started with MCP</Typography.Text>
          <Tag>{completedCount}/{items.length}</Tag>
        </Space>
      }
      extra={
        <Button type="link" size="small" onClick={() => dismissMutation.mutate()}>
          Dismiss
        </Button>
      }
      style={{ marginBottom: 16 }}
    >
      <Progress
        percent={state.completionPercentage}
        strokeColor={{ from: '#108ee9', to: '#87d068' }}
        style={{ marginBottom: 16 }}
      />

      <List
        size="small"
        dataSource={items}
        renderItem={(item) => (
          <List.Item
            style={{ opacity: item.completed ? 0.6 : 1 }}
            actions={
              !item.completed && item.ctaPath
                ? [
                    <Button
                      type="link"
                      size="small"
                      onClick={() => navigate(item.ctaPath!)}
                    >
                      {item.ctaLabel} <RightOutlined />
                    </Button>,
                  ]
                : undefined
            }
          >
            <Space>
              <CheckCircleFilled
                style={{
                  color: item.completed ? '#52c41a' : '#d9d9d9',
                  fontSize: 16,
                }}
              />
              <Typography.Text
                delete={item.completed}
                type={item.completed ? 'secondary' : undefined}
              >
                {item.label}
              </Typography.Text>
            </Space>
          </List.Item>
        )}
      />
    </Card>
  );
};
```

---

## 20. Frontend — Product Tour with react-joyride

```typescript
// src/components/onboarding/ProductTour.tsx

import React from 'react';
import Joyride, { CallBackProps, STATUS, Step, EVENTS } from 'react-joyride';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { onboardingApi } from '../../api/onboarding.api';
import { theme } from 'antd';

const TOUR_STEPS: Step[] = [
  {
    target: 'body',
    content: 'Welcome to your dashboard! This is your command center for managing MCP tools, services, and your team.',
    placement: 'center',
    disableBeacon: true,
  },
  {
    target: '[data-tour="tools-nav"]',
    content: 'Create and manage your MCP tools here. Each tool connects an AI agent to your backend services.',
    placement: 'right',
  },
  {
    target: '[data-tour="services-nav"]',
    content: 'Backend services are the APIs your tools call. Connect as many as you need.',
    placement: 'right',
  },
  {
    target: '[data-tour="team-nav"]',
    content: 'Invite teammates, assign roles, and manage access from here.',
    placement: 'right',
  },
  {
    target: '[data-tour="api-keys-nav"]',
    content: 'Generate API keys for your AI agents to authenticate with MCP.',
    placement: 'right',
  },
  {
    target: '[data-tour="settings-nav"]',
    content: 'Configure security, billing, notifications, and organization settings.',
    placement: 'right',
  },
  {
    target: '[data-tour="help"]',
    content: 'Check our documentation or reach out to support anytime.',
    placement: 'bottom',
  },
  {
    target: 'body',
    content: "You're all set! Start by creating a tool or inviting your team. Happy building!",
    placement: 'center',
  },
];

interface ProductTourProps {
  run: boolean;
}

export const ProductTour: React.FC<ProductTourProps> = ({ run }) => {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();

  const completeTourMutation = useMutation({
    mutationFn: (dismissed: boolean) => onboardingApi.completeTour(dismissed),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['onboarding'] }),
  });

  const handleCallback = (data: CallBackProps) => {
    const { status, type } = data;

    if (status === STATUS.FINISHED) {
      completeTourMutation.mutate(false);
    } else if (status === STATUS.SKIPPED) {
      completeTourMutation.mutate(true);
    }
  };

  return (
    <Joyride
      steps={TOUR_STEPS}
      run={run}
      continuous
      showProgress
      showSkipButton
      scrollToFirstStep
      disableOverlayClose={false}
      callback={handleCallback}
      styles={{
        options: {
          primaryColor: token.colorPrimary,
          zIndex: 1100,
        },
        tooltip: {
          borderRadius: 8,
          fontSize: 14,
        },
        buttonNext: {
          backgroundColor: token.colorPrimary,
          borderRadius: 6,
        },
        buttonSkip: {
          color: token.colorTextSecondary,
        },
      }}
      locale={{
        back: 'Back',
        close: 'Close',
        last: 'Done',
        next: 'Next',
        skip: 'Skip tour',
      }}
    />
  );
};
```

```
DATA-TOUR ATTRIBUTES:

Add data-tour attributes to sidebar navigation items for Joyride targeting:

// In the main layout sidebar:
<Menu.Item key="tools" data-tour="tools-nav">Tools</Menu.Item>
<Menu.Item key="services" data-tour="services-nav">Services</Menu.Item>
<Menu.Item key="team" data-tour="team-nav">Team</Menu.Item>
<Menu.Item key="api-keys" data-tour="api-keys-nav">API Keys</Menu.Item>
<Menu.Item key="settings" data-tour="settings-nav">Settings</Menu.Item>
<Button data-tour="help">Help</Button>

WHY data-tour ATTRIBUTES (NOT CSS selectors):
├─ CSS classes change with UI refactors → breaks tour
├─ IDs are too rigid and collide with other concerns
├─ data-tour attributes are explicit: "this element is a tour target"
├─ Can be grep'd: find . -name "*.tsx" | xargs grep "data-tour"
├─ Same pattern as Intercom, Pendo, Appcues
└─ No coupling between tour code and layout code
```

---

## 21. Frontend — Empty State Components

```typescript
// src/components/shared/EmptyState.tsx

import React from 'react';
import { Empty, Button, Typography, Space, theme } from 'antd';
import { useNavigate } from 'react-router-dom';

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  ctaLabel?: string;
  ctaPath?: string;
  onCtaClick?: () => void;
  docsLabel?: string;
  docsUrl?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  ctaLabel,
  ctaPath,
  onCtaClick,
  docsLabel,
  docsUrl,
}) => {
  const navigate = useNavigate();
  const { token } = theme.useToken();

  const handleCta = () => {
    if (onCtaClick) onCtaClick();
    else if (ctaPath) navigate(ctaPath);
  };

  return (
    <div style={{
      textAlign: 'center',
      padding: '64px 24px',
      maxWidth: 400,
      margin: '0 auto',
    }}>
      <div style={{
        fontSize: 48,
        color: token.colorTextQuaternary,
        marginBottom: 16,
      }}>
        {icon}
      </div>

      <Typography.Title level={4} style={{ marginBottom: 8 }}>
        {title}
      </Typography.Title>

      <Typography.Paragraph type="secondary" style={{ marginBottom: 24 }}>
        {description}
      </Typography.Paragraph>

      <Space direction="vertical" size="middle">
        {ctaLabel && (
          <Button type="primary" size="large" onClick={handleCta}>
            {ctaLabel}
          </Button>
        )}
        {docsLabel && docsUrl && (
          <Button type="link" href={docsUrl} target="_blank">
            {docsLabel}
          </Button>
        )}
      </Space>
    </div>
  );
};
```

---

## 22. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  ONBOARDING — ORCHESTRATES FIRST-TIME USE OF 8 MODULES            │
│                                                                      │
│  Auth Module 2 (Registration):                                      │
│  ├─ POST /auth/register creates User + Org + Membership            │
│  ├─ Triggers: tenant.provisioned → creates OnboardingState          │
│  ├─ Email verification: user.email_verified → checklist item        │
│  └─ ONBOARDING STARTS WHERE REGISTRATION ENDS                      │
│                                                                      │
│  Tenant Provisioning:                                                │
│  ├─ org-provision job: seeds defaults + creates OnboardingState     │
│  ├─ Invitation system: POST /admin/invitations (wizard Step 2)     │
│  ├─ InvitationLink: NEW model for shareable invite URLs            │
│  └─ invitation.accepted → checklist item auto-complete             │
│                                                                      │
│  RBAC:                                                               │
│  ├─ Wizard Step 2: role selector (ADMIN, MEMBER only)               │
│  ├─ Only OWNER sees the wizard (per-org, not per-member)           │
│  └─ Invited members get lighter onboarding (no wizard)             │
│                                                                      │
│  Core Value Module (Tools + Backend Services):                      │
│  ├─ Wizard Step 3: POST /tools (create tool from template)         │
│  ├─ Wizard Step 4: POST /backend-services (connect service)        │
│  ├─ tool.created → checklist item                                   │
│  ├─ backend_service.created → checklist item                        │
│  ├─ tool.executed → checklist item                                  │
│  └─ TOOL TEMPLATES: static JSON, not DB (lightweight)              │
│                                                                      │
│  Subscription Lifecycle:                                             │
│  ├─ Wizard Step 5: POST /billing/trials (start trial)              │
│  ├─ subscription.created → checklist item                           │
│  └─ Plan recommendation based on orgSize + useCases                │
│                                                                      │
│  Settings & Profile:                                                 │
│  ├─ Org profile update: PATCH /organizations/:id                    │
│  ├─ New fields: industry, orgSize, useCases                        │
│  └─ Profile completion nudge → settings pages                      │
│                                                                      │
│  Tenant Config & Quotas:                                            │
│  ├─ Plan limits shown in wizard (members, tools, API keys)         │
│  └─ Seat usage indicator in invite step                            │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ api_key.created → checklist item                                │
│  └─ API key creation is the last checklist item                    │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ onboarding.wizard_completed → audit event                      │
│  ├─ onboarding.wizard_skipped → audit event                        │
│  └─ Every onboarding state change is logged                        │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 23. NestJS Module Architecture

```
src/onboarding/
├── onboarding.module.ts
├── controllers/
│   └── onboarding.controller.ts      # GET state, PATCH step, POST complete/skip/dismiss/tour
├── services/
│   └── onboarding.service.ts         # State management, checklist completion, cache
├── listeners/
│   └── onboarding.listener.ts        # Event-driven checklist auto-completion (9 events)
└── templates/
    └── tool-templates.ts             # Static tool templates for wizard Step 3

Frontend:
src/pages/onboarding/
├── SetupWizard.tsx                   # Modal wizard shell (5 steps, progress, skip)
├── steps/
│   ├── WelcomeStep.tsx               # Step 1: org profile (name, logo, industry, size)
│   ├── InviteStep.tsx                # Step 2: invite by email + invite link
│   ├── CreateToolStep.tsx            # Step 3: template gallery + customize
│   ├── ConnectBackendStep.tsx        # Step 4: URL + auth + test connection
│   └── ChoosePlanStep.tsx            # Step 5: plan cards + recommendation

src/components/onboarding/
├── OnboardingChecklist.tsx           # Persistent dashboard card (8 items, progress bar)
├── ProductTour.tsx                   # react-joyride wrapper (8 tooltip steps)
└── EmailVerificationBanner.tsx       # Yellow banner if email unverified

src/components/shared/
└── EmptyState.tsx                    # Reusable empty state (icon, title, desc, CTA)
```

```typescript
// src/onboarding/onboarding.module.ts

import { Module } from '@nestjs/common';
import { OnboardingController } from './controllers/onboarding.controller';
import { OnboardingService } from './services/onboarding.service';
import { OnboardingEventListener } from './listeners/onboarding.listener';

@Module({
  controllers: [OnboardingController],
  providers: [OnboardingService, OnboardingEventListener],
  exports: [OnboardingService],
})
export class OnboardingModule {}
```

---

## 24. Activation Metrics & Analytics

```
ACTIVATION FUNNEL:

Step              │ Metric                        │ Target
──────────────────┼───────────────────────────────┼────────
Signed up         │ registrations_total            │ baseline
Wizard started    │ onboarding_wizard_started      │ >90%
Step 1 completed  │ onboarding_step_completed{1}   │ >80%
Step 2 completed  │ onboarding_step_completed{2}   │ >60%
Step 3 completed  │ onboarding_step_completed{3}   │ >50%
Step 4 completed  │ onboarding_step_completed{4}   │ >40% ← "aha moment"
Step 5 completed  │ onboarding_step_completed{5}   │ >35%
Wizard completed  │ onboarding_wizard_completed    │ >30%
Wizard skipped    │ onboarding_wizard_skipped      │ <60%
Checklist 100%    │ onboarding_checklist_completed │ >20%
Checklist dism.   │ onboarding_checklist_dismissed │ track

DROP-OFF ANALYSIS:
├─ Emit: onboarding.step_viewed (when user enters a step but doesn't complete)
├─ Track: time spent per step (wizard step duration)
├─ Track: which steps are most commonly skipped
├─ Track: time from registration to wizard completion
├─ Track: time from registration to first tool execution (time-to-value)
└─ All events emitted via EventEmitter2 → audit log + external analytics

NORTH STAR METRIC:
├─ "Day 7 retention of users who completed Step 4 (backend connected)"
├─ This is the leading indicator of product-market fit
├─ Compare: users who completed Step 4 vs. those who didn't
│  ├─ Expected: 2-3x retention difference
│  └─ If no difference → wrong "aha moment" identified
└─ Review weekly in team standup

PLAN CONVERSION:
├─ Track: which plan users select in wizard Step 5
├─ Track: trial → paid conversion rate by plan
├─ Track: correlation between org size and plan selection
├─ Track: recommended plan acceptance rate
└─ Optimize: recommendation engine based on conversion data
```

---

## 25. Security Considerations

```
SECURITY CHECKLIST:

□ Wizard State:
│  ├─ OnboardingState is per-org, scoped by TenantGuard
│  ├─ RLS ensures org A can't read/modify org B's onboarding state
│  ├─ Only OWNER can see/interact with wizard (checked in frontend)
│  └─ Invited members skip wizard entirely

□ Invitation Links:
│  ├─ Token: 32 bytes random (crypto.randomBytes → base64url)
│  ├─ Stored: SHA-256 hashed in DB (same pattern as invitation tokens)
│  ├─ Expiry: 7 days (configurable)
│  ├─ Max uses: 10 (prevent mass joins)
│  ├─ Revocable by ADMIN/OWNER
│  └─ Rate limited: max 5 link generations per hour per org

□ Tool Templates:
│  ├─ Static JSON (not user-generated content)
│  ├─ Templates don't contain executable code
│  ├─ User modifies template → standard tool validation applies
│  └─ Input schema is validated by existing tool creation endpoint

□ Backend Service Test:
│  ├─ POST /backend-services/test → outbound HTTP request
│  ├─ SSRF prevention: block private/internal IPs (10.x, 172.16.x, 192.168.x, 127.x, ::1)
│  ├─ Timeout: 10 seconds (prevent slow loris)
│  ├─ Max response body: 1MB (prevent memory exhaustion)
│  ├─ Rate limited: max 10 tests per minute per org
│  └─ Credentials (API key, bearer token) stored AES-256-GCM encrypted

□ Email Verification Nudge:
│  ├─ Nudge emails sent via BullMQ (not inline)
│  ├─ Max 3 nudges (T+1d, T+3d, T+7d), then stop
│  ├─ All nudges cancelled immediately on verification
│  └─ Nudge emails contain new OTP (old might be expired)

□ Plan Selection:
│  ├─ Trial creation: POST /billing/trials (existing endpoint, already validated)
│  ├─ Cannot trial same product twice (abuse prevention in Subscription module)
│  └─ No credit card required for trial (no payment risk)
```

---

## 26. Caching Strategy

```
ONBOARDING STATE CACHE:

KEY: platform:onboarding:{orgId}
├─ Value: serialized OnboardingState JSON
├─ TTL: 60 seconds
├─ Invalidated on: every state change (step advance, item complete, dismiss)
├─ Read path: cache → DB fallback
└─ Why cache: onboarding state is read on EVERY dashboard page load

COMPLETION PERCENTAGE:
├─ Stored in DB: OnboardingState.completionPercentage (denormalized)
├─ Recalculated on each checklist item completion (not on read)
├─ Included in cached state
└─ Avoids counting boolean fields on every request

TOOL TEMPLATES:
├─ Static constant in code (not cached in Redis)
├─ Served directly from GET /onboarding/tool-templates
├─ Response: Cache-Control: max-age=3600 (HTTP cache, 1 hour)
└─ Templates change only on deploy (not per-request)

PRODUCT TOUR STATE:
├─ Included in OnboardingState cache (same Redis key)
├─ Frontend also checks localStorage for tour dismissal
│  ├─ localStorage is a UX optimization (avoid flash of tour on page load)
│  ├─ Backend is source of truth
│  └─ If localStorage says dismissed but DB says not → re-check DB
```

---

## 27. Testing Strategy

```
UNIT TESTS (~30 tests):

OnboardingService:
├─ createState: creates with NOT_STARTED status
├─ getState: returns cached state (cache hit)
├─ getState: falls back to DB (cache miss)
├─ advanceWizardStep: increments step, emits event
├─ advanceWizardStep: sets wizardStartedAt on step 0
├─ completeWizard: sets WIZARD_COMPLETED, emits event
├─ skipWizard: sets WIZARD_SKIPPED, emits event
├─ completeChecklistItem: sets field, recalculates %
├─ completeChecklistItem: idempotent (already completed → no-op)
├─ completeChecklistItem: 100% → COMPLETED status
├─ completeProductTour: sets completed + dismissedAt
├─ dismiss: sets DISMISSED status
├─ invalidateCache: deletes Redis key

OnboardingEventListener:
├─ tenant.provisioned → creates OnboardingState
├─ org.updated (industry field) → orgProfileCompleted
├─ user.email_verified → emailVerified
├─ invitation.created → teamInviteSent
├─ invitation.accepted → teamInviteSent
├─ tool.created → firstToolCreated
├─ backend_service.created → firstBackendConnected
├─ subscription.created → planSelected
├─ tool.executed → firstToolExecuted
├─ api_key.created → apiKeyCreated

OnboardingController:
├─ GET /onboarding/state → returns state
├─ PATCH /onboarding/step → advances wizard
├─ POST /onboarding/complete-wizard → completes wizard
├─ POST /onboarding/skip-wizard → skips wizard
├─ POST /onboarding/complete-tour → marks tour done
├─ POST /onboarding/dismiss → dismisses checklist
├─ GET /onboarding/tool-templates → returns 6 templates

INTEGRATION TESTS (~8 tests):
├─ Full wizard flow: start → 5 steps → complete
├─ Wizard skip flow: start → skip → checklist visible
├─ Checklist auto-completion: create tool → firstToolCreated = true
├─ Checklist 100%: complete all 8 → status COMPLETED
├─ Event cascade: register → provision → OnboardingState created
├─ Dismiss: status changes, checklist hidden
├─ Product tour: complete → never shown again
├─ Invitation link: create, use, exhaust max uses

E2E TESTS (~5 tests):
├─ Registration → wizard auto-shows → complete 5 steps
├─ Registration → wizard skip → checklist shows
├─ Checklist CTA links navigate to correct pages
├─ Empty states show on pages with zero content
├─ Product tour targets exist (data-tour attributes)
```

---

## 28. Observability & Metrics

```
PROMETHEUS COUNTERS:
├─ onboarding_wizard_started_total          — wizard opened
├─ onboarding_step_completed_total{step}    — per-step completion (0-4)
├─ onboarding_step_skipped_total{step}      — per-step skip
├─ onboarding_wizard_completed_total        — full wizard completion
├─ onboarding_wizard_skipped_total          — entire wizard skipped
├─ onboarding_checklist_item_total{item}    — per-item completion
├─ onboarding_checklist_completed_total     — 100% checklist
├─ onboarding_checklist_dismissed_total     — checklist dismissed
├─ onboarding_tour_completed_total          — product tour finished
├─ onboarding_tour_skipped_total            — product tour skipped
├─ onboarding_invitation_link_created_total — invite links generated
├─ onboarding_invitation_link_used_total    — invite links consumed
├─ onboarding_verification_nudge_total{n}   — nudge emails sent (1,2,3)

HISTOGRAMS:
├─ onboarding_wizard_duration_seconds       — total wizard time
├─ onboarding_step_duration_seconds{step}   — per-step time
├─ onboarding_time_to_first_tool_seconds    — registration → first tool
├─ onboarding_time_to_activation_seconds    — registration → first execution

GAUGES:
├─ onboarding_active_wizards                — in-progress wizards
├─ onboarding_completion_rate               — % of orgs with 100% checklist

ALERTS:
├─ onboarding_wizard_completed_total / onboarding_wizard_started_total < 0.2
│  → WARN: wizard completion rate dropped below 20% (UX issue)
├─ onboarding_step_skipped_total{step=2} rate > 80%
│  → INFO: most users skip invite step (expected for solo users)
├─ onboarding_time_to_first_tool_seconds p95 > 1800
│  → WARN: users taking >30 min to create first tool (friction)
```

---

## 29. Execution Order

### Phase P1 — Database & Backend Core (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma schema: OnboardingState + InvitationLink models | 1h | — |
| P1.2 | Migration: add industry, orgSize, useCases to Organization | 0.5h | — |
| P1.3 | OnboardingService: state CRUD, step advance, checklist | 3h | P1.1 |
| P1.4 | OnboardingEventListener: 9 event handlers | 2h | P1.3 |
| P1.5 | OnboardingController: 7 endpoints | 1.5h | P1.3 |
| P1.6 | Tool templates: static JSON definitions (6 templates) | 1h | — |
| P1.7 | InvitationLink service: create, validate, revoke | 2h | P1.1 |
| P1.8 | Verification nudge: BullMQ jobs (3 delayed emails) | 1.5h | — |
| P1.9 | Unit tests: service, listener, controller | 3h | P1.3-P1.5 |

### Phase P2 — Frontend Wizard (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | onboardingApi client (all endpoints) | 1h | P1.5 |
| P2.2 | SetupWizard shell (modal, steps, progress, transitions) | 2.5h | P2.1 |
| P2.3 | WelcomeStep (org profile form) | 1.5h | P2.2 |
| P2.4 | InviteStep (email invites + invite link) | 2h | P2.2, P1.7 |
| P2.5 | CreateToolStep (template gallery + customize) | 2.5h | P2.2 |
| P2.6 | ConnectBackendStep (URL + auth + test connection) | 2h | P2.2 |
| P2.7 | ChoosePlanStep (plan cards + recommendation) | 2h | P2.2 |

### Phase P3 — Checklist, Tour, Empty States (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | OnboardingChecklist component (dashboard card) | 2h | P2.1 |
| P3.2 | ProductTour component (react-joyride, 8 steps) | 2h | — |
| P3.3 | Add data-tour attributes to main layout sidebar | 0.5h | — |
| P3.4 | EmptyState shared component | 1h | — |
| P3.5 | Apply EmptyState to 6+ list pages | 2h | P3.4 |
| P3.6 | EmailVerificationBanner component | 1h | — |
| P3.7 | Dashboard integration: wizard trigger, checklist, tour | 1.5h | P3.1, P3.2 |

### Phase P4 — Testing & Polish (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | Integration tests: wizard flow, event cascade, links | 3h | All |
| P4.2 | E2E tests: full registration → wizard → checklist | 2h | All |
| P4.3 | Confetti animation on 100% completion | 0.5h | P3.1 |
| P4.4 | Seed script: test org with partial onboarding state | 0.5h | — |

### Total Estimated Effort: ~47 hours (~6 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/event-emitter` | `^2.x` | Event-driven checklist completion | ✅ |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `react-router-dom` | `^6.x` | Routing | ✅ |
| `react-joyride` | `^2.x` | Product tour tooltips | ❌ NEW |
| `framer-motion` | `^11.x` | Wizard step transitions | ❌ NEW |
| `dayjs` | `^1.x` | Date formatting | ✅ |

New npm dependencies: **2** — `react-joyride` (guided tour tooltips, MIT, ~40KB gzipped) and `framer-motion` (step transition animations, MIT, ~35KB gzipped).

---

> **This is the single most impactful module for activation and retention.** The difference between "user registers and bounces" vs. "user registers and stays" is almost entirely determined by the first 5 minutes. This module fills those 5 minutes with purpose.

> **All the building blocks already exist.** Invitation system, tool CRUD, backend service creation, plan selection, email verification — this module doesn't reinvent any of them. It ORCHESTRATES them into a guided experience using event listeners that auto-complete checklist items.

> **Three layers of guidance.** The wizard drives the critical first session. The checklist persists across sessions until the user is fully activated. The empty states prevent dead-end pages forever. Each layer catches users the previous one missed.

> **2 new npm dependencies** (`react-joyride`, `framer-motion`). Everything else is already installed. The backend is lightweight: 1 new DB model, 7 API endpoints, 9 event listeners.
