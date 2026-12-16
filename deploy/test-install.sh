#!/usr/bin/env bash
# Offline smoke test: real Git and OpenSSL, no Docker daemon or network.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
docker_cli=$(command -v docker || true)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME="$tmp/home" MOCHI_REPO="$tmp/origin" PATH="$tmp/bin:$PATH"
mkdir "$tmp/bin" "$HOME" "$MOCHI_REPO"
git init -q -b main "$MOCHI_REPO"
cp "$root"/{compose.yaml,Dockerfile,.env.example} "$MOCHI_REPO/"
git -C "$MOCHI_REPO" add -f compose.yaml Dockerfile .env.example
git -C "$MOCHI_REPO" -c user.name=Fixture -c user.email=test@example.invalid commit -qm fixture

cat > "$tmp/bin/uname" <<'SH'
#!/usr/bin/env bash
echo Linux
SH
cat > "$tmp/bin/docker" <<'SH'
#!/usr/bin/env bash
set -eu
case "$*" in
  'compose version --short') echo "${VERSION:-v2.24.4}" ;;
  'info --format {{.OSType}}')
    if [[ -n ${DOCKER_INFO_ERR:-} ]]; then
      printf '%s\n' "$DOCKER_INFO_ERR" >&2
      exit 1
    fi
    echo linux ;;
  'compose config --quiet') test -s .env ;;
  'compose ps -aq') echo "${EXISTING:-}" ;;
  'compose up -d --build --wait --wait-timeout 180')
    test -z "${DEBUG_WEBCHAT_BIND_ADDRESS:-}"
    test -z "${DEBUG_WEBCHAT_TOKEN:-}"
    test -z "${OPENAI_BASE_URL:-}"
    test -d data && test -d sandboxes
    touch started
    exit "${START_EXIT:-0}" ;;
  *) exit 2 ;;
esac
SH
chmod +x "$tmp/bin/"*
export OPENAI_API_KEY='fixture-$dollar#hash' EMBEDDING_API_KEY='fixture-embedding'
export OPENAI_MODEL=fixture-chat DEBUG_WEBCHAT_BIND_ADDRESS=0.0.0.0

install_mochi() {
  # Match curl | bash, including when the directory contains spaces.
  cat "$root/install.sh" | bash -s -- --non-interactive "$@" > "$tmp/output" 2>&1
}

reject() {
  if install_mochi "$@"; then echo 'Expected installer to fail' >&2; exit 1; fi
}

VERSION=2.24.3 reject
EMBEDDING_API_KEY='' reject
OPENAI_MODEL=$'bad\nDEBUG_WEBCHAT_TOKEN=oops' reject
OPENAI_API_KEY="secret'broken" reject
DEBUG_WEBCHAT_OWNER_ID=-1 reject
[[ ! -e "$HOME/Mochi" ]]

install_mochi || { cat "$tmp/output" >&2; exit 1; }
cd "$HOME/Mochi"
[[ -f started ]]
grep -Fxq "OPENAI_API_KEY='$OPENAI_API_KEY'" .env
grep -Fxq 'DEBUG_WEBCHAT_OWNER_ID=1' .env
grep -Fxq 'DEBUG_WEBCHAT_TUNNEL=0' .env
grep -Eq '^DEBUG_WEBCHAT_TOKEN=[0-9a-f]{64}$' .env
if [[ -n $docker_cli ]] && "$docker_cli" compose version >/dev/null 2>&1; then
  # Validate the generated env and the actual project Compose file without a daemon.
  (unset DEBUG_WEBCHAT_BIND_ADDRESS OPENAI_MODEL; "$docker_cli" compose config --quiet)
fi
if grep -Eq 'fixture-|DEBUG_WEBCHAT_TOKEN=[a-f0-9]' "$tmp/output"; then exit 1; fi
if [[ $OSTYPE == linux* ]]; then [[ $(stat -c %a .env) == 600 ]]; fi
cp .env "$tmp/saved"
reject
cmp .env "$tmp/saved"

target="$HOME/second checkout"
DEBUG_WEBCHAT_OWNER_ID=42 TELEGRAM_BOT_TOKEN=fixture-telegram install_mochi --dir "$target" --telegram --no-start ||
  { cat "$tmp/output" >&2; exit 1; }
grep -Fxq 'TELEGRAM_ALLOWED_CHATS=42' "$target/.env"
grep -Fxq "TELEGRAM_BOT_TOKEN='fixture-telegram'" "$target/.env"
[[ ! -e "$target/started" ]]
START_EXIT=1 reject --dir "$HOME/failed"
grep -Fq 'Startup failed' "$tmp/output"
if grep -Fq 'Mochi is ready' "$tmp/output"; then exit 1; fi
EXISTING=fixture-id reject --dir "$HOME/collision"
[[ ! -e "$HOME/collision/started" ]]

# Custom OPENAI_BASE_URL defaults EMBEDDING_BASE_URL to the same URL.
OPENAI_BASE_URL='http://127.0.0.1:1234/v1' OPENAI_API_STYLE=chat DEBUG_WEBCHAT_TOKEN=leaked-env \
  install_mochi --dir "$HOME/custom-url" --no-start || { cat "$tmp/output" >&2; exit 1; }
grep -Fxq "OPENAI_BASE_URL='http://127.0.0.1:1234/v1'" "$HOME/custom-url/.env"
grep -Fxq "EMBEDDING_BASE_URL='http://127.0.0.1:1234/v1'" "$HOME/custom-url/.env"

# Failed clone cleans up the freshly created empty directory so retries work.
MOCHI_REPO="$tmp/nonexistent-origin" reject --dir "$HOME/clone-fail" --no-start
[[ ! -e "$HOME/clone-fail" ]]

# Docker socket permission denied gives an actionable diagnostic.
DOCKER_INFO_ERR='permission denied while trying to connect to the docker API at unix:///var/run/docker.sock' \
  reject --dir "$HOME/perm-fail"
grep -Fq 'Permission denied accessing the Docker socket' "$tmp/output"

cd "$root"
echo 'Installer checks passed.'
