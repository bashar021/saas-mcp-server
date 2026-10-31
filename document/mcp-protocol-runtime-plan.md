# MCPRT — MCP Protocol Runtime

**Status:** In progress (2026-10-31). Sessionless Streamable HTTP endpoint and authenticated published-tool dispatch exist using the official split MCP packages. Protocol conformance, full isolated end-to-end HTTP tests, and deployed lifecycle verification remain open.

## Backend implementation update — 2026-11-01

- B22.11 host checks now use configured `ALLOWED_HOSTS` plus the JWT issuer hostname; Origin checks use the configured CORS origin list. The endpoint remains stateless on the official Node Streamable HTTP transport, and each request closes the server and cancels upstream work when the client disconnects.
- B22.12 now writes reason-code-only high-severity audit records for denied system principals, missing role/API-key execution grants, and unpublished tools. Successful/failed executions retain existing sanitized audit coverage.
- B22.11 now closes the per-request MCP server in a `finally` block even when published-tool loading or tool registration fails; client disconnect cancellation remains attached for in-flight tool execution.
- B22.12 now audits execution-snapshot mismatch failures through the same safe failure path as other tool invocation failures.
- Protocol conformance/HTTP integration behavior and two-tenant live RLS evidence remain unverified; keep B22.11 and B22.12 In progress until those acceptance checks are recorded.
**Owner:** MCPRT. **Prerequisites:** TOOL, BACK, PII, AUTH, RBAC. **Scope:** expose the tenant-authorized published tool catalog and execute calls through BACK and PII.

## Design boundaries

### Repository package decision — verified 2026-10-31

The backend uses the official split TypeScript packages, not the monolithic `@modelcontextprotocol/sdk` package:

- `@modelcontextprotocol/server` `^2.4.0` supplies `McpServer` and `fromJsonSchema` in `backend/src/mcp/mcp.controller.ts`.
- `@modelcontextprotocol/node` `^2.1.2` supplies Node transport support imported by that controller.
- `@modelcontextprotocol/express` `^2.0.2` is installed in `backend/package.json` but currently has no direct source import.
- `@modelcontextprotocol/sdk` is not a dependency in `backend/package.json` or `backend/package-lock.json` and is not directly used by the application.

Keep using the split packages already locked by the backend. Add the monolithic SDK only if a reviewed MCP runtime change needs an API that these packages do not expose; avoid installing overlapping package families without a compatibility reason. The installed server package currently exposes the protocol server API used by this implementation. Recheck package compatibility when updating these dependencies.

Keep request handling stateless unless protocol session requirements force bounded server-side state. Do not let tool definitions select arbitrary URLs, headers, credentials, or executable code.

## Execution flow

1. Authenticate caller and resolve tenant/principal; fail closed on missing or invalid identity.
2. Negotiate protocol and validate JSON-RPC envelope, method, request size, content type, and session headers.
3. `tools/list` loads only the caller-authorized active publication set, applies policy before pagination, and emits input schemas and truthful capabilities.
4. `tools/call` reloads active publication at call time, checks tenant and permission, validates arguments, applies input privacy controls, and delegates only approved mappings to BACK.
5. Validate upstream response, apply response schema and output allowlist/redaction, then return MCP content with safe errors. Do not return upstream secrets or stack traces.
6. Record invocation outcome, latency, actor, tenant, tool/version, and correlation ID through durable audit; ensure policy/audit semantics are defined for failures.
7. Handle cancellation, timeouts, backpressure, bounded concurrency, stale publication races, and graceful shutdown.

## Acceptance gates

- SDK conformance tests cover initialize/capabilities/list/call/errors/content negotiation/session behavior and protocol version compatibility.
- Every list and call is authorized for tenant and principal; publication disable/replacement is effective at invocation time.
- Invalid arguments never reach upstream; privacy filtering occurs before response data is returned or logged.
- Cancellation and timeout terminate upstream work and release resources; concurrent load is bounded.
- No backend URL/auth material is exposed in tool metadata or MCP errors.
- Integration tests use a controlled test backend and verify full trace: authenticated call → authorization → validation → privacy → execution → output filtering → audit.

## Operational limits and exclusions

Metrics avoid high-cardinality tenant/user labels; detailed identity belongs in access-controlled logs/audit. Set body, schema, timeout, concurrency, and rate limits from measured workload policy. Does not implement tool authoring UI, upstream registry CRUD, or per-tenant process orchestration.
