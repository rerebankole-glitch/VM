#!/usr/bin/env node
/**
 * Optional headless Chromium smoke check for antiX WebVM.
 * Requires `playwright-core` and a local Chromium binary (`CHROME_BIN`).
 */

import assert from "node:assert/strict";
import { createVmServer } from "./serve.mjs";

const { chromium } = await import("playwright-core");

const server = createVmServer();
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || undefined,
    headless: true,
});

try {
    // Upgrade a v1 cache with real binary records. The common stats path must
    // only inspect index keys, not clone the cached ISO data into JavaScript.
    const cachePage = await browser.newPage();
    await cachePage.route(`${baseUrl}/cache-test`, route => route.fulfill({status:200, contentType:'text/html', body:'<!doctype html><title>Cache test</title>'}));
    await cachePage.goto(`${baseUrl}/cache-test`);
    const cacheCheck = await cachePage.evaluate(async () => {
        const old = await new Promise((resolve, reject) => {
            const request = indexedDB.open('antix-iso-cache-v1', 1);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore('chunks', {keyPath: 'key'});
                store.createIndex('byAt', 'at');
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
        });
        const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
        let tx = old.transaction('chunks', 'readwrite');
        tx.objectStore('chunks').put({key:'a', data:new Uint8Array(1024*1024), bytes:1024*1024, at:1});
        tx.objectStore('chunks').put({key:'b', data:new Uint8Array(300), bytes:300, at:2});
        await done(tx);
        old.close();
        const {IsoBlockCache} = await import('/app/storage.js');
        const cache = new IsoBlockCache();
        const db = await cache.open();
        const original = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = () => { throw new Error('stats cloned ISO data'); };
        const stats = await cache.stats();
        IDBObjectStore.prototype.getAll = original;
        const entry = await cache.get('a');
        await cache.put('c', new Uint8Array(23));
        const afterPut = await cache.stats();
        tx = db.transaction('chunks', 'readwrite');
        tx.objectStore('chunks').put({key:'legacy', data:new Uint8Array(11), at:3});
        await done(tx);
        const legacy = await cache.stats();
        await cache.clear();
        const afterClear = await cache.stats();
        db.close();
        return {stats, entrySize:entry.length, afterPut, legacy, afterClear};
    });
    assert.deepEqual(cacheCheck, {
        stats:{chunks:2, bytes:1048876}, entrySize:1048576,
        afterPut:{chunks:3, bytes:1048899}, legacy:{chunks:4, bytes:1048910}, afterClear:{chunks:0, bytes:0},
    });
    await cachePage.close();

    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // Owner-lock bypass for CI: local token + mocked vault auth-status (works offline)
    await page.addInitScript(() => {
        try { localStorage.setItem("antix-webvm:owner-auth-token:v1", "smoke-token"); } catch { /* ignore */ }
    });
    await page.route("**/functions/v1/novnc-save-vault/**", (route) => {
        const url = route.request().url();
        if (url.includes("/auth-status")) {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, initialized: true, authenticated: true }) });
        }
        if (url.includes("/meta")) {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, exists: false }) });
        }
        return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("#idle-card");
    assert.match((await page.textContent(".brand-name")).trim(), /FusionVM/);

    // Every dashboard destination switches cleanly and marks itself active
    const views = ["console", "performance", "storage", "networking", "snapshots", "security", "settings", "overview"];
    for (const v of views) {
        await page.click(`.nav-item[data-nav="${v}"]`);
        await page.waitForTimeout(60);
        assert.equal(
            await page.isVisible(`.view[data-view="${v}"].is-active`),
            true,
            `view ${v} must be active after nav click`,
        );
    }

    // A connected desktop stage is absolutely positioned; with the v86
    // screen hidden it must still have usable height and be visibly on top.
    // Checking a canvas pixel alone would miss a zero-height clipped stage.
    for (const size of [{ width: 1366, height: 820 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(size);
        await page.click('.nav-item[data-nav="console"]');
        await page.evaluate(() => {
            document.querySelector('#screen_container').hidden = true;
            const stage = document.querySelector('#novnc_container');
            stage.hidden = false;
            stage.style.background = 'rgb(255, 0, 255)';
        });
        await page.waitForTimeout(300); // allow view transition to finish
        const geometry = await page.evaluate(() => {
            const viewport = document.querySelector('#viewport');
            const stage = document.querySelector('#novnc_container');
            const rect = stage.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return { height: rect.height, viewportHeight: viewport.getBoundingClientRect().height, hitStage: hit === stage };
        });
        assert.ok(geometry.height > 100 && geometry.viewportHeight > 100, `console stage must have height at ${size.width}px`);
        assert.equal(geometry.hitStage, true, `console stage must be visible at ${size.width}px`);
        await page.evaluate(() => {
            const stage = document.querySelector('#novnc_container');
            stage.hidden = true;
            stage.style.background = '';
            document.querySelector('#screen_container').hidden = false;
        });
    }
    await page.setViewportSize({ width: 1366, height: 820 });
    await page.click('.nav-item[data-nav="console"]');
    await page.click('#console-controls summary');
    await page.selectOption('#cursor-mode', 'system');
    assert.equal(await page.getAttribute('#viewport', 'data-pointer'), 'system');
    assert.equal(await page.evaluate(() => localStorage.getItem('antix-webvm:cursor-mode')), 'system');
    await page.click('#console-fullscreen');
    assert.equal(await page.evaluate(() => document.fullscreenElement?.id), 'viewport');
    await page.waitForFunction(() => document.getElementById("console-fullscreen").textContent === "Exit fullscreen");
    await page.selectOption('#cursor-mode', 'guest');
    assert.equal(await page.getAttribute('#viewport', 'data-pointer'), 'guest');
    await page.click('#console-fullscreen');
    assert.equal(await page.evaluate(() => document.fullscreenElement), null);
    assert.deepEqual(await page.locator('#edition-select option').allTextContents(), ['antiX 26.1 Full (64-bit)']);

    // Exercise the real noVNC handlers with a local fake channel, not just
    // the canvas styling. Inspect encoded RFB pointer messages, coordinates and masks.
    await page.evaluate(async () => {
        const { default: RFB } = await import('./assets/novnc/core/rfb.js');
        const stage = document.querySelector('#novnc_container');
        document.querySelector('#screen_container').hidden = true;
        stage.hidden = false;
        stage.innerHTML = '';
        window.pointerEvents = [];
        window.rfbClipboardEvents = [];
        const channel = { readyState: 'connecting', protocol: '', binaryType: 'arraybuffer',
            onopen: null, onclose: null, onerror: null, onmessage: null,
            send(data) {
                const bytes = new Uint8Array(data);
                if (bytes[0] === 6 && bytes.length >= 8) window.rfbClipboardEvents.push(Array.from(bytes.slice(8)));
                if (bytes[0] === 5 && bytes.length === 6) window.pointerEvents.push({
                    mask: bytes[1], x: (bytes[2] << 8) | bytes[3], y: (bytes[4] << 8) | bytes[5],
                });
            }, close() {} };
        const rfb = new RFB(stage, channel);
        rfb._rfbConnectionState = 'connected';
        rfb._resize(800, 600);
        rfb.scaleViewport = true;
        channel.readyState = 'open';
        window.testRfb = rfb;
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => window.testRfb.clipboardPasteFrom('echo hello\n'));
    assert.deepEqual(await page.evaluate(() => window.rfbClipboardEvents), [Array.from(new TextEncoder().encode('echo hello\n'))]);
    const canvas = page.locator('#novnc_container canvas:not(.novnc-fallback-cursor)');
    let bounds = await canvas.boundingBox();
    assert.ok(bounds && bounds.width > 100 && bounds.height > 100);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * .7, bounds.y + bounds.height * .6, { steps: 5 });
    await page.mouse.up();
    let mouseEvents = await page.evaluate(() => window.pointerEvents);
    assert.ok(mouseEvents.some(e => e.mask === 1 && Math.abs(e.x - 400) < 3 && Math.abs(e.y - 300) < 3), 'left click lands at the framebuffer center');
    assert.ok(mouseEvents.some(e => e.mask === 1 && e.x > 500), 'drag updates coordinates with the button held');
    assert.equal(mouseEvents.at(-1).mask, 0, 'drag releases its button');
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { button: 'right' });
    await page.mouse.wheel(0, 100);
    mouseEvents = await page.evaluate(() => window.pointerEvents);
    assert.ok(mouseEvents.some(e => e.mask === 4), 'right click reaches guest');
    assert.ok(mouseEvents.some(e => e.mask === 16), 'scroll down reaches guest');

    // Losing focus during a drag must release the guest button and overlay.
    await page.mouse.down();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    const afterBlur = await page.evaluate(() => ({ last: window.pointerEvents.at(-1), capture: document.captureElement }));
    assert.equal(afterBlur.last.mask, 0);
    assert.equal(afterBlur.capture, null);
    await page.mouse.up();

    // A missed mouseup (e.g. browser/OS focus transition) must reconcile the
    // button mask and remove the capture overlay on the next move.
    await page.mouse.down();
    await canvas.evaluate((el) => el.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true, clientX: 300, clientY: 300, buttons: 0,
    })));
    const reconciled = await page.evaluate(() => ({ last: window.pointerEvents.at(-1), capture: document.captureElement }));
    assert.equal(reconciled.last.mask, 0);
    assert.equal(reconciled.capture, null);
    await page.mouse.up();

    await page.click('#console-controls summary');
    await page.click('#console-fullscreen');
    await page.waitForFunction(() => document.fullscreenElement?.id === 'viewport');
    bounds = await canvas.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => document.querySelector('#noVNC_mouse_capture_elem').parentNode === document.fullscreenElement), true,
        'capture overlay remains inside fullscreen');
    await page.mouse.move(bounds.x + bounds.width * .25, bounds.y + bounds.height * .75);
    await page.mouse.up();
    assert.equal((await page.evaluate(() => window.pointerEvents)).at(-1).mask, 0);
    await page.evaluate(() => document.exitFullscreen());
    await page.evaluate(() => {
        window.testRfb._disconnect();
        document.querySelector('#novnc_container').hidden = true;
        document.querySelector('#screen_container').hidden = false;
    });

    // Verify the actual RFB resize message respects the Render framebuffer cap,
    // still fits smaller windows, and remains unlimited when no cap is set.
    const resizeResults = await page.evaluate(async () => {
        const { default: RFB } = await import('./assets/novnc/core/rfb.js');
        const stage = document.querySelector('#novnc_container');
        stage.hidden = false;
        const sent = [];
        const channel = { readyState: 'connecting', protocol: '', binaryType: 'arraybuffer',
            onopen: null, onclose: null, onerror: null, onmessage: null,
            send(data) { const b = new Uint8Array(data); if (b[0] === 251) sent.push([(b[2] << 8) | b[3], (b[4] << 8) | b[5]]); }, close() {} };
        const rfb = new RFB(stage, channel);
        channel.readyState = 'open';
        rfb._supportsSetDesktopSize = true;
        rfb._resizeSession = true;
        rfb.maxRemoteWidth = 1366;
        rfb.maxRemoteHeight = 768;
        for (const [w, h, capped] of [[3840, 2160, true], [800, 600, true], [3840, 2160, false]]) {
            rfb._screenSize = () => ({ w, h });
            rfb._pendingRemoteResize = false;
            rfb._lastResize = 0;
            if (!capped) { rfb.maxRemoteWidth = 0; rfb.maxRemoteHeight = 0; }
            rfb._requestRemoteResize();
        }
        rfb._disconnect();
        stage.hidden = true;
        return sent;
    });
    assert.deepEqual(resizeResults, [[1365, 768], [800, 600], [3840, 2160]]);

    // Run the vendored v86 browser mouse adapter against a scaled canvas.
    // This uses its actual event listeners and bus, not an adapter stub.
    const v86Mouse = await page.evaluate(async () => {
        const container = document.createElement('div');
        container.style.cssText = 'position:fixed;top:0;left:0;z-index:99999';
        container.innerHTML = '<div></div><canvas></canvas>';
        document.body.appendChild(container);
        const vm = new V86({ wasm_path: 'assets/v86/v86.wasm', memory_size: 32 * 1024 * 1024,
            vga_memory_size: 8 * 1024 * 1024, screen_container: container,
            autostart: false, disable_speaker: true });
        await new Promise((resolve, reject) => {
            vm.add_listener('emulator-ready', resolve);
            setTimeout(() => reject(new Error('v86 did not initialize')), 20000);
        });
        const canvas = container.querySelector('canvas');
        canvas.width = 800; canvas.height = 600;
        canvas.style.cssText = 'display:block;width:400px;height:300px';
        const events = [];
        const send = vm.bus.send.bind(vm.bus);
        vm.bus.send = (type, data) => {
            if (type === 'mouse-delta' || type === 'mouse-click') events.push([type, [...data]]);
            return send(type, data);
        };
        vm.mouse_adapter.enabled = true;
        vm.mouse_adapter.is_running = true;
        vm.mouse_set_enabled(true);
        canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 20, movementY: 10, clientX: 100, clientY: 100 }));
        const press = (button, which) => {
            const ev = new MouseEvent('mousedown', { bubbles: true, button });
            Object.defineProperty(ev, 'which', { value: which });
            canvas.dispatchEvent(ev);
        };
        press(0, 1);
        vm.mouse_set_enabled(false); // must release a held guest button
        vm.mouse_set_enabled(true);
        press(2, 3); // must not retain the old left button
        const outsideRelease = new MouseEvent('mouseup', { bubbles: true, button: 2 });
        Object.defineProperty(outsideRelease, 'which', { value: 3 });
        document.body.dispatchEvent(outsideRelease);
        vm.mouse_set_enabled(false);
        await vm.destroy();
        container.remove();
        return events;
    });
    assert.deepEqual(v86Mouse, [
        ['mouse-delta', [40, -20]],
        ['mouse-click', [true, false, false]],
        ['mouse-click', [false, false, false]],
        ['mouse-click', [false, false, true]],
        ['mouse-click', [false, false, false]],
    ]);

    // Settings topbar button opens the Settings view; Escape returns to Overview
    await page.click("#btn-settings");
    assert.equal(await page.isVisible('.view[data-view="settings"].is-active'), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible('.view[data-view="overview"].is-active'), true);

    assert.deepEqual(errors, []);

    // Exercise the paste UI in a real browser with a simulated cloud RFB.
    // It must stage clipboard contents only, never synthesize an Enter key.
    const pasteContext = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const pastePage = await pasteContext.newPage();
    await pastePage.addInitScript(() => localStorage.setItem("antix-webvm:owner-auth-token:v1", "smoke-token"));
    await pastePage.route("**/functions/v1/novnc-save-vault/**", route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ok:true, initialized:true, authenticated:true, exists:false}) }));
    await pastePage.route('**/app/novnc.js?vm-update=1', route => route.fulfill({ status: 200, contentType: 'text/javascript', body: `
        export * from './novnc.js?original=1';
        import { NoVncEngine as Base } from './novnc.js?original=1';
        export class NoVncEngine extends Base {
            async applyDesktopStyle() { window.appliedDesktopStyle = true; }
            async start() {
                this.rfb = {clipboardPasteFrom: text => { window.sentGuestClipboard = text; }, disconnect() {}};
                this.state = 'running';
                this.dispatchEvent(new CustomEvent('state', { detail: {state:'running'} }));
                this.dispatchEvent(new CustomEvent('first-output', { detail:{} }));
                return {wakeInfo: {restore: {restored:false}}};
            }
        }
    `}));
    await pastePage.goto(baseUrl, {waitUntil: 'networkidle'});
    await pastePage.click('#btn-boot');
    await pastePage.waitForFunction(() => !document.querySelector('#btn-paste').disabled);
    assert.equal(await pastePage.locator('#btn-apply-desktop-style').isEnabled(), true);
    pastePage.once('dialog', dialog => dialog.accept());
    await pastePage.click('#guest-tools-menu summary');
    await pastePage.click('#btn-apply-desktop-style');
    await pastePage.waitForFunction(() => window.appliedDesktopStyle === true);
    await pastePage.click('[data-nav="overview"]');
    await pastePage.click('#guest-tools-menu summary');
    await pastePage.click('#btn-paste');
    assert.equal(await pastePage.locator('#paste-dialog').evaluate(el => el.open), true);
    assert.equal(await pastePage.locator('#paste-text').isVisible(), true);
    await pastePage.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {readText: async () => 'echo first\nsudo apt update\n'}}));
    await pastePage.click('#paste-read');
    assert.equal(await pastePage.inputValue('#paste-text'), 'echo first\nsudo apt update\n');
    await pastePage.click('#paste-send');
    assert.equal(await pastePage.evaluate(() => window.sentGuestClipboard), 'echo first\nsudo apt update\n');
    assert.match(await pastePage.textContent('#paste-status'), /Sent to the VM clipboard/);
    await pastePage.click('#paste-close');
    await pastePage.waitForFunction(() => document.querySelector('#paste-text').value === '');
    await pastePage.click('#guest-tools-menu summary');
    await pastePage.click('#btn-paste');
    await pastePage.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {readText: async () => { throw new Error('denied'); }}}));
    await pastePage.click('#paste-read');
    assert.match(await pastePage.textContent('#paste-status'), /paste there instead/i);
    await pastePage.fill('#paste-text', 'manual fallback');
    await pastePage.click('#paste-send');
    assert.equal(await pastePage.evaluate(() => window.sentGuestClipboard), 'manual fallback');
    await pastePage.click('#paste-close');
    await pastePage.click('#console-controls summary');
    await pastePage.click('#console-fullscreen');
    await pastePage.waitForFunction(() => document.fullscreenElement?.id === 'viewport');
    await pastePage.click('#console-paste');
    assert.equal(await pastePage.locator('#paste-dialog').evaluate(el => el.open), true);
    await pastePage.fill('#paste-text', 'hello');
    await pastePage.click('#paste-send');
    assert.equal(await pastePage.evaluate(() => window.sentGuestClipboard), 'hello');
    await pastePage.click('#paste-close');
    await pastePage.evaluate(() => document.exitFullscreen());
    await pasteContext.close();

    // Backup is the already-saved cloud archive, not a fresh save request.
    const backupContext = await browser.newContext({viewport:{width:900,height:700}, acceptDownloads:true});
    const backupPage = await backupContext.newPage();
    let cloudLoads = 0;
    await backupPage.addInitScript(() => localStorage.setItem("antix-webvm:owner-auth-token:v1", "smoke-token"));
    await backupPage.route("**/functions/v1/novnc-save-vault/**", route => {
        if (route.request().url().endsWith('/load')) {
            cloudLoads++;
            assert.equal(route.request().headers()['x-owner-token'], 'smoke-token');
            return route.fulfill({status:200, headers:{'content-type':'application/gzip', 'access-control-allow-origin':'*'}, body:Buffer.from([31,139,8])});
        }
        return route.fulfill({status:200, contentType:'application/json', body:JSON.stringify({ok:true, initialized:true, authenticated:true, exists:false})});
    });
    await backupPage.goto(baseUrl, {waitUntil:'networkidle'});
    await backupPage.click('[data-nav="snapshots"]');
    const downloadPromise = backupPage.waitForEvent('download');
    await backupPage.click('#btn-download-cloud-backup');
    const backup = await downloadPromise;
    assert.match(backup.suggestedFilename(), /^cloud-workspace-.*\.tar\.gz$/);
    assert.equal(cloudLoads, 1);
    assert.match(await backupPage.textContent('#alert-text'), /Unsaved changes/);
    await backupContext.close();

    // A failed restore must be visible and saving must require an explicit
    // overwrite confirmation, including failures reported by another tab.
    for (const warningOnWake of [true, false]) {
        const ctx = await browser.newContext({viewport: {width: 900, height: 700}});
        const guardPage = await ctx.newPage();
        await guardPage.addInitScript(() => localStorage.setItem("antix-webvm:owner-auth-token:v1", "smoke-token"));
        await guardPage.route("**/functions/v1/novnc-save-vault/**", route => route.fulfill({status:200, contentType:'application/json', body:JSON.stringify({ok:true, initialized:true, authenticated:true, exists:false})}));
        await guardPage.route('**/app/novnc.js?vm-update=1', route => route.fulfill({status:200, contentType:'text/javascript', body: `
            export * from './novnc.js?original=1';
            import { NoVncEngine as Base } from './novnc.js?original=1';
            export class NoVncEngine extends Base {
                async start() {
                    this.rfb = {disconnect() {}}; this.state = 'running';
                    this.dispatchEvent(new CustomEvent('state', {detail:{state:'running'}}));
                    return {wakeInfo:{restore:${warningOnWake ? "{restored:false, warning:'vault offline'}" : "{restored:false}"}}};
                }
                async saveWorkspace(options) {
                    window.guardSaves = window.guardSaves || [];
                    window.guardSaves.push(options);
                    if (!options.allowOverwriteAfterRestoreFailure) {
                        const error = new Error('Restore failed'); error.code = 'RESTORE_FAILED'; throw error;
                    }
                    return {ok:true, sizeBytes:10};
                }
            }
        `}));
        await guardPage.goto(baseUrl, {waitUntil:'networkidle'});
        await guardPage.click('#btn-boot');
        await guardPage.waitForFunction(() => !document.querySelector('#btn-quick-save').disabled);
        if (warningOnWake) assert.match(await guardPage.textContent('#alert-text'), /could not be restored/i);
        guardPage.once('dialog', async dialog => { assert.match(dialog.message(), /replace.*saved workspace/i); await dialog.dismiss(); });
        await guardPage.click('#btn-quick-save');
        assert.equal(await guardPage.evaluate(() => (window.guardSaves || []).length), warningOnWake ? 0 : 1);
        guardPage.once('dialog', dialog => dialog.accept());
        await guardPage.click('#btn-quick-save');
        await guardPage.waitForFunction(() => (window.guardSaves || []).some(s => s.allowOverwriteAfterRestoreFailure === true));
        await ctx.close();
    }

    // Touch/no cursor-URI fallback must be a descendant of the fullscreen
    // viewport, not body (which is excluded from the browser fullscreen tree).
    const touch = await browser.newContext({ hasTouch: true, viewport: { width: 800, height: 600 } });
    const touchPage = await touch.newPage();
    await touchPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    const fallbackResult = await touchPage.evaluate(async () => {
        const { default: Cursor } = await import('./assets/novnc/core/util/cursor.js');
        const stage = document.querySelector('#novnc_container');
        const target = document.createElement('canvas');
        stage.appendChild(target);
        window.testCursor = new Cursor();
        window.testCursor.attach(target);
        window.testCursor.change(new Uint8Array(3 * 3 * 4).fill(255), 1, 1, 3, 3);
        window.testCursor.move(80, 90);
        const node = document.querySelector('.novnc-fallback-cursor');
        const rect = node.getBoundingClientRect();
        return { root: node.parentNode === document.body, x: rect.x, y: rect.y };
    });
    assert.deepEqual(fallbackResult, { root: true, x: 79, y: 89 });
    await touchPage.evaluate(() => {
        document.querySelector('#owner-lock-screen').hidden = true;
        const viewport = document.querySelector('#viewport');
        viewport.classList.add('is-active');
        viewport.style.height = '100%';
        const button = document.createElement('button');
        button.id = 'test-fullscreen';
        button.textContent = 'Enter fullscreen';
        button.style.cssText = 'position:fixed;z-index:99999;top:0;left:0';
        button.onclick = () => viewport.requestFullscreen();
        document.body.appendChild(button);
    });
    await touchPage.click('#test-fullscreen');
    await touchPage.waitForFunction(() => document.fullscreenElement?.id === 'viewport');
    await touchPage.waitForFunction(() => document.querySelector('.novnc-fallback-cursor')?.parentNode === document.fullscreenElement);
    await touchPage.evaluate(() => document.exitFullscreen());
    await touchPage.waitForFunction(() => document.querySelector('.novnc-fallback-cursor')?.parentNode === document.body);
    const removed = await touchPage.evaluate(() => { window.testCursor.detach(); return !document.querySelector('.novnc-fallback-cursor'); });
    assert.equal(removed, true);
    await touch.close();
    console.log("Browser smoke passed cleanly.");
} finally {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
}
