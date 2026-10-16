// ABI de host normativa (ADR-0172): hostAbi.ts es la spec que implementa
// un tercero (Apéndice I). Este test la ata al código real — el backend
// JS y los dos hosts — para que la tabla no pueda mentir por omisión ni
// conservar entradas muertas.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
    HOST_CALLS, HOST_CHANNELS, JS_GLOBALS, HOST_OBLIGATIONS,
} from "../../src/backends/native/hostAbi";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function* walk(dir: string, re: RegExp): Generator<string> {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "build" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) yield* walk(p, re);
        else if (re.test(name)) yield p;
    }
}

/** Nombre tabulado: `__elur_tab:<id>` cubre `__elur_tab:${id}` y
 *  `__elur_tab:$tabId`. */
const channelOf = (raw: string) => (raw.startsWith("__elur_tab:") ? "__elur_tab:<id>" : raw);
const CHANNELS = new Set(HOST_CHANNELS.map((c) => c.name));
/** Reservados que no son canales host→JS propios: el módulo del canal
 *  de control y los handlers internos que el reconciler asigna por
 *  attach-event (el host los despacha como cualquier handler). */
const RESERVED_NON_CHANNEL = new Set([
    "__elur_module_ctl", "__elur_sct:", "__elur_foc:", "__elur_vscroll:",
]);
/** ADR ≤ 0012: entrada de índice del documento maestro (Apéndice C),
 *  sin texto formal — misma regla que gen-wire-codec (ADR-0145). */
const adrKnown = (adr: string, files: Set<string>) =>
    /^ADR-\d{4}$/.test(adr) && (parseInt(adr.slice(4), 10) <= 12 || files.has(adr));

const HOST_SOURCES = [
    ...walk(join(ROOT, "targets/linux/src"), /\.(cpp|h)$/),
    ...walk(join(ROOT, "targets/android/app/src/main/java"), /\.kt$/),
    ...walk(join(ROOT, "targets/android/app/src/main/cpp"), /\.(cpp|h)$/),
];
/** Literales que un host pasa a callHandler*(...) — incluye la variante
 *  coalescida de Android y llamadas partidas en varias líneas. */
function dispatchedBy(files: string[]): Map<string, string> {
    const out = new Map<string, string>();
    const re = /callHandler(?:WithStringCoalesced|WithString|Str|0)?\(\s*"([^"]+)"/g;
    for (const f of files) {
        for (const m of readFileSync(f, "utf8").matchAll(re)) out.set(channelOf(m[1]), f);
    }
    return out;
}

describe("ABI de host normativa (ADR-0172)", () => {
    it("HOST_CALLS = miembros de la interfaz NativeBridge", () => {
        const src = read("src/backends/native/index.ts");
        const body = src.slice(
            src.indexOf("interface NativeBridge {"),
            src.indexOf("declare const ElurBridge"));
        const members = [...body.matchAll(/^ {4}([a-zA-Z]+)\??[(:]/gm)].map((m) => m[1]);
        expect(members.length).toBeGreaterThan(10);
        expect([...new Set(members)].sort()).toEqual(HOST_CALLS.map((c) => c.name).sort());
    });

    it("todo nombre __elur_* que usa src/ está tabulado", () => {
        const missing = new Set<string>();
        for (const f of walk(join(ROOT, "src"), /\.ts$/)) {
            if (f.endsWith("hostAbi.ts")) continue;
            const text = readFileSync(f, "utf8");
            // Nombre literal completo ("__elur_x") o prefijo de plantilla
            // (`__elur_x:${id}`).
            for (const m of text.matchAll(/"(__elur_[a-z_]+)"|`(__elur_[a-z_]+:)\$\{/g)) {
                const raw = m[1] ?? m[2]!;
                if (RESERVED_NON_CHANNEL.has(raw)) continue;
                const n = channelOf(raw.endsWith(":") ? raw + "x" : raw);
                if (!CHANNELS.has(n)) missing.add(n);
            }
        }
        expect([...missing]).toEqual([]);
    });

    it("todo canal que despacha un host (Linux, Android) está tabulado", () => {
        const sent = dispatchedBy(HOST_SOURCES);
        expect(sent.size).toBeGreaterThan(10);
        const missing = [...sent.keys()].filter((n) => !CHANNELS.has(n));
        expect(missing).toEqual([]);
    });

    it("ningún canal tabulado está muerto", () => {
        const sent = dispatchedBy(HOST_SOURCES);
        let srcText = "";
        for (const f of walk(join(ROOT, "src"), /\.ts$/)) {
            if (!f.endsWith("hostAbi.ts")) srcText += readFileSync(f, "utf8");
        }
        const hostText = HOST_SOURCES.map((f) => readFileSync(f, "utf8")).join("");
        const dead = HOST_CHANNELS
            .filter((c) => !c.name.startsWith("<"))
            .filter((c) => {
                const lit = c.name === "__elur_tab:<id>" ? "__elur_tab:" : `"${c.name}"`;
                return !sent.has(c.name) && !srcText.includes(lit) && !hostText.includes(lit);
            })
            .map((c) => c.name);
        expect(dead).toEqual([]);
    });

    it("JS_GLOBALS = globals que registra createEmbeddedHost (y el runner con cuota)", () => {
        const src = read("src/backends/native/index.ts")
            + read("src/animations/runner.ts");
        const regs = [...src.matchAll(/\)\.(__elur[A-Za-z]+) = /g)].map((m) => m[1]);
        expect([...new Set(regs)].sort()).toEqual(JS_GLOBALS.map((g) => g.name).sort());
    });

    it("cada entrada cita un ADR existente y lleva doc", () => {
        const adrs = new Set(readdirSync(join(ROOT, "docs/adr"))
            .filter((f) => /^\d{4}-/.test(f)).map((f) => `ADR-${f.slice(0, 4)}`));
        for (const e of [...HOST_CALLS, ...HOST_CHANNELS]) {
            expect(adrKnown(e.adr, adrs), `${e.name} → ${e.adr}`).toBe(true);
        }
        for (const c of HOST_CALLS) expect(c.doc.length, c.name).toBeGreaterThan(10);
        expect(HOST_OBLIGATIONS.length).toBeGreaterThan(3);
    });
});
