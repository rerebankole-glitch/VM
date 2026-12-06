#!/usr/bin/env node
// Build one file://-friendly HTML launcher; no server, ISO, or dependencies.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const base64 = (file) => fs.readFileSync(path.join(root, file)).toString("base64");
const stripExports = (source) => source.replace(/^export (const|class|function) /gm, "$1 ");
const safeScript = (source) => source.replace(/<\/script/gi, "<\\/script");
const embedded = JSON.stringify({ wasm: base64("assets/v86/v86.wasm"), fallback: base64("assets/v86/v86-fallback.wasm"), bios: base64("assets/v86/seabios.bin"), vgaBios: base64("assets/v86/vgabios.bin") });
const code = `${stripExports(read("app/engine.js"))}\n${stripExports(read("app/input.js"))}\n${read("tools/standalone/app.js").replace("EMBEDDED_ASSETS", embedded)}`;
const licenses = ["LICENSE", "NOTICE", "assets/v86/LICENSE-v86.txt", "assets/v86/COPYING.LESSER"].map((file) => `${file}\n${read(file)}`).join("\n\n").replaceAll("--", "- -");
const template = read("tools/standalone/template.html");
const output = template.replace("<!-- LICENSES -->", `<!--\n${licenses}\n-->`).replace("/* V86_BUNDLE */", () => safeScript(read("assets/v86/libv86.js"))).replace("/* WEBVM_CODE */", () => safeScript(code));
const target = path.resolve(process.argv[2] || path.join(root, "WebVM-Standalone.html"));
fs.writeFileSync(target, output, { flag: "wx" });
console.log(`Built ${target} (${(Buffer.byteLength(output) / 1024 / 1024).toFixed(1)} MiB)`);
