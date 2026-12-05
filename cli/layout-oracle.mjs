#!/usr/bin/env bun
// Oráculo de layout L1 (ADR-0107): corre los casos de tests/layout/corpus/
// contra el Yoga vendored compilado host-side (native/layout-oracle) y
// compara con los rects esperados derivados del browser. Uso:
//   bun cli/layout-oracle.mjs            # corre todo el corpus
//   bun cli/layout-oracle.mjs --verbose  # drift por propiedad
// Exit 1 si algún nodo difiere más que la tolerancia (0.5pt).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const corpusDir = join(root, 'tests/layout/corpus');
const oracleDir = join(root, 'native/layout-oracle');
const taffyDir = join(root, 'native/layout-taffy');
const engine = (process.env.ELUR_LAYOUT_ENGINE ?? 'taffy').toLowerCase();
const bin = engine === 'yoga'
  ? join(oracleDir, 'build/yoga_oracle')
  : (existsSync(join(taffyDir, 'target/release/layout_oracle'))
    ? join(taffyDir, 'target/release/layout_oracle')
    : join(oracleDir, 'prebuilt/linux-x64/layout_oracle'));
const TOL = 0.5; // pt — punto flotante f32 vs f64 del spec
const verbose = process.argv.includes('--verbose');

function buildOracle() {
  if (existsSync(bin)) return;
  if (engine === 'yoga') {
    console.log('[oracle] compilando yoga_oracle (yoga vendored)…');
    execFileSync('cmake', ['-B', 'build', '-S', oracleDir], { cwd: oracleDir, stdio: 'inherit' });
    execFileSync('cmake', ['--build', 'build'], { cwd: oracleDir, stdio: 'inherit' });
  } else {
    console.log('[oracle] compilando layout_oracle (Taffy Rust)…');
    execFileSync('cargo', ['build', '--offline', '--release', '--bin', 'layout_oracle'], { cwd: taffyDir, stdio: 'inherit' });
  }
}

function propToOracle(k, v) {
  if (typeof v === 'number') return `${k}=${v}`;
  return `${k}=${v}`;
}

function caseToStdin(c) {
  const lines = [];
  for (const n of c.nodes) {
    const props = Object.entries(n.style ?? {}).map(([k, v]) => propToOracle(k, v)).join(',');
    lines.push(`node ${n.id} ${n.parent ?? '-'} ${props}`);
  }
  lines.push(`layout ${c.nodes[0].id} ${c.root.w} ${c.root.h}`);
  return lines.join('\n') + '\n';
}

function runCase(c) {
  const r = spawnSync(bin, [], { input: caseToStdin(c), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`oracle exit=${r.status}: ${r.stderr}`);
  const got = {};
  for (const line of r.stdout.trim().split('\n')) {
    const [id, x, y, w, h] = line.split(/\s+/);
    got[id] = [+x, +y, +w, +h];
  }
  return got;
}

let pass = 0, fail = 0;
buildOracle();
for (const f of readdirSync(corpusDir).filter(f => f.endsWith('.json')).sort()) {
  const doc = JSON.parse(readFileSync(join(corpusDir, f), 'utf8'));
  if (!doc.cases) continue; // metadata (p.ej. web-divergences.json)
  for (const c of doc.cases) {
    const got = runCase(c);
    const diffs = [];
    for (const [id, exp] of Object.entries(c.expect)) {
      const act = got[id];
      if (!act) { diffs.push(`${id}: ausente`); continue; }
      const names = ['x', 'y', 'w', 'h'];
      for (let i = 0; i < 4; i++) {
        const d = act[i] - exp[i];
        if (Math.abs(d) > TOL)
          diffs.push(`${id}.${names[i]}: esperado ${exp[i]} obtenido ${act[i]} (Δ${d.toFixed(2)})`);
        else if (verbose && d !== 0)
          diffs.push(`${id}.${names[i]}: drift ${d.toFixed(3)} (ok)`);
      }
    }
    const bad = diffs.filter(d => !d.includes('(ok)'));
    if (bad.length) { fail++; console.log(`FAIL ${f}:${c.name}`); bad.forEach(d => console.log(`  ${d}`)); }
    else { pass++; console.log(`ok   ${f}:${c.name}`); diffs.forEach(d => console.log(`  ${d}`)); }
  }
}
console.log(`\n${pass} casos ok, ${fail} con drift >${TOL}pt`);
process.exit(fail ? 1 : 0);
