# MCP SaaS backend

This repository is being rebuilt from the module plans. No previous MCP, database schema, authentication, monitoring, or agentic-AI implementation is assumed to exist. Carrum integration is out of scope.

## Backend starter

Requirements for container use: Docker Engine and Docker Compose. For running the API directly, Node.js 22 or later and npm are required.

The local Compose stack runs PostgreSQL 17, the NestJS API, Prisma Studio, and the observability services. The API listens on `127.0.0.1:4100`; PostgreSQL is exposed only on `127.0.0.1:4008`. `GET /health/live` checks the API process and `GET /health/ready` checks both the API and database. Responses include baseline security headers plus matching `x-request-id` and `x-correlation-id` headers. Non-health REST controllers use the `/api/v1` prefix. Swagger UI is available at [http://localhost:4100/docs](http://localhost:4100/docs) and its OpenAPI JSON at [http://localhost:4100/docs-json](http://localhost:4100/docs-json). Prisma Studio is available at [http://localhost:5555](http://localhost:5555).

## Local PostgreSQL

Create the local environment file, replace the placeholder passwords with unique values, then build and start the full local stack:

```sh
cp backend/.env.example backend/.env
docker compose --env-file backend/.env up --build -d
```

This main command builds the backend image, starts the API with Swagger enabled (`NODE_ENV=development` by default), waits for database readiness, and starts Prisma Studio. The Swagger compiler plugin includes DTO validation metadata and comments in the generated API document. Metrics and JWKS endpoints are intentionally excluded; the MCP protocol endpoint uses its MCP transport rather than REST documentation.

| Local tool | Address |
|---|---|
| API | [http://localhost:4100](http://localhost:4100) |
| Swagger UI | [http://localhost:4100/docs](http://localhost:4100/docs) |
| OpenAPI JSON | [http://localhost:4100/docs-json](http://localhost:4100/docs-json) |
| Prisma Studio | [http://localhost:5555](http://localhost:5555) |
| Grafana | [http://localhost:3002](http://localhost:3002) |
| Prometheus | [http://localhost:9091](http://localhost:9091) |
| PostgreSQL | `localhost:4008` |
| Loki | `localhost:3100` |
| Tempo (OTLP HTTP ingest) | `localhost:3200` (`localhost:4318`) |

Prisma Studio uses the restricted `mcp_app` runtime identity and is bound to loopback. The PostgreSQL exporter is internal to Compose on port `9187`; it has no host port. Swagger and Prisma Studio are local development tools; do not publish them from production deployments.

View logs and stop the container:

```sh
docker compose --env-file backend/.env logs -f mcp
docker compose --env-file backend/.env logs -f prisma-studio
docker compose --env-file backend/.env down
```

PostgreSQL data persists in the named `mcp_postgres_data` volume. `down` preserves it; do not use `docker compose down -v` unless you intentionally want to permanently delete local database data. Do not commit `.env` or database volume contents.

### Required local credentials

Set these variables in the ignored `backend/.env` file. The example file contains placeholders, not credentials to reuse:

| Variable | Used by |
|---|---|
| `POSTGRES_USER` | Local bootstrap and migration identity (example name: `mcp_user`). |
| `POSTGRES_PASSWORD` | Password for the bootstrap/migration identity. |
| `POSTGRES_DB` | Local database name (example: `mcp_saas`). |
| `APP_DATABASE_USER` | Restricted API and Prisma Studio identity (example name: `mcp_app`). |
| `APP_DATABASE_PASSWORD` | Password for the API/Studio identity. |
| `POSTGRES_EXPORTER_USER` | Monitoring-only PostgreSQL identity (example name: `mcp_exporter`). |
| `POSTGRES_EXPORTER_PASSWORD` | Password for the monitoring identity. |

Use unique URL-safe passwords for the three password variables. Do not put real secrets in this README, commit `.env`, or reuse production credentials locally. The local stack does not require Stripe or SMTP credentials because billing and email are disabled by default. If you enable billing, set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`; if you enable email, set `EMAIL_SMTP_URL` and a private 32-byte `EMAIL_PAYLOAD_ENCRYPTION_KEY`. Production signing keys and service credentials must come from the deployment secret store.

For coordinated JWT key rotation, production may use `JWT_KEY_RING_JSON` instead of the legacy `JWT_PRIVATE_KEY_PEM` / `JWT_PUBLIC_KEY_PEM` pair. Store one identical ring version in the deployment secret store for all API replicas. The active entry carries its private and public PEM; previous entries carry public PEM only and remain through the maximum access-token lifetime plus cache/clock tolerance. Verify both `kid` values at `/.well-known/jwks.json` before switching `activeKid`; retain the previous public key until old tokens expire, then remove it. Restore the prior secret version to roll back. Do not generate keys independently inside app replicas. The format and example are in `backend/.env.example`.

Grafana defaults to `admin` / `admin` when `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD` are unset; set local values in `backend/.env` if you need Grafana authentication.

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

## Stage 7 backend APIs

Stage 7 backend routes are under `/api/v1`: profile and notification settings (`/me/profile`, `/me/notifications`), organization settings (`/organization-settings` including `/security`), assets (`/assets`, `/assets/me/avatar`, `/assets/organization/logo`), tenant-safe search (`/search`), and outbound webhooks (`/organization/webhooks`). Management routes use the authenticated user's organization and API permission guards. Settings writes use optimistic `expectedVersion` values; password/MFA/session security values are stored here, while enforcement must be wired into authentication/session policy before relying on them.

Local assets are stored in the private `mcp_assets` Compose volume. Uploads are limited to 10 MiB (5 MiB for avatar/logo) and accept PNG, JPEG, GIF, WebP, and PDF based on file signatures. Set `CLAMAV_HOST` (and optionally `CLAMAV_PORT`) to a reachable ClamAV daemon; until scanning is configured, uploaded files stay pending and cannot be downloaded. Production still needs a private object-storage adapter, provider credentials, cleanup/quota integration, and scanner deployment. Webhook secrets are encrypted at rest: set `WEBHOOK_ENCRYPTION_KEY` to a secret-manager value generated as 32 random bytes encoded in hex (`openssl rand -hex 32`). Webhook creation fails closed without it. Durable delivery also requires `JOBS_ENABLED=true` and a reachable Redis service via `REDIS_URL`.

Search currently covers tools, backend services, and permitted audit events with bounded offset pagination and validated sort fields; broader shared filters, cursor APIs, typeahead, and additional domain indexes remain planned.

## Stage 8 backend APIs

Stage 8 adds tenant IP policy management at `/api/v1/organization/security/ip-allowlist` and `/api/v1/organization/security/ip-blocklist`; privacy request submission and self-service status at `/api/v1/privacy/requests`; organization onboarding state at `/api/v1/onboarding`; and restricted operator APIs under `/api/v1/platform`. The platform routes require an active account explicitly provisioned with `is_platform_admin=true`, a non-API-key session, and an MFA-verified session. Provision platform access out of band through an approved database administration process; there is no public privilege-grant endpoint. Every operator action is recorded in the platform audit table, and tenant detail/privacy actions also write the tenant audit trail.

Configure `ALLOWED_HOSTS` as a comma-separated list of exact hostnames for the deployed API (no scheme or port), and set `TRUST_PROXY_HOPS` only to the known proxy depth so client IP checks use Express's trusted proxy handling. Tenant allowlists are enforced on authenticated requests and at session establishment. Permanent/global blocklist administration, Redis-backed IP intelligence, login anomaly detection, and lockout recovery operations still require the operational controls listed in `document/implementation-status.html`. Set `SECURITY_CONTACT_EMAIL` to publish `/.well-known/security.txt`.

Privacy requests create auditable, tenant-scoped workflow records with a 30-day target due date. Platform operators must explicitly attest identity verification before moving a request into processing. The workflow does not itself export or erase data: do not mark a request fulfilled until the applicable manual or separately approved data operation is complete and recorded in resolution notes. Legal holds, retention periods, processing records, jurisdiction-specific deadlines, consent, automated exports/deletion and breach notification need policy decisions and additional owning services; this API is not a claim of regulatory compliance.

Onboarding progress is organization-scoped, ordered, versioned, and checks the existing organization, membership, tool, and backend records before completion. Its plan step verifies that the organization is active; it does not create a subscription or replace billing authorization. The platform API is backend-only and intentionally has no UI.

For incident triage and change evidence, use [the security incident runbook](document/security-incident-runbook.md). Stage 8 is still tracked as **In progress** until the incomplete dependency chunks, live migration/runtime checks, secret-store and deployment setup, and legal/retention decisions are resolved.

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

See [`document/modules.md`](document/modules.md), [`document/implementation-status.html`](document/implementation-status.html), and the repository's `document/*-plan.md` files. SCAF, PG, and GW have delivered their bounded gates; later modules remain pending until separately implemented and verified.



service-owner@mcp.local
Owner-hjuczp7pxgRfUHEfZY8t3aKWlvWp1KQpNxYnQ6pagHc9a
