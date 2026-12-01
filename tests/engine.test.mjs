import test from "node:test";
import assert from "node:assert/strict";
import {
    HARDWARE_PRESETS,
    MEMORY_CHOICES_MB,
    SNAPSHOT_MAX_RAM_MB,
    VGA_CHOICES_MB,
    VmEngine,
    buildV86Options,
    selectWasmPath,
    supportsWasmMem64,
    validateRelayUrl,
} from "../app/engine.js";

class FakeV86 {
    static instances = [];
    constructor(options) {
        this.options = options;
        this.events = new Map();
        this.calls = [];
        this.keyboard = true;
        this.mouse = true;
        this.sharedFiles = new Map();
        FakeV86.instances.push(this);
    }
    add_listener(name, fn) { this.events.set(name, fn); }
    remove_listener(name) { this.events.delete(name); }
    emit(name, detail) { this.events.get(name)?.(detail); }
    keyboard_set_enabled(v) { this.keyboard = v; }
    mouse_set_enabled(v) { this.mouse = v; }
    keyboard_send_scancodes(codes) { this.calls.push(["scancodes", codes.length]); }
    async keyboard_send_text(text) {
        assert.equal(this.keyboard, true, "keyboard must be temporarily enabled during sendText");
        this.calls.push(["text", text]);
    }
    async create_file(file, data) { this.sharedFiles.set(file, data); }
    async read_file(file) { return this.sharedFiles.get(file); }
    async run() { this.calls.push("run"); this.emit("emulator-started"); }
    async stop() { this.calls.push("stop"); this.emit("emulator-stopped"); }
    async destroy() { this.calls.push("destroy"); }
    async save_state() { this.calls.push("save"); return new ArrayBuffer(32); }
    async restore_state() { this.calls.push("restore"); }
}

test("supportsWasmMem64 and selectWasmPath route up to 16 GB (16384 MB) to v86-mem64.wasm", () => {
    assert.equal(typeof supportsWasmMem64(), "boolean");
    assert.ok(MEMORY_CHOICES_MB.includes(16384), "16 GB Memory64 ceiling exposed");
    assert.ok(VGA_CHOICES_MB.includes(256), "256 MB Bochs VBE SVGA ceiling exposed");
    assert.equal(HARDWARE_PRESETS.overdrive.vgaMB, 256);
    assert.equal(HARDWARE_PRESETS.extreme16.memoryMB, 16384);

    assert.equal(selectWasmPath(2048, { mem64Supported: true }), "assets/v86/v86.wasm");
    assert.equal(selectWasmPath(3072, { mem64Supported: false }), "assets/v86/v86.wasm");
    assert.equal(selectWasmPath(4096, { mem64Supported: true }), "assets/v86/v86-mem64.wasm");
    assert.equal(selectWasmPath(16384, { mem64Supported: true }), "assets/v86/v86-mem64.wasm");
    assert.throws(() => selectWasmPath(4096, { mem64Supported: false }), /Memory64/);
});

test("buildV86Options suppresses empty floppy controller and wires Overdrive VirtIO/9P/Balloon/CPUID/Audio options", () => {
    const opts = buildV86Options({
        memoryMB: 4096,
        vgaMB: 32,
        acpi: true,
        virtioGpu: true,
        cpuMode: "performance",
        netMode: "fetch",
        nicType: "virtio",
        disks: { cdrom: { url: "antiX.iso" } },
    }, { mem64Supported: true });

    assert.equal(opts.wasm_path, "assets/v86/v86-mem64.wasm");
    assert.equal(opts.memory_size, 4096 * 1024 * 1024);
    assert.equal(opts.vga_memory_size, 32 * 1024 * 1024);
    assert.equal(opts.acpi, true);
    assert.equal(opts.virtio_gpu, true);
    assert.equal(opts.disable_jit, false);
    assert.deepEqual(opts.fdc, { fda: { drive_type: 0 }, fdb: { drive_type: 0 } });
    assert.deepEqual(opts.net_device, { type: "virtio", relay_url: "fetch" });

    const maxOpts = buildV86Options({
        memoryMB: 16384,
        vgaMB: 256,
        acpi: true,
        virtioBalloon: true,
        enable9p: true,
        enableAudio: false,
        cpuidLevel: 0x16,
        netMode: "fetch",
        nicType: "virtio",
        mtu: 9000,
    }, { mem64Supported: true });

    assert.equal(maxOpts.memory_size, 16384 * 1024 * 1024);
    assert.equal(maxOpts.vga_memory_size, 256 * 1024 * 1024);
    assert.equal(maxOpts.virtio_balloon, true);
    assert.deepEqual(maxOpts.filesystem, {});
    assert.equal(maxOpts.disable_speaker, true);
    assert.equal(maxOpts.cpuid_level, 0x16);
    assert.deepEqual(maxOpts.net_device, { type: "virtio", relay_url: "fetch", mtu: 9000 });

    assert.equal(validateRelayUrl("wisps://wisp.example.com/", "https:").ok, true);
    assert.equal(validateRelayUrl("ws://insecure.example.com/", "https:").ok, false);
});

test("VmEngine isolates host input, exchanges 9P files, guards >3 GB snapshots, and flushes SSD", async () => {
    FakeV86.instances = [];
    let flushed = 0;
    const engine = new VmEngine({ V86Ctor: FakeV86 });

    const startPromise = engine.start({
        memoryMB: 2048,
        vgaMB: 128,
        enable9p: true,
        managedBuffers: { hda: { async flush() { flushed++; } } },
    });
    await new Promise((r) => setTimeout(r, 0));
    const inst = FakeV86.instances[0];
    assert.equal(inst.keyboard, false);
    assert.equal(inst.mouse, false);
    inst.emit("emulator-ready");
    await startPromise;
    assert.equal(engine.isRunning, true);
    assert.equal(engine.canSnapshot, true);

    await engine.createSharedFile("note.txt", new Uint8Array([65, 66, 67]));
    assert.deepEqual(await engine.readSharedFile("/note.txt"), new Uint8Array([65, 66, 67]));

    await engine.sendText("quiet\t\r\n");
    assert.equal(engine.keyboardEnabled, false);
    assert.equal(inst.keyboard, false);
    assert.deepEqual(inst.calls.at(-1), ["text", "quiet    \n"]);

    inst.calls = [];
    const buf = await engine.saveState();
    assert.equal(buf.byteLength, 32);
    assert.ok(flushed >= 1);
    assert.deepEqual(inst.calls, ["stop", "save", "run"]);

    // Verify >3072 MB Overdrive guard explains snapshot ceiling cleanly
    engine.activeMemoryMB = SNAPSHOT_MAX_RAM_MB + 1024;
    assert.equal(engine.canSnapshot, false);
    await assert.rejects(() => engine.saveState(), /3072 MB/);

    await engine.stop();
    assert.equal(engine.state, "stopped");
});
