#!/usr/bin/env bun
// cli/check-doc-sync.mjs — gate doc↔código (ADR-0153): los números del
// documento maestro y de docs/*.md dejan de copiarse a mano. Dos
// mecanismos:
//
//   1. Bloques docgen — `<!-- docgen:NOMBRE -->` … `<!-- /docgen:NOMBRE -->`
//      en los .md; su contenido se REGENERA desde docs/doc-data.json
//      (cli/gen-doc-data.mjs). `--check` falla si difieren; `--write`
//      los reinyecta.
//   2. Guard inline — `<CONST> <n>` en prosa (SEMANTICS_VERSION 3, HBC
//      99, DL_ABI_VERSION 10…) debe igualar el valor vigente. Escape:
//      `<!-- docgen:skip -->` al final de la línea (referencias
//      históricas legítimas, p.ej. "NATIVE_ABI 6 (ADR-0105)").
//
// Fichas por contrato (etiqueta/decisión) viven en CONTRACT_META abajo —
// un contrato nuevo sin ficha rompe el gate y fuerza documentarlo.
//
// Uso: bun cli/check-doc-sync.mjs [--check|--write] [--doc-dir <../v6-src>]

import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const WRITE = args.includes("--write");
const docDir = resolve(root, args.includes("--doc-dir")
    ? args[args.indexOf("--doc-dir") + 1] : "../v6-src");
const data = JSON.parse(
    readFileSync(join(root, "docs/doc-data.json"), "utf8"));

const V = data.versions;
const C = data.counts;
const D = data.divergences;

const PLATS = data.capabilities?.platforms ?? ["web", "android"];
const PLAT_LABELS = PLATS.map((p) =>
    ({ web: "Web", android: "Android", linux: "Linux (GTK4)" })[p] ?? p);
const missingCells = [];
const tableOf = (head, rows) => {
    for (const r of rows)
        for (const c of r)
            if (c === undefined || c === null)
                missingCells.push(`tabla '${head[0]}': fila \`${r[0]}\` sin dato`);
    return [
        `| ${head.join(" | ")} |`,
        `| ${head.map(() => "---").join(" | ")} |`,
        ...rows.map((r) => `| ${r.map((c) => cell(c ?? "⚠ sin dato")).join(" | ")} |`),
    ].join("\n");
};
const level = (l) => (l === "no" ? "**no**" : l);

// Ficha editorial por contrato: el número lo pone el gate, la decisión
// es curada (un contrato nuevo sin ficha aquí = drift → fail).
const CONTRACT_META = [
    ["IR", "IR_VERSION", "src/ir/schema.ts", "ADR-0127 (herencia de estilos de texto en el reconciler)"],
    ["Display List ABI", "DL_ABI_VERSION", "src/transport/format.ts", "ADR-0165 (`transition` custom lleva `str32` JSON con el descriptor declarativo)"],
    ["Módulos nativos ABI", "NATIVE_ABI_VERSION", "src/native/manifest.ts", "ADR-0113 (CESM `cas`/`wait`/`notify`/`buffer`/struct)"],
    ["Estado de navegación", "NAV_STATE_VERSION", "src/router/types.ts", "ADR-0012"],
    ["Snapshot de estado app", "STATE_SNAPSHOT_VERSION", "src/app/state.ts", "Restauración de proceso"],
    ["Envelope de eventos", "EVENT_CONTRACT_VERSION", "src/events.ts", "ADR-0179 (gestos desktop: hover/longPress/pan/submit/shortcut)"],
    ["Vocabulario semántico", "SEMANTICS_VERSION", "src/ir/semantics.ts", "ADR-0152 (expanded/invalid/required/valueMin-Max-Now-Text/actions/mixed)"],
    ["Bytecode Hermes", "HBC", "hermesc pin `latest-v1`; runtime `hermes-android@260318099.0.2`", "ADR-0016"],
    ["Bridge host ABI", "BRIDGE_ABI_VERSION", "src/backends/native/index.ts", "ADR-0158"],
    ["Envelope SDUI", "SDUI_VERSION", "src/sdui/envelope.ts", "ADR-0182/0227 (envelope firmado v2: RFC 8785 JCS, domain separation, context binding, hash-chain; Ap. J)"],
];

const A = data.android;
const H = data.hostAbi;
const W = data.wireOps;
/** Celda de tabla markdown: `|` literal escapado (md2docx lo respeta). */
/** Celda markdown: `|` escapado (md2docx lo des-escapa), sin saltos. */
// Celda vacía → "·" (un `|  |` rompe MD060 y el PDF la deja en blanco igual).
const cell = (t) => String(t).replace(/\|/g, "\\|").replace(/\n/g, " ").trim() || "·";
const BLOCKS = {
    /** Tabla de contratos 5 columnas (documento maestro §3). */
    contracts: () => CONTRACT_META.map(([label, key, file, adr]) =>
        `| ${label} | \`${key}\` | ${key === "HBC" ? V.HBC : V[key]} | ${file.startsWith("src/") || file.startsWith("cli/") ? `\`${file}\`` : file} | ${adr} |`).join("\n"),
    /** Tabla de contratos 4 columnas (docs/ESTADO.md). */
    "contracts-estado": () => CONTRACT_META.map(([label, key, file, adr]) =>
        `| ${label} | ${key === "HBC" ? `HBC ${V.HBC}` : V[key]} | \`${key === "HBC" ? "cli/gen-hbc.mjs" : file}\` | ${adr} |`).join("\n"),
    /** Línea de divergencias con desglose por clase. */
    divergences: () =>
        `${D.total} divergencias: ${D.normativa} normativas, ${D.aproximacion} aproximaciones, ${D["bug-aceptado"]} bugs aceptados (fuentes: ${D.geo} geométricas + ${D.capability} capability + ${D.structural} structural)`,
    /** Presupuesto del manifiesto de divergencias — §9.2. */
    "divergence-budget": () =>
        `aproximacion: ${(D.budget || {}).aproximacion} congelado, bug-aceptado: ${(D.budget || {})["bug-aceptado"] ?? 0}, normativa sin tope`,
    /** Celda de conteo unit (tests/unit) — formato "N archivos, M tests". */
    "test-counts": () =>
        `**${C.unitFiles} archivos${C.unitTests ? `, ${C.unitTests} tests` : ""}**`,
    /** Rango de ADRs formales para el apéndice C. */
    "adr-range": () =>
        `los textos formales van de ${String(C.adrs.min).padStart(4, "0")} a ${String(C.adrs.max).padStart(4, "0")} (${C.adrs.count} ADRs)`,
    /** Matriz de API Android — deriva de build.gradle.kts + guards. */
    "api-matrix": () =>
        `| compileSdk | ${A.compileSdk} |\n| targetSdk | ${A.targetSdk} |\n| minSdk | ${A.minSdk} |\n| Guards de API en renderer | ${A.apiGuards.map((g) => `API ${g}+`).join(", ") || "—"} |`,
    /** Claves del vocabulario semántico vigente. */
    "semantic-keys": () =>
        `v${V.SEMANTICS_VERSION} · ${C.semanticKeys} claves en \`SEMANTIC_PROPS\``,
    /** Vocabulario de eventos vigente. */
    "events-vocab": () =>
        `v${V.EVENT_CONTRACT_VERSION} · ${C.universalEvents} eventos universales`,
    /** Apéndice I.1 — JS → host (hostAbi.ts HOST_CALLS). */
    "host-abi-calls": () => ["| Miembro | Firma | Capacidad | ADR | Contrato |",
        "| --- | --- | --- | --- | --- |",
        ...H.calls.map((c) => `| \`${c.name}\` | \`${cell(c.sig)}\` | ${c.cap || "requerido"} | ${c.adr} | ${cell(c.doc)} |`),
    ].join("\n"),
    /** Apéndice I.2 — host → JS (HOST_CHANNELS). */
    "host-abi-channels": () => ["| Canal | Payload | Cuándo | ADR |",
        "| --- | --- | --- | --- |",
        ...H.channels.map((c) => `| \`${c.name}\` | ${cell(c.payload)} | ${cell(c.when)} | ${c.adr} |`),
    ].join("\n"),
    /** Apéndice I.3 — globals del bundle que el host invoca. */
    "host-abi-globals": () => ["| Global | Firma | Contrato |", "| --- | --- | --- |",
        ...H.globals.map((g) => `| \`${g.name}\` | \`${cell(g.sig)}\` | ${cell(g.doc)} |`),
    ].join("\n"),
    /** Apéndice I.4 — obligaciones de orden y entorno. */
    "host-abi-obligations": () =>
        H.obligations.map((o, i) => `${i + 1}. ${o}`).join("\n"),
    /** Apéndice E.2 — catálogo de ops con payload (WIRE_OPS). */
    "wire-ops": () => ["| Opcode | Op | Payload (tras el opcode) | Scope | ADR |",
        "| --- | --- | --- | --- | --- |",
        ...W.map((o) => `| ${o.code} | \`${o.name}\` | ${o.payload.join(" · ")} | ${o.scope} | ${o.adr} |`),
    ].join("\n"),
    // ── versiones inline (número pelado, para tablas y prosa
    // normativa — la fuga v5.9 nació de copiar estos a mano) ──
    "ir": () => String(V.IR_VERSION),
    "dl-abi": () => String(V.DL_ABI_VERSION),
    "native-abi": () => String(V.NATIVE_ABI_VERSION),
    "nav-state": () => String(V.NAV_STATE_VERSION),
    "state-snapshot": () => String(V.STATE_SNAPSHOT_VERSION),
    "event-contract": () => String(V.EVENT_CONTRACT_VERSION),
    "semantics-v": () => String(V.SEMANTICS_VERSION),
    "hbc": () => String(V.HBC),
    "bridge-abi": () => String(V.BRIDGE_ABI_VERSION),
    /** Lanes de paridad reales: (parity + stress) × 2 motores → "82/82". */
    "parity-runs": () => {
        const n = (C.parityLanes + C.stressLanes) * 2;
        return `${n}/${n}`;
    },
    /** Archivos de paridad (parity + stress) → "41". */
    "parity-lanes": () => String(C.parityLanes + C.stressLanes),
    // ── tablas normativas (ADR-0178): se generan de catálogos del código
    // atados a la implementación por tests — nunca se escriben a mano ──
    /** §4.2 — materialización de cada elemento IR por backend. */
    "elements": () => tableOf(
        ["Elemento IR", ...PLAT_LABELS],
        Object.entries(data.elements).map(([t, m]) => [`\`${t}\``, ...PLATS.map((p) => m[p])]),
    ),
    /** §4.2 — props con algún backend no-exact (divergencias declaradas). */
    "props-matrix": () => tableOf(
        ["Prop", ...PLAT_LABELS, "Nota"],
        Object.entries(data.capabilities.props)
            .filter(([, e]) => PLATS.some((p) => e[p] !== "exact"))
            .map(([k, e]) => [`\`${k}\``, ...PLATS.map((p) => level(e[p])), e.note ?? ""]),
    ),
    /** §4.2 — props exact en todos los backends (lista inline). */
    "props-exact": () => Object.entries(data.capabilities.props)
        .filter(([, e]) => PLATS.every((p) => e[p] === "exact"))
        .map(([k]) => `\`${k}\``).join(", "),
    /** §4.3 — vocabulario semántico y su materialización por backend. */
    "semantics-matrix": () => tableOf(
        ["Clave", ...PLAT_LABELS],
        Object.entries(data.semantics).map(([k, m]) => [`\`${k}\``, ...PLATS.map((p) => m[p])]),
    ),
    /** §4.4 — vocabulario de eventos: clase por defecto + nivel por backend. */
    "events-matrix": () => tableOf(
        ["Evento", "Clase", ...PLAT_LABELS, "Nota"],
        Object.entries(data.capabilities.events).map(([k, e]) => [
            `\`${k}\``, data.capabilities.eventClass[k] ?? "discrete",
            ...PLATS.map((p) => level(e[p])), e.note ?? "",
        ]),
    ),
    /** Apéndice E.1 — códigos enumerados del wire (las constantes que usa el encoder). */
    "wire-enums": () => tableOf(
        ["Campo", "Código", "Valor", "Fuente"],
        [
            ...data.wireEnums.transition.map((x) => ["`transition` (u8 kind)", String(x.code), `\`${x.name}\``, "`TransitionCode` — ADR-0165"]),
            ...data.wireEnums.eventClass.map((x) => ["`attach-event` (u8 class)", String(x.code), `\`${x.name}\``, "`EVENT_CLASS_CODE` — ADR-0034"]),
            ...data.wireEnums.entryTag.map((x) => ["entrada tipada (u8 tag)", String(x.code), `\`${x.name}\``, "`ENTRY_TAG` — ADR-0050/0108"]),
        ],
    ),
    /** Apéndice D.4 — vocabulario de estilo por grupo. */
    "style-keys": () => tableOf(
        ["Grupo", "Claves", "Ruta", "Nota"],
        data.styleGroups.map((g) => [g.group, g.keys.map((k) => `\`${k}\``).join(", "), g.route, g.note ?? ""]),
    ),
    /** §15.1 — toolchain (catálogo atado al dispatch de cli/elur.mjs). */
    "cli": () => tableOf(
        ["Comando", "Función", "Estado"],
        [
            ...data.cli.commands.map((c) => [c.cmd, c.fn, c.estado]),
            ["`cli/gen-*.mjs`", data.cli.genScripts.map((f) => f.replace(/\.mjs$/, "")).join(", "),
                "Implementado (ADR-0119 wire codec; ADR-0157 qjsc)"],
        ],
    ),
    /** Apéndice C — registro de ADRs (título = H1 de cada docs/adr/NNNN-*.md). */
    "adr-registry": () => tableOf(
        ["ADR", "Decisión"],
        data.adrTitles.map((a) => [a.id, a.title]),
    ),
    /** Fecha de la última medición real de la suite (gen-doc-data --run-tests). */
    "unit-measured": () => data.unitTestsMeasured ?? "sin medir",
    /** Conteo unit inline sin negrita — para celdas/prosa compuesta. */
    "unit-counts": () =>
        `${C.unitFiles} archivos${C.unitTests ? `, ${C.unitTests} tests` : ""}`,
};

// ── escaneo de bloques ────────────────────────────────────────────────
// El separador tras el marcador puede ser `\n` (bloque suelto) o nada
// (bloque inline dentro de una celda de tabla — markdown exige una
// línea). --write preserva el estilo original.
const BLOCK_RE = /<!--\s*docgen:([\w-]+)\s*-->(\n?)([\s\S]*?)<!--\s*\/docgen:\1\s*-->/g;
const targets = [
    ...(existsSync(docDir)
        ? readdirSync(docDir).filter((f) => f.endsWith(".md")).map((f) => join(docDir, f))
        : []),
    join(root, "docs/ESTADO.md"),
    join(root, "docs/IMPLEMENTACION-NATIVA-v5.md"),
    join(root, "docs/PENDIENTES.md"),
].filter(existsSync);

// Public English spec documents (`spec/*.md`): verified against the exact same
// `docs/doc-data.json` truth for contracts, elements, style-keys, ADRs, and
// numeric inline docgen blocks so `spec/` can never silently drift from `src/`.
const specTargets = [
    join(root, "spec/ARCHITECTURE-SPEC.md"),
    join(root, "spec/EVIDENCE-AND-POSITIONING.md"),
    join(root, "spec/TCK-CONFORMANCE.md"),
].filter(existsSync);

const SPEC_INLINE_BLOCKS = {
    "dl-abi": () => String(V.DL_ABI_VERSION),
    "ir": () => String(V.IR_VERSION),
    "native-abi": () => String(V.NATIVE_ABI_VERSION),
    "semantics-v": () => String(V.SEMANTICS_VERSION),
    "hbc": () => String(V.HBC),
    "event-contract": () => String(V.EVENT_CONTRACT_VERSION),
    "parity-lanes": () => String(C.parityLanes + C.stressLanes),
    "parity-runs": () => {
        const n = (C.parityLanes + C.stressLanes) * 2;
        return `${n}/${n}`;
    },
    "test-counts": () => `**${C.unitFiles} files${C.unitTests ? `, ${C.unitTests} tests` : ""}**`,
    "unit-measured": () => data.unitTestsMeasured ?? "unmeasured",
    "adr-range": () =>
        `the formal texts run from ${String(C.adrs.min).padStart(4, "0")} to ${String(C.adrs.max).padStart(4, "0")} (${C.adrs.count} ADRs)`,
    "divergences": () =>
        `${D.total} divergences: ${D.normativa} normative, ${D.aproximacion} approximations, ${D["bug-aceptado"]} accepted bugs (sources: ${D.geo} geometric + ${D.capability} capability + ${D.structural} structural)`,
    "divergence-budget": () =>
        `approximation: ${(D.budget || {}).aproximacion} frozen, accepted-bug: ${(D.budget || {})["bug-aceptado"] ?? 0}, normative uncapped`,
};

const errors = [];
for (const file of targets) {
    let src = readFileSync(file, "utf8");
    let touched = false;
    src = src.replace(BLOCK_RE, (all, name, nl, body) => {
        const gen = BLOCKS[name];
        if (!gen) {
            errors.push(`${file}: bloque docgen desconocido '${name}'`);
            return all;
        }
        const want = gen().trim();
        if (/\b(?:undefined|NaN)\b/.test(want)) {
            errors.push(`${file}: bloque '${name}' generó valor inválido '${want}'`);
            return all;
        }
        if (body.trim() === want) return all;
        if (!WRITE) {
            errors.push(`${file}: bloque '${name}' desincronizado — \`bun cli/check-doc-sync.mjs --write\``);
            return all;
        }
        touched = true;
        return nl === "\n"
            ? `<!-- docgen:${name} -->\n${want}\n<!-- /docgen:${name} -->`
            : `<!-- docgen:${name} -->${want}<!-- /docgen:${name} -->`;
    });
    if (touched) writeFileSync(file, src);
}

// ── escaneo y verificación de bloques en spec/*.md (edición inglesa) ──
for (const file of specTargets) {
    let src = readFileSync(file, "utf8");
    let touched = false;
    src = src.replace(BLOCK_RE, (all, name, nl, body) => {
        const inlineGen = SPEC_INLINE_BLOCKS[name];
        if (inlineGen) {
            const want = inlineGen().trim();
            if (/\b(?:undefined|NaN)\b/.test(want)) {
                errors.push(`${file}: bloque '${name}' generó valor inválido '${want}'`);
                return all;
            }
            if (body.trim() === want) return all;
            if (!WRITE) {
                errors.push(`${file}: bloque '${name}' desincronizado (esperado '${want}') — \`bun cli/check-doc-sync.mjs --write\``);
                return all;
            }
            touched = true;
            return nl === "\n"
                ? `<!-- docgen:${name} -->\n${want}\n<!-- /docgen:${name} -->`
                : `<!-- docgen:${name} -->${want}<!-- /docgen:${name} -->`;
        }
        // Verificación semántica de tablas inglesas contra doc-data.json
        if (name === "contracts") {
            for (const [, key] of CONTRACT_META) {
                const expected = key === "HBC" ? V.HBC : V[key];
                const rowRe = new RegExp(`\\|\\s*\`${key}\`\\s*\\|\\s*(\\d+)\\s*\\|`);
                const m = body.match(rowRe);
                if (!m) {
                    errors.push(`${file}: bloque 'contracts' no lista \`${key}\``);
                } else if (Number(m[1]) !== Number(expected)) {
                    errors.push(`${file}: bloque 'contracts' declara \`${key}\`=${m[1]} ≠ vigente ${expected}`);
                }
            }
        } else if (name === "elements") {
            if (/\bYoga\b/.test(body)) {
                errors.push(`${file}: bloque 'elements' aún menciona 'Yoga' en lugar de 'Taffy' (ADR-0239)`);
            }
            for (const elType of Object.keys(data.elements ?? {})) {
                if (!body.includes(`\`${elType}\``)) {
                    errors.push(`${file}: bloque 'elements' omite elemento \`${elType}\``);
                }
            }
        } else if (name === "style-keys") {
            if (/\bYoga\b/.test(body)) {
                errors.push(`${file}: bloque 'style-keys' aún menciona 'Yoga' en lugar de 'Taffy' (ADR-0239)`);
            }
            for (const g of data.styleGroups ?? []) {
                for (const k of g.keys ?? []) {
                    if (!body.includes(`\`${k}\``)) {
                        errors.push(`${file}: bloque 'style-keys' omite clave \`${k}\``);
                    }
                }
            }
        } else if (name === "adr-registry") {
            const maxId = String(C.adrs.max).padStart(4, "0");
            if (!body.includes(`| ${maxId} |`)) {
                errors.push(`${file}: bloque 'adr-registry' no incluye el último ADR (${maxId})`);
            }
        }
        return all;
    });
    if (touched) writeFileSync(file, src);
}

// ── guard inline de versiones ─────────────────────────────────────────
// `<CONST> <n>` o `<CONST>=<n>` con n ≠ vigente, fuera de bloques
// docgen, sin flecha de transición (2→3) y sin <!-- docgen:skip -->.
// La fuga de v5.9: la prosa abrevia («DL ABI 10», «IR 10», «HBC 99»,
// «módulos ABI 7») y el guard solo miraba el nombre completo de la
// constante — cada contrato declara aquí sus alias normativos.
const GUARD = [
    ["IR_VERSION", /\bIR(?:_VERSION)?\s*=?\s*(\d+)/],
    ["DL_ABI_VERSION", /\bDL[_ ]ABI(?:_VERSION)?\s*=?\s*(\d+)/],
    ["NATIVE_ABI_VERSION", /\bNATIVE[_ ]ABI(?:_VERSION)?\s*=?\s*(\d+)|\bm[oó]dulos\s+ABI\s*(\d+)/],
    ["NAV_STATE_VERSION", /\bNAV_STATE(?:_VERSION)?\s*=?\s*(\d+)/],
    ["STATE_SNAPSHOT_VERSION", /\bSTATE_SNAPSHOT(?:_VERSION)?\s*=?\s*(\d+)/],
    ["EVENT_CONTRACT_VERSION", /\bEVENT[_ ]CONTRACT(?:_VERSION)?\s*=?\s*(\d+)/],
    ["SEMANTICS_VERSION", /\bSEMANTICS(?:_VERSION)?\s*=?\s*(\d+)/],
    ["HBC", /\bHBC\s*(\d+)/],
    ["BRIDGE_ABI_VERSION", /\bBRIDGE[_ ]ABI(?:_VERSION)?\s*=?\s*(\d+)|\bbridgeAbi\s*=?\s*(\d+)/],
    ["SDUI_VERSION", /\bSDUI_VERSION\s*=?\s*(\d+)/],
];
for (const file of [...targets, ...specTargets]) {
    const lines = readFileSync(file, "utf8").split("\n");
    let inBlock = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // `docgen:skip` no abre bloque — es un marcador de línea, y
        // tratarlo como apertura dejaba todo lo siguiente sin guardia.
        const openM = line.match(/<!--\s*docgen:([\w-]+)\s*-->/);
        if (openM && openM[1] !== "skip") inBlock = true;
        if (/<!--\s*\/docgen:/.test(line)) { inBlock = false; continue; }
        if (inBlock || line.includes("docgen:skip")) continue;
        for (const [k, re] of GUARD) {
            const m = line.match(re);
            const num = m ? Number(m[1] ?? m[2]) : NaN;
            if (m && num !== V[k] && !/[→>]|era |antes|de v?\d|bump|\d+→/.test(line)) {
                errors.push(`${file}:${i + 1}: '${k} ${num}' ≠ vigente ${V[k]} ` +
                    `(histórico → añade \`<!-- docgen:skip -->\` a la línea)`);
            }
        }
    }
}

for (const m of missingCells)
    errors.push(`docgen: ${m} — completa la fuente (catalog/semantics/schema)`);

if (errors.length) {
    for (const e of errors) console.error(`  ✗ ${e}`);
    console.error(`[doc-sync] ${errors.length} drift(s)`);
    process.exit(1);
}
console.log(`[doc-sync] ${WRITE ? "bloques reinyectados" : "OK"} — ` +
    `${targets.length + specTargets.length} archivos (${specTargets.length} spec/), ${Object.keys(BLOCKS).length} tipos de bloque`);
