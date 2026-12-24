#!/usr/bin/env bash
# Run from a checkout or pipe the GitHub installer to bash -s -- [PORT].
set -euo pipefail

REPO="EynaExp/reva"
DEST="${REVA_DIR:-$HOME/reva}"
BRANCH="${REVA_BRANCH:-master}"

if [[ ${1-} == --help || ${1-} == -h ]]; then
  echo 'Usage: ./install.sh [PORT | --port PORT]'
  echo 'GitHub installs default to ~/reva on master. Set REVA_DIR or REVA_BRANCH to override.'
  exit 0
fi

# A local installer should always use its own checkout, even from another directory.
if [[ -n ${BASH_SOURCE[0]:-} && -z ${REVA_DIR:-} ]]; then
  here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
  if [[ -f $here/start.sh && -f $here/docker-compose.yml ]]; then
    exec bash "$here/start.sh" "$@"
  fi
fi

docker compose version >/dev/null 2>&1 || { echo 'Install Docker with Docker Compose v2 first.' >&2; exit 1; }
if [[ -e $DEST/.git ]]; then
  origin=$(git -C "$DEST" remote get-url origin)
  case ${origin%.git} in
    "https://github.com/$REPO"|"git@github.com:$REPO"|"ssh://git@github.com/$REPO") ;;
    *) echo "Another repository exists at $DEST. Choose a different REVA_DIR." >&2; exit 1 ;;
  esac
  if [[ -n ${REVA_BRANCH:-} && $(git -C "$DEST" branch --show-current) != "$BRANCH" ]]; then
    echo "The checkout in $DEST uses a different branch. Choose a different REVA_DIR." >&2
    exit 1
  fi
  echo "Updating $DEST..."
  git -C "$DEST" pull --ff-only
elif [[ -f $DEST/start.sh && -f $DEST/docker-compose.yml && -f $DEST/bin/rea ]]; then
  echo "Using the existing installation in $DEST."
elif command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  echo "Downloading $REPO ($BRANCH) into $DEST..."
  mkdir -p -- "$DEST"
  if [[ -n $(ls -A -- "$DEST") ]]; then
    echo "Choose an empty REVA_DIR. $DEST already contains files." >&2
    exit 1
  fi
  archive=$(mktemp)
  trap 'rm -f -- "$archive"' EXIT
  gh api "repos/$REPO/tarball/$BRANCH" > "$archive"
  tar -xzf "$archive" -C "$DEST" --strip-components=1
  rm -f -- "$archive"
  trap - EXIT
else
  command -v git >/dev/null || { echo 'Install Git or sign in with the GitHub CLI first.' >&2; exit 1; }
  git clone --depth 1 --branch "$BRANCH" "https://github.com/${REPO}.git" "$DEST"
fi

cd -- "$DEST"
echo "Installed in $PWD"
if [[ ! -f ./start.sh ]]; then
  # Older GitHub revisions only shipped the deploy command.
  case ${1-} in
    -p|--port) shift; set -- "${1-}" "${@:2}" ;;
    --port=*) set -- "${1#*=}" "${@:2}" ;;
  esac
  PORT=${1-${PORT:-3000}}
  if [[ $# -gt 1 || ! $PORT =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
    echo 'Choose a port from 1 to 65535.' >&2
    exit 1
  fi
  export PORT=$((10#$PORT)) REVA_SKIP_REA_CHECK=1
  exec bash ./deploy.sh --docker
fi
exec bash ./start.sh "$@"
