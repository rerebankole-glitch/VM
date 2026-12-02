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

    // Settings topbar button opens the Settings view; Escape returns to Overview
    await page.click("#btn-settings");
    assert.equal(await page.isVisible('.view[data-view="settings"].is-active'), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible('.view[data-view="overview"].is-active'), true);

    assert.deepEqual(errors, []);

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
        const cursor = new Cursor();
        cursor.attach(target);
        const inside = document.querySelector('#viewport .novnc-fallback-cursor') != null;
        cursor.detach();
        return { inside, removed: document.querySelector('.novnc-fallback-cursor') == null };
    });
    assert.deepEqual(fallbackResult, { inside: true, removed: true });
    await touch.close();
    console.log("Browser smoke passed cleanly.");
} finally {
    await browser.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
}
