#!/usr/bin/env bash
# Build a small redistributable launcher, without bundling an OS image.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
OUTPUT=${1:-"$ROOT/antiX-Chromebook.zip"}
case "$OUTPUT" in /*) ;; *) OUTPUT="$PWD/$OUTPUT" ;; esac
if [ -e "$OUTPUT" ]; then echo "Refusing to overwrite $OUTPUT" >&2; exit 1; fi
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/antiX-Chromebook"
cp "$ROOT/tools/chromebook/start-antix.sh" "$TMP/antiX-Chromebook/"
cp "$ROOT/tools/chromebook/README.txt" "$TMP/antiX-Chromebook/"
cp "$ROOT/tools/antix-vm.mjs" "$TMP/antiX-Chromebook/"
cp "$ROOT/LICENSE" "$TMP/antiX-Chromebook/"
(cd "$TMP" && zip -q -r "$OUTPUT" antiX-Chromebook)
echo "Created $OUTPUT"
