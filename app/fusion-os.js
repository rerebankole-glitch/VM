/**
 * FusionOS 1.0 — Custom Hybrid Operating System combining:
 *   - macOS: Translucent Top Menu Bar, Floating Glass Dock, Red/Yellow/Green Traffic Lights
 *   - Windows 11: Centered Glass Start Menu, Live Search, Aero Left/Right Window Snap, Explorer & Task Manager
 *   - Linux: Real x86_64 Bash Execution (`/api/exec` on Render/Codespaces) + Persistent VFS + Supabase Save Vault
 */

import { NOVNC_VAULT_URL } from "./novnc.js";
import { escapeHtml, fmtBytes } from "./util.js";

const FUSION_LOCAL_KEY = "antix-webvm:fusion-os-state:v1";

export const FUSION_WALLPAPERS = [
    {
        id: "aurora",
        name: "Fusion Aurora",
        css: "radial-gradient(120% 90% at 15% 15%, rgba(56, 189, 248, 0.42), transparent 55%), radial-gradient(100% 90% at 85% 20%, rgba(168, 85, 247, 0.38), transparent 55%), radial-gradient(90% 90% at 50% 95%, rgba(16, 185, 129, 0.30), transparent 60%), linear-gradient(145deg, #050814 0%, #0b1224 52%, #090d1a 100%)",
    },
    {
        id: "sequoia",
        name: "macOS Sequoia Dark",
        css: "radial-gradient(110% 85% at 25% 80%, rgba(249, 115, 22, 0.34), transparent 55%), radial-gradient(100% 90% at 80% 18%, rgba(59, 130, 246, 0.42), transparent 58%), linear-gradient(160deg, #070b19 0%, #131c38 55%, #090d16 100%)",
    },
    {
        id: "win11",
        name: "Windows 11 Bloom",
        css: "radial-gradient(75% 75% at 50% 48%, rgba(37, 99, 235, 0.52), rgba(14, 165, 233, 0.18) 48%, transparent 72%), radial-gradient(60% 60% at 62% 38%, rgba(99, 102, 241, 0.42), transparent 65%), linear-gradient(180deg, #04091a 0%, #091530 100%)",
    },
    {
        id: "matrix",
        name: "Linux Cyber Matrix",
        css: "radial-gradient(100% 85% at 50% 15%, rgba(16, 185, 129, 0.35), transparent 60%), radial-gradient(85% 85% at 15% 85%, rgba(6, 182, 212, 0.25), transparent 55%), linear-gradient(155deg, #030a08 0%, #071713 55%, #04090c 100%)",
    },
];

const DEFAULT_VFS = {
    "/Desktop/Welcome-to-FusionOS.md": `# Welcome to FusionOS 1.0 (Windows + macOS + Linux)

FusionOS blends the best of all three desktop worlds in one personal OS:
- **macOS:** Top Menu Bar, Traffic-Light Controls & Floating Glass Dock
- **Windows 11:** Start Menu (\`❖\`), Live Search & Left/Right Aero Window Snap (\`◧\` / \`◨\`)
- **Linux:** Real x86_64 Bash execution on your Cloud VM + Code Studio + Task Manager

Click **Save VM** in the top bar anytime to save your files & desktop to your private Supabase Vault!
`,
    "/Workspace/hello_fusion.py": `import platform, os, datetime

print("❖ FusionOS Python Runtime")
print("Kernel :", platform.system(), platform.release(), platform.machine())
print("CPU    :", os.cpu_count(), "cores")
print("Time   :", datetime.datetime.now().isoformat())
`,
    "/Workspace/sysinfo.sh": `#!/usr/bin/env bash
echo "=== FusionOS Hybrid Linux Kernel ==="
uname -a
echo ""
free -h 2>/dev/null || true
df -h / 2>/dev/null || true
`,
    "/Documents/notes.txt": "Personal Private Workstation — Owner Locked via Supabase PBKDF2 + HMAC.\n",
};

const APPS = [
    { id: "terminal", name: "Linux Terminal", short: "Terminal", icon: "❯_", accent: "#10b981", desc: "Real x86_64 Bash + neofetch" },
    { id: "files", name: "Fusion Files", short: "Files", icon: "📁", accent: "#38bdf8", desc: "Explorer + Finder Hybrid" },
    { id: "code", name: "Code Studio", short: "Code", icon: "⟨/⟩", accent: "#a855f7", desc: "Edit & Run Python / Bash / JS" },
    { id: "monitor", name: "Task Manager", short: "Monitor", icon: "📊", accent: "#f59e0b", desc: "Live CPU, RAM & Processes" },
    { id: "x11", name: "Linux X11 GUI", short: "X11 Desktop", icon: "🖥️", accent: "#06b6d4", desc: "Switch to Full noVNC X11" },
    { id: "settings", name: "System Settings", short: "Settings", icon: "⚙️", accent: "#ec4899", desc: "Wallpapers, Dock & Layout" },
];

function gpuLabel(hostInfo) {
    const g = hostInfo?.gpu;
    if (g?.ok && g.renderer) return g.renderer;
    if (hostInfo?.online) return g?.probing ? "Mesa llvmpipe · probing…" : "Mesa llvmpipe (software)";
    return "Bochs SVGA · WebVM Emulator";
}

function gpuSub(hostInfo) {
    const g = hostInfo?.gpu;
    if (g?.ok) {
        const fps = g.fps != null ? ` · glxgears ${g.fps} FPS` : "";
        const cores = g.cores ? ` on ${g.cores} CPU cores` : "";
        return `GPU hardware emulated on CPU${cores}${fps}`;
    }
    if (hostInfo?.online) return "OpenGL software GPU (Mesa llvmpipe)";
    return "256 MB VRAM · up to 2560×1600";
}

function buildNeofetch(hostInfo) {
    const cpu = hostInfo?.cpuModel
        ? `${hostInfo.cpuModel} (${hostInfo.cpus || 8} cores)`
        : "Hybrid x86_64 Cloud + WebAssembly Engine";
    const ram = hostInfo?.ramTotalMB
        ? `${hostInfo.ramUsedMB || 512} MiB / ${hostInfo.ramTotalMB} MiB`
        : "16384 MiB Unified Memory";
    const mode = hostInfo?.online ? "Connected (Live Linux x86_64)" : "Local Hybrid Shell";
    return [
        "        ▄▄▄▄▄▄▄▄▄▄▄▄▄          owner@fusion-os",
        "     ▄▀▀   ❖      🐧 ▀▀▄       ---------------------------",
        "    █   F U S I O N O S  █      OS: FusionOS 1.0 (Win11 + macOS + Linux)",
        "    █   ───────────────  █      Kernel: Linux x86_64 + Fusion Compositor",
        "     ▀▄▄  Win · Mac · Lx ▄▀     Shell: bash 5.2 (Cloud Bridge)",
        "        ▀▀▀▀▀▀▀▀▀▀▀▀▀          DE: AquaMenu + Win11 Snap + Dock",
        `                               CPU: ${cpu}`,
        `                               Memory: ${ram}`,
        `                               GPU: ${gpuLabel(hostInfo)}`,
        `                               Backend: ${mode}`,
    ].join("\n");
}

export class FusionOsEngine extends EventTarget {
    constructor({
        container = null,
        fetchImpl = globalThis.fetch,
        storage = globalThis.localStorage,
        onLaunchX11 = null,
        onLockRequest = null,
        onSaveRequest = null,
    } = {}) {
        super();
        this.stageEl = container;
        this.fetchImpl = (...args) => fetchImpl(...args);
        this.storage = storage;
        this.onLaunchX11 = onLaunchX11;
        this.onLockRequest = onLockRequest;
        this.onSaveRequest = onSaveRequest;

        this.state = "stopped"; // stopped | running
        this.startedAt = 0;
        this.cloudEndpoint = null;
        this.ownerToken = "";
        this.saveKey = "";

        this.wallpaperId = "aurora";
        this.controlsSide = "mac"; // mac | win
        this.vfs = { ...DEFAULT_VFS };
        this.cwd = "/Workspace";
        this.remoteCwd = "/home/demo/Workspace";
        this.activeEditorFile = "/Workspace/hello_fusion.py";
        this.activeExplorerDir = "/Workspace";
        this.hostTelemetry = { online: false, cpus: 8, cpuModel: "AMD EPYC 7R13", ramTotalMB: 16384, ramUsedMB: 920, diskTotalGB: 69 };

        this.windows = new Map();
        this.nextZ = 20;
        this.focusedAppId = "terminal";
        this.startMenuOpen = false;
        this.termHistory = [];
        this.termHistoryIdx = -1;

        this.#clockTimer = null;
        this.#telemetryTimer = null;
        this.#loadLocalState();
    }

    #clockTimer = null;
    #telemetryTimer = null;

    get isActive() {
        return this.state === "running";
    }

    get isRunning() {
        return this.state === "running";
    }

    uptimeSeconds() {
        if (!this.startedAt || this.state !== "running") return 0;
        return Math.max(0, (performance.now() - this.startedAt) / 1000);
    }

    #loadLocalState() {
        try {
            const raw = this.storage?.getItem?.(FUSION_LOCAL_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed?.vfs && typeof parsed.vfs === "object") {
                this.vfs = { ...DEFAULT_VFS, ...parsed.vfs };
            }
            if (parsed?.wallpaperId) this.wallpaperId = parsed.wallpaperId;
            if (parsed?.controlsSide) this.controlsSide = parsed.controlsSide;
        } catch {
            /* ignore */
        }
    }

    #persistLocalState() {
        try {
            this.storage?.setItem?.(
                FUSION_LOCAL_KEY,
                JSON.stringify({
                    wallpaperId: this.wallpaperId,
                    controlsSide: this.controlsSide,
                    vfs: this.vfs,
                    savedAt: new Date().toISOString(),
                }),
            );
        } catch {
            /* ignore */
        }
    }

    async start({
        cloudEndpoint = null,
        ownerToken = "",
        saveKey = "",
        autoRestore = true,
    } = {}) {
        this.cloudEndpoint = cloudEndpoint?.ok ? cloudEndpoint : null;
        this.ownerToken = ownerToken || "";
        this.saveKey = saveKey || "";
        this.startedAt = performance.now();
        this.state = "running";
        this.#emit("state", { state: "running" });

        if (autoRestore && this.saveKey) {
            await this.restoreFromVault().catch(() => {});
        }

        if (this.stageEl) {
            this.stageEl.hidden = false;
            this.#renderDesktopShell();
        }

        this.openApp("terminal", { x: 44, y: 52, w: 600, h: 390 });
        this.openApp("files", { x: 668, y: 52, w: 500, h: 390 });

        this.#startLoops();
        this.#probeCloudBackend().catch(() => {});
        this.#emit("first-output", { via: "fusion-os", bootMs: Math.round(performance.now() - this.startedAt) });
        return { ok: true };
    }

    async stop() {
        this.#stopLoops();
        this.#persistLocalState();
        this.windows.clear();
        this.startMenuOpen = false;
        if (this.stageEl) {
            this.stageEl.hidden = true;
            this.stageEl.innerHTML = "";
        }
        if (this.state !== "stopped") {
            this.state = "stopped";
            this.#emit("state", { state: "stopped" });
        }
    }

    async saveToVault() {
        this.#persistLocalState();
        const payload = JSON.stringify({
            version: 1,
            wallpaperId: this.wallpaperId,
            controlsSide: this.controlsSide,
            vfs: this.vfs,
            savedAt: new Date().toISOString(),
        });
        if (!this.saveKey) {
            return { ok: true, sizeBytes: payload.length, localOnly: true };
        }
        const headers = {
            "Content-Type": "application/json",
            "X-Save-Key": this.saveKey,
        };
        if (this.ownerToken) headers["X-Owner-Token"] = this.ownerToken;
        const res = await this.fetchImpl(`${NOVNC_VAULT_URL}/fusion-save`, {
            method: "POST",
            headers,
            body: payload,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
            throw new Error(data?.error || `FusionOS cloud save failed (${res.status})`);
        }
        return { ok: true, sizeBytes: data.sizeBytes || payload.length, updatedAt: data.updatedAt };
    }

    async restoreFromVault() {
        if (!this.saveKey) return false;
        const headers = { "X-Save-Key": this.saveKey };
        if (this.ownerToken) headers["X-Owner-Token"] = this.ownerToken;
        const res = await this.fetchImpl(`${NOVNC_VAULT_URL}/fusion-load`, {
            method: "GET",
            headers,
            cache: "no-store",
        });
        if (!res.ok) return false;
        const data = await res.json().catch(() => null);
        if (data?.exists && data.state) {
            if (data.state.vfs) this.vfs = { ...DEFAULT_VFS, ...data.state.vfs };
            if (data.state.wallpaperId) this.wallpaperId = data.state.wallpaperId;
            if (data.state.controlsSide) this.controlsSide = data.state.controlsSide;
            this.#persistLocalState();
            return true;
        }
        return false;
    }

    async #probeCloudBackend() {
        if (!this.cloudEndpoint?.ok) {
            this.hostTelemetry.online = false;
            this.#updateMenuBarStatus();
            return;
        }
        try {
            const res = await this.fetchImpl(
                `${this.cloudEndpoint.httpBase}/api/health${this.cloudEndpoint.apiQuery || ""}`,
                { cache: "no-store" },
            );
            if (res.ok) {
                const info = await res.json().catch(() => null);
                if (info?.ok) {
                    this.hostTelemetry = {
                        online: true,
                        cpus: info.cpus || info.cpuCores || 8,
                        cpuModel: info.cpuModel || "x86_64 Cloud Server",
                        ramTotalMB: info.ramTotalMB || 16384,
                        ramUsedMB: info.ramUsedMB || 768,
                        diskTotalGB: info.diskTotalGB || 64,
                        diskUsedGB: info.diskUsedGB || 8,
                        gpu: info.gpu || null,
                    };
                }
            } else {
                this.hostTelemetry.online = false;
            }
        } catch {
            this.hostTelemetry.online = false;
        }
        this.#updateMenuBarStatus();
        this.#refreshMonitorIfOpen();
        this.#emit("metrics", {
            host: this.hostTelemetry,
            uptime: this.uptimeSeconds(),
        });
    }

    #startLoops() {
        this.#stopLoops();
        const tickClock = () => {
            const clockEl = this.stageEl?.querySelector?.("[data-fusion-clock]");
            if (clockEl) {
                const now = new Date();
                clockEl.textContent = now.toLocaleString([], {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                });
            }
        };
        tickClock();
        this.#clockTimer = setInterval(tickClock, 10_000);
        this.#clockTimer?.unref?.();

        this.#telemetryTimer = setInterval(() => {
            if (this.state === "running") this.#probeCloudBackend().catch(() => {});
        }, 8000);
        this.#telemetryTimer?.unref?.();
    }

    #stopLoops() {
        if (this.#clockTimer) {
            clearInterval(this.#clockTimer);
            this.#clockTimer = null;
        }
        if (this.#telemetryTimer) {
            clearInterval(this.#telemetryTimer);
            this.#telemetryTimer = null;
        }
    }

    #activeWallpaperCss() {
        return (FUSION_WALLPAPERS.find((w) => w.id === this.wallpaperId) || FUSION_WALLPAPERS[0]).css;
    }

    #renderDesktopShell() {
        if (!this.stageEl) return;
        this.stageEl.innerHTML = `
            <div class="fusion-desktop" data-controls="${escapeHtml(this.controlsSide)}" style="background:${this.#activeWallpaperCss()}">
                <!-- macOS Translucent Menu Bar -->
                <header class="fusion-menubar">
                    <div class="fusion-menubar-left">
                        <button type="button" class="fusion-apple-btn" data-action="toggle-start" title="FusionOS Menu (Windows + macOS + Linux)">❖ FusionOS</button>
                        <span class="fusion-active-app" data-fusion-active-app>Linux Terminal</span>
                        <button type="button" class="fusion-menu-link" data-action="tile-split" title="Windows 11 Side-by-Side Snap">Snap Split</button>
                        <button type="button" class="fusion-menu-link" data-action="open-app" data-app="terminal">Terminal</button>
                        <button type="button" class="fusion-menu-link" data-action="open-app" data-app="files">Files</button>
                        <button type="button" class="fusion-menu-link" data-action="open-app" data-app="code">Code</button>
                    </div>
                    <div class="fusion-menubar-right">
                        <span class="fusion-kernel-pill" data-fusion-kernel>⚡ Checking Linux Kernel…</span>
                        <button type="button" class="fusion-tray-btn" data-action="save-os" title="Save FusionOS files & layout to Supabase Vault">☁ Save OS</button>
                        <button type="button" class="fusion-tray-btn" data-action="lock-site" title="Lock private website">🔒</button>
                        <span class="fusion-clock" data-fusion-clock></span>
                    </div>
                </header>

                <!-- Desktop Shortcut Icons + Window Workspace -->
                <div class="fusion-workspace" data-fusion-workspace>
                    <div class="fusion-desktop-icons">
                        ${APPS.map((app) => `
                            <button type="button" class="fusion-desktop-icon" data-action="open-app" data-app="${app.id}">
                                <span class="fusion-desktop-glyph" style="--app-accent:${app.accent}">${app.icon}</span>
                                <span class="fusion-desktop-label">${escapeHtml(app.short)}</span>
                            </button>
                        `).join("")}
                    </div>
                    <div class="fusion-windows-layer" data-fusion-windows></div>
                </div>

                <!-- Windows 11 Centered Glass Start Menu -->
                <div class="fusion-start-menu" data-fusion-start hidden>
                    <div class="fusion-start-search-wrap">
                        <input type="text" class="fusion-start-search" data-fusion-search placeholder="Type here to search apps, Linux tools & workspace files…" autocomplete="off">
                    </div>
                    <div class="fusion-start-section-label">Pinned · Windows + macOS + Linux</div>
                    <div class="fusion-start-grid" data-fusion-start-grid>
                        ${APPS.map((app) => `
                            <button type="button" class="fusion-start-item" data-action="open-app" data-app="${app.id}">
                                <span class="fusion-start-icon" style="--app-accent:${app.accent}">${app.icon}</span>
                                <span class="fusion-start-name">${escapeHtml(app.name)}</span>
                                <span class="fusion-start-desc">${escapeHtml(app.desc)}</span>
                            </button>
                        `).join("")}
                    </div>
                    <div class="fusion-start-footer">
                        <div class="fusion-owner-chip">
                            <span class="fusion-owner-avatar">❖</span>
                            <div>
                                <div class="fusion-owner-title">Private Owner Session</div>
                                <div class="fusion-owner-sub">Supabase Vault Connected</div>
                            </div>
                        </div>
                        <div class="fusion-start-power">
                            <button type="button" class="fusion-power-btn" data-action="save-os">Save OS</button>
                            <button type="button" class="fusion-power-btn" data-action="lock-site">Lock</button>
                        </div>
                    </div>
                </div>

                <!-- macOS Floating Glass Dock + Windows 11 Start Button -->
                <nav class="fusion-dock-wrap" aria-label="FusionOS Dock">
                    <div class="fusion-dock" data-fusion-dock>
                        <button type="button" class="fusion-dock-item fusion-dock-start" data-action="toggle-start" title="Start Menu (Windows 11)">
                            <span class="fusion-dock-glyph">❖</span>
                            <span class="fusion-dock-tooltip">Start</span>
                        </button>
                        <span class="fusion-dock-sep"></span>
                        ${APPS.map((app) => `
                            <button type="button" class="fusion-dock-item" data-dock-app="${app.id}" data-action="dock-click" data-app="${app.id}" title="${escapeHtml(app.name)}">
                                <span class="fusion-dock-glyph" style="--app-accent:${app.accent}">${app.icon}</span>
                                <span class="fusion-dock-dot"></span>
                                <span class="fusion-dock-tooltip">${escapeHtml(app.name)}</span>
                            </button>
                        `).join("")}
                    </div>
                </nav>
            </div>
        `;

        const root = this.stageEl.querySelector(".fusion-desktop");
        root.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-action]");
            if (!btn) {
                if (this.startMenuOpen && !e.target.closest("[data-fusion-start]")) {
                    this.#setStartMenu(false);
                }
                return;
            }
            const action = btn.dataset.action;
            if (action === "toggle-start") {
                this.#setStartMenu(!this.startMenuOpen);
            } else if (action === "open-app") {
                this.#setStartMenu(false);
                this.openApp(btn.dataset.app);
            } else if (action === "dock-click") {
                this.#setStartMenu(false);
                const appId = btn.dataset.app;
                const win = this.windows.get(appId);
                if (win && !win.minimized && this.focusedAppId === appId) {
                    this.minimizeWindow(appId);
                } else {
                    this.openApp(appId);
                }
            } else if (action === "tile-split") {
                this.#tileOpenWindows();
            } else if (action === "save-os") {
                this.onSaveRequest?.();
            } else if (action === "lock-site") {
                this.onLockRequest?.();
            }
        });

        const searchInput = root.querySelector("[data-fusion-search]");
        searchInput?.addEventListener("input", () => {
            const q = searchInput.value.trim().toLowerCase();
            for (const item of root.querySelectorAll(".fusion-start-item")) {
                const txt = item.textContent.toLowerCase();
                item.hidden = Boolean(q && !txt.includes(q));
            }
        });

        this.#updateMenuBarStatus();
    }

    #setStartMenu(open) {
        this.startMenuOpen = Boolean(open);
        const menu = this.stageEl?.querySelector?.("[data-fusion-start]");
        if (menu) {
            menu.hidden = !this.startMenuOpen;
            if (this.startMenuOpen) {
                menu.querySelector("[data-fusion-search]")?.focus?.();
            }
        }
    }

    #updateMenuBarStatus() {
        const pill = this.stageEl?.querySelector?.("[data-fusion-kernel]");
        if (!pill) return;
        if (this.hostTelemetry?.online) {
            pill.textContent = `🐧 Live Linux · ${this.hostTelemetry.cpus}× CPU`;
            pill.dataset.online = "true";
        } else {
            pill.textContent = "❖ Local Hybrid Kernel";
            pill.dataset.online = "false";
        }
    }

    #syncDockDots() {
        if (!this.stageEl) return;
        for (const btn of this.stageEl.querySelectorAll("[data-dock-app]")) {
            const id = btn.dataset.dockApp;
            const w = this.windows.get(id);
            btn.dataset.open = String(Boolean(w));
            btn.dataset.focused = String(Boolean(w && !w.minimized && this.focusedAppId === id));
        }
        const activeLabel = this.stageEl.querySelector("[data-fusion-active-app]");
        const appMeta = APPS.find((a) => a.id === this.focusedAppId);
        if (activeLabel && appMeta) activeLabel.textContent = appMeta.name;
    }

    openApp(appId, rect = null) {
        const app = APPS.find((a) => a.id === appId);
        if (!app || !this.stageEl) return;

        const existing = this.windows.get(appId);
        if (existing) {
            existing.minimized = false;
            existing.el.hidden = false;
            this.focusWindow(appId);
            return;
        }

        const layer = this.stageEl.querySelector("[data-fusion-windows]");
        if (!layer) return;

        const wsRect = layer.getBoundingClientRect();
        const availW = Math.max(640, wsRect.width || 1180);
        const availH = Math.max(400, wsRect.height || 580);
        const idx = this.windows.size;
        const w = Math.min(rect?.w || 620, availW - 28);
        const h = Math.min(rect?.h || 410, availH - 28);
        const x = Math.max(12, Math.min(rect?.x ?? (56 + idx * 34), availW - w - 12));
        const y = Math.max(10, Math.min(rect?.y ?? (24 + idx * 28), availH - h - 12));

        const winEl = globalThis.document.createElement("section");
        winEl.className = "fusion-window";
        winEl.dataset.appId = appId;
        winEl.style.left = `${x}px`;
        winEl.style.top = `${y}px`;
        winEl.style.width = `${w}px`;
        winEl.style.height = `${h}px`;
        winEl.style.zIndex = String(++this.nextZ);

        winEl.innerHTML = `
            <header class="fusion-win-bar" data-drag-handle>
                <div class="fusion-traffic-lights">
                    <button type="button" class="tl-btn tl-close" data-win-op="close" title="Close"></button>
                    <button type="button" class="tl-btn tl-min" data-win-op="min" title="Minimize"></button>
                    <button type="button" class="tl-btn tl-max" data-win-op="max" title="Maximize"></button>
                </div>
                <div class="fusion-win-title">
                    <span class="fusion-win-icon">${app.icon}</span>
                    <span>${escapeHtml(app.name)}</span>
                </div>
                <div class="fusion-win-snap">
                    <button type="button" class="snap-btn" data-win-op="snap-left" title="Windows 11 Snap Left">◧</button>
                    <button type="button" class="snap-btn" data-win-op="snap-right" title="Windows 11 Snap Right">◨</button>
                    <button type="button" class="snap-btn" data-win-op="max" title="Maximize">□</button>
                </div>
            </header>
            <div class="fusion-win-body" data-win-body></div>
        `;

        layer.appendChild(winEl);
        const winRecord = { id: appId, el: winEl, minimized: false, maximized: false, prevBounds: { x, y, w, h } };
        this.windows.set(appId, winRecord);

        this.#wireWindowInteractions(winRecord);
        this.#renderAppBody(appId, winEl.querySelector("[data-win-body]"));
        this.focusWindow(appId);
    }

    focusWindow(appId) {
        const win = this.windows.get(appId);
        if (!win) return;
        this.focusedAppId = appId;
        win.el.style.zIndex = String(++this.nextZ);
        for (const [id, item] of this.windows) {
            item.el.dataset.focused = String(id === appId && !item.minimized);
        }
        this.#syncDockDots();
    }

    minimizeWindow(appId) {
        const win = this.windows.get(appId);
        if (!win) return;
        win.minimized = true;
        win.el.hidden = true;
        this.#syncDockDots();
    }

    closeWindow(appId) {
        const win = this.windows.get(appId);
        if (!win) return;
        win.el.remove();
        this.windows.delete(appId);
        const remaining = [...this.windows.keys()].pop() || "";
        this.focusedAppId = remaining;
        this.#syncDockDots();
    }

    #snapWindow(appId, mode) {
        const win = this.windows.get(appId);
        const layer = this.stageEl?.querySelector?.("[data-fusion-windows]");
        if (!win || !layer) return;
        const rect = layer.getBoundingClientRect();
        const W = Math.max(480, rect.width);
        const H = Math.max(320, rect.height);

        if (mode === "max") {
            if (win.maximized) {
                const b = win.prevBounds;
                win.el.style.left = `${b.x}px`;
                win.el.style.top = `${b.y}px`;
                win.el.style.width = `${b.w}px`;
                win.el.style.height = `${b.h}px`;
                win.maximized = false;
            } else {
                win.prevBounds = {
                    x: parseFloat(win.el.style.left) || 40,
                    y: parseFloat(win.el.style.top) || 24,
                    w: parseFloat(win.el.style.width) || 600,
                    h: parseFloat(win.el.style.height) || 400,
                };
                win.el.style.left = "6px";
                win.el.style.top = "6px";
                win.el.style.width = `${W - 12}px`;
                win.el.style.height = `${H - 12}px`;
                win.maximized = true;
            }
        } else if (mode === "left") {
            win.maximized = false;
            win.el.style.left = "6px";
            win.el.style.top = "6px";
            win.el.style.width = `${Math.floor(W / 2) - 9}px`;
            win.el.style.height = `${H - 12}px`;
        } else if (mode === "right") {
            win.maximized = false;
            win.el.style.left = `${Math.floor(W / 2) + 3}px`;
            win.el.style.top = "6px";
            win.el.style.width = `${Math.floor(W / 2) - 9}px`;
            win.el.style.height = `${H - 12}px`;
        }
        this.focusWindow(appId);
    }

    #tileOpenWindows() {
        const openIds = [...this.windows.values()].filter((w) => !w.minimized).map((w) => w.id);
        if (openIds.length >= 2) {
            this.#snapWindow(openIds[0], "left");
            this.#snapWindow(openIds[1], "right");
        } else if (openIds.length === 1) {
            this.#snapWindow(openIds[0], "max");
        }
    }

    #wireWindowInteractions(winRecord) {
        const { id, el } = winRecord;
        el.addEventListener("pointerdown", () => this.focusWindow(id));

        el.querySelector(".fusion-win-bar")?.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-win-op]");
            if (!btn) return;
            e.stopPropagation();
            const op = btn.dataset.winOp;
            if (op === "close") this.closeWindow(id);
            else if (op === "min") this.minimizeWindow(id);
            else if (op === "max") this.#snapWindow(id, "max");
            else if (op === "snap-left") this.#snapWindow(id, "left");
            else if (op === "snap-right") this.#snapWindow(id, "right");
        });

        const handle = el.querySelector("[data-drag-handle]");
        handle?.addEventListener("dblclick", (e) => {
            if (!e.target.closest("button")) this.#snapWindow(id, "max");
        });

        handle?.addEventListener("pointerdown", (e) => {
            if (e.target.closest("button")) return;
            const layer = this.stageEl?.querySelector?.("[data-fusion-windows]");
            if (!layer) return;
            const layerRect = layer.getBoundingClientRect();
            const startX = e.clientX;
            const startY = e.clientY;
            const origX = parseFloat(el.style.left) || 0;
            const origY = parseFloat(el.style.top) || 0;
            winRecord.maximized = false;

            const onMove = (ev) => {
                const nx = Math.max(0, Math.min(origX + (ev.clientX - startX), layerRect.width - 120));
                const ny = Math.max(0, Math.min(origY + (ev.clientY - startY), layerRect.height - 42));
                el.style.left = `${nx}px`;
                el.style.top = `${ny}px`;
            };
            const onUp = (ev) => {
                globalThis.window.removeEventListener("pointermove", onMove);
                globalThis.window.removeEventListener("pointerup", onUp);
                // Aero edge snap on drag to far left or far right!
                if (ev.clientX - layerRect.left <= 10) this.#snapWindow(id, "left");
                else if (layerRect.right - ev.clientX <= 10) this.#snapWindow(id, "right");
            };
            globalThis.window.addEventListener("pointermove", onMove);
            globalThis.window.addEventListener("pointerup", onUp);
        });
    }

    #renderAppBody(appId, bodyEl) {
        if (!bodyEl) return;
        if (appId === "terminal") this.#mountTerminal(bodyEl);
        else if (appId === "files") this.#mountFiles(bodyEl);
        else if (appId === "code") this.#mountCodeStudio(bodyEl);
        else if (appId === "monitor") this.#mountMonitor(bodyEl);
        else if (appId === "x11") this.#mountX11Portal(bodyEl);
        else if (appId === "settings") this.#mountSettings(bodyEl);
    }

    /* ---------------- App 1: Hybrid Linux Terminal ---------------- */
    #mountTerminal(bodyEl) {
        bodyEl.innerHTML = `
            <div class="fusion-term">
                <pre class="fusion-term-out" data-term-out></pre>
                <form class="fusion-term-form" data-term-form>
                    <span class="fusion-term-prompt" data-term-prompt>owner@fusion:~/Workspace$</span>
                    <input type="text" class="fusion-term-input" data-term-in spellcheck="false" autocomplete="off" placeholder="neofetch, uname -a, ls -la, python3 -c 'print(42)', help…">
                </form>
            </div>
        `;
        const out = bodyEl.querySelector("[data-term-out]");
        const form = bodyEl.querySelector("[data-term-form]");
        const input = bodyEl.querySelector("[data-term-in]");
        const prompt = bodyEl.querySelector("[data-term-prompt]");

        const append = (text) => {
            out.textContent += `${text}\n`;
            out.scrollTop = out.scrollHeight;
        };

        append(buildNeofetch(this.hostTelemetry));
        append("\nType 'help' for built-in FusionOS commands — or run any real Linux command!\n");

        input.addEventListener("keydown", (e) => {
            if (e.key === "ArrowUp" && this.termHistory.length) {
                e.preventDefault();
                this.termHistoryIdx = Math.max(0, this.termHistoryIdx - 1);
                input.value = this.termHistory[this.termHistoryIdx] || "";
            } else if (e.key === "ArrowDown" && this.termHistory.length) {
                e.preventDefault();
                this.termHistoryIdx = Math.min(this.termHistory.length, this.termHistoryIdx + 1);
                input.value = this.termHistory[this.termHistoryIdx] || "";
            }
        });

        form.addEventListener("submit", async (e) => {
            e.preventDefault();
            const cmd = input.value.trim();
            input.value = "";
            append(`${prompt.textContent} ${cmd}`);
            if (!cmd) return;
            this.termHistory.push(cmd);
            this.termHistoryIdx = this.termHistory.length;

            if (cmd === "clear") {
                out.textContent = "";
                return;
            }
            const output = await this.executeShellCommand(cmd);
            if (output) append(output);
            const shortDir = (this.hostTelemetry.online ? this.remoteCwd : this.cwd).replace(/^\/home\/demo/, "~");
            prompt.textContent = `owner@fusion:${shortDir || "~"}$`;
        });

        setTimeout(() => input.focus(), 40);
    }

    async executeShellCommand(cmd) {
        const parts = cmd.split(/\s+/);
        const head = parts[0];

        if (head === "neofetch") return buildNeofetch(this.hostTelemetry);
        if (head === "help") {
            return [
                "FusionOS Hybrid Terminal Commands:",
                "  neofetch            Display FusionOS system crest & hardware specs",
                "  open <app>          Launch app: files | code | monitor | x11 | settings",
                "  x11                 Switch to full 60 FPS native X11 Linux Desktop (noVNC)",
                "  ls / cat / touch    Inspect or edit FusionOS & Cloud Linux workspace files",
                "  python3 / bash / *  Executed directly on your real x86_64 Cloud Linux kernel!",
            ].join("\n");
        }
        if (head === "x11") {
            this.onLaunchX11?.();
            return "Launching full X11 Cloud Linux Desktop…";
        }
        if (head === "open" && parts[1]) {
            this.openApp(parts[1].toLowerCase());
            return `Opened ${parts[1]}.`;
        }

        // Execute on real Cloud Linux backend when connected!
        if (this.cloudEndpoint?.ok) {
            try {
                const headers = { "Content-Type": "application/json" };
                if (this.ownerToken) headers["X-Owner-Token"] = this.ownerToken;
                const res = await this.fetchImpl(
                    `${this.cloudEndpoint.httpBase}/api/exec${this.cloudEndpoint.apiQuery || ""}`,
                    {
                        method: "POST",
                        headers,
                        body: JSON.stringify({ command: cmd, cwd: this.remoteCwd }),
                    },
                );
                if (res.ok) {
                    const data = await res.json();
                    if (data?.cwd) this.remoteCwd = data.cwd;
                    this.hostTelemetry.online = true;
                    this.#updateMenuBarStatus();
                    const combined = [data.stdout || "", data.stderr || ""].filter(Boolean).join("\n").trimEnd();
                    return combined || (data.exitCode === 0 ? "" : `[exit ${data.exitCode}]`);
                }
            } catch {
                /* seamless local fallback */
            }
        }

        // Local POSIX fallback on Fusion VFS
        if (head === "uname") return "Linux fusion-os 6.6.0-hybrid-x86_64 #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux";
        if (head === "whoami") return "owner";
        if (head === "pwd") return this.cwd;
        if (head === "ls") {
            const prefix = this.cwd === "/" ? "/" : `${this.cwd}/`;
            const items = Object.keys(this.vfs)
                .filter((p) => p.startsWith(prefix))
                .map((p) => p.slice(prefix.length).split("/")[0]);
            return [...new Set(items)].join("  ") || "(empty)";
        }
        if (head === "cat" && parts[1]) {
            const path = parts[1].startsWith("/") ? parts[1] : `${this.cwd}/${parts[1]}`;
            return this.vfs[path] ?? `cat: ${parts[1]}: No such file`;
        }
        if (head === "echo") return cmd.slice(5).replace(/^["']|["']$/g, "");
        return `fusion-sh: ${head}: Cloud Linux is waking or offline (select Render Cloud for full apt/python3/gcc bash).`;
    }

    /* ---------------- App 2: Fusion Files (Explorer + Finder) ---------------- */
    #mountFiles(bodyEl) {
        const render = () => {
            const folders = ["/Desktop", "/Workspace", "/Documents"];
            const dir = this.activeExplorerDir;
            const prefix = `${dir}/`;
            const files = Object.keys(this.vfs).filter((k) => k.startsWith(prefix));

            bodyEl.innerHTML = `
                <div class="fusion-files">
                    <aside class="fusion-files-side">
                        <div class="fusion-side-heading">Quick Access</div>
                        ${folders.map((f) => `
                            <button type="button" class="fusion-folder-btn" data-dir="${f}" data-active="${f === dir}">
                                📂 ${escapeHtml(f.slice(1))}
                            </button>
                        `).join("")}
                    </aside>
                    <div class="fusion-files-main">
                        <div class="fusion-files-toolbar">
                            <span class="fusion-crumb">❖ ${escapeHtml(dir)}</span>
                            <div class="fusion-files-actions">
                                <button type="button" class="fusion-mini-btn" data-file-op="new">+ New File</button>
                                <button type="button" class="fusion-mini-btn" data-file-op="save">☁ Save Vault</button>
                            </div>
                        </div>
                        <div class="fusion-files-grid">
                            ${files.length === 0 ? `<div class="fusion-empty">Folder is empty. Click "+ New File" to create one.</div>` : files.map((path) => {
                                const name = path.slice(prefix.length);
                                const size = (this.vfs[path] || "").length;
                                const ext = name.split(".").pop();
                                const icon = ext === "py" ? "🐍" : (ext === "sh" ? "⚡" : (ext === "md" ? "📘" : "📄"));
                                return `
                                    <div class="fusion-file-card" data-open-file="${escapeHtml(path)}">
                                        <div class="fusion-file-icon">${icon}</div>
                                        <div class="fusion-file-meta">
                                            <div class="fusion-file-name">${escapeHtml(name)}</div>
                                            <div class="fusion-file-size">${fmtBytes(size)}</div>
                                        </div>
                                        <button type="button" class="fusion-file-del" data-del-file="${escapeHtml(path)}" title="Delete file">✕</button>
                                    </div>
                                `;
                            }).join("")}
                        </div>
                    </div>
                </div>
            `;

            bodyEl.querySelectorAll("[data-dir]").forEach((btn) => {
                btn.addEventListener("click", () => {
                    this.activeExplorerDir = btn.dataset.dir;
                    render();
                });
            });
            bodyEl.querySelectorAll("[data-open-file]").forEach((card) => {
                card.addEventListener("click", (e) => {
                    if (e.target.closest("[data-del-file]")) return;
                    this.activeEditorFile = card.dataset.openFile;
                    this.openApp("code");
                    const codeWin = this.windows.get("code");
                    if (codeWin) this.#mountCodeStudio(codeWin.el.querySelector("[data-win-body]"));
                });
            });
            bodyEl.querySelectorAll("[data-del-file]").forEach((delBtn) => {
                delBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    delete this.vfs[delBtn.dataset.delFile];
                    this.#persistLocalState();
                    render();
                });
            });
            bodyEl.querySelector('[data-file-op="new"]')?.addEventListener("click", () => {
                const name = `script_${Object.keys(this.vfs).length + 1}.py`;
                const full = `${this.activeExplorerDir}/${name}`;
                this.vfs[full] = `# Created in FusionOS\nprint("Hello from ${name}!")\n`;
                this.activeEditorFile = full;
                this.#persistLocalState();
                render();
                this.openApp("code");
                const codeWin = this.windows.get("code");
                if (codeWin) this.#mountCodeStudio(codeWin.el.querySelector("[data-win-body]"));
            });
            bodyEl.querySelector('[data-file-op="save"]')?.addEventListener("click", () => {
                this.onSaveRequest?.();
            });
        };
        render();
    }

    /* ---------------- App 3: Code Studio ---------------- */
    #mountCodeStudio(bodyEl) {
        if (!this.vfs[this.activeEditorFile]) {
            this.activeEditorFile = Object.keys(this.vfs)[0] || "/Workspace/hello_fusion.py";
        }
        const allPaths = Object.keys(this.vfs);
        bodyEl.innerHTML = `
            <div class="fusion-code">
                <div class="fusion-code-bar">
                    <select class="fusion-code-select" data-code-file>
                        ${allPaths.map((p) => `<option value="${escapeHtml(p)}"${p === this.activeEditorFile ? " selected" : ""}>${escapeHtml(p)}</option>`).join("")}
                    </select>
                    <button type="button" class="fusion-run-btn" data-code-run>▶ Run on Linux</button>
                </div>
                <textarea class="fusion-code-area" data-code-area spellcheck="false">${escapeHtml(this.vfs[this.activeEditorFile] || "")}</textarea>
                <pre class="fusion-code-out" data-code-out>Ready — click "▶ Run on Linux" to execute.</pre>
            </div>
        `;
        const sel = bodyEl.querySelector("[data-code-file]");
        const area = bodyEl.querySelector("[data-code-area]");
        const out = bodyEl.querySelector("[data-code-out]");
        const runBtn = bodyEl.querySelector("[data-code-run]");

        sel.addEventListener("change", () => {
            this.activeEditorFile = sel.value;
            area.value = this.vfs[this.activeEditorFile] || "";
        });
        area.addEventListener("input", () => {
            this.vfs[this.activeEditorFile] = area.value;
            this.#persistLocalState();
        });
        runBtn.addEventListener("click", async () => {
            const path = this.activeEditorFile;
            const code = area.value;
            this.vfs[path] = code;
            this.#persistLocalState();
            out.textContent = "Running…";
            const b64 = globalThis.btoa(unescape(encodeURIComponent(code)));
            if (path.endsWith(".py")) {
                out.textContent = (await this.executeShellCommand(`python3 -c "import base64; exec(base64.b64decode('${b64}').decode())"`)) || "(completed with exit 0)";
            } else if (path.endsWith(".sh")) {
                out.textContent = (await this.executeShellCommand(`echo '${b64}' | base64 -d | bash`)) || "(completed with exit 0)";
            } else if (path.endsWith(".js")) {
                try {
                    const logs = [];
                    const fn = new Function("console", code);
                    fn({ log: (...a) => logs.push(a.join(" ")) });
                    out.textContent = logs.join("\n") || "(completed)";
                } catch (err) {
                    out.textContent = String(err);
                }
            } else {
                out.textContent = `Saved ${path} (${fmtBytes(code.length)}).`;
            }
        });
    }

    /* ---------------- App 4: Task Manager / htop ---------------- */
    #mountMonitor(bodyEl) {
        bodyEl.innerHTML = `<div class="fusion-monitor" data-monitor-root></div>`;
        this.#refreshMonitorIfOpen();
    }

    #refreshMonitorIfOpen() {
        const root = this.windows.get("monitor")?.el?.querySelector?.("[data-monitor-root]");
        if (!root) return;
        const h = this.hostTelemetry;
        const ramPct = Math.min(98, Math.max(6, Math.round(((h.ramUsedMB || 820) / (h.ramTotalMB || 16384)) * 100)));
        root.innerHTML = `
            <div class="fusion-mon-cards">
                <div class="fusion-mon-card">
                    <div class="fusion-mon-label">Processor</div>
                    <div class="fusion-mon-val">${escapeHtml(h.cpuModel || "x86_64 Native")}</div>
                    <div class="fusion-mon-sub">${h.cpus || 8} Logical Cores · ${h.online ? "Cloud Active" : "Local Hybrid"}</div>
                </div>
                <div class="fusion-mon-card">
                    <div class="fusion-mon-label">Memory Usage (${ramPct}%)</div>
                    <div class="fusion-mon-bar"><div style="width:${ramPct}%"></div></div>
                    <div class="fusion-mon-sub">${h.ramUsedMB || 820} MB / ${h.ramTotalMB || 16384} MB</div>
                </div>
                <div class="fusion-mon-card">
                    <div class="fusion-mon-label">GPU (Emulated)</div>
                    <div class="fusion-mon-val">${escapeHtml(gpuLabel(h))}</div>
                    <div class="fusion-mon-sub">${escapeHtml(gpuSub(h))}</div>
                </div>
            </div>
            <div class="fusion-mon-procs">
                <div class="fusion-side-heading">Active FusionOS Windows & Daemons</div>
                ${[...this.windows.keys()].map((id) => `
                    <div class="fusion-proc-row">
                        <span>❖ ${escapeHtml(id)}</span>
                        <button type="button" class="fusion-mini-btn" data-kill-app="${escapeHtml(id)}">End Task</button>
                    </div>
                `).join("")}
            </div>
        `;
        root.querySelectorAll("[data-kill-app]").forEach((btn) => {
            btn.addEventListener("click", () => {
                this.closeWindow(btn.dataset.killApp);
                this.#refreshMonitorIfOpen();
            });
        });
    }

    /* ---------------- App 5: X11 Linux Desktop Bridge ---------------- */
    #mountX11Portal(bodyEl) {
        bodyEl.innerHTML = `
            <div class="fusion-x11-portal">
                <div class="fusion-x11-badge">🖥️ Full Native X11 Graphical Server (Firefox ESR · IceWM · PCManFM)</div>
                <p>Need full graphical Linux apps like <strong>Firefox ESR</strong> or raw X11 windows? Switch seamlessly between FusionOS and your live 60 FPS <code>noVNC</code> X11 display — both share your same Cloud VM and Supabase Vault!</p>
                <button type="button" class="fusion-primary-cta" data-launch-x11-now>Open Full 60 FPS Linux X11 Desktop →</button>
            </div>
        `;
        bodyEl.querySelector("[data-launch-x11-now]")?.addEventListener("click", () => {
            this.onLaunchX11?.();
        });
    }

    /* ---------------- App 6: System Settings ---------------- */
    #mountSettings(bodyEl) {
        bodyEl.innerHTML = `
            <div class="fusion-settings">
                <div class="fusion-side-heading">Desktop Wallpaper (macOS + Windows 11 + Linux Themes)</div>
                <div class="fusion-wp-grid">
                    ${FUSION_WALLPAPERS.map((wp) => `
                        <button type="button" class="fusion-wp-card" data-wp="${wp.id}" data-selected="${wp.id === this.wallpaperId}">
                            <span class="fusion-wp-swatch" style="background:${wp.css}"></span>
                            <span>${escapeHtml(wp.name)}</span>
                        </button>
                    `).join("")}
                </div>
                <div class="fusion-side-heading">Window Controls Style</div>
                <div class="fusion-files-actions">
                    <button type="button" class="fusion-mini-btn" data-ctrl-style="mac"> macOS Left + Win11 Snap</button>
                    <button type="button" class="fusion-mini-btn" data-ctrl-style="win">❖ Windows Right Controls</button>
                </div>
            </div>
        `;
        bodyEl.querySelectorAll("[data-wp]").forEach((btn) => {
            btn.addEventListener("click", () => {
                this.wallpaperId = btn.dataset.wp;
                const desk = this.stageEl?.querySelector?.(".fusion-desktop");
                if (desk) desk.style.background = this.#activeWallpaperCss();
                this.#persistLocalState();
                this.#mountSettings(bodyEl);
            });
        });
        bodyEl.querySelectorAll("[data-ctrl-style]").forEach((btn) => {
            btn.addEventListener("click", () => {
                this.controlsSide = btn.dataset.ctrlStyle;
                const desk = this.stageEl?.querySelector?.(".fusion-desktop");
                if (desk) desk.dataset.controls = this.controlsSide;
                this.#persistLocalState();
            });
        });
    }

    #emit(name, detail) {
        this.dispatchEvent(new CustomEvent(name, { detail }));
    }
}
