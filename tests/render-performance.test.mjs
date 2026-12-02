import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NoVncEngine } from '../app/novnc.js';

async function connect(endpointUrl) {
    const instances = [];
    const fetchImpl = async url => new Response(JSON.stringify(url.includes('/api/health')
        ? {ok: true, ramTotalMB: 65536, ramUsedMB: 1000, containerRamLimitMB: 512, containerRamUsedMB: 300, containerCpuQuotaCores: 0.1}
        : {ok: true, vncReady: true}), {status: 200, headers: {'Content-Type': 'application/json'}});
    const rfbFactory = () => {
        const listeners = new Map();
        const rfb = { addEventListener(type, fn) { listeners.set(type, fn); },
            disconnect() { listeners.get('disconnect')?.({detail: {clean: true}}); } };
        instances.push(rfb);
        setTimeout(() => listeners.get('connect')?.({detail: {}}), 0);
        return rfb;
    };
    const engine = new NoVncEngine({container: {hidden:false, innerHTML:'', querySelector: () => null}, fetchImpl, rfbFactory});
    let metrics;
    engine.addEventListener('metrics', e => { metrics = e.detail; });
    await engine.start({endpointUrl, ownerToken: 'test', autoRestore: false});
    await new Promise(resolve => setTimeout(resolve, 0));
    return { engine, rfb: instances[0], metrics };
}

test('Render stream uses bounded resize and reports actual cgroup memory', async () => {
    const {engine, rfb, metrics} = await connect('https://antix-novnc-vm.onrender.com');
    assert.equal(rfb.maxRemoteWidth, 1366);
    assert.equal(rfb.maxRemoteHeight, 768);
    assert.equal(rfb.qualityLevel, 6);
    assert.equal(rfb.compressionLevel, 2);
    assert.equal(rfb.resizeSession, true);
    assert.equal(metrics.host.ramTotalMB, 512);
    assert.equal(metrics.host.ramUsedMB, 300);
    assert.equal(metrics.host.cpuQuota, 0.1);
    await engine.stop();
});

test('Codespaces through Render bridge retains normal quality and uncapped resize', async () => {
    const {engine, rfb} = await connect('https://antix-novnc-vm.onrender.com/websockify?upstream=https%3A%2F%2Fexample-7860.app.github.dev');
    assert.equal(rfb.maxRemoteWidth, 0);
    assert.equal(rfb.maxRemoteHeight, 0);
    assert.equal(rfb.qualityLevel, 8);
    await engine.stop();
});

test('Render Firefox defaults are reversible and startup benchmark is opt-in', () => {
    const policy = JSON.parse(readFileSync('cloud-vm/firefox/policies.json', 'utf8'));
    for (const setting of Object.values(policy.policies.Preferences)) assert.equal(setting.Status, 'default');
    assert.equal(policy.policies.Preferences['dom.ipc.processCount'].Value, 2);
    assert.equal(policy.policies.Preferences['browser.tabs.unloadOnLowMemory'].Value, true);
    assert.equal(policy.policies.Preferences['browser.startup.page'].Value, 0);
    const server = readFileSync('cloud-vm/server.py', 'utf8');
    assert.match(server, /os\.environ\.get\("GPU_BENCHMARK"\) != "1"/);
    assert.ok(server.indexOf('os.environ.get("GPU_BENCHMARK")') < server.indexOf('["glxgears", "-geometry"'));
    assert.match(readFileSync('Dockerfile', 'utf8'), /COPY cloud-vm\/firefox\/policies\.json \/usr\/lib\/firefox-esr\/distribution\/policies\.json/);
});

test('VNC WebSocket skips the extra compression layer without altering RFB encodings', () => {
    const server = readFileSync('cloud-vm/server.py', 'utf8');
    const handler = server.slice(server.indexOf('async def handle_websockify('), server.indexOf('async def handle_static('));
    assert.match(handler, /web\.WebSocketResponse\([\s\S]*?compress=False/);
    assert.match(handler, /writer\.write\(msg\.data\)/);
    assert.match(handler, /ws\.send_bytes\(chunk\)/);
    assert.match(handler, /getattr\(ws, "close_reason", None\)/);
});


test('cloud startup avoids optional GPU probe and repeated Python interpreter startups', () => {
    const server = readFileSync('cloud-vm/server.py', 'utf8');
    assert.match(server, /os\.environ\.get\("GPU_PROBE_ON_START"\) == "1"/);
    const startup = readFileSync('cloud-vm/start-container.sh', 'utf8');
    const wait = startup.slice(startup.indexOf('# The X11 socket'), startup.indexOf('DISPLAY=:1 "$HOME/.vnc/xstartup"'));
    assert.match(wait, /python3 - <<'PYWAIT'/);
    assert.match(wait, /for _ in range\(60\)/);
    assert.doesNotMatch(wait, /for _ in \$\(seq 1 60\)/);
});
