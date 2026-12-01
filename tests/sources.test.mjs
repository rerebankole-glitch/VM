import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
    DOWNLOAD_FALLBACK_LIMIT,
    INLINE_FILE_LIMIT,
    inferDeviceFromName,
    probeRemoteUrl,
    resolveDiskSource,
    resolveEditionStream,
    validateRemoteUrl,
} from "../app/sources.js";
import { ChunkedFileBuffer, ChunkedStreamBuffer } from "../app/storage.js";

const PAYLOAD = Buffer.from("antiX-ISO-stream-fixture-".repeat(256));

async function withServer(run) {
    const server = http.createServer((req, res) => {
        if (req.url === "/500") return res.writeHead(500).end("error");
        if (req.url === "/norange") {
            return res.writeHead(200, {
                "Content-Type": "application/octet-stream",
                "Content-Length": PAYLOAD.length,
            }).end(PAYLOAD);
        }
        const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
        if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Number(m[2]) : PAYLOAD.length - 1;
            const slice = PAYLOAD.subarray(start, end + 1);
            return res.writeHead(206, {
                "Content-Type": "application/octet-stream",
                "Content-Range": `bytes ${start}-${end}/${PAYLOAD.length}`,
                "Content-Length": slice.length,
                "Accept-Ranges": "bytes",
            }).end(slice);
        }
        res.writeHead(200, { "Content-Length": PAYLOAD.length }).end(PAYLOAD);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        await run(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

test("validateRemoteUrl enforces http/https and prevents HTTPS mixed-content", () => {
    assert.equal(validateRemoteUrl("", "https:").ok, false);
    assert.equal(validateRemoteUrl("ftp://mirror.example.org/antiX.iso", "https:").ok, false);
    assert.equal(validateRemoteUrl("http://mirror.example.org/antiX.iso", "https:").ok, false);
    assert.equal(validateRemoteUrl("http://mirror.example.org/antiX.iso", "http:").ok, true);
    assert.equal(validateRemoteUrl("https://archive.org/download/antiX.iso", "https:").ok, true);
});

test("probeRemoteUrl and resolveDiskSource construct ChunkedStreamBuffer on HTTP 206 hosts", async () => {
    await withServer(async (base) => {
        const probe = await probeRemoteUrl(`${base}/antiX.iso`);
        assert.equal(probe.ok, true);
        assert.equal(probe.mode, "range");
        assert.equal(probe.size, PAYLOAD.length);

        const resolved = await resolveDiskSource({
            kind: "url",
            url: `${base}/antiX.iso`,
            preProbed: probe,
        }, { persistIsoCache: false });

        assert.equal(resolved.mode, "range");
        assert.ok(resolved.v86 instanceof ChunkedStreamBuffer);
        resolved.streamBuffer.destroy();
    });
});

test("non-range hosts download small images into memory and reject oversized ISOs", async () => {
    await withServer(async (base) => {
        const resolved = await resolveDiskSource({
            kind: "url",
            url: `${base}/norange`,
        }, { persistIsoCache: false });
        assert.equal(resolved.mode, "download");
        assert.equal(resolved.v86.buffer.byteLength, PAYLOAD.length);

        await assert.rejects(
            () => resolveDiskSource({
                kind: "url",
                url: `${base}/norange`,
                preProbed: { ok: true, url: `${base}/norange`, mode: "download", size: DOWNLOAD_FALLBACK_LIMIT + 1024 },
            }),
            /206 byte-range/,
        );
    });
});

test("resolveEditionStream falls back cleanly to direct streamUrls when local relay is absent", async () => {
    await withServer(async (base) => {
        const entry = {
            id: "antix-test",
            streamUrls: [`${base}/500`, `${base}/antiX.iso`],
        };
        const res = await resolveEditionStream(entry, { preferDirect: true });
        assert.equal(res.ok, true);
        assert.equal(res.via, "direct");
        assert.equal(res.size, PAYLOAD.length);
    });
});

test("local files use inline ArrayBuffer when small and ChunkedFileBuffer when >32 MB", async () => {
    const small = new Blob([new Uint8Array(1024)]);
    small.name = "boot.iso";
    const inlineRes = await resolveDiskSource({ kind: "file", file: small });
    assert.equal(inlineRes.mode, "file-inline");
    assert.equal(inlineRes.v86.buffer.byteLength, 1024);

    const fakeLargeFile = {
        name: "antiX-26.1_x64-full.iso",
        size: INLINE_FILE_LIMIT + 4096,
        slice: () => new Blob([new Uint8Array(4096)]),
    };
    const sliceRes = await resolveDiskSource({ kind: "file", file: fakeLargeFile });
    assert.equal(sliceRes.mode, "file-slice");
    assert.ok(sliceRes.v86 instanceof ChunkedFileBuffer);

    assert.equal(inferDeviceFromName("antiX.iso"), "cdrom");
    assert.equal(inferDeviceFromName("antix-ssd.img"), "hda");
});
