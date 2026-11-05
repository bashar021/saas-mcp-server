# Implemented company MCP server capabilities

This inventory reflects the current internal-use product boundary. Use the owning plans in [modules.md](modules.md) for design details.

## Core service

- NestJS API with an MCP Streamable HTTP endpoint.
- Backend connection registry with constrained HTTP execution.
- Versioned tool definitions, publish/disable/rollback flows, tool access policies, and privacy transformations.
- PostgreSQL persistence with Prisma migrations, transaction-scoped workspace context, and row-level policies.

## Company access and safety

- Password and OAuth authentication, MFA, session rotation/revocation, API keys, organization memberships, and RBAC.
- Workspace-scoped audit, privacy requests, security policy, file quarantine, and outbound webhook delivery.
- Operator access gated by active user, MFA-verified session, and explicit operator provisioning.

## Operations

- Health/readiness checks, request metrics, structured logs, tracing, background jobs, and deployment tooling.
- Internal console for tools, backend connections, audit, and service health.

## Scope

The server and operator console provide internal MCP access, company identity, workspace authorization, audit, and operations. Database changes use forward migrations and preserve applied migration history.
