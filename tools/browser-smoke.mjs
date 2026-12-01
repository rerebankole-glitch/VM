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
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector("#idle-card");
    assert.equal(await page.textContent(".brand-name"), "antiX");

    // Verify configuration drawer opens & closes cleanly
    await page.click("#btn-settings");
    assert.equal(await page.isVisible("#settings-drawer"), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#settings-drawer"), false);

    assert.deepEqual(errors, []);
    console.log("Browser smoke passed cleanly.");
} finally {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
}
