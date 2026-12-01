/**
 * First-class `noVNC` Cloud VM Engine (`@novnc/novnc` 1.7.0 RFB over WebSockets)
 * with 1-button Hugging Face 16 GB Docker Space wake-up & Zero-Expiration Cloud Save Vault.
 */

export const NOVNC_VAULT_URL = "https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/novnc-save-vault";
export const DEFAULT_NOVNC_VAULT_URL = NOVNC_VAULT_URL;
export const SAVE_KEY_STORAGE_ID = "antix-webvm:novnc-save-key:v1";

export const HF_SPACE_FILES = [
    "hf-space/README.md",
    "hf-space/packages.txt",
    "hf-space/requirements.txt",
    "hf-space/start-desktop.sh",
    "hf-space/app.py",
];

/**
 * Normalize any Hugging Face Space link, shorthand `owner/space`, `*.hf.space` host,
 * or raw `ws://` / `wss://` websockify URL into `{ ok, httpBase, wsUrl, host, hostLabel, isHfSpace }`.
 */
export function normalizeNoVncEndpoint(rawInput, pageProtocol = globalThis.location?.protocol || "https:") {
    const raw = String(rawInput || "").trim();
    if (!raw) {
        return {
            ok: false,
            reason: "Paste your Hugging Face Space URL (e.g. `username/antix-vm` or `https://user-antix.hf.space`).",
        };
    }

    // 1. Shorthand "owner/space"
    const shorthandMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(raw);
    if (shorthandMatch && !raw.includes("://") && !raw.includes(".")) {
        const slug = `${shorthandMatch[1]}-${shorthandMatch[2]}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
        const host = `${slug}.hf.space`;
        return {
            ok: true,
            httpBase: `https://${host}`,
            wsUrl: `wss://${host}/websockify`,
            host,
            hostLabel: host,
            isHfSpace: true,
        };
    }

    // Add scheme if user pasted bare hostname like "myuser-antix.hf.space"
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
        ? raw
        : `${pageProtocol === "http:" && /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(raw) ? "http" : "https"}://${raw}`;

    let parsed;
    try {
        parsed = new URL(withScheme);
    } catch {
        return { ok: false, reason: "Invalid URL format. Expected `https://<space>.hf.space` or `wss://<host>/websockify`." };
    }

    // 2. Convert `https://huggingface.co/spaces/<owner>/<space>` -> `https://<owner>-<space>.hf.space`
    if (/^(www\.)?huggingface\.co$/i.test(parsed.hostname)) {
        const parts = parsed.pathname.split("/").filter(Boolean);
        if (parts[0]?.toLowerCase() === "spaces" && parts[1] && parts[2]) {
            const slug = `${parts[1]}-${parts[2]}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
            const host = `${slug}.hf.space`;
            return {
                ok: true,
                httpBase: `https://${host}`,
                wsUrl: `wss://${host}/websockify`,
                host,
                hostLabel: host,
                isHfSpace: true,
            };
        }
        return {
            ok: false,
            reason: "Expected a Hugging Face Space URL like `https://huggingface.co/spaces/<username>/<space-name>`.",
        };
    }

    const proto = parsed.protocol.toLowerCase();
    if (!["http:", "https:", "ws:", "wss:"].includes(proto)) {
        return { ok: false, reason: `Unsupported protocol "${parsed.protocol}".` };
    }

    if (pageProtocol === "https:" && (proto === "http:" || proto === "ws:")) {
        const isLoopback = /^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname);
        if (!isLoopback) {
            return {
                ok: false,
                reason: "HTTPS pages require secure `https://` or `wss://` noVNC endpoints.",
            };
        }
    }

    const isSecure = proto === "https:" || proto === "wss:";
    const httpScheme = isSecure ? "https:" : "http:";
    const wsScheme = isSecure ? "wss:" : "ws:";
    const cleanPath = parsed.pathname.replace(/\/+$/, "");

    let wsPath = cleanPath;
    let basePath = cleanPath;
    if (!wsPath || wsPath === "") {
        wsPath = "/websockify";
    } else if (/\/vnc\.html$/i.test(wsPath)) {
        basePath = wsPath.replace(/\/vnc\.html$/i, "");
        wsPath = `${basePath}/websockify`;
    } else if (/\/websockify$/i.test(wsPath)) {
        basePath = wsPath.replace(/\/websockify$/i, "");
    }

    // GitHub Codespaces: strip `.preview.app.github.dev` -> `.app.github.dev` so WebSocket
    // upgrade headers are never duplicated by the legacy preview proxy.
    const effectiveHost = parsed.host.replace(/\.preview\.app\.github\.dev$/i, ".app.github.dev");
    const effectiveHostname = parsed.hostname.replace(/\.preview\.app\.github\.dev$/i, ".app.github.dev");

    const httpBase = `${httpScheme}//${effectiveHost}${basePath}`;
    const wsUrl = `${wsScheme}//${effectiveHost}${wsPath}${parsed.search || ""}`;
    const isCloudWakeable = /\.(hf\.space|onrender\.com|app\.github\.dev|koyeb\.app|fly\.dev)$/i.test(effectiveHostname);

    return {
        ok: true,
        httpBase,
        wsUrl,
        host: effectiveHost,
        hostLabel: effectiveHost,
        isHfSpace: /\.hf\.space$/i.test(effectiveHostname),
        isCloudWakeable,
    };
}

/**
 * Retrieve or generate a persistent 128-bit user Save Key for zero-expiration cloud saves.
 */
export function getOrCreateSaveKey(explicitKey = "", storage = globalThis.localStorage) {
    if (typeof explicitKey === "string" && explicitKey.trim().length >= 12) {
        const cleaned = explicitKey.trim();
        try {
            storage?.setItem?.(SAVE_KEY_STORAGE_ID, cleaned);
        } catch {
            /* ignore */
        }
        return cleaned;
    }
    try {
        const existing = storage?.getItem?.(SAVE_KEY_STORAGE_ID);
        if (existing && existing.length >= 12) return existing;
    } catch {
        /* ignore */
    }
    const bytes = new Uint8Array(16);
    if (globalThis.crypto?.getRandomValues) {
        globalThis.crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const key = `axvm_${hex}`;
    try {
        storage?.setItem?.(SAVE_KEY_STORAGE_ID, key);
    } catch {
        /* ignore */
    }
    return key;
}

/**
 * Query the zero-expiration Supabase Save Vault for metadata on the active Save Key.
 */
export async function fetchVaultSaveMeta(saveKey, { fetchImpl = globalThis.fetch, vaultUrl = NOVNC_VAULT_URL } = {}) {
    if (!saveKey || saveKey.length < 12) return { ok: false, exists: false };
    const doFetch = (...args) => fetchImpl(...args);
    try {
        const res = await doFetch(`${vaultUrl}/meta`, {
            method: "GET",
            headers: { "X-Save-Key": saveKey },
            cache: "no-store",
        });
        if (!res.ok) return { ok: false, exists: false };
        return await res.json();
    } catch {
        return { ok: false, exists: false };
    }
}

let cachedRfbClassPromise = null;

async function loadRfbClass() {
    if (!cachedRfbClassPromise) {
        cachedRfbClassPromise = import("../assets/novnc/core/rfb.js").then((m) => m.default || m.RFB || m);
    }
    return cachedRfbClassPromise;
}

function normalizeHostTelemetry(specs) {
    if (!specs || typeof specs !== "object") return null;
    const src = specs.host && typeof specs.host === "object" ? specs.host : specs;
    const ramTotalMB = Number(src.ramTotalMB) || 16384;
    const ramUsedMB = src.ramUsedMB !== undefined
        ? Number(src.ramUsedMB)
        : (src.ramAvailMB !== undefined ? Math.max(0, ramTotalMB - Number(src.ramAvailMB)) : 0);
    const diskTotalGB = Number(src.diskTotalGB) || 50;
    const diskUsedGB = src.diskUsedGB !== undefined
        ? Number(src.diskUsedGB)
        : (src.diskFreeGB !== undefined ? Math.max(0, Number((diskTotalGB - Number(src.diskFreeGB)).toFixed(1))) : 0);
    return {
        cpus: Number(src.cpus || src.cpuCores) || 2,
        cpuModel: src.cpuModel || "x86_64 Native Server CPU",
        ramTotalMB,
        ramUsedMB,
        diskTotalGB,
        diskUsedGB,
        loadavg: Array.isArray(src.loadavg) ? src.loadavg : null,
    };
}

export class NoVncEngine extends EventTarget {
    constructor({
        container = null,
        viewport = null,
        RFBCtor = null,
        rfbFactory = null,
        fetchImpl = globalThis.fetch,
    } = {}) {
        super();
        this.stageEl = container || null;
        this.viewport = viewport || null;
        this.RFBCtor = RFBCtor;
        this.rfbFactory = rfbFactory;
        this.fetchImpl = (...args) => fetchImpl(...args);
        this.rfb = null;
        this.state = "stopped"; // stopped | starting | running | error
        this.endpoint = null;
        this.saveKey = "";
        this.hostSpecs = null;
        this.startedAt = 0;
        this.lastWidth = 0;
        this.lastHeight = 0;
        this.#metricsTimer = null;
    }

    #metricsTimer = null;

    get isActive() {
        return this.state === "starting" || this.state === "running";
    }

    get isRunning() {
        return this.state === "running";
    }

    #ensureStage() {
        if (this.stageEl) return this.stageEl;
        if (!this.viewport) return null;
        const el = globalThis.document.createElement("div");
        el.id = "novnc_container";
        el.className = "novnc-stage";
        el.hidden = true;
        this.viewport.appendChild(el);
        this.stageEl = el;
        return this.stageEl;
    }

    async wakeBackend(endpoint, saveKey, { autoRestore = true, signal, onStatus } = {}) {
        const wakeUrl = `${endpoint.httpBase}/api/wake`;
        const maxAttempts = endpoint.isCloudWakeable ? 25 : 2;
        const effectiveKey = autoRestore ? saveKey : "";
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            if (attempt > 0) {
                onStatus?.(`Waking Cloud VM container… (${attempt}/${maxAttempts})`);
            }
            try {
                const res = await this.fetchImpl(wakeUrl, {
                    method: "POST",
                    headers: effectiveKey ? { "X-Save-Key": effectiveKey } : {},
                    cache: "no-store",
                    signal,
                });
                if (res.ok) {
                    const data = await res.json().catch(() => null);
                    if (data && data.ok) {
                        this.hostSpecs = data;
                        return data;
                    }
                }
                if (res.status === 404 || res.status === 405) {
                    return null;
                }
            } catch (err) {
                if (err?.name === "AbortError" || signal?.aborted) throw err;
                if (!endpoint.isCloudWakeable && attempt >= 1) return null;
            }
            await new Promise((r) => setTimeout(r, 1400));
        }
        return null;
    }

    async start(options = {}) {
        return await this.connect(options);
    }

    async connect({
        endpointUrl,
        password = "",
        saveKey = "",
        autoRestore = true,
        scaleViewport = true,
        resizeSession = true,
        signal,
        onStatus,
        connectTimeoutMs = 25_000,
    } = {}) {
        await this.disconnect();

        const normalized = normalizeNoVncEndpoint(endpointUrl);
        if (!normalized.ok) {
            this.#setState("error");
            throw new Error(normalized.reason);
        }

        this.endpoint = normalized;
        this.saveKey = saveKey || "";
        this.#setState("starting");

        const t0 = performance.now();
        onStatus?.(`Connecting to ${normalized.host}…`);

        const wakeData = await this.wakeBackend(normalized, this.saveKey, {
            autoRestore,
            signal,
            onStatus,
        });
        if (signal?.aborted) {
            this.#setState("stopped");
            throw new DOMException("Aborted", "AbortError");
        }

        const stage = this.#ensureStage();
        if (stage) {
            stage.innerHTML = "";
            stage.hidden = false;
        }

        onStatus?.("Opening 60 FPS noVNC desktop stream…");

        const rfbOptions = {
            shared: true,
            credentials: password ? { password } : undefined,
        };

        const RfbClass = this.rfbFactory ? null : (this.RFBCtor || (await loadRfbClass()));

        return await new Promise((resolve, reject) => {
            let settled = false;
            const timer = connectTimeoutMs > 0
                ? setTimeout(() => {
                    if (settled) return;
                    settled = true;
                    this.disconnect().catch(() => {});
                    this.#setState("error");
                    reject(new Error(`Timed out connecting to noVNC at ${normalized.wsUrl}. Check that the Space is running.`));
                }, connectTimeoutMs)
                : 0;

            const onAbort = () => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                this.disconnect().catch(() => {});
                reject(new DOMException("Aborted", "AbortError"));
            };
            signal?.addEventListener?.("abort", onAbort, { once: true });

            const attachRfb = (rfb) => {
                this.rfb = rfb;
                rfb.scaleViewport = Boolean(scaleViewport);
                rfb.resizeSession = Boolean(resizeSession);
                rfb.clipViewport = false;
                rfb.qualityLevel = 8;
                rfb.compressionLevel = 2;

                rfb.addEventListener("connect", () => {
                    if (settled) return;
                    settled = true;
                    if (timer) clearTimeout(timer);
                    signal?.removeEventListener?.("abort", onAbort);
                    this.startedAt = performance.now();
                    this.#setState("running");
                    this.#startMetricsLoop();
                    const bootMs = Math.round(performance.now() - t0);
                    const restored = Boolean(wakeData?.restored || wakeData?.restore?.restored);
                    const wakeInfo = wakeData
                        ? {
                            ...wakeData,
                            restore: wakeData.restore || { ok: true, restored, sizeBytes: wakeData.sizeBytes || 0 },
                        }
                        : null;
                    this.#emit("first-output", { via: "novnc", bootMs });
                    this.#emit("screen-resize", { width: 1366, height: 768 });
                    this.#emit("connected", {
                        endpoint: normalized,
                        specs: wakeData,
                        restored,
                        bootMs,
                    });
                    resolve({ rfb, endpoint: normalized, wakeInfo, bootMs });
                });

                rfb.addEventListener("disconnect", (ev) => {
                    const clean = Boolean(ev?.detail?.clean);
                    this.#stopMetricsLoop();
                    if (this.stageEl) this.stageEl.hidden = true;
                    this.rfb = null;
                    if (!settled) {
                        settled = true;
                        if (timer) clearTimeout(timer);
                        signal?.removeEventListener?.("abort", onAbort);
                        this.#setState("error");
                        reject(new Error(
                            `Could not establish noVNC WebSocket to ${normalized.host}. Make sure your Hugging Face Space is running on port 7860.`,
                        ));
                        return;
                    }
                    this.#setState("stopped");
                    this.#emit("disconnected", { clean });
                });

                rfb.addEventListener("credentialsrequired", () => {
                    if (password) {
                        rfb.sendCredentials({ password });
                    } else {
                        const entered = globalThis.window?.prompt?.("Enter VNC password:") || "";
                        rfb.sendCredentials({ password: entered });
                    }
                });

                rfb.addEventListener("clipboard", (ev) => {
                    const text = ev?.detail?.text || "";
                    if (text) this.#emit("clipboard", { text });
                });
            };

            try {
                const created = this.rfbFactory
                    ? this.rfbFactory(stage, normalized.wsUrl, rfbOptions)
                    : new RfbClass(stage, normalized.wsUrl, rfbOptions);
                if (created && typeof created.then === "function") {
                    created.then(attachRfb).catch((err) => {
                        if (settled) return;
                        settled = true;
                        if (timer) clearTimeout(timer);
                        signal?.removeEventListener?.("abort", onAbort);
                        this.#setState("error");
                        reject(err);
                    });
                } else {
                    attachRfb(created);
                }
            } catch (err) {
                settled = true;
                if (timer) clearTimeout(timer);
                signal?.removeEventListener?.("abort", onAbort);
                this.#setState("error");
                reject(err);
            }
        });
    }

    async saveWorkspace({ label = "antiX 16GB Cloud VM" } = {}) {
        if (!this.endpoint) throw new Error("Connect to the noVNC Cloud VM first.");
        if (!this.saveKey) throw new Error("Missing cloud Save Key.");
        const res = await this.fetchImpl(`${this.endpoint.httpBase}/api/save`, {
            method: "POST",
            headers: {
                "X-Save-Key": this.saveKey,
                "X-Save-Label": label,
            },
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
            throw new Error(data?.error || `Save failed with HTTP ${res.status}.`);
        }
        const meta = data.meta || data.vault?.meta || null;
        return {
            ...data,
            sizeBytes: data.sizeBytes || meta?.sizeBytes || 0,
            vault: data.vault || (meta ? { meta } : null),
        };
    }

    async restartDesktop() {
        if (!this.rfb) throw new Error("noVNC is not connected.");
        // Send Ctrl+Alt+BackSpace to restart window manager cleanly if supported, or re-focus
        this.rfb.sendKey?.(0xffe3, "ControlLeft", true);
        this.rfb.sendKey?.(0xffe9, "AltLeft", true);
        this.rfb.sendKey?.(0xff08, "Backspace", true);
        this.rfb.sendKey?.(0xff08, "Backspace", false);
        this.rfb.sendKey?.(0xffe9, "AltLeft", false);
        this.rfb.sendKey?.(0xffe3, "ControlLeft", false);
    }

    sendEnter() {
        if (!this.rfb?.sendKey) return;
        this.rfb.sendKey(0xff0d, "Enter", true);
        this.rfb.sendKey(0xff0d, "Enter", false);
    }

    sendCtrlAltDel() {
        this.rfb?.sendCtrlAltDel?.();
    }

    sendClipboard(text) {
        if (text && this.rfb?.clipboardPasteFrom) {
            this.rfb.clipboardPasteFrom(String(text));
        }
    }

    setScaleViewport(scaleViewport) {
        this.setScaling(scaleViewport);
    }

    setScaling(scaleViewport) {
        if (this.rfb) {
            this.rfb.scaleViewport = Boolean(scaleViewport);
            this.rfb.resizeSession = Boolean(scaleViewport);
        }
    }

    focus() {
        this.rfb?.focus?.();
    }

    blur() {
        this.rfb?.blur?.();
    }

    async captureScreenshotBlob() {
        const canvas = this.stageEl?.querySelector?.("canvas");
        if (!canvas || typeof canvas.toBlob !== "function") {
            throw new Error("noVNC display canvas is not active yet.");
        }
        return await new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error("Failed to encode noVNC PNG screenshot."));
            }, "image/png");
        });
    }

    uptimeSeconds() {
        if (!this.startedAt || this.state !== "running") return 0;
        return Math.max(0, (performance.now() - this.startedAt) / 1000);
    }

    #startMetricsLoop() {
        this.#stopMetricsLoop();
        const emitCurrent = async () => {
            if (this.state !== "running" || !this.endpoint) return;
            try {
                const res = await this.fetchImpl(`${this.endpoint.httpBase}/api/health`, { cache: "no-store" });
                if (res.ok) {
                    const data = await res.json().catch(() => null);
                    if (data?.ok) this.hostSpecs = data;
                }
            } catch {
                /* optional health telemetry */
            }
            const canvas = this.stageEl?.querySelector?.("canvas");
            const width = canvas?.width || 1366;
            const height = canvas?.height || 768;
            if (width !== this.lastWidth || height !== this.lastHeight) {
                this.lastWidth = width;
                this.lastHeight = height;
                this.#emit("screen-resize", { width, height });
            }
            this.#emit("metrics", {
                host: normalizeHostTelemetry(this.hostSpecs),
                specs: this.hostSpecs,
                uptime: this.uptimeSeconds(),
                width,
                height,
            });
        };
        emitCurrent();
        this.#metricsTimer = setInterval(emitCurrent, 4000);
        this.#metricsTimer?.unref?.();
    }

    #stopMetricsLoop() {
        if (this.#metricsTimer) {
            clearInterval(this.#metricsTimer);
            this.#metricsTimer = null;
        }
    }

    async stop() {
        return await this.disconnect();
    }

    async disconnect() {
        this.#stopMetricsLoop();
        if (this.rfb) {
            const active = this.rfb;
            this.rfb = null;
            try { active.disconnect(); } catch { /* ignore */ }
        }
        if (this.stageEl) {
            this.stageEl.hidden = true;
            this.stageEl.innerHTML = "";
        }
        this.startedAt = 0;
        if (this.state !== "stopped") {
            this.#setState("stopped");
        }
    }

    #setState(next) {
        this.state = next;
        this.#emit("state", { state: next });
    }

    #emit(name, detail) {
        this.dispatchEvent(new CustomEvent(name, { detail }));
    }
}
