#!/usr/bin/env python3
"""A small, Windows-inspired launcher for the IceWM Linux desktop.

The menu is created on demand to avoid a permanent GUI process on Render.
"""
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
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk, Pango

CSS = b'''
window { background: #202126; color: #f7f7fa; font-family: "DejaVu Sans", sans-serif; }
#surface { background: #202126; border: 1px solid #414149; border-radius: 10px; }
#search { background: #34353a; border: 1px solid #505159; border-bottom: 2px solid #79b9f6; border-radius: 18px; color: #f8f8fa; padding: 8px 14px; min-height: 18px; }
#section { font-size: 12px; font-weight: bold; color: #f4f4f7; }
#muted { font-size: 11px; color: #aaaeb7; }
#caption { font-size: 11px; color: #f1f1f3; }
#footer { background: #1b1c20; border-top: 1px solid #36373c; }
button { color: #f6f6f8; border: 0; box-shadow: none; text-shadow: none; background: transparent; border-radius: 6px; }
button:hover, button:focus { background: #393a40; }
button:active { background: #474951; }
#all-apps, #back { background: #36373d; border: 1px solid #4a4b52; padding: 5px 10px; font-size: 11px; }
#all-apps:hover, #back:hover { background: #484a51; }
#pin { padding: 8px 3px; min-height: 70px; }
#place { padding: 8px; }
#app-row { padding: 7px; }
scrolledwindow, viewport { background: transparent; border: none; }
'''


def find_program(*names):
    return next((shutil.which(name) for name in names if shutil.which(name)), None)


def candidate_pins():
    """Only include shortcuts that can actually launch on this system."""
    pins = []
    for label, icon, programs, extra in [
        ('Files', 'system-file-manager', ('pcmanfm', 'spacefm', 'xdg-open'), [str(Path.home())]),
        ('Terminal', 'utilities-terminal', ('lxterminal', 'x-terminal-emulator', 'xterm'), []),
        ('Browser', 'web-browser', ('firefox-esr', 'firefox', 'chromium', 'chromium-browser', 'google-chrome'), []),
        ('Editor', 'accessories-text-editor', ('mousepad', 'leafpad', 'geany'), []),
        ('Calculator', 'accessories-calculator', ('galculator', 'mate-calc', 'xcalc'), []),
        ('Settings', 'preferences-system', ('antixcc', 'antix-control-centre', 'lxappearance'), []),
    ]:
        program = find_program(*programs)
        if program:
            pins.append((label, icon, [program, *extra]))
    return pins


def recent_files(home=None, max_entries=4, scan_limit=250):
    """Real, local recent documents only; do not recurse or follow symlinks."""
    root = Path(home) if home is not None else Path.home()
    items = []
    for folder in (root / 'Documents', root / 'Workspace'):
        try:
            with os.scandir(folder) as entries:
                for index, entry in enumerate(entries):
                    if index >= scan_limit:
                        break
                    if entry.name.startswith('.'):
                        continue
                    try:
                        if not entry.is_file(follow_symlinks=False):
                            continue
                        items.append((entry.stat(follow_symlinks=False).st_mtime, Path(entry.path)))
                    except OSError:
                        continue
        except OSError:
            continue
    return sorted(items, key=lambda item: (-item[0], str(item[1])))[:max_entries]


def matching_documents(query, home=None, limit=12):
    """Search bounded, non-recursive Documents/Workspace entries, no index."""
    needle = query.strip().casefold()
    if not needle:
        return []
    return [path for _, path in recent_files(home, max_entries=500)
            if needle in path.name.casefold()][:limit]


def visible_apps():
    apps = []
    seen = set()
    for app in Gio.AppInfo.get_all():
        name = app.get_display_name() or app.get_name() or ''
        ident = app.get_id() or name
        if not name or not app.should_show() or ident in seen:
            continue
        seen.add(ident)
        apps.append(app)
    return sorted(apps, key=lambda app: (app.get_display_name() or '').casefold())


def icon_for_name(name, size=30):
    custom = {
        'system-file-manager': 'icon-files.svg',
        'utilities-terminal': 'icon-terminal.svg',
        'preferences-system': 'icon-settings.svg',
        'web-browser': 'icon-browser.svg',
    }.get(name)
    path = Path.home() / '.local/share/win11-inspired' / custom if custom else None
    if path and path.is_file():
        # Loading through an icon theme preserves the requested logical size.
        try:
            pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(str(path), size, size, True)
            return Gtk.Image.new_from_pixbuf(pixbuf)
        except GLib.Error:
            pass
    image = Gtk.Image.new_from_icon_name(name, Gtk.IconSize.DIALOG)
    image.set_pixel_size(size)
    return image


def label(text, style=None, align=0):
    item = Gtk.Label(label=text)
    item.set_xalign(align)
    if style:
        item.set_name(style)
    return item


class StartMenu(Gtk.Window):
    def __init__(self):
        super().__init__(title='Linux Start Menu')
        self.set_name('win11-inspired-start')
        self.set_decorated(False)
        self.set_skip_taskbar_hint(True)
        self.set_skip_pager_hint(True)
        self.set_keep_above(True)
        self.set_type_hint(Gdk.WindowTypeHint.DIALOG)
        self.connect('key-press-event', self.on_key)
        self.connect('focus-out-event', self.on_focus_out)
        self.connect('destroy', Gtk.main_quit)
        self.apps = None
        self.mode = 'home'
        self.refocus_guard = False

        provider = Gtk.CssProvider()
        provider.load_from_data(CSS)
        Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        screen = Gdk.Screen.get_default()
        width = max(280, min(570, screen.get_width() - 24))
        height = max(240, min(610, screen.get_height() - 70))
        self.set_default_size(width, height)
        self.move(max(0, (screen.get_width() - width) // 2), max(0, screen.get_height() - height - 56))

        surface = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        surface.set_name('surface')
        self.add(surface)
        top = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
        top.set_margin_start(28); top.set_margin_end(28)
        top.set_margin_top(24); top.set_margin_bottom(8)
        surface.pack_start(top, True, True, 0)
        self.search = Gtk.SearchEntry()
        self.search.set_name('search')
        self.search.set_placeholder_text('Search apps and documents')
        self.search.connect('search-changed', self.on_search)
        self.search.connect('activate', self.on_search_activate)
        top.pack_start(self.search, False, False, 0)

        header = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        self.title = label('Pinned', 'section')
        header.pack_start(self.title, True, True, 0)
        self.all_button = Gtk.Button(label='All apps  ›')
        self.all_button.set_name('all-apps')
        self.all_button.connect('clicked', self.on_all_apps)
        header.pack_end(self.all_button, False, False, 0)
        top.pack_start(header, False, False, 0)

        self.scroll = Gtk.ScrolledWindow()
        self.scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        self.scroll.set_hexpand(True); self.scroll.set_vexpand(True)
        self.body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        self.scroll.add(self.body)
        top.pack_start(self.scroll, True, True, 0)

        footer = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        footer.set_name('footer')
        footer.set_margin_top(4)
        footer.set_margin_start(1); footer.set_margin_end(1); footer.set_margin_bottom(1)
        avatar = icon_for_name('avatar-default-symbolic', 26)
        avatar.set_margin_start(25)
        footer.pack_start(avatar, False, False, 0)
        user = label('Linux desktop  ·  ' + (os.environ.get('USER') or Path.home().name), 'muted')
        user.set_margin_top(14); user.set_margin_bottom(14)
        footer.pack_start(user, True, True, 0)
        close = Gtk.Button(label='Close')
        close.set_tooltip_text('Close menu (Esc)')
        close.set_margin_end(20)
        close.connect('clicked', lambda *_: self.destroy())
        footer.pack_end(close, False, False, 0)
        surface.pack_end(footer, False, False, 0)
        self.show_home()
        self.show_all()
        self.search.grab_focus()

    def clear_body(self):
        for child in self.body.get_children():
            self.body.remove(child)

    def launch_command(self, command):
        try:
            subprocess.Popen(command, start_new_session=True, close_fds=True)
        except OSError as error:
            self.show_error(str(error))
            return
        self.destroy()

    def launch_app(self, app):
        try:
            app.launch([], None)
        except GLib.Error as error:
            self.show_error(error.message)
            return
        self.destroy()

    def show_error(self, message):
        self.refocus_guard = True
        try:
            dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.ERROR,
                                       buttons=Gtk.ButtonsType.CLOSE, text='Could not open application')
            dialog.format_secondary_text(message)
            dialog.run(); dialog.destroy()
        finally:
            self.refocus_guard = False

    def show_home(self):
        self.mode = 'home'
        self.title.set_text('Pinned')
        self.all_button.set_label('All apps  ›')
        self.clear_body()
        grid = Gtk.Grid(column_homogeneous=True, row_spacing=3, column_spacing=4)
        pins = candidate_pins()
        for index, (name, icon, command) in enumerate(pins):
            button = Gtk.Button()
            button.set_name('pin')
            content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=7)
            content.pack_start(icon_for_name(icon), False, False, 0)
            content.pack_start(label(name, 'caption', .5), False, False, 0)
            button.add(content)
            button.connect('clicked', lambda _button, cmd=command: self.launch_command(cmd))
            grid.attach(button, index % 6, index // 6, 1, 1)
        self.body.pack_start(grid, False, False, 0)
        recent_title = label('Recommended · recent files', 'section')
        recent_title.set_margin_top(8)
        self.body.pack_start(recent_title, False, False, 0)
        recent_grid = Gtk.Grid(column_homogeneous=True, row_spacing=4, column_spacing=8)
        recent = recent_files()
        for i, (modified, path) in enumerate(recent):
            button = Gtk.Button(); button.set_name('place')
            row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
            row.pack_start(icon_for_name('text-x-generic', 23), False, False, 0)
            info = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
            name = label(path.name, 'caption'); name.set_ellipsize(Pango.EllipsizeMode.END)
            info.pack_start(name, False, False, 0)
            info.pack_start(label(datetime.fromtimestamp(modified).strftime('%b %d, %Y'), 'muted'), False, False, 0)
            row.pack_start(info, True, True, 0)
            button.add(row); button.set_tooltip_text(str(path))
            button.connect('clicked', lambda _button, file=path: self.open_recent(file))
            recent_grid.attach(button, i % 2, i // 2, 1, 1)
        if not recent:
            recent_grid.attach(label('No recent files in Documents or Workspace', 'muted'), 0, 0, 2, 1)
        self.body.pack_start(recent_grid, False, False, 0)
        places_title = label('Places', 'section')
        places_title.set_margin_top(8)
        self.body.pack_start(places_title, False, False, 0)
        places = Gtk.Grid(column_homogeneous=True, row_spacing=4, column_spacing=8)
        file_manager = find_program('pcmanfm', 'spacefm', 'xdg-open')
        if file_manager:
            for i, (name, icon, folder) in enumerate([
                ('Home', 'user-home', Path.home()),
                ('Documents', 'folder-documents', Path.home() / 'Documents'),
                ('Workspace', 'folder', Path.home() / 'Workspace'),
                ('Desktop', 'user-desktop', Path.home() / 'Desktop'),
            ]):
                if not folder.is_dir():
                    continue
                button = Gtk.Button(); button.set_name('place')
                row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
                row.pack_start(icon_for_name(icon, 22), False, False, 0)
                row.pack_start(label(name, 'caption'), True, True, 0)
                button.add(row)
                button.connect('clicked', lambda _button, path=str(folder): self.launch_command([file_manager, path]))
                places.attach(button, i % 2, i // 2, 1, 1)
        self.body.pack_start(places, False, False, 0)
        self.body.show_all()

    def open_recent(self, path):
        try:
            Gio.AppInfo.launch_default_for_uri(path.as_uri(), None)
        except GLib.Error as error:
            self.show_error(error.message)
            return
        self.destroy()

    def on_search_activate(self, entry):
        query = entry.get_text().strip().casefold()
        if not query:
            return
        if self.apps is None:
            self.apps = visible_apps()
        match = next((app for app in self.apps if query in (app.get_display_name() or '').casefold()), None)
        if match:
            self.launch_app(match)
            return
        docs = matching_documents(query)
        if docs:
            self.open_recent(docs[0])

    def render_apps(self, query=''):
        self.mode = 'apps'
        self.title.set_text('Search results' if query else 'All apps')
        self.all_button.set_label('‹  Back')
        self.clear_body()
        if self.apps is None:
            self.apps = visible_apps()
        matches = [a for a in self.apps if query.casefold() in (a.get_display_name() or '').casefold()]
        documents = matching_documents(query) if query else []
        if not matches and not documents:
            self.body.pack_start(label('No matching apps or documents', 'muted'), False, False, 8)
        for app in matches:
            button = Gtk.Button(); button.set_name('app-row')
            row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
            icon = app.get_icon()
            image = Gtk.Image.new_from_gicon(icon, Gtk.IconSize.DIALOG) if icon else icon_for_name('application-x-executable')
            image.set_pixel_size(24)
            row.pack_start(image, False, False, 0)
            name = label(app.get_display_name(), 'caption')
            name.set_ellipsize(Pango.EllipsizeMode.END)
            row.pack_start(name, True, True, 0)
            button.add(row)
            button.connect('clicked', lambda _button, selected=app: self.launch_app(selected))
            self.body.pack_start(button, False, False, 0)
        if documents:
            self.body.pack_start(label('Documents', 'section'), False, False, 4)
            for path in documents:
                button = Gtk.Button(); button.set_name('app-row')
                row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
                row.pack_start(icon_for_name('text-x-generic', 24), False, False, 0)
                title = label(path.name, 'caption'); title.set_ellipsize(Pango.EllipsizeMode.END)
                row.pack_start(title, True, True, 0)
                button.add(row); button.set_tooltip_text(str(path))
                button.connect('clicked', lambda _button, selected=path: self.open_recent(selected))
                self.body.pack_start(button, False, False, 0)
        self.body.show_all()
        self.scroll.get_vadjustment().set_value(0)

    def on_all_apps(self, _button):
        if self.mode == 'home':
            self.render_apps(self.search.get_text().strip())
        else:
            self.search.set_text('')
            self.show_home()

    def on_search(self, entry):
        query = entry.get_text().strip()
        if query:
            self.render_apps(query)
        elif self.mode == 'apps':
            self.show_home()

    def on_key(self, _window, event):
        if event.keyval == Gdk.KEY_Escape:
            self.destroy()
            return True
        return False

    def on_focus_out(self, _window, _event):
        # Clicking the panel's Start button launches a second instance that
        # toggles this one closed. Other clicks dismiss the popup normally.
        try:
            _screen, _x, y = Gdk.Display.get_default().get_default_seat().get_pointer().get_position()
            if y >= Gdk.Screen.get_default().get_height() - 54:
                return False
        except (AttributeError, TypeError):
            pass
        GLib.timeout_add(100, self.dismiss_if_unfocused)
        return False

    def dismiss_if_unfocused(self):
        if self.get_visible() and not self.is_active() and not self.refocus_guard:
            self.destroy()
        return False


def main():
    cache = Path.home() / '.cache' / 'win11-inspired'
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = open(cache / 'start.lock', 'w')
    sockpath = str(cache / 'start.sock')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        try:
            client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            client.settimeout(1)
            client.connect(sockpath); client.sendall(b'toggle'); client.close()
        except OSError:
            pass
        return
    try:
        os.unlink(sockpath)
    except FileNotFoundError:
        pass
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(sockpath); os.chmod(sockpath, 0o600); server.listen(1)
    window = StartMenu()
    def listen():
        while True:
            try:
                conn, _ = server.accept()
                with conn:
                    if conn.recv(32) == b'toggle':
                        GLib.idle_add(window.destroy)
            except OSError:
                return
    threading.Thread(target=listen, daemon=True).start()
    try:
        Gtk.main()
    finally:
        server.close()
        try: os.unlink(sockpath)
        except FileNotFoundError: pass


if __name__ == '__main__':
    main()
