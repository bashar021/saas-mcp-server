# Internal service observability

## Signals

- **Metrics:** request rate, latency percentiles, errors, MCP tool outcomes, upstream timeouts, job backlog, database pool use, and process health.
- **Logs:** structured request and job records with correlation IDs, actor/workspace IDs where appropriate, and redaction of secrets and sensitive payloads.
- **Traces:** HTTP, database, queue, and upstream spans with sampling that avoids capturing request bodies or credentials.

## Dashboards and alerts

Show API readiness, MCP invocation health, backend dependency health, queue age/depth, database saturation, and storage trends. Set alert thresholds from measured company baselines and declared service objectives.

Alert on sustained error increases, failed readiness, exhausted database pools, stuck jobs, elevated upstream timeouts, and audit delivery failures. Route alerts to the internal on-call process.

## Data protection

Limit metric labels to bounded values; never label by raw user input. Redact tokens, authorization headers, personal data, and full tool payloads from logs and traces. Restrict observability access and define retention with company policy.
