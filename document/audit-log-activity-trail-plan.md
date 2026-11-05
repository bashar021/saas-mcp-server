# Company audit trail

## Purpose

Provide a durable, workspace-scoped record of security and configuration changes affecting the internal MCP service.

## Events to capture

- Authentication, MFA, recovery, API-key, and session changes.
- Workspace membership, invitation, role, and operator access changes.
- Backend connection, MCP tool, privacy policy, and webhook configuration changes.
- Tool invocation outcomes and security-relevant denials where policy requires them.
- Administrative export, deletion, and retention actions.

## Event contract

Record workspace, actor ID/type, event type, category, severity, resource type/ID, timestamp, correlation ID, and bounded metadata. Do not store credentials, tokens, or unredacted sensitive payloads. Write audit events in the same transaction as the change when possible.

## Access and retention

Scope reads to the authenticated workspace and require explicit audit-read permission. Restrict operator-wide views to provisioned operators and audit their use. Keep the log append-only at the application level; define retention and export handling with the company's records policy.

## Reliability

Alert on failed audit persistence for critical security changes. Preserve correlation IDs across HTTP and background work. Monitor event volume, write failures, read latency, and retention jobs.
