#!/usr/bin/env node
// run-semantics.mjs — ejecuta tests/semantics/corpus.js en 4 lanes y compara
// la salida canónica probe-a-probe (U19: semántica por par declarado).
//
// Lanes:
//   qjs-source    QuickJS-ng sobre el source — referencia de semántica nativa
//   hermes-source hermes(clone) sobre HBC del source — divergencias nativas
//   qjs-es5       QuickJS-ng sobre el ES5 bajado — artefacto de producción
//   hermes-es5    hermes(clone) sobre HBC del ES5 — artefacto de producción
//
// GATE (contrato de producción): qjs-es5 == hermes-es5 — ambos motores
// ejecutan el MISMO artefacto ES5 en producción; la paridad exige salida
// idéntica probe-a-probe. Además cada lane de producción se compara con
// qjs-source como tabla informativa:
//   - diffs source→es5 iguales en ambos motores = semántica que el lowering
//     elimina uniformemente (ej. TDZ, BigInt) — restricción documentada para
//     código embebido, no divergencia.
//   - diffs de hermes-source = construcciones que el runtime nativo ejecuta
//     mal — justifican qué categorías de lowering siguen obligatorias.
// Requiere el par Hermes (cli/hermes-pair.mjs — ADR-0072); sin par, las lanes
// hermes son SKIP y el gate corre sobre qjs-es5 vs qjs-source como info.
import { spawnSync } from "node:child_process";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHermesPair } from "./hermes-pair.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS = path.join(ROOT, "tests/semantics/corpus.js");
const QJS = process.env.QJS_BIN ?? path.join(ROOT, "../quickjs-ng/build/qjs");
const GEN_ES5 = path.join(ROOT, "cli/gen-es5.mjs");

const tmp = mkdtempSync(path.join(tmpdir(), "elur-sem-"));
const es5 = path.join(tmp, "corpus.es5.js");
const srcHbc = path.join(tmp, "corpus.src.hbc");
const es5Hbc = path.join(tmp, "corpus.es5.hbc");

function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 30_000 });
  const m = /SEM-BEGIN\|(.*)\|SEM-END/.exec(r.stdout ?? "");
  if (!m) return { ok: false, err: (r.stderr || r.stdout || "sin salida").trim().split("\n").pop() };
  const probes = {};
  for (const p of m[1].split("|")) {
    const eq = p.indexOf("=");
    probes[p.slice(0, eq)] = p.slice(eq + 1);
  }
  return { ok: true, probes };
}

const lower = spawnSync("bun", [GEN_ES5, CORPUS, es5], { encoding: "utf8" });
if (lower.status !== 0) { console.error(lower.stderr); process.exit(2); }

const lanes = {};
lanes["qjs-source"] = run(QJS, ["--std", CORPUS]);
lanes["qjs-es5"] = run(QJS, ["--std", es5]);

const pair = resolveHermesPair(ROOT);
if (pair) {
  for (const [src, hbc] of [[CORPUS, srcHbc], [es5, es5Hbc]]) {
    const c = spawnSync(pair.hermesc, ["-emit-binary", "-O", "-out", hbc, src], { encoding: "utf8" });
    if (c.status !== 0) { console.error(`[sem] hermesc falló sobre ${src}: ${c.stderr}`); process.exit(2); }
  }
  lanes["hermes-source"] = run(pair.hermes, [srcHbc]);
  lanes["hermes-es5"] = run(pair.hermes, [es5Hbc]);
  console.error(`[sem] par hermes: ${pair.note}`);
} else {
  console.error("[sem] sin par Hermes declarado — lanes hermes SKIP (ADR-0072)");
}

const src = lanes["qjs-source"];
if (!src.ok) { console.error(`[sem] lane de referencia falló: ${src.err}`); process.exit(2); }
const names = Object.keys(src.probes);

function diffList(a, b) {
  return names.filter(n => a.probes[n] !== b.probes[n])
    .map(n => `${n}:${a.probes[n]}→${b.probes[n]}`);
}

// Tabla informativa: divergencias nativas del runtime Hermes sin lowering.
if (lanes["hermes-source"]?.ok) {
  const d = diffList(src, lanes["hermes-source"]);
  console.log(`SEM-INFO hermes-source divergencias=${d.length}${d.length ? " [" + d.join(", ") + "]" : ""}`);
} else if (lanes["hermes-source"]) {
  console.log(`SEM-INFO hermes-source ERROR — ${lanes["hermes-source"].err}`);
}
// Tabla informativa: semántica que el lowering ES5 elimina (igual en ambos motores).
for (const l of ["qjs-es5", "hermes-es5"]) {
  if (lanes[l]?.ok) {
    const d = diffList(src, lanes[l]);
    console.log(`SEM-INFO ${l} vs source — lowering elimina: ${d.length ? d.join(", ") : "nada"}`);
  }
}

// GATE: los dos artefactos de producción idénticos.
const prod = ["qjs-es5", "hermes-es5"].filter(l => lanes[l]);
let failed = 0;
if (prod.length === 2 && lanes[prod[0]].ok && lanes[prod[1]].ok) {
  const d = diffList(lanes[prod[0]], lanes[prod[1]]);
  if (d.length) { failed++; console.log(`SEM-LANE producción FAIL — ${d.join(", ")}`); }
  else console.log(`SEM-LANE producción PASS — qjs-es5 ≡ hermes-es5 en ${names.length} probes`);
} else {
  for (const l of prod) if (!lanes[l].ok) { failed++; console.log(`SEM-LANE ${l} ERROR — ${lanes[l].err}`); }
  if (prod.length < 2) console.log("SEM-LANE producción SKIP — falta par Hermes");
}
// Medición del coste del lowering sobre el corpus (audit: "cambio de
// lowering acompañado de tamaño medido"). Source→ES5→HBC.
const sz = (p) => { try { return statSync(p).size; } catch { return 0; } };
console.log(`SEM-SIZE corpus source=${sz(CORPUS)}B es5=${sz(es5)}B hbc-src=${sz(srcHbc)}B hbc-es5=${sz(es5Hbc)}B`);
console.log(`SEM-END ${failed === 0 ? "PASS" : `FAIL(${failed})`} lanes=${Object.keys(lanes).length} probes=${names.length}`);
process.exit(failed === 0 ? 0 : 1);
