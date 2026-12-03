import test from "node:test";
import assert from "node:assert/strict";
import {
    MAX_STORED_BYTES,
    SessionStore,
    autoSaveIdFor,
    compressSnapshotBuffer,
    decompressSnapshotBuffer,
} from "../app/sessions.js";

function createFakeIdb() {
    const stores = new Map();
    return {
        open() {
            const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
                const isNew = stores.size === 0;
                const db = {
                    objectStoreNames: { contains: (n) => stores.has(n) },
                    createObjectStore(n, opts = {}) {
                        stores.set(n, { keyPath: opts.keyPath, map: new Map() });
                        return { createIndex() {} };
                    },
                    transaction() {
                        const tx = { oncomplete: null, onabort: null, onerror: null };
                        let ops = 0;
                        queueMicrotask(() => { if (ops === 0) tx.oncomplete?.(); });
                        const run = (fn) => {
                            ops++;
                            const r = { result: undefined, onsuccess: null, onerror: null };
                            queueMicrotask(() => {
                                r.result = fn();
                                r.onsuccess?.();
                                if (--ops === 0) queueMicrotask(() => tx.oncomplete?.());
                            });
                            return r;
                        };
                        return Object.assign(tx, {
                            objectStore(name) {
                                const st = stores.get(name);
                                return {
                                    get: (k) => run(() => st.map.get(k)),
                                    getAll: () => run(() => [...st.map.values()]),
                                    put: (v) => run(() => st.map.set(v[st.keyPath], v)),
                                    delete: (k) => run(() => st.map.delete(k)),
                                    clear: () => run(() => st.map.clear()),
                                };
                            },
                        });
                    },
                    close() {},
                };
                req.result = db;
                if (isNew) req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        },
    };
}

test("SessionStore handles missing IndexedDB gracefully", async () => {
    const store = new SessionStore({ indexedDB: null });
    assert.equal(store.supported, false);
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.latestForProfile("antix-23.2-386-base"), null);
    await assert.rejects(() => store.open(), /IndexedDB is unavailable/);
});

test("SessionStore rejects empty and oversized state buffers before touching IndexedDB", async () => {
    let opened = false;
    const store = new SessionStore({
        indexedDB: { open() { opened = true; throw new Error("should not open"); } },
    });
    await assert.rejects(
        () => store.save({ name: "empty", config: {}, stateBuffer: new ArrayBuffer(0) }),
        /empty/,
    );
    await assert.rejects(
        () => store.save({ name: "huge", config: {}, stateBuffer: { byteLength: MAX_STORED_BYTES + 1 } }),
        /empty|limit/,
    );
    assert.equal(opened, false);
});

test("SessionStore compresses VM states with gzip and overwrites deterministic auto-save slots", async () => {
    const store = new SessionStore({ indexedDB: createFakeIdb() });
    const rawBytes = new Uint8Array(64 * 1024);
    for (let i = 0; i < rawBytes.length; i++) {
        rawBytes[i] = (i & 31) + 65; // Highly compressible VM RAM page pattern
    }

    const packed = await compressSnapshotBuffer(rawBytes.buffer);
    assert.equal(packed.encoding, "gzip");
    assert.ok(packed.buffer.byteLength < rawBytes.byteLength / 4, "expected >4x gzip compression on RAM pages");
    const unpacked = await decompressSnapshotBuffer(packed.buffer, packed.encoding);
    assert.deepEqual(new Uint8Array(unpacked), rawBytes);

    // Save deterministic auto-save twice -> overwrites single slot instead of duplicating
    const m1 = await store.save({
        isAutoSave: true,
        profileId: "antix-23.2-386-base",
        profileName: "antiX 23.2 Base Desktop",
        config: { memoryMB: 2048, vgaMB: 64 },
        stateBuffer: rawBytes.buffer,
    });
    assert.equal(m1.id, autoSaveIdFor("antix-23.2-386-base"));
    assert.equal(m1.isAutoSave, true);
    assert.equal(m1.encoding, "gzip");
    assert.equal(m1.rawSizeBytes, rawBytes.byteLength);

    rawBytes[0] = 0x7a;
    await store.save({
        isAutoSave: true,
        profileId: "antix-23.2-386-base",
        profileName: "antiX 23.2 Base Desktop",
        config: { memoryMB: 3072, vgaMB: 128 },
        stateBuffer: rawBytes.buffer,
    });

    const all = await store.list();
    assert.equal(all.length, 1, "auto-save overwrites deterministic per-edition slot");
    const latest = await store.latestForProfile("antix-23.2-386-base");
    assert.equal(latest.config.memoryMB, 3072);

    const loaded = await store.load(latest.id);
    assert.equal(new Uint8Array(loaded.buffer)[0], 0x7a);
    assert.equal(loaded.buffer.byteLength, rawBytes.byteLength);
});
