#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  echo 'Usage: DATABASE_ADMIN_URL=... INCIDENT_ID=... APPROVED_BY=... [EXPIRES_AT="YYYY-MM-DD HH:MM:SS+00"] docker/breakglass-access.sh activate|deactivate' >&2
  exit 64
}

[[ $# == 1 ]] || usage
mode=$1
[[ $mode == activate || $mode == deactivate ]] || usage
[[ -n ${DATABASE_ADMIN_URL:-} && -n ${INCIDENT_ID:-} && -n ${APPROVED_BY:-} ]] || usage
[[ $INCIDENT_ID =~ ^[A-Za-z0-9._-]{1,64}$ && $APPROVED_BY =~ ^[A-Za-z0-9._@-]{1,80}$ ]] || {
  echo 'INCIDENT_ID or APPROVED_BY has an invalid format' >&2
  exit 64
}

sql_file="$(dirname "$0")/breakglass-${mode}.sql"
if [[ $mode == activate ]]; then
  [[ -n ${EXPIRES_AT:-} ]] || usage
  psql_args=(--set "expires_at=$EXPIRES_AT")
fi
psql_args+=(--set "incident_id=$INCIDENT_ID" --set "approved_by=$APPROVED_BY")

# Keep the connection URI out of process arguments. Do not suppress pgAudit:
# each privilege and membership change must be recorded by the database.
PGDATABASE=$DATABASE_ADMIN_URL PGOPTIONS='-c pgaudit.log=ddl,role -c log_statement=none' \
  psql --no-psqlrc --set ON_ERROR_STOP=1 "${psql_args[@]}" --file "$sql_file"
