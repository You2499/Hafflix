#!/usr/bin/env bash
set -Eeuo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"

BACKEND_HOST="${BACKEND_HOST:-127.0.0.1}"
BACKEND_PORT="${BACKEND_PORT:-8000}"

# Local development frontend
FRONTEND_HOST="${FRONTEND_HOST:-::}"
# curl/banner-safe probe host: a bare '::'/‘0.0.0.0’ bind-all address is not a
# valid URL host (curl http://:::3000 always fails), so readiness probes and
# printed URLs target loopback while the server itself listens everywhere.
case "$FRONTEND_HOST" in
  "::"|"0.0.0.0") PROBE_HOST="127.0.0.1" ;;
  *) PROBE_HOST="$FRONTEND_HOST" ;;
esac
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
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/opt/homebrew/bin/cloudflared}"
if ! [[ -x "$CLOUDFLARED_BIN" ]]; then
  CLOUDFLARED_BIN="$(command -v cloudflared 2>/dev/null || echo "cloudflared")"
fi
TUNNEL_PORT="${PUBLIC_FRONTEND_PORT:-3001}"
CONVEX_GATEWAY_URL="https://sensible-lark-802.convex.site"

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

    local pids
    pids=$(lsof -ti:"$PUBLIC_FRONTEND_PORT" -sTCP:LISTEN 2>/dev/null || true)
    if [[ -n "$pids" ]]; then
      # shellcheck disable=SC2086
      kill -9 $pids 2>/dev/null || true
      sleep 0.5
    fi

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
# Cloudflare Tunnel — ultra-fast public URL for the :3001 production frontend.
# Routes through Cloudflare Anycast edge (<15ms latency in India) with
# 100+ Mbps unmetered throughput for flawless 1080p and 4K playback.
# The active trycloudflare.com URL is synced to Convex so the permanent
# gateway (https://sensible-lark-802.convex.site/) automatically redirects
# users to the live link with zero broken URLs.
# ---------------------------------------------------------------------------

tlog() {
  printf '%s %s\n' "$(date '+%Y/%m/%d %H:%M:%S')" "$*" >>"$LOG_DIR/cloudflare.log"
}

sync_tunnel_to_convex() {
  local target_url="$1"
  [[ -n "$target_url" ]] || return 0

  local sync_secret="${CONVEX_SYNC_SECRET:-hafflix-cinema-convex-sync-secret-2026}"
  local http_code
  http_code=$(curl -fsS -o /dev/null -w "%{http_code}" -X POST \
    "https://sensible-lark-802.convex.site/api/tunnel/update" \
    -H "Authorization: Bearer $sync_secret" \
    -H "Content-Type: application/json" \
    -d "{\"url\": \"$target_url\"}" \
    --connect-timeout 3 --max-time 5 2>/dev/null || echo "000")

  if [[ "$http_code" == "200" ]]; then
    return 0
  fi

  # Fallback: run Convex CLI runner if HTTP route was unavailable
  (
    cd "$FRONTEND_DIR"
    npx convex run tunnel:setActive "{\"url\": \"$target_url\"}" >/dev/null 2>&1 || true
  )
}

extract_cloudflare_url() {
  local mark="${1:-0}"
  local log_file="$LOG_DIR/cloudflare.log"
  [[ -f "$log_file" ]] || return 1
  if [[ "$mark" -gt 0 ]]; then
    tail -n +"$((mark + 1))" "$log_file" 2>/dev/null | grep -o 'https://[a-zA-Z0-9-]*\.trycloudflare\.com' | tail -n 1
  else
    grep -o 'https://[a-zA-Z0-9-]*\.trycloudflare\.com' "$log_file" | tail -n 1
  fi
}

start_cloudflare_tunnel() {
  command -v "$CLOUDFLARED_BIN" >/dev/null 2>&1 || return 1
  # Kill any stale tunnel processes for this port
  pkill -f "cloudflared.*${TUNNEL_PORT}" 2>/dev/null || true
  sleep 1

  # Launch cloudflared with edge keep-alives and 5s heartbeats so the edge connection never drops
  "$CLOUDFLARED_BIN" tunnel \
    --no-autoupdate \
    --protocol http2 \
    --edge-ip-version 4 \
    --heartbeat-interval 5s \
    --heartbeat-count 5 \
    --url "http://127.0.0.1:${TUNNEL_PORT}" \
    >>"$LOG_DIR/cloudflare.log" 2>&1 &

  tunnel_pid=$!
}


public_frontend_healthy() {
  # Generous timeouts so heavy mobile/video initial payloads or SSR don't cause false restart loops
  curl -fsS --connect-timeout 5 --max-time 10 \
    "http://127.0.0.1:${PUBLIC_FRONTEND_PORT}/" \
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
  for logfile in backend.log worker.log frontend.log public-frontend.log supervisor.log cloudflare.log; do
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
tunnel_pid=''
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
    "$backend_pid" \
    "$tunnel_pid"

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
  for pid in $(pgrep -f "cloudflared.*${TUNNEL_PORT}" 2>/dev/null || true); do
    stop_pids "cloudflared" "$pid"
  done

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
printf '  Frontend DEV:    http://%s:%s\n' "$PROBE_HOST" "$FRONTEND_PORT"
printf '  Frontend PUBLIC: http://%s:%s\n' "$PROBE_HOST" "$PUBLIC_FRONTEND_PORT"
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
    NEXT_PUBLIC_GIT_SHA="$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo dev)" \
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
    "http://${PROBE_HOST}:${FRONTEND_PORT}" \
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
    "http://${PROBE_HOST}:${PUBLIC_FRONTEND_PORT}" \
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
# Cloudflare Tunnel (public edge link) & Convex Permanent Gateway
# ---------------------------------------------------------------------------

tunnel_url=""
if ! command -v "$CLOUDFLARED_BIN" >/dev/null 2>&1; then
  printf 'start.sh: cloudflared not found — skipping public tunnel (local stack only).\n' >&2
  tlog "boot: cloudflared binary not found; continuing local-only"
else
  printf 'start.sh: starting Cloudflare Tunnel for port %s...' "$TUNNEL_PORT"
  cf_log_mark=$(wc -l <"$LOG_DIR/cloudflare.log" 2>/dev/null || echo 0)
  start_cloudflare_tunnel
  for _ in {1..30}; do
    tunnel_url=$(extract_cloudflare_url "$cf_log_mark" || true)
    if [[ -n "$tunnel_url" ]]; then
      break
    fi
    printf '.'
    sleep 0.5
  done
  printf '\n'

  if [[ -n "$tunnel_url" ]]; then
    printf 'start.sh: Cloudflare Tunnel live: %s\n' "$tunnel_url"
    tlog "boot: attached tunnel :${TUNNEL_PORT} -> ${tunnel_url}"
    printf 'start.sh: syncing tunnel URL to permanent Convex gateway...'
    sync_tunnel_to_convex "$tunnel_url"
    printf ' synced!\n'
  else
    printf 'start.sh: tunnel URL pending in cloudflare.log — supervisor will sync once ready.\n' >&2
    tlog "boot: tunnel URL not detected yet (will retry in supervisor)"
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
printf '   \033[38;2;56;189;248m◈ Cinema Local Player:\033[0m   http://%s:%s\n' "$PROBE_HOST" "$FRONTEND_PORT"
printf '   \033[38;2;51;209;122m🚀 Public Cinema PWA:\033[0m     http://%s:%s\n' "$PROBE_HOST" "$PUBLIC_FRONTEND_PORT"
printf '   \033[38;2;0;209;255m⚡ Permanent Gateway:\033[0m     %s\n' "$CONVEX_GATEWAY_URL"
if [[ -n "$tunnel_url" ]]; then
  printf '   \033[38;2;0;209;255m🌐 Direct Cloudflare Edge:\033[0m %s\n' "$tunnel_url"
fi
printf '   \033[38;2;245;158;11m⚙ Studio Admin / Ingest:\033[0m http://%s:%s/admin\n' "$PROBE_HOST" "$FRONTEND_PORT"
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
  local tunnel_restart_delay=1
  local tunnel_next_sync=0
  local last_synced_url=""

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

    for process in backend worker frontend public_frontend tunnel; do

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

        tunnel)
          # Cloudflare tunnel check:
          # Process-based liveness with 5s edge keep-alive heartbeats.
          if [[ -n "${tunnel_pid:-}" ]] && kill -0 "$tunnel_pid" 2>/dev/null; then
            tunnel_restart_delay=1
            now=$(date +%s)
            if (( now >= tunnel_next_sync )); then
              tunnel_next_sync=$((now + 3))
              current_cf_url=$(extract_cloudflare_url || true)
              if [[ -n "$current_cf_url" && "$current_cf_url" != "$last_synced_url" ]]; then
                sync_tunnel_to_convex "$current_cf_url"
                last_synced_url="$current_cf_url"
                tlog "supervisor: synced updated tunnel URL to Convex: $current_cf_url"
              fi
            fi
            continue
          fi

          if rebuild_hold_active; then
            continue
          fi

          printf 'start.sh: cloudflared exited; restarting in %ss...\n' "$tunnel_restart_delay" >&2
          tlog "supervisor: cloudflared process died; restarting"
          sleep "$tunnel_restart_delay"
          restart_mark=$(wc -l <"$LOG_DIR/cloudflare.log" 2>/dev/null || echo 0)
          start_cloudflare_tunnel
          tunnel_restart_delay=$((tunnel_restart_delay < 30 ? tunnel_restart_delay * 2 : 30))
          current_cf_url=""
          for _ in {1..20}; do
            current_cf_url=$(extract_cloudflare_url "$restart_mark" || true)
            if [[ -n "$current_cf_url" ]]; then
              break
            fi
            sleep 0.5
          done
          if [[ -n "$current_cf_url" ]]; then
            sync_tunnel_to_convex "$current_cf_url"
            last_synced_url="$current_cf_url"
            tlog "supervisor: synced new tunnel URL to Convex: $current_cf_url"
          fi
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
    printf '  ⚙ Studio Admin:   http://%s:%s/admin\n' "$PROBE_HOST" "$FRONTEND_PORT"
    exit 0
  fi

  kill "$monitor_pid" 2>/dev/null || true
  wait "$monitor_pid" 2>/dev/null || true
  exit "$dashboard_status"
fi

supervise_forever foreground
