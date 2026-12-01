/*
 * ApexOS 64 — 64-bit Long Mode Entry Point & Hardware Interrupt Stubs
 */

.code64
.section .text.entry, "ax"
.global _start64
.global isr_default_stub
.global irq0_pit_stub
.global irq_master_eoi_stub
.global irq_slave_eoi_stub
.extern apex_kernel_main
.extern g_pit_ticks
.extern __bss_start
.extern __bss_end

_start64:
    cli
    cld
    movw $0x10, %ax
    movw %ax, %ds
    movw %ax, %es
    movw %ax, %fs
    movw %ax, %gs
    movw %ax, %ss

    /* Set 64-bit kernel stack at 7.5 MiB (0x780000), 16-byte aligned */
    movq $0x780000, %rsp
    xorq %rbp, %rbp

    /* Initialize x87 FPU & SSE */
    fninit

    /* Zero .bss */
    leaq __bss_start(%rip), %rdi
    leaq __bss_end(%rip), %rcx
    subq %rdi, %rcx
    shrq $3, %rcx
    xorq %rax, %rax
    rep stosq

    /* Pass BootInfo pointer (physical 0x7000) in RDI */
    movq $0x7000, %rdi
    call apex_kernel_main

1:
    sti
    hlt
    jmp 1b

    .align 16
isr_default_stub:
    iretq

    .align 16
irq0_pit_stub:
    pushq %rax
    incq g_pit_ticks(%rip)
    movb $0x20, %al
    outb %al, $0x20
    popq %rax
    iretq

    .align 16
irq_master_eoi_stub:
    pushq %rax
    movb $0x20, %al
    outb %al, $0x20
    popq %rax
    iretq

    .align 16
irq_slave_eoi_stub:
    pushq %rax
    movb $0x20, %al
    outb %al, $0xa0
    outb %al, $0x20
    popq %rax
    iretq
