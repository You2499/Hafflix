#!/usr/bin/env bash
# Attach-only terminal dashboard: opens the Hafflix ops command center
# without touching running services. Safe to run any time.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"

BACKEND_HOST="${BACKEND_HOST:-127.0.0.1}"
BACKEND_PORT="${BACKEND_PORT:-8000}"
BACKEND_PYTHON="${BACKEND_PYTHON:-$BACKEND_DIR/.venv/bin/python}"
TUI_DB="${HAFFLIX_TUI_DB:-$BACKEND_DIR/cinema/cinema.db}"

[[ -x "$BACKEND_PYTHON" ]] || {
  printf 'dashboard.sh: backend virtualenv not found at %s\n' "$BACKEND_PYTHON" >&2
  exit 1
}

"$BACKEND_PYTHON" -c "import textual" >/dev/null 2>&1 || {
  printf 'dashboard.sh: Textual is not installed. Run: %s -m pip install "textual>=8,<9"\n' \
    "$BACKEND_PYTHON" >&2
  exit 1
}

[[ -f "$TUI_DB" ]] || {
  printf 'dashboard.sh: database not found at %s (is the stack running? try ./start.sh)\n' \
    "$TUI_DB" >&2
  exit 1
}

cd "$BACKEND_DIR"

exec "$BACKEND_PYTHON" -m app.tui \
  --db "$TUI_DB" \
  --backend-url "http://${BACKEND_HOST}:${BACKEND_PORT}" \
  --log-dir "$BACKEND_DIR/cinema/logs"
