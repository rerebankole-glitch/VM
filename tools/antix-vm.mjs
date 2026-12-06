#!/usr/bin/env node
// Local QEMU launcher. Never invoked by the website or exposed over HTTP.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const HELP = `antiX local VM (Linux x86-64 + QEMU/KVM)

  node tools/antix-vm.mjs --iso /path/to/antiX.iso [--disk /path/to/antix.qcow2]
  node tools/antix-vm.mjs --disk /path/to/antix.qcow2
  node tools/antix-vm.mjs --create-disk /path/to/antix.qcow2 [--size 20G]

Options:
  --iso PATH          Boot a local antiX ISO (live session or installer)
  --disk PATH         Attach an existing qcow2 disk; changes persist in this file
  --create-disk PATH  Create a new qcow2 disk; never overwrite an existing file
  --size SIZE         Virtual disk size for creation (default 20G, e.g. 40G)
  --boot cd|disk      Boot from CD or disk (default: CD if ISO supplied)
  --memory MB         Guest RAM in MiB (default 2048)
  --cpus COUNT        Virtual CPUs (default 2)
  --allow-tcg         Permit slow software emulation if KVM is unavailable
  --help              Show this help

This runs locally in a separate QEMU window, not inside the browser. KVM uses
features of your real CPU; it does not turn it into an Intel i7-7700.
`;

export function parseArgs(args) {
    const opts = { memory: 2048, cpus: 2, size: "20G", allowTcg: false };
    const values = new Set(["--iso", "--disk", "--create-disk", "--size", "--boot", "--memory", "--cpus"]);
    const seen = new Set();
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (seen.has(arg)) throw new Error(`Repeated option: ${arg}`);
        seen.add(arg);
        if (arg === "--help") opts.help = true;
        else if (arg === "--allow-tcg") opts.allowTcg = true;
        else if (values.has(arg)) {
            const value = args[++i];
            if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
            const key = { "--create-disk": "createDisk" }[arg] || arg.slice(2);
            opts[key] = value;
        } else throw new Error(`Unknown option: ${arg}`);
    }
    if (opts.help) return opts;
    if (opts.createDisk) {
        if (opts.iso || opts.disk || seen.has("--boot") || seen.has("--memory") || seen.has("--cpus") || opts.allowTcg) throw new Error("--create-disk cannot be combined with VM launch options.");
        if (!/^[1-9]\d{0,3}[GM]$/i.test(opts.size)) throw new Error("Disk size must be a positive number followed by M or G, e.g. 20G.");
        return opts;
    }
    if (seen.has("--size")) throw new Error("--size is only used with --create-disk.");
    if (!opts.iso && !opts.disk) throw new Error("Supply --iso and/or --disk.");
    for (const [key, min, max] of [["memory", 256, 65536], ["cpus", 1, 64]]) {
        if (!/^\d+$/.test(String(opts[key])) || Number(opts[key]) < min || Number(opts[key]) > max) throw new Error(`--${key} must be between ${min} and ${max}.`);
        opts[key] = Number(opts[key]);
    }
    opts.boot ||= opts.iso ? "cd" : "disk";
    if (!(["cd", "disk"].includes(opts.boot))) throw new Error("--boot must be cd or disk.");
    if (opts.boot === "cd" && !opts.iso || opts.boot === "disk" && !opts.disk) throw new Error(`--boot ${opts.boot} requires the corresponding image.`);
    return opts;
}

export function checkImage(file, label) {
    const resolved = path.resolve(file);
    let stat;
    try { stat = fs.statSync(resolved); } catch { throw new Error(`${label} not found: ${resolved}`); }
    if (!stat.isFile()) throw new Error(`${label} must be a regular file: ${resolved}`);
    return resolved;
}

export function kvmAvailable() {
    if (process.platform !== "linux" || process.arch !== "x64") return false;
    try {
        const fd = fs.openSync("/dev/kvm", "r+");
        fs.closeSync(fd);
        return true;
    } catch { return false; }
}

export function qemuArgs(opts, accelerated) {
    const args = ["-machine", accelerated ? "q35,accel=kvm" : "q35,accel=tcg", "-cpu", accelerated ? "host" : "max", "-m", String(opts.memory), "-smp", String(opts.cpus)];
    if (opts.iso) args.push("-cdrom", checkImage(opts.iso, "ISO"));
    if (opts.disk) {
        // QEMU's key=value parser escapes literal commas by doubling them.
        const disk = checkImage(opts.disk, "Disk").replaceAll(",", ",,");
        args.push("-drive", `file=${disk},if=virtio,format=qcow2`);
    }
    args.push("-boot", `order=${opts.boot === "cd" ? "d" : "c"}`, "-device", "usb-ehci", "-device", "usb-tablet", "-netdev", "user,id=net0", "-device", "virtio-net-pci,netdev=net0");
    return args;
}

export function createDisk(filename, size, run = spawnSync) {
    const disk = path.resolve(filename);
    // Reserve the name atomically before allowing qemu-img to write to it.
    let fd;
    try { fd = fs.openSync(disk, "wx", 0o600); }
    catch (error) { throw new Error(`Cannot create disk ${disk}: ${error.message}`); }
    fs.closeSync(fd);
    const result = run("qemu-img", ["create", "-f", "qcow2", disk, size], { stdio: "inherit" });
    if (result.error || result.status !== 0) {
        fs.unlinkSync(disk);
        throw new Error(`qemu-img failed: ${result.error?.message || `exit ${result.status}`}. Install qemu-utils and try again.`);
    }
    return disk;
}

export async function main(args) {
    const opts = parseArgs(args);
    if (opts.help) { console.log(HELP); return 0; }
    if (opts.createDisk) { console.log(`Created ${createDisk(opts.createDisk, opts.size)}`); return 0; }
    if (process.platform !== "linux" || process.arch !== "x64") throw new Error("This launcher currently supports Linux x86-64 hosts only. See docs/FAST-ANTIX.md for alternatives.");
    const accelerated = kvmAvailable();
    if (!accelerated && !opts.allowTcg) throw new Error("KVM is not accessible. Enable CPU virtualization in firmware, install QEMU/KVM, and check /dev/kvm permissions. Use --allow-tcg only if you accept much slower software emulation.");
    const qargs = qemuArgs(opts, accelerated);
    console.log(`${accelerated ? "KVM acceleration with host CPU" : "WARNING: slow TCG software emulation"}; ${opts.cpus} vCPUs, ${opts.memory} MiB RAM.`);
    console.log("Opening QEMU locally. Shut down the guest before closing its window.");
    if (opts.iso && opts.disk && opts.boot === "cd") console.log("After installing, shut down and relaunch without --iso to boot from disk.");
    if (opts.cpus > os.availableParallelism()) console.warn("Warning: more vCPUs requested than host logical CPUs available.");
    return await new Promise((resolve, reject) => {
        const child = spawn("qemu-system-x86_64", qargs, { stdio: "inherit" });
        child.once("error", (error) => reject(new Error(`Could not start QEMU: ${error.message}. Install qemu-system-x86 and a graphical display backend.`)));
        child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => { console.error(`Error: ${error.message}\nRun with --help for usage.`); process.exitCode = 1; });
}
