/* Standalone ISO tester. VmEngine and ScreenInput are bundled at build time. */
(() => {
    const $ = (id) => document.getElementById(id);
    const embedded = EMBEDDED_ASSETS;
    const bytes = (base64) => {
        const binary = atob(base64), out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
        return out.buffer;
    };
    let input, busy = false, timer, lastCounter = 0, lastTime = 0, compiled, fitPending = false;
    function fitScreen() {
        if (fitPending) return;
        fitPending = true;
        requestAnimationFrame(() => {
            fitPending = false;
            const container = $("screen_container"), canvas = container.querySelector("canvas"), text = container.querySelector(".screen-text");
            const child = canvas.offsetWidth ? canvas : text;
            const width = child.offsetWidth, height = child.offsetHeight, viewport = $("viewport");
            if (!width || !height || !viewport.clientWidth || !viewport.clientHeight) return;
            const scale = Math.min(1, viewport.clientWidth / width, viewport.clientHeight / height);
            container.style.transform = `scale(${scale})`;
            $("screen-stage").style.width = `${width * scale}px`;
            $("screen-stage").style.height = `${height * scale}px`;
        });
    }
    const statusNames = { idle: "Ready", loading: "Starting emulator…", ready: "Emulator ready", running: "Running", paused: "Paused", error: "Error", stopped: "Stopped" };
    const message = (text, error = false) => { $("message").textContent = text; $("message").classList.toggle("error", error); };
    const controls = () => {
        const attached = engine.isAttached;
        const usable = attached && ["running", "paused"].includes(engine.state) && !busy;
        $("boot").disabled = attached || busy;
        $("iso").disabled = attached || busy;
        $("memory").disabled = attached || busy;
        $("pause").disabled = !usable;
        $("pause").textContent = engine.isRunning ? "Pause" : "Resume";
        $("restart").disabled = !usable;
        $("power").disabled = !attached || busy;
        $("grab").disabled = !engine.isRunning || busy;
    };
    const engine = new VmEngine({ container: $("screen_container"), hooks: {
        onState(state, detail) {
            $("status").textContent = statusNames[state] || state;
            if (state !== "running") input?.release();
            if (state === "error") message(detail?.message || "Emulator error", true);
            controls();
        },
        onLog(text, level) { if (level === "error") message(text, true); },
        onScreenSize: fitScreen,
    }});
    input = new ScreenInput({ engine, viewport: $("viewport"), document, window,
        onChange({ captured, locked }) {
            $("input-status").textContent = locked ? "Mouse captured · Esc releases" : captured ? "Controls connected · Ctrl+Alt+G releases" : "Controls released";
            $("release").disabled = !captured;
        },
        onFullscreen: () => toggleFullscreen(),
    });
    async function toggleFullscreen() {
        try { if (document.fullscreenElement) await document.exitFullscreen(); else await $("viewport").requestFullscreen(); }
        catch { message("Fullscreen is unavailable in this browser.", true); }
    }
    async function compileCore() {
        if (compiled) return compiled;
        try { compiled = await WebAssembly.compile(bytes(embedded.wasm)); }
        catch { compiled = await WebAssembly.compile(bytes(embedded.fallback)); }
        return compiled;
    }
    $("boot").addEventListener("click", async () => {
        const file = $("iso").files[0];
        if (!file) { message("Choose a 32-bit x86 ISO first.", true); return; }
        busy = true; controls();
        try {
            message("Preparing the emulator. Large desktop ISOs can take many minutes to boot.");
            const module = await compileCore();
            await engine.boot({ image: { buffer: file, async: true }, device: "cdrom", memoryMB: Number($("memory").value), vgaMB: 8,
                bootOrder: 0x213, network: false, sound: false, acpi: false, disableJit: false, instantBoot: true,
                bios: { buffer: bytes(embedded.bios) }, vgaBios: { buffer: bytes(embedded.vgaBios) },
                wasmFn: async (imports) => (await WebAssembly.instantiate(module, imports)).exports });
            lastCounter = engine.instructionCounter(); lastTime = performance.now();
            clearInterval(timer);
            timer = setInterval(() => {
                if (!engine.isRunning || document.hidden) return;
                const now = performance.now(), count = engine.instructionCounter();
                const rate = ((count - lastCounter) >>> 0) / ((now - lastTime) / 1000) / 1e6;
                $("mips").textContent = `≈ ${rate.toFixed(0)} MIPS`;
                lastCounter = count; lastTime = now;
            }, 2000);
            message("ISO attached. Click the screen to control it. The first boot may take several minutes.");
        } catch (error) {
            message(`Could not start: ${describeError(error)}`, true);
            await engine.destroy();
        } finally { busy = false; controls(); }
    });
    $("pause").addEventListener("click", async () => {
        try { if (engine.isRunning) await engine.pause(); else { await engine.run(); lastCounter = engine.instructionCounter(); lastTime = performance.now(); } }
        catch (error) { message(describeError(error), true); }
    });
    $("restart").addEventListener("click", async () => { if (confirm("Restart the guest? Unsaved work may be lost.")) await engine.reset(); });
    $("power").addEventListener("click", async () => {
        if (!confirm("Power off? Unsaved guest work will be lost.")) return;
        input.release(); clearInterval(timer); await engine.destroy(); $("mips").textContent = "— MIPS";
        message("Powered off. Choose an ISO to start again.");
    });
    $("grab").addEventListener("click", async () => { try { await input.grabMouse(); } catch (error) { message(describeError(error), true); } });
    $("release").addEventListener("click", () => input.release());
    $("fullscreen").addEventListener("click", toggleFullscreen);
    window.addEventListener("resize", fitScreen);
    document.addEventListener("fullscreenchange", fitScreen);
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(fitScreen).observe($("viewport"));
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { lastCounter = engine.instructionCounter(); lastTime = performance.now(); } });
    window.addEventListener("beforeunload", (event) => { if (engine.isAttached) { event.preventDefault(); event.returnValue = ""; } });
    controls();
})();
