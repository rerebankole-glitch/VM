#!/usr/bin/env python3
"""Verify the real VNC startup wait detects LISTEN without a TCP probe."""
import os
from pathlib import Path
import select
import socket
import subprocess
import time
import unittest


class StartupTest(unittest.TestCase):
    def test_wait_detects_delayed_listener_without_connecting(self):
        text = (Path(__file__).resolve().parents[1] / 'cloud-vm/start-container.sh').read_text()
        begin = text.index("python3 - <<'PYWAIT' || true")
        end = text.index('\nPYWAIT', begin) + len('\nPYWAIT')
        snippet = text[begin:end].replace(' || true', '')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            env = {**os.environ, 'VNC_PORT': str(sock.getsockname()[1])}
            started = time.monotonic()
            proc = subprocess.Popen(['/bin/bash', '-c', snippet], env=env)
            try:
                time.sleep(.25)
                self.assertIsNone(proc.poll(), 'wait should not finish before the port listens')
                sock.listen()
                self.assertEqual(proc.wait(timeout=3), 0)
                self.assertLess(time.monotonic() - started, 3)
                self.assertFalse(select.select([sock], [], [], 0)[0], 'probe must not connect to the VNC server')
            finally:
                if proc.poll() is None: proc.kill(); proc.wait()


if __name__ == '__main__': unittest.main()
