// src/events.ts — CONTRATO DOM-free del envelope de evento (V14, ADR-0047).
//
// Toda entrega de evento a la app usa la MISMA forma en todas las
// plataformas: el backend normaliza el evento nativo (DOM Event en web,
// strings sueltos en Android) a EventEnvelope ANTES de invocar el
// handler. La app nunca ve `e.target.value` ni parsea "true"/"3,5" —
// `ev.data` ya es el payload tipado del vocabulario.
//
// DOM-free: este módulo es puro — corre en QuickJS/Hermes.

/** Versión del contrato de eventos — bump si cambia la forma. */
export const EVENT_CONTRACT_VERSION = 5; // ADR-0179: payloads de hover/longPress/pan/submit/shortcut

/** Origen declarado del evento (V14): gesto/IME real vs. aplicación
 *  programática. Los backends lo rellenan honestamente — un setText
 *  programático suprimido no llega, un SeekBar.fromUser=false sí lo
 *  declara. */
export type EventOrigin = "user" | "program";

/** Payload tipado por vocabulario de evento. `composing` refleja
 *  composición IME en curso (InputEvent.isComposing en web; spans
 *  SPAN_COMPOSING en Android) — la app decide si tratar el texto como
 *  provisional. */
export interface EventDataMap {
    /** `key` llega cuando el press viene de una fila template de lista
     *  nativa — el payload del attach (`{"key"}` del item bindeado,
     *  ADR-0054) se mergea en `data` del envelope. Aditivo: ya viajaba
     *  por el wire; la declaración de tipos lo expone. */
    press: { key?: string };
    /** `text` siempre presente; `progress` solo en sliders (range). */
    input: { text: string; progress?: number; composing: boolean };
    /** ADR-0109 — ciclo de vida de la composición IME: start abre el
     *  tramo provisional, update lo refresca (mismo dato que `input`
     *  con composing=true), end lo confirma. `text` es el contenido del
     *  tramo en cada fase. Escrituras `value` durante start..end se
     *  difieren (src/backends/textInputProtocol.ts). */
    composition: { phase: "start" | "update" | "end"; text: string };
    change: { checked: boolean };
    /** `ty` solo viaja en ticks de fling (target Y del scroll) — ausente
     *  fuera de fling (sentinela host -1 filtrada). `node` identifica el
     *  scroll-view emisor cuando varios comparten handler (host Android;
     *  web no lo envía). */
    scroll: { y: number; x?: number; vh: number; vw?: number; ch?: number; cw?: number; ty?: number; node?: number };
    select: { start: number; end: number };
    focus: Record<string, never>;
    blur: Record<string, never>;
    /** ADR-0152 — acción a11y personalizada invocada por el lector de
     *  pantalla (TalkBack `performAccessibilityAction`) o por un
     *  `elur:action` CustomEvent en web. `action` es el id declarado en
     *  la clave semántica `actions` ("expand", "share", …). */
    action: { action: string };
    /** ADR-0159 — entrada de puntero en desktop (mouse/trackpad/lápiz).
     *  `x/y` en unidades lógicas relativas al nodo. Las fases `down`/`up`
     *  no existen: la activación sigue siendo `press`. */
    pointer: { phase: "enter" | "leave" | "move"; x: number; y: number };
    /** ADR-0159 — activación de menú contextual (right-click desktop;
     *  el host móvil puede mapear long-press). `x/y` relativas al nodo. */
    contextMenu: { x: number; y: number };
    /** ADR-0159 — tecla física, vocabulario DOM `KeyboardEvent.key`
     *  ("Enter", "Escape", "a", "F5") — el host traduce su keycode. */
    key: { key: string; ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean };
    /** ADR-0179 — el puntero entra en el nodo (mouse/trackpad/lápiz).
     *  Solo la entrada: salida y movimiento viajan por `pointer`. */
    hover: Record<string, never>;
    /** ADR-0179 — pulsación mantenida sobre el nodo (umbral del SO:
     *  ViewConfiguration en Android, gesto long-press de GTK; web 500 ms
     *  sin desplazarse más de 8 px). `x/y` lógicas relativas al nodo. Un
     *  long-press consumido no produce además `press`. */
    longPress: { x: number; y: number };
    /** ADR-0179 — arrastre continuo: `start` al superar el umbral de
     *  desplazamiento del SO (web 8 px), `move` por muestra, `end` al
     *  soltar, `cancel` si el SO retira el gesto. `x/y` = posición actual
     *  relativa al nodo; `dx/dy` = desplazamiento acumulado desde el
     *  inicio del gesto (lógicas). Un pan iniciado no produce `press`. */
    pan: { phase: "start" | "move" | "end" | "cancel"; x: number; y: number; dx: number; dy: number };
    /** ADR-0179 — acción principal de un `text-input`: Enter físico o la
     *  acción del IME (la etiqueta la elige `enterkey`). Nunca durante
     *  composición IME. `text` = valor vigente del campo. */
    submit: { text: string };
    /** ADR-0179 — combo de la prop `shortcut` pulsado (ámbito ventana,
     *  src/ir/shortcut.ts). `combo` en forma canónica ("ctrl+s"). */
    shortcut: { combo: string };
    refresh: Record<string, never>;
    endReached: { y?: number; ch?: number; distanceFromEnd?: number };
    /** ADR-0204 — carga exitosa de imagen. `fallback` indica que el
     *  recurso mostrado es `fallbackSrc` (el primario falló). */
    load: { width?: number; height?: number; fallback?: boolean };
    /** ADR-0204 — fallo definitivo de imagen (sin fallback o fallback
     *  también falló). `fallback` distingue el segundo caso. */
    error: { message?: string; fallback?: boolean };
    pinch: { phase: "start" | "move" | "end" | "cancel"; scale: number; focalX: number; focalY: number };
}

export type EventName = keyof EventDataMap;

/** Envelope uniforme — la única forma que recibe un handler de app. */
export interface EventEnvelope<E extends EventName = EventName> {
    v: number;
    event: E;
    origin: EventOrigin;
    /** Reloj del host en ms (no del engine) — comparable entre eventos. */
    ts: number;
    data: EventDataMap[E];
}

/** Construye el envelope — los backends lo usan al despachar. */
export function makeEnvelope<E extends EventName>(
    event: E,
    origin: EventOrigin,
    data: EventDataMap[E],
    ts: number,
): EventEnvelope<E> {
    return { v: EVENT_CONTRACT_VERSION, event, origin, ts, data };
}

/** Parsea un envelope serializado (Android lo envía como JSON por el
 *  bridge). Devuelve null si la forma no es la del contrato — el caller
 *  decide el fallback (payload legacy sin sobre). Fail-closed: exige
 *  los 5 campos del contrato, no un subconjunto — un envelope sin
 *  `origin` declarado no es admisible (la app no puede distinguir
 *  gesto real de mutación programática). */
export function parseEnvelope(json: string): EventEnvelope | null {
    if (typeof json !== "string" || json.charCodeAt(0) !== 0x7b /* { */) {
        return null;
    }
    try {
        const o = JSON.parse(json) as Partial<EventEnvelope> | null;
        if (o && o.v === EVENT_CONTRACT_VERSION &&
            typeof o.event === "string" &&
            (o.origin === "user" || o.origin === "program") &&
            typeof o.ts === "number" &&
            typeof o.data === "object" && o.data !== null) {
            return o as EventEnvelope;
        }
        return null;
    } catch {
        return null;
    }
}
