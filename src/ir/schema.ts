// IR — Capa 0 · CONTRATO CONGELADO v1
// Spec: documento maestro A.4. Cambios requieren ADR + bump IR_VERSION.

import type { Signal } from "@elurjs/core/signals";

/** Versión del contrato IR. Bumpear con cada cambio de schema (ADR). */
export const IR_VERSION = 9;

export type IRDocument = {
    irVersion: number;                                  // siempre presente; == IR_VERSION
    root: IRNode;                                       // nodo raíz del árbol
    handlers?: Record<string, HandlerDescriptor>;       // funciones/commands NO serializables
    // bindings eliminado: viven inline en los nodos (A.6.1)
    // capabilities eliminado: vive en el envelope SDUI/transporte (A.6.5)
};

export type IRNode = {
    id?: string;                                        // identificador legible (dev, debugging, SDUI)
    type: IRNodeType;

    // Props universales (as, accessible, label, dir…). Pueden contener bindings inline.
    // dir = "ltr"|"rtl" — dirección de layout/texto (web: atributo dir; Android:
    // layoutDirection + textDirection). §1.4 / ADR-0071.
    props?: Record<string, unknown | Binding>;

    // Estilo portable strict-flexbox. Solo props escritas; el backend resuelve shorthands (A.6.2).
    style?: StyleInput;

    children?: IRNode[];

    // Contenido textual. Si es reactivo, TextBinding con el binding inline.
    text?: string | TextBinding;

    // Eventos como intención universal. Valor = ref a IRDocument.handlers (§3.3).
    events?: Record<string, EventBinding>;

    // Solo platform-view (ecosistema de plugins, §6.2)
    module?: string;                                    // ej. "elur.camera"
    view?: string;                                      // ej. "preview"

    // Solo shell (nodo estructural de navegación, ADR-0011)
    shellKind?: ShellKind;
    shellId?: string;
    activeTab?: string;                                 // para shellKind: "tabs"

    // Política de render (A.6.4)
    renderPolicy?: RenderPolicy;

    // Listas keyed — repeat() del core (A.6.4)
    list?: {
        items: Binding;                                 // signal/computed que retorna el array
        keyFn: string;                                  // ref a handler (key extractor)
        /** Template estático (itemSignals merge) o id de factory
         *  (ADR-0014 + ADR-0037/F12: la función NO vive en el IR —
         *  `repeat()` emite un id `"f<N>"` y registra la closure en
         *  `UIResult.factories`; el reconciler la resuelve por
         *  `options.factories[id]`. Así `IRDocument` es serializable:
         *  JSON round-trip conserva la referencia; los closures son
         *  runtime, nunca wire). */
        renderItem: IRNode | string;
        /** ADR-0031 — pool LRU acotado de filas removidas. 0/ausente =
         *  destroy directo (contrato F01). N>0: al salir del modelo la
         *  fila se detiene (remove-child ya emitido) y se aparca; si la
         *  key reaparece se re-adjunta la instancia (conserva estado y
         *  handlers); al desbordar, la menos reciente se destruye. */
        poolSize?: number;
        /** ADR-0033 — ventana virtualizada (R5.4). Solo se materializan
         *  las filas del rango visible + overscan; el resto nunca existe
         *  como nodos. CONTRATO:
         *  - `rowHeight` es FIJO en unidades lógicas (filas de altura
         *    variable quedan fuera de esta fase del contrato).
         *  - El reconciler posee la geometría de fila: emite
         *    position:absolute + top=(index*rowHeight) + height=rowHeight
         *    por update-style sobre cada raíz de fila, y height=
         *    items*rowHeight sobre el nodo lista (rango de scroll real).
         *  - `scroll` (opcional) = binding a un signal {y, vh} en
         *    unidades lógicas — y=scrollTop, vh=alto del viewport. Si
         *    falta, el reconciler auto-cablea el evento "scroll" del
         *    scroll-view ancestro (attach-event con handler interno
         *    `__elur_vscroll:<listId>`); el payload del evento scroll es
         *    {y, vh} normalizado por el backend (web: scrollTop/
         *    clientHeight CSS px; android: px físicos / density).
         *  - Interacciona con poolSize: filas que salen de ventana se
         *    aparcan (recomendado poolSize >= 2*overscan). */
        virtual?: {
            rowHeight: number;
            overscan?: number;                          // default 4
            scroll?: Binding;                           // signal {y, vh}
        };
        /** ADR-0056 — propietario de la ventana (eje ORTOGONAL a
         *  `renderPolicy`, que solo elige superficie views/Skia).
         *  - `host`: widget de colección del host (RecyclerView,
         *    UICollectionView…) — el reconciler emite ops a nivel item
         *    (`set-list-template`, `set-list-items`, `list-splice`,
         *    `list-move`, `list-update`) y el host posee ventana,
         *    reciclaje y bind por campo. Exige cap `native-list` +
         *    filas template elegibles + superficie de views. Sobre
         *    `renderPolicy:"custom"` el equivalente es la lista pintada
         *    por la superficie Skia (cap `canvas-list`, aún inexistente)
         *    — nunca un widget nativo: bajo `custom` no hay nada nativo.
         *  - `js`: ventana virtual + pool estructural en el reconciler —
         *    las filas son ops de vista normales sobre cualquier
         *    superficie. Es el único camino en hosts sin cap (web).
         *  - `auto` (default): `host` si cap + template + views; si
         *    no, `js` silencioso.
         *  Pedir `host` sin reunir las condiciones degrada a `js` con
         *  warning + motivo — la portabilidad manda sobre la preferencia.
         *  El estilizado no cambia con el propietario: estáticos al
         *  inflar, `{kind:"signal",signal:"<campo>"}` con rebind por
         *  campo; bindings a signals ajenos al item hacen la fila
         *  inelegible para `host` (U06). */
        materialization?: ListMaterialization;
    };
};

/** Factory por item de lista (ADR-0014). Estructuralmente idéntica al
 *  resultado de ui`` — no importamos UIResult para evitar ciclo con ui.ts.
 *  `keyFns`/`factories` opcionales: un ui`` anidado con repeat() dentro de
 *  la fila los aporta — el reconciler los mergea al scope de la fila. */
export type ListItemFactory = (item: unknown) => {
    document: IRDocument;
    signals: Record<string, Signal<unknown>>;
    handlers: Record<string, (e?: unknown) => void>;
    keyFns?: Record<string, (item: any) => string>;
    factories?: Record<string, ListItemFactory>;
};

// Vocabulario de nodos — las ~12 primitivas del MVP (§17 Fase 1).
// Añadir un tipo nuevo requiere ADR + bump IR_VERSION.
export type IRNodeType =
    | "column" | "row" | "text" | "button" | "image"
    | "text-input" | "switch" | "slider"
    | "scroll-view" | "list"
    | "platform-view" | "canvas"                        // canvas = Skia opt-in (ADR-0009)
    | "shell";                                          // nodo estructural (ADR-0011)

export type ShellKind = "stack" | "tabs" | "drawer" | "split";
/** ADR-0009, doc maestro §7.2 — tecnología de render para un nodo/subárbol.
 *  `native` = vistas del SO; `custom` = renderer propio Skia (100 %);
 *  `auto` = lo decide el host según capacidades. El camino JS (ventana
 *  virtualizada en JS) NO es un valor de este dial: es la implementación
 *  de respaldo de `native`/`auto` cuando el host no declara la capacidad.
 *  `custom` sin renderer Skia disponible debe fallar con diagnóstico,
 *  nunca caer en silencio al path JS.
 *  ADR-0056: este dial es SOLO la superficie (quién pinta). El propietario
 *  de la ventana de una lista es `list.materialization`, eje separado —
 *  `native` aquí no implica RecyclerView ni `custom` la lista Skia. */
export type RenderPolicy = "auto" | "custom" | "native";

/** ADR-0056 — propietario de la ventana/reciclaje/bind de una `list`.
 *  Independiente de `RenderPolicy`: `native`+`js` es válido (vistas
 *  nativas materializadas por la ventana JS). Ver `list.materialization`. */
export type ListMaterialization = "auto" | "host" | "js";

// Binding reactivo (inline en el nodo que lo consume)
export type TextBinding = {
    binding: Binding;                                   // binding completo, inline (v3.5)
    initial: string;                                    // valor inicial calculado (SSR/hidratación)
};

export type Binding =
    | { kind: "signal"; signal: string }
    | { kind: "computed"; signal: string }              // computed expuesto como signal por nombre
    | {
        kind: "template";
        parts: string[];                                // partes estáticas del template
        expressions: Array<{ signal: string }>;         // partes dinámicas intercaladas
    };

// Eventos y handlers
export type EventBinding = {
    handler: string;                                    // ref a IRDocument.handlers[id]
    class?: "discrete" | "continuous";                  // discrete = entrega garantizada
    // continuous = coalescido por frame (§6)
};

export type HandlerDescriptor = {
    name?: string;
    kind: "js" | "command" | "worklet";                 // js: hilo principal
    // command: llamada async a módulo nativo (§6.2)
    // worklet: corre en UI thread (Capa 6, Phase 1.5)
};

// Style — keys tipadas (decisión M0.2: autocompletado + compile-time),
// serialización = solo props escritas (A.6.2). El set runtime valida
// en el lado embebido mientras no exista el linter (Capa 7).
// ADR-0024: el vocabulario crece con las claves ya implementadas en los
// backends (opacity, position+edges, display, overflow, fontFamily,
// fontStyle, textTransform, boxShadow, objectFit). Unidades: number =
// unidad lógica (px web / dp Android, density-aware en Yoga); string =
// valor CSS en web y, para claves de color, Color.parseColor en Android
// ("#rgb"/"#rrggbb"/"#aarrggbb"/nombres). boxShadow: web pasa el string
// tal cual; Android aproxima elevation con blur/max-offset del string.
// Keys no implementadas por un backend se ignoran (contrato best-effort
// visual — el layout nunca depende de una clave visual).
export type StyleKey =
    // Dimensiones
    | "width" | "height" | "minWidth" | "maxWidth" | "minHeight" | "maxHeight"
    // Flexbox
    | "flexDirection" | "flexWrap" | "alignItems" | "alignSelf" | "justifyContent"
    | "flexGrow" | "flexShrink" | "flexBasis" | "gap" | "rowGap" | "columnGap"
    // Spacing
    | "padding" | "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft"
    | "margin" | "marginTop" | "marginRight" | "marginBottom" | "marginLeft"
    // Posición y apilado
    | "position" | "top" | "right" | "bottom" | "left" | "zIndex"
    | "display" | "overflow"
    // Texto y color
    | "color" | "backgroundColor" | "fontSize" | "fontWeight" | "lineHeight"
    | "fontFamily" | "fontStyle" | "textTransform" | "textAlign"
    | "textDecoration" | "letterSpacing"
    // Visual
    | "opacity" | "boxShadow" | "objectFit"
    // Bordes
    | "borderRadius" | "borderWidth" | "borderColor" | "borderStyle"
    // Transforms (ADR-0038 — propiedades de compositor, post-layout:
    // no pasan por Yoga — igual que CSS transform no afecta layout.
    // translateX/Y en unidades lógicas; scaleX/Y factor; rotate grados.
    // CONTRATO de propiedad única (R6.1): un valor animado por worklet
    // (UI thread) NO debe escribirse también por update-style desde JS —
    // último-escritor-gana y pisan la animación. El framework no lo
    // detecta aún: es error de la app, como en React Native).
    | "translateX" | "translateY" | "scaleX" | "scaleY" | "rotate";

export type Style = {
    [K in StyleKey]?: number | string;
};

// Forma de autoría en IRNode.style: además de valores resueltos, cada
// clave admite un Binding {kind:"signal"} — el reconciler suscribe el
// signal y emite update-style parcial por clave (ADR-0024). Los ops en
// el wire siempre llevan Style resuelto (número/string), nunca bindings.
export type StyleInput = {
    [K in StyleKey]?: number | string | Binding;
};

// Vocabulario de dibujo de `canvas` (ADR-0020): lista serializable
// (JSON en update-props — no requiere cambio de ABI). Replay 1:1 en
// CanvasRenderingContext2D (web), android.graphics.Canvas (Platform
// Views) y Skia (opt-in, renderer del árbol completo — gate propio).
//
// CONTRATO: cada comando lleva su pintura (fill/stroke/lineWidth) —
// sin estado ambiente entre comandos, replay determinista. save/
// restore y transforms sí mutan el estado del contexto (son la forma
// de componer transformaciones sin exponer matrices).
export type CanvasCmd =
    | { op: "clear"; color?: string }                 // fondo entero
    | { op: "rect"; x: number; y: number; w: number; h: number; radius?: number; fill?: string; stroke?: string; lineWidth?: number }
    | { op: "circle"; x: number; y: number; r: number; fill?: string; stroke?: string; lineWidth?: number }
    | { op: "line"; x1: number; y1: number; x2: number; y2: number; stroke?: string; lineWidth?: number }
    | { op: "path"; d: string; fill?: string; stroke?: string; lineWidth?: number }  // d = SVG path data
    | { op: "text"; text: string; x: number; y: number; color?: string; size?: number; font?: string; align?: "left" | "center" | "right" }
    | { op: "save" } | { op: "restore" }
    | { op: "translate"; x: number; y: number }
    | { op: "rotate"; deg: number }                   // grados (no rad)
    | { op: "scale"; x: number; y?: number };

// Props de text-input (ADR-0021) — vocabulario neutral de intención:
// cada backend mapea al atributo/flag nativo (type+inputmode en web,
// InputType/imeOptions/autofillHints en Android).
export type KeyboardType =
    | "default" | "email" | "number" | "decimal" | "phone" | "url" | "password";
export type EnterKey = "done" | "go" | "next" | "search" | "send";
/** `selection` = write-only: fija caret/rango programáticamente. */
export type SelectionRange = { start: number; end: number };

/**
 * ADR-0038/V09 — composición del vocabulario transform a CSS `transform`.
 * Regla ÚNICA compartida por el backend web (applyTransformKey) y el
 * aplicador SSR (html-applicator): ambos serializan idéntico para que la
 * primera pintura hidratada coincida con la servida. Orden fijo
 * translate→scale→rotate; translate en px, rotate en deg, scale factor.
 * DOM-free (QuickJS/Hermes safe). `null`/`undefined` retira la parte.
 */
export function composeTransformCss(
    parts: Record<string, unknown>,
): string {
    const out: string[] = [];
    if (parts.translateX != null) out.push(`translateX(${parts.translateX}px)`);
    if (parts.translateY != null) out.push(`translateY(${parts.translateY}px)`);
    if (parts.scaleX != null || parts.scaleY != null) {
        out.push(`scale(${parts.scaleX ?? 1}, ${parts.scaleY ?? 1})`);
    }
    if (parts.rotate != null) out.push(`rotate(${parts.rotate}deg)`);
    return out.join(" ");
}

export const TRANSFORM_STYLE_KEYS: ReadonlySet<string> = new Set<string>([
    "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);

// V14 — validación de VALORES en modo estricto (no solo claves). La
// tabla acota al contrato portátil: lo que Yoga (elurYoga.cpp) y el
// applyStyle de Kotlin interpretan de verdad — un valor fuera de la
// tabla sería aceptado por CSS en web e ignorado silencioso en Android.
// DOM-free: corre en el reconciler (QuickJS/Hermes).

const PCT_RE = /^-?\d+(\.\d+)?%$/;

/** number | "<n>%" — y opcionalmente "auto". */
function dimValue(v: unknown, allowAuto: boolean): boolean {
    if (typeof v === "number") return true;
    if (typeof v !== "string") return false;
    if (PCT_RE.test(v)) return true;
    return allowAuto && v === "auto";
}

const DIM_AUTO = new Set([
    "width", "height", "flexBasis",
    "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
]);
const DIM_NO_AUTO = new Set([
    "minWidth", "maxWidth", "minHeight", "maxHeight",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "top", "right", "bottom", "left",
]);
const NUM_ONLY = new Set([
    "gap", "rowGap", "columnGap", "flexGrow", "flexShrink", "zIndex",
    "fontSize", "lineHeight", "letterSpacing",
    "borderRadius", "borderWidth", "opacity",
    "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);
const STRING_FREE = new Set([
    "fontFamily", "boxShadow", "color", "backgroundColor", "borderColor",
]);
const ENUMS: Record<string, ReadonlySet<string>> = {
    // Intersección portátil — Yoga solo mapea row/column (los reverse no
    // llegan al árbol nativo; en web sí renderizarían → divergencia).
    flexDirection: new Set(["row", "column"]),
    flexWrap: new Set(["wrap", "nowrap"]),
    justifyContent: new Set([
        "flex-start", "center", "flex-end", "space-between", "space-around",
    ]),
    alignItems: new Set(["flex-start", "center", "flex-end", "stretch"]),
    alignSelf: new Set([
        "flex-start", "center", "flex-end", "stretch", "baseline",
    ]),
    position: new Set(["relative", "absolute"]),
    display: new Set(["flex", "none"]),
    overflow: new Set(["visible", "hidden", "scroll", "auto"]),
    fontStyle: new Set(["normal", "italic"]),
    textAlign: new Set(["auto", "left", "right", "center", "justify", "start", "end"]),
    textTransform: new Set(["none", "uppercase", "lowercase", "capitalize"]),
    textDecoration: new Set(["none", "underline", "line-through"]),
    borderStyle: new Set(["solid", "dashed", "dotted", "none"]),
    // Kotlin mapea cover/contain/fill; web además none/scale-down —
    // estricto acota al set que ambos interpretan.
    objectFit: new Set(["cover", "contain", "fill"]),
};

/** Valida el VALOR de una clave de estilo contra el contrato portátil
 *  (V14). `null`/`undefined` siempre válidos — retirada de parte. */
export function validateStyleValue(key: string, value: unknown): boolean {
    if (value == null) return true;
    const en = ENUMS[key];
    if (en) return typeof value === "string" && en.has(value);
    if (key === "fontWeight") {
        // Kotlin: "bold" o número ≥600; web: normal/bold/100..900.
        return typeof value === "number" || value === "normal" || value === "bold";
    }
    if (DIM_AUTO.has(key)) return dimValue(value, true);
    if (DIM_NO_AUTO.has(key)) return dimValue(value, false);
    if (NUM_ONLY.has(key)) return typeof value === "number";
    if (STRING_FREE.has(key)) return typeof value === "string";
    // Clave fuera de las tablas pero dentro del vocabulario (ninguna
    // hoy) → aceptar: la clave ya pasó el filtro STRICT_FLEXBOX_KEYS.
    return true;
}

/** Validación runtime en el lado embebido (stand-in del linter de Capa 7). */
export const STRICT_FLEXBOX_KEYS: ReadonlySet<string> = new Set<string>([
    "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight",
    "flexDirection", "flexWrap", "alignItems", "alignSelf", "justifyContent",
    "flexGrow", "flexShrink", "flexBasis", "gap", "rowGap", "columnGap",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
    "position", "top", "right", "bottom", "left", "zIndex",
    "display", "overflow",
    "color", "backgroundColor", "fontSize", "fontWeight", "lineHeight",
    "fontFamily", "fontStyle", "textTransform", "textAlign",
    "textDecoration", "letterSpacing",
    "opacity", "boxShadow", "objectFit",
    "borderRadius", "borderWidth", "borderColor", "borderStyle",
    "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);

/**
 * Guard de Signal por API pública (U16, ADR-0070): `value` + `peek()` +
 * `update()` son la superficie de Core — `_value`/`_subs` son privados
 * de la implementación 3.x y romperían contra Core 4. Un objeto plano
 * `{value: n}` no cuela: le faltan los métodos.
 */
export function isSignal(v: unknown): v is Signal<unknown> {
    return (
        typeof v === "object" && v !== null &&
        "value" in v &&
        typeof (v as Signal<unknown>).peek === "function" &&
        typeof (v as Signal<unknown>).update === "function"
    );
}
