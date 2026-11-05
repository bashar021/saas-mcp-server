# Company MCP security hardening

## Identity and access

- Require invite-only account creation and verified company identity.
- Enforce MFA for operators, strong session controls, scoped API keys, and role checks on every protected route.
- Keep operator provisioning separate from workspace membership and audit its use.

## MCP and upstream execution

- Validate tool input against registered schemas and enforce authorization before execution.
- Restrict upstream destinations to approved service records; defend against SSRF, redirects, DNS rebinding, and private address bypasses.
- Set request/response size limits, timeouts, concurrency bounds, and cancellation propagation.
- Redact sensitive fields before logging or returning data; apply configured privacy policies.

## Web and data boundaries

- Use TLS, explicit CORS origins, trusted proxy depth, secure headers, CSRF protection for cookie-authenticated mutations, and bounded request bodies.
- Keep secrets in the company secret store and rotate credentials on compromise or staff change.
- Use PostgreSQL workspace RLS and scoped transactions; separate runtime and migration roles.
- Encrypt sensitive stored credentials and protect backups and exports.

## Operational response

Audit authentication, authorization, configuration, and operator changes. Monitor abuse, dependency failures, and unexpected access patterns. Maintain incident response, credential revocation, backup restoration, and dependency update procedures.
