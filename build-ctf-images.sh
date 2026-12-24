#!/usr/bin/env bash
# Build optional, specialized sandbox images. Nothing here is required for
# normal sessions; select an image in Admin → Global model → Sandbox image.
set -euo pipefail
cd "$(dirname "$0")"

build() {
  local dockerfile="$1" tag="$2"
  echo "Building $tag from $dockerfile ..."
  docker build -f "$dockerfile" -t "$tag" .
}

case "${1:-all}" in
  web)     build Dockerfile.ctf-web reva-ctf-web:latest ;;
  crypto)  build Dockerfile.ctf-crypto reva-ctf-crypto:latest ;;
  windows) build Dockerfile.ctf-windows reva-ctf-windows:latest ;;
  android) build Dockerfile.ctf-android reva-ctf-android:latest ;;
  all)
    build Dockerfile.ctf-web reva-ctf-web:latest
    build Dockerfile.ctf-crypto reva-ctf-crypto:latest
    build Dockerfile.ctf-windows reva-ctf-windows:latest
    build Dockerfile.ctf-android reva-ctf-android:latest
    ;;
  *)
    echo "Usage: $0 {all|web|crypto|windows|android}"
    exit 1
    ;;
esac
