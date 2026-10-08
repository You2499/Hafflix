#!/usr/bin/env bash
set -Eeuo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"

BACKEND_HOST="${BACKEND_HOST:-127.0.0.1}"
BACKEND_PORT="${BACKEND_PORT:-8000}"

# Local development frontend
FRONTEND_HOST="${FRONTEND_HOST:-127.0.0.1}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"

# Production frontend exposed publicly (dual-stack IPv6/IPv4)
PUBLIC_FRONTEND_HOST="${PUBLIC_FRONTEND_HOST:-::}"
PUBLIC_FRONTEND_PORT="${PUBLIC_FRONTEND_PORT:-3001}"

BACKEND_ORIGIN="${BACKEND_ORIGIN:-http://${BACKEND_HOST}:${BACKEND_PORT}}"
WORKER_POLL_INTERVAL="${CINEMA_WORKER_POLL_INTERVAL:-2}"
START_WORKER="${CINEMA_START_WORKER:-auto}"

# Guard: an explicit BACKEND_ORIGIN pointing at a different host/port than
# BACKEND_HOST/BACKEND_PORT silently splits the stack (Next rewrites would
# target a dead backend). Fail fast with a clear message.
if [[ "$BACKEND_ORIGIN" != *"$BACKEND_HOST:$BACKEND_PORT"* ]]; then
  printf 'start.sh: WARNING: BACKEND_ORIGIN=%s does not match BACKEND_HOST:BACKEND_PORT=%s:%s\n' \
    "$BACKEND_ORIGIN" "$BACKEND_HOST" "$BACKEND_PORT" >&2
  printf 'start.sh: Next.js /api + /media rewrites will target BACKEND_ORIGIN. Unset BACKEND_ORIGIN to follow host/port.\n' >&2
fi

BACKEND_PYTHON="${BACKEND_PYTHON:-$BACKEND_DIR/.venv/bin/python}"
NEXT_BIN="$FRONTEND_DIR/node_modules/.bin/next"
LOG_DIR="$BACKEND_DIR/cinema/logs"
TAILSCALE_BIN="${TAILSCALE_BIN:-tailscale}"
# Public serving rides Tailscale Funnel (stable ts.net URL) instead of
# Cloudflare quick tunnels (random hostname on every reconnect). Funnel is
# supervised like any other service, except stop/shutdown NEVER kills it:
# it lives 24/7 while the Mac is on. See cleanup() below.
FUNNEL_PORT="${PUBLIC_FRONTEND_PORT:-3001}"

fail() {
  printf 'start.sh: %s\n' "$1" >&2
  exit 1
}

NO_DASHBOARD=0

for arg in "$@"; do
  case "$arg" in
    --no-dashboard)
      NO_DASHBOARD=1
      ;;
    -h|--help)
      printf 'Usage: ./start.sh [--no-dashboard]\n'
      printf '\nStarts backend :8000, worker, frontend :3000/:3001, then opens\n'
      printf 'the fullscreen terminal dashboard (skipped without a TTY or\n'
      printf 'with --no-dashboard / HAFFLIX_NO_DASHBOARD=1).\n'
      printf 'In the dashboard: q detaches, s or Ctrl+C quits (stack stops).\n'
      exit 0
      ;;
    *)
      fail "unknown argument: $arg (only --no-dashboard is supported)"
      ;;
  esac
done

[[ -x "$BACKEND_PYTHON" ]] || fail \
  "backend virtualenv not found at $BACKEND_PYTHON. Run: cd backend && python3 -m venv .venv && .venv/bin/python -m pip install -e '.[test]'"

[[ -x "$NEXT_BIN" ]] || fail \
  "frontend dependencies not found. Run: cd frontend && npm install"

has_binary() {
  local command_name="$1"

  if [[ "$command_name" = */* ]]; then
    [[ -x "$command_name" ]]
  else
    command -v "$command_name" >/dev/null 2>&1
  fi
}

start_public_frontend() {
  (
    cd "$FRONTEND_DIR"

    exec env \
      BACKEND_ORIGIN="$BACKEND_ORIGIN" \
      NEXT_DIST_DIR=".next-prod" \
      "$NEXT_BIN" start \
      --hostname "$PUBLIC_FRONTEND_HOST" \
      --port "$PUBLIC_FRONTEND_PORT"

  ) >>"$LOG_DIR/public-frontend.log" 2>&1 &

  public_frontend_pid=$!
}

# ---------------------------------------------------------------------------
# Tailscale Funnel — stable public URL for the :3001 production frontend.
# Idempotent: if something already serves the funnel URL, hands off.
# Never blocks the boot: a missing/broken tailscale only costs the public
# link, never the local stack. First-ever run may need one interactive
# `tailscale funnel 3001` approval (browser); after that this is headless.
# ---------------------------------------------------------------------------

funnel_base_url() {
  # Stable address derived from our own MagicDNS name — independent of any
  # daemon's serve-config visibility (which has lied before). Empty when
  # tailscale is down/unauthenticated.
  command -v "$TAILSCALE_BIN" >/dev/null 2>&1 || return 1
  "$TAILSCALE_BIN" status --json 2>/dev/null | python3 -c \
    'import json,sys
try:
    name = json.load(sys.stdin).get("Self", {}).get("DNSName", "")
    name = name.rstrip(".")
    print(f"https://{name}" if name else "")
except Exception:
    pass' 2>/dev/null
}

funnel_serving() {
  # Truth-based: the URL itself must answer. Process-table and
  # `funnel status` checks both proved unreliable (a live process can hold
  # a dead listener and vice versa). Only used at boot + every 30s in the
  # supervisor, never per-second.
  local url
  url=$(funnel_base_url)
  [[ -n "$url" ]] && curl -fsS -o /dev/null --connect-timeout 3 --max-time 8 "$url/" 2>/dev/null
}

funnel_url() {
  local url
  url=$(funnel_base_url)
  if [[ -n "$url" ]] && curl -fsS -o /dev/null --connect-timeout 3 --max-time 8 "$url/" 2>/dev/null; then
    printf '%s' "$url"
  fi
  return 0
}

start_funnel() {
  command -v "$TAILSCALE_BIN" >/dev/null 2>&1 || return 1
  # Single owner: kill any stale funnel copies first (a previous boot, a
  # manual terminal run, or our own failed spawns). The URL is stable so
  # this costs one blip, never a rotation.
  # shellcheck disable=SC2086
  pkill -f "tailscale funnel" 2>/dev/null || true
  sleep 1
  # Attached (NOT --bg detached): stdout lands in funnel.log where the
  # dashboard Serve tab tails it. stdin closed so a first-run approval
  # prompt fails fast instead of wedging the boot; supervisor retries.
  "$TAILSCALE_BIN" funnel --yes "$FUNNEL_PORT" \
    >>"$LOG_DIR/funnel.log" 2>&1 < /dev/null &
  funnel_pid=$!
}

# Timestamped funnel lifecycle line, in the daemon's own YYYY/MM/DD
# HH:MM:SS shape so the dashboard Serve tab parses real event times.
flog() {
  printf '%s %s\n' "$(date '+%Y/%m/%d %H:%M:%S')" "$*" >>"$LOG_DIR/funnel.log"
}

public_frontend_healthy() {
  curl -fsS --connect-timeout 2 --max-time 5 \
    "http://${FRONTEND_HOST}:${PUBLIC_FRONTEND_PORT}/" \
    -o /dev/null
}

WORKER_ENABLED=1

case "$START_WORKER" in
  0|false|no)
    WORKER_ENABLED=0
    ;;

  1|true|yes)
    for tool in \
      "${CINEMA_FFMPEG_BINARY:-ffmpeg}" \
      "${CINEMA_FFPROBE_BINARY:-ffprobe}" \
      "${CINEMA_SHAKA_PACKAGER_BINARY:-packager}"
    do
      has_binary "$tool" || fail \
        "worker requested but required media tool '$tool' is unavailable"
    done
    ;;

  auto)
    for tool in \
      "${CINEMA_FFMPEG_BINARY:-ffmpeg}" \
      "${CINEMA_FFPROBE_BINARY:-ffprobe}" \
      "${CINEMA_SHAKA_PACKAGER_BINARY:-packager}"
    do
      if ! has_binary "$tool"; then
        WORKER_ENABLED=0

        printf 'start.sh: worker disabled; media tool unavailable: %s\n' "$tool" >&2
        printf 'start.sh: install FFmpeg, FFprobe, and Shaka Packager or use CINEMA_START_WORKER=0/1 explicitly.\n' >&2

        break
      fi
    done
    ;;

  *)
    fail "CINEMA_START_WORKER must be auto, 0, or 1"
    ;;
esac

mkdir -p "$LOG_DIR"

# ---------------------------------------------------------------------------
# Log rotation — every log below is appended across boots and would grow
# forever (backend access log alone passed 23k lines). On boot, rotate any
# file over 10MB, keeping 3 generations. Fresh boot, bounded disk.
# ---------------------------------------------------------------------------

rotate_logs() {
  for logfile in backend.log worker.log frontend.log public-frontend.log supervisor.log funnel.log; do
    local path="$LOG_DIR/$logfile"
    if [[ -f "$path" ]]; then
      local size
      size=$(stat -f %z "$path" 2>/dev/null || echo 0)
      if [[ "$size" -gt 10485760 ]]; then
        rm -f "$path.3"
        [[ -f "$path.2" ]] && mv "$path.2" "$path.3"
        [[ -f "$path.1" ]] && mv "$path.1" "$path.2"
        mv "$path" "$path.1"
        printf 'start.sh: rotated %s (%s bytes)\n' "$logfile" "$size" >&2
      fi
    fi
  done
}

rotate_logs

# Clear stale processes via stop.sh (TERM → wait → KILL escalation with
# verification — plain TERM never sufficed: the worker traps it mid-stage
# and orphaned ffmpeg encodes outlive everything). Aborts the boot if
# anything survives.
"$ROOT_DIR/stop.sh"

backend_pid=''
worker_pid=''
frontend_pid=''
public_frontend_pid=''
funnel_pid=''
monitor_pid=''

cleanup() {
  local status=$?

  trap - EXIT INT TERM

  # Escalating stop: plain TERM is ignored mid-stage by the worker and
  # never reaches orphaned ffmpeg children, so wait, KILL, then verify —
  # the same guarantee stop.sh gives (Ctrl+C must actually stop all).
  stop_pids() {
    local label="$1"
    shift
    # shellcheck disable=SC2086
    local pids="$*"
    if [[ -z "${pids// /}" ]]; then
      return 0
    fi
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null || true
    local waited=0
    while [[ $waited -lt 8 ]]; do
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
        return 0
      fi
      pids="$alive"
    done
    # shellcheck disable=SC2086
    kill -9 $pids 2>/dev/null || true
    sleep 2
  }

  stop_pids "services" \
    "$public_frontend_pid" \
    "$frontend_pid" \
    "$worker_pid" \
    "$backend_pid"
  # NOTE: funnel_pid is deliberately NOT stopped here. Funnel runs 24/7
  # while the Mac is on (public link must survive stack restarts); a fresh
  # boot hands off to it via ensure logic (funnel_serving check).
  # Tracked PIDs are unreliable for services that fork or get replaced:
  # Next's :3001 launcher hands the listener to a child (the $! parent may
  # already be gone) and the supervisor replaces dead tunnel connectors
  # with new PIDs. Sweep our three ports plus our exact tunnel invocation
  # so Ctrl+C never strands a listener or a tunnel that the next boot (or
  # rebuild's tunnel guard) would trip over. Same scope as stop.sh,
  # best-effort, never fails. (Port sweep covers our listeners; the tunnel
  # pattern is pinned to our --url so no foreign tunnel is touched.)
  for sweep_port in "$BACKEND_PORT" "$FRONTEND_PORT" "$PUBLIC_FRONTEND_PORT"; do
    # shellcheck disable=SC2086
    sweep_pids=$(lsof -ti:"$sweep_port" -sTCP:LISTEN 2>/dev/null || true)
    if [[ -n "${sweep_pids//[[:space:]]/}" ]]; then
      # shellcheck disable=SC2086
      kill -TERM $sweep_pids 2>/dev/null || true
    fi
  done
  sleep 2
  for sweep_port in "$BACKEND_PORT" "$FRONTEND_PORT" "$PUBLIC_FRONTEND_PORT"; do
    # shellcheck disable=SC2086
    sweep_pids=$(lsof -ti:"$sweep_port" -sTCP:LISTEN 2>/dev/null || true)
    if [[ -n "${sweep_pids//[[:space:]]/}" ]]; then
      # shellcheck disable=SC2086
      kill -9 $sweep_pids 2>/dev/null || true
    fi
  done
  # Funnel is NEVER swept: it intentionally outlives the stack (24/7 rule).
  # (The old cloudflared sweep lived here and died with quick tunnels.)
  # ffmpeg outlives dead parents and answers to no supervisor — reap any
  # encode working on our tree, same scope as stop.sh.
  # shellcheck disable=SC2009
  for pid in $(pgrep -f "ffmpeg" 2>/dev/null || true); do
    if [[ "$pid" == "$$" ]]; then
      continue
    fi
    cmd=$(ps -o command= -p "$pid" 2>/dev/null || true)
    case "$cmd" in
      *"/Downloads/movie/"*) stop_pids "orphaned encode" "$pid" ;;
    esac
  done

  if [[ -n "${monitor_pid:-}" ]] && kill -0 "$monitor_pid" 2>/dev/null; then
    kill "$monitor_pid" 2>/dev/null || true
  fi

  wait 2>/dev/null || true

  printf '\n=======================================================\n'
  printf '  Cinema v3 stopped.\n'
  printf '  Restart:           ./start.sh\n'
  printf '  Dashboard only:    ./dashboard.sh\n'
  printf '  Logs:              %s\n' "$LOG_DIR"
  printf '=======================================================\n\n'

  exit "$status"
}

trap cleanup EXIT INT TERM

printf 'Cinema v3 local development\n'
printf '  Backend:         http://%s:%s\n' "$BACKEND_HOST" "$BACKEND_PORT"
printf '  Frontend DEV:    http://%s:%s\n' "$FRONTEND_HOST" "$FRONTEND_PORT"
printf '  Frontend PUBLIC: http://%s:%s\n' "$FRONTEND_HOST" "$PUBLIC_FRONTEND_PORT"
printf '  Logs:            %s\n' "$LOG_DIR"

if [[ "$WORKER_ENABLED" -eq 1 ]]; then
  printf '  Worker:          enabled (polling every %ss)\n' "$WORKER_POLL_INTERVAL"
else
  printf '  Worker:          disabled\n'
fi

# ---------------------------------------------------------------------------
# Database initialization
# ---------------------------------------------------------------------------

printf 'start.sh: initializing database schema...\n'

(
  cd "$BACKEND_DIR"

  "$BACKEND_PYTHON" -c \
    "from app.db import initialize_database; initialize_database()"

  "$BACKEND_PYTHON" -c "
from app.db import SessionLocal, ProcessingJob, JobStage

try:
    with SessionLocal() as session:
        session.query(ProcessingJob).filter(
            ProcessingJob.status.in_(['RUNNING', 'FAILED'])
        ).update({
            'status': 'QUEUED',
            'claimed_by': None,
            'lease_expires_at': None,
            'error_message': None
        })

        session.query(JobStage).filter(
            JobStage.status.in_(['RUNNING', 'FAILED'])
        ).update({
            'status': 'PENDING',
            'progress_percent': 0.0,
            'error_message': None
        })

        session.commit()

except Exception:
    pass
"
)

# ---------------------------------------------------------------------------
# Backend
# ---------------------------------------------------------------------------

(
  cd "$BACKEND_DIR"

  exec env \
    PYTHONUNBUFFERED=1 \
    "$BACKEND_PYTHON" \
    -m uvicorn app.main:app \
    --reload \
    --timeout-graceful-shutdown 1 \
    --host "$BACKEND_HOST" \
    --port "$BACKEND_PORT"

) >"$LOG_DIR/backend.log" 2>&1 &

backend_pid=$!

# ---------------------------------------------------------------------------
# Worker
# ---------------------------------------------------------------------------

if [[ "$WORKER_ENABLED" -eq 1 ]]; then
  (
    cd "$BACKEND_DIR"

    exec env \
      PYTHONUNBUFFERED=1 \
      CINEMA_FFMPEG_BINARY="${CINEMA_FFMPEG_BINARY:-ffmpeg}" \
      CINEMA_FFPROBE_BINARY="${CINEMA_FFPROBE_BINARY:-ffprobe}" \
      CINEMA_SHAKA_PACKAGER_BINARY="${CINEMA_SHAKA_PACKAGER_BINARY:-packager}" \
      "$BACKEND_PYTHON" \
      -m app.worker.cli \
      --poll-interval "$WORKER_POLL_INTERVAL"

  ) >"$LOG_DIR/worker.log" 2>&1 &

  worker_pid=$!
fi

# ---------------------------------------------------------------------------
# Worker boot gate — a worker that dies instantly (bad import, stale code,
# missing DB) must fail the boot loudly, not idle dead while jobs queue.
# ---------------------------------------------------------------------------

if [[ "$WORKER_ENABLED" -eq 1 ]]; then
  printf 'start.sh: waiting for worker to come online...'

  worker_ready=0
  # Only lines written by THIS boot count — the log appends across runs.
  worker_log_mark=$(wc -l <"$LOG_DIR/worker.log" 2>/dev/null || echo 0)

  for _ in {1..30}; do
    if tail -n +"$((worker_log_mark + 1))" "$LOG_DIR/worker.log" 2>/dev/null | grep -q 'offline worker online'; then
      worker_ready=1
      printf ' ready!\n'
      break
    fi

    if ! kill -0 "$worker_pid" 2>/dev/null; then
      printf ' worker died on boot!\n'

      tail -n 30 "$LOG_DIR/worker.log" >&2 || true

      exit 1
    fi

    printf '.'
    sleep 0.5
  done

  if [[ "$worker_ready" -eq 0 ]]; then
    printf ' worker never came online!\n'

    tail -n 30 "$LOG_DIR/worker.log" >&2 || true

    exit 1
  fi
fi

# ---------------------------------------------------------------------------
# Frontend DEV - Port 3000
# ---------------------------------------------------------------------------

(
  cd "$FRONTEND_DIR"

  exec env \
    BACKEND_ORIGIN="$BACKEND_ORIGIN" \
    "$NEXT_BIN" dev \
    --hostname "$FRONTEND_HOST" \
    --port "$FRONTEND_PORT"

) >"$LOG_DIR/frontend.log" 2>&1 &

frontend_pid=$!

# ---------------------------------------------------------------------------
# Production frontend build
#
#   devtunnel host -p 3001 --allow-anonymous
# ---------------------------------------------------------------------------

printf 'start.sh: building production frontend for port %s...\n' "$PUBLIC_FRONTEND_PORT"

(
  cd "$FRONTEND_DIR"

  env \
    BACKEND_ORIGIN="$BACKEND_ORIGIN" \
    NEXT_DIST_DIR=".next-prod" \
    npm run build

) >"$LOG_DIR/public-frontend-build.log" 2>&1 || {
  printf 'start.sh: production frontend build failed!\n' >&2
  tail -n 40 "$LOG_DIR/public-frontend-build.log" >&2 || true
  exit 1
}

# ---------------------------------------------------------------------------
# Production frontend - Port 3001
# ---------------------------------------------------------------------------

start_public_frontend

# ---------------------------------------------------------------------------
# Backend readiness check
# ---------------------------------------------------------------------------

printf 'start.sh: waiting for backend to be ready...'

backend_ready=0

for i in {1..30}; do
  if curl -s \
    "http://${BACKEND_HOST}:${BACKEND_PORT}/healthz" \
    >/dev/null 2>&1
  then
    backend_ready=1
    printf ' ready!\n'
    break
  fi

  printf '.'
  sleep 0.5
done

if [[ "$backend_ready" -eq 0 ]]; then
  printf ' failed to start!\n'

  tail -n 30 "$LOG_DIR/backend.log" >&2 || true

  exit 1
fi

# ---------------------------------------------------------------------------
# Development frontend readiness check - Port 3000
# ---------------------------------------------------------------------------

printf 'start.sh: waiting for development frontend to be ready...'

frontend_ready=0

for i in {1..30}; do
  if curl -s \
    "http://${FRONTEND_HOST}:${FRONTEND_PORT}" \
    >/dev/null 2>&1
  then
    frontend_ready=1
    printf ' ready!\n'
    break
  fi

  printf '.'
  sleep 0.5
done

if [[ "$frontend_ready" -eq 0 ]]; then
  printf ' failed to start!\n'

  tail -n 30 "$LOG_DIR/frontend.log" >&2 || true

  exit 1
fi

# ---------------------------------------------------------------------------
# Production frontend readiness check - Port 3001
# ---------------------------------------------------------------------------

printf 'start.sh: waiting for public frontend to be ready...'

public_frontend_ready=0

for i in {1..30}; do
  if curl -s \
    "http://${FRONTEND_HOST}:${PUBLIC_FRONTEND_PORT}" \
    >/dev/null 2>&1
  then
    public_frontend_ready=1
    printf ' ready!\n'
    break
  fi

  printf '.'
  sleep 0.5
done

if [[ "$public_frontend_ready" -eq 0 ]]; then
  printf ' failed to start!\n'

  tail -n 30 "$LOG_DIR/public-frontend.log" >&2 || true

  exit 1
fi

# ---------------------------------------------------------------------------
# Tailscale Funnel (public link) — best-effort, never fatal.
# If something (a previous boot, the dashboard, a manual run) already
# serves it, hand off. Otherwise attach one under supervision. A missing
# tailscale binary or a first-run approval prompt only costs the public
# link; the local stack boots regardless.
# ---------------------------------------------------------------------------

funnel_url=""
if ! command -v "$TAILSCALE_BIN" >/dev/null 2>&1; then
  printf 'start.sh: tailscale not found — skipping public funnel (local stack only).\n' >&2
elif funnel_serving; then
  funnel_url=$(funnel_url)
  printf 'start.sh: funnel already serving: %s\n' "${funnel_url:-unknown URL}"
  flog "boot: handed off to already-serving funnel ${funnel_url:-unknown URL}"
else
  printf 'start.sh: starting Tailscale Funnel for port %s...\n' "$FUNNEL_PORT"
  start_funnel
  for _ in {1..10}; do
    if funnel_serving; then
      break
    fi
    sleep 0.5
  done
  funnel_url=$(funnel_url)
  if [[ -z "$funnel_url" ]]; then
    printf 'start.sh: funnel not serving yet (first run may need one interactive approval) — continuing local-only.\n' >&2
    flog "boot: funnel not serving after attach attempts (continuing local-only)"
  else
    flog "boot: attached funnel for :${FUNNEL_PORT} -> ${funnel_url}"
  fi
fi

# ---------------------------------------------------------------------------
# Ready
# ---------------------------------------------------------------------------

printf '\n\033[38;2;229;9;20m'
cat << 'EOF'
  ██╗  ██╗ █████╗ ███████╗███████╗██╗     ██╗██╗  ██╗
  ██║  ██║██╔══██╗██╔════╝██╔════╝██║     ██║╚██╗██╔╝
  ███████║███████║█████╗  █████╗  ██║     ██║ ╚███╔╝ 
  ██╔══██║██╔══██║██╔══╝  ██╔══╝  ██║     ██║ ██╔██╗ 
  ██║  ██║██║  ██║██║     ██║     ███████╗██║██╔╝ ██╗
  ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝     ╚═╝     ╚══════╝╚═╝╚═╝  ╚═╝
EOF
printf '\033[0m'
printf '\033[1;37m   C I N E M A   S T U D I O   M A S T E R I N G   P L A T F O R M\033[0m\n'
printf '\033[38;2;115;115;115m   ─────────────────────────────────────────────────────────────\033[0m\n'
printf '   \033[38;2;56;189;248m◈ Cinema Local Player:\033[0m   http://%s:%s\n' "$FRONTEND_HOST" "$FRONTEND_PORT"
printf '   \033[38;2;51;209;122m🚀 Public Cinema PWA:\033[0m     http://%s:%s\n' "$FRONTEND_HOST" "$PUBLIC_FRONTEND_PORT"
if [[ -n "$funnel_url" ]]; then
  printf '   \033[38;2;0;209;255m🌐 Public Funnel Link:\033[0m      %s\n' "$funnel_url"
fi
printf '   \033[38;2;245;158;11m⚙ Studio Admin / Ingest:\033[0m http://%s:%s/admin\n' "$FRONTEND_HOST" "$FRONTEND_PORT"
printf '   \033[38;2;167;139;250m📡 REST API & OpenAPI:\033[0m   http://%s:%s/docs\n' "$BACKEND_HOST" "$BACKEND_PORT"
printf '   \033[38;2;255;255;255m📊 Studio TUI Dashboard:\033[0m Attached (detach: q, stop: s)\n'
printf '   \033[38;2;115;115;115m📜 Realtime Stream Logs:\033[0m tail -f %s/*.log\n' "$LOG_DIR"
printf '\033[38;2;115;115;115m   ─────────────────────────────────────────────────────────────\033[0m\n\n'

# ---------------------------------------------------------------------------
# Process supervisor + terminal dashboard
# ---------------------------------------------------------------------------
#
# The supervisor watches the child services. The fullscreen terminal
# dashboard (Hafflix Ops) takes over this terminal when one is attached:
# every metric, progress bar, ETA and log line lives there, so the browser
# can stay closed. q detaches (stack keeps running), Ctrl+C stops all.

supervise_forever() {
  local mode="${1:-foreground}"
  local reported_dead=" "
  local public_restart_delay=1
  local funnel_restart_delay=1
  local funnel_next_check=0

  # Rebuild hold: ./rebuild owns :3001 while $LOG_DIR/.rebuild-hold exists.
  # Restarting it mid-swap double-binds the port. Stale locks (>10 min,
  # e.g. a kill -9 mid-rebuild) are ignored so supervision always resumes.
  rebuild_hold_active() {
    local hold="$LOG_DIR/.rebuild-hold"
    [[ -f "$hold" ]] || return 1
    local mtime now
    mtime=$(stat -f %m "$hold" 2>/dev/null || echo 0)
    now=$(date +%s)
    (( now - mtime < 600 ))
  }

  while :; do

    for process in backend worker frontend public_frontend; do

      case "$process" in

        backend)
          pid="$backend_pid"
          log="$LOG_DIR/backend.log"
          ;;

        worker)
          [[ "$WORKER_ENABLED" -eq 1 ]] || continue

          if ! kill -0 "$worker_pid" 2>/dev/null; then

            printf 'start.sh: worker exited, restarting worker...\n' >&2

            (
              cd "$BACKEND_DIR"

              exec env \
                PYTHONUNBUFFERED=1 \
                CINEMA_FFMPEG_BINARY="${CINEMA_FFMPEG_BINARY:-ffmpeg}" \
                CINEMA_FFPROBE_BINARY="${CINEMA_FFPROBE_BINARY:-ffprobe}" \
                CINEMA_SHAKA_PACKAGER_BINARY="${CINEMA_SHAKA_PACKAGER_BINARY:-packager}" \
                "$BACKEND_PYTHON" \
                -m app.worker.cli \
                --poll-interval "$WORKER_POLL_INTERVAL"

            ) >>"$LOG_DIR/worker.log" 2>&1 &

            worker_pid=$!

            printf 'start.sh: worker restarted (PID: %s)\n' "$worker_pid" >&2

            sleep 1

            continue
          fi

          pid="$worker_pid"
          log="$LOG_DIR/worker.log"
          ;;

        frontend)
          pid="$frontend_pid"
          log="$LOG_DIR/frontend.log"
          ;;

        public_frontend)
          # Next's production launcher may hand off the listener to a child
          # and exit, making $! unreliable. The reachable HTTP endpoint is
          # the service contract that actually matters.
          if public_frontend_healthy; then
            public_restart_delay=1
            continue
          fi

          if rebuild_hold_active; then
            # Rebuild is swapping :3001 itself — hands off, no restart.
            continue
          fi

          printf 'start.sh: public_frontend health check failed; restarting in %ss...\n' \
            "$public_restart_delay" >&2
          sleep "$public_restart_delay"
          start_public_frontend
          public_restart_delay=$((public_restart_delay < 30 ? public_restart_delay * 2 : 30))
          continue
          ;;

      esac

      if ! kill -0 "$pid" 2>/dev/null; then
        case "$reported_dead" in
          *" $process "*)
            ;;
          *)
            reported_dead="$reported_dead$process "
            printf 'start.sh: %s exited. Last log lines:\n' "$process" >&2
            tail -n 40 "$log" >&2 || true
            ;;
        esac

        if [[ "$mode" != "background" ]]; then
          exit 1
        fi
      fi

    done

    # Funnel supervision, checked at most every 30s (each check is a real
    # HTTPS probe through the relay — far too heavy for the 1s loop).
    # Unlike every other service, a dead funnel is revived but NEVER fatal
    # and never touched on shutdown. The funnel URL is stable across
    # reconnects, so replacement is invisible (this is the whole reason
    # quick tunnels are gone).
    # Skipped entirely while a rebuild hold is active.
    if command -v "$TAILSCALE_BIN" >/dev/null 2>&1 && ! rebuild_hold_active; then
      now=$(date +%s)
      if (( now >= funnel_next_check )); then
        funnel_next_check=$((now + 30))
        if funnel_serving; then
          funnel_restart_delay=1
        else
          printf 'start.sh: funnel not serving; re-attaching in %ss...\n' \
            "$funnel_restart_delay" >&2
          flog "supervisor: funnel probe failed, re-attaching (backoff ${funnel_restart_delay}s)"
          sleep "$funnel_restart_delay"
          start_funnel || true
          funnel_restart_delay=$((funnel_restart_delay < 30 ? funnel_restart_delay * 2 : 30))
        fi
      fi
    fi

    sleep 1

  done
}

dashboard_enabled=1

if [[ "$NO_DASHBOARD" -eq 1 || "${HAFFLIX_NO_DASHBOARD:-0}" = "1" ]]; then
  dashboard_enabled=0
elif ! [[ -t 0 && -t 1 ]]; then
  dashboard_enabled=0
elif ! command -v node >/dev/null 2>&1; then
  printf 'start.sh: Node.js (v22+) unavailable, skipping terminal dashboard.\n' >&2
  dashboard_enabled=0
fi

if [[ "$dashboard_enabled" -eq 1 ]]; then
  printf '\n\033[38;2;251;28;20m▶ Launching Hafflix Studio Command Center\033[0m (q detaches, s stops all, Ctrl+C quits)...\n'

  supervise_forever background >>"$LOG_DIR/supervisor.log" 2>&1 &
  monitor_pid=$!

  dashboard_status=0
  dashboard_started_at=$(date +%s)
  "$ROOT_DIR/dashboard.sh" \
    --db "$BACKEND_DIR/cinema/cinema.db" \
    --backend-url "http://${BACKEND_HOST}:${BACKEND_PORT}" \
    --log-dir "$LOG_DIR" || dashboard_status=$?
  dashboard_lived_s=$(( $(date +%s) - dashboard_started_at ))

  if [[ "$dashboard_status" -eq 42 ]]; then
    kill "$monitor_pid" 2>/dev/null || true
    wait "$monitor_pid" 2>/dev/null || true
    # Shutdown confirmed inside the dashboard: fall through to the EXIT
    # trap, which stops every service and prints the stopped screen.
    exit 42
  fi

  if [[ "$dashboard_status" -eq 0 ]]; then
    trap - EXIT INT TERM
    if [[ "$dashboard_lived_s" -lt 10 ]]; then
      # An instant exit-0 is never a deliberate detach (nobody taps q in
      # under 10s on purpose twice) — it's the dashboard dying silently
      # (TTY/launch failure). Say so loudly instead of the happy detach
      # message, and point at the direct-attach command that surfaces the
      # real error. Stack and supervisor keep running regardless.
      printf '\n\033[38;2;255;92;92m▲ Dashboard exited after %ss — too fast for a deliberate detach.\033[0m Likely a launch failure, NOT a quit.\n' "$dashboard_lived_s"
      printf '  Run directly to see the real error: ./dashboard.sh\n'
    else
      printf '\n\033[38;2;51;209;122m✔ Studio Dashboard detached.\033[0m Stack and supervisor still running:\n'
    fi
    printf '  ◈ Reattach TUI:   ./dashboard.sh\n'
    printf '  ■ Stop Stack:     ./stop.sh\n'
    printf '  ⚙ Studio Admin:   http://%s:%s/admin\n' "$FRONTEND_HOST" "$FRONTEND_PORT"
    exit 0
  fi

  kill "$monitor_pid" 2>/dev/null || true
  wait "$monitor_pid" 2>/dev/null || true
  exit "$dashboard_status"
fi

supervise_forever foreground
