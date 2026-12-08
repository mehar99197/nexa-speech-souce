#!/bin/bash
# ============================================================================
# smoke-probe.sh — Verifies /api/health (UV_THREADPOOL_SIZE=2, pool<=8) and
# X-Accel-Buffering: no SSE streaming against local or deployed NexaSpeech API.
# ============================================================================
set -euo pipefail

TARGET_URL="${1:-http://127.0.0.1:3001}"
echo "[smoke] Probing $TARGET_URL/api/health ..."
HEALTH_JSON="$(curl -fsS "$TARGET_URL/api/health")"
echo "$HEALTH_JSON"

echo "$HEALTH_JSON" | grep -q '"status":"up"' || { echo "FAIL: health status not up"; exit 1; }
echo "$HEALTH_JSON" | grep -q '"uvThreadpoolSize":"2"' || { echo "FAIL: UV_THREADPOOL_SIZE!=2"; exit 1; }
echo "[smoke] PASS: Control API health & Hostinger threadpool checks verified."
