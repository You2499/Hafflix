#!/usr/bin/env bash
# Stop the Hafflix stack (backend, frontends, worker, dashboards),
# including stacks left running after detaching from the dashboard.
set -uo pipefail

BACKEND_PORT="${BACKEND_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"
PUBLIC_FRONTEND_PORT="${PUBLIC_FRONTEND_PORT:-3001}"

stopped=0

for port in "$BACKEND_PORT" "$FRONTEND_PORT" "$PUBLIC_FRONTEND_PORT"; do
  pids=$(lsof -ti:"$port" 2>/dev/null || true)

  if [[ -n "$pids" ]]; then
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null || true
    stopped=1
    printf 'stop.sh: stopped process on port %s (PID: %s)\n' "$port" "$pids"
  fi
done

for pattern in "app.worker.cli" "app.tui"; do
  pids=$(pgrep -f "$pattern" 2>/dev/null || true)

  if [[ -n "$pids" ]]; then
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null || true
    stopped=1
    printf 'stop.sh: stopped %s (PID: %s)\n' "$pattern" "$pids"
  fi
done

if [[ "$stopped" -eq 0 ]]; then
  printf 'stop.sh: nothing running.\n'
fi
