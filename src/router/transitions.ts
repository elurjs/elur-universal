// src/router/transitions.ts — registry declarativo de transiciones
// nav (ADR-0165). DOM-free: el dev registra *datos*, no código — el
// host que aplica (WAAPI / ViewPropertyAnimator / tick GTK) interpreta
// el mismo descriptor. La variante fn (WAAPI directo) sigue existiendo
// solo en el registry del backend web.
//
// Contrato del descriptor:
//   registerTransition("zoom-push", {
//     duration: 280, easing: "ease-out",
//     incoming: { from: { x: "100%" }, to: { x: 0 } },
//     outgoing: { from: { x: 0 }, to: { x: "-30%" } },
//   });
//
// Props animables (set cerrado — ADR-0165 §Decisión):
//   x, y     px (number) o "±N%" del ancho del shell
//   scale    uniforme (scaleX/Y juntos)
//   opacity  0..1
// easing: "linear" | "ease-in" | "ease-out" | "ease-in-out" | "spring"
//         (los hosts además admiten el literal "cubic-bezier(a,b,c,d)"
//         — spring es la aproximación con sobreimpulso documentada).
//
// Flujo: el screen-host resuelve {kind:"custom",name} →
// {kind:"custom",name,def} al emitir la op nav-*. `def` viaja por el
// flush JSON; el carril binario (flushOps) solo lleva el u8 del kind —
// cae a system hasta el bump de DL_ABI declarado en el ADR.

import type { TransitionSpec } from "../transport/format";

export type TransitionEasing =
    | "linear" | "ease-in" | "ease-out" | "ease-in-out" | "spring";

export type TransitionProps = {
    x?: number | string;
    y?: number | string;
    scale?: number;
    opacity?: number;
};

export type TransitionKeyframes = {
    from?: TransitionProps;
    to?: TransitionProps;
};

export type TransitionDef = {
    duration?: number; // ms (default host: 250)
    easing?: TransitionEasing | string;
    incoming?: TransitionKeyframes; // ausente → el host no toca la entrante
    outgoing?: TransitionKeyframes; // ausente → la saliente no parallaxa
};

const defs = new Map<string, TransitionDef>();
const warned = new Set<string>();

/** Registra una transición declarativa (nombre → descriptor). */
export function registerTransition(name: string, def: TransitionDef): void {
    defs.set(name, def);
}

/** Lookup directo (web lo usa para distinguir def vs fn registry). */
export function getTransitionDef(name: string): TransitionDef | undefined {
    return defs.get(name);
}

/** Resuelve el spec a emitir en la op nav-*: custom con nombre conocido
 * adjunta su `def` (viaja por flush JSON); nombre desconocido →
 * `system` + warnOnce, misma regla en los tres targets (ADR-0165). */
export function resolveTransitionSpec(
    t: TransitionSpec | undefined,
): TransitionSpec | undefined {
    if (!t || t.kind !== "custom") return t;
    const def = defs.get(t.name);
    if (def) return { kind: "custom", name: t.name, duration: t.duration, def };
    if (!warned.has(t.name)) {
        warned.add(t.name);
        const c = typeof console !== "undefined" ? console : undefined;
        // qjs --std solo expone console.log — el warn es diagnóstico,
        // nunca debe lanzar.
        (c?.warn ?? c?.log)?.call(c, `[router] transición desconocida "${t.name}" → system`);
    }
    return { kind: "system" };
}

/** Limpia registry + warnings (tests; el runtime no lo necesita). */
export function __clearTransitions(): void {
    defs.clear();
    warned.clear();
}
