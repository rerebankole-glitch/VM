import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync("AntiX-VM-Improved.html", "utf8");

test("the user's dashboard remains a self-contained local HTML launcher", () => {
    for (const id of ["create-vm-btn", "primary-upload", "vm-list", "screen_container", "assistive-panel", "vm-sleep-btn", "assistive-mips-val"]) {
        assert.ok(html.includes(`id="${id}"`), `Missing ${id}`);
    }
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc=["']https?:/i);
    assert.match(html, /const WASM_B64 =/);
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
    assert.ok(script);
    assert.doesNotThrow(() => new vm.Script(script));
});

test("performance defaults and device routing are explicit without overstating CPU capability", () => {
    assert.match(html, /fastboot:\s*true/);
    assert.match(html, /disable_jit:\s*false/);
    assert.match(html, /m\.sourceType === "cd" \? \{ buffer: m\.file, async: true \}/);
    assert.match(html, /m\.sourceType === "floppy"\) opts\.fda = media/);
    assert.match(html, /WebAssembly\.compile\(wasmBytes\)/);
    assert.match(html, /single-core 32-bit emulator/);
    assert.match(html, /Interface effects \(not CPU speed\)/);
    assert.match(html, /Rough frame-delay indicator, not CPU utilization/);
    assert.doesNotMatch(html, /no size limit, it loads straight into memory and will run/);
});

test("RAM ceiling respects the embedded core and chatty guest logs stay bounded", () => {
    assert.match(html, /Math\.min\(2032, Math\.max\(512/);
    assert.match(html, /Host memory is an estimate/);
    assert.match(html, /blank disk allocates its full capacity in host memory/);
    assert.match(html, /while \(box\.children\.length > 500\)/);
    assert.match(html, /const limit = 256 \* 1024/);
});

test("fullscreen fits the guest without cropping and moves controls away from its taskbar", () => {
    assert.match(html, /const natW = el\.offsetWidth/);
    assert.match(html, /const scale = Math\.min\(areaW \/ natW, areaH \/ natH\)/);
    assert.match(html, /fullscreenchange.*requestAnimationFrame\(fitScreen\)/);
    assert.match(html, /legacy "fill" profiles now use safe fit/);
    assert.match(html, /id="assistive-panel"[^>]+top: 5rem/);
    assert.match(html, /cpu-profile-select"\)\.value = "potato"/);
});
