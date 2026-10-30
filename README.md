# MCP SaaS backend

This repository is being rebuilt from the module plans. No previous MCP, database schema, authentication, monitoring, or agentic-AI implementation is assumed to exist. Carrum integration is out of scope.

## Backend starter

Requirements for container use: Docker Engine and Docker Compose. For running the API directly, Node.js 22 or later and npm are required.

The single project container runs PostgreSQL 17 and the NestJS API. The API listens on `127.0.0.1:4100`; PostgreSQL is exposed only on `127.0.0.1:4008`. `GET /health/live` checks the API process and `GET /health/ready` checks both the API and database. Responses include baseline security headers plus matching `x-request-id` and `x-correlation-id` headers. Non-health REST controllers use the `/api/v1` prefix. In non-production environments, Swagger is available at `http://localhost:4100/docs`.

## Local PostgreSQL

Create the local environment file and set a private password, then build and start the one container:

```sh
cp backend/.env.example backend/.env
docker compose --env-file backend/.env up --build -d
```

View logs and stop the container:

```sh
docker compose logs -f mcp
docker compose --env-file backend/.env down
```

PostgreSQL data persists in the named `mcp_postgres_data` volume. `down` preserves it; do not use `docker compose down -v` unless you intentionally want to permanently delete local database data. Do not commit `.env` or database volume contents.

The container uses separate database identities: `POSTGRES_USER` owns migrations while the API connects through the restricted `APP_DATABASE_USER`. Keep both passwords private and URL-safe for this local Compose setup.

## Backend deployment image

`docker/backend.Dockerfile` builds the backend-only runtime image used by CI. The workflow labels it with the source commit SHA, saves it as `backend-image-<sha>`, and verifies its SHA-256 checksum. On pushes to `main`, CI also publishes it to GitHub Container Registry (GHCR) and records the immutable digest in `backend-image.ref`. The image health check calls `/health/ready`. GitHub retains the archive for 90 days; GHCR digest references are the preferred deploy/restore reference.

The image has separate commands for the deployment phases. Run `docker run --rm -e DATABASE_MIGRATION_URL="$DATABASE_MIGRATION_URL" mcp-backend:<sha> migrate` as a one-shot migration job, with `DATABASE_MIGRATION_URL` pointing to the dedicated migration role. The checked-in Compose deployment at `docker/backend-deploy.compose.yaml` and `docker/deploy-backend.sh` encode the full sequence: pull by digest, migrate in a separate container using `BACKEND_MIGRATION_ENV_FILE`, replace the API container, wait for `/health/ready`, and restore the previous digest if the gate fails. Set `BACKEND_RUNTIME_ENV_FILE` to an env file containing the application `DATABASE_URL` and runtime configuration; keep the migrator URL in its separate file so it is never passed to the API container. Run `BACKEND_RUNTIME_ENV_FILE=/etc/mcp/backend.env BACKEND_MIGRATION_ENV_FILE=/etc/mcp/migrator.env docker/deploy-backend.sh "$(cat backend-image.ref)"` on a Docker Compose host that can reach the database and GHCR. A failed rollout leaves the migrated schema in place, so use backward-compatible expand/contract migrations.

For an isolated Compose staging database, copy `docker/staging.env.example` to the ignored `docker/staging.env`, generate unique passwords, and create separate `docker/staging.runtime.env` and `docker/staging.migrator.env` files. Restrict all three files to the deployment account (`chmod 600`). Then start the database with `docker compose --project-name mcp-staging --project-directory "$PWD" --env-file docker/staging.env -f docker/staging.compose.yaml up -d db`. Authenticate to GHCR with an account or token that can read the backend package, then deploy by digest:

```sh
BACKEND_RUNTIME_ENV_FILE=docker/staging.runtime.env \
BACKEND_MIGRATION_ENV_FILE=docker/staging.migrator.env \
BACKEND_DEPLOY_COMPOSE_FILE=docker/staging.compose.yaml \
BACKEND_DEPLOY_PROJECT_NAME=mcp-staging \
BACKEND_DEPLOY_ENV_FILE=docker/staging.env \
docker/deploy-backend.sh "$IMAGE_REF"
```

The staging PostgreSQL 17 image installs and preloads pgAudit, logs DDL/ROLE changes, and bounds container logs to five 10 MB files. The initializer provisions `mcp_migrator`, `mcp_app`, `mcp_reporting`, and a dormant `mcp_breakglass_login` plus a NOLOGIN/BYPASSRLS break-glass group. Every login is non-superuser and NOBYPASSRLS; `mcp_app` owns no tables. Runtime DML excludes `_prisma_migrations`; reporting and break-glass have no table grants until reviewed tenant-safe views and an audited incident procedure exist. The break-glass login is not a member of its elevated group. Run `docker compose --project-name mcp-staging --project-directory "$PWD" --env-file docker/staging.env -f docker/staging.compose.yaml --profile admin run --rm db-role-reconcile` to reconcile and verify these invariants after migrations. That one-off job invokes the same `docker/provision-db-roles.sh` wrapper used in deployments. It accepts either `DATABASE_ADMIN_URL` or libpq's `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` variables; the staging Compose environment injects secrets from the ignored, owner-only `docker/staging.env`. Password-bearing role reconciliation suppresses statement/audit logging for that session; role grants/revokes run separately and are recorded by pgAudit. Production must keep all credentials in its deployment secret store and use the pgAudit-enabled database configuration from B00.11. A break-glass incident must have an approved incident ID and approver; `docker/breakglass-access.sh activate` requires pgAudit ROLE logging and an expiry no more than two hours away, grants temporary table access and records the incident in the role comment. Immediately run `docker/breakglass-access.sh deactivate` after use; it revokes the group membership and grants and terminates active break-glass sessions. Expiration prevents new logins but does not end existing sessions. The PostgreSQL volume persists across `docker compose down`; do not use `down -v` unless you intend to delete staging data.
The production role-provisioning entry point is [.github/workflows/provision-production-db-roles.yml](.github/workflows/provision-production-db-roles.yml). It is manual, requires the protected GitHub `production` Environment, runs on a self-hosted runner beside the production Compose database, invokes the same role wrapper, and retains redacted pgAudit ROLE evidence as a 90-day artifact. Configure the Environment secrets/runner/Compose project variable as described in [the production provisioning runbook](document/production-db-role-provisioning-runbook.md) before dispatching it.

The staging PostgreSQL 17 image installs and preloads pgAudit, logs DDL/ROLE changes, and bounds container logs to five 10 MB files. The initializer provisions `mcp_migrator`, `mcp_app`, `mcp_reporting`, and a dormant `mcp_breakglass_login` plus a NOLOGIN/BYPASSRLS break-glass group. Every login is non-superuser and NOBYPASSRLS; `mcp_app` owns no tables. Runtime DML excludes `_prisma_migrations`; reporting and break-glass have no table grants until reviewed tenant-safe views and an audited incident procedure exist. The break-glass login is not a member of its elevated group. Run `docker compose --project-name mcp-staging --project-directory "$PWD" --env-file docker/staging.env -f docker/staging.compose.yaml --profile admin run --rm db-role-reconcile` to reconcile and verify these invariants after migrations. That one-off job invokes the same `docker/provision-db-roles.sh` wrapper used in deployments. It accepts either `DATABASE_ADMIN_URL` or libpq's `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` variables; the staging Compose environment injects secrets from the ignored, owner-only `docker/staging.env`. Password-bearing role reconciliation suppresses statement/audit logging for that session; role grants/revokes run separately and are recorded by pgAudit. Production must keep all credentials in its deployment secret store and use the pgAudit-enabled database configuration from B00.11. A break-glass incident must have an approved incident ID and approver; `docker/breakglass-access.sh activate` requires pgAudit ROLE logging and an expiry no more than two hours away, grants temporary table access and records the incident in the role comment. Immediately run `docker/breakglass-access.sh deactivate` after use; it revokes the group membership and grants and terminates active break-glass sessions. Expiration prevents new logins but does not end existing sessions. The PostgreSQL volume persists across `docker compose down`; do not use `down -v` unless you intend to delete staging data.

Create and verify a recoverable local backup without replacing the live database:

```sh
BACKUP_PATH="$(docker compose --env-file backend/.env exec -T mcp mcp-backup | tail -1)"
docker compose --env-file backend/.env exec -T mcp mcp-verify-backup-restore "$BACKUP_PATH"
```

Backups persist in the named `mcp_postgres_backups` volume. Restore verification creates an isolated temporary database, validates that public tables were restored, and removes the temporary database. Production RPO, RTO, storage encryption, retention, and automated restore operations belong to the database operations module.

## Backend commands

For local development outside the container, run from `backend/`:

```sh
npm run start:dev
npm run format:check
npm run typecheck
npm run build
npm run lint
npm test
npm run prisma:validate
```

The Git-root CI workflow installs from the lockfile, generates and validates Prisma, checks formatting/lint/types, runs unit and PostgreSQL integration tests, checks migration drift and empty-database apply, scans for secrets/dependency findings, and builds the backend-only image. On pushes to `main`, it publishes the commit image to GHCR by SHA and records its manifest digest. Local evidence is complete; hosted merge enforcement and GHCR publication proof are tracked as B00.8.1 and B00.9.1 in the implementation tracker.

## Gateway controls

Gateway behavior is configured through `backend/.env`:

- `CORS_ORIGINS`: explicit comma-separated browser origins; production startup fails when empty.
- `REQUEST_BODY_LIMIT`: JSON/form body limit such as `100kb`.
- `REQUEST_TIMEOUT_MS`: default controller execution timeout.
- `RATE_LIMIT_TTL_MS` and `RATE_LIMIT_MAX`: process-local, global per-IP request window.
- `TRUST_PROXY_HOPS`: trusted reverse-proxy hop count; keep `0` unless the deployment topology is known.
- `OUTBOUND_HTTP_TIMEOUT_MS`: default timeout for the shared outbound HTTP module.

Rate-limit responses use HTTP `429` and include `Retry-After` and `X-RateLimit-*` headers. Health probes bypass throttling. Redis-backed distributed throttling and verified user/tenant limits belong to their later modules; this gateway layer deliberately provides only pre-authentication IP protection.

Gateway changes do not alter the database schema. For deployment rollback, retain the previous compatible image tag, restore that tag in the deployment manifest, and restart; do not roll back PostgreSQL. Validate `/health/live`, `/health/ready`, configured-origin preflight, and one versioned REST route before increasing traffic.

### Troubleshooting

- `GET /health/live` fails: inspect `docker compose logs mcp`; the API process is not listening.
- `GET /health/ready` returns `503`: PostgreSQL or the Prisma connection is unavailable; inspect the same container log.
- Port conflict: change only `POSTGRES_PORT` in `backend/.env`; port `4100` is the documented API contract for this foundation.
- Configuration failure: compare environment variable names with `backend/.env.example`. Startup fails fast instead of applying production secret defaults.
- Preserve local data during teardown with `docker compose --env-file backend/.env down`. Never add `-v` unless data deletion is intentional.

## Plan order

See [`document/modules.md`](document/modules.md), [`document/implementation-status.md`](document/implementation-status.md), and the repository's `document/*-plan.md` files. SCAF, PG, and GW have delivered their bounded gates; later modules remain pending until separately implemented and verified.
