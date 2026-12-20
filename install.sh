#!/usr/bin/env bash
# Keep the entry point last so a truncated download cannot start installation.
set +x
set -euo pipefail

die() {
  printf 'Mochi: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'HELP'
Install Mochi in a new directory and start its local web dashboard.
Usage: bash install.sh [--dir PATH] [--telegram] [--non-interactive] [--no-start]
  --dir PATH         New checkout (default: ~/Mochi)
  --telegram         Also connect a Telegram bot to your private chat
  --non-interactive  Read settings from environment variables, never prompt
  --no-start         Prepare files without building or starting containers
HELP
}

# Never read prompts from the pipe carrying this script.
ask() {
  local key=$1 label=$2 default=${3:-} secret=${4:-} value='' err=''
  while true; do
    err=''
    if [[ $unattended == yes ]]; then
      value=${!key:-}
    else
      printf '%s%s: ' "$label" "${default:+ [$default]}" >&3
      if [[ $secret == secret ]]; then
        IFS= read -rs value <&3 || die "Input cancelled."
        printf '\n' >&3
      else
        IFS= read -r value <&3 || die "Input cancelled."
      fi
      value=${value%$'\r'}
    fi
    value=${value:-$default}
    if [[ -z $value ]]; then
      case "$key" in
        *_API_KEY) err="$key is required (for local servers without auth, enter a placeholder such as local)." ;;
        *) err="$key is required." ;;
      esac
    elif [[ $value == *"'"* || $value == *'\'* || $value =~ [[:cntrl:]] || $value == ' '* || $value == *' ' ]]; then
      err="$key contains unsupported characters or surrounding whitespace."
    else
      case "$key" in
        *_BASE_URL)
          [[ $value =~ ^https?://[^/@?#[:space:]]+(/[^?#[:space:]]*)?$ ]] ||
            err="Invalid $key. Include http:// or https:// (for example, http://127.0.0.1:1234/v1)." ;;
        *_MODEL)
          [[ ! $value =~ [[:space:]] && ${#value} -le 200 ]] ||
            err="Invalid $key. Model IDs cannot contain spaces." ;;
        OPENAI_API_STYLE)
          [[ $value =~ ^(responses|chat|anthropic)$ ]] ||
            err="Invalid $key. Enter responses, chat, or anthropic." ;;
        EMBEDDING_DIMENSIONS)
          [[ $value =~ ^[1-9][0-9]{0,3}$ && $value -le 8192 ]] ||
            err="Invalid $key. Enter an integer between 1 and 8192." ;;
        DEBUG_WEBCHAT_OWNER_ID)
          [[ $value =~ ^[1-9][0-9]{0,19}$ ]] ||
            err="Enter a positive numeric user ID." ;;
      esac
    fi
    if [[ -z $err ]]; then
      printf -v "$key" '%s' "$value"
      return 0
    fi
    if [[ $unattended == yes ]]; then
      die "$err"
    fi
    printf 'Mochi: %s\n' "$err" >&3
  done
}

check_docker() {
  local version info_out info_rc=0
  command -v docker >/dev/null || die "Install Docker with the Compose plugin first."
  version=$(docker compose version --short) || die "Docker Compose is unavailable."
  [[ $version =~ ^v?([0-9]+)\.([0-9]+)\.([0-9]+) ]] || die "Cannot determine Compose version."
  local major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
  (( major > 2 || (major == 2 && (minor > 24 || (minor == 24 && patch >= 4))) )) ||
    die "Docker Compose 2.24.4 or newer is required."
  info_out=$(docker info --format '{{.OSType}}' 2>&1) || info_rc=$?
  if (( info_rc != 0 )); then
    if [[ $info_out == *"permission denied"* ]]; then
      if id -nG 2>/dev/null | grep -qw docker; then
        die "Permission denied accessing the Docker socket. Check /var/run/docker.sock permissions and restart Docker."
      elif getent group docker 2>/dev/null | grep -Eq "[:,]$(id -un)(,|$)"; then
        die "Permission denied accessing the Docker socket. Your user is in the docker group, but this shell has not picked it up yet. Run 'newgrp docker' or open a new shell, then retry."
      else
        die "Permission denied accessing the Docker socket. Add your user to the docker group (or enable Docker Desktop WSL integration), open a new shell, and retry."
      fi
    fi
    die "Start a local Docker daemon running Linux containers and check your socket access."
  fi
  [[ $info_out == linux ]] ||
    die "Start a local Docker daemon running Linux containers and check your socket access."
}

main() {
  local dest="${HOME}/Mochi" repo=${MOCHI_REPO:-https://git.yuk1n0w.dev/yuk1n0w/Mochi.git}
  local telegram=no unattended=no start=yes platform uid gid docker_gid=0 token
  while (( $# )); do
    case $1 in
      --help|-h) usage; return ;;
      --dir) [[ -n ${2:-} ]] || die "--dir needs a path."; dest=$2; shift ;;
      --telegram) telegram=yes ;;
      --non-interactive) unattended=yes ;;
      --no-start) start=no ;;
      *) die "Unknown option. Use --help for usage." ;;
    esac
    shift
  done
  [[ ! -e $dest && ! -L $dest ]] || die "$dest already exists. Choose a new --dir or use ./update.sh for an existing installation."
  platform=$(uname -s)
  case $platform in
    Linux|Darwin) ;;
    *) die "Use Linux, macOS with OrbStack, or a WSL2 Linux shell on Windows." ;;
  esac
  for tool in git openssl; do
    command -v "$tool" >/dev/null || die "Install $tool first."
  done
  if [[ $start == yes ]]; then check_docker; fi
  uid=$(id -u)
  gid=$(id -g)
  if [[ $uid == 0 || $platform == Darwin ]]; then uid=1000; gid=1000; fi
  if [[ $platform == Linux && -S /var/run/docker.sock ]]; then
    docker_gid=$(stat -c %g /var/run/docker.sock)
  fi

  printf 'Mochi  •  %s\nLocal dashboard on 127.0.0.1:47863. Core mounts the Docker socket with host-level privileges.\n' "$dest"
  if [[ $unattended == no ]]; then
    { exec 3<>/dev/tty; } 2>/dev/null || die "A terminal is required. For automation use --non-interactive."
  fi
  ask OPENAI_BASE_URL 'Chat API base URL' 'https://api.openai.com/v1'
  ask OPENAI_API_STYLE 'Chat protocol (responses, chat, anthropic)' responses
  ask OPENAI_MODEL 'Chat model ID'
  ask OPENAI_API_KEY 'Chat API key' '' secret
  ask EMBEDDING_BASE_URL 'Embedding API base URL' "$OPENAI_BASE_URL"
  ask EMBEDDING_MODEL 'Embedding model ID' text-embedding-3-small
  ask EMBEDDING_DIMENSIONS 'Embedding vector dimensions' 1536
  ask EMBEDDING_API_KEY 'Embedding API key' '' secret
  if [[ $telegram == yes ]]; then
    ask DEBUG_WEBCHAT_OWNER_ID 'Your numeric Telegram user ID'
    ask TELEGRAM_BOT_TOKEN 'Telegram bot token' '' secret
  else
    ask DEBUG_WEBCHAT_OWNER_ID 'Numeric owner ID' 1
  fi
  if [[ $unattended == no ]]; then exec 3>&-; fi
  token=$(openssl rand -hex 32)
  [[ $token =~ ^[0-9a-f]{64}$ ]] || die "Could not generate a dashboard token."

  # Reserve a fresh directory. Never reuse another checkout or its credentials.
  # Clean up the empty/partial checkout if cloning fails before .env is written.
  created_dest=''
  cleanup_partial_dest() {
    if [[ -n ${created_dest:-} && -d $created_dest ]]; then
      cd / 2>/dev/null || true
      rm -rf -- "$created_dest"
    fi
  }
  trap cleanup_partial_dest EXIT
  (umask 077; mkdir -- "$dest")
  created_dest=$dest
  CDPATH='' cd -P -- "$dest"
  (umask 022; git clone --branch main --single-branch -- "$repo" . </dev/null) ||
    die "Clone failed. Verify Git access and retry."
  [[ -f compose.yaml && -f .env.example && -f Dockerfile ]] || die "Incomplete Mochi checkout."
  (umask 077; mkdir data sandboxes)
  if [[ $(id -u) == 0 ]]; then chown "$uid:$gid" data sandboxes; fi
  (
    umask 077
    set -C
    {
      for key in OPENAI_BASE_URL OPENAI_API_STYLE OPENAI_MODEL OPENAI_API_KEY \
                 EMBEDDING_BASE_URL EMBEDDING_MODEL EMBEDDING_DIMENSIONS EMBEDDING_API_KEY; do
        printf "%s='%s'\n" "$key" "${!key}"
      done
      if [[ $telegram == yes ]]; then
        printf "TELEGRAM_BOT_TOKEN='%s'\nTELEGRAM_ALLOWED_CHATS=%s\n" "$TELEGRAM_BOT_TOKEN" "$DEBUG_WEBCHAT_OWNER_ID"
      fi
      printf 'KAMAKURA_UID=%s\nKAMAKURA_GID=%s\nDOCKER_GID=%s\n' "$uid" "$gid" "$docker_gid"
      printf 'DEBUG_WEBCHAT=1\nDEBUG_WEBCHAT_HOST=0.0.0.0\nDEBUG_WEBCHAT_TUNNEL=0\n'
      printf 'DEBUG_WEBCHAT_OWNER_ID=%s\nDEBUG_WEBCHAT_TOKEN=%s\n' "$DEBUG_WEBCHAT_OWNER_ID" "$token"
    } > .env
  )
  created_dest=''
  trap - EXIT
  printf 'Configuration saved in %s/.env\n' "$PWD"
  if [[ $start == yes ]]; then
    # Ignore inherited settings that could expose the dashboard or override .env.
    unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
    unset DEBUG_WEBCHAT DEBUG_WEBCHAT_HOST DEBUG_WEBCHAT_TUNNEL DEBUG_WEBCHAT_OWNER_ID DEBUG_WEBCHAT_TOKEN
    unset DEBUG_WEBCHAT_BIND_ADDRESS DEBUG_WEBCHAT_PORT
    unset KAMAKURA_UID KAMAKURA_GID DOCKER_GID
    unset OPENAI_BASE_URL OPENAI_API_STYLE OPENAI_MODEL OPENAI_API_KEY
    unset EMBEDDING_BASE_URL EMBEDDING_MODEL EMBEDDING_DIMENSIONS EMBEDDING_API_KEY
    unset TELEGRAM_BOT_TOKEN TELEGRAM_ALLOWED_CHATS
    docker compose config --quiet
    local existing
    existing=$(docker compose ps -aq)
    [[ -z $existing ]] || die "This Compose project already has containers. Choose a unique project name before starting."
    docker compose up -d --build --wait --wait-timeout 180 </dev/null ||
      die "Startup failed. Check docker compose ps and the private core logs in $PWD."
    printf 'Mochi is ready at http://127.0.0.1:47863/\n'
  else
    printf 'To start:\n  cd %q && docker compose up -d --build --wait\n' "$PWD"
  fi
  printf 'Sign in with DEBUG_WEBCHAT_TOKEN from %s/.env. Keep this file and core logs private.\n' "$PWD"
}

main "$@"
