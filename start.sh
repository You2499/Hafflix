#!/usr/bin/env bash
# ==============================================================================
# Cinema-Grade Streaming Platform & Offline Ingestion DAG - Unified Startup Script
# Starts both FastAPI Backend (port 8000) and Next.js Frontend (port 3000)
# Handles clean process group teardown on Ctrl+C (SIGINT/SIGTERM)
# ==============================================================================

set -eo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="${PROJECT_ROOT}/backend"
FRONTEND_DIR="${PROJECT_ROOT}/frontend"
PYTHON_BIN="${BACKEND_DIR}/.venv/bin/python"

if [[ -f "${PROJECT_ROOT}/moviev3/start.sh" ]]; then
    printf '\033[0;32m[Cinema v3 Detected] Dispatching to moviev3/start.sh...\033[0m\n\n'
    exec "${PROJECT_ROOT}/moviev3/start.sh" "$@"
fi

# Terminal ANSI Color Palette
CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
PURPLE='\033[0;35m'
BLUE='\033[0;34m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m' # No Color

echo -e "${CYAN}${BOLD}"
echo "======================================================================"
echo "                       HAFFLIX CINEMA PLATFORM"
echo "======================================================================"
echo -e "${NC}"

# 1. Environment & Dependency Checks
if ! command -v ffmpeg &> /dev/null; then
    echo -e "${RED}[ERROR] 'ffmpeg' not found in PATH.${NC}"
    echo "Please install ffmpeg (e.g. 'brew install ffmpeg') to enable cinema video processing."
    exit 1
fi

if ! command -v ffprobe &> /dev/null; then
    echo -e "${RED}[ERROR] 'ffprobe' not found in PATH.${NC}"
    echo "Please install ffprobe to enable media probing."
    exit 1
fi

if [ ! -f "${PYTHON_BIN}" ]; then
    echo -e "${RED}[ERROR] Virtual environment not found at: ${PYTHON_BIN}${NC}"
    echo -e "Please set up the backend virtual environment first:"
    echo "  python3 -m venv backend/.venv"
    echo "  backend/.venv/bin/pip install -r backend/requirements.txt"
    exit 1
fi

if [ ! -d "${FRONTEND_DIR}/node_modules" ]; then
    echo -e "${YELLOW}[WARN] node_modules not found in frontend/. Installing dependencies...${NC}"
    (cd "${FRONTEND_DIR}" && npm install)
fi

# Ensure data directories exist
mkdir -p "${PROJECT_ROOT}/data/input"
mkdir -p "${PROJECT_ROOT}/data/media"
mkdir -p "${BACKEND_DIR}/.models"
mkdir -p "${BACKEND_DIR}/.cache"

# 2. Cleanup existing processes on ports 8000 and 3000 gracefully if lingering
echo -e "${BLUE}[INIT] Checking for port conflicts (8000, 3000)...${NC}"
PIDS_8000=$(lsof -ti:8000 2>/dev/null || true)
if [ -n "${PIDS_8000}" ]; then
    echo -e "${YELLOW}[INIT] Clearing existing process on port 8000 (PID: ${PIDS_8000})...${NC}"
    kill -TERM ${PIDS_8000} 2>/dev/null || true
    sleep 0.8
    PIDS_8000_FORCE=$(lsof -ti:8000 2>/dev/null || true)
    if [ -n "${PIDS_8000_FORCE}" ]; then
        kill -9 ${PIDS_8000_FORCE} 2>/dev/null || true
    fi
fi

PIDS_3000=$(lsof -ti:3000 2>/dev/null || true)
if [ -n "${PIDS_3000}" ]; then
    echo -e "${YELLOW}[INIT] Clearing existing process on port 3000 (PID: ${PIDS_3000})...${NC}"
    kill -TERM ${PIDS_3000} 2>/dev/null || true
    sleep 0.5
    PIDS_3000_FORCE=$(lsof -ti:3000 2>/dev/null || true)
    if [ -n "${PIDS_3000_FORCE}" ]; then
        kill -9 ${PIDS_3000_FORCE} 2>/dev/null || true
    fi
fi

BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
    echo -e "\n${YELLOW}[SHUTDOWN] Terminating backend and frontend processes...${NC}"
    if [ -n "${BACKEND_PID}" ]; then
        kill -TERM -"${BACKEND_PID}" 2>/dev/null || kill -TERM "${BACKEND_PID}" 2>/dev/null || true
    fi
    if [ -n "${FRONTEND_PID}" ]; then
        kill -TERM -"${FRONTEND_PID}" 2>/dev/null || kill -TERM "${FRONTEND_PID}" 2>/dev/null || true
    fi
    
    sleep 0.5
    REMAINING_8000=$(lsof -ti:8000 2>/dev/null || true)
    if [ -n "${REMAINING_8000}" ]; then
        kill -9 ${REMAINING_8000} 2>/dev/null || true
    fi
    REMAINING_3000=$(lsof -ti:3000 2>/dev/null || true)
    if [ -n "${REMAINING_3000}" ]; then
        kill -9 ${REMAINING_3000} 2>/dev/null || true
    fi
    echo -e "${GREEN}[OK] Clean teardown complete. All processes halted.${NC}"
    exit 0
}

trap cleanup SIGINT SIGTERM EXIT

# 3. Launch Backend in its own process group
echo -e "${GREEN}[1/2] Starting FastAPI Backend on http://localhost:8000 ...${NC}"
(
    cd "${PROJECT_ROOT}"
    export PYTHONUNBUFFERED=1
    exec "${PYTHON_BIN}" "${BACKEND_DIR}/server/server.py"
) &
BACKEND_PID=$!

# Wait for backend to be listening on port 8000
echo -n "  Waiting for backend to bind port 8000..."
for i in {1..20}; do
    if lsof -ti:8000 >/dev/null 2>&1; then
        echo -e " ${GREEN}Ready!${NC}"
        break
    fi
    sleep 0.25
done

# 4. Launch Next.js Frontend in its own process group
# echo -e "${GREEN}[2/2] Starting Next.js 15 Frontend on http://localhost:3000 ...${NC}"
# (
#     cd "${FRONTEND_DIR}"
#     exec npm run dev
# ) &
# FRONTEND_PID=$!
# NEW CODE
echo -e "${YELLOW}[BUILD] Compiling production build for Next.js... (This may take a moment)${NC}"
(
    cd "${FRONTEND_DIR}"
    # 1. Build the project cleanly
    npm run build
    
    # 2. Run the production server locally
    exec npm run start
) &
FRONTEND_PID=$!

echo -e "\n${CYAN}${BOLD}----------------------------------------------------------------------${NC}"
echo -e "${GREEN}${BOLD}✓ System is LIVE!${NC}"
echo -e "  ${BOLD}Cinema Player:${NC}        ${CYAN}http://localhost:3000${NC}"
echo -e "  ${BOLD}Admin Hub:${NC}            ${CYAN}http://localhost:3000/admin${NC}"
echo -e "  ${BOLD}Backend REST API:${NC}     ${CYAN}http://localhost:8000${NC}"
echo -e "  ${BOLD}API Documentation:${NC}    ${CYAN}http://localhost:8000/docs${NC}"
echo -e "${CYAN}${BOLD}----------------------------------------------------------------------${NC}"
echo -e "${YELLOW}Press Ctrl+C to stop both backend and frontend.${NC}\n"

# Wait for both processes
wait
