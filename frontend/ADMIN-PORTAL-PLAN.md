# Internal MCP Operator Console

## Purpose

Provide company operators with a small, auditable interface for the MCP server.

## Operator tasks

1. Check MCP, database, and optional Redis readiness.
2. Review registered tools and their publication state.
3. Inspect configured backend connections without exposing credential values.
4. Review privileged actions from the signed-in operator's audit trail.
5. Follow the API reference for authorized tool and connection changes.

## Access and data safety

- Require an active internal operator account and an MFA-verified session.
- Use existing RBAC-protected API routes for tool and backend data.
- Never return backend credential references or secret values in the UI.
- Record operator-level overview reads and privileged actions in the audit trail.
- Display current health data without implying that the console performs recovery.

## Current implementation

The console includes Overview, MCP tools, Backend connections, Audit log, and System health. Tool and backend lists are read-only. Create, update, publish, and disable operations remain on the authenticated API until the company wants dedicated UI workflows.
