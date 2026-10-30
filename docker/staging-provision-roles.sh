#!/usr/bin/env bash
set -Eeuo pipefail

# Use the same PG17+pgAudit image as the DB, ensure pgaudit's per-database
# extension is present, then run the generic secret-env provisioner.
psql --no-psqlrc --set ON_ERROR_STOP=1 --command 'CREATE EXTENSION IF NOT EXISTS pgaudit'
exec /run/provision-db-roles.sh
