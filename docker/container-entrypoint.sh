#!/usr/bin/env bash
set -Eeuo pipefail

postgres_pid=""
backend_pid=""

shutdown() {
  local exit_code=$?
  trap - EXIT INT TERM
  if [[ -n "$backend_pid" ]] && kill -0 "$backend_pid" 2>/dev/null; then
    kill -TERM "$backend_pid" 2>/dev/null || true
    wait "$backend_pid" || true
  fi
  if [[ -n "$postgres_pid" ]] && kill -0 "$postgres_pid" 2>/dev/null; then
    kill -INT "$postgres_pid" 2>/dev/null || true
    wait "$postgres_pid" || true
  fi
  exit "$exit_code"
}
trap shutdown EXIT
trap 'exit 0' INT TERM

if [[ -z "${POSTGRES_USER:-}" || -z "${POSTGRES_PASSWORD:-}" || -z "${POSTGRES_DB:-}" || -z "${APP_DATABASE_USER:-}" || -z "${APP_DATABASE_PASSWORD:-}" ]]; then
  echo "POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB, APP_DATABASE_USER, and APP_DATABASE_PASSWORD are required" >&2
  exit 1
fi

if [[ -z "${POSTGRES_EXPORTER_USER:-}" || -z "${POSTGRES_EXPORTER_PASSWORD:-}" ]]; then
  echo "POSTGRES_EXPORTER_USER and POSTGRES_EXPORTER_PASSWORD are required for the local PostgreSQL exporter" >&2
  exit 1
fi

if [[ ! "$POSTGRES_EXPORTER_USER" =~ ^[a-z_][a-z0-9_]*$ ]]; then
  echo "POSTGRES_EXPORTER_USER must be a lowercase PostgreSQL identifier" >&2
  exit 1
fi
if [[ "$POSTGRES_EXPORTER_USER" == "$POSTGRES_USER" || "$POSTGRES_EXPORTER_USER" == "$APP_DATABASE_USER" ]]; then
  echo "POSTGRES_EXPORTER_USER must be distinct from the bootstrap and app roles" >&2
  exit 1
fi

if [[ ! "$APP_DATABASE_USER" =~ ^[a-z_][a-z0-9_]*$ ]]; then
  echo "APP_DATABASE_USER must be a lowercase PostgreSQL identifier" >&2
  exit 1
fi

# postgresql-17-standardization-plan.md section 9 (Production Tuning Values):
# fixed-cost settings applied unconditionally (no RAM-size dependency).
# track_io_timing=on is required for pg_stat_io (section 17) to report
# meaningful timing data, not just counts — this is the single most important
# entry in this list, since OBS's I/O metrics are useless without it.
#
# RAM-dependent settings (shared_buffers, effective_cache_size, work_mem,
# maintenance_work_mem) are configurable via env vars below. The plan's
# literal recommended values (e.g. shared_buffers=4GB) assume a dedicated
# 4 vCPU/16GB production node; this compose deployment runs postgres and the
# Node app together under compose.yaml's mem_limit: 1g, so the *defaults*
# here are sized to fit that shared budget instead of blindly applying the
# plan's production numbers (which would OOM-kill this container). Override
# via POSTGRES_SHARED_BUFFERS / POSTGRES_EFFECTIVE_CACHE_SIZE /
# POSTGRES_WORK_MEM / POSTGRES_MAINTENANCE_WORK_MEM / POSTGRES_MAX_CONNECTIONS
# when deploying to a node sized like the plan's assumption (see
# backend/.env.example for the production-equivalent values to set there).
#
# DB plan section 21 (PostgreSQL Extensions) + section 15 (Deadlock Detection):
# pg_stat_statements requires shared_preload_libraries, which only takes effect
# on server start, so it is passed here rather than via ALTER SYSTEM at runtime.
# log_lock_waits surfaces lock-wait diagnostics in the server log for deadlock
# investigation. deadlock_timeout keeps PostgreSQL's 1s default.
# pgAudit logs only DDL and role/privilege changes. Application data changes
# remain owned by the application audit trail; do not enable WRITE/READ or
# parameter logging here.
docker-entrypoint.sh postgres \
  -c shared_preload_libraries=pg_stat_statements,pgaudit \
  -c pg_stat_statements.max=10000 \
  -c pg_stat_statements.track=top \
  -c log_lock_waits=on \
  -c track_io_timing=on \
  -c log_min_duration_statement=500 \
  -c log_statement=ddl \
  -c log_connections=on \
  -c log_disconnections=on \
  -c autovacuum_vacuum_scale_factor=0.1 \
  -c autovacuum_analyze_scale_factor=0.05 \
  -c random_page_cost=1.1 \
  -c effective_io_concurrency=200 \
  -c track_activity_query_size=2048 \
  -c jit=off \
  -c wal_level=logical \
  -c max_wal_senders=10 \
  -c max_replication_slots=10 \
  -c checkpoint_timeout=15min \
  -c max_wal_size=4GB \
  -c min_wal_size=1GB \
  -c max_connections="${POSTGRES_MAX_CONNECTIONS:-200}" \
  -c shared_buffers="${POSTGRES_SHARED_BUFFERS:-128MB}" \
  -c effective_cache_size="${POSTGRES_EFFECTIVE_CACHE_SIZE:-384MB}" \
  -c work_mem="${POSTGRES_WORK_MEM:-16MB}" \
  -c maintenance_work_mem="${POSTGRES_MAINTENANCE_WORK_MEM:-64MB}" &
postgres_pid=$!

for attempt in {1..60}; do
  kill -0 "$postgres_pid" 2>/dev/null || exit 1
  if pg_isready -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
    break
  fi
  if (( attempt == 60 )); then
    echo "PostgreSQL did not become ready" >&2
    exit 1
  fi
  sleep 1
done

# ALTER SYSTEM makes pgaudit.log persistent across restarts. Explicitly disable
# both audit and statement logging for password-bearing bootstrap sessions,
# including those later restarts when the persistent audit setting is active.
role_bootstrap_pgoptions="-c pgaudit.log=none -c log_statement=none"
PGOPTIONS="$role_bootstrap_pgoptions" psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 --set bootstrap_user="$POSTGRES_USER" <<'SQL'
\getenv bootstrap_password POSTGRES_PASSWORD
SELECT format('ALTER ROLE %I WITH PASSWORD %L', :'bootstrap_user', :'bootstrap_password') \gexec
SQL

PGOPTIONS="$role_bootstrap_pgoptions" psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 --set app_user="$APP_DATABASE_USER" <<'SQL'
\getenv app_password APP_DATABASE_PASSWORD
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_user', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', :'app_user', :'app_password') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
SQL

# A dedicated monitoring login receives PostgreSQL's pg_monitor role only;
# it is not the runtime application or migration identity.
PGOPTIONS="$role_bootstrap_pgoptions" psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 \
  --set exporter_user="$POSTGRES_EXPORTER_USER" <<'SQL'
\getenv exporter_password POSTGRES_EXPORTER_PASSWORD
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'exporter_user', :'exporter_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'exporter_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS', :'exporter_user', :'exporter_password') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'exporter_user') \gexec
GRANT pg_monitor TO :"exporter_user";
SQL

# DB plan section 6/17 (Connection Topology, Role Management): an optional
# least-privilege readonly role for ReadReplicaPrismaService. Only created when
# both vars are set — most local/dev setups have no replica and do not need it.
if [[ -n "${READONLY_DATABASE_USER:-}" && -n "${READONLY_DATABASE_PASSWORD:-}" ]]; then
  if [[ ! "$READONLY_DATABASE_USER" =~ ^[a-z_][a-z0-9_]*$ ]]; then
    echo "READONLY_DATABASE_USER must be a lowercase PostgreSQL identifier" >&2
    exit 1
  fi
  PGOPTIONS="$role_bootstrap_pgoptions" psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    --set ON_ERROR_STOP=1 \
    --set ro_user="$READONLY_DATABASE_USER" <<'SQL'
\getenv ro_password READONLY_DATABASE_PASSWORD
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'ro_user', :'ro_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'ro_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', :'ro_user', :'ro_password') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'ro_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'ro_user') \gexec
SELECT format('GRANT SELECT ON ALL TABLES IN SCHEMA public TO %I', :'ro_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO %I', :'ro_user') \gexec
SQL
fi

# Create/reconcile credential-bearing roles before enabling pgAudit's ROLE
# class. PGOPTIONS also suppresses persistent audit/statement logging for
# these sessions on subsequent starts. Later DDL/role changes remain audited;
# startup password reconciliation is intentionally not.

# pgAudit must be preloaded, then created before its log setting is enabled.
# Restrict session auditing to DDL and role/privilege changes; application
# DML remains the responsibility of the future append-only audit module.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgaudit;
ALTER SYSTEM SET pgaudit.log = 'ddl,role';
SELECT pg_reload_conf();
SQL

export DATABASE_URL="${DATABASE_MIGRATION_URL:-postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}?schema=public}"
cd /opt/mcp-backend
npm run prisma:deploy

psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=1 --set app_user="$APP_DATABASE_USER" <<'SQL'
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', :'app_user') \gexec
SQL

export DATABASE_URL="postgresql://${APP_DATABASE_USER}:${APP_DATABASE_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}?schema=public"
gosu postgres node /opt/mcp-backend/dist/main.js &
backend_pid=$!
set +e
wait -n "$backend_pid" "$postgres_pid"
process_status=$?
set -e
# An unexpected clean process exit must also trigger restart policy.
if (( process_status == 0 )); then process_status=1; fi
exit "$process_status"
