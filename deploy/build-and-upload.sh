#!/bin/bash
# ============================================================================
# build-and-upload.sh — Builds public-web, studio (/app), admin-dashboard (/admin),
# and control-api locally, then deploys via rsync without touching remote `.env`.
# ============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/3] Building shared contracts, Hyperframes engine, Studio (/app), Admin (/admin), and Public Web..."
corepack pnpm build

STAGE_DIR="$ROOT_DIR/dist/hostinger-stage"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/public_html/app" "$STAGE_DIR/public_html/admin"

cp -R apps/public-web/dist/* "$STAGE_DIR/public_html/"
cp -R apps/studio/dist/* "$STAGE_DIR/public_html/app/"
cp -R apps/admin-dashboard/dist/* "$STAGE_DIR/public_html/admin/"
cp deploy/hostinger/api-proxy.php "$STAGE_DIR/public_html/api-proxy.php"

if [ "${DEPLOY_HTACCESS:-0}" = "1" ]; then
  cp deploy/hostinger/public_html.htaccess "$STAGE_DIR/public_html/.htaccess"
fi

echo "[2/3] Hostinger webroot staged cleanly at $STAGE_DIR/public_html"

if [ -z "${REMOTE_SSH:-}" ]; then
  echo "[3/3] REMOTE_SSH unset — dry-run local staging complete. Set REMOTE_SSH=user@host to rsync live."
  exit 0
fi

REMOTE_BASE="${REMOTE_BASE:-domains/nexaspeech.com}"
rsync -az --delete-after \
  --exclude '.htaccess' \
  "$STAGE_DIR/public_html/" "$REMOTE_SSH:~/$REMOTE_BASE/public_html/"

rsync -az --delete-after \
  --exclude '.env' \
  --exclude '.api.pid' \
  --exclude '.run-api.lock' \
  services/control-api/ "$REMOTE_SSH:~/$REMOTE_BASE/nexaspeech-api/"

echo "[3/3] Remote rsync upload complete."
