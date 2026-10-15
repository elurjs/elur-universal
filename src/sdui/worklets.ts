// src/sdui/worklets.ts — worklets como dato SDUI (ADR-0165/0182).
// El documento transporta la forma serializable `WorkletSpec` (src +
// capturas explícitas) — la única lógica que viaja como dato; la firma
// del envelope la cubre igual que al resto del documento. El cliente
// materializa un `Worklet` real: `src` se evalúa en el motor (QuickJS/
// Hermes — la función evaluada corre en el sandbox del runtime, misma
// confianza que un bundle servido) y las capturas `capture` ligan por
// nombre a las signals materializadas del envelope. Nodo referencia por
// nombre: `scrollFx:"w"` | `{worklet:"w"}` en el dialecto rico.

import type { Signal } from "@elurjs/core/signals";
import type {
    DragRelease, Worklet, WorkletTiming,
} from "../animations/worklet";
import {
    emitCaptureWarning, validateWorkletSrc,
} from "../animations/captureCheck";
import { diagnostic, type Diagnostic } from "./diagnostics";

/** ADR-0185 §cuotas — techo del `src` del wire: el worklet es código
 *  del firmante que corre en el motor; sin cota un envelope grande
 *  es un vector de parseo. Fail-closed: exceder → `sdui.worklet.size`
 *  y el spec no materializa. */
export const SDUI_WORKLET_MAX_SRC = 8192;

/** ADR-0185 §cuotas — el `src` del wire DEBE ser una función literal:
 *  `function(…){…}` (con nombre o `async`) o arrow `(…) => …`. La
 *  evaluación `return (src)` ejecuta cualquier expresión — una IIFE
 *  `(function(){…})()` correría su cuerpo en el materializador sin
 *  presupuesto. Exigir la forma literal cerrada en `}` (o el cuerpo
 *  arrow) garantiza que evaluar devuelve la función sin correr nada:
 *  `function(){}()` no termina en `}` → `sdui.worklet.form`, rechazado
 *  antes de `new Function`. */
/** Params de función literal: identificadores, comas, `...` — sin
 *  `()`/`{}`/`;` anidados (un default con llamada es una expresión con
 *  efectos posibles; los worklets del wire no los necesitan). */
const PARAMS_RE = /^[^(){};]*$/;

function skipWs(s: string, i: number): number {
    while (i < s.length && /\s/.test(s[i])) i++;
    return i;
}

/** Consume `(…)` sin anidar desde `i`; devuelve el índice tras `)` o -1. */
function scanParams(s: string, i: number): number {
    if (s[i] !== "(") return -1;
    const close = s.indexOf(")", i + 1);
    if (close < 0 || !PARAMS_RE.test(s.slice(i + 1, close))) return -1;
    return close + 1;
}

/** Consume `{…}` con conteo de llaves desde `i`; -1 si no cierra.
 *  Los strings no se reconocen: un `}` dentro de un literal cuenta
 *  como cierre — falso rechazo posible, nunca falso pase (fail-closed). */
function scanBlock(s: string, i: number): number {
    if (s[i] !== "{") return -1;
    let depth = 0;
    for (let j = i; j < s.length; j++) {
        if (s[j] === "{") depth++;
        else if (s[j] === "}") {
            depth--;
            if (depth === 0) return j + 1;
        }
    }
    return -1;
}

/** `src` evalúa a función sin ejecutar nada (ADR-0185): solo la forma
 *  `function …(params){body}` (async opcional) o `params => body` — la
 *  evaluación `return (src)` de una expresión arbitraria ejecutaría
 *  IIFEs y el operador coma en el materializador, sin presupuesto.
 *  Tras el cuerpo de la función solo se admite whitespace: cualquier
 *  `;`, `,` o `()` fuera del literal es un efecto → rechazado. */
export function isWorkletSrcLiteral(src: string): boolean {
    const s = src;
    let i = skipWs(s, 0);
    if (s.startsWith("async", i)) i = skipWs(s, i + 5);
    if (s.startsWith("function", i)) {
        i = skipWs(s, i + 8);
        // nombre opcional
        const nm = /^[$\w]+/.exec(s.slice(i));
        if (nm) i = skipWs(s, i + nm[0].length);
        const pe = scanParams(s, i);
        if (pe < 0) return false;
        i = skipWs(s, pe);
        const be = scanBlock(s, i);
        return be >= 0 && skipWs(s, be) === s.length;
    }
    // Arrow: `(params) => …` | `ident => …`
    if (s[i] === "(") {
        const pe = scanParams(s, i);
        if (pe < 0) return false;
        i = skipWs(s, pe);
    } else {
        const nm = /^[$\w]+/.exec(s.slice(i));
        if (!nm) return false;
        i = skipWs(s, i + nm[0].length);
    }
    return s.startsWith("=>", i);
}

/** Globals con poder ambiente ensombrecidos a `undefined` dentro del
 *  worklet evaluado (ADR-0185): el worklet solo debe leer signals y
 *  escribir vía capturas — I/O, timers, módulos, eval anidado y el
 *  propio `globalThis` no son alcanzables. No es sandbox real: la
 *  cadena de prototipos del motor sigue expuesta (límite declarado —
 *  la cuota CPU dura vive en el runtime UI nativo, que sí tiene
 *  interrupt handler / límites de memoria y pila). */
const SHADOWED_GLOBALS = [
    "globalThis", "self", "window", "global", "Function", "eval",
    "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "Worker",
    "importScripts", "postMessage", "close", "setTimeout",
    "setInterval", "setImmediate", "queueMicrotask", "Promise",
    "require", "process", "module", "exports", "std", "os", "print",
    "console",
];

/** Forma wire del worklet en `doc.worklets` — espejo de WorkletSpec
 *  (animations/worklet.ts) más `release` (ADR-0089 §gestures). */
export type SduiWorkletSpec = {
    /** Cuerpo de la fn de frame como fuente ES — "(t, s) => {…}" o
     *  "function(t, s) {…}". Evaluado una vez al montar. */
    src: string;
    /** nombre local dentro de la fn → signal del envelope. */
    capture?: Record<string, string>;
    /** Timing para drivers paramétricos (no lo usan los marcadores de
     *  nodo — lo reservan `animate`/future surface). */
    timing?: WorkletTiming;
    /** alias local → región CESM workletSafe (ADR-0087 §cesm). */
    cesm?: Record<string, string>;
    /** Settle post-release de drag (ADR-0089 §gestures). */
    release?: DragRelease;
};

/** Evalúa el `src` a Worklet.fn: los nombres locales de `capture`
 *  quedan ligados a las Signal reales vía parámetros externos —
 *  `function(y){ headerY.value = … }` lee la misma signal que el
 *  proxy del contexto UI (mismo contrato de captura explícita). */
function evalWorkletFn(
    src: string, bound: Record<string, Signal<unknown>>,
): ((...a: unknown[]) => void) | null {
    try {
        const locals = Object.keys(bound);
        // Sin "use strict" — en strict `eval` no es nombre de binding
        // legal y el factory entero sería SyntaxError. En sloppy el
        // parámetro ensombrece igual: `eval(...)` y `(0,eval)(...)`
        // dentro del src resuelven al param undefined → falla.
        const factory = new Function(
            ...SHADOWED_GLOBALS, ...locals,
            `return (${src});`,
        ) as (...a: unknown[]) => unknown;
        const shadowed = SHADOWED_GLOBALS.map(() => undefined);
        const fn = factory(...shadowed, ...locals.map((n) => bound[n]));
        return typeof fn === "function" ? fn as (...a: unknown[]) => void
            : null;
    } catch {
        return null;
    }
}

/** Materializa `doc.worklets` a Worklets vivos. Fail-closed: un spec
 *  malformado o con `src` que no evalúa a función produce diagnóstico y
 *  se omite del mapa — el nodo que lo referencia recibe
 *  `sdui.worklet.unknown` en el lowering. */
export function materializeWorklets(
    specs: Record<string, SduiWorkletSpec> | undefined,
    signals: Record<string, Signal<unknown>>,
): { worklets: Record<string, Worklet>; diagnostics: Diagnostic[] } {
    const diags: Diagnostic[] = [];
    const out: Record<string, Worklet> = {};
    for (const [name, spec] of Object.entries(specs ?? {})) {
        if (spec === null || typeof spec !== "object" ||
            typeof spec.src !== "string" || spec.src.length === 0) {
            diags.push(diagnostic("sdui.worklet.src", "schema", "error",
                `worklet "${name}" sin \`src\` válido`));
            continue;
        }
        if (spec.src.length > SDUI_WORKLET_MAX_SRC) {
            diags.push(diagnostic("sdui.worklet.size", "schema", "error",
                `worklet "${name}": src excede ${SDUI_WORKLET_MAX_SRC} ` +
                `bytes (${spec.src.length})`));
            continue;
        }
        if (!isWorkletSrcLiteral(spec.src)) {
            diags.push(diagnostic("sdui.worklet.form", "schema", "error",
                `worklet "${name}": src no es función literal — ` +
                `rechazado antes de evaluar`));
            continue;
        }
        const bound: Record<string, Signal<unknown>> = {};
        let badCapture = false;
        for (const [local, sig] of Object.entries(spec.capture ?? {})) {
            const s = typeof sig === "string" ? signals[sig] : undefined;
            if (!s) {
                diags.push(diagnostic("sdui.worklet.signal", "schema",
                    "error",
                    `worklet "${name}": captura "${local}" → signal ` +
                    `no declarada: ${String(sig)}`));
                badCapture = true;
                continue;
            }
            bound[local] = s;
        }
        if (badCapture) continue;
        const fn = evalWorkletFn(spec.src, bound);
        if (!fn) {
            diags.push(diagnostic("sdui.worklet.src", "schema", "error",
                `worklet "${name}": src no evalúa a función`));
            continue;
        }
        // Construcción directa — el toolchain (ADR-0088) no puede extraer
        // src de una fn no literal y avisaría en falso: `src` ya viene
        // del wire. Mismo check de capturas que worklet().
        const { missing } = validateWorkletSrc(
            spec.src, Object.keys(bound));
        if (missing.length) {
            emitCaptureWarning(
                `[elur/sdui] worklet "${name}" captura no declaradas: ` +
                `${missing.join(", ")}`);
        }
        out[name] = {
            __isWorklet: true, src: spec.src, signals: bound,
            cesm: spec.cesm, release: spec.release, fn,
        };
    }
    return { worklets: out, diagnostics: diags };
}
