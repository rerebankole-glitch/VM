"""Exercise menu data and actions without requiring GTK or a display server."""
import importlib.util
import sys
import types
from unittest.mock import patch

class Window:
    pass

Gtk = types.SimpleNamespace(Window=Window)
Gio = types.SimpleNamespace(AppInfo=types.SimpleNamespace(get_all=lambda: []))
GLib = types.SimpleNamespace(Error=Exception)
repository = types.ModuleType('gi.repository')
repository.Gdk = types.SimpleNamespace()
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
    assert [a.name for a in menu.visible_apps()] == ['Files', 'Terminal']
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
print('Start menu logic passed')
