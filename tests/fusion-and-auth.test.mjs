import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    OWNER_TOKEN_STORAGE_KEY,
    changeOwnerPassword,
    clearOwnerToken,
    fetchOwnerAuthStatus,
    getStoredOwnerToken,
    loginOwnerPassword,
    setStoredOwnerToken,
    setupOwnerPassword,
} from "../app/auth.js";
import {
    CATALOG,
    DEFAULT_EDITION_ID,
    getEntry,
} from "../app/catalog.js";
import { FUSION_WALLPAPERS, FusionOsEngine } from "../app/fusion-os.js";
import {
    NoVncEngine,
    NOVNC_VAULT_URL,
    fetchVaultSaveMeta,
} from "../app/novnc.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
    };
}

/* ============================== Owner Auth Gate (app/auth.js) ============================== */

test("owner token storage roundtrips and clears via the shared storage key", () => {
    const storage = makeStorage();
    assert.equal(getStoredOwnerToken(storage), "");
    setStoredOwnerToken("tok_abc123", storage);
    assert.equal(getStoredOwnerToken(storage), "tok_abc123");
    assert.equal(storage.getItem(OWNER_TOKEN_STORAGE_KEY), "tok_abc123");
    clearOwnerToken(storage);
    assert.equal(getStoredOwnerToken(storage), "");
});

test("fetchOwnerAuthStatus sends X-Owner-Token and returns the gate status", async () => {
    const calls = [];
    const data = await fetchOwnerAuthStatus({
        token: "tok_gate",
        fetchImpl: async (url, init = {}) => {
            calls.push({ url, headers: init.headers || {} });
            return new Response(
                JSON.stringify({ ok: true, initialized: true, authenticated: true }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            );
        },
    });
    assert.equal(data.authenticated, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/auth-status"), `unexpected url ${calls[0].url}`);
    assert.equal(calls[0].headers["X-Owner-Token"], "tok_gate");
    assert.ok(calls[0].url.startsWith(NOVNC_VAULT_URL), "must hit the Supabase Owner Auth Gate");
});

test("setupOwnerPassword, loginOwnerPassword and changeOwnerPassword persist rotated owner tokens", async () => {
    const storage = makeStorage();
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push({
            url,
            method: init.method || "GET",
            headers: init.headers || {},
            body: init.body ? JSON.parse(init.body) : null,
        });
        if (url.endsWith("/auth-setup")) {
            return new Response(JSON.stringify({ ok: true, token: "tok_setup" }), { status: 200 });
        }
        if (url.endsWith("/auth-login")) {
            return new Response(JSON.stringify({ ok: true, token: "tok_login" }), { status: 200 });
        }
        if (url.endsWith("/auth-change")) {
            return new Response(JSON.stringify({ ok: true, token: "tok_rotated" }), { status: 200 });
        }
        throw new Error(`Unexpected auth URL: ${url}`);
    };

    const setup = await setupOwnerPassword("secret-owner-1", { fetchImpl, storage });
    assert.equal(setup.ok, true);
    assert.equal(getStoredOwnerToken(storage), "tok_setup");

    const login = await loginOwnerPassword("secret-owner-1", { fetchImpl, storage });
    assert.equal(login.ok, true);
    assert.equal(getStoredOwnerToken(storage), "tok_login");

    await changeOwnerPassword("secret-owner-1", "secret-owner-2", { fetchImpl, storage });
    assert.equal(getStoredOwnerToken(storage), "tok_rotated");

    const changeCall = calls.find((c) => c.url.endsWith("/auth-change"));
    assert.ok(changeCall, "auth-change must be called");
    assert.equal(changeCall.method, "POST");
    assert.equal(changeCall.headers["X-Owner-Token"], "tok_login", "change must prove the current session");
    assert.deepEqual(changeCall.body, { currentPassword: "secret-owner-1", newPassword: "secret-owner-2" });
});

test("loginOwnerPassword surfaces the server's incorrect-password error", async () => {
    await assert.rejects(
        () => loginOwnerPassword("wrong-password", {
            fetchImpl: async () => new Response(
                JSON.stringify({ ok: false, error: "Incorrect owner password." }),
                { status: 401, headers: { "Content-Type": "application/json" } },
            ),
            storage: makeStorage(),
        }),
        /Incorrect owner password/,
    );
});

/* ============================== FusionOS catalog wiring ============================== */

test("catalog ships fusion-os-hybrid (Windows + macOS + Linux) first while the default edition stays antiX", () => {
    assert.equal(CATALOG[0].id, "fusion-os-hybrid");
    assert.equal(CATALOG[0].kind, "fusion-os");
    assert.match(CATALOG[0].name, /FusionOS/);
    assert.equal(getEntry("fusion-os-hybrid").kind, "fusion-os");
    assert.equal(DEFAULT_EDITION_ID, "antix-23.2-386-base");
    assert.ok(getEntry(DEFAULT_EDITION_ID), "default WASM antiX edition must remain available");

    const ids = new Set(CATALOG.map((e) => e.id));
    assert.equal(ids.size, CATALOG.length, "catalog ids must stay unique");
    assert.ok(getEntry("apex-os-64"), "ApexOS 64 custom OS must remain in the catalog");
});

test("FusionOS ships the macOS/Windows/Linux wallpaper set", () => {
    assert.ok(FUSION_WALLPAPERS.length >= 4, "expected >=4 hybrid wallpapers");
    const ids = new Set(FUSION_WALLPAPERS.map((w) => w.id));
    assert.equal(ids.size, FUSION_WALLPAPERS.length, "wallpaper ids must be unique");
    for (const wp of FUSION_WALLPAPERS) {
        assert.ok(wp.name && wp.css, `${wp.id} needs name + css`);
    }
    assert.ok(ids.has("aurora") && ids.has("win11"), "aurora + Windows 11 wallpapers required");
});

/* ============================== FusionOsEngine ============================== */

test("FusionOsEngine boots, runs built-in shell commands, and stops cleanly", async () => {
    const events = [];
    let x11Requests = 0;
    const engine = new FusionOsEngine({
        container: null,
        storage: makeStorage(),
        fetchImpl: async () => new Response(JSON.stringify({ ok: false }), { status: 500 }),
        onLaunchX11: () => { x11Requests += 1; },
        onLockRequest: () => events.push("lock"),
        onSaveRequest: () => events.push("save"),
    });

    engine.addEventListener("state", (e) => events.push(`state:${e.detail.state}`));
    engine.addEventListener("first-output", (e) => events.push(`first:${e.detail.via}`));

    const res = await engine.start({ autoRestore: false });
    assert.equal(res.ok, true);
    assert.equal(engine.isActive, true);
    assert.equal(engine.state, "running");
    assert.ok(events.includes("state:running"), "must emit running state");
    assert.ok(events.some((x) => x.startsWith("first:")), "must emit first-output");

    // Built-in Linux-flavoured commands (local hybrid fallback)
    const crest = await engine.executeShellCommand("neofetch");
    assert.match(crest, /FusionOS 1\.0/);
    assert.match(crest, /Win11 \+ macOS \+ Linux/);
    const help = await engine.executeShellCommand("help");
    assert.match(help, /FusionOS Hybrid Terminal Commands/);
    const uname = await engine.executeShellCommand("uname");
    assert.match(uname, /x86_64 GNU\/Linux/);
    assert.equal(await engine.executeShellCommand("whoami"), "owner");
    assert.equal(await engine.executeShellCommand("echo hello-fusion"), "hello-fusion");

    // `x11` bridges to the full noVNC X11 desktop via the wired callback
    const x11Msg = await engine.executeShellCommand("x11");
    assert.equal(x11Requests, 1, "x11 command must trigger onLaunchX11");
    assert.match(x11Msg, /X11 Cloud Linux Desktop/);

    // `open <app>` launches hybrid apps
    assert.match(await engine.executeShellCommand("open files"), /Opened files/);

    await engine.stop();
    assert.equal(engine.isActive, false);
    assert.equal(engine.state, "stopped");
    assert.ok(events.includes("state:stopped"), "must emit stopped state");
});

test("FusionOS Linux terminal bridges to Cloud /api/exec with the owner token", async () => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push({
            url,
            method: init.method || "GET",
            headers: init.headers || {},
            body: init.body ? JSON.parse(init.body) : null,
        });
        if (url.endsWith("/api/health")) {
            return new Response(JSON.stringify({
                ok: true,
                cpus: 8,
                cpuModel: "AMD EPYC 7R13 Processor",
                ramTotalMB: 16384,
                ramUsedMB: 940,
                diskTotalGB: 69,
                diskUsedGB: 12,
            }), { status: 200 });
        }
        if (url.endsWith("/api/exec")) {
            return new Response(JSON.stringify({
                ok: true,
                stdout: "42",
                stderr: "",
                exitCode: 0,
                cwd: "/home/demo/Workspace",
            }), { status: 200 });
        }
        throw new Error(`Unexpected fusion URL: ${url}`);
    };

    const engine = new FusionOsEngine({ container: null, storage: makeStorage(), fetchImpl });
    await engine.start({
        cloudEndpoint: { ok: true, httpBase: "https://antix-novnc-vm.onrender.com", apiQuery: "" },
        ownerToken: "tok_cloud",
        autoRestore: false,
    });

    const out = await engine.executeShellCommand("python3 -c 'print(42)'");
    assert.equal(out, "42", "stdout from real Cloud Linux must be returned");

    const execCall = calls.find((c) => c.url.endsWith("/api/exec"));
    assert.ok(execCall, "/api/exec must be called");
    assert.equal(execCall.method, "POST");
    assert.equal(execCall.headers["X-Owner-Token"], "tok_cloud", "exec must carry the owner token");
    assert.deepEqual(execCall.body, { command: "python3 -c 'print(42)'", cwd: "/home/demo/Workspace" });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(engine.hostTelemetry.online, true, "health probe must flip telemetry online");

    await engine.stop();
});

test("FusionOS Save VM persists VFS + desktop theme to Supabase /fusion-save and restores on boot", async () => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push({
            url,
            method: init.method || "GET",
            headers: init.headers || {},
            body: init.body || null,
        });
        if (url.endsWith("/fusion-save")) {
            return new Response(JSON.stringify({
                ok: true,
                sizeBytes: String(init.body || "").length,
                updatedAt: "2026-11-30T12:00:00Z",
            }), { status: 200 });
        }
        if (url.endsWith("/fusion-load")) {
            return new Response(JSON.stringify({
                exists: true,
                state: {
                    vfs: { "/Workspace/from-cloud.txt": "saved-in-vault" },
                    wallpaperId: "win11",
                    controlsSide: "win",
                },
            }), { status: 200 });
        }
        throw new Error(`Unexpected vault URL: ${url}`);
    };

    const engine = new FusionOsEngine({ container: null, storage: makeStorage(), fetchImpl });
    engine.saveKey = "axvm_0123456789abcdef0123456789abcdef";
    engine.ownerToken = "tok_vault";
    engine.vfs["/Workspace/new-project.py"] = "print('hybrid')";

    const saved = await engine.saveToVault();
    assert.equal(saved.ok, true);
    const saveCall = calls.find((c) => c.url.endsWith("/fusion-save"));
    assert.ok(saveCall, "/fusion-save must be called");
    assert.equal(saveCall.method, "POST");
    assert.equal(saveCall.headers["X-Save-Key"], engine.saveKey);
    assert.equal(saveCall.headers["X-Owner-Token"], "tok_vault", "save must carry the owner token");
    const payload = JSON.parse(saveCall.body);
    assert.equal(payload.vfs["/Workspace/new-project.py"], "print('hybrid')");

    const restored = await engine.restoreFromVault();
    assert.equal(restored, true);
    const loadCall = calls.find((c) => c.url.endsWith("/fusion-load"));
    assert.ok(loadCall, "/fusion-load must be called");
    assert.equal(loadCall.headers["X-Owner-Token"], "tok_vault", "restore must carry the owner token");
    assert.equal(engine.vfs["/Workspace/from-cloud.txt"], "saved-in-vault");
    assert.equal(engine.wallpaperId, "win11");
    assert.equal(engine.controlsSide, "win");

    // Without a Save Key the engine still persists locally (manual-only workflow stays honest)
    const localEngine = new FusionOsEngine({ container: null, storage: makeStorage(), fetchImpl });
    const localSave = await localEngine.saveToVault();
    assert.equal(localSave.ok, true);
    assert.equal(localSave.localOnly, true);
});

/* ============================== NoVncEngine ownerToken ============================== */

test("NoVncEngine forwards the owner token to /api/wake, /api/save and the WebSocket query", async () => {
    const calls = [];
    let capturedWsUrl = "";

    const rfbFactory = (target, wsUrl) => {
        capturedWsUrl = wsUrl;
        const listeners = new Map();
        const rfb = {
            scaleViewport: false,
            resizeSession: false,
            clipViewport: false,
            focusOnClick: false,
            qualityLevel: 0,
            compressionLevel: 0,
            addEventListener(type, fn) { listeners.set(type, fn); },
            emit(type, detail = {}) { listeners.get(type)?.({ detail }); },
            focus() {},
            blur() {},
            sendCtrlAltDel() {},
            sendKey() {},
            clipboardPasteFrom() {},
            disconnect() { this.emit("disconnect", { clean: true }); },
        };
        setTimeout(() => rfb.emit("connect", {}), 5);
        return rfb;
    };

    const fetchImpl = async (url, init = {}) => {
        calls.push({ url, method: init.method || "GET", headers: init.headers || {} });
        if (url.endsWith("/api/wake")) {
            return new Response(JSON.stringify({
                ok: true,
                vncReady: true,
                restore: { ok: true, restored: false },
                host: { cpus: 8, ramTotalMB: 16384, ramUsedMB: 640, diskTotalGB: 69, diskUsedGB: 9 },
            }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url.endsWith("/api/save")) {
            return new Response(JSON.stringify({
                ok: true,
                sizeBytes: 21_000,
                vault: { meta: { sizeBytes: 21_000, savedAt: "2026-11-30T12:00:00Z" } },
            }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        throw new Error(`Unexpected novnc URL: ${url}`);
    };

    const engine = new NoVncEngine({
        container: { innerHTML: "", querySelector: () => null, hidden: false },
        rfbFactory,
        fetchImpl,
    });

    await engine.start({
        endpointUrl: "https://antix-novnc-vm.onrender.com",
        saveKey: "axvm_0123456789abcdef0123456789abcdef",
        ownerToken: "tok_owner",
        autoRestore: true,
    });

    assert.equal(engine.isRunning, true);
    assert.equal(engine.ownerToken, "tok_owner");

    const wake = calls.find((c) => c.url.endsWith("/api/wake"));
    assert.ok(wake, "/api/wake must be called");
    assert.equal(wake.headers["X-Owner-Token"], "tok_owner", "wake must carry the owner token");
    assert.equal(wake.headers["X-Save-Key"], "axvm_0123456789abcdef0123456789abcdef");

    assert.ok(
        capturedWsUrl.includes("token=tok_owner"),
        `RFB WebSocket must authenticate via ?token= (got ${capturedWsUrl})`,
    );

    await engine.saveWorkspace({ label: "owner-save" });
    const save = calls.find((c) => c.url.endsWith("/api/save"));
    assert.ok(save, "/api/save must be called");
    assert.equal(save.headers["X-Owner-Token"], "tok_owner", "save must carry the owner token");
    assert.equal(save.headers["X-Save-Label"], "owner-save");

    await engine.stop();
    assert.equal(engine.isActive, false);
});

test("NoVncEngine throws OWNER_AUTH_REQUIRED when the Owner Auth Gate rejects the token", async () => {
    const engine = new NoVncEngine({
        container: { innerHTML: "", querySelector: () => null, hidden: false },
        fetchImpl: async () => new Response(
            JSON.stringify({ ok: false, error: "Owner password session expired." }),
            { status: 401, headers: { "Content-Type": "application/json" } },
        ),
    });

    await assert.rejects(
        () => engine.start({
            endpointUrl: "https://antix-novnc-vm.onrender.com",
            ownerToken: "tok_expired",
        }),
        (err) => err.code === "OWNER_AUTH_REQUIRED",
    );
    assert.equal(engine.ownerToken, "tok_expired");
});

test("fetchVaultSaveMeta attaches the owner token for Cloud Save Vault metadata", async () => {
    let captured = null;
    const res = await fetchVaultSaveMeta("axvm_0123456789abcdef0123456789abcdef", {
        ownerToken: "tok_meta",
        fetchImpl: async (url, init = {}) => {
            captured = { url, headers: init.headers || {} };
            return new Response(JSON.stringify({
                ok: true,
                exists: true,
                meta: { sizeBytes: 4096, savedAt: "2026-11-30T09:00:00Z" },
            }), { status: 200 });
        },
    });
    assert.equal(res.exists, true);
    assert.equal(res.meta.sizeBytes, 4096);
    assert.ok(captured.url.endsWith("/meta"));
    assert.equal(captured.headers["X-Owner-Token"], "tok_meta");
    assert.equal(captured.headers["X-Save-Key"], "axvm_0123456789abcdef0123456789abcdef");
});

/* ============================== app.js lifecycle wiring (static) ============================== */

test("app.js wires the Owner Lock screen, FusionOS boot path and manual Save VM dispatch", () => {
    const appJs = fs.readFileSync(path.join(ROOT, "app/app.js"), "utf8");

    // Owner Auth Gate lifecycle
    assert.match(appJs, /initOwnerAuthGate\(\)/, "bootstrap must initialize the Owner Auth Gate");
    assert.match(appJs, /ownerLockForm\?\.addEventListener\("submit"/, "lock form must handle setup/login");
    assert.match(appJs, /setupOwnerPassword\(password\)/, "first-run must create the owner password");
    assert.match(appJs, /loginOwnerPassword\(password\)/, "returning visits must verify the owner password");
    assert.match(appJs, /btnLockSite\?\.addEventListener\("click"/, "topbar Lock button required");
    assert.match(appJs, /btnDrawerLock\?\.addEventListener\("click"/, "drawer Lock button required");
    assert.match(appJs, /changeOwnerPassword\(current, next\)/, "password change flow required");
    assert.match(appJs, /ownerToken: state\.ownerToken/, "cloud boots must pass the owner token");

    // FusionOS lifecycle
    assert.match(appJs, /entry\.kind === "fusion-os"/, "startOrResumeMachine must dispatch FusionOS entries");
    assert.match(appJs, /async function bootFusionMachine/, "bootFusionMachine required");
    assert.match(appJs, /async function saveFusionCloudState/, "manual Save VM for FusionOS required");
    assert.match(appJs, /if \(fusionEngine\.isActive\)/, "power-off/transport must handle FusionOS");
    assert.match(appJs, /fusionEngine\.stop\(\)/, "power-off must stop FusionOS");
    assert.match(appJs, /if \(fusionEngine\.isActive\) \{\s*\n\s*const running/, "transport state must reflect FusionOS");

    // Manual-only saves: Save VM buttons dispatch to the active engine (no periodic cloud overwrite)
    assert.match(appJs, /dom\.btnQuickSave\.addEventListener\("click"/, "Save VM button required");
    assert.match(appJs, /saveFusionCloudState\(\)\.catch/, "Save VM must route to FusionOS vault save");
    assert.match(appJs, /saveNoVncCloudState\(\)\.catch/, "Save VM must route to noVNC cloud save");
    assert.ok(
        !/setInterval\([^)]*saveNoVncCloudState/.test(appJs),
        "cloud saves must never run on an interval (manual-only)",
    );

    // Hero X11 boot button
    assert.match(appJs, /btnHeroX11Boot\?\.addEventListener\("click"/, "hero X11 boot button required");
});

test("index.html ships the Owner Lock screen and hybrid FusionOS stage", () => {
    const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    for (const id of [
        "owner-lock-screen",
        "owner-lock-form",
        "owner-password-input",
        "owner-confirm-group",
        "owner-confirm-input",
        "owner-lock-error",
        "btn-owner-submit",
        "btn-lock-site",
        "btn-drawer-lock",
        "btn-change-owner-password",
        "btn-hero-x11-boot",
        "guest-tools-menu",
        "fusion_container",
        "novnc_container",
        "screen_container",
    ]) {
        assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
    }
    assert.match(html, /#owner-lock-screen|owner-lock-screen/, "lock screen markup required");

    const css = fs.readFileSync(path.join(ROOT, "app/styles.css"), "utf8");
    assert.match(css, /\.owner-lock-screen/, "lock screen styles required");
    assert.match(css, /\.shell\[data-locked="true"\]/, "locked shell must be blurred + inert");
    assert.match(css, /\.fusion-stage/, "FusionOS stage styles required");
    assert.match(css, /\.fusion-window/, "FusionOS window chrome styles required");
    assert.match(css, /\.fusion-dock/, "macOS-style glass dock styles required");
    assert.match(css, /\.fusion-start-menu/, "Windows 11 start menu styles required");
    assert.match(css, /\.viewport\[data-vm-active="true"\]/, "active viewport styles required");
});
