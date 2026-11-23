#!/usr/bin/env node
// cli/debug.mjs — inspección del tráfico de módulos (ADR-0106).
//
//   bun cli/elur.mjs debug                    # logcat filtrado (módulos + JS)
//   bun cli/elur.mjs debug --trace            # solo líneas [mod-trace] formateadas
//   bun cli/elur.mjs debug --clear            # limpia el buffer antes
//   bun cli/elur.mjs debug --raw              # adb logcat crudo, sin filtro
//
// La traza estructurada vive en el runtime JS (ModuleRuntime.trace —
// ring de 256 entradas con latencias). Para verla en vivo la app activa
// el live-mirror con setModuleTraceLive(true) en dev — cada entrada
// sale como `[mod-trace] {…json…}` por console.log → logcat.

import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const traceOnly = args.includes("--trace");
const raw = args.includes("--raw");
const clear = args.includes("--clear");

if (clear) spawn("adb", ["logcat", "-c"], { stdio: "inherit" });
if (raw) {
    spawn("adb", ["logcat"], { stdio: "inherit" });
} else {
    // Tags con tráfico de módulos: ElurModule (registry/dispatch),
    // ElurRenderer (canal), ElurBridge* (console.* del JS → [mod-trace]).
    const tags = traceOnly
        ? ["ElurBridge:I", "ElurBridgeHermes:I", "*:S"]
        : ["ElurModule:I", "ElurRenderer:I", "ElurBridge:I",
            "ElurBridgeHermes:I", "*:S"];
    console.log("[debug] adb logcat " + tags.join(" ") + " — Ctrl+C sale");
    const proc = spawn("adb", ["logcat", ...tags],
        { stdio: ["ignore", "pipe", "inherit"] });
    let rest = "";
    proc.stdout.on("data", (chunk) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop();
        for (const line of lines) {
            if (!traceOnly || line.includes("[mod-trace]")) {
                const i = line.indexOf("[mod-trace] ");
                console.log(i >= 0 ? line.slice(i + 12) : line);
            }
        }
    });
}
