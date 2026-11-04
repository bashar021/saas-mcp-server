#!/bin/sh
set -eu

case "${1:-serve}" in
  migrate)
    if [ -z "${DATABASE_MIGRATION_URL:-}" ]; then
      echo "DATABASE_MIGRATION_URL must be set to the dedicated migration-role connection string" >&2
      exit 64
    fi
    export DATABASE_URL="$DATABASE_MIGRATION_URL"
    ./node_modules/.bin/prisma migrate deploy
    ./node_modules/.bin/prisma db execute --schema prisma/schema.prisma --file prisma/post-migrate-grants.sql
    ;;
  serve-migrate)
    exec node dist/main.js
    ;;
  serve)
    exec node dist/main.js
    ;;
  *)
    echo "Usage: container [serve|migrate|serve-migrate]" >&2
    exit 64
    ;;
esac
