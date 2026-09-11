// ─────────────────────────────────────────────────────────────────────
// Vocabulario universal de eventos — §3.3 · CONTRATO CONGELADO v1
// Nombres de intención, no de plataforma; cada backend mapea al nativo.
// Añadir un evento requiere ADR (afecta a todos los backends).
// ─────────────────────────────────────────────────────────────────────

export type UniversalEvent =
    | "press"          // click + Enter/Espacio · touch-up-inside
    | "longPress"      // long-press · context click secundario
    | "hover"          // mouseover/out · pencil hover
    | "focus"          // focusin · foco nativo
    | "blur"           // focusout · pierde foco
    | "contextMenu"    // click derecho · long-press contextual
    | "shortcut"       // combinación de teclas (props: combo)
    | "pan"            // drag/gesto continuo (continuous)
    | "scroll"         // scroll continuo (continuous)
    | "input"          // texto por keystroke (IME composition-safe, ADR-0007)
    | "change"         // valor confirmado (blur/enter/toggle)
    | "submit";        // submit de formulario / acción principal

/** Clase por defecto si EventBinding.class no se declara. */
export const EVENT_DEFAULT_CLASS: Record<UniversalEvent, "discrete" | "continuous"> = {
    press: "discrete",
    longPress: "discrete",
    hover: "continuous",
    focus: "discrete",
    blur: "discrete",
    contextMenu: "discrete",
    shortcut: "discrete",
    pan: "continuous",
    scroll: "continuous",
    input: "continuous",
    change: "discrete",
    submit: "discrete",
};
