"""Exercise flyout helpers without requiring GTK or a running X server."""
import importlib.util
import sys
import tempfile
import types
from pathlib import Path
from unittest.mock import patch

repository = types.ModuleType('gi.repository')
repository.Gdk = types.SimpleNamespace()
repository.GLib = types.SimpleNamespace()
repository.Gtk = types.SimpleNamespace(Window=type('Window', (), {}))
gi = types.ModuleType('gi')
gi.require_version = lambda *_: None
gi.repository = repository
sys.modules['gi'] = gi
sys.modules['gi.repository'] = repository
spec = importlib.util.spec_from_file_location('flyouts', 'assets/desktop/flyouts.py')
flyouts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(flyouts)

assert flyouts.position(1366, 768, 350, 330) == (1008, 382, 350, 330)
assert flyouts.position(200, 180, 350, 330) == (8, 8, 184, 116)
assert flyouts.position(8, 8, 350, 330) == (0, 0, 1, 1)
with patch.object(flyouts.shutil, 'which', side_effect=lambda name: '/usr/bin/' + name if name in ('pcmanfm', 'lxterminal') else None):
    actions = flyouts.available_actions()
    assert [name for name, _, _ in actions] == ['Files', 'Terminal']
    assert actions[0][2][0] == '/usr/bin/pcmanfm'
    assert all(isinstance(action[2], list) for action in actions)
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    mem = root / 'mem'; mem.write_text('MemTotal: 16777216 kB\n')
    limit = root / 'limit'; limit.write_text('536870912')
    assert flyouts.readable_memory(mem, limit) == '512 MB session RAM limit'
    limit.write_text('max')
    assert 'limit unknown' in flyouts.readable_memory(mem, limit)
    assert flyouts.readable_memory(root / 'missing', limit) == 'Memory information unavailable'
    route = root / 'route'
    route.write_text('Iface Destination Gateway Flags\neth0 00000000 00000000 0003\n')
    assert flyouts.route_status(route) == 'Network interface available'
    route.write_text('Iface Destination Gateway Flags\neth0 00000000 00000000 0000\n')
    assert flyouts.route_status(route) == 'Network status unavailable'
print('Flyout logic passed')
