#!/usr/bin/env bash
set -Eeuo pipefail

backup_file="${1:?Usage: mcp-verify-backup-restore /var/lib/postgresql/backups/<file>.dump}"
test -f "$backup_file"

restore_db="${POSTGRES_DB}_restore_check_$(date -u +%s)"
cleanup() {
  dropdb --if-exists --force --username "$POSTGRES_USER" "$restore_db" >/dev/null 2>&1 || true
}
trap cleanup EXIT

createdb --username "$POSTGRES_USER" "$restore_db"
pg_restore --exit-on-error --no-owner --username "$POSTGRES_USER" --dbname "$restore_db" "$backup_file"
table_count="$(psql --username "$POSTGRES_USER" --dbname "$restore_db" --tuples-only --no-align --command "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';")"

if [[ "$table_count" -lt 1 ]]; then
  echo "Restore verification failed: no public tables restored" >&2
  exit 1
fi

echo "Restore verification passed for $backup_file ($table_count public tables)."
