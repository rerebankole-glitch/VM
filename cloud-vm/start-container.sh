#!/usr/bin/env bash
set -euo pipefail

export VM_HOME="${VM_HOME:-${HOME:-/home/demo}}"
export HOME="$VM_HOME"
export DISPLAY=:1
# Non-standard RFB port: Render's injected /portdetectorv2 probes common
# VNC ports with bare TCP connects, and Xtigervnc blacklists 127.0.0.1
# after a few of them ("Too many security failures") — every boot then
# died with WebSocket close 1006. server.py bridges to this port too.
export VNC_PORT="${VNC_PORT:-45901}"

# Kill Render's port detector (it bare-connects every listening port,
# which is what fills Xtigervnc's security-failure counter). Plain pkill
# only — the container has no_new_privs, so sudo NEVER works here, and
# the detector runs as the same user (demo) anyway.
rm_detector() {
    pkill -x portdetectorv2 2>/dev/null || true
    rm -f /portdetectorv2 2>/dev/null || true
}
rm_detector

mkdir -p "$HOME/.vnc" "$HOME/.icewm" "$HOME/Desktop" "$HOME/Workspace" "$HOME/Documents"

cat > "$HOME/.icewm/preferences" <<'EOF'
WorkspaceNames=" 1 · Main ", " 2 · Dev "
ShowTaskBar=1
TaskBarAtTop=0
TaskBarDoubleHeight=0
TaskBarShowClock=1
TaskBarShowCPUStatus=1
TaskBarShowMEMStatus=1
TaskBarShowNetStatus=1
OpaqueMove=1
OpaqueResize=1
TitleBarHeight=26
BorderSizeX=2
BorderSizeY=2
CornerSizeX=12
CornerSizeY=12
ColorNormalBorder="rgb:1e/29/3b"
ColorActiveBorder="rgb:38/bd/f8"
ColorNormalTitleBar="rgb:0f/17/2a"
ColorActiveTitleBar="rgb:11/18/27"
ColorNormalTitleBarText="rgb:94/a3/b8"
ColorActiveTitleBarText="rgb:f8/fa/fc"
ColorDefaultTaskBar="rgb:09/0d/16"
ColorNormalTaskBarApp="rgb:0f/17/2a"
ColorActiveTaskBarApp="rgb:1e/29/3b"
ColorNormalTaskBarAppText="rgb:cb/d5/e1"
ColorActiveTaskBarAppText="rgb:38/bd/f8"
ColorNormalMenu="rgb:0f/17/2a"
ColorActiveMenuItem="rgb:1e/29/3b"
ColorNormalMenuItemText="rgb:e2/e8/f0"
ColorActiveMenuItemText="rgb:38/bd/f8"
DesktopBackgroundColor="rgb:0b/11/20"
FontNameXft="DejaVu Sans:size=10"
TitleFontNameXft="DejaVu Sans:size=10:bold"
MenuFontNameXft="DejaVu Sans:size=10"
StatusFontNameXft="DejaVu Sans Mono:size=9"
EOF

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
xsetroot -solid "#0b1120" 2>/dev/null || true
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
    -rfbport "$VNC_PORT" \
    -SecurityTypes None \
    -AlwaysShared \
    -AcceptSetDesktopSize=1 \
    -FrameRate 60 \
    -desktop "FusionOS Linux X11" \
    >"$HOME/.vnc/xvnc.log" 2>&1 &

for _ in $(seq 1 40); do
    if [ -S /tmp/.X11-unix/X1 ]; then
        break
    fi
    sleep 0.1
done

# The X11 socket can exist before Xtigervnc is accepting RFB connections.
# Wait for LISTEN on the RFB port too, otherwise /api/wake reports ready
# while the WebSocket still dies with close code 1011 (VNC server
# unavailable). Passive /proc check only — a real connect+close makes
# Xtigervnc count a security failure and blacklist 127.0.0.1.
for _ in $(seq 1 60); do
    if python3 -c "
import os, sys
port_hex = '%04X' % int(os.environ.get('VNC_PORT', '45901'))
ok = False
for p in ('/proc/net/tcp', '/proc/net/tcp6'):
    try:
        with open(p) as f:
            next(f, None)
            for line in f:
                c = line.split()
                if len(c) > 3 and c[3] == '0A' and c[1].upper().endswith(':' + port_hex):
                    ok = True
                    break
    except OSError:
        pass
    if ok:
        break
sys.exit(0 if ok else 1)
" 2>/dev/null; then
        break
    fi
    sleep 0.1
done

DISPLAY=:1 "$HOME/.vnc/xstartup" >"$HOME/.vnc/session.log" 2>&1 &

# The detector may be (re)started slightly after boot — strike again now
# that the desktop stack is up; server.py keeps a watchdog after this.
rm_detector

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 -u "$SCRIPT_DIR/server.py"
