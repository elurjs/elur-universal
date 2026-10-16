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
import {
    hasDynamicImport, isIdentName, isWorkletSrcLiteral, SHADOWED_GLOBALS,
} from "../animations/workletForm";
import { diagnostic, type Diagnostic } from "./diagnostics";

// El form-check y la lista de globals ensombrecidos viven en
// animations/workletForm.ts — son el contrato de cualquier frontera de
// compilación de worklets (realm principal, contexto UI nativo, Worker
// web), no un detalle de SDUI. Re-export por compatibilidad de API.
export { isWorkletSrcLiteral, hasDynamicImport };

/** ADR-0185 §cuotas — techo del `src` del wire: el worklet es código
 *  del firmante que corre en el motor; sin cota un envelope grande
 *  es un vector de parseo. Fail-closed: exceder → `sdui.worklet.size`
 *  y el spec no materializa. */
export const SDUI_WORKLET_MAX_SRC = 8192;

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
    if (hasDynamicImport(src)) return null;
    try {
        const locals = Object.keys(bound);
        // Sin "use strict" en el factory — `eval` no es nombre de
        // binding legal en strict. La STRICTNESS va en el wrapper
        // interno: `return (function(){"use strict"; return (src)})()`
        // — el src compilado hereda strict → `this` dentro de la fn es
        // undefined al llamarla (ADR-0188: sloppy regalaba `this` =
        // globalThis — `this.eval(...)`/`this.ElurBridge` eran
        // alcanzables aunque los nombres estuvieran ensombrecidos).
        const factory = new Function(
            ...SHADOWED_GLOBALS, ...locals,
            `return (function(){"use strict"; return (${src});})();`,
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
        if (hasDynamicImport(spec.src)) {
            diags.push(diagnostic("sdui.worklet.src", "schema", "error",
                `worklet "${name}": src contiene import() dinámico — ` +
                `canal de carga/egreso no permitido`));
            continue;
        }
        const bound: Record<string, Signal<unknown>> = {};
        let badCapture = false;
        for (const [local, sig] of Object.entries(spec.capture ?? {})) {
            if (!isIdentName(local)) {
                // El local viaja como parámetro del factory — un nombre
                // no-identificador inyectaría sintaxis en la lista.
                diags.push(diagnostic("sdui.worklet.signal", "schema",
                    "error",
                    `worklet "${name}": captura "${local}" no es ` +
                    `identificador`));
                badCapture = true;
                continue;
            }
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
