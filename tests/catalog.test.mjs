import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    ANTIX_BOOT_PRESETS,
    ANTIX_EDITIONS,
    CATALOG,
    COMPATIBLE_OS_MATRIX,
    DEFAULT_EDITION_ID,
    HARDWARE_CEILINGS,
    getDefaultEntry,
    getEntry,
} from "../app/catalog.js";
import { DISK_CHOICES_GB, MEMORY_CHOICES_MB, VGA_CHOICES_MB } from "../app/engine.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("catalog includes dedicated antiX Linux editions and custom bare-metal ApexOS 64", () => {
    assert.ok(ANTIX_EDITIONS.length >= 4, "expected >=4 antiX Linux editions");
    assert.ok(CATALOG.length >= 5, "expected antiX editions + ApexOS 64");

    const ids = new Set();
    for (const entry of CATALOG) {
        assert.ok(!ids.has(entry.id), `duplicate id ${entry.id}`);
        ids.add(entry.id);

        assert.ok(["i386", "x86_64"].includes(entry.arch), `${entry.id} has invalid arch ${entry.arch}`);
        assert.ok(MEMORY_CHOICES_MB.includes(entry.ramMB), `${entry.id} ramMB ${entry.ramMB} not in MEMORY_CHOICES_MB`);
        assert.ok(VGA_CHOICES_MB.includes(entry.vgaMB), `${entry.id} vgaMB ${entry.vgaMB} not in VGA_CHOICES_MB`);
        assert.ok(DISK_CHOICES_GB.includes(entry.diskGB), `${entry.id} diskGB ${entry.diskGB} not in DISK_CHOICES_GB`);
        assert.equal(entry.acpi, true, `${entry.id} should enable ACPI by default`);

        if (entry.kind === "antix") {
            assert.ok(entry.id.startsWith("antix-"), `non-antiX id found: ${entry.id}`);
            assert.match(entry.name, /^antiX\b/, `non-antiX name found: ${entry.name}`);
            assert.ok(entry.relayMirrors.length > 0, `${entry.id} must configure HTTPS relay mirrors`);
            assert.ok(entry.links.length > 0, `${entry.id} must provide official download links`);
        } else if (entry.kind === "custom-os") {
            assert.equal(entry.id, "apex-os-64");
            const binPath = path.join(ROOT, entry.localBzImageUrl);
            assert.ok(fs.existsSync(binPath), `missing compiled ApexOS 64 binary at ${entry.localBzImageUrl}`);
            const bin = fs.readFileSync(binPath);
            assert.equal(bin.toString("ascii", 0x202, 0x206), "HdrS", "ApexOS 64 binary must have Linux bzImage HdrS header");
        }
    }
});

test("both 32-bit i386 and 64-bit x86_64 antiX editions plus OS compatibility matrix are available", () => {
    assert.ok(ANTIX_EDITIONS.some((e) => e.arch === "i386"), "missing 32-bit antiX edition");
    assert.ok(ANTIX_EDITIONS.some((e) => e.arch === "x86_64"), "missing 64-bit antiX edition");
    const def = getDefaultEntry();
    assert.equal(def.id, DEFAULT_EDITION_ID);
    assert.ok(def.streamUrls.length > 0, "default antiX edition should support direct CORS streaming");
    assert.equal(getEntry("non-existent"), null);

    assert.ok(COMPATIBLE_OS_MATRIX.length >= 5, "expected complete OS compatibility matrix");
    assert.ok(HARDWARE_CEILINGS.length >= 5, "expected verified v86_64 hardware ceiling breakdown");
});

test("antiX boot cheatcode presets are US-ASCII and non-empty", () => {
    assert.ok(ANTIX_BOOT_PRESETS.length >= 3);
    for (const preset of ANTIX_BOOT_PRESETS) {
        assert.ok(preset.id && preset.label && preset.params.trim());
        assert.doesNotMatch(preset.params, /[^\x20-\x7e]/);
    }
});
