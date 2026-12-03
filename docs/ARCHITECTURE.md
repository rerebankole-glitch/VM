# Architecture

antiX WebVM is a zero-dependency ES-module browser application built around an upgraded **v86_64** WebAssembly emulation core and a custom block-storage pipeline tailored for **antiX Linux**.

---

## Module Layout

| File | Responsibility |
| --- | --- |
| `index.html` | Minimalist 3-row viewport shell (`topbar`, `#viewport` + `#screen_container`, `statusbar`, and `#settings-drawer`) with `<link rel="preload">` for `v86.wasm`. |
| `app/styles.css` | Matte obsidian/zinc visual system, responsive viewport layout, and fullscreen canvas scaling. |
| `app/catalog.js` | Curated 32-bit (`i386`) and 64-bit (`x86_64`) antiX 23.2 & 26.1 profiles plus documented antiX live-boot cheatcode presets. |
| `app/storage.js` | `ChunkedStreamBuffer` (512 KB HTTP 206 read-ahead + LRU + IndexedDB block cache), `ChunkedFileBuffer` (1 MB local file slicer), and `SparseDiskBuffer` (64 KB sparse IndexedDB-backed LBA48 SSD up to 32 GB). |
| `app/sources.js` | CORS + HTTP 206 range verification, automatic relay/mirror stream resolution, and loadable disk construction. |
| `app/engine.js` | `VmEngine` lifecycle wrapper, `supportsWasmMem64()`, automatic routing between `v86.wasm` and `v86-mem64.wasm` (up to 8 GB RAM), streaming `WebAssembly.Module` cache, CPU ECO mode, and host/guest input isolation. |
| `app/input.js` | `ScreenInput` explicit click-to-capture keyboard & pointer-lock controller (`Ctrl+Alt+G`, `Ctrl+Alt+F`, `Ctrl+Alt+Del`). |
| `app/sessions.js` | IndexedDB VM state snapshot store (up to 512 MB per snapshot) plus `.bin` file export/import. |
| `tools/serve.mjs` | Zero-dependency static HTTP server (`0.0.0.0:8080`) with byte-range support and `application/wasm` streaming headers. |
| `tools/image-relay.mjs` | Diskless multi-mirror HTTP `206` byte-range relay (`/api/images/<edition>.iso`). |

---

## Key Performance Optimizations

1. **x86-64 JIT & WebAssembly Memory64 (`v86-mem64.wasm`)**
   - Guest RAM configurations up to `3072 MB` run against `assets/v86/v86.wasm`.
   - Configurations of `4096 MB`, `6144 MB`, and `8192 MB` automatically switch to `assets/v86/v86-mem64.wasm` when `supportsWasmMem64()` detects WebAssembly multi-memory + 64-bit addressing.
   - Browser builds compile WASM via `WebAssembly.compileStreaming` and cache the compiled `WebAssembly.Module` in memory for instant warm restarts.
2. **512 KB Aligned Read-Ahead ISO Streaming**
   - Default byte-per-sector XHR reads in browser emulators issue thousands of tiny uncached HTTP requests during SquashFS boot.
   - `ChunkedStreamBuffer` coalesces sector reads into aligned **512 KB chunks**, deduplicates concurrent requests, prefetches up to **3 sequential chunks ahead**, serves hot reads synchronously via `get_from_cache()`, and optionally persists chunks in IndexedDB (`antix-iso-cache-v1`).
3. **Zero-Allocation Persistent Sparse SSD (`hda`)**
   - `SparseDiskBuffer` exposes an LBA48 IDE drive up to **32 GB** divided into **64 KB sparse blocks**.
   - Unwritten or zero-filled blocks allocate **0 bytes** in RAM and IndexedDB; written blocks commit synchronously in RAM and flush in debounced batches to IndexedDB (`antix-virtual-ssd-v1`).
4. **Boot Latency Tuning**
   - Empty floppy drives are explicitly disabled (`fdc: { fda: { drive_type: 0 }, fdb: { drive_type: 0 } }`) so the Linux kernel skips `fd0` probing timeouts.
   - `acpi: true` and `fastboot: true` are enabled by default for fast SeaBIOS initialization and x86_64 I/O APIC routing.
