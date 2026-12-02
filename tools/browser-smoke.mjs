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
    const views = ["console", "os", "performance", "storage", "bootmedia", "networking", "snapshots", "security", "settings", "overview"];
    for (const v of views) {
        await page.click(`.nav-item[data-nav="${v}"]`);
        await page.waitForTimeout(60);
        assert.equal(
            await page.isVisible(`.view[data-view="${v}"].is-active`),
            true,
            `view ${v} must be active after nav click`,
        );
    }

    // Settings topbar button opens the Settings view; Escape returns to Overview
    await page.click("#btn-settings");
    assert.equal(await page.isVisible('.view[data-view="settings"].is-active'), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible('.view[data-view="overview"].is-active'), true);

    assert.deepEqual(errors, []);
    console.log("Browser smoke passed cleanly.");
} finally {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
}
