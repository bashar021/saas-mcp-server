#!/bin/sh
set -eu

usage() {
  echo "Usage: BACKEND_RUNTIME_ENV_FILE=/path/runtime.env BACKEND_MIGRATION_ENV_FILE=/path/migrator.env $0 <image@sha256:digest>" >&2
  exit 64
}

[ "$#" -eq 1 ] || usage
new_image=$1
case "$new_image" in
  *@sha256:*) digest=${new_image##*@sha256:} ;;
  *) echo "Deployment requires an immutable image@sha256:digest reference" >&2; exit 64 ;;
esac
case "$digest" in
  *[!a-f0-9]*|'') echo "Image digest must be 64 lowercase hexadecimal characters" >&2; exit 64 ;;
esac
[ "${#digest}" -eq 64 ] || { echo "Image digest must be 64 lowercase hexadecimal characters" >&2; exit 64; }

runtime_env=${BACKEND_RUNTIME_ENV_FILE:-}
migration_env=${BACKEND_MIGRATION_ENV_FILE:-}
[ -n "$runtime_env" ] && [ -r "$runtime_env" ] || { echo "Readable BACKEND_RUNTIME_ENV_FILE is required" >&2; exit 64; }
[ -n "$migration_env" ] && [ -r "$migration_env" ] || { echo "Readable BACKEND_MIGRATION_ENV_FILE is required" >&2; exit 64; }
runtime_env=$(cd "$(dirname "$runtime_env")" && pwd)/$(basename "$runtime_env")
migration_env=$(cd "$(dirname "$migration_env")" && pwd)/$(basename "$migration_env")

root_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
compose_file=${BACKEND_DEPLOY_COMPOSE_FILE:-$root_dir/docker/backend-deploy.compose.yaml}
project_dir=${BACKEND_DEPLOY_PROJECT_DIR:-$root_dir}
project_name=${BACKEND_DEPLOY_PROJECT_NAME:-mcp-backend}
deploy_env=${BACKEND_DEPLOY_ENV_FILE:-}
[ -r "$compose_file" ] || { echo "Readable deployment Compose file is required: $compose_file" >&2; exit 64; }
compose() {
  if [ -n "$deploy_env" ]; then
    MCP_BACKEND_IMAGE=${MCP_BACKEND_IMAGE:-$new_image} \
    BACKEND_RUNTIME_ENV_FILE="$runtime_env" \
    BACKEND_MIGRATION_ENV_FILE="$migration_env" \
      docker compose --project-name "$project_name" --project-directory "$project_dir" \
        -f "$compose_file" --env-file "$deploy_env" \
        --env-file "$runtime_env" --env-file "$migration_env" "$@"
  else
    MCP_BACKEND_IMAGE=${MCP_BACKEND_IMAGE:-$new_image} \
    BACKEND_RUNTIME_ENV_FILE="$runtime_env" \
    BACKEND_MIGRATION_ENV_FILE="$migration_env" \
      docker compose --project-name "$project_name" --project-directory "$project_dir" \
        -f "$compose_file" --env-file "$runtime_env" --env-file "$migration_env" "$@"
  fi
}

container_id=$(compose ps -q backend 2>/dev/null || true)
previous_image=
if [ -n "$container_id" ]; then
  previous_image=$(docker inspect --format '{{.Config.Image}}' "$container_id")
  case "$previous_image" in
    *@sha256:*) ;;
    *) echo "Current backend is not pinned to an immutable image digest; refusing deployment without a safe restore target" >&2; exit 1 ;;
  esac
fi

wait_until_healthy() {
  timeout_seconds=${1:-${BACKEND_HEALTH_TIMEOUT_SECONDS:-180}}
  case "$timeout_seconds" in
    *[!0-9]*|'') echo "BACKEND_HEALTH_TIMEOUT_SECONDS must be an integer" >&2; return 1 ;;
  esac
  [ "$timeout_seconds" -gt 0 ] || { echo "BACKEND_HEALTH_TIMEOUT_SECONDS must be greater than zero" >&2; return 1; }
  elapsed=0
  while [ "$elapsed" -lt "$timeout_seconds" ]; do
    current_id=$(compose ps -q backend 2>/dev/null || true)
    if [ -n "$current_id" ]; then
      health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' "$current_id" 2>/dev/null || true)
      [ "$health" = healthy ] && return 0
      [ "$health" = missing ] && { echo "Backend image has no health check" >&2; return 1; }
    fi
    sleep 5
    elapsed=$((elapsed + 5))
  done
  echo "Backend did not become healthy within ${timeout_seconds}s" >&2
  return 1
}

rollback() {
  if [ -n "$previous_image" ]; then
    echo "Health gate failed; restoring prior image $previous_image" >&2
    MCP_BACKEND_IMAGE=$previous_image compose up -d --no-deps --force-recreate backend || return 1
    wait_until_healthy "${BACKEND_ROLLBACK_HEALTH_TIMEOUT_SECONDS:-180}" || { echo "Previous image did not recover healthy" >&2; return 1; }
  else
    echo "Health gate failed and no prior image exists; stopping failed deployment" >&2
    compose stop backend || true
  fi
}

deployment_started=0
on_exit() {
  exit_code=$?
  trap - EXIT INT TERM
  if [ "$exit_code" -ne 0 ] && [ "$deployment_started" -eq 1 ]; then
    rollback || true
  fi
  exit "$exit_code"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Pulling immutable backend image $new_image"
docker pull "$new_image"

echo "Applying migrations with the dedicated migration environment"
MCP_BACKEND_IMAGE=$new_image compose run --rm --no-deps backend-migrate

echo "Starting backend image and waiting for /health/ready"
deployment_started=1
MCP_BACKEND_IMAGE=$new_image compose up -d --no-deps --force-recreate backend
if wait_until_healthy; then
  deployment_started=0
  echo "Backend deployment is healthy at $new_image"
else
  rollback
  deployment_started=0
  exit 1
fi
