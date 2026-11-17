// Vocabulario universal de eventos — §3.3 · CONTRATO CONGELADO v5
// (v4, ADR-0159: +`pointer` + `key` — entrada desktop; `contextMenu`
// gana payload {x,y}; v5, ADR-0179: payload de hover/longPress/pan/
// submit/shortcut — src/events.ts EventDataMap).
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
    | "action"         // acción a11y personalizada invocada (ADR-0152) — payload {action:id}
    | "pointer"        // puntero desktop enter/leave/move (ADR-0159) — {phase,x,y}
    | "key"            // tecla física (ADR-0159) — {key,ctrl?,alt?,shift?,meta?}
    | "refresh"        // pull-to-refresh en scroll-view/list
    | "endReached"     // umbral de scroll infinito alcanzado en scroll-view/list
    | "load"           // carga exitosa de recurso (image)
    | "error"          // fallo de carga de recurso (image)
    | "pinch";         // gesto multi-touch de escala — {scale,focalX,focalY,phase}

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
    pointer: "continuous",
    key: "discrete",
    refresh: "discrete",
    endReached: "discrete",
    load: "discrete",
    error: "discrete",
    pinch: "continuous",
};
