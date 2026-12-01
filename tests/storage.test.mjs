import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ChunkedFileBuffer, ChunkedStreamBuffer, SparseDiskBuffer } from "../app/storage.js";

function getBytes(buffer, offset, length) {
    return new Promise((resolve) => buffer.get(offset, length, resolve));
}

function setBytes(buffer, offset, data) {
    return new Promise((resolve) => buffer.set(offset, data, resolve));
}

test("ChunkedStreamBuffer aligns HTTP 206 reads, coalesces concurrent requests, prefetches sequentially, and supports COW writes", async () => {
    const size = 500_000; // ~5x 128 KB chunks
    const payload = new Uint8Array(size);
    for (let i = 0; i < size; i++) payload[i] = (i * 31 + 7) & 0xff;

    const rangeCalls = [];
    const server = http.createServer((req, res) => {
        const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
        if (!m) return res.writeHead(416).end();
        const start = Number(m[1]);
        const end = Number(m[2]);
        rangeCalls.push([start, end]);
        const slice = payload.subarray(start, end + 1);
        res.writeHead(206, {
            "Content-Type": "application/octet-stream",
            "Content-Range": `bytes ${start}-${end}/${size}`,
            "Content-Length": slice.byteLength,
        });
        res.end(slice);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}/antix.iso`;

    const stream = new ChunkedStreamBuffer({
        url,
        size,
        chunkSize: 131072, // 128 KB for fast unit test
        maxRamChunks: 8,
        readAheadChunks: 1,
        persistCache: false,
    });

    try {
        // Two simultaneous small reads in chunk 0 must coalesce into a single 128 KB HTTP range fetch
        const [a, b] = await Promise.all([
            getBytes(stream, 0, 512),
            getBytes(stream, 2048, 1024),
        ]);
        assert.deepEqual(a, payload.subarray(0, 512));
        assert.deepEqual(b, payload.subarray(2048, 3072));
        assert.equal(rangeCalls.filter(([s]) => s === 0).length, 1, "chunk 0 should be fetched only once");

        // Synchronous get_from_cache now hits RAM immediately
        const cached = stream.get_from_cache(100, 64);
        assert.deepEqual(cached, payload.subarray(100, 164));

        // Cross-chunk read across last partial chunk
        const tail = await getBytes(stream, size - 600, 600);
        assert.deepEqual(tail, payload.subarray(size - 600, size));

        // Copy-on-write overlay + state serialization round-trip
        const patch = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
        await setBytes(stream, 10, patch);
        assert.deepEqual(stream.get_from_cache(10, 4), patch);

        const saved = stream.get_state();
        const stream2 = new ChunkedStreamBuffer({ url, size, chunkSize: 131072, persistCache: false });
        stream2.set_state(saved);
        assert.deepEqual(await getBytes(stream2, 10, 4), patch);
        stream2.destroy();
    } finally {
        stream.destroy();
        await new Promise((r) => server.close(r));
    }
});

test("ChunkedFileBuffer slices local Blobs with bounded LRU cache and COW overlay", async () => {
    const raw = new Uint8Array(300_000);
    for (let i = 0; i < raw.length; i++) raw[i] = i & 0xff;
    const blob = new Blob([raw]);
    blob.name = "antiX-local.iso";

    const fb = new ChunkedFileBuffer(blob, { chunkSize: 65536, maxRamChunks: 2 });
    await fb.load();
    assert.deepEqual(fb.get_from_cache(0, 32), raw.subarray(0, 32));
    assert.deepEqual(await getBytes(fb, 200_000, 512), raw.subarray(200_000, 200_512));
    assert.ok(fb.ramChunks.size <= 2, "LRU cache must stay bounded");

    await setBytes(fb, 64, new Uint8Array([9, 8, 7, 6]));
    assert.deepEqual(await getBytes(fb, 64, 4), new Uint8Array([9, 8, 7, 6]));
});

test("SparseDiskBuffer supports 32 GB LBA48 virtual SSDs with 0 upfront allocation", async () => {
    const ssd = new SparseDiskBuffer({ sizeMB: 32 * 1024, persistent: false });
    await ssd.load();

    assert.equal(ssd.byteLength, 32 * 1024 * 1024 * 1024);
    assert.equal(ssd.allocatedBlocks, 0);

    // Writing all-zeros to unwritten space does not allocate a 64 KB block
    await setBytes(ssd, 0, new Uint8Array(4096));
    assert.equal(ssd.allocatedBlocks, 0);

    // Writing an MBR boot signature allocates exactly 1 sparse 64 KB block
    const mbr = new Uint8Array(512);
    mbr[510] = 0x55;
    mbr[511] = 0xaa;
    await setBytes(ssd, 0, mbr);
    assert.equal(ssd.allocatedBlocks, 1);
    assert.equal(ssd.allocatedBytes, 65536);
    assert.deepEqual(ssd.get_from_cache(510, 2), new Uint8Array([0x55, 0xaa]));

    // Writing at the 20 GB offset works via LBA48 sparse indexing
    const highOffset = 20 * 1024 * 1024 * 1024 + 123;
    const marker = new TextEncoder().encode("antiX-Persist");
    await setBytes(ssd, highOffset, marker);
    assert.equal(ssd.allocatedBlocks, 2);
    assert.deepEqual(await getBytes(ssd, highOffset, marker.byteLength), marker);

    // State round-trip
    const snapshot = ssd.get_state();
    const restored = new SparseDiskBuffer({ sizeMB: 32 * 1024, persistent: false });
    restored.set_state(snapshot);
    assert.deepEqual(restored.get_from_cache(highOffset, marker.byteLength), marker);

    await ssd.wipe();
    assert.equal(ssd.allocatedBlocks, 0);
});
