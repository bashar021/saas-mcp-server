# Stage 4 — Redis, durable jobs, and email operations

This runbook covers backend infrastructure only. The backend uses PostgreSQL as the authoritative outbox and BullMQ/Redis as the worker transport. If Redis is lost, pending or stale-enqueued outbox rows can be dispatched again. Email payloads are AES-256-GCM encrypted in PostgreSQL and contain one-time tokens.

## Configuration

- Keep `JOBS_ENABLED=false` until Redis and the outbox migration are available. Enabling it requires `REDIS_URL`; startup connects and pings Redis before accepting work.
- Production requires a TLS authenticated `rediss://` endpoint. `backend/compose.redis.yaml` is a local/private-network Redis 7.4 deployment with AOF every second, periodic RDB snapshots, a persistent volume, a 512 MiB cap, and `noeviction`. It does not provide TLS or HA and is not the production Redis target.
- The Compose file expects the private Docker network `mcp_backend_internal` to exist: create it before starting Redis, and attach the backend container to that network. Set `REDIS_PASSWORD` through an uncommitted environment or secret store. Do not expose Redis to a public host port.
- Production requires `JOBS_ENABLED=true`, `EMAIL_ENABLED=true`, `EMAIL_SMTP_URL=smtps://...`, a verified `EMAIL_FROM`, and a random 32-byte `EMAIL_PAYLOAD_ENCRYPTION_KEY` from the secret store. Do not commit provider credentials or encryption keys.
- For key rotation, set the new current encryption key and keep the previous key in `EMAIL_PAYLOAD_ENCRYPTION_KEY_PREVIOUS` until all pending email outbox rows encrypted with it have completed. Then remove the previous key.

## Outbox and retry behavior

- Write the domain mutation and its outbox event in the same Prisma transaction. Events carry a type and schema version; the worker resolves tenant and actor from canonical organization and membership rows before installing job context.
- Queue jobs use the outbox UUID as their stable BullMQ job ID. Receipts are unique by outbox ID and consumer. The worker retries with exponential backoff, retains failed BullMQ jobs, and marks exhausted events `DEAD` in PostgreSQL. Operators should inspect these rows before replaying; never edit encrypted payloads by hand.
- A crash after an SMTP server accepts a message but before PostgreSQL records completion can cause a duplicate delivery. A stable `Message-ID` is sent, but SMTP does not guarantee idempotency. Provider-specific idempotency and delivery/bounce webhooks remain deployment/provider work.
- Shutdown stops polling, closes the worker, then closes the queue. Readiness fails when jobs are enabled but Redis cannot be reached. The cache layer is fail-closed; callers must not treat Redis as a source of durable business state.

## Backup and restore

- Keep Redis `noeviction`; queue data must never share an evicting cache instance. Monitor memory, persistence status, rejected writes, queue depth, retry/dead-letter counts, and worker latency. Redis command duration/errors are exposed through the backend Prometheus registry.
- Persist the Redis data volume and PostgreSQL backups independently. PostgreSQL contains the authoritative outbox and consumer receipts; restore it before or alongside Redis. After restore, workers reconcile stale outbox entries and may replay incomplete operations.
- Before a Redis restore, stop workers and preserve the failed data directory. Restore an AOF/RDB snapshot into an isolated Redis instance, validate `PING`, persistence status and queue state, then reconnect workers. Never restore a cache snapshot over a durable queue deployment.
- Run and record a Redis restart, disk-full/noeviction, Redis data-loss recovery, provider outage, retry/dead-letter, and graceful-shutdown drill before production sign-off. These drills were not executable in this workspace because Docker is unavailable and production Redis/SMTP credentials are not configured.

## Auth email scope

Verification, password-reset, magic-link and invitation tokens are placed in encrypted outbox payloads within the same transaction as their hashed token records. Tokens are no longer logged or returned from invitation creation. Templates are backend-owned plain text/HTML. The frontend remains responsible for presenting a verification/reset/invitation action to a user; this backend sends the one-time token content without adding frontend routes.
