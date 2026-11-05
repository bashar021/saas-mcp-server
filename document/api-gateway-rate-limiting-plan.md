# API boundary and request limits

## Purpose

Protect the internal MCP API and upstream services with clear routing, bounded requests, and rate limits that match the operation being performed.

## Request boundary

- Expose the versioned API and `/mcp` endpoint through the approved TLS terminator or reverse proxy.
- Trust forwarded headers only from the configured proxy depth; reject unexpected hosts and origins.
- Validate authentication and authorization before workspace-scoped work.
- Apply CORS only to configured operator-console origins; browser credentials use CSRF protections.
- Validate request schemas and cap body size, header size, and request duration.

## Rate limits

- Keep strict per-IP limits on login, registration, password reset, MFA, OAuth callbacks, and SAML assertion endpoints.
- Apply authenticated per-user/workspace limits to tool invocation and expensive list/export operations.
- Bound upstream connection time, response size, concurrency, and retry count for each backend.
- Return a consistent `429` response with `Retry-After`; emit metrics by route and limit class without logging secrets.

## MCP transport

Enforce protocol version and session rules, cap message size and concurrent requests, and propagate cancellation to upstream requests. Authenticate each tool call and evaluate tool policy before execution.

## Operations

Monitor request rate, throttled requests, latency, error rate, active connections, and upstream timeouts. Tune thresholds from observed company workloads and document proxy, gateway, and application limits together.
