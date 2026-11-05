# Background jobs and durable event delivery

## Purpose

Run internal side effects reliably without holding MCP or API requests open. The PostgreSQL outbox is the durable source of work; Redis/BullMQ provides queue execution when enabled.

## Current work

- Email delivery, outbound webhook delivery, workspace provisioning, and cleanup tasks.
- Retryable handlers use persisted outbox IDs for idempotency and correlation.
- Job context is reconstructed from the stored event, then organization status and actor membership are rechecked before scoped work.
- Failed events are retained for operator inspection and controlled replay.

## Handler requirements

1. Validate event type, schema version, organization scope, and payload before execution.
2. Make side effects idempotent using the outbox event ID or a stable delivery key.
3. Use bounded retries with backoff for transient errors; stop retrying permanent failures.
4. Apply network timeouts, payload bounds, and destination controls to outbound requests.
5. Close queue and database connections during graceful shutdown.
6. Record queue depth, age, attempts, completion latency, and terminal failures.

## Reliability checks

Exercise duplicate delivery, worker restart, poison events, dependency outages, and graceful shutdown. Preserve failed events and audit operator replay or discard actions.
