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
//     el IR.
//   - v2 (ADR-0117): `state` se materializa como claves escalares
//     (`checked`/`selected`/`disabled`) — la misma clave lleva estado del
//     widget Y semántica a11y (un Switch checked lo está y lo anuncia).
//     `hint` = descripción auxiliar; `focused`/`focusable` = gestión de
//     foco programático.
//
// Cambios al vocabulario = ADR + bump SEMANTICS_VERSION; cambios al wire
// de la op = ADR + bump DL_ABI_VERSION.

export const SEMANTICS_VERSION = 2;

export type SemanticKey =
    | "label" | "accessible" | "role" | "live"
    | "checked" | "selected" | "disabled" | "hint" | "focused" | "focusable";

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
    // Estado marcado — materializa widget Y a11y (ADR-0117): un
    // CompoundButton marcado se anuncia "checked" sin trabajo extra.
    checked: {
        web: "input → .checked (a11y nativa); resto → aria-checked",
        android: "CompoundButton.isChecked + nodeInfo.checkable/checked",
    },
    selected: {
        web: "aria-selected",
        android: "View.isSelected",
    },
    // disabled=true también bloquea interacción — es la semántica a11y
    // correcta (un nodo deshabilitado no recibe foco ni eventos).
    disabled: {
        web: "aria-disabled + atributo disabled en form elements",
        android: "View.isEnabled = !v",
    },
    // Descripción auxiliar anunciada tras el label (placeholder-like).
    hint: {
        web: "input/textarea → aria-placeholder; resto → aria-description",
        android: "nodeInfo.hintText",
    },
    // Foco programático: true toma foco (también a11y en android), false
    // lo libera; null no-op.
    focused: {
        web: "el.focus() / el.blur()",
        android: "requestFocus() / clearFocus()",
    },
    focusable: {
        web: "tabindex=0 | -1; null retira",
        android: "View.isFocusable",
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
