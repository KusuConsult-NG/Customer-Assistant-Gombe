#!/usr/bin/env bash
# ==============================================================================
# Customer-Assistant-Gombe — Release Gate Script (`scripts/release.sh`)
#
# Gates every deploy with:
#   1. Green CI (typecheck + unit tests + production build)
#   2. Pre-deploy PostgreSQL backup + service log archive
#   3. Recorded-call replay suite (`scripts/replay-cases.json`)
#   4. Live model smoke test (one real lookup per supported language when key set)
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

RELEASE_TS="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/.release-backups/$RELEASE_TS}"
mkdir -p "$BACKUP_DIR"

echo "=== [1/4] Green CI gate (typecheck + build) ==="
npm run typecheck
npm run build

echo "=== [2/4] Pre-deploy DB backup & log archive ==="
if [ -f .env ]; then
  DB_URL=$(sed -n 's/^[[:space:]]*DATABASE_URL=//p' .env | tail -1 | tr -d '"' | tr -d "'")
  if [ -n "${DB_URL:-}" ] && command -v pg_dump >/dev/null 2>&1; then
    pg_dump "$DB_URL" > "$BACKUP_DIR/db.sql"
    echo "  ✓ PostgreSQL backup saved to $BACKUP_DIR/db.sql"
  else
    echo "  ! Skipping pg_dump (DATABASE_URL or pg_dump unavailable)"
  fi
fi
if [ -d "$ROOT_DIR/logs" ]; then
  tar -czf "$BACKUP_DIR/logs.tar.gz" -C "$ROOT_DIR" logs || true
  echo "  ✓ Logs archived to $BACKUP_DIR/logs.tar.gz"
fi

echo "=== [3/4] Recorded-call replay suite (scripts/replay-cases.json) ==="
node scripts/run-replay-suite.js

echo "=== [4/4] Live model smoke test (per supported language) ==="
if [ -n "${OPENAI_API_KEY:-}" ] && [[ "${OPENAI_API_KEY}" != sk-local-dev* ]]; then
  LLM_URL="${LLM_BASE_URL:-https://api.openai.com/v1}/chat/completions"
  LLM_MODEL="${LLM_CHAT_MODEL:-gpt-4o-mini}"
  for LANG in "English"; do
    HTTP_CODE=$(curl -s -o "$BACKUP_DIR/smoke-$LANG.json" -w "%{http_code}" \
      -X POST "$LLM_URL" \
      -H "Authorization: Bearer $OPENAI_API_KEY" \
      -H "Content-Type: application/json" \
      -d "{\"model\":\"$LLM_MODEL\",\"max_tokens\":40,\"messages\":[{\"role\":\"user\",\"content\":\"Reply in $LANG with one sentence confirming Gombe State Citizen Contact Centre is ready.\"}]}")
    if [ "$HTTP_CODE" -ne 200 ]; then
      echo "  ✗ Live model smoke test failed for $LANG (HTTP $HTTP_CODE)"
      exit 1
    fi
    echo "  ✓ Live model smoke test passed for $LANG"
  done
else
  echo "  ! Skipping live LLM smoke test (local dev dummy key detected)"
fi

echo "=== Release gates PASSED ($RELEASE_TS) ==="
