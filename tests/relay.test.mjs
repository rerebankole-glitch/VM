import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Readable } from "node:stream";
import { createVmServer } from "../tools/serve.mjs";
import { DEFAULT_EDITION_ID } from "../tools/image-relay.mjs";
import { probeRemoteUrl } from "../app/sources.js";

const DATA = Buffer.from("antiX-23.2-ISO-byte-range-fixture-".repeat(200));

async function listen(server) {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
}

test("antiX relay exposes /api/images/status, fails over broken mirrors, and serves exact HTTP 206 ranges", async () => {
    const calls = [];
    const server = createVmServer({
        relayOptions: {
            editions: {
                [DEFAULT_EDITION_ID]: [
                    "https://broken.example.invalid/antiX.iso",
                    "https://good.example.invalid/antiX.iso",
                ],
            },
            requestImpl: async (url, { headers }) => {
                calls.push({ url, range: headers.Range });
                if (url.includes("broken")) {
                    throw new Error("mirror down");
                }
                const m = /^bytes=(\d+)-(\d+)$/.exec(headers.Range || "bytes=0-0");
                const start = Number(m[1]);
                const end = Math.min(DATA.length - 1, Number(m[2]));
                const slice = DATA.subarray(start, end + 1);
                return {
                    status: 206,
                    url,
                    headers: {
                        "content-range": `bytes ${start}-${end}/${DATA.length}`,
                        "content-length": String(slice.length),
                    },
                    stream: Readable.from(slice),
                };
            },
        },
    });

    const base = await listen(server);
    try {
        const statusRes = await fetch(`${base}/api/images/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = await statusRes.json();
        assert.equal(statusJson.defaultEdition, DEFAULT_EDITION_ID);
        assert.ok(statusJson.available.some((item) => item.id === DEFAULT_EDITION_ID));

        const probe = await probeRemoteUrl(`${base}/api/images/${DEFAULT_EDITION_ID}.iso`);
        assert.equal(probe.ok, true);
        assert.equal(probe.mode, "range");
        assert.equal(probe.size, DATA.length);

        const sliceRes = await fetch(`${base}/api/images/antix.iso`, {
            headers: { Range: "bytes=10-49" },
        });
        assert.equal(sliceRes.status, 206);
        assert.equal(sliceRes.headers.get("access-control-allow-origin"), "*");
        assert.match(sliceRes.headers.get("access-control-expose-headers") || "", /Content-Range/);
        assert.deepEqual(Buffer.from(await sliceRes.arrayBuffer()), DATA.subarray(10, 50));
        assert.ok(calls.some((c) => c.url.includes("broken")), "should have tried primary mirror before failover");
    } finally {
        await close(server);
    }
});

test("static host serves WASM/BIOS byte ranges and blocks dotfiles and traversal", async () => {
    const server = createVmServer();
    const base = await listen(server);
    try {
        const biosRange = await fetch(`${base}/assets/v86/seabios.bin`, {
            headers: { Range: "bytes=0-15" },
        });
        assert.equal(biosRange.status, 206);
        assert.equal((await biosRange.arrayBuffer()).byteLength, 16);

        const wasmHead = await fetch(`${base}/assets/v86/v86.wasm`, { method: "HEAD" });
        assert.equal(wasmHead.status, 200);
        assert.match(wasmHead.headers.get("content-type") || "", /application\/wasm/);

        for (const forbidden of ["/.git/config", "/%2Egit/config", "/.nojekyll"]) {
            const res = await fetch(`${base}${forbidden}`);
            assert.equal(res.status, 403, `expected 403 for ${forbidden}`);
        }
    } finally {
        await close(server);
    }
});

test("Regression: CDN/proxy stripping Range headers never triggers 'expected 2097152 B, received 1 B'", async () => {
    const TWO_MIB = 2 * 1024 * 1024;
    const totalSize = TWO_MIB + 65536;
    const largeIso = Buffer.alloc(totalSize, 0x5a);
    // Stamp Linux bzImage "HdrS" signature at offset 4096 + 0x202
    largeIso.write("HdrS", 4096 + 0x202, "ascii");

    // Origin relay backed by createVmServer
    const origin = createVmServer({
        relayOptions: {
            editions: {
                [DEFAULT_EDITION_ID]: ["https://mirror.example.invalid/antiX.iso"],
            },
            requestImpl: async (url, { headers }) => {
                const m = /^bytes=(\d+)-(\d+)$/.exec(headers.Range || "");
                assert.ok(m, `origin must always receive explicit upstream Range, got ${headers.Range}`);
                const start = Number(m[1]);
                const end = Math.min(largeIso.length - 1, Number(m[2]));
                const slice = largeIso.subarray(start, end + 1);
                return {
                    status: 206,
                    url,
                    headers: {
                        "content-range": `bytes ${start}-${end}/${largeIso.length}`,
                        "content-length": String(slice.length),
                    },
                    stream: Readable.from(slice),
                };
            },
        },
    });
    const originBase = await listen(origin);

    // Simulated CDN edge proxy that STRIPS incoming `Range` headers completely
    // AND serves a broken 1-byte cached response on `/broken-1byte.iso`
    const cdnProxy = http.createServer(async (req, res) => {
        if (req.url === "/broken-1byte.iso") {
            res.writeHead(206, {
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
                "Content-Type": "application/octet-stream",
                "Content-Length": "1",
                "Content-Range": `bytes 0-0/${largeIso.length}`,
                "Cache-Control": "public, max-age=86400, immutable",
            });
            res.end(largeIso.subarray(0, 1));
            return;
        }
        // Forward to origin WITHOUT the `Range` header (simulating Cloudflare static cache miss stripping Range)
        const upstreamRes = await fetch(`${originBase}${req.url}`, {
            method: req.method,
            headers: { "Accept-Encoding": "identity" },
        });
        const outHeaders = {};
        upstreamRes.headers.forEach((v, k) => { outHeaders[k] = v; });
        const body = Buffer.from(await upstreamRes.arrayBuffer());
        res.writeHead(upstreamRes.status, outHeaders);
        res.end(body);
    });
    const cdnBase = await listen(cdnProxy);

    try {
        // 1. Broken 1-byte cached CDN endpoint MUST be caught immediately during probeRemoteUrl
        const badProbe = await probeRemoteUrl(`${cdnBase}/broken-1byte.iso`);
        assert.equal(badProbe.ok, false);
        assert.match(badProbe.reason || "", /expected 64 B, received 1 B/);

        // 2. Relay endpoint without Range and without ?range= MUST return 416 (never 1 B!)
        const bareGet = await fetch(`${cdnBase}/api/images/stream/${DEFAULT_EDITION_ID}`);
        assert.equal(bareGet.status, 416);

        // 3. Probing and reading a full 2,097,152 B (2 MiB) Direct Kernel slice through the
        //    Range-stripping CDN proxy succeeds cleanly via `?range=start-end`!
        const relayUrl = `${cdnBase}/api/images/stream/${DEFAULT_EDITION_ID}`;
        const goodProbe = await probeRemoteUrl(relayUrl);
        assert.equal(goodProbe.ok, true);
        assert.equal(goodProbe.size, largeIso.length);
        assert.equal(goodProbe.url, relayUrl, "probeRemoteUrl must strip ?range= query param from canonical URL");

        const { ChunkedStreamBuffer } = await import("../app/storage.js");
        const stream = new ChunkedStreamBuffer({
            url: goodProbe.url,
            size: goodProbe.size,
            persistCache: false,
        });
        try {
            const slice = await stream.fetchRange(4096, TWO_MIB);
            assert.equal(slice.byteLength, TWO_MIB);
            assert.equal(Buffer.from(slice.subarray(0x202, 0x206)).toString("ascii"), "HdrS");
        } finally {
            stream.destroy();
        }
    } finally {
        await close(cdnProxy);
        await close(origin);
    }
});
