/**
 * IndexedDB snapshot store for saved antiX & ApexOS VM states (`save_state` / `restore_state`).
 *
 * Supports transparent streaming gzip compression (`CompressionStream("gzip")`),
 * deterministic per-edition auto-save slots (`autosave:<editionId>`), and
 * instant 1-click Start/Resume on future visits.
 */

const DB_NAME = "antix-webvm-sessions";
const DB_VERSION = 1;
const META_STORE = "meta";
const BLOB_STORE = "blobs";

/** Guard against blowing through browser IndexedDB quota on multi-GB raw snapshots. */
export const MAX_STORED_BYTES = 1536 * 1024 * 1024; // 1.5 GB raw state ceiling (~150-350 MB gzip)

export const AUTOSAVE_PREFIX = "autosave:";

export function autoSaveIdFor(profileId) {
    return `${AUTOSAVE_PREFIX}${profileId || "antix-23.2-386-base"}`;
}

function ensureAlignedArrayBuffer(buf) {
    if (!(buf instanceof ArrayBuffer)) {
        const view = ArrayBuffer.isView(buf)
            ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
            : new Uint8Array(buf);
        const aligned = new ArrayBuffer(view.byteLength);
        new Uint8Array(aligned).set(view);
        return aligned;
    }
    return buf;
}

export async function compressSnapshotBuffer(stateBuffer) {
    if (
        typeof CompressionStream === "function"
        && typeof Response === "function"
        && typeof Blob === "function"
    ) {
        try {
            const stream = new Blob([stateBuffer]).stream().pipeThrough(new CompressionStream("gzip"));
            const compressed = await new Response(stream).arrayBuffer();
            if (compressed.byteLength > 0 && compressed.byteLength < stateBuffer.byteLength) {
                return { buffer: compressed, encoding: "gzip" };
            }
        } catch {
            // Fall back to raw storage if streaming compression fails.
        }
    }
    return { buffer: stateBuffer, encoding: "raw" };
}

export async function decompressSnapshotBuffer(storedBuffer, encoding = "raw") {
    const raw = ensureAlignedArrayBuffer(storedBuffer);
    if (encoding !== "gzip") {
        return raw;
    }
    if (
        typeof DecompressionStream !== "function"
        || typeof Response !== "function"
        || typeof Blob !== "function"
    ) {
        throw new Error("This browser cannot decompress gzip VM snapshots (DecompressionStream missing).");
    }
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
    const out = await new Response(stream).arrayBuffer();
    return ensureAlignedArrayBuffer(out);
}

function requestAsPromise(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}

function txDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted."));
        tx.onerror = () => {};
    });
}

export class SessionStore {
    constructor({ indexedDB: idb } = {}) {
        try {
            this.indexedDB = idb !== undefined ? idb : globalThis.indexedDB;
        } catch {
            this.indexedDB = undefined;
        }
        this.dbPromise = null;
    }

    get supported() {
        return Boolean(this.indexedDB && typeof this.indexedDB.open === "function");
    }

    open() {
        if (!this.supported) {
            return Promise.reject(new Error("IndexedDB is unavailable in this browser context. Use Export Snapshot (.bin) instead."));
        }
        if (!this.dbPromise) {
            this.dbPromise = new Promise((resolve, reject) => {
                const req = this.indexedDB.open(DB_NAME, DB_VERSION);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(META_STORE)) {
                        const meta = db.createObjectStore(META_STORE, { keyPath: "id" });
                        meta.createIndex("byCreatedAt", "createdAt");
                    }
                    if (!db.objectStoreNames.contains(BLOB_STORE)) {
                        db.createObjectStore(BLOB_STORE, { keyPath: "id" });
                    }
                };
                req.onerror = () => {
                    this.dbPromise = null;
                    reject(req.error || new Error("Failed to open IndexedDB."));
                };
                req.onblocked = () => {
                    this.dbPromise = null;
                    reject(new Error("IndexedDB open was blocked by another open tab."));
                };
                req.onsuccess = () => {
                    const db = req.result;
                    db.onversionchange = () => {
                        db.close();
                        this.dbPromise = null;
                    };
                    resolve(db);
                };
            });
        }
        return this.dbPromise;
    }

    async list() {
        if (!this.supported) return [];
        const db = await this.open();
        const tx = db.transaction(META_STORE, "readonly");
        const items = await requestAsPromise(tx.objectStore(META_STORE).getAll());
        return (items || []).sort((a, b) => b.createdAt - a.createdAt);
    }

    async latestForProfile(profileId) {
        if (!this.supported || !profileId) return null;
        const items = await this.list();
        return items.find((item) => item.profileId === profileId) || null;
    }

    async save({
        id: explicitId,
        isAutoSave = false,
        compress = true,
        name,
        profileId,
        profileName,
        config = {},
        stateBuffer,
    }) {
        if (!(stateBuffer instanceof ArrayBuffer) || stateBuffer.byteLength === 0) {
            throw new Error("Snapshot buffer is empty.");
        }
        if (stateBuffer.byteLength > MAX_STORED_BYTES) {
            throw new Error(
                `Snapshot is ${Math.round(stateBuffer.byteLength / 1048576)} MB, above the ${MAX_STORED_BYTES / 1048576} MB browser limit. ` +
                `Export it as a .bin file instead.`,
            );
        }

        const rawSizeBytes = stateBuffer.byteLength;
        const packed = compress
            ? await compressSnapshotBuffer(stateBuffer)
            : { buffer: stateBuffer, encoding: "raw" };

        const db = await this.open();
        const targetProfileId = profileId || "antix-23.2-386-base";
        const id = explicitId
            || (isAutoSave ? autoSaveIdFor(targetProfileId) : null)
            || globalThis.crypto?.randomUUID?.()
            || `antix-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const meta = {
            id,
            name: String(name || (isAutoSave ? `${profileName || "antiX"} (Saved VM)` : `${profileName || "antiX"} snapshot`)).trim().slice(0, 80),
            profileId: targetProfileId,
            profileName: profileName || "antiX Linux",
            isAutoSave: Boolean(isAutoSave || String(id).startsWith(AUTOSAVE_PREFIX)),
            encoding: packed.encoding,
            sizeBytes: packed.buffer.byteLength,
            rawSizeBytes,
            createdAt: Date.now(),
            config: {
                memoryMB: config.memoryMB,
                vgaMB: config.vgaMB,
                diskGB: config.diskGB,
                bootOrder: config.bootOrder,
                acpi: config.acpi,
                virtioGpu: config.virtioGpu,
                virtioBalloon: config.virtioBalloon,
                enable9p: config.enable9p,
                enableAudio: config.enableAudio,
                cpuidLevel: config.cpuidLevel,
                nicType: config.nicType,
                netMode: config.netMode,
                sourceSummary: config.sourceSummary || "",
            },
        };
        const tx = db.transaction([META_STORE, BLOB_STORE], "readwrite");
        tx.objectStore(META_STORE).put(meta);
        tx.objectStore(BLOB_STORE).put({ id, buffer: packed.buffer, encoding: packed.encoding });
        await txDone(tx);
        return meta;
    }

    async load(id) {
        const db = await this.open();
        const tx = db.transaction([META_STORE, BLOB_STORE], "readonly");
        const [meta, blob] = await Promise.all([
            requestAsPromise(tx.objectStore(META_STORE).get(id)),
            requestAsPromise(tx.objectStore(BLOB_STORE).get(id)),
        ]);
        if (!meta || !blob?.buffer) throw new Error("Saved snapshot was not found.");
        const encoding = blob.encoding || meta.encoding || "raw";
        const buffer = await decompressSnapshotBuffer(blob.buffer, encoding);
        return { meta, buffer };
    }

    async remove(id) {
        const db = await this.open();
        const tx = db.transaction([META_STORE, BLOB_STORE], "readwrite");
        tx.objectStore(META_STORE).delete(id);
        tx.objectStore(BLOB_STORE).delete(id);
        await txDone(tx);
    }

    async clear() {
        const db = await this.open();
        const tx = db.transaction([META_STORE, BLOB_STORE], "readwrite");
        tx.objectStore(META_STORE).clear();
        tx.objectStore(BLOB_STORE).clear();
        await txDone(tx);
    }
}
