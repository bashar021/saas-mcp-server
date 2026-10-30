#!/usr/bin/env bash
set -Eeuo pipefail

for name in MIGRATOR_PASSWORD APP_DATABASE_PASSWORD REPORTING_DATABASE_PASSWORD BREAKGLASS_DATABASE_PASSWORD; do
  [[ -n ${!name:-} ]] || { echo "$name is required" >&2; exit 64; }
done

if [[ -n ${DATABASE_ADMIN_URL:-} ]]; then
  export PGDATABASE=$DATABASE_ADMIN_URL
elif [[ -z ${PGHOST:-} || -z ${PGUSER:-} || -z ${PGPASSWORD:-} || -z ${PGDATABASE:-} ]]; then
  echo 'Set DATABASE_ADMIN_URL or PGHOST, PGUSER, PGPASSWORD and PGDATABASE' >&2
  exit 64
fi

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# The URI stays in the environment instead of appearing in psql's argument
# list. Password-bearing role changes suppress audit/statement logging only
# for their own session; grants and verification run with database audit on.
if [[ ${REQUIRE_DATABASE_SSL:-false} == true ]]; then
  ssl_ready=$(psql --no-psqlrc --set ON_ERROR_STOP=1 --tuples-only --no-align \
    --command 'SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')
  [[ $ssl_ready == t ]] || { echo 'The production database connection must use TLS.' >&2; exit 1; }
fi
audit_ready=$(psql --no-psqlrc --set ON_ERROR_STOP=1 --tuples-only --no-align \
  --command "SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname='pgaudit') AND (current_setting('pgaudit.log',true)='all' OR 'role'=ANY(regexp_split_to_array(current_setting('pgaudit.log',true), '\\s*,\\s*')))")
[[ $audit_ready == t ]] || { echo 'pgAudit ROLE logging must be enabled before provisioning' >&2; exit 1; }

PGOPTIONS='-c pgaudit.log=none -c log_statement=none' \
  psql --no-psqlrc --set ON_ERROR_STOP=1 --file "$script_dir/staging-role-passwords.sql"
psql --no-psqlrc --set ON_ERROR_STOP=1 --file "$script_dir/staging-role-reconcile.sql"
psql --no-psqlrc --set ON_ERROR_STOP=1 --file "$script_dir/verify-staging-roles.sql"
