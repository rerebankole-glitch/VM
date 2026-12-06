# Standalone HTML and browser performance

Build `WebVM-Standalone.html` from the repository with `npm run build:standalone`.
Open the file directly in Chrome on a Chromebook; it needs no Linux environment,
server, internet or ISO download. Choose a **32-bit x86** ISO and press Boot ISO.
The file embeds v86, both WASM cores, the BIOS ROMs and their licenses. Guest internet
is off, and work is temporary. The full site has additional features such as networking
and snapshots; this standalone file is a lightweight performance tester, not a replacement.

The tester uses the **same existing v86 core** as the website. It enables its JIT and
fast BIOS boot, and reads the selected ISO on demand rather than first loading an entire
multi-GB ISO into memory. Those settings were already the site's defaults: this is not
a new CPU engine or a measured speed increase over the default site. On-demand reads
can avoid a large initial load and memory pressure but can also add I/O latency. The
MIPS counter measures approximate emulated instructions per second; it is not a measure
of UI smoothness, native CPU speed or boot time, and it may drop near zero when idle.

## What research supports

* [v86 upstream](https://github.com/copy/v86) says it translates x86 machine code to
  WebAssembly at runtime and lacks 64-bit guest mode and multicore. It cannot turn a
  Chromebook into a hardware-virtualized i7. 64-bit antiX ISOs do not boot here.
* [Chrome's performance guidance](https://support.google.com/chrome/answer/12929150?hl=en)
  says Energy Saver can reduce image capture rate and background activity; Memory Saver
  may deactivate inactive tabs. Keep the VM tab foreground, close unneeded apps and tabs,
  and consider plugging in. Don't depend on a background tab to keep unsaved work.
* An [experimental v86 fork's optimization PR](https://github.com/portlandhodl/v86_64/pull/44)
  reports 21–46% improvements in its own benchmark. These are fork-specific measurements,
  not measured antiX boot times or results for this launcher. That fork is not integrated
  here; changing CPU cores requires compatibility, safety and real-guest testing.

No reliable percentage improvement for your Chromebook is known. To compare, run the
same 32-bit ISO and guest RAM on the same machine, keep Chrome foreground and plugged in,
measure time from Boot to a usable desktop, and repeat a few times. Record whether the
ISO was warm in the host cache and the MIPS while doing the same guest task. High MIPS
alone does not prove faster boot or a smoother desktop. Try 512 MB first; excessive guest
RAM can put pressure on the host. A lightweight desktop and low guest resolution can help.

Tested in headless Chromium using a local Linux ISO via `file://`; no antiX image or
Chromebook-specific hardware was available. To rerun the optional test, install
`playwright-core`, set `CHROMIUM_EXECUTABLE_PATH`, build the standalone file and run
`npm run test:standalone-browser`. Normal `npm test` checks the generated bundle without
requiring Chromium.

## Dashboard ISO read-ahead

The separate `AntiX-VM-Improved.html` dashboard now offers a bounded 16 MiB
read-ahead cache, enabled by default for local CD-ROM images and configurable in the
hardware wizard. It loads 128 KiB chunks on demand, shares concurrent reads, and evicts
least recently used chunks. This is additional **host** memory, not guest RAM. The
performance panel displays chunk hits, reads and resident cache size. The original file
is never uploaded or altered. The cache applies to CD-ROMs only; writable HDD behavior
is unchanged. Repeated or adjacent reads may benefit, while random reads can be slower
or use extra memory. Turning it off is useful for A/B testing. Warm OS/browser caches,
file system and hardware affect results.

A [v86 issue](https://github.com/copy/v86/issues/710) shows that larger chunks helped a
particular **network-streamed SerenityOS** workload; its reported timings do not apply
to local antiX ISOs or establish a speedup here. The cache has been tested with a small
Linux ISO and synthetic cross-chunk, overlay and eviction checks, not antiX itself.

v86 exposes an emulated VGA/SVGA display, not a hardware-accelerated 3D GPU. A genuine
GPU bridge needs guest drivers and substantial device implementation; a browser GPU
indicator or a bigger video-RAM setting alone would not add one. The upstream
[GPU-paravirtualization discussion](https://github.com/copy/v86/issues/120) explains
the required direction. The dashboard reports this limitation rather than presenting
a nonfunctional GPU switch. The unrelated Cloudflare analytics tag from the supplied
file was removed; guest networking is still off unless the user enables it.

For a limited sanity check, `node tools/dashboard-benchmark.mjs` (with Chromium and
playwright-core installed as above) performs 1,000 repeated 2 KiB reads in a single
128 KiB region of a synthetic in-memory `File`. One headless Chromium run in this
sandbox took 255 ms uncached and 5 ms with the cache (1,000 small reads versus one
chunk read); this is an intentionally cache-friendly microbenchmark, not a Linux boot,
real storage or a Chromebook measurement. It cannot predict antiX speed or FPS.

## CPU and memory investigation (December 2026)

The full dashboard retains the JavaScript and WASM embedded in the user’s original
HTML. Their hashes differ from both `assets/v86` and the separate v86_64 artifacts in
the repository root; their exact upstream revision is unknown. The current v86_64 release source includes
[32-bit JIT direct block chaining](https://github.com/portlandhodl/v86_64/pull/44),
which the authors report as +46% on a particular synthetic workload. That is not an
antiX or Chromebook measurement. Its JS and WASM must be used as a matched pair, and
saved states may be incompatible. The matched release binaries could not be downloaded
in this environment, so that change is **not** included; the original core remains.
An older root JS/WASM pair was tried only in a temporary copy; a small real-mode CPU
loop did not show a convincing benefit and cannot predict Linux performance. No core
upgrade was justified by that experiment.

A [different fork's JIT threshold change](https://github.com/jkroepke/tabernetes/pull/49)
reports faster startup for particular workloads, with extra host compilation CPU; it is
not tested on antiX here. [Extended memory in v86_64](https://github.com/portlandhodl/v86_64/pull/7)
requires a different WASM build, browser support, enough real host memory and a guest
kernel that can use it. It does not create physical RAM or make CPU instructions faster.

The dashboard now allows up to 1,536 MB on a browser reporting 4 GB of device memory,
compared with 1,024 MB before, and up to 2,032 MB on larger reports, below the embedded
core's just-under-2-GiB cap. `navigator.deviceMemory` is rounded and often capped, not
available memory; when missing we assume 4 GB. Start at 512 MB, close other tabs, and
increase only if the guest needs it. More can harm performance or crash the tab. A blank
virtual hard disk is allocated in host memory *in addition* to guest RAM and disappears
on reload unless exported. Guest disk storage is not the same as guest RAM.

The log viewer is now capped at 500 DOM entries, matching its 500-entry history; serial
output retains only the newest 256 KiB of text. These bounds prevent indefinite host
memory growth from chatty guests and can reduce dashboard overhead over long sessions;
they do not change the emulated CPU or guarantee faster antiX execution. Copy logs or
save output in the guest if older output matters. These bounds and a small Linux boot,
pause, sleep, wake and power-off were tested in headless Chromium, not on antiX 26 or a
Chromebook.

## Fullscreen and the N150

The VM controls button is now at the top right rather than covering the guest's
bottom taskbar. Fullscreen changes trigger a refit, and fitting uses the screen
canvas's CSS dimensions rather than assuming its backing pixels have the same size.
All fit modes, including the former "fill" option, now contain the entire guest
screen instead of cropping edges; stretch also keeps all edges visible but distorts
shapes. If antiX has its own hidden or auto-hiding panel, adjust that inside antiX.
The VM's control panel can still temporarily cover part of the guest while open.
New machines default to fewer dashboard effects; that saves UI work, not emulated
CPU instructions. A browser test checks several aspect ratios, all scaling modes and
actual fullscreen entry/exit using Chromium; no antiX desktop or Chromebook was tested.

The N150's CPU already runs the browser's WebAssembly emulator. It does not directly
execute the guest as a hardware-accelerated VM: v86 emulates one x86 CPU and browser
JavaScript cannot turn on KVM or expose all four cores to this guest. An installed
hypervisor with hardware virtualization is a different approach, outside this HTML file.
On Chromebook Linux, availability of nested KVM varies by device and configuration;
check `ls -l /dev/kvm` inside its Linux terminal. The presence of the device alone
does not prove you have permission or that acceleration works. If KVM isn't usable,
QEMU software emulation can be slow too. The existing separate Chromebook QEMU
launcher does not accelerate or replace this dashboard and is not an automatic fix.

For this browser VM: keep the tab visible, connect power, close other tabs, choose a
lightweight antiX desktop and a lower guest resolution, start with 512–1024 MB guest
RAM, and avoid a large RAM-backed blank disk unless necessary. Compare ISO read-ahead
on and off. These are experiments, not guaranteed fixes for the emulator's speed.
