#!/usr/bin/env bash
set -Eeuo pipefail
PGOPTIONS='-c pgaudit.log=none -c log_statement=none' \
  psql --set ON_ERROR_STOP=1 --file /run/staging-role-passwords.sql
psql --set ON_ERROR_STOP=1 --file /run/staging-role-reconcile.sql
psql --set ON_ERROR_STOP=1 --file /run/verify-staging-roles.sql
