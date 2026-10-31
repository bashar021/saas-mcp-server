# MCPRT — MCP Protocol Runtime

**Status:** In progress (2026-10-31). Official SDK v2 sessionless Streamable HTTP endpoint and authenticated published-tool dispatch exist; SDK conformance, full isolated end-to-end HTTP tests, and deployed lifecycle verification remain open.
**Owner:** MCPRT. **Prerequisites:** TOOL, BACK, PII, AUTH, RBAC. **Scope:** expose the tenant-authorized published tool catalog and execute calls through BACK and PII.

## Design boundaries

Use the official MCP SDK and protocol-compatible Streamable HTTP transport. Pin a reviewed SDK version when SCAF establishes package management; do not invent APIs before validating that version’s documentation. Keep request handling stateless unless protocol session requirements force bounded server-side state. Do not let tool definitions select arbitrary URLs, headers, credentials, or executable code.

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
