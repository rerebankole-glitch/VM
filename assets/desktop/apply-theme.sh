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
[ ! -f "$SOURCE_DIR/flyouts.py" ] || cp "$SOURCE_DIR/flyouts.py" "$BASE/flyouts.py"
# Set a dark GTK default only on a fresh profile; lxappearance and restored
# user preferences always win. Never request sudo or install packages here.
if [ -s "${GTK_THEME_ROOT:-/usr/share/themes}/Fluent-Dark/gtk-3.0/gtk.css" ]; then
    mkdir -p "$HOME/.config/gtk-3.0"
    if [ ! -e "$HOME/.config/gtk-3.0/settings.ini" ]; then
        cat > "$HOME/.config/gtk-3.0/settings.ini" <<'GTK3'
[Settings]
gtk-theme-name=Fluent-Dark
gtk-application-prefer-dark-theme=1
GTK3
    fi
    if [ ! -e "$HOME/.gtkrc-2.0" ] && [ -s "${GTK_THEME_ROOT:-/usr/share/themes}/Fluent-Dark/gtk-2.0/gtkrc" ]; then
        printf '%s\n' 'gtk-theme-name="Fluent-Dark"' > "$HOME/.gtkrc-2.0"
    fi
fi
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
PREFS
# Add Windows-style snap shortcuts only when the user hasn't set their own.
for setting in 'ModSuperIsCtrlAlt=0' 'KeyWinTileLeft="Super+Left"' 'KeyWinTileRight="Super+Right"' 'KeyWinMaximize="Super+Up"' 'KeyWinRestore="Super+Down"'; do
    key=${setting%%=*}
    if ! grep -q "^[[:space:]]*$key[[:space:]]*=" "$PREF"; then printf '%s\n' "$setting" >> "$PREF"; fi
done
printf '%s\n' '# END win11-inspired' >> "$PREF"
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
# Accept a directory as a single argument, never as a shell command.
if [ "$#" -gt 0 ]; then cd -- "$1" || exit 1; fi
for app in lxterminal x-terminal-emulator xterm; do
    if command -v "$app" >/dev/null 2>&1; then exec "$app"; fi
done
LAUNCH
cat > "$BASE/launch-browser" <<'LAUNCH'
#!/bin/sh
# Use the browser already installed in this desktop; do not install or change it.
for app in firefox-esr firefox chromium chromium-browser google-chrome; do
    if command -v "$app" >/dev/null 2>&1; then exec "$app" "$@"; fi
done
if command -v xmessage >/dev/null 2>&1; then xmessage 'No supported browser is installed in this desktop.'; fi
exit 1
LAUNCH
chmod +x "$BASE/launch-file-manager" "$BASE/launch-terminal" "$BASE/launch-browser"
# PCManFM's user-space custom action opens the selected directory. Existing
# user actions are never overwritten, and paths are passed as arguments.
if command -v pcmanfm >/dev/null 2>&1; then
    mkdir -p "$HOME/.local/share/file-manager/actions"
    action="$HOME/.local/share/file-manager/actions/win11-open-terminal.desktop"
    if [ ! -e "$action" ]; then
        cat > "$action" <<DESKTOP
[Desktop Entry]
Type=Action
Name=Open in Terminal
Icon=utilities-terminal
Profiles=directory;
TargetContext=true

[X-Action-Profile directory]
MimeTypes=inode/directory;
Exec="$BASE/launch-terminal" %f
Name=Open in Terminal
DESKTOP
    fi
fi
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
cat > "$BASE/open-flyout" <<'LAUNCH'
#!/bin/sh
case "${1:-}" in quick|calendar) ;; *) exit 2 ;; esac
if command -v python3 >/dev/null 2>&1 && [ -r "$HOME/.local/share/win11-inspired/flyouts.py" ]; then
    python3 "$HOME/.local/share/win11-inspired/flyouts.py" "$1" && exit 0
fi
if command -v xmessage >/dev/null 2>&1; then xmessage 'Install Python GTK 3 to use the desktop flyouts.'; fi
LAUNCH
chmod +x "$BASE/open-flyout"
# Original simple icons, not Microsoft assets, keep the desktop self-contained.
cat > "$BASE/icon-files.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#e6a23d" d="M4 11a4 4 0 0 1 4-4h11l4 4h17a4 4 0 0 1 4 4v5H4z"/><path fill="#ffc857" d="M4 18a4 4 0 0 1 4-4h32a4 4 0 0 1 4 4v18a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path fill="#f4b343" d="M5 23h38v13a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5z"/><path fill="#73b9ec" d="M15 30h18v3H15z"/></svg>
SVG
cat > "$BASE/icon-terminal.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="3" y="5" width="42" height="38" rx="5" fill="#6ca4da"/><rect x="5" y="11" width="38" height="30" rx="2" fill="#172132"/><path d="m12 20 6 5-6 5M22 30h10" fill="none" stroke="#f4f7ff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>
SVG
cat > "$BASE/icon-settings.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#aebccd" d="m20 3 8 0 1.2 4.6 3.4 1.4 4-2.4 5.7 5.7-2.4 4 1.4 3.4L46 21v7l-4.7 1.3-1.4 3.4 2.4 4-5.7 5.7-4-2.4-3.4 1.4L28 46h-8l-1.2-4.6-3.4-1.4-4 2.4-5.7-5.7 2.4-4-1.4-3.4L2 28v-7l4.7-1.3 1.4-3.4-2.4-4L11.4 6.6l4 2.4 3.4-1.4z"/><circle cx="24" cy="24" r="9" fill="#4a6684"/><circle cx="24" cy="24" r="5" fill="#71aee2"/></svg>
SVG
cat > "$BASE/icon-browser.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20" fill="#2c78c9"/><path d="M6 28c2-11 12-16 20-14 7 2 10 7 9 13-3-3-7-5-12-4-7 1-9 8-5 13C11 35 8 32 6 28z" fill="#53cbb9"/><path d="M43 22c1 10-6 21-19 22-8 0-14-5-14-11 0-6 6-10 13-10-3 2-4 5-2 8 4 6 17 4 22-9z" fill="#4aa7e2"/></svg>
SVG
cat > "$BASE/search.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none" stroke="#dcecff" stroke-width="2.4" stroke-linecap="round"><circle cx="14" cy="14" r="8"/><path d="m20 20 7 7"/></svg>
SVG
cat > "$BASE/files.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Files
Exec=$BASE/launch-file-manager
Icon=$BASE/icon-files.svg
DESKTOP
cat > "$BASE/terminal.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Terminal
Exec=$BASE/launch-terminal
Icon=$BASE/icon-terminal.svg
DESKTOP
# A browser launcher is shown only if an actual browser executable exists.
BROWSER_DESKTOP=""
for app in firefox-esr firefox chromium chromium-browser google-chrome; do
    if command -v "$app" >/dev/null 2>&1; then
        BROWSER_DESKTOP="$BASE/browser.desktop"
        cat > "$BROWSER_DESKTOP" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Browser
Exec="$BASE/launch-browser"
Icon=$BASE/icon-browser.svg
DESKTOP
        break
    fi
done
cat > "$BASE/windows.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="#dcecff" stroke-width="2" stroke-linejoin="round"><rect x="4" y="8" width="15" height="16" rx="2"/><rect x="12" y="5" width="16" height="17" rx="2" fill="#202127"/><path d="M15 9h10"/></svg>
SVG
cat > "$BASE/start.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path fill="#78b9ff" d="M3 3h12v12H3zm14 0h12v12H17zM3 17h12v12H3zm14 0h12v12H17z"/></svg>
SVG
cat > "$BASE/quick.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="#e7edf6" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12c5-5 13-5 18 0M6 15c3.3-3.2 8.7-3.2 12 0M9.5 18.5c1.4-1.4 3.6-1.4 5 0"/><circle cx="12" cy="22" r="1" fill="#e7edf6" stroke="none"/><path d="M24 11v11M20.5 15h7M20.5 18.5h7"/></svg>
SVG
# Only offer the desktop toggle when IceWM's real EWMH control is available.
SHOW_DESKTOP_ITEM=""
SHOW_DESKTOP_CONFIG=""
if command -v icesh >/dev/null 2>&1; then
    cat > "$BASE/show-desktop" <<'LAUNCH'
#!/bin/sh
# Do nothing if the window manager does not report a valid desktop state.
case "$(icesh desktop 2>/dev/null)" in
    'desktop 0') exec icesh desktop 1 ;;
    'desktop 1') exec icesh desktop 0 ;;
    *) exit 1 ;;
esac
LAUNCH
    chmod +x "$BASE/show-desktop"
    cat > "$BASE/show-desktop.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="10" height="32" viewBox="0 0 10 32"><path d="M5 5v22" stroke="#aebccd" stroke-opacity=".8" stroke-width="1"/></svg>
SVG
    SHOW_DESKTOP_ITEM=P
    SHOW_DESKTOP_CONFIG="button = new
button_icon = $BASE/show-desktop.svg
button_tooltip = Show or restore desktop
button_padding = 4 4 0
button_max_icon_size = 24
button_background_id = 2
button_lclick_command = \"$BASE/show-desktop\""
fi
WINDOW_LIST_ITEM=""
WINDOW_LIST_CONFIG=""
if command -v icesh >/dev/null 2>&1; then
    WINDOW_LIST_ITEM=P
    WINDOW_LIST_CONFIG="button = new
button_icon = $BASE/windows.svg
button_tooltip = All open windows
button_padding = 8 4 0
button_max_icon_size = 24
button_background_id = 2
button_lclick_command = icesh windowlist"
fi
# Full-width clock/tray layer reserves space for maximized windows.
cat > "$HOME/.config/tint2/win11-base.tint2rc" <<PANEL
rounded = 0
border_width = 0
background_color = #202127 100
border_color = #202127 100
rounded = 6
border_width = 0
background_color = #ffffff 0
background_color_hover = #ffffff 12
background_color_pressed = #ffffff 18
border_color = #ffffff 0
panel_items = FSPC${SHOW_DESKTOP_ITEM}
panel_size = 100% 48
panel_position = bottom center horizontal
panel_padding = 6 2 4
panel_background_id = 1
panel_layer = normal
strut_policy = follow_size
disable_transparency = 1
mouse_effects = 1
systray_padding = 3 3 5
systray_icon_size = 20
time1_format = %H:%M
time1_font = DejaVu Sans 9
time2_format = %d/%m/%Y
time2_font = DejaVu Sans 8
clock_font_color = #e9f1ff 100
clock_padding = 8 3
clock_background_id = 2
clock_tooltip = %A, %B %d, %Y · Open calendar
clock_lclick_command = "$BASE/open-flyout" calendar
button = new
button_icon = $BASE/quick.svg
button_tooltip = Quick settings
button_padding = 8 4 0
button_max_icon_size = 24
button_background_id = 2
button_lclick_command = "$BASE/open-flyout" quick
${SHOW_DESKTOP_CONFIG}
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
rounded = 5
border_width = 1
border_sides = B
background_color = #ffffff 3
background_color_hover = #ffffff 12
border_color = #d4e7ff 55
rounded = 5
border_width = 2
border_sides = B
background_color = #e9a46c 22
background_color_hover = #e9a46c 30
border_color = #f7b77b 100
rounded = 5
border_width = 1
border_sides = B
background_color = #ffffff 0
background_color_hover = #ffffff 10
border_color = #d4e7ff 35
rounded = 6
border_width = 1
background_color = #303139 100
border_color = #595a65 100
panel_items = PP${WINDOW_LIST_ITEM}LT
panel_size = 52% 48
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
button = new
button_icon = $BASE/search.svg
button_tooltip = Search apps and documents
button_padding = 8 4 0
button_max_icon_size = 24
button_background_id = 2
button_lclick_command = "$BASE/open-start"
${WINDOW_LIST_CONFIG}
launcher_item_app = $BASE/files.desktop
launcher_item_app = $BASE/terminal.desktop
${BROWSER_DESKTOP:+launcher_item_app = $BROWSER_DESKTOP}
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
task_background_id = 4
task_active_background_id = 3
task_urgent_background_id = 5
task_iconified_background_id = 6
urgent_nb_of_blink = 4
task_thumbnail = 0
tooltip_padding = 9 6
tooltip_show_timeout = 0.5
tooltip_hide_timeout = 0.15
tooltip_background_id = 7
tooltip_font_color = #f4f4f7 100
tooltip_font = DejaVu Sans 9
mouse_left = toggle_iconify
mouse_middle = none
mouse_right = none
mouse_scroll_up = prev_task
mouse_scroll_down = next_task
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
# Preserve existing user keys and system defaults; add only unused bindings.
KEYS="$HOME/.icewm/keys"
if [ ! -e "$BASE/backup/.keys-recorded" ]; then
    [ ! -f "$KEYS" ] || cp -p "$KEYS" "$BASE/backup/keys"
    : > "$BASE/backup/.keys-recorded"
fi
if [ ! -f "$KEYS" ]; then
    if [ -f /etc/icewm/keys ]; then cp /etc/icewm/keys "$KEYS"
    elif [ -f /usr/share/icewm/keys ]; then cp /usr/share/icewm/keys "$KEYS"
    else : > "$KEYS"; fi
fi
sed -i '/^# BEGIN win11-inspired keys$/,/^# END win11-inspired keys$/d' "$KEYS"
printf '\n%s\n' '# BEGIN win11-inspired keys' >> "$KEYS"
if ! grep -qiE '^[[:space:]]*(key|runonce|switchkey)[[:space:]]*"Super\+e"' "$KEYS"; then
    printf 'key "Super+e" "%s"\n' "$BASE/launch-file-manager" >> "$KEYS"
fi
if ! grep -qiE '^[[:space:]]*(key|runonce|switchkey)[[:space:]]*"Super\+i"' "$KEYS" && command -v lxappearance >/dev/null 2>&1; then
    printf 'key "Super+i" lxappearance\n' >> "$KEYS"
fi
printf '%s\n' '# END win11-inspired keys' >> "$KEYS"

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
