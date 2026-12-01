import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { SparseDiskBuffer } from "../app/storage.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { V86 } = require(path.join(ROOT, "assets/v86/libv86.js"));

function sliceBuffer(buf) {
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

test("ApexOS 64 custom bare-metal OS boots in Long Mode with 4 GB mem64 RAM, 256 MB SVGA VRAM, VirtIO-9P, >4 GiB memtest, and persistent ApexFS SSD", async () => {
    const apexBuf = fs.readFileSync(path.join(ROOT, "assets/apex-os/apex-os.bin"));
    const biosBuf = fs.readFileSync(path.join(ROOT, "assets/v86/seabios.bin"));
    const vgaBiosBuf = fs.readFileSync(path.join(ROOT, "assets/v86/vgabios.bin"));

    const sharedSsd = new SparseDiskBuffer({ diskId: "apex-e2e-ssd", sizeMB: 64, indexedDB: null });
    await sharedSsd.load();

    // Boot #1: 4 GB mem64 RAM (>3 GB -> maps 1 GB high RAM @ 0x100000000!) + 256 MB Bochs VBE SVGA VRAM + VirtIO-9P + VirtIO-Balloon + VirtIO-Net
    let serial1 = "";
    let screenDims = null;
    const vm1 = new V86({
        wasm_path: path.join(ROOT, "assets/v86/v86-mem64.wasm"),
        bios: { buffer: sliceBuffer(biosBuf) },
        vga_bios: { buffer: sliceBuffer(vgaBiosBuf) },
        bzimage: { buffer: sliceBuffer(apexBuf) },
        hda: sharedSsd,
        memory_size: 4096 * 1024 * 1024,
        vga_memory_size: 256 * 1024 * 1024,
        acpi: true,
        disable_jit: true,
        virtio_balloon: true,
        filesystem: {},
        net_device: { type: "virtio" },
        autostart: true,
    });

    try {
        vm1.add_listener("serial0-output-byte", (b) => { serial1 += String.fromCharCode(b); });
        vm1.add_listener("screen-set-size", (dims) => { screenDims = dims; });

        const bootDeadline = Date.now() + 8000;
        while (Date.now() < bootDeadline && !serial1.includes("APEXOS64_READY")) {
            await new Promise((r) => setTimeout(r, 20));
        }

        assert.match(serial1, /APEXOS64_READY/, "ApexOS 64 reached 64-bit interactive desktop ready state");
        assert.deepEqual(screenDims, [1024, 640, 32], "Bochs VBE SVGA initialized at 1024x640x32bpp TrueColor");
        assert.match(serial1, /Memory\s+:\s+40\d{2} MiB E820 Physical RAM/, "Detected full 4 GB E820 physical RAM");
        assert.match(serial1, /Primary ATA SSD ONLINE/, "Detected Primary ATA SSD");

        vm1.serial0_send("pci\ne820\nregs\nmemtest\nwrite ApexOS_Persists_Across_Cold_Reboots_2026!\n");
        const cmdDeadline = Date.now() + 6000;
        while (Date.now() < cmdDeadline && !serial1.includes("survives cold reboots!")) {
            await new Promise((r) => setTimeout(r, 20));
        }

        assert.match(serial1, /VirtIO-9P Host Shared Filesystem/);
        assert.match(serial1, /VirtIO Dynamic Memory Balloon/);
        assert.match(serial1, /Bochs\/QEMU VBE 256MB SVGA GPU/);
        assert.match(serial1, /0x000100000000 \+ \d+ KiB\s+\[Usable RAM\]/, "E820 enumerates >4 GiB high memory");
        assert.match(serial1, /Long Mode Active/);
        assert.match(serial1, /MEMTEST PASS: Low RAM \+ 64-bit High RAM @ 0x100000000 \(>4 GiB mem64\)!/);
    } finally {
        await vm1.destroy();
    }

    // Boot #2: Fresh cold boot on the SAME SparseDiskBuffer -> verify ApexFS note persisted on disk!
    let serial2 = "";
    const vm2 = new V86({
        wasm_path: path.join(ROOT, "assets/v86/v86.wasm"),
        bios: { buffer: sliceBuffer(biosBuf) },
        vga_bios: { buffer: sliceBuffer(vgaBiosBuf) },
        bzimage: { buffer: sliceBuffer(apexBuf) },
        hda: sharedSsd,
        memory_size: 512 * 1024 * 1024,
        vga_memory_size: 64 * 1024 * 1024,
        acpi: true,
        disable_jit: true,
        autostart: true,
    });

    try {
        vm2.add_listener("serial0-output-byte", (b) => { serial2 += String.fromCharCode(b); });
        const d2 = Date.now() + 8000;
        while (Date.now() < d2 && !serial2.includes("APEXOS64_READY")) {
            await new Promise((r) => setTimeout(r, 20));
        }
        vm2.serial0_send("read\n");
        const r2 = Date.now() + 3000;
        while (Date.now() < r2 && !serial2.includes('SSD[LBA 2048]: "ApexOS_Persists_Across_Cold_Reboots_2026!"')) {
            await new Promise((r) => setTimeout(r, 20));
        }
        assert.match(serial2, /Restored SSD Note: "ApexOS_Persists_Across_Cold_Reboots_2026!"/);
        assert.match(serial2, /SSD\[LBA 2048\]: "ApexOS_Persists_Across_Cold_Reboots_2026!"/);
    } finally {
        await vm2.destroy();
    }
});
