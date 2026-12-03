import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

const html = read("index.html");
const appJs = read("app/app.js");
const engineJs = read("app/engine.js");
const css = read("app/styles.css");

test("index.html preloads v86.wasm and loads libv86.js before app.js", () => {
    assert.match(html, /<link rel="preload" href="assets\/v86\/v86\.wasm" as="fetch" crossorigin>/);
    assert.match(html, /<script src="assets\/v86\/libv86\.js(?:\?[^\"]*)?"><\/script>/);
    assert.match(html, /<script type="module" src="app\/app\.js(?:\?[^\"]*)?"><\/script>/);
    assert.ok(html.indexOf("assets/v86/libv86.js") < html.indexOf("app/app.js"));
});

test("every DOM id referenced via $(...) in app.js exists in index.html", () => {
    const ids = new Set([...appJs.matchAll(/\$\("([A-Za-z0-9_-]+)"\)/g)].map((m) => m[1]));
    assert.ok(ids.size >= 40, `expected >=40 wired DOM ids, found ${ids.size}`);
    const missing = [...ids].filter((id) => !html.includes(`id="${id}"`));
    assert.deepEqual(missing, [], `missing ids in index.html: ${missing.join(", ")}`);
});

test("no root-absolute asset paths break GitHub Pages project sub-paths", () => {
    const offenders = [...html.matchAll(/(?:src|href)="(\/[^/][^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(offenders, []);
    for (const mod of ["app/app.js", "app/engine.js", "app/sources.js", "app/storage.js"]) {
        assert.doesNotMatch(read(mod), /from "\/[^.]/);
    }
});

test("v86 screen container DOM and fullscreen CSS contracts are preserved", () => {
    const start = html.indexOf('<div id="screen_container">');
    assert.ok(start > 0, "#screen_container missing");
    const snippet = html.slice(start, start + 240);
    const textIdx = snippet.indexOf('class="screen-text"');
    const canvasIdx = snippet.indexOf("<canvas");
    assert.ok(textIdx > 0 && canvasIdx > textIdx, ".screen-text div must precede <canvas>");
    assert.match(css, /white-space:\s*pre/);
    assert.match(css, /#screen_container:fullscreen/);
});

test("v86 event names subscribed by VmEngine exist in v86.d.ts", () => {
    const dts = read("assets/v86/v86.d.ts");
    const events = new Set([...engineJs.matchAll(/\bon\("([^"]+)"/g)].map((m) => m[1]));
    assert.ok(events.size >= 6);
    for (const evt of events) {
        assert.ok(dts.includes(`"${evt}"`), `v86.d.ts does not declare event "${evt}"`);
    }
});

test("fullscreen desktop keeps pointer controls and private cloud wallpaper", () => {
    const cursor = read("assets/novnc/core/util/cursor.js");
    const novnc = read("app/novnc.js");
    const launch = read("cloud-vm/start-container.sh");
    const docker = read("Dockerfile");
    assert.match(html, /id="cursor-mode"/);
    assert.match(html, /id="console-fullscreen"/);
    assert.match(css, /data-pointer="system"/);
    assert.match(cursor, /fullscreen && fullscreen\.contains\(this\._target\) \? fullscreen : document\.body/);
    assert.match(novnc, /showDotCursor = true/);
    assert.match(launch, /Theme="Workstation\/default\.theme"/);
    assert.match(launch, /FUSION_WALLPAPER/);
    assert.match(docker, /cloud-vm\/fusion-wallpaper\.png/);
    assert.ok(fs.statSync(path.join(ROOT, "cloud-vm/fusion-wallpaper.png")).size > 0);
});
