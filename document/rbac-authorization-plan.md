# Module 4 — Authorization & Role-Based Access Control (RBAC)

## Execution amendment — 2026-10-26

### Dependency scope revision — 2026-10-31

B22.1 is the stable permission vocabulary/evaluator. B22.2 applies it to authenticated routes that exist today; it does not wait for B20.5's pre-context authentication-table/RLS work. Each future domain uses B22.1 and includes its own resource/tenant checks. Platform operator elevation and pre-context auth database controls remain separate, explicitly scoped gates. See [modules.md](modules.md) for the nonblocking order.

- **Plan ID / stage:** RBAC / C; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** AUTH, TENANT. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own permission registry and shared authorization evaluator.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Policy presence is not permission evaluation. Apply the same caller/tenant/resource decision in catalog listing, invocation and management routes.
- **Acceptance gate:** Viewer cannot publish; a hidden tool cannot be called by guessing its name; membership revocation invalidates cached authorization.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: In progress — partial backend implementation (2026-10-31). Shared RBAC permissions/guard, API-key scope intersection, and management-controller enforcement exist, with focused tests. Platform operator/break-glass roles, full permission catalog, and rollout/database isolation evidence remain open.
> **Last updated**: 2026-10-26
> **Scope**: Enterprise-grade authorization system for MCP Server SaaS platform  
> **Depends on**: AUTH, TENANT; authoritative gates are listed above and in [modules.md](modules.md).
> **Verified baseline**: See [current repository baseline](plan-execution-contract.md#current-repository-baseline). Dependencies described in the target sections below are proposed, except for the explicitly listed existing MCP modules.
> **Tech stack**: NestJS 11 Guards + Decorators · Prisma 6 · CASL (attribute-based) · Redis (permission cache)

### B22.1 permission contract implementation — 2026-10-31

**B22.1 is complete.** `backend/src/rbac/permissions.ts` defines the canonical application `Permission` vocabulary and OWNER/ADMIN/MEMBER/VIEWER grants. `hasRolePermission`, `rolePermissions`, and `isPermission` are the shared evaluator and validation contract. `PermissionsGuard` rejects a missing principal, rejects unknown API-key scopes, requires every requested permission, and intersects API-key permissions with the user's role grant. Plan entitlements never grant authorization permissions. Tenant/resource ownership remains the responsibility of the owning service/guard, and platform-operator/break-glass elevation is outside B22.1. B22.2 records route guard coverage; the wider plan remains open for platform administration lifecycle, permission expansion and rollout evidence.

### B22.2 guard and platform boundary implementation — 2026-10-31

**B22.2 is complete for the current backend route surface.** A static inventory of 135 controller handlers classified 72 with explicit permission metadata, 44 with route/class-level specialized guards, 11 as authenticated self-service routes using the verified principal, seven as explicitly public bootstrap/health routes, and the MCP handler under the global `AuthGuard` plus tool-level policy. No route was unclassified. The platform controller has a class-level `PlatformAdminGuard`; it excludes API-key sessions and requires an active platform-admin account plus an unrevoked MFA-verified session, so tenant OWNER/ADMIN roles alone do not grant platform access. `hasRolePermission` now returns deny for an unknown role instead of throwing. Live unauthenticated requests to organization and platform endpoints both returned 401. Existing `permissions.guard.spec.ts` covers viewer denial and API-key scope intersection; the full plan remains open for broader tests and platform administration lifecycle work.

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Authorization Models — Decision Analysis](#2-authorization-models--decision-analysis)
3. [Role Hierarchy & Inheritance](#3-role-hierarchy--inheritance)
4. [Permission Taxonomy](#4-permission-taxonomy)
5. [Resource Ownership Model](#5-resource-ownership-model)
6. [RBAC Enforcement Architecture](#6-rbac-enforcement-architecture)
7. [Guard Execution Pipeline — Full Request Lifecycle](#7-guard-execution-pipeline--full-request-lifecycle)
8. [Every Endpoint Annotated — Complete Permission Map](#8-every-endpoint-annotated--complete-permission-map)
9. [Custom Permissions & Attribute-Based Rules](#9-custom-permissions--attribute-based-rules)
10. [API Key Permission Scoping](#10-api-key-permission-scoping)
11. [Organization-Level Permission Overrides](#11-organization-level-permission-overrides)
12. [Resource-Level Access Control (Field-Level & Row-Level)](#12-resource-level-access-control-field-level--row-level)
13. [Super Admin & Platform Operations](#13-super-admin--platform-operations)
14. [Permission Evaluation Engine — Code-Level Detail](#14-permission-evaluation-engine--code-level-detail)
15. [CASL Integration — Attribute-Based Policies](#15-casl-integration--attribute-based-policies)
16. [Frontend Permission Gating](#16-frontend-permission-gating)
17. [Prisma Schema — Authorization Entities](#17-prisma-schema--authorization-entities)
18. [NestJS Module Architecture — Code-Level Detail](#18-nestjs-module-architecture--code-level-detail)
19. [Redis Permission Cache](#19-redis-permission-cache)
20. [Audit Trail — Who Did What and Were They Allowed](#20-audit-trail--who-did-what-and-were-they-allowed)
21. [Testing Strategy — Authorization Edge Cases](#21-testing-strategy--authorization-edge-cases)
22. [Security Threat Model — Authorization-Specific](#22-security-threat-model--authorization-specific)
23. [Performance & Capacity](#23-performance--capacity)
24. [Migration from Current State](#24-migration-from-current-state)
25. [Execution Order](#25-execution-order)

---

## 1. Why This Module Exists

### Current State — No Authorization

```
Today's request flow:

  Request → RequestTokenGuard (accepts any bearer string) → Controller → Service → DB

  Problems:
  ├─ ANY authenticated user can create, delete, or publish ANY tool
  ├─ ANY authenticated user can read all backend service credentials
  ├─ ANY authenticated user can modify privacy rules
  ├─ ANY authenticated user can access audit logs for all tools
  ├─ No concept of "this tool belongs to this user/org"
  ├─ No concept of "this user is an admin vs. a viewer"
  └─ A single compromised token has FULL system access
```

### What This Module Delivers

```
After implementation:

  Request
    → AuthGuard (Module 3: verify JWT/API Key)
    → AccountStatusGuard (Module 3: check ACTIVE)
    → RolesGuard (Module 4: check role ≥ required)
    → PermissionsGuard (Module 4: check specific permissions)
    → OwnershipGuard (Module 4: check resource ownership)
    → PlanLimitGuard (Module 1: check tier quotas)
    → Controller
    → Service (Prisma auto-scoped to tenant)
    → DB (RLS double-check)

  Result:
  ├─ VIEWER can only read and execute permitted tools
  ├─ MEMBER can create tools and edit their own
  ├─ ADMIN can manage all tools, members, API keys, privacy, pipeline
  ├─ OWNER has full control including billing, org deletion, ownership transfer
  ├─ API Keys have explicit permission lists (e.g., "tools:execute" only)
  └─ Every denied request is logged with reason
```

### How Top MNCs Approach This

| Company | Authorization Model | Key Design Decision |
|---------|-------------------|---------------------|
| **Google Cloud** | IAM: Role → Permission bindings on resources | Predefined + custom roles, conditions on bindings |
| **AWS** | IAM policies (JSON), resource-based + identity-based | Explicit deny wins, policy evaluation order matters |
| **Stripe** | API key scoping + team roles (ADMIN/DEVELOPER/VIEWER) | Restricted keys with specific permission lists |
| **GitHub** | Repository-level roles + org teams + fine-grained PATs | Layered: org role → team → repo → PAT scope |
| **Okta** | Admin roles + app assignment + group-based access | Super admin, org admin, app admin, read-only admin |

**Our model combines**: Role hierarchy (like GitHub) + Scoped permissions (like Stripe) + Resource ownership (like Google Cloud) + Attribute-based rules (like AWS conditions).

---

## 2. Authorization Models — Decision Analysis

### Option Evaluation

```
┌─────────────────────────────────────────────────────────────────────┐
│  Model 1: Simple RBAC (Role → fixed permissions)                    │
│  ├─ User has a role (ADMIN, MEMBER, etc.)                           │
│  ├─ Role maps to a fixed set of permissions                         │
│  ├─ Pro: Simple to implement, easy to reason about                  │
│  ├─ Con: No resource-level granularity                              │
│  ├─ Con: Cannot express "MEMBER can edit OWN tools but not others"  │
│  └─ Decision: ✅ BASE LAYER — provides the role hierarchy           │
│                                                                     │
│  Model 2: ABAC (Attribute-Based Access Control)                     │
│  ├─ Policies reference attributes: user.role, resource.owner, etc.  │
│  ├─ Can express: "if user.id == tool.createdBy AND user.role ≥ M"  │
│  ├─ Pro: Fine-grained, context-aware                                │
│  ├─ Con: Complex policy language, harder to audit                   │
│  └─ Decision: ✅ SECOND LAYER — for ownership + conditional rules   │
│                                                                     │
│  Model 3: ReBAC (Relationship-Based, like Google Zanzibar)          │
│  ├─ Authorization via relationship graph: user→member→org→tool      │
│  ├─ Pro: Scales to complex sharing models                           │
│  ├─ Con: Over-engineered for our current needs                      │
│  ├─ Con: Requires a dedicated authorization service (SpiceDB, etc.) │
│  └─ Decision: ❌ NOT NOW — revisit when multi-org sharing needed    │
│                                                                     │
│  Model 4: ACL (Access Control List per resource)                    │
│  ├─ Each resource has a list of (user, permission) tuples           │
│  ├─ Pro: Maximum granularity                                        │
│  ├─ Con: Explosion of ACL entries, hard to manage at scale          │
│  └─ Decision: ❌ NOT NOW — RBAC + ABAC covers our use cases        │
└─────────────────────────────────────────────────────────────────────┘

SELECTED: Layered RBAC + ABAC

Layer 1 (RBAC): Role hierarchy determines the MAXIMUM permission set
Layer 2 (ABAC): Attribute rules narrow access within the role's set
                (ownership, resource status, plan tier, time-based)
Layer 3 (API Key scoping): Explicit permission lists further restrict

Final permission = Role permissions ∩ ABAC conditions ∩ API Key scope
```

### Why Not a Dedicated Authorization Service (SpiceDB, OPA, Cedar)

```
SpiceDB (Google Zanzibar implementation):
├─ Powerful relationship-based model
├─ BUT: separate infrastructure (gRPC service, its own database)
├─ BUT: adds 2-5ms latency per authorization check (network hop)
├─ BUT: operational complexity for a team that's still building v1
├─ WHEN TO ADOPT: when we need cross-org resource sharing or
│  when authorization logic exceeds 20 distinct policies
└─ VERDICT: defer to post-launch

OPA (Open Policy Agent):
├─ Rego policy language
├─ BUT: learning curve for the team
├─ BUT: sidecar/service deployment model
├─ WHEN TO ADOPT: when policies need to be externally managed
│  or when compliance requires policy-as-code auditing
└─ VERDICT: defer to Enterprise tier feature

For now: NestJS Guards + CASL library = in-process, <0.1ms overhead, 
         sufficient for our role model, and easily testable.
```

---

## 3. Role Hierarchy & Inheritance

### The Four Roles

```
┌───────────────────────────────────────────────────────────────┐
│                      ROLE HIERARCHY                            │
│                                                               │
│  Level 4:  OWNER   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  │
│            │ Everything ADMIN can do, PLUS:                    │
│            │ • Billing & plan management                       │
│            │ • Delete organization                             │
│            │ • Transfer ownership                              │
│            │ • Manage SSO enforcement                          │
│            │ • View/export all audit logs                      │
│            │                                                   │
│  Level 3:  ADMIN   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  │
│            │ Everything MEMBER can do, PLUS:                   │
│            │ • Invite/remove members                           │
│            │ • Change member roles (up to ADMIN)               │
│            │ • Create/manage API keys                          │
│            │ • Publish/unpublish ANY tool                      │
│            │ • Edit/delete ANY tool (not just own)             │
│            │ • Manage privacy rules & pipeline config          │
│            │ • Manage backend services                         │
│            │ • Configure org settings                          │
│            │ • View all audit logs                             │
│            │                                                   │
│  Level 2:  MEMBER  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  │
│            │ Everything VIEWER can do, PLUS:                   │
│            │ • Create new tools                                │
│            │ • Edit OWN tools                                  │
│            │ • Delete OWN tools                                │
│            │ • Create tool versions (on own tools)             │
│            │ • View own audit logs                             │
│            │                                                   │
│  Level 1:  VIEWER  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  │
│            • Read all published tools                          │
│            • Execute tools (if access policy allows)           │
│            • Read backend service names (not credentials)      │
│            • Read own profile                                  │
│            • View org members list (names only)                │
└───────────────────────────────────────────────────────────────┘
```

### Role Hierarchy — Numeric Encoding

```typescript
// src/authorization/constants/roles.ts

export enum MemberRole {
  VIEWER = 'VIEWER',
  MEMBER = 'MEMBER',
  ADMIN  = 'ADMIN',
  OWNER  = 'OWNER',
}

/**
 * Numeric hierarchy for comparison.
 * 
 * WHY NUMERIC:
 * - Enables "role >= required" checks in O(1)
 * - No switch/case chains
 * - Extensible (can insert Level 2.5 between MEMBER and ADMIN later)
 * 
 * Example: If endpoint requires ADMIN (3), and user is OWNER (4):
 *          4 >= 3 → true → allowed
 */
export const ROLE_HIERARCHY: Record<MemberRole, number> = {
  [MemberRole.VIEWER]: 1,
  [MemberRole.MEMBER]: 2,
  [MemberRole.ADMIN]:  3,
  [MemberRole.OWNER]:  4,
};

export function hasMinimumRole(userRole: MemberRole, requiredRole: MemberRole): boolean {
  return ROLE_HIERARCHY[userRole] >= ROLE_HIERARCHY[requiredRole];
}
```

### Role Constraints (Business Rules)

```
Rule 1: Every organization MUST have exactly ONE owner
        ├─ Cannot remove the last OWNER
        ├─ Cannot demote the last OWNER
        └─ Ownership transfer: old OWNER → ADMIN, new OWNER → OWNER (atomic)

Rule 2: ADMIN cannot promote anyone to OWNER
        ├─ Only OWNER can transfer ownership
        └─ Prevents privilege escalation

Rule 3: Users cannot change their OWN role
        ├─ Prevents self-demotion accidents
        ├─ Prevents self-promotion (in case of UI bugs)
        └─ Exception: OWNER can transfer ownership (special flow)

Rule 4: Role changes take effect on NEXT token refresh
        ├─ Current access token still has old role (max 15 min)
        ├─ On refresh: session.role updated from Membership table
        └─ For immediate effect: admin can revoke user's sessions

Rule 5: OWNER always retains break-glass access
        ├─ Even with SSO enforcement, OWNER can use password login
        ├─ Even with MFA enforcement, OWNER gets a grace period
        └─ Prevents complete org lockout
```

---

## 4. Permission Taxonomy

### Permission Naming Convention

```
Format:  {resource}:{action}

Resource: plural noun (tools, agents, services, privacy, pipeline, 
          members, api-keys, sessions, billing, org)

Action:   verb (read, create, update, delete, publish, execute, 
          manage, export, invite, revoke)

Examples:
  tools:read       — list/view tools
  tools:create     — create new tools
  tools:update     — edit tool metadata
  tools:delete     — delete tools
  tools:publish    — publish/unpublish tools
  tools:execute    — run tools via MCP protocol
  members:invite   — send org invitations
  billing:manage   — change plan, payment method
```

### Complete Permission Catalog

```typescript
// src/authorization/constants/permissions.ts

export enum Permission {
  // ─── Tools ───
  TOOLS_READ          = 'tools:read',
  TOOLS_CREATE        = 'tools:create',
  TOOLS_UPDATE        = 'tools:update',       // own tools (MEMBER) or all (ADMIN+)
  TOOLS_DELETE        = 'tools:delete',       // own tools (MEMBER) or all (ADMIN+)
  TOOLS_PUBLISH       = 'tools:publish',      // publish/unpublish/republish
  TOOLS_EXECUTE       = 'tools:execute',      // MCP tools/call
  TOOLS_VALIDATE      = 'tools:validate',     // test tool schema validation
  TOOLS_VERSIONS      = 'tools:versions',     // create new versions

  // ─── Backend Services ───
  SERVICES_READ       = 'services:read',      // list names (VIEWER+)
  SERVICES_READ_FULL  = 'services:read_full', // list with credentials (ADMIN+)
  SERVICES_CREATE     = 'services:create',
  SERVICES_UPDATE     = 'services:update',
  SERVICES_DELETE     = 'services:delete',

  // ─── Privacy ───
  PRIVACY_READ        = 'privacy:read',
  PRIVACY_RULES_MANAGE = 'privacy:rules_manage',   // CRUD global rules
  PRIVACY_POLICY_MANAGE = 'privacy:policy_manage',  // per-tool policies
  PRIVACY_SCAN        = 'privacy:scan',             // test scanner

  // ─── Pipeline ───
  PIPELINE_READ       = 'pipeline:read',
  PIPELINE_MANAGE     = 'pipeline:manage',     // global config + per-tool
  PIPELINE_TEST       = 'pipeline:test',

  // ─── Members ───
  MEMBERS_READ        = 'members:read',        // list members (names)
  MEMBERS_READ_FULL   = 'members:read_full',   // list with emails, roles
  MEMBERS_INVITE      = 'members:invite',
  MEMBERS_REMOVE      = 'members:remove',
  MEMBERS_ROLE_CHANGE = 'members:role_change',

  // ─── API Keys ───
  API_KEYS_READ       = 'api_keys:read',
  API_KEYS_CREATE     = 'api_keys:create',
  API_KEYS_REVOKE     = 'api_keys:revoke',

  // ─── Sessions ───
  SESSIONS_READ       = 'sessions:read',       // own sessions
  SESSIONS_READ_ALL   = 'sessions:read_all',   // all sessions in org
  SESSIONS_REVOKE     = 'sessions:revoke',     // own sessions
  SESSIONS_REVOKE_ALL = 'sessions:revoke_all', // any session in org

  // ─── Audit ───
  AUDIT_READ_OWN      = 'audit:read_own',
  AUDIT_READ_ALL      = 'audit:read_all',
  AUDIT_EXPORT        = 'audit:export',

  // ─── Organization ───
  ORG_READ            = 'org:read',
  ORG_UPDATE          = 'org:update',          // settings, name, slug
  ORG_DELETE          = 'org:delete',
  ORG_SSO_MANAGE      = 'org:sso_manage',
  ORG_SESSION_POLICY  = 'org:session_policy',

  // ─── Billing ───
  BILLING_READ        = 'billing:read',
  BILLING_MANAGE      = 'billing:manage',      // change plan, payment

  // ─── Platform (super admin) ───
  PLATFORM_ADMIN      = 'platform:admin',      // cross-org operations
}
```

### Role → Permission Mapping

```typescript
// src/authorization/constants/role-permissions.ts

export const ROLE_PERMISSIONS: Record<MemberRole, Permission[]> = {
  [MemberRole.VIEWER]: [
    Permission.TOOLS_READ,
    Permission.TOOLS_EXECUTE,
    Permission.SERVICES_READ,
    Permission.MEMBERS_READ,
    Permission.SESSIONS_READ,
    Permission.SESSIONS_REVOKE,    // own sessions only
    Permission.ORG_READ,
    Permission.AUDIT_READ_OWN,
  ],

  [MemberRole.MEMBER]: [
    // inherits all VIEWER permissions, plus:
    Permission.TOOLS_CREATE,
    Permission.TOOLS_UPDATE,       // own tools only (ABAC condition)
    Permission.TOOLS_DELETE,       // own tools only (ABAC condition)
    Permission.TOOLS_VALIDATE,
    Permission.TOOLS_VERSIONS,     // own tools only (ABAC condition)
    Permission.PRIVACY_READ,
    Permission.PIPELINE_READ,
  ],

  [MemberRole.ADMIN]: [
    // inherits all MEMBER permissions, plus:
    Permission.TOOLS_PUBLISH,
    Permission.SERVICES_READ_FULL,
    Permission.SERVICES_CREATE,
    Permission.SERVICES_UPDATE,
    Permission.SERVICES_DELETE,
    Permission.PRIVACY_RULES_MANAGE,
    Permission.PRIVACY_POLICY_MANAGE,
    Permission.PRIVACY_SCAN,
    Permission.PIPELINE_MANAGE,
    Permission.PIPELINE_TEST,
    Permission.MEMBERS_READ_FULL,
    Permission.MEMBERS_INVITE,
    Permission.MEMBERS_REMOVE,
    Permission.MEMBERS_ROLE_CHANGE,
    Permission.API_KEYS_READ,
    Permission.API_KEYS_CREATE,
    Permission.API_KEYS_REVOKE,
    Permission.SESSIONS_READ_ALL,
    Permission.SESSIONS_REVOKE_ALL,
    Permission.AUDIT_READ_ALL,
    Permission.ORG_UPDATE,
    Permission.ORG_SESSION_POLICY,
  ],

  [MemberRole.OWNER]: [
    // inherits all ADMIN permissions, plus:
    Permission.ORG_DELETE,
    Permission.ORG_SSO_MANAGE,
    Permission.BILLING_READ,
    Permission.BILLING_MANAGE,
    Permission.AUDIT_EXPORT,
  ],
};

/**
 * Resolve ALL permissions for a role (including inherited from lower roles).
 * 
 * WHY resolved at boot (not per request):
 * - Role→permission map is static configuration
 * - Resolving at boot: O(1) lookup per request (Set.has())
 * - Resolving per request: O(n) iteration per request (wasteful)
 */
export function resolvePermissions(role: MemberRole): Set<Permission> {
  const resolved = new Set<Permission>();
  const hierarchy = [MemberRole.VIEWER, MemberRole.MEMBER, MemberRole.ADMIN, MemberRole.OWNER];
  const roleLevel = ROLE_HIERARCHY[role];

  for (const r of hierarchy) {
    if (ROLE_HIERARCHY[r] <= roleLevel) {
      for (const p of ROLE_PERMISSIONS[r]) {
        resolved.add(p);
      }
    }
  }

  return resolved;
}

// Pre-computed at module initialization
export const RESOLVED_PERMISSIONS: Record<MemberRole, Set<Permission>> = {
  [MemberRole.VIEWER]: resolvePermissions(MemberRole.VIEWER),
  [MemberRole.MEMBER]: resolvePermissions(MemberRole.MEMBER),
  [MemberRole.ADMIN]:  resolvePermissions(MemberRole.ADMIN),
  [MemberRole.OWNER]:  resolvePermissions(MemberRole.OWNER),
};
```

---

## 5. Resource Ownership Model

### The Problem RBAC Alone Can't Solve

```
SCENARIO:
├─ User A (MEMBER) creates Tool "get-inventory"
├─ User B (MEMBER) creates Tool "get-orders"
│
├─ Plain RBAC says: MEMBER can update tools
│  → User A can update User B's tool (WRONG!)
│
├─ What we need: MEMBER can update THEIR OWN tools
│  → This requires resource-level ownership checking
│  → This is ABAC layered on top of RBAC
```

### Ownership Rules by Resource

| Resource | Owner Field | MEMBER Can Access Own | ADMIN+ Can Access All |
|----------|-------------|:---------------------:|:---------------------:|
| McpTool | `createdBy` | ✅ Read, Update, Delete | ✅ All operations |
| McpToolVersion | via parent Tool | ✅ Create versions on own tools | ✅ All tools |
| ToolPublication | N/A | ❌ Cannot publish (ADMIN+ only) | ✅ Publish any |
| BackendService | N/A | ❌ Read names only | ✅ Full CRUD |
| PrivacyRule | N/A | ❌ Read only | ✅ Full CRUD |
| PrivacyPolicy | N/A | ❌ Read only | ✅ Full CRUD |
| AuditLog | `actorId` | ✅ Read own entries | ✅ Read all |
| Session | `userId` | ✅ Read/revoke own | ✅ Read/revoke all |
| ApiKey | N/A | ❌ No access | ✅ Full CRUD |

### Ownership Check Implementation

```typescript
// src/authorization/guards/ownership.guard.ts

import { CanActivate, ExecutionContext, Injectable, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

interface OwnershipConfig {
  resourceType: string;       // 'tool', 'version', 'audit'
  idParam: string;            // route param name: 'id', 'toolId'
  ownerField: string;         // field on the resource: 'createdBy', 'actorId', 'userId'
  skipForRoles: MemberRole[]; // roles that bypass ownership check
}

@Injectable()
export class OwnershipGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const config = this.reflector.get<OwnershipConfig>('ownership', context.getHandler());
    if (!config) return true; // No ownership requirement on this endpoint

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    // Roles that bypass ownership (ADMIN, OWNER)
    if (config.skipForRoles.includes(user.role)) {
      return true;
    }

    // Fetch the resource and check owner field
    const resourceId = request.params[config.idParam];
    if (!resourceId) {
      throw new ForbiddenException('Resource ID missing');
    }

    const resource = await this.fetchResource(config.resourceType, resourceId);
    if (!resource) {
      // Return true — let the controller return 404
      // Returning 403 here would leak resource existence
      return true;
    }

    const ownerId = resource[config.ownerField];
    if (ownerId !== user.id) {
      throw new ForbiddenException('You do not have permission to modify this resource');
    }

    return true;
  }

  private async fetchResource(type: string, id: string): Promise<Record<string, any> | null> {
    switch (type) {
      case 'tool':
        return this.prisma.mcpTool.findUnique({
          where: { id },
          select: { createdBy: true },
        });
      case 'audit':
        return this.prisma.toolAuditEvent.findUnique({
          where: { id },
          select: { actorId: true },
        });
      default:
        return null;
    }
  }
}
```

---

## 6. RBAC Enforcement Architecture

### Defense-in-Depth Model

```
┌─────────────────────────────────────────────────────────────────┐
│  AUTHORIZATION DEFENSE LAYERS                                    │
│                                                                 │
│  Layer 1: NestJS Guard Chain (application level)                │
│  ├─ RolesGuard: checks role ≥ minimum required                 │
│  ├─ PermissionsGuard: checks specific permissions               │
│  ├─ OwnershipGuard: checks resource ownership (ABAC)            │
│  └─ PlanLimitGuard: checks tier-based quotas                    │
│                                                                 │
│  Layer 2: Service-Level Assertions (business logic)             │
│  ├─ Services can add custom authorization logic                 │
│  ├─ E.g., "cannot demote the last OWNER"                        │
│  ├─ E.g., "cannot delete a published tool without unpublishing" │
│  └─ Throws ForbiddenException with specific reason              │
│                                                                 │
│  Layer 3: Prisma Tenant Middleware (data level)                 │
│  ├─ Auto-injects organizationId on all queries                  │
│  ├─ User in Org A can NEVER see Org B's data                   │
│  └─ Even if application logic has a bug                         │
│                                                                 │
│  Layer 4: PostgreSQL RLS (database level)                       │
│  ├─ Row-Level Security policies on all tenant tables            │
│  ├─ Even raw SQL queries are scoped                              │
│  └─ Last line of defense — catches Prisma bypass                │
│                                                                 │
│  PRINCIPLE: If Layer 1 has a bug, Layer 2 catches it.           │
│             If Layer 2 has a bug, Layer 3 catches it.           │
│             If Layer 3 has a bug, Layer 4 catches it.           │
│             An attacker must bypass ALL FOUR to access data.    │
└─────────────────────────────────────────────────────────────────┘
```

### Guard vs. Service Authorization — When to Use Which

```
USE GUARDS (declarative, on the controller):
├─ "Only ADMIN+ can access this endpoint"
├─ "Only users with tools:publish can call this"
├─ "Only the tool creator can call this (unless ADMIN+)"
├─ Checked BEFORE the controller method runs
├─ Generic, reusable across endpoints
└─ @Roles(MemberRole.ADMIN) or @RequirePermissions(Permission.TOOLS_PUBLISH)

USE SERVICE ASSERTIONS (imperative, in business logic):
├─ "Cannot delete the last OWNER in the org"
├─ "Cannot publish a tool that has validation errors"
├─ "Cannot change role to OWNER (only transfer)"
├─ "Cannot create more tools than plan allows" (PlanLimitGuard also exists)
├─ Checked DURING the service method execution
├─ Context-specific, involves DB queries
└─ throw new ForbiddenException('Cannot remove the last owner')
```

---

## 7. Guard Execution Pipeline — Full Request Lifecycle

### Execution Order (NestJS Guard Pipeline)

```
Incoming HTTP Request
│
▼ ①
┌─────────────────────────────────────────────────────────────────┐
│  AuthGuard (Module 3)                                           │
│  ├─ Is endpoint @Public()? → skip all guards                    │
│  ├─ Extract bearer token from Authorization header              │
│  ├─ Route: JWT → verify RS256 signature, check exp, check jti   │
│  ├─ Route: API Key (mcp_*) → SHA-256 hash lookup                │
│  ├─ Attach user context to request:                              │
│  │   request.user = {                                           │
│  │     id, organizationId, orgSlug, role,                       │
│  │     sessionId, mfaVerified, authMethod,                      │
│  │     permissions? (API key only)                               │
│  │   }                                                          │
│  └─ FAIL → 401 Unauthorized                                     │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼ ②                               │
┌─────────────────────────────────┴───────────────────────────────┐
│  AccountStatusGuard (Module 3)                                   │
│  ├─ Check user status:                                          │
│  │   ACTIVE → continue                                          │
│  │   SUSPENDED → 403 "Account suspended"                        │
│  │   LOCKED → 423 "Account locked"                              │
│  │   DELETED → 401 "Account deleted"                             │
│  └─ FAIL → status-specific error                                │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼ ③                               │
┌─────────────────────────────────┴───────────────────────────────┐
│  RolesGuard (Module 4 — THIS MODULE)                             │
│  ├─ Read @Roles() decorator from handler metadata                │
│  ├─ No @Roles()? → skip (endpoint open to all authenticated)    │
│  ├─ Compare: ROLE_HIERARCHY[user.role] >= ROLE_HIERARCHY[min]    │
│  ├─ API Key? → API keys don't have roles, check permissions     │
│  └─ FAIL → 403 "Insufficient role. Required: ADMIN"             │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼ ④                               │
┌─────────────────────────────────┴───────────────────────────────┐
│  PermissionsGuard (Module 4 — THIS MODULE)                       │
│  ├─ Read @RequirePermissions() decorator                         │
│  ├─ No decorator? → skip                                        │
│  ├─ For JWT users: resolve role → permission set (pre-computed)  │
│  │   Check: RESOLVED_PERMISSIONS[role].has(required)             │
│  ├─ For API Keys: check key's explicit permission list           │
│  │   Check: apiKey.permissions.includes(required)                │
│  └─ FAIL → 403 "Missing permission: tools:publish"              │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼ ⑤                               │
┌─────────────────────────────────┴───────────────────────────────┐
│  OwnershipGuard (Module 4 — THIS MODULE)                         │
│  ├─ Read @CheckOwnership() decorator                             │
│  ├─ No decorator? → skip                                        │
│  ├─ Is user role in skipForRoles (ADMIN, OWNER)? → skip          │
│  ├─ Fetch resource from DB                                       │
│  ├─ Compare: resource[ownerField] === user.id                    │
│  └─ FAIL → 403 "You do not have permission to modify this"      │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼ ⑥                               │
┌─────────────────────────────────┴───────────────────────────────┐
│  MfaRequiredGuard (Module 3, triggered by Module 4)              │
│  ├─ Read @RequireMfa() decorator                                 │
│  ├─ Check: request.user.mfaVerified === true                     │
│  ├─ Used on sensitive endpoints: billing, org delete, SSO config │
│  └─ FAIL → 403 "MFA verification required for this action"      │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼ ⑦                               │
┌─────────────────────────────────┴───────────────────────────────┐
│  PlanLimitGuard (Module 1)                                       │
│  ├─ Read @PlanLimit() decorator                                  │
│  ├─ Count current resources vs. plan tier maximum                │
│  └─ FAIL → 403 "Plan limit reached: FREE allows 5 tools"        │
└─────────────────────────────────┬───────────────────────────────┘
                                  │
▼                                 │
┌─────────────────────────────────┴───────────────────────────────┐
│  Controller Method Executes                                      │
│  ├─ request.user is fully validated and authorized                │
│  ├─ Service-level assertions may throw ForbiddenException        │
│  └─ Prisma auto-scopes queries to organizationId (Layer 3)      │
└─────────────────────────────────────────────────────────────────┘
```

---

## 8. Every Endpoint Annotated — Complete Permission Map

### Tools Controller (`/admin/tools`)

```typescript
@ApiTags('Management - Tools')
@Controller('admin/tools')
export class ToolsController {
  // ─── CREATE ───
  @Post()
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.TOOLS_CREATE)
  @PlanLimit({ resource: 'tools' })
  create(@Body() dto: CreateToolDto, @CurrentUser() user: RequestUser) {
    // Service sets createdBy = user.id
    return this.tools.create(dto, user.id);
  }

  // ─── READ ALL ───
  @Get()
  @Roles(MemberRole.VIEWER)
  @RequirePermissions(Permission.TOOLS_READ)
  findAll(@CurrentUser() user: RequestUser) {
    // VIEWER: sees published tools only
    // MEMBER+: sees all tools
    return this.tools.findAll(user.role);
  }

  // ─── READ ONE ───
  @Get(':id')
  @Roles(MemberRole.VIEWER)
  @RequirePermissions(Permission.TOOLS_READ)
  findOne(@Param('id') id: string) {
    return this.tools.findOne(id);
  }

  // ─── UPDATE ───
  @Patch(':id')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.TOOLS_UPDATE)
  @CheckOwnership({
    resourceType: 'tool',
    idParam: 'id',
    ownerField: 'createdBy',
    skipForRoles: [MemberRole.ADMIN, MemberRole.OWNER],
  })
  update(@Param('id') id: string, @Body() dto: UpdateToolDto) {
    return this.tools.update(id, dto);
  }

  // ─── CREATE VERSION ───
  @Post(':id/versions')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.TOOLS_VERSIONS)
  @CheckOwnership({
    resourceType: 'tool',
    idParam: 'id',
    ownerField: 'createdBy',
    skipForRoles: [MemberRole.ADMIN, MemberRole.OWNER],
  })
  createVersion(@Param('id') id: string, @Body() dto: CreateToolVersionDto) {
    return this.tools.createVersion(id, dto);
  }

  // ─── CREATE NEXT VERSION ───
  @Post(':id/versions/next')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.TOOLS_VERSIONS)
  @CheckOwnership({
    resourceType: 'tool',
    idParam: 'id',
    ownerField: 'createdBy',
    skipForRoles: [MemberRole.ADMIN, MemberRole.OWNER],
  })
  createNextVersion(@Param('id') id: string, @Body() dto: CreateToolVersionDto) {
    return this.tools.createNextVersion(id, dto);
  }

  // ─── VALIDATE ───
  @Post(':id/validate')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.TOOLS_VALIDATE)
  validate(@Param('id') id: string, @Body() dto: CreateToolVersionDto) {
    return this.tools.validateVersion(id, dto);
  }

  // ─── ADD ACCESS POLICY ───
  @Post(':id/policies')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.TOOLS_PUBLISH)
  addPolicy(@Param('id') id: string, @Body() dto: CreatePolicyDto) {
    return this.tools.addPolicy(id, dto);
  }

  // ─── PUBLISH ───
  @Post(':id/publish')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.TOOLS_PUBLISH)
  publish(@Param('id') id: string, @Body() dto: PublishToolDto) {
    return this.tools.publish(id, dto);
  }

  // ─── DISABLE ───
  @Post(':id/disable')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.TOOLS_PUBLISH)
  disable(@Param('id') id: string, @Body() dto: DisableToolDto) {
    return this.tools.disable(id, dto);
  }

  // ─── AUDIT LOGS ───
  @Get(':id/audit')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.AUDIT_READ_OWN) // MEMBER sees own, ADMIN sees all
  findAudit(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.tools.findAudit(id, user);
  }
}
```

### Backend Services Controller (`/admin/services`)

```typescript
@Controller('admin/services')
export class BackendServicesController {
  @Post()
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.SERVICES_CREATE)
  create(@Body() dto: CreateBackendServiceDto) {}

  @Get()
  @Roles(MemberRole.VIEWER)
  findAll(@CurrentUser() user: RequestUser) {
    // VIEWER/MEMBER: returns { id, name, key, status } (NO baseUrl, NO authMode)
    // ADMIN+: returns full record including credentials
    const full = hasMinimumRole(user.role, MemberRole.ADMIN);
    return this.services.findAll({ includeSensitive: full });
  }

  @Get(':id')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.SERVICES_READ_FULL)
  findOne(@Param('id') id: string) {}

  @Patch(':id')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.SERVICES_UPDATE)
  update(@Param('id') id: string, @Body() dto: UpdateBackendServiceDto) {}
}
```

### Privacy Controller (`/admin/privacy`)

```typescript
@Controller('admin/privacy')
export class PrivacyController {
  @Get('rules')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.PRIVACY_READ)
  listRules() {}

  @Post('rules')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.PRIVACY_RULES_MANAGE)
  createRule(@Body() dto: CreatePrivacyRuleDto) {}

  @Patch('rules/:id')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.PRIVACY_RULES_MANAGE)
  updateRule(@Param('id') id: string, @Body() dto: UpdatePrivacyRuleDto) {}

  @Delete('rules/:id')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.PRIVACY_RULES_MANAGE)
  deleteRule(@Param('id') id: string) {}

  @Get('tools/:toolId')
  @Roles(MemberRole.MEMBER)
  @RequirePermissions(Permission.PRIVACY_READ)
  getPolicy(@Param('toolId') toolId: string) {}

  @Put('tools/:toolId')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.PRIVACY_POLICY_MANAGE)
  upsertPolicy(@Param('toolId') toolId: string, @Body() dto: UpdatePrivacyPolicyDto) {}

  @Post('scan')
  @Roles(MemberRole.ADMIN)
  @RequirePermissions(Permission.PRIVACY_SCAN)
  scan(@Body() dto: ScanPayloadDto) {}
}
```

### MCP Runtime Controller (`/mcp`)

```typescript
@Controller('mcp')
export class McpHttpController {
  @All()
  @RequirePermissions(Permission.TOOLS_EXECUTE)
  handle(@Req() request: Request, @Res() response: Response) {
    // For API keys: checks apiKey.permissions.includes('tools:execute')
    // For JWT users: all roles have TOOLS_EXECUTE
    // Additional check: does the tool's AccessPolicy allow this user/role?
    return this.transport.handle(request, response);
  }
}
```

### Complete Permission Matrix (Visual)

```
Endpoint                          │ VIEWER │ MEMBER │ ADMIN │ OWNER │ API Key
──────────────────────────────────┼────────┼────────┼───────┼───────┼────────
POST   /admin/tools               │   ❌   │   ✅   │  ✅   │  ✅   │ tools:create
GET    /admin/tools               │   ✅*  │   ✅   │  ✅   │  ✅   │ tools:read
GET    /admin/tools/:id           │   ✅   │   ✅   │  ✅   │  ✅   │ tools:read
PATCH  /admin/tools/:id           │   ❌   │  own   │  ✅   │  ✅   │ tools:update
POST   /admin/tools/:id/versions  │   ❌   │  own   │  ✅   │  ✅   │ tools:update
POST   /admin/tools/:id/publish   │   ❌   │   ❌   │  ✅   │  ✅   │ tools:publish
POST   /admin/tools/:id/disable   │   ❌   │   ❌   │  ✅   │  ✅   │ tools:publish
GET    /admin/tools/:id/audit     │   ❌   │  own   │  ✅   │  ✅   │ ❌
POST   /admin/services            │   ❌   │   ❌   │  ✅   │  ✅   │ services:create
GET    /admin/services            │  names │ names  │ full  │ full  │ services:read
PATCH  /admin/services/:id        │   ❌   │   ❌   │  ✅   │  ✅   │ services:update
GET    /admin/privacy/rules       │   ❌   │   ✅   │  ✅   │  ✅   │ privacy:read
POST   /admin/privacy/rules       │   ❌   │   ❌   │  ✅   │  ✅   │ privacy:manage
PATCH  /admin/privacy/rules/:id   │   ❌   │   ❌   │  ✅   │  ✅   │ privacy:manage
DELETE /admin/privacy/rules/:id   │   ❌   │   ❌   │  ✅   │  ✅   │ privacy:manage
POST   /admin/privacy/scan        │   ❌   │   ❌   │  ✅   │  ✅   │ privacy:scan
ALL    /mcp                       │   ✅   │   ✅   │  ✅   │  ✅   │ tools:execute
GET    /health/*                  │  public│ public │public │public │ public

* VIEWER sees published tools only
"own" = ownership check (createdBy === user.id)
"names" = sensitive fields (baseUrl, authMode) redacted
```

---

## 9. Custom Permissions & Attribute-Based Rules

### ABAC Conditions

```typescript
// src/authorization/conditions/index.ts

/**
 * ABAC conditions that refine RBAC permissions.
 * These are evaluated AFTER the role/permission check passes.
 */

export interface AbacCondition {
  field: string;       // field on the resource to check
  operator: 'eq' | 'neq' | 'in' | 'nin' | 'exists' | 'gt' | 'lt';
  value: any;          // expected value (can reference user context with $user.*)
}

// Pre-defined conditions:
export const CONDITIONS = {
  /**
   * Resource was created by the requesting user.
   * Used for: MEMBER editing own tools
   */
  IS_OWNER: {
    field: 'createdBy',
    operator: 'eq' as const,
    value: '$user.id',
  },

  /**
   * Tool is published (ACTIVE publication status).
   * Used for: VIEWER can only see published tools
   */
  IS_PUBLISHED: {
    field: 'publication.status',
    operator: 'eq' as const,
    value: 'ACTIVE',
  },

  /**
   * Tool is in ACTIVE status (not disabled).
   * Used for: Tool execution requires ACTIVE status
   */
  IS_ACTIVE: {
    field: 'status',
    operator: 'eq' as const,
    value: 'ACTIVE',
  },

  /**
   * Current time is within business hours (Enterprise feature).
   * Used for: Time-based access restriction
   */
  WITHIN_BUSINESS_HOURS: {
    field: '$time.hour',
    operator: 'in' as const,
    value: [9, 10, 11, 12, 13, 14, 15, 16, 17], // 9 AM - 5 PM
  },
};
```

### Tool-Level Access Policy (Existing Feature — Integrate with RBAC)

```typescript
/**
 * The existing ToolAccessPolicy model controls WHO can execute a tool.
 * Currently it stores permission strings like "agent:*", "user:admin".
 * 
 * Integration with RBAC:
 * ├─ When a tool has NO access policies → all authenticated users can execute
 * ├─ When a tool HAS access policies → check against user's role/identity
 * ├─ Policy format: "role:<ROLE>" | "user:<USER_ID>" | "agent:<AGENT_ID>"
 * └─ Evaluation: user must match at least ONE policy entry
 */

async canExecuteTool(toolId: string, user: RequestUser): Promise<boolean> {
  const policies = await this.prisma.toolAccessPolicy.findMany({
    where: { toolId },
  });

  // No policies = open to all authenticated users
  if (policies.length === 0) return true;

  for (const policy of policies) {
    const [type, value] = policy.permission.split(':');
    switch (type) {
      case 'role':
        if (hasMinimumRole(user.role, value as MemberRole)) return true;
        break;
      case 'user':
        if (value === user.id || value === '*') return true;
        break;
      case 'agent':
        if (value === user.agentId || value === '*') return true;
        break;
    }
  }

  return false;
}
```

---

## 10. API Key Permission Scoping

### How API Key Permissions Differ from Role Permissions

```
JWT User (human):
├─ Role comes from Membership table
├─ Permissions resolved from role (static mapping)
├─ Permissions are BROAD (all permissions for that role level)
└─ Cannot be narrowed per-token (token reflects role)

API Key (machine):
├─ No role — API keys are not "members"
├─ Permissions are EXPLICIT (listed on the key)
├─ Permissions are NARROW (only what was granted)
├─ Can be narrower than any role
└─ Example: key with ONLY "tools:execute" — cannot read, create, or delete

IMPORTANT RULE:
  API key permissions CANNOT exceed ADMIN level.
  Only OWNER permissions (billing, org delete) require human login.
  API keys are for automation, not for org administration.
```

### Permission Validation on API Key Creation

```typescript
// src/authorization/services/api-key-permissions.service.ts

/**
 * Permissions that CAN be assigned to API keys.
 * Excludes OWNER-level permissions (billing, org delete)
 * and identity-specific permissions (sessions, profile).
 */
export const API_KEY_ASSIGNABLE_PERMISSIONS: Permission[] = [
  Permission.TOOLS_READ,
  Permission.TOOLS_CREATE,
  Permission.TOOLS_UPDATE,
  Permission.TOOLS_DELETE,
  Permission.TOOLS_PUBLISH,
  Permission.TOOLS_EXECUTE,
  Permission.TOOLS_VALIDATE,
  Permission.TOOLS_VERSIONS,
  Permission.SERVICES_READ,
  Permission.SERVICES_READ_FULL,
  Permission.SERVICES_CREATE,
  Permission.SERVICES_UPDATE,
  Permission.PRIVACY_READ,
  Permission.PRIVACY_RULES_MANAGE,
  Permission.PRIVACY_POLICY_MANAGE,
  Permission.PRIVACY_SCAN,
  Permission.PIPELINE_READ,
  Permission.PIPELINE_MANAGE,
  Permission.PIPELINE_TEST,
  Permission.AUDIT_READ_ALL,
  // NOT included: billing, org management, member management, sessions
];

export function validateApiKeyPermissions(permissions: string[]): void {
  const invalid = permissions.filter(
    p => !API_KEY_ASSIGNABLE_PERMISSIONS.includes(p as Permission),
  );
  if (invalid.length > 0) {
    throw new BadRequestException(
      `Invalid API key permissions: ${invalid.join(', ')}. ` +
      `Assignable permissions: ${API_KEY_ASSIGNABLE_PERMISSIONS.join(', ')}`,
    );
  }
}
```

### PermissionsGuard — Unified JWT + API Key Check

```typescript
// src/authorization/guards/permissions.guard.ts

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndMerge<Permission[]>(
      'permissions',
      [context.getHandler(), context.getClass()],
    );

    if (!required || required.length === 0) return true;

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    // ─── API Key Path ───
    if (user.authMethod === 'API_KEY') {
      const keyPermissions = new Set(user.permissions as string[]);
      const missing = required.filter(p => !keyPermissions.has(p));

      if (missing.length > 0) {
        throw new ForbiddenException(
          `API key missing permissions: ${missing.join(', ')}`,
        );
      }
      return true;
    }

    // ─── JWT User Path ───
    const rolePermissions = RESOLVED_PERMISSIONS[user.role as MemberRole];
    if (!rolePermissions) {
      throw new ForbiddenException('Unknown role');
    }

    const missing = required.filter(p => !rolePermissions.has(p));
    if (missing.length > 0) {
      throw new ForbiddenException(
        `Insufficient permissions. Missing: ${missing.join(', ')}. Your role: ${user.role}`,
      );
    }

    return true;
  }
}
```

---

## 11. Organization-Level Permission Overrides

### Custom Role Configurations (Enterprise Tier)

```typescript
/**
 * Enterprise organizations can customize what each role can do.
 * This allows:
 * - Promoting MEMBER to include tools:publish (normally ADMIN-only)
 * - Restricting VIEWER from tools:execute
 * - Adding time-based conditions
 * 
 * Stored in Organization.settings JSON field.
 */

interface OrgPermissionOverride {
  role: MemberRole;
  grant?: Permission[];    // additional permissions beyond default
  revoke?: Permission[];   // permissions removed from default
  conditions?: AbacCondition[]; // conditional access rules
}

// Example: "MEMBERs in this org can also publish tools"
const override: OrgPermissionOverride = {
  role: MemberRole.MEMBER,
  grant: [Permission.TOOLS_PUBLISH],
};

// Example: "VIEWERs cannot execute tools in this org"
const override2: OrgPermissionOverride = {
  role: MemberRole.VIEWER,
  revoke: [Permission.TOOLS_EXECUTE],
};
```

### Override Resolution

```typescript
// src/authorization/services/permission-resolver.service.ts

@Injectable()
export class PermissionResolverService {
  /**
   * Resolve effective permissions for a user in an organization.
   * 
   * Priority:
   * 1. Start with role's default permissions (RESOLVED_PERMISSIONS)
   * 2. Apply org-level overrides (grant/revoke)
   * 3. Apply ABAC conditions
   * 4. For API keys: intersect with key's explicit permissions
   */
  async resolveEffective(
    role: MemberRole,
    organizationId: string,
    apiKeyPermissions?: string[],
  ): Promise<Set<Permission>> {
    // Step 1: Default role permissions
    let permissions = new Set(RESOLVED_PERMISSIONS[role]);

    // Step 2: Org overrides (Enterprise only)
    const org = await this.getOrgWithCache(organizationId);
    if (org.plan === 'ENTERPRISE' && org.settings?.permissionOverrides) {
      const override = org.settings.permissionOverrides.find(
        (o: OrgPermissionOverride) => o.role === role,
      );
      if (override) {
        override.grant?.forEach(p => permissions.add(p));
        override.revoke?.forEach(p => permissions.delete(p));
      }
    }

    // Step 3: API key intersection
    if (apiKeyPermissions) {
      const keySet = new Set(apiKeyPermissions as Permission[]);
      permissions = new Set([...permissions].filter(p => keySet.has(p)));
    }

    return permissions;
  }

  /**
   * Cache org settings in Redis (5-minute TTL).
   * Avoids DB lookup on every permission check.
   */
  private async getOrgWithCache(orgId: string): Promise<Organization> {
    const cacheKey = `org:settings:${orgId}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return JSON.parse(cached);

    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { plan: true, settings: true },
    });

    await this.redis.set(cacheKey, JSON.stringify(org), 'EX', 300);
    return org;
  }
}
```

---

## 12. Resource-Level Access Control (Field-Level & Row-Level)

### Field-Level Filtering

```typescript
/**
 * Some endpoints return different fields based on role.
 * This is implemented via a response interceptor, not guards.
 */

// Decorator to mark sensitive fields
export function SensitiveFields(...fields: string[]) {
  return SetMetadata('sensitiveFields', fields);
}

// Interceptor strips sensitive fields for lower roles
@Injectable()
export class FieldFilterInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const sensitiveFields = this.reflector.get<string[]>(
      'sensitiveFields',
      context.getHandler(),
    );

    if (!sensitiveFields) return next.handle();

    const user = context.switchToHttp().getRequest().user;
    const isPrivileged = hasMinimumRole(user.role, MemberRole.ADMIN);

    if (isPrivileged) return next.handle(); // ADMIN+ sees everything

    return next.handle().pipe(
      map(data => this.stripFields(data, sensitiveFields)),
    );
  }

  private stripFields(data: any, fields: string[]): any {
    if (Array.isArray(data)) {
      return data.map(item => this.stripFields(item, fields));
    }
    if (data && typeof data === 'object') {
      const clone = { ...data };
      for (const field of fields) {
        delete clone[field];
      }
      return clone;
    }
    return data;
  }
}

// Usage:
@Get()
@SensitiveFields('baseUrl', 'authMode')
findAll() { ... }
// VIEWER/MEMBER: { id, name, key, status }
// ADMIN/OWNER:   { id, name, key, status, baseUrl, authMode }
```

### Row-Level Filtering (VIEWER Tool Visibility)

```typescript
// src/tools/tools.service.ts

async findAll(role: MemberRole): Promise<McpTool[]> {
  if (hasMinimumRole(role, MemberRole.MEMBER)) {
    // MEMBER+ sees all tools in the org (Prisma middleware scopes to org)
    return this.prisma.mcpTool.findMany({
      include: { backendService: { select: { id: true, name: true, key: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  // VIEWER sees only published tools
  return this.prisma.mcpTool.findMany({
    where: {
      publication: { status: 'ACTIVE' },
    },
    include: { backendService: { select: { id: true, name: true, key: true } } },
    orderBy: { createdAt: 'desc' },
  });
}
```

---

## 13. Super Admin & Platform Operations

### Platform Admin Role (Outside Org Context)

```
Platform Admin is NOT an org role. It is a USER-level flag.
├─ Set directly on the User record (isPlatformAdmin: true)
├─ Grants cross-org visibility and management
├─ Used by the SaaS platform operators (us)
├─ NOT exposed to customers
└─ Requires separate authentication flow (MFA mandatory)

Capabilities:
├─ List all organizations
├─ Suspend/unsuspend any organization
├─ Change any org's plan tier
├─ View cross-org metrics & usage
├─ Impersonate any user (with audit trail)
├─ Access system health and database metrics
└─ Cannot read org data directly (must impersonate)
```

### Impersonation (Support Use Case)

```typescript
/**
 * Platform admin can impersonate a user for debugging.
 * 
 * RULES:
 * - Platform admin must have MFA verified
 * - Impersonation creates a special session with metadata
 * - All actions during impersonation are tagged in audit log
 * - Impersonation auto-expires after 1 hour
 * - Target user receives an email notification
 * - Impersonator CANNOT: change password, manage billing, delete org
 */

interface ImpersonationSession {
  adminUserId: string;           // who is impersonating
  targetUserId: string;          // who is being impersonated
  targetOrganizationId: string;  // which org context
  expiresAt: Date;               // max 1 hour
  restrictions: Permission[];     // permissions the admin CANNOT use
}

// Access token during impersonation:
interface ImpersonationClaims extends AccessTokenClaims {
  impersonator: string;          // admin's userId
  type: 'access';
  // role = target user's actual role
  // All audit logs will include impersonator field
}
```

---

## 14. Permission Evaluation Engine — Code-Level Detail

### The PermissionEvaluator Service

```typescript
// src/authorization/services/permission-evaluator.service.ts

@Injectable()
export class PermissionEvaluator {
  constructor(
    private readonly resolver: PermissionResolverService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Central permission evaluation.
   * Called by guards and available to services for programmatic checks.
   * 
   * PERFORMANCE:
   * - Role → permission resolution: O(1) (pre-computed Set.has())
   * - Org override check: O(1) (Redis-cached, 5-min TTL)
   * - Total: <0.1ms for standard checks
   * - Ownership check adds ~1ms (DB query)
   */
  async evaluate(context: PermissionContext): Promise<PermissionResult> {
    const { user, permission, resource } = context;

    // Step 1: Is the user a platform admin?
    if (user.isPlatformAdmin && permission === Permission.PLATFORM_ADMIN) {
      return { allowed: true, reason: 'platform_admin' };
    }

    // Step 2: Resolve effective permissions (role + org overrides + API key)
    const effective = await this.resolver.resolveEffective(
      user.role,
      user.organizationId,
      user.authMethod === 'API_KEY' ? user.permissions : undefined,
    );

    // Step 3: Check permission
    if (!effective.has(permission)) {
      return {
        allowed: false,
        reason: `missing_permission`,
        detail: `Role ${user.role} does not have ${permission}`,
      };
    }

    // Step 4: Check resource ownership (if applicable)
    if (resource && context.ownershipRequired) {
      const isOwner = resource[context.ownerField] === user.id;
      const bypassRoles = context.ownershipBypassRoles || [MemberRole.ADMIN, MemberRole.OWNER];
      const canBypass = bypassRoles.some(r => hasMinimumRole(user.role, r));

      if (!isOwner && !canBypass) {
        return {
          allowed: false,
          reason: 'not_resource_owner',
          detail: `User ${user.id} is not the owner of ${resource.id}`,
        };
      }
    }

    // Step 5: Check ABAC conditions (if any)
    if (context.conditions) {
      for (const condition of context.conditions) {
        if (!this.evaluateCondition(condition, user, resource)) {
          return {
            allowed: false,
            reason: 'condition_failed',
            detail: `Condition ${condition.field} ${condition.operator} ${condition.value} not met`,
          };
        }
      }
    }

    return { allowed: true, reason: 'granted' };
  }

  private evaluateCondition(
    condition: AbacCondition,
    user: RequestUser,
    resource?: any,
  ): boolean {
    let actual: any;

    // Resolve field value
    if (condition.field.startsWith('$user.')) {
      actual = this.getNestedValue(user, condition.field.slice(6));
    } else if (condition.field.startsWith('$time.')) {
      actual = this.getTimeValue(condition.field.slice(6));
    } else if (resource) {
      actual = this.getNestedValue(resource, condition.field);
    }

    // Resolve expected value
    let expected = condition.value;
    if (typeof expected === 'string' && expected.startsWith('$user.')) {
      expected = this.getNestedValue(user, expected.slice(6));
    }

    // Evaluate operator
    switch (condition.operator) {
      case 'eq':  return actual === expected;
      case 'neq': return actual !== expected;
      case 'in':  return Array.isArray(expected) && expected.includes(actual);
      case 'nin': return Array.isArray(expected) && !expected.includes(actual);
      case 'exists': return actual !== undefined && actual !== null;
      case 'gt':  return actual > expected;
      case 'lt':  return actual < expected;
      default:    return false;
    }
  }

  private getNestedValue(obj: any, path: string): any {
    return path.split('.').reduce((o, k) => o?.[k], obj);
  }

  private getTimeValue(field: string): any {
    const now = new Date();
    switch (field) {
      case 'hour': return now.getUTCHours();
      case 'dayOfWeek': return now.getUTCDay();
      default: return undefined;
    }
  }
}

interface PermissionContext {
  user: RequestUser;
  permission: Permission;
  resource?: any;
  ownershipRequired?: boolean;
  ownerField?: string;
  ownershipBypassRoles?: MemberRole[];
  conditions?: AbacCondition[];
}

interface PermissionResult {
  allowed: boolean;
  reason: string;
  detail?: string;
}
```

---

## 15. CASL Integration — Attribute-Based Policies

### Why CASL

```
CASL (pronounced "castle") — isomorphic authorization library

WHY:
├─ Works on both backend (NestJS) AND frontend (React)
├─ Same ability definitions → consistent permission checks
├─ Frontend can hide UI elements using the same rules as the API
├─ Maintained, 4M+ weekly npm downloads
├─ TypeScript-first with generics
├─ Isomorphic: generate ability on server, serialize to client
└─ No external service needed — in-process evaluation

npm package: @casl/ability@6.x (6.7.2 stable)
              @casl/prisma@1.x (Prisma integration for conditions)
```

### CASL Ability Factory

```typescript
// src/authorization/casl/ability.factory.ts

import { AbilityBuilder, PureAbility, subject } from '@casl/ability';
import { createPrismaAbility, PrismaQuery } from '@casl/prisma';

type AppAbility = PureAbility<[string, string | Record<string, any>], PrismaQuery>;

@Injectable()
export class AbilityFactory {
  /**
   * Build a CASL Ability for a specific user in their current org context.
   * This encodes RBAC + ABAC rules in a single, evaluable object.
   */
  createForUser(user: RequestUser): AppAbility {
    const { can, cannot, build } = new AbilityBuilder<AppAbility>(createPrismaAbility);

    switch (user.role) {
      case MemberRole.VIEWER:
        can('read', 'Tool', { publication: { is: { status: 'ACTIVE' } } });
        can('execute', 'Tool');
        can('read', 'BackendService');  // names only (field filter applied separately)
        can('read', 'Member');
        can('read', 'Session', { userId: user.id });
        can('revoke', 'Session', { userId: user.id });
        break;

      case MemberRole.MEMBER:
        can('read', 'Tool');
        can('create', 'Tool');
        can('update', 'Tool', { createdBy: user.id });
        can('delete', 'Tool', { createdBy: user.id });
        can('execute', 'Tool');
        can('read', 'ToolVersion');
        can('create', 'ToolVersion', { 'tool.createdBy': user.id });
        can('read', 'BackendService');
        can('read', 'PrivacyRule');
        can('read', 'PrivacyPolicy');
        can('read', 'Pipeline');
        can('read', 'AuditLog', { actorId: user.id });
        can('read', 'Session', { userId: user.id });
        can('revoke', 'Session', { userId: user.id });
        break;

      case MemberRole.ADMIN:
        can('manage', 'Tool');
        can('manage', 'ToolVersion');
        can('manage', 'BackendService');
        can('manage', 'PrivacyRule');
        can('manage', 'PrivacyPolicy');
        can('manage', 'Pipeline');
        can('manage', 'AuditLog');
        can('manage', 'Member');
        cannot('manage', 'Member', { role: MemberRole.OWNER }); // Cannot manage OWNERs
        can('manage', 'ApiKey');
        can('manage', 'Session');
        can('update', 'Organization');
        break;

      case MemberRole.OWNER:
        can('manage', 'all');
        break;
    }

    // API key further restricts
    if (user.authMethod === 'API_KEY' && user.permissions) {
      // API keys always have a narrower set — handled in PermissionsGuard
    }

    return build();
  }
}
```

### Serializing Ability to Frontend

```typescript
// src/authorization/controllers/permissions.controller.ts

@Get('me/permissions')
@Roles(MemberRole.VIEWER)
getMyPermissions(@CurrentUser() user: RequestUser) {
  const ability = this.abilityFactory.createForUser(user);

  return {
    role: user.role,
    permissions: [...RESOLVED_PERMISSIONS[user.role]],
    rules: ability.rules, // CASL rules — serializable JSON
  };
}

// Response:
// {
//   "role": "MEMBER",
//   "permissions": ["tools:read", "tools:create", "tools:update", ...],
//   "rules": [
//     { "action": "read", "subject": "Tool" },
//     { "action": "create", "subject": "Tool" },
//     { "action": "update", "subject": "Tool", "conditions": { "createdBy": "user-uuid" } },
//     ...
//   ]
// }
```

---

## 16. Frontend Permission Gating

### React Permission Context

```typescript
// src/auth/PermissionContext.tsx

import { createContext, useContext, useMemo } from 'react';
import { createMongoAbility, MongoAbility } from '@casl/ability';

interface PermissionContextValue {
  role: MemberRole;
  permissions: string[];
  ability: MongoAbility;
  can: (action: string, subject: string) => boolean;
  hasRole: (minRole: MemberRole) => boolean;
  hasPermission: (permission: string) => boolean;
}

const PermissionCtx = createContext<PermissionContextValue | null>(null);

export function PermissionProvider({ children, rules, role, permissions }: Props) {
  const ability = useMemo(
    () => createMongoAbility(rules),
    [rules],
  );

  const value = useMemo(() => ({
    role,
    permissions,
    ability,
    can: (action: string, subject: string) => ability.can(action, subject),
    hasRole: (minRole: MemberRole) => ROLE_HIERARCHY[role] >= ROLE_HIERARCHY[minRole],
    hasPermission: (perm: string) => permissions.includes(perm),
  }), [role, permissions, ability]);

  return (
    <PermissionCtx.Provider value={value}>
      {children}
    </PermissionCtx.Provider>
  );
}

export function usePermissions() {
  const ctx = useContext(PermissionCtx);
  if (!ctx) throw new Error('usePermissions must be inside PermissionProvider');
  return ctx;
}
```

### UI Element Gating

```tsx
// Usage in components:

function ToolActions({ tool }: { tool: Tool }) {
  const { can, hasRole } = usePermissions();

  return (
    <Space>
      {/* Everyone can see details */}
      <Button onClick={() => viewTool(tool.id)}>View</Button>

      {/* Only creator (MEMBER) or ADMIN+ can edit */}
      {can('update', subject('Tool', tool)) && (
        <Button onClick={() => editTool(tool.id)}>Edit</Button>
      )}

      {/* Only ADMIN+ can publish */}
      {hasRole('ADMIN') && (
        <Button onClick={() => publishTool(tool.id)}>
          {tool.publication?.status === 'ACTIVE' ? 'Republish' : 'Publish'}
        </Button>
      )}

      {/* Only creator (MEMBER) or ADMIN+ can delete */}
      {can('delete', subject('Tool', tool)) && (
        <Button danger onClick={() => deleteTool(tool.id)}>Delete</Button>
      )}
    </Space>
  );
}

// Sidebar navigation:
function Sidebar() {
  const { hasRole, hasPermission } = usePermissions();

  return (
    <Menu>
      <Menu.Item key="tools">Tools</Menu.Item>
      {hasPermission('pipeline:read') && <Menu.Item key="pipeline">Pipeline</Menu.Item>}
      {hasPermission('privacy:read') && <Menu.Item key="privacy">Privacy</Menu.Item>}
      {hasRole('ADMIN') && <Menu.Item key="members">Members</Menu.Item>}
      {hasRole('ADMIN') && <Menu.Item key="api-keys">API Keys</Menu.Item>}
      {hasRole('OWNER') && <Menu.Item key="billing">Billing</Menu.Item>}
      {hasRole('OWNER') && <Menu.Item key="settings">Org Settings</Menu.Item>}
    </Menu>
  );
}
```

### Frontend Gating Rules

```
RULE 1: Frontend gating is for UX, NOT security.
        Hiding a button does not prevent API access.
        All authorization MUST be enforced on the backend.

RULE 2: Disabled > Hidden for navigation.
        Show disabled menu items with a lock icon + tooltip "Requires ADMIN role".
        This teaches users what's possible and motivates upgrades.

RULE 3: Hidden for inline actions.
        Don't show an "Edit" button the user can't click.
        It's confusing to see a button that does nothing.

RULE 4: Never trust frontend role data for sensitive decisions.
        If the user modifies localStorage/memory to fake OWNER role,
        the backend guards still block them.
```

---

## 17. Prisma Schema — Authorization Entities

```prisma
// ──────────────── Custom Permissions (Enterprise) ────────────────

model CustomRolePermission {
  id               String     @id @default(uuid()) @db.Uuid
  organizationId   String     @db.Uuid @map("organization_id")
  role             MemberRole
  permission       String     // Permission enum value
  action           String     // 'grant' | 'revoke'
  conditions       Json?      // ABAC conditions (optional)
  createdBy        String     @db.Uuid @map("created_by")
  createdAt        DateTime   @default(now()) @map("created_at")

  organization     Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@unique([organizationId, role, permission])
  @@index([organizationId])
  @@map("custom_role_permissions")
}

// ──────────────── Authorization Audit ────────────────

model AuthorizationLog {
  id               String   @id @default(uuid()) @db.Uuid
  userId           String?  @db.Uuid @map("user_id")
  organizationId   String?  @db.Uuid @map("organization_id")
  apiKeyId         String?  @db.Uuid @map("api_key_id")
  action           String   // 'tools:create', 'tools:publish', etc.
  resourceType     String   @map("resource_type")   // 'Tool', 'BackendService', etc.
  resourceId       String?  @map("resource_id")
  outcome          String   // 'ALLOWED' | 'DENIED'
  reason           String   // 'role_sufficient' | 'missing_permission' | 'not_owner'
  ipAddress        String   @map("ip_address")
  userAgent        String   @map("user_agent")
  metadata         Json     @default("{}")
  createdAt        DateTime @default(now()) @map("created_at")

  @@index([userId, createdAt])
  @@index([organizationId, createdAt])
  @@index([outcome, createdAt])
  @@map("authorization_logs")
}
```

---

## 18. NestJS Module Architecture — Code-Level Detail

```
src/authorization/
├── authorization.module.ts               (global module)
│
├── constants/
│   ├── roles.ts                          (MemberRole enum, hierarchy, hasMinimumRole)
│   ├── permissions.ts                    (Permission enum — full catalog)
│   └── role-permissions.ts              (role → permission mapping, resolver)
│
├── guards/
│   ├── roles.guard.ts                   (check role ≥ minimum)
│   ├── permissions.guard.ts             (check specific permissions)
│   ├── ownership.guard.ts              (check resource owner)
│   └── plan-limit.guard.ts             (check tier quotas)
│
├── decorators/
│   ├── roles.decorator.ts              (@Roles(MemberRole.ADMIN))
│   ├── permissions.decorator.ts        (@RequirePermissions(Permission.TOOLS_PUBLISH))
│   ├── ownership.decorator.ts         (@CheckOwnership({ ... }))
│   ├── current-user.decorator.ts      (@CurrentUser() user: RequestUser)
│   ├── sensitive-fields.decorator.ts  (@SensitiveFields('baseUrl', 'authMode'))
│   └── plan-limit.decorator.ts        (@PlanLimit({ resource: 'tools' }))
│
├── interceptors/
│   ├── field-filter.interceptor.ts    (strip sensitive fields by role)
│   └── authorization-log.interceptor.ts (log all auth decisions)
│
├── services/
│   ├── permission-evaluator.service.ts (central evaluation engine)
│   ├── permission-resolver.service.ts  (resolve role + overrides + API key)
│   ├── api-key-permissions.service.ts  (validate assignable permissions)
│   └── role-management.service.ts     (role change, ownership transfer)
│
├── casl/
│   ├── ability.factory.ts             (build CASL ability per user)
│   └── casl-prisma.adapter.ts        (CASL → Prisma where conditions)
│
├── interfaces/
│   ├── request-user.interface.ts      (RequestUser type)
│   ├── permission-context.interface.ts
│   └── permission-result.interface.ts
│
└── controllers/
    └── permissions.controller.ts      (GET /me/permissions endpoint)
```

### Module Registration

```typescript
// src/authorization/authorization.module.ts

@Global()
@Module({
  providers: [
    // Guards registered as APP_GUARD execute on EVERY request
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },

    // These guards are used selectively via decorators
    OwnershipGuard,
    PlanLimitGuard,

    // Services
    PermissionEvaluator,
    PermissionResolverService,
    ApiKeyPermissionsService,
    RoleManagementService,
    AbilityFactory,

    // Interceptors
    FieldFilterInterceptor,
    AuthorizationLogInterceptor,
  ],
  controllers: [PermissionsController],
  exports: [
    PermissionEvaluator,
    PermissionResolverService,
    AbilityFactory,
    RoleManagementService,
  ],
})
export class AuthorizationModule {}
```

---

## 19. Redis Permission Cache

### Cache Strategy

```
┌──────────────────────────────────────────────────────────────────┐
│  PERMISSION CACHE IN REDIS                                       │
│                                                                  │
│  Key: perm:{orgId}:{role}                                        │
│  Value: JSON serialized Set<Permission>                          │
│  TTL: 300 seconds (5 minutes)                                    │
│                                                                  │
│  WHEN CACHED:                                                    │
│  ├─ On first permission check for this org+role combo            │
│  └─ Resolved permissions (defaults + org overrides) stored once  │
│                                                                  │
│  WHEN INVALIDATED:                                               │
│  ├─ When org admin changes permission overrides                  │
│  ├─ When org plan changes (affects available features)           │
│  └─ DEL perm:{orgId}:* (wildcard delete)                        │
│                                                                  │
│  WHEN REDIS IS DOWN:                                             │
│  ├─ Fall back to default role permissions (no overrides)         │
│  ├─ Org-level overrides temporarily not applied                  │
│  └─ Log warning: "Permission cache unavailable"                  │
│                                                                  │
│  MEMORY:                                                         │
│  ├─ Per entry: ~500 bytes (role + permission list JSON)          │
│  ├─ Per org: 4 entries (4 roles) = ~2 KB                         │
│  ├─ At 10K orgs: ~20 MB worst case                               │
│  └─ Most orgs use defaults → entries created only on override    │
└──────────────────────────────────────────────────────────────────┘
```

---

## 20. Audit Trail — Who Did What and Were They Allowed

### Authorization Log Interceptor

```typescript
// src/authorization/interceptors/authorization-log.interceptor.ts

@Injectable()
export class AuthorizationLogInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    const handler = context.getHandler();

    // Extract metadata
    const roles = this.reflector.get<MemberRole[]>('roles', handler);
    const permissions = this.reflector.get<Permission[]>('permissions', handler);

    return next.handle().pipe(
      tap(() => {
        // SUCCESS — log the allowed action
        if (this.isStateChanging(request.method)) {
          this.logService.logAuthorization({
            userId: user?.id,
            organizationId: user?.organizationId,
            apiKeyId: user?.apiKeyId,
            action: permissions?.[0] || `${request.method}:${request.route.path}`,
            resourceType: this.inferResourceType(request.route.path),
            resourceId: request.params?.id,
            outcome: 'ALLOWED',
            reason: `role:${user?.role}`,
            ipAddress: request.ip,
            userAgent: request.headers['user-agent'] || '',
          });
        }
      }),
      catchError((error) => {
        // DENIED — log the rejection
        if (error instanceof ForbiddenException) {
          this.logService.logAuthorization({
            userId: user?.id,
            organizationId: user?.organizationId,
            apiKeyId: user?.apiKeyId,
            action: permissions?.[0] || `${request.method}:${request.route.path}`,
            resourceType: this.inferResourceType(request.route.path),
            resourceId: request.params?.id,
            outcome: 'DENIED',
            reason: error.message,
            ipAddress: request.ip,
            userAgent: request.headers['user-agent'] || '',
          });
        }
        throw error;
      }),
    );
  }

  private isStateChanging(method: string): boolean {
    return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  }

  private inferResourceType(path: string): string {
    if (path.includes('/tools')) return 'Tool';
    if (path.includes('/services')) return 'BackendService';
    if (path.includes('/privacy')) return 'PrivacyRule';
    if (path.includes('/members')) return 'Membership';
    if (path.includes('/api-keys')) return 'ApiKey';
    return 'Unknown';
  }
}
```

---

## 21. Testing Strategy — Authorization Edge Cases

### Test Categories

```typescript
// test/authorization/roles.guard.spec.ts

describe('RolesGuard', () => {
  // ─── Positive cases ───
  it('OWNER can access ADMIN-required endpoint', () => { ... });
  it('ADMIN can access MEMBER-required endpoint', () => { ... });
  it('MEMBER can access VIEWER-required endpoint', () => { ... });
  it('endpoint without @Roles() is open to all authenticated', () => { ... });

  // ─── Negative cases ───
  it('VIEWER cannot access MEMBER-required endpoint', () => { ... });
  it('MEMBER cannot access ADMIN-required endpoint', () => { ... });
  it('ADMIN cannot access OWNER-required endpoint', () => { ... });

  // ─── API key cases ───
  it('API key with tools:read can access read endpoint', () => { ... });
  it('API key without tools:publish cannot publish', () => { ... });
});

describe('OwnershipGuard', () => {
  it('MEMBER can update own tool', () => { ... });
  it('MEMBER cannot update another user tool', () => { ... });
  it('ADMIN can update any tool (bypass ownership)', () => { ... });
  it('OWNER can update any tool (bypass ownership)', () => { ... });
  it('non-existent resource returns 404 (not 403)', () => { ... });
});

describe('Authorization edge cases', () => {
  it('cannot demote last OWNER', () => { ... });
  it('cannot promote to OWNER (only transfer)', () => { ... });
  it('cannot change own role', () => { ... });
  it('ADMIN cannot remove OWNER', () => { ... });
  it('role change takes effect after token refresh', () => { ... });
  it('org suspension revokes all permissions', () => { ... });
  it('deleted user gets 401 (not 403)', () => { ... });

  // Cross-tenant
  it('user in Org A cannot access Org B resources', () => { ... });
  it('switching org changes effective role', () => { ... });
  it('API key in Org A cannot authenticate against Org B', () => { ... });
});
```

### Integration Test Example

```typescript
describe('Tool lifecycle authorization (integration)', () => {
  let ownerToken: string;
  let adminToken: string;
  let memberAToken: string;
  let memberBToken: string;
  let viewerToken: string;

  beforeAll(async () => {
    // Set up org with users at each role level
    // Member A and Member B are both MEMBER role
  });

  it('full lifecycle: create → edit → publish → execute → disable', async () => {
    // MEMBER A creates a tool
    const tool = await request(app).post('/admin/tools')
      .set('Authorization', `Bearer ${memberAToken}`)
      .send(toolPayload)
      .expect(201);

    // MEMBER A can edit own tool
    await request(app).patch(`/admin/tools/${tool.body.id}`)
      .set('Authorization', `Bearer ${memberAToken}`)
      .send({ description: 'updated' })
      .expect(200);

    // MEMBER B cannot edit Member A's tool
    await request(app).patch(`/admin/tools/${tool.body.id}`)
      .set('Authorization', `Bearer ${memberBToken}`)
      .send({ description: 'hijacked' })
      .expect(403);

    // ADMIN can edit any tool
    await request(app).patch(`/admin/tools/${tool.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ description: 'admin-updated' })
      .expect(200);

    // MEMBER A cannot publish (requires ADMIN)
    await request(app).post(`/admin/tools/${tool.body.id}/publish`)
      .set('Authorization', `Bearer ${memberAToken}`)
      .send({ version: 1, publishedBy: 'test' })
      .expect(403);

    // ADMIN can publish
    await request(app).post(`/admin/tools/${tool.body.id}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ version: 1, publishedBy: 'admin' })
      .expect(201);

    // VIEWER can execute published tool
    await request(app).post('/mcp')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ jsonrpc: '2.0', method: 'tools/call', params: { name: tool.body.name } })
      .expect(200);
  });
});
```

---

## 22. Security Threat Model — Authorization-Specific

### STRIDE Analysis

| Threat | Category | Attack | Mitigation |
|--------|----------|--------|------------|
| **Privilege escalation** | Elevation | MEMBER changes own role to ADMIN via API | Guard checks prevent self-role-change; role stored in Membership table, not client-controlled |
| **Broken access control** | Elevation | Modify JWT claims (role: OWNER) | RS256 signature prevents tampering; role is a signed claim |
| **IDOR** | Information Disclosure | Access `/admin/tools/<other-org-tool-id>` | Prisma tenant middleware filters by organizationId; returns 404 (not 403) |
| **Forced browsing** | Information Disclosure | Access admin endpoints without role | RolesGuard rejects before controller runs |
| **Mass assignment** | Tampering | POST body includes `role: OWNER` on self-update | DTO whitelist (class-validator) strips unrecognized fields |
| **Token scope confusion** | Elevation | Use MFA challenge token as access token | `type` claim discriminator; guard checks `type === 'access'` |
| **Stale role** | Elevation | Role demoted but access token still has old role | 15-min token expiry; role re-evaluated on each refresh from DB |
| **API key privilege escalation** | Elevation | API key tries to access OWNER-only endpoints | API key permissions capped at ADMIN level; OWNER actions require JWT |
| **Cross-tenant data access** | Elevation | Enumerate tool IDs from another org | 4-layer defense: guard → Prisma middleware → RLS → 404 response |

### Defense Summary

```
DESIGN RULE: 403 vs. 404

When a user requests a resource they don't own or can't see:
├─ Return 404 "Not Found" (NOT 403 "Forbidden")
├─ WHY: 403 confirms the resource EXISTS in another context
├─ An attacker can enumerate valid resource IDs via 403/404 difference
├─ 404 leaks nothing — the resource might not exist at all
└─ Exception: endpoints where the user KNOWS they should have access
              (e.g., /me/profile → 403 if account suspended)
```

---

## 23. Performance & Capacity

### Authorization Check Latency

| Check Type | Mechanism | Latency | Per Request? |
|-----------|-----------|---------|-------------|
| Role check | In-memory comparison | <0.01ms | ✅ Yes |
| Permission check | Pre-computed Set.has() | <0.01ms | ✅ Yes |
| Org override check | Redis cached (5-min TTL) | ~0.1ms | ✅ Yes |
| Ownership check | Prisma query (indexed) | ~1ms | Only on update/delete |
| CASL evaluation | In-memory rule engine | ~0.05ms | When used |
| Plan limit check | Prisma COUNT query | ~2ms | Only on create |
| Authorization log | Async (non-blocking) | 0ms (fire-and-forget) | On state changes |

### Total Authorization Overhead Per Request

```
Read endpoint (GET /admin/tools):
  AuthGuard:        ~0.2ms (JWT verify)
  RolesGuard:       ~0.01ms
  PermissionsGuard: ~0.01ms
  TOTAL:            ~0.22ms

Write endpoint (PATCH /admin/tools/:id):
  AuthGuard:        ~0.2ms
  RolesGuard:       ~0.01ms
  PermissionsGuard: ~0.01ms
  OwnershipGuard:   ~1ms (DB query)
  TOTAL:            ~1.22ms

Create endpoint (POST /admin/tools):
  AuthGuard:        ~0.2ms
  RolesGuard:       ~0.01ms
  PermissionsGuard: ~0.01ms
  PlanLimitGuard:   ~2ms (COUNT query)
  TOTAL:            ~2.22ms

At 10K requests/second: auth overhead = ~2-22 CPU-seconds
Single NestJS instance can handle this easily.
```

---

## 24. Migration from Current State

### Step-by-Step Migration

```
CURRENT: No authorization — every authenticated request has full access.

Phase 1: Add authorization module (dormant)                   [2 days]
├─ Install @casl/ability@6.7.2, @casl/prisma@1.5.0
├─ Create constants: roles, permissions, role-permissions
├─ Create guards: RolesGuard, PermissionsGuard, OwnershipGuard
├─ Create decorators: @Roles, @RequirePermissions, @CheckOwnership
├─ Create services: PermissionEvaluator, AbilityFactory
├─ DO NOT register as APP_GUARD yet

Phase 2: Annotate all endpoints (no enforcement yet)          [1 day]
├─ Add @Roles() + @RequirePermissions() to every controller method
├─ Add @CheckOwnership() where needed
├─ Add @SensitiveFields() for backend services
├─ Verify annotations match the permission matrix (code review)

Phase 3: Enable RolesGuard + PermissionsGuard                [1 day]
├─ Register as APP_GUARD in AuthorizationModule
├─ Guards now enforce but Module 3's AuthGuard sets role from JWT
├─ Since Module 3 isn't live yet, use development role mapping:
│   dev token "development-token" → OWNER role (existing behavior preserved)
├─ All existing functionality works unchanged

Phase 4: Wire to real JWT claims (when Module 3 ships)        [1 day]
├─ AuthGuard extracts role from JWT claims
├─ Remove development token → OWNER mapping
├─ Real RBAC enforcement begins

Phase 5: Add OwnershipGuard enforcement                       [1 day]
├─ Enable OwnershipGuard on annotated endpoints
├─ Requires createdBy field on McpTool (already exists)

Phase 6: Frontend permission gating                           [2 days]
├─ Add PermissionContext + usePermissions hook
├─ GET /me/permissions endpoint
├─ Gate sidebar, actions, forms based on role
├─ Hide/disable based on CASL rules

Phase 7: Enterprise features                                  [3 days]
├─ Custom role permissions (org-level overrides)
├─ Permission resolver with Redis cache
├─ Authorization audit logging
├─ Platform admin + impersonation

TOTAL: ~11 days
```

---

## 25. Execution Order

### Phase R1 — Core RBAC (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R1.1 | Install `@casl/ability@6.7.2`, `@casl/prisma@1.5.0` | 0.5h | — |
| R1.2 | Create `MemberRole` enum, `ROLE_HIERARCHY`, `hasMinimumRole()` | 1h | — |
| R1.3 | Create `Permission` enum (full catalog — 40+ permissions) | 2h | — |
| R1.4 | Create `ROLE_PERMISSIONS` mapping + `resolvePermissions()` + pre-computed sets | 2h | R1.2, R1.3 |
| R1.5 | Create `@Roles()` decorator | 0.5h | — |
| R1.6 | Create `@RequirePermissions()` decorator | 0.5h | — |
| R1.7 | Create `@CurrentUser()` decorator | 0.5h | — |
| R1.8 | Create `RolesGuard` | 2h | R1.2, R1.5 |
| R1.9 | Create `PermissionsGuard` (JWT + API Key dual path) | 3h | R1.4, R1.6 |
| R1.10 | Unit tests: RolesGuard (8 cases), PermissionsGuard (10 cases) | 3h | R1.8, R1.9 |

### Phase R2 — Ownership & Field Filtering (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R2.1 | Create `@CheckOwnership()` decorator + config interface | 1h | — |
| R2.2 | Create `OwnershipGuard` (fetch resource, compare owner, role bypass) | 3h | R2.1 |
| R2.3 | Create `@SensitiveFields()` decorator | 0.5h | — |
| R2.4 | Create `FieldFilterInterceptor` (strip fields by role) | 2h | R2.3 |
| R2.5 | Unit tests: OwnershipGuard (6 cases), FieldFilter (4 cases) | 2h | R2.2, R2.4 |

### Phase R3 — Annotate All Controllers (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R3.1 | Annotate `ToolsController` (8 endpoints) | 1.5h | R1.5, R1.6, R2.1 |
| R3.2 | Annotate `BackendServicesController` (4 endpoints) | 0.5h | R1.5, R1.6, R2.3 |
| R3.3 | Annotate `PrivacyController` (9 endpoints) | 1h | R1.5, R1.6 |
| R3.4 | Annotate `McpHttpController` (1 endpoint) | 0.5h | R1.6 |
| R3.5 | Annotate `ObservabilityController` (metrics endpoint) | 0.5h | R1.5 |
| R3.6 | Update `ToolsService.findAll()` for VIEWER filtering | 1h | R1.2 |
| R3.7 | Update `BackendServicesService.findAll()` for field redaction | 1h | R2.4 |
| R3.8 | Code review: verify every endpoint has correct annotations | 2h | R3.1-R3.7 |

### Phase R4 — Enable Enforcement (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R4.1 | Register `RolesGuard` + `PermissionsGuard` as `APP_GUARD` | 0.5h | R1.8, R1.9 |
| R4.2 | Development mode: map dev token to OWNER role (backward compat) | 1h | R4.1 |
| R4.3 | Integration tests: full endpoint permission matrix (20+ cases) | 4h | R4.1 |
| R4.4 | Enable `OwnershipGuard` on annotated endpoints | 0.5h | R2.2, R3.1 |
| R4.5 | Integration tests: ownership scenarios (8 cases) | 2h | R4.4 |

### Phase R5 — CASL & Frontend (Week 3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R5.1 | Create `AbilityFactory` (CASL rules per role) | 3h | R1.4 |
| R5.2 | Create `GET /me/permissions` endpoint | 1h | R5.1 |
| R5.3 | Install `@casl/ability` in frontend | 0.5h | — |
| R5.4 | Create `PermissionProvider` + `usePermissions` hook | 2h | R5.2 |
| R5.5 | Gate sidebar navigation items by role | 1h | R5.4 |
| R5.6 | Gate tool actions (Edit, Publish, Delete) by role + ownership | 2h | R5.4 |
| R5.7 | Gate pipeline, privacy, members tabs by role | 1h | R5.4 |
| R5.8 | Test: verify UI matches API permission matrix | 2h | R5.5-R5.7 |

### Phase R6 — Enterprise Features (Week 3-4)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R6.1 | Prisma migration: `CustomRolePermission`, `AuthorizationLog` tables | 1h | — |
| R6.2 | `PermissionResolverService` (role defaults + org overrides + Redis cache) | 4h | R6.1 |
| R6.3 | `RoleManagementService` (role change, ownership transfer, constraints) | 4h | R1.2 |
| R6.4 | `AuthorizationLogInterceptor` (log all allowed/denied decisions) | 3h | R6.1 |
| R6.5 | Platform admin flag + impersonation session | 4h | R6.3 |
| R6.6 | Admin UI: custom permission overrides per org | 3h | R6.2 |
| R6.7 | Admin UI: authorization audit log viewer | 2h | R6.4 |

### Phase R7 — Hardening (Week 4)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| R7.1 | Penetration testing: privilege escalation attempts (10 scenarios) | 4h | All |
| R7.2 | Verify 404 (not 403) for cross-tenant resource access | 1h | R2.2 |
| R7.3 | Verify role change takes effect within 15 min (token refresh) | 1h | Module 3 |
| R7.4 | Load test: permission check overhead at 10K req/s | 2h | R4.1 |
| R7.5 | Documentation: permission matrix for API consumers | 2h | All |

### Total Estimated Effort: ~82 hours (~10 working days, ~2.5 weeks with buffer)

---

## Libraries & Dependencies Summary

| Package | Version | Purpose | Why This One |
|---------|---------|---------|-------------|
| `@casl/ability` | `^6.7.2` | Isomorphic authorization rules engine | Works on backend + frontend, TypeScript-first, 4M+ weekly downloads |
| `@casl/prisma` | `^1.5.0` | CASL → Prisma condition adapter | Converts CASL conditions to Prisma `where` clauses |
| `@casl/react` | `^4.0.0` | React `<Can>` component (optional) | Declarative permission gating in JSX |
| No new backend deps | — | Guards, decorators, interceptors are pure NestJS | No runtime dependencies beyond CASL |

---

> **Dependencies**: Module 3 (Session & Token) must provide `request.user` with `role`, `organizationId`, and `id` fields. Until Module 3 ships, a development-mode mapping (bearer "development-token" → OWNER role) preserves backward compatibility.

> **Next Steps**: Review this plan alongside Modules 1-3, then begin with Phase R1 (Core RBAC constants + guards). The authorization module can be developed in parallel with Module 3 since guards operate on `request.user` — which can be populated by either the current `RequestTokenGuard` (dev mode) or the future `AuthGuard` (production).
