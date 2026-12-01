import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { ANTIX_BOOT_PRESETS, ANTIX_EDITIONS, getBootPreset } from "../app/catalog.js";
import { BOOT_ORDERS, VmEngine, buildV86Options } from "../app/engine.js";
import {
    alignBuffer4,
    buildAntiXCmdline,
    computeSquashfsWarmRegions,
    inspectIsoBootLayout,
    loadDirectKernelAssets,
    parseBzImageHeader,
} from "../app/iso9660.js";
import { ChunkedStreamBuffer } from "../app/storage.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS_DIR = path.join(ROOT, "assets", "v86");
const require = createRequire(import.meta.url);
const mod = require(path.join(ASSETS_DIR, "libv86.js"));
const V86 = mod.V86 || mod;

/**
 * Create a minimal valid Linux bzImage (protocol 2.15) whose setup entry point:
 *  1. Checks `boot_params.ramdisk_size` ([DS:0x021c]) > 0
 *  2. Writes `vgaText` ("DIRECT_VGA_OK") to VGA text RAM at 0xB800:0x0000
 *  3. Streams "CMD:" + kernel cmdline from 0x8E00:0x0000 + "\n" over COM1 (0x3F8)
 */
function createSyntheticBzImage({ is64Bit = false, vgaText = "DIRECT_VGA_OK", oddTailBytes = 0 } = {}) {
    const totalLen = 1536 + oddTailBytes;
    const img = new Uint8Array(totalLen);
    const view = new DataView(img.buffer);

    img[497] = 1; // setup_sects = 1 (512-byte real-mode setup @ 0x80200)
    view.setUint16(510, 0xaa55, true);

    // Sector 1 (offset 512 -> CS:IP = 0x8020:0x0000): jump over setup header to 0x0070 (offset 624)
    img[512] = 0xeb;
    img[513] = 0x6e;
    // "HdrS" @ 0x202 (514)
    img[514] = 0x48;
    img[515] = 0x64;
    img[516] = 0x72;
    img[517] = 0x53;
    view.setUint16(518, 0x020f, true); // protocol 2.15
    img[529] = 0x01;                   // loadflags: LOADED_HIGH
    view.setUint16(566, is64Bit ? 0x002f : 0x0004, true); // xloadflags

    // Real-mode code @ CS:0x0070 (file offset 624), DS = 0x8000 (boot_params base)
    const code = [];
    code.push(0xfa, 0xfc); // cli; cld

    // Verify ramdisk_size low word at [DS:0x021c] is non-zero; if zero, halt before printing
    code.push(0x66, 0x8b, 0x06, 0x1c, 0x02); // mov eax, [0x021c]
    code.push(0x66, 0x85, 0xc0);             // test eax, eax
    code.push(0x75, 0x03);                   // jnz +3 (skip 3-byte hlt+jmp)
    code.push(0xf4, 0xeb, 0xfd);             // hlt; jmp -3

    // Write vgaText into 0xB800:0x0000 with attribute 0x0A (bright green on black)
    code.push(0xb8, 0x00, 0xb8);             // mov ax, 0xb800
    code.push(0x8e, 0xc0);                   // mov es, ax
    code.push(0x31, 0xff);                   // xor di, di
    for (let i = 0; i < vgaText.length; i++) {
        code.push(0xb8, vgaText.charCodeAt(i), 0x0a); // mov ax, (0x0a << 8) | ch
        code.push(0xab);                              // stosw
    }

    // Emit "CMD:" prefix to COM1 (0x3F8)
    code.push(0xba, 0xf8, 0x03);             // mov dx, 0x03f8
    for (const ch of "CMD:") {
        code.push(0xb0, ch.charCodeAt(0));   // mov al, ch
        code.push(0xee);                     // out dx, al
    }

    // Stream null-terminated kernel cmdline from 0x8E00:0x0000 (linear 0x8E000) to COM1
    code.push(0xb8, 0x00, 0x8e);             // mov ax, 0x8e00
    code.push(0x8e, 0xd8);                   // mov ds, ax
    code.push(0x31, 0xf6);                   // xor si, si
    // loop_start:
    code.push(0xac);                         // lodsb
    code.push(0x84, 0xc0);                   // test al, al
    code.push(0x74, 0x03);                   // jz done (+3)
    code.push(0xee);                         // out dx, al
    code.push(0xeb, 0xf8);                   // jmp loop_start (-8)
    // done:
    code.push(0xb0, 0x0a, 0xee);             // mov al, '\n'; out dx, al
    code.push(0xf4, 0xeb, 0xfd);             // hlt; jmp -3

    img.set(code, 624);
    return img;
}

/**
 * Construct a minimal ISO-9660 image with Rock Ridge `NM` lowercase names under `/antiX/`.
 */
function buildSyntheticAntiXIso({ vmlinuz, vmlinuz1, initrd, squashfsSize = 8192 }) {
    const SECTOR = 2048;
    const totalSectors = 64;
    const iso = new Uint8Array(totalSectors * SECTOR);
    const dv = new DataView(iso.buffer);

    const writeBoth32 = (off, val) => {
        dv.setUint32(off, val, true);
        dv.setUint32(off + 4, val, false);
    };

    const addDirEntry = (sectorStart, cursor, { lba, size, isDir, isoId, rrName }) => {
        const idBytes = new TextEncoder().encode(isoId);
        const padLen = idBytes.length % 2 === 0 ? 1 : 0;
        let susp = new Uint8Array(0);
        if (rrName) {
            const nmBytes = new TextEncoder().encode(rrName);
            susp = new Uint8Array(5 + nmBytes.length + ((5 + nmBytes.length) % 2));
            susp[0] = 0x4e; // 'N'
            susp[1] = 0x4d; // 'M'
            susp[2] = 5 + nmBytes.length;
            susp[3] = 1;
            susp[4] = 0;    // flags
            susp.set(nmBytes, 5);
        }
        const recLen = 33 + idBytes.length + padLen + susp.length;
        const base = sectorStart * SECTOR + cursor;
        iso[base] = recLen;
        writeBoth32(base + 2, lba);
        writeBoth32(base + 10, size);
        iso[base + 25] = isDir ? 0x02 : 0x00;
        iso[base + 32] = idBytes.length;
        iso.set(idBytes, base + 33);
        iso.set(susp, base + 33 + idBytes.length + padLen);
        return cursor + recLen;
    };

    // Primary Volume Descriptor @ sector 16
    const pvd = 16 * SECTOR;
    iso[pvd] = 1;
    iso.set(new TextEncoder().encode("CD001"), pvd + 1);
    iso[pvd + 6] = 1;
    const volId = new TextEncoder().encode("antiX-Live".padEnd(32, " "));
    iso.set(volId, pvd + 40);
    writeBoth32(pvd + 80, totalSectors);
    dv.setUint16(pvd + 128, SECTOR, true);
    dv.setUint16(pvd + 130, SECTOR, false);

    // Root directory @ sector 18; /antiX directory @ sector 19
    const rootRec = pvd + 156;
    iso[rootRec] = 34;
    writeBoth32(rootRec + 2, 18);
    writeBoth32(rootRec + 10, SECTOR);
    iso[rootRec + 25] = 0x02;
    iso[rootRec + 32] = 1;
    iso[rootRec + 33] = 0;

    // Terminator @ sector 17
    iso[17 * SECTOR] = 255;
    iso.set(new TextEncoder().encode("CD001"), 17 * SECTOR + 1);
    iso[17 * SECTOR + 6] = 1;

    // Populate root dir (sector 18)
    let c18 = 0;
    c18 = addDirEntry(18, c18, { lba: 18, size: SECTOR, isDir: true, isoId: "\x00" });
    c18 = addDirEntry(18, c18, { lba: 18, size: SECTOR, isDir: true, isoId: "\x01" });
    c18 = addDirEntry(18, c18, { lba: 19, size: SECTOR, isDir: true, isoId: "ANTIX", rrName: "antiX" });

    // File extents: vmlinuz @ 20, vmlinuz1 @ 24, initrd.gz @ 28, linuxfs @ 32
    iso.set(vmlinuz, 20 * SECTOR);
    if (vmlinuz1) iso.set(vmlinuz1, 24 * SECTOR);
    iso.set(initrd, 28 * SECTOR);
    // SquashFS "hsqs" magic @ sector 32
    iso.set([0x68, 0x73, 0x71, 0x73], 32 * SECTOR);

    let c19 = 0;
    c19 = addDirEntry(19, c19, { lba: 19, size: SECTOR, isDir: true, isoId: "\x00" });
    c19 = addDirEntry(19, c19, { lba: 18, size: SECTOR, isDir: true, isoId: "\x01" });
    c19 = addDirEntry(19, c19, { lba: 20, size: vmlinuz.byteLength, isDir: false, isoId: "VMLINUZ.;1", rrName: "vmlinuz" });
    if (vmlinuz1) {
        c19 = addDirEntry(19, c19, { lba: 24, size: vmlinuz1.byteLength, isDir: false, isoId: "VMLINUZ1.;1", rrName: "vmlinuz1" });
    }
    c19 = addDirEntry(19, c19, { lba: 28, size: initrd.byteLength, isDir: false, isoId: "INITRD.GZ;1", rrName: "initrd.gz" });
    c19 = addDirEntry(19, c19, { lba: 32, size: squashfsSize, isDir: false, isoId: "LINUXFS.;1", rrName: "linuxfs" });

    return iso;
}

test("all 4 official antiX catalog editions carry verified Direct Kernel bootHint offsets and safe console cmdlines", () => {
    assert.equal(ANTIX_EDITIONS.length, 4);
    for (const entry of ANTIX_EDITIONS) {
        assert.equal(entry.nicType, "ne2k", `${entry.id} should default to ne2k NIC`);
        assert.ok(entry.bootHint, `${entry.id} missing bootHint`);
        const { kernel, initrd, squashfs } = entry.bootHint;
        assert.ok(kernel.offset > 0 && kernel.offset + kernel.size <= entry.sizeBytes);
        assert.ok(initrd.offset > 0 && initrd.offset + initrd.size <= entry.sizeBytes);
        assert.ok(squashfs.offset > 0 && squashfs.offset + squashfs.size <= entry.sizeBytes);
        assert.equal(Boolean(kernel.header?.is64Bit), entry.arch === "x86_64");
        if (entry.arch === "x86_64") {
            assert.equal(entry.acpi, true, "64-bit edition must enable ACPI/IOAPIC");
        }
    }

    // SeaBIOS boot order nibbles: CD first = 0x123 (3=CD), HD first = 0x312 (2=HD)
    assert.equal(BOOT_ORDERS["cdrom-first"].value & 0xf, 3);
    assert.equal(BOOT_ORDERS["disk-first"].value & 0xf, 2);

    for (const preset of ANTIX_BOOT_PRESETS) {
        const cmdline = buildAntiXCmdline({ presetCmdline: getBootPreset(preset.id).cmdline, netDisabled: true });
        assert.match(cmdline, /console=ttyS0,115200 console=tty0$/, "tty0 MUST be last so /dev/console maps to VGA tty0");
        assert.doesNotMatch(cmdline, /disable=[^\s]*F/, "must never enable broken fbcondecor splash (uppercase F)");
        assert.match(cmdline, /disable=[^\s]*m/, "offline netMode should append 'm' to disable= to skip network wait");
    }
});

test("ISO-9660 + Rock Ridge inspector, 4-byte bzImage alignment, IndexedDB cache, and SquashFS warm planner work end-to-end", async () => {
    // Use an odd non-4-byte-aligned kernel size (1539 bytes) to verify alignBuffer4 padding
    const vmlinuz32 = createSyntheticBzImage({ is64Bit: false, oddTailBytes: 3 });
    const vmlinuz64 = createSyntheticBzImage({ is64Bit: true, oddTailBytes: 1 });
    const initrd = new Uint8Array(2051);
    initrd.set([0x1f, 0x8b, 0x08], 0);
    const iso = buildSyntheticAntiXIso({
        vmlinuz: vmlinuz32,
        vmlinuz1: vmlinuz64,
        initrd,
        squashfsSize: 12 * 1024 * 1024,
    });

    let readCalls = 0;
    const reader = {
        size: iso.byteLength,
        cacheIdentity: "synthetic-antix-iso",
        async readRange(offset, length) {
            readCalls++;
            return iso.slice(offset, Math.min(iso.byteLength, offset + length));
        },
    };

    const layout = await inspectIsoBootLayout(reader);
    assert.equal(layout.ok, true);
    assert.equal(layout.volumeId, "antiX-Live");
    assert.equal(layout.kernel.path, "/antiX/vmlinuz");
    assert.equal(layout.kernel.size, 1539);
    assert.equal(layout.kernel.header.is64Bit, false);
    assert.equal(layout.altKernel.path, "/antiX/vmlinuz1");
    assert.equal(layout.initrd.path, "/antiX/initrd.gz");
    assert.equal(layout.squashfs.path, "/antiX/linuxfs");

    // In-memory mock diskCache
    const store = new Map();
    const mockCache = {
        supported: true,
        async get(k) { return store.get(k) || null; },
        async put(k, v) { store.set(k, v); },
    };

    const readsBeforeLoad = readCalls;
    const first = await loadDirectKernelAssets(layout, reader, {
        kernelChoice: "modern",
        diskCache: mockCache,
    });
    assert.equal(first.fromCache, false);
    assert.equal(first.kernelPath, "/antiX/vmlinuz1");
    assert.equal(first.bzimage.byteLength % 4, 0, "bzimage buffer must be 4-byte aligned for Uint32Array in load_kernel");
    assert.equal(first.header.is64Bit, true);
    assert.equal(parseBzImageHeader(new Uint8Array(first.bzimage)).is64Bit, true);
    assert.ok(readCalls > readsBeforeLoad);

    // Second load should hit persistent cache with 0 reader calls
    const readsBeforeCached = readCalls;
    const second = await loadDirectKernelAssets(layout, reader, {
        kernelChoice: "modern",
        diskCache: mockCache,
    });
    assert.equal(second.fromCache, true);
    assert.equal(readCalls, readsBeforeCached, "cached kernel+initrd load must perform 0 network reads");
    assert.equal(alignBuffer4(new Uint8Array(7).buffer).byteLength, 8);

    const warm = computeSquashfsWarmRegions(layout, 32 * 1024 * 1024);
    assert.equal(warm.length, 3, "expected ISO header + SquashFS superblock head + lookup table tail regions");
    assert.equal(warm[0].offset, 0);
    assert.equal(warm[1].offset, layout.squashfs.offset);
    assert.equal(warm[2].offset + warm[2].length, layout.squashfs.offset + layout.squashfs.size);
});

test("real V86 Direct Kernel Turbo Boot loads bzimage + initrd + cmdline, renders VGA text to canvas, and emits first-output", async () => {
    const prevOffscreen = globalThis.OffscreenCanvas;
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    let canvasPaints = 0;

    const createMock2d = (ownerCanvas, trackPaint = false) => ({
        canvas: ownerCanvas,
        fillStyle: "#000",
        imageSmoothingEnabled: true,
        fillRect() {},
        clearRect() {},
        drawImage() { if (trackPaint) canvasPaints++; },
        putImageData() { if (trackPaint) canvasPaints++; },
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    });

    class MockOffscreenCanvas {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext() { return createMock2d(this, false); }
    }
    const makeDomNode = () => {
        const node = {
            width: 0,
            height: 0,
            style: {},
            textContent: "",
            classList: { add() {}, remove() {} },
            appendChild() {},
            removeChild() {},
            replaceChildren() {},
            removeAttribute() {},
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 9, height: 16 }),
        };
        node.getContext = () => createMock2d(node, false);
        return node;
    };

    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;
    const activeRafs = new Set();
    globalThis.requestAnimationFrame = (cb) => {
        const id = setTimeout(() => { activeRafs.delete(id); cb(); }, 16);
        id.unref?.();
        activeRafs.add(id);
        return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
        activeRafs.delete(id);
        clearTimeout(id);
    };
    globalThis.OffscreenCanvas = MockOffscreenCanvas;
    globalThis.window = Object.assign(new EventTarget(), {
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
    });
    globalThis.document = Object.assign(new EventTarget(), {
        hidden: false,
        body: makeDomNode(),
        createElement: () => makeDomNode(),
    });

    const textDiv = makeDomNode();
    const canvas = Object.assign(new EventTarget(), {
        width: 0,
        height: 0,
        style: {},
        removeAttribute() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 720, height: 400 }),
    });
    canvas.getContext = () => createMock2d(canvas, true);
    const screenContainer = Object.assign(new EventTarget(), {
        style: {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 720, height: 400 }),
        getElementsByTagName: (tag) => (tag === "div" ? [textDiv] : tag === "canvas" ? [canvas] : []),
        querySelector: (sel) => (sel === "canvas" ? canvas : sel === ".screen-text" ? textDiv : null),
    });

    const bzBytes = createSyntheticBzImage({ is64Bit: false, vgaText: "DIRECT_VGA_OK", oddTailBytes: 3 });
    const bzimage = alignBuffer4(bzBytes.buffer);
    const initrd = new Uint8Array(4096);
    initrd.fill(0x5a);
    const cmdline = buildAntiXCmdline({
        presetCmdline: getBootPreset("lean-fast").cmdline,
        netEnabled: true,
    });

    // Pass ArrayBuffers for BIOS in Node so libv86 loads synchronously without browser XHR
    const biosBuf = fs.readFileSync(path.join(ASSETS_DIR, "seabios.bin")).buffer;
    const vgaBiosBuf = fs.readFileSync(path.join(ASSETS_DIR, "vgabios.bin")).buffer;

    class NodeDirectV86 extends V86 {
        constructor(opts) {
            super({
                ...opts,
                bios: { buffer: biosBuf },
                vga_bios: { buffer: vgaBiosBuf },
            });
        }
    }

    const engine = new VmEngine({
        screenContainer,
        V86Ctor: NodeDirectV86,
        assetsBase: ASSETS_DIR,
    });

    let serial = "";
    let firstOutputVia = null;
    engine.addEventListener("serial", (e) => { serial += e.detail.char; });
    engine.addEventListener("first-output", (e) => { firstOutputVia = e.detail.via; });

    try {
        const optsCheck = buildV86Options(
            { bzimage, initrd: initrd.buffer, cmdline, disableStreamingWasm: true },
            { screenContainer, useGraphicalText: true },
        );
        assert.equal(optsCheck.screen.use_graphical_text, true);
        assert.equal(optsCheck.net_device, undefined);

        await engine.start({
            memoryMB: 256,
            vgaMB: 16,
            bzimage,
            initrd: initrd.buffer,
            cmdline,
            useGraphicalText: true,
            disableStreamingWasm: true,
        });

        await new Promise((resolve, reject) => {
            const deadline = setTimeout(() => {
                clearInterval(poll);
                reject(new Error(
                    `Direct kernel boot timed out. Serial=${JSON.stringify(serial)} ` +
                    `row0=${JSON.stringify(engine.getTextScreen()[0])} paints=${canvasPaints}`,
                ));
            }, 8000);
            const poll = setInterval(() => {
                if (serial.includes("\n") && engine.getTextScreen().some((r) => r.includes("DIRECT_VGA_OK")) && canvasPaints > 0) {
                    clearInterval(poll);
                    clearTimeout(deadline);
                    resolve();
                }
            }, 30);
        });

        assert.equal(serial, `CMD:${cmdline}\n`);
        assert.equal(canvas.width, 720, "use_graphical_text must initialize 720px hardware VGA text canvas");
        assert.equal(canvas.height, 400, "use_graphical_text must initialize 400px hardware VGA text canvas");
        assert.ok(canvasPaints > 0, "expected ScreenAdapter to paint frames onto <canvas>");
        assert.match(engine.getTextScreen()[0], /^DIRECT_VGA_OK/);
        assert.ok(firstOutputVia, "expected VmEngine to emit first-output event");
    } finally {
        await engine.stop();
        for (const id of activeRafs) clearTimeout(id);
        globalThis.requestAnimationFrame = prevRaf;
        globalThis.cancelAnimationFrame = prevCaf;
        globalThis.OffscreenCanvas = prevOffscreen;
        globalThis.window = prevWindow;
        globalThis.document = prevDocument;
    }
});

test("ChunkedStreamBuffer fails over to fallbackUrls when primary mirror fails and warmRegions preloads chunks", async () => {
    const payload = new Uint8Array(3 * 65536);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff;

    let primaryHits = 0;
    let fallbackHits = 0;

    const brokenPrimary = http.createServer((req, res) => {
        primaryHits++;
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("Mirror overloaded");
    });
    const healthyFallback = http.createServer((req, res) => {
        fallbackHits++;
        const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
        if (!m) return res.writeHead(416).end();
        const start = Number(m[1]);
        const end = Math.min(payload.byteLength - 1, Number(m[2]));
        const slice = payload.subarray(start, end + 1);
        res.writeHead(206, {
            "Content-Type": "application/octet-stream",
            "Content-Range": `bytes ${start}-${end}/${payload.byteLength}`,
            "Content-Length": slice.byteLength,
        });
        res.end(slice);
    });

    await Promise.all([
        new Promise((r) => brokenPrimary.listen(0, "127.0.0.1", r)),
        new Promise((r) => healthyFallback.listen(0, "127.0.0.1", r)),
    ]);

    const primaryUrl = `http://127.0.0.1:${brokenPrimary.address().port}/antix.iso`;
    const fallbackUrl = `http://127.0.0.1:${healthyFallback.address().port}/antix.iso`;

    const buf = new ChunkedStreamBuffer({
        url: primaryUrl,
        fallbackUrls: [fallbackUrl],
        size: payload.byteLength,
        chunkSize: 65536,
        readAheadChunks: 0,
        persistCache: false,
    });

    try {
        const slice = await new Promise((resolve) => buf.get(100, 1024, resolve));
        assert.deepEqual(slice, payload.subarray(100, 1124));
        assert.ok(primaryHits >= 1, "expected primary URL to be tried first");
        assert.ok(fallbackHits >= 1, "expected automatic failover to fallback URL");

        buf.warmRegions([{ offset: 2 * 65536, length: 4096 }]);
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(buf.ramChunks.has(2), true, "warmRegions should populate target chunk in RAM");
    } finally {
        buf.destroy();
        await Promise.all([
            new Promise((r) => brokenPrimary.close(r)),
            new Promise((r) => healthyFallback.close(r)),
        ]);
    }
});
