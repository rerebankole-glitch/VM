import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
    ChunkedStreamBuffer,
    buildRangeRequest,
    isEdgeChunkRelayUrl,
    stripRangeQuery,
} from "../app/storage.js";
import { probeRemoteUrl, resolveEditionStream } from "../app/sources.js";
import {
    DIRECT_FETCH_CONCURRENCY,
    DIRECT_FETCH_SLICE_BYTES,
    buildAntiXCmdline,
    computeSquashfsWarmRegions,
} from "../app/iso9660.js";
import { installSmartSyncJit } from "../app/engine.js";
import { createVmServer } from "../tools/serve.mjs";
import { Readable } from "node:stream";

test("Edge-CDN /chunk/ transport uses CORS-simple GET (zero preflights), force-cache, and canonical cache keys", async () => {
    const streamUrl = "https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/antix-iso-relay/stream/antix-23.2-386-base";
    assert.equal(isEdgeChunkRelayUrl(streamUrl), true);

    const spec = buildRangeRequest(streamUrl, 1209145344, 1213339647);
    assert.equal(
        spec.url,
        "https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/antix-iso-relay/chunk/antix-23.2-386-base/1209145344-1213339647",
    );
    assert.deepEqual(spec.headers, {}, "CORS simple GET must send zero custom headers so browsers skip OPTIONS preflights");
    assert.equal(spec.cache, "force-cache");
    assert.equal(spec.acceptStatus200, true);

    // Canonicalize /chunk/... back to /stream/<edition> so IndexedDB cache keys stay stable
    assert.equal(stripRangeQuery(spec.url), streamUrl);

    // Local /api/images/ relay keeps ?range=start-end + HTTP 206 compatibility
    const localSpec = buildRangeRequest("http://127.0.0.1:8080/api/images/stream/antix-23.2-386-base", 0, 63);
    assert.equal(localSpec.url, "http://127.0.0.1:8080/api/images/stream/antix-23.2-386-base?range=0-63");
    assert.equal(localSpec.acceptStatus200, false);

    // Simulate an Edge-CDN /antix-iso-relay/chunk/... endpoint returning HTTP 200 immutable chunks
    const isoSize = 1245708288;
    const payload = new Uint8Array(512 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 17 + 3) & 0xff;

    let sawRangeHeader = false;
    const server = http.createServer((req, res) => {
        if (req.headers.range) sawRangeHeader = true;
        const m = /\/antix-iso-relay\/chunk\/([^/]+)\/(\d+)-(\d+)$/.exec(req.url || "");
        if (!m) {
            res.writeHead(404).end();
            return;
        }
        const start = Number(m[2]);
        const end = Number(m[3]);
        const slice = payload.subarray(start, end + 1);
        res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Content-Length": slice.byteLength,
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Iso-Size": String(isoSize),
            "X-Chunk-Range": `${start}-${end}`,
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "content-length, x-iso-size, x-chunk-range",
        });
        res.end(slice);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const edgeBase = `http://127.0.0.1:${port}/functions/v1/antix-iso-relay/stream/antix-23.2-386-base`;

    try {
        const probe = await probeRemoteUrl(edgeBase);
        assert.equal(probe.ok, true);
        assert.equal(probe.mode, "range");
        assert.equal(probe.size, isoSize);
        assert.equal(probe.url, edgeBase);
        assert.equal(sawRangeHeader, false, "No Range request header sent to Edge-CDN chunk route");

        const stream = new ChunkedStreamBuffer({
            url: edgeBase,
            size: payload.byteLength,
            chunkSize: 262144,
            readAheadChunks: 0,
            persistCache: false,
        });
        const got = await stream.fetchRange(1024, 4096);
        assert.deepEqual(got, payload.subarray(1024, 5120));
        assert.equal(sawRangeHeader, false);
        stream.destroy();

        // Session memoization in resolveEditionStream avoids duplicate network probes
        let fetchCount = 0;
        const countingFetch = (...args) => {
            fetchCount++;
            return fetch(...args);
        };
        const fakeEntry = {
            id: "memo-test-edition",
            streamUrls: [edgeBase],
        };
        const r1 = await resolveEditionStream(fakeEntry, { fetchImpl: countingFetch, preferDirect: true, useMemo: true });
        const countAfterFirst = fetchCount;
        const r2 = await resolveEditionStream(fakeEntry, { fetchImpl: countingFetch, preferDirect: true, useMemo: true });
        assert.equal(r1.ok, true);
        assert.equal(r2.url, r1.url);
        assert.equal(fetchCount, countAfterFirst, "Memoized edition stream skips repeat HTTP probe");
    } finally {
        await new Promise((r) => server.close(r));
    }
});

test("installSmartSyncJit keeps <= 4 KB basic blocks on synchronous WASM compilation after > 4 KB async blocks", () => {
    const calls = [];
    const fakeCpu = {
        jit_sync_compilation: true,
        codegen_finalize(tableIdx, start, flags, ptr, len) {
            calls.push({ len, syncAtEntry: this.jit_sync_compilation });
            if (this.jit_sync_compilation && len > 4096) {
                // Simulate Chromium main-thread >4 KB sync RangeError fallback in stock libv86.js
                this.jit_sync_compilation = false;
            }
        },
    };

    assert.equal(installSmartSyncJit(fakeCpu, 4096), true);
    assert.equal(installSmartSyncJit(fakeCpu, 4096), false, "Idempotent on repeat install");

    // 1. Small 1.2 KB hot block -> synchronous!
    fakeCpu.codegen_finalize(1, 0x1000, 0, 0x20000, 1200);
    // 2. Large 9 KB unrolled block -> routed straight to async without disabling sync for future small blocks!
    fakeCpu.codegen_finalize(2, 0x2000, 0, 0x30000, 9000);
    // 3. Subsequent 800 B hot loop block -> STILL synchronous!
    fakeCpu.codegen_finalize(3, 0x3000, 0, 0x40000, 800);

    assert.deepEqual(calls, [
        { len: 1200, syncAtEntry: true },
        { len: 9000, syncAtEntry: false },
        { len: 800, syncAtEntry: true },
    ]);
    assert.equal(fakeCpu.jit_sync_compilation, true);
});

test("Direct-boot loader uses 4 MiB x 8 single-wave slices, 8+4 MiB SquashFS warm regions, and hypervisor fast-boot flags", () => {
    assert.equal(DIRECT_FETCH_SLICE_BYTES, 4 * 1024 * 1024);
    assert.equal(DIRECT_FETCH_CONCURRENCY, 8);

    const bigIsoSize = 1245708288;
    const layout = {
        squashfs: { offset: 32 * 1024 * 1024, size: 1150 * 1024 * 1024 },
    };
    const warm = computeSquashfsWarmRegions(layout, bigIsoSize);
    assert.equal(warm.length, 3);
    assert.equal(warm[0].length, 1024 * 1024);
    assert.equal(warm[1].offset, layout.squashfs.offset);
    assert.equal(warm[1].length, 8 * 1024 * 1024, "8 MiB SquashFS head pre-warmed");
    assert.equal(warm[2].length, 4 * 1024 * 1024, "4 MiB SquashFS inode/fragment tail pre-warmed");

    const cmdline = buildAntiXCmdline({
        flavor: "antix",
        presetCmdline: "disable=lxv deskdelay=0 nocheckfs noautomount live_swap=off fstab=off",
        netEnabled: false,
        extraCmdline: "lpj=3500000",
    });
    assert.match(cmdline, /\bfrom=cd\b/);
    assert.match(cmdline, /\bdisable=lxvm\b/);
    assert.match(cmdline, /\bfstab=off\b/);
    assert.match(cmdline, /\blpj=3500000\b/, "User override preserved without duplicate lpj=");
    assert.equal((cmdline.match(/\blpj=/g) || []).length, 1);
    assert.match(cmdline, /\btsc=reliable\b/);
    assert.match(cmdline, /\bclocksource=tsc\b/);
    assert.match(cmdline, /\b8250\.nr_uarts=1\b/);
    assert.match(cmdline, /\braid=noautodetect\b/);
    assert.match(cmdline, /\bmitigations=off\b/);
    assert.match(cmdline, /console=ttyS0,115200 console=tty0$/);
});

test("Local /api/images/chunk/<edition>/<start>-<end> route streams exact byte slices", async () => {
    const fakeIso = new Uint8Array(4096);
    for (let i = 0; i < fakeIso.length; i++) fakeIso[i] = (i * 13) & 0xff;

    const server = createVmServer({
        relayOptions: {
            editions: { "antix-23.2-386-base": ["https://mirror.example/antix.iso"] },
            requestImpl: async (_url, { headers }) => {
                const m = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
                const s = Number(m[1]);
                const e = Number(m[2]);
                const slice = fakeIso.subarray(s, e + 1);
                return {
                    status: 206,
                    headers: {
                        "content-range": `bytes ${s}-${e}/${fakeIso.byteLength}`,
                        "content-length": String(slice.byteLength),
                    },
                    stream: Readable.from([slice]),
                };
            },
        },
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;

    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/images/chunk/antix-23.2-386-base/128-383`);
        assert.equal(res.status, 206);
        const bytes = new Uint8Array(await res.arrayBuffer());
        assert.deepEqual(bytes, fakeIso.subarray(128, 384));
    } finally {
        server.closeAllConnections?.();
        await new Promise((r) => server.close(r));
    }
});
