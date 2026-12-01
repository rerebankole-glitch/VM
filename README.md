# antiX WebVM & ApexOS 64 (`v86_64` Overdrive)

A high-performance browser virtual machine workstation for **antiX Linux** (32-bit & 64-bit) and **ApexOS 64** (a custom bare-metal x86_64 operating system built from scratch) — powered by the **v86_64** WebAssembly JIT engine, **1-click Saved VM Auto-Resume**, **Direct Kernel Turbo Boot**, **up to 16 GB guest RAM (`WebAssembly Memory64`)**, **256 MB Bochs VBE SVGA VRAM**, **VirtIO-9P host file sharing**, and **persistent sparse virtual SSD storage** up to **64 GB**.

---

## Highlights

- **Save Your antiX VM & Load Right Back In (`app/sessions.js`)**
  - Click **Save VM** in the top bar (or simply **Pause** / **Power Off** with Auto-Save enabled) to compress and store your running machine state into browser IndexedDB via streaming `gzip` (`autosave:<editionId>`).
  - Next time you open the website, the primary **Start** button automatically switches to **Start Saved antiX VM** (or **Auto-Start on Visit** if toggled on), waking straight into your exact desktop, open windows, RAM state, and `/dev/sda` SSD in ~1 second.
- **Pushed to `v86_64` Architectural Hardware Ceilings (`app/engine.js`)**
  - **Guest RAM:** Up to **16,384 MB (16 GB)** via WebAssembly Memory64 (`assets/v86/v86-mem64.wasm`), with E820 high memory mapped above `0x100000000` (`4 GiB`). Profiles up to `3,072 MB` (`3 GB`) support full live VM snapshots.
  - **SVGA GPU & VRAM:** Up to **256 MB Bochs VBE SVGA VRAM** (`PCI 1234:1111` Linear Framebuffer @ `0xE0000000`, resolutions up to `2560×1600×32bpp`), smooth bilinear or crisp nearest-neighbor scaling, 1-click PNG screenshots, and optional WebGPU **VirtIO-GPU 2D** (`1AF4:1050`).
  - **CPU & Paravirt Accelerators:** Dynamic x86/x86_64 → WebAssembly JIT with SSE4.2, configurable CPUID leaf ceiling (`0x02` Legacy NT .. `0x16` Skylake), **VirtIO-Balloon** (`1AF4:1045`), **VirtIO-9P2000.L** live host↔guest file sharing (`1AF4:1049`), **VirtIO-Net** (`9000` MTU jumbo frames), and **SoundBlaster 16 + PIT** WebAudio synthesis.
  - **Persistent Sparse SSD:** Up to **64 GB** LBA48 virtual SSD (`SparseDiskBuffer`) backed by 64 KB sparse blocks in IndexedDB (zero memory or disk used for unwritten blocks).
- **Custom Bare-Metal 64-Bit Operating System: `ApexOS 64` (`tools/apex-os/`)**
  - Built from freestanding 16→32→64-bit x86_64 assembly (`boot.S`, `entry64.S`) and C (`kernel.c`) into a **62 KB** Linux-protocol `bzImage` (`assets/apex-os/apex-os.bin`).
  - Maps **20 GiB** of physical address space with 2 MiB Huge Pages, sets up a 64-bit IDT + remapped 8259A PIC + 60 Hz PIT interrupt loop (`sti; hlt`), drives a **1024×640×32bpp** double-buffered Bochs VBE desktop with **4 real-time GPU engines** (`F1`–`F5`), enumerates E820 RAM (including `>4 GiB` `mem64`) and PCI Bus 0 hardware, runs 64-bit CPU/RAM/VRAM benchmarks, and reads/writes persistent notes to the Virtual SSD (`ApexFS` @ `LBA 2048`).
- **Zero-Expiration Free Edge-CDN Chunk Accelerator & Direct Kernel Turbo Boot (`tools/supabase-iso-relay.ts` v5, `app/iso9660.js`, `app/storage.js`)**
  - Streams `/antiX/vmlinuz` and `/antiX/initrd.gz` over **8×4 MiB parallel immutable Edge-CDN chunks** (`/antix-iso-relay/chunk/<edition>/<start>-<end>`) with **CORS-simple `GET` requests (zero `OPTIONS` preflight round-trips)**, **1-year Cloudflare Global CDN + Browser Disk Cache (`Cache-Control: public, max-age=31536000, immutable`)**, and **multi-mirror round-robin striping** across Princeton, UMD, and IRCAM/UFPR mirrors — 100% free forever with zero storage quota and zero expiration.
  - Background **Idle Pre-Warm Engine** pre-compiles `v86.wasm`, pre-fetches SeaBIOS/VGABIOS, and pre-stages the active edition's kernel + initramfs into IndexedDB before you even click **Boot**, while pre-warming **12 MiB** of hot SquashFS superblock + inode/fragment tables and injecting safe x86 hypervisor fast-boot flags (`lpj=2000000 tsc=reliable clocksource=tsc 8250.nr_uarts=1 raid=noautodetect mitigations=off fstab=off`).
- **Smart `<= 4 KB` Sync WASM JIT Keeper & Zero-Delay `MessageChannel` Scheduler (`app/engine.js`)**
  - Keeps hot `<= 4,096 B` x86/x86_64 basic blocks compiling synchronously in ~20 µs via `new WebAssembly.Module` even after larger `> 4 KB` blocks route to async `WebAssembly.instantiate`, paired with a zero-delay `MessageChannel` CPU tick loop and batched serial telemetry.
- **Built-In OS Compatibility Matrix**
  - Click **OS Guide** in the top bar for a complete breakdown of every operating system family `v86_64` can boot (Linux i386/x86_64, custom microkernels, BSDs, Plan 9, FreeDOS, Windows 3.1–XP) and its exact architectural limits.

---

## Quick Start

```bash
npm start
```

Open `http://localhost:8080`:
- Click **Boot antiX Linux** (or **Start Saved antiX VM** once saved), or switch to the **ApexOS 64 (Custom x86_64 OS)** tab to boot our bare-metal 64-bit OS in ~1.1s.
- Rebuild `ApexOS 64` from source anytime with:
  ```bash
  npm run build:apex
  ```

---

## Running Tests

```bash
npm test
```

Runs all 13 Node test suites (**44/44** tests), covering Direct Kernel Turbo Boot, strict browser WebIDL E2E boot + gzip snapshot save + 1-click Start resume, `v86-mem64.wasm` high-memory execution, and a 2-boot `ApexOS 64` bare-metal E2E verification (`4 GB mem64` + `256 MB SVGA VRAM` + `>4 GiB memtest` + persistent `ApexFS` SSD).
