# Redis operations

## Purpose

Redis is optional infrastructure for durable background jobs and short-lived coordination. PostgreSQL remains the source of truth for users, sessions, tools, audit records, and job receipts.

## Runtime requirements

- Keep Redis private to the application network and require authentication.
- Use TLS for production connections.
- Set explicit connection and command timeouts; recover from reconnects without blocking API startup when jobs are disabled.
- Use bounded job payloads and idempotency keys. Store sensitive payloads encrypted before enqueueing.
- Handle graceful worker shutdown and retries without duplicate external effects.

## Operations

Monitor connection errors, queue depth and age, retry counts, failed jobs, and memory. Define alert thresholds from deployment baselines. Keep backup/restore and credential rotation procedures alongside the deployment runbook.
