"""Exercise menu data and actions without requiring GTK or a display server."""
import importlib.util
import sys
import types
import os
import tempfile
from pathlib import Path
from unittest.mock import patch

class Window:
    pass

Gtk = types.SimpleNamespace(Window=Window)
Gio = types.SimpleNamespace(AppInfo=types.SimpleNamespace(get_all=lambda: []))
GLib = types.SimpleNamespace(Error=Exception)
repository = types.ModuleType('gi.repository')
repository.Gdk = types.SimpleNamespace()
repository.GdkPixbuf = types.SimpleNamespace()
repository.Gio = Gio
repository.GLib = GLib
repository.Gtk = Gtk
repository.Pango = types.SimpleNamespace()
gi = types.ModuleType('gi')
gi.require_version = lambda *_: None
gi.repository = repository
sys.modules['gi'] = gi
sys.modules['gi.repository'] = repository
spec = importlib.util.spec_from_file_location('start_menu', 'assets/desktop/start-menu.py')
menu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(menu)

class App:
    def __init__(self, name, ident, visible=True):
        self.name, self.ident, self.visible = name, ident, visible
        self.calls = []
    def get_display_name(self): return self.name
    def get_name(self): return self.name
    def get_id(self): return self.ident
    def should_show(self): return self.visible
    def launch(self, *args): self.calls.append(args)

apps = [App('Terminal', 'term.desktop'), App('Files', 'files.desktop'),
        App('Firefox', 'firefox.desktop'), App('Hidden', 'hidden.desktop', False),
        App('Duplicate', 'files.desktop')]
with patch.object(Gio.AppInfo, 'get_all', return_value=apps):
    assert [a.name for a in menu.visible_apps()] == ['Files', 'Firefox', 'Terminal']
with patch.object(menu.shutil, 'which', side_effect=lambda name: '/bin/' + name if name in ('pcmanfm', 'lxterminal') else None):
    pins = menu.candidate_pins()
    assert [p[0] for p in pins] == ['Files', 'Terminal']
    assert pins[0][2][0] == '/bin/pcmanfm'

class Stub:
    destroyed = False
    def destroy(self): self.destroyed = True
    def show_error(self, message): raise AssertionError(message)

stub = Stub()
menu.StartMenu.launch_app(stub, apps[0])
assert stub.destroyed and apps[0].calls == [([], None)]
stub = Stub()
with patch.object(menu.subprocess, 'Popen') as popen:
    menu.StartMenu.launch_command(stub, ['/bin/pcmanfm', '/tmp/a b'])
    assert stub.destroyed
    assert popen.call_args.args[0] == ['/bin/pcmanfm', '/tmp/a b']
    assert popen.call_args.kwargs.get('shell', False) is False
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    (root / 'Documents').mkdir(); (root / 'Workspace').mkdir()
    first = root / 'Documents' / 'a file.txt'; first.write_text('hello')
    second = root / 'Workspace' / 'new.txt'; second.write_text('new')
    (root / 'Workspace' / '.hidden').write_text('private')
    (root / 'Workspace' / 'link.txt').symlink_to(first)
    (root / 'Documents' / 'folder').mkdir()
    os.utime(first, (10, 10)); os.utime(second, (20, 20))
    assert [p.name for _, p in menu.recent_files(root)] == ['new.txt', 'a file.txt']
    assert [p.name for _, p in menu.recent_files(root, max_entries=1)] == ['new.txt']
    assert menu.recent_files(root / 'missing') == []
    assert [p.name for p in menu.matching_documents('FILE', root)] == ['a file.txt']
    assert menu.matching_documents('', root) == []
    assert menu.matching_documents('link', root) == []

class Entry:
    def get_text(self): return 'ter'
class SearchStub(Stub):
    apps = [apps[1], apps[0]]
    def launch_app(self, app): self.selected = app
stub = SearchStub()
menu.StartMenu.on_search_activate(stub, Entry())
assert stub.selected is apps[0]
print('Start menu logic passed')
