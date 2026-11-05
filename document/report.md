# Project direction review

## Target

Build and operate an MCP server for internal company tools, with company-managed accounts and operator access.

## Retained architecture

The MCP runtime, backend registry, tool lifecycle, auth, MFA, RBAC, audit, privacy processing, outbound webhooks, database isolation, health, and observability directly support this target. The organization record is retained as an internal workspace boundary; removing it would require replacing row-level security and every workspace-scoped authorization path.

## Architecture direction

The runtime and schema now focus on internal MCP access, identity, workspace authorization, audit, and operations. Historical migration files remain immutable; the forward migration brings existing databases to the current internal schema.

## Current operator experience

The frontend is now a company console for service health, backend connections, tools, and the operator's own audit trail. Tool and backend lists are read-only in the console; authorized changes remain available through the API.

See [modules.md](modules.md) for the kept plans and [implementation-complete.md](implementation-complete.md) for the current capability inventory.
