# SCAF — Project Scaffolding and Bootstrap

**Status:** Planned; greenfield. No code, dependency, infrastructure, or runtime capability is assumed to exist.
**Owner:** SCAF. **Prerequisites:** none. **Consumers:** every module.
**Scope:** establish a reproducible, secure development and deployment foundation for the MCP SaaS repository. This is a shared service deployment; per-tenant process provisioning is not implied.

## Goals and boundaries

Create the repository layout, package manifests and lockfile, NestJS/TypeScript build, configuration validation, local PostgreSQL/Redis/observability compose foundation, health endpoints, environment template, CI checks, and operator documentation. SCAF owns bootstrap and cross-cutting conventions. PG owns PostgreSQL version/schema policy; DB owns backup/restore and operations; CI owns delivery pipelines; OBS owns metrics/logging/tracing details. Do not duplicate their detailed designs here.

No secrets in source, committed `.env`, images, logs, or examples. `.env.example` contains names, safe placeholder values, and descriptions only. Pin supported runtime and dependency ranges; commit the lockfile. Containers run non-root where supported, use health checks, bounded resources, named persistent volumes, and least-privilege networks. Developer startup is repeatable and does not silently erase volumes.

## Build sequence

1. Record supported Node, package manager, OS, service ports, local prerequisites, and deployment assumptions; mark unknown production targets as open decisions.
2. Establish the directory convention, package manifest, lockfile, TypeScript compiler settings, lint/format scripts, and NestJS entrypoint.
3. Add validated environment loading with separate development/test/production requirements; fail fast on malformed or missing required values and never log secrets.
4. Add Docker/Compose services only for dependencies whose owners require them; define health/readiness checks, persistence, service DNS, safe startup ordering, and graceful shutdown.
5. Add liveness/readiness contract, structured request correlation, baseline security headers, and documented local URLs.
6. Add CI for clean install, formatting/lint, typecheck/build, unit/integration tests, Prisma validation/migration checks when schema exists, and secret/dependency scanning.
7. Document clean clone setup, startup, migrations, test commands, troubleshooting, backup/restore entry points, and teardown that preserves data by default.

## Acceptance and recovery gates

- A clean checkout can install from lockfile and start the documented development stack without relying on ignored local files.
- Invalid configuration fails before listening; no default production secret or permissive auth bypass exists.
- Dependency health and application readiness report accurately; shutdown closes listeners and database connections.
- CI reproduces local required checks from a clean checkout; migrations are not run destructively on developer data.
- Compose volumes persist across restart; documented backup/restore rehearsal proves recoverability before production deployment.
- Every service has explicit port, health check, resource/security settings, and owner. No broad host port exposure beyond documented local needs.

## Explicit exclusions and open decisions

Does not implement authentication, tenant isolation, business schemas, MCP tools, billing, or per-tenant server orchestration. Choose hosting platform, production sizing, RPO/RTO/SLO, secret manager, and domain/issuer values before production rollout.
