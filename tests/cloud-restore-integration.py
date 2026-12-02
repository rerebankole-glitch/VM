#!/usr/bin/env python3
"""Test the cloud restore/save safety boundary with real aiohttp requests."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

from aiohttp import ClientSession, web

spec = importlib.util.spec_from_file_location('restore_server', Path(__file__).resolve().parents[1] / 'cloud-vm/server.py')
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class RestoreProtectionTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        server.RESTORED_KEYS.clear()
        server.RESTORE_FAILED_KEYS.clear()
        async def allow(_request): return True
        self.auth = patch.object(server, 'verify_owner_access', allow)
        self.specs = patch.object(server, 'read_host_specs', lambda: {'ok': True, 'vncReady': True})
        self.auth.start(); self.specs.start()
        app = web.Application()
        app.router.add_post('/api/wake', server.handle_wake)
        app.router.add_post('/api/save', server.handle_save)
        app.router.add_post('/api/restore', server.handle_restore)
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        site = web.TCPSite(self.runner, '127.0.0.1', 0)
        await site.start()
        self.url = f'http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}'
        self.client = ClientSession()
        self.headers = {'X-Save-Key': 'axvm_0123456789abcdef', 'X-Owner-Token': 'test'}

    async def asyncTearDown(self):
        await self.client.close(); await self.runner.cleanup()
        self.auth.stop(); self.specs.stop()

    async def post(self, path, headers=None):
        async with self.client.post(self.url + path, headers=headers or self.headers) as response:
            return response.status, await response.json()

    async def test_failed_restore_blocks_save_until_explicit_override_or_successful_retry(self):
        with patch.object(server, '_sync_download_and_restore', side_effect=RuntimeError('offline')) as restore, \
             patch.object(server, '_sync_archive_and_upload', return_value={'ok': True}) as upload:
            status, wake = await self.post('/api/wake')
            self.assertEqual(status, 200)
            self.assertIn('warning', wake['restore'])
            status, blocked = await self.post('/api/save')
            self.assertEqual((status, blocked['code']), (409, 'RESTORE_FAILED'))
            upload.assert_not_called()
            # Other keys are independent.
            status, _ = await self.post('/api/save', {'X-Save-Key': 'axvm_other123456789', 'X-Owner-Token': 'test'})
            self.assertEqual(status, 200)
            forced = {**self.headers, 'X-Allow-Overwrite-After-Restore-Failure': 'yes'}
            upload.return_value = {'ok': False}
            self.assertEqual((await self.post('/api/save', forced))[0], 502)
            self.assertEqual((await self.post('/api/save'))[0], 409)
            upload.return_value = {'ok': True}
            self.assertEqual((await self.post('/api/save', forced))[0], 200)
            self.assertEqual((await self.post('/api/save'))[0], 200)
            self.assertEqual(restore.call_count, 1)
        server.RESTORED_KEYS.clear()
        with patch.object(server, '_sync_download_and_restore', side_effect=[RuntimeError('offline'), {'ok': True, 'restored': True, 'exists': True}]):
            await self.post('/api/wake')
            self.assertEqual((await self.post('/api/save'))[0], 409)
            status, wake = await self.post('/api/wake')
            self.assertTrue(wake['restore']['restored'])
            self.assertEqual(status, 200)
            self.assertNotIn(self.headers['X-Save-Key'], server.RESTORE_FAILED_KEYS)

    async def test_empty_vault_archive_is_a_failure_not_a_missing_save(self):
        class EmptyResponse:
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def read(self): return b''
        with patch.object(server.urllib.request, 'urlopen', return_value=EmptyResponse()):
            status, wake = await self.post('/api/wake')
        self.assertEqual(status, 200)
        self.assertIn('warning', wake['restore'])
        self.assertEqual((await self.post('/api/save'))[0], 409)

    async def test_manual_restore_failure_enables_retry_and_save_guard(self):
        server.RESTORED_KEYS.add(self.headers['X-Save-Key'])
        with patch.object(server, '_sync_download_and_restore', side_effect=[RuntimeError('bad archive'), {'ok': True, 'restored': True}]):
            self.assertEqual((await self.post('/api/restore'))[0], 502)
            self.assertEqual((await self.post('/api/save'))[0], 409)
            self.assertTrue((await self.post('/api/wake'))[1]['restore']['restored'])
            self.assertNotIn(self.headers['X-Save-Key'], server.RESTORE_FAILED_KEYS)


if __name__ == '__main__':
    unittest.main()
