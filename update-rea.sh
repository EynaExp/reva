#!/usr/bin/env bash
# Check GitHub for the latest REA release and rebuild reva-mcp when it changes.
set -euo pipefail
cd "$(dirname "$0")"

REPO="mytechnotalent/rea"
BIN="bin/rea"

LOCAL_VERSION="$($BIN --version 2>/dev/null | awk '{print $2}' | sed 's/^v//')"
[ -n "$LOCAL_VERSION" ] || { echo "Could not read local REA version" >&2; exit 1; }

if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  LATEST_VERSION="$(gh api "repos/$REPO/releases/latest" --jq '.tag_name' 2>/dev/null | sed 's/^v//')"
else
  LATEST_VERSION="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name"[^"]*"v?([^"]+)".*/\1/')"
fi

if [ -z "$LATEST_VERSION" ]; then
  echo "Could not check latest REA version (keeping $LOCAL_VERSION)"
  exit 0
fi

if [ "$LOCAL_VERSION" = "$LATEST_VERSION" ]; then
  echo "REA is up to date ($LOCAL_VERSION)"
  exit 0
fi

echo "REA update available: $LOCAL_VERSION -> $LATEST_VERSION"
command -v cargo >/dev/null 2>&1 || {
  echo "Rust/cargo is required to build the new REA binary. Install rustup or update bin/rea manually." >&2
  exit 1
}
command -v git >/dev/null 2>&1 || { echo "git is required" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git clone --quiet --depth 1 --branch "v$LATEST_VERSION" "https://github.com/$REPO.git" "$TMP/rea"
(
  cd "$TMP/rea"
  cargo build --quiet --release -p rea
)

install -m 755 "$TMP/rea/target/release/rea" "$BIN"

if command -v docker >/dev/null 2>&1; then
  docker build -q -f Dockerfile.mcp -t reva-mcp:latest . >/dev/null
  echo "Rebuilt reva-mcp:latest"
fi

echo "REA updated to $($BIN --version)"
