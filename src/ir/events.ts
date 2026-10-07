// Vocabulario universal de eventos — §3.3 · CONTRATO CONGELADO v2
// (v2, ADR-0152: +`action` — invocación de acciones a11y del host).
// Nombres de intención, no de plataforma; cada backend mapea al nativo.
// Añadir un evento requiere ADR (afecta a todos los backends).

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
    | "select"         // selección de texto cambió — payload "start,end" (ADR-0021)
    | "submit"         // submit de formulario / acción principal
    | "action";        // acción a11y personalizada invocada (ADR-0152) — payload {action:id}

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
    select: "discrete",
    submit: "discrete",
    action: "discrete",
};
