/**
 * High-performance block storage & streaming layer for antiX WebVM:
 *
 * 1. ChunkedStreamBuffer — 512 KB aligned HTTP Range reader with in-flight
 *    request coalescing, adaptive sequential read-ahead prefetching, bounded
 *    LRU RAM cache, and optional persistent IndexedDB block cache.
 * 2. ChunkedFileBuffer — 1 MB chunked reader for local .iso / .img files with
 *    bounded LRU RAM cache so multi-GB local ISOs never spike tab memory.
 * 3. SparseDiskBuffer — Persistent sparse virtual SSD (hda) supporting 2 GB to
 *    32 GB LBA48 drives using 64 KB sparse blocks backed by IndexedDB.
 */

export const STREAM_CHUNK_BYTES = 1024 * 1024;      // 1 MiB aligned network chunks (fewer RTTs, higher throughput)
export const DEFAULT_MAX_RAM_CHUNKS = 320;          // 320 MiB bounded RAM cache for streamed ISOs
export const FILE_CHUNK_BYTES = 1024 * 1024;        // 1 MiB aligned local-file chunks
export const DEFAULT_MAX_FILE_CHUNKS = 160;         // 160 MiB bounded RAM cache for local files
export const SPARSE_BLOCK_BYTES = 64 * 1024;        // 64 KB sparse SSD allocation unit
export const WRITE_OVERLAY_BYTES = 4096;            // 4 KB COW overlay for read-only media
export const ISO_CACHE_MAX_CHUNKS = 512;            // 512 MiB max persistent IndexedDB ISO cache

const ISO_CACHE_DB = "antix-iso-cache-v1";
const ISO_CACHE_VERSION = 2;
const SPARSE_DISK_DB = "antix-virtual-ssd-v1";

function idbRequest(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}

function idbTransactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted."));
        tx.onerror = () => {};
    });
}

function safeIndexedDB(override) {
    if (override !== undefined) return override;
    try { return globalThis.indexedDB || null; } catch { return null; }
}

/* ========================================================================== *
 * Persistent IndexedDB cache for streamed ISO chunks
 * ========================================================================== */

export class IsoBlockCache {
    constructor({ indexedDB: idb, maxChunks = ISO_CACHE_MAX_CHUNKS } = {}) {
        this.indexedDB = safeIndexedDB(idb);
        this.maxChunks = maxChunks;
        this.dbPromise = null;
    }

    get supported() {
        return Boolean(this.indexedDB);
    }

    open() {
        if (!this.supported) return Promise.resolve(null);
        if (!this.dbPromise) {
            this.dbPromise = new Promise((resolve) => {
                try {
                    const req = this.indexedDB.open(ISO_CACHE_DB, ISO_CACHE_VERSION);
                    req.onupgradeneeded = () => {
                        const db = req.result;
                        let store;
                        if (!db.objectStoreNames.contains("chunks")) {
                            store = db.createObjectStore("chunks", { keyPath: "key" });
                            store.createIndex("byAt", "at");
                        } else {
                            store = req.transaction.objectStore("chunks");
                        }
                        if (!store.indexNames.contains("byBytes")) store.createIndex("byBytes", "bytes");
                    };
                    req.onerror = () => resolve(null);
                    req.onblocked = () => resolve(null);
                    req.onsuccess = () => {
                        const db = req.result;
                        db.onversionchange = () => { db.close(); this.dbPromise = null; };
                        resolve(db);
                    };
                } catch {
                    resolve(null);
                }
            });
        }
        return this.dbPromise;
    }

    async get(key) {
        const db = await this.open();
        if (!db) return null;
        try {
            const record = await idbRequest(db.transaction("chunks", "readonly").objectStore("chunks").get(key));
            if (!record?.data) return null;
            return record.data instanceof Uint8Array ? record.data : new Uint8Array(record.data);
        } catch {
            return null;
        }
    }

    async put(key, data) {
        const db = await this.open();
        if (!db) return;
        try {
            const tx = db.transaction("chunks", "readwrite");
            const store = tx.objectStore("chunks");
            store.put({ key, data, bytes: data.byteLength, at: Date.now() });
            const countReq = store.count();
            countReq.onsuccess = () => {
                const excess = countReq.result - this.maxChunks;
                if (excess > 0) {
                    let removed = 0;
                    const cursorReq = store.index("byAt").openCursor();
                    cursorReq.onsuccess = () => {
                        const cursor = cursorReq.result;
                        if (cursor && removed < excess) {
                            cursor.delete();
                            removed++;
                            cursor.continue();
                        }
                    };
                }
            };
            await idbTransactionDone(tx);
        } catch {
            /* Quota or private-mode restriction: ignore silently */
        }
    }

    async stats() {
        const db = await this.open();
        if (!db) return { chunks: 0, bytes: 0 };
        try {
            // Key-only index cursors avoid cloning every cached ISO block (up
            // to hundreds of MiB) merely to display a storage badge.
            const store = db.transaction("chunks", "readonly").objectStore("chunks");
            const countPromise = idbRequest(store.count());
            const summaryPromise = new Promise((resolve, reject) => {
                let bytes = 0;
                let indexed = 0;
                const req = store.index("byBytes").openKeyCursor();
                req.onerror = () => reject(req.error || new Error("Cache index read failed."));
                req.onsuccess = () => {
                    const cursor = req.result;
                    if (!cursor) return resolve({ bytes, indexed });
                    bytes += cursor.key;
                    indexed++;
                    cursor.continue();
                };
            });
            const [chunks, summary] = await Promise.all([countPromise, summaryPromise]);
            if (summary.indexed === chunks) return { chunks, bytes: summary.bytes };
            // Older databases may have records without the bytes field.
            const records = await idbRequest(db.transaction("chunks", "readonly").objectStore("chunks").getAll());
            return { chunks: records.length, bytes: records.reduce((sum, item) => sum + (item.bytes ?? item.data?.byteLength ?? 0), 0) };
        } catch {
            return { chunks: 0, bytes: 0 };
        }
    }

    async clear() {
        const db = await this.open();
        if (!db) return;
        try {
            const tx = db.transaction("chunks", "readwrite");
            tx.objectStore("chunks").clear();
            await idbTransactionDone(tx);
        } catch {
            /* ignore */
        }
    }
}

/* ========================================================================== *
 * Shared Copy-On-Write 4 KB overlay helper for read-only media
 * ========================================================================== */

function applyWriteOverlay(target, startOffset, writeBlocks) {
    if (!writeBlocks.size) return target;
    const endOffset = startOffset + target.byteLength;
    const firstBlock = Math.floor(startOffset / WRITE_OVERLAY_BYTES);
    const lastBlock = Math.floor((endOffset - 1) / WRITE_OVERLAY_BYTES);
    let copied = false;
    let out = target;
    for (let b = firstBlock; b <= lastBlock; b++) {
        const patch = writeBlocks.get(b);
        if (!patch) continue;
        if (!copied) {
            out = target.slice();
            copied = true;
        }
        const patchStart = b * WRITE_OVERLAY_BYTES;
        const overlapStart = Math.max(startOffset, patchStart);
        const overlapEnd = Math.min(endOffset, patchStart + WRITE_OVERLAY_BYTES);
        out.set(patch.subarray(overlapStart - patchStart, overlapEnd - patchStart), overlapStart - startOffset);
    }
    return out;
}

/* ========================================================================== *
 * ChunkedStreamBuffer — Read-ahead + LRU + IndexedDB cached HTTP Range stream
 * ========================================================================== */

export function isEdgeChunkRelayUrl(rawUrl) {
    return /\/antix-iso-relay\//i.test(String(rawUrl || ""));
}

export function isRelayRangeUrl(rawUrl) {
    return /\/(?:antix-iso-relay|api\/images)\//i.test(String(rawUrl || ""));
}

export function stripRangeQuery(rawUrl) {
    let str = String(rawUrl || "");
    if (!isRelayRangeUrl(str)) return str;
    str = str.replace(
        /(\/antix-iso-relay)\/chunk\/([^/?#]+)\/\d+-\d+(?:\.bin)?/i,
        "$1/stream/$2",
    );
    return str
        .replace(/([?&])range=[^&#]*(&|$)/i, (_, lead, tail) => (tail === "&" ? lead : ""))
        .replace(/[?&]$/, "");
}

export function buildRangeRequest(rawUrl, start, end) {
    const cleanUrl = stripRangeQuery(rawUrl);
    const rangeHeader = `bytes=${start}-${end}`;
    if (!isRelayRangeUrl(cleanUrl)) {
        return {
            url: cleanUrl,
            headers: { Range: rangeHeader },
            cache: "no-store",
            acceptStatus200: false,
            isRelay: false,
        };
    }
    if (isEdgeChunkRelayUrl(cleanUrl)) {
        const edgeMatch = /^(.*?\/antix-iso-relay)\/(?:(?:stream|slice|chunk)\/)?([^/?#]+?)(?:\.iso)?(?:[?#].*)?$/i.exec(cleanUrl);
        if (edgeMatch) {
            return {
                url: `${edgeMatch[1]}/chunk/${edgeMatch[2]}/${start}-${end}`,
                headers: {},          // CORS Simple GET: zero OPTIONS preflights!
                cache: "force-cache", // Immutable byte slice: 1-year Edge CDN + browser cache!
                acceptStatus200: true,
                isRelay: true,
            };
        }
    }
    const sep = cleanUrl.includes("?") ? "&" : "?";
    return {
        url: `${cleanUrl}${sep}range=${start}-${end}`,
        headers: { Range: rangeHeader },
        cache: "no-store",
        acceptStatus200: false,
        isRelay: true,
    };
}

export class ChunkedStreamBuffer {
    /**
     * @param {object} options
     * @param {string} options.url
     * @param {number} options.size
     * @param {number} [options.chunkSize]
     * @param {number} [options.maxRamChunks]
     * @param {number} [options.readAheadChunks]
     * @param {boolean} [options.persistCache]
     * @param {IsoBlockCache|null} [options.diskCache]
     * @param {typeof fetch} [options.fetchImpl]
     * @param {(stats: object) => void} [options.onStats]
     * @param {(loaded: number, total: number) => void} [options.onChunkProgress]
     */
    constructor({
        url,
        fallbackUrls = [],
        size,
        chunkSize = STREAM_CHUNK_BYTES,
        maxRamChunks = DEFAULT_MAX_RAM_CHUNKS,
        readAheadChunks = 6,
        persistCache = true,
        diskCache = undefined,
        fetchImpl = fetch,
        onStats,
        onChunkProgress,
        onError,
    }) {
        const cleanPrimary = stripRangeQuery(url);
        const cleanFallbacks = fallbackUrls
            .filter(Boolean)
            .map((u) => stripRangeQuery(u))
            .filter((u) => u && u !== cleanPrimary);
        this.url = cleanPrimary;
        this.urls = [cleanPrimary, ...new Set(cleanFallbacks)];
        this.activeUrlIndex = 0;
        this.byteLength = size;
        this.chunkSize = chunkSize;
        this.totalChunks = Math.ceil(size / chunkSize);
        this.maxRamChunks = Math.max(8, maxRamChunks);
        this.readAheadChunks = Math.max(0, readAheadChunks);
        this.persistCache = Boolean(persistCache);
        this.diskCache = diskCache === undefined ? (this.persistCache ? new IsoBlockCache() : null) : diskCache;
        const rawFetch = typeof fetchImpl === "function"
            ? fetchImpl
            : (...args) => globalThis.fetch(...args);
        this.fetchImpl = (...args) => rawFetch(...args);
        this.onStats = onStats;
        this.onChunkProgress = onChunkProgress;
        this.onError = onError;

        /** @type {Map<number, Uint8Array>} insertion-ordered LRU cache */
        this.ramChunks = new Map();
        /** @type {Map<number, Promise<Uint8Array>>} */
        this.inflight = new Map();
        /** @type {Map<number, Uint8Array>} 4 KB write overlay */
        this.writeBlocks = new Map();
        this.activePrefetches = 0;
        this.lastChunkRead = -2;
        this.destroyed = false;

        this.stats = {
            bytesNetwork: 0,
            bytesDiskCache: 0,
            cacheHits: 0,
            cacheMisses: 0,
            prefetchedChunks: 0,
            activeRequests: 0,
        };

        this.onload = undefined;
        this.onprogress = undefined;
    }

    #cacheKey(chunkIndex) {
        return `${this.url}|${this.byteLength}|${this.chunkSize}|${chunkIndex}`;
    }

    #expectedChunkLength(chunkIndex) {
        const start = chunkIndex * this.chunkSize;
        return Math.max(0, Math.min(this.chunkSize, this.byteLength - start));
    }

    #touchRam(chunkIndex, data) {
        if (this.ramChunks.has(chunkIndex)) {
            this.ramChunks.delete(chunkIndex);
        }
        this.ramChunks.set(chunkIndex, data);
        while (this.ramChunks.size > this.maxRamChunks) {
            const oldest = this.ramChunks.keys().next().value;
            this.ramChunks.delete(oldest);
        }
    }

    #emitStats() {
        if (!this.onStats) return;
        const total = this.stats.cacheHits + this.stats.cacheMisses;
        this.onStats({
            ...this.stats,
            ramCachedBytes: this.ramChunks.size * this.chunkSize,
            ramChunks: this.ramChunks.size,
            hitRate: total > 0 ? this.stats.cacheHits / total : 1,
        });
    }

    load() {
        // Warm chunk 0 (ISO descriptor + El Torito boot catalog) immediately in the background.
        if (this.totalChunks > 0) {
            this.#ensureChunk(0, { prefetch: true }).catch(() => {});
        }
        this.onload?.(Object.create(null));
    }

    /**
     * Synchronous fast-path required by v86's IDE geometry check and hot sector reads.
     */
    get_from_cache(offset, length) {
        if (length === 0) return new Uint8Array(0);
        if (offset < 0 || offset + length > this.byteLength) return undefined;
        const firstChunk = Math.floor(offset / this.chunkSize);
        const lastChunk = Math.floor((offset + length - 1) / this.chunkSize);
        for (let c = firstChunk; c <= lastChunk; c++) {
            if (!this.ramChunks.has(c)) return undefined;
        }
        if (firstChunk === lastChunk) {
            const chunk = this.ramChunks.get(firstChunk);
            this.#touchRam(firstChunk, chunk);
            const localStart = offset - firstChunk * this.chunkSize;
            const view = chunk.subarray(localStart, localStart + length);
            return this.writeBlocks.size ? applyWriteOverlay(view, offset, this.writeBlocks) : view;
        }
        const out = new Uint8Array(length);
        let written = 0;
        for (let c = firstChunk; c <= lastChunk; c++) {
            const chunk = this.ramChunks.get(c);
            this.#touchRam(c, chunk);
            const chunkStart = c * this.chunkSize;
            const sliceStart = Math.max(offset, chunkStart) - chunkStart;
            const sliceEnd = Math.min(offset + length, chunkStart + chunk.byteLength) - chunkStart;
            const part = chunk.subarray(sliceStart, sliceEnd);
            out.set(part, written);
            written += part.byteLength;
        }
        return applyWriteOverlay(out, offset, this.writeBlocks);
    }

    /**
     * Fetch an arbitrary byte range (`[offset, offset + length)`) with automatic
     * retry and transparent multi-mirror failover. Used both by aligned chunk
     * caching and by Direct Kernel Turbo Boot (`app/iso9660.js`).
     */
    async fetchRange(offset, length, { signal } = {}) {
        if (length <= 0) return new Uint8Array(0);
        const start = offset;
        const end = Math.min(this.byteLength - 1, offset + length - 1);
        const expectedLen = end - start + 1;

        this.stats.activeRequests++;
        this.#emitStats();
        try {
            let lastErr;
            const maxAttempts = Math.max(4, this.urls.length * 2);
            for (let attempt = 0; attempt < maxAttempts; attempt++) {
                if (this.destroyed || signal?.aborted) {
                    throw new DOMException("Stream closed", "AbortError");
                }
                const urlIdx = (this.activeUrlIndex + attempt) % this.urls.length;
                const targetUrl = this.urls[urlIdx];
                const reqSpec = buildRangeRequest(targetUrl, start, end);
                const fetchFn = this.fetchImpl;
                try {
                    const fetchInit = {
                        mode: "cors",
                        cache: reqSpec.cache,
                        signal,
                    };
                    if (Object.keys(reqSpec.headers).length > 0) {
                        fetchInit.headers = reqSpec.headers;
                    }
                    const res = await fetchFn(reqSpec.url, fetchInit);
                    const okStatus = res.status === 206 || (reqSpec.acceptStatus200 && res.status === 200);
                    if (!okStatus) {
                        await res.body?.cancel?.().catch(() => {});
                        throw new Error(`Expected HTTP 206 Partial Content for range ${start}-${end}, received HTTP ${res.status}.`);
                    }
                    const chunkRangeHdr = res.headers?.get?.("x-chunk-range") || "";
                    if (chunkRangeHdr && chunkRangeHdr.trim() !== `${start}-${end}`) {
                        await res.body?.cancel?.().catch(() => {});
                        throw new Error(`Mismatched X-Chunk-Range for ${start}-${end}: received "${chunkRangeHdr}".`);
                    }
                    const cr = res.headers?.get?.("content-range") || "";
                    const crMatch = /^bytes\s+(\d+)-(\d+)\//i.exec(cr.trim());
                    if (crMatch && (Number(crMatch[1]) !== start || Number(crMatch[2]) !== end)) {
                        await res.body?.cancel?.().catch(() => {});
                        throw new Error(`Mismatched Content-Range for ${start}-${end}: received "${cr}".`);
                    }
                    const buf = new Uint8Array(await res.arrayBuffer());
                    if (buf.byteLength !== expectedLen) {
                        throw new Error(`Incomplete byte range: expected ${expectedLen} B, received ${buf.byteLength} B.`);
                    }
                    this.activeUrlIndex = urlIdx;
                    this.stats.bytesNetwork += buf.byteLength;
                    return buf;
                } catch (err) {
                    if (err?.name === "AbortError" || signal?.aborted || this.destroyed) throw err;
                    lastErr = err;
                    if (attempt + 1 < maxAttempts) {
                        await new Promise((r) => setTimeout(r, Math.min(1200, 140 * (attempt + 1))));
                    }
                }
            }
            throw lastErr;
        } finally {
            this.stats.activeRequests = Math.max(0, this.stats.activeRequests - 1);
            this.#emitStats();
        }
    }

    /**
     * Pre-warm a list of `{ offset, length }` byte regions (such as the ISO-9660
     * directory table, SquashFS superblock, and SquashFS tail inode/fragment
     * lookup tables) in the background so Linux mounts `/antiX/linuxfs` from RAM.
     */
    warmRegions(regions = []) {
        if (this.destroyed || !Array.isArray(regions) || !regions.length) {
            return Promise.resolve();
        }
        const wanted = new Set();
        for (const r of regions) {
            if (!r || !(r.length > 0)) continue;
            const first = Math.max(0, Math.floor(r.offset / this.chunkSize));
            const last = Math.min(this.totalChunks - 1, Math.floor((r.offset + r.length - 1) / this.chunkSize));
            for (let c = first; c <= last; c++) {
                if (!this.ramChunks.has(c) && !this.inflight.has(c)) {
                    wanted.add(c);
                }
            }
        }
        const queue = [...wanted];
        const runWorker = async () => {
            while (queue.length > 0 && !this.destroyed) {
                const c = queue.shift();
                if (c === undefined) break;
                try {
                    await this.#ensureChunk(c, { prefetch: true });
                } catch {
                    /* background warm-up is best-effort */
                }
            }
        };
        const concurrency = Math.min(6, queue.length);
        const workers = [];
        for (let i = 0; i < concurrency; i++) workers.push(runWorker());
        return Promise.all(workers).then(() => {});
    }

    async #ensureChunk(chunkIndex, { prefetch = false } = {}) {
        if (chunkIndex < 0 || chunkIndex >= this.totalChunks) {
            throw new Error(`Chunk ${chunkIndex} out of bounds.`);
        }
        const existing = this.ramChunks.get(chunkIndex);
        if (existing) {
            this.#touchRam(chunkIndex, existing);
            return existing;
        }
        if (this.inflight.has(chunkIndex)) {
            return await this.inflight.get(chunkIndex);
        }

        const promise = (async () => {
            const expectedLen = this.#expectedChunkLength(chunkIndex);
            const key = this.#cacheKey(chunkIndex);

            if (this.persistCache && this.diskCache) {
                const persisted = await this.diskCache.get(key);
                if (persisted && persisted.byteLength === expectedLen) {
                    this.stats.bytesDiskCache += persisted.byteLength;
                    this.#touchRam(chunkIndex, persisted);
                    this.#emitStats();
                    return persisted;
                }
            }

            const start = chunkIndex * this.chunkSize;
            this.onChunkProgress?.(0, expectedLen);
            const buf = await this.fetchRange(start, expectedLen);
            if (prefetch) this.stats.prefetchedChunks++;
            this.#touchRam(chunkIndex, buf);
            this.onChunkProgress?.(expectedLen, expectedLen);
            if (this.persistCache && this.diskCache) {
                this.diskCache.put(key, buf).catch(() => {});
            }
            return buf;
        })();

        this.inflight.set(chunkIndex, promise);
        try {
            return await promise;
        } finally {
            this.inflight.delete(chunkIndex);
        }
    }

    #maybeReadAhead(lastRequestedChunk) {
        if (this.destroyed || this.readAheadChunks <= 0) return;
        const delta = lastRequestedChunk - this.lastChunkRead;
        const isSequential = lastRequestedChunk === 0 || (delta >= 0 && delta <= 2);
        this.lastChunkRead = lastRequestedChunk;
        if (!isSequential) return;

        for (let step = 1; step <= this.readAheadChunks; step++) {
            const target = lastRequestedChunk + step;
            if (target >= this.totalChunks) break;
            if (this.ramChunks.has(target) || this.inflight.has(target)) continue;
            if (this.activePrefetches >= 4) break;
            this.activePrefetches++;
            this.#ensureChunk(target, { prefetch: true })
                .catch(() => {})
                .finally(() => { this.activePrefetches = Math.max(0, this.activePrefetches - 1); });
        }
    }

    get(offset, length, callback, options) {
        if (options?.signal?.aborted || this.destroyed) return;
        if (length === 0) {
            callback(new Uint8Array(0));
            return;
        }
        const sync = this.get_from_cache(offset, length);
        const lastChunk = Math.floor((offset + length - 1) / this.chunkSize);
        if (sync) {
            this.stats.cacheHits++;
            this.#maybeReadAhead(lastChunk);
            this.#emitStats();
            callback(this.writeBlocks.size ? sync.slice() : sync);
            return;
        }

        this.stats.cacheMisses++;
        const firstChunk = Math.floor(offset / this.chunkSize);
        const tasks = [];
        for (let c = firstChunk; c <= lastChunk; c++) {
            tasks.push(this.#ensureChunk(c, { prefetch: false }));
        }
        this.#maybeReadAhead(lastChunk);

        Promise.all(tasks).then((chunks) => {
            if (options?.signal?.aborted || this.destroyed) return;
            const out = new Uint8Array(length);
            let written = 0;
            for (let i = 0; i < chunks.length; i++) {
                const c = firstChunk + i;
                const chunk = chunks[i];
                const chunkStart = c * this.chunkSize;
                const sliceStart = Math.max(offset, chunkStart) - chunkStart;
                const sliceEnd = Math.min(offset + length, chunkStart + chunk.byteLength) - chunkStart;
                const part = chunk.subarray(sliceStart, sliceEnd);
                out.set(part, written);
                written += part.byteLength;
            }
            callback(applyWriteOverlay(out, offset, this.writeBlocks));
        }).catch((error) => {
            if (!this.destroyed && error?.name !== "AbortError") {
                console.error("ChunkedStreamBuffer read failed:", error);
                this.onError?.(error);
            }
        });
    }

    get_and_cache(offset, length, callback, options) {
        this.get(offset, length, callback, options);
    }

    set(offset, data, callback) {
        let pos = 0;
        while (pos < data.byteLength) {
            const abs = offset + pos;
            const blockIndex = Math.floor(abs / WRITE_OVERLAY_BYTES);
            const blockOffset = abs - blockIndex * WRITE_OVERLAY_BYTES;
            const take = Math.min(WRITE_OVERLAY_BYTES - blockOffset, data.byteLength - pos);
            let block = this.writeBlocks.get(blockIndex);
            if (!block) {
                const existing = this.get_from_cache(
                    blockIndex * WRITE_OVERLAY_BYTES,
                    Math.min(WRITE_OVERLAY_BYTES, this.byteLength - blockIndex * WRITE_OVERLAY_BYTES),
                );
                block = new Uint8Array(WRITE_OVERLAY_BYTES);
                if (existing) block.set(existing);
                this.writeBlocks.set(blockIndex, block);
            }
            block.set(data.subarray(pos, pos + take), blockOffset);
            pos += take;
        }
        callback();
    }

    get_buffer(callback) {
        callback();
    }

    get_state() {
        const entries = [];
        for (const [blockIndex, data] of this.writeBlocks) {
            entries.push([blockIndex, data]);
        }
        return [entries];
    }

    set_state(state) {
        this.writeBlocks.clear();
        const entries = state?.[0] || [];
        for (const [blockIndex, data] of entries) {
            this.writeBlocks.set(blockIndex, data instanceof Uint8Array ? data.slice() : new Uint8Array(data));
        }
    }

    destroy() {
        this.destroyed = true;
        this.ramChunks.clear();
        this.inflight.clear();
    }
}

/* ========================================================================== *
 * ChunkedFileBuffer — Bounded-LRU 1 MB chunked reader for local File / Blob
 * ========================================================================== */

export class ChunkedFileBuffer {
    constructor(file, { chunkSize = FILE_CHUNK_BYTES, maxRamChunks = DEFAULT_MAX_FILE_CHUNKS } = {}) {
        this.file = file;
        this.byteLength = file.size;
        this.chunkSize = chunkSize;
        this.totalChunks = Math.ceil(file.size / chunkSize);
        this.maxRamChunks = Math.max(8, maxRamChunks);
        /** @type {Map<number, Uint8Array>} */
        this.ramChunks = new Map();
        /** @type {Map<number, Promise<Uint8Array>>} */
        this.inflight = new Map();
        /** @type {Map<number, Uint8Array>} */
        this.writeBlocks = new Map();
        this.onload = undefined;
        this.onprogress = undefined;
    }

    #touchRam(chunkIndex, data) {
        if (this.ramChunks.has(chunkIndex)) this.ramChunks.delete(chunkIndex);
        this.ramChunks.set(chunkIndex, data);
        while (this.ramChunks.size > this.maxRamChunks) {
            this.ramChunks.delete(this.ramChunks.keys().next().value);
        }
    }

    async load() {
        if (this.totalChunks > 0) {
            await this.#ensureChunk(0).catch(() => {});
        }
        this.onload?.(Object.create(null));
    }

    async #ensureChunk(chunkIndex) {
        const hit = this.ramChunks.get(chunkIndex);
        if (hit) {
            this.#touchRam(chunkIndex, hit);
            return hit;
        }
        if (this.inflight.has(chunkIndex)) return await this.inflight.get(chunkIndex);
        const start = chunkIndex * this.chunkSize;
        const end = Math.min(this.byteLength, start + this.chunkSize);
        const pending = this.file.slice(start, end).arrayBuffer().then((ab) => {
            const arr = new Uint8Array(ab);
            this.#touchRam(chunkIndex, arr);
            return arr;
        });
        this.inflight.set(chunkIndex, pending);
        try { return await pending; } finally { this.inflight.delete(chunkIndex); }
    }

    get_from_cache(offset, length) {
        if (length === 0) return new Uint8Array(0);
        if (offset < 0 || offset + length > this.byteLength) return undefined;
        const firstChunk = Math.floor(offset / this.chunkSize);
        const lastChunk = Math.floor((offset + length - 1) / this.chunkSize);
        for (let c = firstChunk; c <= lastChunk; c++) {
            if (!this.ramChunks.has(c)) return undefined;
        }
        const out = new Uint8Array(length);
        let written = 0;
        for (let c = firstChunk; c <= lastChunk; c++) {
            const chunk = this.ramChunks.get(c);
            this.#touchRam(c, chunk);
            const chunkStart = c * this.chunkSize;
            const s = Math.max(offset, chunkStart) - chunkStart;
            const e = Math.min(offset + length, chunkStart + chunk.byteLength) - chunkStart;
            const part = chunk.subarray(s, e);
            out.set(part, written);
            written += part.byteLength;
        }
        return applyWriteOverlay(out, offset, this.writeBlocks);
    }

    get(offset, length, callback, options) {
        if (options?.signal?.aborted) return;
        const sync = this.get_from_cache(offset, length);
        if (sync) {
            callback(sync.slice());
            return;
        }
        const firstChunk = Math.floor(offset / this.chunkSize);
        const lastChunk = Math.floor((offset + length - 1) / this.chunkSize);
        const tasks = [];
        for (let c = firstChunk; c <= lastChunk; c++) tasks.push(this.#ensureChunk(c));
        Promise.all(tasks).then((chunks) => {
            if (options?.signal?.aborted) return;
            const out = new Uint8Array(length);
            let written = 0;
            for (let i = 0; i < chunks.length; i++) {
                const c = firstChunk + i;
                const chunk = chunks[i];
                const chunkStart = c * this.chunkSize;
                const s = Math.max(offset, chunkStart) - chunkStart;
                const e = Math.min(offset + length, chunkStart + chunk.byteLength) - chunkStart;
                const part = chunk.subarray(s, e);
                out.set(part, written);
                written += part.byteLength;
            }
            callback(applyWriteOverlay(out, offset, this.writeBlocks));
        });
    }

    get_and_cache(offset, length, callback, options) {
        this.get(offset, length, callback, options);
    }

    set(offset, data, callback) {
        ChunkedStreamBuffer.prototype.set.call(this, offset, data, callback);
    }

    get_buffer(callback) {
        callback();
    }

    get_state() {
        return ChunkedStreamBuffer.prototype.get_state.call(this);
    }

    set_state(state) {
        ChunkedStreamBuffer.prototype.set_state.call(this, state);
    }
}

/* ========================================================================== *
 * SparseDiskBuffer — Persistent Sparse Virtual SSD (hda) up to 32 GB
 * ========================================================================== */

export class SparseDiskBuffer {
    /**
     * @param {object} options
     * @param {string} [options.diskId]
     * @param {number} options.sizeMB
     * @param {number} [options.blockSize]
     * @param {boolean} [options.persistent]
     * @param {IDBFactory|null} [options.indexedDB]
     * @param {(info: {allocatedBytes: number, allocatedBlocks: number, sizeBytes: number}) => void} [options.onUsage]
     */
    constructor({
        diskId = "antix-primary-ssd",
        sizeMB = 8192,
        blockSize = SPARSE_BLOCK_BYTES,
        persistent = true,
        indexedDB: idb,
        onUsage,
    } = {}) {
        this.diskId = diskId;
        this.sizeMB = sizeMB;
        this.byteLength = sizeMB * 1024 * 1024;
        this.blockSize = blockSize;
        this.persistent = Boolean(persistent);
        this.indexedDB = safeIndexedDB(idb);
        this.onUsage = onUsage;

        /** @type {Map<number, Uint8Array>} */
        this.blocks = new Map();
        /** @type {Set<number>} */
        this.dirtyBlocks = new Set();
        this.dbPromise = null;
        this.flushTimer = null;
        this.flushing = Promise.resolve();
        this.loaded = false;

        this.onload = undefined;
        this.onprogress = undefined;
    }

    get allocatedBlocks() {
        return this.blocks.size;
    }

    get allocatedBytes() {
        return this.blocks.size * this.blockSize;
    }

    #notifyUsage() {
        this.onUsage?.({
            allocatedBytes: this.allocatedBytes,
            allocatedBlocks: this.allocatedBlocks,
            sizeBytes: this.byteLength,
        });
    }

    #openDb() {
        if (!this.persistent || !this.indexedDB) return Promise.resolve(null);
        if (!this.dbPromise) {
            this.dbPromise = new Promise((resolve) => {
                try {
                    const req = this.indexedDB.open(SPARSE_DISK_DB, 1);
                    req.onupgradeneeded = () => {
                        const db = req.result;
                        if (!db.objectStoreNames.contains("meta")) {
                            db.createObjectStore("meta", { keyPath: "diskId" });
                        }
                        if (!db.objectStoreNames.contains("blocks")) {
                            const store = db.createObjectStore("blocks", { keyPath: ["diskId", "block"] });
                            store.createIndex("byDisk", "diskId");
                        }
                    };
                    req.onerror = () => resolve(null);
                    req.onblocked = () => resolve(null);
                    req.onsuccess = () => {
                        const db = req.result;
                        db.onversionchange = () => { db.close(); this.dbPromise = null; };
                        resolve(db);
                    };
                } catch {
                    resolve(null);
                }
            });
        }
        return this.dbPromise;
    }

    async load() {
        if (!this.loaded) {
            const db = await this.#openDb();
            if (db) {
                try {
                    try { await globalThis.navigator?.storage?.persist?.(); } catch { /* optional */ }
                    const tx = db.transaction(["meta", "blocks"], "readwrite");
                    const metaStore = tx.objectStore("meta");
                    const blockStore = tx.objectStore("blocks");
                    const existingMeta = await idbRequest(metaStore.get(this.diskId));
                    if (!existingMeta || existingMeta.blockSize === this.blockSize) {
                        metaStore.put({
                            diskId: this.diskId,
                            sizeBytes: Math.max(this.byteLength, existingMeta?.sizeBytes || 0),
                            blockSize: this.blockSize,
                            updatedAt: Date.now(),
                        });
                        if (existingMeta?.sizeBytes && existingMeta.sizeBytes > this.byteLength) {
                            this.byteLength = existingMeta.sizeBytes;
                            this.sizeMB = Math.round(this.byteLength / (1024 * 1024));
                        }
                        const records = await idbRequest(blockStore.index("byDisk").getAll(this.diskId));
                        for (const rec of records || []) {
                            if (Number.isInteger(rec.block) && rec.data) {
                                const arr = rec.data instanceof Uint8Array ? rec.data : new Uint8Array(rec.data);
                                if (arr.byteLength === this.blockSize) {
                                    this.blocks.set(rec.block, arr);
                                }
                            }
                        }
                    }
                    await idbTransactionDone(tx);
                } catch {
                    /* Fall back to in-memory sparse blocks */
                }
            }
            this.loaded = true;
            this.#notifyUsage();
        }
        this.onload?.(Object.create(null));
    }

    /**
     * All sparse blocks are either in `this.blocks` or zero-filled, so reads
     * are 100% synchronous with zero I/O wait.
     */
    get_from_cache(offset, length) {
        const out = new Uint8Array(length);
        if (length === 0 || offset >= this.byteLength) return out;
        const clampedEnd = Math.min(this.byteLength, offset + length);
        let pos = offset;
        while (pos < clampedEnd) {
            const blockIndex = Math.floor(pos / this.blockSize);
            const blockOffset = pos - blockIndex * this.blockSize;
            const take = Math.min(this.blockSize - blockOffset, clampedEnd - pos);
            const block = this.blocks.get(blockIndex);
            if (block) {
                out.set(block.subarray(blockOffset, blockOffset + take), pos - offset);
            }
            pos += take;
        }
        return out;
    }

    get(offset, length, callback) {
        callback(this.get_from_cache(offset, length));
    }

    get_and_cache(offset, length, callback) {
        callback(this.get_from_cache(offset, length));
    }

    set(offset, data, callback) {
        const clampedLen = Math.min(data.byteLength, Math.max(0, this.byteLength - offset));
        let pos = 0;
        let newlyAllocated = false;
        while (pos < clampedLen) {
            const abs = offset + pos;
            const blockIndex = Math.floor(abs / this.blockSize);
            const blockOffset = abs - blockIndex * this.blockSize;
            const take = Math.min(this.blockSize - blockOffset, clampedLen - pos);
            const slice = data.subarray(pos, pos + take);
            let block = this.blocks.get(blockIndex);
            if (!block) {
                // Skip allocating a 64 KB block if the guest is merely zeroing unwritten sectors.
                let allZero = true;
                for (let i = 0; i < slice.byteLength; i++) {
                    if (slice[i] !== 0) { allZero = false; break; }
                }
                if (allZero) {
                    pos += take;
                    continue;
                }
                block = new Uint8Array(this.blockSize);
                this.blocks.set(blockIndex, block);
                newlyAllocated = true;
            }
            block.set(slice, blockOffset);
            this.dirtyBlocks.add(blockIndex);
            pos += take;
        }
        if (newlyAllocated) this.#notifyUsage();
        this.#scheduleFlush();
        callback();
    }

    #scheduleFlush() {
        if (!this.persistent || !this.dirtyBlocks.size || this.flushTimer) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            this.flush().catch(() => {});
        }, 350);
    }

    async flush() {
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = null;
        }
        if (!this.persistent || !this.dirtyBlocks.size) return;
        const db = await this.#openDb();
        if (!db) {
            this.dirtyBlocks.clear();
            return;
        }
        const batch = [...this.dirtyBlocks];
        this.dirtyBlocks.clear();
        this.flushing = this.flushing.then(async () => {
            try {
                const tx = db.transaction(["meta", "blocks"], "readwrite");
                const metaStore = tx.objectStore("meta");
                const blockStore = tx.objectStore("blocks");
                metaStore.put({
                    diskId: this.diskId,
                    sizeBytes: this.byteLength,
                    blockSize: this.blockSize,
                    updatedAt: Date.now(),
                });
                for (const blockIndex of batch) {
                    const data = this.blocks.get(blockIndex);
                    if (data) {
                        blockStore.put({ diskId: this.diskId, block: blockIndex, data: data.slice() });
                    }
                }
                await idbTransactionDone(tx);
            } catch {
                /* Keep blocks alive in RAM even if browser disk quota is reached */
            }
        });
        await this.flushing;
    }

    async wipe() {
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = null;
        }
        this.blocks.clear();
        this.dirtyBlocks.clear();
        const db = await this.#openDb();
        if (db) {
            try {
                const tx = db.transaction(["meta", "blocks"], "readwrite");
                tx.objectStore("meta").delete(this.diskId);
                const store = tx.objectStore("blocks");
                const keys = await idbRequest(store.index("byDisk").getAllKeys(this.diskId));
                for (const key of keys || []) store.delete(key);
                await idbTransactionDone(tx);
            } catch {
                /* ignore */
            }
        }
        this.#notifyUsage();
    }

    /**
     * Export the sparse disk as a raw .img Blob, sharing a single zero-filled
     * Uint8Array across all unwritten 64 KB blocks so memory stays tiny.
     */
    exportBlob({ maxBytes = 4 * 1024 * 1024 * 1024 } = {}) {
        if (this.byteLength > maxBytes) {
            throw new Error("Raw image export is supported for virtual disks up to 4 GB.");
        }
        const zeroBlock = new Uint8Array(this.blockSize);
        const totalBlocks = Math.ceil(this.byteLength / this.blockSize);
        const parts = new Array(totalBlocks);
        for (let b = 0; b < totalBlocks; b++) {
            const remaining = this.byteLength - b * this.blockSize;
            const block = this.blocks.get(b) || zeroBlock;
            parts[b] = remaining < this.blockSize ? block.subarray(0, remaining) : block;
        }
        return new Blob(parts, { type: "application/octet-stream" });
    }

    get_buffer(callback) {
        callback();
    }

    get_state() {
        const entries = [];
        for (const [blockIndex, data] of this.blocks) {
            entries.push([blockIndex, data]);
        }
        return [this.byteLength, this.blockSize, entries];
    }

    set_state(state) {
        if (!Array.isArray(state)) return;
        this.byteLength = state[0] || this.byteLength;
        this.blockSize = state[1] || this.blockSize;
        this.blocks.clear();
        this.dirtyBlocks.clear();
        for (const [blockIndex, data] of state[2] || []) {
            this.blocks.set(blockIndex, data instanceof Uint8Array ? data.slice() : new Uint8Array(data));
            this.dirtyBlocks.add(blockIndex);
        }
        this.#notifyUsage();
        this.#scheduleFlush();
    }

    static async inspectSavedDisk(diskId = "antix-primary-ssd", { indexedDB: idb } = {}) {
        const factory = safeIndexedDB(idb);
        if (!factory) return null;
        const helper = new SparseDiskBuffer({ diskId, indexedDB: factory });
        const db = await helper.#openDb();
        if (!db) return null;
        try {
            const tx = db.transaction(["meta", "blocks"], "readonly");
            const [meta, count] = await Promise.all([
                idbRequest(tx.objectStore("meta").get(diskId)),
                idbRequest(tx.objectStore("blocks").index("byDisk").count(diskId)),
            ]);
            if (!meta && !count) return null;
            const blockSize = meta?.blockSize || SPARSE_BLOCK_BYTES;
            return {
                diskId,
                sizeBytes: meta?.sizeBytes || 0,
                allocatedBlocks: count || 0,
                allocatedBytes: (count || 0) * blockSize,
                updatedAt: meta?.updatedAt || 0,
            };
        } catch {
            return null;
        }
    }
}
