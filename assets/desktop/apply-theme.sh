#!/bin/sh
# Windows 11-inspired IceWM appearance. Runs as the desktop user, never as root.
set -eu
if [ "$(id -u)" -eq 0 ]; then echo 'Run this as the desktop user, not root.' >&2; exit 1; fi
SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
MODE=${1:-apply}
BASE="$HOME/.local/share/win11-inspired"
mkdir -p "$HOME/.icewm/themes/Win11Inspired" "$HOME/.config/tint2" "$BASE"
# Keep the original files on first install so the change can be undone.
if [ ! -d "$BASE/backup" ]; then
    mkdir -p "$BASE/backup"
    for file in preferences theme startup; do
        [ ! -f "$HOME/.icewm/$file" ] || cp -p "$HOME/.icewm/$file" "$BASE/backup/$file"
    done
fi
[ ! -f "$SOURCE_DIR/win11-wallpaper.jpg" ] || cp "$SOURCE_DIR/win11-wallpaper.jpg" "$BASE/wallpaper.jpg"
[ ! -f "$SOURCE_DIR/start-menu.py" ] || cp "$SOURCE_DIR/start-menu.py" "$BASE/start-menu.py"
cat > "$HOME/.icewm/themes/Win11Inspired/default.theme" <<'THEME'
ThemeDescription="Windows 11 inspired dark"
Look=flat
TitleBarHeight=34
TitleButtonsSupported="xmis"
TitleButtonsLeft="s"
TitleButtonsRight="xmi"
BorderSizeX=2
BorderSizeY=2
ColorNormalBorder="#30394c"
ColorActiveBorder="#739ad2"
ColorNormalTitleBar="#202126"
ColorActiveTitleBar="#292a30"
ColorNormalTitleBarText="#aebbd0"
ColorActiveTitleBarText="#ffffff"
ColorNormalButton="#273249"
ColorNormalMenu="#202126"
ColorActiveMenuItem="#3d4048"
ColorNormalMenuItemText="#e8eef8"
ColorActiveMenuItemText="#ffffff"
ColorDisabledMenuItemText="#79879b"
ColorDefaultTaskBar="#192338"
ColorNormalTaskBarApp="#263247"
ColorActiveTaskBarApp="#405a79"
ColorNormalTaskBarAppText="#d9e4f5"
ColorActiveTaskBarAppText="#ffffff"
THEME
printf '%s\n' 'Theme="Win11Inspired/default.theme"' > "$HOME/.icewm/theme"
PREF="$HOME/.icewm/preferences"
touch "$PREF"
# Preserve unrelated antiX settings and only replace the properties we manage.
sed -i '/^# BEGIN win11-inspired$/,/^# END win11-inspired$/d' "$PREF"
for key in ShowTaskBar TaskBarShowCPUStatus TaskBarShowMEMStatus TaskBarShowNetStatus; do
    sed -i "/^[[:space:]]*$key[[:space:]]*=/d" "$PREF"
done
cat >> "$PREF" <<'PREFS'
# BEGIN win11-inspired
ShowTaskBar=1
TaskBarShowCPUStatus=0
TaskBarShowMEMStatus=0
TaskBarShowNetStatus=0
# END win11-inspired
PREFS
# tint2 is optional in the live guest: the IceWM panel remains a usable fallback.
if command -v tint2 >/dev/null 2>&1 && command -v xdotool >/dev/null 2>&1; then
    sed -i 's/^ShowTaskBar=1$/ShowTaskBar=0/' "$PREF"
fi
cat > "$BASE/launch-file-manager" <<'LAUNCH'
#!/bin/sh
if command -v pcmanfm >/dev/null 2>&1; then exec pcmanfm "$HOME"; fi
if command -v spacefm >/dev/null 2>&1; then exec spacefm "$HOME"; fi
exec xdg-open "$HOME"
LAUNCH
cat > "$BASE/launch-terminal" <<'LAUNCH'
#!/bin/sh
for app in lxterminal x-terminal-emulator xterm; do
    if command -v "$app" >/dev/null 2>&1; then exec "$app"; fi
done
LAUNCH
chmod +x "$BASE/launch-file-manager" "$BASE/launch-terminal"
cat > "$BASE/open-start" <<'LAUNCH'
#!/bin/sh
# Launch the richer menu only when the GTK Python bindings are available;
# IceWM's native menu remains a guaranteed, keyboard-accessible fallback.
if [ -r "$HOME/.local/share/win11-inspired/start-menu.py" ] && command -v python3 >/dev/null 2>&1; then
    python3 "$HOME/.local/share/win11-inspired/start-menu.py" && exit 0
fi
exec xdotool key ctrl+Escape
LAUNCH
chmod +x "$BASE/open-start"
cat > "$BASE/files.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Files
Exec=$BASE/launch-file-manager
Icon=system-file-manager
DESKTOP
cat > "$BASE/terminal.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Terminal
Exec=$BASE/launch-terminal
Icon=utilities-terminal
DESKTOP
cat > "$BASE/start.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path fill="#78b9ff" d="M3 3h12v12H3zm14 0h12v12H17zM3 17h12v12H3zm14 0h12v12H17z"/></svg>
SVG
# Full-width clock/tray layer reserves space for maximized windows.
cat > "$HOME/.config/tint2/win11-base.tint2rc" <<'PANEL'
rounded = 0
border_width = 0
background_color = #202127 100
border_color = #202127 100
panel_items = FSC
panel_size = 100% 48
panel_position = bottom center horizontal
panel_padding = 10 2 6
panel_background_id = 1
panel_layer = normal
strut_policy = follow_size
disable_transparency = 1
systray_padding = 3 3 5
systray_icon_size = 20
time1_format = %H:%M
time1_font = DejaVu Sans 9
time2_format = %d/%m/%Y
time2_font = DejaVu Sans 8
clock_font_color = #e9f1ff 100
clock_padding = 6 1
PANEL
# A compact second panel stays centered as tasks open, with a bounded width to
# avoid covering the notification area. It does not reserve another strut.
cat > "$HOME/.config/tint2/win11-center.tint2rc" <<PANEL
rounded = 0
border_width = 0
background_color = #202127 100
border_color = #202127 100
rounded = 6
border_width = 0
background_color = #ffffff 0
background_color_hover = #ffffff 12
border_color = #ffffff 0
rounded = 4
border_width = 2
border_sides = B
background_color = #ffffff 10
background_color_hover = #ffffff 15
border_color = #78baff 100
panel_items = PLT
panel_size = 64% 48
panel_position = bottom center horizontal
panel_shrink = 1
panel_padding = 2 3 4
panel_background_id = 1
panel_layer = top
strut_policy = none
disable_transparency = 1
mouse_effects = 1
button = new
button_icon = $BASE/start.svg
button_tooltip = Start (Linux applications)
button_padding = 8 4 0
button_max_icon_size = 24
button_background_id = 2
button_lclick_command = "$BASE/open-start"
launcher_item_app = $BASE/files.desktop
launcher_item_app = $BASE/terminal.desktop
launcher_padding = 2 2 5
launcher_icon_size = 24
launcher_icon_background_id = 2
launcher_tooltip = 1
taskbar_mode = single_desktop
taskbar_padding = 0 0 4
task_icon = 1
task_text = 0
task_centered = 1
task_tooltip = 1
task_maximum_size = 42 40
task_padding = 6 7 0
task_background_id = 0
task_active_background_id = 3
mouse_left = toggle_iconify
mouse_middle = close
mouse_right = none
PANEL
cat > "$BASE/start-panel" <<'START'
#!/bin/sh
# Restart only the themed tint2 instances, not unrelated user processes.
pkill -f '[t]int2 -c .*win11-base.tint2rc' 2>/dev/null || true
pkill -f '[t]int2 -c .*win11-center.tint2rc' 2>/dev/null || true
if command -v tint2 >/dev/null 2>&1 && command -v xdotool >/dev/null 2>&1; then
    tint2 -c "$HOME/.config/tint2/win11-base.tint2rc" >/dev/null 2>&1 &
    (sleep 1; tint2 -c "$HOME/.config/tint2/win11-center.tint2rc" >/dev/null 2>&1) &
fi
if [ -f "$HOME/.local/share/win11-inspired/wallpaper.jpg" ]; then
    if command -v xwallpaper >/dev/null 2>&1; then
        xwallpaper --zoom "$HOME/.local/share/win11-inspired/wallpaper.jpg" || true
    elif command -v feh >/dev/null 2>&1; then
        feh --bg-fill "$HOME/.local/share/win11-inspired/wallpaper.jpg" || true
    fi
fi
START
chmod +x "$BASE/start-panel"
STARTUP="$HOME/.icewm/startup"
if [ ! -f "$STARTUP" ]; then printf "#!/bin/sh\n" > "$STARTUP"; fi
if ! grep -q '# win11-inspired startup' "$STARTUP"; then
    printf '\n# win11-inspired startup\n"$HOME/.local/share/win11-inspired/start-panel" &\n' >> "$STARTUP"
fi
chmod +x "$STARTUP"
if [ "$MODE" != '--setup-only' ]; then
    "$BASE/start-panel"
    if command -v icewm >/dev/null 2>&1; then icewm -r >/dev/null 2>&1 || true; fi
    if ! command -v tint2 >/dev/null 2>&1 || ! command -v xdotool >/dev/null 2>&1; then
        echo 'Theme applied with IceWM taskbar. Install tint2 and xdotool for the centered panel, then run this script again.'
    else
        echo 'Theme applied. If your existing desktop covers the wallpaper, set it in your desktop wallpaper settings: '"$BASE/wallpaper.jpg"
    fi
fi
