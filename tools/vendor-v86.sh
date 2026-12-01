#!/usr/bin/env bash
# Refresh the vendored v86_64 runtime in assets/v86/ (including v86-mem64.wasm).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${ROOT}/assets/v86"
REPO="${1:-pmalacho-mit/v86_64}"
REF="${2:-master}"

echo "Refreshing assets/v86 from ${REPO}@${REF}…"
mkdir -p "${DEST}"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

curl -fsSL "https://codeload.github.com/${REPO}/tar.gz/${REF}" | tar -xz -C "${TMP}" --strip-components=1

cp -f "${TMP}/bios/seabios.bin"  "${DEST}/seabios.bin"
cp -f "${TMP}/bios/vgabios.bin"  "${DEST}/vgabios.bin"
cp -f "${TMP}/bios/COPYING.LESSER" "${DEST}/COPYING.LESSER"
cp -f "${TMP}/LICENSE"           "${DEST}/LICENSE-v86.txt"
[[ -f "${TMP}/v86.d.ts" ]] && cp -f "${TMP}/v86.d.ts" "${DEST}/v86.d.ts"

if [[ -d "${TMP}/build" ]]; then
    for f in libv86.js v86.wasm v86-fallback.wasm v86-mem64.wasm; do
        [[ -f "${TMP}/build/${f}" ]] && cp -f "${TMP}/build/${f}" "${DEST}/${f}"
    done
fi

echo "0.6.0" > "${DEST}/VERSION"
ls -lh "${DEST}"
