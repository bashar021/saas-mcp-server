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

`docker/backend.Dockerfile` builds the backend-only runtime image used by CI. The workflow is configured to label it with the source commit SHA, save it as `backend-image-<sha>`, and verify its SHA-256 checksum. The image health check calls `/health/ready`. GitHub retains each artifact for 90 days; this archive is a bootstrap artifact, not a permanent registry. Keep the prior compatible image archive before a deploy so it can be restored by its exact commit SHA.

The image has separate commands for the deployment phases. Run `docker run --rm -e DATABASE_MIGRATION_URL="$DATABASE_MIGRATION_URL" mcp-backend:<sha> migrate` as a one-shot migration job, with `DATABASE_MIGRATION_URL` pointing to the dedicated migration role. After migration succeeds, start the same image with the runtime `DATABASE_URL` and the other production configuration; the default `serve` command never runs migrations. Point the deployment platform's readiness gate at `/health/ready`; restore the prior image SHA if the health gate fails, while leaving the database schema in place. Use backward-compatible expand/contract migrations so that the restored application can use the migrated schema.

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

The Git-root CI workflow installs from the lockfile, generates and validates Prisma, checks formatting/lint/types, runs the foundation tests, builds, scans common secret signatures, and rejects critical production dependency findings.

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
