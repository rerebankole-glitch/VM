#!/usr/bin/env bash
set -euo pipefail

export VM_HOME="${VM_HOME:-${HOME:-/home/demo}}"
export HOME="$VM_HOME"
export DISPLAY=:1
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_ASSETS="${VM_WEB_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}/assets/desktop"
export FUSION_WALLPAPER="$DESKTOP_ASSETS/win11-wallpaper.jpg"
# Non-standard RFB port: Render's injected /portdetectorv2 probes common
# VNC ports with bare TCP connects, and Xtigervnc blacklists 127.0.0.1
# after a few of them ("Too many security failures") — every boot then
# died with WebSocket close 1006. server.py bridges to this port too.
export VNC_PORT="${VNC_PORT:-45901}"
# Keep the Render stream responsive without constantly encoding at 60 FPS.
export VNC_FRAME_RATE="${VNC_FRAME_RATE:-30}"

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
TaskBarShowMailboxStatus=0
TaskBarShowWindowListMenu=0
TaskBarShowShowDesktopButton=1
TaskBarShowClock=1
TaskBarShowCPUStatus=0
TaskBarShowMEMStatus=0
TaskBarShowNetStatus=0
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

# A flat theme avoids the stock grey bitmap taskbar and keeps controls legible.
mkdir -p "$HOME/.icewm/themes/Workstation"
cat > "$HOME/.icewm/theme" <<'EOF'
Theme="Workstation/default.theme"
EOF
cat > "$HOME/.icewm/themes/Workstation/default.theme" <<'EOF'
ThemeDescription="Workstation dark"
Look=flat
TitleBarHeight=27
BorderSizeX=2
BorderSizeY=2
ColorNormalBorder="#263449"
ColorActiveBorder="#38bdf8"
ColorNormalTitleBar="#101c2c"
ColorActiveTitleBar="#163149"
ColorNormalTitleBarText="#b9c8d8"
ColorActiveTitleBarText="#ffffff"
ColorNormalButton="#182b40"
ColorNormalMenu="#101c2c"
ColorActiveMenuItem="#24445d"
ColorNormalMenuItemText="#e5edf6"
ColorActiveMenuItemText="#ffffff"
ColorDisabledMenuItemText="#718397"
ColorDefaultTaskBar="#0a1625"
ColorNormalTaskBarApp="#162a3c"
ColorNormalTaskBarAppText="#c7d6e3"
ColorActiveTaskBarApp="#22506b"
ColorActiveTaskBarAppText="#ffffff"
ColorMinimizedTaskBarApp="#101e2e"
ColorMinimizedTaskBarAppText="#a7b9c8"
EOF

if [ ! -f "$HOME/.icewm/toolbar" ]; then
cat > "$HOME/.icewm/toolbar" <<EOF
prog "Terminal" utilities-terminal lxterminal --working-directory=$HOME/Workspace
prog "Files" system-file-manager pcmanfm $HOME
prog "Monitor" utilities-system-monitor lxterminal -e htop
prog "About" help-about $HOME/bin/fusion-about
EOF
fi

# ---------------------------------------------------------------------------
# FusionOS desktop session: custom UI systems layered on real Debian.
# (IceWM = the window manager base; everything below is our own OS chrome.)
# ---------------------------------------------------------------------------

# About This PC — the Win/macOS "About" element, backed by real /proc data.
mkdir -p "$HOME/bin"
cat > "$HOME/bin/fusion-about" <<'AFEOF'
#!/usr/bin/env bash
GPU_LINE="$(glxinfo -B 2>/dev/null | awk -F': ' '/OpenGL renderer string/{print $2; exit}')"
echo "▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄"
echo "█   F U S I O N O S   1.0     █"
echo "▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀"
echo " Debian Linux cloud desktop · Windows 11-inspired appearance"
echo " Base   : Debian GNU/Linux · kernel $(uname -r)"
echo " CPU    : $(awk -F': ' '/model name/{print $2; exit}' /proc/cpuinfo) × $(nproc)"
echo " RAM    : $(awk '/MemTotal/{t=$2} /MemAvailable/{a=$2} END{printf "%.0f MB total, %.0f MB free", t/1024, a/1024}' /proc/meminfo)"
echo " GPU    : ${GPU_LINE:-Mesa llvmpipe (software, emulated on CPU)}"
echo " Screen : 1366×768 · up to ${VNC_FRAME_RATE:-30} FPS (Xtigervnc)"
echo " Shell  : IceWM + Windows 11-inspired theme"
echo
read -r -p "Press Enter to close…" _
AFEOF
chmod +x "$HOME/bin/fusion-about"

# Regenerate/apply wallpaper helper (menu: Settings → Reload Wallpaper).
cat > "$HOME/bin/fusion-wallpaper" <<'WPEOF'
#!/usr/bin/env bash
if command -v xwallpaper >/dev/null 2>&1 && [ -f "${FUSION_WALLPAPER:-$HOME/fusionos-wallpaper.png}" ]; then
    xwallpaper --zoom "${FUSION_WALLPAPER:-$HOME/fusionos-wallpaper.png}" 2>/dev/null && exit 0
fi
xsetroot -solid "#0b1120" 2>/dev/null || true
WPEOF
chmod +x "$HOME/bin/fusion-wallpaper"

# Root menu — the Windows/Start-style menu system for the session.
cat > "$HOME/.icewm/menu" <<MFEOF
# FusionOS root menu — custom UI system on the real Debian base
prog "Terminal" utilities-terminal lxterminal --working-directory=$HOME/Workspace
prog "File Manager" system-file-manager pcmanfm $HOME
separator
submenu "System Tools" {
    prog "Task Monitor (htop)" utilities-system-monitor lxterminal -e htop
    prog "GPU Benchmark (glxgears)" applications-games glxgears -geometry 640x480
    prog "GPU Info (glxinfo)" video-display lxterminal -e glxinfo -B
    prog "About This PC" help-about $HOME/bin/fusion-about
}
submenu "Settings" {
    prog "Appearance (GTK)" preferences-desktop-theme lxappearance
    prog "Display Info (xrandr)" preferences-desktop-display lxterminal -e xrandr
    prog "Reload Wallpaper" preferences-desktop-wallpaper $HOME/bin/fusion-wallpaper
}
submenu "Places" {
    prog "Home" folder-home pcmanfm $HOME
    prog "Documents" folder-documents pcmanfm $HOME/Documents
    prog "Workspace" folder-workspaces pcmanfm $HOME/Workspace
    prog "Desktop" folder-desktop pcmanfm $HOME/Desktop
}
separator
prog "Restart Desktop" view-refresh icewm -r
MFEOF

# Apply shared IceWM appearance; actual antiX guests are configured separately.
if [ -f "$DESKTOP_ASSETS/apply-theme.sh" ]; then
    sh "$DESKTOP_ASSETS/apply-theme.sh" --setup-only
fi

cat > "$HOME/.vnc/xstartup" <<'EOF'
#!/bin/sh
unset SESSION_MANAGER
unset DBUS_SESSION_BUS_ADDRESS
# Paint the FusionOS desktop background. IceWM redraws its theme background
# when it starts (and a dead/missing wallpaper used to leave the classic
# GRAY X root visible), so ALWAYS re-apply after the WM is up — wallpaper
# when present, solid dark navy as the guaranteed fallback.
fusion_apply_bg() {
    if command -v xwallpaper >/dev/null 2>&1 && [ -f "${FUSION_WALLPAPER:-$HOME/fusionos-wallpaper.png}" ]; then
        xwallpaper --zoom "${FUSION_WALLPAPER:-$HOME/fusionos-wallpaper.png}" 2>/dev/null && return 0
    fi
    xsetroot -solid "#0b1120" 2>/dev/null || true
}
fusion_apply_bg
( sleep 3; fusion_apply_bg; sleep 4; fusion_apply_bg ) &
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
    -FrameRate "$VNC_FRAME_RATE" \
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

exec python3 -u "$SCRIPT_DIR/server.py"
