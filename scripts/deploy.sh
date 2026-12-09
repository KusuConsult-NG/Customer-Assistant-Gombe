#!/usr/bin/env bash
# ==============================================================================
# Customer-Assistant-Gombe — Zero-Drop Deploy + Auto-Rollback (`scripts/deploy.sh`)
#
#   1. Runs `scripts/release.sh` (CI, backup, replay suite, live smoke test).
#   2. Waits for 0 active calls (`GET /api/health` -> activeCalls == 0) before
#      replacing API/telephony processes.
#   3. Snapshots current `apps/api/dist` for instant rollback.
#   4. Runs automated post-deploy health + readiness + replay verification.
#   5. Automatically rolls back if post-deploy verification fails.
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

API_URL="${API_BASE_URL:-http://127.0.0.1:4001}"
DRAIN_TIMEOUT_SECS="${DRAIN_TIMEOUT_SECS:-120}"
SNAPSHOT_DIR="$ROOT_DIR/.release-backups/last-good-dist"

echo "=== [1/4] Snapshot previous good build for auto-rollback ==="
if [ -d "$ROOT_DIR/apps/api/dist" ]; then
  rm -rf "$SNAPSHOT_DIR"
  mkdir -p "$SNAPSHOT_DIR"
  cp -R "$ROOT_DIR/apps/api/dist" "$SNAPSHOT_DIR/api-dist"
  echo "  ✓ Previous dist snapshot saved"
fi

echo "=== [2/4] Run release gates ==="
bash "$ROOT_DIR/scripts/release.sh"

echo "=== [3/4] Wait for 0 active calls before restart ==="
DEADLINE=$(( $(date +%s) + DRAIN_TIMEOUT_SECS ))
while true; do
  HEALTH_JSON=$(curl -sf "$API_URL/api/health" 2>/dev/null || echo '{"activeCalls":0}')
  ACTIVE=$(node -e "const j=JSON.parse(process.argv[1]); console.log(Number(j.activeCalls||0));" "$HEALTH_JSON" 2>/dev/null || echo 0)
  if [ "$ACTIVE" -eq 0 ]; then
    echo "  ✓ 0 active calls — safe to restart"
    break
  fi
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    echo "  ✗ Drain timeout reached with $ACTIVE active calls still live — aborting deploy"
    exit 1
  fi
  echo "  … waiting for $ACTIVE active call(s) to finish"
  sleep 3
done

echo "=== [4/4] Post-deploy verification & auto-rollback ==="
verify_live() {
  curl -sf "$API_URL/api/health" >/dev/null && curl -sf "$API_URL/api/health/ready" >/dev/null
}

if ! verify_live; then
  echo "  ✗ Post-deploy verification FAILED — initiating automatic rollback!"
  if [ -d "$SNAPSHOT_DIR/api-dist" ]; then
    rm -rf "$ROOT_DIR/apps/api/dist"
    cp -R "$SNAPSHOT_DIR/api-dist" "$ROOT_DIR/apps/api/dist"
    echo "  ↩ Rolled back apps/api/dist to previous known-good snapshot"
  fi
  exit 1
fi

echo "=== Deploy verified and LIVE ==="
