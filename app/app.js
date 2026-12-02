/**
 * Main UI controller for antiX Linux & ApexOS 64 WebVM.
 *
 * Features:
 * - Zero-friction Saved VM workflow: gzip-compressed IndexedDB checkpoints (`autosave:<editionId>`)
 *   that resume straight into your live desktop simply by clicking Start on the website
 *   (plus optional 0-click Auto-Start on Visit & graceful Save-on-Power-Off)
 * - Hardware Overdrive up to v86_64 architectural limits: 16 GB Memory64 RAM, 256 MB Bochs SVGA VRAM,
 *   64 GB Sparse SSD, VirtIO-Balloon, VirtIO-9P live host<->guest file share, SB16 audio, 9000 MTU VirtIO-Net
 * - Custom bare-metal x86_64 operating system (`ApexOS 64`) bootable in ~1.1s alongside antiX Linux
 * - Built-in OS Compatibility Matrix & Hardware Limits guide
 */

import {
    changeOwnerPassword,
    clearOwnerToken,
    fetchOwnerAuthStatus,
    getStoredOwnerToken,
    loginOwnerPassword,
    setupOwnerPassword,
} from "./auth.js";
import {
    ANTIX_BOOT_PRESETS,
    CATALOG,
    COMPATIBLE_OS_MATRIX,
    DEFAULT_BOOT_PROFILE_ID,
    HARDWARE_CEILINGS,
    getBootPreset,
    getDefaultEntry,
    getEntry,
} from "./catalog.js";
import { FusionOsEngine } from "./fusion-os.js";
import {
    BOOT_ORDERS,
    CPUID_LEVEL_CHOICES,
    CPU_MODES,
    DISK_CHOICES_GB,
    HARDWARE_PRESETS,
    MEM64_THRESHOLD_MB,
    MEMORY_CHOICES_MB,
    NETWORK_PRESETS,
    SNAPSHOT_MAX_RAM_MB,
    VGA_CHOICES_MB,
    VmEngine,
    supportsWasmMem64,
} from "./engine.js";
import {
    buildAntiXCmdline,
    computeSquashfsWarmRegions,
    createRangeReaderFromMedia,
    inspectIsoBootLayout,
    loadDirectKernelAssets,
} from "./iso9660.js";
import { ScreenInput } from "./input.js?paste=1";
import { sendPasteToGuest } from "./paste.js?v=1";
import {
    CLOUD_PROVIDER_QUOTAS,
    NoVncEngine,
    RENDER_DEFAULT_URL,
    buildBridgedCodespaceEndpoint,
    fetchVaultSaveMeta,
    downloadVaultWorkspace,
    getOrCreateSaveKey,
    normalizeNoVncEndpoint,
    wakeOrDiscoverGithubCodespace,
} from "./novnc.js?vm-update=1";
import { SessionStore, autoSaveIdFor } from "./sessions.js";
import {
    fetchWithProgress,
    inferDeviceFromName,
    probeRemoteUrl,
    resolveDiskSource,
    resolveEditionStream,
    validateRemoteUrl,
} from "./sources.js";
import { IsoBlockCache, SparseDiskBuffer } from "./storage.js";
import {
    downloadBlob,
    escapeHtml,
    fileNameFromUrl,
    fmtBytes,
    fmtDuration,
    readStoredJson,
    storeJson,
    throttle,
} from "./util.js";

const PREFS_KEY = "antix-webvm:prefs:v4";
const PRIMARY_SSD_ID = "antix-primary-ssd";
const APEX_SSD_ID = "apex-os-primary-ssd";
const AUTOSAVE_INTERVAL_MS = 180_000; // 3 minutes

const $ = (id) => document.getElementById(id);

const dom = {
    appShell: $("app-shell"),
    ownerLockScreen: $("owner-lock-screen"),
    ownerLockBadge: $("owner-lock-badge"),
    ownerLockTitle: $("owner-lock-title"),
    ownerLockSub: $("owner-lock-sub"),
    ownerLockForm: $("owner-lock-form"),
    ownerPasswordInput: $("owner-password-input"),
    ownerConfirmGroup: $("owner-confirm-group"),
    ownerConfirmInput: $("owner-confirm-input"),
    ownerLockError: $("owner-lock-error"),
    btnOwnerSubmit: $("btn-owner-submit"),

    editionSelect: $("edition-select"),
    vmStateBadge: $("vm-state-badge"),
    vmStateLabel: $("vm-state-label"),
    btnBoot: $("btn-boot"),
    btnQuickSave: $("btn-quick-save"),
    btnPause: $("btn-pause"),
    btnRestart: $("btn-restart"),
    btnStop: $("btn-stop"),
    guestToolsMenu: $("guest-tools-menu"),
    btnPaste: $("btn-paste"),
    btnApplyDesktopStyle: $("btn-apply-desktop-style"),
    consolePaste: $("console-paste"),
    pasteDialog: $("paste-dialog"),
    pasteText: $("paste-text"),
    pasteHelp: $("paste-help"),
    pasteStatus: $("paste-status"),
    pasteRead: $("paste-read"),
    pasteSend: $("paste-send"),
    pasteClose: $("paste-close"),
    btnSendEnter: $("btn-send-enter"),
    btnCad: $("btn-cad"),
    btnLockMouse: $("btn-lock-mouse"),
    consoleMouseLock: $("console-mouse-lock"),
    btnScaleToggle: $("btn-scale-toggle"),
    btnAudioToggle: $("btn-audio-toggle"),
    btnScreenshot: $("btn-screenshot"),
    btnFullscreen: $("btn-fullscreen"),
    btnOsGuide: $("btn-os-guide"),
    btnSettings: $("btn-settings"),
    btnLockSite: $("btn-lock-site"),

    viewport: $("viewport"),
    screenContainer: $("screen_container"),
    novncContainer: $("novnc_container"),
    fusionContainer: $("fusion_container"),
    alertBanner: $("alert-banner"),
    alertText: $("alert-text"),
    btnDismissAlert: $("btn-dismiss-alert"),

    idleCard: $("idle-card"),
    launchEyebrow: $("launch-eyebrow"),
    launchTitle: $("launch-title"),
    launchArch: $("launch-arch"),
    launchSummary: $("launch-summary"),
    novncCloudPanel: $("novnc-cloud-panel"),
    novncStatusPill: $("novnc-status-pill"),
    cloudProviderGrid: $("cloud-provider-grid"),
    btnProviderRender: $("btn-provider-render"),
    btnProviderCodespace: $("btn-provider-codespace"),
    btnProviderWasm: $("btn-provider-wasm"),
    codespaceSubstatus: $("codespace-substatus"),
    novncUrlInput: $("novnc-url-input"),
    ghCodespaceTokenInput: $("gh-codespace-token-input"),
    btnNovncConnect: $("btn-novnc-connect"),
    btnNovncClear: $("btn-novnc-clear"),
    novncSetupDetails: $("novnc-setup-details"),
    savedVmBanner: $("saved-vm-banner"),
    savedVmText: $("saved-vm-text"),
    chkHeroAutoresume: $("chk-hero-autoresume"),
    editionTabs: $("edition-tabs"),
    specCpu: $("spec-cpu"),
    specRam: $("spec-ram"),
    specSsd: $("spec-ssd"),
    specLogin: $("spec-login"),
    bootProfileBar: $("boot-profile-bar"),
    bootProfileHeading: $("boot-profile-heading"),
    btnHeroBest: $("btn-hero-best"),
    bestNotes: $("best-settings-notes"),
    gpuEmuMode: $("gpu-emu-mode"),
    gpuEmuNotes: $("gpu-emu-notes"),
    bootProfilePills: $("boot-profile-pills"),
    sourceIndicator: $("source-indicator"),
    turboCacheBadge: $("turbo-cache-badge"),
    btnClearLocalSource: $("btn-clear-local-source"),
    btnHeroBoot: $("btn-hero-boot"),
    btnOsLaunch: $("btn-os-launch"),
    btnOsConsole: $("btn-os-console"),
    btnHeroX11Boot: $("btn-hero-x11-boot"),
    btnHeroColdBoot: $("btn-hero-cold-boot"),
    btnHeroResume: $("btn-hero-resume"),
    quickIsoInput: $("quick-iso-input"),

    loadingOverlay: $("loading-overlay"),
    loadingTitle: $("loading-title"),
    loadingDetail: $("loading-detail"),
    loadingBar: $("loading-bar"),
    dropOverlay: $("drop-overlay"),

    capturePill: $("capture-pill"),
    metricCpu: $("metric-cpu"),
    metricRam: $("metric-ram"),
    metricSsd: $("metric-ssd"),
    metricStream: $("metric-stream"),
    metricDisplay: $("metric-display"),
    metricSave: $("metric-save"),
    metricUptime: $("metric-uptime"),

    drawerBackdrop: $("drawer-backdrop"),
    settingsDrawer: $("settings-drawer"),
    btnCloseDrawer: $("btn-close-drawer"),

    ownerOldPassword: $("owner-old-password"),
    ownerNewPassword: $("owner-new-password"),
    btnChangeOwnerPassword: $("btn-change-owner-password"),
    btnDrawerLock: $("btn-drawer-lock"),

    autosaveBadge: $("autosave-badge"),
    novncSaveKeyInput: $("novnc-save-key-input"),
    btnCopySaveKey: $("btn-copy-save-key"),
    chkAutosaveVm: $("chk-autosave-vm"),
    chkAutoresumeVisit: $("chk-autoresume-visit"),

    mem64Badge: $("mem64-badge"),
    btnPresetBalanced: $("btn-preset-balanced"),
    btnPresetOverdrive: $("btn-preset-overdrive"),
    btnPresetExtreme: $("btn-preset-extreme"),
    cpuModeSelect: $("cpu-mode-select"),
    ramSelect: $("ram-select"),
    vgaSelect: $("vga-select"),
    scaleFilterSelect: $("scale-filter-select"),
    cpuidLevelSelect: $("cpuid-level-select"),
    bootOrderSelect: $("boot-order-select"),
    chkAcpi: $("chk-acpi"),
    chkVirtioBalloon: $("chk-virtio-balloon"),
    chkEnableAudio: $("chk-enable-audio"),
    chkVirtioGpu: $("chk-virtio-gpu"),

    isoCacheBadge: $("iso-cache-badge"),
    sourceModeSelect: $("source-mode-select"),
    sourceFileGroup: $("source-file-group"),
    drawerFileInput: $("drawer-file-input"),
    drawerFileSummary: $("drawer-file-summary"),
    sourceUrlGroup: $("source-url-group"),
    customIsoUrl: $("custom-iso-url"),
    btnProbeUrl: $("btn-probe-url"),
    probeStatus: $("probe-status"),
    bootModeSelect: $("boot-mode-select"),
    kernelChoiceGroup: $("kernel-choice-group"),
    kernelChoiceSelect: $("kernel-choice-select"),
    customCmdlineInput: $("custom-cmdline-input"),
    chkPersistIso: $("chk-persist-iso"),
    btnClearIsoCache: $("btn-clear-iso-cache"),
    editionLinks: $("edition-links"),
    cheatcodeButtons: $("cheatcode-buttons"),

    ssdUsageLabel: $("ssd-usage-label"),
    diskSizeSelect: $("disk-size-select"),
    btnExportSsd: $("btn-export-ssd"),
    btnWipeSsd: $("btn-wipe-ssd"),
    chkEnable9p: $("chk-enable-9p"),
    sharedFileInput: $("shared-file-input"),
    sharedReadInput: $("shared-read-input"),
    btnPull9p: $("btn-pull-9p"),
    btnShareTheme: $("btn-share-theme"),

    netModeSelect: $("net-mode-select"),
    nicSelect: $("nic-select"),
    relayUrlGroup: $("relay-url-group"),
    relayUrlInput: $("relay-url-input"),
    netModeHint: $("net-mode-hint"),

    snapshotNameInput: $("snapshot-name-input"),
    btnSaveSnapshot: $("btn-save-snapshot"),
    btnExportSnapshot: $("btn-export-snapshot"),
    btnDownloadCloudBackup: $("btn-download-cloud-backup"),
    importSnapshotInput: $("import-snapshot-input"),
    snapshotList: $("snapshot-list"),

    osGuideSection: $("os-guide-section"),
    osMatrixList: $("os-matrix-list"),
    hwCeilingsList: $("hw-ceilings-list"),

    serialOutput: $("serial-output"),
    serialForm: $("serial-form"),
    serialInput: $("serial-input"),
    btnSendSerial: $("btn-send-serial"),
    btnSendTextClipboard: $("btn-send-text-clipboard"),
    btnClearSerial: $("btn-clear-serial"),
    eventLog: $("event-log"),
};

const mem64Supported = supportsWasmMem64();
const isoCache = new IsoBlockCache();
const sessionStore = new SessionStore();
const engine = new VmEngine({ screenContainer: dom.screenContainer });
const novncEngine = new NoVncEngine({ container: dom.novncContainer });
const fusionEngine = new FusionOsEngine({
    container: dom.fusionContainer,
    onLaunchX11: () => {
        if (!fusionEngine.isActive) return;
        powerOffMachine()
            .then(() => bootNoVncMachine({ autoRestore: true }))
            .catch((err) => showAlert(err?.message || String(err)));
    },
    onLockRequest: () => {
        lockOwnerWorkstation().catch(() => {});
    },
    onSaveRequest: () => {
        saveFusionCloudState().catch((err) => showAlert(err?.message || String(err)));
    },
});

const isNodeRuntime = typeof process !== "undefined" && Boolean(process?.versions?.node);
const savedPrefs = readStoredJson(PREFS_KEY, readStoredJson("antix-webvm:prefs:v3", {}));
const initialEntry = isNodeRuntime
    ? (getEntry(savedPrefs.editionId) || getDefaultEntry())
    : getEntry("antix-26.1-x64-full");
const currentHost = globalThis.location?.hostname || "";
const isOnCodespaceOrigin = /\.app\.github\.dev$/i.test(currentHost);
const isOnRenderOrigin = /\.onrender\.com$/i.test(currentHost);

const defaultRenderUrl = isOnRenderOrigin ? globalThis.location.origin : RENDER_DEFAULT_URL;
const cleanedSavedNovnc = /rerebankole[/-]antix-vnc/i.test(savedPrefs.novncUrl || "")
    ? ""
    : (savedPrefs.novncUrl || "");
const savedCodespaceUrl = isOnCodespaceOrigin
    ? globalThis.location.origin
    : (savedPrefs.codespaceUrl || (/\.app\.github\.dev/i.test(cleanedSavedNovnc) ? cleanedSavedNovnc : ""));
const initialProvider = isNodeRuntime
    ? "wasm"
    : (["render", "codespace", "wasm"].includes(savedPrefs.cloudProvider)
        ? savedPrefs.cloudProvider
        : (savedPrefs.novncDisabled ? "wasm" : (isOnCodespaceOrigin ? "codespace" : "render")));

function resolveProviderRawUrl(provider, renderUrl, codespaceUrl) {
    if (provider === "wasm") return "";
    if (provider === "codespace") {
        if (codespaceUrl) {
            const bridged = buildBridgedCodespaceEndpoint(codespaceUrl, {
                bridgeBaseUrl: renderUrl || RENDER_DEFAULT_URL,
                currentHostname: currentHost,
            });
            if (bridged.ok) return bridged.wsUrl;
        }
        // Fallback to Render so Boot always works even if Codespace URL isn't entered yet
        return renderUrl || RENDER_DEFAULT_URL;
    }
    return renderUrl || RENDER_DEFAULT_URL;
}

const state = {
    ownerToken: getStoredOwnerToken(),
    ownerInitialized: false,
    ownerLocked: !isNodeRuntime,

    editionId: initialEntry.id,
    cloudProvider: initialProvider, // render | codespace | wasm
    renderUrl: savedPrefs.renderUrl || defaultRenderUrl,
    codespaceUrl: savedCodespaceUrl,
    ghCodespaceToken: savedPrefs.ghCodespaceToken || "",
    novncDisabled: initialProvider === "wasm",
    novncUrl: resolveProviderRawUrl(initialProvider, savedPrefs.renderUrl || defaultRenderUrl, savedCodespaceUrl),
    novncSaveKey: getOrCreateSaveKey(savedPrefs.novncSaveKey || ""),
    novncCloudMeta: null,
    novncVaultStatus: "unknown",
    savingNovnc: false,
    novncRestoreFailed: false,
    savingFusion: false,

    sourceMode: "stream", // stream | file | url
    localFile: null,
    customUrl: savedPrefs.customUrl || "",
    probedCustomUrl: null,
    bootMode: savedPrefs.bootMode === "bios" ? "bios" : "direct",
    bootProfileId: getBootPreset(savedPrefs.bootProfileId).id || DEFAULT_BOOT_PROFILE_ID,
    kernelChoice: savedPrefs.kernelChoice === "modern" ? "modern" : "default",
    customCmdline: savedPrefs.customCmdline || "",
    persistIsoCache: savedPrefs.persistIsoCache ?? true,

    autoSaveVm: false, // Saves only when explicitly requested.
    autoResumeVisit: savedPrefs.autoResumeVisit ?? false,

    cpuMode: savedPrefs.cpuMode || "performance",
    memoryMB: savedPrefs.memoryMB || initialEntry.ramMB,
    vgaMB: savedPrefs.vgaMB || initialEntry.vgaMB,
    scaleFilter: savedPrefs.scaleFilter === "pixelated" ? "pixelated" : "auto",
    cpuidLevel: Number(savedPrefs.cpuidLevel) || 0,
    diskGB: savedPrefs.diskGB ?? initialEntry.diskGB,
    bootOrder: savedPrefs.bootOrder || "cdrom-first",
    acpi: savedPrefs.acpi ?? initialEntry.acpi,
    virtioBalloon: savedPrefs.virtioBalloon ?? true,
    enable9p: savedPrefs.enable9p ?? true,
    enableAudio: savedPrefs.enableAudio ?? true,
    audioMuted: savedPrefs.audioMuted ?? false,
    virtioGpu: savedPrefs.virtioGpu ?? false,
    netMode: savedPrefs.netMode || "fetch",
    nicType: savedPrefs.nicType === "virtio" ? "virtio" : (initialEntry.nicType || "ne2k"),
    mtu: Number(savedPrefs.mtu) || 0,
    relayUrl: savedPrefs.relayUrl || "",

    ssdAllocatedBytes: 0,
    activeSsd: null,
    bootAbort: null,
    bootStartedAt: 0,
    editionSnapshot: null,
    latestSnapshot: null,
    lastSavedAt: 0,
    savingCheckpoint: false,
};

function getNovncEndpoint() {
    return normalizeNoVncEndpoint(state.novncUrl);
}

function isNovncConfigured() {
    return state.cloudProvider !== "wasm" && getNovncEndpoint().ok;
}

function isAnyVmActive() {
    return engine.isActive || novncEngine.isActive || fusionEngine.isActive;
}

function getActiveCloudHttpEndpoint() {
    if (state.cloudProvider === "wasm" || state.ownerLocked) return null;
    const ep = getNovncEndpoint();
    return ep.ok ? ep : null;
}

function showOwnerLockScreen({ initialized = state.ownerInitialized, message = "" } = {}) {
    state.ownerInitialized = Boolean(initialized);
    state.ownerLocked = true;
    if (dom.appShell) dom.appShell.dataset.locked = "true";
    if (dom.ownerLockScreen) dom.ownerLockScreen.hidden = false;
    if (dom.ownerConfirmGroup) dom.ownerConfirmGroup.hidden = Boolean(initialized);
    if (dom.ownerLockBadge) {
        dom.ownerLockBadge.textContent = initialized ? "Owner-Only Security" : "First-Time Owner Setup";
    }
    if (dom.ownerLockTitle) {
        dom.ownerLockTitle.textContent = initialized
            ? "Unlock Your Private Workstation"
            : "Create Your Owner Password";
    }
    if (dom.ownerLockSub) {
        dom.ownerLockSub.textContent = initialized
            ? "Enter your owner password to unlock your workstation and cloud save vault."
            : "Choose a private owner password (6+ characters). Once set, nobody else can unlock your website, Cloud VMs, or saved files.";
    }
    if (dom.btnOwnerSubmit) {
        dom.btnOwnerSubmit.textContent = initialized
            ? "Unlock Workstation"
            : "Set Owner Password & Unlock";
    }
    if (dom.ownerLockError) {
        if (message) {
            dom.ownerLockError.hidden = false;
            dom.ownerLockError.textContent = message;
        } else {
            dom.ownerLockError.hidden = true;
            dom.ownerLockError.textContent = "";
        }
    }
    setTimeout(() => dom.ownerPasswordInput?.focus?.(), 30);
}

function unlockOwnerWorkstation(token = state.ownerToken) {
    state.ownerToken = token || getStoredOwnerToken();
    state.ownerInitialized = true;
    state.ownerLocked = false;
    if (dom.appShell) dom.appShell.dataset.locked = "false";
    if (dom.ownerLockScreen) dom.ownerLockScreen.hidden = true;
    if (dom.ownerLockError) dom.ownerLockError.hidden = true;
    if (dom.ownerPasswordInput) dom.ownerPasswordInput.value = "";
    if (dom.ownerConfirmInput) dom.ownerConfirmInput.value = "";
    refreshNoVncVaultMeta().catch(() => {});
}

async function lockOwnerWorkstation(reason = "") {
    if (isAnyVmActive()) {
        await powerOffMachine().catch(() => {});
    }
    setDrawerOpen(false);
    clearOwnerToken();
    state.ownerToken = "";
    showOwnerLockScreen({ initialized: state.ownerInitialized || true, message: reason });
}

async function initOwnerAuthGate() {
    if (isNodeRuntime || !dom.ownerLockScreen) {
        state.ownerLocked = false;
        if (dom.appShell) dom.appShell.dataset.locked = "false";
        return true;
    }
    if (dom.appShell) dom.appShell.dataset.locked = "true";
    try {
        const status = await fetchOwnerAuthStatus({ token: state.ownerToken });
        state.ownerInitialized = Boolean(status.initialized);
        if (status.authenticated && state.ownerToken) {
            unlockOwnerWorkstation(state.ownerToken);
            return true;
        }
        showOwnerLockScreen({ initialized: state.ownerInitialized });
        return false;
    } catch {
        // If offline/unreachable, still require setup or local password prompt
        showOwnerLockScreen({
            initialized: Boolean(state.ownerToken),
            message: "Connecting to Owner Security Vault… enter your password to continue.",
        });
        return false;
    }
}

async function refreshNoVncVaultMeta() {
    if (!isNovncConfigured() || isNodeRuntime || state.ownerLocked) {
        state.novncCloudMeta = null;
        return null;
    }
    try {
        const res = await fetchVaultSaveMeta(state.novncSaveKey, {
            ownerToken: state.ownerToken,
        });
        state.novncVaultStatus = res.ok ? (res.exists ? "saved" : "empty") : "unavailable";
        state.novncCloudMeta = res.exists ? res.meta : null;
        syncSavedVmButtons();
        return state.novncCloudMeta;
    } catch (err) {
        if (err?.code === "OWNER_AUTH_REQUIRED" || /OWNER_AUTH_REQUIRED/i.test(err?.message || "")) {
            showOwnerLockScreen({
                initialized: true,
                message: "Your owner session expired — please unlock with your password.",
            });
        }
        return null;
    }
}

/** Pre-warmed ApexOS 64 kernel ArrayBuffers keyed by localBzImageUrl. */
const apexKernelCache = new Map();
/** Editions whose Linux kernel + initramfs have already been verified in IndexedDB this session. */
const prewarmedEditions = new Set();
let idleWarmupTimer = 0;
let idleWarmupAbort = null;

function cancelIdleWarmup() {
    if (idleWarmupTimer) {
        clearTimeout(idleWarmupTimer);
        idleWarmupTimer = 0;
    }
    if (idleWarmupAbort) {
        idleWarmupAbort.abort();
        idleWarmupAbort = null;
    }
}

function setTurboBadge(text, ready = false) {
    if (!dom.turboCacheBadge) return;
    if (!text) {
        dom.turboCacheBadge.hidden = true;
        return;
    }
    dom.turboCacheBadge.hidden = false;
    dom.turboCacheBadge.textContent = text;
    dom.turboCacheBadge.dataset.ready = String(Boolean(ready));
}

function scheduleIdleBootWarmup() {
    cancelIdleWarmup();
    if (typeof process !== "undefined" && process?.versions?.node) {
        return;
    }
    // Always pre-compile v86 WASM + pre-fetch SeaBIOS/VGABIOS during idle time.
    engine.warmup(state.memoryMB).catch(() => {});

    if (engine.isActive || state.sourceMode !== "stream") {
        setTurboBadge("", false);
        return;
    }

    const entry = getEntry(state.editionId) || getDefaultEntry();
    if (prewarmedEditions.has(`${entry.id}:${state.kernelChoice}`)) {
        setTurboBadge("Instant Kernel Ready", true);
        return;
    }

    idleWarmupTimer = setTimeout(async () => {
        idleWarmupTimer = 0;
        if (engine.isActive || state.bootAbort || state.sourceMode !== "stream") return;
        // Skip pre-downloading cold-boot kernel if a saved VM will auto-resume on click.
        if (hasAutoStartableSavedVm()) {
            setTurboBadge("Instant Resume Ready", true);
            return;
        }

        const controller = new AbortController();
        idleWarmupAbort = controller;
        const { signal } = controller;

        try {
            if (entry.kind === "custom-os" && entry.localBzImageUrl) {
                setTurboBadge("Warming kernel…", false);
                if (!apexKernelCache.has(entry.localBzImageUrl)) {
                    const buf = await fetchWithProgress(entry.localBzImageUrl, { signal });
                    const aligned = new ArrayBuffer(buf.byteLength);
                    new Uint8Array(aligned).set(new Uint8Array(buf));
                    apexKernelCache.set(entry.localBzImageUrl, aligned);
                }
                if (!signal.aborted) {
                    prewarmedEditions.add(`${entry.id}:${state.kernelChoice}`);
                    setTurboBadge("Instant Kernel Ready", true);
                }
                return;
            }

            if (!state.persistIsoCache || state.bootMode !== "direct" || !entry.bootHint?.kernel) {
                setTurboBadge("Edge CDN Chunk Stream", false);
                return;
            }

            setTurboBadge("Connecting Edge CDN…", false);
            const resolved = await resolveEditionStream(entry, { signal, useMemo: true });
            if (!resolved.ok || signal.aborted || engine.isActive) return;

            const warmMedia = await resolveDiskSource(
                {
                    kind: "url",
                    url: resolved.url,
                    fallbackUrls: resolved.fallbackUrls || [],
                    label: entry.name,
                    preProbed: { ok: true, url: resolved.url, size: resolved.size, mode: "range", status: 206 },
                },
                {
                    signal,
                    persistIsoCache: true,
                    diskCache: isoCache,
                },
            );

            try {
                const reader = createRangeReaderFromMedia(warmMedia);
                if (!reader || signal.aborted || engine.isActive) return;
                await loadDirectKernelAssets(entry.bootHint, reader, {
                    kernelChoice: state.kernelChoice,
                    diskCache: isoCache,
                    persistCache: true,
                    signal,
                    onProgress: (loaded, total) => {
                        if (!signal.aborted && !engine.isActive && total > 0) {
                            const pct = Math.min(99, Math.round((loaded / total) * 100));
                            setTurboBadge(`Pre-caching kernel ${pct}%`, false);
                        }
                    },
                });
                if (!signal.aborted) {
                    prewarmedEditions.add(`${entry.id}:${state.kernelChoice}`);
                    setTurboBadge("Instant Kernel Ready", true);
                    refreshStorageBadges().catch(() => {});
                }
            } finally {
                warmMedia.streamBuffer?.destroy?.();
            }
        } catch {
            if (!signal.aborted) {
                setTurboBadge("Edge CDN Chunk Stream", false);
            }
        } finally {
            if (idleWarmupAbort === controller) {
                idleWarmupAbort = null;
            }
        }
    }, 380);
    idleWarmupTimer?.unref?.();
}

if (!mem64Supported && state.memoryMB > MEM64_THRESHOLD_MB) {
    state.memoryMB = MEM64_THRESHOLD_MB;
}

function activeSsdIdFor(editionId = state.editionId) {
    const entry = getEntry(editionId);
    return entry?.kind === "custom-os" ? APEX_SSD_ID : PRIMARY_SSD_ID;
}

const input = new ScreenInput({
    engine,
    viewport: dom.viewport,
    document,
    window,
    onChange: ({ captured, locked }) => {
        dom.viewport.dataset.captured = String(captured);
        dom.capturePill.dataset.captured = String(captured);
        if (dom.consoleMouseLock) {
            dom.consoleMouseLock.textContent = locked ? "Release: Esc" : "Capture mouse";
        }
        if (locked) {
            dom.capturePill.textContent = "Pointer & keyboard captured · Esc / Ctrl+Alt+G release";
        } else if (captured) {
            dom.capturePill.textContent = "Keyboard captured · Click outside or Ctrl+Alt+G release";
        } else {
            dom.capturePill.textContent = "Click screen to capture · Ctrl+Alt+G release";
        }
    },
    onFullscreen: () => toggleFullscreen(),
});

/* ---------- Proportional Screen Auto-Fit ---------- */

function fitScreenToViewport() {
    if (!dom.viewport || !dom.screenContainer) return;
    dom.screenContainer.dataset.filter = state.scaleFilter;
    if (dom.novncContainer) dom.novncContainer.dataset.filter = state.scaleFilter;
    const canvas = dom.screenContainer.querySelector("canvas");
    if (!canvas || canvas.style.display === "none") return;

    const intrinsicW = Number(canvas.width) || 0;
    const intrinsicH = Number(canvas.height) || 0;
    if (intrinsicW <= 0 || intrinsicH <= 0) return;

    const rect = dom.viewport.getBoundingClientRect();
    const pad = document.fullscreenElement ? 0 : 12;
    const availW = Math.max(160, rect.width - pad);
    const availH = Math.max(120, rect.height - pad);
    const scale = Math.min(availW / intrinsicW, availH / intrinsicH);

    const targetW = Math.max(1, Math.floor(intrinsicW * scale));
    const targetH = Math.max(1, Math.floor(intrinsicH * scale));
    canvas.style.width = `${targetW}px`;
    canvas.style.height = `${targetH}px`;
}

if (typeof ResizeObserver !== "undefined" && dom.viewport) {
    const viewportObserver = new ResizeObserver(() => fitScreenToViewport());
    viewportObserver.observe(dom.viewport);
}
window.addEventListener("resize", fitScreenToViewport);
document.addEventListener("fullscreenchange", fitScreenToViewport);

/* ---------- Logging & Alerts ---------- */

function logEvent(message) {
    const li = document.createElement("li");
    const stamp = new Date().toLocaleTimeString([], { hour12: false });
    li.textContent = `[${stamp}] ${message}`;
    dom.eventLog.prepend(li);
    while (dom.eventLog.children.length > 60) {
        dom.eventLog.lastElementChild.remove();
    }
}

let alertTimer = 0;
function showAlert(message, { tone = "error", autoHideMs = 0 } = {}) {
    clearTimeout(alertTimer);
    dom.alertBanner.dataset.tone = tone;
    dom.alertText.textContent = message;
    dom.alertBanner.hidden = false;
    if (autoHideMs > 0) {
        alertTimer = setTimeout(() => { dom.alertBanner.hidden = true; }, autoHideMs);
    }
}

function hideAlert() {
    clearTimeout(alertTimer);
    dom.alertBanner.hidden = true;
}

function savePrefs() {
    storeJson(PREFS_KEY, {
        editionId: state.editionId,
        cloudProvider: state.cloudProvider,
        renderUrl: state.renderUrl,
        codespaceUrl: state.codespaceUrl,
        ghCodespaceToken: state.ghCodespaceToken,
        novncDisabled: state.novncDisabled,
        novncUrl: state.novncUrl,
        novncSaveKey: state.novncSaveKey,
        customUrl: state.customUrl,
        bootMode: state.bootMode,
        bootProfileId: state.bootProfileId,
        kernelChoice: state.kernelChoice,
        customCmdline: state.customCmdline,
        persistIsoCache: state.persistIsoCache,
        autoSaveVm: state.autoSaveVm,
        autoResumeVisit: state.autoResumeVisit,
        cpuMode: state.cpuMode,
        memoryMB: state.memoryMB,
        vgaMB: state.vgaMB,
        scaleFilter: state.scaleFilter,
        cpuidLevel: state.cpuidLevel,
        diskGB: state.diskGB,
        bootOrder: state.bootOrder,
        acpi: state.acpi,
        virtioBalloon: state.virtioBalloon,
        enable9p: state.enable9p,
        enableAudio: state.enableAudio,
        audioMuted: state.audioMuted,
        virtioGpu: state.virtioGpu,
        netMode: state.netMode,
        nicType: state.nicType,
        mtu: state.mtu,
        relayUrl: state.relayUrl,
    });
}

/* ---------- Populate Controls & OS Compatibility Matrix ---------- */

function initControls() {
    const visibleCatalog = CATALOG.filter((entry) => entry.id === "antix-26.1-x64-full");
    dom.editionSelect.innerHTML = visibleCatalog.map((entry) =>
        `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.name)}</option>`
    ).join("");

    dom.editionTabs.innerHTML = visibleCatalog.map((entry) => {
        const sizeLabel = entry.kind === "fusion-os" ? "Instant Boot" : fmtBytes(entry.sizeBytes);
        return `
        <button type="button" class="edition-tab" role="tab" data-edition="${escapeHtml(entry.id)}" data-fusion="${entry.kind === "fusion-os"}" data-custom="${entry.kind === "custom-os"}" aria-selected="${entry.id === state.editionId}">
            <span class="edition-tab-name">${escapeHtml(entry.name)}</span>
            <span class="edition-tab-meta">${escapeHtml(entry.edition)} · ${sizeLabel}</span>
        </button>
    `;
    }).join("");

    dom.bootProfilePills.innerHTML = ANTIX_BOOT_PRESETS.map((preset) => `
        <button type="button" class="profile-pill" role="radio" data-boot-profile="${escapeHtml(preset.id)}" aria-checked="${preset.id === state.bootProfileId}" title="${escapeHtml(preset.description)}">
            ${escapeHtml(preset.label)}
        </button>
    `).join("");

    dom.ramSelect.innerHTML = MEMORY_CHOICES_MB.map((mb) => {
        const needsMem64 = mb > MEM64_THRESHOLD_MB;
        const disabled = needsMem64 && !mem64Supported ? " disabled" : "";
        const label = mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB (${mb} MB)` : `${mb} MB`;
        const suffix = needsMem64
            ? (mem64Supported ? " · mem64 Overdrive" : " · mem64 unsupported")
            : (mb === SNAPSHOT_MAX_RAM_MB ? " · max snapshottable" : "");
        return `<option value="${mb}"${disabled}>${label}${suffix}</option>`;
    }).join("");

    dom.mem64Badge.textContent = mem64Supported ? "mem64 up to 16 GB ready" : "32-bit WASM (max 3 GB)";

    dom.vgaSelect.innerHTML = VGA_CHOICES_MB.map((mb) =>
        `<option value="${mb}">${mb} MB SVGA${mb === 256 ? " (Max LFB)" : ""}</option>`
    ).join("");

    dom.cpuidLevelSelect.innerHTML = CPUID_LEVEL_CHOICES.map((c) =>
        `<option value="${c.value}">${escapeHtml(c.label)}</option>`
    ).join("");

    dom.bootOrderSelect.innerHTML = Object.entries(BOOT_ORDERS)
        .map(([key, item]) => `<option value="${key}">${escapeHtml(item.label)}</option>`)
        .join("");

    dom.diskSizeSelect.innerHTML = DISK_CHOICES_GB.map((gb) =>
        gb === 0
            ? `<option value="0">Disabled (Live RAM only)</option>`
            : `<option value="${gb}">${gb} GB Sparse SSD${gb === 64 ? " (Max)" : ""}</option>`
    ).join("");

    dom.netModeSelect.innerHTML = Object.entries(NETWORK_PRESETS)
        .map(([key, item]) => `<option value="${key}">${escapeHtml(item.label)}</option>`)
        .join("");

    dom.cheatcodeButtons.innerHTML = ANTIX_BOOT_PRESETS.map((preset) => `
        <button type="button" class="chip-btn" data-preset-id="${escapeHtml(preset.id)}" data-cheatcode="${escapeHtml(preset.params)}" title="${escapeHtml(preset.description)}">
            ${escapeHtml(preset.label)}
        </button>
    `).join("");

    dom.osMatrixList.innerHTML = COMPATIBLE_OS_MATRIX.map((row) => `
        <div class="os-card">
            <div class="os-card-head">
                <span class="os-card-title">${escapeHtml(row.category)}</span>
                <span class="os-status" data-tone="${escapeHtml(row.tone)}">${escapeHtml(row.status)}</span>
            </div>
            <div class="os-card-examples">${escapeHtml(row.examples)}</div>
            <div class="os-card-notes">${escapeHtml(row.notes)}</div>
        </div>
    `).join("");

    dom.hwCeilingsList.innerHTML = HARDWARE_CEILINGS.map((item) => `
        <div class="os-card">
            <div class="os-card-head">
                <span class="os-card-title">${escapeHtml(item.subsystem)}</span>
                <span class="os-status" data-tone="ok">${escapeHtml(item.limit)}</span>
            </div>
            <div class="os-card-notes">${escapeHtml(item.detail)}</div>
        </div>
    `).join("");
}

function applyHardwarePreset(presetId) {
    const p = HARDWARE_PRESETS[presetId];
    if (!p) return;
    const targetRam = !mem64Supported && p.memoryMB > MEM64_THRESHOLD_MB ? MEM64_THRESHOLD_MB : p.memoryMB;
    state.memoryMB = targetRam;
    state.vgaMB = p.vgaMB;
    state.diskGB = p.diskGB;
    state.cpuMode = p.cpuMode;
    state.acpi = p.acpi;
    state.virtioBalloon = p.virtioBalloon;
    state.enable9p = p.enable9p;
    state.enableAudio = p.enableAudio;
    state.virtioGpu = p.virtioGpu;
    state.cpuidLevel = p.cpuidLevel || 0;
    if (p.nicType) state.nicType = p.nicType;
    state.mtu = p.mtu || 0;
    engine.setCpuMode(state.cpuMode);
    savePrefs();
    syncUiFromState();

    const snapNote = targetRam > SNAPSHOT_MAX_RAM_MB
        ? "Note: >3 GB mem64 Overdrive disables live snapshots (Sparse SSD & 9P still persist)."
        : "Manual live snapshots and 1-click resume available.";
    showAlert(`Applied "${p.label}". ${snapNote}`, { tone: "info", autoHideMs: 4200 });
}

function selectCloudProvider(providerId) {
    const next = ["render", "codespace", "wasm"].includes(providerId) ? providerId : "render";
    state.cloudProvider = next;
    state.novncDisabled = next === "wasm";
    state.novncUrl = resolveProviderRawUrl(next, state.renderUrl, state.codespaceUrl);
    if (next === "wasm") {
        state.novncCloudMeta = null;
        scheduleIdleBootWarmup();
    } else {
        refreshNoVncVaultMeta().catch(() => {});
    }
    savePrefs();
    syncUiFromState();
}

function syncUiFromState() {
    const entry = getEntry(state.editionId) || getDefaultEntry();
    const isFusionOs = entry.kind === "fusion-os";
    const isCustomOs = entry.kind === "custom-os";
    const activePreset = getBootPreset(state.bootProfileId);
    const novncEp = getNovncEndpoint();
    const useNovnc = novncEp.ok && state.cloudProvider !== "wasm";
    const quota = CLOUD_PROVIDER_QUOTAS[state.cloudProvider] || CLOUD_PROVIDER_QUOTAS.render;

    if (dom.novncCloudPanel) {
        dom.novncCloudPanel.dataset.connected = String(useNovnc);
    }
    if (dom.btnProviderRender) {
        dom.btnProviderRender.setAttribute("aria-checked", String(state.cloudProvider === "render"));
    }
    if (dom.btnProviderCodespace) {
        dom.btnProviderCodespace.setAttribute("aria-checked", String(state.cloudProvider === "codespace"));
    }
    if (dom.btnProviderWasm) {
        dom.btnProviderWasm.setAttribute("aria-checked", String(state.cloudProvider === "wasm"));
    }
    if (dom.codespaceSubstatus) {
        if (state.codespaceUrl) {
            const csEp = normalizeNoVncEndpoint(state.codespaceUrl);
            dom.codespaceSubstatus.textContent = csEp.ok
                ? `Debian desktop · Linked (${csEp.hostLabel}) · Render fallback`
                : "Debian desktop · Render fallback if unavailable";
        } else if (state.ghCodespaceToken) {
            dom.codespaceSubstatus.textContent = "Debian desktop · Codespace auto-wake enabled";
        } else {
            dom.codespaceSubstatus.textContent = "Debian desktop · Render fallback if unavailable";
        }
    }
    if (dom.novncUrlInput && document.activeElement !== dom.novncUrlInput) {
        dom.novncUrlInput.value = state.cloudProvider === "codespace"
            ? (state.codespaceUrl || "")
            : (state.cloudProvider === "render" ? state.renderUrl : "");
    }
    if (dom.ghCodespaceTokenInput && document.activeElement !== dom.ghCodespaceTokenInput) {
        dom.ghCodespaceTokenInput.value = state.ghCodespaceToken || "";
    }
    if (dom.novncSaveKeyInput && document.activeElement !== dom.novncSaveKeyInput) {
        dom.novncSaveKeyInput.value = state.novncSaveKey;
    }
    if (dom.novncStatusPill) {
        if (state.cloudProvider === "render") {
            dom.novncStatusPill.textContent = `Active · Render (${quota.hoursBadge})`;
        } else if (state.cloudProvider === "codespace") {
            dom.novncStatusPill.textContent = `Active · Codespace (${quota.hoursBadge})`;
        } else {
            dom.novncStatusPill.textContent = "Active · Browser WASM (∞ Free hrs)";
        }
        dom.novncStatusPill.dataset.ready = String(useNovnc);
    }
    if (dom.btnNovncClear) {
        dom.btnNovncClear.hidden = !useNovnc;
    }
    if (dom.btnNovncConnect) {
        dom.btnNovncConnect.textContent = "Save URL";
    }

    dom.editionSelect.value = entry.id;
    for (const tab of dom.editionTabs.querySelectorAll(".edition-tab")) {
        tab.setAttribute("aria-selected", String(tab.dataset.edition === entry.id));
    }

    for (const pill of dom.bootProfilePills.querySelectorAll(".profile-pill")) {
        pill.setAttribute("aria-checked", String(pill.dataset.bootProfile === activePreset.id));
    }
    for (const btn of dom.cheatcodeButtons.querySelectorAll(".chip-btn")) {
        btn.dataset.selected = String(btn.dataset.presetId === activePreset.id);
    }

    if (isFusionOs) {
        const isCs = state.cloudProvider === "codespace";
        dom.launchEyebrow.textContent = "Custom Hybrid OS · Windows 11 + macOS + Linux";
        dom.launchTitle.textContent = "FusionOS 1.0 Workstation";
        dom.launchArch.textContent = "Hybrid 64";
        dom.launchSummary.textContent = entry.summary;
        dom.specCpu.textContent = useNovnc
            ? (isCs ? "4× Cloud + UI" : "8× EPYC + UI")
            : "Hybrid Native";
        dom.specRam.textContent = useNovnc ? "16 GB Cloud Shell" : "Zero-Overhead";
        dom.specSsd.textContent = "Supabase Vault + VFS";
        dom.specLogin.textContent = "owner (Protected)";
    } else if (isCustomOs) {
        dom.launchEyebrow.textContent = "Custom Bare-Metal x86_64 Operating System";
        dom.launchTitle.textContent = entry.name;
        dom.launchArch.textContent = entry.arch;
        dom.launchSummary.textContent = entry.summary;

        const cpuLabel = state.cpuMode === "safe" ? "Interpreter" : (state.cpuMode === "eco" ? "v86_64 ECO" : "v86_64 JIT");
        dom.specCpu.textContent = cpuLabel;
        dom.specRam.textContent = `${state.memoryMB} MB${state.memoryMB > MEM64_THRESHOLD_MB ? " (mem64)" : ""}`;
        dom.specSsd.textContent = `${state.vgaMB}M GPU · ${state.diskGB > 0 ? `${state.diskGB}G SSD` : "RAM"}`;
        dom.specLogin.textContent = "apex# shell";
    } else if (useNovnc) {
        const isCs = state.cloudProvider === "codespace";
        dom.launchEyebrow.textContent = `${quota.name} · Remote desktop`;
        dom.launchTitle.textContent = "Cloud Linux Desktop";
        dom.launchArch.textContent = "x86_64";
        dom.launchSummary.textContent = isCs
            ? "This cloud session runs Debian with IceWM, not antiX. Choose Browser WASM for the actual antiX image. Cloud Save preserves workspace files, not a full machine snapshot."
            : "Render runs Debian with IceWM, not antiX. sudo and apt installs are blocked at runtime; appearance tools are preinstalled. Cloud Save preserves workspace files, not a full machine snapshot.";
        dom.specCpu.textContent = "Native x86_64";
        dom.specRam.textContent = "Host dependent";
        dom.specSsd.textContent = "Workspace vault";
        dom.specLogin.textContent = "Private session";
    } else {
        dom.launchEyebrow.textContent = "Systemd-free Debian Live Environment";
        dom.launchTitle.textContent = entry.name;
        dom.launchArch.textContent = entry.arch;
        dom.launchSummary.textContent = entry.summary;

        const cpuLabel = state.cpuMode === "safe" ? "Interpreter" : (state.cpuMode === "eco" ? "v86_64 ECO" : "v86_64 JIT");
        dom.specCpu.textContent = cpuLabel;
        dom.specRam.textContent = `${state.memoryMB} MB${state.memoryMB > MEM64_THRESHOLD_MB ? " (mem64)" : ""}`;
        dom.specSsd.textContent = `${state.vgaMB}M GPU · ${state.diskGB > 0 ? `${state.diskGB}G SSD` : "RAM"}`;
        dom.specLogin.textContent = "demo / demo";
    }

    if (dom.bootProfileBar) {
        dom.bootProfileBar.hidden = isFusionOs || useNovnc;
    }
    dom.bootProfileHeading.textContent = isCustomOs ? "Hardware Power Mode" : "Boot profile & Hardware Power";
    dom.bootProfilePills.hidden = isCustomOs || isFusionOs;
    if (dom.btnHeroBest) {
        dom.btnHeroBest.dataset.active = String(state.memoryMB >= 8192 && state.vgaMB === 256);
    }
    if (dom.bestNotes) {
        const bestCpu = state.cpuMode === "safe" ? "Interpreter" : state.cpuMode === "eco" ? "ECO JIT" : "Turbo JIT";
        dom.bestNotes.textContent = `${bestCpu} · ${state.memoryMB} MB${state.memoryMB > MEM64_THRESHOLD_MB ? " mem64" : ""} · ${state.vgaMB} MB GPU · ${state.diskGB} GB SSD · ACPI ${state.acpi ? "on" : "off"}`;
    }
    if (dom.gpuEmuMode) {
        dom.gpuEmuMode.textContent = state.virtioGpu ? "VirtIO-GPU 2D (WebGPU)" : "Bochs SVGA";
        dom.gpuEmuNotes.textContent = state.virtioGpu
            ? `${state.vgaMB} MB VRAM · VirtIO-GPU 2D accelerated by host WebGPU · paravirtual PCI`
            : `${state.vgaMB} MB VRAM · 2560×1600×32bpp LFB @ 0xE0000000 · optional VirtIO-GPU 2D (WebGPU)`;
    }

    const modeBadge = isFusionOs
        ? "Win 11 + macOS + Linux Hybrid"
        : (isCustomOs
            ? "64-Bit Long Mode bzImage"
            : (state.bootMode === "direct" && state.bootOrder !== "disk-first" ? "Direct Kernel Turbo" : "BIOS Boot"));

    if (isFusionOs) {
        dom.sourceIndicator.textContent = useNovnc
            ? `${modeBadge} · Cloud Linux Shell (${novncEp.hostLabel || novncEp.host})`
            : `${modeBadge} · Instant Local + Supabase Vault`;
        dom.btnClearLocalSource.hidden = true;
    } else if (useNovnc && !isCustomOs) {
        dom.sourceIndicator.textContent = `noVNC WebSocket · ${novncEp.wsUrl}`;
        dom.btnClearLocalSource.hidden = true;
    } else if (state.sourceMode === "file" && state.localFile) {
        dom.sourceIndicator.textContent = `Local Image: ${state.localFile.name} (${fmtBytes(state.localFile.size)}) · ${modeBadge}`;
        dom.btnClearLocalSource.hidden = false;
    } else if (state.sourceMode === "url" && state.customUrl) {
        dom.sourceIndicator.textContent = `Custom URL: ${fileNameFromUrl(state.customUrl)} · ${modeBadge}`;
        dom.btnClearLocalSource.hidden = false;
    } else if (isCustomOs) {
        dom.sourceIndicator.textContent = `${modeBadge} · ${entry.localBzImageUrl} (${fmtBytes(entry.sizeBytes)})`;
        dom.btnClearLocalSource.hidden = true;
    } else {
        dom.sourceIndicator.textContent = `${modeBadge} · ${entry.version} HTTPS stream`;
        dom.btnClearLocalSource.hidden = true;
    }

    dom.chkAutosaveVm.checked = state.autoSaveVm;
    dom.chkAutoresumeVisit.checked = state.autoResumeVisit;
    dom.chkHeroAutoresume.checked = state.autoResumeVisit;
    dom.autosaveBadge.textContent = useNovnc
        ? "Supabase Vault (Manual Save)"
        : (state.memoryMB > SNAPSHOT_MAX_RAM_MB
            ? "Disabled (>3 GB Overdrive)"
            : (state.autoSaveVm ? "Auto-Save ON (Gzip)" : "Manual Save"));

    dom.sourceModeSelect.value = state.sourceMode;
    dom.sourceFileGroup.hidden = state.sourceMode !== "file";
    dom.sourceUrlGroup.hidden = state.sourceMode !== "url";
    dom.customIsoUrl.value = state.customUrl;
    dom.bootModeSelect.value = state.bootMode;
    dom.kernelChoiceGroup.hidden = !entry.bootHint?.altKernel;
    dom.kernelChoiceSelect.value = entry.bootHint?.altKernel ? state.kernelChoice : "default";
    dom.customCmdlineInput.value = state.customCmdline;
    dom.chkPersistIso.checked = state.persistIsoCache;

    dom.editionLinks.innerHTML = (entry.links || []).map((link) =>
        `<a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)} ↗</a>`
    ).join("");

    dom.cpuModeSelect.value = state.cpuMode;
    dom.ramSelect.value = String(state.memoryMB);
    dom.vgaSelect.value = String(state.vgaMB);
    dom.scaleFilterSelect.value = state.scaleFilter;
    dom.cpuidLevelSelect.value = String(state.cpuidLevel);
    dom.bootOrderSelect.value = state.bootOrder;
    dom.chkAcpi.checked = state.acpi;
    dom.chkVirtioBalloon.checked = state.virtioBalloon;
    dom.chkEnableAudio.checked = state.enableAudio;
    dom.chkVirtioGpu.checked = state.virtioGpu;
    dom.diskSizeSelect.value = String(state.diskGB);
    dom.chkEnable9p.checked = state.enable9p;

    if (dom.btnScaleToggle) {
        dom.btnScaleToggle.textContent = state.scaleFilter === "pixelated" ? "Pixel" : "Smooth";
        dom.btnScaleToggle.title = state.scaleFilter === "pixelated"
            ? "Crisp nearest-neighbor pixel scaling active (click for Smooth)"
            : "Smooth bilinear scaling active (click for Crisp Pixel-Perfect)";
    }
    if (dom.btnAudioToggle) {
        const effectivelyMuted = !state.enableAudio || state.audioMuted;
        dom.btnAudioToggle.textContent = effectivelyMuted ? "Muted" : "Audio";
        dom.btnAudioToggle.dataset.muted = String(effectivelyMuted);
    }

    dom.netModeSelect.value = state.netMode;
    dom.nicSelect.value = state.nicType;
    dom.relayUrlGroup.hidden = state.netMode !== "custom";
    dom.relayUrlInput.value = state.relayUrl;
    dom.netModeHint.textContent = NETWORK_PRESETS[state.netMode]?.description || "";

    if (!novncEngine.isActive) {
        dom.metricRam.textContent = useNovnc
            ? "RAM 16,384M Native"
            : `RAM ${state.memoryMB}M${state.memoryMB > MEM64_THRESHOLD_MB ? " mem64" : ""} · ${state.vgaMB}M GPU`;
        updateSsdTelemetry();
    }
    syncSavedVmButtons();
    fitScreenToViewport();
}

function hasAutoStartableSavedVm() {
    if (isNovncConfigured()) {
        return Boolean(state.novncCloudMeta);
    }
    return Boolean(state.editionSnapshot && state.sourceMode === "stream");
}

function syncSavedVmButtons() {
    const entry = getEntry(state.editionId) || getDefaultEntry();
    const editionSnap = state.editionSnapshot;
    const anySnap = state.latestSnapshot;

    if (entry.kind === "fusion-os") {
        if (dom.btnHeroX11Boot) {
            dom.btnHeroX11Boot.hidden = !isNovncConfigured();
        }
        dom.btnHeroColdBoot.hidden = true;
        dom.btnHeroResume.hidden = true;
        dom.btnBoot.textContent = "Boot FusionOS";
        dom.btnBoot.title = "Launch FusionOS (Windows 11 + macOS + Linux Hybrid Workstation)";
        dom.btnHeroBoot.textContent = "Boot FusionOS (Win + Mac + Linux)";
        if (state.novncCloudMeta) {
            const stamp = new Date(state.novncCloudMeta.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            dom.savedVmBanner.hidden = false;
            dom.savedVmText.textContent = `Supabase Vault synced (${stamp}) — FusionOS & Linux files auto-restore`;
            dom.metricSave.textContent = `Cloud ${stamp}`;
        } else {
            dom.savedVmBanner.hidden = true;
            if (!state.lastSavedAt) {
                dom.metricSave.textContent = "Supabase Vault Ready";
            }
        }
        return;
    }

    if (dom.btnHeroX11Boot) {
        dom.btnHeroX11Boot.hidden = !(entry.kind === "custom-os" && isNovncConfigured());
    }

    if (isNovncConfigured() && entry.kind !== "custom-os") {
        if (state.novncCloudMeta) {
            const stamp = new Date(state.novncCloudMeta.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
            dom.savedVmBanner.hidden = false;
            dom.savedVmText.textContent =
                `Cloud Save ready (${fmtBytes(state.novncCloudMeta.sizeBytes)} · ${stamp}) — Boot attempts restore`;
            dom.btnBoot.textContent = "Boot & Restore";
            dom.btnBoot.title = "Connect to cloud Linux and restore your saved workspace";
            dom.btnHeroBoot.textContent = "Open Cloud Desktop & Restore";
            dom.btnHeroColdBoot.hidden = false;
            dom.btnHeroColdBoot.textContent = "Clean Boot (Skip Restore)";
            dom.metricSave.textContent = `Cloud ${stamp}`;
        } else {
            dom.savedVmBanner.hidden = true;
            dom.btnBoot.textContent = "Boot noVNC";
            dom.btnBoot.title = "Connect to the Debian cloud desktop";
            dom.btnHeroBoot.textContent = "Open Cloud Desktop";
            dom.btnHeroColdBoot.hidden = true;
            dom.btnHeroColdBoot.textContent = "Clean Boot";
            if (!state.lastSavedAt) {
                dom.metricSave.textContent = state.novncVaultStatus === "unavailable" ? "Vault status unavailable" : "Manual Cloud Save";
            }
        }
        dom.btnHeroResume.hidden = true;
        return;
    }

    dom.btnHeroColdBoot.textContent = "Clean Boot";
    if (Boolean(editionSnap && state.sourceMode === "stream")) {
        const stamp = new Date(editionSnap.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const ratio = editionSnap.rawSizeBytes && editionSnap.encoding === "gzip"
            ? `${fmtBytes(editionSnap.sizeBytes)} gzip`
            : fmtBytes(editionSnap.sizeBytes);
        dom.savedVmBanner.hidden = false;
        dom.savedVmText.textContent = `Saved VM ready (${ratio} · ${stamp}) — Start resumes instantly`;

        dom.btnBoot.textContent = "Start Saved VM";
        dom.btnBoot.title = `Instant-resume saved ${entry.name} session`;
        dom.btnHeroBoot.textContent = `Start Saved ${entry.kind === "custom-os" ? "ApexOS 64" : "antiX VM"}`;
        dom.btnHeroColdBoot.hidden = false;
        dom.metricSave.textContent = `Saved ${stamp}`;
    } else {
        dom.savedVmBanner.hidden = true;
        dom.btnBoot.textContent = "Boot";
        dom.btnBoot.title = `Boot ${entry.name}`;
        dom.btnHeroBoot.textContent = entry.kind === "custom-os" ? "Boot ApexOS 64" : "Boot antiX Linux";
        dom.btnHeroColdBoot.hidden = true;
        if (!state.lastSavedAt) {
            dom.metricSave.textContent = state.memoryMB > SNAPSHOT_MAX_RAM_MB ? "Overdrive (>3G)" : "No save";
        }
    }

    if (!anySnap) {
        dom.btnHeroResume.hidden = true;
    } else {
        dom.btnHeroResume.hidden = false;
        dom.btnHeroResume.textContent = `Resume Snapshot (${fmtBytes(anySnap.sizeBytes)})`;
        dom.btnHeroResume.title = `Instant-resume "${anySnap.name}"`;
    }
}

function updateSsdTelemetry(ideTotals = null) {
    if (state.diskGB <= 0) {
        dom.metricSsd.textContent = "SSD off";
        dom.ssdUsageLabel.textContent = "Disabled";
        return;
    }
    const used = fmtBytes(state.ssdAllocatedBytes);
    const rwSuffix = ideTotals && (ideTotals.readBytes + ideTotals.writeBytes > 0)
        ? ` (${fmtBytes(ideTotals.readBytes + ideTotals.writeBytes)} I/O)`
        : "";
    dom.metricSsd.textContent = `SSD ${used} / ${state.diskGB} GB${rwSuffix}`;
    dom.ssdUsageLabel.textContent = `${used} of ${state.diskGB} GB allocated`;
}

async function refreshStorageBadges() {
    const [cacheStats, savedDisk] = await Promise.all([
        isoCache.stats(),
        SparseDiskBuffer.inspectSavedDisk(activeSsdIdFor()),
    ]);
    dom.isoCacheBadge.textContent = `ISO Cache: ${fmtBytes(cacheStats.bytes)}`;
    if (!state.activeSsd) {
        state.ssdAllocatedBytes = savedDisk?.allocatedBytes || 0;
        updateSsdTelemetry();
    }
}

function selectEdition(editionId) {
    const entry = getEntry(editionId);
    if (!entry) return;
    state.editionId = entry.id;
    state.memoryMB = !mem64Supported && entry.ramMB > MEM64_THRESHOLD_MB ? MEM64_THRESHOLD_MB : entry.ramMB;
    state.vgaMB = entry.vgaMB;
    state.diskGB = entry.diskGB;
    state.acpi = entry.acpi;
    state.nicType = entry.nicType || "ne2k";
    if (entry.kind === "custom-os") {
        state.virtioGpu = false;
    }
    if (!entry.bootHint?.altKernel) {
        state.kernelChoice = "default";
    }
    if (state.sourceMode === "file") {
        state.sourceMode = "stream";
        state.localFile = null;
    }
    savePrefs();
    syncUiFromState();
    refreshStorageBadges().catch(() => {});
    refreshSnapshots().then(() => scheduleIdleBootWarmup()).catch(() => {});
}

function selectBootProfile(profileId) {
    const preset = getBootPreset(profileId);
    state.bootProfileId = preset.id;
    if (preset.id === "toram" && state.memoryMB < 2560) {
        state.memoryMB = mem64Supported ? 3072 : Math.min(3072, MEM64_THRESHOLD_MB);
    }
    if (preset.id === "persist" && state.diskGB <= 0) {
        state.diskGB = 8;
    }
    savePrefs();
    syncUiFromState();
}

/* ---------- Drawer ---------- */

const DASHBOARD_VIEWS = [
    "overview", "console", "os", "performance", "storage",
    "bootmedia", "networking", "snapshots", "security", "settings",
];

function qsa(selector) {
    return typeof document.querySelectorAll === "function"
        ? Array.from(document.querySelectorAll(selector))
        : [];
}

function switchView(name) {
    if (!DASHBOARD_VIEWS.includes(name)) name = "overview";
    qsa("[data-view]").forEach((el) => {
        el.classList.toggle("is-active", el.dataset.view === name);
    });
    qsa(".nav-item[data-nav]").forEach((btn) => {
        const on = btn.dataset.nav === name;
        btn.classList.toggle("is-active", on);
        if (on) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute("aria-current");
    });
}

function setDrawerOpen(open) {
    dom.settingsDrawer.hidden = !open;
    dom.drawerBackdrop.hidden = !open;
    dom.btnSettings.setAttribute("aria-expanded", String(open));
    if (open) {
        input.release();
        flushSerialBufferNow();
        refreshStorageBadges().catch(() => {});
        refreshSnapshots().catch(() => {});
    }
}

function openOsGuide() {
    switchView("os");
    if (dom.osGuideSection) {
        dom.osGuideSection.open = true;
        dom.osGuideSection.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
}

/* ---------- Auto-Save & Snapshot Helpers ---------- */

function buildCurrentConfigSnapshot() {
    return {
        memoryMB: state.memoryMB,
        vgaMB: state.vgaMB,
        diskGB: state.diskGB,
        bootOrder: state.bootOrder,
        acpi: state.acpi,
        virtioGpu: state.virtioGpu,
        virtioBalloon: state.virtioBalloon,
        enable9p: state.enable9p,
        enableAudio: state.enableAudio,
        cpuidLevel: state.cpuidLevel,
        nicType: state.nicType,
        netMode: state.netMode,
    };
}

async function saveVmCheckpoint({
    isAutoSave = true,
    customName = "",
    silent = false,
} = {}) {
    if (!sessionStore.supported || !engine.canSnapshot || state.savingCheckpoint) {
        return null;
    }
    state.savingCheckpoint = true;
    try {
        const entry = getEntry(state.editionId) || getDefaultEntry();
        const buffer = await engine.saveState();
        const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const meta = await sessionStore.save({
            id: isAutoSave ? autoSaveIdFor(entry.id) : undefined,
            isAutoSave,
            name: customName || (isAutoSave ? `${entry.name} (Saved VM)` : `${entry.name} (${stamp})`),
            profileId: entry.id,
            profileName: entry.name,
            config: buildCurrentConfigSnapshot(),
            stateBuffer: buffer,
        });
        state.lastSavedAt = Date.now();
        dom.metricSave.textContent = `Saved ${stamp}`;
        await refreshSnapshots();
        if (!silent) {
            showAlert(
                `Saved ${entry.name} (${fmtBytes(meta.sizeBytes)}${meta.encoding === "gzip" ? " gzip" : ""}) — clicking Start on the website now loads right back here.`,
                { tone: "info", autoHideMs: 4000 },
            );
        }
        logEvent(`${isAutoSave ? "Auto-saved" : "Saved"} VM state (${fmtBytes(meta.sizeBytes)} ${meta.encoding})`);
        return meta;
    } finally {
        state.savingCheckpoint = false;
    }
}

let autoSaveIntervalTimer = 0;

function startPeriodicAutoSave() {
    stopPeriodicAutoSave();
    autoSaveIntervalTimer = setInterval(() => {
        if (
            state.autoSaveVm
            && engine.isRunning
            && engine.canSnapshot
            && engine.uptimeSeconds() >= 25
        ) {
            saveVmCheckpoint({ isAutoSave: true, silent: true }).catch(() => {});
        }
    }, AUTOSAVE_INTERVAL_MS);
    autoSaveIntervalTimer?.unref?.();
}

function stopPeriodicAutoSave() {
    if (autoSaveIntervalTimer) {
        clearInterval(autoSaveIntervalTimer);
        autoSaveIntervalTimer = 0;
    }
}

/* ---------- Boot & Instant-Start Lifecycle ---------- */

let firstFrameHideTimer = 0;

function showLoading(title, detail = "", fraction = null) {
    dom.loadingOverlay.hidden = false;
    dom.loadingTitle.textContent = title;
    dom.loadingDetail.textContent = detail;
    dom.loadingBar.style.width = fraction !== null ? `${Math.max(6, Math.min(100, Math.round(fraction * 100)))}%` : "24%";
}

function hideLoading() {
    clearTimeout(firstFrameHideTimer);
    firstFrameHideTimer = 0;
    dom.loadingOverlay.hidden = true;
}

const updateStreamMetric = throttle((stats) => {
    const hitPct = Math.round((stats.hitRate || 0) * 100);
    const totalLoaded = (stats.bytesNetwork || 0) + (stats.bytesDiskCache || 0);
    dom.metricStream.textContent = `Stream ${hitPct}% hit · ${fmtBytes(totalLoaded)}`;
}, 250);

const notifyStreamError = throttle((err) => {
    if (!engine.isActive) return;
    showAlert(`ISO stream retry warning: ${err?.message || err}`, { tone: "info", autoHideMs: 5000 });
}, 8000);

/**
 * Primary Start handler:
 * - When a Hugging Face / noVNC Cloud endpoint is configured, connects to the 16 GB native Linux
 *   desktop in <3s and automatically restores the user's saved `/home/demo` workspace from Supabase.
 * - Otherwise, if a saved local WASM VM exists for the active edition, resumes straight into it,
 *   or performs a Direct Kernel Turbo boot.
 */
async function startOrResumeMachine() {
    if (isAnyVmActive()) return;
    const entry = getEntry(state.editionId) || getDefaultEntry();
    if (entry.kind === "fusion-os") {
        await bootFusionMachine({ autoRestore: true });
        return;
    }
    if (isNovncConfigured() && entry.kind !== "custom-os") {
        await bootNoVncMachine({ autoRestore: true });
        return;
    }
    if (Boolean(state.editionSnapshot && state.sourceMode === "stream")) {
        try {
            await restoreSnapshotRecord(state.editionSnapshot.id);
            return;
        } catch (err) {
            logEvent(`Saved VM resume fallback (${err?.message || err}) — performing cold boot.`);
        }
    }
    await bootMachine();
}

async function bootFusionMachine({ autoRestore = true } = {}) {
    if (isAnyVmActive()) return;
    cancelIdleWarmup();
    hideAlert();
    setDrawerOpen(false);
    switchView("console");
    state.bootStartedAt = performance.now();

    if (dom.screenContainer) dom.screenContainer.hidden = true;
    if (dom.novncContainer) dom.novncContainer.hidden = true;
    if (dom.fusionContainer) dom.fusionContainer.hidden = false;

    const cloudHttpEndpoint = getActiveCloudHttpEndpoint();

    try {
        await fusionEngine.start({
            cloudEndpoint: cloudHttpEndpoint,
            ownerToken: state.ownerToken,
            saveKey: state.novncSaveKey,
            autoRestore,
        });
        hideLoading();
        syncTransportState();
        const elapsedMs = Math.max(12, Math.round(performance.now() - state.bootStartedAt));
        dom.metricCpu.textContent = cloudHttpEndpoint ? "Hybrid UI + Cloud Linux" : "FusionOS Native";
        dom.metricRam.textContent = cloudHttpEndpoint ? "RAM 16,384M Bridge" : "RAM Zero-Overhead";
        dom.metricSsd.textContent = "Supabase Vault + VFS";
        dom.metricStream.textContent = "FusionOS · Win + Mac + Linux";
        dom.metricDisplay.textContent = `${window.innerWidth || 1366}×${window.innerHeight || 768} Hybrid`;
        dom.capturePill.textContent = "FusionOS 1.0 Live · Windows Snap + macOS Dock + Linux Bash";
        logEvent(`Booted FusionOS 1.0 (Win + Mac + Linux) in ${elapsedMs}ms`);
    } catch (error) {
        hideLoading();
        if (dom.fusionContainer) dom.fusionContainer.hidden = true;
        if (dom.screenContainer) dom.screenContainer.hidden = false;
        showAlert(error?.message || String(error));
        syncTransportState();
    }
}

async function saveFusionCloudState() {
    if (!fusionEngine.isActive || state.savingFusion) return null;
    state.savingFusion = true;
    syncTransportState();
    try {
        const res = await fusionEngine.saveToVault();
        state.lastSavedAt = Date.now();
        const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        dom.metricSave.textContent = `Cloud ${stamp}`;
        showAlert(
            "Saved FusionOS files, code projects, and desktop preferences to your private Supabase Vault!",
            { tone: "info", autoHideMs: 4200 },
        );
        logEvent("Saved FusionOS workspace to Supabase Vault.");
        return res;
    } finally {
        state.savingFusion = false;
        syncTransportState();
    }
}

async function bootNoVncMachine({ autoRestore = true } = {}) {
    if (isAnyVmActive()) return;
    cancelIdleWarmup();
    hideAlert();
    setDrawerOpen(false);
    switchView("console");
    state.bootStartedAt = performance.now();

    if (dom.screenContainer) dom.screenContainer.hidden = true;
    if (dom.fusionContainer) dom.fusionContainer.hidden = true;
    if (dom.novncContainer) dom.novncContainer.hidden = false;
    syncTransportState();

    const fallbackRenderUrl = state.renderUrl || RENDER_DEFAULT_URL;
    let targetRawUrl = state.novncUrl || fallbackRenderUrl;
    let usedRenderFallback = false;

    try {
        if (state.cloudProvider === "codespace") {
            // 1. Optional 0-click GitHub REST API discovery + auto-wake
            if (state.ghCodespaceToken) {
                showLoading("Checking / waking 16 GB GitHub Codespace via GitHub API…", "api.github.com", 0.25);
                const ghRes = await wakeOrDiscoverGithubCodespace({
                    token: state.ghCodespaceToken,
                    currentUrl: state.codespaceUrl,
                    onStatus: (msg) => showLoading(msg, "GitHub Codespaces", 0.45),
                });
                if (ghRes.ok && ghRes.portUrl) {
                    state.codespaceUrl = ghRes.portUrl;
                    state.novncUrl = resolveProviderRawUrl("codespace", state.renderUrl, state.codespaceUrl);
                    savePrefs();
                    syncUiFromState();
                }
            }

            if (state.codespaceUrl) {
                const bridged = buildBridgedCodespaceEndpoint(state.codespaceUrl, {
                    bridgeBaseUrl: fallbackRenderUrl,
                    currentHostname: currentHost,
                });
                targetRawUrl = bridged.ok ? bridged.wsUrl : fallbackRenderUrl;
            } else {
                targetRawUrl = fallbackRenderUrl;
                usedRenderFallback = true;
            }
        }

        let ep = normalizeNoVncEndpoint(targetRawUrl);
        if (!ep.ok) {
            targetRawUrl = fallbackRenderUrl;
            ep = normalizeNoVncEndpoint(targetRawUrl);
            usedRenderFallback = true;
        }

        showLoading(
            autoRestore ? "Waking Cloud VM & checking Supabase Save Vault…" : "Connecting to noVNC Cloud…",
            ep.hostLabel || ep.host,
            0.4,
        );

        let res;
        try {
            res = await novncEngine.start({
                endpointUrl: targetRawUrl,
                saveKey: state.novncSaveKey,
                ownerToken: state.ownerToken,
                autoRestore,
                scaleViewport: true,
                onStatus: (msg) => showLoading(msg, ep.hostLabel || ep.host, 0.72),
            });
        } catch (primaryErr) {
            if (primaryErr?.code === "AUTH_SERVICE_UNAVAILABLE" || primaryErr?.code === "OWNER_AUTH_REQUIRED" || /OWNER_AUTH_REQUIRED/i.test(primaryErr?.message || "")) {
                throw primaryErr;
            }
            // Smart Auto-Fallback: If GitHub Codespace is turned off/asleep, seamlessly boot on Render Cloud!
            if (state.cloudProvider === "codespace" && !usedRenderFallback) {
                usedRenderFallback = true;
                const renderEp = normalizeNoVncEndpoint(fallbackRenderUrl);
                logEvent(`Codespace asleep (${primaryErr?.message || "offline"}) — auto-falling back to Render Cloud.`);
                showLoading(
                    "Codespace is asleep — auto-booting on Render Cloud (750 hrs/mo)…",
                    renderEp.host,
                    0.55,
                );
                ep = renderEp;
                res = await novncEngine.start({
                    endpointUrl: fallbackRenderUrl,
                    saveKey: state.novncSaveKey,
                    ownerToken: state.ownerToken,
                    autoRestore,
                    scaleViewport: true,
                    onStatus: (msg) => showLoading(msg, renderEp.host, 0.78),
                });
            } else {
                throw primaryErr;
            }
        }

        hideLoading();
        const elapsedSec = ((performance.now() - state.bootStartedAt) / 1000).toFixed(2);
        const restored = res?.wakeInfo?.restore?.restored;
        state.novncRestoreFailed = Boolean(res?.wakeInfo?.restore?.warning || res?.wakeInfo?.warning);
        const activeHost = ep.hostLabel || ep.host;
        if (usedRenderFallback) {
            showAlert(
                "GitHub Codespace is currently asleep — automatically booted on Render Cloud (750 hrs/mo) with your shared Supabase Save Vault so you never have to turn Codespace on manually!",
                { tone: "info", autoHideMs: 6500 },
            );
        }
        if (state.novncRestoreFailed) {
            dom.metricSave.textContent = "Restore failed";
            showAlert("Your saved cloud workspace could not be restored. Do not save over it unless you intend to replace it. Disconnect and Boot to retry; retrying may replace files in the current session.");
            logEvent("Cloud workspace restore failed; saves require confirmation.");
        } else if (restored) {
            dom.metricSave.textContent = "Cloud restored";
            logEvent(`Connected noVNC (${activeHost}) + restored /home/demo in ${elapsedSec}s`);
        } else {
            if (res?.wakeInfo?.restore?.exists === false) dom.metricSave.textContent = "No cloud save";
            logEvent(`Connected noVNC (${activeHost}) in ${elapsedSec}s`);
        }
        dom.metricStream.textContent = `noVNC WSS · ${activeHost}`;
        dom.capturePill.textContent = `Live Cloud Desktop (${activeHost}) · Click Save VM anytime`;
    } catch (error) {
        hideLoading();
        if (dom.novncContainer) dom.novncContainer.hidden = true;
        if (dom.screenContainer) dom.screenContainer.hidden = false;
        if (error?.code === "OWNER_AUTH_REQUIRED" || /OWNER_AUTH_REQUIRED/i.test(error?.message || "")) {
            showOwnerLockScreen({
                initialized: true,
                message: "Owner authentication required — please enter your owner password.",
            });
        } else {
            showAlert(error?.message || String(error));
        }
        logEvent(`noVNC connection error: ${error?.message || error}`);
        syncTransportState();
    }
}

async function saveNoVncCloudState({ label = "" } = {}) {
    if (!novncEngine.isActive || state.savingNovnc) return null;
    state.savingNovnc = true;
    syncTransportState();
    try {
        const saveLabel = label || "antiX 16 GB Cloud VM";
        const confirmOverwrite = () => window.confirm(
            "Your previous cloud workspace could not be restored. Saving this session may permanently replace that saved workspace. Cancel to keep the saved copy. Continue and overwrite it?",
        );
        let allowOverwriteAfterRestoreFailure = state.novncRestoreFailed;
        if (allowOverwriteAfterRestoreFailure && !confirmOverwrite()) return null;
        let res;
        try {
            res = await novncEngine.saveWorkspace({label: saveLabel, allowOverwriteAfterRestoreFailure});
        } catch (error) {
            // The server also remembers failures from another browser tab.
            if (error?.code !== "RESTORE_FAILED" || allowOverwriteAfterRestoreFailure) throw error;
            state.novncRestoreFailed = true;
            if (!confirmOverwrite()) return null;
            res = await novncEngine.saveWorkspace({label: saveLabel, allowOverwriteAfterRestoreFailure: true});
        }
        state.novncRestoreFailed = false;
        state.lastSavedAt = Date.now();
        const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const bytes = res?.sizeBytes || res?.vault?.meta?.sizeBytes || 0;
        state.novncVaultStatus = "saved";
        state.novncCloudMeta = res?.vault?.meta || {
            sizeBytes: bytes,
            savedAt: new Date().toISOString(),
            label: label || "antiX 16 GB Cloud VM",
        };
        dom.metricSave.textContent = `Cloud ${stamp}`;
        syncSavedVmButtons();
        showAlert(
            `Saved /home/demo (${fmtBytes(bytes)} tar.gz) to zero-expiration Supabase Vault — auto-restores whenever you Boot!`,
            { tone: "info", autoHideMs: 4500 },
        );
        logEvent(`Saved noVNC workspace to Supabase Vault (${fmtBytes(bytes)})`);
        return res;
    } finally {
        state.savingNovnc = false;
        syncTransportState();
    }
}

async function bootMachine({ initialState = null, snapshotName = "" } = {}) {
    if (engine.isActive) return;
    cancelIdleWarmup();
    hideAlert();
    setDrawerOpen(false);
    switchView("console");
    state.bootStartedAt = performance.now();

    const entry = getEntry(state.editionId) || getDefaultEntry();
    const isCustomOs = entry.kind === "custom-os" && state.sourceMode === "stream";

    if (entry.arch === "x86_64" && !state.acpi) {
        state.acpi = true;
        syncUiFromState();
    }
    if (isCustomOs && state.virtioGpu) {
        // ApexOS 64 drives the 256 MB Bochs VBE SVGA PCI LFB @ 0xE0000000 directly.
        state.virtioGpu = false;
        syncUiFromState();
    }

    const abortController = new AbortController();
    state.bootAbort = abortController;

    try {
        showLoading(`Preparing ${entry.name}…`, "", 0.1);

        const disks = {};
        const managedBuffers = {};
        let bzimage = null;
        let initrd = null;
        let cmdline = "";
        let deviceSlot = entry.device || "cdrom";

        if (isCustomOs) {
            showLoading(`Loading ${entry.name} kernel…`, fmtBytes(entry.sizeBytes), 0.35);
            if (!initialState) {
                const cachedApex = apexKernelCache.get(entry.localBzImageUrl);
                if (cachedApex) {
                    bzimage = cachedApex.slice(0);
                } else {
                    const kernelBuf = await fetchWithProgress(entry.localBzImageUrl, {
                        signal: abortController.signal,
                        onProgress: (loaded, total) => {
                            showLoading(`Loading ${entry.name}…`, fmtBytes(loaded), total ? 0.2 + 0.4 * (loaded / total) : 0.5);
                        },
                    });
                    const aligned = new ArrayBuffer(kernelBuf.byteLength);
                    new Uint8Array(aligned).set(new Uint8Array(kernelBuf));
                    apexKernelCache.set(entry.localBzImageUrl, aligned);
                    bzimage = aligned.slice(0);
                }
            }
            dom.metricStream.textContent = "ApexOS 64 · Local RAM";
        } else {
            let diskSpec;
            if (state.sourceMode === "file") {
                if (!state.localFile) {
                    switchView("bootmedia");
                    throw new Error("Choose a local `.iso` or `.img` file first.");
                }
                deviceSlot = inferDeviceFromName(state.localFile.name);
                diskSpec = { kind: "file", file: state.localFile };
            } else if (state.sourceMode === "url") {
                const check = validateRemoteUrl(state.customUrl);
                if (!check.ok) {
                    switchView("bootmedia");
                    throw new Error(check.reason);
                }
                deviceSlot = inferDeviceFromName(check.url);
                diskSpec = { kind: "url", url: check.url, preProbed: state.probedCustomUrl };
            } else {
                showLoading(`Connecting to ${entry.name} Edge CDN…`, "Immutable chunk stream", 0.18);
                const resolvedStream = await resolveEditionStream(entry, {
                    signal: abortController.signal,
                    useMemo: true,
                });
                if (!resolvedStream.ok) {
                    throw new Error(resolvedStream.reason);
                }
                logEvent(`Streaming ${entry.name} via ${resolvedStream.via} (${fmtBytes(resolvedStream.size)})`);
                diskSpec = {
                    kind: "url",
                    url: resolvedStream.url,
                    fallbackUrls: resolvedStream.fallbackUrls || [],
                    label: entry.name,
                    preProbed: { ok: true, url: resolvedStream.url, size: resolvedStream.size, mode: "range", status: 206 },
                };
            }

            const primaryMedia = await resolveDiskSource(diskSpec, {
                signal: abortController.signal,
                persistIsoCache: state.persistIsoCache,
                diskCache: isoCache,
                onStatus: (msg) => showLoading(msg, "", 0.25),
                onProgress: (loaded, total) => {
                    if (!engine.isActive) {
                        showLoading("Downloading image…", total ? `${fmtBytes(loaded)} / ${fmtBytes(total)}` : fmtBytes(loaded), total ? 0.25 + 0.45 * (loaded / total) : 0.45);
                    }
                },
                onStreamStats: updateStreamMetric,
                onStreamError: notifyStreamError,
            });

            disks[deviceSlot] = primaryMedia.v86;
            managedBuffers[deviceSlot] = primaryMedia.streamBuffer;

            const wantDirectKernel = !initialState
                && state.bootMode === "direct"
                && state.bootOrder !== "disk-first"
                && deviceSlot === "cdrom";

            if (wantDirectKernel) {
                const reader = createRangeReaderFromMedia(primaryMedia);
                if (reader) {
                    let layout = null;
                    if (
                        state.sourceMode === "stream"
                        && entry.bootHint
                        && primaryMedia.sizeBytes === entry.sizeBytes
                    ) {
                        layout = entry.bootHint;
                    } else {
                        showLoading("Inspecting ISO-9660 boot layout…", "", 0.36);
                        const inspected = await inspectIsoBootLayout(reader, {
                            signal: abortController.signal,
                        });
                        if (inspected?.ok) layout = inspected;
                    }

                    if (layout?.kernel && layout?.initrd) {
                        const preset = getBootPreset(state.bootProfileId);
                        const assets = await loadDirectKernelAssets(layout, reader, {
                            kernelChoice: state.kernelChoice,
                            diskCache: state.persistIsoCache ? isoCache : null,
                            persistCache: state.persistIsoCache,
                            signal: abortController.signal,
                            onProgress: (loaded, total) => {
                                const frac = total > 0 ? 0.38 + 0.46 * (loaded / total) : 0.6;
                                showLoading(
                                    "Loading Linux kernel & initramfs…",
                                    `${fmtBytes(loaded)} / ${fmtBytes(total)}`,
                                    frac,
                                );
                            },
                        });

                        bzimage = assets.bzimage;
                        initrd = assets.initrd;

                        if (assets.header?.is64Bit && !state.acpi) {
                            state.acpi = true;
                            syncUiFromState();
                        }

                        cmdline = buildAntiXCmdline({
                            flavor: layout.flavor || "antix",
                            presetCmdline: preset.cmdline,
                            netEnabled: state.netMode !== "none",
                            extraCmdline: state.customCmdline,
                        });

                        if (primaryMedia.streamBuffer?.warmRegions && layout.squashfs) {
                            const warmRegions = computeSquashfsWarmRegions(layout, primaryMedia.sizeBytes);
                            primaryMedia.streamBuffer.warmRegions(warmRegions).catch(() => {});
                        }

                        const cacheTag = assets.fromCache ? "IndexedDB cache hit" : "parallel HTTP 206";
                        logEvent(`Direct Kernel Turbo: ${assets.kernelPath} + ${assets.initrdPath} (${cacheTag})`);
                        refreshStorageBadges().catch(() => {});
                    } else {
                        logEvent("ISO has no Linux bzImage/initrd layout — booting via SeaBIOS.");
                    }
                }
            }
        }

        if (state.diskGB > 0 && deviceSlot !== "hda") {
            showLoading("Mounting persistent sparse SSD…", `${state.diskGB} GB`, 0.72);
            const ssd = new SparseDiskBuffer({
                diskId: activeSsdIdFor(entry.id),
                sizeMB: state.diskGB * 1024,
                onUsage: ({ allocatedBytes }) => {
                    state.ssdAllocatedBytes = allocatedBytes;
                    updateSsdTelemetry();
                },
            });
            await ssd.load();
            state.activeSsd = ssd;
            state.ssdAllocatedBytes = ssd.allocatedBytes;
            updateSsdTelemetry();
            disks.hda = ssd;
            managedBuffers.hda = ssd;
        }

        showLoading(
            initialState ? "Restoring saved VM…" : "Compiling v86_64 WebAssembly JIT…",
            `${state.memoryMB} MB RAM · ${state.vgaMB} MB GPU`,
            0.88,
        );
        resetSerialBuffer();
        dom.serialOutput.textContent = "";

        await engine.start({
            memoryMB: state.memoryMB,
            vgaMB: state.vgaMB,
            bootOrder: state.bootOrder,
            acpi: state.acpi,
            virtioBalloon: state.virtioBalloon,
            enable9p: state.enable9p,
            enableAudio: state.enableAudio,
            cpuidLevel: state.cpuidLevel,
            virtioGpu: state.virtioGpu,
            cpuMode: state.cpuMode,
            netMode: state.netMode,
            nicType: state.nicType,
            mtu: state.mtu,
            relayUrl: state.relayUrl,
            disks,
            managedBuffers,
            bzimage,
            initrd,
            cmdline,
            initialState,
        });

        engine.setAudioMuted(state.audioMuted);
        startPeriodicAutoSave();
        fitScreenToViewport();

        if (initialState) {
            hideLoading();
            logEvent(`Resumed saved VM "${snapshotName || entry.name}" (${state.memoryMB} MB RAM)`);
        } else {
            showLoading(
                isCustomOs ? "Booting ApexOS 64 Long Mode kernel…" : (bzimage ? "Booting antiX Linux kernel…" : "Starting SeaBIOS bootloader…"),
                "Initializing display",
                0.96,
            );
            clearTimeout(firstFrameHideTimer);
            firstFrameHideTimer = setTimeout(() => hideLoading(), 3500);
            logEvent(`Booted ${entry.name} (${isCustomOs ? "Bare-Metal x86_64" : (bzimage ? "Direct Kernel Turbo" : "BIOS")}, ${state.memoryMB} MB RAM, ${state.vgaMB} MB VRAM)`);
        }
    } catch (error) {
        hideLoading();
        stopPeriodicAutoSave();
        state.activeSsd = null;
        if (!abortController.signal.aborted) {
            showAlert(error?.message || String(error));
            logEvent(`Boot error: ${error?.message || error}`);
        }
        syncTransportState();
    } finally {
        state.bootAbort = null;
    }
}

async function powerOffMachine() {
    state.bootAbort?.abort();
    stopPeriodicAutoSave();
    flushSerialBufferNow();
    input.release();
    if (dom.guestToolsMenu) dom.guestToolsMenu.open = false;

    if (fusionEngine.isActive) {
        await fusionEngine.stop();
        if (dom.fusionContainer) dom.fusionContainer.hidden = true;
        if (dom.screenContainer) dom.screenContainer.hidden = false;
        hideLoading();
        dom.metricCpu.textContent = "CPU —";
        dom.metricStream.textContent = "Stream idle";
        dom.metricDisplay.textContent = "80×25 text";
        dom.metricUptime.textContent = "0s";
        dom.capturePill.textContent = "Click screen to capture · Ctrl+Alt+G release";
        syncUiFromState();
        syncTransportState();
        logEvent("Closed FusionOS session.");
        return;
    }

    if (novncEngine.isActive) {
        await novncEngine.stop();
        if (dom.novncContainer) dom.novncContainer.hidden = true;
        if (dom.screenContainer) dom.screenContainer.hidden = false;
        hideLoading();
        dom.metricCpu.textContent = "CPU —";
        dom.metricStream.textContent = "Stream idle";
        dom.metricDisplay.textContent = "80×25 text";
        dom.metricUptime.textContent = "0s";
        dom.capturePill.textContent = "Click screen to capture · Ctrl+Alt+G release";
        syncUiFromState();
        syncTransportState();
        logEvent("Disconnected noVNC session.");
        return;
    }

    // Auto-save running VM before powering off (unless saved within the last 3s)
    if (
        state.autoSaveVm
        && engine.isRunning
        && engine.canSnapshot
        && Date.now() - state.lastSavedAt > 3000
    ) {
        await saveVmCheckpoint({ isAutoSave: true, silent: true }).catch(() => {});
    }

    await engine.stop();
    state.activeSsd = null;
    hideLoading();
    dom.metricCpu.textContent = "CPU —";
    dom.metricStream.textContent = "Stream idle";
    dom.metricDisplay.textContent = "80×25 text";
    dom.metricUptime.textContent = "0s";
    refreshStorageBadges().catch(() => {});
    refreshSnapshots().catch(() => {});
    logEvent("Machine powered off.");
}

function syncTransportState() {
    const canPaste = novncEngine.isRunning || (!fusionEngine.isActive && !novncEngine.isActive && engine.isRunning);
    dom.btnPaste.disabled = !canPaste;
    dom.btnApplyDesktopStyle.disabled = !novncEngine.isRunning;
    dom.consolePaste.disabled = !canPaste;
    dom.pasteSend.disabled = !canPaste;
    if (dom.consoleMouseLock) {
        dom.consoleMouseLock.hidden = !engine.isRunning || novncEngine.isActive || fusionEngine.isActive;
    }
    if (fusionEngine.isActive) {
        const running = fusionEngine.state === "running";
        if (dom.viewport) dom.viewport.dataset.vmActive = String(running);
        dom.vmStateBadge.dataset.state = fusionEngine.state;
        dom.vmStateLabel.textContent = running ? "FusionOS Live" : "Booting…";

        dom.idleCard.hidden = running;
        dom.screenContainer.dataset.active = "false";
        dom.editionSelect.disabled = running;

        dom.btnBoot.hidden = running;
        dom.btnStop.hidden = !running;

        dom.btnQuickSave.disabled = !running || state.savingFusion;
        dom.btnQuickSave.textContent = state.savingFusion ? "Saving…" : "Save VM";
        dom.btnQuickSave.title = "Save FusionOS files, code projects, and desktop theme to Supabase Vault";

        dom.btnPause.disabled = true;
        dom.btnPause.textContent = "Pause";
        dom.btnRestart.disabled = !running;

        dom.btnSendEnter.disabled = true;
        dom.btnCad.disabled = true;
        dom.btnLockMouse.disabled = true;
        dom.btnScreenshot.disabled = true;
        dom.btnSaveSnapshot.disabled = !running || state.savingFusion;
        dom.btnExportSnapshot.disabled = true;
        dom.btnPull9p.disabled = true;
        dom.btnShareTheme.disabled = true;
        dom.btnSendSerial.disabled = true;
        dom.btnSendTextClipboard.disabled = true;
        return;
    }

    if (novncEngine.isActive) {
        const ns = novncEngine.state;
        const running = ns === "running";
        const starting = ns === "starting";
        const active = running || starting;
        if (dom.viewport) dom.viewport.dataset.vmActive = String(active);

        dom.vmStateBadge.dataset.state = ns;
        dom.vmStateLabel.textContent = running ? "noVNC Live" : (starting ? "Connecting…" : "Ready");

        dom.idleCard.hidden = active;
        dom.screenContainer.dataset.active = "false";
        switchView(active ? "console" : "overview");
        dom.editionSelect.disabled = active;

        dom.btnBoot.hidden = active;
        dom.btnStop.hidden = !active;

        dom.btnQuickSave.disabled = !running || state.savingNovnc;
        dom.btnQuickSave.textContent = state.savingNovnc ? "Saving…" : "Save VM";
        dom.btnQuickSave.title = running
            ? "Save /home/demo to permanent Supabase Vault right now"
            : "Wait for noVNC desktop to connect";

        dom.btnPause.disabled = true;
        dom.btnPause.textContent = "Pause";
        dom.btnRestart.disabled = !running;

        dom.btnSendEnter.disabled = !running;
        dom.btnCad.disabled = !running;
        dom.btnLockMouse.disabled = true;
        dom.btnScreenshot.disabled = !running;
        dom.btnSaveSnapshot.disabled = !running || state.savingNovnc;
        dom.btnExportSnapshot.disabled = true;
        dom.btnPull9p.disabled = true;
        dom.btnShareTheme.disabled = true;
        dom.btnSendSerial.disabled = true;
        dom.btnSendTextClipboard.disabled = !running;
        return;
    }

    const s = engine.state;
    const running = s === "running";
    const paused = s === "paused";
    const starting = s === "starting";
    const active = running || paused || starting;
    const snapAllowed = (running || paused) && state.memoryMB <= SNAPSHOT_MAX_RAM_MB;
    if (dom.viewport) dom.viewport.dataset.vmActive = String(active);

    dom.vmStateBadge.dataset.state = s;
    dom.vmStateLabel.textContent =
        s === "running" ? "Running"
        : s === "paused" ? (engine.ecoPaused ? "ECO Paused" : "Paused")
        : s === "starting" ? "Booting…"
        : s === "error" ? "Error"
        : "Ready";

    dom.idleCard.hidden = active;
    dom.screenContainer.dataset.active = String(active);
    switchView(active ? "console" : "overview");
    dom.editionSelect.disabled = active;

    dom.btnBoot.hidden = active;
    dom.btnStop.hidden = !active;

    dom.btnQuickSave.textContent = "Save VM";
    dom.btnQuickSave.disabled = !snapAllowed;
    dom.btnQuickSave.title = !active
        ? "Boot the VM first to save its live state"
        : (snapAllowed
            ? "Save live VM state to browser so clicking Start resumes right here"
            : `Live snapshots require <= ${SNAPSHOT_MAX_RAM_MB} MB RAM (Overdrive mem64 active)`);

    dom.btnPause.disabled = !(running || paused);
    dom.btnPause.textContent = paused ? "Resume" : "Pause";
    dom.btnRestart.disabled = !(running || paused);

    dom.btnSendEnter.disabled = !running;
    dom.btnCad.disabled = !running;
    dom.btnLockMouse.disabled = !running;
    dom.btnScreenshot.disabled = !(running || paused);
    dom.btnSaveSnapshot.disabled = !snapAllowed;
    dom.btnExportSnapshot.disabled = !snapAllowed;
    dom.btnPull9p.disabled = !(running || paused) || !state.enable9p;
    dom.btnShareTheme.disabled = !(running || paused) || !state.enable9p;
    dom.btnSendSerial.disabled = !running;
    dom.btnSendTextClipboard.disabled = !running;
}

/* ---------- Batched Serial Renderer & Engine Event Wiring ---------- */

let pendingSerialChunk = "";
let serialFlushTimer = 0;

function resetSerialBuffer() {
    pendingSerialChunk = "";
    if (serialFlushTimer) {
        clearTimeout(serialFlushTimer);
        serialFlushTimer = 0;
    }
}

function flushSerialBufferNow() {
    if (serialFlushTimer) {
        clearTimeout(serialFlushTimer);
        serialFlushTimer = 0;
    }
    if (!pendingSerialChunk) return;
    dom.serialOutput.textContent = (dom.serialOutput.textContent + pendingSerialChunk).slice(-16_000);
    pendingSerialChunk = "";
    if (!dom.settingsDrawer.hidden) {
        dom.serialOutput.scrollTop = dom.serialOutput.scrollHeight;
    }
}

engine.addEventListener("state", () => {
    if (!engine.isRunning) input.release();
    syncTransportState();
    fitScreenToViewport();
});

engine.addEventListener("first-output", (e) => {
    hideLoading();
    fitScreenToViewport();
    if (state.bootStartedAt > 0) {
        const elapsedSec = ((performance.now() - state.bootStartedAt) / 1000).toFixed(2);
        logEvent(`First output in ${elapsedSec}s (${e.detail?.via || "display"})`);
    }
});

engine.addEventListener("screen-resize", (e) => {
    const { mode, width, height, bpp } = e.detail;
    dom.metricDisplay.textContent = mode === "graphical"
        ? `${width}×${height}${bpp ? `×${bpp}` : ""}`
        : `${width || 80}×${height || 25} text`;
    fitScreenToViewport();
});

engine.addEventListener("metrics", (e) => {
    const { mips, jitBytes, uptime, net, ide, ecoPaused } = e.detail;
    if (ecoPaused) {
        dom.metricCpu.textContent = "CPU ECO idle";
    } else {
        const jitPart = jitBytes > 0 ? ` · ${fmtBytes(jitBytes)} JIT` : "";
        dom.metricCpu.textContent = `CPU ${mips.toFixed(0)} MIPS${jitPart}`;
    }
    if (ide) {
        updateSsdTelemetry(ide);
    }
    if (net && (net.rxBytes + net.txBytes > 0) && state.editionId === "apex-os-64") {
        dom.metricStream.textContent = `Net ${fmtBytes(net.rxBytes + net.txBytes)}`;
    }
    dom.metricUptime.textContent = fmtDuration(uptime);
});

engine.addEventListener("serial", (e) => {
    pendingSerialChunk += e.detail.char;
    if (!serialFlushTimer) {
        serialFlushTimer = setTimeout(flushSerialBufferNow, 45);
        serialFlushTimer?.unref?.();
    }
});

engine.addEventListener("error", (e) => {
    hideLoading();
    showAlert(e.detail.message || "Emulator resource failed to load.");
});

novncEngine.addEventListener("state", () => {
    syncTransportState();
});

novncEngine.addEventListener("first-output", () => {
    hideLoading();
    if (state.bootStartedAt > 0) {
        const elapsedSec = ((performance.now() - state.bootStartedAt) / 1000).toFixed(2);
        logEvent(`noVNC live desktop ready in ${elapsedSec}s`);
    }
});

novncEngine.addEventListener("screen-resize", (e) => {
    const { width, height } = e.detail;
    dom.metricDisplay.textContent = `${width || 1366}×${height || 768} VNC`;
});

novncEngine.addEventListener("metrics", (e) => {
    const { uptime, host } = e.detail;
    dom.metricUptime.textContent = fmtDuration(uptime);
    if (host) {
        const loadPart = Array.isArray(host.loadavg) ? ` · load ${Number(host.loadavg[0] || 0).toFixed(2)}` : "";
        dom.metricCpu.textContent = host.cpuQuota
            ? `CPU quota ${host.cpuQuota}${host.loadavg ? ` · host load ${Number(host.loadavg[0]).toFixed(2)}` : ""}`
            : (host.cpus ? `${host.cpus} host cores${loadPart}` : "CPU quota unknown");
        if (host.ramTotalMB) {
            if (host.ramTotalMB >= 32768) {
                const freeGB = Math.max(0, Math.round((host.ramTotalMB - (host.ramUsedMB || 0)) / 1024));
                const totalGB = Math.round(host.ramTotalMB / 1024);
                dom.metricRam.textContent = `RAM ${freeGB}G free / ${totalGB}G`;
            } else {
                dom.metricRam.textContent = `RAM ${host.ramUsedMB || 0}M / ${host.ramTotalMB}M`;
            }
        }
        if (host.diskTotalGB) {
            const freeDiskGB = Math.max(0, Math.round(host.diskTotalGB - (host.diskUsedGB || 0)));
            dom.metricSsd.textContent = host.diskTotalGB >= 500
                ? `NVMe ${freeDiskGB}G free`
                : `SSD ${host.diskUsedGB || 0}G / ${host.diskTotalGB}G`;
        }
    } else {
        dom.metricCpu.textContent = "CPU quota unknown";
    }
});

novncEngine.addEventListener("clipboard", (e) => {
    const text = e.detail?.text;
    if (text && navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
    }
});

novncEngine.addEventListener("disconnected", () => {
    dom.metricStream.textContent = "Cloud disconnected";
    dom.metricCpu.textContent = "CPU —";
    dom.metricRam.textContent = "RAM —";
});

novncEngine.addEventListener("error", (e) => {
    hideLoading();
    showAlert(e.detail?.message || "noVNC connection failed.");
});

fusionEngine.addEventListener("state", () => {
    syncTransportState();
});

fusionEngine.addEventListener("first-output", (e) => {
    hideLoading();
    const bootMs = e.detail?.bootMs;
    if (bootMs !== undefined) logEvent(`FusionOS live desktop ready in ${bootMs}ms`);
});

fusionEngine.addEventListener("metrics", (e) => {
    const { uptime, host } = e.detail || {};
    if (uptime !== undefined) dom.metricUptime.textContent = fmtDuration(uptime);
    if (host) {
        const loadPart = Array.isArray(host.loadavg) ? ` · load ${Number(host.loadavg[0] || 0).toFixed(2)}` : "";
        if (host.cpus) dom.metricCpu.textContent = `${host.cpus}× Native x86_64${loadPart}`;
        if (host.ramTotalMB) {
            if (host.ramTotalMB >= 32768) {
                const freeGB = Math.max(0, Math.round((host.ramTotalMB - (host.ramUsedMB || 0)) / 1024));
                const totalGB = Math.round(host.ramTotalMB / 1024);
                dom.metricRam.textContent = `RAM ${freeGB}G free / ${totalGB}G`;
            } else {
                dom.metricRam.textContent = `RAM ${host.ramUsedMB || 0}M / ${host.ramTotalMB}M`;
            }
        }
        if (host.diskTotalGB) {
            const freeDiskGB = Math.max(0, Math.round(host.diskTotalGB - (host.diskUsedGB || 0)));
            dom.metricSsd.textContent = host.diskTotalGB >= 500
                ? `NVMe ${freeDiskGB}G free`
                : `SSD ${host.diskUsedGB || 0}G / ${host.diskTotalGB}G`;
        }
    }
});

/* ---------- Snapshots ---------- */

async function restoreSnapshotRecord(id) {
    const { meta, buffer } = await sessionStore.load(id);
    if (!engine.isActive) {
        if (meta.profileId && getEntry(meta.profileId)) {
            selectEdition(meta.profileId);
        }
        if (meta.config) {
            if (meta.config.memoryMB) state.memoryMB = meta.config.memoryMB;
            if (meta.config.vgaMB) state.vgaMB = meta.config.vgaMB;
            if (meta.config.diskGB !== undefined) state.diskGB = meta.config.diskGB;
            if (meta.config.bootOrder) state.bootOrder = meta.config.bootOrder;
            if (meta.config.acpi !== undefined) state.acpi = meta.config.acpi;
            if (meta.config.virtioGpu !== undefined) state.virtioGpu = meta.config.virtioGpu;
            if (meta.config.virtioBalloon !== undefined) state.virtioBalloon = meta.config.virtioBalloon;
            if (meta.config.enable9p !== undefined) state.enable9p = meta.config.enable9p;
            if (meta.config.enableAudio !== undefined) state.enableAudio = meta.config.enableAudio;
            if (meta.config.cpuidLevel !== undefined) state.cpuidLevel = meta.config.cpuidLevel;
            if (meta.config.nicType) state.nicType = meta.config.nicType;
            if (meta.config.netMode) state.netMode = meta.config.netMode;
        }
        syncUiFromState();
        await bootMachine({ initialState: buffer, snapshotName: meta.name });
    } else {
        await engine.restoreState(buffer);
        fitScreenToViewport();
    }
    setDrawerOpen(false);
    showAlert(`Resumed "${meta.name}".`, { tone: "info", autoHideMs: 3000 });
}

async function refreshSnapshots() {
    if (!sessionStore.supported) {
        state.editionSnapshot = null;
        state.latestSnapshot = null;
        syncSavedVmButtons();
        dom.snapshotList.innerHTML = `<li class="field-hint">IndexedDB unavailable — use Export/Import .bin.</li>`;
        return;
    }
    const items = await sessionStore.list();
    state.editionSnapshot = items.find((item) => item.profileId === state.editionId) || null;
    state.latestSnapshot = state.editionSnapshot || items[0] || null;
    syncSavedVmButtons();

    if (!items.length) {
        dom.snapshotList.innerHTML = `<li class="field-hint">No saved VM states yet — click "Save VM" while running.</li>`;
        return;
    }
    dom.snapshotList.innerHTML = items.map((item) => {
        const sizeNote = item.encoding === "gzip" && item.rawSizeBytes
            ? `${fmtBytes(item.sizeBytes)} gzip (raw ${fmtBytes(item.rawSizeBytes)})`
            : fmtBytes(item.sizeBytes);
        return `
            <li class="snapshot-item">
                <div class="snapshot-meta">
                    <span class="snapshot-name">${escapeHtml(item.name)}</span>
                    <span class="snapshot-sub">${escapeHtml(item.profileName)} · ${sizeNote}</span>
                </div>
                <div class="btn-cluster">
                    <button type="button" class="btn btn-xs" data-restore-id="${escapeHtml(item.id)}">Restore</button>
                    <button type="button" class="btn btn-xs btn-ghost" data-delete-id="${escapeHtml(item.id)}" aria-label="Delete snapshot">✕</button>
                </div>
            </li>
        `;
    }).join("");
}

/* ---------- Fullscreen & Screenshot ---------- */

async function toggleFullscreen() {
    try {
        if (document.fullscreenElement) {
            await document.exitFullscreen();
        } else {
            await dom.viewport.requestFullscreen();
        }
    } catch (error) {
        showAlert(`Fullscreen unavailable: ${error?.message || error}`);
    }
}

async function captureGuestScreenshot() {
    try {
        const blob = novncEngine.isActive
            ? await novncEngine.captureScreenshotBlob()
            : await engine.captureScreenshotBlob();
        const tag = novncEngine.isActive ? "novnc-cloud" : state.editionId;
        downloadBlob(blob, `${tag}-${Date.now()}.png`);
        showAlert("Saved PNG framebuffer screenshot.", { tone: "info", autoHideMs: 2500 });
    } catch (err) {
        showAlert(err.message);
    }
}

/* ---------- Attach Local File Helper ---------- */

function attachLocalFile(file) {
    if (!file) return;
    state.localFile = file;
    state.sourceMode = "file";
    dom.drawerFileSummary.textContent = `Attached: ${file.name} (${fmtBytes(file.size)})`;
    syncUiFromState();
    showAlert(`Mounted ${file.name} (${fmtBytes(file.size)}). Click Boot to start.`, { tone: "info", autoHideMs: 4000 });
}

/* ---------- UI Event Listeners ---------- */

function applyNovncUrlInput() {
    const raw = (dom.novncUrlInput?.value || "").trim();
    if (!raw) {
        if (state.cloudProvider === "codespace") {
            state.codespaceUrl = "";
            state.novncUrl = resolveProviderRawUrl("codespace", state.renderUrl, "");
            savePrefs();
            syncUiFromState();
            showAlert("Cleared Codespace URL — Codespace tab will auto-fall back to Render Cloud until linked.", { tone: "info", autoHideMs: 3600 });
            return;
        }
        selectCloudProvider("wasm");
        showAlert("Switched to offline browser WASM mode.", { tone: "info", autoHideMs: 3000 });
        return;
    }
    const ep = normalizeNoVncEndpoint(raw);
    if (!ep.ok) {
        showAlert(ep.reason);
        return;
    }
    if (ep.isCodespace) {
        state.codespaceUrl = ep.httpBase;
        selectCloudProvider("codespace");
    } else {
        state.renderUrl = ep.httpBase;
        selectCloudProvider("render");
    }
    if (dom.novncSetupDetails) dom.novncSetupDetails.open = false;
    showAlert(
        `Saved ${ep.isCodespace ? "GitHub Codespace" : "Render Cloud"} endpoint (${ep.hostLabel || ep.host})! Press Boot anytime.`,
        { tone: "info", autoHideMs: 4200 },
    );
}

function bindEvents() {
    dom.cloudProviderGrid?.addEventListener("click", (e) => {
        const card = e.target.closest("[data-provider]");
        if (!card || isAnyVmActive()) return;
        selectCloudProvider(card.dataset.provider);
    });

    dom.btnNovncConnect?.addEventListener("click", () => applyNovncUrlInput());
    dom.novncUrlInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            applyNovncUrlInput();
        }
    });
    dom.ghCodespaceTokenInput?.addEventListener("change", (e) => {
        state.ghCodespaceToken = (e.target.value || "").trim();
        savePrefs();
        syncUiFromState();
        if (state.ghCodespaceToken) {
            showAlert("Saved GitHub Auto-Wake Token in browser storage — Codespaces can now auto-start when sleeping!", { tone: "info", autoHideMs: 4200 });
        } else {
            showAlert("Cleared GitHub Auto-Wake Token (Render auto-fallback remains active).", { tone: "info", autoHideMs: 3200 });
        }
    });
    dom.btnNovncClear?.addEventListener("click", () => {
        selectCloudProvider("wasm");
    });

    dom.novncSaveKeyInput?.addEventListener("change", (e) => {
        const cleaned = (e.target.value || "").trim();
        if (cleaned.length >= 12) {
            state.novncSaveKey = getOrCreateSaveKey(cleaned);
            savePrefs();
            refreshNoVncVaultMeta().catch(() => {});
            showAlert("Updated noVNC Cloud Save Key.", { tone: "info", autoHideMs: 2800 });
        } else {
            e.target.value = state.novncSaveKey;
            showAlert("Save Key must be at least 12 characters.");
        }
    });
    dom.btnCopySaveKey?.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(state.novncSaveKey);
            showAlert("Copied noVNC Cloud Save Key to clipboard.", { tone: "info", autoHideMs: 2500 });
        } catch {
            dom.novncSaveKeyInput?.select?.();
        }
    });

    dom.editionSelect.addEventListener("change", (e) => selectEdition(e.target.value));
    dom.editionTabs.addEventListener("click", (e) => {
        const tab = e.target.closest("[data-edition]");
        if (tab && !isAnyVmActive()) selectEdition(tab.dataset.edition);
    });

    dom.bootProfilePills.addEventListener("click", (e) => {
        const pill = e.target.closest("[data-boot-profile]");
        if (pill && !isAnyVmActive()) selectBootProfile(pill.dataset.bootProfile);
    });

    // Owner-Only Password Gate (Supabase PBKDF2 + HMAC)
    dom.ownerLockForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const password = dom.ownerPasswordInput?.value || "";
        if (!password) return;
        const isSetup = !state.ownerInitialized;
        if (isSetup) {
            const confirm = dom.ownerConfirmInput?.value || "";
            if (password !== confirm) {
                if (dom.ownerLockError) {
                    dom.ownerLockError.hidden = false;
                    dom.ownerLockError.textContent = "Passwords do not match — try again.";
                }
                return;
            }
            if (password.length < 4) {
                if (dom.ownerLockError) {
                    dom.ownerLockError.hidden = false;
                    dom.ownerLockError.textContent = "Owner password must be at least 4 characters.";
                }
                return;
            }
        }
        if (dom.btnOwnerSubmit) dom.btnOwnerSubmit.disabled = true;
        if (dom.ownerLockError) dom.ownerLockError.hidden = true;
        try {
            if (isSetup) {
                await setupOwnerPassword(password);
                logEvent("Owner password created — website locked to you only.");
            } else {
                await loginOwnerPassword(password);
                logEvent("Owner unlocked the private workstation.");
            }
            unlockOwnerWorkstation(getStoredOwnerToken());
            showAlert(
                isSetup
                    ? "Owner password set! Only you can unlock this website and its Cloud VMs."
                    : "Welcome back, owner — workstation unlocked.",
                { tone: "info", autoHideMs: 3600 },
            );
            if (!isAnyVmActive() && state.autoResumeVisit && (isNovncConfigured() || hasAutoStartableSavedVm())) {
                startOrResumeMachine().catch(() => {});
            }
        } catch (err) {
            if (dom.ownerLockError) {
                dom.ownerLockError.hidden = false;
                dom.ownerLockError.textContent = err?.message || String(err);
            }
        } finally {
            if (dom.btnOwnerSubmit) dom.btnOwnerSubmit.disabled = false;
            if (dom.ownerPasswordInput) dom.ownerPasswordInput.value = "";
            if (dom.ownerConfirmInput) dom.ownerConfirmInput.value = "";
        }
    });

    dom.btnLockSite?.addEventListener("click", () => lockOwnerWorkstation().catch(() => {}));
    dom.btnDrawerLock?.addEventListener("click", () => lockOwnerWorkstation().catch(() => {}));

    dom.btnChangeOwnerPassword?.addEventListener("click", async () => {
        const current = dom.ownerOldPassword?.value || "";
        const next = dom.ownerNewPassword?.value || "";
        if (!current || !next) {
            showAlert("Enter both your current and new owner password.");
            return;
        }
        if (next.length < 4) {
            showAlert("New owner password must be at least 4 characters.");
            return;
        }
        try {
            await changeOwnerPassword(current, next);
            if (dom.ownerOldPassword) dom.ownerOldPassword.value = "";
            if (dom.ownerNewPassword) dom.ownerNewPassword.value = "";
            setDrawerOpen(false);
            showAlert("Owner password updated — your workstation stays private to you.", {
                tone: "info",
                autoHideMs: 4000,
            });
            logEvent("Owner password changed.");
        } catch (err) {
            showAlert(err?.message || String(err));
        }
    });

    dom.btnHeroX11Boot?.addEventListener("click", () => {
        if (isAnyVmActive()) return;
        bootNoVncMachine({ autoRestore: true });
    });

    dom.btnApplyDesktopStyle.addEventListener("click", async () => {
        if (!novncEngine.isRunning) return;
        if (!window.confirm("Apply the Windows-inspired Linux style? This updates IceWM theme and panel settings and restarts the window manager. Save your work first.")) return;
        dom.btnApplyDesktopStyle.disabled = true;
        try {
            await novncEngine.applyDesktopStyle();
            logEvent("Applied Windows-inspired desktop style.");
            showAlert("Desktop style applied. Use Save VM to keep your changes.", {tone: "info", autoHideMs: 6000});
        } catch (err) {
            showAlert(`Could not apply desktop style: ${err?.message || err}`);
        } finally {
            syncTransportState();
        }
    });

    const openPasteDialog = () => {
        if (!novncEngine.isRunning && !engine.isRunning) return;
        input.release();
        // The dialog lives inside the console so it stays visible in fullscreen.
        // Reveal that view when Tools is opened from another dashboard page.
        switchView("console");
        const isCloud = novncEngine.isRunning;
        dom.pasteHelp.textContent = isCloud
            ? "Send text to the cloud clipboard, then click the destination and press Ctrl+Shift+V in a terminal or Ctrl+V in most apps."
            : "Browser VM: click the destination in the guest first. Send types one US-ASCII line into that field without pressing Enter.";
        dom.pasteSend.textContent = isCloud ? "Send to VM clipboard" : "Type one line into VM";
        dom.pasteStatus.textContent = "";
        if (!dom.pasteDialog.open) dom.pasteDialog.showModal();
        dom.pasteText.focus();
    };
    dom.btnPaste.addEventListener("click", openPasteDialog);
    dom.consolePaste.addEventListener("click", openPasteDialog);
    dom.pasteClose.addEventListener("click", () => dom.pasteDialog.close());
    dom.pasteDialog.addEventListener("close", () => {
        // Never persist potentially sensitive clipboard text in the website.
        dom.pasteText.value = "";
        dom.pasteStatus.textContent = "";
    });
    dom.pasteRead.addEventListener("click", async () => {
        try {
            if (!navigator.clipboard?.readText) throw new Error("Clipboard access is unavailable. Paste into the text box instead.");
            const text = await navigator.clipboard.readText();
            if (text.length > 1000000) {
                dom.pasteStatus.textContent = "Clipboard text is too long (limit: 1,000,000 characters).";
                return;
            }
            dom.pasteText.value = text;
            dom.pasteStatus.textContent = text ? "Clipboard loaded. Review it before sending." : "Clipboard is empty.";
        } catch (err) {
            dom.pasteStatus.textContent = "Clipboard access was unavailable or denied. Click the box and paste there instead.";
        }
    });
    dom.pasteSend.addEventListener("click", async () => {
        const text = dom.pasteText.value;
        if (!text) { dom.pasteStatus.textContent = "Enter or paste text first."; return; }
        dom.pasteSend.disabled = true;
        try {
            const result = await sendPasteToGuest(text, {
                novncEngine, engine, fusionActive: fusionEngine.isActive,
            });
            dom.pasteStatus.textContent = result === "clipboard"
                ? "Sent to the VM clipboard. Close this window, click your destination, then paste inside the VM."
                : "Typed into the guest's focused field. No Enter key was sent.";
        } catch (err) {
            dom.pasteStatus.textContent = err?.message || String(err);
        } finally {
            syncTransportState();
        }
    });

    // Close the Tools popover after any shortcut click (clean, no overlap leftovers)
    dom.guestToolsMenu?.addEventListener("click", (e) => {
        if (e.target.closest("button") && dom.guestToolsMenu.open) {
            dom.guestToolsMenu.open = false;
        }
    });
    document.addEventListener("pointerdown", (e) => {
        const consoleControls = document.getElementById("console-controls");
        if (consoleControls?.open && !consoleControls.contains(e.target)) consoleControls.open = false;
    }, true);
    document.addEventListener("click", (e) => {
        if (
            dom.guestToolsMenu?.open
            && !dom.guestToolsMenu.contains(e.target)
        ) {
            dom.guestToolsMenu.open = false;
        }
    });

    // Primary Start buttons: automatically load saved VM if one exists for the selected edition!
    dom.btnBoot.addEventListener("click", () => startOrResumeMachine());
    dom.btnHeroBoot.addEventListener("click", () => startOrResumeMachine());
    dom.btnOsLaunch?.addEventListener("click", () => startOrResumeMachine());
    dom.btnOsConsole?.addEventListener("click", () => switchView("console"));
    dom.btnHeroColdBoot.addEventListener("click", () => {
        if (isNovncConfigured()) {
            bootNoVncMachine({ autoRestore: false });
            return;
        }
        bootMachine();
    });
    dom.btnHeroResume.addEventListener("click", () => {
        if (state.latestSnapshot) {
            restoreSnapshotRecord(state.latestSnapshot.id).catch((err) => showAlert(err.message));
        }
    });

    dom.btnQuickSave.addEventListener("click", () => {
        if (fusionEngine.isActive) {
            saveFusionCloudState().catch((err) => showAlert(err.message));
            return;
        }
        if (novncEngine.isActive) {
            saveNoVncCloudState().catch((err) => showAlert(err.message));
            return;
        }
        saveVmCheckpoint({ isAutoSave: true, silent: false }).catch((err) => showAlert(err.message));
    });

    dom.btnStop.addEventListener("click", () => powerOffMachine());

    dom.btnPause.addEventListener("click", async () => {
        if (engine.state === "running") {
            await engine.pause();
            if (state.autoSaveVm && engine.canSnapshot) {
                saveVmCheckpoint({ isAutoSave: true, silent: true }).catch(() => {});
            }
        } else if (engine.state === "paused") {
            await engine.resume();
        }
    });

    dom.btnRestart.addEventListener("click", () => {
        if (fusionEngine.isActive) {
            (async () => {
                await saveFusionCloudState().catch(() => {});
                await fusionEngine.stop();
                await bootFusionMachine({ autoRestore: true });
                showAlert("FusionOS desktop restarted.", { tone: "info", autoHideMs: 2600 });
            })().catch((err) => showAlert(err.message));
            return;
        }
        if (novncEngine.isActive) {
            novncEngine.restartDesktop()
                .then(() => showAlert("Restarted 16 GB Linux desktop session.", { tone: "info", autoHideMs: 2800 }))
                .catch((err) => showAlert(err.message));
            return;
        }
        engine.restart();
        logEvent("Warm reset triggered.");
    });

    dom.btnSendEnter.addEventListener("click", () => {
        if (novncEngine.isActive) {
            novncEngine.sendEnter();
            novncEngine.focus();
            return;
        }
        engine.sendEnter();
        input.capture();
    });

    dom.btnCad.addEventListener("click", () => {
        if (novncEngine.isActive) {
            novncEngine.sendCtrlAltDel();
            return;
        }
        engine.sendCtrlAltDel();
    });
    const captureVmMouse = () => {
        if (document.pointerLockElement === dom.viewport) {
            input.release();
            return;
        }
        input.grabMouse().catch((error) => {
            showAlert(`Mouse capture unavailable: ${error?.message || error}`);
            if (dom.consoleMouseLock) {
                dom.consoleMouseLock.textContent = "Capture unavailable";
                setTimeout(() => { dom.consoleMouseLock.textContent = "Capture mouse"; }, 3000);
            }
        });
    };
    dom.btnLockMouse.addEventListener("click", captureVmMouse);
    dom.consoleMouseLock?.addEventListener("click", captureVmMouse);

    dom.btnScaleToggle?.addEventListener("click", () => {
        state.scaleFilter = state.scaleFilter === "pixelated" ? "auto" : "pixelated";
        fitScreenToViewport();
        savePrefs();
        syncUiFromState();
    });

    dom.btnAudioToggle?.addEventListener("click", () => {
        if (!state.enableAudio) {
            state.enableAudio = true;
            state.audioMuted = false;
        } else {
            state.audioMuted = !state.audioMuted;
        }
        engine.setAudioMuted(state.audioMuted);
        if (!state.audioMuted) engine.resumeAudio();
        savePrefs();
        syncUiFromState();
    });

    dom.viewport.addEventListener("pointerdown", () => {
        if (engine.isActive && state.enableAudio && !state.audioMuted) {
            engine.resumeAudio();
        }
    });

    const cursorMode = document.getElementById("cursor-mode");
    const setCursorMode = (mode) => {
        const value = mode === "system" ? "system" : "guest";
        dom.viewport.dataset.pointer = value;
        if (document.documentElement?.dataset) document.documentElement.dataset.pointer = value;
        if (cursorMode) cursorMode.value = value;
        try { localStorage.setItem("antix-webvm:cursor-mode", value); } catch { /* optional */ }
    };
    let storedCursor = "guest";
    try { storedCursor = localStorage.getItem("antix-webvm:cursor-mode") || "guest"; } catch { /* optional */ }
    setCursorMode(storedCursor);
    cursorMode?.addEventListener("change", () => setCursorMode(cursorMode.value));
    document.getElementById("console-screenshot")?.addEventListener("click", () => captureGuestScreenshot());
    document.getElementById("console-fullscreen")?.addEventListener("click", () => toggleFullscreen());
    document.addEventListener("fullscreenchange", () => {
        const button = document.getElementById("console-fullscreen");
        if (button) button.textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
    });

    dom.btnScreenshot.addEventListener("click", () => captureGuestScreenshot());
    dom.btnFullscreen.addEventListener("click", () => toggleFullscreen());
    dom.btnOsGuide.addEventListener("click", () => openOsGuide());

    dom.btnDismissAlert.addEventListener("click", hideAlert);

    dom.btnSettings.addEventListener("click", () => switchView("settings"));
    qsa(".nav-item[data-nav]").forEach((btn) => {
        btn.addEventListener("click", () => switchView(btn.dataset.nav));
    });
    dom.btnCloseDrawer.addEventListener("click", () => setDrawerOpen(false));
    dom.drawerBackdrop.addEventListener("click", () => setDrawerOpen(false));

    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape" || input.captured || document.fullscreenElement) return;
        if (!dom.settingsDrawer.hidden) {
            setDrawerOpen(false);
            return;
        }
        const t = e.target;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        const active = qsa(".view.is-active")[0];
        if (active && active.dataset.view && active.dataset.view !== "overview") {
            switchView("overview");
        }
    });

    document.addEventListener("visibilitychange", () => {
        if (
            document.hidden
            && state.autoSaveVm
            && engine.isRunning
            && engine.canSnapshot
            && engine.uptimeSeconds() >= 15
            && Date.now() - state.lastSavedAt > 20_000
        ) {
            saveVmCheckpoint({ isAutoSave: true, silent: true }).catch(() => {});
        }
    });

    window.addEventListener("pagehide", () => {
        cancelIdleWarmup();
    });

    // Auto-Save & Auto-Resume toggles
    dom.chkAutosaveVm.addEventListener("change", (e) => {
        state.autoSaveVm = e.target.checked;
        savePrefs();
        syncUiFromState();
    });

    const syncAutoResumeToggle = (checked) => {
        state.autoResumeVisit = Boolean(checked);
        savePrefs();
        syncUiFromState();
    };
    dom.chkAutoresumeVisit.addEventListener("change", (e) => syncAutoResumeToggle(e.target.checked));
    dom.chkHeroAutoresume.addEventListener("change", (e) => syncAutoResumeToggle(e.target.checked));

    // Hardware Overdrive Presets
    dom.btnPresetBalanced.addEventListener("click", () => applyHardwarePreset("balanced"));
    dom.btnPresetOverdrive.addEventListener("click", () => applyHardwarePreset("overdrive"));
    dom.btnPresetExtreme.addEventListener("click", () => applyHardwarePreset("extreme16"));
    dom.btnHeroBest.addEventListener("click", () => applyHardwarePreset("overdrive"));

    dom.quickIsoInput.addEventListener("change", (e) => attachLocalFile(e.target.files?.[0]));
    dom.drawerFileInput.addEventListener("change", (e) => attachLocalFile(e.target.files?.[0]));

    dom.btnClearLocalSource.addEventListener("click", () => {
        state.sourceMode = "stream";
        state.localFile = null;
        savePrefs();
        syncUiFromState();
        scheduleIdleBootWarmup();
    });

    // Drag & Drop anywhere on viewport: share files into /mnt/host/ via VirtIO-9P when running, or mount .iso/.img when idle!
    let dragDepth = 0;
    dom.viewport.addEventListener("dragenter", (e) => {
        if (!e.dataTransfer?.types?.includes?.("Files")) return;
        e.preventDefault();
        dragDepth++;
        dom.dropOverlay.hidden = false;
    });
    dom.viewport.addEventListener("dragover", (e) => {
        if (e.dataTransfer?.types?.includes?.("Files")) e.preventDefault();
    });
    dom.viewport.addEventListener("dragleave", () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dom.dropOverlay.hidden = true;
    });
    dom.viewport.addEventListener("drop", async (e) => {
        e.preventDefault();
        dragDepth = 0;
        dom.dropOverlay.hidden = true;
        const files = Array.from(e.dataTransfer?.files || []);
        if (!files.length) return;
        if (engine.isActive && state.enable9p) {
            try {
                for (const f of files) {
                    const bytes = new Uint8Array(await f.arrayBuffer());
                    await engine.createSharedFile(f.name, bytes);
                }
                const label = files.length === 1 ? files[0].name : `${files.length} files`;
                showAlert(
                    `Shared ${label} to VirtIO-9P (/mnt/host/). Mount inside Linux: sudo mkdir -p /mnt/host && sudo mount -t 9p -o trans=virtio host9p /mnt/host`,
                    { tone: "info", autoHideMs: 5500 },
                );
                logEvent(`Shared ${label} via VirtIO-9P.`);
            } catch (err) {
                showAlert(err.message || String(err));
            }
            return;
        }
        attachLocalFile(files[0]);
    });

    // Source & Direct Boot configuration
    dom.sourceModeSelect.addEventListener("change", (e) => {
        state.sourceMode = e.target.value;
        syncUiFromState();
    });

    dom.customIsoUrl.addEventListener("input", (e) => {
        state.customUrl = e.target.value.trim();
        state.probedCustomUrl = null;
        savePrefs();
    });

    dom.btnProbeUrl.addEventListener("click", async () => {
        const check = validateRemoteUrl(dom.customIsoUrl.value);
        if (!check.ok) {
            dom.probeStatus.textContent = check.reason;
            return;
        }
        dom.probeStatus.textContent = "Probing HTTP 206 byte-range headers…";
        const result = await probeRemoteUrl(check.url);
        if (result.ok) {
            state.probedCustomUrl = result;
            dom.probeStatus.textContent = result.mode === "range"
                ? `Verified HTTP 206 stream (${fmtBytes(result.size)}).`
                : `Reachable (${result.size ? fmtBytes(result.size) : "unknown size"}), no byte-range header.`;
            syncUiFromState();
        } else {
            dom.probeStatus.textContent = result.reason;
        }
    });

    dom.bootModeSelect.addEventListener("change", (e) => {
        state.bootMode = e.target.value === "bios" ? "bios" : "direct";
        savePrefs();
        syncUiFromState();
    });

    dom.kernelChoiceSelect.addEventListener("change", (e) => {
        state.kernelChoice = e.target.value === "modern" ? "modern" : "default";
        savePrefs();
        syncUiFromState();
    });

    dom.customCmdlineInput.addEventListener("input", (e) => {
        state.customCmdline = e.target.value;
        savePrefs();
    });

    dom.chkPersistIso.addEventListener("change", (e) => {
        state.persistIsoCache = e.target.checked;
        savePrefs();
    });

    dom.btnClearIsoCache.addEventListener("click", async () => {
        await isoCache.clear();
        await refreshStorageBadges();
        showAlert("Cleared cached kernel, initramfs & ISO blocks from IndexedDB.", { tone: "info", autoHideMs: 3000 });
    });

    // Boot Profile / Live Cheatcode chips
    dom.cheatcodeButtons.addEventListener("click", async (e) => {
        const btn = e.target.closest("[data-preset-id]");
        if (!btn) return;
        if (!engine.isActive) {
            selectBootProfile(btn.dataset.presetId);
            showAlert(`Selected "${btn.textContent.trim()}" boot profile.`, { tone: "info", autoHideMs: 2400 });
            return;
        }
        if (engine.isRunning && btn.dataset.cheatcode) {
            try {
                await engine.sendText(btn.dataset.cheatcode);
                showAlert(`Typed "${btn.dataset.cheatcode.trim()}" into guest.`, { tone: "info", autoHideMs: 3200 });
            } catch (err) {
                showAlert(err.message);
            }
        }
    });

    // Hardware & CPU controls
    dom.cpuModeSelect.addEventListener("change", (e) => {
        state.cpuMode = e.target.value in CPU_MODES ? e.target.value : "performance";
        engine.setCpuMode(state.cpuMode);
        savePrefs();
        syncUiFromState();
    });

    dom.ramSelect.addEventListener("change", (e) => {
        state.memoryMB = Number(e.target.value) || 2048;
        savePrefs();
        syncUiFromState();
    });

    dom.vgaSelect.addEventListener("change", (e) => {
        state.vgaMB = Number(e.target.value) || 64;
        savePrefs();
        syncUiFromState();
    });

    dom.scaleFilterSelect.addEventListener("change", (e) => {
        state.scaleFilter = e.target.value === "pixelated" ? "pixelated" : "auto";
        savePrefs();
        fitScreenToViewport();
    });

    dom.cpuidLevelSelect.addEventListener("change", (e) => {
        state.cpuidLevel = Number(e.target.value) || 0;
        savePrefs();
    });

    dom.bootOrderSelect.addEventListener("change", (e) => {
        state.bootOrder = e.target.value;
        savePrefs();
        syncUiFromState();
    });

    dom.chkAcpi.addEventListener("change", (e) => {
        state.acpi = e.target.checked;
        savePrefs();
    });

    dom.chkVirtioBalloon.addEventListener("change", (e) => {
        state.virtioBalloon = e.target.checked;
        savePrefs();
    });

    dom.chkEnableAudio.addEventListener("change", (e) => {
        state.enableAudio = e.target.checked;
        savePrefs();
    });

    dom.chkVirtioGpu.addEventListener("change", (e) => {
        state.virtioGpu = e.target.checked;
        savePrefs();
    });

    // Sparse SSD & VirtIO-9P Shared Folder controls
    dom.diskSizeSelect.addEventListener("change", (e) => {
        state.diskGB = Number(e.target.value);
        savePrefs();
        syncUiFromState();
    });

    dom.btnExportSsd.addEventListener("click", async () => {
        try {
            let disk = state.activeSsd;
            if (!disk) {
                if (state.diskGB <= 0) throw new Error("Enable the virtual SSD first.");
                disk = new SparseDiskBuffer({ diskId: activeSsdIdFor(), sizeMB: state.diskGB * 1024 });
                await disk.load();
            } else {
                await disk.flush();
            }
            const blob = disk.exportBlob();
            downloadBlob(blob, `${state.editionId}-ssd-${disk.sizeMB}mb.img`);
        } catch (err) {
            showAlert(err.message);
        }
    });

    dom.btnWipeSsd.addEventListener("click", async () => {
        if (engine.isActive) {
            showAlert("Power off the machine before wiping the virtual SSD.");
            return;
        }
        const disk = new SparseDiskBuffer({ diskId: activeSsdIdFor(), sizeMB: Math.max(1, state.diskGB) * 1024 });
        await disk.wipe();
        state.ssdAllocatedBytes = 0;
        updateSsdTelemetry();
        showAlert("Virtual SSD wiped clean.", { tone: "info", autoHideMs: 3000 });
    });

    dom.chkEnable9p.addEventListener("change", (e) => {
        state.enable9p = e.target.checked;
        savePrefs();
        syncTransportState();
    });

    dom.btnShareTheme.addEventListener("click", async () => {
        dom.btnShareTheme.disabled = true;
        try {
            for (const name of ["apply-theme.sh", "start-menu.py", "flyouts.py", "win11-wallpaper.jpg"]) {
                const response = await fetch(`assets/desktop/${name}?v=3`);
                if (!response.ok) throw new Error(`Could not load ${name} (${response.status}).`);
                await engine.createSharedFile(name, new Uint8Array(await response.arrayBuffer()));
            }
            logEvent("Shared Windows 11-inspired theme files with the antiX guest.");
            showAlert("Theme shared. Run the command shown above in the antiX terminal, then use Save VM to keep it.", { tone: "info", autoHideMs: 8000 });
        } catch (err) {
            showAlert(`Could not share theme: ${err?.message || err}. Boot with 9P enabled and try again.`);
        } finally {
            syncTransportState();
        }
    });

    dom.sharedFileInput.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const destPath = await engine.createSharedFile(file.name, bytes);
            logEvent(`Pushed ${destPath} (${fmtBytes(bytes.byteLength)}) to VirtIO-9P share`);
            showAlert(
                `Uploaded ${destPath} to VirtIO-9P! Mount inside antiX via: sudo mount -t 9p -o trans=virtio host9p /mnt`,
                { tone: "info", autoHideMs: 5500 },
            );
        } catch (err) {
            showAlert(err.message);
        }
    });

    dom.btnPull9p.addEventListener("click", async () => {
        const target = dom.sharedReadInput.value.trim();
        if (!target) {
            showAlert("Enter a file path inside the 9P share (e.g. /hello.txt).");
            return;
        }
        try {
            const bytes = await engine.readSharedFile(target);
            const baseName = target.split("/").filter(Boolean).pop() || "shared.bin";
            downloadBlob(new Blob([bytes], { type: "application/octet-stream" }), baseName);
            showAlert(`Downloaded ${baseName} (${fmtBytes(bytes.byteLength)}) from 9P share.`, { tone: "info", autoHideMs: 3000 });
        } catch (err) {
            showAlert(`Could not read "${target}" from 9P share: ${err?.message || err}`);
        }
    });

    // Network controls
    dom.netModeSelect.addEventListener("change", (e) => {
        state.netMode = e.target.value;
        savePrefs();
        syncUiFromState();
    });

    dom.nicSelect.addEventListener("change", (e) => {
        state.nicType = e.target.value;
        savePrefs();
    });

    dom.relayUrlInput.addEventListener("input", (e) => {
        state.relayUrl = e.target.value.trim();
        savePrefs();
    });

    dom.btnDownloadCloudBackup.addEventListener("click", async () => {
        dom.btnDownloadCloudBackup.disabled = true;
        try {
            const archive = await downloadVaultWorkspace(state.novncSaveKey, {ownerToken: state.ownerToken});
            downloadBlob(archive, `cloud-workspace-${new Date().toISOString().slice(0, 10)}.tar.gz`);
            showAlert("Downloaded the last saved cloud workspace. Unsaved changes and running programs are not included.", {tone:"info", autoHideMs:6500});
        } catch (err) {
            showAlert(err?.message || "Could not download the cloud backup.");
        } finally {
            dom.btnDownloadCloudBackup.disabled = false;
        }
    });

    // Named Snapshots
    dom.btnSaveSnapshot.addEventListener("click", async () => {
        try {
            const customLabel = dom.snapshotNameInput.value.trim();
            if (fusionEngine.isActive) {
                await saveFusionCloudState();
                dom.snapshotNameInput.value = "";
                return;
            }
            if (novncEngine.isActive) {
                await saveNoVncCloudState({ label: customLabel });
                dom.snapshotNameInput.value = "";
                return;
            }
            await saveVmCheckpoint({
                isAutoSave: false,
                customName: customLabel,
                silent: false,
            });
            dom.snapshotNameInput.value = "";
        } catch (err) {
            showAlert(err.message);
        }
    });

    dom.btnExportSnapshot.addEventListener("click", async () => {
        try {
            const buffer = await engine.saveState();
            downloadBlob(new Blob([buffer], { type: "application/octet-stream" }), `${state.editionId}-snapshot.bin`);
        } catch (err) {
            showAlert(err.message);
        }
    });

    dom.importSnapshotInput.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try {
            const buffer = await file.arrayBuffer();
            if (!engine.isActive) {
                await bootMachine({ initialState: buffer, snapshotName: file.name });
            } else {
                await engine.restoreState(buffer);
                fitScreenToViewport();
            }
            setDrawerOpen(false);
            showAlert(`Restored snapshot from ${file.name}.`, { tone: "info", autoHideMs: 3000 });
        } catch (err) {
            showAlert(err.message);
        }
    });

    dom.snapshotList.addEventListener("click", async (e) => {
        const restoreBtn = e.target.closest("[data-restore-id]");
        const deleteBtn = e.target.closest("[data-delete-id]");
        if (deleteBtn) {
            await sessionStore.remove(deleteBtn.dataset.deleteId);
            await refreshSnapshots();
            return;
        }
        if (restoreBtn) {
            try {
                await restoreSnapshotRecord(restoreBtn.dataset.restoreId);
            } catch (err) {
                showAlert(err.message);
            }
        }
    });

    // Serial & text helper
    dom.serialForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!dom.serialInput.value) return;
        engine.sendSerial(`${dom.serialInput.value}\n`);
        dom.serialInput.value = "";
    });

    dom.btnClearSerial.addEventListener("click", () => {
        resetSerialBuffer();
        dom.serialOutput.textContent = "";
    });

    dom.btnSendTextClipboard.addEventListener("click", async () => {
        const text = window.prompt("Enter US-ASCII text to type into the guest window:");
        if (!text) return;
        try {
            if (novncEngine.isActive) {
                novncEngine.sendClipboard(text);
                showAlert("Copied text to remote noVNC Linux clipboard.", { tone: "info", autoHideMs: 2500 });
                return;
            }
            await engine.sendText(text);
        } catch (err) {
            showAlert(err.message);
        }
    });
}

/* ---------- Bootstrapping & URL Query Overrides ---------- */

async function bootstrapApp({ allowAutoStart = true } = {}) {
    const params = new URLSearchParams(window.location.search);
    const novncParam = params.get("novnc") || params.get("space");
    if (novncParam) {
        const ep = normalizeNoVncEndpoint(novncParam);
        if (ep.ok) {
            state.novncUrl = novncParam;
            savePrefs();
        }
    }
    const editionParam = params.get("edition");
    if (editionParam && getEntry(editionParam)) {
        selectEdition(editionParam);
    }
    const profileParam = params.get("profile");
    if (profileParam) {
        selectBootProfile(profileParam);
    }
    const bootParam = params.get("boot");
    if (bootParam === "bios" || bootParam === "direct") {
        state.bootMode = bootParam;
    }
    const isoParam = params.get("iso");
    if (isoParam) {
        const check = validateRemoteUrl(isoParam);
        if (check.ok) {
            state.sourceMode = "url";
            state.customUrl = check.url;
        }
    }
    syncUiFromState();

    await Promise.all([
        refreshStorageBadges().catch(() => {}),
        refreshSnapshots().catch(() => {}),
        refreshNoVncVaultMeta().catch(() => {}),
    ]);

    const wantAutoStart = allowAutoStart
        && !state.ownerLocked
        && (params.get("autostart") === "1"
            || params.get("autoresume") === "1"
            || (state.autoResumeVisit && (isNovncConfigured() || hasAutoStartableSavedVm())));

    if (wantAutoStart) {
        startOrResumeMachine();
    } else if (!isNovncConfigured() && !state.ownerLocked) {
        scheduleIdleBootWarmup();
    }
}

initControls();
bindEvents();
syncUiFromState();
syncTransportState();
initOwnerAuthGate()
    .catch(() => false)
    .then((unlocked) => bootstrapApp({ allowAutoStart: Boolean(unlocked) }).catch(() => {}));
