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

# Production frontend exposed through Cloudflare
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

fail() {
  printf 'start.sh: %s\n' "$1" >&2
  exit 1
}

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

# Clear existing stale processes on target ports
for port in "$BACKEND_PORT" "$FRONTEND_PORT" "$PUBLIC_FRONTEND_PORT"; do
  pids=$(lsof -ti:"$port" 2>/dev/null || true)

  if [[ -n "$pids" ]]; then
    printf 'start.sh: clearing existing process on port %s (PID: %s)...\n' "$port" "$pids"

    kill -TERM $pids 2>/dev/null || true

    sleep 0.5
  fi
done

# Clear stale worker processes
stale_workers=$(pgrep -f "app.worker.cli" 2>/dev/null || true)

if [[ -n "$stale_workers" ]]; then
  printf 'start.sh: clearing stale worker processes (PID: %s)...\n' "$stale_workers"

  kill -9 $stale_workers 2>/dev/null || true
fi

backend_pid=''
worker_pid=''
frontend_pid=''
public_frontend_pid=''

cleanup() {
  local status=$?

  trap - EXIT INT TERM

  for pid in \
    "$public_frontend_pid" \
    "$frontend_pid" \
    "$worker_pid" \
    "$backend_pid"
  do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done

  wait 2>/dev/null || true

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
# Port 3001 serves the production build so it can be exposed through:
#
#   cloudflared tunnel --protocol http2 --url http://localhost:3001
#
# This is intentionally separate from the dev server on port 3000.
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

(
  cd "$FRONTEND_DIR"

  exec env \
    BACKEND_ORIGIN="$BACKEND_ORIGIN" \
    NEXT_DIST_DIR=".next-prod" \
    "$NEXT_BIN" start \
    --hostname "$FRONTEND_HOST" \
    --port "$PUBLIC_FRONTEND_PORT"

) >"$LOG_DIR/public-frontend.log" 2>&1 &

public_frontend_pid=$!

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
# Ready
# ---------------------------------------------------------------------------

printf '\n=======================================================\n'
printf '  Cinema v3 is now ready!\n'
printf '  Local DEV:       http://%s:%s\n' \
  "$FRONTEND_HOST" "$FRONTEND_PORT"
printf '  Public frontend: http://%s:%s\n' \
  "$FRONTEND_HOST" "$PUBLIC_FRONTEND_PORT"
printf '  Admin / Ingest:  http://%s:%s/admin\n' \
  "$FRONTEND_HOST" "$FRONTEND_PORT"
printf '  Backend Docs:    http://%s:%s/docs\n' \
  "$BACKEND_HOST" "$BACKEND_PORT"
printf '  Cloudflare:      cloudflared tunnel --protocol http2 --url http://localhost:%s\n' \
  "$PUBLIC_FRONTEND_PORT"
printf '  Streaming Logs:  tail -f %s/*.log\n' "$LOG_DIR"
printf '=======================================================\n\n'

# ---------------------------------------------------------------------------
# Process monitor
# ---------------------------------------------------------------------------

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
        pid="$public_frontend_pid"
        log="$LOG_DIR/public-frontend.log"
        ;;

    esac

    if ! kill -0 "$pid" 2>/dev/null; then

      printf 'start.sh: %s exited. Last log lines:\n' "$process" >&2

      tail -n 40 "$log" >&2 || true

      exit 1
    fi

  done

  sleep 1

done