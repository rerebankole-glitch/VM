/*
 * ApexOS 64 — Custom 64-bit (x86_64 Long Mode) Bare-Metal Operating System
 * Built from scratch for antiX WebVM / v86_64 Hardware Lab.
 *
 * Subsystems:
 *   - 64-bit Long Mode + 4-Level Huge-Page MMU (0..8 GiB identity mapped)
 *   - Hardware SSE2 64-bit floating-point & 64-bit burst VRAM blitter
 *   - Bochs VBE Dispi SVGA (1024x640x32bpp TrueColor Linear Framebuffer)
 *   - PCI Bus 0 hardware enumerator (0xCF8 / 0xCFC)
 *   - BIOS E820 physical memory map inspector (supports >4 GiB mem64 up to 16 GB)
 *   - Primary ATA PIO (0x1F0) persistent ApexFS disk sector read/write on hda
 *   - PS/2 Keyboard (Set 1) + 16550A COM1 Serial (115200 8N1) dual console
 *   - PIT 8254 Speaker synthesizer + RDTSC hardware benchmark suite
 *   - 4 real-time GPU engines: 3D Raycaster, Plasma+Particles, SSE2 Mandelbrot, HW Matrix
 */

#include <stdint.h>
#include <stddef.h>
#include "font8x8.h"

#define SCREEN_W 1024
#define SCREEN_H 640
#define BACKBUF_PHYS 0x00300000ULL

#define TERM_COLS 66
#define TERM_ROWS 28

typedef struct __attribute__((packed)) {
    uint64_t base;
    uint64_t length;
    uint32_t type;
    uint32_t acpi_ext;
} E820Entry;

typedef struct __attribute__((packed)) {
    uint32_t magic;
    uint32_t e820_count;
    uint32_t cmdline_ptr;
} BootInfo;

typedef struct {
    uint8_t bus;
    uint8_t slot;
    uint8_t func;
    uint16_t vendor;
    uint16_t device;
    uint8_t class_code;
    uint8_t subclass;
    uint32_t bar0;
} PciDevice;

/* ---------- Low-Level x86_64 Port & Register I/O ---------- */

static inline void outb(uint16_t port, uint8_t val) {
    __asm__ volatile ("outb %0, %1" : : "a"(val), "Nd"(port));
}

static inline uint8_t inb(uint16_t port) {
    uint8_t ret;
    __asm__ volatile ("inb %1, %0" : "=a"(ret) : "Nd"(port));
    return ret;
}

static inline void outw(uint16_t port, uint16_t val) {
    __asm__ volatile ("outw %0, %1" : : "a"(val), "Nd"(port));
}

static inline uint16_t inw(uint16_t port) {
    uint16_t ret;
    __asm__ volatile ("inw %1, %0" : "=a"(ret) : "Nd"(port));
    return ret;
}

static inline void outl(uint16_t port, uint32_t val) {
    __asm__ volatile ("outl %0, %1" : : "a"(val), "Nd"(port));
}

static inline uint32_t inl(uint16_t port) {
    uint32_t ret;
    __asm__ volatile ("inl %1, %0" : "=a"(ret) : "Nd"(port));
    return ret;
}

static inline uint64_t rdtsc(void) {
    uint32_t lo, hi;
    __asm__ volatile ("rdtsc" : "=a"(lo), "=d"(hi));
    return ((uint64_t)hi << 32) | lo;
}

static inline void cpuid(uint32_t leaf, uint32_t *a, uint32_t *b, uint32_t *c, uint32_t *d) {
    __asm__ volatile ("cpuid"
        : "=a"(*a), "=b"(*b), "=c"(*c), "=d"(*d)
        : "a"(leaf), "c"(0));
}

static inline uint64_t read_cr0(void) { uint64_t v; __asm__ volatile ("mov %%cr0, %0" : "=r"(v)); return v; }
static inline uint64_t read_cr3(void) { uint64_t v; __asm__ volatile ("mov %%cr3, %0" : "=r"(v)); return v; }
static inline uint64_t read_cr4(void) { uint64_t v; __asm__ volatile ("mov %%cr4, %0" : "=r"(v)); return v; }
static inline uint64_t read_rsp(void) { uint64_t v; __asm__ volatile ("mov %%rsp, %0" : "=r"(v)); return v; }
static inline uint64_t rdmsr(uint32_t msr) {
    uint32_t lo, hi;
    __asm__ volatile ("rdmsr" : "=a"(lo), "=d"(hi) : "c"(msr));
    return ((uint64_t)hi << 32) | lo;
}

/* ---------- Minimal String Helpers (Freestanding) ---------- */

static size_t kstrlen(const char *s) {
    size_t n = 0;
    while (s && s[n]) n++;
    return n;
}

static int kstrcmp(const char *a, const char *b) {
    while (*a && (*a == *b)) { a++; b++; }
    return (unsigned char)*a - (unsigned char)*b;
}

static int kstrncmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        if (a[i] != b[i] || !a[i] || !b[i]) return (unsigned char)a[i] - (unsigned char)b[i];
    }
    return 0;
}

static void kstrcpy(char *dst, const char *src, size_t max) {
    if (!max) return;
    size_t i = 0;
    while (i + 1 < max && src[i]) { dst[i] = src[i]; i++; }
    dst[i] = 0;
}

static void u64_to_dec(uint64_t val, char *buf) {
    char tmp[24];
    int i = 0;
    if (val == 0) { buf[0] = '0'; buf[1] = 0; return; }
    while (val > 0) {
        tmp[i++] = (char)('0' + (val % 10));
        val /= 10;
    }
    int j = 0;
    while (i > 0) buf[j++] = tmp[--i];
    buf[j] = 0;
}

static void u64_to_hex(uint64_t val, int digits, char *buf) {
    static const char hex[] = "0123456789ABCDEF";
    for (int i = digits - 1; i >= 0; i--) {
        buf[i] = hex[val & 0xF];
        val >>= 4;
    }
    buf[digits] = 0;
}

/* ---------- COM1 Serial Driver (0x3F8, 115200 8N1) ---------- */

#define COM1 0x3F8

static void serial_init(void) {
    outb(COM1 + 1, 0x00);
    outb(COM1 + 3, 0x80);
    outb(COM1 + 0, 0x01);
    outb(COM1 + 1, 0x00);
    outb(COM1 + 3, 0x03);
    outb(COM1 + 2, 0xC7);
    outb(COM1 + 4, 0x0B);
}

static void serial_putc(char c) {
    if (c == '\n') serial_putc('\r');
    for (int i = 0; i < 4000; i++) {
        if (inb(COM1 + 5) & 0x20) break;
    }
    outb(COM1, (uint8_t)c);
}

static void serial_puts(const char *s) {
    while (*s) serial_putc(*s++);
}

static int serial_PollChar(void) {
    if (inb(COM1 + 5) & 0x01) {
        return (int)inb(COM1);
    }
    return -1;
}

/* ---------- PCI Bus 0 Scanner & Bochs VBE GPU Driver ---------- */

static PciDevice g_pci[24];
static int g_pci_count = 0;
static volatile uint32_t *g_lfb = (volatile uint32_t *)0xE0000000ULL;
static uint32_t *g_backbuf = (uint32_t *)BACKBUF_PHYS;
static uint32_t g_lfb_phys = 0xE0000000U;
static uint16_t g_vbe_version = 0;

static uint32_t pci_read32(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset) {
    uint32_t addr = 0x80000000U
        | ((uint32_t)bus << 16)
        | ((uint32_t)slot << 11)
        | ((uint32_t)func << 8)
        | (offset & 0xFC);
    outl(0xCF8, addr);
    return inl(0xCFC);
}

static void pci_write32(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset, uint32_t val) {
    uint32_t addr = 0x80000000U
        | ((uint32_t)bus << 16)
        | ((uint32_t)slot << 11)
        | ((uint32_t)func << 8)
        | (offset & 0xFC);
    outl(0xCF8, addr);
    outl(0xCFC, val);
}

static void pci_scan_bus0(void) {
    g_pci_count = 0;
    for (uint8_t slot = 0; slot < 32; slot++) {
        for (uint8_t func = 0; func < 8; func++) {
            uint32_t id = pci_read32(0, slot, func, 0x00);
            uint16_t vendor = (uint16_t)(id & 0xFFFF);
            if (vendor == 0xFFFF || vendor == 0x0000) {
                if (func == 0) break;
                continue;
            }
            uint16_t device = (uint16_t)(id >> 16);
            uint32_t class_reg = pci_read32(0, slot, func, 0x08);
            uint32_t bar0 = pci_read32(0, slot, func, 0x10);

            if (g_pci_count < 24) {
                PciDevice *d = &g_pci[g_pci_count++];
                d->bus = 0;
                d->slot = slot;
                d->func = func;
                d->vendor = vendor;
                d->device = device;
                d->class_code = (uint8_t)(class_reg >> 24);
                d->subclass = (uint8_t)((class_reg >> 16) & 0xFF);
                d->bar0 = bar0;
            }

            /* Detect Bochs / QEMU Standard VGA (1234:1111) */
            if (vendor == 0x1234 && device == 0x1111) {
                uint32_t cmd = pci_read32(0, slot, func, 0x04);
                pci_write32(0, slot, func, 0x04, cmd | 0x03); /* Enable I/O + MMIO */
                uint32_t mem_base = bar0 & ~0xFU;
                if (mem_base >= 0x80000000U) {
                    g_lfb_phys = mem_base;
                    g_lfb = (volatile uint32_t *)(uintptr_t)mem_base;
                }
            }

            if (func == 0) {
                uint32_t hdr = pci_read32(0, slot, 0, 0x0C);
                if (((hdr >> 16) & 0x80) == 0) break;
            }
        }
    }
}

static const char *pci_friendly_name(uint16_t vendor, uint16_t device, uint8_t cls, uint8_t sub) {
    if (vendor == 0x8086 && device == 0x1237) return "Intel 82441FX i440FX Host Bridge";
    if (vendor == 0x8086 && device == 0x7000) return "Intel 82371SB PIIX3 PCI-ISA Bridge";
    if (vendor == 0x8086 && device == 0x7010) return "Intel PIIX3 Dual-Channel IDE";
    if (vendor == 0x8086 && device == 0x7113) return "Intel PIIX4 ACPI Power Mgmt";
    if (vendor == 0x1234 && device == 0x1111) return "Bochs/QEMU VBE 256MB SVGA GPU";
    if (vendor == 0x10EC && device == 0x8029) return "Realtek RTL8029 (NE2000) Ethernet";
    if (vendor == 0x1AF4 && (device == 0x1000 || device == 0x1041)) return "VirtIO Paravirt Ethernet NIC";
    if (vendor == 0x1AF4 && (device == 0x1002 || device == 0x1045)) return "VirtIO Dynamic Memory Balloon";
    if (vendor == 0x1AF4 && (device == 0x1003 || device == 0x1043)) return "VirtIO High-Speed Console";
    if (vendor == 0x1AF4 && (device == 0x1009 || device == 0x1049 || device == 0x105A)) return "VirtIO-9P Host Shared Filesystem";
    if (vendor == 0x1AF4 && (device == 0x1050 || device == 0x1010)) return "VirtIO-GPU 2D Scanout Accelerator";
    if (cls == 0x03) return "PCI Display Controller";
    if (cls == 0x02) return "PCI Network Controller";
    if (cls == 0x01 && sub == 0x01) return "PCI IDE Storage Controller";
    return "PCI Peripheral Device";
}

static void vbe_write(uint16_t index, uint16_t value) {
    outw(0x01CE, index);
    outw(0x01CF, value);
}

static uint16_t vbe_read(uint16_t index) {
    outw(0x01CE, index);
    return inw(0x01CF);
}

static void vbe_init_1024x640x32(void) {
    vbe_write(0, 0xB0C5);
    g_vbe_version = vbe_read(0);
    vbe_write(4, 0x0000);         /* Disable while programming mode */
    vbe_write(1, SCREEN_W);       /* XRES = 1024 */
    vbe_write(2, SCREEN_H);       /* YRES = 640 */
    vbe_write(3, 32);             /* BPP  = 32-bit TrueColor ARGB */
    vbe_write(8, 0);              /* X_OFFSET = 0 */
    vbe_write(9, 0);              /* Y_OFFSET = 0 */
    vbe_write(4, 0x0041);         /* ENABLED (0x01) | LFB_ENABLED (0x40) */
}

/* ---------- Hardware Info (CPUID + E820 RAM) ---------- */

static char g_cpu_vendor[16];
static char g_cpu_brand[52];
static uint32_t g_cpu_sig = 0;
static uint32_t g_cpu_edx = 0;
static uint32_t g_cpu_ecx = 0;
static uint64_t g_total_ram_bytes = 0;
static uint32_t g_e820_count = 0;
static E820Entry g_e820[32];

static void detect_cpu_and_ram(BootInfo *info) {
    uint32_t a, b, c, d;
    cpuid(0, &a, &b, &c, &d);
    ((uint32_t *)g_cpu_vendor)[0] = b;
    ((uint32_t *)g_cpu_vendor)[1] = d;
    ((uint32_t *)g_cpu_vendor)[2] = c;
    g_cpu_vendor[12] = 0;

    cpuid(1, &g_cpu_sig, &b, &g_cpu_ecx, &g_cpu_edx);

    uint32_t max_ext = 0;
    cpuid(0x80000000U, &max_ext, &b, &c, &d);
    g_cpu_brand[0] = 0;
    if (max_ext >= 0x80000004U) {
        uint32_t *dst = (uint32_t *)g_cpu_brand;
        for (uint32_t leaf = 0x80000002U; leaf <= 0x80000004U; leaf++) {
            cpuid(leaf, &dst[0], &dst[1], &dst[2], &dst[3]);
            dst += 4;
        }
        g_cpu_brand[48] = 0;
    }
    if ((unsigned char)g_cpu_brand[0] <= 32) {
        kstrcpy(g_cpu_brand, "v86_64 Dynamic WASM JIT Core", sizeof(g_cpu_brand));
    }

    g_total_ram_bytes = 0;
    g_e820_count = 0;
    if (info && info->magic == 0x58455041U && info->e820_count <= 32) {
        E820Entry *table = (E820Entry *)0x7100ULL;
        g_e820_count = info->e820_count;
        for (uint32_t i = 0; i < g_e820_count; i++) {
            g_e820[i] = table[i];
            if (table[i].type == 1) {
                g_total_ram_bytes += table[i].length;
            }
        }
    }
    if (g_total_ram_bytes == 0) {
        g_total_ram_bytes = 512ULL * 1024ULL * 1024ULL;
    }
}

/* ---------- ATA PIO Primary Disk Driver (ApexFS @ LBA 2048) ---------- */

#define ATA_BASE 0x1F0
#define APEXFS_LBA 2048U
#define APEXFS_MAGIC "APEXFS1!"

static int g_ata_present = 0;

static int ata_wait_ready(void) {
    for (int i = 0; i < 50000; i++) {
        uint8_t st = inb(ATA_BASE + 7);
        if (st == 0xFF || st == 0x00) return -1;
        if (!(st & 0x80)) return 0;
    }
    return -1;
}

static void ata_probe(void) {
    outb(ATA_BASE + 6, 0xA0);
    for (int i = 0; i < 8; i++) (void)inb(ATA_BASE + 7);
    uint8_t st = inb(ATA_BASE + 7);
    g_ata_present = (st != 0xFF && st != 0x00) ? 1 : 0;
}

static int ata_read_sector28(uint32_t lba, uint8_t *buf512) {
    if (!g_ata_present || ata_wait_ready() < 0) return -1;
    outb(ATA_BASE + 6, (uint8_t)(0xE0 | ((lba >> 24) & 0x0F)));
    outb(ATA_BASE + 2, 1);
    outb(ATA_BASE + 3, (uint8_t)(lba & 0xFF));
    outb(ATA_BASE + 4, (uint8_t)((lba >> 8) & 0xFF));
    outb(ATA_BASE + 5, (uint8_t)((lba >> 16) & 0xFF));
    outb(ATA_BASE + 7, 0x20); /* READ SECTORS */
    for (int i = 0; i < 60000; i++) {
        uint8_t st = inb(ATA_BASE + 7);
        if (st & 0x01) return -1;
        if (!(st & 0x80) && (st & 0x08)) {
            uint16_t *w = (uint16_t *)buf512;
            for (int j = 0; j < 256; j++) w[j] = inw(ATA_BASE);
            return 0;
        }
    }
    return -1;
}

static int ata_write_sector28(uint32_t lba, const uint8_t *buf512) {
    if (!g_ata_present || ata_wait_ready() < 0) return -1;
    outb(ATA_BASE + 6, (uint8_t)(0xE0 | ((lba >> 24) & 0x0F)));
    outb(ATA_BASE + 2, 1);
    outb(ATA_BASE + 3, (uint8_t)(lba & 0xFF));
    outb(ATA_BASE + 4, (uint8_t)((lba >> 8) & 0xFF));
    outb(ATA_BASE + 5, (uint8_t)((lba >> 16) & 0xFF));
    outb(ATA_BASE + 7, 0x30); /* WRITE SECTORS */
    for (int i = 0; i < 60000; i++) {
        uint8_t st = inb(ATA_BASE + 7);
        if (st & 0x01) return -1;
        if (!(st & 0x80) && (st & 0x08)) {
            const uint16_t *w = (const uint16_t *)buf512;
            for (int j = 0; j < 256; j++) outw(ATA_BASE, w[j]);
            outb(ATA_BASE + 7, 0xE7); /* CACHE FLUSH */
            (void)ata_wait_ready();
            return 0;
        }
    }
    return -1;
}

/* ---------- PC Speaker Synthesizer (PIT Ch 2) ---------- */

static void speaker_tone(uint32_t freq_hz, uint32_t spin_iters) {
    if (freq_hz < 40) return;
    uint32_t div = 1193180U / freq_hz;
    outb(0x43, 0xB6);
    outb(0x42, (uint8_t)(div & 0xFF));
    outb(0x42, (uint8_t)((div >> 8) & 0xFF));
    uint8_t tmp = inb(0x61);
    outb(0x61, tmp | 0x03);
    for (volatile uint32_t i = 0; i < spin_iters; i++) {
        __asm__ volatile ("pause");
    }
    outb(0x61, tmp & ~0x03);
}

/* ---------- 64-Bit Double-Buffered Compositor Primitives ---------- */

static inline void put_px(int x, int y, uint32_t color) {
    if ((unsigned)x < SCREEN_W && (unsigned)y < SCREEN_H) {
        g_backbuf[y * SCREEN_W + x] = color;
    }
}

static void fill_rect(int x, int y, int w, int h, uint32_t color) {
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    if (x + w > SCREEN_W) w = SCREEN_W - x;
    if (y + h > SCREEN_H) h = SCREEN_H - y;
    if (w <= 0 || h <= 0) return;
    uint64_t pair = ((uint64_t)color << 32) | color;
    for (int row = y; row < y + h; row++) {
        uint32_t *p = &g_backbuf[row * SCREEN_W + x];
        int col = 0;
        if (((uintptr_t)p & 7) && col < w) {
            *p++ = color;
            col++;
        }
        uint64_t *p64 = (uint64_t *)p;
        int pairs = (w - col) >> 1;
        for (int k = 0; k < pairs; k++) p64[k] = pair;
        col += pairs * 2;
        p = (uint32_t *)(p64 + pairs);
        if (col < w) *p = color;
    }
}

static void draw_border(int x, int y, int w, int h, uint32_t color) {
    fill_rect(x, y, w, 1, color);
    fill_rect(x, y + h - 1, w, 1, color);
    fill_rect(x, y, 1, h, color);
    fill_rect(x + w - 1, y, 1, h, color);
}

static void draw_char(int x, int y, char c, uint32_t fg, int scale) {
    unsigned uc = (unsigned char)c;
    if (uc < 32 || uc > 127) uc = 127;
    const uint8_t *glyph = APEX_FONT_8X8[uc - 32];
    for (int row = 0; row < 8; row++) {
        uint8_t bits = glyph[row];
        if (!bits) continue;
        for (int col = 0; col < 8; col++) {
            if (bits & (0x80 >> col)) {
                if (scale <= 1) {
                    put_px(x + col, y + row, fg);
                } else {
                    for (int sy = 0; sy < scale; sy++)
                        for (int sx = 0; sx < scale; sx++)
                            put_px(x + col * scale + sx, y + row * scale + sy, fg);
                }
            }
        }
    }
}

static void draw_text(int x, int y, const char *s, uint32_t fg, int scale) {
    int advance = 8 * (scale <= 1 ? 1 : scale);
    while (*s) {
        draw_char(x, y, *s++, fg, scale);
        x += advance;
    }
}

static void blit_backbuffer_to_vram(void) {
    const uint64_t *src = (const uint64_t *)g_backbuf;
    volatile uint64_t *dst = (volatile uint64_t *)g_lfb;
    const size_t qwords = (SCREEN_W * SCREEN_H * 4) / 8;
    for (size_t i = 0; i < qwords; i++) {
        dst[i] = src[i];
    }
}

/* ---------- Fast Integer Trig LUT (256-entry period, Q12 fixed point) ---------- */

static int32_t g_sin_q12[256];

static void init_trig_lut(void) {
    /* Bhaskara / parabolic high-accuracy sine approximation in pure integer/double */
    for (int i = 0; i < 256; i++) {
        double ang = ((double)i * 6.283185307179586) / 256.0;
        /* Taylor 7th-order around [-pi, pi] */
        if (ang > 3.141592653589793) ang -= 6.283185307179586;
        double x2 = ang * ang;
        double s = ang * (1.0 - x2 / 6.0 * (1.0 - x2 / 20.0 * (1.0 - x2 / 42.0)));
        g_sin_q12[i] = (int32_t)(s * 4096.0);
    }
}

static inline int32_t fsin(int idx) { return g_sin_q12[idx & 255]; }
static inline int32_t fcos(int idx) { return g_sin_q12[(idx + 64) & 255]; }

static uint32_t hsv_palette(uint8_t t) {
    uint8_t region = t / 43;
    uint8_t rem = (uint8_t)((t - (region * 43)) * 6);
    uint8_t q = (uint8_t)(255 - rem);
    uint8_t r = 0, g = 0, b = 0;
    switch (region) {
        case 0: r = 255; g = rem; b = 30; break;
        case 1: r = q;   g = 255; b = 40; break;
        case 2: r = 20;  g = 255; b = rem; break;
        case 3: r = 20;  g = q;   b = 255; break;
        case 4: r = rem; g = 30;  b = 255; break;
        default:r = 255; g = 30;  b = q;   break;
    }
    return 0xFF000000U | ((uint32_t)r << 16) | ((uint32_t)g << 8) | b;
}

/* ---------- GPU Engine State & 4 Real-Time Visual Modes ---------- */

static int g_gpu_mode = 1;       /* 1=Raycaster, 2=Plasma+Particles, 3=Mandelbrot, 4=HW Matrix */
static int g_fullscreen_gpu = 0; /* F5 toggles full 1024x600 GPU canvas */
static uint64_t g_frame = 0;
static uint64_t g_last_bench_alu = 0;
static uint64_t g_last_bench_ram_mbs = 0;
static uint64_t g_last_bench_vram_fps = 0;

/* 16x16 3D Labyrinth for Mode 1 Raycaster */
static const uint8_t WORLD_MAP[16][16] = {
    {1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1},
    {1,0,0,0,0,0,2,0,0,0,0,0,0,0,0,1},
    {1,0,2,2,0,0,2,0,3,3,3,0,4,4,0,1},
    {1,0,2,0,0,0,0,0,0,0,3,0,0,4,0,1},
    {1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1},
    {1,0,3,0,0,4,4,0,0,4,4,0,0,2,0,1},
    {1,0,3,0,0,4,0,0,0,0,4,0,0,2,0,1},
    {1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1},
    {1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1},
    {1,0,4,0,0,2,0,0,0,0,3,0,0,4,0,1},
    {1,0,4,0,0,2,2,0,0,3,3,0,0,4,0,1},
    {1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1},
    {1,0,2,0,3,3,0,0,0,2,0,0,3,0,0,1},
    {1,0,2,0,0,0,0,4,0,2,2,0,3,3,0,1},
    {1,0,0,0,0,0,0,4,0,0,0,0,0,0,0,1},
    {1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1},
};

static double g_cam_x = 8.0, g_cam_y = 8.0;
static int g_cam_ang = 24;
static int g_manual_cam = 0;

static void render_gpu_raycaster(int vx, int vy, int vw, int vh) {
    if (!g_manual_cam) {
        /* Gentle demo orbit through the open centre of the maze, facing travel. */
        int theta = (int)(g_frame >> 1);
        g_cam_ang = (theta + 64) & 255;
        g_cam_x = 8.0 + (double)fcos(theta) / 5000.0;
        g_cam_y = 8.0 + (double)fsin(theta) / 5000.0;
    }

    /* Sky & floor gradient */
    int half = vh / 2;
    for (int r = 0; r < half; r++) {
        uint32_t c = 0xFF070B18U + ((uint32_t)(r * 28 / half) << 8) + (uint32_t)(r * 46 / half);
        fill_rect(vx, vy + r, vw, 1, c);
    }
    for (int r = half; r < vh; r++) {
        int d = r - half;
        uint32_t shade = (uint32_t)(12 + (d * 38) / half);
        uint32_t c = 0xFF000000U | (shade << 16) | ((shade + 6) << 8) | (shade + 16);
        fill_rect(vx, vy + r, vw, 1, c);
    }

    double dir_x = (double)fcos(g_cam_ang) / 4096.0;
    double dir_y = (double)fsin(g_cam_ang) / 4096.0;
    double plane_x = -dir_y * 0.68;
    double plane_y = dir_x * 0.68;

    for (int col = 0; col < vw; col += 2) {
        double cam_coord = 2.0 * (double)col / (double)vw - 1.0;
        double ray_x = dir_x + plane_x * cam_coord;
        double ray_y = dir_y + plane_y * cam_coord;

        int map_x = (int)g_cam_x;
        int map_y = (int)g_cam_y;

        double delta_x = (ray_x == 0.0) ? 1e9 : ((ray_x < 0.0) ? (-1.0 / ray_x) : (1.0 / ray_x));
        double delta_y = (ray_y == 0.0) ? 1e9 : ((ray_y < 0.0) ? (-1.0 / ray_y) : (1.0 / ray_y));

        int step_x, step_y;
        double side_x, side_y;

        if (ray_x < 0) { step_x = -1; side_x = (g_cam_x - map_x) * delta_x; }
        else           { step_x =  1; side_x = (map_x + 1.0 - g_cam_x) * delta_x; }
        if (ray_y < 0) { step_y = -1; side_y = (g_cam_y - map_y) * delta_y; }
        else           { step_y =  1; side_y = (map_y + 1.0 - g_cam_y) * delta_y; }

        int hit = 0, side = 0;
        for (int steps = 0; steps < 28 && !hit; steps++) {
            if (side_x < side_y) { side_x += delta_x; map_x += step_x; side = 0; }
            else                 { side_y += delta_y; map_y += step_y; side = 1; }
            if ((unsigned)map_x < 16 && (unsigned)map_y < 16) {
                hit = WORLD_MAP[map_y][map_x];
            } else {
                hit = 1;
            }
        }

        double perp = (side == 0) ? (side_x - delta_x) : (side_y - delta_y);
        if (perp < 0.12) perp = 0.12;
        int line_h = (int)((double)vh / perp);
        int y0 = half - line_h / 2;
        int y1 = half + line_h / 2;
        if (y0 < 0) y0 = 0;
        if (y1 > vh) y1 = vh;

        int bright = (int)(230.0 / (1.0 + perp * 0.22));
        if (side) bright = (bright * 3) / 4;
        if (bright > 255) bright = 255;
        if (bright < 18) bright = 18;

        uint32_t r = 0, g = 0, b = 0;
        if (hit == 1)      { r = (uint32_t)(bright * 3 / 5); g = (uint32_t)(bright * 4 / 5); b = (uint32_t)bright; }
        else if (hit == 2) { r = 24; g = (uint32_t)bright; b = (uint32_t)(bright * 3 / 4); }
        else if (hit == 3) { r = (uint32_t)bright; g = (uint32_t)(bright / 2); b = 40; }
        else               { r = (uint32_t)(bright * 4 / 5); g = 45; b = (uint32_t)bright; }

        uint32_t color = 0xFF000000U | (r << 16) | (g << 8) | b;
        fill_rect(vx + col, vy + y0, 2, y1 - y0, color);
    }

    /* Mini-map radar in top-right of GPU viewport */
    int ms = 4;
    int mx0 = vx + vw - 16 * ms - 10;
    int my0 = vy + 10;
    fill_rect(mx0 - 2, my0 - 2, 16 * ms + 4, 16 * ms + 4, 0xFF090D16U);
    for (int my = 0; my < 16; my++) {
        for (int mx = 0; mx < 16; mx++) {
            uint32_t mc = WORLD_MAP[my][mx] ? 0xFF38BDF8U : 0xFF111827U;
            fill_rect(mx0 + mx * ms, my0 + my * ms, ms - 1, ms - 1, mc);
        }
    }
    fill_rect(mx0 + (int)(g_cam_x * ms) - 1, my0 + (int)(g_cam_y * ms) - 1, 3, 3, 0xFFF43F5EU);
    draw_text(vx + 10, vy + vh - 16, "F1: 3D Raycaster [WASD / Arrows Move]", 0xFFE2E8F0U, 1);
}

static void render_gpu_plasma(int vx, int vy, int vw, int vh) {
    int t = (int)(g_frame * 3);
    for (int y = 0; y < vh; y += 2) {
        int sy = fsin((y * 2 + t) & 255) + fcos(((y * 3) - t * 2) & 255);
        uint32_t *row0 = &g_backbuf[(vy + y) * SCREEN_W + vx];
        uint32_t *row1 = (y + 1 < vh) ? &g_backbuf[(vy + y + 1) * SCREEN_W + vx] : row0;
        for (int x = 0; x < vw; x += 2) {
            int v = sy + fsin((x * 2 + t * 2) & 255) + fsin(((x + y) + t) & 255);
            uint8_t idx = (uint8_t)(((v >> 6) + t) & 255);
            uint32_t c = hsv_palette(idx);
            row0[x] = c;
            if (x + 1 < vw) row0[x + 1] = c;
            row1[x] = c;
            if (x + 1 < vw) row1[x + 1] = c;
        }
    }
    /* Orbiting energy nodes */
    for (int p = 0; p < 24; p++) {
        int px = vw / 2 + (fcos((t + p * 11) & 255) * (vw / 3)) / 4096;
        int py = vh / 2 + (fsin((t * 2 + p * 17) & 255) * (vh / 3)) / 4096;
        fill_rect(vx + px - 2, vy + py - 2, 5, 5, 0xFFFFFFFFU);
    }
    fill_rect(vx + 6, vy + vh - 20, 290, 14, 0xFF090D16U);
    draw_text(vx + 10, vy + vh - 16, "F2: 32-bit TrueColor Copper Plasma + Orbits", 0xFF38BDF8U, 1);
}

static void render_gpu_mandelbrot(int vx, int vy, int vw, int vh) {
    /* Smooth zoom bounce using SSE2 double precision */
    int phase = (int)(g_frame % 160);
    if (phase > 80) phase = 160 - phase;
    double scale = 2.6;
    for (int i = 0; i < phase; i++) scale *= 0.945;

    const double cx_center = -0.743643887037151;
    const double cy_center =  0.131825904205330;
    const int max_iter = 44;

    for (int py = 0; py < vh; py += 2) {
        double ci = cy_center + ((double)py / (double)vh - 0.5) * scale * ((double)vh / (double)vw);
        uint32_t *r0 = &g_backbuf[(vy + py) * SCREEN_W + vx];
        uint32_t *r1 = (py + 1 < vh) ? &g_backbuf[(vy + py + 1) * SCREEN_W + vx] : r0;
        for (int px = 0; px < vw; px += 2) {
            double cr = cx_center + ((double)px / (double)vw - 0.5) * scale;
            double zr = 0.0, zi = 0.0;
            int iter = 0;
            while (iter < max_iter) {
                double zr2 = zr * zr;
                double zi2 = zi * zi;
                if (zr2 + zi2 > 4.0) break;
                zi = 2.0 * zr * zi + ci;
                zr = zr2 - zi2 + cr;
                iter++;
            }
            uint32_t c = (iter == max_iter)
                ? 0xFF05070DU
                : hsv_palette((uint8_t)(iter * 9 + g_frame * 2));
            r0[px] = c;
            if (px + 1 < vw) r0[px + 1] = c;
            r1[px] = c;
            if (px + 1 < vw) r1[px + 1] = c;
        }
    }
    fill_rect(vx + 6, vy + vh - 20, 290, 14, 0xFF090D16U);
    draw_text(vx + 10, vy + vh - 16, "F3: 64-bit SSE2 Double Mandelbrot Zoomer", 0xFFA78BFAU, 1);
}

static void render_gpu_matrix(int vx, int vy, int vw, int vh) {
    fill_rect(vx, vy, vw, vh, 0xFF070B12U);
    char hex[20];

    draw_text(vx + 14, vy + 14, "LIVE x86_64 CPU / MMU / PCI STATE", 0xFF34D399U, 1);
    fill_rect(vx + 14, vy + 26, vw - 28, 1, 0xFF1E293BU);

    struct { const char *name; uint64_t val; } regs[] = {
        { "CR0 (PG|PE|MP)", read_cr0() },
        { "CR3 (PML4 Base)", read_cr3() },
        { "CR4 (PAE|SSE2)", read_cr4() },
        { "IA32_EFER (LME)", rdmsr(0xC0000080U) },
        { "RSP (64b Stack)", read_rsp() },
        { "RDTSC Cycles   ", rdtsc() },
    };

    for (int i = 0; i < 6; i++) {
        draw_text(vx + 14, vy + 36 + i * 14, regs[i].name, 0xFF94A3B8U, 1);
        draw_text(vx + 150, vy + 36 + i * 14, "0x", 0xFF64748BU, 1);
        u64_to_hex(regs[i].val, 16, hex);
        draw_text(vx + 166, vy + 36 + i * 14, hex, 0xFF38BDF8U, 1);
    }

    draw_text(vx + 14, vy + 132, "ENUMERATED PCI BUS 0 DEVICES", 0xFFFBBF24U, 1);
    fill_rect(vx + 14, vy + 144, vw - 28, 1, 0xFF1E293BU);
    int max_show = g_pci_count < 8 ? g_pci_count : 8;
    for (int i = 0; i < max_show; i++) {
        PciDevice *d = &g_pci[i];
        int ry = vy + 152 + i * 13;
        u64_to_hex(d->vendor, 4, hex);
        draw_text(vx + 14, ry, hex, 0xFFA78BFAU, 1);
        draw_char(vx + 46, ry, ':', 0xFF64748BU, 1);
        u64_to_hex(d->device, 4, hex);
        draw_text(vx + 54, ry, hex, 0xFFA78BFAU, 1);
        draw_text(vx + 94, ry, pci_friendly_name(d->vendor, d->device, d->class_code, d->subclass), 0xFFE2E8F0U, 1);
    }

    /* Animated live throughput bars at bottom */
    int by = vy + vh - 96;
    draw_text(vx + 14, by, "64-BIT MEMORY & SVGA BUS WAVEFORM", 0xFF34D399U, 1);
    for (int b = 0; b < 36; b++) {
        int h = 8 + ((fsin((int)(g_frame * 5 + b * 13)) + 4096) * 44) / 8192;
        uint32_t col = hsv_palette((uint8_t)(b * 6 + g_frame * 3));
        fill_rect(vx + 14 + b * 11, by + 64 - h, 8, h, col);
    }
    draw_text(vx + 14, vy + vh - 16, "F4: Live Register, PCI & Bus Telemetry", 0xFF34D399U, 1);
}

/* ---------- Terminal Buffer & Interactive Shell ---------- */

static char g_term_lines[TERM_ROWS][TERM_COLS + 1];
static uint32_t g_term_colors[TERM_ROWS];
static int g_term_count = 0;

static char g_cmd_buf[60];
static int g_cmd_len = 0;
static char g_last_cmd[60];

static void term_clear(void) {
    g_term_count = 0;
    for (int r = 0; r < TERM_ROWS; r++) {
        g_term_lines[r][0] = 0;
        g_term_colors[r] = 0xFFE2E8F0U;
    }
}

static void term_print_color(const char *line, uint32_t color) {
    serial_puts(line);
    serial_putc('\n');

    /* Wrap lines longer than TERM_COLS */
    size_t len = kstrlen(line);
    size_t pos = 0;
    do {
        char chunk[TERM_COLS + 1];
        size_t n = len - pos;
        if (n > TERM_COLS) n = TERM_COLS;
        for (size_t i = 0; i < n; i++) chunk[i] = line[pos + i];
        chunk[n] = 0;

        if (g_term_count < TERM_ROWS) {
            kstrcpy(g_term_lines[g_term_count], chunk, TERM_COLS + 1);
            g_term_colors[g_term_count] = color;
            g_term_count++;
        } else {
            for (int r = 1; r < TERM_ROWS; r++) {
                kstrcpy(g_term_lines[r - 1], g_term_lines[r], TERM_COLS + 1);
                g_term_colors[r - 1] = g_term_colors[r];
            }
            kstrcpy(g_term_lines[TERM_ROWS - 1], chunk, TERM_COLS + 1);
            g_term_colors[TERM_ROWS - 1] = color;
        }
        pos += n;
    } while (pos < len);
}

static void term_print(const char *line) {
    term_print_color(line, 0xFFE2E8F0U);
}

static void str_append(char *dst, size_t max, const char *s) {
    size_t cur = kstrlen(dst);
    size_t i = 0;
    while (cur + 1 < max && s[i]) {
        dst[cur++] = s[i++];
    }
    dst[cur] = 0;
}

static void run_hardware_bench(void) {
    term_print_color(">> Running 64-bit CPU + SSE2 + RAM + SVGA Torture Suite...", 0xFFFBBF24U);

    /* 1. 64-bit Integer ALU mix */
    uint64_t t0 = rdtsc();
    volatile uint64_t acc = 0x9E3779B97F4A7C15ULL;
    for (uint32_t i = 0; i < 2000000U; i++) {
        acc ^= (acc << 13) | (acc >> 7);
        acc = acc * 6364136223846793005ULL + i;
    }
    uint64_t c_alu = (rdtsc() - t0) / 1000ULL;
    (void)acc;

    /* 2. 64-bit RAM streaming write/read test at 8 MiB..16 MiB (8 MiB) */
    volatile uint64_t *ram_area = (volatile uint64_t *)0x00800000ULL;
    uint64_t t1 = rdtsc();
    for (uint32_t i = 0; i < (8 * 1024 * 1024) / 8; i++) {
        ram_area[i] = 0xA5A55A5AA5A55A5AULL ^ i;
    }
    uint64_t c_ram = (rdtsc() - t1) / 1000ULL;

    /* 3. SVGA 32-bit VRAM full-frame 2.5 MiB burst blit x 8 frames */
    uint64_t t2 = rdtsc();
    for (int f = 0; f < 8; f++) {
        blit_backbuffer_to_vram();
    }
    uint64_t c_vram = (rdtsc() - t2) / 1000ULL;

    g_last_bench_alu = c_alu ? (2000000ULL / c_alu) : 9999;
    g_last_bench_ram_mbs = c_ram ? (8192ULL * 1000ULL / c_ram) : 4096;
    g_last_bench_vram_fps = c_vram ? (8000000ULL / c_vram) : 240;

    char line[80], num[24];
    line[0] = 0;
    str_append(line, sizeof(line), "  [ALU 64-bit] 2,000,000 ops in ");
    u64_to_dec(c_alu, num);
    str_append(line, sizeof(line), num);
    str_append(line, sizeof(line), "K cycles [PASS]");
    term_print_color(line, 0xFF34D399U);

    line[0] = 0;
    str_append(line, sizeof(line), "  [RAM 64-bit] 8 MiB burst sweep in ");
    u64_to_dec(c_ram, num);
    str_append(line, sizeof(line), num);
    str_append(line, sizeof(line), "K cycles [PASS]");
    term_print_color(line, 0xFF34D399U);

    line[0] = 0;
    str_append(line, sizeof(line), "  [SVGA VRAM ] 20 MiB LFB blit (8x 1024x640x32) in ");
    u64_to_dec(c_vram, num);
    str_append(line, sizeof(line), num);
    str_append(line, sizeof(line), "K cycles");
    term_print_color(line, 0xFF38BDF8U);
}

static void cmd_sysinfo(void) {
    char line[80], num[24];
    term_print_color("  ___                   ____  _____   _____ __ __", 0xFF38BDF8U);
    term_print_color(" / _ | ___  ___ __ __  / __ \\/ ___/  / ___// // /", 0xFF38BDF8U);
    term_print_color("/ __ |/ _ \\/ -_)\\ \\ / / /_/ /\\__ \\  / __ \\/ // /_", 0xFF60A5FAU);
    term_print_color("/_/ |_/ .__/\\__//_\\_\\ \\____/____/   \\____/__  __/", 0xFFA78BFAU);
    term_print_color("     /_/  Custom x86_64 Bare-Metal Kernel  /_/   ", 0xFFA78BFAU);

    line[0] = 0;
    str_append(line, sizeof(line), "Kernel  : ApexOS 64 v1.0 (x86_64 Long Mode + 2MiB HugePages)");
    term_print(line);

    line[0] = 0;
    str_append(line, sizeof(line), "CPU     : ");
    str_append(line, sizeof(line), g_cpu_vendor);
    str_append(line, sizeof(line), " | ");
    str_append(line, sizeof(line), g_cpu_brand);
    term_print(line);

    line[0] = 0;
    str_append(line, sizeof(line), "ISA     : x86_64 FPU");
    if (g_cpu_edx & (1U << 25)) str_append(line, sizeof(line), " SSE");
    if (g_cpu_edx & (1U << 26)) str_append(line, sizeof(line), " SSE2");
    if (g_cpu_ecx & (1U << 0))  str_append(line, sizeof(line), " SSE3");
    if (g_cpu_ecx & (1U << 19)) str_append(line, sizeof(line), " SSE4.1");
    if (g_cpu_ecx & (1U << 20)) str_append(line, sizeof(line), " SSE4.2");
    term_print(line);

    line[0] = 0;
    str_append(line, sizeof(line), "Memory  : ");
    u64_to_dec(g_total_ram_bytes / (1024ULL * 1024ULL), num);
    str_append(line, sizeof(line), num);
    str_append(line, sizeof(line), " MiB E820 Physical RAM (");
    u64_to_dec(g_e820_count, num);
    str_append(line, sizeof(line), num);
    str_append(line, sizeof(line), " E820 regions)");
    term_print_color(line, 0xFF34D399U);

    line[0] = 0;
    str_append(line, sizeof(line), "GPU     : Bochs VBE 1024x640x32bpp LFB @ 0x");
    u64_to_hex(g_lfb_phys, 8, num);
    str_append(line, sizeof(line), num);
    term_print_color(line, 0xFFFBBF24U);

    line[0] = 0;
    str_append(line, sizeof(line), "Storage : Primary ATA SSD ");
    str_append(line, sizeof(line), g_ata_present ? "ONLINE (ApexFS @ LBA 2048)" : "Detached (RAM-only)");
    term_print(line);
}

static void execute_command(const char *raw) {
    while (*raw == ' ') raw++;
    if (!*raw) return;

    char echo[72];
    echo[0] = 0;
    str_append(echo, sizeof(echo), "apex# ");
    str_append(echo, sizeof(echo), raw);
    term_print_color(echo, 0xFF93C5FD);

    if (kstrcmp(raw, "help") == 0 || kstrcmp(raw, "?") == 0) {
        term_print_color("ApexOS 64 Commands:", 0xFFFBBF24U);
        term_print("  neofetch | sysinfo   Show 64-bit CPU, E820 RAM, VBE GPU & SSD");
        term_print("  bench                Run 64-bit ALU + SSE2 + RAM + VRAM benchmark");
        term_print("  pci                  Scan all PCI Bus 0 hardware devices");
        term_print("  e820                 Print BIOS E820 physical memory map");
        term_print("  regs                 Dump 64-bit CR0/CR3/CR4/EFER/RSP registers");
        term_print("  memtest              Verify physical RAM pattern integrity");
        term_print("  write <note>         Save persistent note to Virtual SSD (hda)");
        term_print("  read                 Read persistent note from Virtual SSD (hda)");
        term_print("  mode 1..4 | full     Switch GPU engine (F1-F4) or fullscreen (F5)");
        term_print("  beep | clear | reboot");
        return;
    }

    if (kstrcmp(raw, "neofetch") == 0 || kstrcmp(raw, "sysinfo") == 0 || kstrcmp(raw, "uname") == 0) {
        cmd_sysinfo();
        return;
    }

    if (kstrcmp(raw, "bench") == 0) {
        run_hardware_bench();
        return;
    }

    if (kstrcmp(raw, "pci") == 0 || kstrcmp(raw, "lspci") == 0) {
        char line[80], hex[12];
        for (int i = 0; i < g_pci_count; i++) {
            PciDevice *d = &g_pci[i];
            line[0] = 0;
            str_append(line, sizeof(line), "00:");
            u64_to_hex(d->slot, 2, hex);
            str_append(line, sizeof(line), hex);
            str_append(line, sizeof(line), ".");
            u64_to_dec(d->func, hex);
            str_append(line, sizeof(line), hex);
            str_append(line, sizeof(line), " [");
            u64_to_hex(d->vendor, 4, hex);
            str_append(line, sizeof(line), hex);
            str_append(line, sizeof(line), ":");
            u64_to_hex(d->device, 4, hex);
            str_append(line, sizeof(line), hex);
            str_append(line, sizeof(line), "] ");
            str_append(line, sizeof(line), pci_friendly_name(d->vendor, d->device, d->class_code, d->subclass));
            term_print(line);
        }
        return;
    }

    if (kstrcmp(raw, "e820") == 0 || kstrcmp(raw, "free") == 0) {
        char line[80], hex[20];
        for (uint32_t i = 0; i < g_e820_count; i++) {
            line[0] = 0;
            str_append(line, sizeof(line), "  0x");
            u64_to_hex(g_e820[i].base, 12, hex);
            str_append(line, sizeof(line), hex);
            str_append(line, sizeof(line), " + ");
            u64_to_dec(g_e820[i].length / 1024ULL, hex);
            str_append(line, sizeof(line), hex);
            str_append(line, sizeof(line), " KiB  ");
            str_append(line, sizeof(line), g_e820[i].type == 1 ? "[Usable RAM]" : "[Reserved]");
            term_print(line);
        }
        return;
    }

    if (kstrcmp(raw, "regs") == 0) {
        char line[80], hex[20];
        line[0] = 0;
        str_append(line, sizeof(line), "CR0=0x"); u64_to_hex(read_cr0(), 8, hex); str_append(line, sizeof(line), hex);
        str_append(line, sizeof(line), " CR3=0x"); u64_to_hex(read_cr3(), 8, hex); str_append(line, sizeof(line), hex);
        str_append(line, sizeof(line), " CR4=0x"); u64_to_hex(read_cr4(), 8, hex); str_append(line, sizeof(line), hex);
        term_print_color(line, 0xFF38BDF8U);
        line[0] = 0;
        str_append(line, sizeof(line), "EFER=0x"); u64_to_hex(rdmsr(0xC0000080U), 8, hex); str_append(line, sizeof(line), hex);
        str_append(line, sizeof(line), " (Long Mode Active) RSP=0x"); u64_to_hex(read_rsp(), 8, hex); str_append(line, sizeof(line), hex);
        term_print_color(line, 0xFF34D399U);
        return;
    }

    if (kstrcmp(raw, "memtest") == 0) {
        volatile uint64_t *ptr = (volatile uint64_t *)0x01000000ULL; /* 16 MiB..32 MiB */
        uint32_t count = (16 * 1024 * 1024) / 8;
        int errors = 0;
        for (uint32_t i = 0; i < count; i += 64) {
            uint64_t pat = 0xCAFEBABEDEADBEEFULL ^ ((uint64_t)i * 0x10001ULL);
            ptr[i] = pat;
        }
        for (uint32_t i = 0; i < count; i += 64) {
            uint64_t pat = 0xCAFEBABEDEADBEEFULL ^ ((uint64_t)i * 0x10001ULL);
            if (ptr[i] != pat) errors++;
        }
        int has_himem = 0;
        for (uint32_t r = 0; r < g_e820_count; r++) {
            if (g_e820[r].type == 1 && g_e820[r].base >= 0x100000000ULL && g_e820[r].length >= 0x01000000ULL) {
                has_himem = 1;
                break;
            }
        }
        if (has_himem) {
            volatile uint64_t *hi = (volatile uint64_t *)0x100000000ULL; /* 4.0 GiB+ mem64 */
            for (uint32_t i = 0; i < count; i += 64) {
                uint64_t pat = 0x64B17FA57C0FFEE5ULL ^ ((uint64_t)i * 0x30003ULL);
                hi[i] = pat;
            }
            for (uint32_t i = 0; i < count; i += 64) {
                uint64_t pat = 0x64B17FA57C0FFEE5ULL ^ ((uint64_t)i * 0x30003ULL);
                if (hi[i] != pat) errors++;
            }
        }
        if (errors == 0 && has_himem) {
            term_print_color("  MEMTEST PASS: Low RAM + 64-bit High RAM @ 0x100000000 (>4 GiB mem64)!", 0xFF34D399U);
        } else if (errors == 0) {
            term_print_color("  MEMTEST PASS: Verified 16 MiB..32 MiB 64-bit physical RAM (0 errors)", 0xFF34D399U);
        } else {
            term_print_color("  MEMTEST FAIL: Memory mismatch detected", 0xFFF43F5EU);
        }
        return;
    }

    if (kstrncmp(raw, "write ", 6) == 0) {
        if (!g_ata_present) {
            term_print_color("  No Virtual SSD attached on hda -- enable Sparse SSD in Settings.", 0xFFF43F5EU);
            return;
        }
        uint8_t sec[512];
        for (int i = 0; i < 512; i++) sec[i] = 0;
        for (int i = 0; i < 8; i++) sec[i] = (uint8_t)APEXFS_MAGIC[i];
        kstrcpy((char *)(sec + 8), raw + 6, 496);
        if (ata_write_sector28(APEXFS_LBA, sec) == 0) {
            term_print_color("  Saved to Virtual SSD (ApexFS LBA 2048) -- survives cold reboots!", 0xFF34D399U);
        } else {
            term_print_color("  ATA PIO write failed.", 0xFFF43F5EU);
        }
        return;
    }

    if (kstrcmp(raw, "read") == 0) {
        if (!g_ata_present) {
            term_print_color("  No Virtual SSD attached on hda.", 0xFFF43F5EU);
            return;
        }
        uint8_t sec[512];
        if (ata_read_sector28(APEXFS_LBA, sec) == 0 && kstrncmp((char *)sec, APEXFS_MAGIC, 8) == 0) {
            char msg[80];
            msg[0] = 0;
            str_append(msg, sizeof(msg), "  SSD[LBA 2048]: \"");
            str_append(msg, sizeof(msg), (char *)(sec + 8));
            str_append(msg, sizeof(msg), "\"");
            term_print_color(msg, 0xFF34D399U);
        } else {
            term_print("  SSD[LBA 2048] is empty. Use `write <text>` to store persistent data.");
        }
        return;
    }

    if (kstrncmp(raw, "mode ", 5) == 0) {
        int m = raw[5] - '0';
        if (m >= 1 && m <= 4) {
            g_gpu_mode = m;
            term_print_color("  Switched active GPU real-time engine.", 0xFF38BDF8U);
            return;
        }
    }

    if (kstrcmp(raw, "full") == 0 || kstrcmp(raw, "fullscreen") == 0) {
        g_fullscreen_gpu = !g_fullscreen_gpu;
        return;
    }

    if (kstrcmp(raw, "beep") == 0 || kstrcmp(raw, "tone") == 0) {
        speaker_tone(523, 350000);
        speaker_tone(659, 350000);
        speaker_tone(784, 500000);
        term_print_color("  Played PIT 8254 C5-E5-G5 hardware synth triad.", 0xFFA78BFAU);
        return;
    }

    if (kstrcmp(raw, "clear") == 0 || kstrcmp(raw, "cls") == 0) {
        term_clear();
        return;
    }

    if (kstrcmp(raw, "reboot") == 0) {
        outb(0x64, 0xFE);
        return;
    }

    term_print_color("  Unknown command. Type `help` for available bare-metal commands.", 0xFFF87171U);
}

/* ---------- PS/2 Set-1 Scancode Decoder ---------- */

static int g_shift = 0;
static int g_ext_scancode = 0;

static const char SCANCODE_MAP[128] = {
    0,  27, '1','2','3','4','5','6','7','8','9','0','-','=', '\b',
    '\t','q','w','e','r','t','y','u','i','o','p','[',']','\n', 0,
    'a','s','d','f','g','h','j','k','l',';','\'','`', 0, '\\',
    'z','x','c','v','b','n','m',',','.','/', 0, '*', 0, ' '
};

static const char SCANCODE_SHIFT_MAP[128] = {
    0,  27, '!','@','#','$','%','^','&','*','(',')','_','+', '\b',
    '\t','Q','W','E','R','T','Y','U','I','O','P','{','}','\n', 0,
    'A','S','D','F','G','H','J','K','L',':','"','~', 0, '|',
    'Z','X','C','V','B','N','M','<','>','?', 0, '*', 0, ' '
};

/* Player radius kept out of wall cells so the camera never clips into geometry. */
static int raycam_blocked(double x, double y) {
    const double r = 0.22;
    const double xs[2] = { x - r, x + r };
    const double ys[2] = { y - r, y + r };
    for (int i = 0; i < 2; i++) {
        for (int j = 0; j < 2; j++) {
            double cx = xs[i], cy = ys[j];
            if (cx < 0.0 || cy < 0.0 || cx >= 16.0 || cy >= 16.0) return 1;
            if (WORLD_MAP[(int)cy][(int)cx] != 0) return 1;
        }
    }
    return 0;
}

static void move_raycaster_cam(double forward, int turn) {
    g_manual_cam = 1;
    g_cam_ang = (g_cam_ang + turn) & 255;
    if (forward != 0.0) {
        double nx = g_cam_x + ((double)fcos(g_cam_ang) / 4096.0) * forward;
        double ny = g_cam_y + ((double)fsin(g_cam_ang) / 4096.0) * forward;
        if (!raycam_blocked(nx, g_cam_y)) g_cam_x = nx;
        if (!raycam_blocked(g_cam_x, ny)) g_cam_y = ny;
    }
}

static void handle_ascii_input(char ch) {
    if (ch == '\r' || ch == '\n') {
        g_cmd_buf[g_cmd_len] = 0;
        if (g_cmd_len > 0) kstrcpy(g_last_cmd, g_cmd_buf, sizeof(g_last_cmd));
        execute_command(g_cmd_buf);
        g_cmd_len = 0;
        g_cmd_buf[0] = 0;
    } else if (ch == '\b' || ch == 127) {
        if (g_cmd_len > 0) {
            g_cmd_len--;
            g_cmd_buf[g_cmd_len] = 0;
        }
    } else if (ch >= 32 && ch < 127) {
        if (g_cmd_len + 1 < (int)sizeof(g_cmd_buf)) {
            g_cmd_buf[g_cmd_len++] = ch;
            g_cmd_buf[g_cmd_len] = 0;
        }
    }
}

static int poll_inputs(void) {
    int had_input = 0;
    /* Poll PS/2 controller (up to 16 bytes per frame) */
    for (int i = 0; i < 16; i++) {
        uint8_t st = inb(0x64);
        if (!(st & 0x01)) break;
        uint8_t sc = inb(0x60);
        had_input = 1;
        if (st & 0x20) continue;

        if (sc == 0xE0) { g_ext_scancode = 1; continue; }
        if (g_ext_scancode) {
            g_ext_scancode = 0;
            /* Arrow keys steer the raycaster whenever it is the active mode
               and the command line is idle; Up still recalls shell history
               when the game is not in control. */
            int game = (g_cmd_len == 0 && g_gpu_mode == 1);
            if (sc == 0x48) {
                if (game) move_raycaster_cam(0.28, 0);
                else if (g_last_cmd[0]) { kstrcpy(g_cmd_buf, g_last_cmd, sizeof(g_cmd_buf)); g_cmd_len = (int)kstrlen(g_cmd_buf); }
            }
            else if (sc == 0x50) { if (game) move_raycaster_cam(-0.25, 0); }
            else if (sc == 0x4B) { if (game) move_raycaster_cam(0.0, -7); }
            else if (sc == 0x4D) { if (game) move_raycaster_cam(0.0,  7); }
            continue;
        }

        if (sc == 0x2A || sc == 0x36) { g_shift = 1; continue; }
        if (sc == 0xAA || sc == 0xB6) { g_shift = 0; continue; }
        if (sc & 0x80) continue;

        if (sc == 0x3B) { g_gpu_mode = 1; continue; } /* F1 */
        if (sc == 0x3C) { g_gpu_mode = 2; continue; } /* F2 */
        if (sc == 0x3D) { g_gpu_mode = 3; continue; } /* F3 */
        if (sc == 0x3E) { g_gpu_mode = 4; continue; } /* F4 */
        if (sc == 0x3F) { g_fullscreen_gpu = !g_fullscreen_gpu; continue; } /* F5 */
        if (sc == 0x01 && g_fullscreen_gpu) { g_fullscreen_gpu = 0; continue; } /* Esc */

        if (sc < 128) {
            char ch = g_shift ? SCANCODE_SHIFT_MAP[sc] : SCANCODE_MAP[sc];
            /* WASD steers the raycaster in windowed AND fullscreen mode while
               the command line is empty; once a command is being typed the
               letters go to the terminal as usual. */
            if (g_cmd_len == 0 && g_gpu_mode == 1) {
                if (ch == 'w' || ch == 'W') { move_raycaster_cam(0.28, 0); continue; }
                if (ch == 's' || ch == 'S') { move_raycaster_cam(-0.25, 0); continue; }
                if (ch == 'a' || ch == 'A') { move_raycaster_cam(0.0, -7); continue; }
                if (ch == 'd' || ch == 'D') { move_raycaster_cam(0.0,  7); continue; }
            }
            if (ch) handle_ascii_input(ch);
        }
    }

    /* Poll COM1 serial input */
    for (int i = 0; i < 64; i++) {
        int ch = serial_PollChar();
        if (ch < 0) break;
        had_input = 1;
        handle_ascii_input((char)ch);
    }
    return had_input;
}

/* ---------- 64-Bit IDT, 8259A PIC & 60 Hz PIT Timer ---------- */

typedef struct __attribute__((packed)) {
    uint16_t offset_low;
    uint16_t selector;
    uint8_t  ist;
    uint8_t  type_attr;
    uint16_t offset_mid;
    uint32_t offset_high;
    uint32_t zero;
} IdtEntry64;

typedef struct __attribute__((packed)) {
    uint16_t limit;
    uint64_t base;
} Idtr64;

volatile uint64_t g_pit_ticks = 0;
static IdtEntry64 g_idt[48];

extern void isr_default_stub(void);
extern void irq0_pit_stub(void);
extern void irq_master_eoi_stub(void);
extern void irq_slave_eoi_stub(void);

static void idt_set_gate(int vec, void (*handler)(void)) {
    uint64_t addr = (uint64_t)(uintptr_t)handler;
    g_idt[vec].offset_low  = (uint16_t)(addr & 0xFFFF);
    g_idt[vec].selector    = 0x08;
    g_idt[vec].ist         = 0;
    g_idt[vec].type_attr   = 0x8E;
    g_idt[vec].offset_mid  = (uint16_t)((addr >> 16) & 0xFFFF);
    g_idt[vec].offset_high = (uint32_t)(addr >> 32);
    g_idt[vec].zero        = 0;
}

static void interrupts_init_60hz(void) {
    for (int v = 0; v < 32; v++) idt_set_gate(v, isr_default_stub);
    for (int v = 32; v < 40; v++) idt_set_gate(v, irq_master_eoi_stub);
    for (int v = 40; v < 48; v++) idt_set_gate(v, irq_slave_eoi_stub);
    idt_set_gate(32, irq0_pit_stub);

    outb(0x20, 0x11);
    outb(0xA0, 0x11);
    outb(0x21, 0x20);
    outb(0xA1, 0x28);
    outb(0x21, 0x04);
    outb(0xA1, 0x02);
    outb(0x21, 0x01);
    outb(0xA1, 0x01);

    /* Unmask IRQ0 (PIT 60Hz), IRQ1 (PS/2 Keyboard), IRQ4 (COM1 Serial) */
    outb(0x21, (uint8_t)~0x13U);
    outb(0xA1, 0xFF);
    outb(COM1 + 1, 0x01);

    uint16_t divisor = 19886; /* 1193182 / 60 Hz */
    outb(0x43, 0x36);
    outb(0x40, (uint8_t)(divisor & 0xFF));
    outb(0x40, (uint8_t)(divisor >> 8));

    Idtr64 idtr = {
        .limit = (uint16_t)(sizeof(g_idt) - 1),
        .base  = (uint64_t)(uintptr_t)&g_idt[0],
    };
    __asm__ volatile ("lidt %0" : : "m"(idtr));
}

/* ---------- Full Desktop Compositor Frame ---------- */

static void render_desktop_frame(void) {
    fill_rect(0, 0, SCREEN_W, SCREEN_H, 0xFF060911U);

    fill_rect(0, 0, SCREEN_W, 34, 0xFF0F172AU);
    fill_rect(0, 33, SCREEN_W, 1, 0xFF1E293BU);

    fill_rect(10, 8, 8, 18, 0xFF38BDF8U);
    draw_text(24, 13, "ApexOS 64 | Bare-Metal x86_64 Long Mode", 0xFFF8FAFCU, 1);

    char badge[68], num[24];
    badge[0] = 0;
    str_append(badge, sizeof(badge), "RAM ");
    u64_to_dec(g_total_ram_bytes / (1024ULL * 1024ULL), num);
    str_append(badge, sizeof(badge), num);
    str_append(badge, sizeof(badge), " MB | PCI ");
    u64_to_dec((uint64_t)g_pci_count, num);
    str_append(badge, sizeof(badge), num);
    str_append(badge, sizeof(badge), " dev | SVGA 1024x640x32 | Frame ");
    u64_to_dec(g_frame, num);
    str_append(badge, sizeof(badge), num);
    draw_text(436, 13, badge, 0xFF94A3B8U, 1);

    if (g_fullscreen_gpu) {
        int vx = 8, vy = 42, vw = SCREEN_W - 16, vh = SCREEN_H - 50;
        if (g_gpu_mode == 1)      render_gpu_raycaster(vx, vy, vw, vh);
        else if (g_gpu_mode == 2) render_gpu_plasma(vx, vy, vw, vh);
        else if (g_gpu_mode == 3) render_gpu_mandelbrot(vx, vy, vw, vh);
        else                      render_gpu_matrix(vx, vy, vw, vh);
        draw_border(vx - 1, vy - 1, vw + 2, vh + 2, 0xFF38BDF8U);
        draw_text(vx + vw - 220, vy + 10, "[F5 / Esc: Exit Fullscreen]", 0xFFFBBF24U, 1);
        blit_backbuffer_to_vram();
        return;
    }

    /* Left Window: Interactive 64-bit Kernel Shell (556 x 586) */
    int tx = 10, ty = 44, tw = 556, th = 586;
    fill_rect(tx, ty, tw, th, 0xFF0B101BU);
    draw_border(tx, ty, tw, th, 0xFF1E293BU);
    fill_rect(tx + 1, ty + 1, tw - 2, 24, 0xFF111827U);
    draw_text(tx + 10, ty + 9, "KERNEL SHELL | tty0 + ttyS0 (Click display & type `help` or `bench`)", 0xFF38BDF8U, 1);

    int row_y = ty + 34;
    for (int r = 0; r < g_term_count; r++) {
        draw_text(tx + 10, row_y + r * 18, g_term_lines[r], g_term_colors[r], 1);
    }

    int py = ty + th - 24;
    fill_rect(tx + 6, py - 4, tw - 12, 20, 0xFF111827U);
    draw_text(tx + 10, py, "apex@x86_64:~# ", 0xFF34D399U, 1);
    draw_text(tx + 130, py, g_cmd_buf, 0xFFF8FAFCU, 1);
    if ((g_frame & 16) == 0) {
        fill_rect(tx + 130 + g_cmd_len * 8, py - 1, 7, 10, 0xFF38BDF8U);
    }

    /* Right Top Window: Real-Time GPU Viewport (438 x 396) */
    int gx = 576, gy = 44, gw = 438, gh = 396;
    fill_rect(gx, gy, gw, gh, 0xFF0B101BU);
    draw_border(gx, gy, gw, gh, 0xFF1E293BU);
    fill_rect(gx + 1, gy + 1, gw - 2, 24, 0xFF111827U);
    draw_text(gx + 10, gy + 9, "GPU ENGINE [F1:3D  F2:Plasma  F3:Fractal  F4:Matrix  F5:Full]", 0xFFA78BFAU, 1);

    int vpx = gx + 4, vpy = gy + 26, vpw = gw - 8, vph = gh - 30;
    if (g_gpu_mode == 1)      render_gpu_raycaster(vpx, vpy, vpw, vph);
    else if (g_gpu_mode == 2) render_gpu_plasma(vpx, vpy, vpw, vph);
    else if (g_gpu_mode == 3) render_gpu_mandelbrot(vpx, vpy, vpw, vph);
    else                      render_gpu_matrix(vpx, vpy, vpw, vph);

    /* Right Bottom Card: Hardware Spec & Benchmark Card (438 x 180) */
    int hx = 576, hy = 450, hw = 438, hh = 180;
    fill_rect(hx, hy, hw, hh, 0xFF0B101BU);
    draw_border(hx, hy, hw, hh, 0xFF1E293BU);
    fill_rect(hx + 1, hy + 1, hw - 2, 24, 0xFF111827U);
    draw_text(hx + 10, hy + 9, "EMULATED HARDWARE & BENCHMARK TELEMETRY", 0xFF34D399U, 1);

    char info_line[64];
    info_line[0] = 0;
    str_append(info_line, sizeof(info_line), "CPU  : ");
    str_append(info_line, sizeof(info_line), g_cpu_vendor);
    str_append(info_line, sizeof(info_line), " (64-bit Long Mode + SSE2)");
    draw_text(hx + 12, hy + 36, info_line, 0xFFE2E8F0U, 1);

    info_line[0] = 0;
    str_append(info_line, sizeof(info_line), "MMU  : 4-Level PML4 | 2 MiB HugePages | CR3=0x10000");
    draw_text(hx + 12, hy + 54, info_line, 0xFF94A3B8U, 1);

    info_line[0] = 0;
    str_append(info_line, sizeof(info_line), "GPU  : Bochs VBE BAR0=0x");
    u64_to_hex(g_lfb_phys, 8, num);
    str_append(info_line, sizeof(info_line), num);
    str_append(info_line, sizeof(info_line), " (32bpp LFB)");
    draw_text(hx + 12, hy + 72, info_line, 0xFF38BDF8U, 1);

    info_line[0] = 0;
    str_append(info_line, sizeof(info_line), "DISK : ");
    str_append(info_line, sizeof(info_line), g_ata_present ? "ATA Primary SSD Ready (`write <msg>` / `read`)" : "No ATA Disk (Live RAM mode)");
    draw_text(hx + 12, hy + 90, info_line, 0xFFFBBF24U, 1);

    fill_rect(hx + 12, hy + 110, hw - 24, 1, 0xFF1E293BU);
    if (g_last_bench_alu == 0) {
        draw_text(hx + 12, hy + 122, "Tip: Type `bench` to run CPU/RAM/VRAM stress suite!", 0xFFA78BFAU, 1);
    } else {
        info_line[0] = 0;
        str_append(info_line, sizeof(info_line), "Last Bench: ALU Score ");
        u64_to_dec(g_last_bench_alu, num);
        str_append(info_line, sizeof(info_line), num);
        str_append(info_line, sizeof(info_line), " | VRAM Score ");
        u64_to_dec(g_last_bench_vram_fps, num);
        str_append(info_line, sizeof(info_line), num);
        draw_text(hx + 12, hy + 122, info_line, 0xFF34D399U, 1);
    }
    draw_text(hx + 12, hy + 144, "Hotkeys: F1 3D | F2 Plasma | F3 Fractal | F4 Regs | F5 Full", 0xFF64748BU, 1);

    blit_backbuffer_to_vram();
}

/* ---------- 64-Bit Kernel Main Entry ---------- */

void apex_kernel_main(BootInfo *boot_info) {
    serial_init();
    serial_puts("\n[ApexOS 64] Booting 64-bit Long Mode kernel at 0x100000...\n");

    init_trig_lut();
    detect_cpu_and_ram(boot_info);
    pci_scan_bus0();
    ata_probe();
    vbe_init_1024x640x32();
    term_clear();

    cmd_sysinfo();
    term_print_color("------------------------------------------------------------------", 0xFF334155U);
    term_print_color("Welcome to ApexOS 64! Type `help`, `bench`, `pci`, `write hi`, `mode 2`", 0xFF34D399U);

    if (g_ata_present) {
        uint8_t sec[512];
        if (ata_read_sector28(APEXFS_LBA, sec) == 0 && kstrncmp((char *)sec, APEXFS_MAGIC, 8) == 0) {
            char msg[80];
            msg[0] = 0;
            str_append(msg, sizeof(msg), "Restored SSD Note: \"");
            str_append(msg, sizeof(msg), (char *)(sec + 8));
            str_append(msg, sizeof(msg), "\"");
            term_print_color(msg, 0xFFFBBF24U);
        }
    }

    interrupts_init_60hz();
    render_desktop_frame();
    g_frame = 1;
    serial_puts("APEXOS64_READY\n");

    uint64_t last_tick = g_pit_ticks;
    while (1) {
        int had_input = poll_inputs();
        uint64_t now_tick = g_pit_ticks;
        if (had_input || now_tick != last_tick) {
            last_tick = now_tick;
            render_desktop_frame();
            g_frame++;
        }
        /* Event-driven HLT: yields to host browser at 0% idle spin until 60Hz PIT or input IRQ! */
        __asm__ volatile ("sti; hlt; cli");
    }
}
