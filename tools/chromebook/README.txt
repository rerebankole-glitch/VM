antiX VM launcher for Chromebook
===============================

This ZIP is a launcher, NOT a ready-made antiX VM: the antiX ISO is not
included. You need to download an official antiX x86 ISO separately. This
launcher runs QEMU in Chromebook's Linux development environment, in its own
window. It does not replace or accelerate the website's browser VM.

IMPORTANT: Many Chromebook Linux environments do not expose /dev/kvm. Without
KVM this will use slow software emulation only if you explicitly agree; it may
be as slow as or slower than the browser VM. There is no setting here that can
create an i7 CPU or guarantee fast antiX boots. The launcher needs an Intel or
AMD x86-64 Chromebook; ARM Chromebooks are not supported. Your Chromebook must
support Linux development environment and Linux GUI applications.

Getting started
---------------
1. In Chromebook Settings, enable the Linux development environment. Give its
   Linux storage sufficient space: an installed antiX system may need many GB.
2. Extract the ZIP using the Files app, then move the extracted folder into
   Linux files. Move your verified antiX ISO into Linux files too. Obtain it
   from the official antiX download site: https://antixlinux.com/download/
3. Open the Terminal app and select Linux. Install prerequisites (you will be
   asked for confirmation; internet and admin permission are needed):

      sudo apt update
      sudo apt install nodejs qemu-system-x86 qemu-utils

   Node.js must be version 18.14 or newer (check with node --version). Some Linux
   releases may require upgrading Node through their supported package sources.
4. In Terminal, change to the extracted folder. For example, if the folder in
   Linux files is named antiX-Chromebook:

      cd ~/antiX-Chromebook
      bash start-antix.sh

   Enter the actual folder name if yours differs. Choose option 1 for a live
   session, or option 2 to create a virtual disk and use antiX's installer.
   Enter the ISO's full path, e.g. /home/YOUR-LINUX-USERNAME/antiX.iso. You can
   see your Linux home path by running: echo "$HOME"
5. If you installed antiX, shut down the guest normally, rerun the launcher,
   and choose option 3. Your virtual disk is ~/antiX-VM/antix.qcow2. Back it up
   when the VM is shut down; never run two VMs using the same disk at once.

Troubleshooting and performance
-------------------------------
* KVM unavailable: Linux on ChromeOS may not permit nested virtualization,
  even if the Chromebook CPU supports virtualization. The launcher asks before
  falling back to slow software emulation. For a genuinely faster VM you may
  need a compatible Linux PC or a remote VM; do not change firmware security
  settings based solely on this guide.
* Defaults: 2 vCPUs, 2048 MiB guest RAM. If the Chromebook has little RAM, try
  ANTIX_MEMORY_MB=1024 bash start-antix.sh. More RAM/cores do not fix missing
  KVM, and assigning too much can slow or crash the host.
* You need a graphical Linux session; running from a headless terminal will not
  show the QEMU window. Guest networking uses QEMU's user-mode NAT.
* An ISO live session without installation is temporary. Installing to the
  virtual disk uses host storage; the virtual disk can grow up to 20 GiB plus
  metadata. The launcher will not overwrite an existing disk file itself, but
  the guest installer can erase it after you confirm its use.
* This package hasn't been tested on your Chromebook or with your antiX ISO.
  No actual guest ISO is bundled; follow antiX's checksum verification guidance.
