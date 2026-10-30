# Production database role provisioning

## What this workflow does

`.github/workflows/provision-production-db-roles.yml` is a manual, protected GitHub Actions workflow. It runs on a self-hosted Linux runner labeled `production-db`, reconciles the production PostgreSQL roles through `docker/provision-db-roles.sh`, runs the role catalog verifier, and stores pgAudit ROLE records as a 90-day workflow artifact. Role passwords are never printed or uploaded. Password-bearing SQL runs with statement and pgAudit logging disabled; grant/role operations run in the following audited session.

The job is serialized and bound to the GitHub `production` Environment. Configure required reviewers and prevent untrusted branches from using this environment. The runner must be dedicated to the production database network, use a locked-down service account, have `psql` and Docker access, and be registered with labels `self-hosted`, `linux`, and `production-db`.

## GitHub Environment configuration

Create the `production` Environment and configure its required reviewers and restrict it to `main`. The workflow also refuses to run from another ref. Add the following Environment secrets:

- `MCP_PRODUCTION_DATABASE_ADMIN_URL`: `sslmode=verify-full` connection URL for the deployment/bootstrap identity, with the trusted CA available to the runner. The provisioner checks that the active connection is encrypted. It must have permission to reconcile these roles, database/schema ownership and grants, but must not be placed in runtime environment files.
- `MCP_PRODUCTION_MIGRATOR_PASSWORD`
- `MCP_PRODUCTION_APP_DATABASE_PASSWORD`
- `MCP_PRODUCTION_REPORTING_DATABASE_PASSWORD`
- `MCP_PRODUCTION_BREAKGLASS_DATABASE_PASSWORD`

Add the Environment variable `MCP_PRODUCTION_COMPOSE_PROJECT` with the exact Compose project name for the production PostgreSQL container. The workflow locates exactly one running container with that project label and the Compose service label `db`. Do not reuse the staging project name.

The production database must have pgAudit installed and preloaded, `pgaudit.log` must include `role`, and the database log must be visible to Docker on the runner host. The `docker/provision-db-roles.sh` preflight fails closed if the database extension or ROLE logging is missing. The workflow exports only ROLE audit records, not the full database log, and retains the filtered file as a GitHub Actions artifact for 90 days. Configure the PostgreSQL log collector/forwarder for the project’s longer-term retention requirement as part of B00.11 operations.

## Run and acceptance evidence

After the GitHub Environment, secrets, runner and Compose project variable are configured, dispatch **Provision production database roles** from the protected `main` branch and enter the approved change reference. Completion requires all of the following:

1. `docker/provision-db-roles.sh` exits successfully after pgAudit preflight, idempotent role reconciliation and catalog verification.
2. The workflow finds pgAudit ROLE events in the database log and uploads the filtered audit file.
3. The workflow run is approved through the GitHub `production` Environment and its artifact is retained under the configured artifact retention policy.

The repository files provide the workflow and contract. Environment secrets, production runner registration, database network access and a live production run are administrator-managed deployment resources; none are created by committing this file.
