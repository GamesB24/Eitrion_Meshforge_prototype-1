#!/usr/bin/env bash
# Ethri launcher for macOS and Linux.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SCRIPT="$ROOT/Ethri_Engine/scripts/ethri_launcher.py"

usable() {
  command -v "$1" >/dev/null 2>&1 && "$1" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1
}

PY=""
if [[ -n "${PYTHON:-}" ]]; then
  if usable "$PYTHON"; then PY="$PYTHON"; else
    echo "PYTHON=$PYTHON is not a usable Python 3.10+ interpreter." >&2; exit 1
  fi
elif [[ -x "$ROOT/Ethri_Engine/.venv/bin/python" ]] && usable "$ROOT/Ethri_Engine/.venv/bin/python"; then
  PY="$ROOT/Ethri_Engine/.venv/bin/python"
else
  for candidate in python3.11 python3.12 python3.10 python3 python; do
    if usable "$candidate"; then PY="$candidate"; break; fi
  done
fi
if [[ -z "$PY" ]]; then
  echo "Python 3.10+ was not found. Install Python 3.11 or 3.12 from https://www.python.org/downloads/." >&2
  echo "Linux (Debian/Ubuntu): sudo apt install python3 python3-venv python3-pip" >&2
  echo "macOS (Homebrew): brew install python@3.11" >&2
  exit 1
fi
exec "$PY" "$SCRIPT" install "$@"
