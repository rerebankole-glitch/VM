/**
 * Diskless multi-mirror HTTP byte-range relay for antiX Linux ISOs.
 *
 * Streams requested byte ranges (`?range=start-end`, `X-Byte-Range`, or
 * `Range: bytes=start-end`) directly from official antiX HTTPS mirrors to the
 * browser with CORS + Content-Range headers exposed and zero server disk space.
 */

import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { CATALOG, DEFAULT_EDITION_ID } from "../app/catalog.js";

export { DEFAULT_EDITION_ID };

export function buildDefaultEditionMirrors(isoUrlOverride) {
    /** @type {Record<string, string[]>} */
    const map = {};
    for (const entry of CATALOG) {
        const urls = [...new Set(entry.relayMirrors || [])];
        map[entry.id] = isoUrlOverride && entry.id === DEFAULT_EDITION_ID ? [isoUrlOverride, ...urls] : urls;
    }
    return map;
}

const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, X-Byte-Range, Content-Type, If-Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, X-Resolved-Range",
    "Cache-Control": "no-store, no-transform",
    "CDN-Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "Vary": "Range, X-Byte-Range",
    "X-Content-Type-Options": "nosniff",
};

const VALID_HEADER_VALUE = /^[\t\x20-\x7e]*$/;

function defaultRequest(url, { method = "GET", headers = {}, timeoutMs = 4000, redirects = 5 } = {}) {
    return new Promise((resolve, reject) => {
        let parsed;
        try { parsed = new URL(url); } catch (err) { return reject(err); }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return reject(new Error(`Unsupported mirror protocol ${parsed.protocol}`));
        }
        const transport = parsed.protocol === "https:" ? https : http;
        const req = transport.request(parsed, {
            method,
            headers: { "User-Agent": "antiX-WebVM-Relay/3.0", ...headers },
        }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                res.resume();
                if (redirects <= 0) return reject(new Error("Too many upstream redirects"));
                const next = new URL(res.headers.location, parsed).href;
                resolve(defaultRequest(next, { method, headers, timeoutMs, redirects: redirects - 1 }));
                return;
            }
            resolve({ status: res.statusCode || 0, headers: res.headers, stream: res, url: parsed.href });
        });
        req.setTimeout(timeoutMs, () => req.destroy(new Error("Upstream mirror timed out")));
        req.on("error", reject);
        req.end();
    });
}

function sendJson(req, res, status, value) {
    const body = Buffer.from(JSON.stringify(value));
    res.writeHead(status, { ...CORS, "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length });
    res.end(req.method === "HEAD" ? undefined : body);
}

function extractRangeSpec(req, url) {
    const queryRange = url.searchParams.get("range");
    if (queryRange && queryRange.trim()) return queryRange.trim();
    const customHeader = req.headers["x-byte-range"];
    if (typeof customHeader === "string" && customHeader.trim()) return customHeader.trim();
    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === "string" && rangeHeader.trim()) return rangeHeader.trim();
    return null;
}

/**
 * @param {object} [options]
 * @param {Record<string, string[]>} [options.editions]
 * @param {string} [options.isoUrl]
 * @param {typeof defaultRequest} [options.requestImpl]
 * @param {number} [options.cacheTtlMs]
 * @param {number} [options.maxBytesPerRequest]
 */
export function createImageRelay({
    editions,
    isoUrl = process.env.ANTIX_ISO_URL,
    requestImpl = defaultRequest,
    cacheTtlMs = 10 * 60_000,
    maxBytesPerRequest = 32 * 1024 * 1024,
} = {}) {
    const editionMap = editions || buildDefaultEditionMirrors(isoUrl);
    /** @type {Map<string, {url: string, size: number, checkedAt: number}>} */
    const activeCache = new Map();

    async function selectMirror(editionId) {
        const urls = editionMap[editionId] || [];
        if (!urls.length) throw new Error(`No mirrors configured for edition "${editionId}".`);
        const cached = activeCache.get(editionId);
        if (cached && Date.now() - cached.checkedAt < cacheTtlMs) return cached;

        const failures = [];
        for (const candidate of urls) {
            try {
                const probe = await requestImpl(candidate, { method: "GET", headers: { Range: "bytes=0-63" } });
                const range = String(probe.headers["content-range"] || "");
                probe.stream?.destroy?.();
                const match = /^bytes\s+0-\d+\/(\d+)$/i.exec(range);
                if (probe.status === 206 && match) {
                    const resolved = { url: probe.url || candidate, size: Number(match[1]), checkedAt: Date.now() };
                    activeCache.set(editionId, resolved);
                    return resolved;
                }
                failures.push(`${new URL(candidate).host} -> HTTP ${probe.status}`);
            } catch (error) {
                failures.push(`${candidate} -> ${error.message}`);
            }
        }
        throw new Error(`No antiX mirror responded with HTTP 206 byte ranges (${failures.join("; ")})`);
    }

    return async function handleRelay(req, res, url) {
        if (!url.pathname.startsWith("/api/images/")) return false;
        if (req.method === "OPTIONS") {
            res.writeHead(204, CORS);
            res.end();
            return true;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
            sendJson(req, res, 405, { error: "Only GET and HEAD are supported." });
            return true;
        }

        if (url.pathname === "/api/images/status") {
            const available = Object.keys(editionMap).map((id) => ({
                id,
                path: `/api/images/stream/${id}`,
                legacyPath: `/api/images/${id}.iso`,
                mirrors: editionMap[id].length,
            }));
            sendJson(req, res, 200, { available, defaultEdition: DEFAULT_EDITION_ID, rangeQuerySupported: true });
            return true;
        }

        const rawTail = decodeURIComponent(url.pathname.slice("/api/images/".length));
        const chunkMatch = /^chunk\/([^/]+)\/(\d+)-(\d+)(?:\.bin)?$/i.exec(rawTail);
        const asImmutableChunk = Boolean(chunkMatch);
        const slug = chunkMatch
            ? chunkMatch[1].replace(/\.iso$/i, "")
            : rawTail.replace(/^(?:stream|slice)\//i, "").replace(/\.iso$/i, "");
        const editionId = slug === "antix" ? DEFAULT_EDITION_ID : slug;
        if (!editionMap[editionId]) return false;

        let target;
        try {
            target = await selectMirror(editionId);
        } catch (error) {
            sendJson(req, res, 502, { error: error.message });
            return true;
        }

        const rangeSpec = chunkMatch ? `${chunkMatch[2]}-${chunkMatch[3]}` : extractRangeSpec(req, url);

        if (req.method === "HEAD" && !rangeSpec) {
            res.writeHead(200, {
                ...CORS,
                "Content-Type": "application/octet-stream",
                "Content-Length": target.size,
                "Accept-Ranges": "bytes",
            });
            res.end();
            return true;
        }

        if (!rangeSpec) {
            res.writeHead(416, {
                ...CORS,
                "Content-Type": "application/json; charset=utf-8",
                "Content-Range": `bytes */${target.size}`,
            });
            res.end(JSON.stringify({ error: "Byte range required (`?range=start-end` or `Range: bytes=start-end`)." }));
            return true;
        }

        const match = /^(?:bytes=)?(\d+)-(\d*)$/i.exec(rangeSpec);
        if (!match) {
            res.writeHead(416, { ...CORS, "Content-Range": `bytes */${target.size}` });
            res.end();
            return true;
        }
        const start = Number(match[1]);
        const requestedEnd = match[2] ? Number(match[2]) : Math.min(target.size - 1, start + maxBytesPerRequest - 1);
        const end = Math.min(target.size - 1, requestedEnd, start + maxBytesPerRequest - 1);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= target.size) {
            res.writeHead(416, { ...CORS, "Content-Range": `bytes */${target.size}` });
            res.end();
            return true;
        }

        try {
            const upstream = await requestImpl(target.url, {
                method: req.method === "HEAD" ? "HEAD" : "GET",
                headers: { Range: `bytes=${start}-${end}` },
            });
            if (upstream.status !== 206) {
                upstream.stream?.destroy?.();
                activeCache.delete(editionId);
                sendJson(req, res, 502, { error: `Mirror returned HTTP ${upstream.status} instead of 206 Partial Content.` });
                return true;
            }
            const length = end - start + 1;
            const contentRange = String(upstream.headers["content-range"] || "");
            const crMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim());
            if (crMatch && (Number(crMatch[1]) !== start || Number(crMatch[2]) !== end)) {
                upstream.stream?.destroy?.();
                activeCache.delete(editionId);
                sendJson(req, res, 502, { error: `Mirror returned mismatched range "${contentRange}".` });
                return true;
            }
            const safeRange = VALID_HEADER_VALUE.test(contentRange) && contentRange
                ? contentRange
                : `bytes ${start}-${end}/${target.size}`;
            res.writeHead(206, {
                ...CORS,
                "Content-Type": "application/octet-stream",
                "Content-Length": length,
                "Content-Range": safeRange,
                "X-Resolved-Range": `${start}-${end}`,
                "Accept-Ranges": "bytes",
            });
            if (req.method === "HEAD") {
                upstream.stream?.destroy?.();
                res.end();
                return true;
            }
            const body = upstream.stream instanceof Readable ? upstream.stream : Readable.from(upstream.stream);
            req.on("close", () => body.destroy());
            body.on("error", () => res.destroy());
            body.pipe(res);
            return true;
        } catch (error) {
            activeCache.delete(editionId);
            if (!res.headersSent) sendJson(req, res, 502, { error: `Upstream antiX read failed: ${error.message}` });
            else res.destroy();
            return true;
        }
    };
}
