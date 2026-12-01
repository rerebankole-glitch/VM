#!/usr/bin/env bash
set -e

# Launch the antiX/IceWM noVNC gateway on port 7860 under PID 1 supervision
# so headless Codespace starts (via GitHub REST API without VS Code open) stay alive.
for candidate in \
    "/workspaces/VM/cloud-vm/start-codespace.sh" \
    "$(pwd)/cloud-vm/start-codespace.sh"; do
    if [ -f "$candidate" ]; then
        setsid bash "$candidate" </dev/null >/tmp/novnc-entrypoint.log 2>&1 &
        break
    fi
done

exec "$@"
