#!/usr/bin/env bash
set -euo pipefail

export VM_HOME="${VM_HOME:-${HOME:-/home/demo}}"
export HOME="$VM_HOME"
export DISPLAY=:1

mkdir -p "$HOME/.vnc" "$HOME/.icewm" "$HOME/Desktop" "$HOME/Workspace"

if [ ! -f "$HOME/.icewm/preferences" ]; then
cat > "$HOME/.icewm/preferences" <<'EOF'
Theme="icedesert/default.theme"
WorkspaceNames=" 1 ", " 2 "
ShowTaskBar=1
TaskBarAtTop=0
TaskBarShowCPUStatus=1
TaskBarShowMEMStatus=1
TaskBarShowNetStatus=1
OpaqueMove=1
OpaqueResize=1
DesktopBackgroundColor="rgb:0d/11/17"
EOF
fi

if [ ! -f "$HOME/.icewm/toolbar" ]; then
BROWSER_CMD="dillo"
if command -v firefox-esr >/dev/null 2>&1; then
    MEM_KB=$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 2097152)
    if [ "${MEM_KB:-0}" -ge 1048576 ]; then
        BROWSER_CMD="firefox-esr"
    fi
fi
cat > "$HOME/.icewm/toolbar" <<EOF
prog "Terminal" utilities-terminal lxterminal --working-directory=$HOME/Workspace
prog "Files" system-file-manager pcmanfm $HOME
prog "Browser" web-browser $BROWSER_CMD
prog "Monitor" utilities-system-monitor lxterminal -e htop
EOF
fi

cat > "$HOME/.vnc/xstartup" <<'EOF'
#!/bin/sh
unset SESSION_MANAGER
unset DBUS_SESSION_BUS_ADDRESS
xsetroot -solid "#0d1117" 2>/dev/null || true
if command -v dbus-launch >/dev/null 2>&1; then
    exec dbus-launch --exit-with-session icewm-session
fi
exec icewm-session
EOF
chmod +x "$HOME/.vnc/xstartup"

rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 "$HOME/.vnc/"*.pid 2>/dev/null || true

Xtigervnc :1 \
    -geometry 1366x768 \
    -depth 24 \
    -localhost yes \
    -rfbport 5901 \
    -SecurityTypes None \
    -AlwaysShared \
    -AcceptSetDesktopSize=1 \
    -FrameRate 60 \
    -desktop "antiX Cloud VM" \
    >"$HOME/.vnc/xvnc.log" 2>&1 &

for _ in $(seq 1 40); do
    if [ -S /tmp/.X11-unix/X1 ]; then
        break
    fi
    sleep 0.1
done

DISPLAY=:1 "$HOME/.vnc/xstartup" >"$HOME/.vnc/session.log" 2>&1 &

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 -u "$SCRIPT_DIR/server.py"
