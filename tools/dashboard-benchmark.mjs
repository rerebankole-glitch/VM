/** Synthetic repeated ISO-sector reads; NOT a guest boot or general CPU benchmark. */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (!executablePath) throw new Error("Set CHROMIUM_EXECUTABLE_PATH to a usable Chromium binary.");
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"], headless: true });
try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.resolve("AntiX-VM-Improved.html")).href);
    const result = await page.evaluate(async () => {
        const data = new Uint8Array(2 * 1024 * 1024);
        for (let i = 0; i < data.length; i++) data[i] = i % 251;
        const file = new File([data], "fixture.iso");
        let reads = 0;
        const buffer = { file, handle_read() {}, get(offset, length, callback) {
            reads++; file.slice(offset, offset + length).arrayBuffer().then(raw => callback(new Uint8Array(raw)));
        }};
        const read = offset => new Promise(resolve => buffer.get(offset, 2048, resolve));
        const start = performance.now();
        for (let i = 0; i < 1000; i++) await read((i % 64) * 2048);
        const uncachedMs = performance.now() - start, uncachedReads = reads;
        installIsoReadCache(buffer, file);
        const cachedStart = performance.now();
        for (let i = 0; i < 1000; i++) await read((i % 64) * 2048);
        return { uncachedMs, uncachedReads, cachedMs: performance.now() - cachedStart, hits: buffer.__webvmIsoCache.hits, chunkReads: buffer.__webvmIsoCache.misses };
    });
    console.log(JSON.stringify(result, null, 2));
    console.log("Synthetic in-memory File workload only; not antiX boot time or Chromebook performance.");
} finally { await browser.close(); }
