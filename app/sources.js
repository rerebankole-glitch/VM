/**
 * antiX ISO source probing, automatic mirror/relay selection, session-level
 * stream memoization, and loadable block-device construction.
 */

import { fileNameFromUrl } from "./util.js";
import {
    ChunkedFileBuffer,
    ChunkedStreamBuffer,
    buildRangeRequest,
    isRelayRangeUrl,
    stripRangeQuery,
} from "./storage.js";

export const INLINE_FILE_LIMIT = 32 * 1024 * 1024;          // 32 MB inline ArrayBuffer cutoff
export const DOWNLOAD_FALLBACK_LIMIT = 256 * 1024 * 1024;   // 256 MB full-download fallback cutoff
const PROBE_RANGE_BYTES = 64;                               // Multi-byte probe catches 1-byte CDN/proxy truncation

/** Session-level cache of verified edition streams so warm boots & pre-warmers skip redundant probes. */
const editionStreamMemo = new Map();

/**
 * Validate a remote ISO URL before probing.
 */
export function validateRemoteUrl(
    raw,
    pageProtocol = globalThis.location?.protocol || globalThis.window?.location?.protocol || "http:",
) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return { ok: false, reason: "Enter an antiX ISO URL (`https://…`)." };
    let parsed;
    try {
        const base = globalThis.location?.href || globalThis.window?.location?.href || "http://localhost/";
        parsed = new URL(trimmed, base);
    } catch {
        return { ok: false, reason: "Malformed URL — expected an `https://` address." };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, reason: `Unsupported protocol "${parsed.protocol}". Only http:// and https:// are supported.` };
    }
    if (pageProtocol === "https:" && parsed.protocol === "http:") {
        return {
            ok: false,
            reason: "Blocked mixed content: an HTTPS page cannot stream an `http://` ISO. Switch to `https://` or load a local `.iso` file.",
        };
    }
    return { ok: true, url: parsed.href };
}

function parseContentRange(header) {
    if (!header) return null;
    const match = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(header);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    const total = match[3] === "*" ? null : Number(match[3]);
    return {
        start: Number.isFinite(start) ? start : null,
        end: Number.isFinite(end) ? end : null,
        total: Number.isFinite(total) && total > 0 ? total : null,
    };
}

function bindFetch(fetchImpl) {
    const fn = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
    return (...args) => fn(...args);
}

/**
 * Probe a URL for CORS + multi-byte HTTP 206 (or immutable Edge Chunk HTTP 200) streaming support.
 */
export async function probeRemoteUrl(url, { fetchImpl = globalThis.fetch, signal, timeoutMs = 9000 } = {}) {
    const doFetch = bindFetch(fetchImpl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener?.("abort", onAbort, { once: true });

    try {
        const probeEnd = PROBE_RANGE_BYTES - 1;
        const reqSpec = buildRangeRequest(url, 0, probeEnd);
        const fetchInit = {
            method: "GET",
            cache: reqSpec.cache,
            mode: "cors",
            redirect: "follow",
            signal: controller.signal,
        };
        if (Object.keys(reqSpec.headers).length > 0) {
            fetchInit.headers = reqSpec.headers;
        }
        const rangeRes = await doFetch(reqSpec.url, fetchInit);

        const resolvedUrl = stripRangeQuery(rangeRes.url || url);
        const isoSizeHeader = Number(rangeRes.headers?.get?.("x-iso-size"));
        const isEdgeChunkOk = reqSpec.acceptStatus200
            && rangeRes.status === 200
            && Number.isFinite(isoSizeHeader)
            && isoSizeHeader > 0;

        if (rangeRes.status === 206 || isEdgeChunkOk) {
            const parsedRange = parseContentRange(rangeRes.headers?.get?.("content-range"));
            const probeBytes = new Uint8Array(await rangeRes.arrayBuffer());
            let size = parsedRange?.total || (isEdgeChunkOk ? isoSizeHeader : null);
            if (!size) {
                try {
                    const head = await doFetch(resolvedUrl, {
                        method: "HEAD",
                        cache: "no-store",
                        mode: "cors",
                        signal: controller.signal,
                    });
                    const len = Number(head.headers.get("content-length"));
                    if (Number.isFinite(len) && len > 0) size = len;
                } catch {
                    /* Content-Range / X-Iso-Size remains authoritative */
                }
            }
            if (!size) {
                return {
                    ok: false,
                    status: rangeRes.status,
                    reason: "Server returned partial content without exposing total byte length (`Access-Control-Expose-Headers: Content-Range`).",
                };
            }
            const expectedProbeBytes = Math.min(PROBE_RANGE_BYTES, size);
            if (probeBytes.byteLength !== expectedProbeBytes) {
                return {
                    ok: false,
                    status: rangeRes.status,
                    reason: `Incomplete probe byte range from mirror: expected ${expectedProbeBytes} B, received ${probeBytes.byteLength} B.`,
                };
            }
            return { ok: true, url: resolvedUrl, size, mode: "range", status: 206 };
        }

        const fullLen = Number(rangeRes.headers.get("content-length"));
        await rangeRes.body?.cancel?.().catch(() => {});

        if (rangeRes.ok) {
            return {
                ok: true,
                url: resolvedUrl,
                size: Number.isFinite(fullLen) && fullLen > 0 ? fullLen : null,
                mode: "download",
                status: rangeRes.status,
                reason: `Server ignored \`Range: bytes=0-${probeEnd}\` (returned HTTP 200 instead of 206).`,
            };
        }

        return {
            ok: false,
            status: rangeRes.status,
            reason: `Mirror responded with HTTP ${rangeRes.status}${rangeRes.statusText ? ` (${rangeRes.statusText})` : ""}.`,
        };
    } catch (error) {
        const message = String(error?.message || error || "");
        const aborted = error?.name === "AbortError";
        const corsLikely = error instanceof TypeError || /failed to fetch|networkerror|load failed|cors/i.test(message);
        return {
            ok: false,
            reason: aborted
                ? "Mirror probe timed out."
                : corsLikely
                    ? "Mirror blocked cross-origin browser reads (missing `Access-Control-Allow-Origin`) or could not be reached."
                    : `Could not reach URL: ${message}`,
        };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
    }
}

/**
 * Automatically locate the fastest byte-range / Edge-CDN chunk stream for an antiX edition.
 */
export async function resolveEditionStream(entry, {
    fetchImpl = globalThis.fetch,
    signal,
    preferDirect = false,
    useMemo = false,
} = {}) {
    const memoKey = `${entry?.id || ""}|${preferDirect}|${(entry?.streamUrls || []).join(",")}`;
    if (useMemo && editionStreamMemo.has(memoKey)) {
        return editionStreamMemo.get(memoKey);
    }

    const doFetch = bindFetch(fetchImpl);
    const directCandidates = (entry?.streamUrls || [])
        .map((url) => ({ url, via: "direct" }))
        .filter((c) => validateRemoteUrl(c.url).ok);
    const localRelay = { url: `api/images/stream/${entry.id}`, via: "relay" };

    const primaryWave = preferDirect
        ? (directCandidates.length ? [directCandidates[0]] : [localRelay])
        : (directCandidates.length ? [localRelay, directCandidates[0]] : [localRelay]);

    const raceController = new AbortController();
    const onParentAbort = () => raceController.abort();
    signal?.addEventListener?.("abort", onParentAbort, { once: true });

    let lastReason = "No streaming mirror available for this edition.";

    const allDirectUrls = directCandidates.map((c) => validateRemoteUrl(c.url)).filter((c) => c.ok).map((c) => c.url);

    try {
        const winner = await Promise.any(primaryWave.map(async (candidate) => {
            const check = validateRemoteUrl(candidate.url);
            if (!check.ok) throw new Error(check.reason);
            const probe = await probeRemoteUrl(check.url, {
                fetchImpl: doFetch,
                signal: raceController.signal,
                timeoutMs: candidate.via === "relay" ? 1800 : 10000,
            });
            if (probe.ok && probe.mode === "range" && probe.size > 0) {
                return {
                    ok: true,
                    url: probe.url,
                    size: probe.size,
                    via: candidate.via,
                    fallbackUrls: allDirectUrls.filter((u) => u !== probe.url),
                };
            }
            throw new Error(probe.reason || "Mirror did not return HTTP 206 byte ranges.");
        }));
        raceController.abort();
        if (useMemo) editionStreamMemo.set(memoKey, winner);
        return winner;
    } catch (aggregateErr) {
        const errors = aggregateErr?.errors || [];
        const meaningful = errors.map((e) => e?.message).find((m) => m && !/timed out/i.test(m))
            || errors[0]?.message;
        if (meaningful) lastReason = meaningful;
    } finally {
        signal?.removeEventListener?.("abort", onParentAbort);
    }

    const fallbacks = preferDirect
        ? [...directCandidates.slice(1), localRelay]
        : directCandidates.slice(1);

    for (const candidate of fallbacks) {
        const check = validateRemoteUrl(candidate.url);
        if (!check.ok) continue;
        const probe = await probeRemoteUrl(check.url, { fetchImpl: doFetch, signal, timeoutMs: 10000 });
        if (probe.ok && probe.mode === "range" && probe.size > 0) {
            const resolved = {
                ok: true,
                url: probe.url,
                size: probe.size,
                via: candidate.via,
                fallbackUrls: allDirectUrls.filter((u) => u !== probe.url),
            };
            if (useMemo) editionStreamMemo.set(memoKey, resolved);
            return resolved;
        }
        if (probe.reason) lastReason = probe.reason;
    }

    return {
        ok: false,
        reason: `${lastReason} Attach a local antiX \`.iso\` file or configure a custom HTTPS ISO URL.`,
    };
}

/**
 * Download a small image into an ArrayBuffer with streaming byte progress.
 */
export async function fetchWithProgress(url, { fetchImpl = globalThis.fetch, onProgress, signal } = {}) {
    const doFetch = bindFetch(fetchImpl);
    const response = await doFetch(url, { mode: "cors", signal });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status} while downloading ${fileNameFromUrl(url)}`);
    }
    const total = Number(response.headers.get("content-length")) || 0;
    if (!response.body?.getReader) {
        const buf = await response.arrayBuffer();
        onProgress?.(buf.byteLength, total || buf.byteLength);
        return buf;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return merged.buffer;
}

/**
 * Turn a high-level disk spec into a high-performance v86 loadable descriptor.
 */
export async function resolveDiskSource(spec, {
    fetchImpl = globalThis.fetch,
    onProgress,
    onStatus,
    onStreamStats,
    onStreamError,
    persistIsoCache = true,
    diskCache,
    signal,
} = {}) {
    const doFetch = bindFetch(fetchImpl);
    if (spec.kind === "file") {
        const file = spec.file;
        if (!file || typeof file.size !== "number" || file.size === 0) {
            throw new Error("The selected ISO/disk file is empty.");
        }
        if (file.size <= INLINE_FILE_LIMIT) {
            onStatus?.(`Reading ${file.name} into memory…`);
            const buffer = await file.arrayBuffer();
            onProgress?.(buffer.byteLength, buffer.byteLength);
            return {
                v86: { buffer },
                mode: "file-inline",
                sizeBytes: buffer.byteLength,
                label: file.name,
            };
        }
        const chunkedFile = new ChunkedFileBuffer(file);
        return {
            v86: chunkedFile,
            streamBuffer: chunkedFile,
            mode: "file-slice",
            sizeBytes: file.size,
            label: file.name,
        };
    }

    if (spec.kind === "url") {
        const check = validateRemoteUrl(spec.url);
        if (!check.ok) throw new Error(check.reason);
        onStatus?.("Verifying HTTP byte-range support…");
        const probe = spec.preProbed?.ok
            ? spec.preProbed
            : await probeRemoteUrl(check.url, { fetchImpl: doFetch, signal });
        if (!probe.ok) throw new Error(probe.reason);

        const label = spec.label || fileNameFromUrl(probe.url);
        if (probe.mode === "range") {
            const streamBuffer = new ChunkedStreamBuffer({
                url: probe.url,
                fallbackUrls: spec.fallbackUrls || [],
                size: probe.size,
                persistCache: persistIsoCache,
                diskCache,
                fetchImpl: doFetch,
                onStats: onStreamStats,
                onChunkProgress: onProgress,
                onError: onStreamError,
            });
            return {
                v86: streamBuffer,
                streamBuffer,
                diskCache: streamBuffer.diskCache,
                mode: "range",
                sizeBytes: probe.size,
                label,
                resolvedUrl: probe.url,
            };
        }

        if (probe.size && probe.size > DOWNLOAD_FALLBACK_LIMIT) {
            throw new Error(
                `This mirror does not support HTTP 206 byte-range requests and the ISO is ${Math.round(probe.size / 1048576)} MB. ` +
                `Run \`npm start\` to stream through the built-in byte-range relay, or attach a local \`.iso\` file.`,
            );
        }

        onStatus?.(`Downloading ${label}…`);
        const buffer = await fetchWithProgress(probe.url, { fetchImpl: doFetch, onProgress, signal });
        return {
            v86: { buffer },
            mode: "download",
            sizeBytes: buffer.byteLength,
            label,
            resolvedUrl: probe.url,
        };
    }

    throw new Error(`Unknown source kind "${spec?.kind}".`);
}

export function inferDeviceFromName(name) {
    const raw = String(name || "");
    if (isRelayRangeUrl(raw)) return "cdrom";
    const clean = raw.split(/[?#]/)[0].toLowerCase();
    if (clean.endsWith(".iso")) return "cdrom";
    if (clean.endsWith(".flp") || clean.endsWith(".vfd")) return "fda";
    return "hda";
}
