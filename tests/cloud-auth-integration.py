#!/usr/bin/env python3
"""Actual HTTP auth checks against a controlled fake owner vault."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

from aiohttp import ClientSession, web

spec = importlib.util.spec_from_file_location('auth_server', Path(__file__).resolve().parents[1] / 'cloud-vm/server.py')
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class AuthTest(unittest.IsolatedAsyncioTestCase):
    async def test_authentication_fails_closed_and_cached_tokens_expire(self):
        mode = {'value': 'valid'}
        async def verify(request):
            if mode['value'] == 'offline':
                return web.Response(status=503)
            if mode['value'] == 'uninitialized':
                return web.json_response({'valid': True, 'initialized': False})
            return web.json_response({'valid': request.headers.get('X-Owner-Token') == 'valid-token', 'initialized': True})
        app = web.Application(); app.router.add_get('/auth-verify', verify)
        gateway = web.Application(); gateway.router.add_post('/api/wake', server.handle_wake)
        runners = []
        async def start(a):
            runner = web.AppRunner(a); runners.append(runner); await runner.setup()
            site = web.TCPSite(runner, '127.0.0.1', 0); await site.start()
            return f'http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}'
        vault, cloud = await start(app), await start(gateway)
        server.VERIFIED_TOKENS.clear()
        try:
            with patch.object(server, 'SAVE_VAULT_URL', vault), patch.object(server, 'read_host_specs', return_value={'ok':True, 'vncReady':True}):
                async with ClientSession() as client:
                    async def wake(token):
                        async with client.post(cloud + '/api/wake', headers={'X-Owner-Token': token}) as r: return r.status
                    self.assertEqual(await wake('axtok_forged'), 401)
                    self.assertEqual(await wake('valid-token'), 200)
                    mode['value'] = 'offline'
                    self.assertEqual(await wake('axtok_another-forgery'), 503)
                    self.assertEqual(await wake('valid-token'), 200)  # only already verified, short cache
                    server.VERIFIED_TOKENS['valid-token'] = 0
                    self.assertEqual(await wake('valid-token'), 503)
                    mode['value'] = 'uninitialized'
                    self.assertEqual(await wake('valid-token'), 401)
        finally:
            for runner in runners: await runner.cleanup()
            server.VERIFIED_TOKENS.clear()


if __name__ == '__main__': unittest.main()
