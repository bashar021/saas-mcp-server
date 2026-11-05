# Optional Redis operations

## Role

Redis supports transient caching, distributed throttling, and BullMQ-backed background work. PostgreSQL remains the durable source for application records and the outbox.

## Reliability rules

- Give queues and cache separate clients so subscriber or worker modes do not block ordinary commands.
- Namespace keys and set TTLs; never cache authorization decisions beyond their safe validity window.
- Bound memory, queue concurrency, payload size, retry count, and connection timeouts.
- Decide per feature whether Redis failure should fail closed or fall back to a safe database/in-memory path.
- Reconcile durable outbox rows after Redis restart; do not rely on queue state as the only copy of work.
- Drain workers and close clients on graceful shutdown.

## Monitoring

Track memory, evictions, connection count, command latency, queue depth/age, retries, and failed jobs. Test Redis restart and dependency outage behavior before production rollout.
