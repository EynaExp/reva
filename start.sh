#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
source ./scripts/compose.sh

requested_port=${1:-${PORT:-}}
reva_options start "$@"
if [[ -n $requested_port ]] && reva_standalone; then
  if [[ $(docker container inspect --format '{{.State.Running}}' "reva-app-$PORT") != true ]]; then
    docker start "reva-app-$PORT" >/dev/null
  fi
  echo "Using the existing REVA container at http://127.0.0.1:$PORT"
  echo "Stop with ./stop.sh $PORT"
  exit 0
fi
[[ -s bin/rea ]] || reva_error 'The bundled bin/rea is missing. Restore it from the REVA repository.'

# Check for conflicts before Compose replaces an existing deployment.
running_id=$(docker compose ps --quiet --status running reva)
owners=$(docker ps --quiet --filter "publish=$PORT/tcp")
for owner in $owners; do
  if [[ $running_id != "$owner"* ]]; then
    reva_error "Port $PORT is already published by another container. Choose another port with ./start.sh PORT."
  fi
done

echo "Starting REVA on port $PORT. The first build can take several minutes."
if ! docker buildx version >/dev/null 2>&1; then export DOCKER_BUILDKIT=0; fi
if ! docker compose up --detach --build --wait --wait-timeout 900 reva; then
  reva_error 'REVA did not start. Check Docker and run docker compose logs --tail 60 reva.'
fi

address=$(docker compose port reva 3000)
echo "REVA is ready at http://${address/0.0.0.0:/127.0.0.1:}"
echo 'Stop with ./stop.sh'
if docker compose exec -T reva test -f /app/data/bootstrap-admin-password; then
  echo 'For the first login, use admin and read the generated password with'
  echo '  docker compose exec -T reva cat /app/data/bootstrap-admin-password'
fi
