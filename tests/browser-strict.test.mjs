import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { IsoBlockCache } from "../app/storage.js";
import {
    fetchWithProgress,
    probeRemoteUrl,
    resolveDiskSource,
    resolveEditionStream,
} from "../app/sources.js";
import {
    createRangeReaderFromMedia,
    inspectIsoBootLayout,
    loadDirectKernelAssets,
} from "../app/iso9660.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { V86 } = require(path.join(ROOT, "assets/v86/libv86.js"));

const ISO_SECTOR = 2048;

function buildTinyBootableBzImage(vgaTag = "E2E_VGA_READY", serialTag = "E2E_SERIAL_OK\n") {
    const setupSectors = 1;
    const totalLen = (setupSectors + 1) * 512 + 512;
    const img = new Uint8Array(totalLen);
    const view = new DataView(img.buffer);

    img[0x1f1] = setupSectors;
    view.setUint16(0x1fe, 0xaa55, true);
    img[0x200] = 0xeb;
    img[0x201] = 0x66;
    img.set([0x48, 0x64, 0x72, 0x53], 0x202); // "HdrS"
    view.setUint16(0x206, 0x020f, true);
    img[0x211] = 0x01; // LOADED_HIGH
    view.setUint16(0x236, 0x0004, true); // XLF_CAN_BE_LOADED_ABOVE_4G
    view.setUint32(0x238, 2047, true);

    const code = [];
    code.push(0xfc); // cld
    // Write vgaTag into 0xB8000
    code.push(0xb8, 0x00, 0xb8); // mov ax, 0xb800
    code.push(0x8e, 0xc0);       // mov es, ax
    code.push(0x31, 0xff);       // xor di, di
    for (let i = 0; i < vgaTag.length; i++) {
        code.push(0xb8, vgaTag.charCodeAt(i), 0x0f); // mov ax, (0x0f << 8) | ch
        code.push(0xab);                             // stosw
    }
    // Write serialTag to COM1 (0x3F8)
    code.push(0xba, 0xf8, 0x03); // mov dx, 0x3f8
    for (let i = 0; i < serialTag.length; i++) {
        code.push(0xb0, serialTag.charCodeAt(i)); // mov al, ch
        code.push(0xee);                          // out dx, al
    }
    code.push(0xf4);             // hlt
    code.push(0xeb, 0xfd);       // jmp $-1

    img.set(code, 0x268);
    return img;
}

function writeBothEndian32(buf, offset, val) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    view.setUint32(offset, val >>> 0, true);
    view.setUint32(offset + 4, val >>> 0, false);
}

function encodeIsoDirRecord({ name, lba, size, isDir = false }) {
    const idBytes = new TextEncoder().encode(name);
    const baseLen = 33 + idBytes.length;
    const pad = baseLen % 2 === 0 ? 1 : 0;
    const total = baseLen + pad;
    const rec = new Uint8Array(total);
    rec[0] = total;
    writeBothEndian32(rec, 2, lba);
    writeBothEndian32(rec, 10, size);
    rec[25] = isDir ? 0x02 : 0x00;
    rec[28] = 1;
    rec[31] = 1;
    rec[32] = idBytes.length;
    rec.set(idBytes, 33);
    return rec;
}

function buildBootableAntiXIso() {
    const vmlinuz = buildTinyBootableBzImage();
    const initrd = new Uint8Array(4096);
    initrd.set([0x1f, 0x8b, 0x08, 0x00], 0); // gzip header
    const squashfs = new Uint8Array(64 * 1024);
    squashfs.set([0x68, 0x73, 0x71, 0x73], 0); // "hsqs"

    const rootLba = 20;
    const antiXLba = 21;
    const vmlinuzLba = 24;
    const initrdLba = 32;
    const squashLba = 40;
    const totalSectors = squashLba + Math.ceil(squashfs.byteLength / ISO_SECTOR) + 4;

    const iso = new Uint8Array(totalSectors * ISO_SECTOR);
    const enc = new TextEncoder();

    // PVD at sector 16
    const pvd = iso.subarray(16 * ISO_SECTOR, 17 * ISO_SECTOR);
    pvd[0] = 1;
    pvd.set(enc.encode("CD001"), 1);
    pvd[6] = 1;
    const volId = "antiX-Live".padEnd(32, " ");
    pvd.set(enc.encode(volId), 40);
    writeBothEndian32(pvd, 80, totalSectors);
    pvd[128] = 0x00;
    pvd[129] = 0x08;
    pvd[130] = 0x08;
    pvd[131] = 0x00;
    const rootRecForPvd = encodeIsoDirRecord({ name: "\x00", lba: rootLba, size: ISO_SECTOR, isDir: true });
    pvd.set(rootRecForPvd, 156);

    // Terminator at sector 17
    const term = iso.subarray(17 * ISO_SECTOR, 18 * ISO_SECTOR);
    term[0] = 255;
    term.set(enc.encode("CD001"), 1);
    term[6] = 1;

    // Root dir at sector 20
    const rootDir = iso.subarray(rootLba * ISO_SECTOR, (rootLba + 1) * ISO_SECTOR);
    let pos = 0;
    for (const r of [
        encodeIsoDirRecord({ name: "\x00", lba: rootLba, size: ISO_SECTOR, isDir: true }),
        encodeIsoDirRecord({ name: "\x01", lba: rootLba, size: ISO_SECTOR, isDir: true }),
        encodeIsoDirRecord({ name: "ANTIX", lba: antiXLba, size: ISO_SECTOR, isDir: true }),
    ]) {
        rootDir.set(r, pos);
        pos += r.length;
    }

    // /antiX dir at sector 21
    const antiXDir = iso.subarray(antiXLba * ISO_SECTOR, (antiXLba + 1) * ISO_SECTOR);
    pos = 0;
    for (const r of [
        encodeIsoDirRecord({ name: "\x00", lba: antiXLba, size: ISO_SECTOR, isDir: true }),
        encodeIsoDirRecord({ name: "\x01", lba: rootLba, size: ISO_SECTOR, isDir: true }),
        encodeIsoDirRecord({ name: "VMLINUZ.;1", lba: vmlinuzLba, size: vmlinuz.byteLength }),
        encodeIsoDirRecord({ name: "INITRD.GZ;1", lba: initrdLba, size: initrd.byteLength }),
        encodeIsoDirRecord({ name: "LINUXFS.;1", lba: squashLba, size: squashfs.byteLength }),
    ]) {
        antiXDir.set(r, pos);
        pos += r.length;
    }

    iso.set(vmlinuz, vmlinuzLba * ISO_SECTOR);
    iso.set(initrd, initrdLba * ISO_SECTOR);
    iso.set(squashfs, squashLba * ISO_SECTOR);
    return iso;
}

function makeStrictWindowMethod(fn, name, allowedReceivers) {
    return function strictWebIdlMethod(...args) {
        if (this !== undefined && !allowedReceivers.has(this)) {
            throw new TypeError(`Failed to execute '${name}' on 'Window': Illegal invocation`);
        }
        return fn(...args);
    };
}

function makeInMemoryIndexedDB() {
    const dbs = new Map();

    const factory = {
        open(dbName, version = 1) {
            if (this !== factory) {
                throw new TypeError("Failed to execute 'open' on 'IDBFactory': Illegal invocation");
            }
            const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
                let dbEntry = dbs.get(dbName);
                const isNew = !dbEntry || dbEntry.version < version;
                if (!dbEntry) {
                    dbEntry = { version, stores: new Map() };
                    dbs.set(dbName, dbEntry);
                } else {
                    dbEntry.version = version;
                }
                const db = {
                    objectStoreNames: {
                        contains(s) { return dbEntry.stores.has(s); },
                    },
                    createObjectStore(s, opts = {}) {
                        const storeData = new Map();
                        const storeObj = {
                            indexNames: { contains() { return false; } },
                            createIndex() { return {}; },
                        };
                        dbEntry.stores.set(s, { keyPath: opts.keyPath || null, data: storeData });
                        return storeObj;
                    },
                    transaction(storeNames) {
                        const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
                        let pendingOps = 0;
                        let scheduledDone = false;
                        const checkDone = () => {
                            if (pendingOps === 0 && !scheduledDone) {
                                scheduledDone = true;
                                queueMicrotask(() => tx.oncomplete?.());
                            }
                        };
                        queueMicrotask(checkDone);
                        const wrapOp = (compute) => {
                            pendingOps++;
                            const opReq = { result: undefined, error: null, onsuccess: null, onerror: null };
                            queueMicrotask(() => {
                                opReq.result = compute();
                                opReq.onsuccess?.({ target: opReq });
                                pendingOps--;
                                if (pendingOps === 0) queueMicrotask(() => tx.oncomplete?.());
                            });
                            return opReq;
                        };
                        return Object.assign(tx, {
                            objectStore(s) {
                                const st = dbEntry.stores.get(s);
                                return {
                                    get(key) {
                                        return wrapOp(() => st.data.get(key));
                                    },
                                    getAll() {
                                        return wrapOp(() => Array.from(st.data.values()));
                                    },
                                    put(val, explicitKey) {
                                        const k = st.keyPath ? val[st.keyPath] : explicitKey;
                                        return wrapOp(() => {
                                            st.data.set(k, val);
                                            return k;
                                        });
                                    },
                                    delete(key) {
                                        return wrapOp(() => {
                                            st.data.delete(key);
                                        });
                                    },
                                    clear() {
                                        return wrapOp(() => {
                                            st.data.clear();
                                        });
                                    },
                                    count() {
                                        return wrapOp(() => st.data.size);
                                    },
                                    index() {
                                        return {
                                            openCursor: () => this.openCursor(),
                                        };
                                    },
                                    openCursor() {
                                        const keys = Array.from(st.data.keys());
                                        let idx = 0;
                                        pendingOps++;
                                        const curReq = { result: null, onsuccess: null, onerror: null };
                                        const step = () => {
                                            if (idx >= keys.length) {
                                                curReq.result = null;
                                                curReq.onsuccess?.({ target: curReq });
                                                pendingOps--;
                                                if (pendingOps === 0) queueMicrotask(() => tx.oncomplete?.());
                                                return;
                                            }
                                            const key = keys[idx++];
                                            const value = st.data.get(key);
                                            curReq.result = {
                                                key,
                                                value,
                                                delete() { st.data.delete(key); },
                                                continue() { queueMicrotask(step); },
                                            };
                                            curReq.onsuccess?.({ target: curReq });
                                        };
                                        queueMicrotask(step);
                                        return curReq;
                                    },
                                };
                            },
                        });
                    },
                    close() {},
                };
                req.result = db;
                if (isNew) req.onupgradeneeded?.({ target: req });
                req.onsuccess?.({ target: req });
            });
            return req;
        },
        deleteDatabase(dbName) {
            if (this !== factory) {
                throw new TypeError("Failed to execute 'deleteDatabase' on 'IDBFactory': Illegal invocation");
            }
            const req = { onsuccess: null, onerror: null };
            queueMicrotask(() => {
                dbs.delete(dbName);
                req.onsuccess?.({});
            });
            return req;
        },
    };
    return factory;
}

function startLocalAppAndIsoServer(isoBytes) {
    const server = http.createServer((req, res) => {
        const parsed = new URL(req.url, "http://127.0.0.1");
        const pathname = decodeURIComponent(parsed.pathname);

        if (pathname.startsWith("/api/images/") && pathname !== "/api/images/status") {
            if (pathname.includes("missing-mirror")) {
                res.writeHead(404);
                res.end("Mirror offline");
                return;
            }
            const rangeSpec = parsed.searchParams.get("range") || req.headers.range || "";
            if (req.method === "HEAD" && !rangeSpec) {
                res.writeHead(200, {
                    "Content-Type": "application/octet-stream",
                    "Content-Length": String(isoBytes.byteLength),
                    "Accept-Ranges": "bytes",
                });
                res.end();
                return;
            }
            const m = /^(?:bytes=)?(\d+)-(\d*)$/i.exec(rangeSpec);
            if (!m) {
                res.writeHead(200, {
                    "Content-Type": "application/octet-stream",
                    "Content-Length": String(isoBytes.byteLength),
                    "Accept-Ranges": "bytes",
                });
                res.end(req.method === "HEAD" ? undefined : Buffer.from(isoBytes));
                return;
            }
            const start = Number(m[1]);
            const end = Math.min(isoBytes.byteLength - 1, m[2] ? Number(m[2]) : isoBytes.byteLength - 1);
            if (start >= isoBytes.byteLength || start > end) {
                res.writeHead(416, { "Content-Range": `bytes */${isoBytes.byteLength}` });
                res.end();
                return;
            }
            const slice = isoBytes.subarray(start, end + 1);
            res.writeHead(206, {
                "Content-Type": "application/octet-stream",
                "Accept-Ranges": "bytes",
                "Content-Length": String(slice.byteLength),
                "Content-Range": `bytes ${start}-${end}/${isoBytes.byteLength}`,
            });
            res.end(req.method === "HEAD" ? undefined : Buffer.from(slice));
            return;
        }

        const rel = pathname.replace(/^\/+/, "");
        const diskPath = path.join(ROOT, rel);
        if (diskPath.startsWith(ROOT) && fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
            const data = fs.readFileSync(diskPath);
            const ext = path.extname(diskPath);
            const mime = ext === ".wasm" ? "application/wasm" : "application/octet-stream";
            res.writeHead(200, {
                "Content-Type": mime,
                "Content-Length": String(data.byteLength),
            });
            res.end(req.method === "HEAD" ? undefined : data);
            return;
        }

        res.writeHead(404);
        res.end("Not found");
    });

    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

test("Strict Window.prototype.fetch WebIDL guard: storage + sources + iso9660 never invoke fetch on non-Window receiver", async () => {
    const isoBytes = buildBootableAntiXIso();
    const { server, baseUrl } = await startLocalAppAndIsoServer(isoBytes);
    const origFetch = globalThis.fetch;
    const origLocation = globalThis.location;

    const fakeWindow = globalThis;
    const strictFetch = makeStrictWindowMethod(
        (input, init) => {
            const resolved = typeof input === "string" && !/^https?:\/\//i.test(input)
                ? new URL(input, `${baseUrl}/`).href
                : input;
            return origFetch(resolved, init);
        },
        "fetch",
        new Set([globalThis, fakeWindow]),
    );

    // Sanity check: confirm strictFetch DOES throw exact browser Illegal invocation when bound to an object!
    const badObj = { fetchImpl: strictFetch };
    assert.throws(
        () => badObj.fetchImpl(`${baseUrl}/api/images/test.iso`),
        /Failed to execute 'fetch' on 'Window': Illegal invocation/,
    );

    globalThis.fetch = strictFetch;
    globalThis.location = new URL(`${baseUrl}/`);
    const idb = makeInMemoryIndexedDB();

    try {
        const isoUrl = `${baseUrl}/api/images/antix-23.2-386-base.iso`;

        const probe = await probeRemoteUrl(isoUrl);
        assert.equal(probe.ok, true);
        assert.equal(probe.mode, "range");
        assert.equal(probe.size, isoBytes.byteLength);

        const streamInfo = await resolveEditionStream({
            id: "antix-23.2-386-base",
            streamUrls: [`${baseUrl}/api/images/missing-mirror.iso`],
        });
        assert.equal(streamInfo.ok, true);
        assert.equal(streamInfo.via, "relay");

        const sharedCache = new IsoBlockCache({ indexedDB: idb });
        const media = await resolveDiskSource(
            {
                kind: "url",
                url: streamInfo.url,
                fallbackUrls: [isoUrl],
                preProbed: { ok: true, url: streamInfo.url, size: streamInfo.size, mode: "range", status: 206 },
            },
            { persistIsoCache: true, diskCache: sharedCache },
        );
        assert.equal(media.diskCache, sharedCache, "resolveDiskSource forwards shared IsoBlockCache");

        await media.streamBuffer.load();

        // Read via v86 async get_and_cache path
        const sector16 = await new Promise((resolve) => {
            media.streamBuffer.get_and_cache(16 * ISO_SECTOR, ISO_SECTOR, resolve);
        });
        assert.equal(new TextDecoder().decode(sector16.subarray(1, 6)), "CD001");

        // Inspect ISO-9660 + load kernel/initrd via parallel range slices + warm SquashFS
        const reader = createRangeReaderFromMedia(media);
        const layout = await inspectIsoBootLayout(reader);
        assert.equal(layout.ok, true);

        const assets = await loadDirectKernelAssets(layout, reader, {
            diskCache: sharedCache,
            persistCache: true,
        });
        assert.equal(assets.fromCache, false);
        assert.ok(assets.bzimage.byteLength > 512);

        // Allow fire-and-forget IndexedDB write transaction to commit
        await new Promise((r) => setTimeout(r, 15));

        // Second call hits IndexedDB IsoBlockCache with strict IDBFactory receiver check
        const cachedAssets = await loadDirectKernelAssets(layout, reader, {
            diskCache: sharedCache,
            persistCache: true,
        });
        assert.equal(cachedAssets.fromCache, true);

        await media.streamBuffer.warmRegions([{ offset: layout.squashfs.offset, length: 8192 }]);
        const smallBuf = await fetchWithProgress(`${baseUrl}/assets/v86/VERSION`);
        assert.ok(smallBuf.byteLength > 0);

        media.streamBuffer.destroy();
    } finally {
        globalThis.fetch = origFetch;
        if (origLocation === undefined) delete globalThis.location;
        else globalThis.location = origLocation;
        await new Promise((r) => server.close(r));
    }
});

test("Full Browser E2E: index.html + app/app.js + libv86.js Direct Kernel boot, display render, snapshot save & instant resume under strict WebIDL", async () => {
    const isoBytes = buildBootableAntiXIso();
    const { server, baseUrl } = await startLocalAppAndIsoServer(isoBytes);

    const savedGlobals = {
        window: globalThis.window,
        document: globalThis.document,
        fetch: globalThis.fetch,
        indexedDB: globalThis.indexedDB,
        localStorage: globalThis.localStorage,
        OffscreenCanvas: globalThis.OffscreenCanvas,
        ImageData: globalThis.ImageData,
        ResizeObserver: globalThis.ResizeObserver,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        V86: globalThis.V86,
    };

    const rafTimers = new Map();
    let nextRafId = 1;

    // Minimal compliant DOM implementation backed by actual IDs from index.html
    function create2DContext(canvas) {
        return {
            canvas,
            fillStyle: "#000",
            imageSmoothingEnabled: false,
            clearRect() {},
            fillRect() {},
            drawImage(src) {
                if (src?._lastPutImageData) {
                    canvas._lastRendered = src._lastPutImageData;
                }
            },
            putImageData(imgData) {
                canvas._lastPutImageData = imgData;
            },
            createImageData(w, h) {
                return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
            },
            getImageData(x, y, w, h) {
                return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
            },
        };
    }

    class FakeOffscreenCanvas {
        constructor(width = 720, height = 400) {
            this.width = width;
            this.height = height;
            this._ctx = create2DContext(this);
        }
        getContext() { return this._ctx; }
    }

    const byId = new Map();

    class FakeElement extends EventTarget {
        constructor(tagName = "div", id = "") {
            super();
            this.tagName = String(tagName).toUpperCase();
            this.id = id;
            this.hidden = false;
            this.disabled = false;
            this.checked = false;
            this.value = "";
            this.title = "";
            this.textContent = "";
            this.scrollTop = 0;
            this.scrollHeight = 0;
            this.width = 720;
            this.height = 400;
            this.parentElement = null;
            this.children = [];
            this.attributes = new Map();
            this.dataset = {};
            this.style = { display: "", width: "", height: "" };
            this._ctx = null;
            const classes = new Set();
            this.classList = {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                toggle: (c, force) => (force ?? !classes.has(c)) ? (classes.add(c), true) : (classes.delete(c), false),
                contains: (c) => classes.has(c),
            };
            this._classes = classes;
            if (id) byId.set(id, this);
        }

        get firstElementChild() { return this.children[0] || null; }
        get lastElementChild() { return this.children[this.children.length - 1] || null; }

        set innerHTML(html) {
            this.children = [];
            const tagRegex = /<(button|option|li|a|div|span)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
            let match;
            while ((match = tagRegex.exec(String(html))) !== null) {
                const [, tag, attrStr, inner] = match;
                const child = new FakeElement(tag);
                child.parentElement = this;
                child.textContent = inner.replace(/<[^>]+>/g, "").trim();
                const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
                let am;
                while ((am = attrRe.exec(attrStr)) !== null) {
                    const [, k, v] = am;
                    child.setAttribute(k, v);
                }
                this.children.push(child);
            }
        }
        get innerHTML() { return ""; }

        setAttribute(k, v) {
            this.attributes.set(k, String(v));
            if (k === "id") {
                this.id = String(v);
                byId.set(this.id, this);
            } else if (k === "class") {
                String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
            } else if (k === "value") {
                this.value = String(v);
            } else if (k.startsWith("data-")) {
                const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
                this.dataset[camel] = String(v);
            }
        }
        getAttribute(k) { return this.attributes.get(k) ?? null; }
        removeAttribute(k) {
            this.attributes.delete(k);
            if (k === "style") {
                this.style = { display: "", width: "", height: "" };
            }
        }

        appendChild(child) {
            child.parentElement = this;
            this.children.push(child);
            return child;
        }
        prepend(child) {
            child.parentElement = this;
            this.children.unshift(child);
        }
        insertBefore(child, ref) {
            child.parentElement = this;
            const i = this.children.indexOf(ref);
            if (i >= 0) this.children.splice(i, 0, child);
            else this.children.push(child);
            return child;
        }
        remove() {
            if (!this.parentElement) return;
            const idx = this.parentElement.children.indexOf(this);
            if (idx >= 0) this.parentElement.children.splice(idx, 1);
            this.parentElement = null;
        }

        matches(selector) {
            if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
            if (selector.startsWith("#")) return this.id === selector.slice(1);
            const dataMatch = /^\[data-([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(selector);
            if (dataMatch) {
                const camel = dataMatch[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
                if (!(camel in this.dataset)) return false;
                return dataMatch[2] === undefined || this.dataset[camel] === dataMatch[2];
            }
            return this.tagName === selector.toUpperCase();
        }

        closest(selector) {
            let cur = this;
            while (cur && cur instanceof FakeElement) {
                if (cur.matches(selector)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }

        querySelectorAll(selector) {
            const out = [];
            const visit = (node) => {
                for (const ch of node.children) {
                    if (ch.matches(selector)) out.push(ch);
                    visit(ch);
                }
            };
            visit(this);
            return out;
        }

        querySelector(selector) {
            return this.querySelectorAll(selector)[0] || null;
        }

        getElementsByTagName(tagName) {
            return this.querySelectorAll(tagName);
        }

        contains(other) {
            let cur = other;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }

        click() {
            const origin = this;
            let cur = this;
            while (cur) {
                const evt = new Event("click", { bubbles: true, cancelable: true });
                if (cur !== origin) {
                    const origDispatch = EventTarget.prototype.dispatchEvent;
                    // Dispatch on cur while keeping e.target === origin for delegated .closest(...) handlers
                    Object.defineProperty(evt, "target", { get: () => origin, configurable: true });
                    origDispatch.call(cur, evt);
                } else {
                    cur.dispatchEvent(evt);
                }
                cur = cur.parentElement;
            }
        }

        getBoundingClientRect() {
            return { left: 0, top: 0, width: 1280, height: 800 };
        }

        getContext() {
            if (!this._ctx) this._ctx = create2DContext(this);
            return this._ctx;
        }

        focus() {}
    }

    // Parse index.html IDs and construct elements matching index.html
    const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const tagWithIdRegex = /<([a-zA-Z0-9-]+)\b[^>]*\bid="([^"]+)"[^>]*>/g;
    const body = new FakeElement("body");
    let m;
    while ((m = tagWithIdRegex.exec(html)) !== null) {
        const [, tag, id] = m;
        const el = new FakeElement(tag, id);
        if (/\bhidden\b/.test(m[0])) el.hidden = true;
        body.appendChild(el);
    }

    // Attach .screen-text + <canvas> inside #screen_container just like index.html
    const screenContainer = byId.get("screen_container");
    const screenText = new FakeElement("div");
    screenText.classList.add("screen-text");
    const screenCanvas = new FakeElement("canvas");
    screenContainer.appendChild(screenText);
    screenContainer.appendChild(screenCanvas);

    // Parent #screen_container inside #viewport so viewport.contains(...) works
    const viewport = byId.get("viewport");
    screenContainer.remove();
    viewport.appendChild(screenContainer);

    const fakeDoc = Object.assign(new EventTarget(), {
        body,
        hidden: false,
        fullscreenElement: null,
        pointerLockElement: null,
        activeElement: body,
        getElementById(id) {
            if (this !== fakeDoc) {
                throw new TypeError("Failed to execute 'getElementById' on 'Document': Illegal invocation");
            }
            return byId.get(id) || null;
        },
        createElement(tag) {
            if (this !== fakeDoc) {
                throw new TypeError("Failed to execute 'createElement' on 'Document': Illegal invocation");
            }
            return new FakeElement(tag);
        },
    });

    const storageBacking = new Map();
    const strictLocalStorage = {
        getItem(k) {
            if (this !== strictLocalStorage) throw new TypeError("Illegal invocation");
            return storageBacking.has(k) ? storageBacking.get(k) : null;
        },
        setItem(k, v) {
            if (this !== strictLocalStorage) throw new TypeError("Illegal invocation");
            storageBacking.set(k, String(v));
        },
        removeItem(k) {
            if (this !== strictLocalStorage) throw new TypeError("Illegal invocation");
            storageBacking.delete(k);
        },
    };

    const fakeWin = new EventTarget();
    const allowedWin = new Set([globalThis, fakeWin]);

    const strictFetch = makeStrictWindowMethod(
        (input, init) => {
            const rawUrl = typeof input === "string" ? input : input.url;
            const resolved = !/^https?:\/\//i.test(rawUrl)
                ? new URL(rawUrl, `${baseUrl}/`).href
                : rawUrl;
            // Route external Supabase probes cleanly to failure so local relay wins immediately
            if (/supabase\.co|archive\.org/i.test(resolved)) {
                return Promise.reject(new TypeError("External network disabled in unit test"));
            }
            return savedGlobals.fetch(resolved, init);
        },
        "fetch",
        allowedWin,
    );

    const strictRaf = makeStrictWindowMethod(
        (cb) => {
            const id = nextRafId++;
            const t = setTimeout(() => {
                rafTimers.delete(id);
                cb(performance.now());
            }, 12);
            t.unref?.();
            rafTimers.set(id, t);
            return id;
        },
        "requestAnimationFrame",
        allowedWin,
    );

    const strictCancelRaf = makeStrictWindowMethod(
        (id) => {
            const t = rafTimers.get(id);
            if (t) {
                clearTimeout(t);
                rafTimers.delete(id);
            }
        },
        "cancelAnimationFrame",
        allowedWin,
    );

    Object.assign(fakeWin, {
        document: fakeDoc,
        location: new URL(`${baseUrl}/`),
        localStorage: strictLocalStorage,
        fetch: strictFetch,
        requestAnimationFrame: strictRaf,
        cancelAnimationFrame: strictCancelRaf,
        V86,
        prompt: makeStrictWindowMethod(() => "", "prompt", allowedWin),
    });

    globalThis.window = fakeWin;
    globalThis.document = fakeDoc;
    globalThis.fetch = strictFetch;
    globalThis.indexedDB = makeInMemoryIndexedDB();
    globalThis.localStorage = strictLocalStorage;
    globalThis.OffscreenCanvas = FakeOffscreenCanvas;
    globalThis.ImageData = class FakeImageData {
        constructor(dataOrWidth, widthOrHeight, maybeHeight) {
            if (typeof dataOrWidth === "number") {
                this.width = dataOrWidth;
                this.height = widthOrHeight;
                this.data = new Uint8ClampedArray(this.width * this.height * 4);
            } else {
                this.data = dataOrWidth;
                this.width = widthOrHeight;
                this.height = maybeHeight || Math.floor(dataOrWidth.length / (4 * widthOrHeight));
            }
        }
    };
    globalThis.ResizeObserver = class {
        observe() {}
        disconnect() {}
    };
    globalThis.requestAnimationFrame = strictRaf;
    globalThis.cancelAnimationFrame = strictCancelRaf;
    globalThis.V86 = V86;

    try {
        // Import the real UI controller!
        await import(`../app/app.js?e2e=${Date.now()}`);
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(byId.get("vm-state-label").textContent, "Ready");
        assert.equal(byId.get("alert-banner").hidden, true);
        assert.equal(byId.get("btn-hero-resume").hidden, true);

        // Disable SSD for ultra-fast test teardown while testing full Direct Kernel Turbo Boot
        const diskSelect = byId.get("disk-size-select");
        diskSelect.value = "0";
        diskSelect.dispatchEvent(new Event("change"));

        const ramSelect = byId.get("ram-select");
        ramSelect.value = "512";
        ramSelect.dispatchEvent(new Event("change"));

        // Click "Boot antiX Linux" (#btn-hero-boot)!
        byId.get("btn-hero-boot").click();

        // Wait for VM to boot, execute kernel at 0x8020:0x0000, print serial & VGA output, and hide loading overlay!
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
            if (!byId.get("alert-banner").hidden) {
                assert.fail(`Unexpected alert banner during boot: "${byId.get("alert-text").textContent}"`);
            }
            const serial = byId.get("serial-output").textContent;
            if (
                byId.get("vm-state-badge").dataset.state === "running"
                && serial.includes("E2E_SERIAL_OK")
                && byId.get("loading-overlay").hidden === true
            ) {
                break;
            }
            await new Promise((r) => setTimeout(r, 40));
        }

        assert.equal(byId.get("alert-banner").hidden, true, "Zero error alerts during full browser boot");
        assert.equal(byId.get("vm-state-badge").dataset.state, "running");
        assert.match(byId.get("serial-output").textContent, /E2E_SERIAL_OK/);
        assert.equal(byId.get("loading-overlay").hidden, true, "Loading overlay dismissed automatically on first-output");
        assert.ok(screenCanvas.style.width.endsWith("px"), `Canvas scaled proportionally (${screenCanvas.style.width} × ${screenCanvas.style.height})`);
        assert.notEqual(screenText.style.display, "block", "Legacy DOM text layer hidden while graphical text canvas renders");

        // Save snapshot via #btn-save-snapshot!
        byId.get("snapshot-name-input").value = "E2E Desktop State";
        byId.get("btn-save-snapshot").click();

        const snapDeadline = Date.now() + 5000;
        while (Date.now() < snapDeadline && byId.get("btn-hero-resume").hidden) {
            await new Promise((r) => setTimeout(r, 30));
        }
        assert.equal(byId.get("btn-hero-resume").hidden, false, "Hero Resume Snapshot button enabled after saving snapshot");
        assert.equal(byId.get("btn-hero-boot").textContent, "Start Saved antiX VM", "Primary Start button switches to Start Saved antiX VM");
        assert.equal(byId.get("btn-boot").textContent, "Start Saved VM", "Topbar Start button switches to Start Saved VM");

        // Power off via #btn-stop!
        byId.get("btn-stop").click();
        const stopDeadline = Date.now() + 5000;
        while (Date.now() < stopDeadline && byId.get("vm-state-badge").dataset.state !== "stopped") {
            await new Promise((r) => setTimeout(r, 30));
        }
        assert.equal(byId.get("vm-state-badge").dataset.state, "stopped");
        assert.equal(byId.get("idle-card").hidden, false);

        // Instant-resume simply by clicking the primary Start button (#btn-hero-boot)!
        byId.get("btn-hero-boot").click();
        const resumeDeadline = Date.now() + 10000;
        while (Date.now() < resumeDeadline && byId.get("vm-state-badge").dataset.state !== "running") {
            if (!byId.get("alert-banner").hidden && byId.get("alert-banner").dataset.tone === "error") {
                assert.fail(`Snapshot resume error: "${byId.get("alert-text").textContent}"`);
            }
            await new Promise((r) => setTimeout(r, 40));
        }
        assert.equal(byId.get("vm-state-badge").dataset.state, "running", "VM instant-resumed directly from primary Start button");

        // Stop before switching to custom bare-metal ApexOS 64
        byId.get("btn-stop").click();
        const midStop = Date.now() + 5000;
        while (Date.now() < midStop && byId.get("vm-state-badge").dataset.state !== "stopped") {
            await new Promise((r) => setTimeout(r, 30));
        }

        // Select custom ApexOS 64 in #edition-select and boot it in the full UI!
        const editionSelect = byId.get("edition-select");
        editionSelect.value = "apex-os-64";
        editionSelect.dispatchEvent(new Event("change"));
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(byId.get("btn-hero-boot").textContent, "Boot ApexOS 64");

        // Use 512 MB RAM, Safe interpreter mode (avoids Node 22 V8 CLI exit delay on 3rd VM), & disabled SSD
        const cpuSelect = byId.get("cpu-mode-select");
        cpuSelect.value = "safe";
        cpuSelect.dispatchEvent(new Event("change"));
        diskSelect.value = "0";
        diskSelect.dispatchEvent(new Event("change"));
        ramSelect.value = "512";
        ramSelect.dispatchEvent(new Event("change"));

        byId.get("btn-hero-boot").click();
        const apexDeadline = Date.now() + 12000;
        while (Date.now() < apexDeadline) {
            if (!byId.get("alert-banner").hidden && byId.get("alert-banner").dataset.tone === "error") {
                assert.fail(`ApexOS 64 UI boot error: "${byId.get("alert-text").textContent}"`);
            }
            if (
                byId.get("vm-state-badge").dataset.state === "running"
                && byId.get("serial-output").textContent.includes("APEXOS64_READY")
            ) {
                break;
            }
            await new Promise((r) => setTimeout(r, 40));
        }
        assert.match(byId.get("serial-output").textContent, /APEXOS64_READY/, "Custom ApexOS 64 booted inside full browser UI");

        // Final clean stop
        byId.get("btn-stop").click();
        const finalStop = Date.now() + 5000;
        while (Date.now() < finalStop && byId.get("vm-state-badge").dataset.state !== "stopped") {
            await new Promise((r) => setTimeout(r, 30));
        }
    } finally {
        for (const t of rafTimers.values()) clearTimeout(t);
        rafTimers.clear();
        for (const [k, v] of Object.entries(savedGlobals)) {
            if (v === undefined) delete globalThis[k];
            else globalThis[k] = v;
        }
        await new Promise((r) => server.close(r));
    }
});
