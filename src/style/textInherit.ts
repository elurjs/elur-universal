// src/style/textInherit.ts — semántica tipográfica heredable (ADR-0127,
// IR_VERSION 9→10). DOM-free. Fuente única: el reconciler la aplica en
// vivo (resolveStyle) y el downleveler 10→9 la hornea (sdui/downlevel)
// — un cambio aquí cambia ambos lados a la vez, como exige el contrato.

/** Claves tipográficas que heredan los descendientes con texto. Los
 *  backends no implementan cascada (ADR-0003): el reconciler las emite
 *  en cada nodo de `TEXT_BEARING` que no las fija. */
export const TEXT_INHERITED_KEYS = [
    "color", "fontFamily", "fontSize", "fontWeight", "fontStyle",
    "lineHeight", "letterSpacing", "textAlign", "textTransform",
];

export const TEXT_BEARING = new Set(["text", "button", "text-input"]);

/** ADR-0127 — `flex` → longhands; los longhands explícitos ganan. */
export function expandFlex(
    style: Record<string, unknown>,
): Record<string, unknown> {
    if (!("flex" in style)) return style;
    const { flex, ...rest } = style;
    const b = flex as { kind?: string } | null;
    const bound = !!b && typeof b === "object" && b.kind === "signal";
    const n = bound ? 1 : Number(flex);
    const parts: Record<string, unknown> = n > 0
        ? { flexGrow: bound ? flex : n, flexShrink: 1, flexBasis: 0 }
        : n < 0 ? { flexGrow: 0, flexShrink: -n } : { flexGrow: 0, flexShrink: 0 };
    return { ...parts, ...rest };
}
