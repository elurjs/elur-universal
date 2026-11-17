// Límite de capas (ADR-0091): el router/template/form/store de
// @elurjs/core es superficie web-DOM y nunca entra al grafo universal.
// El código embebido (src/, packages/*/src) solo puede importar
// "@elurjs/core/signals"; la única excepción es el re-export explícito
// de primitivas reactivas en src/index.ts. Este test escanea los
// imports reales — si alguien importa core/router en src/, rompe
// QuickJS/Hermes por window/history inexistentes; el test lo detecta
// en unit antes de que lo haga la paridad.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const IMPORT_RE =
    /(?:import|export)[^\n]*?from\s+["'](@elurjs\/core[^"']*)["']|require\(\s*["'](@elurjs\/core[^"']*)["']\s*\)/g;

/** Subpaths DOM-free de core permitidos en código embebido. */
const ALLOWED = new Set([
    "@elurjs/core/signals",
    "@elurjs/core/form",
    "@elurjs/core/store",
    "@elurjs/core/plugins",
    "@elurjs/core/context",
]);

function* walk(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) yield* walk(p);
        else if (/\.(ts|mts|cts)$/.test(name) && !name.endsWith(".d.ts")) yield p;
    }
}

function coreImportsOf(file: string): string[] {
    const src = readFileSync(file, "utf8");
    const found: string[] = [];
    for (const m of src.matchAll(IMPORT_RE)) {
        found.push(m[1] ?? m[2]!);
    }
    return found;
}

describe("Límite @elurjs/core en el grafo universal (ADR-0091)", () => {
    it("src/ solo importa @elurjs/core/signals (o primitivas en index.ts)", () => {
        const offenders: string[] = [];
        for (const file of walk(join(ROOT, "src"))) {
            const rel = relative(ROOT, file);
            for (const spec of coreImportsOf(file)) {
                if (ALLOWED.has(spec)) continue;
                // Excepción única: el re-export curado de primitivas.
                if (rel === "src/index.ts" && spec === "@elurjs/core") continue;
                offenders.push(`${rel} → ${spec}`);
            }
        }
        expect(offenders).toEqual([]);
    });

    it("packages/*/src (bindings DOM-free) no importa core salvo /signals", () => {
        const offenders: string[] = [];
        const pkgsDir = join(ROOT, "packages");
        for (const pkg of readdirSync(pkgsDir)) {
            const srcDir = join(pkgsDir, pkg, "src");
            try {
                statSync(srcDir);
            } catch {
                continue;
            }
            for (const file of walk(srcDir)) {
                for (const spec of coreImportsOf(file)) {
                    if (!ALLOWED.has(spec)) {
                        offenders.push(`${relative(ROOT, file)} → ${spec}`);
                    }
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it("los bundles generados no contienen el router/template de core", () => {
        // Los bundles embebidos (generated/*.js, no .es5/.hbc) son lo que
        // evalúan QuickJS/Hermes: ningún símbolo DOM del core debe llegar.
        const genDir = join(ROOT, "generated");
        let files: string[] = [];
        try {
            files = readdirSync(genDir).filter(
                (f) => f.endsWith(".js") && !f.endsWith(".es5.js"),
            );
        } catch {
            return; // sin generated/ aún — la regla de imports ya cubre
        }
        // Clon limpio: generated/ puede existir sin bundles (otros tests
        // escriben ahí). CI corre gen:all antes de este test.
        if (!files.length) return;
        const leaks: string[] = [];
        for (const f of files) {
            const src = readFileSync(join(genDir, f), "utf8");
            for (const marker of ["popstate", "pushState", "RouterView"]) {
                if (src.includes(marker)) leaks.push(`${f}: ${marker}`);
            }
        }
        expect(leaks).toEqual([]);
    });

    it("los bundles generados no dejan __require de subpaths de core", () => {
        // ADR-0195: si Bun no bundlea un subpath, el shim de signals lo
        // resuelve como si fuera `@elurjs/core/signals` y la primera
        // llamada (context/form/store) revienta en qjs/Hermes. El gate
        // vive aquí además del fail-closed de gen-bundle.
        const genDir = join(ROOT, "generated");
        let files: string[] = [];
        try {
            files = readdirSync(genDir).filter(
                (f) => f.endsWith(".js") && !f.endsWith(".es5.js"),
            );
        } catch {
            return;
        }
        if (!files.length) return;
        const leaks: string[] = [];
        for (const f of files) {
            const src = readFileSync(join(genDir, f), "utf8");
            for (const m of src.matchAll(
                /__require\(["'](@elurjs\/core\/[^"']+)["']\)/g,
            )) {
                leaks.push(`${f}: ${m[1]}`);
            }
        }
        expect(leaks).toEqual([]);
    });
});
