/**
 * ISO-9660 + Rock Ridge Boot Inspector & Parallel Direct-Kernel Extractor.
 *
 * Why this exists:
 * Official antiX Linux ISOs configure ISOLINUX with `UI gfxboot gfx-cpio` and
 * `timeout 3000` (300 seconds) stored near the end of the 0.7–2.4 GB image,
 * with default kernel parameters `quiet splasht disable=lxF`. Booting via
 * 16-bit El Torito ATAPI PIO into `gfxboot` causes a blank/black VESA screen,
 * blocks on a 5-minute bootloader menu, and transfers ~25–38 MB of kernel +
 * initramfs over thousands of tiny real-mode PIO interrupts.
 *
 * By reading ~12 KB of ISO-9660 volume/directory descriptors, we locate
 * `/antiX/vmlinuz` and `/antiX/initrd.gz` inside ANY antiX ISO (remote HTTP
 * byte-range stream or local File), download them in parallel 4 MiB chunks
 * (cached in IndexedDB for instant repeat boots), pre-warm the `/antiX/linuxfs`
 * SquashFS superblock + metadata tables, and boot Linux directly via v86_64's
 * `bzimage` + `initrd` loader — showing live kernel output in ~1 second.
 */

export const ISO_SECTOR_BYTES = 2048;
export const PVD_SECTOR = 16;
export const DIRECT_FETCH_SLICE_BYTES = 4 * 1024 * 1024; // 4 MiB immutable parallel slices (single HTTP/2 wave)
export const DIRECT_FETCH_CONCURRENCY = 8;               // Up to 32 MiB concurrent kernel+initrd download
export const MAX_DIRECT_KERNEL_BYTES = 32 * 1024 * 1024;
export const MAX_DIRECT_INITRD_BYTES = 96 * 1024 * 1024;

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const asciiDecoder = new TextDecoder("ascii");

/**
 * Strip ISO-9660 version suffix (`;1`) and trailing empty-extension dot.
 */
export function cleanIsoIdentifier(raw) {
    return String(raw || "").replace(/;\d+$/, "").replace(/\.$/, "");
}

/**
 * Ensure an ArrayBuffer's byteLength is a multiple of 4 bytes.
 * Required by v86_64's `load_kernel()`, which constructs `new Uint32Array(bzimage)`.
 */
export function alignBuffer4(buffer) {
    if (!(buffer instanceof ArrayBuffer)) {
        const bytes = buffer instanceof Uint8Array
            ? buffer
            : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        const alignedLen = (bytes.byteLength + 3) & ~3;
        const out = new Uint8Array(alignedLen);
        out.set(bytes);
        return out.buffer;
    }
    const rem = buffer.byteLength & 3;
    if (rem === 0) return buffer;
    const out = new Uint8Array((buffer.byteLength + 3) & ~3);
    out.set(new Uint8Array(buffer));
    return out.buffer;
}

/**
 * Parse a directory extent buffer into normalized ISO-9660 / Rock Ridge entries.
 */
export function parseIsoDirectory(buf) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const entries = [];
    let pos = 0;

    while (pos < buf.byteLength) {
        const recLen = buf[pos];
        if (recLen === 0) {
            const nextSector = (Math.floor(pos / ISO_SECTOR_BYTES) + 1) * ISO_SECTOR_BYTES;
            if (nextSector <= pos) break;
            pos = nextSector;
            continue;
        }
        if (recLen < 34 || pos + recLen > buf.byteLength) break;

        const lba = view.getUint32(pos + 2, true);
        const size = view.getUint32(pos + 10, true);
        const flags = buf[pos + 25];
        const nameLen = buf[pos + 32];
        if (pos + 33 + nameLen > pos + recLen) break;

        const nameBytes = buf.subarray(pos + 33, pos + 33 + nameLen);
        // Skip '.' (0x00) and '..' (0x01) self/parent directory entries
        if (nameLen === 1 && (nameBytes[0] === 0 || nameBytes[0] === 1)) {
            pos += recLen;
            continue;
        }

        let name = cleanIsoIdentifier(utf8Decoder.decode(nameBytes));

        // Parse Rock Ridge `NM` (Alternate Name) entries in System Use Area
        let suPos = pos + 33 + nameLen + (nameLen % 2 === 0 ? 1 : 0);
        let rrName = "";
        while (suPos + 4 <= pos + recLen) {
            const sig0 = buf[suPos];
            const sig1 = buf[suPos + 1];
            const suLen = buf[suPos + 2];
            if (suLen < 4 || suPos + suLen > pos + recLen) break;
            if (sig0 === 0x4e && sig1 === 0x4d && suLen > 5) {
                const nmFlags = buf[suPos + 4];
                if ((nmFlags & 0x06) === 0) {
                    rrName += utf8Decoder.decode(buf.subarray(suPos + 5, suPos + suLen));
                    if ((nmFlags & 0x01) === 0) break;
                }
            }
            suPos += suLen;
        }
        if (rrName) name = rrName;

        const isDir = (flags & 0x02) !== 0;
        const offset = lba * ISO_SECTOR_BYTES;
        const prev = entries[entries.length - 1];
        if (prev && prev.name === name && prev.offset + prev.size === offset) {
            // Merge contiguous ISO-9660 multi-extent records
            prev.size += size;
        } else {
            entries.push({ name, lba, offset, size, isDir });
        }

        pos += recLen;
    }

    return entries;
}

/**
 * Parse the x86 Linux `bzImage` setup header (`HdrS` magic at offset 0x202).
 */
export function parseBzImageHeader(headerBytes) {
    if (!headerBytes || headerBytes.byteLength < 0x264) return null;
    const view = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
    const bootFlag = view.getUint16(0x1fe, true);
    const magic = asciiDecoder.decode(headerBytes.subarray(0x202, 0x206));
    if (bootFlag !== 0xaa55 || magic !== "HdrS") return null;

    const protocol = view.getUint16(0x206, true);
    const loadflags = headerBytes[0x211];
    if (protocol < 0x0202 || (loadflags & 0x01) === 0) return null;

    const xloadflags = protocol >= 0x020c ? view.getUint16(0x236, true) : 0;
    const cmdlineMax = protocol >= 0x0206 ? view.getUint32(0x238, true) : 255;
    const initSize = protocol >= 0x020a ? view.getUint32(0x260, true) : 0;

    return {
        protocol,
        protocolHex: `0x${protocol.toString(16)}`,
        xloadflags,
        is64Bit: (xloadflags & 0x01) !== 0,
        cmdlineMax,
        initSize,
    };
}

/**
 * Create a uniform `{ size, readRange(offset, length, signal) }` adapter over
 * a v86 loadable buffer (`ChunkedStreamBuffer`, `ChunkedFileBuffer`, or `{ buffer }`).
 */
export function createRangeReaderFromMedia(media) {
    const rawBuf = media?.v86?.buffer;
    if (rawBuf instanceof ArrayBuffer) {
        return {
            size: rawBuf.byteLength,
            cacheIdentity: `inline|${rawBuf.byteLength}`,
            async readRange(offset, length) {
                if (offset < 0 || offset + length > rawBuf.byteLength) {
                    throw new Error("ISO read out of bounds.");
                }
                return new Uint8Array(rawBuf, offset, length);
            },
        };
    }

    const loadable = media?.streamBuffer || media?.v86;
    if (loadable && typeof loadable.get === "function" && typeof loadable.byteLength === "number") {
        // Fast direct slice path for local File-backed buffers
        if (loadable.file && typeof loadable.file.slice === "function") {
            const file = loadable.file;
            return {
                size: file.size,
                isLocalFile: true,
                cacheIdentity: `file|${file.name || "iso"}|${file.size}|${file.lastModified || 0}`,
                async readRange(offset, length, signal) {
                    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
                    const end = Math.min(file.size, offset + length);
                    if (offset < 0 || end <= offset) return new Uint8Array(0);
                    return new Uint8Array(await file.slice(offset, end).arrayBuffer());
                },
            };
        }

        // Direct HTTP Range reader when URL + fetchImpl are available on ChunkedStreamBuffer
        if (typeof loadable.url === "string" && typeof loadable.fetchRange === "function") {
            return {
                size: loadable.byteLength,
                cacheIdentity: `${loadable.url}|${loadable.byteLength}`,
                async readRange(offset, length, signal) {
                    return await loadable.fetchRange(offset, length, { signal });
                },
            };
        }

        // Generic v86 async buffer fallback (`loadable.get(offset, length, cb, { signal })`)
        return {
            size: loadable.byteLength,
            cacheIdentity: `buffer|${media?.resolvedUrl || media?.label || "iso"}|${loadable.byteLength}`,
            readRange(offset, length, signal) {
                return new Promise((resolve, reject) => {
                    if (signal?.aborted) {
                        reject(new DOMException("Aborted", "AbortError"));
                        return;
                    }
                    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
                    signal?.addEventListener?.("abort", onAbort, { once: true });
                    loadable.get(
                        offset,
                        length,
                        (data) => {
                            signal?.removeEventListener?.("abort", onAbort);
                            resolve(data);
                        },
                        { signal },
                    );
                });
            },
        };
    }

    return null;
}

function findEntry(entries, name) {
    const lower = name.toLowerCase();
    return entries.find((e) => e.name.toLowerCase() === lower) || null;
}

/**
 * Inspect an ISO-9660 image for antiX (or live Linux) direct-kernel boot files.
 * Reads only ~12 KB across 3 tiny range requests.
 */
export async function inspectIsoBootLayout(reader, { signal } = {}) {
    if (!reader || reader.size < (PVD_SECTOR + 1) * ISO_SECTOR_BYTES) {
        return { ok: false, reason: "Image is too small to contain an ISO-9660 volume." };
    }

    const pvdStart = PVD_SECTOR * ISO_SECTOR_BYTES;
    const vdBytes = await reader.readRange(pvdStart, Math.min(2 * ISO_SECTOR_BYTES, reader.size - pvdStart), signal);
    if (vdBytes.byteLength < ISO_SECTOR_BYTES) {
        return { ok: false, reason: "Truncated ISO-9660 descriptor." };
    }

    const magic = asciiDecoder.decode(vdBytes.subarray(1, 6));
    if (vdBytes[0] !== 1 || magic !== "CD001") {
        return { ok: false, reason: "Not an ISO-9660 image (missing CD001 descriptor)." };
    }

    const view = new DataView(vdBytes.buffer, vdBytes.byteOffset, vdBytes.byteLength);
    const volumeId = asciiDecoder.decode(vdBytes.subarray(40, 72)).trim();
    const rootLba = view.getUint32(156 + 2, true);
    const rootLen = Math.min(view.getUint32(156 + 10, true), 64 * 1024);
    if (!rootLba || !rootLen) {
        return { ok: false, reason: "ISO-9660 root directory record is empty." };
    }

    const rootDirBuf = await reader.readRange(rootLba * ISO_SECTOR_BYTES, rootLen, signal);
    const rootEntries = parseIsoDirectory(rootDirBuf);

    // Candidate live directories in priority order: /antiX (official antiX), /live (Debian), /casper, /boot
    const candidateDirs = [
        { dir: "antiX", flavor: "antix", kernels: ["vmlinuz", "vmlinuz1"], initrds: ["initrd.gz", "initrd.img"], squash: ["linuxfs"] },
        { dir: "live", flavor: "debian-live", kernels: ["vmlinuz", "vmlinuz1"], initrds: ["initrd.img", "initrd.gz", "initrd"], squash: ["filesystem.squashfs"] },
        { dir: "casper", flavor: "casper", kernels: ["vmlinuz"], initrds: ["initrd", "initrd.lz", "initrd.gz"], squash: ["filesystem.squashfs"] },
        { dir: "boot", flavor: "generic", kernels: ["vmlinuz", "vmlinuz-virt", "vmlinuz-lts"], initrds: ["initrd.gz", "initramfs-virt", "initramfs-lts"], squash: [] },
    ];

    for (const spec of candidateDirs) {
        const dirEntry = findEntry(rootEntries, spec.dir);
        if (!dirEntry?.isDir || !dirEntry.size) continue;

        const subBuf = await reader.readRange(dirEntry.offset, Math.min(dirEntry.size, 64 * 1024), signal);
        const subEntries = parseIsoDirectory(subBuf);

        const foundKernels = spec.kernels
            .map((k) => findEntry(subEntries, k))
            .filter((e) => e && !e.isDir && e.size > 1024 && e.size <= MAX_DIRECT_KERNEL_BYTES);
        if (!foundKernels.length) continue;

        const initrdEntry = spec.initrds
            .map((i) => findEntry(subEntries, i))
            .find((e) => e && !e.isDir && e.size > 0 && e.size <= MAX_DIRECT_INITRD_BYTES) || null;

        const squashEntry = spec.squash
            .map((s) => findEntry(subEntries, s))
            .find((e) => e && !e.isDir && e.size > 0) || null;

        const primaryKernel = foundKernels[0];
        const hdrBuf = await reader.readRange(primaryKernel.offset, Math.min(1024, primaryKernel.size), signal);
        const header = parseBzImageHeader(hdrBuf);
        if (!header) continue;

        const altKernel = foundKernels.length > 1 ? foundKernels[1] : null;

        return {
            ok: true,
            flavor: spec.flavor,
            volumeId,
            kernel: {
                path: `/${dirEntry.name}/${primaryKernel.name}`,
                offset: primaryKernel.offset,
                size: primaryKernel.size,
                header,
            },
            altKernel: altKernel
                ? {
                    path: `/${dirEntry.name}/${altKernel.name}`,
                    offset: altKernel.offset,
                    size: altKernel.size,
                }
                : null,
            initrd: initrdEntry
                ? {
                    path: `/${dirEntry.name}/${initrdEntry.name}`,
                    offset: initrdEntry.offset,
                    size: initrdEntry.size,
                }
                : null,
            squashfs: squashEntry
                ? {
                    path: `/${dirEntry.name}/${squashEntry.name}`,
                    offset: squashEntry.offset,
                    size: squashEntry.size,
                }
                : null,
        };
    }

    return { ok: false, reason: "No direct-bootable Linux bzImage found in ISO." };
}

/**
 * Download an ISO file extent (`[offset, offset + size)`) using parallel slices
 * and optional IndexedDB caching (`IsoBlockCache`).
 */
export async function readExtentParallel(reader, extent, {
    diskCache,
    persistCache = true,
    onProgress,
    onCacheHit,
    signal,
} = {}) {
    const { offset, size } = extent;
    const cacheKey = `directboot:v1|${reader.cacheIdentity}|${offset}|${size}`;

    if (persistCache && diskCache && !reader.isLocalFile) {
        const cached = await diskCache.get(cacheKey);
        if (cached && cached.byteLength === size) {
            onCacheHit?.();
            onProgress?.(size, size);
            return cached;
        }
    }

    if (reader.isLocalFile || size <= DIRECT_FETCH_SLICE_BYTES) {
        const bytes = await reader.readRange(offset, size, signal);
        if (bytes.byteLength !== size) {
            throw new Error(`Incomplete boot asset read (${bytes.byteLength} / ${size} B).`);
        }
        onProgress?.(size, size);
        if (persistCache && diskCache && !reader.isLocalFile) {
            diskCache.put(cacheKey, bytes).catch(() => {});
        }
        return bytes;
    }

    const totalSlices = Math.ceil(size / DIRECT_FETCH_SLICE_BYTES);
    const out = new Uint8Array(size);
    let completedBytes = 0;
    let cursor = 0;

    const worker = async () => {
        while (cursor < totalSlices) {
            if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
            const idx = cursor++;
            const sliceStart = idx * DIRECT_FETCH_SLICE_BYTES;
            const sliceLen = Math.min(DIRECT_FETCH_SLICE_BYTES, size - sliceStart);
            const part = await reader.readRange(offset + sliceStart, sliceLen, signal);
            if (part.byteLength !== sliceLen) {
                throw new Error(`Incomplete slice ${idx} (${part.byteLength} / ${sliceLen} B).`);
            }
            out.set(part, sliceStart);
            completedBytes += sliceLen;
            onProgress?.(completedBytes, size);
        }
    };

    const workers = Array.from(
        { length: Math.min(DIRECT_FETCH_CONCURRENCY, totalSlices) },
        () => worker(),
    );
    await Promise.all(workers);

    if (persistCache && diskCache && !reader.isLocalFile) {
        diskCache.put(cacheKey, out).catch(() => {});
    }

    return out;
}

/**
 * Load both `bzimage` and `initrd` for direct v86_64 kernel boot, reporting
 * unified byte progress across both files.
 */
export async function loadDirectKernelAssets(layout, reader, {
    kernelChoice = "default",
    diskCache,
    persistCache = true,
    onProgress,
    signal,
} = {}) {
    const kernelExtent = (kernelChoice === "modern" && layout.altKernel)
        ? layout.altKernel
        : layout.kernel;
    const initrdExtent = layout.initrd;

    const totalBytes = kernelExtent.size + (initrdExtent?.size || 0);
    let kernelLoaded = 0;
    let initrdLoaded = 0;
    const report = () => onProgress?.(kernelLoaded + initrdLoaded, totalBytes);

    let cacheHits = 0;
    const expectedParts = initrdExtent ? 2 : 1;

    const [kernelBytes, initrdBytes] = await Promise.all([
        readExtentParallel(reader, kernelExtent, {
            diskCache,
            persistCache,
            signal,
            onCacheHit: () => { cacheHits++; },
            onProgress: (loaded) => { kernelLoaded = loaded; report(); },
        }),
        initrdExtent
            ? readExtentParallel(reader, initrdExtent, {
                diskCache,
                persistCache,
                signal,
                onCacheHit: () => { cacheHits++; },
                onProgress: (loaded) => { initrdLoaded = loaded; report(); },
            })
            : Promise.resolve(null),
    ]);

    // If alternate kernel was chosen, parse its header too for accurate 64-bit metadata
    const header = kernelExtent === layout.kernel && layout.kernel.header
        ? layout.kernel.header
        : (parseBzImageHeader(kernelBytes) || layout.kernel.header);

    return {
        bzimage: alignBuffer4(kernelBytes),
        initrd: initrdBytes
            ? (initrdBytes.byteOffset === 0 && initrdBytes.byteLength === initrdBytes.buffer.byteLength
                ? initrdBytes.buffer
                : initrdBytes.slice().buffer)
            : null,
        header,
        kernel: { ...kernelExtent, header },
        initrdMeta: initrdExtent || null,
        kernelPath: kernelExtent.path,
        initrdPath: initrdExtent?.path || null,
        totalBytes,
        fromCache: cacheHits === expectedParts,
    };
}

/**
 * Compute hot byte regions on an antiX ISO that should be prefetched into
 * `ChunkedStreamBuffer`'s RAM cache while the kernel decompresses:
 *   1. ISO-9660 volume & root/antiX directory descriptors (0 .. 1 MiB)
 *   2. SquashFS superblock + initial compressed root blocks (offset .. +8 MiB)
 *   3. SquashFS tail inode/directory/fragment lookup tables (end - 4 MiB .. end)
 */
export function computeSquashfsWarmRegions(layout, isoSize) {
    const regions = [{ offset: 0, length: Math.min(isoSize, 1024 * 1024) }];
    const sq = layout?.squashfs;
    if (sq && sq.size > 0 && sq.offset + sq.size <= isoSize) {
        const headBytes = Math.min(8 * 1024 * 1024, sq.size > 4 * 1024 * 1024 ? Math.floor(sq.size / 2) : sq.size);
        regions.push({ offset: sq.offset, length: headBytes });
        if (sq.size > 4 * 1024 * 1024) {
            const tailBytes = Math.min(4 * 1024 * 1024, sq.size - headBytes);
            regions.push({ offset: sq.offset + sq.size - tailBytes, length: tailBytes });
        }
    }
    return regions;
}

const HYPERVISOR_FASTBOOT_FLAGS = [
    ["lpj=", "lpj=2000000"],
    ["tsc=", "tsc=reliable"],
    ["clocksource=", "clocksource=tsc"],
    ["8250.nr_uarts=", "8250.nr_uarts=1"],
    ["raid=", "raid=noautodetect"],
    ["random.trust_cpu=", "random.trust_cpu=on"],
    ["nowatchdog", "nowatchdog"],
    ["nmi_watchdog=", "nmi_watchdog=0"],
    ["noresume", "noresume"],
];

/**
 * Construct an antiX kernel command line optimized for v86_64 emulation speed
 * and immediate visible console + serial output.
 */
export function buildAntiXCmdline({
    flavor = "antix",
    presetCmdline = "",
    extraCmdline = "",
    netEnabled = false,
    netDisabled = undefined,
} = {}) {
    const hasNet = netDisabled !== undefined ? !netDisabled : Boolean(netEnabled);
    const parts = [];

    if (flavor === "debian-live") {
        parts.push("boot=live components");
    } else if (flavor === "casper") {
        parts.push("boot=casper");
    } else if (flavor === "antix") {
        // Point antiX live-initrd directly at CD-ROM (/dev/sr0) without scanning USB/FDD
        parts.push("from=cd");
    }

    let preset = String(presetCmdline || "").trim();
    if (flavor === "antix") {
        if (!preset) {
            preset = "disable=lxv deskdelay=0 nocheckfs noautomount live_swap=off fstab=off";
        }
        // When guest networking is disabled, add 'm' (mean) to `disable=` so init
        // does not stall waiting on DHCP / connman / avahi during startup.
        if (!hasNet) {
            preset = preset.replace(/\bdisable=([A-Za-z]+)/, (full, flags) =>
                flags.includes("m") || flags.includes("M") ? full : `disable=${flags}m`,
            );
        }
    }

    if (preset) parts.push(preset);

    // Safe x86 hypervisor fast-boot flags: skip BogoMIPS delay calibration, extra UART/MD-RAID
    // probes, and hardware watchdogs inside single-core WebAssembly.
    const existingArgs = `${preset} ${extraCmdline}`;
    for (const [token, flag] of HYPERVISOR_FASTBOOT_FLAGS) {
        if (!existingArgs.includes(token)) {
            parts.push(flag);
        }
    }

    // Disable KPTI/Spectre CR3 page-table switches & retpolines — huge TLB/JIT win in v86_64.
    if (!/\bmitigations=/.test(preset) && !/\bmitigations=/.test(extraCmdline)) {
        parts.push("mitigations=off");
    }

    if (!/\bloglevel=/.test(preset) && !/\bloglevel=/.test(extraCmdline) && !/\bquiet\b/.test(extraCmdline)) {
        parts.push("loglevel=4");
    }

    const extra = String(extraCmdline || "").trim();
    if (extra) parts.push(extra);

    // Always place `console=tty0` LAST so `/dev/console` stays attached to the primary
    // VGA display while `ttyS0` mirrors all kernel printk messages to the serial log.
    const joined = parts.join(" ");
    if (!/\bconsole=/.test(joined)) {
        parts.push("console=ttyS0,115200 console=tty0");
    }

    return parts.join(" ").replace(/\s+/g, " ").trim();
}
