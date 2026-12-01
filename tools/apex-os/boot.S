/*
 * ApexOS 64 — Stage-1 Linux bzImage Setup Header & 16->32->64-bit Trampoline
 * Loaded by v86_64 at physical 0x80000 (setup, 4 sectors = 2048 bytes).
 * Protected/Long-mode payload is loaded by v86_64 at physical 0x100000.
 */

.code16
.section .text
.global setup_start
setup_start:
    /* Sector 0 (0x000..0x1FF): Boot parameter block + setup header fields */
    .org 0x000
    cli
    ljmp $0x8000, $real_mode_entry

    .org 0x1f1
setup_sects:
    .byte 3                     /* 3 setup sectors => (1 + 3) * 512 = 2048 bytes */
root_flags:
    .word 1
syssize:
    .long 0x4000
ram_size:
    .word 0
vid_mode:
    .word 0xffff
root_dev:
    .word 0
boot_flag:
    .word 0xaa55

    /* Sector 1 (0x200..0x3FF): Linux boot protocol 2.15 ("HdrS") entry */
    .org 0x200
    jmp start_of_setup          /* 2-byte short jump over header */
    .ascii "HdrS"               /* 0x202: magic */
    .word 0x020f                /* 0x206: version 2.15 */
    .long 0                     /* 0x208: realmode_swtch */
    .word 0                     /* 0x20c: start_sys_seg */
    .word 0                     /* 0x20e: kernel_version */
    .byte 0xff                  /* 0x210: type_of_loader */
    .byte 0x01                  /* 0x211: loadflags = LOADED_HIGH (payload -> 0x100000) */
    .word 0                     /* 0x212: setup_move_size */
    .long 0x100000              /* 0x214: code32_start */
    .long 0                     /* 0x218: ramdisk_image */
    .long 0                     /* 0x21c: ramdisk_size */
    .long 0                     /* 0x220: bootsect_kludge */
    .word 0xde00                /* 0x224: heap_end_ptr */
    .byte 0                     /* 0x226: ext_loader_ver */
    .byte 0                     /* 0x227: ext_loader_type */
    .long 0                     /* 0x228: cmd_line_ptr (filled by v86) */
    .long 0x7fffffff            /* 0x22c: initrd_addr_max */
    .long 0x100000              /* 0x230: kernel_alignment */
    .byte 0                     /* 0x234: relocatable_kernel */
    .byte 0                     /* 0x235: min_alignment */
    .word 0x0001                /* 0x236: xloadflags = XLF_KERNEL_64 */
    .long 2047                  /* 0x238: cmdline_size */
    .long 0                     /* 0x23c: hardware_subarch */
    .quad 0                     /* 0x240: hardware_subarch_data */
    .long 0                     /* 0x248: payload_offset */
    .long 0                     /* 0x24c: payload_length */
    .quad 0                     /* 0x250: setup_data */
    .quad 0x100000              /* 0x258: pref_address */
    .long 0x400000              /* 0x260: init_size */
    .long 0                     /* 0x264: handover_offset */

start_of_setup:
    /* Normalize CS = 0x8000 so all offsets match 0x000..0x7FF from 0x80000 */
    ljmp $0x8000, $real_mode_entry

real_mode_entry:
    cli
    cld
    movw $0x8000, %ax
    movw %ax, %ds
    movw %ax, %ss
    movw $0xfff0, %sp

    /* Store BootInfo header at physical 0x0000:0x7000 */
    xorw %ax, %ax
    movw %ax, %es
    movl $0x58455041, %es:0x7000    /* Magic "APEX" */
    movl $0, %es:0x7004             /* E820 entry count */

    /* Copy cmd_line_ptr (at DS:0x0228) into BootInfo[0x7008] */
    movl 0x0228, %eax
    movl %eax, %es:0x7008

    /* Query BIOS INT 15h, EAX=0xE820 memory map into 0x0000:0x7100 */
    xorl %ebx, %ebx
    movw $0x7100, %di
    xorw %bp, %bp
e820_loop:
    movl $0x534d4150, %edx          /* "SMAP" */
    movl $0x0000e820, %eax
    movl $24, %ecx
    movl $1, %es:20(%di)
    int $0x15
    jc e820_done
    cmpl $0x534d4150, %eax
    jne e820_done
    jcxz e820_next
    incw %bp
    addw $24, %di
    cmpw $32, %bp
    jae e820_done
e820_next:
    testl %ebx, %ebx
    jnz e820_loop
e820_done:
    movzwl %bp, %eax
    movl %eax, %es:0x7004

    /* Fast A20 enable via port 0x92 */
    inb $0x92, %al
    orb $0x02, %al
    andb $0xfe, %al
    outb %al, $0x92

    /* Mask all 8259 PIC IRQs while transitioning modes */
    movb $0xff, %al
    outb %al, $0xa1
    outb %al, $0x21

    /* Load 32-bit GDT and switch to 32-bit Protected Mode */
    lgdtl gdt32_desc
    movl %cr0, %eax
    orl $0x00000001, %eax
    movl %eax, %cr0
    ljmpl $0x08, $(0x80000 + pm32_entry)

    .align 8
gdt32:
    .quad 0x0000000000000000
    .quad 0x00cf9a000000ffff        /* 0x08: 32-bit flat code */
    .quad 0x00cf92000000ffff        /* 0x10: 32-bit flat data */
gdt32_desc:
    .word (gdt32_desc - gdt32 - 1)
    .long (0x80000 + gdt32)

    .align 8
gdt64:
    .quad 0x0000000000000000
    .quad 0x00af9a000000ffff        /* 0x08: 64-bit Long Mode code (L=1, D=0) */
    .quad 0x00cf92000000ffff        /* 0x10: 64-bit data */
gdt64_desc:
    .word (gdt64_desc - gdt64 - 1)
    .long (0x80000 + gdt64)

.code32
pm32_entry:
    movw $0x10, %ax
    movw %ax, %ds
    movw %ax, %es
    movw %ax, %fs
    movw %ax, %gs
    movw %ax, %ss
    movl $0x7c000, %esp

    /*
     * Build 64-bit 4-Level Page Tables at physical 0x10000..0x25FFF (88 KB):
     *   0x10000: PML4  (entry 0 -> PDPT at 0x11000)
     *   0x11000: PDPT  (entries 0..19 -> 20 PDs at 0x12000..0x25000 = 0..20 GiB!)
     *   0x12000..0x25FFF: 20 Page Directories = 10,240 x 2 MiB huge pages (0..20 GiB 1:1!)
     *   Covers low RAM (0..3 GiB), 256 MB Bochs SVGA LFB @ 0xE0000000, PCI MMIO,
     *   AND the full 13 GiB high-memory region (4..17 GiB) in 16 GB v86-mem64.wasm!
     */
    movl $0x10000, %edi
    xorl %eax, %eax
    movl $(90112 / 4), %ecx
    rep stosl

    /* PML4[0] -> 0x11000 | Present | RW */
    movl $0x11003, 0x10000

    /* PDPT[0..19] -> 0x12000 .. 0x25000 | Present | RW */
    movl $0x11000, %edi
    movl $0x12003, %eax
    movl $20, %ecx
1:
    movl %eax, (%edi)
    addl $0x1000, %eax
    addl $8, %edi
    decl %ecx
    jnz 1b

    /* Fill 10,240 x 2 MiB PDEs across 0x12000..0x25FFF (20 GiB physical 1:1) */
    movl $0x12000, %edi
    movl $0x00000083, %eax          /* low dword: 0 + Present | RW | PS(2MB) */
    xorl %edx, %edx                 /* high dword of 64-bit physical address */
    movl $10240, %ecx
2:
    movl %eax, (%edi)
    movl %edx, 4(%edi)
    addl $0x00200000, %eax
    adcl $0, %edx
    addl $8, %edi
    decl %ecx
    jnz 2b

    /* Point CR3 to PML4 at 0x10000 */
    movl $0x10000, %eax
    movl %eax, %cr3

    /* Enable PAE + SSE/XMM (CR4.PAE | CR4.OSFXSR | CR4.OSXMMEXCPT) */
    movl %cr4, %eax
    orl $0x00000620, %eax
    movl %eax, %cr4

    /* Set IA32_EFER.LME (bit 8) to enable x86_64 Long Mode */
    movl $0xc0000080, %ecx
    rdmsr
    orl $0x00000100, %eax
    wrmsr

    /* Enable Paging (CR0.PG) + x87/SSE (CR0.MP, clear CR0.EM) */
    movl %cr0, %eax
    andl $~0x00000004, %eax
    orl $0x80000003, %eax
    movl %eax, %cr0

    /* Load 64-bit GDT and far-jump to 64-bit kernel entry at 0x100000 */
    lgdtl (0x80000 + gdt64_desc)
    ljmpl $0x08, $0x100000

    /* Pad setup binary to exact 4 sectors = 2048 bytes (0x800) */
    .org 0x800
