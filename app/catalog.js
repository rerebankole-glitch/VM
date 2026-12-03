/**
 * OS Catalog, Hardware Architectural Ceilings & Compatibility Matrix for WebVM (v86_64).
 *
 * Includes:
 * 1. Dedicated antiX Linux 32-bit & 64-bit live editions with Direct Kernel Turbo Boot
 * 2. ApexOS 64 — our custom bare-metal 64-bit x86_64 operating system built from scratch
 * 3. Full v86_64 OS Compatibility Matrix & Hardware Ceiling reference
 */

export const EDGE_RELAY_BASE = "https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/antix-iso-relay";

export const DEFAULT_EDITION_ID = "antix-23.2-386-base";

export const CATALOG = [
    {
        id: "fusion-os-hybrid",
        kind: "fusion-os",
        name: "FusionOS (Win + Mac + Linux)",
        edition: "Hybrid OS · <0.2s",
        version: "1.0 (Win11 + macOS + Linux)",
        arch: "x86_64",
        desktop: "Aqua Menu + Win11 Snap + Dock",
        init: "Hybrid Cloud Linux + Compositor",
        recommended: true,
        summary: "Custom hybrid operating system combining macOS Top Menu Bar & Glass Dock, Windows 11 Start Menu & Aero Window Snapping, and real x86_64 Linux Terminal + Code Studio + Supabase Save Vault.",
        sizeBytes: 131_072,
        device: "hybrid",
        ramMB: 4096,
        vgaMB: 256,
        diskGB: 16,
        nicType: "virtio",
        acpi: true,
        virtioGpu: false,
        credentials: "owner (Private Vault)",
        bootHint: null,
        streamUrls: [],
        relayMirrors: [],
        links: [],
        notes: [
            "Combines Windows 11 Start + Snap, macOS Menu Bar + Dock + Traffic Lights, and real Linux x86_64 Bash execution.",
        ],
    },
    {
        id: "antix-23.2-386-base",
        kind: "antix",
        name: "antiX 23.2 Base Desktop",
        edition: "Base · 32-bit",
        version: "23.2 (i386)",
        arch: "i386",
        desktop: "IceWM / Fluxbox / JWM",
        init: "SysVinit",
        recommended: true,
        summary: "Recommended graphical desktop: full IceWM, Fluxbox, JWM & zzzFM desktop in a leaner 1.16 GB image with Direct Kernel Turbo Boot & 1-click VM Save/Resume.",
        sizeBytes: 1_245_708_288,
        device: "cdrom",
        ramMB: 2048,
        vgaMB: 64,
        diskGB: 8,
        nicType: "ne2k",
        acpi: true,
        virtioGpu: false,
        credentials: "demo / demo · root / root",
        bootHint: {
            ok: true,
            flavor: "antix",
            volumeId: "antiX-Live",
            kernel: {
                path: "/antiX/vmlinuz",
                offset: 1_209_145_344,
                size: 5_935_488,
                header: { protocol: 0x20f, protocolHex: "0x20f", xloadflags: 4, is64Bit: false, cmdlineMax: 2047 },
            },
            altKernel: null,
            initrd: { path: "/antiX/initrd.gz", offset: 9_848_832, size: 18_066_983 },
            squashfs: { path: "/antiX/linuxfs", offset: 27_918_336, size: 1_181_220_864 },
        },
        streamUrls: [
            `${EDGE_RELAY_BASE}/stream/antix-23.2-386-base`,
            `${EDGE_RELAY_BASE}/slice/antix-23.2-386-base`,
        ],
        relayMirrors: [
            "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
            "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
            "https://mirrors.ircam.fr/pub/mx/isos/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
            "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_386-base.iso/download",
        ],
        links: [
            {
                label: "Direct HTTPS mirror (Princeton)",
                url: "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-base.iso",
                kind: "direct",
            },
            {
                label: "SourceForge download",
                url: "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_386-base.iso/download",
                kind: "page",
            },
        ],
        notes: [
            "Direct Kernel Turbo Boot skips ISOLINUX/gfxboot and streams `/antiX/vmlinuz` + `initrd.gz` (22.9 MiB) straight into RAM.",
            "Default live login: `demo` / `demo` and `root` / `root`.",
        ],
    },
    {
        id: "antix-26.1-386-core",
        kind: "antix",
        name: "antiX 26.1 Core",
        edition: "Core CLI · 32-bit",
        version: "26.1 (i386)",
        arch: "i386",
        desktop: "Console (runit)",
        init: "runit / multi-init",
        recommended: false,
        summary: "Fastest-booting Linux edition: 642 MiB Debian Trixie-based antiX 26.1 CLI live environment without X11 overhead — boots straight to a live shell.",
        sizeBytes: 673_185_792,
        sha256: "5e07ed85acba1d2c33a7e41b089e80ce203eeb11d81af8c830e64e2e058ead7e",
        device: "cdrom",
        ramMB: 1024,
        vgaMB: 32,
        diskGB: 4,
        nicType: "ne2k",
        acpi: true,
        virtioGpu: false,
        credentials: "demo / demo · root / root",
        bootHint: {
            ok: true,
            flavor: "antix",
            volumeId: "antiX-Live",
            kernel: {
                path: "/antiX/vmlinuz",
                offset: 635_928_576,
                size: 5_992_800,
                header: { protocol: 0x20f, protocolHex: "0x20f", xloadflags: 4, is64Bit: false, cmdlineMax: 2047 },
            },
            altKernel: null,
            initrd: { path: "/antiX/initrd.gz", offset: 9_076_736, size: 26_046_374 },
            squashfs: { path: "/antiX/linuxfs", offset: 35_125_248, size: 600_797_184 },
        },
        streamUrls: [
            `${EDGE_RELAY_BASE}/stream/antix-26.1-386-core`,
            `${EDGE_RELAY_BASE}/slice/antix-26.1-386-core`,
        ],
        relayMirrors: [
            "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
            "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
            "https://mxlinux.c3sl.ufpr.br/mx-linux/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
            "https://sourceforge.net/projects/antix-linux/files/Final/antiX-26.1/antiX-26.1_386-core.iso/download",
        ],
        links: [
            {
                label: "Direct HTTPS mirror (Princeton)",
                url: "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_386-core.iso",
                kind: "direct",
            },
            {
                label: "Official antiX 26.1 folder",
                url: "https://sourceforge.net/projects/antix-linux/files/Final/antiX-26.1/",
                kind: "page",
            },
        ],
        notes: [
            "Boots rapidly into a live runit console (`root` / `root`, `demo` / `demo`).",
            "SHA-256: 5e07ed85acba1d2c33a7e41b089e80ce203eeb11d81af8c830e64e2e058ead7e",
        ],
    },
    {
        id: "antix-23.2-386",
        kind: "antix",
        name: "antiX 23.2 Full Desktop",
        edition: "Full · 32-bit",
        version: "23.2 (i386)",
        arch: "i386",
        desktop: "IceWM / Fluxbox / JWM",
        init: "SysVinit",
        recommended: false,
        summary: "Complete 32-bit antiX desktop suite including Firefox ESR, LibreOffice, and full antiX utilities with Direct Kernel Turbo Boot.",
        sizeBytes: 1_817_182_208,
        device: "cdrom",
        ramMB: 2048,
        vgaMB: 64,
        diskGB: 8,
        nicType: "ne2k",
        acpi: true,
        virtioGpu: false,
        credentials: "demo / demo · root / root",
        bootHint: {
            ok: true,
            flavor: "antix",
            volumeId: "antiX-Live",
            kernel: {
                path: "/antiX/vmlinuz",
                offset: 1_779_599_360,
                size: 5_935_488,
                header: { protocol: 0x20f, protocolHex: "0x20f", xloadflags: 4, is64Bit: false, cmdlineMax: 2047 },
            },
            altKernel: null,
            initrd: { path: "/antiX/initrd.gz", offset: 9_848_832, size: 18_066_996 },
            squashfs: { path: "/antiX/linuxfs", offset: 27_918_336, size: 1_751_674_880 },
        },
        streamUrls: [
            `${EDGE_RELAY_BASE}/stream/antix-23.2-386`,
            `${EDGE_RELAY_BASE}/slice/antix-23.2-386`,
        ],
        relayMirrors: [
            "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
            "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
            "https://mirrors.ircam.fr/pub/mx/isos/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
            "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_386-full.iso/download",
        ],
        links: [
            {
                label: "Direct HTTPS mirror (Princeton)",
                url: "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-23.2/antiX-23.2_386-full.iso",
                kind: "direct",
            },
            {
                label: "SourceForge download",
                url: "https://sourceforge.net/projects/antix-linux/files/Final/antiX-23.2/antiX-23.2_386-full.iso/download",
                kind: "page",
            },
        ],
        notes: [
            "Includes Firefox ESR and complete desktop suite.",
        ],
    },
    {
        id: "antix-26.1-x64-full",
        kind: "antix",
        name: "antiX 26.1 Full (64-bit)",
        edition: "Full · x86_64",
        version: "26.1 (x86_64)",
        arch: "x86_64",
        desktop: "IceWM / Fluxbox / JWM",
        init: "runit / multi-init",
        recommended: false,
        summary: "Latest 64-bit antiX 26.1 full desktop running in x86-64 Long Mode via v86_64 JIT, dual-kernel selection (5.10 LTS / 6.6), and up to 16 GB Memory64 RAM.",
        sizeBytes: 2_452_619_264,
        sha256: "293381af0b7c48399abe015da8f67d41fd34372b73c4aafcf53747fbaed22371",
        device: "cdrom",
        ramMB: 3072,
        vgaMB: 128,
        diskGB: 16,
        nicType: "ne2k",
        acpi: true,
        virtioGpu: false,
        credentials: "demo / demo · root / root",
        bootHint: {
            ok: true,
            flavor: "antix",
            volumeId: "antiX-Live",
            kernel: {
                path: "/antiX/vmlinuz",
                offset: 2_398_445_568,
                size: 7_262_048,
                header: { protocol: 0x20f, protocolHex: "0x20f", xloadflags: 47, is64Bit: true, cmdlineMax: 2047 },
            },
            altKernel: { path: "/antiX/vmlinuz1", offset: 2_405_711_872, size: 10_809_856 },
            initrd: { path: "/antiX/initrd.gz", offset: 9_080_832, size: 30_747_887 },
            squashfs: { path: "/antiX/linuxfs", offset: 39_831_552, size: 2_358_607_872 },
        },
        streamUrls: [
            `${EDGE_RELAY_BASE}/stream/antix-26.1-x64-full`,
            `${EDGE_RELAY_BASE}/slice/antix-26.1-x64-full`,
        ],
        relayMirrors: [
            "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
            "https://mirror.umd.edu/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
            "https://mxlinux.c3sl.ufpr.br/mx-linux/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
            "https://sourceforge.net/projects/antix-linux/files/Final/antiX-26.1/antiX-26.1_x64-full.iso/download",
        ],
        links: [
            {
                label: "Direct HTTPS mirror (Princeton)",
                url: "https://mirror.math.princeton.edu/pub/mxlinux-iso/ANTIX/Final/antiX-26.1/antiX-26.1_x64-full.iso",
                kind: "direct",
            },
            {
                label: "SourceForge download",
                url: "https://sourceforge.net/projects/antix-linux/files/Final/antiX-26.1/antiX-26.1_x64-full.iso/download",
                kind: "page",
            },
        ],
        notes: [
            "Defaults to the lighter 5.10 LTS 64-bit kernel (`vmlinuz`, 6.9 MiB) for faster JIT boot; 6.6 Modern (`vmlinuz1`) is selectable in Configure.",
            "SHA-256: 293381af0b7c48399abe015da8f67d41fd34372b73c4aafcf53747fbaed22371",
        ],
    },
    {
        id: "apex-os-64",
        kind: "custom-os",
        name: "ApexOS 64 (Custom x86_64 OS)",
        edition: "Bare-Metal · 62 KB",
        version: "1.0 (x86_64 Long Mode)",
        arch: "x86_64",
        desktop: "1024×640×32bpp VBE Compositor",
        init: "60 Hz IDT Bare-Metal Kernel",
        recommended: false,
        summary: "Custom 64-bit x86_64 operating system built from scratch for this machine! Boots in ~1.1s into a 1024×640×32bpp SVGA desktop with 4 real-time GPU engines (F1–F5), 20 GiB HugePage E820 mapper, PCI Bus scanner, 64-bit CPU/RAM/VRAM benchmark, and persistent ApexFS SSD storage.",
        sizeBytes: 63_704,
        localBzImageUrl: "assets/apex-os/apex-os.bin",
        device: "bzimage",
        ramMB: 3072,
        vgaMB: 256,
        diskGB: 8,
        nicType: "virtio",
        acpi: true,
        virtioGpu: false,
        credentials: "Interactive apex# root shell",
        bootHint: null,
        streamUrls: [],
        relayMirrors: [],
        links: [],
        notes: [
            "Built from freestanding x86_64 assembly (`tools/apex-os/boot.S`, `entry64.S`) and C (`tools/apex-os/kernel.c`) into `assets/apex-os/apex-os.bin`.",
            "Try `help`, `bench`, `pci`, `e820`, `regs`, `memtest`, `write Hello_SSD`, `read`, `mode 1..4`, `full`, and `beep`!",
        ],
    },
];

export const ANTIX_EDITIONS = CATALOG.filter((entry) => entry.kind === "antix");

/**
 * Verified architectural ceilings of the bundled v86_64 v0.6.0 WebAssembly engine.
 */
export const HARDWARE_CEILINGS = [
    {
        subsystem: "CPU & JIT",
        limit: "Single-core x86_64 Long Mode + Dynamic WASM JIT",
        detail: "16/32/64-bit execution, x87 FPU, MMX, SSE..SSE4.2, POPCNT, PAE, 4-level paging, APIC/ACPI, configurable CPUID leaf level (no AVX/AVX2 or SMP multi-core).",
    },
    {
        subsystem: "Physical RAM",
        limit: "Up to 16 GB (16,384 MB) via WebAssembly Memory64",
        detail: "Up to 3,072 MB on 32-bit v86.wasm (full live VM snapshots supported); 4,096–16,384 MB via v86-mem64.wasm with E820 high memory mapped above 0x100000000 (4 GiB).",
    },
    {
        subsystem: "GPU & VRAM",
        limit: "256 MB Bochs VBE SVGA (2560×1600×32bpp) + VirtIO-GPU 2D",
        detail: "PCI 1234:1111 Linear Framebuffer @ 0xE0000000 (ports 0x01CE/0x01CF) up to 256 MiB VRAM, plus optional WebGPU-backed VirtIO-GPU 2D scanout (1AF4:1050).",
    },
    {
        subsystem: "Storage & Host FS",
        limit: "64 GB Sparse IDE LBA48 SSD + VirtIO-9P Shared Folder",
        detail: "Dual-channel PIIX3 IDE (hda/hdb/ATAPI CD-ROM) backed by 64 KB sparse IndexedDB blocks, plus live VirtIO-9P2000.L host<->guest file exchange.",
    },
    {
        subsystem: "Audio & Network",
        limit: "SoundBlaster 16 + PIT Synth · VirtIO-Net (9000 MTU) & NE2000",
        detail: "Creative SB16 ISA DSP + OPL3/PIT WebAudio output; VirtIO-Net paravirtualized NIC or RTL8029 NE2000 over Browser Fetch NAT, WebSocket L2, or Wisp.",
    },
];

/**
 * Complete guide to operating systems supported (and unsupported) by v86_64.
 */
export const COMPATIBLE_OS_MATRIX = [
    {
        category: "Linux Distributions (32-bit i386 & 64-bit x86_64)",
        status: "Full Support",
        tone: "ok",
        examples: "antiX 23.2 / 26.1, Alpine Linux, Debian, Void, Arch32/x64, TinyCore, Damn Small Linux, Slitaz, Buildroot",
        notes: "SysVinit/runit/OpenRC distros with IceWM/Fluxbox/JWM run fastest. Direct bzImage + initramfs boot skips BIOS/GRUB completely.",
    },
    {
        category: "Custom, Hobbyist & Research Kernels",
        status: "Full Support",
        tone: "ok",
        examples: "ApexOS 64 (built-in!), KolibriOS, MenuetOS, SerenityOS, Haiku (x86/x64), ToaruOS, Redox OS, TempleOS / ZealOS, xv6",
        notes: "Ideal match: SeaBIOS + Multiboot v1 + Linux bzImage 0x020f + Bochs VBE LFB + PS/2 + ATA PIO/DMA + VirtIO.",
    },
    {
        category: "BSDs, UNIX & Plan 9",
        status: "Supported",
        tone: "ok",
        examples: "FreeBSD, NetBSD, OpenBSD (i386/amd64), MINIX 3, 9front / Plan 9, Solaris 8/9 x86",
        notes: "Boot via SeaBIOS from .iso or .img with ACPI enabled and NE2000 or VirtIO networking.",
    },
    {
        category: "Classic DOS, Windows 9x & Legacy NT (32-bit)",
        status: "Supported",
        tone: "warn",
        examples: "FreeDOS, MS-DOS 6.22, Windows 3.11, Windows 95 / 98 / ME, Windows NT 4.0, Windows 2000 / XP (32-bit), ReactOS, OS/2 Warp",
        notes: "Windows NT/2000/XP require Legacy BIOS disk image and setting CPUID Level override to 0x02 in Configure.",
    },
    {
        category: "Modern UEFI / TPM 2.0 / AVX2 / Heavy 3D OSes",
        status: "Unsupported",
        tone: "danger",
        examples: "Windows 11, 64-bit Windows 10, macOS, RHEL 9/10 (x86-64-v3 AVX2), UEFI-only ISOs without Legacy BIOS/bzImage",
        notes: "v86_64 uses Legacy SeaBIOS (no UEFI/TPM 2.0), single-core CPU up to SSE4.2 (no AVX/AVX2), and 2D SVGA (no hardware 3D OpenGL/Vulkan).",
    },
];

/**
 * Tuned antiX live-boot profiles applied automatically by Direct Kernel Turbo
 * Boot (`cmdline`) and also available for one-click typing in BIOS menu mode (`params`).
 */
export const DEFAULT_BOOT_PROFILE_ID = "lean-fast";

export const ANTIX_BOOT_PRESETS = [
    {
        id: "lean-fast",
        label: "Turbo Desktop",
        cmdline: "disable=lxv deskdelay=0 nocheckfs noautomount live_swap=off fstab=off",
        params: " disable=lxv deskdelay=0 nocheckfs noautomount live_swap=off fstab=off",
        description: "Fastest graphical IceWM boot: skips extra daemons, fstab/swap probing, and the 2s desktop delay.",
    },
    {
        id: "cli-fast",
        label: "Instant CLI",
        cmdline: "3 single disable=lxvd nocheckfs noautomount live_swap=off fstab=off",
        params: " 3 single disable=lxvd nocheckfs noautomount live_swap=off fstab=off",
        description: "Skips Xorg completely and boots any antiX edition straight into a fast console shell.",
    },
    {
        id: "safe-video",
        label: "Safe Video",
        cmdline: "nomodeset xorg=safe disable=lxv deskdelay=0 nocheckfs noautomount",
        params: " nomodeset xorg=safe disable=lxv",
        description: "Disables KMS modesetting and forces Xorg VESA safe mode (`xorg=safe`).",
    },
    {
        id: "toram",
        label: "SquashFS to RAM",
        cmdline: "toram=min disable=lxv deskdelay=0 nocheckfs noautomount live_swap=off",
        params: " toram=min disable=lxv live_swap=off",
        description: "Copies linuxfs into guest RAM (use with 3 GB+ RAM) so desktop apps launch at RAM speed.",
    },
    {
        id: "persist",
        label: "SSD Persistence",
        cmdline: "persist=auto,root,home disable=lxv deskdelay=0",
        params: " persist=auto,root,home",
        description: "Stores rootfs/homefs changes on a partition labelled antiX-Persist on the virtual SSD.",
    },
];

/** @param {string} [id] */
export function getEntry(id) {
    return CATALOG.find((entry) => entry.id === id) || null;
}

export function getDefaultEntry() {
    return getEntry(DEFAULT_EDITION_ID) || CATALOG[0];
}

/** @param {string} [id] */
export function getBootPreset(id) {
    return ANTIX_BOOT_PRESETS.find((p) => p.id === id) || ANTIX_BOOT_PRESETS[0];
}
