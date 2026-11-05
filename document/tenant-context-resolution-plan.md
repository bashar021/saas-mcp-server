# Workspace context resolution

## Sources of context

Resolve workspace context only from a verified access token, API key, active membership, or trusted background-job envelope. Never trust a raw organization ID from request input as authorization.

## HTTP request flow

1. Validate token signature, issuer, audience, expiry, and session state.
2. Resolve the user's active membership and confirm workspace status.
3. Attach the verified user/workspace/role to request context.
4. Establish transaction-local PostgreSQL RLS context before workspace data access.
5. Apply route permissions and resource ownership checks.

## Background work

Load the durable event, verify organization status and actor membership, then construct a scoped job context. Persisted event ID is the correlation and idempotency key.

## Failure behavior

Missing, malformed, inactive, or mismatched context fails closed. Keep cross-workspace identity selection separate and narrow. Audit access denials without leaking whether an out-of-scope resource exists.
