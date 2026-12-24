#!/usr/bin/env bash
# Shared options for the start and stop commands. Source from the checkout root.
reva_error() {
  echo "$*" >&2
  exit 1
}

reva_options() {
  local action=$1
  shift
  local usage="Usage: ./$action.sh [PORT | --port PORT]"
  case ${1-} in
    -h|--help)
      echo "$usage"
      if [[ $action == start ]]; then
        echo 'Defaults to $PORT or 3000. Starting on a new port reuses the same data.'
      else
        echo 'Stops this Compose deployment. A port can also select an existing standalone REVA container.'
      fi
      exit 0 ;;
    -p|--port) [[ $# == 2 ]] || reva_error "$usage"; shift ;;
    --port=*) [[ $# == 1 ]] || reva_error "$usage"; set -- "${1#*=}" ;;
  esac
  [[ $# -le 1 ]] || reva_error "$usage"
  PORT=${1-${PORT:-3000}}
  if [[ ! $PORT =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
    reva_error "Choose a port from 1 to 65535. $usage"
  fi
  export PORT=$((10#$PORT))
  command -v docker >/dev/null || reva_error 'Install Docker with Docker Compose v2 first.'
  docker compose version >/dev/null 2>&1 || reva_error 'Docker Compose v2 is required.'
  docker info >/dev/null 2>&1 || reva_error 'Cannot reach Docker. Start Docker and check your access to it.'

  # Docker creates a directory at a missing bind source. Avoid creating one at
  # the user's optional OpenCode configuration file.
  if [[ ! -f ${REVA_OPENCODE_CONFIG:-$HOME/.config/opencode/opencode.json} ]]; then
    export REVA_OPENCODE_CONFIG=/dev/null
  fi
}

# Older standalone deployments used reva-app-PORT. Only accept an explicit
# match for this checkout, the REVA image and its published web port.
reva_standalone() {
  local details
  details=$(docker container inspect --format '{{if not (index .Config.Labels "com.docker.compose.project")}}{{range .Mounts}}{{if eq .Destination "/app/public"}}{{.Source}}{{end}}{{end}}|{{range (index .HostConfig.PortBindings "3000/tcp")}}{{.HostPort}}{{end}}|{{.Config.Image}}{{end}}' "reva-app-$PORT" 2>/dev/null) || return 1
  [[ $details == "$(pwd -P)/public|$PORT|reva-app:"* ]]
}
