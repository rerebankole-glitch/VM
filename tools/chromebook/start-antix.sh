#!/usr/bin/env bash
# A local interactive wrapper; no downloads or installations are performed.
set -u
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
LAUNCHER="$SCRIPT_DIR/antix-vm.mjs"
DISK_DIR="$HOME/antiX-VM"
DISK="$DISK_DIR/antix.qcow2"
MEMORY=${ANTIX_MEMORY_MB:-2048}
CPUS=${ANTIX_CPUS:-2}

if [ "$(uname -s)" != Linux ] || [ "$(uname -m)" != x86_64 ]; then
    echo 'This launcher needs a 64-bit Intel/AMD Linux environment. ARM Chromebooks are not supported.' >&2
    exit 1
fi
for command in node qemu-system-x86_64; do
    if ! command -v "$command" >/dev/null 2>&1; then
        echo "Missing $command. Open README.txt and follow the install steps." >&2
        exit 1
    fi
done
if [ ! -f "$LAUNCHER" ]; then echo 'Missing antix-vm.mjs. Extract the complete ZIP first.' >&2; exit 1; fi

run_vm() {
    local args=("$@" --memory "$MEMORY" --cpus "$CPUS")
    if [ ! -r /dev/kvm ] || [ ! -w /dev/kvm ]; then
        echo
        echo 'Hardware acceleration (KVM) is not accessible in this Linux environment.'
        echo 'Software emulation may be VERY slow; it will not be an i7-class VM.'
        read -r -p 'Continue anyway? Type yes to continue: ' answer || return 1
        if [ "$answer" != yes ]; then echo 'Cancelled. No VM was started.'; return 0; fi
        args+=(--allow-tcg)
    fi
    node "$LAUNCHER" "${args[@]}"
}

ask_iso() {
    echo 'Move your antiX ISO to Linux files, then enter its full Linux path.'
    echo "Example: $HOME/antiX.iso"
    read -r -p 'ISO path: ' ISO || return 1
    if [ ! -f "$ISO" ]; then echo 'ISO not found. Use a full Linux path (do not type ~).' >&2; return 1; fi
}

cat <<'INTRO'
antiX VM for Chromebook Linux
This opens a separate QEMU window, not the browser VM.
1. Try the antiX live ISO (changes are temporary)
2. Install antiX to a persistent virtual disk
3. Start the installed antiX disk
4. Exit
INTRO
read -r -p 'Choose 1, 2, 3 or 4: ' choice || exit 1
case "$choice" in
    1) ask_iso || exit 1; run_vm --iso "$ISO" ;;
    2)
        ask_iso || exit 1
        if [ -e "$DISK" ]; then
            echo "Existing virtual disk: $DISK"
            echo 'The antiX installer can overwrite its contents.'
            read -r -p 'Use this disk? Type yes to continue: ' answer || exit 1
            [ "$answer" = yes ] || { echo 'Cancelled.'; exit 0; }
        else
            if ! command -v qemu-img >/dev/null 2>&1; then echo 'Missing qemu-img; install qemu-utils first.' >&2; exit 1; fi
            echo "Create a 20 GiB virtual disk at $DISK? It grows as used."
            echo 'Ensure Linux storage has enough free space before installing.'
            read -r -p 'Type yes to create it: ' answer || exit 1
            [ "$answer" = yes ] || { echo 'Cancelled.'; exit 0; }
            mkdir -p "$DISK_DIR" || exit 1
            node "$LAUNCHER" --create-disk "$DISK" --size 20G || exit 1
        fi
        echo 'In the installer, choose the virtual disk. Shut down the guest when installation is complete.'
        run_vm --iso "$ISO" --disk "$DISK" ;;
    3)
        if [ ! -f "$DISK" ]; then echo "No installed disk at $DISK. Choose option 2 first." >&2; exit 1; fi
        run_vm --disk "$DISK" ;;
    4) echo 'Goodbye.' ;;
    *) echo 'Invalid choice.' >&2; exit 1 ;;
esac
