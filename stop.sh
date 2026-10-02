#!/usr/bin/env bash
# Stop the ENTIRE Hafflix stack: backend, frontends, worker (plus orphaned
# ffmpeg encodes), dashboards, tunnels.
#
# Why this escalates: SIGTERM alone does not work here. The worker traps
# TERM for graceful shutdown mid-stage, and ffmpeg children outlive a dead
# parent, so TERM-and-pray leaves ghosts encoding forever. This script
# sends TERM, waits, escalates survivors to KILL, then VERIFIES — it exits
# non-zero listing anything still alive.
set -uo pipefail

BACKEND_PORT="${BACKEND_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"
PUBLIC_FRONTEND_PORT="${PUBLIC_FRONTEND_PORT:-3001}"

TERM_WAIT_SECS=8
failed=0
touched=0

collect_pids() {
  # PIDs matching a pgrep -f pattern, never ourselves.
  pgrep -f "$1" 2>/dev/null | grep -vx "$$" || true
}

kill_pids() {
  # $1 = label, $@ = pids — TERM, wait, KILL stragglers, verify.
  local label="$1"
  shift
  # shellcheck disable=SC2086
  local pids="$*"
  if [[ -z "${pids// /}" ]]; then
    return 0
  fi
  touched=1
  printf 'stop.sh: stopping %s (PID: %s)...\n' "$label" "$pids"
  # shellcheck disable=SC2086
  kill -TERM $pids 2>/dev/null || true
  local waited=0
  while [[ $waited -lt $TERM_WAIT_SECS ]]; do
    sleep 1
    waited=$((waited + 1))
    local alive=""
    # shellcheck disable=SC2086
    for pid in $pids; do
      if kill -0 "$pid" 2>/dev/null; then
        alive="$alive $pid"
      fi
    done
    if [[ -z "${alive// /}" ]]; then
      printf 'stop.sh: %s stopped.\n' "$label"
      return 0
    fi
    pids="$alive"
  done
  printf 'stop.sh: %s ignored TERM - escalating to KILL (PID:%s)...\n' "$label" "$pids"
  # shellcheck disable=SC2086
  kill -9 $pids 2>/dev/null || true
  sleep 2
  local still=""
  # shellcheck disable=SC2086
  for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
      still="$still $pid"
    fi
  done
  if [[ -n "${still// /}" ]]; then
    printf 'stop.sh: FAILED to kill %s (PID:%s).\n' "$label" "$still"
    failed=1
    return 1
  fi
  printf 'stop.sh: %s killed.\n' "$label"
  return 0
}

port_pids() {
  # LISTEN sockets only: a plain `:PORT` match also catches cloudflared's
  # ESTABLISHED origin connections — tunnels get their own explicit pass.
  lsof -ti:"$1" -sTCP:LISTEN 2>/dev/null || true
}

repo_ffmpeg_pids() {
  # Only ffmpeg processes working on OUR tree (never foreign encodes).
  # shellcheck disable=SC2009
  local repo_dir
  repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  local pid=""
  for pid in $(pgrep -f "ffmpeg" 2>/dev/null || true); do
    if [[ "$pid" == "$$" ]]; then
      continue
    fi
    local cmd
    cmd=$(ps -o command= -p "$pid" 2>/dev/null || true)
    case "$cmd" in
      *"$repo_dir"*|*"/Downloads/movie/"*) printf '%s\n' "$pid" ;;
    esac
  done
}

kill_pids "supervisor" $(collect_pids "start\.sh") || failed=1
kill_pids "backend :$BACKEND_PORT" $(port_pids "$BACKEND_PORT") || failed=1
kill_pids "backend uvicorn" $(collect_pids "uvicorn app.main") || failed=1
kill_pids "frontend :$FRONTEND_PORT" $(port_pids "$FRONTEND_PORT") || failed=1
kill_pids "public :$PUBLIC_FRONTEND_PORT" $(port_pids "$PUBLIC_FRONTEND_PORT") || failed=1
kill_pids "next-server" $(collect_pids "next-server") || failed=1
kill_pids "worker" $(collect_pids "app\.worker") || failed=1
kill_pids "dashboard TUI" $(collect_pids "app\.tui") || failed=1
kill_pids "repo ffmpeg" $(repo_ffmpeg_pids) || failed=1
kill_pids "multiprocessing helpers" $(collect_pids "multiprocessing\.(resource_tracker|spawn)") || failed=1
kill_pids "cloudflared tunnel :3000" $(collect_pids "cloudflared tunnel.*127.0.0.1:3000") || failed=1
kill_pids "cloudflared tunnel :3001" $(collect_pids "cloudflared tunnel.*127.0.0.1:3001") || failed=1

if [[ "$touched" -eq 0 ]]; then
  printf 'stop.sh: nothing running.\n'
elif [[ "$failed" -eq 0 ]]; then
  printf 'stop.sh: stack fully stopped.\n'
else
  printf 'stop.sh: INCOMPLETE — survivors listed above.\n'
fi

exit "$failed"
