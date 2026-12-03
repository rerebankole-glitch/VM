import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    CLOUD_PROVIDER_QUOTAS,
    DEFAULT_NOVNC_VAULT_URL,
    NoVncEngine,
    RENDER_DEFAULT_URL,
    buildBridgedCodespaceEndpoint,
    downloadVaultWorkspace,
    getOrCreateSaveKey,
    normalizeNoVncEndpoint,
    wakeOrDiscoverGithubCodespace,
} from "../app/novnc.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("normalizeNoVncEndpoint converts Hugging Face Space shorthand, URLs, and WSS endpoints", () => {
    const fromSlug = normalizeNoVncEndpoint("rerebankole/antix-cloud-vm");
    assert.equal(fromSlug.ok, true);
    assert.equal(fromSlug.httpBase, "https://rerebankole-antix-cloud-vm.hf.space");
    assert.equal(fromSlug.wsUrl, "wss://rerebankole-antix-cloud-vm.hf.space/websockify");

    const fromSpacesUrl = normalizeNoVncEndpoint("https://huggingface.co/spaces/User_One/My_Linux_VM/tree/main");
    assert.equal(fromSpacesUrl.ok, true);
    assert.equal(fromSpacesUrl.httpBase, "https://user-one-my-linux-vm.hf.space");
    assert.equal(fromSpacesUrl.wsUrl, "wss://user-one-my-linux-vm.hf.space/websockify");

    const fromDirect = normalizeNoVncEndpoint("https://demo-antix.hf.space/");
    assert.equal(fromDirect.ok, true);
    assert.equal(fromDirect.httpBase, "https://demo-antix.hf.space");
    assert.equal(fromDirect.wsUrl, "wss://demo-antix.hf.space/websockify");

    const fromCodespacePreview = normalizeNoVncEndpoint("https://fuzzy-doodle-7860.preview.app.github.dev/");
    assert.equal(fromCodespacePreview.ok, true);
    assert.equal(fromCodespacePreview.httpBase, "https://fuzzy-doodle-7860.app.github.dev");
    assert.equal(fromCodespacePreview.wsUrl, "wss://fuzzy-doodle-7860.app.github.dev/websockify");
    assert.equal(fromCodespacePreview.isCloudWakeable, true);

    const fromRender = normalizeNoVncEndpoint("https://antix-novnc-vm.onrender.com");
    assert.equal(fromRender.ok, true);
    assert.equal(fromRender.httpBase, "https://antix-novnc-vm.onrender.com");
    assert.equal(fromRender.wsUrl, "wss://antix-novnc-vm.onrender.com/websockify");
    assert.equal(fromRender.isCloudWakeable, true);

    const fromLocalWs = normalizeNoVncEndpoint("ws://127.0.0.1:7860/websockify");
    assert.equal(fromLocalWs.ok, true);
    assert.equal(fromLocalWs.httpBase, "http://127.0.0.1:7860");
    assert.equal(fromLocalWs.wsUrl, "ws://127.0.0.1:7860/websockify");

    assert.equal(normalizeNoVncEndpoint("").ok, false);
    assert.equal(normalizeNoVncEndpoint("ftp://bad.example.com").ok, false);
});

test("getOrCreateSaveKey generates 128-bit axvm_* keys and preserves explicit keys", () => {
    const generated = getOrCreateSaveKey();
    assert.match(generated, /^axvm_[0-9a-f]{32}$/);
    assert.equal(getOrCreateSaveKey("my-custom-save-key-12345"), "my-custom-save-key-12345");
});

test("vendored @novnc/novnc ES modules, Supabase vault source, Codespaces & Render Docker files validate cleanly", () => {
    assert.ok(DEFAULT_NOVNC_VAULT_URL.includes("novnc-save-vault"));
    assert.ok(fs.existsSync(path.join(ROOT, "assets/novnc/core/rfb.js")));
    assert.equal(fs.readFileSync(path.join(ROOT, "assets/novnc/VERSION"), "utf8").trim(), "1.7.0");
    assert.ok(fs.existsSync(path.join(ROOT, "tools/supabase-novnc-vault.ts")));
    assert.ok(fs.existsSync(path.join(ROOT, "Dockerfile")));
    assert.ok(fs.existsSync(path.join(ROOT, "render.yaml")));
    assert.ok(fs.existsSync(path.join(ROOT, ".devcontainer/devcontainer.json")));

    execFileSync("python3", ["-m", "py_compile", path.join(ROOT, "cloud-vm/server.py")]);
    execFileSync("bash", ["-n", path.join(ROOT, "cloud-vm/start-container.sh")]);
    execFileSync("bash", ["-n", path.join(ROOT, "cloud-vm/start-codespace.sh")]);
    execFileSync("bash", ["-n", path.join(ROOT, ".devcontainer/codespace-entrypoint.sh")]);
    assert.ok(fs.existsSync(path.join(ROOT, ".devcontainer/Dockerfile")));
    assert.equal(CLOUD_PROVIDER_QUOTAS.render.hoursBadge, "750 hrs / mo Free");
    assert.equal(CLOUD_PROVIDER_QUOTAS.codespace.hoursBadge, "120 core-hrs / mo Free");
});

test("buildBridgedCodespaceEndpoint bridges cross-origin Codespaces via Render and wakeOrDiscoverGithubCodespace auto-starts sleeping Codespaces", async () => {
    const bridged = buildBridgedCodespaceEndpoint(
        "https://fuzzy-doodle-7860.preview.app.github.dev",
        { bridgeBaseUrl: RENDER_DEFAULT_URL, currentHostname: "antix-novnc-vm.onrender.com" },
    );
    assert.equal(bridged.ok, true);
    assert.equal(bridged.isCodespaceBridge, true);
    assert.equal(bridged.hostLabel, "fuzzy-doodle-7860.app.github.dev");
    assert.equal(
        bridged.wsUrl,
        "wss://antix-novnc-vm.onrender.com/websockify?upstream=https%3A%2F%2Ffuzzy-doodle-7860.app.github.dev",
    );

    const sameOrigin = buildBridgedCodespaceEndpoint(
        "https://fuzzy-doodle-7860.app.github.dev",
        { bridgeBaseUrl: RENDER_DEFAULT_URL, currentHostname: "fuzzy-doodle-7860.app.github.dev" },
    );
    assert.equal(sameOrigin.isCodespaceBridge, false);
    assert.equal(sameOrigin.wsUrl, "wss://fuzzy-doodle-7860.app.github.dev/websockify");

    // Verify fast sleeping-Codespace detection throws CODESPACE_SLEEPING immediately
    const sleepingEngine = new NoVncEngine({
        fetchImpl: async () => new Response(
            JSON.stringify({ ok: false, codespaceSleeping: true, error: "Codespace stopped" }),
            { status: 502, headers: { "Content-Type": "application/json" } },
        ),
    });
    await assert.rejects(
        () => sleepingEngine.wakeBackend(bridged, "axvm_0123456789abcdef0123456789abcdef"),
        (err) => err.code === "CODESPACE_SLEEPING",
    );

    // Verify GitHub API auto-wake starts a sleeping Codespace automatically
    const ghCalls = [];
    const ghRes = await wakeOrDiscoverGithubCodespace({
        token: "ghp_test_token_123",
        fetchImpl: async (url, init = {}) => {
            ghCalls.push({ url, method: init.method || "GET" });
            if (url.includes("/repos/rerebankole-glitch/VM/codespaces")) {
                return new Response(
                    JSON.stringify({ codespaces: [{ name: "shiny-space-123", state: "Shutdown" }] }),
                    { status: 200 },
                );
            }
            if (url.endsWith("/user/codespaces/shiny-space-123/start")) {
                return new Response(JSON.stringify({ state: "Starting" }), { status: 200 });
            }
            if (url.endsWith("/user/codespaces/shiny-space-123")) {
                return new Response(JSON.stringify({ name: "shiny-space-123", state: "Available" }), { status: 200 });
            }
            throw new Error(`Unexpected GH URL: ${url}`);
        },
    });
    assert.equal(ghRes.ok, true);
    assert.equal(ghRes.started, true);
    assert.equal(ghRes.portUrl, "https://shiny-space-123-7860.app.github.dev");
    assert.equal(ghCalls.some((c) => c.method === "POST" && c.url.endsWith("/start")), true);
});

test("NoVncEngine wakes/auto-restores on start, saves manually on demand, and disconnects cleanly", async () => {
    const calls = [];
    const fakeCanvas = {
        toBlob: (cb) => cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" })),
    };
    const fakeContainer = {
        innerHTML: "",
        querySelector: (sel) => (sel === "canvas" ? fakeCanvas : null),
    };

    let activeRfb = null;
    const rfbFactory = (target, wsUrl, options) => {
        const listeners = new Map();
        const rfb = {
            target,
            wsUrl,
            options,
            scaleViewport: false,
            resizeSession: false,
            clipViewport: false,
            focusOnClick: false,
            qualityLevel: 0,
            compressionLevel: 0,
            sentKeys: [],
            ctrlAltDelCount: 0,
            clipboardPayloads: [],
            addEventListener(type, fn) {
                listeners.set(type, fn);
            },
            emit(type, detail = {}) {
                listeners.get(type)?.({ detail });
            },
            focus() {},
            blur() {},
            sendCtrlAltDel() {
                this.ctrlAltDelCount++;
            },
            sendKey(keysym, code, down) {
                this.sentKeys.push({ keysym, code, down });
            },
            clipboardPasteFrom(text) {
                this.clipboardPayloads.push(text);
            },
            disconnect() {
                this.emit("disconnect", { clean: true });
            },
        };
        activeRfb = rfb;
        setTimeout(() => {
            rfb.emit("connect", {});
        }, 5);
        return rfb;
    };

    const fetchImpl = async (url, init = {}) => {
        calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
        if (url.endsWith("/api/wake")) {
            return new Response(
                JSON.stringify({
                    ok: true,
                    vncReady: true,
                    restore: { ok: true, restored: true, meta: { sizeBytes: 42_000 } },
                    host: { cpus: 2, ramTotalMB: 16384, ramUsedMB: 612, diskTotalGB: 50, diskUsedGB: 2.1, loadavg: [0.12] },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            );
        }
        if (url.endsWith("/api/save")) {
            return new Response(
                JSON.stringify({
                    ok: true,
                    sizeBytes: 58_112,
                    vault: { meta: { sizeBytes: 58_112, savedAt: "2026-11-30T12:00:00Z" } },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            );
        }
        if (url.endsWith("/api/health")) {
            return new Response(
                JSON.stringify({ ok: true, cpus: 2, ramTotalMB: 16384, ramUsedMB: 640 }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            );
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const engine = new NoVncEngine({
        container: fakeContainer,
        rfbFactory,
        fetchImpl,
    });

    const started = await engine.start({
        endpointUrl: "demo-user/antix-16gb",
        saveKey: "vmk-0123456789abcdef0123456789abcdef",
        ownerToken: "axtok_test_owner",
        autoRestore: true,
    });

    assert.equal(engine.isRunning, true);
    assert.equal(started.endpoint.wsUrl, "wss://demo-user-antix-16gb.hf.space/websockify");
    assert.equal(started.wakeInfo.restore.restored, true);
    assert.equal(calls[0].url, "https://demo-user-antix-16gb.hf.space/api/wake");

    // Verify manual save ONLY runs when saveWorkspace() is called explicitly
    assert.equal(calls.filter((c) => c.url.endsWith("/api/save")).length, 0);
    const saveRes = await engine.saveWorkspace({ label: "My Workspace" });
    assert.equal(saveRes.sizeBytes, 58_112);
    assert.equal(calls.filter((c) => c.url.endsWith("/api/save")).length, 1);

    engine.sendEnter();
    engine.sendCtrlAltDel();
    engine.sendClipboard("echo hello");
    assert.throws(() => engine.sendClipboard("unicode —"), /does not support Unicode/);
    activeRfb._clipboardServerCapabilitiesFormats = { 1: true };
    activeRfb._clipboardServerCapabilitiesActions = { [1 << 27]: true };
    engine.sendClipboard("unicode —");
    assert.throws(() => engine.sendClipboard("x".repeat(1000001)), /too long/);
    assert.equal(activeRfb.sentKeys.length, 2);
    assert.equal(activeRfb.ctrlAltDelCount, 1);
    assert.deepEqual(activeRfb.clipboardPayloads, ["echo hello", "unicode —"]);

    const shot = await engine.captureScreenshotBlob();
    assert.equal(shot.type, "image/png");

    await engine.stop();
    assert.equal(engine.state, "stopped");
});

test("NoVncEngine refuses to boot a gated Cloud endpoint without an owner token", async () => {
    let fetches = 0;
    const engine = new NoVncEngine({
        container: { innerHTML: "", querySelector: () => null, hidden: false },
        fetchImpl: async () => {
            fetches += 1;
            throw new Error("must not wake before the owner gate passes");
        },
    });

    await assert.rejects(
        () => engine.start({ endpointUrl: "https://antix-novnc-vm.onrender.com" }),
        (err) => err.code === "OWNER_AUTH_REQUIRED",
    );
    assert.equal(fetches, 0, "pre-check must run before any wake request");
    assert.equal(engine.state, "error", "failed pre-check must not stick in starting");
    assert.equal(engine.isActive, false, "failed pre-check must not block a retry");
});

test("NoVncEngine wake failures reset state to error so Boot can be retried", async () => {
    const engine = new NoVncEngine({
        container: { innerHTML: "", querySelector: () => null, hidden: false },
        fetchImpl: async () => new Response(
            JSON.stringify({ ok: false, error: "Owner password required." }),
            { status: 401, headers: { "Content-Type": "application/json" } },
        ),
    });

    await assert.rejects(
        () => engine.start({
            endpointUrl: "https://antix-novnc-vm.onrender.com",
            ownerToken: "axtok_expired_session",
        }),
        (err) => err.code === "OWNER_AUTH_REQUIRED",
    );
    assert.equal(engine.state, "error", "wake throw must move state off starting");
    assert.equal(engine.isActive, false, "isActive must be false so bootNoVncMachine can retry");
});

test("NoVncEngine throws CLOUD_WAKE_FAILED instead of a generic WebSocket error when wake never succeeds", async () => {
    const engine = new NoVncEngine({
        container: { innerHTML: "", querySelector: () => null, hidden: false },
        fetchImpl: async () => new Response(
            JSON.stringify({ ok: false, error: "container not ready" }),
            { status: 503, headers: { "Content-Type": "application/json" } },
        ),
        wakeRetryDelayMs: 2,
    });

    await assert.rejects(
        () => engine.start({
            endpointUrl: "https://antix-novnc-vm.onrender.com",
            ownerToken: "axtok_valid_but_wake_fails",
            connectTimeoutMs: 500,
        }),
        (err) => err.code === "CLOUD_WAKE_FAILED" && /did not respond to \/api\/wake/.test(err.message),
    );
    assert.equal(engine.state, "error");
});

test("NoVncEngine surfaces the RFB close code/reason when the WebSocket dies before connect", async () => {
    const fakeContainer = { innerHTML: "", querySelector: () => null, hidden: false };
    const rfbFactory = () => {
        const listeners = new Map();
        const rfb = {
            scaleViewport: false,
            resizeSession: false,
            clipViewport: false,
            qualityLevel: 0,
            compressionLevel: 0,
            addEventListener(type, fn) {
                listeners.set(type, fn);
            },
            emit(type, detail = {}) {
                listeners.get(type)?.({ detail });
            },
            focus() {},
            disconnect() {
                this.emit("disconnect", { clean: true });
            },
        };
        // Server closes with 1011 before the RFB handshake completes.
        setTimeout(() => {
            rfb.emit("disconnect", {
                clean: false,
                reason: "Connection closed (code: 1011, reason: VNC server unavailable)",
                code: 1011,
                closeReason: "VNC server unavailable",
            });
        }, 5);
        return rfb;
    };

    const engine = new NoVncEngine({
        container: fakeContainer,
        rfbFactory,
        fetchImpl: async () => new Response(
            JSON.stringify({ ok: true, vncReady: false, restore: { restored: false } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    await assert.rejects(
        () => engine.start({
            endpointUrl: "https://antix-novnc-vm.onrender.com",
            ownerToken: "axtok_test_owner",
            connectTimeoutMs: 5_000,
        }),
        (err) => err.code === "VNC_UNAVAILABLE"
            && /1011/.test(err.message)
            && /not ready yet/.test(err.message)
            && /try Boot again/.test(err.message),
    );
    assert.equal(engine.state, "error");
});

test("vendored rfb.js exposes fail/close details, server sends no-cache, start script waits for RFB port", () => {
    const rfbSrc = fs.readFileSync(path.join(ROOT, "assets/novnc/core/rfb.js"), "utf8");
    assert.match(rfbSrc, /_rfbFailReason = ""/, "rfb must init a fail-reason field");
    assert.match(rfbSrc, /this\._rfbFailReason = typeof details/, "_fail must record details");
    assert.match(rfbSrc, /reason: this\._rfbFailReason/, "disconnect detail must carry the fail reason");
    assert.match(rfbSrc, /code: this\._rfbCloseCode/, "disconnect detail must carry the WS close code");
    assert.match(rfbSrc, /closeReason: this\._rfbCloseReason/, "disconnect detail must carry the WS close reason");

    const serverSrc = fs.readFileSync(path.join(ROOT, "cloud-vm/server.py"), "utf8");
    assert.match(
        serverSrc,
        /headers=\{"Cache-Control": "no-cache"\}/,
        "static files must revalidate so stale cached JS can never mask a deploy",
    );

    const startSrc = fs.readFileSync(path.join(ROOT, "cloud-vm/start-container.sh"), "utf8");
    // Passive listen check ONLY: a bare TCP connect+close (no RFB handshake)
    // makes Xtigervnc count a security failure and blacklist 127.0.0.1 —
    // after that every boot's WebSocket died instantly with close 1006
    // ("Too many security failures").
    assert.match(startSrc, /\/proc\/net\/tcp/, "start script must wait for the RFB port via the passive /proc listen table");
    assert.match(
        startSrc,
        /port_hex = '%04X' % int\(os\.environ\.get\('VNC_PORT'/,
        "passive wait must derive the LISTEN port hex from VNC_PORT",
    );
    assert.doesNotMatch(
        startSrc,
        /create_connection/,
        "start script must never open a bare TCP connection to VNC (triggers the blacklist)",
    );

    // Render injects /portdetectorv2 which bare-connects every listening
    // port every second — that is what fills the failure counter. Both the
    // boot script and a server-side watchdog must keep it dead, and VNC
    // must sit on a non-default port as defense in depth.
    assert.match(startSrc, /pkill -x portdetectorv2/, "start script must kill Render's port detector");
    assert.match(startSrc, /-rfbport "\$VNC_PORT"/, "Xtigervnc must listen on the configurable VNC_PORT");
    assert.match(
        serverSrc,
        /portdetectorv2/,
        "server.py must keep a watchdog against the injected port detector",
    );
    assert.match(serverSrc, /pkill", "-x", "portdetectorv2"/, "watchdog must pkill the detector by exact name");

    // Same rule for the health/wake readiness probe — it runs on every
    // /api/health ping (Render checks every few seconds).
    const vncReadyFn = serverSrc.slice(
        serverSrc.indexOf("def is_vnc_ready"),
        serverSrc.indexOf("def read_cgroup_mem"),
    );
    assert.match(vncReadyFn, /\/proc\/net\/tcp/, "is_vnc_ready must use the passive /proc listen table");
    assert.doesNotMatch(
        vncReadyFn,
        /create_connection/,
        "is_vnc_ready must never connect — Xtigervnc blacklists bare connects",
    );
});

test("GPU emulator stack: Mesa llvmpipe cloud GPU + browser GPU card", () => {
    const dockerfile = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
    const serverSrc = fs.readFileSync(path.join(ROOT, "cloud-vm/server.py"), "utf8");
    const fusionSrc = fs.readFileSync(path.join(ROOT, "app/fusion-os.js"), "utf8");
    const indexSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT, "app/app.js"), "utf8");

    // Cloud image ships the software GPU (GPU hardware emulated on the EPYC cores).
    assert.match(dockerfile, /libgl1-mesa-dri/, "Dockerfile must install Mesa DRI drivers (llvmpipe)");
    assert.match(dockerfile, /mesa-utils/, "Dockerfile must install glxinfo/glxgears");

    // Server identifies the emulated GPU and exposes it on /api/health.
    assert.match(serverSrc, /glxinfo/, "server must probe the GPU via glxinfo");
    assert.match(serverSrc, /async def probe_gpu/, "server must have a GPU probe");
    assert.match(serverSrc, /glxgears/, "server must benchmark the emulated GPU with glxgears");
    assert.match(serverSrc, /"gpu": dict\(GPU_INFO\)/, "health payload must include the gpu object");

    // FusionOS surfaces it in the Task Manager and neofetch.
    assert.match(fusionSrc, /GPU \(Emulated\)/, "Task Manager must show the GPU card");
    assert.match(fusionSrc, /info\.gpu/, "telemetry must map the health gpu field");
    assert.match(fusionSrc, /GPU: \$\{gpuLabel\(hostInfo\)\}/, "neofetch must print the GPU line");

    // Browser WebVM: GPU Emulator card + single Best Settings hero pill.
    assert.match(indexSrc, /id="gpu-emu-card"/, "Overdrive section must show the GPU Emulator card");
    assert.match(indexSrc, /id="btn-hero-best"/, "hero must offer the single Best Settings pill");
    assert.match(indexSrc, /Mesa llvmpipe/, "Render card must advertise the emulated GPU");
    assert.match(appSrc, /dom\.btnHeroBest\.addEventListener\("click", \(\) => applyHardwarePreset\("overdrive"\)\)/,
        "best pill must apply the overdrive ceiling preset");
    assert.match(appSrc, /gpu-emu-mode/, "app must drive the GPU Emulator card");
});

test("FusionOS desktop session: custom UI systems on the real Debian base", () => {
    const startSrc = fs.readFileSync(path.join(ROOT, "cloud-vm/start-container.sh"), "utf8");
    const dockerfile = fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");

    // Start-menu style root menu with structured submenus (Win/macOS UI system).
    assert.match(startSrc, /\.icewm\/menu/, "boot must install the FusionOS root menu");
    assert.match(startSrc, /submenu "System Tools" \{/, "menu must have a System Tools submenu");
    assert.match(startSrc, /submenu "Settings" \{/, "menu must have a Settings submenu");
    assert.match(startSrc, /About This PC/, "menu must expose the About element");

    // About This PC backed by real /proc + GPU data, and wallpaper branding.
    assert.match(startSrc, /fusion-about/, "boot must install the About This PC script");
    assert.match(startSrc, /OpenGL renderer/, "About must report the real GPU renderer");
    assert.match(startSrc, /fusionos-wallpaper\.png/, "boot must generate the branded wallpaper");
    assert.match(startSrc, /xwallpaper/, "session must apply the wallpaper via xwallpaper");

    // Image ships the tools that make the custom desktop possible.
    assert.match(dockerfile, /imagemagick/, "Dockerfile must ship ImageMagick (wallpaper + screenshots)");
    assert.match(dockerfile, /xwallpaper/, "Dockerfile must ship xwallpaper");
});

test("Minimal UI: VM cursor swap, best-settings-only hero and dashboard IA", () => {
    const styles = fs.readFileSync(path.join(ROOT, "app/styles.css"), "utf8");
    const indexSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const appSrc = fs.readFileSync(path.join(ROOT, "app/app.js"), "utf8");
    const fusionSrc = fs.readFileSync(path.join(ROOT, "app/fusion-os.js"), "utf8");

    // Host cursor hides over BOTH VM surfaces (noVNC cloud + v86 WebVM);
    // noVNC's inline url() (the VM cursor) still wins over this rule.
    assert.match(styles, /#novnc_container canvas,[\s\S]*cursor: none;/, "noVNC framebuffer must use the guest cursor");
    assert.match(styles, /#novnc_container\s*\{\s*cursor: default;/, "letterbox must keep a visible system pointer");
    assert.match(styles, /#screen_container,[\s\S]*cursor: none;/, "v86 stage must hide the host cursor");
    assert.match(styles, /#novnc_container canvas/, "rule must cover the noVNC canvas");

    // Website shows ONE hero control: the Best Settings pill.
    assert.match(indexSrc, /id="btn-hero-best"/, "hero must offer the single Best Settings pill");
    assert.doesNotMatch(indexSrc, /id="btn-hero-overdrive"/, "old multi-pill hero must be gone");
    assert.doesNotMatch(indexSrc, /id="btn-hero-max"/, "old multi-pill hero must be gone");

    // Advanced knobs live behind collapsed <details>; best + GPU cards stay visible.
    const advCount = (indexSrc.match(/class="advanced-details"/g) || []).length;
    assert.ok(advCount >= 1, `expected the advanced-details group, got ${advCount}`);
    assert.match(indexSrc, /id="best-settings-notes"/, "Best Settings card must exist");
    assert.ok(
        indexSrc.indexOf('id="best-settings-card"') < indexSrc.indexOf('id="cpu-mode-select"'),
        "Best card must come before the advanced knobs",
    );

    // app.js drives the new pill + live best-settings summary.
    assert.match(appSrc, /btnHeroBest: \$\("btn-hero-best"\)/, "dom must reference the best pill");
    assert.match(appSrc, /applyHardwarePreset\("overdrive"\)\)/, "best pill applies the overdrive preset");
    assert.doesNotMatch(appSrc, /btnHeroOverdrive/, "old hero pill wiring must be gone");

    // Dashboard IA: side navigation + exactly ten views, switched by switchView().
    const navCount = (indexSrc.match(/data-nav="/g) || []).length;
    const viewCount = (indexSrc.match(/data-view="/g) || []).length;
    assert.strictEqual(navCount, 10, `side nav must have10 entries, got ${navCount}`);
    assert.strictEqual(viewCount, 10, `dashboard must have10 views, got ${viewCount}`);
    assert.match(indexSrc, /<nav class="side-nav"/, "side navigation must wrap the views");
    assert.match(appSrc, /function switchView\(/, "app must implement switchView");
    assert.match(appSrc, /switchView\("console"\)/, "booting must land on the Console view");
    assert.match(appSrc, /switchView\("settings"\)/, "settings button must open the Settings view");

    assert.match(fusionSrc, /#mountX11Portal/, "desktop must still wire the X11 portal");
    assert.match(indexSrc, /id="fusion_container"/, "FusionOS desktop host must exist for X11 apps");
    assert.match(appSrc, /dom\.btnSettings/, "settings button must stay wired");
});

test('apply desktop style requires a connected owner and sends only the fixed command', async () => {
    const requests = [];
    const engine = new NoVncEngine({
        container: {innerHTML:'', querySelector:() => null},
        fetchImpl: async (url, options) => {
            requests.push({url, options});
            return new Response(JSON.stringify({ok:true, exitCode:0}), {status:200});
        },
    });
    await assert.rejects(() => engine.applyDesktopStyle(), /Connect/);
    engine.state = 'running';
    engine.endpoint = {httpBase:'https://example.com', apiQuery:'?upstream=valid'};
    await assert.rejects(() => engine.applyDesktopStyle(), /Unlock/);
    engine.ownerToken = 'test-token';
    await engine.applyDesktopStyle();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://example.com/api/exec?upstream=valid');
    assert.equal(requests[0].options.headers['X-Owner-Token'], 'test-token');
    assert.deepEqual(JSON.parse(requests[0].options.body), {command: 'sh "${VM_WEB_ROOT:?}/assets/desktop/apply-theme.sh"'});
    engine.fetchImpl = async () => new Response(JSON.stringify({ok:true, exitCode:1, stderr:'style failed'}), {status:200});
    await assert.rejects(() => engine.applyDesktopStyle(), /style failed/);
});

test('cloud save surfaces restore failure and sends override only when explicitly requested', async () => {
    const requests = [];
    const engine = new NoVncEngine({fetchImpl: async (_url, options) => {
        requests.push(options);
        return options.headers['X-Allow-Overwrite-After-Restore-Failure'] === 'yes'
            ? new Response(JSON.stringify({ok:true, sizeBytes:10}), {status:200})
            : new Response(JSON.stringify({ok:false, code:'RESTORE_FAILED', error:'Restore failed'}), {status:409});
    }});
    engine.endpoint = {httpBase:'https://example.com', apiQuery:'?upstream=valid'};
    engine.saveKey = 'axvm_0123456789abcdef';
    engine.ownerToken = 'test-token';
    await assert.rejects(() => engine.saveWorkspace(), error => error.code === 'RESTORE_FAILED');
    assert.equal(requests[0].headers['X-Allow-Overwrite-After-Restore-Failure'], undefined);
    assert.equal((await engine.saveWorkspace({allowOverwriteAfterRestoreFailure:true})).sizeBytes, 10);
    assert.equal(requests[1].headers['X-Allow-Overwrite-After-Restore-Failure'], 'yes');
});


test('workspace export downloads only the authenticated saved archive and fails safely', async () => {
    const requests = [];
    const good = async (url, init) => {
        requests.push({url, init});
        return new Response(new Uint8Array([31,139,8]), {status:200, headers:{'Content-Type':'application/gzip'}});
    };
    const key = 'axvm_0123456789abcdef';
    const blob = await downloadVaultWorkspace(key, {fetchImpl:good, ownerToken:'owner', vaultUrl:'https://vault.test'});
    assert.equal(blob.size, 3);
    assert.deepEqual(requests[0].init.headers, {'X-Save-Key':key, 'X-Owner-Token':'owner'});
    assert.equal(requests[0].url, 'https://vault.test/load');
    await assert.rejects(() => downloadVaultWorkspace(key, {fetchImpl:good}), /Unlock/);
    await assert.rejects(() => downloadVaultWorkspace(key, {ownerToken:'owner', fetchImpl:async () => new Response('', {status:404})}), /No saved/);
    await assert.rejects(() => downloadVaultWorkspace(key, {ownerToken:'owner', fetchImpl:async () => new Response('html', {status:200, headers:{'Content-Type':'text/html'}})}), /gzip/);
});

test('cloud wake clearly reports authentication verification outages without retrying or falling back', async () => {
    let calls = 0;
    const engine = new NoVncEngine({fetchImpl:async () => {calls++; return new Response(JSON.stringify({code:'AUTH_SERVICE_UNAVAILABLE', error:'Verification unavailable'}), {status:503});}});
    const endpoint = normalizeNoVncEndpoint('https://antix-novnc-vm.onrender.com');
    await assert.rejects(() => engine.wakeBackend(endpoint, 'axvm_0123456789abcdef', {ownerToken:'test'}), error => error.code === 'AUTH_SERVICE_UNAVAILABLE');
    assert.equal(calls, 1);
});
