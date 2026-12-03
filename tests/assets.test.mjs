import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const V86_DIR = path.join(ROOT, "assets", "v86");

test("v86_64 runtime is vendored with standard, fallback, and Memory64 WASM cores", () => {
    const required = [
        "libv86.js",
        "v86.wasm",
        "v86-mem64.wasm",
        "v86-fallback.wasm",
        "seabios.bin",
        "vgabios.bin",
        "v86.d.ts",
        "LICENSE-v86.txt",
        "COPYING.LESSER",
        "VERSION",
    ];
    for (const file of required) {
        const full = path.join(V86_DIR, file);
        assert.ok(fs.existsSync(full), `missing assets/v86/${file}`);
        assert.ok(fs.statSync(full).size > 0, `assets/v86/${file} is empty`);
    }
});

test("all three wasm cores have valid WebAssembly headers and clean semver VERSION", () => {
    for (const wasmName of ["v86.wasm", "v86-mem64.wasm", "v86-fallback.wasm"]) {
        const head = fs.readFileSync(path.join(V86_DIR, wasmName)).subarray(0, 4);
        assert.equal(head.toString("binary"), "\0asm", `${wasmName} is not a valid WASM binary`);
    }
    const version = fs.readFileSync(path.join(V86_DIR, "VERSION"), "utf8").trim();
    assert.match(version, /^\d+\.\d+\.\d+$/);
});

test("non-antiX bundled OS images and duplicate root binaries are removed", () => {
    assert.equal(fs.existsSync(path.join(ROOT, "assets", "images")), false, "assets/images should be removed");
    for (const rootDup of ["libv86.js", "v86.wasm", "v86-mem64.wasm", "v86-fallback.wasm"]) {
        assert.equal(fs.existsSync(path.join(ROOT, rootDup)), false, `${rootDup} should live only in assets/v86/`);
    }
});
