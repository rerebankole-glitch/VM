/**
 * v86_64 machine engine wrapper for antiX & ApexOS 64 WebVM.
 *
 * Pushes v86_64 hardware emulation to its verified architectural limits:
 * - 32-bit x86 and 64-bit x86_64 Long Mode execution with SSE4.2 dynamic WASM JIT
 * - Up to 16,384 MB (16 GB) guest RAM via WebAssembly Memory64 (`v86-mem64.wasm`)
 * - Up to 256 MB Bochs VBE SVGA VRAM (2560×1600×32bpp LFB @ 0xE0000000) + optional VirtIO-GPU 2D
 * - VirtIO-Balloon dynamic page reclamation, VirtIO-9P live host<->guest shared folder,
 *   SoundBlaster 16 + PIT WebAudio synth, configurable CPUID leaf overrides, and 9000 MTU VirtIO-Net
 * - Direct Kernel Turbo Boot (`bzimage` + `initrd` + `cmdline`), Multiboot v1 & `initial_state` resume
 * - Live MIPS, JIT cache, IDE Disk R/W, VirtIO-9P, and Ethernet RX/TX telemetry
 */

export const ASSETS_BASE = "assets/v86";
export const MEM64_THRESHOLD_MB = 3072;
/** Native libv86 `save_state()` serializes low RAM up to 3,072 MB (`memory_size`). */
export const SNAPSHOT_MAX_RAM_MB = 3072;

export const MEMORY_CHOICES_MB = [512, 1024, 1536, 2048, 3072, 4096, 6144, 8192, 12288, 16384];
export const VGA_CHOICES_MB = [8, 16, 32, 64, 128, 256];
export const DISK_CHOICES_GB = [0, 2, 4, 8, 16, 32, 64];

export const CPUID_LEVEL_CHOICES = [
    { value: 0, label: "Auto (Native v86_64)" },
    { value: 0x16, label: "0x16 — Skylake / Modern Linux" },
    { value: 0x0d, label: "0x0D — Haswell / Broadwell" },
    { value: 0x02, label: "0x02 — Legacy Windows NT / 2000 / XP" },
];

export const HARDWARE_PRESETS = {
    balanced: {
        id: "balanced",
        label: "Max Snapshottable (3 GB RAM · 128 MB VRAM)",
        memoryMB: 3072,
        vgaMB: 128,
        diskGB: 16,
        cpuMode: "performance",
        acpi: true,
        virtioGpu: false,
        virtioBalloon: true,
        enable9p: true,
        enableAudio: true,
        cpuidLevel: 0,
    },
    overdrive: {
        id: "overdrive",
        label: "Overdrive Max (8 GB mem64 · 256 MB VRAM · 64 GB SSD)",
        memoryMB: 8192,
        vgaMB: 256,
        diskGB: 64,
        cpuMode: "performance",
        acpi: true,
        virtioGpu: false,
        virtioBalloon: true,
        enable9p: true,
        enableAudio: true,
        nicType: "virtio",
        mtu: 9000,
        cpuidLevel: 0x16,
    },
    extreme16: {
        id: "extreme16",
        label: "16 GB Ceiling (16 GB mem64 · 256 MB VRAM · 64 GB SSD)",
        memoryMB: 16384,
        vgaMB: 256,
        diskGB: 64,
        cpuMode: "performance",
        acpi: true,
        virtioGpu: false,
        virtioBalloon: true,
        enable9p: true,
        enableAudio: true,
        nicType: "virtio",
        mtu: 9000,
        cpuidLevel: 0x16,
    },
};

// SeaBIOS boot_order nibbles (lowest hex nibble boots first):
// 1 = Floppy, 2 = Hard Disk, 3 = DVD/CD.
export const BOOT_ORDERS = {
    "cdrom-first": { value: 0x123, label: "Live ISO first, then SSD" },
    "disk-first": { value: 0x312, label: "Virtual SSD first, then ISO" },
};

export const CPU_MODES = {
    performance: {
        label: "Turbo JIT",
        description: "Full x86/x86-64 WebAssembly JIT running continuously at peak throughput.",
    },
    eco: {
        label: "ECO JIT",
        description: "Full JIT while active; automatically pauses CPU when the browser tab is hidden.",
    },
    safe: {
        label: "Interpreter",
        description: "Disables dynamic WASM codegen (`disable_jit`) for strict CSP debugging.",
    },
};

export const NETWORK_PRESETS = {
    fetch: {
        label: "Browser NAT (fetch)",
        relayUrl: "fetch",
        description: "Built-in DHCP + HTTP adapter in the browser with no external server.",
    },
    widgetry: {
        label: "Public L2 Relay",
        relayUrl: "wss://relay.widgetry.org/",
        description: "Shared WebSocket Ethernet relay (`relay.widgetry.org`) for full TCP/UDP.",
    },
    inbrowser: {
        label: "Tab-to-Tab LAN",
        relayUrl: "inbrowser",
        description: "Private BroadcastChannel virtual switch shared across open tabs.",
    },
    none: {
        label: "Offline",
        relayUrl: null,
        description: "NIC disconnected — zero outbound guest traffic.",
    },
    custom: {
        label: "Custom Relay (WS / Wisp)",
        relayUrl: "",
        description: "Connect to your own `wss://`, `ws://`, `wisp://`, or `wisps://` proxy.",
    },
};

const MODIFIER_BREAK_CODES = [
    0x9d, 0xe0, 0x9d, // Left & Right Ctrl release
    0xb8, 0xe0, 0xb8, // Left & Right Alt release
    0xaa, 0xb6,       // Left & Right Shift release
    0xe0, 0xdb,       // Meta release
];

/**
 * Detect WebAssembly 3.0 multi-memory + 64-bit memory support required by
 * `v86-mem64.wasm` for guest RAM > 3072 MB.
 */
export function supportsWasmMem64() {
    try {
        const probe = new Uint8Array([
            0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
            0x05, 0x05, 0x02, 0x00, 0x00, 0x04, 0x00,
        ]);
        return typeof WebAssembly?.validate === "function" && WebAssembly.validate(probe);
    } catch {
        return false;
    }
}

/**
 * Pick the appropriate WASM core binary for the requested guest RAM size.
 */
export function selectWasmPath(memoryMB, { assetsBase = ASSETS_BASE, mem64Supported = supportsWasmMem64() } = {}) {
    if (memoryMB > MEM64_THRESHOLD_MB) {
        if (!mem64Supported) {
            throw new Error(
                `${memoryMB} MB RAM requires WebAssembly Memory64 (Chrome 133+ / Firefox 134+). ` +
                `Choose 3072 MB or less in this browser.`,
            );
        }
        return `${assetsBase}/v86-mem64.wasm`;
    }
    return `${assetsBase}/v86.wasm`;
}

/** Cache compiled WebAssembly.Module instances across VM restarts in the browser. */
const compiledWasmModules = new Map();
/** Cache SeaBIOS / VGABIOS ArrayBuffers so pre-warmed & repeat boots skip XHR round-trips. */
const biosAssetBuffers = new Map();

function ensureCompiledWasmEntry(path) {
    let entryPromise = compiledWasmModules.get(path);
    if (!entryPromise) {
        const doFetch = (...args) => globalThis.fetch(...args);
        entryPromise = (async () => {
            const response = await doFetch(path);
            if (!response.ok) throw new Error(`HTTP ${response.status} loading ${path}`);
            const bytes = await response.arrayBuffer();
            const mod = await WebAssembly.compile(bytes);
            return { mod, bytes };
        })();
        compiledWasmModules.set(path, entryPromise);
        entryPromise.catch(() => compiledWasmModules.delete(path));
    }
    return entryPromise;
}

function preloadBiosBuffer(url) {
    if (biosAssetBuffers.has(url)) return Promise.resolve(biosAssetBuffers.get(url));
    const doFetch = (...args) => globalThis.fetch(...args);
    return doFetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => {
            if (buf && buf.byteLength > 0) {
                biosAssetBuffers.set(url, buf);
            }
            return buf;
        })
        .catch(() => null);
}

/**
 * Pre-compile the v86 WASM core and pre-fetch SeaBIOS + VGABIOS during idle time
 * so clicking Boot starts CPU execution with 0 ms asset/WASM compile latency.
 */
export async function warmupV86Runtime({
    assetsBase = ASSETS_BASE,
    memoryMB = 3072,
} = {}) {
    if (typeof window === "undefined" || typeof fetch !== "function" || typeof WebAssembly?.compile !== "function") {
        return false;
    }
    try {
        const wasmPath = selectWasmPath(memoryMB, { assetsBase });
        await Promise.all([
            ensureCompiledWasmEntry(wasmPath),
            preloadBiosBuffer(`${assetsBase}/seabios.bin`),
            preloadBiosBuffer(`${assetsBase}/vgabios.bin`),
        ]);
        return true;
    } catch {
        return false;
    }
}

function getBrowserStreamingWasmLoader(wasmPath, fallbackPath, { onWasmBuffer, onWasmError } = {}) {
    if (typeof window === "undefined" || typeof fetch !== "function" || typeof WebAssembly?.instantiate !== "function") {
        return undefined;
    }
    return async (imports) => {
        const loadAndInstantiate = async (path) => {
            const { mod, bytes } = await ensureCompiledWasmEntry(path);
            onWasmBuffer?.(bytes.slice(0));
            const instance = await WebAssembly.instantiate(mod, imports);
            return instance.exports;
        };

        try {
            return await loadAndInstantiate(wasmPath);
        } catch (primaryErr) {
            if (fallbackPath && fallbackPath !== wasmPath) {
                try {
                    return await loadAndInstantiate(fallbackPath);
                } catch (fallbackErr) {
                    onWasmError?.(fallbackErr);
                    throw fallbackErr;
                }
            }
            onWasmError?.(primaryErr);
            throw primaryErr;
        }
    };
}

export function validateRelayUrl(raw, pageProtocol = globalThis.location?.protocol || "https:") {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return { ok: false, reason: "Enter a `wss://`, `ws://`, `wisp://`, or `wisps://` relay URL." };
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { ok: false, reason: "Invalid relay URL." };
    }
    const allowed = new Set(["ws:", "wss:", "wisp:", "wisps:"]);
    if (!allowed.has(parsed.protocol)) {
        return { ok: false, reason: "Relay URL must start with `wss://`, `ws://`, `wisp://`, or `wisps://`." };
    }
    if (pageProtocol === "https:" && (parsed.protocol === "ws:" || parsed.protocol === "wisp:")) {
        return {
            ok: false,
            reason: "HTTPS pages block unencrypted `ws://` / `wisp://` sockets — use `wss://` or `wisps://`.",
        };
    }
    return { ok: true, url: parsed.href };
}

/**
 * Pure builder for V86 constructor options — shared by browser app and Node tests.
 */
export function buildV86Options(config, {
    screenContainer,
    assetsBase = ASSETS_BASE,
    mem64Supported,
    useGraphicalText,
    onWasmBuffer,
    onWasmError,
} = {}) {
    const memoryMB = Math.min(16384, Math.max(64, Number(config.memoryMB) || 2048));
    const vgaMB = Math.min(256, Math.max(2, Number(config.vgaMB) || 32));
    const bootEntry = BOOT_ORDERS[config.bootOrder] || BOOT_ORDERS["cdrom-first"];
    const wasmPath = selectWasmPath(memoryMB, { assetsBase, mem64Supported });
    const fallbackWasmPath = memoryMB <= MEM64_THRESHOLD_MB ? `${assetsBase}/v86-fallback.wasm` : null;
    const cpuMode = config.cpuMode || "performance";
    const biosUrl = `${assetsBase}/seabios.bin`;
    const vgaBiosUrl = `${assetsBase}/vgabios.bin`;
    const cachedBios = biosAssetBuffers.get(biosUrl);
    const cachedVgaBios = biosAssetBuffers.get(vgaBiosUrl);

    const options = {
        wasm_path: wasmPath,
        bios: cachedBios ? { buffer: cachedBios.slice(0) } : { url: biosUrl },
        vga_bios: cachedVgaBios ? { buffer: cachedVgaBios.slice(0) } : { url: vgaBiosUrl },
        memory_size: memoryMB * 1024 * 1024,
        vga_memory_size: vgaMB * 1024 * 1024,
        boot_order: bootEntry.value,
        acpi: Boolean(config.acpi ?? true),
        fastboot: config.fastboot !== false,
        disable_jit: cpuMode === "safe" || Boolean(config.disableJit),
        virtio_gpu: Boolean(config.virtioGpu),
        autostart: config.autostart !== false,
    };

    if (config.virtioBalloon) {
        options.virtio_balloon = true;
    }
    if (config.enable9p) {
        options.filesystem = typeof config.filesystem === "object" && config.filesystem
            ? config.filesystem
            : {};
    }
    if (config.enableAudio === false) {
        options.disable_speaker = true;
    }
    const cpuidLevel = Number(config.cpuidLevel) || 0;
    if (cpuidLevel > 0) {
        options.cpuid_level = cpuidLevel;
    }

    const streamingLoader = getBrowserStreamingWasmLoader(wasmPath, fallbackWasmPath, {
        onWasmBuffer,
        onWasmError,
    });
    if (streamingLoader && !config.disableStreamingWasm) {
        options.wasm_fn = streamingLoader;
    }

    if (screenContainer) {
        const graphicalText = useGraphicalText !== undefined
            ? Boolean(useGraphicalText)
            : (config.useGraphicalText !== undefined
                ? Boolean(config.useGraphicalText)
                : typeof OffscreenCanvas !== "undefined");
        options.screen_container = screenContainer;
        options.screen = {
            container: screenContainer,
            use_graphical_text: graphicalText,
        };
    }

    const disks = config.disks || {};
    for (const slot of ["cdrom", "hda", "hdb", "fda", "fdb"]) {
        if (disks[slot]) options[slot] = disks[slot];
    }

    if (config.bzimage) {
        options.bzimage = config.bzimage instanceof ArrayBuffer ? { buffer: config.bzimage } : config.bzimage;
    }
    if (config.multiboot) {
        options.multiboot = config.multiboot instanceof ArrayBuffer ? { buffer: config.multiboot } : config.multiboot;
    }
    if (config.initrd) {
        options.initrd = config.initrd instanceof ArrayBuffer ? { buffer: config.initrd } : config.initrd;
    }
    if (config.initialState) {
        options.initial_state = config.initialState instanceof ArrayBuffer ? { buffer: config.initialState } : config.initialState;
    }

    // Prevent Linux kernel floppy controller probe I/O stalls when no floppy image is mounted.
    if (!disks.fda && !disks.fdb) {
        options.fdc = {
            fda: { drive_type: 0 },
            fdb: { drive_type: 0 },
        };
    }

    if (config.cmdline) options.cmdline = String(config.cmdline);

    const netMode = config.netMode || "none";
    const nicType = config.nicType === "virtio" ? "virtio" : "ne2k";
    if (netMode !== "none") {
        let relayUrl = NETWORK_PRESETS[netMode]?.relayUrl ?? null;
        if (netMode === "custom") {
            const check = validateRelayUrl(config.relayUrl);
            if (!check.ok) throw new Error(check.reason);
            relayUrl = check.url;
        }
        if (relayUrl) {
            const netDev = { type: nicType, relay_url: relayUrl };
            if (nicType === "virtio" && Number(config.mtu) > 0) {
                netDev.mtu = Number(config.mtu);
            }
            options.net_device = netDev;
        }
    }

    return options;
}

/**
 * Wrap `v86`'s `cpu.codegen_finalize` so <= 4,096 B basic blocks keep compiling
 * synchronously via `new WebAssembly.Module` (~20 us) even after > 4,096 B blocks
 * are routed to async `WebAssembly.instantiate`.
 */
export function installSmartSyncJit(cpu, syncByteLimit = 4096) {
    if (!cpu || typeof cpu.codegen_finalize !== "function" || cpu.__smartSyncJitInstalled) {
        return false;
    }
    const origFinalize = cpu.codegen_finalize;
    let syncSmallSupported = true;
    cpu.codegen_finalize = function smartCodegenFinalize(wasmTableIndex, start, stateFlags, ptr, len) {
        if (syncSmallSupported && len > 0 && len <= syncByteLimit) {
            this.jit_sync_compilation = true;
            origFinalize.call(this, wasmTableIndex, start, stateFlags, ptr, len);
            if (!this.jit_sync_compilation) {
                syncSmallSupported = false;
            }
            return;
        }
        const prevSync = this.jit_sync_compilation;
        this.jit_sync_compilation = false;
        try {
            origFinalize.call(this, wasmTableIndex, start, stateFlags, ptr, len);
        } finally {
            this.jit_sync_compilation = prevSync && syncSmallSupported;
        }
    };
    cpu.__smartSyncJitInstalled = true;
    return true;
}

export class VmEngine extends EventTarget {
    constructor({ screenContainer, V86Ctor, assetsBase = ASSETS_BASE } = {}) {
        super();
        this.screenContainer = screenContainer;
        this.V86Ctor = V86Ctor;
        this.assetsBase = assetsBase;
        this.v86 = null;
        this.state = "stopped"; // stopped | starting | running | paused | error
        this.cpuMode = "performance";
        this.ecoPaused = false;
        this.keyboardEnabled = false;
        this.mouseEnabled = false;
        this.activeMemoryMB = 0;
        this.startedAt = 0;
        this.pausedAccumMs = 0;
        this.pauseStartedAt = 0;
        this.metricsTimer = null;
        this.lastInstrCount = 0;
        this.lastSampleAt = 0;
        this.screenSize = { mode: "text", width: 80, height: 25 };
        this.activeDisks = {};
        this.#generation = 0;
        this.#listeners = [];
        this.#onVisibilityChange = () => this.#handleVisibility();
    }

    #generation;
    #listeners;
    #onVisibilityChange;

    get isRunning() {
        return this.state === "running";
    }

    get isActive() {
        return this.state === "running" || this.state === "paused" || this.state === "starting";
    }

    get canSnapshot() {
        return Boolean(this.v86)
            && (this.state === "running" || this.state === "paused")
            && this.activeMemoryMB > 0
            && this.activeMemoryMB <= SNAPSHOT_MAX_RAM_MB;
    }

    setCpuMode(mode) {
        if (!CPU_MODES[mode]) return;
        this.cpuMode = mode;
        this.#handleVisibility();
    }

    setKeyboardEnabled(enabled) {
        this.keyboardEnabled = Boolean(enabled);
        this.v86?.keyboard_set_enabled?.(this.keyboardEnabled);
    }

    setMouseEnabled(enabled) {
        this.mouseEnabled = Boolean(enabled);
        this.v86?.mouse_set_enabled?.(this.mouseEnabled);
    }

    releaseModifiers() {
        if (!this.v86) return;
        this.#withTemporaryKeyboard(() => {
            this.v86.keyboard_send_scancodes?.(MODIFIER_BREAK_CODES);
        });
    }

    async lockMouse(target = this.screenContainer) {
        if (!target || typeof target.requestPointerLock !== "function") {
            throw new Error("Pointer lock is not supported in this browser.");
        }
        try {
            await target.requestPointerLock({ unadjustedMovement: true });
        } catch {
            await target.requestPointerLock();
        }
    }

    #withTemporaryKeyboard(fn) {
        if (!this.v86) return;
        const prev = this.keyboardEnabled;
        if (!prev) this.v86.keyboard_set_enabled?.(true);
        try {
            return fn();
        } finally {
            if (!prev) this.v86.keyboard_set_enabled?.(false);
        }
    }

    async start(config, { startupTimeoutMs = 45_000 } = {}) {
        await this.stop();
        const Ctor = this.V86Ctor || globalThis.V86 || globalThis.window?.V86;
        if (typeof Ctor !== "function") {
            this.#setState("error");
            throw new Error("Emulator runtime (`assets/v86/libv86.js`) is not loaded.");
        }

        const gen = ++this.#generation;
        this.cpuMode = config.cpuMode || "performance";
        this.activeMemoryMB = Number(config.memoryMB) || 2048;
        this.ecoPaused = false;
        this.keyboardEnabled = false;
        this.mouseEnabled = false;
        this.activeDisks = config.managedBuffers || {};
        this.#setState("starting");
        this.#resetScreenDom();

        let pendingWasmBuffer = null;
        let pendingWasmError = null;
        let onAsyncWasmError = null;
        let options;
        try {
            options = buildV86Options(config, {
                screenContainer: this.screenContainer,
                assetsBase: this.assetsBase,
                onWasmBuffer: (buf) => {
                    pendingWasmBuffer = buf;
                    if (this.v86) this.v86.wasm_source = buf;
                },
                onWasmError: (err) => {
                    pendingWasmError = err;
                    onAsyncWasmError?.(err);
                },
            });
        } catch (error) {
            this.#setState("error");
            throw error;
        }

        const v86 = new Ctor(options);
        this.v86 = v86;
        if (pendingWasmBuffer) v86.wasm_source = pendingWasmBuffer;
        // Start with host input isolated until the user clicks the display.
        v86.keyboard_set_enabled?.(false);
        v86.mouse_set_enabled?.(false);

        if (typeof document !== "undefined") {
            document.addEventListener("visibilitychange", this.#onVisibilityChange);
        }

        return await new Promise((resolve, reject) => {
            let settled = false;
            const timer = startupTimeoutMs > 0
                ? setTimeout(() => {
                    if (settled || gen !== this.#generation) return;
                    settled = true;
                    this.#setState("error");
                    reject(new Error("Emulator did not initialize in time."));
                }, startupTimeoutMs)
                : 0;

            const finish = (err) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                if (err) this.#setState("error");
                err ? reject(err) : resolve(v86);
            };

            onAsyncWasmError = (err) => {
                if (gen !== this.#generation) return;
                finish(err);
            };
            if (pendingWasmError) {
                finish(pendingWasmError);
                return;
            }

            this.#wireEvents(v86, gen, options, finish);
        });
    }

    #wireEvents(v86, gen, options, onInitSettled) {
        let firstOutputEmitted = false;
        const markFirstOutput = (via) => {
            if (firstOutputEmitted) return;
            firstOutputEmitted = true;
            this.#stopOutputProbe();
            this.#emit("first-output", { via });
        };

        const on = (event, fn) => {
            const guarded = (...args) => {
                if (gen !== this.#generation || this.v86 !== v86) return;
                fn(...args);
            };
            v86.add_listener(event, guarded);
            this.#listeners.push([v86, event, guarded]);
        };

        on("emulator-loaded", () => {
            this.#installEmulatorAccelerators(v86, options);
            this.#emit("loaded", {});
        });

        on("emulator-ready", () => {
            this.#installEmulatorAccelerators(v86, options);
            this.startedAt = performance.now();
            this.pausedAccumMs = 0;
            this.pauseStartedAt = 0;
            this.lastInstrCount = v86.get_instruction_counter?.() || 0;
            this.lastSampleAt = performance.now();
            // Re-apply input isolation now that KeyboardAdapter & MouseAdapter exist.
            v86.keyboard_set_enabled?.(this.keyboardEnabled);
            v86.mouse_set_enabled?.(this.mouseEnabled);
            // Note: libv86 fires "emulator-ready" inside v86.init() two lines before
            // `autostart && v86.run()`, so only enter "paused" if autostart is false.
            this.#setState(options?.autostart === false ? "paused" : "running");
            this.#startMetrics();
            this.#startOutputProbe(markFirstOutput);
            this.#emit("ready", {});
            onInitSettled?.(null);
        });

        on("emulator-stopped", () => {
            if (this.state === "running" && !this.#snapshotInProgress) {
                this.#setState("paused");
            }
        });

        on("emulator-started", () => {
            if (this.state === "paused" && !this.#snapshotInProgress) {
                this.#setState("running");
            }
        });

        on("download-progress", (e) => {
            this.#emit("progress", {
                fileName: e?.file_name || "",
                loaded: e?.loaded || 0,
                total: e?.total || 0,
                lengthComputable: Boolean(e?.lengthComputable),
            });
        });

        on("download-error", (e) => {
            const message = `Failed to fetch ${e?.file_name || "emulator resource"}` +
                (e?.request?.status ? ` (HTTP ${e.request.status})` : "");
            this.#setState("error");
            this.#emit("error", {
                fileName: e?.file_name || "",
                status: e?.request?.status || 0,
                message,
            });
            onInitSettled?.(new Error(message));
        });

        on("screen-set-size", (data) => {
            const [width, height, bpp] = data || [];
            this.screenSize = {
                mode: bpp ? "graphical" : "text",
                width: width || 0,
                height: height || 0,
                bpp: bpp || 0,
            };
            if (bpp > 0 && width > 0 && height > 0) {
                markFirstOutput("graphical");
            }
            this.#emit("screen-resize", { ...this.screenSize });
        });

        on("serial0-output-byte", (byte) => {
            markFirstOutput("serial");
            this.#emit("serial", { byte, char: String.fromCharCode(byte) });
        });

        let rxBytes = 0;
        let txBytes = 0;
        on("eth-receive-end", (args) => { rxBytes += Number(args?.[0]) || 0; this.#netTotals = { rxBytes, txBytes }; });
        on("eth-transmit-end", (args) => { txBytes += Number(args?.[0]) || 0; this.#netTotals = { rxBytes, txBytes }; });
        this.#netTotals = { rxBytes: 0, txBytes: 0 };

        let ideReadBytes = 0;
        let ideWriteBytes = 0;
        on("ide-read-end", (args) => { ideReadBytes += Number(args?.[1]) || 0; this.#ideTotals = { readBytes: ideReadBytes, writeBytes: ideWriteBytes }; });
        on("ide-write-end", (args) => { ideWriteBytes += Number(args?.[1]) || 0; this.#ideTotals = { readBytes: ideReadBytes, writeBytes: ideWriteBytes }; });
        this.#ideTotals = { readBytes: 0, writeBytes: 0 };

        let fs9pReadBytes = 0;
        let fs9pWriteBytes = 0;
        on("9p-attach", () => { this.#emit("9p-attached", {}); });
        on("9p-read-end", (args) => { fs9pReadBytes += Number(args?.[1]) || 0; this.#fs9pTotals = { readBytes: fs9pReadBytes, writeBytes: fs9pWriteBytes }; });
        on("9p-write-end", (args) => { fs9pWriteBytes += Number(args?.[1]) || 0; this.#fs9pTotals = { readBytes: fs9pReadBytes, writeBytes: fs9pWriteBytes }; });
        this.#fs9pTotals = { readBytes: 0, writeBytes: 0 };
    }

    #netTotals = { rxBytes: 0, txBytes: 0 };
    #ideTotals = { readBytes: 0, writeBytes: 0 };
    #fs9pTotals = { readBytes: 0, writeBytes: 0 };
    #snapshotInProgress = false;
    #outputProbeTimer = null;
    #tickChannel = null;

    /**
     * Pre-compile the v86 WASM core and pre-fetch SeaBIOS + VGABIOS during idle time.
     */
    warmup(memoryMB = 3072) {
        return warmupV86Runtime({ assetsBase: this.assetsBase, memoryMB });
    }

    /**
     * Resume guest WebAudio context on user gesture (required by browser autoplay policy)
     * and support instant live mute/unmute without restarting the VM.
     */
    resumeAudio() {
        try {
            const ctx = this.v86?.speaker_adapter?.audio_context;
            if (ctx && ctx.state === "suspended" && !this.audioMuted) {
                ctx.resume?.().catch?.(() => {});
            }
        } catch {
            /* audio optional */
        }
    }

    setAudioMuted(muted) {
        this.audioMuted = Boolean(muted);
        try {
            const ctx = this.v86?.speaker_adapter?.audio_context;
            if (!ctx) return;
            if (this.audioMuted && ctx.state === "running") {
                ctx.suspend?.().catch?.(() => {});
            } else if (!this.audioMuted && ctx.state === "suspended") {
                ctx.resume?.().catch?.(() => {});
            }
        } catch {
            /* audio optional */
        }
    }

    /**
     * Install two zero-regression runtime accelerators on `v86`:
     * 1. Smart <= 4 KB Sync WASM JIT Keeper: Chrome allows synchronous main-thread
     *    `new WebAssembly.Module(bytes)` up to 4,096 B, whereas stock `libv86.js`
     *    permanently disables `jit_sync_compilation` on the very first > 4 KB block,
     *    forcing ~85% of subsequent <= 4 KB basic blocks onto slow async Promises.
     * 2. Browser `MessageChannel` Zero-Delay Scheduler: eliminates cross-thread
     *    Web Worker postMessage hops between CPU slices while preserving microtask
     *    resolution boundaries after every `main_loop()`.
     */
    #installEmulatorAccelerators(v86, options) {
        const inner = v86?.v86;
        const cpu = inner?.cpu;
        const isBrowserRuntime = typeof window !== "undefined"
            && !(typeof process !== "undefined" && process?.versions?.node);

        if (isBrowserRuntime && !options?.disable_jit) {
            installSmartSyncJit(cpu, 4096);
        }

        if (
            inner
            && isBrowserRuntime
            && typeof MessageChannel === "function"
            && typeof inner.do_tick === "function"
            && typeof inner.yield === "function"
            && !inner.__fastChannelInstalled
        ) {
            this.#closeTickChannel();
            const channel = new MessageChannel();
            channel.port1.unref?.();
            channel.port2.unref?.();
            channel.port1.onmessage = (ev) => {
                if (this.v86 === v86 && inner.running && !inner.stopped) {
                    inner.do_tick(ev.data);
                }
            };
            const origYield = inner.yield.bind(inner);
            inner.yield = (delay, tickCounter) => {
                if (delay < 1 && this.#tickChannel === channel) {
                    channel.port2.postMessage(tickCounter);
                } else {
                    origYield(delay, tickCounter);
                }
            };
            inner.__fastChannelInstalled = true;
            this.#tickChannel = channel;
        }
    }

    #closeTickChannel() {
        if (this.#tickChannel) {
            try { this.#tickChannel.port1.onmessage = null; } catch { /* ignore */ }
            try { this.#tickChannel.port1.close(); } catch { /* ignore */ }
            try { this.#tickChannel.port2.close(); } catch { /* ignore */ }
            this.#tickChannel = null;
        }
    }

    getTextScreen() {
        try {
            return this.v86?.screen_adapter?.get_text_screen?.() || [];
        } catch {
            return [];
        }
    }

    #startOutputProbe(markFirstOutput) {
        this.#stopOutputProbe();
        this.#outputProbeTimer = setInterval(() => {
            if (!this.v86) return;
            const rows = this.getTextScreen();
            if (rows.some((line) => line && line.trim().length > 0)) {
                markFirstOutput("vga-text");
            }
        }, 50);
    }

    #stopOutputProbe() {
        if (this.#outputProbeTimer) {
            clearInterval(this.#outputProbeTimer);
            this.#outputProbeTimer = null;
        }
    }

    #handleVisibility() {
        if (!this.v86 || typeof document === "undefined") return;
        if (this.cpuMode === "eco" && document.hidden && this.state === "running") {
            this.ecoPaused = true;
            this.pause().catch(() => {});
            this.#emit("eco-change", { paused: true });
        } else if (this.ecoPaused && (!document.hidden || this.cpuMode !== "eco") && this.state === "paused") {
            this.ecoPaused = false;
            this.resume().catch(() => {});
            this.#emit("eco-change", { paused: false });
        }
    }

    async pause() {
        if (!this.v86 || this.state !== "running") return;
        await this.v86.stop();
        await this.activeDisks.hda?.flush?.();
        this.pauseStartedAt = performance.now();
        this.#setState("paused");
    }

    async resume() {
        if (!this.v86 || this.state !== "paused") return;
        this.ecoPaused = false;
        await this.v86.run();
        if (this.pauseStartedAt) {
            this.pausedAccumMs += performance.now() - this.pauseStartedAt;
            this.pauseStartedAt = 0;
        }
        this.lastInstrCount = this.v86.get_instruction_counter?.() || 0;
        this.lastSampleAt = performance.now();
        this.#setState("running");
    }

    restart() {
        if (!this.v86) return;
        this.v86.restart();
        this.#emit("restarted", {});
    }

    sendCtrlAltDel() {
        this.#withTemporaryKeyboard(() => {
            this.v86?.keyboard_send_scancodes?.([0x1d, 0x38, 0xe0, 0x53, 0xe0, 0xd3, 0xb8, 0x9d]);
        });
    }

    sendEnter() {
        this.#withTemporaryKeyboard(() => {
            this.v86?.keyboard_send_scancodes?.([0x1c, 0x9c]);
        });
    }

    sendEscape() {
        this.#withTemporaryKeyboard(() => {
            this.v86?.keyboard_send_scancodes?.([0x01, 0x81]);
        });
    }

    async sendText(text) {
        if (!this.v86) throw new Error("Machine is not running.");
        if (this.state !== "running") throw new Error("Resume the machine before sending text.");
        const str = String(text || "");
        if (!str) return;
        if (str.length > 5000) throw new Error("Text snippet must be 5,000 characters or fewer.");
        if (/[^\x09\x0a\x0d\x20-\x7e]/.test(str)) {
            throw new Error("Only printable US-ASCII characters can be typed via PS/2 keyboard scancodes.");
        }
        const normalized = str.replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
        const prev = this.keyboardEnabled;
        if (!prev) this.v86.keyboard_set_enabled?.(true);
        try {
            await this.v86.keyboard_send_text?.(normalized);
        } finally {
            if (!prev) this.v86.keyboard_set_enabled?.(false);
        }
    }

    sendSerial(text) {
        if (!this.v86 || !text) return;
        this.v86.serial0_send(text);
    }

    async createSharedFile(filePath, bytes) {
        if (!this.v86 || typeof this.v86.create_file !== "function") {
            throw new Error("Start the VM with VirtIO-9P Shared Folder enabled first.");
        }
        const clean = `/${String(filePath || "").replace(/^\/+/, "")}`;
        const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        await this.v86.create_file(clean, payload);
        return clean;
    }

    async readSharedFile(filePath) {
        if (!this.v86 || typeof this.v86.read_file !== "function") {
            throw new Error("Start the VM with VirtIO-9P Shared Folder enabled first.");
        }
        const clean = `/${String(filePath || "").replace(/^\/+/, "")}`;
        return await this.v86.read_file(clean);
    }

    async captureScreenshotBlob() {
        const canvas = this.screenContainer?.querySelector?.("canvas");
        if (!canvas || typeof canvas.toBlob !== "function" || !canvas.width || !canvas.height) {
            throw new Error("Graphical display canvas is not active yet.");
        }
        return await new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error("Failed to encode display screenshot."));
            }, "image/png");
        });
    }

    jitCacheSizeBytes() {
        try {
            return Number(this.v86?.v86?.cpu?.wm?.exports?.jit_get_cache_size?.()) || 0;
        } catch {
            return 0;
        }
    }

    async saveState() {
        if (!this.v86) throw new Error("Machine is not running.");
        if (this.activeMemoryMB > SNAPSHOT_MAX_RAM_MB) {
            throw new Error(
                `Live snapshots support up to ${SNAPSHOT_MAX_RAM_MB} MB RAM (current: ${this.activeMemoryMB} MB Overdrive mem64). ` +
                `Set Guest RAM to 3072 MB or less to save/resume VM states.`,
            );
        }
        const wasRunning = this.state === "running";
        this.#snapshotInProgress = true;
        try {
            if (wasRunning) await this.v86.stop();
            await this.activeDisks.hda?.flush?.();
            return await this.v86.save_state();
        } finally {
            if (wasRunning && this.v86) await this.v86.run();
            this.#snapshotInProgress = false;
        }
    }

    async restoreState(buffer) {
        if (!this.v86) throw new Error("Boot a VM profile first so hardware matches the snapshot.");
        const wasRunning = this.state === "running";
        this.#snapshotInProgress = true;
        try {
            if (wasRunning) await this.v86.stop();
            await this.v86.restore_state(buffer);
        } finally {
            if (wasRunning && this.v86) await this.v86.run();
            this.#snapshotInProgress = false;
        }
    }

    async stop() {
        this.#generation++;
        this.#stopMetrics();
        this.#stopOutputProbe();
        this.#closeTickChannel();
        if (typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", this.#onVisibilityChange);
        }
        await this.activeDisks.hda?.flush?.().catch(() => {});
        this.activeDisks.cdrom?.destroy?.();
        this.activeDisks = {};
        this.keyboardEnabled = false;
        this.mouseEnabled = false;

        for (const [inst, event, fn] of this.#listeners.splice(0)) {
            try { inst.remove_listener?.(event, fn); } catch { /* ignore */ }
        }
        if (this.v86) {
            const inst = this.v86;
            this.v86 = null;
            try { await inst.destroy(); } catch { /* ignore */ }
        }
        this.#resetScreenDom();
        this.screenSize = { mode: "text", width: 80, height: 25 };
        this.activeMemoryMB = 0;
        this.ecoPaused = false;
        if (this.state !== "stopped") this.#setState("stopped");
    }

    uptimeSeconds() {
        if (!this.startedAt || this.state === "stopped") return 0;
        const pausedNow = this.pauseStartedAt ? performance.now() - this.pauseStartedAt : 0;
        return Math.max(0, (performance.now() - this.startedAt - this.pausedAccumMs - pausedNow) / 1000);
    }

    #resetScreenDom() {
        if (!this.screenContainer) return;
        const textDiv = this.screenContainer.querySelector?.(".screen-text");
        const canvas = this.screenContainer.querySelector?.("canvas");
        if (textDiv) {
            textDiv.textContent = "";
            textDiv.removeAttribute("style");
        }
        if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
            canvas.removeAttribute("style");
            canvas.style.display = "none";
        }
    }

    #startMetrics() {
        this.#stopMetrics();
        this.metricsTimer = setInterval(() => {
            if (!this.v86) return;
            const now = performance.now();
            const count = this.v86.get_instruction_counter?.() || 0;
            const dt = (now - this.lastSampleAt) / 1000;
            const delta = Math.max(0, count - this.lastInstrCount);
            const mips = this.state === "running" && dt > 0 ? delta / dt / 1_000_000 : 0;
            this.lastInstrCount = count;
            this.lastSampleAt = now;
            this.#emit("metrics", {
                mips,
                instructions: count,
                jitBytes: this.jitCacheSizeBytes(),
                uptime: this.uptimeSeconds(),
                net: { ...this.#netTotals },
                ide: { ...this.#ideTotals },
                fs9p: { ...this.#fs9pTotals },
                ecoPaused: this.ecoPaused,
            });
        }, 1000);
    }

    #stopMetrics() {
        if (this.metricsTimer) {
            clearInterval(this.metricsTimer);
            this.metricsTimer = null;
        }
    }

    #setState(next) {
        this.state = next;
        this.#emit("state", { state: next, ecoPaused: this.ecoPaused });
    }

    #emit(name, detail) {
        this.dispatchEvent(new CustomEvent(name, { detail }));
    }
}
