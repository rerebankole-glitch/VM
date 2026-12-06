import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs, qemuArgs, createDisk } from "../tools/antix-vm.mjs";

function temp(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "antix-vm-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test("launcher validates options and defaults to the supplied boot medium", () => {
    assert.deepEqual(parseArgs(["--iso", "test.iso"]), { iso: "test.iso", memory: 2048, cpus: 2, size: "20G", allowTcg: false, boot: "cd" });
    assert.equal(parseArgs(["--disk", "test.qcow2"]).boot, "disk");
    for (const args of [[], ["--iso"], ["--wat"], ["--iso", "a", "--boot", "disk"], ["--disk", "a", "--memory", "0"], ["--disk", "a", "--cpus", "1.5"], ["--create-disk", "a", "--size", "0G"], ["--create-disk", "a", "--disk", "b"], ["--disk", "a", "--size", "20G"], ["--disk", "a", "--disk", "b"]]) assert.throws(() => parseArgs(args));
});

test("QEMU arguments use KVM host CPU and attach requested media without a shell", (t) => {
    const dir = temp(t);
    const iso = path.join(dir, "antiX ISO.iso");
    const disk = path.join(dir, "disk,one.qcow2");
    fs.writeFileSync(iso, "iso"); fs.writeFileSync(disk, "disk");
    const opts = parseArgs(["--iso", iso, "--disk", disk, "--cpus", "4", "--memory", "4096"]);
    const args = qemuArgs(opts, true);
    assert.deepEqual(args.slice(0, 8), ["-machine", "q35,accel=kvm", "-cpu", "host", "-m", "4096", "-smp", "4"]);
    assert.equal(args[args.indexOf("-cdrom") + 1], iso);
    assert.equal(args[args.indexOf("-drive") + 1], `file=${disk.replaceAll(",", ",,")},if=virtio,format=qcow2`);
    assert.equal(args[args.indexOf("-boot") + 1], "order=d");
    assert.ok(args.includes("user,id=net0"));
    assert.equal(qemuArgs(opts, false)[1], "q35,accel=tcg");
    assert.equal(qemuArgs(opts, false)[3], "max");
    assert.throws(() => qemuArgs({ ...opts, iso: path.join(dir, "missing") }, true), /ISO not found/);
    assert.throws(() => qemuArgs({ ...opts, disk: dir }, true), /regular file/);
});

test("disk creation reserves names, rejects overwrites and cleans up failures", (t) => {
    const dir = temp(t); const disk = path.join(dir, "disk.qcow2");
    const run = (cmd, args) => {
        assert.equal(cmd, "qemu-img");
        assert.deepEqual(args, ["create", "-f", "qcow2", disk, "20G"]);
        assert.ok(fs.existsSync(disk));
        fs.writeFileSync(disk, "created");
        return { status: 0 };
    };
    assert.equal(createDisk(disk, "20G", run), disk);
    assert.throws(() => createDisk(disk, "20G", run), /Cannot create disk/);
    assert.equal(fs.readFileSync(disk, "utf8"), "created");
    const failed = path.join(dir, "failed.qcow2");
    assert.throws(() => createDisk(failed, "20G", () => ({ error: new Error("ENOENT") })), /qemu-img failed/);
    assert.equal(fs.existsSync(failed), false);
});

test("CLI help and error handling run without QEMU", () => {
    const help = spawnSync(process.execPath, ["tools/antix-vm.mjs", "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0); assert.match(help.stdout, /KVM/);
    const invalid = spawnSync(process.execPath, ["tools/antix-vm.mjs", "--bad"], { encoding: "utf8" });
    assert.notEqual(invalid.status, 0); assert.match(invalid.stderr, /Unknown option/);
});
