#!/usr/bin/env bash
# Restore REVA data from a backup archive. Stops running sandboxes first.
set -euo pipefail
cd "$(dirname "$0")"
FILE="${1:-}"

[ -f "$FILE" ] || { echo "Usage: $0 <backup.tar.gz>" >&2; exit 1; }

if docker compose ps --status running 2>/dev/null | grep -q reva-app; then
  echo "Restoring into Docker volume reva_reva-data..."
  docker compose exec -T reva tar xzf - -C /app < "$FILE"
  docker compose restart reva >/dev/null
else
  rm -rf data
  tar xzf "$FILE"
fi

echo "Restored from $FILE"
