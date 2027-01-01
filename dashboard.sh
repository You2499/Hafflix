#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
root="$(cd "$(dirname "$0")" && pwd)"
python_bin="${BACKEND_PYTHON:-$root/backend/.venv/bin/python}"
[[ -x "$python_bin" ]] || python_bin="$(command -v python3)"
exec "$python_bin" "$root/scripts/studio.py" dashboard "$@"
