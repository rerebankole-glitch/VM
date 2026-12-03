/**
 * Unified `noVNC` Cloud VM Engine (`@novnc/novnc` 1.7.0 RFB over WebSockets)
 * supporting 2-Cloud Switching (Render Free Docker + GitHub Codespaces 16 GB RAM),
 * Cross-Origin Codespace Bridging, Optional GitHub REST Auto-Wake, Smart Render Fallback,
 * and Zero-Expiration Manual Cloud Saves via Supabase Vault.
 */

export const NOVNC_VAULT_URL = "https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/novnc-save-vault";
export const DEFAULT_NOVNC_VAULT_URL = NOVNC_VAULT_URL;
export const RENDER_DEFAULT_URL = "https://antix-novnc-vm.onrender.com";
export const DEFAULT_GITHUB_REPO = "rerebankole-glitch/VM";
export const SAVE_KEY_STORAGE_ID = "antix-webvm:novnc-save-key:v1";

export const CLOUD_PROVIDER_QUOTAS = {
    render: {
        id: "render",
        name: "Render Cloud",
        hoursBadge: "750 hrs / mo Free",
        hoursDetail: "750 free instance hours every month (31.25 full days — more than 24/7 all month). Sleeps after 15 min idle & self-wakes automatically on Boot.",
        ramLabel: "8× AMD EPYC · Auto-Wake",
        requiresManualStart: false,
    },
    codespace: {
        id: "codespace",
        name: "GitHub Codespace",
        hoursBadge: "120 core-hrs / mo Free",
        hoursDetail: "120 free core-hours + 15 GB storage every month (= 30 hrs/mo on 4-core 16 GB RAM, or 60 hrs/mo on 2-core 8 GB RAM). Auto-falls back to Render when asleep!",
        ramLabel: "4 vCPU · 16 GB RAM",
        requiresManualStart: false,
    },
    wasm: {
        id: "wasm",
        name: "Browser WASM",
        hoursBadge: "∞ Unlimited hrs",
        hoursDetail: "100% local WebAssembly JIT + bare-metal ApexOS 64 inside your browser — uses 0 cloud hours.",
        ramLabel: "Local v86_64 · Offline",
        requiresManualStart: false,
    },
};

/**
 * Normalize any Render, GitHub Codespaces (`*.app.github.dev`), Hugging Face,
 * or raw `ws://` / `wss://` websockify URL into `{ ok, httpBase, wsUrl, apiQuery, host, hostLabel, ... }`.
 */
export function normalizeNoVncEndpoint(rawInput, pageProtocol = globalThis.location?.protocol || "https:") {
    const raw = String(rawInput || "").trim();
    if (!raw) {
        return {
            ok: false,
            reason: "Select Render Cloud or paste a GitHub Codespace port-7860 URL.",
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
            apiQuery: "",
            host,
            hostLabel: host,
            isHfSpace: true,
            isCodespace: false,
            isCodespaceBridge: false,
            isCloudWakeable: true,
        };
    }

    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
        ? raw
        : `${pageProtocol === "http:" && /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(raw) ? "http" : "https"}://${raw}`;

    let parsed;
    try {
        parsed = new URL(withScheme);
    } catch {
        return { ok: false, reason: "Invalid URL format. Expected `https://antix-novnc-vm.onrender.com` or `https://<codespace>-7860.app.github.dev`." };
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
                apiQuery: "",
                host,
                hostLabel: host,
                isHfSpace: true,
                isCodespace: false,
                isCodespaceBridge: false,
                isCloudWakeable: true,
            };
        }
        return {
            ok: false,
            reason: "Expected a valid cloud noVNC endpoint URL.",
        };
    }

    // 3. Convert a GitHub Codespaces editor URL `https://<name>.github.dev` -> `https://<name>-7860.app.github.dev`
    if (/^[a-z0-9-]+\.github\.dev$/i.test(parsed.hostname) && !/\.app\.github\.dev$/i.test(parsed.hostname)) {
        const csSlug = parsed.hostname.replace(/\.github\.dev$/i, "");
        const host = `${csSlug}-7860.app.github.dev`;
        return {
            ok: true,
            httpBase: `https://${host}`,
            wsUrl: `wss://${host}/websockify`,
            apiQuery: "",
            host,
            hostLabel: host,
            isHfSpace: false,
            isCodespace: true,
            isCodespaceBridge: false,
            isCloudWakeable: true,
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

    // GitHub Codespaces: strip `.preview.app.github.dev` -> `.app.github.dev`
    const effectiveHost = parsed.host.replace(/\.preview\.app\.github\.dev$/i, ".app.github.dev");
    const effectiveHostname = parsed.hostname.replace(/\.preview\.app\.github\.dev$/i, ".app.github.dev");
    const apiQuery = parsed.search || "";
    const upstreamParam = parsed.searchParams.get("upstream") || "";
    const isCodespace = /\.app\.github\.dev$/i.test(effectiveHostname);
    const isCodespaceBridge = Boolean(upstreamParam);

    let hostLabel = effectiveHost;
    if (isCodespaceBridge) {
        try {
            hostLabel = new URL(upstreamParam).host;
        } catch {
            hostLabel = upstreamParam;
        }
    }

    const httpBase = `${httpScheme}//${effectiveHost}${basePath}`;
    const wsUrl = `${wsScheme}//${effectiveHost}${wsPath}${apiQuery}`;
    const isCloudWakeable = !isCodespaceBridge && /\.(hf\.space|onrender\.com|app\.github\.dev|koyeb\.app|fly\.dev)$/i.test(effectiveHostname);

    return {
        ok: true,
        httpBase,
        wsUrl,
        apiQuery,
        host: effectiveHost,
        hostLabel,
        isHfSpace: /\.hf\.space$/i.test(effectiveHostname),
        isCodespace: isCodespace || isCodespaceBridge,
        isCodespaceBridge,
        isCloudWakeable,
    };
}

/**
 * Wrap a GitHub Codespaces port-7860 URL through the Render Origin-Bridge when the user
 * is viewing the unified website on a different origin (so GitHub's proxy never rejects
 * cross-origin WebSocket upgrades with HTTP 403).
 */
export function buildBridgedCodespaceEndpoint(
    codespaceUrl,
    {
        bridgeBaseUrl = RENDER_DEFAULT_URL,
        currentHostname = globalThis.location?.hostname || "",
    } = {},
) {
    const ep = normalizeNoVncEndpoint(codespaceUrl);
    if (!ep.ok) return ep;
    if (!ep.isCodespace || ep.isCodespaceBridge) return ep;
    if (currentHostname && currentHostname.toLowerCase() === ep.host.toLowerCase()) {
        return ep;
    }
    const cleanBridge = String(bridgeBaseUrl || RENDER_DEFAULT_URL).replace(/\/+$/, "");
    const bridgedRaw = `${cleanBridge}/websockify?upstream=${encodeURIComponent(ep.httpBase)}`;
    return normalizeNoVncEndpoint(bridgedRaw);
}

/**
 * Optional 0-click GitHub Codespace discovery & auto-wake via GitHub REST API (`api.github.com`).
 * Uses a user-supplied Personal Access Token stored strictly in browser localStorage.
 */
export async function wakeOrDiscoverGithubCodespace({
    token = "",
    repo = DEFAULT_GITHUB_REPO,
    currentUrl = "",
    fetchImpl = globalThis.fetch,
    signal,
    onStatus,
} = {}) {
    const cleanToken = String(token || "").trim();
    if (!cleanToken) {
        return { ok: false, reason: "no-token" };
    }
    const doFetch = (...args) => fetchImpl(...args);
    const headers = {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    };

    onStatus?.("Checking GitHub Codespaces status via GitHub API…");
    const listRes = await doFetch(`https://api.github.com/repos/${repo}/codespaces?per_page=10`, {
        method: "GET",
        headers,
        cache: "no-store",
        signal,
    });
    if (!listRes.ok) {
        return { ok: false, reason: `GitHub API HTTP ${listRes.status}` };
    }
    const listJson = await listRes.json().catch(() => ({}));
    const spaces = Array.isArray(listJson?.codespaces) ? listJson.codespaces : [];
    if (!spaces.length) {
        return { ok: false, reason: "no-codespace-found" };
    }

    // Prefer a Codespace matching currentUrl if specified, else pick the most recently used
    let chosen = spaces[0];
    if (currentUrl) {
        const match = spaces.find((cs) => currentUrl.toLowerCase().includes(String(cs.name || "").toLowerCase()));
        if (match) chosen = match;
    }

    const csName = chosen.name;
    const portUrl = `https://${csName}-7860.app.github.dev`;

    if (chosen.state !== "Available") {
        onStatus?.(`Auto-starting sleeping GitHub Codespace (${csName})…`);
        const startRes = await doFetch(`https://api.github.com/user/codespaces/${encodeURIComponent(csName)}/start`, {
            method: "POST",
            headers,
            signal,
        });
        if (!startRes.ok) {
            return { ok: false, reason: `Codespace start HTTP ${startRes.status}`, portUrl, name: csName };
        }
        // Poll until state === "Available" (up to ~45s)
        for (let i = 0; i < 22; i++) {
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            await new Promise((r) => setTimeout(r, 2000));
            onStatus?.(`Starting 16 GB GitHub Codespace… (${i + 1}/22)`);
            const pollRes = await doFetch(`https://api.github.com/user/codespaces/${encodeURIComponent(csName)}`, {
                method: "GET",
                headers,
                cache: "no-store",
                signal,
            });
            if (pollRes.ok) {
                const info = await pollRes.json().catch(() => null);
                if (info?.state === "Available") {
                    // Give port 7860 a brief moment to bind
                    await new Promise((r) => setTimeout(r, 1500));
                    return { ok: true, started: true, state: "Available", name: csName, portUrl };
                }
            }
        }
    }

    return { ok: true, started: false, state: chosen.state, name: csName, portUrl };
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
export async function fetchVaultSaveMeta(
    saveKey,
    { fetchImpl = globalThis.fetch, vaultUrl = NOVNC_VAULT_URL, ownerToken = "" } = {},
) {
    if (!saveKey || saveKey.length < 12) return { ok: false, exists: false };
    const doFetch = (...args) => fetchImpl(...args);
    const headers = { "X-Save-Key": saveKey };
    if (ownerToken) headers["X-Owner-Token"] = ownerToken;
    try {
        const res = await doFetch(`${vaultUrl}/meta`, {
            method: "GET",
            headers,
            cache: "no-store",
        });
        if (!res.ok) return { ok: false, exists: false };
        return await res.json();
    } catch {
        return { ok: false, exists: false };
    }
}

/** Download the last manually saved home archive, not the live running VM. */
export async function downloadVaultWorkspace(saveKey, {fetchImpl = globalThis.fetch, vaultUrl = NOVNC_VAULT_URL, ownerToken = ""} = {}) {
    if (!saveKey || saveKey.length < 12) throw new Error("Cloud save key is missing.");
    if (!ownerToken) throw new Error("Unlock the owner account before downloading.");
    const res = await fetchImpl(`${vaultUrl}/load`, {
        method: "GET", headers: {"X-Save-Key": saveKey, "X-Owner-Token": ownerToken}, cache: "no-store",
    });
    if (res.status === 404) throw new Error("No saved cloud workspace was found. Use Save VM first.");
    if (res.status === 401 || res.status === 403) throw new Error("Owner authentication required. Unlock and try again.");
    if (!res.ok) throw new Error(`Cloud backup download failed (HTTP ${res.status}).`);
    const type = res.headers.get("content-type") || "";
    if (!type.toLowerCase().startsWith("application/gzip")) throw new Error("The vault did not return a gzip archive.");
    const archive = await res.blob();
    if (!archive.size) throw new Error("The cloud backup archive is empty.");
    return archive;
}

let cachedRfbClassPromise = null;

async function loadRfbClass() {
    if (!cachedRfbClassPromise) {
        cachedRfbClassPromise = import("../assets/novnc/core/rfb.js?render-perf=1").then((m) => m.default || m.RFB || m);
    }
    return cachedRfbClassPromise;
}

function normalizeHostTelemetry(specs) {
    if (!specs || typeof specs !== "object") return null;
    const src = specs.host && typeof specs.host === "object" ? specs.host : specs;
    const limitMB = Number(src.containerRamLimitMB);
    const ramTotalMB = limitMB > 0 ? limitMB : (Number(src.ramTotalMB) || 0);
    const ramUsedMB = limitMB > 0 && src.containerRamUsedMB != null
        ? Number(src.containerRamUsedMB)
        : (src.ramUsedMB != null
            ? Number(src.ramUsedMB)
            : (src.ramAvailMB != null ? Math.max(0, ramTotalMB - Number(src.ramAvailMB)) : 0));
    const diskTotalGB = Number(src.diskTotalGB) || 0;
    const diskUsedGB = src.diskUsedGB != null
        ? Number(src.diskUsedGB)
        : (src.diskFreeGB != null ? Math.max(0, Number((diskTotalGB - Number(src.diskFreeGB)).toFixed(1))) : 0);
    return {
        cpus: Number(src.cpus || src.cpuCores) || 0,
        cpuQuota: Number(src.containerCpuQuotaCores) > 0 ? Number(src.containerCpuQuotaCores) : null,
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
        wakeRetryDelayMs = 1400,
    } = {}) {
        super();
        this.stageEl = container || null;
        this.viewport = viewport || null;
        this.RFBCtor = RFBCtor;
        this.rfbFactory = rfbFactory;
        this.fetchImpl = (...args) => fetchImpl(...args);
        this.wakeRetryDelayMs = wakeRetryDelayMs;
        this.rfb = null;
        this.state = "stopped"; // stopped | starting | running | error
        this.endpoint = null;
        this.saveKey = "";
        this.ownerToken = "";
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

    async wakeBackend(endpoint, saveKey, { autoRestore = true, ownerToken = "", signal, onStatus } = {}) {
        const wakeUrl = `${endpoint.httpBase}/api/wake${endpoint.apiQuery || ""}`;
        const maxAttempts = endpoint.isCodespaceBridge ? 2 : (endpoint.isCloudWakeable ? 28 : 2);
        const effectiveKey = autoRestore ? saveKey : "";
        const headers = {};
        if (effectiveKey) headers["X-Save-Key"] = effectiveKey;
        if (ownerToken) headers["X-Owner-Token"] = ownerToken;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            if (attempt > 0) {
                onStatus?.(`Waking Cloud VM container… (${attempt}/${maxAttempts})`);
            }
            try {
                const res = await this.fetchImpl(wakeUrl, {
                    method: "POST",
                    headers,
                    cache: "no-store",
                    signal,
                });
                if (res.status === 503) {
                    const body = await res.json().catch(() => null);
                    if (body?.code === "AUTH_SERVICE_UNAVAILABLE") {
                        const error = new Error(body.error || "Owner verification is temporarily unavailable. Try again later.");
                        error.code = "AUTH_SERVICE_UNAVAILABLE";
                        throw error;
                    }
                }
                if (res.status === 401) {
                    const authErr = new Error("Owner password session expired — please unlock again.");
                    authErr.code = "OWNER_AUTH_REQUIRED";
                    throw authErr;
                }
                if (res.ok) {
                    const data = await res.json().catch(() => null);
                    if (data && data.ok) {
                        this.hostSpecs = data;
                        return data;
                    }
                }
                if (res.status === 502 && endpoint.isCodespaceBridge) {
                    const errBody = await res.json().catch(() => null);
                    if (errBody?.codespaceSleeping) {
                        const sleepErr = new Error(errBody.error || "GitHub Codespace is currently asleep.");
                        sleepErr.code = "CODESPACE_SLEEPING";
                        throw sleepErr;
                    }
                }
                if (res.status === 404 || res.status === 405) {
                    return null;
                }
            } catch (err) {
                if (
                    err?.name === "AbortError"
                    || signal?.aborted
                    || err?.code === "CODESPACE_SLEEPING"
                    || err?.code === "OWNER_AUTH_REQUIRED"
                    || err?.code === "AUTH_SERVICE_UNAVAILABLE"
                ) {
                    throw err;
                }
                if (!endpoint.isCloudWakeable && attempt >= 1) return null;
            }
            await new Promise((r) => setTimeout(r, this.wakeRetryDelayMs));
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
        ownerToken = "",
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

        // Owner gate: every Cloud backend (Render, Codespace, bridge) runs the
        // gated server.py, so a boot without a session token can never reach
        // /api/wake or the WebSocket — fail into the lock screen BEFORE waking.
        if ((normalized.isCloudWakeable || normalized.isCodespaceBridge) && !ownerToken) {
            this.#setState("error");
            const authErr = new Error(
                "Owner password session required — unlock the workstation before booting the Cloud VM.",
            );
            authErr.code = "OWNER_AUTH_REQUIRED";
            throw authErr;
        }

        this.endpoint = normalized;
        this.saveKey = saveKey || "";
        this.ownerToken = ownerToken || "";
        this.#setState("starting");

        const t0 = performance.now();
        onStatus?.(`Connecting to ${normalized.hostLabel || normalized.host}…`);

        let wakeData;
        try {
            wakeData = await this.wakeBackend(normalized, this.saveKey, {
                autoRestore,
                ownerToken: this.ownerToken,
                signal,
                onStatus,
            });
        } catch (err) {
            // Never leave state stuck at "starting" — that would make
            // isAnyVmActive() true and silently swallow every retry.
            if (err?.name === "AbortError" || signal?.aborted) {
                this.#setState("stopped");
            } else {
                this.#setState("error");
            }
            throw err;
        }
        if (signal?.aborted) {
            this.#setState("stopped");
            throw new DOMException("Aborted", "AbortError");
        }

        if (wakeData == null && (normalized.isCloudWakeable || normalized.isCodespaceBridge)) {
            this.#setState("error");
            const wakeErr = new Error(
                `Cloud VM at ${normalized.hostLabel || normalized.host} did not respond to /api/wake after repeated attempts — ` +
                "the container may still be starting. Wait a moment and try Boot again.",
            );
            wakeErr.code = "CLOUD_WAKE_FAILED";
            throw wakeErr;
        }

        const stage = this.#ensureStage();
        if (stage) {
            stage.innerHTML = "";
            stage.hidden = false;
        }

        onStatus?.("Opening noVNC desktop stream…");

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
                    const timeoutErr = new Error(`Timed out connecting to noVNC at ${normalized.hostLabel || normalized.host}.`);
                    if (normalized.isCodespace) timeoutErr.code = "CODESPACE_SLEEPING";
                    reject(timeoutErr);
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
                const isRender = /\.onrender\.com(?::\d+)?$/i.test(normalized.host) && !normalized.isCodespaceBridge;
                // Cap large fullscreen sessions on Render; smaller windows still
                // resize normally. The browser scales the bounded framebuffer.
                rfb.maxRemoteWidth = isRender ? 1366 : 0;
                rfb.maxRemoteHeight = isRender ? 768 : 0;
                rfb.scaleViewport = Boolean(scaleViewport);
                rfb.resizeSession = Boolean(resizeSession);
                rfb.clipViewport = false;
                // Preserve guest cursor shapes; show a visible dot when the server sends none.
                rfb.showDotCursor = true;
                // Reduce image bandwidth on Render without forcing expensive
                // high-level compression on its small CPU quota.
                rfb.qualityLevel = isRender ? 6 : 8;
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
                    const detail = ev?.detail || {};
                    const clean = Boolean(detail.clean);
                    this.#stopMetricsLoop();
                    if (this.stageEl) this.stageEl.hidden = true;
                    this.rfb = null;
                    if (!settled) {
                        settled = true;
                        if (timer) clearTimeout(timer);
                        signal?.removeEventListener?.("abort", onAbort);
                        this.#setState("error");
                        const host = normalized.hostLabel || normalized.host;
                        const closeCode = Number(detail.code) || 0;
                        const closeReason = String(detail.closeReason || "").trim();
                        const failReason = String(detail.reason || "").trim();
                        const wsErr = new Error(`Could not establish noVNC WebSocket to ${host}.`);
                        const vncNotReady =
                            closeCode === 1011
                            || /1011|VNC server unavailable/i.test(`${closeReason} ${failReason}`);
                        if (vncNotReady) {
                            wsErr.message =
                                `Could not establish noVNC WebSocket to ${host} — the VNC desktop inside the ` +
                                `Cloud VM is not ready yet (${failReason || closeReason || "server still starting"}). ` +
                                "Give it a few seconds and try Boot again.";
                            wsErr.code = "VNC_UNAVAILABLE";
                        } else if (failReason || closeReason) {
                            wsErr.message =
                                `Could not establish noVNC WebSocket to ${host} — ${failReason || closeReason}` +
                                `${closeCode && !failReason ? ` (code ${closeCode})` : ""}.`;
                        }
                        if (normalized.isCodespace && !wsErr.code) wsErr.code = "CODESPACE_SLEEPING";
                        reject(wsErr);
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
                const wsConnectUrl = this.ownerToken
                    ? `${normalized.wsUrl}${normalized.wsUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(this.ownerToken)}`
                    : normalized.wsUrl;
                const created = this.rfbFactory
                    ? this.rfbFactory(stage, wsConnectUrl, rfbOptions)
                    : new RfbClass(stage, wsConnectUrl, rfbOptions);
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

    async saveWorkspace({ label = "antiX 16GB Cloud VM", allowOverwriteAfterRestoreFailure = false } = {}) {
        if (!this.endpoint) throw new Error("Connect to the noVNC Cloud VM first.");
        if (!this.saveKey) throw new Error("Missing cloud Save Key.");
        const headers = {
            "X-Save-Key": this.saveKey,
            "X-Save-Label": label,
        };
        if (this.ownerToken) headers["X-Owner-Token"] = this.ownerToken;
        if (allowOverwriteAfterRestoreFailure) headers["X-Allow-Overwrite-After-Restore-Failure"] = "yes";
        const res = await this.fetchImpl(`${this.endpoint.httpBase}/api/save${this.endpoint.apiQuery || ""}`, {
            method: "POST",
            headers,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
            const error = new Error(data?.error || `Save failed with HTTP ${res.status}.`);
            if (res.status === 409 && data?.code === "RESTORE_FAILED") error.code = "RESTORE_FAILED";
            throw error;
        }
        const meta = data.meta || data.vault?.meta || null;
        return {
            ...data,
            sizeBytes: data.sizeBytes || meta?.sizeBytes || 0,
            vault: data.vault || (meta ? { meta } : null),
        };
    }

    async applyDesktopStyle() {
        if (!this.isRunning || !this.endpoint) throw new Error("Connect the cloud desktop first.");
        if (!this.ownerToken) throw new Error("Unlock the private workstation first.");
        const res = await this.fetchImpl(`${this.endpoint.httpBase}/api/exec${this.endpoint.apiQuery || ""}`, {
            method: "POST",
            headers: {"Content-Type": "application/json", "X-Owner-Token": this.ownerToken},
            // A fixed command, never user-provided shell input. The server chooses
            // VM_WEB_ROOT for Render or Codespaces.
            body: JSON.stringify({command: 'sh "${VM_WEB_ROOT:?}/assets/desktop/apply-theme.sh"'}),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok || data.exitCode !== 0) {
            throw new Error(data?.stderr?.trim() || data?.error || `Desktop style failed (HTTP ${res.status}).`);
        }
        return data;
    }

    async restartDesktop() {
        if (!this.rfb) throw new Error("noVNC is not connected.");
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
        if (!this.isRunning || !this.rfb?.clipboardPasteFrom) throw new Error("Connect the cloud desktop first.");
        const value = String(text || "");
        if (!value) throw new Error("Enter text to send.");
        if (value.length > 1000000) throw new Error("Text is too long (limit: 1,000,000 characters).");
        // Legacy RFB clipboard messages are Latin-1 only; noVNC would
        // otherwise silently replace unsupported characters with question marks.
        const unicode = this.rfb._clipboardServerCapabilitiesFormats?.[1]
            && this.rfb._clipboardServerCapabilitiesActions?.[1 << 27];
        if (!unicode && /[^\x00-\xff]/.test(value)) {
            throw new Error("This VM connection does not support Unicode clipboard text. Use Latin-1 text or a compatible server.");
        }
        this.rfb.clipboardPasteFrom(value);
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
                const res = await this.fetchImpl(
                    `${this.endpoint.httpBase}/api/health${this.endpoint.apiQuery || ""}`,
                    { cache: "no-store" },
                );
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
