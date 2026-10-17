#!/bin/bash
set -euo pipefail
export DISPLAY=:99
export XDG_RUNTIME_DIR=/tmp/runtime-kamakura
export XDG_CONFIG_HOME=/work/.config
export XDG_CACHE_HOME=/work/.cache
export XDG_CURRENT_DESKTOP=XFCE
export XDG_SESSION_TYPE=x11
export XAUTHORITY=/tmp/kamakura.Xauthority
mkdir -p "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
chmod 700 "$XDG_RUNTIME_DIR"
# Remove only stale Chromium singleton metadata, never profile contents.
python3 - <<'PY'
import os
from pathlib import Path
profile = Path('/work/.chromium')
if profile.is_symlink():
    raise SystemExit('Chromium profile must not be a symlink')
for name in ('SingletonLock', 'SingletonCookie', 'SingletonSocket'):
    try:
        os.unlink(profile / name)
    except FileNotFoundError:
        pass
PY
touch "$XAUTHORITY"
xauth add "$DISPLAY" MIT-MAGIC-COOKIE-1 "$(mcookie)"
Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp -auth "$XAUTHORITY" &
xpid=$!
trap 'kill "$xpid" 2>/dev/null || true' EXIT
for i in {1..100}; do
  if xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$xpid" 2>/dev/null; then exit 1; fi
  sleep 0.1
done
exec dbus-run-session -- bash -c '
  # Tailscale userspace networking needs no TUN device or NET_ADMIN. Keep its
  # login/node state in /work so it survives container and image replacement.
  tailscale_daemon=""
  if command -v tailscaled >/dev/null 2>&1; then
  mkdir -p /run/tailscale /work/.local/state/tailscale
  tailscaled --tun=userspace-networking --port="${TAILSCALE_UDP_PORT:-41641}" \
    --statedir=/work/.local/state/tailscale \
    --socket=/run/tailscale/tailscaled.sock \
    --socks5-server=127.0.0.1:1055 \
    --outbound-http-proxy-listen=127.0.0.1:1055 \
    >/tmp/kamakura-tailscaled.log 2>&1 &
  tailscale_daemon=$!
  for i in {1..30}; do
    if test -S /run/tailscale/tailscaled.sock; then break; fi
    if ! kill -0 "$tailscale_daemon" 2>/dev/null; then break; fi
    sleep 0.1
  done
  fi
  xfce4-session &
  desktop=$!
  # Own-box X11 session only. No host endpoint, no approvals bypass or recording.
  export GTK_MODULES=gail:atk-bridge
  export QT_ACCESSIBILITY=1
  cua-driver telemetry disable >/tmp/kamakura-cua-telemetry.log 2>&1
  cua-driver serve --socket "$XDG_RUNTIME_DIR/cua-driver.sock" --permission-mode standard --no-overlay >/tmp/kamakura-cua.log 2>&1 &
  cua=$!
  for i in {1..100}; do
    if test -S "$XDG_RUNTIME_DIR/cua-driver.sock"; then break; fi
    if ! kill -0 "$cua" 2>/dev/null; then exit 1; fi
    sleep 0.1
  done
  test -S "$XDG_RUNTIME_DIR/cua-driver.sock" || exit 1
  /opt/desktop-venv/bin/python /opt/kamakura/desktop-worker.py &
  worker=$!
  # Internal-only access. No host ports are published; core authenticates links.
  x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -rfbport 5900 -localhost -forever -shared -nopw -quiet >/tmp/kamakura-vnc.log 2>&1 &
  vnc=$!
  test -n "${KAMAKURA_DESKTOP_PASSWORD:-}" || exit 1
  websockify --web=/usr/share/novnc --web-auth --auth-plugin=BasicHTTPAuth --auth-source="kamakura:$KAMAKURA_DESKTOP_PASSWORD" 6080 127.0.0.1:5900 >/tmp/kamakura-websockify.log 2>&1 &
  proxy=$!
  pids="$desktop $cua $worker $vnc $proxy"
  trap "kill $pids $tailscale_daemon 2>/dev/null || true" EXIT TERM INT
  wait -n $pids
'
