# Company MCP Server: architecture and plan index

**Direction:** one internal company service, deployed and operated for company use.

## Product boundary

The system connects internal backend services to an MCP-compatible client through a controlled tool registry. It provides company identity, authorization, data protection, audit, and operations.

An organization row represents a company workspace and is the boundary used by permissions and PostgreSQL row-level security.

## Keep and build on

| Capability | Current implementation / owning plan |
|---|---|
| MCP protocol and tool execution | [MCP runtime](mcp-protocol-runtime-plan.md), [tool registry](tool-registry-publishing-plan.md) |
| Upstream service connections | [Backend service registry](backend-service-registry-proxy-plan.md) |
| Company identities, login, sessions, MFA, API keys | [Authentication methods](authentication-methods-plan.md), [session architecture](session-token-architecture-plan.md) |
| Role permissions and workspace isolation | [Workspace isolation](workspace-isolation-plan.md), [RBAC](rbac-authorization-plan.md), [tenant context](tenant-context-resolution-plan.md), [data isolation](data-isolation-architecture-plan.md), [RLS](rls-automated-query-scoping-plan.md) |
| Privacy rules, audit history, and internal webhooks | [Privacy protection](privacy-pii-protection-plan.md), [audit trail](audit-log-activity-trail-plan.md), [outbound webhooks](webhook-delivery-outbound-plan.md) |
| Jobs, email, storage, search, and settings | [Background jobs](background-job-infrastructure-plan.md), [email](email-notification-system-plan.md), [assets](file-storage-asset-management-plan.md), [search](search-filtering-plan.md), [settings](settings-profile-management-plan.md) |
| Secure deployment and operations | [PostgreSQL](postgresql-17-standardization-plan.md), [database operations](database-operations-plan.md), [deployment pipeline](devops-deployment-pipeline-plan.md), [observability](observability-stack-plan.md), [security hardening](security-hardening-plan.md) |

## Operator console

The console supports internal operators managing MCP tools, backend connections, audit history, and service health. See [the internal console brief](../frontend/ADMIN-PORTAL-PLAN.md).

## Engineering constraints

- Keep tool invocation bounded with validated schemas, controlled upstream destinations, timeouts, request/response size limits, and privacy processing.
- Keep user authorization in RBAC and every workspace-scoped query inside the verified transaction context.
- Keep operator actions auditable and MFA-protected.
- Keep traffic protection at the gateway and upstream boundaries; usage counters support internal operations and delivery safety.
- Preserve append-only migration history. Schema cleanup happens through forward migrations, never by rewriting applied migrations.
