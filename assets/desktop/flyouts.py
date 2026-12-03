#!/usr/bin/env python3
"""On-demand Linux taskbar flyouts, inspired by Windows 11 (not Windows)."""
import fcntl
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
from datetime import datetime

import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gdk, GLib, Gtk

CSS = b'''
window { background: #202126; color: #f4f4f7; font-family: "Inter", "DejaVu Sans", sans-serif; }
#surface { background: #202126; border: 1px solid #494951; border-radius: 10px; }
#heading { font-size: 17px; font-weight: bold; color: #f7f7fa; }
#subheading { font-size: 11px; color: #b0b0ba; }
#section { font-size: 12px; font-weight: bold; }
#caption { font-size: 11px; color: #ededf2; }
#footer { background: #1b1c20; border-top: 1px solid #37373e; }
button { background: #34343b; color: #fafafa; border: 1px solid #4b4b55; border-radius: 7px; box-shadow: none; text-shadow: none; padding: 8px; }
button:hover, button:focus { background: #41434b; }
button:active { background: #4b5260; }
calendar { background: #292a30; color: #f3f3f6; border: 1px solid #414149; border-radius: 8px; padding: 10px; }
calendar:selected { background: #80bfff; color: #10141a; border-radius: 7px; }
scrolledwindow, viewport { background: transparent; border: none; }
'''


def available_actions():
    """Only expose programs present in this session, never shell strings."""
    specs = [
        ('Appearance', 'preferences-desktop-theme', ('lxappearance',), []),
        ('Files', 'system-file-manager', ('pcmanfm', 'spacefm', 'xdg-open'), [str(Path.home())]),
        ('Terminal', 'utilities-terminal', ('lxterminal', 'x-terminal-emulator', 'xterm'), []),
    ]
    actions = []
    for label, icon, choices, args in specs:
        binary = next((shutil.which(name) for name in choices if shutil.which(name)), None)
        if binary:
            actions.append((label, icon, [binary, *args]))
    return actions


def readable_memory(meminfo='/proc/meminfo', cgroup='/sys/fs/cgroup/memory.max'):
    """Show a conservative RAM limit; omit rather than invent unavailable data."""
    try:
        fields = {}
        for line in Path(meminfo).read_text().splitlines():
            if ':' in line:
                key, value = line.split(':', 1)
                if value.strip():
                    fields[key] = int(value.split()[0]) * 1024
        total = fields['MemTotal']
        try:
            raw = Path(cgroup).read_text().strip()
            if raw != 'max' and 0 < int(raw) < total:
                return f'{int(raw) / 1024**2:.0f} MB session RAM limit'
        except (OSError, ValueError):
            pass
        return f'{total / 1024**2:.0f} MB system RAM · session limit unknown'
    except (OSError, ValueError, KeyError):
        return 'Memory information unavailable'


def route_status(route='/proc/net/route'):
    try:
        for row in Path(route).read_text().splitlines()[1:]:
            fields = row.split()
            if len(fields) >= 4 and fields[1] == '00000000' and int(fields[3], 16) & 1:
                return 'Network interface available'
    except (OSError, ValueError):
        pass
    return 'Network status unavailable'


def position(screen_width, screen_height, width, height):
    """Place a popup at bottom-right, bounded on small remote displays."""
    width = max(1, min(width, max(1, screen_width - 16)))
    height = max(1, min(height, max(1, screen_height - 64)))
    return (max(0, screen_width - width - 8), max(0, screen_height - height - 56), width, height)


def label(text, name, align=0):
    widget = Gtk.Label(label=text)
    widget.set_name(name)
    widget.set_xalign(align)
    widget.set_line_wrap(True)
    return widget


class Flyout(Gtk.Window):
    def __init__(self, mode):
        super().__init__(title='Linux ' + ('Calendar' if mode == 'calendar' else 'Quick settings'))
        self.refocus_guard = False
        self.set_decorated(False)
        self.set_skip_taskbar_hint(True)
        self.set_skip_pager_hint(True)
        self.set_keep_above(True)
        self.set_type_hint(Gdk.WindowTypeHint.DIALOG)
        self.connect('destroy', Gtk.main_quit)
        self.connect('key-press-event', self.on_key)
        self.connect('focus-out-event', self.on_focus_out)
        provider = Gtk.CssProvider()
        provider.load_from_data(CSS)
        Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        screen = Gdk.Screen.get_default()
        x, y, width, height = position(screen.get_width(), screen.get_height(), 350, 370 if mode == 'calendar' else 330)
        self.set_default_size(width, height)
        self.move(x, y)
        surface = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        surface.set_name('surface')
        self.add(surface)
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        for setter in (body.set_margin_start, body.set_margin_end): setter(22)
        body.set_margin_top(20); body.set_margin_bottom(16)
        scroll.add(body)
        surface.pack_start(scroll, True, True, 0)
        if mode == 'calendar':
            now = datetime.now()
            body.pack_start(label(now.strftime('%A, %B %d'), 'heading'), False, False, 0)
            body.pack_start(label('Local desktop time · ' + now.strftime('%H:%M'), 'subheading'), False, False, 0)
            calendar = Gtk.Calendar()
            calendar.set_hexpand(True)
            body.pack_start(calendar, True, True, 0)
        else:
            body.pack_start(label('Quick settings', 'heading'), False, False, 0)
            body.pack_start(label(route_status(), 'subheading'), False, False, 0)
            grid = Gtk.Grid(column_homogeneous=True, row_spacing=8, column_spacing=8)
            for i, (name, icon, command) in enumerate(available_actions()):
                button = Gtk.Button()
                column = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=5)
                image = Gtk.Image.new_from_icon_name(icon, Gtk.IconSize.DIALOG)
                image.set_pixel_size(23)
                column.pack_start(image, False, False, 0)
                column.pack_start(label(name, 'caption', .5), False, False, 0)
                button.add(column)
                button.connect('clicked', lambda _button, cmd=command: self.launch(cmd))
                grid.attach(button, i % 3, i // 3, 1, 1)
            body.pack_start(grid, False, False, 0)
            body.pack_start(label('Linux desktop', 'section'), False, False, 0)
            body.pack_start(label(readable_memory(), 'subheading'), False, False, 0)
            body.pack_start(label('Volume, brightness and Wi-Fi controls depend on the host and are not simulated.', 'subheading'), False, False, 0)
        footer = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        footer.set_name('footer')
        description = label('Linux cloud desktop', 'subheading')
        description.set_margin_start(20); description.set_margin_top(13); description.set_margin_bottom(13)
        footer.pack_start(description, True, True, 0)
        close = Gtk.Button(label='Close'); close.set_margin_end(14)
        close.connect('clicked', lambda *_: self.destroy())
        footer.pack_end(close, False, False, 0)
        surface.pack_end(footer, False, False, 0)
        self.show_all()

    def launch(self, command):
        try:
            subprocess.Popen(command, start_new_session=True, close_fds=True)
        except OSError as error:
            self.refocus_guard = True
            try:
                dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.ERROR,
                                           buttons=Gtk.ButtonsType.CLOSE, text='Could not open application')
                dialog.format_secondary_text(str(error))
                dialog.run(); dialog.destroy()
            finally:
                self.refocus_guard = False
            return
        self.destroy()

    def on_key(self, _window, event):
        if event.keyval == Gdk.KEY_Escape:
            self.destroy()
            return True
        return False

    def on_focus_out(self, *_args):
        GLib.timeout_add(200, self.dismiss_if_unfocused)
        return False

    def dismiss_if_unfocused(self):
        if self.get_visible() and not self.is_active() and not self.refocus_guard: self.destroy()
        return False


def main(mode):
    cache = Path.home() / '.cache' / 'win11-inspired'
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = open(cache / (mode + '.lock'), 'w')
    sockpath = str(cache / (mode + '.sock'))
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                client.settimeout(1); client.connect(sockpath); client.sendall(b'toggle')
        except OSError:
            pass
        return
    try: os.unlink(sockpath)
    except FileNotFoundError: pass
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(sockpath); os.chmod(sockpath, 0o600); server.listen(1)
    window = Flyout(mode)
    def listen():
        while True:
            try:
                conn, _ = server.accept()
                with conn:
                    if conn.recv(32) == b'toggle': GLib.idle_add(window.destroy)
            except OSError:
                return
    threading.Thread(target=listen, daemon=True).start()
    try: Gtk.main()
    finally:
        server.close()
        try: os.unlink(sockpath)
        except FileNotFoundError: pass


if __name__ == '__main__':
    if len(sys.argv) != 2 or sys.argv[1] not in ('quick', 'calendar'):
        raise SystemExit('Usage: flyouts.py quick|calendar')
    main(sys.argv[1])
