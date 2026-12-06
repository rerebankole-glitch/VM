/** Optional real Chromium file:// smoke test; requires playwright-core and a Chromium binary. */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (!executablePath) throw new Error("Set CHROMIUM_EXECUTABLE_PATH to a usable Chromium binary.");
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [], requests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
page.on("dialog", (dialog) => dialog.accept());
try {
    await page.goto(pathToFileURL(path.resolve("WebVM-Standalone.html")).href);
    assert.equal(await page.locator("#status").textContent(), "Ready");
    await page.locator("#iso").setInputFiles("assets/images/tiny-linux.iso");
    await page.locator("#boot").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Running", null, { timeout: 60_000 });
    await page.waitForFunction(() => document.querySelector(".screen-text").innerText.includes("/root%"), null, { timeout: 60_000 });
    await page.waitForFunction(() => /\d/.test(document.querySelector("#mips").textContent));
    await page.locator("#viewport").click();
    assert.match(await page.locator("#input-status").textContent(), /connected/i);
    await page.keyboard.press("Control+Alt+g");
    assert.match(await page.locator("#input-status").textContent(), /released/i);
    await page.locator("#pause").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Paused");
    await page.locator("#pause").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Running");
    await page.locator("#power").click();
    await page.waitForFunction(() => document.querySelector("#status").textContent === "Ready");
    assert.deepEqual(errors, []); assert.deepEqual(requests, []);
    console.log("Standalone file:// booted local Linux, captured input, paused, resumed and powered off without network requests.");
} finally { await browser.close(); }
