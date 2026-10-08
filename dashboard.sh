#!/usr/bin/env bash
# ==============================================================================
# HAFFLIX CINEMA · STUDIO COMMAND CENTER (INK REACT TUI)
# Attach-only terminal dashboard: opens the Hafflix ops command center
# without touching running services. Safe to run at any time.
# ==============================================================================
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TUI_DIR="$ROOT_DIR/tui"
BACKEND_DIR="$ROOT_DIR/backend"

BACKEND_HOST="${BACKEND_HOST:-127.0.0.1}"
BACKEND_PORT="${BACKEND_PORT:-8000}"
TUI_DB="${HAFFLIX_TUI_DB:-$BACKEND_DIR/cinema/cinema.db}"
LOG_DIR="${HAFFLIX_LOG_DIR:-$BACKEND_DIR/cinema/logs}"
# A literal ~/... (quoted or exported) never expands in shell assignment —
# that failure mode shows an empty dashboard universe, so expand it here.
case "$TUI_DB" in "~"|"~"/*) TUI_DB="${HOME}${TUI_DB#\~}" ;; esac
case "$LOG_DIR" in "~"|"~"/*) LOG_DIR="${HOME}${LOG_DIR#\~}" ;; esac

command -v node >/dev/null 2>&1 || {
  printf 'dashboard.sh: Node.js (v22+) is required to run the Hafflix TUI dashboard.\n' >&2
  exit 1
}

if [[ ! -f "$TUI_DIR/dist/index.js" ]]; then
  printf 'dashboard.sh: building Hafflix Studio TUI bundle...\n'
  (cd "$TUI_DIR" && npm run build) >/dev/null 2>&1 || {
    printf 'dashboard.sh: failed to build TUI bundle. Run: cd tui && npm install && npm run build\n' >&2
    exit 1
  }
fi

export HAFFLIX_TUI_DB="$TUI_DB"
export BACKEND_URL="http://${BACKEND_HOST}:${BACKEND_PORT}"
export LOG_DIR="$LOG_DIR"

exec node "$TUI_DIR/dist/index.js" \
  --db "$TUI_DB" \
  --backend-url "http://${BACKEND_HOST}:${BACKEND_PORT}" \
  --log-dir "$LOG_DIR" \
  "$@"
