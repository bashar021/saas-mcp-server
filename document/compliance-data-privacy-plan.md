# Compliance & Data Privacy — The Regulatory Foundation

## Execution amendment — 2026-10-26

- **Plan ID / stage:** COMP / H; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** LIFE, AUDIT, JOBS, FILE, SET. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own data inventory, DSAR orchestration, retention and legal-review evidence.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Privacy scanning exists; DSAR/export/consent/residency do not. Backups, object versions, queues and logs belong in the deletion inventory; legal hold overrides need an authorized owner.
- **Acceptance gate:** Export access is tenant-bound; deletion retries converge across stores; legal holds are enforced; legal conclusions require separate review.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partially implemented in backend; completion gates remain — see implementation-status.html
> **Last updated**: 2026-10-31
> **Scope**: The unified compliance and data privacy layer that makes the MCP SaaS legally defensible in GDPR, CCPA, SOC 2, and ISO 27001 regimes. Covers: consent management (ToS/Privacy Policy acceptance tracking with versioning), Data Subject Access Requests (DSAR — right to access, right to erasure, right to rectification, right to portability), cookie consent (banner + preference center), CCPA-specific controls (Do Not Sell, California disclosure), data classification & sensitivity tagging, automated PII scanning of stored data, data retention policy engine (plan-based + tenant-configurable), breach notification workflow (GDPR Art. 33/34 — 72-hour window), Record of Processing Activities (ROPA — Art. 30), Data Processing Agreement (DPA) management, sub-processor registry, compliance dashboard (audit-readiness posture view), data residency configuration (region selection for Enterprise), and the DPO (Data Protection Officer) contact configuration. This module UNIFIES the compliance features already scattered across 10+ modules into a coherent regulatory framework.  
> **NOT to be confused with**: Security Hardening (technical security controls — WAF, HSTS, CSP headers). This module is about LEGAL compliance, not technical security. The two are complementary — security hardening protects data; this module ensures we can PROVE we're handling data lawfully.  
> **Depends on**: LIFE, AUDIT, JOBS, FILE, SET; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 · Prisma 6 · PostgreSQL 17 · BullMQ (async DSAR processing, breach notifications) · Redis (consent cache) · crypto (hashing consent records) · React 19 · Ant Design 5 · react-router-dom v6

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The Compliance Layer](#2-architecture-overview--the-compliance-layer)
3. [Design Decisions — Build the Framework, Not a GRC Tool](#3-design-decisions--build-the-framework-not-a-grc-tool)
4. [Consent Management — ToS & Privacy Policy Acceptance](#4-consent-management--tos--privacy-policy-acceptance)
5. [Consent Versioning — Tracking What Users Agreed To](#5-consent-versioning--tracking-what-users-agreed-to)
6. [Cookie Consent — Banner & Preference Center](#6-cookie-consent--banner--preference-center)
7. [DSAR Engine — Data Subject Access Requests](#7-dsar-engine--data-subject-access-requests)
8. [Right to Access — GDPR Art. 15](#8-right-to-access--gdpr-art-15)
9. [Right to Erasure — GDPR Art. 17](#9-right-to-erasure--gdpr-art-17)
10. [Right to Rectification — GDPR Art. 16](#10-right-to-rectification--gdpr-art-16)
11. [Right to Portability — GDPR Art. 20](#11-right-to-portability--gdpr-art-20)
12. [CCPA-Specific Controls](#12-ccpa-specific-controls)
13. [Data Retention Policy Engine](#13-data-retention-policy-engine)
14. [Data Classification & Sensitivity Tagging](#14-data-classification--sensitivity-tagging)
15. [Automated PII Scanning](#15-automated-pii-scanning)
16. [Breach Notification Workflow — GDPR Art. 33/34](#16-breach-notification-workflow--gdpr-art-3334)
17. [Record of Processing Activities — GDPR Art. 30](#17-record-of-processing-activities--gdpr-art-30)
18. [Data Processing Agreement (DPA) Management](#18-data-processing-agreement-dpa-management)
19. [Sub-Processor Registry](#19-sub-processor-registry)
20. [Data Residency & Sovereignty](#20-data-residency--sovereignty)
21. [Compliance Dashboard — Audit-Readiness View](#21-compliance-dashboard--audit-readiness-view)
22. [Backend — Prisma Schema & Models](#22-backend--prisma-schema--models)
23. [Backend — Services & Controllers](#23-backend--services--controllers)
24. [Frontend — Compliance Pages](#24-frontend--compliance-pages)
25. [How This Module Connects to All Others](#25-how-this-module-connects-to-all-others)
26. [NestJS Module Architecture](#26-nestjs-module-architecture)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — COMPLIANCE IS SCATTERED AND INCOMPLETE:

WHAT EXISTS (across 10+ modules):
├─ Account deletion: User.deletionRequestedAt + 30-day soft-delete (Settings plan)
├─ Org deletion: 30-day soft-delete → PURGED (Tenant Provisioning plan)
├─ Data export: DataExportService → JSON → S3 → signed URL (Tenant Provisioning)
├─ Audit retention: plan-based (30/90/365/∞ days) with daily cleanup job (Audit Log)
├─ Encryption at rest: AWS RDS AES-256 + TLS 1.2+ (Data Isolation)
├─ App-level encryption: AES-256-GCM for secrets (EncryptionService)
├─ PII redaction in logs: nestjs-pino redacts auth/password/token (API Gateway)
├─ Sentry: sendDefaultPii=false, beforeSend strips headers (Observability)
├─ Privacy rules: regex PII patterns on tool I/O (Tenant Provisioning)
├─ Stripe PCI: card data never touches our server (Billing)
├─ Audit log anonymization: actorEmail → [REDACTED] on user deletion (Audit Log)

WHAT IS MISSING (this module fills):
├─ ❌ No consent management — users sign up with no ToS/PP acceptance tracked
├─ ❌ No consent versioning — no record of WHICH version they agreed to
├─ ❌ No cookie consent — no banner, no preference center
├─ ❌ No DSAR workflow — no way to process "give me my data" requests formally
├─ ❌ No Right to Access — scattered data, no unified personal data report
├─ ❌ No CCPA controls — no "Do Not Sell", no California-specific disclosures
├─ ❌ No data classification — no system to tag data by sensitivity level
├─ ❌ No PII scanning — only regex on tool I/O, nothing on stored records
├─ ❌ No breach notification — no workflow for 72-hour GDPR Art. 33 reporting
├─ ❌ No ROPA — no Record of Processing Activities (Art. 30 requirement)
├─ ❌ No DPA management — no way to display/sign/track DPAs
├─ ❌ No sub-processor registry — no published list of third-party processors
├─ ❌ No data residency — no region selection, no sovereignty controls
├─ ❌ No compliance dashboard — no view of "are we compliant?"
├─ ❌ No DPO contact — no configured Data Protection Officer

WHY THIS MATTERS:
├─ GDPR fines: up to 4% of annual global turnover or €20M (whichever is greater)
├─ CCPA fines: $2,500-$7,500 per violation
├─ SOC 2: required by most Enterprise customers before they sign
├─ ISO 27001: competitive differentiator, expected at scale
├─ Customer trust: "how do you handle my data?" is the #1 Enterprise sales question
├─ EU customers: GDPR compliance is REQUIRED, not optional
├─ California customers: CCPA compliance is REQUIRED
└─ A multi-tenant SaaS without compliance infrastructure is a liability
```

---

## 2. Architecture Overview — The Compliance Layer

```
┌──────────────────────────────────────────────────────────────────────┐
│  COMPLIANCE & DATA PRIVACY LAYER                                    │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │ CONSENT LAYER                                                  │ │
│  │ ├─ ToS/PP acceptance (versioned, timestamped, IP-recorded)    │ │
│  │ ├─ Cookie consent (banner + preference center)                │ │
│  │ ├─ Marketing consent (opt-in, separate from ToS)              │ │
│  │ └─ Consent records: immutable, auditable, exportable          │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │ DATA SUBJECT RIGHTS (DSAR ENGINE)                              │ │
│  │ ├─ Right to Access (Art. 15): unified personal data report    │ │
│  │ ├─ Right to Erasure (Art. 17): extends existing deletion flow │ │
│  │ ├─ Right to Rectification (Art. 16): profile data correction  │ │
│  │ ├─ Right to Portability (Art. 20): extends existing export    │ │
│  │ └─ DSAR tracking: request → acknowledge → process → fulfill  │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │ DATA GOVERNANCE                                                │ │
│  │ ├─ Data classification (PUBLIC, INTERNAL, CONFIDENTIAL, PII)  │ │
│  │ ├─ Data retention engine (plan + tenant-configurable policies)│ │
│  │ ├─ Automated PII scanning (stored records, not just I/O)     │ │
│  │ └─ Data residency (region config for Enterprise)              │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │ REGULATORY DOCUMENTATION                                      │ │
│  │ ├─ Record of Processing Activities (ROPA — Art. 30)           │ │
│  │ ├─ Data Processing Agreements (DPA)                           │ │
│  │ ├─ Sub-processor registry                                     │ │
│  │ ├─ DPO contact configuration                                  │ │
│  │ └─ Breach notification workflow (Art. 33/34 — 72h window)    │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │ COMPLIANCE DASHBOARD                                           │ │
│  │ ├─ Audit-readiness posture (checklist + score)                │ │
│  │ ├─ GDPR compliance status                                     │ │
│  │ ├─ SOC 2 mapping                                              │ │
│  │ ├─ Open DSARs, pending breach reports                         │ │
│  │ └─ Platform Admin: cross-tenant compliance overview           │ │
│  └────────────────────────────────────────────────────────────────┘ │
│                                                                      │
│  DB: ConsentRecord, ConsentVersion, DsarRequest, BreachReport,     │
│      DataClassification, RetentionPolicy, SubProcessor, DpaRecord  │
│  CACHE: Redis consent:{userId} (5min TTL)                          │
│  QUEUE: BullMQ dsar-processing, breach-notification                │
│  EVENTS: consent.*, dsar.*, breach.*, retention.*                  │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Build the Framework, Not a GRC Tool

```
OPTION A: USE A THIRD-PARTY GRC PLATFORM (Vanta, Drata, Secureframe)
├─ Pros: instant SOC 2 automation, compliance monitoring, auditor portal
├─ Cons: $15K-$50K/year, limited customization, data leaves the platform
├─ Cons: doesn't handle DSAR workflows, consent management, or data governance
├─ Use case: SOC 2 certification prep (use ALONGSIDE this module)
└─ VERDICT: ❌ Complementary tool, not a replacement for in-app compliance

OPTION B: USE A CONSENT MANAGEMENT PLATFORM (OneTrust, Cookiebot, Osano)
├─ Pros: cookie consent out of the box, consent records
├─ Cons: $200-$500/mo, external dependency for core legal obligation
├─ Cons: doesn't handle DSAR, data classification, breach notification
├─ Use case: if cookie consent is the ONLY need
└─ VERDICT: ❌ Overkill for cookie consent, underkill for everything else

OPTION C: BUILD IN-APP COMPLIANCE FRAMEWORK ← CHOSEN
├─ What we build:
│  ├─ Consent management (ToS/PP + cookies + marketing)
│  ├─ DSAR engine (request tracking + processing workflows)
│  ├─ Data retention engine (policy-based, automated cleanup)
│  ├─ Data classification system (tagging, not DLP)
│  ├─ Breach notification workflow (internal process)
│  ├─ ROPA, DPA, sub-processor registry (documentation)
│  └─ Compliance dashboard (posture assessment)
│
├─ What we DON'T build (use external tools for):
│  ├─ Automated SOC 2 evidence collection (use Vanta/Drata)
│  ├─ Penetration testing (use external pentest vendors)
│  ├─ Legal document generation (use legal counsel)
│  ├─ GDPR Data Protection Impact Assessment (use templates)
│  └─ Vendor risk management (out of scope)
│
├─ Why build:
│  ├─ Consent records are legally REQUIRED to be in our control
│  ├─ DSAR processing touches OUR data — can't outsource the plumbing
│  ├─ Data retention is tightly coupled to OUR domain models
│  ├─ Breach notification is a time-critical internal workflow
│  └─ Compliance dashboard is unique to OUR architecture
│
└─ VERDICT: ✅ Build the framework; layer external tools for certification

DESIGN PRINCIPLES:
├─ 1. IMMUTABLE CONSENT: consent records are append-only, never modified/deleted
├─ 2. DEFENSE IN DEPTH: compliance + security + isolation together
├─ 3. PRIVACY BY DEFAULT: PII minimization, shortest retention, least access
├─ 4. ACCOUNTABILITY: every data processing has a documented legal basis
├─ 5. AUDITABILITY: every compliance action is logged and timestamped
└─ 6. TENANT CONTROL: tenants can configure their own privacy posture
```

---

## 4. Consent Management — ToS & Privacy Policy Acceptance

```
CONSENT TYPES:

TYPE 1: TERMS OF SERVICE (ToS)
├─ Required: MANDATORY for all users (cannot use platform without accepting)
├─ When collected: during registration, on policy update (re-consent)
├─ Legal basis: Contract (GDPR Art. 6(1)(b))
├─ Stored: ConsentRecord with type=TERMS_OF_SERVICE
└─ Granularity: all-or-nothing (accept or can't use the platform)

TYPE 2: PRIVACY POLICY (PP)
├─ Required: MANDATORY for all users
├─ When collected: same as ToS (bundled in registration flow)
├─ Legal basis: Legitimate interest (GDPR Art. 6(1)(f)) + Contract
├─ Stored: ConsentRecord with type=PRIVACY_POLICY
└─ Note: PP acceptance is informational ("I acknowledge"), not consent per se

TYPE 3: MARKETING COMMUNICATIONS
├─ Required: OPTIONAL (opt-in, not opt-out — GDPR requirement)
├─ When collected: during registration (unchecked checkbox) or settings
├─ Legal basis: Consent (GDPR Art. 6(1)(a))
├─ Stored: ConsentRecord with type=MARKETING
├─ Withdrawal: user can revoke at any time (settings or unsubscribe link)
└─ Must be as easy to withdraw as to give

TYPE 4: COOKIE CONSENT
├─ Required: depends on cookie type (see Section 6)
├─ When collected: cookie banner on first visit
├─ Legal basis: Consent (ePrivacy Directive / GDPR)
├─ Stored: ConsentRecord with type=COOKIE_*
└─ Granularity: per-category (necessary, analytics, marketing)

CONSENT COLLECTION FLOW:

Registration page:
┌────────────────────────────────────────────────────────────────┐
│  Create your account                                            │
│                                                                 │
│  Name:      [_______________]                                  │
│  Email:     [_______________]                                  │
│  Password:  [_______________]                                  │
│  Org Name:  [_______________]                                  │
│                                                                 │
│  ☑ I agree to the [Terms of Service] and [Privacy Policy]     │
│    (required — links open in new tab)                          │
│                                                                 │
│  ☐ I'd like to receive product updates and tips via email     │
│    (optional — unchecked by default)                           │
│                                                                 │
│  [Create Account]                                               │
└────────────────────────────────────────────────────────────────┘

BACKEND — CONSENT RECORDING:
├─ POST /auth/register body now includes:
│  {
│    ...existing fields,
│    tosAccepted: true,          // Required — reject if false
│    privacyPolicyAccepted: true, // Required — reject if false
│    marketingConsent: false,     // Optional — default false
│  }
│
├─ On registration success, create ConsentRecords:
│  ├─ ConsentRecord { userId, type: TERMS_OF_SERVICE, version: "2.1", granted: true, ... }
│  ├─ ConsentRecord { userId, type: PRIVACY_POLICY, version: "1.3", granted: true, ... }
│  └─ ConsentRecord { userId, type: MARKETING, version: null, granted: false, ... }
│
├─ ConsentRecord is IMMUTABLE:
│  ├─ Never updated — new record created for each consent action
│  ├─ Revoking marketing consent = new record with granted: false
│  ├─ Full history preserved: granted → revoked → re-granted → ...
│  └─ This is a LEGAL requirement — consent must have an audit trail
```

---

## 5. Consent Versioning — Tracking What Users Agreed To

```
WHY VERSIONING:

├─ Legal changes ToS v2.0 → v2.1 (add arbitration clause)
├─ Privacy policy v1.2 → v1.3 (add new sub-processor)
├─ Users who accepted v2.0 may need to re-accept v2.1
├─ Regulators can ask: "did user X agree to clause Y?"
├─ We must prove: "User X agreed to ToS v2.0 on 2026-03-15 at 14:23 UTC from IP 1.2.3.4"
└─ Without versioning: legally indefensible

CONSENT VERSION MODEL:

┌─────────────────────────────────────────────────────────────────┐
│ ConsentVersion (the document being agreed to)                  │
├─────────────────────────────────────────────────────────────────┤
│ id              String     @id @default(cuid())                │
│ type            ConsentType (TERMS_OF_SERVICE | PRIVACY_POLICY)│
│ version         String     ("2.1", semantic versioning)        │
│ title           String     ("Terms of Service v2.1")           │
│ contentHash     String     (SHA-256 of the document content)   │
│ contentUrl      String     (URL to the hosted document)        │
│ summary         String?    (human-readable change summary)     │
│ requiresReconsent Boolean  (true = force re-acceptance)        │
│ effectiveAt     DateTime   (when this version becomes active)  │
│ createdAt       DateTime   @default(now())                     │
│ supersededAt    DateTime?  (when next version was published)   │
└─────────────────────────────────────────────────────────────────┘

RE-CONSENT FLOW:

When a new version with requiresReconsent=true becomes effective:
├─ 1. ConsentVersion published with effectiveAt in the future (7-day notice)
├─ 2. At effectiveAt: all users who haven't accepted → see re-consent modal
├─ 3. Re-consent modal:
│  ┌────────────────────────────────────────────────────────────────┐
│  │  We've updated our Terms of Service                           │
│  │                                                                │
│  │  Key changes:                                                  │
│  │  • Updated data processing section                             │
│  │  • Added new sub-processor (Sentry)                           │
│  │  • Clarified data retention terms                              │
│  │                                                                │
│  │  [Read full Terms of Service v2.1 →]                          │
│  │                                                                │
│  │  ☑ I agree to the updated Terms of Service                   │
│  │                                                                │
│  │  [Accept & Continue]                                           │
│  └────────────────────────────────────────────────────────────────┘
│
├─ 4. User must accept to continue using the platform
├─ 5. New ConsentRecord created (linked to new ConsentVersion)
├─ 6. If user doesn't accept within 30 days → account restricted (read-only)
└─ 7. Email notification sent when new version published

NON-BREAKING VERSION (requiresReconsent=false):
├─ Minor wording changes, formatting fixes
├─ No re-consent needed
├─ Just update the version — old consents remain valid
└─ Still tracked: new version published, old one superseded
```

---

## 6. Cookie Consent — Banner & Preference Center

```
COOKIE CATEGORIES:

CATEGORY 1: STRICTLY NECESSARY (no consent needed)
├─ Session cookies (JWT in HttpOnly cookie)
├─ CSRF protection token
├─ Cookie consent preference cookie itself
└─ Legal basis: legitimate interest (required for site to function)

CATEGORY 2: FUNCTIONAL (consent needed — opt-in by default: ON)
├─ Language/locale preference
├─ Timezone preference
├─ UI state (sidebar collapsed, theme)
└─ Legal basis: consent (but defaults to ON as it improves UX)

CATEGORY 3: ANALYTICS (consent needed — opt-in by default: OFF)
├─ Usage analytics (if we add product analytics later)
├─ Performance monitoring (if using RUM)
├─ Error tracking session replay (if Sentry session replay enabled)
└─ Legal basis: consent (MUST be opt-in for GDPR)

CATEGORY 4: MARKETING (consent needed — opt-in by default: OFF)
├─ Third-party tracking pixels (if any)
├─ Advertising cookies (unlikely for B2B SaaS, but future-proof)
└─ Legal basis: consent (MUST be opt-in for GDPR)

COOKIE BANNER:

┌────────────────────────────────────────────────────────────────┐
│  🍪 We use cookies to improve your experience.                │
│                                                                 │
│  We use strictly necessary cookies to make the site work.      │
│  We'd also like to use analytics cookies to understand how     │
│  you use the platform, so we can make it better.               │
│                                                                 │
│  [Accept All]  [Reject Non-Essential]  [Customize →]          │
│                                                                 │
│  [Privacy Policy]                                               │
└────────────────────────────────────────────────────────────────┘

PREFERENCE CENTER (opened by "Customize"):

┌────────────────────────────────────────────────────────────────┐
│  Cookie Preferences                                             │
│                                                                 │
│  ┌──────────────────────────────────────┐                      │
│  │ Strictly Necessary         [Always On]│  (not toggleable)   │
│  │ Required for the site to function.   │                      │
│  └──────────────────────────────────────┘                      │
│                                                                 │
│  ┌──────────────────────────────────────┐                      │
│  │ Functional                    [ON/OFF]│                      │
│  │ Remember your preferences.           │                      │
│  └──────────────────────────────────────┘                      │
│                                                                 │
│  ┌──────────────────────────────────────┐                      │
│  │ Analytics                     [ON/OFF]│                      │
│  │ Help us understand usage patterns.   │                      │
│  └──────────────────────────────────────┘                      │
│                                                                 │
│  ┌──────────────────────────────────────┐                      │
│  │ Marketing                     [ON/OFF]│                      │
│  │ Third-party tracking (if any).       │                      │
│  └──────────────────────────────────────┘                      │
│                                                                 │
│  [Save Preferences]                                             │
└────────────────────────────────────────────────────────────────┘

IMPLEMENTATION:
├─ Cookie preference stored in: cookie `mcp_cookie_consent` (JSON, 365-day expiry)
│  Value: { necessary: true, functional: true, analytics: false, marketing: false, version: "1.0", updatedAt: "ISO" }
├─ Also stored server-side: ConsentRecord with type=COOKIE_ANALYTICS, COOKIE_MARKETING, etc.
├─ No third-party consent library — our own component (simple, no dependency)
├─ Banner shown on EVERY visit until preference is saved
├─ "Accept All" → all categories ON
├─ "Reject Non-Essential" → only necessary ON
├─ Preference center accessible from: footer link + /settings/privacy
├─ JavaScript that sets analytics/marketing cookies checks the preference BEFORE running
└─ Re-shown when cookie consent version changes (version bump in ConsentVersion)
```

---

## 7. DSAR Engine — Data Subject Access Requests

```
WHAT IS A DSAR:

├─ Data Subject Access Request
├─ GDPR Art. 15-22: users have RIGHTS over their personal data
├─ Any user can request: access, erasure, rectification, portability
├─ We MUST respond within 30 days (extendable to 90 for complex requests)
├─ Failure to respond: regulatory complaint → investigation → fine
└─ This module provides the WORKFLOW, not just the API endpoints

DSAR LIFECYCLE:

  SUBMITTED ──▶ ACKNOWLEDGED ──▶ VERIFYING ──▶ PROCESSING ──▶ FULFILLED
      │              │                │             │              │
      │              │(auto,          │(identity    │(gathering    │(delivered
      │              │ ≤3 days)       │ confirmed)  │ data)        │ to user)
      │              │                │             │              │
      │              │                ▼             │              │
      │              │           REJECTED           │              │
      │              │           (identity          │              │
      │              │            not verified)     │              │
      │              │                              │              │
      │              │                              ▼              │
      │              │                         EXTENDED            │
      │              │                         (complex,           │
      │              │                          +60 days)          │
      │              │                                             │
      └──────────────┴─────────────────────────────────────────────┘
                                                          │
                                                          ▼
                                                     CLOSED

TIMING:
├─ Acknowledge: within 3 business days (auto-email on submission)
├─ Identity verification: within 5 days (user must confirm identity)
├─ Processing: within 30 calendar days from submission
├─ Extension: +60 days if complex (must notify user with reason)
└─ Total maximum: 90 calendar days
```

### DSAR Prisma Model

```prisma
enum DsarType {
  ACCESS          // Art. 15 — give me my data
  ERASURE         // Art. 17 — delete my data
  RECTIFICATION   // Art. 16 — correct my data
  PORTABILITY     // Art. 20 — export my data
  OBJECTION       // Art. 21 — stop processing
  RESTRICTION     // Art. 18 — limit processing
}

enum DsarStatus {
  SUBMITTED
  ACKNOWLEDGED
  VERIFYING
  PROCESSING
  EXTENDED
  FULFILLED
  REJECTED
  CLOSED
}

model DsarRequest {
  id                 String      @id @default(cuid())
  userId             String
  user               User        @relation(fields: [userId], references: [id])
  organizationId     String?     // null for platform-level requests
  organization       Organization? @relation(fields: [organizationId], references: [id])
  type               DsarType
  status             DsarStatus  @default(SUBMITTED)
  description        String      // User's description of what they want
  identityVerifiedAt DateTime?   // When identity was confirmed
  acknowledgedAt     DateTime?
  processingStartedAt DateTime?
  extendedAt         DateTime?
  extensionReason    String?
  fulfilledAt        DateTime?
  rejectedAt         DateTime?
  rejectionReason    String?
  resultUrl          String?     // Signed URL for downloadable result (access/portability)
  resultExpiresAt    DateTime?   // Signed URL expiry
  dueAt              DateTime    // 30 days from submission (or 90 if extended)
  assignedTo         String?     // Platform admin handling this DSAR
  notes              String?     // Internal notes (not visible to user)
  createdAt          DateTime    @default(now())
  updatedAt          DateTime    @updatedAt

  @@index([userId])
  @@index([status])
  @@index([dueAt])
  @@map("dsar_requests")
}
```

---

## 8. Right to Access — GDPR Art. 15

```
WHAT THE USER GETS:

A unified personal data report containing ALL data we hold about them:

SECTION 1: PERSONAL INFORMATION
├─ Name, email, phone, avatar URL, bio
├─ Timezone, locale
├─ Account creation date, last login
├─ Account status (active, suspended, pending verification)
└─ isPlatformAdmin status

SECTION 2: ORGANIZATION MEMBERSHIPS
├─ Each org: name, slug, role, join date
├─ Invitation history (who invited them, when)
└─ Removed memberships (when, by whom)

SECTION 3: AUTHENTICATION DATA
├─ Auth methods used (email/password, Google OAuth, GitHub OAuth, etc.)
├─ OAuth accounts linked (provider, provider email)
├─ MFA status (enabled/disabled, method)
├─ Password last changed date
└─ NOTE: actual password hash and MFA secrets are NOT included (security)

SECTION 4: SESSION DATA
├─ Active sessions (device, IP, location, last active)
├─ Session history (last 90 days)
└─ NOTE: IP addresses are personal data under GDPR

SECTION 5: ACTIVITY DATA
├─ Audit log entries where this user is the actor (90 days)
├─ Tools created, modified, executed
├─ API keys created (names only, not key values)
└─ Webhooks configured

SECTION 6: BILLING DATA (if applicable)
├─ Stripe customer ID (but NOT card numbers — those are in Stripe)
├─ Subscription history
├─ Invoice history
└─ Payment method type (card brand, last 4 digits — from Stripe)

SECTION 7: CONSENT RECORDS
├─ Full consent history (every consent given or revoked)
├─ Current consent status per type
└─ ToS/PP versions accepted

SECTION 8: COMMUNICATION PREFERENCES
├─ Notification settings (all 15 boolean preferences)
├─ Marketing consent status
└─ Email verification status

IMPLEMENTATION:
├─ Assembled by: DsarAccessService.generateReport(userId)
├─ Format: JSON + human-readable HTML report
├─ Async: BullMQ job (can take 30-60 seconds to gather all data)
├─ Delivered: signed S3 URL (24-hour expiry), email notification
├─ Excluded: password hashes, encryption keys, MFA secrets (security)
├─ Excluded: other users' data (even in shared orgs)
└─ RLS: bypassed for this user's data across all their orgs
```

---

## 9. Right to Erasure — GDPR Art. 17

```
EXTENDS EXISTING DELETION FLOW:

CURRENT (Settings plan):
├─ POST /me/account/delete → User.deletionRequestedAt = now()
├─ 30-day grace period, user can cancel
├─ After 30 days: background job hard-deletes
└─ Audit logs anonymized (actorEmail → [REDACTED])

THIS MODULE ADDS:
├─ DSAR wrapper: user submits erasure DSAR → tracked in DsarRequest
├─ Identity verification before processing (prevent malicious requests)
├─ Formal acknowledgment email (GDPR requirement)
├─ Detailed erasure report: what was deleted, what was retained (and why)
├─ Retained data justification (legal basis for each retention):
│  ├─ Audit logs: retained for compliance (Art. 17(3)(e) — legal claims)
│  ├─ Billing records: retained for tax/accounting (Art. 17(3)(b))
│  ├─ Consent records: retained to prove consent was given (Art. 7(1))
│  └─ All retained data anonymized where possible
├─ Cascading deletion across all orgs the user belongs to
├─ Stripe customer data: deletion request sent to Stripe (they handle theirs)
└─ Confirmation email when erasure is complete

WHAT IS DELETED:
├─ User profile (name, email, phone, avatar, bio)
├─ OAuth accounts
├─ Sessions (all)
├─ Notification preferences
├─ API keys owned by this user
├─ Refresh tokens
├─ Onboarding state (if they're the org owner)

WHAT IS ANONYMIZED (not deleted):
├─ Audit log entries: actorEmail → [REDACTED], actorName → [REDACTED]
│  actorId retained (for audit trail integrity) but no longer resolvable
├─ Tool ownership: reassigned to org (if shared tools)
└─ Invitation records: inviterEmail → [REDACTED]

WHAT IS RETAINED (with legal basis):
├─ Audit log entries (Art. 17(3)(e) — defense of legal claims)
│  Retention: per plan policy (30/90/365 days), then deleted
├─ Billing/invoice records (Art. 17(3)(b) — legal obligation)
│  Retention: 7 years (tax law in most jurisdictions)
├─ Consent records (Art. 7(1) — proof of consent)
│  Retention: indefinite (required to prove consent was valid)
└─ DsarRequest itself (Art. 5(2) — accountability)
```

---

## 10. Right to Rectification — GDPR Art. 16

```
SIMPLEST OF THE RIGHTS:

├─ User can update their personal data at any time
├─ Already supported: PATCH /me/profile (Settings plan)
├─ This module adds: formal DSAR tracking for rectification requests
│  (user can also submit a formal request if self-service doesn't cover it)

WHAT CAN BE RECTIFIED (self-service):
├─ Name → PATCH /me/profile { name: "New Name" }
├─ Email → PATCH /me/email (requires verification of new email)
├─ Phone → PATCH /me/profile { phoneNumber: "+1..." }
├─ Bio → PATCH /me/profile { bio: "..." }
├─ Timezone → PATCH /me/profile { timezone: "America/New_York" }
├─ Locale → PATCH /me/profile { locale: "en-US" }
├─ Avatar → POST /me/avatar (upload new image)
└─ Org name → PATCH /organizations/:id { name: "..." } (OWNER only)

WHAT REQUIRES FORMAL DSAR (can't self-service):
├─ Data in audit logs (immutable — can only annotate, not modify)
├─ Data in backups (handled by noting the correction, not modifying backups)
├─ Data in third-party systems (Stripe customer name/email — we send update to Stripe)
└─ Historical data that has been exported (we can't modify exported files)

IMPLEMENTATION:
├─ Self-service: existing profile/org update endpoints (no new code)
├─ Formal DSAR: DsarRequest with type=RECTIFICATION
│  ├─ User describes what's wrong and what it should be
│  ├─ Platform admin reviews and applies correction
│  ├─ Confirmation sent to user
│  └─ Audit logged: dsar.rectification_applied
```

---

## 11. Right to Portability — GDPR Art. 20

```
EXTENDS EXISTING DATA EXPORT:

CURRENT (Tenant Provisioning plan):
├─ DataExportService.requestExport() → BullMQ job
├─ Export: org info, members, tools (with versions), services (excl. creds), privacy rules, audit (90d)
├─ Format: JSON (mcp-platform-export-v1)
├─ Delivery: S3 signed URL (24h expiry) + email
├─ Feature flag: data_export (STARTER+)

THIS MODULE ADDS:
├─ PERSONAL data export (not just org data):
│  ├─ User profile, auth methods, session history
│  ├─ Consent records, notification preferences
│  ├─ Cross-org: all orgs the user belongs to
│  └─ Billing history (from Stripe)
├─ Machine-readable format: JSON + CSV (GDPR requires "structured, commonly used" format)
├─ DSAR tracking wrapper: DsarRequest with type=PORTABILITY
├─ Available on ALL plans (GDPR right cannot be gated by plan)
│  ├─ NOTE: the existing data_export flag gates ORG-level export (team data)
│  ├─ This PERSONAL export is a GDPR right — always available
│  └─ Different feature: org export = team collaboration tool; personal export = legal right
└─ Response time: within 30 days (GDPR deadline)
```

---

## 12. CCPA-Specific Controls

```
CCPA (California Consumer Privacy Act) + CPRA (California Privacy Rights Act):

WHO IT APPLIES TO:
├─ California residents (users with California billing/IP address)
├─ Businesses with: >$25M revenue, or >50K consumers' data, or >50% revenue from selling data
├─ MCP probably hits this if we have California Enterprise customers
└─ Even if we don't hit thresholds YET, building it now is prudent

CCPA RIGHTS (overlap with GDPR + additional):
├─ Right to Know (≈ GDPR Art. 15): what data we collect and why → covered by DSAR Access
├─ Right to Delete (≈ GDPR Art. 17): delete my data → covered by DSAR Erasure
├─ Right to Opt-Out of Sale: "Do Not Sell My Personal Information" → NEW
├─ Right to Non-Discrimination: can't penalize for exercising rights → policy
├─ Right to Correct (≈ GDPR Art. 16): fix my data → covered by DSAR Rectification
└─ Right to Limit Use of Sensitive PI: limit how sensitive data is used → policy

"DO NOT SELL" TOGGLE:

NOTE: MCP does NOT sell personal data. But CCPA requires the disclosure
even if you don't sell data. The toggle exists for transparency.

Settings → Privacy:
┌────────────────────────────────────────────────────────────────┐
│  California Privacy Rights                                      │
│                                                                 │
│  Do Not Sell or Share My Personal Information        [Toggle]  │
│                                                                 │
│  MCP does not sell your personal information to third parties. │
│  This toggle is provided for transparency under the California │
│  Consumer Privacy Act (CCPA).                                   │
│                                                                 │
│  Current status: ● Not selling your data                       │
│                                                                 │
│  [Learn more about your California privacy rights →]           │
└────────────────────────────────────────────────────────────────┘

IMPLEMENTATION:
├─ User model: doNotSell Boolean @default(false)
├─ POST /me/privacy/do-not-sell { enabled: true/false }
├─ ConsentRecord created: type=CCPA_DO_NOT_SELL
├─ If enabled: exclude user from any future analytics sharing/data partnerships
├─ Footer link on ALL pages: "Do Not Sell My Personal Information"
│  (CCPA requires this link to be visible on the homepage)
└─ Global Privacy Control (GPC) header detection:
   ├─ Browser sends: Sec-GPC: 1
   ├─ Server detects: treat as opt-out (CCPA requirement)
   └─ Auto-set doNotSell=true for users with GPC header
```

---

## 13. Data Retention Policy Engine

```
EXISTING RETENTION (scattered across modules):

Module              │ Data Type          │ Current Retention
────────────────────┼────────────────────┼──────────────────
Audit Log           │ Audit entries      │ Plan-based: 30/90/365/∞ days
Session & Token     │ Refresh tokens     │ 7 days (expiry)
Session & Token     │ Active sessions    │ Until revoked or expired
Observability       │ Prometheus metrics │ 15 days
Observability       │ Loki logs          │ 72 hours
Webhook Delivery    │ Delivery logs      │ Not specified
Webhook Processing  │ Dead letter queue  │ 30 days
Settings            │ Deleted accounts   │ 30 days (soft delete)
Tenant Provisioning │ Deleted orgs       │ 30 days (soft delete)

THIS MODULE ADDS — UNIFIED RETENTION ENGINE:

model RetentionPolicy {
  id               String   @id @default(cuid())
  organizationId   String?  // null = platform-level default
  organization     Organization? @relation(fields: [organizationId], references: [id])
  dataCategory     String   // "audit_logs", "sessions", "webhook_delivery_logs", etc.
  retentionDays    Int      // How long to keep
  source           String   // "plan_default" | "tenant_override" | "legal_hold"
  legalBasis       String?  // Why this retention period (GDPR Art. 5(1)(e))
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  @@unique([organizationId, dataCategory])
  @@map("retention_policies")
}

DEFAULT RETENTION MATRIX:

Data Category          │ FREE  │ STARTER │ PRO   │ ENTERPRISE │ Legal Minimum
───────────────────────┼───────┼─────────┼───────┼────────────┼──────────────
Audit logs             │ 30d   │ 90d     │ 365d  │ ∞          │ 30d (SOC 2)
Active sessions        │ 7d    │ 7d      │ 7d    │ 30d        │ —
Webhook delivery logs  │ 7d    │ 30d     │ 90d   │ 365d       │ —
API request logs       │ 3d    │ 7d      │ 30d   │ 90d        │ —
Tool execution logs    │ 7d    │ 30d     │ 90d   │ 365d       │ —
Deleted users          │ 30d   │ 30d     │ 30d   │ 30d        │ 30d (GDPR grace)
Deleted orgs           │ 30d   │ 30d     │ 30d   │ 30d        │ 30d (GDPR grace)
Billing records        │ 2555d │ 2555d   │ 2555d │ 2555d      │ 7yr (tax law)
Consent records        │ ∞     │ ∞       │ ∞     │ ∞          │ ∞ (proof req.)
DSAR requests          │ ∞     │ ∞       │ ∞     │ ∞          │ ∞ (accountability)

TENANT-CONFIGURABLE (PRO + ENTERPRISE):
├─ Feature flag: data_retention_custom (PRO=true, ENTERPRISE=true)
├─ Tenants can SHORTEN retention (privacy-first)
├─ Tenants CANNOT go below legal minimum
├─ Tenants CANNOT go above plan maximum (except Enterprise = ∞)
├─ Settings UI: /settings/privacy → Data Retention
└─ Override stored in RetentionPolicy with source=tenant_override

LEGAL HOLD:
├─ Platform admin can place a "legal hold" on an org's data
├─ Legal hold = retention set to ∞ for ALL data categories
├─ Overrides plan limits and tenant settings
├─ Use case: litigation, regulatory investigation, subpoena
├─ API: POST /platform/orgs/:id/legal-hold { reason, indefinite: true }
├─ Only platform admin can apply/lift legal holds
└─ Audit logged: platform.legal_hold_applied, platform.legal_hold_lifted

RETENTION ENFORCEMENT:

RetentionCleanupJob (BullMQ cron, daily at 4 AM UTC):
├─ For each data category:
│  ├─ Get effective retention for each org (plan default → tenant override → legal hold)
│  ├─ Delete records older than retention period
│  ├─ Skip orgs with legal holds
│  └─ Log: retention.cleanup_executed { category, orgId, deletedCount }
├─ Runs AFTER the existing AuditRetentionJob (3 AM) to avoid conflict
├─ Batch size: 1000 records per DELETE (avoid long locks)
└─ Metrics: retention_records_deleted_total{category}
```

---

## 14. Data Classification & Sensitivity Tagging

```
DATA CLASSIFICATION LEVELS:

LEVEL 1: PUBLIC
├─ Data that can be shared publicly without risk
├─ Examples: org name, published tool names, public API documentation
├─ Handling: no special controls
└─ Label: 🟢 Public

LEVEL 2: INTERNAL
├─ Data for internal use within the organization
├─ Examples: tool configurations, member list, org settings
├─ Handling: RLS-protected, org-scoped
└─ Label: 🔵 Internal

LEVEL 3: CONFIDENTIAL
├─ Sensitive business data requiring elevated protection
├─ Examples: backend service URLs, API key names, webhook endpoints
├─ Handling: encrypted at rest, audit-logged access
└─ Label: 🟡 Confidential

LEVEL 4: RESTRICTED (PII / SECRETS)
├─ Personal data, credentials, and secrets
├─ Examples: email, phone, password hash, API key values, OAuth tokens
├─ Handling: encrypted at rest + app-level encryption, minimal retention, redacted in logs
└─ Label: 🔴 Restricted

CLASSIFICATION REGISTRY:

model DataClassification {
  id               String   @id @default(cuid())
  modelName        String   // Prisma model: "User", "Organization", "BackendService"
  fieldName        String   // Field: "email", "passwordHash", "baseUrl"
  classification   DataSensitivity // PUBLIC, INTERNAL, CONFIDENTIAL, RESTRICTED
  containsPii      Boolean  @default(false)
  piiType          String?  // "email", "phone", "name", "ip_address", "financial"
  encryptedAtRest  Boolean  @default(false)
  encryptedInApp   Boolean  @default(false) // AES-256-GCM via EncryptionService
  redactedInLogs   Boolean  @default(false)
  retentionCategory String? // Links to RetentionPolicy.dataCategory
  legalBasis       String?  // GDPR legal basis for processing this field
  notes            String?
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  @@unique([modelName, fieldName])
  @@map("data_classifications")
}

enum DataSensitivity {
  PUBLIC
  INTERNAL
  CONFIDENTIAL
  RESTRICTED
}

PRE-SEEDED CLASSIFICATIONS (critical fields):

Model              │ Field           │ Level       │ PII  │ Encrypted │ Redacted
───────────────────┼─────────────────┼─────────────┼──────┼───────────┼─────────
User               │ email           │ RESTRICTED  │ ✓    │ at-rest   │ ✓
User               │ name            │ RESTRICTED  │ ✓    │ at-rest   │ —
User               │ passwordHash    │ RESTRICTED  │ —    │ argon2id  │ ✓
User               │ phoneNumber     │ RESTRICTED  │ ✓    │ at-rest   │ ✓
User               │ avatarUrl       │ INTERNAL    │ —    │ —         │ —
User               │ bio             │ INTERNAL    │ —    │ —         │ —
User               │ isPlatformAdmin │ CONFIDENTIAL│ —    │ —         │ —
OAuthAccount       │ accessToken     │ RESTRICTED  │ —    │ AES-GCM  │ ✓
OAuthAccount       │ providerEmail   │ RESTRICTED  │ ✓    │ at-rest   │ —
Session            │ ipAddress       │ RESTRICTED  │ ✓    │ at-rest   │ —
Session            │ userAgent       │ INTERNAL    │ —    │ —         │ —
ApiKey             │ keyHash         │ RESTRICTED  │ —    │ SHA-256   │ ✓
BackendService     │ credentials     │ RESTRICTED  │ —    │ AES-GCM  │ ✓
BackendService     │ baseUrl         │ CONFIDENTIAL│ —    │ —         │ —
WebhookEndpoint    │ signingSecret   │ RESTRICTED  │ —    │ AES-GCM  │ ✓
Organization       │ name            │ INTERNAL    │ —    │ —         │ —
Organization       │ slug            │ PUBLIC      │ —    │ —         │ —
AuditLog           │ actorEmail      │ RESTRICTED  │ ✓    │ at-rest   │ —
AuditLog           │ ipAddress       │ RESTRICTED  │ ✓    │ at-rest   │ —

USE CASES:
├─ DSAR Access: classification tells us which fields to include in report
├─ DSAR Erasure: classification tells us which fields to delete vs anonymize
├─ PII scanning: classification tells us where PII lives (expected locations)
├─ Compliance dashboard: shows "how much PII do we process?"
├─ Audit: prove to auditors we know where our sensitive data is
└─ New field review: when adding a DB field, classify it (dev process gate)
```

---

## 15. Automated PII Scanning

```
WHAT ALREADY EXISTS:

Tenant Provisioning plan: regex-based PII detection on tool I/O at RUNTIME:
├─ SSN: \d{3}-\d{2}-\d{4}
├─ Credit card: \d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}
├─ Email: standard email regex
├─ Phone: phone number pattern
├─ API key: (sk_|pk_|api_)[a-zA-Z0-9]{20,}

WHAT THIS MODULE ADDS — STORED DATA SCANNING:

PII Scanner: periodic background job that scans STORED records for unexpected PII.

WHY:
├─ Tool descriptions might contain customer emails ("contact john@acme.com")
├─ Audit log metadata might contain PII (JSON blobs with user info)
├─ Tool input/output logs might contain PII from test executions
├─ Free-text fields (bio, tool descriptions) are PII risks
└─ We should know where PII lives BEFORE a DSAR arrives

HOW:
├─ BullMQ job: pii-scan (weekly, Sunday 2 AM UTC)
├─ Scans: free-text fields in models flagged for scanning
│  ├─ Tool.description, Tool.metadata
│  ├─ AuditLog.metadata (JSON blob — scan string values)
│  ├─ Organization.useCases (array of strings)
│  └─ User.bio
├─ Scanner: regex-based (same patterns as runtime PII detection)
├─ Results stored: PiiScanResult model
│  ├─ modelName, recordId, fieldName, piiType, snippet (masked), foundAt
│  └─ status: DETECTED | REVIEWED | FALSE_POSITIVE | REMEDIATED
├─ Notifications: platform admin gets weekly PII scan summary
├─ Dashboard: compliance dashboard shows PII hotspots
└─ NOT a DLP tool — this is awareness, not prevention

PERFORMANCE:
├─ Scans only NEW/MODIFIED records since last scan (updatedAt > lastScanAt)
├─ Batch size: 500 records per query
├─ Timeout: 30 minutes max per scan run
├─ Does NOT scan encrypted fields (already protected)
├─ Does NOT scan audit log bodies older than 30 days (diminishing returns)
└─ Scan state: lastScanAt stored per model per org
```

---

## 16. Breach Notification Workflow — GDPR Art. 33/34

```
GDPR REQUIREMENTS:

Art. 33: Notify the SUPERVISORY AUTHORITY within 72 hours of becoming
         aware of a personal data breach (unless unlikely to result in risk)

Art. 34: Notify the AFFECTED DATA SUBJECTS without undue delay if
         the breach is likely to result in HIGH RISK to their rights

THIS IS AN INTERNAL WORKFLOW — NOT AUTOMATED DETECTION:
├─ Breach detection is done by humans (security team, monitoring alerts)
├─ This module provides the PROCESS once a breach is identified
├─ The workflow ensures we meet the 72-hour notification window
└─ Breach report is a record of what happened and what we did about it

BREACH REPORT MODEL:

model BreachReport {
  id                  String        @id @default(cuid())
  title               String        // "Unauthorized API key exposure"
  severity            BreachSeverity
  description         String        // What happened
  discoveredAt        DateTime      // When we became aware
  occurredAt          DateTime?     // When the breach actually happened
  dataTypes           String[]      // ["email", "name", "api_key"]
  affectedUserCount   Int?          // Estimated affected users
  affectedOrgIds      String[]      // Which orgs are affected
  rootCause           String?       // Why it happened
  containmentActions  String?       // What we did to stop it
  remediationActions  String?       // What we did to fix the root cause
  riskAssessment      String?       // Likelihood × impact assessment

  // Notifications
  authorityNotifiedAt    DateTime?  // When we notified the DPA
  authorityReference     String?    // DPA reference number
  usersNotifiedAt        DateTime?  // When we notified affected users
  notificationMethod     String?    // "email" | "in-app" | "both"

  // Status
  status              BreachStatus  @default(IDENTIFIED)
  reportedById        String        // Platform admin who filed the report
  assignedToId        String?       // Platform admin handling it
  closedAt            DateTime?
  closedById          String?

  // Timing
  notificationDeadline DateTime     // discoveredAt + 72 hours
  isOverdue           Boolean       @default(false)

  createdAt           DateTime      @default(now())
  updatedAt           DateTime      @updatedAt

  @@map("breach_reports")
}

enum BreachSeverity {
  LOW       // No PII exposed, no user impact
  MEDIUM    // Limited PII, contained quickly
  HIGH      // Significant PII exposure, many users affected
  CRITICAL  // Mass PII exposure, financial/identity theft risk
}

enum BreachStatus {
  IDENTIFIED      // Breach discovered, report created
  INVESTIGATING   // Determining scope and impact
  CONTAINED       // Breach stopped, investigating root cause
  NOTIFYING       // Sending notifications to authority/users
  REMEDIATING     // Fixing root cause
  CLOSED          // All actions complete, report filed
}

72-HOUR TIMELINE:

T+0h:    Breach discovered → BreachReport created
         ├─ Status: IDENTIFIED
         ├─ notificationDeadline = now + 72h
         ├─ BullMQ delayed job: breach-deadline-alert (at T+48h, T+66h, T+71h)
         └─ Audit event: breach.identified

T+0-24h: Investigation
         ├─ Determine: what data, how many users, root cause
         ├─ Status: INVESTIGATING
         └─ Update report with findings

T+24-48h: Containment + risk assessment
          ├─ Status: CONTAINED
          ├─ Risk assessment: does this require user notification? (Art. 34)
          │  ├─ HIGH risk → notify users (Art. 34)
          │  └─ LOW risk → document why not notifying (accountability)
          └─ Prepare DPA notification (if required)

T+48h:   FIRST DEADLINE ALERT
         ├─ Email + Slack notification to all platform admins
         └─ "24 hours until GDPR notification deadline"

T+66h:   SECOND DEADLINE ALERT
         ├─ URGENT: "6 hours until deadline"
         └─ Escalate to DPO

T+71h:   FINAL DEADLINE ALERT
         ├─ CRITICAL: "1 hour until deadline"
         └─ If not notified yet: automatic escalation

T+72h:   DEADLINE
         ├─ If authorityNotifiedAt is null → isOverdue = true
         ├─ Overdue is a compliance violation — must still notify ASAP
         └─ Document reason for delay

POST-72h: Remediation
          ├─ Status: REMEDIATING → CLOSED
          ├─ Document all actions taken
          └─ Post-mortem for learning

USER NOTIFICATION (if Art. 34 applies):

BullMQ job: breach-notification (fan out emails to affected users)
├─ Template: breach-notification
├─ Content: what happened, what data was exposed, what we did, what user should do
├─ Personalized: each user sees only data types relevant to them
├─ Channel: email (primary) + in-app banner (secondary)
├─ Rate: max 100 emails/second (respect email provider limits)
└─ Audit: breach.users_notified { count, method }
```

---

## 17. Record of Processing Activities — GDPR Art. 30

```
WHAT IS ROPA:

Record of Processing Activities — a document that describes ALL processing
of personal data within the organization. GDPR Art. 30 requires this for
any data controller with >250 employees OR whose processing involves
PII, special categories of data, or criminal convictions.

Even if we're under 250 employees, we process PII → ROPA is required.

THIS IS A LIVING DOCUMENT, NOT A CODE FEATURE:

ROPA ENTRIES:

model RopaEntry {
  id                   String   @id @default(cuid())
  processingActivity   String   // "User Registration"
  purpose              String   // "To create and manage user accounts"
  legalBasis           String   // "Contract (Art. 6(1)(b))"
  dataCategories       String[] // ["name", "email", "password"]
  dataSubjects         String[] // ["Platform users", "Organization members"]
  recipients           String[] // ["Stripe (billing)", "Sentry (error tracking)"]
  transfersOutsideEU   Boolean  @default(false)
  transferSafeguards   String?  // "Standard Contractual Clauses" if transfers exist
  retentionPeriod      String   // "Duration of account + 30 days"
  securityMeasures     String   // "Encryption at rest, TLS, RLS, access control"
  automatedDecisions   Boolean  @default(false) // Art. 22 — automated profiling
  lastReviewedAt       DateTime?
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt

  @@map("ropa_entries")
}

PRE-SEEDED ROPA ENTRIES (14 activities):

1. User Registration
   ├─ Purpose: create/manage user accounts
   ├─ Legal basis: Contract (Art. 6(1)(b))
   ├─ Data: name, email, password (hashed)
   ├─ Recipients: none (internal)
   └─ Retention: account duration + 30 days

2. Authentication & Session Management
   ├─ Purpose: verify user identity, maintain sessions
   ├─ Legal basis: Contract (Art. 6(1)(b))
   ├─ Data: email, IP address, user agent, session tokens
   ├─ Recipients: none (internal)
   └─ Retention: session duration (7 days refresh token)

3. Organization Management
   ├─ Purpose: multi-tenant workspace management
   ├─ Legal basis: Contract (Art. 6(1)(b))
   ├─ Data: org name, slug, member list (email, name, role)
   ├─ Recipients: none (internal)
   └─ Retention: org duration + 30 days

4. Billing & Payment Processing
   ├─ Purpose: subscription management, payment processing
   ├─ Legal basis: Contract (Art. 6(1)(b)) + Legal obligation (Art. 6(1)(c))
   ├─ Data: Stripe customer ID, invoice history (card data: Stripe only)
   ├─ Recipients: Stripe Inc. (payment processor)
   ├─ Transfer: US-based (SCCs in place with Stripe)
   └─ Retention: 7 years (tax law)

5. MCP Tool Execution
   ├─ Purpose: execute AI tools on behalf of users
   ├─ Legal basis: Contract (Art. 6(1)(b))
   ├─ Data: tool input/output (may contain PII depending on use case)
   ├─ Recipients: customer's backend services (data processor)
   └─ Retention: plan-based (7-365 days)

6. Audit Logging
   ├─ Purpose: security monitoring, compliance
   ├─ Legal basis: Legitimate interest (Art. 6(1)(f))
   ├─ Data: actor email, IP address, action, timestamp
   ├─ Recipients: none (internal)
   └─ Retention: plan-based (30-365 days, ∞ for Enterprise)

7. Error Tracking
   ├─ Purpose: application monitoring and debugging
   ├─ Legal basis: Legitimate interest (Art. 6(1)(f))
   ├─ Data: user ID (UUID, not PII), stack traces, request metadata
   ├─ Recipients: Sentry (error tracking, US-based, DPA signed)
   └─ Retention: 90 days (Sentry default)

8. Email Communications
   ├─ Purpose: transactional + marketing emails
   ├─ Legal basis: Contract (transactional) / Consent (marketing) (Art. 6(1)(a)/(b))
   ├─ Data: email address, name
   ├─ Recipients: email service provider (to be selected)
   └─ Retention: email logs 30 days

9-14. [Additional entries for: Webhook Delivery, OAuth Integration,
       PII Scanning, Cookie Analytics, Support, Data Export]

ROPA MANAGEMENT:
├─ Platform admin UI: /platform/compliance/ropa
├─ CRUD for ROPA entries
├─ Yearly review reminder (BullMQ cron, January 1)
├─ Export: PDF, CSV (for auditors)
├─ Version history (each edit creates audit log entry)
└─ Public-facing summary: /legal/processing-activities (read-only page)
```

---

## 18. Data Processing Agreement (DPA) Management

```
WHAT IS A DPA:

├─ Contract between a data controller (our customer — the tenant)
│  and a data processor (us — MCP SaaS)
├─ Required by GDPR Art. 28 when a processor handles PII on behalf of a controller
├─ Our customers are controllers; we are the processor
├─ We must offer a DPA to every customer who asks
└─ Enterprise customers will REQUIRE a signed DPA before purchasing

DPA FLOW:

OPTION 1: STANDARD DPA (self-service):
├─ Pre-written DPA document (reviewed by legal counsel)
├─ Hosted at: /legal/dpa (public page)
├─ Customer can accept online: checkbox + electronic signature
├─ Acceptance tracked: DpaRecord model
├─ PDF download available post-acceptance
└─ Available on all plans (GDPR requirement)

OPTION 2: CUSTOM DPA (Enterprise):
├─ Enterprise customers may want modifications
├─ Process: customer sends redlines → legal review → counter-sign
├─ Tracked manually: DpaRecord with type=CUSTOM, documentUrl=custom PDF
└─ Managed by sales/legal team, recorded in system for audit

model DpaRecord {
  id                String    @id @default(cuid())
  organizationId    String
  organization      Organization @relation(fields: [organizationId], references: [id])
  type              String    // "standard" | "custom"
  version           String    // DPA version ("1.0", "1.1")
  acceptedAt        DateTime
  acceptedById      String    // User who accepted
  acceptedBy        User      @relation(fields: [acceptedById], references: [id])
  signatoryName     String    // Legal name of signatory
  signatoryTitle    String    // "CTO", "DPO", etc.
  ipAddress         String    // IP at time of acceptance
  documentUrl       String?   // URL to custom DPA PDF (if custom)
  revokedAt         DateTime? // If DPA is superseded
  createdAt         DateTime  @default(now())

  @@index([organizationId])
  @@map("dpa_records")
}

FRONTEND:
├─ /settings/privacy → "Data Processing Agreement" section
├─ Shows: current DPA status (accepted/not accepted)
├─ CTA: "Review and Accept DPA" (if not accepted)
├─ Download: "Download DPA (PDF)"
├─ Enterprise: "Contact sales for custom DPA"
└─ Platform admin: /platform/compliance/dpa → list all DPA records
```

---

## 19. Sub-Processor Registry

```
WHAT IS A SUB-PROCESSOR REGISTRY:

├─ GDPR Art. 28(2): processor must inform controller of sub-processors
├─ Sub-processor = third-party service that processes personal data on our behalf
├─ We must maintain a list and notify customers of CHANGES
└─ Most SaaS companies publish this at /legal/sub-processors

OUR SUB-PROCESSORS:

Name                │ Purpose              │ Data Types      │ Location   │ DPA Status
────────────────────┼──────────────────────┼─────────────────┼────────────┼───────────
Amazon Web Services │ Infrastructure       │ All data        │ US/EU      │ AWS DPA
Stripe              │ Payment processing   │ Billing data    │ US         │ Stripe DPA
Sentry              │ Error tracking       │ User ID, traces │ US         │ Sentry DPA
(Email provider)    │ Email delivery       │ Email, name     │ TBD        │ TBD
(Redis provider)    │ Caching/sessions     │ Session tokens  │ US/EU      │ TBD

model SubProcessor {
  id               String    @id @default(cuid())
  name             String    // "Amazon Web Services"
  purpose          String    // "Cloud infrastructure hosting"
  dataTypes        String[]  // ["all data at rest", "all data in transit"]
  location         String    // "US (us-east-1)" or "EU (eu-west-1)"
  dpaUrl           String?   // Link to their DPA
  dpaSignedAt      DateTime? // When we signed their DPA
  addedAt          DateTime  // When we started using them
  removedAt        DateTime? // When we stopped (null = active)
  isActive         Boolean   @default(true)
  createdAt        DateTime  @default(now())
  updatedAt        DateTime  @updatedAt

  @@map("sub_processors")
}

CHANGE NOTIFICATION:
├─ When a sub-processor is added or removed:
│  ├─ BullMQ job: sub-processor-notification
│  ├─ Email to all org OWNERs (data controllers)
│  ├─ Template: sub-processor-change
│  ├─ 30-day notice period before the change takes effect
│  └─ Customer can object (GDPR Art. 28(2))
├─ Change logged in audit trail: compliance.sub_processor_changed
└─ Public page auto-updated: /legal/sub-processors

FRONTEND:
├─ Public page: /legal/sub-processors (read-only, no auth required)
├─ Platform admin: /platform/compliance/sub-processors (CRUD)
└─ Settings: /settings/privacy → "View sub-processors" link
```

---

## 20. Data Residency & Sovereignty

```
DATA RESIDENCY (Enterprise feature):

WHAT:
├─ Data residency = WHERE data is physically stored
├─ Data sovereignty = data subject to laws of the COUNTRY where it's stored
├─ EU customers may require data to stay in the EU (GDPR compliance)
├─ Government customers may require data in specific countries
└─ This is a selling point for Enterprise contracts

CURRENT STATE:
├─ Single-region deployment (e.g., us-east-1)
├─ All tenant data in the same PostgreSQL instance
├─ No region selection available
└─ Not a problem yet, but blocks Enterprise sales

THIS MODULE PLANS (not full implementation — design only):

APPROACH: Per-tenant database routing (future implementation)

model Organization {
  // ... existing fields ...
  dataRegion    String    @default("us-east-1") // AWS region
}

REGIONS:
├─ us-east-1: United States (default)
├─ eu-west-1: European Union (GDPR-preferred)
├─ ap-southeast-1: Asia Pacific (future)
└─ Selection: during org creation or Enterprise setup

IMPLEMENTATION PHASES:
├─ Phase 1 (NOW): store dataRegion preference on Organization model
│  ├─ No actual routing (all data in us-east-1)
│  ├─ Captures customer intent for future migration
│  └─ Displayed in org settings and platform admin
│
├─ Phase 2 (FUTURE): multi-region PostgreSQL
│  ├─ Read replicas in EU region
│  ├─ PgBouncer for connection routing based on org.dataRegion
│  └─ Full data sovereignty for Enterprise
│
├─ Phase 3 (FUTURE): full data isolation
│  ├─ Separate PostgreSQL instances per region
│  ├─ Cross-region API gateway routing
│  └─ Data never leaves the designated region

WHAT WE DO NOW:
├─ Add dataRegion field to Organization model
├─ Show region in platform admin tenant detail
├─ Settings UI: display current region (read-only for now)
├─ Compliance dashboard: show data residency per org
├─ Enterprise sales: "we can configure your data region" (manual migration)
└─ DPA: include standard contractual clauses for US→EU transfers
```

---

## 21. Compliance Dashboard — Audit-Readiness View

```
TWO DASHBOARDS:

1. TENANT COMPLIANCE DASHBOARD (/settings/compliance):
   For ORG OWNERS — "how compliant is MY organization?"

2. PLATFORM COMPLIANCE DASHBOARD (/platform/compliance):
   For PLATFORM ADMINS — "how compliant is the PLATFORM?"

─── TENANT DASHBOARD (/settings/compliance) ───

┌────────────────────────────────────────────────────────────────┐
│  Compliance Overview                        Score: 78/100      │
│  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━           │
│                                                                 │
│  ✅ Terms of Service accepted (v2.1, 2026-03-15)               │
│  ✅ Privacy Policy accepted (v1.3, 2026-03-15)                  │
│  ✅ DPA signed (v1.0, 2026-04-01)                               │
│  ✅ Email verification completed                                │
│  ✅ MFA enabled for all admins                                  │
│  ⚠️ 2 members without MFA — [View members →]                   │
│  ✅ Audit logging enabled (PRO: 365-day retention)              │
│  ✅ Data export available                                        │
│  ⚠️ No custom retention policy set — using plan defaults        │
│  ❌ No IP allowlist configured — [Configure →]                  │
│  ✅ API keys rotated within policy (max age: 365 days)          │
│  ✅ No open DSARs                                                │
│                                                                 │
│  Data Retention: PRO plan defaults                              │
│  Data Region: us-east-1 (United States)                        │
│  Sub-processors: 4 active [View list →]                        │
│                                                                 │
│  [Download Compliance Report (PDF) →]                          │
└────────────────────────────────────────────────────────────────┘

─── PLATFORM DASHBOARD (/platform/compliance) ───

TAB 1: Overview
├─ Total orgs with DPA signed: N / M
├─ Orgs with MFA enforced: N / M
├─ Orgs on legal hold: N
├─ Open DSARs: N (0 overdue)
├─ Open breach reports: N
├─ Last PII scan: date, findings count
├─ ROPA last reviewed: date
└─ Sub-processors: N active

TAB 2: DSARs
├─ List all DSARs across orgs
├─ Filter: type, status, overdue
├─ SLA: time to acknowledge, time to fulfill
└─ Export: CSV for auditors

TAB 3: Breach Reports
├─ List all breach reports
├─ Status: open, investigating, contained, closed
├─ Overdue: red highlight for >72h without authority notification
└─ Timeline view: when discovered → when notified → when closed

TAB 4: ROPA
├─ List all processing activities
├─ CRUD for ROPA entries
├─ Last review date per entry
└─ Export: PDF for auditors

TAB 5: Sub-Processors
├─ List all sub-processors (active + removed)
├─ CRUD
├─ Change notification history
└─ DPA status per processor

TAB 6: Data Residency
├─ Orgs by data region (pie chart)
├─ Orgs with no region preference: N
└─ Enterprise orgs with specific region: list

COMPLIANCE SCORE CALCULATION:
├─ 10 checks, 10 points each = 100 total
│  ├─ ToS accepted (current version): 10
│  ├─ Privacy Policy accepted (current version): 10
│  ├─ DPA signed: 10
│  ├─ Email verified: 10
│  ├─ MFA enabled for all admins: 10
│  ├─ Audit log retention ≥ 90 days: 10
│  ├─ Data export enabled: 10
│  ├─ IP allowlist configured: 10
│  ├─ API keys within max age policy: 10
│  └─ No open/overdue DSARs: 10
├─ Score is per-org, recalculated on relevant changes
├─ Cached in Redis: compliance:score:{orgId} (5min TTL)
└─ Platform aggregate: average score across all orgs
```

---

## 22. Backend — Prisma Schema & Models

```prisma
// prisma/schema.prisma — ADDITIONS

// --- Consent Management ---

enum ConsentType {
  TERMS_OF_SERVICE
  PRIVACY_POLICY
  MARKETING
  COOKIE_FUNCTIONAL
  COOKIE_ANALYTICS
  COOKIE_MARKETING
  CCPA_DO_NOT_SELL
}

model ConsentVersion {
  id                String      @id @default(cuid())
  type              ConsentType
  version           String
  title             String
  contentHash       String
  contentUrl        String
  summary           String?
  requiresReconsent Boolean     @default(false)
  effectiveAt       DateTime
  supersededAt      DateTime?
  createdAt         DateTime    @default(now())

  consentRecords    ConsentRecord[]

  @@unique([type, version])
  @@map("consent_versions")
}

model ConsentRecord {
  id                String      @id @default(cuid())
  userId            String
  user              User        @relation(fields: [userId], references: [id])
  type              ConsentType
  consentVersionId  String?
  consentVersion    ConsentVersion? @relation(fields: [consentVersionId], references: [id])
  granted           Boolean
  ipAddress         String
  userAgent         String
  createdAt         DateTime    @default(now()) // IMMUTABLE — never updated

  @@index([userId, type])
  @@index([consentVersionId])
  @@map("consent_records")
}

// --- DSAR ---

// (DsarRequest model — defined in Section 7 above)

// --- Breach Notification ---

// (BreachReport model — defined in Section 16 above)

// --- Data Classification ---

// (DataClassification model — defined in Section 14 above)

// --- Data Retention ---

// (RetentionPolicy model — defined in Section 13 above)

// --- DPA ---

// (DpaRecord model — defined in Section 18 above)

// --- Sub-Processors ---

// (SubProcessor model — defined in Section 19 above)

// --- ROPA ---

// (RopaEntry model — defined in Section 17 above)

// --- PII Scanning ---

model PiiScanResult {
  id             String   @id @default(cuid())
  organizationId String?
  modelName      String
  recordId       String
  fieldName      String
  piiType        String   // "email", "ssn", "credit_card", "phone", "api_key"
  snippet        String   // Masked snippet: "j***@a***.com"
  status         String   @default("DETECTED") // DETECTED, REVIEWED, FALSE_POSITIVE, REMEDIATED
  reviewedById   String?
  reviewedAt     DateTime?
  scanRunId      String   // Groups results by scan run
  createdAt      DateTime @default(now())

  @@index([organizationId, status])
  @@index([scanRunId])
  @@map("pii_scan_results")
}

// --- User model additions ---

// Add to User model:
// doNotSell        Boolean   @default(false)  // CCPA
// dataRegion       String?   // Preferred data region (stored on Org, not User)
```

---

## 23. Backend — Services & Controllers

```typescript
// src/compliance/services/consent.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { CacheService } from '../../cache/cache.service';
import { ConsentType } from '@prisma/client';

@Injectable()
export class ConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  async recordConsent(params: {
    userId: string;
    type: ConsentType;
    granted: boolean;
    consentVersionId?: string;
    ipAddress: string;
    userAgent: string;
  }) {
    // Consent records are APPEND-ONLY — never update existing records
    const record = await this.prisma.db.consentRecord.create({
      data: params,
    });

    await this.cache.del(`consent:${params.userId}`);
    return record;
  }

  async getCurrentConsent(userId: string): Promise<Record<ConsentType, boolean>> {
    const cached = await this.cache.get(`consent:${userId}`);
    if (cached) return JSON.parse(cached);

    // Get latest record per type (most recent = current state)
    const records = await this.prisma.db.consentRecord.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      distinct: ['type'],
    });

    const result: any = {};
    for (const type of Object.values(ConsentType)) {
      const record = records.find((r) => r.type === type);
      result[type] = record?.granted ?? false;
    }

    await this.cache.set(`consent:${userId}`, JSON.stringify(result), 300);
    return result;
  }

  async getConsentHistory(userId: string, type?: ConsentType) {
    return this.prisma.db.consentRecord.findMany({
      where: { userId, ...(type ? { type } : {}) },
      orderBy: { createdAt: 'desc' },
      include: { consentVersion: true },
    });
  }

  async getActiveVersion(type: ConsentType) {
    return this.prisma.db.consentVersion.findFirst({
      where: {
        type,
        effectiveAt: { lte: new Date() },
        supersededAt: null,
      },
      orderBy: { effectiveAt: 'desc' },
    });
  }

  async checkReconsentNeeded(userId: string): Promise<ConsentType[]> {
    const neededTypes: ConsentType[] = [];

    for (const type of [ConsentType.TERMS_OF_SERVICE, ConsentType.PRIVACY_POLICY]) {
      const activeVersion = await this.getActiveVersion(type);
      if (!activeVersion || !activeVersion.requiresReconsent) continue;

      const latestConsent = await this.prisma.db.consentRecord.findFirst({
        where: { userId, type, granted: true },
        orderBy: { createdAt: 'desc' },
      });

      if (!latestConsent || latestConsent.consentVersionId !== activeVersion.id) {
        neededTypes.push(type);
      }
    }

    return neededTypes;
  }
}
```

```typescript
// src/compliance/services/dsar.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { DsarType, DsarStatus } from '@prisma/client';

const DSAR_DEADLINE_DAYS = 30;
const DSAR_EXTENSION_DAYS = 60;

@Injectable()
export class DsarService {
  private readonly logger = new Logger(DsarService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    @InjectQueue('dsar-processing') private readonly dsarQueue: Queue,
  ) {}

  async submit(params: {
    userId: string;
    organizationId?: string;
    type: DsarType;
    description: string;
  }) {
    const dueAt = new Date();
    dueAt.setDate(dueAt.getDate() + DSAR_DEADLINE_DAYS);

    const request = await this.prisma.db.dsarRequest.create({
      data: {
        ...params,
        dueAt,
      },
    });

    // Auto-acknowledge within 3 days
    await this.dsarQueue.add('acknowledge', { dsarId: request.id }, {
      delay: 0, // Acknowledge immediately (auto)
    });

    // Schedule deadline reminders
    const msPerDay = 24 * 60 * 60 * 1000;
    await this.dsarQueue.add('deadline-reminder', { dsarId: request.id }, {
      delay: 20 * msPerDay, // 10 days before deadline
    });
    await this.dsarQueue.add('deadline-warning', { dsarId: request.id }, {
      delay: 27 * msPerDay, // 3 days before deadline
    });

    this.eventEmitter.emit('dsar.submitted', {
      dsarId: request.id,
      type: params.type,
      userId: params.userId,
    });

    return request;
  }

  async acknowledge(dsarId: string) {
    const request = await this.prisma.db.dsarRequest.update({
      where: { id: dsarId },
      data: {
        status: DsarStatus.ACKNOWLEDGED,
        acknowledgedAt: new Date(),
      },
    });

    // Send acknowledgment email to user
    this.eventEmitter.emit('dsar.acknowledged', { dsarId });
    return request;
  }

  async startProcessing(dsarId: string) {
    return this.prisma.db.dsarRequest.update({
      where: { id: dsarId },
      data: {
        status: DsarStatus.PROCESSING,
        processingStartedAt: new Date(),
      },
    });
  }

  async fulfill(dsarId: string, resultUrl?: string) {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7); // 7-day download window

    const request = await this.prisma.db.dsarRequest.update({
      where: { id: dsarId },
      data: {
        status: DsarStatus.FULFILLED,
        fulfilledAt: new Date(),
        resultUrl,
        resultExpiresAt: resultUrl ? expiresAt : undefined,
      },
    });

    this.eventEmitter.emit('dsar.fulfilled', { dsarId });
    return request;
  }

  async extend(dsarId: string, reason: string) {
    const dueAt = new Date();
    dueAt.setDate(dueAt.getDate() + DSAR_EXTENSION_DAYS);

    return this.prisma.db.dsarRequest.update({
      where: { id: dsarId },
      data: {
        status: DsarStatus.EXTENDED,
        extendedAt: new Date(),
        extensionReason: reason,
        dueAt,
      },
    });
  }

  async getOverdueRequests() {
    return this.prisma.db.dsarRequest.findMany({
      where: {
        status: { in: [DsarStatus.SUBMITTED, DsarStatus.ACKNOWLEDGED, DsarStatus.PROCESSING] },
        dueAt: { lt: new Date() },
      },
      include: { user: { select: { email: true, name: true } } },
    });
  }
}
```

```typescript
// src/compliance/controllers/compliance.controller.ts
// Routes: /compliance/*

// GET  /compliance/consent              → Current consent status
// GET  /compliance/consent/history      → Full consent history
// POST /compliance/consent              → Record new consent
// GET  /compliance/consent/reconsent    → Check if re-consent needed
// POST /compliance/dsar                 → Submit a DSAR
// GET  /compliance/dsar                 → List my DSARs
// GET  /compliance/dsar/:id             → Get DSAR status
// POST /compliance/do-not-sell          → CCPA toggle
// GET  /compliance/score                → Org compliance score
// GET  /compliance/data-retention       → Current retention policies
// PATCH /compliance/data-retention/:cat → Update retention (PRO+)
// GET  /compliance/sub-processors       → List sub-processors (public)
// GET  /compliance/dpa                  → DPA status
// POST /compliance/dpa/accept           → Accept DPA
```

```typescript
// src/compliance/controllers/platform-compliance.controller.ts
// Routes: /platform/compliance/*
// Guarded by: PlatformAdminGuard

// GET    /platform/compliance/overview         → Platform compliance overview
// GET    /platform/compliance/dsars            → All DSARs (cross-tenant)
// PATCH  /platform/compliance/dsars/:id        → Update DSAR (assign, process, fulfill)
// GET    /platform/compliance/breaches         → All breach reports
// POST   /platform/compliance/breaches         → Create breach report
// PATCH  /platform/compliance/breaches/:id     → Update breach report
// GET    /platform/compliance/ropa             → List ROPA entries
// POST   /platform/compliance/ropa             → Create ROPA entry
// PATCH  /platform/compliance/ropa/:id         → Update ROPA entry
// GET    /platform/compliance/sub-processors   → List sub-processors
// POST   /platform/compliance/sub-processors   → Add sub-processor
// PATCH  /platform/compliance/sub-processors/:id → Update
// DELETE /platform/compliance/sub-processors/:id → Remove
// GET    /platform/compliance/pii-scans        → PII scan results
// POST   /platform/compliance/pii-scans/run    → Trigger PII scan
// POST   /platform/orgs/:id/legal-hold         → Apply legal hold
// DELETE /platform/orgs/:id/legal-hold         → Lift legal hold
```

---

## 24. Frontend — Compliance Pages

```
TENANT-FACING PAGES:

/settings/privacy (new page in Settings hub):
├─ Consent status: ToS, PP, marketing, cookie preferences
├─ "Manage cookie preferences" → opens cookie preference center
├─ CCPA: "Do Not Sell" toggle
├─ DPA: status + accept/download
├─ "View sub-processors" → /legal/sub-processors
├─ Data retention: current policies (read-only or configurable for PRO+)
├─ "Request my data" → submit DSAR (access/portability)
├─ "Delete my account" → existing deletion flow + DSAR wrapper
├─ DSAR history: list of submitted requests + status
└─ Compliance score: 78/100 with checklist

/settings/compliance (or combined with /settings/privacy):
├─ Compliance overview card with score
├─ Checklist: what's done, what's missing
├─ "Download Compliance Report" → PDF
└─ Links to: security settings, MFA, IP allowlist

PUBLIC PAGES (no auth):
├─ /legal/terms → current Terms of Service
├─ /legal/privacy → current Privacy Policy
├─ /legal/dpa → Data Processing Agreement
├─ /legal/sub-processors → Sub-processor list
└─ /legal/processing-activities → ROPA summary (optional)

PLATFORM ADMIN PAGES:
├─ /platform/compliance → overview tab (DSARs, breaches, ROPA, score)
├─ /platform/compliance/dsars → DSAR management
├─ /platform/compliance/breaches → breach report management
├─ /platform/compliance/ropa → ROPA management
├─ /platform/compliance/sub-processors → sub-processor CRUD
├─ /platform/compliance/pii-scans → PII scan results
└─ /platform/compliance/data-residency → org region overview

COOKIE CONSENT COMPONENTS:
├─ <CookieConsentBanner /> → full-width bottom banner
├─ <CookiePreferenceCenter /> → modal with toggles
├─ Both render only when: no cookie preference saved
└─ Mounted in root App.tsx (outside router, always available)

RE-CONSENT MODAL:
├─ <ReconsentModal /> → blocks app until consent given
├─ Checks: ConsentService.checkReconsentNeeded() on app load
├─ If re-consent needed → modal with updated ToS/PP summary
├─ User must accept to continue (or their account is read-only after 30 days)
└─ Mounted in AuthenticatedLayout
```

---

## 25. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  COMPLIANCE — TOUCHES EVERY MODULE THAT STORES PERSONAL DATA       │
│                                                                      │
│  Auth Module 2 (Registration):                                      │
│  ├─ Registration now requires ToS + PP acceptance                   │
│  ├─ ConsentRecords created at registration time                     │
│  ├─ Re-consent check on login (if new version published)           │
│  └─ CCPA GPC header detected at auth middleware                    │
│                                                                      │
│  Settings & Profile:                                                │
│  ├─ /settings/privacy page hosted in Settings hub                  │
│  ├─ Account deletion flow wrapped with DSAR tracking               │
│  ├─ Profile update = self-service rectification                    │
│  └─ User.doNotSell field added for CCPA                            │
│                                                                      │
│  Tenant Provisioning:                                                │
│  ├─ Org deletion: existing flow + DSAR wrapper                     │
│  ├─ DataExportService: extended for personal data export           │
│  ├─ RetentionPolicy seeded on org creation                         │
│  └─ Organization.dataRegion field added                            │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ Retention policies now configurable (not just plan-based)      │
│  ├─ Anonymization on user deletion (existing, acknowledged here)   │
│  ├─ Audit log IS a ROPA-relevant processing activity               │
│  └─ All compliance actions audit-logged                            │
│                                                                      │
│  Data Isolation:                                                     │
│  ├─ Encryption strategy documented in data classification          │
│  ├─ RLS prevents cross-tenant DSAR data leaks                     │
│  └─ PlatformAdminService.withBypassRLS() for platform DSAR view   │
│                                                                      │
│  Observability:                                                      │
│  ├─ PII redaction in logs (existing — documented as compliance)    │
│  ├─ Sentry PII controls (existing — documented as compliance)     │
│  └─ Breach detection: observability alerts may trigger breach flow │
│                                                                      │
│  Billing:                                                            │
│  ├─ Stripe = sub-processor (registered in registry)                │
│  ├─ Billing records: 7-year retention (tax law override)           │
│  ├─ Stripe DPA: tracked in DpaRecord                               │
│  └─ PCI: documented as Stripe's responsibility                    │
│                                                                      │
│  Webhook Delivery (Outbound):                                       │
│  ├─ Webhook payloads may contain PII → data classification         │
│  └─ Webhook delivery logs: retention policy applies                │
│                                                                      │
│  Platform Admin Dashboard:                                          │
│  ├─ /platform/compliance/* tabs in admin dashboard                 │
│  ├─ DSAR management (platform admin processes DSARs)               │
│  ├─ Breach report management                                       │
│  ├─ ROPA, sub-processor CRUD                                       │
│  └─ Legal hold on orgs                                             │
│                                                                      │
│  Tenant Config & Quotas:                                            │
│  ├─ data_retention_custom flag gates tenant retention config       │
│  ├─ data_export flag gates org-level export (not personal — free)  │
│  └─ advanced_privacy flag gates enhanced PII scanning              │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 26. NestJS Module Architecture

```
src/compliance/
├── compliance.module.ts
├── controllers/
│   ├── compliance.controller.ts             # Tenant-facing: consent, DSAR, DPA, retention
│   ├── platform-compliance.controller.ts    # Platform admin: DSARs, breaches, ROPA, sub-processors
│   └── legal.controller.ts                  # Public: /legal/* pages (ToS, PP, DPA, sub-processors)
├── services/
│   ├── consent.service.ts                   # Consent CRUD, versioning, re-consent checks
│   ├── dsar.service.ts                      # DSAR lifecycle management
│   ├── dsar-access.service.ts              # Right to Access: personal data report generation
│   ├── breach.service.ts                    # Breach report lifecycle + notifications
│   ├── retention.service.ts                 # Retention policy engine + cleanup job
│   ├── classification.service.ts            # Data classification registry
│   ├── pii-scanner.service.ts               # Automated PII scanning (weekly job)
│   └── compliance-score.service.ts          # Compliance score calculation
├── processors/
│   ├── dsar.processor.ts                    # BullMQ processor: acknowledge, process, fulfill DSARs
│   ├── breach-notification.processor.ts     # BullMQ processor: deadline alerts, user notifications
│   ├── retention-cleanup.processor.ts       # BullMQ processor: daily retention enforcement
│   └── pii-scan.processor.ts               # BullMQ processor: weekly PII scan
└── listeners/
    └── compliance.listener.ts               # Event listeners for auto-recording consent

Frontend:
src/pages/settings/privacy/
├── PrivacySettingsPage.tsx                  # Consent, DSAR, DPA, retention, CCPA
└── DataRetentionConfig.tsx                  # Retention policy configuration (PRO+)

src/components/compliance/
├── CookieConsentBanner.tsx                  # Bottom banner (accept all / reject / customize)
├── CookiePreferenceCenter.tsx               # Modal with per-category toggles
├── ReconsentModal.tsx                       # Blocking modal for ToS/PP re-consent
├── DsarRequestForm.tsx                      # Submit a DSAR form
└── ComplianceScoreCard.tsx                  # Score card with checklist

src/pages/platform/compliance/
├── PlatformCompliancePage.tsx               # Tabs: overview, DSARs, breaches, ROPA, etc.
├── DsarManagementTab.tsx                    # DSAR list + actions (assign, process, fulfill)
├── BreachManagementTab.tsx                  # Breach report list + create + timeline
├── RopaTab.tsx                              # ROPA entry CRUD
├── SubProcessorTab.tsx                      # Sub-processor CRUD
└── PiiScanTab.tsx                           # PII scan results + trigger

src/pages/legal/
├── TermsPage.tsx                            # Public: /legal/terms
├── PrivacyPolicyPage.tsx                    # Public: /legal/privacy
├── DpaPage.tsx                              # Public: /legal/dpa
└── SubProcessorsPage.tsx                    # Public: /legal/sub-processors
```

```typescript
// src/compliance/compliance.module.ts

import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ComplianceController } from './controllers/compliance.controller';
import { PlatformComplianceController } from './controllers/platform-compliance.controller';
import { LegalController } from './controllers/legal.controller';
import { ConsentService } from './services/consent.service';
import { DsarService } from './services/dsar.service';
import { DsarAccessService } from './services/dsar-access.service';
import { BreachService } from './services/breach.service';
import { RetentionService } from './services/retention.service';
import { ClassificationService } from './services/classification.service';
import { PiiScannerService } from './services/pii-scanner.service';
import { ComplianceScoreService } from './services/compliance-score.service';
import { DsarProcessor } from './processors/dsar.processor';
import { BreachNotificationProcessor } from './processors/breach-notification.processor';
import { RetentionCleanupProcessor } from './processors/retention-cleanup.processor';
import { PiiScanProcessor } from './processors/pii-scan.processor';
import { ComplianceListener } from './listeners/compliance.listener';

@Module({
  imports: [
    BullModule.registerQueue(
      { name: 'dsar-processing' },
      { name: 'breach-notification' },
      { name: 'retention-cleanup' },
      { name: 'pii-scan' },
    ),
  ],
  controllers: [
    ComplianceController,
    PlatformComplianceController,
    LegalController,
  ],
  providers: [
    ConsentService,
    DsarService,
    DsarAccessService,
    BreachService,
    RetentionService,
    ClassificationService,
    PiiScannerService,
    ComplianceScoreService,
    DsarProcessor,
    BreachNotificationProcessor,
    RetentionCleanupProcessor,
    PiiScanProcessor,
    ComplianceListener,
  ],
  exports: [ConsentService, RetentionService, ClassificationService],
})
export class ComplianceModule {}
```

---

## 27. Security Considerations

```
SECURITY CHECKLIST:

□ Consent Records:
│  ├─ IMMUTABLE: append-only, never updated or deleted
│  ├─ Include IP + user agent (proof of who consented)
│  ├─ Content hash on ConsentVersion (prove document wasn't changed)
│  ├─ Retained indefinitely (legal requirement: proof of consent)
│  └─ RLS-scoped: user can only see their own consent records

□ DSAR Processing:
│  ├─ Identity verification required before processing (prevent malicious DSARs)
│  ├─ DSAR results contain PII → signed URL with 7-day expiry
│  ├─ DSAR results encrypted at rest (S3 server-side encryption)
│  ├─ Rate limited: max 1 DSAR per type per 30 days per user
│  ├─ Cross-org data: Right to Access gathers from ALL user's orgs
│  └─ Platform admin sees all DSARs (PlatformAdminGuard)

□ Breach Reports:
│  ├─ Only platform admins can create/update breach reports
│  ├─ Breach reports are never deleted (even after closure)
│  ├─ Breach notification emails do NOT include detailed PII
│  │  (just "what type of data was affected", not the data itself)
│  └─ 72-hour deadline enforced by BullMQ alerts

□ PII Scanning:
│  ├─ Scan results contain MASKED snippets, not raw PII
│  │  "j***@a***.com" not "john@acme.com"
│  ├─ Scan runs with tenant RLS context (per-org)
│  ├─ Platform admin sees aggregate scan results (not raw data)
│  └─ Scan doesn't modify data — read-only operation

□ Cookie Consent:
│  ├─ Cookie preference stored in cookie (not server — for pre-auth)
│  ├─ Server-side record created when user is authenticated
│  ├─ Analytics/marketing scripts blocked until consent given
│  └─ GPC header (Sec-GPC: 1) auto-triggers opt-out

□ Legal Hold:
│  ├─ Only platform admin can apply/lift
│  ├─ Legal hold = data retention set to infinity
│  ├─ Cannot be overridden by tenant settings
│  ├─ Heavily audit-logged
│  └─ Used for: litigation, regulatory investigation, law enforcement request

□ Data Export (DSAR Portability):
│  ├─ Personal export available on ALL plans (GDPR right)
│  ├─ Org-level export gated by data_export feature flag (STARTER+)
│  ├─ Export excludes: password hashes, encryption keys, MFA secrets
│  └─ Export includes: everything else (name, email, activity, consents)
```

---

## 28. Testing Strategy

```
UNIT TESTS (~35 tests):

ConsentService:
├─ recordConsent: creates immutable record
├─ recordConsent: invalidates cache
├─ getCurrentConsent: returns latest state per type (cache hit)
├─ getCurrentConsent: falls back to DB (cache miss)
├─ getConsentHistory: returns all records for user
├─ getActiveVersion: returns current version
├─ checkReconsentNeeded: detects outdated consent
├─ checkReconsentNeeded: returns empty if current
├─ Marketing consent: independent of ToS/PP

DsarService:
├─ submit: creates request with 30-day deadline
├─ submit: schedules BullMQ reminder jobs
├─ acknowledge: updates status, emits event
├─ startProcessing: sets processingStartedAt
├─ fulfill: sets resultUrl and expiry
├─ extend: extends deadline by 60 days, records reason
├─ getOverdueRequests: returns only overdue
├─ Rate limit: max 1 per type per 30 days

BreachService:
├─ create: sets 72-hour deadline
├─ create: schedules deadline alerts (48h, 66h, 71h)
├─ update: status transitions (IDENTIFIED → INVESTIGATING → CONTAINED → ...)
├─ notifyAuthority: sets authorityNotifiedAt
├─ notifyUsers: fans out emails via BullMQ
├─ overdue detection: isOverdue flag set after 72h

RetentionService:
├─ getEffectiveRetention: plan default → tenant override → legal hold
├─ Legal hold overrides everything
├─ Tenant override respects minimum (can't go below legal minimum)
├─ Tenant override respects maximum (can't exceed plan maximum)
├─ Cleanup job: deletes records older than retention period

ComplianceScoreService:
├─ calculateScore: 10 checks, 10 points each
├─ ToS current: 10 points
├─ MFA for all admins: 10 points
├─ Missing checks: 0 points each
├─ Score cached in Redis

PiiScannerService:
├─ Scans free-text fields for PII patterns
├─ Creates masked snippets (not raw PII)
├─ Only scans records modified since last scan
├─ Respects scan timeout (30 minutes)

INTEGRATION TESTS (~10 tests):
├─ Registration → consent records created (ToS + PP)
├─ Consent re-consent: new version published → re-consent required → accepted
├─ DSAR Access: submit → acknowledge → process → fulfill (signed URL)
├─ DSAR Erasure: submit → process → user deleted + anonymized + report
├─ Retention cleanup: expired records deleted, legal hold skipped
├─ Compliance score: all checks pass → 100
├─ Cookie consent: preference saved → analytics script gated
├─ Breach report: create → 72h alerts → notify authority → notify users → close
├─ CCPA Do Not Sell: toggle → consent record created
├─ PII scan: scan run → results created with masked snippets

E2E TESTS (~5 tests):
├─ Full registration with consent → consent records in DB
├─ Cookie banner → accept all → banner hidden
├─ DSAR submission → status visible in /settings/privacy
├─ Compliance score renders with correct checks
├─ Public legal pages render (/legal/terms, /legal/privacy, /legal/dpa)
```

---

## 29. Execution Order

### Phase P1 — Consent Management & Cookie Consent (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | Prisma schema: ConsentVersion, ConsentRecord | 1h | — |
| P1.2 | ConsentService: record, get current, history, re-consent check | 3h | P1.1 |
| P1.3 | Modify registration flow: require ToS + PP acceptance | 1.5h | P1.2 |
| P1.4 | ConsentVersion seed: initial ToS v1.0 + PP v1.0 | 0.5h | P1.1 |
| P1.5 | CookieConsentBanner + CookiePreferenceCenter (frontend) | 2.5h | — |
| P1.6 | ReconsentModal (frontend) | 1.5h | P1.2 |
| P1.7 | CCPA: User.doNotSell field + toggle endpoint + GPC detection | 1.5h | P1.1 |
| P1.8 | Unit tests: consent service | 2h | P1.2 |

### Phase P2 — DSAR Engine (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | Prisma schema: DsarRequest | 0.5h | — |
| P2.2 | DsarService: submit, acknowledge, process, fulfill, extend | 3h | P2.1 |
| P2.3 | DsarAccessService: personal data report generation | 3h | P2.2 |
| P2.4 | DsarProcessor: BullMQ jobs (acknowledge, reminders) | 1.5h | P2.2 |
| P2.5 | ComplianceController: tenant-facing endpoints | 2h | P2.2, P1.2 |
| P2.6 | DsarRequestForm + PrivacySettingsPage (frontend) | 2.5h | P2.5 |
| P2.7 | Unit tests: DSAR service | 2h | P2.2 |

### Phase P3 — Data Governance (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | Prisma schema: RetentionPolicy, DataClassification, PiiScanResult | 1h | — |
| P3.2 | RetentionService: policy engine + cleanup job | 3h | P3.1 |
| P3.3 | ClassificationService: registry + pre-seeded classifications | 1.5h | P3.1 |
| P3.4 | PiiScannerService: regex-based stored data scanning | 2.5h | P3.1 |
| P3.5 | Organization.dataRegion field + seed | 0.5h | — |
| P3.6 | ComplianceScoreService: 10-check scoring | 1.5h | P1.2, P3.1 |
| P3.7 | DataRetentionConfig (frontend, PRO+) | 1.5h | P3.2 |
| P3.8 | Unit tests: retention, classification, PII scanner, score | 3h | P3.2-P3.6 |

### Phase P4 — Breach Notification & Regulatory Docs (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | Prisma schema: BreachReport, RopaEntry, DpaRecord, SubProcessor | 1h | — |
| P4.2 | BreachService: lifecycle + 72h deadline alerts + user notifications | 3h | P4.1 |
| P4.3 | BreachNotificationProcessor: BullMQ deadline + fan-out emails | 2h | P4.2 |
| P4.4 | ROPA: seed 14 processing activities + CRUD service | 1.5h | P4.1 |
| P4.5 | DPA: acceptance flow + DpaRecord tracking | 1h | P4.1 |
| P4.6 | SubProcessor: registry + change notification job | 1.5h | P4.1 |
| P4.7 | LegalController: public /legal/* pages (read-only) | 1h | P4.1 |
| P4.8 | Unit tests: breach, ROPA, DPA, sub-processors | 2h | P4.2-P4.6 |

### Phase P5 — Frontend & Dashboards (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P5.1 | ComplianceScoreCard + PrivacySettingsPage (full) | 2h | All backend |
| P5.2 | PlatformCompliancePage (5 tabs) | 4h | All backend |
| P5.3 | Legal pages: ToS, PP, DPA, sub-processors (public) | 2h | P4.7 |
| P5.4 | PlatformComplianceController: all platform admin endpoints | 2.5h | All services |
| P5.5 | Integration tests: full flows (consent → DSAR → breach → retention) | 3h | All |
| P5.6 | E2E tests: registration consent, cookie banner, DSAR, legal pages | 2h | All |

### Total Estimated Effort: ~72 hours (~9 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `@nestjs/bullmq` | `^11.x` | DSAR processing, breach alerts, retention cleanup, PII scan queues | ✅ |
| `@nestjs/event-emitter` | `^2.x` | Compliance event emission | ✅ |
| `@nestjs/swagger` | `^8.x` | API documentation | ✅ |
| `@tanstack/react-query` | `^5.x` | Frontend data fetching | ✅ |
| `antd` | `^5.x` | UI components | ✅ |
| `react-router-dom` | `^6.x` | Routing | ✅ |
| `dayjs` | `^1.x` | Date formatting, DSAR deadlines | ✅ |
| `crypto` | built-in | SHA-256 content hashing for consent versions | ✅ (Node.js) |

New npm dependencies: **0**. Everything is built on existing infrastructure (BullMQ, Prisma, Ant Design, EventEmitter2). The compliance module is pure business logic — no new libraries needed.

---

> **This is not optional.** GDPR compliance is a legal requirement for any SaaS serving EU users. CCPA compliance is a legal requirement for California users. SOC 2 is a commercial requirement for Enterprise sales. This module transforms scattered compliance features into a defensible regulatory framework.

> **8 new Prisma models, 4 BullMQ queues, 0 new npm dependencies.** The compliance layer is built entirely on existing infrastructure. ConsentRecord (immutable), DsarRequest (lifecycle tracking), BreachReport (72-hour workflow), RetentionPolicy (configurable cleanup), DataClassification (sensitivity registry), RopaEntry (processing activities), DpaRecord (agreement tracking), SubProcessor (third-party registry), PiiScanResult (scan findings).

> **The hardest part is the process, not the code.** Breach notification is a 72-hour deadline with escalation alerts. DSAR processing is a 30-day SLA with identity verification. Consent versioning requires re-acceptance flows. These are workflow problems solved with BullMQ delayed jobs and state machines — not complex algorithms.

> **Compliance is a competitive advantage at scale.** The first Enterprise customer who asks "are you GDPR compliant?" will be answered with a compliance dashboard, a signed DPA, a sub-processor registry, and a documented ROPA. That's the difference between "we think so" and "here's the proof."
