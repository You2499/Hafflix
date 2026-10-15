#!/usr/bin/env bash
# ==============================================================================
# HAFFLIX CINEMA · STUDIO SHUTDOWN SEQUENCE
# Gracefully terminates all services: supervisor, backend, frontends, worker,
# video encoders, terminal command centers, and Cloudflare tunnel.
# Escalates to SIGKILL only after grace period, then verifies zero survivors.
# ==============================================================================
set -uo pipefail

BACKEND_PORT="${BACKEND_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"
PUBLIC_FRONTEND_PORT="${PUBLIC_FRONTEND_PORT:-3001}"

TERM_WAIT_SECS=8
failed=0
touched=0

printf '\n\033[38;2;251;28;20m'
cat << 'EOF'
  ██   ██   ████   ██████ ██████ ██     ██ ██   ██
  ██   ██  ██  ██  ██     ██     ██     ██  ██ ██ 
  ███████ ████████ █████  █████  ██     ██   ███  
  ██   ██ ██    ██ ██     ██     ██     ██  ██ ██ 
  ██   ██ ██    ██ ██     ██     ██████ ██ ██   ██
EOF
printf '\033[0m'
printf '\033[1;37m     S T U D I O   S H U T D O W N   S E Q U E N C E\033[0m\n'
printf '\033[38;2;115;115;115m   ─────────────────────────────────────────────────────────────\033[0m\n\n'

collect_pids() {
  # PIDs matching a pgrep -f pattern, never ourselves.
  pgrep -f "$1" 2>/dev/null | grep -vx "$$" || true
}

is_live() {
  # True only for processes that can still be signaled AND are not zombies.
  # Zombies answer kill -0 but are already dead (reaped when their parent
  # exits) — counting them as survivors is what made shutdown report FAILED
  # for tuner embed workers that were already gone.
  local pid="$1"
  kill -0 "$pid" 2>/dev/null || return 1
  local stat
  stat=$(ps -o stat= -p "$pid" 2>/dev/null || true)
  case "$stat" in
    Z*) return 1 ;;
  esac
  return 0
}

kill_pids() {
  local label="$1"
  shift
  local pids="$*"
  if [[ -z "${pids// /}" ]]; then
    return 0
  fi
  touched=1
  printf '  \033[38;2;245;158;11m■ [STOPPING]\033[0m %-26s (PID: %s)...\n' "$label" "$pids"
  kill -TERM $pids 2>/dev/null || true
  local waited=0
  while [[ $waited -lt $TERM_WAIT_SECS ]]; do
    sleep 1
    waited=$((waited + 1))
    local alive=""
    for pid in $pids; do
      if is_live "$pid"; then
        alive="$alive $pid"
      fi
    done
    if [[ -z "${alive// /}" ]]; then
      printf '  \033[38;2;51;209;122m✔ [STOPPED]\033[0m  %-26s\n' "$label"
      return 0
    fi
    pids="$alive"
  done
  printf '  \033[38;2;255;92;92m▲ [ESCALATING]\033[0m %-24s ignored SIGTERM -> sending SIGKILL (PID: %s)...\n' "$label" "$pids"
  kill -9 $pids 2>/dev/null || true
  sleep 2
  local still=""
  for pid in $pids; do
    if is_live "$pid"; then
      still="$still $pid"
    fi
  done
  if [[ -n "${still// /}" ]]; then
    printf '  \033[38;2;255;92;92m✖ [FAILED]\033[0m   Failed to terminate %s (PID: %s)\n' "$label" "$still"
    failed=1
    return 1
  fi
  printf '  \033[38;2;51;209;122m✔ [KILLED]\033[0m   %-26s\n' "$label"
  return 0
}

port_pids() {
  lsof -ti:"$1" -sTCP:LISTEN 2>/dev/null || true
}

repo_ffmpeg_pids() {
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
      *"$repo_dir"*) printf '%s\n' "$pid" ;;
    esac
  done
}

repo_scoped_pids() {
  # PIDs matching a pgrep -f pattern that also belong to this repo checkout.
  # Unscoped patterns (notably multiprocessing helpers, which every Python
  # app spawns) would kill foreign processes on a shared machine.
  local repo_dir pattern pid cmd cwd
  repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  pattern="$1"
  for pid in $(pgrep -f "$pattern" 2>/dev/null || true); do
    if [[ "$pid" == "$$" ]]; then
      continue
    fi
    cmd=$(ps -o command= -p "$pid" 2>/dev/null || true)
    if [[ "$cmd" == *"$repo_dir"* ]]; then
      printf '%s\n' "$pid"
      continue
    fi
    cwd=$(lsof -a -p "$pid" -d cwd 2>/dev/null | awk '{print $NF}' || true)
    if [[ "$cwd" == *"$repo_dir"* ]]; then
      printf '%s\n' "$pid"
    fi
  done
}

kill_pids "Supervisor Daemon" $(collect_pids "start\.sh") || failed=1
kill_pids "Tuner Embed Workers" $(repo_scoped_pids "spawn_main") || failed=1
kill_pids "Backend (:8000 Listen)" $(port_pids "$BACKEND_PORT") || failed=1
kill_pids "Uvicorn Engine" $(collect_pids "uvicorn app.main") || failed=1
kill_pids "Dev Frontend (:3000)" $(port_pids "$FRONTEND_PORT") || failed=1
kill_pids "Public Frontend (:3001)" $(port_pids "$PUBLIC_FRONTEND_PORT") || failed=1
kill_pids "Next.js Core Server" $(collect_pids "next-server") || failed=1
kill_pids "Cinema Transcode Worker" $(collect_pids "app\.worker") || failed=1
kill_pids "Studio TUI Dashboard" $(collect_pids "app\.tui|hafflix-tui|tui/dist/index\.js|dashboard\.sh") || failed=1
kill_pids "Active Studio FFmpeg" $(repo_ffmpeg_pids) || failed=1
kill_pids "Multiprocessing Helpers" $(repo_scoped_pids "multiprocessing\.(resource_tracker|spawn)") || failed=1
kill_pids "Cloudflare Tunnel" $(collect_pids "cloudflared.*3001|cloudflared tunnel") || failed=1

printf '\n\033[38;2;115;115;115m   ─────────────────────────────────────────────────────────────\033[0m\n'
if [[ "$touched" -eq 0 ]]; then
  printf '  \033[38;2;56;189;248m◈ [STATUS]\033[0m No Hafflix services currently running.\n'
elif [[ "$failed" -eq 0 ]]; then
  printf '  \033[38;2;51;209;122m✔ [STATUS]\033[0m Hafflix studio stack fully stopped and verified.\n'
else
  printf '  \033[38;2;255;92;92m✖ [STATUS]\033[0m INCOMPLETE SHUTDOWN — surviving processes detected above.\n'
fi
printf '\033[38;2;115;115;115m   ─────────────────────────────────────────────────────────────\033[0m\n\n'

exit "$failed"
