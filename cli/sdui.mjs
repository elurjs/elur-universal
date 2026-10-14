#!/usr/bin/env bun
// cli/sdui.mjs — herramientas del dialecto SDUI (ADR-0182, P2 del diseño
// SDUI.md): vocabulario para el agente + validación + lowering local.
//
//   bun cli/elur.mjs sdui catalog [--json]   → vocabulario (catálogo +
//                                              capabilities + versiones)
//   bun cli/elur.mjs sdui validate <file>    → diagnósticos del envelope
//   bun cli/elur.mjs sdui lower <file>       → IRDocument bajado (stdout)
//
// Diagnósticos: una línea JSON por diagnóstico con --json (NDJSON,
// ADR-0106); sin --json, listado legible. Exit 0 = ok, 1 = errores.

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { ELEMENT_CATALOG } from "../src/ir/catalog.ts";
import { IR_VERSION } from "../src/ir/schema.ts";
import { SEMANTICS_VERSION } from "../src/ir/semantics.ts";
import { PROPS_CAPABILITY } from "../src/ir/schema.ts";
import {
    SDUI_VERSION, lowerDocument, mountEnvelope, validateEnvelope,
} from "../src/sdui/index.ts";
import { CAPABILITY_PLATFORMS } from "../src/ir/schema.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const sub = args[0];
const asJson = args.includes("--json");
const isStatic = args.includes("--static");
const file = args.find((a, i) => i > 0 && !a.startsWith("--"));

const die = (msg) => { console.error(msg); process.exit(2); };

const flag = (name) => {
    const i = args.indexOf("--" + name);
    return i >= 0 ? args[i + 1] : undefined;
};
const manifestFile = flag("manifest");
const platform = flag("platform");
if (platform && !CAPABILITY_PLATFORMS.includes(platform)) {
    die(`[sdui] plataforma desconocida: ${platform} ` +
        `(${CAPABILITY_PLATFORMS.join("/")})`);
}
const manifest = manifestFile
    ? JSON.parse(readFileSync(resolve(manifestFile), "utf-8"))
    : undefined;
const vopts = { manifest, platform };

function printDiag(d) {
    if (asJson) {
        console.log(JSON.stringify(d));
        return;
    }
    const where = d.nodeId ? ` @${d.nodeId}` : "";
    console.log(`${d.severity.toUpperCase()} ${d.rule}${where} [${d.class}] ${d.message}`);
    if (d.expected !== undefined) console.log(`    expected: ${d.expected}`);
    if (d.actual !== undefined) console.log(`    actual:   ${d.actual}`);
    if (d.hint) console.log(`    hint:     ${d.hint}`);
}

if (sub === "catalog") {
    const vocab = {
        ir: IR_VERSION,
        sdui: SDUI_VERSION,
        sem: SEMANTICS_VERSION,
        nodes: ELEMENT_CATALOG,
        props: PROPS_CAPABILITY,
        exprOps: ["lit", "ref", "not", "and", "or", "eq", "neq",
            "lt", "lte", "gt", "gte", "add", "sub", "mul", "div", "mod",
            "concat", "if", "get", "len"],
        intents: ["module", "set", "emit", "nav"],
        wrappers: ["when", "switch"],
    };
    console.log(JSON.stringify(vocab, null, asJson ? 0 : 2));
    process.exit(0);
}

if (sub === "validate" || sub === "lower") {
    if (!file) die(`uso: sdui ${sub} <envelope.json> [--json]`);
    let env;
    try {
        env = JSON.parse(readFileSync(resolve(file), "utf-8"));
    } catch (e) {
        die(`[sdui] no se pudo leer/parsear ${file}: ${e.message}`);
    }
    const { ok, diagnostics } = validateEnvelope(env, vopts);
    for (const d of diagnostics) printDiag(d);
    if (sub === "validate") {
        if (diagnostics.length === 0 && !asJson) {
            console.log("OK — sin diagnósticos");
        }
        process.exit(ok ? 0 : 1);
    }
    if (!ok) process.exit(1);
    // lower: la mitad "compilador" del bucle — emite el IRDocument al
    // IR_VERSION vigente. `--static` = camino del gateway: evalúa los
    // condicionales una vez y emite IR plano sin derivadas.
    const mounted = mountEnvelope(env, {},
        { ...vopts, mode: isStatic ? "static" : "live" });
    for (const d of mounted.diagnostics) {
        console.error(JSON.stringify(d));
    }
    console.log(JSON.stringify(mounted.document, null, asJson ? 0 : 2));
    process.exit(0);
}

die("uso: elur sdui catalog|validate <file>|lower <file> [--json]");
