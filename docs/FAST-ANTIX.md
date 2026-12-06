# Faster antiX: run locally with QEMU/KVM

The website's v86 CPU is single-core 32-bit software emulation. It cannot emulate
an i7-7700, enable KVM in the browser, or guarantee a fast antiX boot. This optional
launcher runs a **separate local VM**, not a browser VM. QEMU with KVM uses your
real CPU's virtualization support and multiple vCPUs; it does not manufacture an
i7 or guarantee i7 performance. Speed depends on your host, storage and guest.

## Requirements

- A Linux x86-64 host, with Intel VT-x or AMD-V enabled in firmware and KVM available.
  If Linux itself is a VM, nested virtualization must be enabled by the outer host.
- QEMU's x86 system emulator, `qemu-img`, a graphical display backend, Node.js 20+,
  and an antiX ISO you obtained and verified from the official antiX project. Both
  32-bit and 64-bit x86 antiX images can be used here. The ISO stays on your computer.
- Enough free host RAM and disk space. The default is 2 GiB RAM and 2 vCPUs; don't
  allocate more resources than your host can spare.

On Debian/Ubuntu hosts, for example: `sudo apt install qemu-system-x86 qemu-utils`.
Check `ls -l /dev/kvm`; your user needs read/write access. Follow your distro's KVM
permissions instructions and re-login if needed. If KVM is unavailable, the launcher
stops rather than quietly running slowly. `--allow-tcg` explicitly allows software
emulation, which may be much slower. macOS and Windows users can use their native
QEMU acceleration or a desktop hypervisor such as VirtualBox instead; this launcher
currently supports Linux x86-64 only. This does not install anything on GitHub Pages.

## Live antiX

From the repository directory, replace the path with your actual ISO:

```sh
node tools/antix-vm.mjs --iso /path/to/antiX.iso --memory 2048 --cpus 2
```

A separate QEMU window opens. A live session without a disk is temporary. No ISO is
included or downloaded by the launcher. Guest networking uses QEMU user-mode NAT;
no inbound ports are forwarded. The default QEMU display is not a physical GPU and
3D acceleration is not promised.

## Install to a persistent virtual disk

```sh
# Creates a new sparse qcow2 file; refuses to overwrite an existing path.
node tools/antix-vm.mjs --create-disk ./antix.qcow2 --size 20G
node tools/antix-vm.mjs --iso /path/to/antiX.iso --disk ./antix.qcow2
```

Use the antiX installer inside the VM and choose the **virtual** disk. The disk file
can grow up to its virtual capacity plus metadata; monitor free space on the host.
After installation, shut down the guest and start from the disk (without the ISO):

```sh
node tools/antix-vm.mjs --disk ./antix.qcow2
```

Do not run two VMs on the same disk at once. Back up the qcow2 file while the VM is
shut down. Closing the QEMU window without a guest shutdown can lose data. The launcher
only attaches existing disks as qcow2; it never formats a host partition. Use
`--boot disk` with both images attached to boot an installed disk instead of the ISO.
See `node tools/antix-vm.mjs --help` for all options.

This repository's browser session snapshots and v86 disk images are separate and
are not automatically compatible with this VM. No actual antiX image is shipped or
boot-verified by this launcher; if a specific image fails, consult its release notes.
