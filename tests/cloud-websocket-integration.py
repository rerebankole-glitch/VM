#!/usr/bin/env python3
"""End-to-end WebSocket/RFB bridge test. Run with Python + aiohttp installed."""
import asyncio
import importlib.util
import pathlib
import unittest

from aiohttp import ClientSession, web

spec = importlib.util.spec_from_file_location("cloud_server", pathlib.Path(__file__).resolve().parents[1] / "cloud-vm/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class GatewayTest(unittest.IsolatedAsyncioTestCase):
    async def test_uncompressed_websocket_preserves_bidirectional_rfb_bytes(self):
        payload = bytes(range(256)) * 1000
        received = asyncio.Future()

        async def fake_vnc(reader, writer):
            writer.write(b'RFB 003.008\n')
            await writer.drain()
            data = await reader.readexactly(len(payload))
            received.set_result(data)
            writer.write(data[::-1])
            await writer.drain()
            await reader.read()
            writer.close()
            await writer.wait_closed()

        tcp = await asyncio.start_server(fake_vnc, '127.0.0.1', 0)
        server.VNC_HOST = '127.0.0.1'
        server.VNC_PORT = tcp.sockets[0].getsockname()[1]
        async def allow(_request):
            return True
        server.verify_owner_access = allow
        app = web.Application()
        app.router.add_get('/websockify', server.handle_websockify)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, '127.0.0.1', 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        try:
            async with ClientSession() as session:
                async with session.ws_connect(f'http://127.0.0.1:{port}/websockify', protocols=['binary'], compress=15) as ws:
                    self.assertEqual(ws.protocol, 'binary')
                    self.assertEqual(ws.compress, 0, 'server must decline per-message deflate')
                    self.assertEqual((await ws.receive()).data, b'RFB 003.008\n')
                    await ws.send_bytes(payload)
                    self.assertEqual(await asyncio.wait_for(received, 5), payload)
                    parts = bytearray()
                    while len(parts) < len(payload):
                        msg = await asyncio.wait_for(ws.receive(), 5)
                        self.assertEqual(msg.type, web.WSMsgType.BINARY)
                        parts.extend(msg.data)
                    self.assertEqual(parts, payload[::-1])
        finally:
            tcp.close()
            await tcp.wait_closed()
            await runner.cleanup()


if __name__ == '__main__':
    unittest.main()
