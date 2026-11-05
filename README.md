# Company MCP Server

An internal company MCP server for approved tools and backend connections. The server exposes approved tools over MCP, applies role-based access and data protection, and provides an internal operator console for tool configuration and service health.

## What it includes

- MCP Streamable HTTP runtime at `/mcp`.
- Registry for internal backend connections and versioned MCP tools.
- Company user authentication, MFA, sessions, API keys, and role permissions.
- Invite-only employee onboarding with password verification and workspace-configured SAML SSO.
- Tool access policies, input/output privacy rules, audit events, and outbound webhooks.
- PostgreSQL storage, optional Redis-backed jobs, and local metrics/logging/tracing.
- Operator console, API reference, and health endpoints.

An organization is the company's workspace boundary for authorization and row-level data isolation.

## Local setup

Requirements: Docker Engine and Docker Compose. Node.js 22 or later is required to run the frontend outside Compose.

Create the local environment file, set unique passwords, then start the API and supporting services:

```sh
cp backend/.env.example backend/.env
docker compose --env-file backend/.env up --build -d
```

The API listens on `127.0.0.1:4100`; PostgreSQL is exposed on `127.0.0.1:4008`. Swagger UI is available at [http://localhost:4100/docs](http://localhost:4100/docs). The operator console can be run separately:

```sh
cd frontend
npm install
npm run dev
```

Vite serves the console at [http://127.0.0.1:5173](http://127.0.0.1:5173). Add that origin to `CORS_ORIGINS` in `backend/.env` if browser requests are rejected.

| Service | Address |
|---|---|
| API | [http://localhost:4100](http://localhost:4100) |
| MCP endpoint | [http://localhost:4100/mcp](http://localhost:4100/mcp) |
| Swagger UI | [http://localhost:4100/docs](http://localhost:4100/docs) |
| Prisma Studio | [http://localhost:5555](http://localhost:5555) |
| Grafana | [http://localhost:3002](http://localhost:3002) |
| Prometheus | [http://localhost:9091](http://localhost:9091) |
| PostgreSQL | `localhost:4008` |

Check service health and stop the local stack:

```sh
docker compose --env-file backend/.env logs -f mcp
docker compose --env-file backend/.env down
```

PostgreSQL data persists in the named `mcp_postgres_data` volume. `down` preserves it; do not use `docker compose down -v` unless you intend to permanently remove local database data. Never commit `.env` files or database volume contents.

## Local credentials and secrets

Replace all placeholder passwords in `backend/.env` with unique values. Keep production signing keys, database credentials, webhook encryption keys, and provider credentials in the company's secret store. The API's restricted database identity is separate from the migration identity. Swagger and Prisma Studio are development tools; do not expose them publicly.

Employees join through an administrator-issued invitation. The invitation email includes a one-time registration token and, when SSO is configured, the workspace's SSO entry point; uninvited registrations and first-time federated identities are rejected.

For a new company database, configure the mail provider and Redis-backed jobs, apply migrations, build the backend, then create the first owner invitation once:

```sh
cd backend
npm run prisma:deploy
npm run build
npm run bootstrap:company -- --name "Example Company" --slug example-company --email admin@example.com
```

The bootstrap command refuses to run after a workspace exists and queues an owner invitation to the supplied email. The owner sets a password using that invitation or signs in through configured company SSO.

For production deployments, configure explicit allowed hosts, CORS origins, proxy depth, durable signing keys, TLS database connections, backups, and recovery procedures. Use the deployment and security runbooks under [`document/`](document/).

## Repository map

- `backend/src/mcp`, `backend/src/tools`, `backend/src/backend-services`: MCP runtime and tool execution.
- `backend/src/auth`, `backend/src/rbac`, `backend/src/organizations`: company identity, permissions, and workspace isolation.
- `backend/src/privacy`, `backend/src/audit`, `backend/src/webhooks`: data protection and traceability.
- `backend/src/health`, `backend/src/observability`, `monitoring/`: operations and monitoring.
- `frontend/src/pages/AdminPortalPage.tsx`: internal company operator console.
- `document/modules.md`: current architecture and retained plans.

## Project direction

The application and its operator console are designed for company employees and approved internal integrations. Database migrations remain forward-only so existing installations can migrate while preserving workspace, identity, tools, audit, and operational data.
