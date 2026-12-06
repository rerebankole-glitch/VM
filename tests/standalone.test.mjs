import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

test("standalone build embeds valid scripts and all core assets without external URLs", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webvm-standalone-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const output = path.join(dir, "tester.html");
    const build = spawnSync(process.execPath, ["tools/build-standalone.mjs", output], { encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    const html = fs.readFileSync(output, "utf8");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]);
    assert.equal(scripts.length, 2);
    for (const script of scripts) assert.doesNotThrow(() => new vm.Script(script));
    assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)=/i);
    assert.match(html, /JIT on · fast boot on/);
    assert.match(html, /async: true/);
    assert.match(html, /disableJit: false, instantBoot: true/);
    for (const asset of ["v86.wasm", "v86-fallback.wasm", "seabios.bin", "vgabios.bin"]) {
        const bytes = fs.readFileSync(path.join("assets/v86", asset)).toString("base64");
        assert.ok(html.includes(bytes), `${asset} missing from standalone`);
    }
    assert.match(html, /LICENSE-v86.txt/);
    const retry = spawnSync(process.execPath, ["tools/build-standalone.mjs", output], { encoding: "utf8" });
    assert.notEqual(retry.status, 0, "must not overwrite an existing file");
});
