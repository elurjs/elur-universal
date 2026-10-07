// cli/measure-shared.mjs — % de código compartido de una app Elur
// (deuda §23.3: medir sobre Mareas, no inferir el claim 70-80 %).
//
// Clasificación por archivo (autoría, no bundle):
//   *.<platform>.ts|tsx          → ese platform bucket (resolver ADR-0101)
//   serve.ts, head.ts            → web (superficie SSR, ADR-0141)
//   *.gen.ts, *.d.ts, dist/…     → generado/build output (excluido)
//   resto                        → shared (entry.ts incluido: mountApp
//                                  resuelve mount.<platform>.ts — ADR-0101)
//
// Uso: bun cli/measure-shared.mjs [appDir=examples/mareas] [--json]

import { readdirSync, statSync, readFileSync } from "node:fs";
import { join, resolve, relative, basename, extname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);
const jsonOut = args.includes("--json");
const appDir = resolve(root, args.find((a) => !a.startsWith("--")) ?? "examples/mareas");

const PLATFORM_RE = /\.(web|android|ios|desktop|native)\.(ts|tsx|js)$/;
const WEB_ENTRIES = new Set(["serve.ts", "head.ts"]); // superficie SSR — ADR-0141
const SKIP_DIR = new Set(["dist", "node_modules", ".git", "build", ".elur"]);
const SKIP_FILE = /\.gen\.(ts|tsx|js)$|\.d\.ts$|\.test\.(ts|tsx)$/;

function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        const st = statSync(p);
        if (st.isDirectory()) {
            if (!SKIP_DIR.has(name)) yield* walk(p);
        } else if (/\.(ts|tsx)$/.test(name) && !SKIP_FILE.test(name)) {
            yield p;
        }
    }
}

const files = [];
for (const p of walk(appDir)) {
    const rel = relative(appDir, p).split("\\").join("/");
    const src = readFileSync(p, "utf8");
    const lines = src.split("\n").length - (src.endsWith("\n") ? 1 : 0);
    const code = src.split("\n").filter((l) => {
        const t = l.trim();
        return t !== "" && !t.startsWith("//") && !t.startsWith("*") &&
            !t.startsWith("/*") && !t.startsWith("*/");
    }).length;
    const m = PLATFORM_RE.exec(rel);
    const bucket = m ? m[1]
        : WEB_ENTRIES.has(basename(rel)) ? "web"
        : "shared";
    files.push({ file: rel, bucket, lines, code });
}

const totals = {};
for (const f of files) {
    const t = (totals[f.bucket] ??= { files: 0, lines: 0, code: 0 });
    t.files++; t.lines += f.lines; t.code += f.code;
}
const allLines = files.reduce((s, f) => s + f.lines, 0);
const allCode = files.reduce((s, f) => s + f.code, 0);
const pct = (n, d) => (d === 0 ? "0.0" : ((100 * n) / d).toFixed(1));

const report = {
    app: relative(root, appDir) || ".",
    date: new Date().toISOString().slice(0, 10),
    env: `bun ${process.version}`,
    totals: { files: files.length, lines: allLines, code: allCode },
    buckets: totals,
    sharedPct: {
        lines: pct(totals.shared?.lines ?? 0, allLines),
        code: pct(totals.shared?.code ?? 0, allCode),
    },
    files,
};

if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
}

console.log(`\nApp: ${report.app} — ${report.date} (${report.env})\n`);
for (const f of files.sort((a, b) => a.bucket.localeCompare(b.bucket) || b.lines - a.lines)) {
    console.log(`  ${f.bucket.padEnd(8)} ${String(f.lines).padStart(5)} líneas  ${f.file}`);
}
console.log(`\n  ${"─".repeat(52)}`);
for (const [bucket, t] of Object.entries(totals).sort()) {
    console.log(`  ${bucket.padEnd(8)} ${t.files} archivos · ${t.lines} líneas · ${t.code} código`);
}
console.log(`\n  compartido: ${report.sharedPct.lines}% de líneas · ${report.sharedPct.code}% de líneas de código`);
console.log(`  (fuente de autoría — excluye *.gen.ts, dist/, tests)\n`);
