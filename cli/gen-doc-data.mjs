#!/usr/bin/env bun
// cli/gen-doc-data.mjs — genera docs/doc-data.json: la ÚNICA fuente de
// números que el documento maestro consume (ADR-0153, gate doc↔código —
// el diagnóstico del revisor: hoy los números se copian a mano entre 4
// fuentes y se pudren). Todo lo derivable del código se deriva aquí;
// lo medido (tests vitest, paridad on-device) se refresca con
// --run-tests / --run-parity o queda como último valor medido.
//
// Consumidor: cli/check-doc-sync.mjs (--write inyecta los bloques
// `<!-- docgen:* -->` de ../v6-src/*.md (fuente interna) y docs/*.md; --check verifica que
// no hay drift). Números en prosa fuera de bloque docgen los vigila el
// check por regex sobre las constantes de contrato.
//
// --check: calcula en memoria y falla si docs/doc-data.json difiere (sin
// escribir). Con --run-tests el conteo vitest también se re-mide — es la
// forma de CI: el número de tests ya no puede envejecer en silencio.
//
// Uso: bun cli/gen-doc-data.mjs [--run-tests] [--check] [--out docs/doc-data.json]

import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const out = join(root, args.includes("--out")
    ? args[args.indexOf("--out") + 1] : "docs/doc-data.json");

const { IR_VERSION, PROPS_CAPABILITY, EVENTS_CAPABILITY, isDivergentCapability } =
    await import("../src/ir/schema.ts");
const { SEMANTICS_VERSION, SEMANTIC_PROPS } =
    await import("../src/ir/semantics.ts");
const { EVENT_CONTRACT_VERSION } = await import("../src/events.ts");
const { SDUI_VERSION } = await import("../src/sdui/envelope.ts");
const { DL_ABI_VERSION } = await import("../src/transport/format.ts");
const { WIRE_OPS } = await import("../src/transport/wireSchema.ts");
const { NAV_STATE_VERSION, NAV_STATE_MIN_VERSION } =
    await import("../src/router/types.ts");
const { STATE_SNAPSHOT_VERSION, STATE_SNAPSHOT_MIN_VERSION } =
    await import("../src/app/state.ts");
const { NATIVE_ABI_VERSION } = await import("../src/native/manifest.ts");
const { BRIDGE_ABI_VERSION } = await import("../src/backends/native/index.ts");
const { EVENT_DEFAULT_CLASS } = await import("../src/ir/events.ts");
const { HOST_CALLS, HOST_CHANNELS, JS_GLOBALS, HOST_OBLIGATIONS } =
    await import("../src/backends/native/hostAbi.ts");
// ADR-0178: fuentes de las tablas normativas (§4.2–§4.4, D.4, E.1, §15.1).
const { CAPABILITY_PLATFORMS } = await import("../src/ir/schema.ts");
const { ELEMENT_CATALOG, STYLE_KEY_GROUPS } = await import("../src/ir/catalog.ts");
const { TransitionCode, ENTRY_TAG, EVENT_CLASS_CODE } =
    await import("../src/transport/format.ts");
const { CLI_COMMANDS } = await import("./commands.mjs");

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// HBC esperado — el pin lo vive gen-hbc.mjs (EXPECTED_HBC default).
const genHbc = readFileSync(join(root, "cli/gen-hbc.mjs"), "utf8");
const hbc = Number(genHbc.match(/EXPECTED_HBC.*?\?\?\s*"?(\d+)/)?.[1] ?? 0);

// Android SDK — el documento declara la matriz de API (§huecos prod).
const gradle = readFileSync(
    join(root, "targets/android/app/build.gradle.kts"), "utf8");
const sdkNum = (k) => {
    // `compileSdk = 36` o la forma DSL `compileSdk { version = release(36) }`
    const m = gradle.match(new RegExp(
        k + String.raw`(?:\s*=\s*|\s*\{[^}]*?release\()\s*(\d+)`));
    return m ? Number(m[1]) : null;
};

// Guards de API en el renderer — el piso real por feature.
const renderer = readFileSync(
    join(root, "targets/android/app/src/main/java/com/elur/universal/ElurRenderer.kt"), "utf8");
const apiGuards = [...new Set(
    [...renderer.matchAll(/SDK_INT\s*>=\s*(\d+)/g)].map((m) => Number(m[1])),
)].sort((a, b) => a - b);

// ADRs — rango y conteo de textos formales.
const adrFiles = readdirSync(join(root, "docs/adr"))
    .filter((f) => /^\d{4}-.*\.md$/.test(f)).sort();
const adrIds = adrFiles.map((f) => parseInt(f.slice(0, 4), 10));
// Registro del Apéndice C: el título de cada ADR es su H1 — el texto lo
// escribe el ADR, el documento no lo reescribe.
const adrTitles = adrFiles.map((f) => {
    const h1 = readFileSync(join(root, "docs/adr", f), "utf8").split("\n")
        .find((l) => l.startsWith("# ")) ?? "";
    const title = h1.replace(/^#\s+/, "").replace(/^ADR[- ]?\d{4}\s*[:—–-]\s*/, "").trim();
    return { id: f.slice(0, 4), title };
});
// Generadores del toolchain: la lista es el directorio, no una copia.
const genScripts = readdirSync(join(root, "cli"))
    .filter((f) => /^gen-.*\.mjs$/.test(f)).sort();

// Divergencias — misma lectura que check-divergences.mjs.
const manifest = JSON.parse(readFileSync(
    join(root, "tests/divergences/manifest.json"), "utf8"));
const geo = JSON.parse(readFileSync(
    join(root, "tests/layout/corpus/web-divergences.json"), "utf8"));
const isDivergent = isDivergentCapability;
const byClass = { normativa: 0, aproximacion: 0, "bug-aceptado": 0 };
const geoCount = Object.keys(geo).filter((k) => k !== "_doc").length;
for (const k of Object.keys(geo)) {
    if (k !== "_doc") byClass[geo[k].class]++;
}
let capCount = 0;
for (const cap of [PROPS_CAPABILITY, EVENTS_CAPABILITY]) {
    for (const e of Object.values(cap)) {
        if (isDivergent(e)) { capCount++; byClass[e.divergence.class]++; }
    }
}
for (const s of manifest.structural ?? []) byClass[s.class]++;
const structCount = (manifest.structural ?? []).length;

/** Payload wire legible de un campo de WIRE_OPS (Apéndice E.2). */
const wireField = (f) => {
    switch (f.k) {
        case "num": case "str": return `${f.t} ${f.n}`;
        case "entries": return `entries ${f.n}${f.sem ? " (tag 3 = bool)" : ""}`;
        case "enum8": return `u8 ${f.n} (1 = ${f.on})`;
        case "bool8": return `u8 ${f.n} (0/1)`;
        case "json": return `str32 json ${f.n}`;
        case "optStr32": return `u8 + str32? ${f.n}`;
        case "transition": return "transition (u8 kind; custom + str32 json)";
        case "navState": return "navState (u16 depth · u8 navV · u8 n · str16[n])";
        default: return f.n ?? f.k;
    }
};

// Corpus.
const wireCorpus = JSON.parse(readFileSync(
    join(root, "tests/wire/corpus.json"), "utf8"));
const layoutDir = join(root, "tests/layout/corpus");
const layoutCases = readdirSync(layoutDir)
    .filter((f) => f.endsWith(".json") && f !== "web-divergences.json")
    .reduce((n, f) =>
        n + (JSON.parse(readFileSync(join(layoutDir, f), "utf8")).cases ?? []).length, 0);
const webLayoutDir = join(root, "tests/layout/corpus-web");
const layoutWebCases = existsSync(webLayoutDir)
    ? readdirSync(webLayoutDir).filter((f) => f.endsWith(".json"))
        .reduce((n, f) => n + (JSON.parse(
            readFileSync(join(webLayoutDir, f), "utf8")).cases ?? []).length, 0)
    : 0;

// Tests — archivos siempre; el conteo vitest solo con --run-tests.
const unitDir = join(root, "tests/unit");
const unitFiles = readdirSync(unitDir).filter((f) => f.endsWith(".test.ts")).length;
const parityDir = join(root, "tests/parity");
const parityLanes = readdirSync(parityDir).filter((f) => f.endsWith(".js")).length;
const stressDir = join(root, "tests/stress");
const stressLanes = existsSync(stressDir)
    ? readdirSync(stressDir).filter((f) => f.endsWith(".js")).length : 0;

const prev = existsSync(out)
    ? JSON.parse(readFileSync(out, "utf8")) : {};

const data = {
    generated: new Date().toISOString().slice(0, 10),
    note: "generado por cli/gen-doc-data.mjs — fuente de los bloques docgen del documento maestro (check-doc-sync.mjs). No editar a mano.",
    versions: {
        IR_VERSION, DL_ABI_VERSION, NATIVE_ABI_VERSION, BRIDGE_ABI_VERSION,
        NAV_STATE_VERSION, NAV_STATE_MIN_VERSION,
        STATE_SNAPSHOT_VERSION, STATE_SNAPSHOT_MIN_VERSION,
        EVENT_CONTRACT_VERSION, SEMANTICS_VERSION, SDUI_VERSION,
        HBC: hbc, hermesPin: pkg.devDependencies?.["hermes-compiler"]
            ?? pkg.dependencies?.["hermes-compiler"] ?? null,
    },
    android: {
        compileSdk: sdkNum("compileSdk"), minSdk: sdkNum("minSdk"),
        targetSdk: sdkNum("targetSdk"), apiGuards,
    },
    counts: {
        wireOps: WIRE_OPS.length,
        semanticKeys: Object.keys(SEMANTIC_PROPS).length,
        propsCapability: Object.keys(PROPS_CAPABILITY).length,
        eventsCapability: Object.keys(EVENTS_CAPABILITY).length,
        universalEvents: Object.keys(EVENT_DEFAULT_CLASS).length,
        unitFiles, unitTests: prev.counts?.unitTests ?? null,
        parityLanes, stressLanes,
        wireCorpusCases: wireCorpus.cases.length,
        layoutCorpusCases: layoutCases, layoutCorpusWebCases: layoutWebCases,
        adrs: { min: Math.min(...adrIds), max: Math.max(...adrIds), count: adrIds.length },
    },
    hostAbi: {
        calls: HOST_CALLS, channels: HOST_CHANNELS,
        globals: JS_GLOBALS, obligations: HOST_OBLIGATIONS,
    },
    capabilities: {
        platforms: [...CAPABILITY_PLATFORMS],
        props: PROPS_CAPABILITY, events: EVENTS_CAPABILITY,
        eventClass: EVENT_DEFAULT_CLASS,
    },
    semantics: SEMANTIC_PROPS,
    elements: ELEMENT_CATALOG,
    styleGroups: STYLE_KEY_GROUPS,
    wireEnums: {
        transition: Object.entries(TransitionCode)
            .filter(([k]) => Number.isNaN(Number(k)))
            .map(([k, v]) => ({ name: k.toLowerCase(), code: v })),
        eventClass: Object.entries(EVENT_CLASS_CODE).map(([name, code]) => ({ name, code })),
        entryTag: Object.entries(ENTRY_TAG).map(([name, code]) => ({ name, code })),
    },
    cli: { commands: CLI_COMMANDS, genScripts },
    adrTitles,
    wireOps: WIRE_OPS.map((o) => ({
        code: o.code, name: o.name, payload: o.fields.map(wireField),
        scope: o.scope, adr: o.adr,
    })),
    divergences: {
        total: geoCount + capCount + structCount,
        geo: geoCount, capability: capCount, structural: structCount,
        ...byClass,
        budget: manifest.budget ?? {},
    },
};

// unitTests se conserva del previo — su fecha de medición también.
if (prev.unitTestsMeasured) data.unitTestsMeasured = prev.unitTestsMeasured;

// --run-tests: conteo vitest real (lento — opt-in, refresca unitTests).
// Se publica el total declarado (el número entre paréntesis del summary:
// passed + skipped), estable entre entornos — un archivo saltado en CI
// por falta de binario no cambia cuántos tests tiene la suite. Un fallo
// aborta: un conteo de una suite roja no es evidencia.
// CI=1 quita el color ANSI que rompería el parseo del summary.
if (args.includes("--run-tests")) {
    const r = spawnSync("bun", ["run", "test", "--", "--maxWorkers=2"], {
        cwd: root, encoding: "utf8", timeout: 600_000,
        env: { ...process.env, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
        // win32: bun puede ser shim .cmd si se instaló vía npm -g.
        shell: process.platform === "win32",
    });
    const plain = ((r.stdout ?? "") + (r.stderr ?? "")).replace(/\x1b\[[0-9;]*m/g, "");
    const line = plain.match(/^\s*Tests\s+(.*\(\d+\))\s*$/m)?.[1];
    if (!line) {
        console.error("[doc-data] vitest no devolvió summary parseable");
        process.exit(1);
    }
    if (/\d+\s+failed/.test(line)) {
        console.error(`[doc-data] suite unitaria en rojo — ${line}`);
        process.exit(1);
    }
    data.counts.unitTests = Number(line.match(/\((\d+)\)/)[1]);
    data.unitTestsMeasured = data.generated;
}

if (args.includes("--check")) {
    const strip = (d) => {
        const { generated, unitTestsMeasured, ...rest } = d;
        return JSON.stringify(rest, null, 2);
    };
    if (strip(data) !== strip(prev)) {
        const drift = Object.keys({ ...data, ...prev }).filter((k) =>
            k !== "generated" && k !== "unitTestsMeasured" &&
            JSON.stringify(data[k]) !== JSON.stringify(prev[k]));
        const counts = Object.keys(data.counts ?? {}).filter((k) =>
            JSON.stringify(data.counts[k]) !== JSON.stringify(prev.counts?.[k]))
            .map((k) => `${k}: ${JSON.stringify(prev.counts?.[k])} → ${JSON.stringify(data.counts[k])}`);
        console.error(`[doc-data] drift en ${out}: ${drift.join(", ")}` +
            (counts.length ? `\n  ${counts.join("\n  ")}` : "") +
            "\n  → bun cli/gen-doc-data.mjs --run-tests && bun cli/check-doc-sync.mjs --write");
        process.exit(1);
    }
    console.log("[doc-data] OK — doc-data.json al día con el código");
    process.exit(0);
}

writeFileSync(out, JSON.stringify(data, null, 2) + "\n");
console.log(`[doc-data] → ${out}`);
console.log(`  versiones: IR=${IR_VERSION} DL_ABI=${DL_ABI_VERSION} ` +
    `SEMANTICS=${SEMANTICS_VERSION} EVENT=${EVENT_CONTRACT_VERSION} ` +
    `NATIVE_ABI=${NATIVE_ABI_VERSION} HBC=${hbc}`);
console.log(`  conteos: ops=${data.counts.wireOps} semántica=${data.counts.semanticKeys} ` +
    `props=${data.counts.propsCapability} eventos=${data.counts.universalEvents} ` +
    `unit=${unitFiles} archivos parity=${parityLanes} corpus=${data.counts.wireCorpusCases}`);
console.log(`  divergencias: ${data.divergences.total} ` +
    `(${data.divergences.normativa}n/${data.divergences.aproximacion}a/` +
    `${data.divergences["bug-aceptado"]}b)`);
