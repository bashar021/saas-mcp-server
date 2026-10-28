#!/usr/bin/env bash
set -Eeuo pipefail

backup_dir="${BACKUP_DIR:-/var/lib/postgresql/backups}"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_file="$backup_dir/${POSTGRES_DB}_${timestamp}.dump"

install -d -m 0700 -o postgres -g postgres "$backup_dir"
gosu postgres pg_dump --username="$POSTGRES_USER" --format=custom --file="$backup_file" --dbname="$POSTGRES_DB"
echo "$backup_file"
