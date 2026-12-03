#!/usr/bin/env node
/**
 *Deterministic bare-metal x86_64 builder for ApexOS 64 (`assets/apex-os/apex-os.bin`).
 *
 * Compiles:
 *   1. `tools/apex-os/boot.S`   -> 2048-byte (4-sector) Linux `bzImage` setup + 16->32->64-bit trampoline
 *   2. `tools/apex-os/entry64.S` + `tools/apex-os/kernel.c` -> 64-bit Long Mode kernel @ 0x100000
 * Concatenates `[setup (2048 B) | kernel64 (4-byte aligned)]` into `assets/apex-os/apex-os.bin`.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "tools/apex-os");
const OUT_DIR = path.join(ROOT, "assets/apex-os");
const OUT_BIN = path.join(OUT_DIR, "apex-os.bin");

export function buildApexOs({ outPath = OUT_BIN } = {}) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "apex-os-build-"));
    try {
        const bootObj = path.join(tmp, "boot.o");
        const bootElf = path.join(tmp, "boot.elf");
        const bootBin = path.join(tmp, "boot.bin");

        // 1. Assemble 16/32-bit setup header & Long Mode trampoline mapped at VMA 0x0
        execFileSync("gcc", ["-m32", "-c", path.join(SRC_DIR, "boot.S"), "-o", bootObj], { stdio: "pipe" });
        execFileSync("ld", ["-m", "elf_i386", "-Ttext", "0x0", "--oformat", "elf32-i386", bootObj, "-o", bootElf], { stdio: "pipe" });
        execFileSync("objcopy", ["-O", "binary", "-j", ".text", bootElf, bootBin], { stdio: "pipe" });

        const setupBytes = fs.readFileSync(bootBin);
        if (setupBytes.byteLength !== 2048) {
            throw new Error(`Expected boot.bin to be exactly 2048 bytes, got ${setupBytes.byteLength}`);
        }

        // 2. Compile 64-bit entry64.S + kernel.c at physical 0x100000
        const entry64Obj = path.join(tmp, "entry64.o");
        const kernelObj = path.join(tmp, "kernel.o");
        const kernelElf = path.join(tmp, "kernel.elf");
        const kernelBin = path.join(tmp, "kernel.bin");

        execFileSync("gcc", ["-m64", "-c", path.join(SRC_DIR, "entry64.S"), "-o", entry64Obj], { stdio: "pipe" });
        execFileSync("gcc", [
            "-m64",
            "-O3",
            "-msse2",
            "-ffreestanding",
            "-fno-pie",
            "-no-pie",
            "-fno-pic",
            "-fno-stack-protector",
            "-fno-asynchronous-unwind-tables",
            "-mno-red-zone",
            "-mcmodel=kernel",
            "-Wall",
            "-Wextra",
            "-I", SRC_DIR,
            "-c", path.join(SRC_DIR, "kernel.c"),
            "-o", kernelObj,
        ], { stdio: "pipe" });

        execFileSync("ld", [
            "-m", "elf_x86_64",
            "-nostdlib",
            "-z", "max-page-size=0x1000",
            "-T", path.join(SRC_DIR, "linker.ld"),
            entry64Obj,
            kernelObj,
            "-o", kernelElf,
        ], { stdio: "pipe" });

        execFileSync("objcopy", ["-O", "binary", kernelElf, kernelBin], { stdio: "pipe" });
        const payloadBytes = fs.readFileSync(kernelBin);

        // 3. Patch syssize (in 16-byte paragraphs) into setup header @ 0x1F4 and 4-byte align total bzImage
        const totalRaw = setupBytes.byteLength + payloadBytes.byteLength;
        const totalAligned = (totalRaw + 3) & ~3;
        const image = Buffer.alloc(totalAligned, 0);
        setupBytes.copy(image, 0);
        payloadBytes.copy(image, setupBytes.byteLength);
        image.writeUInt32LE(Math.ceil(payloadBytes.byteLength / 16), 0x1f4);

        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, image);

        return {
            outPath,
            setupBytes: setupBytes.byteLength,
            kernelBytes: payloadBytes.byteLength,
            totalBytes: image.byteLength,
        };
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const info = buildApexOs();
    console.log(`Built ApexOS 64 -> ${path.relative(ROOT, info.outPath)} (${info.totalBytes} bytes)`);
}
