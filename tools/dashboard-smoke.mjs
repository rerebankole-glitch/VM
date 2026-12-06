/** Optional real Chromium test of the user's standalone dashboard via file://. */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (!executablePath) throw new Error("Set CHROMIUM_EXECUTABLE_PATH to a usable Chromium binary.");
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [], external = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => { if (/^https?:/.test(request.url())) external.push(request.url()); });
page.on("dialog", (dialog) => dialog.accept());
try {
    await page.goto(pathToFileURL(path.resolve("AntiX-VM-Improved.html")).href);
    // Fit the actual CSS dimensions (which may differ from canvas backing pixels),
    // including tall/wide displays and old "fill" profiles. No desktop edge crops.
    for (const viewport of [{ width: 1440, height: 800 }, { width: 700, height: 1000 }]) {
        await page.setViewportSize(viewport);
        for (const mode of ["pixelated", "smooth", "fill", "stretch"]) {
            const rects = await page.evaluate((mode) => {
                const view = $("display-view"), cont = $("screen_container");
                const canvas = cont.querySelector("canvas"), text = cont.querySelector("div");
                view.classList.remove("hidden");
                text.style.display = "none";
                canvas.width = 2048; canvas.height = 1536;
                canvas.style.display = "block";
                canvas.style.width = "1024px"; canvas.style.height = "768px";
                currentMachine = { graphics: mode };
                fitScreen();
                const a = cont.getBoundingClientRect(), b = canvas.getBoundingClientRect();
                const result = { left: b.left - a.left, top: b.top - a.top, right: b.right - a.right, bottom: b.bottom - a.bottom };
                view.classList.add("hidden"); text.style.display = "";
                canvas.style.display = "none"; canvas.style.width = ""; canvas.style.height = ""; canvas.style.transform = "";
                currentMachine = null;
                return result;
            }, mode);
            assert.ok(rects.left >= -1 && rects.top >= -1 && rects.right <= 1 && rects.bottom <= 1, `${mode} crops: ${JSON.stringify(rects)}`);
        }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    // A chatty guest should not grow serial text or log DOM without bound.
    const bounds = await page.evaluate(() => {
        for (let i = 0; i < 700; i++) log("test line " + i, "SERIAL");
        appendSerial("x".repeat(300 * 1024));
        const result = { entries: logEntries.length, nodes: $("emulator-logs-content").children.length, serial: $("serial-output").textContent.length };
        $("clear-logs-btn").click();
        $("serial-output").textContent = "";
        return result;
    });
    assert.deepEqual(bounds, { entries: 500, nodes: 500, serial: 256 * 1024 });
    // Check read-ahead bytes, overlapping reads, dirty overlays and LRU memory bound.
    const cacheTest = await page.evaluate(async () => {
        const CHUNK = 128 * 1024, bytes = new Uint8Array(CHUNK * 130);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
        const file = new File([bytes], "fixture.iso");
        let fallbackCalls = 0, dirty = false;
        const buffer = {
            file,
            get(offset, length, cb) { fallbackCalls++; cb(bytes.slice(offset, offset + length)); },
            handle_read(offset, length, out) { if (dirty && offset === 0) out[0] = 99; },
        };
        if (!installIsoReadCache(buffer, file)) throw new Error("cache install failed");
        const read = (offset, length) => new Promise(resolve => buffer.get(offset, length, resolve));
        const [a, b] = await Promise.all([read(CHUNK - 256, 512), read(CHUNK - 256, 512)]);
        if (a[0] !== bytes[CHUNK - 256] || a[511] !== bytes[CHUNK + 255] || b[511] !== a[511]) throw new Error("cross-chunk data mismatch");
        const missesAfterPair = buffer.__webvmIsoCache.misses;
        dirty = true; const withDirty = await read(0, 256);
        dirty = false; const clean = await read(0, 256);
        if (withDirty[0] !== 99 || clean[0] !== bytes[0]) throw new Error("dirty overlay leaked into raw cache");
        for (let i = 2; i < 130; i++) await read(i * CHUNK, 256);
        await read(0, 1024 * 1024); // oversize request falls back to v86
        return { missesAfterPair, hits: buffer.__webvmIsoCache.hits, cachedBytes: buffer.__webvmIsoCache.bytes, fallbackCalls };
    });
    assert.equal(cacheTest.missesAfterPair, 2, "concurrent reads should share chunks");
    assert.ok(cacheTest.hits >= 2);
    assert.ok(cacheTest.cachedBytes <= 16 * 1024 * 1024);
    assert.equal(cacheTest.fallbackCalls, 1);
    await page.click("#create-vm-btn");
    await page.locator("#primary-upload").setInputFiles("assets/images/tiny-linux.iso");
    await page.click("#modal-next-btn");
    assert.equal(await page.getByText("Browser performance:").count(), 1);
    await page.click("#modal-next-btn");
    await page.click("#modal-create-btn");
    await page.locator(".start-vm-btn").click();
    await page.waitForFunction(() => document.querySelector("#assistive-vm-state").textContent === "RUNNING", null, { timeout: 60_000 });
    await page.waitForFunction(() => document.querySelector("#screen_container div").innerText.includes("/root%"), null, { timeout: 90_000 });
    const actualCache = await page.evaluate(() => window.__vm.v86.cpu.devices.cdrom.buffer.__webvmIsoCache);
    assert.ok(actualCache && actualCache.misses > 0, "running CD-ROM must use the read-ahead cache");
    await page.locator("#main-assistive-btn").click();
    await page.click("#vm-fullscreen-btn");
    await page.waitForFunction(() => document.fullscreenElement === document.querySelector("#display-view"));
    await page.waitForTimeout(200);
    const fullScreenBounds = await page.evaluate(() => {
        const cont = $("screen_container");
        const text = cont.querySelector("div");
        const a = cont.getBoundingClientRect(), b = text.getBoundingClientRect();
        const button = $("main-assistive-btn").getBoundingClientRect();
        return { left: b.left - a.left, top: b.top - a.top, right: b.right - a.right, bottom: b.bottom - a.bottom, buttonBottom: button.bottom, screenBottom: a.bottom };
    });
    assert.ok(fullScreenBounds.left >= -1 && fullScreenBounds.top >= -1 && fullScreenBounds.right <= 1 && fullScreenBounds.bottom <= 1, JSON.stringify(fullScreenBounds));
    assert.ok(fullScreenBounds.buttonBottom < fullScreenBounds.screenBottom / 2, "controls should not cover the bottom taskbar");
    await page.click("#vm-fullscreen-btn");
    await page.waitForFunction(() => !document.fullscreenElement);
    await page.click("#vm-pause-btn");
    await page.waitForFunction(() => document.querySelector("#assistive-vm-state").textContent === "PAUSED");
    await page.click("#vm-pause-btn");
    await page.waitForFunction(() => document.querySelector("#assistive-vm-state").textContent === "RUNNING");
    await page.click("#vm-sleep-btn");
    await page.waitForFunction(() => !document.querySelector("main").classList.contains("hidden"), null, { timeout: 30_000 });
    await page.locator(".start-vm-btn").click();
    await page.waitForFunction(() => document.querySelector("#emulator-logs-content").textContent.includes("Machine resumed from sleep"), null, { timeout: 60_000 });
    await page.locator("#main-assistive-btn").click();
    await page.click("#vm-power-btn");
    await page.waitForFunction(() => !document.querySelector("main").classList.contains("hidden"));
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log("Dashboard booted local Linux, paused, resumed, slept and restored with no network requests.");
} finally { await browser.close(); }
