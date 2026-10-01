// Semántica como ops (ADR-0108) — el vocabulario de accesibilidad es un
// contrato propio del Display List, no props ad-hoc que cada backend
// interpreta. DOM-free (corre en QuickJS/Hermes).
//
// CONTRATO:
//   - Las claves semánticas viajan EXCLUSIVAMENTE en la op
//     `update-semantics` (opcode 24) — el reconciler las separa de
//     `update-props` en el punto de emisión (estáticas y signal-bound).
//   - Cada clave declara su materialización por plataforma en
//     SEMANTIC_PROPS — una clave sin mapeo en un backend es un agujero
//     de a11y certificable, no una prop ignorada.
//   - Los valores son escalares: string | boolean | number. null retira
//     la clave (mismo tag 2 que update-style).
//   - `as` (heading) NO entra — es semántica estructural ya modelada en
//     el IR; `state` (checked/disabled/selected dict) queda diferido:
//     necesita su propio vocabulario de estado (ADR-0108 §diferidos).
//
// Cambios al vocabulario = ADR + bump SEMANTICS_VERSION; cambios al wire
// de la op = ADR + bump DL_ABI_VERSION.

export const SEMANTICS_VERSION = 1;

export type SemanticKey = "label" | "accessible" | "role" | "live";

/** Materialización contractual por clave y plataforma (fuente normativa —
 *  los appliers web/android implementan estas filas; el TCK T4 las
 *  certifica). */
export const SEMANTIC_PROPS: Readonly<Record<SemanticKey, {
    web: string;
    android: string;
}>> = {
    // Nombre accesible del nodo — TalkBack/VoiceOver/screen reader lo
    // leen en lugar del contenido.
    label: {
        web: "img → alt; resto → aria-label",
        android: "View.contentDescription",
    },
    // false saca al nodo del árbol de a11y (decorativo); default = true.
    accessible: {
        web: "false → aria-hidden=\"true\"",
        android: "IMPORTANT_FOR_ACCESSIBILITY_NO / YES",
    },
    // Rol a11y declarado (button, header, img, link…) — distinto del
    // tipo visual del nodo: un <row> con role="button" se anuncia como
    // botón. Valores: vocabulario ARIA sin prefijo.
    role: {
        web: "atributo role",
        android: "AccessibilityNodeInfoCompat.roleDescription",
    },
    // Región viva: los cambios de texto se anuncian solos.
    // "polite" (espera silencio) | "assertive" (interrumpe).
    live: {
        web: "aria-live",
        android: "View.accessibilityLiveRegion (1=polite, 2=assertive)",
    },
};

const KEYS: ReadonlySet<string> = new Set(Object.keys(SEMANTIC_PROPS));

/** ¿La clave de prop pertenece al vocabulario semántico (op dedicada)? */
export function isSemanticProp(key: string): boolean {
    return KEYS.has(key);
}

/** Valores permitidos de `live` — resto se descarta (falsy-safe). */
export function liveRegionValue(v: unknown): 1 | 2 | 0 {
    return v === "assertive" ? 2 : v === "polite" ? 1 : 0;
}
