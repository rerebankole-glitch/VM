import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildV86Options, supportsWasmMem64 } from "../app/engine.js";
import { ChunkedStreamBuffer, SparseDiskBuffer } from "../app/storage.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS_DIR = path.join(ROOT, "assets", "v86");
const require = createRequire(import.meta.url);
const mod = require(path.join(ASSETS_DIR, "libv86.js"));
const V86 = mod.V86 || mod;

/**
 * Build a minimal 1 MB bootable disk image whose MBR prints `marker` to COM1 (0x3F8).
 */
function createSerialBootDisk(marker = "ANTIX_BOOT_OK\n") {
    const img = new Uint8Array(1024 * 1024);
    const code = [
        0xfa,             // [0]  cli
        0x31, 0xc0,       // [1]  xor ax, ax
        0x8e, 0xd8,       // [3]  mov ds, ax
        0xfc,             // [5]  cld
        0xbe, 0x18, 0x7c, // [6]  mov si, 0x7c18 (offset 24)
        0xba, 0xf8, 0x03, // [9]  mov dx, 0x03f8 (COM1)
        0xac,             // [12] lodsb
        0x84, 0xc0,       // [13] test al, al
        0x74, 0x03,       // [15] jz +3 -> [20]
        0xee,             // [17] out dx, al
        0xeb, 0xf8,       // [18] jmp -8 -> [12]
        0xf4,             // [20] hlt
        0xeb, 0xfd,       // [21] jmp -3 -> [20]
        0x90,             // [23] nop
    ];
    img.set(code, 0);
    img.set(new TextEncoder().encode(`${marker}\0`), 24);
    img[510] = 0x55;
    img[511] = 0xaa;
    return img;
}

function bootUntilSerial(options, expected, timeoutMs = 12_000) {
    return new Promise((resolve, reject) => {
        const vm = new V86(options);
        let serial = "";
        const timer = setTimeout(async () => {
            try { await vm.destroy(); } catch { /* ignore */ }
            reject(new Error(`Timed out waiting for "${expected.trim()}". Serial output: ${JSON.stringify(serial)}`));
        }, timeoutMs);

        vm.add_listener("serial0-output-byte", (byte) => {
            serial += String.fromCharCode(byte);
            if (serial.includes(expected)) {
                clearTimeout(timer);
                resolve({ vm, serial });
            }
        });
    });
}

test("v86_64 boots over HTTP 206 ChunkedStreamBuffer with an 8 GB SparseDiskBuffer and supports save_state/restore_state", async () => {
    const bootImage = createSerialBootDisk("ANTIX_STREAM_OK\n");
    const server = http.createServer((req, res) => {
        const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
        if (!m) return res.writeHead(416).end();
        const start = Number(m[1]);
        const end = Math.min(bootImage.byteLength - 1, Number(m[2]));
        const slice = bootImage.subarray(start, end + 1);
        res.writeHead(206, {
            "Content-Type": "application/octet-stream",
            "Content-Range": `bytes ${start}-${end}/${bootImage.byteLength}`,
            "Content-Length": slice.byteLength,
        });
        res.end(slice);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}/boot.img`;

    const streamedBoot = new ChunkedStreamBuffer({
        url,
        size: bootImage.byteLength,
        chunkSize: 262144,
        persistCache: false,
    });
    const sparseSsd = new SparseDiskBuffer({ sizeMB: 8192, persistent: false });
    await sparseSsd.load();

    let vm;
    try {
        const options = buildV86Options({
            memoryMB: 512,
            vgaMB: 32,
            bootOrder: "disk-first",
            acpi: true,
            disks: { hda: streamedBoot, hdb: sparseSsd },
        }, { assetsBase: ASSETS_DIR });

        const res = await bootUntilSerial(options, "ANTIX_STREAM_OK\n");
        vm = res.vm;
        assert.match(res.serial, /ANTIX_STREAM_OK/);

        // Verify custom loadable state serialization works end-to-end with v86.save_state / restore_state
        await vm.stop();
        const stateBuf = await vm.save_state();
        assert.ok(stateBuf.byteLength > 1024, "expected non-empty VM snapshot");
        await vm.restore_state(stateBuf);
    } finally {
        streamedBoot.destroy();
        if (vm) await vm.destroy();
        await new Promise((r) => server.close(r));
    }
});

test("v86-mem64.wasm boots a 4096 MB (4 GiB) guest when WebAssembly Memory64 is supported", { skip: !supportsWasmMem64() }, async () => {
    const bootImage = createSerialBootDisk("ANTIX_MEM64_OK\n");
    const options = buildV86Options({
        memoryMB: 4096,
        vgaMB: 32,
        bootOrder: "disk-first",
        acpi: true,
        disks: { hda: { buffer: bootImage.buffer } },
    }, { assetsBase: ASSETS_DIR });

    assert.match(options.wasm_path, /v86-mem64\.wasm$/);
    const { vm, serial } = await bootUntilSerial(options, "ANTIX_MEM64_OK\n", 15_000);
    try {
        assert.match(serial, /ANTIX_MEM64_OK/);
    } finally {
        await vm.destroy();
    }
});
