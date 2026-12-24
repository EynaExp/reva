#!/usr/bin/env bash
# REVA one-command launcher.
#   ./deploy.sh            -> run locally with Node (npm install + npm start)
#   ./deploy.sh --docker [PORT] -> build and run the app with Docker Compose
#   ./deploy.sh --stop [PORT]   -> stop this deployment
set -euo pipefail
cd "$(dirname "$0")"

MODE="${1:-local}"

if [ "$MODE" = "--stop" ] || [ "$MODE" = "stop" ]; then
  shift
  exec ./stop.sh "$@"
fi

if [ "$MODE" = "status" ]; then
  docker compose ps 2>/dev/null || true
  echo "REA: $(./bin/rea --version 2>/dev/null || echo unknown)"
  echo "Node: $(node --version 2>/dev/null || echo unavailable)"
  exit 0
fi

if [ "$MODE" = "logs" ]; then
  exec docker compose logs -f reva
fi

if [ "$MODE" = "version" ]; then
  echo "REVA commit: $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "REA: $(./bin/rea --version 2>/dev/null || echo unknown)"
  echo "Node: $(node --version 2>/dev/null || echo unavailable)"
  echo "Docker: $(docker --version 2>/dev/null || echo unavailable)"
  exit 0
fi

# Non-fatal: keep deploying if GitHub/Rust is unavailable.
if [ "${REVA_SKIP_REA_CHECK:-0}" != "1" ] && [ -x ./update-rea.sh ]; then
  ./update-rea.sh || echo "Warning: REA update check failed; using bundled binary." >&2
fi

if [ "$MODE" = "--docker" ] || [ "$MODE" = "docker" ]; then
  command -v docker >/dev/null 2>&1 || { echo "Docker is required for --docker" >&2; exit 1; }
  if [ -z "${GITHUB_TOKEN:-}" ] && command -v gh >/dev/null 2>&1; then
    GITHUB_TOKEN="$(gh auth token 2>/dev/null || true)"
    export GITHUB_TOKEN
  fi
  shift
  exec ./start.sh "$@"
fi

if [ "$MODE" != "local" ]; then
  echo "Usage: $0 [local|--docker|--stop|status|logs|version] [PORT]" >&2
  exit 1
fi

command -v npm >/dev/null 2>&1 || { echo "npm is required" >&2; exit 1; }
if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi
exec npm start
