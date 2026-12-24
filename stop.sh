#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
source ./scripts/compose.sh

reva_options stop "$@"
if [[ $# -gt 0 ]] && reva_standalone; then
  docker stop "reva-app-$PORT" >/dev/null
  echo "Stopped REVA on port $PORT. Saved data is preserved."
  exit 0
fi
running_id=$(docker compose ps --quiet --status running reva)
if [[ -z $running_id ]]; then
  echo 'The REVA Compose service is already stopped.'
  exit 0
fi

address=$(docker compose port reva 3000)
if [[ $# -gt 0 && ${address##*:} != "$PORT" ]]; then
  reva_error "REVA is running on port ${address##*:}. Use ./stop.sh ${address##*:} to stop it."
fi
docker compose stop reva
echo "Stopped REVA on port ${address##*:}. Saved data is preserved."
