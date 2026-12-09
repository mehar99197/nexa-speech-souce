#!/bin/bash
# ============================================================================
# run-api.sh — Hostinger CloudLinux 1-minute cron keepalive for NexaSpeech API
# Enforces UV_THREADPOOL_SIZE=2, closes inherited cron lock FDs, and probes Unix socket.
# ============================================================================
set -u

BASE="${NEXA_DOMAIN_DIR:-$HOME/domains/nexaspeech.com}"
APP_DIR="$BASE/nexaspeech-api"
LOG_DIR="$BASE/logs"
LOG="$LOG_DIR/api.log"
PIDFILE="$APP_DIR/.api.pid"
LOCKFILE="$APP_DIR/.run-api.lock"
NODE="${NEXA_NODE_BIN:-/opt/alt/alt-nodejs22/root/usr/bin/node}"
MAX_LOG_BYTES=$((50 * 1024 * 1024))

unset RATE_LIMIT_DISABLED BIND_HOST
# SECURITY (round 2, N-01): NODE_ENV must be production here. The old script
# unset it, so hardened mode depended entirely on FRONTEND_URL being a public
# host — a deploy with FRONTEND_URL unset booted NON-hardened on public dev
# secrets. Hardened mode is now explicit (NODE_ENV=production / HARDENED=1),
# and this script sets it. The .env file may still override secrets, but it
# cannot silently downgrade the deployment to dev defaults.
export NODE_ENV=production
export UV_THREADPOOL_SIZE=2

mkdir -p "$LOG_DIR" || exit 1
exec 9>"$LOCKFILE" || exit 1
flock -n 9 || exit 0

[ -f "$APP_DIR/.env" ] && chmod 600 "$APP_DIR/.env" 2>/dev/null
SOCKET="$(sed -n 's/^LISTEN_SOCKET=//p' "$APP_DIR/.env" 2>/dev/null | tail -n 1 | tr -d "\r\"'")"

healthy() {
  if [ -n "$SOCKET" ]; then
    curl -fsS --max-time 5 --unix-socket "$SOCKET" -H 'X-Forwarded-For: 127.0.0.1' "http://localhost/api/health" >/dev/null 2>&1
  else
    curl -fsS --max-time 5 "http://127.0.0.1:3001/api/health" >/dev/null 2>&1
  fi
}

if healthy; then
  size=$(stat -c%s "$LOG" 2>/dev/null || echo 0)
  if [ "$size" -ge "$MAX_LOG_BYTES" ]; then
    cp -f "$LOG" "$LOG.1" 2>/dev/null && : > "$LOG"
  fi
  exit 0
fi

cd "$APP_DIR" || exit 1
(
  for fd in /proc/$BASHPID/fd/*; do
    fd=${fd##*/}
    [ "$fd" -gt 2 ] && eval "exec $fd>&-"
  done
  exec nohup "$NODE" src/server.js
) >> "$LOG" 2>&1 < /dev/null &
echo "$!" > "$PIDFILE"
exit 0
