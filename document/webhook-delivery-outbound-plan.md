# Internal event webhooks

## Purpose

Allow approved internal integrations to receive workspace events from the MCP server.

## Current implementation

- Workspace-scoped endpoint registration and event subscriptions.
- HMAC signing secrets encrypted at rest and rotated with a bounded overlap period.
- Durable outbox and delivery records with retries, timeouts, bounded response bodies, and disable-after-repeated-failure behavior.
- Operator controls to inspect, replay, test, enable, disable, and rotate secrets through the API.

## Security requirements

- Validate destination URLs and revalidate DNS/IP at delivery time to mitigate SSRF.
- Never expose signing secrets after their one-time setup/rotation response.
- Keep event payloads PII-minimal and apply the workspace scope to every query.
- Bound request, response, retry, and delivery concurrency; record outcomes in audit history.
