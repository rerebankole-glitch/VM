#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export VM_HOME="${VM_HOME:-/home/vscode/vm-workspace}"
export VM_WEB_ROOT="$REPO_ROOT"
export PORT="${PORT:-7860}"
export VNC_FRAME_RATE="${VNC_FRAME_RATE:-60}"

mkdir -p "$VM_HOME"

# If already listening on 7860, exit cleanly
if python3 -c "import socket; s=socket.create_connection(('127.0.0.1', int('$PORT')), 0.3); s.close()" 2>/dev/null; then
    exit 0
fi

nohup bash "$REPO_ROOT/cloud-vm/start-container.sh" >/tmp/novnc-gateway.log 2>&1 &

# Automatically set Codespaces port 7860 visibility to public if running inside GitHub Codespaces
if [ -n "${CODESPACE_NAME:-}" ] && command -v gh >/dev/null 2>&1; then
    for _ in $(seq 1 15); do
        if python3 -c "import socket; s=socket.create_connection(('127.0.0.1', int('$PORT')), 0.3); s.close()" 2>/dev/null; then
            gh codespace ports visibility "${PORT}:public" -c "$CODESPACE_NAME" >/dev/null 2>&1 || true
            break
        fi
        sleep 1
    done
fi
