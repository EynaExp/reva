#!/usr/bin/env bash
# Backup REVA data (users, sessions, chat history, AI server config, audit log).
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-reva-backup-$(date +%Y%m%d-%H%M%S).tar.gz}"

if docker compose ps --status running 2>/dev/null | grep -q reva-app; then
  echo "Backing up from Docker volume reva_reva-data..."
  snapshot_dir=$(docker compose exec -T reva node server/backupStore.js)
  trap 'docker compose exec -T reva rm -f "$snapshot_dir/sessions.sqlite"; docker compose exec -T reva rmdir "$snapshot_dir"' EXIT
  docker compose exec -T reva tar czf - --exclude='data/sessions.sqlite*' -C /app data --transform='s|^sessions.sqlite$|data/sessions.sqlite|' -C "$snapshot_dir" sessions.sqlite > "$OUT"
elif [[ -f data/sessions.sqlite ]]; then
  snapshot_dir=$(node server/backupStore.js)
  trap 'rm -f "$snapshot_dir/sessions.sqlite"; rmdir "$snapshot_dir"' EXIT
  tar czf "$OUT" --exclude='data/sessions.sqlite*' data --transform='s|^sessions.sqlite$|data/sessions.sqlite|' -C "$snapshot_dir" sessions.sqlite
else
  tar czf "$OUT" data
fi

echo "Backup written to $OUT ($(du -h "$OUT" | cut -f1))"
