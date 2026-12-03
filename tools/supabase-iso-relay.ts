/**
 * Supabase Edge Function (`antix-iso-relay` v5) — Immutable Edge-CDN Chunk
 * Accelerator & Multi-Mirror HTTP Byte-Range Relay for antiX Linux ISOs.
 *
 * Deployed at: https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/antix-iso-relay
 * Region:      ca-central-1 (fronted globally by Cloudflare CDN, free forever, 0 storage quota)
 * Verify JWT:  false (public read-only ISO byte slices & ISO-9660 boot metadata)
 *
 * Routes:
 *   GET/HEAD /antix-iso-relay/status
 *   GET      /antix-iso-relay/manifest/<edition>
 *   GET/HEAD /antix-iso-relay/chunk/<edition>/<start>-<end>    (HTTP 200 immutable Edge-CDN slice, 0 CORS preflight!)
 *   GET      /antix-iso-relay/debug-range/<edition>?range=s-e
 *   GET/HEAD /antix-iso-relay/stream/<edition>?range=s-e       (HTTP 206 partial content)
 *   GET/HEAD /antix-iso-relay/<edition>.iso                    (Legacy HTTP 206 Range header)
 */

const EDITIONS: Record<string, string[]> = {
  "antix-23.2-386": [
    "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
    "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
    "https://mirrors.ircam.fr/pub/mx/isos/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
    "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_386-full.iso/download",
  ],
  "antix-23.2-386-base": [
    "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
    "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
    "https://mirrors.ircam.fr/pub/mx/isos/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
    "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_386-base.iso/download",
  ],
  "antix-23.2-x64": [
    "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_x64-full.iso",
    "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_x64-full.iso",
    "https://mirrors.ircam.fr/pub/mx/isos/ANTIX/Final/antiX-23.2/antiX-23.2_x64-full.iso",
    "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_x64-full.iso/download",
  ],
  "antix-26.1-386-core": [
    "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
    "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
    "https://mxlinux.c3sl.ufpr.br/mx-linux/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
    "https://sourceforge.net/projects/antix-linux/files/Final/antiX-26.1/antiX-26.1_386-core.iso/download",
  ],
  "antix-26.1-x64-full": [
    "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
    "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
    "https://mxlinux.c3sl.ufpr.br/mx-linux/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
    "https://sourceforge.net/projects/antix-linux/files/Final/antiX-26.1/antiX-26.1_x64-full.iso/download",
  ],
};

const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const CACHE_TTL_MS = 30 * 60 * 1000;
const ISO_SECTOR = 2048;

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "range, x-byte-range, content-type, if-range, x-requested-with, x-accept-encoding",
  "access-control-expose-headers": "content-length, content-range, accept-ranges, x-resolved-range, x-iso-size, x-chunk-range",
  "access-control-max-age": "86400",
};

interface ResolvedMirror {
  url: string;
  size: number;
  latencyMs: number;
  checkedAt: number;
}

interface MirrorPool {
  mirrors: ResolvedMirror[];
  size: number;
  cursor: number;
  checkedAt: number;
}

interface IsoEntry {
  name: string;
  lba: number;
  offset: number;
  size: number;
  isDir: boolean;
}

const poolCache = new Map<string, MirrorPool>();
const manifestCache = new Map<string, { data: unknown; checkedAt: number }>();

function jsonResponse(status: number, payload: unknown, method = "GET", cacheSeconds = 0): Response {
  const body = JSON.stringify(payload, null, 2);
  return new Response(method === "HEAD" ? null : body, {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : "no-store",
    },
  });
}

async function probeCandidate(candidate: string): Promise<ResolvedMirror> {
  const t0 = performance.now();
  const res = await fetch(candidate, {
    method: "GET",
    redirect: "follow",
    headers: {
      "range": "bytes=0-63",
      "accept-encoding": "identity",
      "user-agent": "antiX-WebVM-EdgeRelay/5.0",
    },
    signal: AbortSignal.timeout(7000),
  });
  const cr = res.headers.get("content-range") || "";
  const match = /^bytes\s+0-63\/(\d+)$/i.exec(cr.trim());
  if (res.status === 206 && match) {
    const probeBuf = new Uint8Array(await res.arrayBuffer());
    if (probeBuf.byteLength === 64) {
      return {
        url: res.url || candidate,
        size: Number(match[1]),
        latencyMs: Math.round(performance.now() - t0),
        checkedAt: Date.now(),
      };
    }
  } else {
    await res.body?.cancel().catch(() => {});
  }
  throw new Error(`${new URL(candidate).host}: HTTP ${res.status}`);
}

/**
 * Resolve and retain ALL responsive university mirrors for an edition so
 * parallel 4 MiB chunk downloads stripe across multiple gigabit links at once.
 */
async function resolveEditionPool(editionId: string, forceRefresh = false): Promise<MirrorPool> {
  if (!forceRefresh) {
    const cached = poolCache.get(editionId);
    if (cached && cached.mirrors.length > 0 && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
      return cached;
    }
  }
  const candidates = EDITIONS[editionId];
  if (!candidates?.length) {
    throw new Error(`Unknown antiX edition: ${editionId}`);
  }

  const directMirrors = candidates.slice(0, 3);
  const settled = await Promise.allSettled(directMirrors.map((m) => probeCandidate(m)));
  const healthy = settled
    .filter((r): r is PromiseFulfilledResult<ResolvedMirror> => r.status === "fulfilled")
    .map((r) => r.value)
    .sort((a, b) => a.latencyMs - b.latencyMs);

  if (healthy.length === 0) {
    for (const fallback of candidates.slice(3)) {
      try {
        healthy.push(await probeCandidate(fallback));
        break;
      } catch {
        /* continue */
      }
    }
  }

  if (healthy.length === 0) {
    throw new Error(`No antiX mirror responded with verified 64B HTTP 206 for ${editionId}`);
  }

  const pool: MirrorPool = {
    mirrors: healthy,
    size: healthy[0].size,
    cursor: 0,
    checkedAt: Date.now(),
  };
  poolCache.set(editionId, pool);
  return pool;
}

function nextMirrorFromPool(pool: MirrorPool): ResolvedMirror {
  const idx = pool.cursor++ % pool.mirrors.length;
  return pool.mirrors[idx];
}

async function fetchRangeBytes(editionId: string, start: number, length: number): Promise<{ bytes: Uint8Array; mirror: ResolvedMirror; size: number }> {
  const pool = await resolveEditionPool(editionId);
  const end = start + length - 1;
  let lastErr: Error | null = null;
  for (let i = 0; i < pool.mirrors.length; i++) {
    const m = nextMirrorFromPool(pool);
    try {
      const res = await fetch(m.url, {
        method: "GET",
        redirect: "follow",
        headers: {
          "range": `bytes=${start}-${end}`,
          "accept-encoding": "identity",
          "user-agent": "antiX-WebVM-EdgeRelay/5.0",
        },
        signal: AbortSignal.timeout(22000),
      });
      if (res.status !== 206) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength !== length) {
        throw new Error(`Expected ${length} B, received ${bytes.byteLength} B`);
      }
      return { bytes, mirror: m, size: pool.size };
    } catch (err) {
      lastErr = err as Error;
    }
  }
  poolCache.delete(editionId);
  throw lastErr || new Error("All mirrors failed");
}

function cleanIsoName(raw: string): string {
  return raw.replace(/;\d+$/, "").replace(/\.$/, "");
}

function parseDirectoryBuffer(buf: Uint8Array): IsoEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dec = new TextDecoder("utf-8", { fatal: false });
  const entries: IsoEntry[] = [];
  let pos = 0;

  while (pos < buf.byteLength) {
    const recLen = buf[pos];
    if (recLen === 0) {
      const nextSector = (Math.floor(pos / ISO_SECTOR) + 1) * ISO_SECTOR;
      if (nextSector <= pos) break;
      pos = nextSector;
      continue;
    }
    if (pos + recLen > buf.byteLength || recLen < 34) break;

    const lba = view.getUint32(pos + 2, true);
    const size = view.getUint32(pos + 10, true);
    const flags = buf[pos + 25];
    const nameLen = buf[pos + 32];
    const nameBytes = buf.subarray(pos + 33, pos + 33 + nameLen);

    if (nameLen === 1 && (nameBytes[0] === 0 || nameBytes[0] === 1)) {
      pos += recLen;
      continue;
    }

    let name = cleanIsoName(dec.decode(nameBytes));

    let suPos = pos + 33 + nameLen + (nameLen % 2 === 0 ? 1 : 0);
    let rrName = "";
    while (suPos + 4 <= pos + recLen) {
      const s0 = buf[suPos];
      const s1 = buf[suPos + 1];
      const sLen = buf[suPos + 2];
      if (sLen < 4 || suPos + sLen > pos + recLen) break;
      if (s0 === 0x4e && s1 === 0x4d && sLen > 5) {
        const nmFlags = buf[suPos + 4];
        if ((nmFlags & 0x06) === 0) {
          rrName += dec.decode(buf.subarray(suPos + 5, suPos + sLen));
          if ((nmFlags & 0x01) === 0) break;
        }
      }
      suPos += sLen;
    }
    if (rrName) name = rrName;

    const isDir = (flags & 0x02) !== 0;
    const prev = entries[entries.length - 1];
    if (prev && prev.name === name && prev.offset + prev.size === lba * ISO_SECTOR) {
      prev.size += size;
    } else {
      entries.push({ name, lba, offset: lba * ISO_SECTOR, size, isDir });
    }
    pos += recLen;
  }
  return entries;
}

async function inspectIsoEdition(editionId: string) {
  const cached = manifestCache.get(editionId);
  if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const { bytes: vdBuf, mirror, size: isoSize } = await fetchRangeBytes(editionId, 16 * ISO_SECTOR, 5 * ISO_SECTOR);
  const vdView = new DataView(vdBuf.buffer, vdBuf.byteOffset, vdBuf.byteLength);
  const ascii = new TextDecoder("ascii");

  const magic = ascii.decode(vdBuf.subarray(1, 6));
  if (vdBuf[0] !== 1 || magic !== "CD001") {
    throw new Error(`Invalid ISO-9660 Primary Volume Descriptor (magic=${magic})`);
  }

  const volumeId = ascii.decode(vdBuf.subarray(40, 72)).trim();
  const rootLba = vdView.getUint32(156 + 2, true);
  const rootLen = vdView.getUint32(156 + 10, true);

  let bootCatalogLba: number | null = null;
  if (vdBuf[ISO_SECTOR] === 0 && ascii.decode(vdBuf.subarray(ISO_SECTOR + 1, ISO_SECTOR + 6)) === "CD001") {
    bootCatalogLba = vdView.getUint32(ISO_SECTOR + 71, true);
  }

  const rootEntries = parseDirectoryBuffer(
    (await fetchRangeBytes(editionId, rootLba * ISO_SECTOR, Math.min(rootLen, 64 * 1024))).bytes,
  );

  const findChild = (list: IsoEntry[], target: string) =>
    list.find((e) => e.name.toLowerCase() === target.toLowerCase()) || null;

  const antixDir = findChild(rootEntries, "antiX");
  const bootDir = findChild(rootEntries, "boot");

  const antixEntries = antixDir?.isDir
    ? parseDirectoryBuffer((await fetchRangeBytes(editionId, antixDir.offset, Math.min(antixDir.size, 64 * 1024))).bytes)
    : [];

  let isolinuxEntries: IsoEntry[] = [];
  let grubEntries: IsoEntry[] = [];
  if (bootDir?.isDir) {
    const bootEntries = parseDirectoryBuffer(
      (await fetchRangeBytes(editionId, bootDir.offset, Math.min(bootDir.size, 64 * 1024))).bytes,
    );
    const isoDir = findChild(bootEntries, "isolinux") || findChild(bootEntries, "syslinux");
    const grubDir = findChild(bootEntries, "grub");
    if (isoDir?.isDir) {
      isolinuxEntries = parseDirectoryBuffer(
        (await fetchRangeBytes(editionId, isoDir.offset, Math.min(isoDir.size, 64 * 1024))).bytes,
      );
    }
    if (grubDir?.isDir) {
      grubEntries = parseDirectoryBuffer(
        (await fetchRangeBytes(editionId, grubDir.offset, Math.min(grubDir.size, 64 * 1024))).bytes,
      );
    }
  }

  const readTextFile = async (entry: IsoEntry | null, maxBytes = 8192) => {
    if (!entry || entry.isDir || entry.size === 0) return null;
    const { bytes } = await fetchRangeBytes(editionId, entry.offset, Math.min(entry.size, maxBytes));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  };

  const isolinuxCfg = await readTextFile(
    findChild(isolinuxEntries, "isolinux.cfg") || findChild(isolinuxEntries, "syslinux.cfg"),
  );
  const grubCfg = await readTextFile(findChild(grubEntries, "grub.cfg"));

  const vmlinuz = findChild(antixEntries, "vmlinuz");
  const vmlinuz1 = findChild(antixEntries, "vmlinuz1");
  const initrd = findChild(antixEntries, "initrd.gz");
  const linuxfs = findChild(antixEntries, "linuxfs");

  let kernelHeader: Record<string, unknown> | null = null;
  if (vmlinuz && vmlinuz.size >= 1024) {
    const { bytes: hdr } = await fetchRangeBytes(editionId, vmlinuz.offset, 1024);
    const hv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
    const hdrsMagic = ascii.decode(hdr.subarray(0x202, 0x206));
    if (hdrsMagic === "HdrS") {
      const version = hv.getUint16(0x206, true);
      const xloadflags = version >= 0x020c ? hv.getUint16(0x236, true) : 0;
      kernelHeader = {
        hdrsMagic,
        protocolHex: "0x" + version.toString(16),
        xloadflags,
        is64Bit: (xloadflags & 1) !== 0,
      };
    }
  }

  const data = {
    ok: true,
    editionId,
    volumeId,
    isoSize,
    mirrorHost: new URL(mirror.url).host,
    bootCatalogLba,
    kernel: vmlinuz ? { path: "/antiX/vmlinuz", offset: vmlinuz.offset, size: vmlinuz.size, header: kernelHeader } : null,
    altKernel: vmlinuz1 ? { path: "/antiX/vmlinuz1", offset: vmlinuz1.offset, size: vmlinuz1.size } : null,
    initrd: initrd ? { path: "/antiX/initrd.gz", offset: initrd.offset, size: initrd.size } : null,
    squashfs: linuxfs ? { path: "/antiX/linuxfs", offset: linuxfs.offset, size: linuxfs.size } : null,
    isolinuxCfg,
    grubCfg,
  };

  manifestCache.set(editionId, { data, checkedAt: Date.now() });
  return data;
}

function normalizeEditionId(raw: string): string {
  const slug = raw.replace(/\.iso$/i, "").replace(/\.json$/i, "");
  return slug === "antix" ? "antix-23.2-386-base" : slug;
}

function extractRangeSpec(req: Request, url: URL): string | null {
  const fromQuery = url.searchParams.get("range")?.trim();
  if (fromQuery) return fromQuery;
  const fromCustomHeader = req.headers.get("x-byte-range")?.trim();
  if (fromCustomHeader) return fromCustomHeader;
  const fromRangeHeader = req.headers.get("range")?.trim();
  if (fromRangeHeader) return fromRangeHeader;
  return null;
}

async function streamMirrorSlice(
  req: Request,
  editionId: string,
  start: number,
  requestedEnd: number,
  asImmutableHttp200: boolean,
): Promise<Response> {
  let pool = await resolveEditionPool(editionId);
  const end = Math.min(pool.size - 1, requestedEnd, start + MAX_CHUNK_BYTES - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= pool.size) {
    return new Response(null, {
      status: 416,
      headers: {
        ...CORS_HEADERS,
        "content-range": `bytes */${pool.size}`,
        "cache-control": "no-store",
      },
    });
  }

  const maxTries = Math.max(2, pool.mirrors.length + 1);
  for (let attempt = 0; attempt < maxTries; attempt++) {
    if (attempt === pool.mirrors.length) {
      pool = await resolveEditionPool(editionId, true);
    }
    const target = nextMirrorFromPool(pool);
    try {
      const upstream = await fetch(target.url, {
        method: req.method,
        redirect: "follow",
        headers: {
          "range": `bytes=${start}-${end}`,
          "accept-encoding": "identity",
          "user-agent": "antiX-WebVM-EdgeRelay/5.0",
        },
        signal: AbortSignal.timeout(25000),
      });
      if (upstream.status !== 206) {
        await upstream.body?.cancel().catch(() => {});
        continue;
      }

      const upstreamCr = upstream.headers.get("content-range") || "";
      const crMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(upstreamCr.trim());
      if (crMatch && (Number(crMatch[1]) !== start || Number(crMatch[2]) !== end)) {
        await upstream.body?.cancel().catch(() => {});
        continue;
      }

      const length = end - start + 1;
      const outHeaders = new Headers(CORS_HEADERS);
      outHeaders.set("content-type", "application/octet-stream");
      outHeaders.set("content-length", String(length));
      outHeaders.set("x-iso-size", String(pool.size));
      outHeaders.set("x-chunk-range", `${start}-${end}`);
      outHeaders.set("x-resolved-range", `${start}-${end}`);

      if (asImmutableHttp200) {
        // Immutable path-keyed HTTP 200 chunk: cached by Cloudflare Global CDN + Browser Disk Cache
        // for 1 year with ZERO storage quota, ZERO CORS preflight, and ZERO Range-header stripping!
        outHeaders.set("cache-control", "public, max-age=31536000, immutable");
        return new Response(req.method === "HEAD" ? null : upstream.body, {
          status: 200,
          headers: outHeaders,
        });
      }

      outHeaders.set("accept-ranges", "bytes");
      outHeaders.set("content-range", upstreamCr || `bytes ${start}-${end}/${pool.size}`);
      outHeaders.set("vary", "Range, X-Byte-Range");
      outHeaders.set("cache-control", "no-store, no-transform");
      outHeaders.set("cdn-cache-control", "no-store");
      outHeaders.set("cloudflare-cdn-cache-control", "no-store");
      return new Response(req.method === "HEAD" ? null : upstream.body, {
        status: 206,
        headers: outHeaders,
      });
    } catch {
      /* try next mirror in pool */
    }
  }
  poolCache.delete(editionId);
  return jsonResponse(502, { error: "All mirror attempts failed." }, req.method);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return jsonResponse(405, { error: "Only GET, HEAD, and OPTIONS are allowed." }, req.method);
  }

  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
  const fnIdx = parts.indexOf("antix-iso-relay");
  const subParts = fnIdx >= 0 ? parts.slice(fnIdx + 1) : parts.slice(-3);

  if (subParts.length === 0 || subParts[0] === "status" || subParts[0] === "health") {
    return jsonResponse(200, {
      ok: true,
      version: 5,
      chunkCdnSupported: true,
      rangeQuerySupported: true,
      editions: Object.keys(EDITIONS),
    }, req.method);
  }

  if (subParts[0] === "manifest" && subParts[1]) {
    const editionId = normalizeEditionId(subParts[1]);
    if (!EDITIONS[editionId]) {
      return jsonResponse(404, { error: `Unknown edition "${editionId}"`, available: Object.keys(EDITIONS) }, req.method);
    }
    try {
      const manifest = await inspectIsoEdition(editionId);
      return jsonResponse(200, manifest, req.method, 3600);
    } catch (err) {
      return jsonResponse(502, { error: (err as Error).message }, req.method);
    }
  }

  // Fast immutable Edge-CDN Chunk route: /antix-iso-relay/chunk/<edition>/<start>-<end>
  if (subParts[0] === "chunk" && subParts[1] && subParts[2]) {
    const editionId = normalizeEditionId(subParts[1]);
    if (!EDITIONS[editionId]) {
      return jsonResponse(404, { error: `Unknown edition "${editionId}"` }, req.method);
    }
    const rangeToken = subParts[2].replace(/\.bin$/i, "");
    const cm = /^(\d+)-(\d+)$/.exec(rangeToken);
    if (!cm) {
      return jsonResponse(400, { error: `Invalid chunk range "${subParts[2]}"` }, req.method);
    }
    try {
      return await streamMirrorSlice(req, editionId, Number(cm[1]), Number(cm[2]), true);
    } catch (err) {
      return jsonResponse(502, { error: (err as Error).message }, req.method);
    }
  }

  if (subParts[0] === "debug-range" && subParts[1]) {
    const editionId = normalizeEditionId(subParts[1]);
    if (!EDITIONS[editionId]) {
      return jsonResponse(404, { error: `Unknown edition "${editionId}"`, available: Object.keys(EDITIONS) }, req.method);
    }
    const spec = extractRangeSpec(req, url) || "0-63";
    const m = /^(?:bytes=)?(\d+)-(\d+)$/i.exec(spec);
    if (!m) {
      return jsonResponse(400, { error: `Invalid range spec "${spec}"` }, req.method);
    }
    try {
      const pool = await resolveEditionPool(editionId);
      const start = Number(m[1]);
      const end = Math.min(pool.size - 1, Number(m[2]), start + MAX_CHUNK_BYTES - 1);
      const expected = end - start + 1;
      const { bytes, mirror } = await fetchRangeBytes(editionId, start, expected);
      const hdrsMagic = bytes.byteLength >= 0x206
        ? new TextDecoder("ascii").decode(bytes.subarray(0x202, 0x206))
        : null;
      return jsonResponse(200, {
        ok: bytes.byteLength === expected,
        version: 5,
        editionId,
        mirrorPoolCount: pool.mirrors.length,
        mirrorHost: new URL(mirror.url).host,
        isoSize: pool.size,
        requestedStart: start,
        requestedEnd: end,
        expectedBytes: expected,
        receivedBytes: bytes.byteLength,
        hdrsMagic,
      }, req.method);
    } catch (err) {
      return jsonResponse(502, { ok: false, error: (err as Error).message }, req.method);
    }
  }

  const rawTarget = (subParts[0] === "stream" || subParts[0] === "slice") && subParts[1]
    ? subParts[1]
    : (subParts[subParts.length - 1] || "");
  const editionId = normalizeEditionId(rawTarget);
  if (!EDITIONS[editionId]) {
    return jsonResponse(404, { error: `Unknown edition "${editionId}"`, available: Object.keys(EDITIONS) }, req.method);
  }

  let pool: MirrorPool;
  try {
    pool = await resolveEditionPool(editionId);
  } catch (err) {
    return jsonResponse(502, { error: (err as Error).message }, req.method);
  }

  const rangeSpec = extractRangeSpec(req, url);
  if (req.method === "HEAD" && !rangeSpec) {
    return new Response(null, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/octet-stream",
        "content-length": String(pool.size),
        "x-iso-size": String(pool.size),
        "accept-ranges": "bytes",
        "cache-control": "no-store, no-transform",
      },
    });
  }

  if (!rangeSpec) {
    return new Response(JSON.stringify({
      error: "Byte range required (`?range=start-end` or `/chunk/<edition>/<start>-<end>`).",
      isoSize: pool.size,
    }), {
      status: 416,
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/json; charset=utf-8",
        "content-range": `bytes */${pool.size}`,
        "cache-control": "no-store",
      },
    });
  }

  const match = /^(?:bytes=)?(\d+)-(\d*)$/i.exec(rangeSpec);
  if (!match) {
    return new Response(null, {
      status: 416,
      headers: { ...CORS_HEADERS, "content-range": `bytes */${pool.size}`, "cache-control": "no-store" },
    });
  }

  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : start + 1048575;
  return await streamMirrorSlice(req, editionId, start, requestedEnd, false);
});
