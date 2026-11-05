# Workspace role-based authorization

## Model

Every authenticated request has a verified user, active workspace membership, role, and (for API keys) a bounded scope set. The permission guard checks required permissions; owning services still verify resource ownership and workspace scope.

| Role | Intended access |
|---|---|
| OWNER | Full workspace administration, membership and credential management |
| ADMIN | Day-to-day configuration and team administration within granted policy |
| MEMBER | Use approved MCP tools and view permitted workspace resources |
| VIEWER | Read-only access where exposed |

## Enforcement rules

1. Require authentication and active membership for protected routes.
2. Require explicit permissions on each operation; do not infer permission from UI visibility.
3. Intersect API-key scopes with the user's membership permissions.
4. Bind resource queries to the verified workspace context and return not-found for out-of-scope resources.
5. Keep operator access separately provisioned, MFA-protected, and audited.
6. Log authorization denials without exposing secrets or sensitive payloads.

The canonical permission vocabulary and role grants live in `backend/src/rbac/permissions.ts`. Update route coverage and authorization tests with every permission change.
