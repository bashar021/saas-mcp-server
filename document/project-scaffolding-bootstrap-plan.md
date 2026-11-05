# Company MCP development and deployment foundation

## Purpose

Keep development, deployment, and recovery for the internal MCP service reproducible. The repository includes a NestJS/TypeScript backend, React operator console, PostgreSQL, optional Redis-backed jobs, and local observability services.

## Existing foundation

- `compose.yaml` runs the local service stack with persistent PostgreSQL data.
- `.env.example` files document runtime configuration without storing real credentials.
- Health endpoints report application and dependency readiness.
- Prisma migrations evolve the database forward; existing migration history is immutable.
- Monitoring configuration provides local metrics and dashboards.

## Operational requirements

1. Validate configuration before the API listens; keep production secrets in the company secret store.
2. Use a restricted application database identity and a separate migration identity.
3. Set TLS, explicit origins and trusted hosts, durable signing keys, backups, and recovery procedures for production.
4. Keep container health checks, graceful shutdown, and persistent volumes enabled.
5. Run dependency installation from committed lockfiles and perform schema migrations as a controlled deployment step.
6. Rehearse backup restoration before relying on production data.

## Open deployment decisions

Choose the company's hosting environment, production sizing, recovery objectives, secret manager, and identity-provider configuration before rollout. Document the selected values in the deployment runbook without committing secrets.
