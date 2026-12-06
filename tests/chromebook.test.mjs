import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const wrapper = path.join(root, "tools/chromebook/start-antix.sh");

test("packaged launcher is complete and build refuses to overwrite an archive", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "antix-package-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const zip = path.join(dir, "package.zip");
    const build = () => spawnSync("bash", ["tools/make-chromebook-package.sh", zip], { cwd: root, encoding: "utf8" });
    assert.equal(build().status, 0);
    const list = spawnSync("unzip", ["-Z1", zip], { encoding: "utf8" });
    assert.equal(list.status, 0);
    for (const name of ["README.txt", "start-antix.sh", "antix-vm.mjs", "LICENSE"]) assert.match(list.stdout, new RegExp(`antiX-Chromebook/${name.replaceAll(".", "\\.")}`));
    const before = fs.readFileSync(zip);
    assert.notEqual(build().status, 0);
    assert.deepEqual(fs.readFileSync(zip), before);
});

test("Chromebook wrapper starts live mode with a local ISO and explicit TCG consent", (t) => {
    if (fs.existsSync("/dev/kvm")) return t.skip("This test exercises a host without KVM");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "antix-wrapper-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const bin = path.join(dir, "bin"); fs.mkdirSync(bin);
    // Override only the host architecture/dependencies; bash and file checks remain real.
    for (const [name, content] of Object.entries({
        uname: '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n',
        node: '#!/bin/sh\nprintf "ARG=%s\\n" "$@"\n',
        'qemu-system-x86_64': '#!/bin/sh\nexit 0\n',
    })) { fs.writeFileSync(path.join(bin, name), content, { mode: 0o755 }); }
    const packageDir = path.join(dir, "pkg"); fs.mkdirSync(packageDir);
    fs.copyFileSync(wrapper, path.join(packageDir, "start-antix.sh"));
    fs.writeFileSync(path.join(packageDir, "antix-vm.mjs"), "");
    const iso = path.join(dir, "antiX test.iso"); fs.writeFileSync(iso, "iso");
    const run = (answer) => spawnSync("bash", [path.join(packageDir, "start-antix.sh")], {
        encoding: "utf8", input: `1\n${iso}\n${answer}\n`, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}` },
    });
    const declined = run("no"); assert.equal(declined.status, 0); assert.doesNotMatch(declined.stdout, /ARG=--iso/);
    const accepted = run("yes"); assert.equal(accepted.status, 0); assert.ok(accepted.stdout.includes(`ARG=${iso}\n`)); assert.match(accepted.stdout, /ARG=--allow-tcg/);
});
