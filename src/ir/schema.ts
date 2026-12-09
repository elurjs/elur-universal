// IR — Capa 0 · CONTRATO CONGELADO v1
// Spec: documento maestro A.4. Cambios requieren ADR + bump IR_VERSION.

import type { Signal } from "@elurjs/core/signals";

/** Versión del contrato IR. Bumpear con cada cambio de schema (ADR).
 *  10 (ADR-0127/0129/0131/0133): herencia de estilos de texto, `flex`
 *  shorthand, `stateStyle`, `EventBinding.payload`, `ShellDef.chrome`.
 *  ADR-0147 (`spans`), ADR-0148 (`scrollTop`) y ADR-0150 (`sticky`) son
 *  props aditivas que viajan por update-props — sin cambio estructural
 *  del wire (precedente stateStyle/href): no bumpan la versión. */
export const IR_VERSION = 10;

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
        /** ADR-0087 §scroll — scroll-worklet conducido por el offset del
         *  RecyclerView: el host alimenta la signal `__scroll_<id>` del
         *  contexto UI directo desde onScrolled — el worklet se re-evalúa
         *  en el tick del cambio SIN despertar el JsThread (parallax,
         *  fade-on-scroll, sticky headers). Solo aplica sobre
         *  `materialization:"host"`: el path js reporta scroll por el
         *  evento normal. Marcador estructural (evita el ciclo con
         *  animations/worklet). */
        scrollFx?: { readonly __isWorklet: true };
        /** ADR-0087 §bind — worklet evaluado dentro del onBindViewHolder
         *  nativo: la fn recibe (position, row) — `row` es un proxy que
         *  escribe props compositor sobre el itemView siendo bindeado
         *  (transform por posición, stagger, reveal). Solo aplica sobre
         *  `materialization:"host"`; nunca cruza el wire. Marcador
         *  estructural (evita el ciclo con animations/worklet). */
        rowFx?: { readonly __isWorklet: true };
    };

    /** ADR-0087 §gestures — worklet conducido por el canal táctil del
     *  host sobre ESTE nodo (drag): el OnTouchListener nativo alimenta
     *  las signals externas `__drag_<id>_dx|_dy|_p` al contexto UI —
     *  la fn se re-evalúa por gesto sin despertar el JsThread.
     *  Marcador estructural (evita el ciclo con animations/worklet);
     *  nunca cruza el wire — el runtime lo consume al montar el nodo. */
    dragFx?: { readonly __isWorklet: true };
    /** ADR-0128 — raíz sintética de un `ui``` con varias raíces. Al
     *  interpolarse en otro `ui``` se disuelve (sus hijos pasan al padre:
     *  `gap`/`flexWrap` siguen aplicando); como raíz de documento actúa
     *  de columna. No cruza el wire. */
    fragment?: true;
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
    // ADR-0118: boxSizing — width/height border-box (default Yoga/W3C)
    // o content-box (excluye padding+border). direction — dirección de
    // escritura del nodo y descendientes: resuelve los bordes lógicos
    // Start/End e invierte el orden del flex (CSS direction en web,
    // YGNodeStyleSetDirection en Android).
    | "boxSizing" | "direction"
    // Flexbox
    | "flexDirection" | "flexWrap" | "alignItems" | "alignSelf" | "justifyContent"
    | "alignContent"
    | "flexGrow" | "flexShrink" | "flexBasis" | "gap" | "rowGap" | "columnGap"
    // CSS Grid (ADR-0239 — Taffy 0.14 unificado: Flexbox + CSS Grid + Block)
    | "gridTemplateColumns" | "gridTemplateRows"
    | "gridAutoColumns" | "gridAutoRows" | "gridAutoFlow"
    | "gridColumn" | "gridRow"
    | "gridColumnStart" | "gridColumnEnd" | "gridRowStart" | "gridRowEnd"
    | "justifyItems" | "justifySelf"
    // ADR-0127: `flex` lo expande el reconciler a longhands antes del
    // wire (ningún backend lo interpreta): n > 0 → grow n, shrink 1,
    // basis 0; 0 → inflexible; n < 0 → shrink -n.
    | "flex"
    // ADR-0118: aspectRatio — ratio w/h (número) aplicado por Yoga/CSS
    // cuando una dimensión queda indefinida; igualdad de comportamiento
    // con `aspect-ratio` CSS requiere min/max respetuosos.
    | "aspectRatio"
    // Spacing (ADR-0118: variantes lógicas inline/block — Start/End se
    // resuelven por `direction`; Block* = top/bottom en horizontal-tb)
    | "padding" | "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft"
    | "paddingInline" | "paddingInlineStart" | "paddingInlineEnd"
    | "paddingBlock" | "paddingBlockStart" | "paddingBlockEnd"
    | "margin" | "marginTop" | "marginRight" | "marginBottom" | "marginLeft"
    | "marginInline" | "marginInlineStart" | "marginInlineEnd"
    | "marginBlock" | "marginBlockStart" | "marginBlockEnd"
    // Posición y apilado (inset*/Start/End: offsets por borde lógico;
    // position:static = en flujo sin offsets — ADR-0118)
    | "position" | "top" | "right" | "bottom" | "left" | "zIndex"
    | "inset" | "insetInlineStart" | "insetInlineEnd"
    | "insetBlockStart" | "insetBlockEnd"
    | "display" | "overflow"
    // ADR-0122: delegado de layout por subárbol — un delegado
    // registrado (masonry built-in, módulos nativos) fija las dims auto
    // del nodo y sustituye los rects flex de sus hijos directos. Sus
    // parámetros viajan por la prop `layoutParams` (update-props).
    | "layout"
    // Texto y color
    | "color" | "backgroundColor" | "fontSize" | "fontWeight" | "lineHeight"
    | "fontFamily" | "fontStyle" | "textTransform" | "textAlign"
    | "textDecoration" | "letterSpacing"
    // ADR-0244: fontVariant — variante numérica OpenType. Hoy solo
    // "normal" | "tabular-nums" (dígitos de ancho uniforme vía feature
    // `tnum`): cifras tabulares en KPIs/contadores no "bailan" al
    // cambiar de valor. Mapeo por backend: web/SSR CSS
    // `font-variant[-numeric]: tabular-nums`; Android
    // `TextView.fontFeatureSettings = "tnum"` (idéntico en medida y
    // render — mismo Paint); Linux CSS GTK `font-variant-numeric`
    // (soportado en GTK4, alimenta el PangoLayout de medida y render);
    // windows: `no` — WinUI 3 TextBlock no expone features OpenType
    // (degrada a dígitos proporcionales, divergencia documentada).
    // Aditivo: backends que no lo implementan lo ignoran — no requiere
    // bump de IR_VERSION (mismo precedente que accentColor, ADR-0225).
    | "fontVariant"
    // Visual
    | "opacity" | "boxShadow" | "objectFit" | "backgroundGradient" | "cursor"
    // ADR-0225: accentColor — tinte del control interactivo nativo
    // (slider track/thumb, checkbox/switch marcado). Web: CSS
    // accent-color; Android: tintList del SeekBar/CompoundButton; Linux:
    // CSS por nodo sobre scale/checkbutton/switch. Sin efecto en nodos
    // no interactivos; aditivo (backends que no lo implementan lo
    // ignoran — no requiere bump de IR_VERSION).
    | "accentColor"
    // Bordes (widths por edge: Yoga reserva el espacio; Android dibuja
    // el trazo por lado con ElurBoxDrawable — ADR-0131; web: CSS)
    | "borderRadius"
    | "borderTopLeftRadius" | "borderTopRightRadius"
    | "borderBottomRightRadius" | "borderBottomLeftRadius"
    | "borderWidth" | "borderColor" | "borderStyle"
    | "borderTopWidth" | "borderRightWidth" | "borderBottomWidth" | "borderLeftWidth"
    | "borderInlineStartWidth" | "borderInlineEndWidth"
    | "borderBlockStartWidth" | "borderBlockEndWidth"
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
    | { op: "arc"; x: number; y: number; r: number; startAngle: number; endAngle: number; counterclockwise?: boolean; fill?: string; stroke?: string; lineWidth?: number }
    | { op: "line"; x1: number; y1: number; x2: number; y2: number; stroke?: string; lineWidth?: number }
    | { op: "path"; d: string; fill?: string; stroke?: string; lineWidth?: number }  // d = SVG path data
    | { op: "svgPath"; d: string; fill?: string; stroke?: string; lineWidth?: number }
    | { op: "text"; text: string; x: number; y: number; color?: string; size?: number; font?: string; align?: "left" | "center" | "right" }
    | { op: "save" } | { op: "restore" }
    | { op: "translate"; x: number; y: number }
    | { op: "rotate"; deg: number }                   // grados (no rad)
    | { op: "scale"; x: number; y?: number };

// Props de text-input (ADR-0021) — vocabulario neutral de intención:
// cada backend mapea al atributo/flag nativo (type+inputmode en web,
// InputType/imeOptions/autofillHints en Android).
export type KeyboardType =
    | "default" | "email" | "number" | "decimal" | "phone" | "url" | "password"
    | "date" | "time" | "datetime";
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

/**
 * ADR-0131 — `stateStyle`: variantes visuales por estado de vista, prop
 * serializable (precedente `animate`, ADR-0023 — JSON en update-props,
 * sin ABI). Forma:
 *
 *   stateStyle={{ pressed: {opacity: .7}, selected: {backgroundColor: c} }}
 *
 * Solo claves de STATE_STYLE_KEYS — un estado nunca re-layout; el resto
 * se descarta en la serialización (y avisa con strictStyles). El cambio
 * de estado NO cruza el puente JS: web lo materializa en una hoja
 * gestionada (`[data-elur-id]:active`, `:hover` en `@media(hover:hover)`,
 * `:focus-visible`, `[aria-selected]`, `[aria-disabled]` con !important,
 * pues el estilo base viaja inline) y Android en StateListDrawable/
 * ColorStateList/StateListAnimator sobre los estados de vista que ya fija
 * la semántica (ADR-0117). Prioridad (gana el último en empate CSS, el
 * primero en StateListDrawable): disabled > pressed > focused > hovered
 * > selected. `hovered` es `no` en Android sin puntero (approx por
 * state_hovered, solo visible con mouse/TV).
 */
export type StateStyleName =
    "pressed" | "hovered" | "focused" | "selected" | "disabled";

export type StateStyleSpec = {
    [S in StateStyleName]?: Style;
};

/** Claves permitidas dentro de stateStyle — visuales sin re-layout. */
export const STATE_STYLE_KEYS: ReadonlySet<string> = new Set<string>([
    "color", "backgroundColor", "backgroundGradient", "opacity", "cursor",
    "borderColor", "borderWidth", "borderRadius",
    "borderTopLeftRadius", "borderTopRightRadius",
    "borderBottomRightRadius", "borderBottomLeftRadius",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "borderInlineStartWidth", "borderInlineEndWidth",
    "borderBlockStartWidth", "borderBlockEndWidth",
    "textDecoration", "fontWeight", "fontStyle", "letterSpacing",
    "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);

/** Prioridad de estados, de MENOR a MAYOR (CSS: último gana; Android
 *  StateListDrawable: primero gana → el host invierte el orden). */
export const STATE_STYLE_ORDER: readonly StateStyleName[] = [
    "selected", "hovered", "focused", "pressed", "disabled",
];

/**
 * ADR-0147 — `spans`: texto enriquecido inline sobre nodos `text`,
 * prop serializable (precedente `stateStyle`, ADR-0131 — JSON en
 * update-props, sin cambio de ABI). Un span es un RUN dentro del
 * párrafo, no una caja: puede partirse entre líneas, por eso no se
 * modela como hijo ni delegado de layout.
 *
 *   spans=[{ start: 0, end: 12, style: { fontWeight: "bold" } },
 *          { start: 21, end: 26, style: { color: "#06c" }, href: "/x" }]
 *
 * CONTRATO:
 *  - `start`/`end` son offsets UTF-16 sobre el texto RENDERIZADO
 *    (post-textTransform); el backend clampea — el texto puede venir de
 *    un binding reactivo más corto que los rangos declarados.
 *  - Solapamiento SOLO por anidación (un span contiene entero a otro):
 *    el DOM/HTML no puede expresar rangos parcialmente solapados y el
 *    contrato debe poder materializarse en ambos backends.
 *  - `style` es un subset tipográfico (TEXT_SPAN_STYLE_KEYS); el resto
 *    es rechazado por validateTextSpans.
 *  - `href` reusa la navegación de ADR-0133: el reconciler registra el
 *    handler interno `__elur_span_href` (payload = url); web despacha
 *    same-origin por él y deja la externa al <a> nativo, Android la
 *    invoca via ClickableSpan → callHandlerWithString.
 *  - Aplica a nodos `text` (TextView). text-input/EditText la ignora —
 *    spans estáticos sobre contenido IME romperían la composición.
 */
export type TextSpanStyleKey =
    | "color" | "backgroundColor" | "fontSize" | "fontWeight"
    | "fontFamily" | "fontStyle" | "textDecoration" | "letterSpacing";

export interface TextSpan {
    start: number;
    end: number;
    style?: { [K in TextSpanStyleKey]?: number | string };
    href?: string;
}

export const TEXT_SPAN_STYLE_KEYS: ReadonlySet<string> = new Set<string>([
    "color", "backgroundColor", "fontSize", "fontWeight",
    "fontFamily", "fontStyle", "textDecoration", "letterSpacing",
]);

/**
 * Valida y normaliza la prop `spans` (ADR-0147): ordena por
 * (start asc, end desc), exige enteros 0 ≤ start < end, estilo dentro
 * de TEXT_SPAN_STYLE_KEYS y solapamiento solo por anidación. Devuelve
 * undefined si la forma es inválida o el array está vacío. DOM-free —
 * corre en el reconciler (QuickJS/Hermes).
 */
export function validateTextSpans(v: unknown): readonly TextSpan[] | undefined {
    if (!Array.isArray(v)) return undefined;
    const norm: TextSpan[] = [];
    for (const raw of v) {
        if (!raw || typeof raw !== "object") return undefined;
        const s = raw as Record<string, unknown>;
        const start = s.start, end = s.end;
        if (!Number.isInteger(start) || !Number.isInteger(end) ||
            (start as number) < 0 || (end as number) <= (start as number)) {
            return undefined;
        }
        if (s.style !== undefined) {
            if (typeof s.style !== "object" || s.style === null) return undefined;
            for (const k of Object.keys(s.style as object)) {
                if (!TEXT_SPAN_STYLE_KEYS.has(k)) return undefined;
            }
        }
        if (s.href !== undefined && typeof s.href !== "string") return undefined;
        const span: TextSpan = {
            start: start as number, end: end as number,
        };
        if (s.style) span.style = s.style as TextSpan["style"];
        if (s.href) span.href = s.href as string;
        norm.push(span);
    }
    if (norm.length === 0) return undefined;
    norm.sort((a, b) => a.start - b.start || b.end - a.end);
    const stack: TextSpan[] = [];
    for (const s of norm) {
        while (stack.length > 0 && stack[stack.length - 1].end <= s.start) stack.pop();
        const top = stack[stack.length - 1];
        // top cubre s.start → s debe caber entero (anidación); si no,
        // el solape es parcial y la forma es inválida.
        if (top && s.end > top.end) return undefined;
        stack.push(s);
    }
    return norm;
}

/** Árbol de spans anidados — raíz virtual [0, text.length]. */
export interface TextSpanNode extends TextSpan {
    children: TextSpanNode[];
}

/**
 * Materialización del contrato `spans` compartida por el backend web
 * (DOM) y el aplicador SSR (HTML): devuelve el árbol de rangos anidados
 * clampeado a `text`. Ambos recorren `children` emitiendo el texto
 * intercalado — la paridad web/SSR sale de la misma estructura.
 * DOM-free.
 */
export function spanTree(text: string, spans: readonly TextSpan[]): TextSpanNode {
    const root: TextSpanNode = { start: 0, end: text.length, children: [] };
    const stack: TextSpanNode[] = [root];
    for (const s of spans) {
        if (s.start >= text.length) continue;
        const node: TextSpanNode = {
            start: s.start, end: Math.min(s.end, text.length),
            style: s.style, href: s.href, children: [],
        };
        if (node.end <= node.start) continue;
        while (stack.length > 1 && stack[stack.length - 1].end <= node.start) {
            stack.pop();
        }
        stack[stack.length - 1].children.push(node);
        stack.push(node);
    }
    return root;
}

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
    "marginInline", "marginInlineStart", "marginInlineEnd",
    "marginBlock", "marginBlockStart", "marginBlockEnd",
]);
const DIM_NO_AUTO = new Set([
    "minWidth", "maxWidth", "minHeight", "maxHeight",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "paddingInline", "paddingInlineStart", "paddingInlineEnd",
    "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
    "top", "right", "bottom", "left",
    "inset", "insetInlineStart", "insetInlineEnd",
    "insetBlockStart", "insetBlockEnd",
]);
const NUM_ONLY = new Set([
    "gap", "rowGap", "columnGap", "flex", "flexGrow", "flexShrink", "zIndex",
    "aspectRatio",
    "fontSize", "lineHeight", "letterSpacing",
    "borderRadius",
    "borderTopLeftRadius", "borderTopRightRadius",
    "borderBottomRightRadius", "borderBottomLeftRadius",
    "borderWidth", "borderTopWidth", "borderRightWidth",
    "borderBottomWidth", "borderLeftWidth", "borderInlineStartWidth",
    "borderInlineEndWidth", "borderBlockStartWidth", "borderBlockEndWidth",
    "opacity",
    "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);
const STRING_FREE = new Set([
    "fontFamily", "boxShadow", "color", "backgroundColor", "backgroundGradient",
    "borderColor", "cursor", "layout", "accentColor",
    "gridTemplateColumns", "gridTemplateRows", "gridAutoColumns", "gridAutoRows",
]);
const GRID_LINE_KEYS = new Set([
    "gridColumn", "gridRow",
    "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd",
]);
const ENUMS: Record<string, ReadonlySet<string>> = {
    flexDirection: new Set(["row", "column", "row-reverse", "column-reverse"]),
    flexWrap: new Set(["wrap", "nowrap", "wrap-reverse"]),
    justifyContent: new Set([
        "start", "end", "flex-start", "center", "flex-end", "stretch",
        "space-between", "space-around", "space-evenly",
    ]),
    alignItems: new Set([
        "start", "end", "flex-start", "center", "flex-end", "stretch", "baseline",
    ]),
    alignSelf: new Set([
        "auto", "start", "end", "flex-start", "center", "flex-end", "stretch", "baseline",
    ]),
    justifyItems: new Set([
        "start", "end", "flex-start", "center", "flex-end", "stretch", "baseline",
    ]),
    justifySelf: new Set([
        "auto", "start", "end", "flex-start", "center", "flex-end", "stretch", "baseline",
    ]),
    alignContent: new Set([
        "start", "end", "flex-start", "center", "flex-end", "stretch",
        "space-between", "space-around", "space-evenly", "baseline",
    ]),
    gridAutoFlow: new Set([
        "row", "column", "dense", "row dense", "column dense",
    ]),
    position: new Set(["relative", "absolute", "static"]),
    display: new Set(["flex", "grid", "block", "none", "contents"]),
    boxSizing: new Set(["border-box", "content-box"]),
    direction: new Set(["ltr", "rtl"]),
    overflow: new Set(["visible", "hidden", "scroll", "auto"]),
    fontStyle: new Set(["normal", "italic"]),
    fontVariant: new Set(["normal", "tabular-nums"]),
    textAlign: new Set(["auto", "left", "right", "center", "justify", "start", "end"]),
    textTransform: new Set(["none", "uppercase", "lowercase", "capitalize"]),
    textDecoration: new Set(["none", "underline", "line-through"]),
    borderStyle: new Set(["solid", "dashed", "dotted", "none"]),
    objectFit: new Set(["cover", "contain", "fill", "scale-down", "none"]),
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
    if (GRID_LINE_KEYS.has(key)) return typeof value === "string" || typeof value === "number";
    if (key === "gridTemplateColumns" || key === "gridTemplateRows") {
        // CSS Grid Level 1 solamente (Taffy 0.14): rechaza fail-closed `subgrid`/`masonry` (Level 2).
        return typeof value === "string" && !/\b(?:subgrid|masonry)\b/i.test(value);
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
    "boxSizing", "direction",
    "flexDirection", "flexWrap", "alignItems", "alignSelf", "justifyContent",
    "alignContent",
    "flex", "flexGrow", "flexShrink", "flexBasis", "gap", "rowGap", "columnGap",
    "gridTemplateColumns", "gridTemplateRows",
    "gridAutoColumns", "gridAutoRows", "gridAutoFlow",
    "gridColumn", "gridRow",
    "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd",
    "justifyItems", "justifySelf",
    "aspectRatio",
    "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "paddingInline", "paddingInlineStart", "paddingInlineEnd",
    "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
    "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
    "marginInline", "marginInlineStart", "marginInlineEnd",
    "marginBlock", "marginBlockStart", "marginBlockEnd",
    "position", "top", "right", "bottom", "left", "zIndex",
    "inset", "insetInlineStart", "insetInlineEnd",
    "insetBlockStart", "insetBlockEnd",
    "display", "overflow", "layout",
    "color", "backgroundColor", "fontSize", "fontWeight", "lineHeight",
    "fontFamily", "fontStyle", "textTransform", "textAlign",
    "textDecoration", "letterSpacing", "fontVariant",
    "opacity", "boxShadow", "objectFit", "backgroundGradient", "cursor",
    "accentColor",
    "borderRadius",
    "borderTopLeftRadius", "borderTopRightRadius",
    "borderBottomRightRadius", "borderBottomLeftRadius",
    "borderWidth", "borderColor", "borderStyle",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth",
    "borderLeftWidth", "borderInlineStartWidth", "borderInlineEndWidth",
    "borderBlockStartWidth", "borderBlockEndWidth",
    "translateX", "translateY", "scaleX", "scaleY", "rotate",
]);

/**
 * F14/R4.6 (ADR-0086) — nivel de soporte de una capacidad por backend:
 * `exact` = semántica completa; `approx` = aproximación documentada en
 * `note`; `no` = no soportado (el backend la ignora silenciosamente).
 */
export type CapabilityLevel = "exact" | "approx" | "no";

/**
 * ADR-0178 — backends con columna en la matriz normativa. Un host que
 * entra al repo entra aquí: la matriz es la fuente de la portabilidad
 * (`isPortable*`), del presupuesto de divergencias (ADR-0146) y de las
 * tablas §4.2–§4.4 del documento (generadas, no copiadas).
 */
export const CAPABILITY_PLATFORMS =
    ["web", "android", "linux", "windows"] as const;
export type CapabilityPlatform = (typeof CAPABILITY_PLATFORMS)[number];

export interface CapabilityEntry {
    web: CapabilityLevel;
    android: CapabilityLevel;
    /** Host GTK4 (targets/linux) — nivel del aplicador real, no la intención. */
    linux: CapabilityLevel;
    /** Host WinUI 3 (targets/windows) — nivel medido en VM, ADR-0220. */
    windows: CapabilityLevel;
    /** Por qué el nivel no es exact — la aproximación o el hueco real. */
    note?: string;
    /**
     * ADR-0146: ficha de divergencia — OBLIGATORIA cuando los niveles
     * difieren entre backends o alguno no es `exact` (excepto `no`/`no`,
     * que es vocabulario declarado sin implementar, no divergencia).
     * `adr` resuelve a docs/adr/NNNN-*.md (≤12 = índice) o
     * `doc:<referencia>`; el conteo global lo vigila
     * cli/check-divergences.mjs contra tests/divergences/manifest.json.
     */
    divergence?: {
        class: "normativa" | "aproximacion" | "bug-aceptado";
        adr: string;
    };
}

/**
 * Matriz de capacidades de props de `update-props` (F14, ADR-0086).
 * Solo vocabulario portátil — las props de platform-view las define el
 * módulo (ADR-0080) y no entran aquí. El nivel refleja el backend REAL
 * (web: src/backends/web; android: ElurRenderer.applyPropsOnView; linux:
 * Applicator::applyProp/applySemantics), no la intención.
 */
export const PROPS_CAPABILITY: Readonly<Record<string, CapabilityEntry>> = {
    placeholder: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: verificado en vivo 2026-11-19 — 'escribe aqui' visible como nombre del Edit en UIA (Win11 empaquetado)",
    },
    value: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: verificado en vivo 2026-11-19 — TextBox acepta typing real (SendKeys), ValuePattern lee el valor y `input` lo entrega al JS ('value: abc' en Win10, 'value: win11' en Win11); slider verificado antes (flechas mueven el valor)",
    },
    // ADR-0117: `checked` viaja por update-semantics — materializa
    // widget (input.checked / CompoundButton.isChecked / GtkSwitch) y
    // estado a11y.
    checked: { web: "exact", android: "exact", linux: "exact",
        windows: "exact", note: "op update-semantics (SEMANTICS_VERSION 3); \"mixed\" es aprox en android (stateDescription — nodeInfo sin tristate, ADR-0152); linux: tristate nativo AT-SPI" },
    min: {
        web: "approx", android: "exact", linux: "exact",
        windows: "approx",
        note: "web: propiedad DOM genérica (input range); windows: Slider.Minimum cableado; slider interactivo verificado en Win11 empaquetado (2026-11-19)",
        divergence: { class: "aproximacion", adr: "doc:v4.1 §6.2.2" },
    },
    max: {
        web: "approx", android: "exact", linux: "exact",
        windows: "approx",
        note: "web: propiedad DOM genérica (input range); windows: Slider.Maximum cableado; slider interactivo verificado en Win11 empaquetado (2026-11-19)",
        divergence: { class: "aproximacion", adr: "doc:v4.1 §6.2.2" },
    },
    src: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: BitmapImage — data: URI va por InMemoryRandomAccessStream+SetSourceAsync sin bloquear (UriSource no acepta data:; .get() congela el UI thread); emit load verificado on-device con PNG 1px (Win11 VM, 2026-11-19, uiprops)",
    },
    url: {
        web: "no", android: "exact", linux: "no",
        windows: "no",
        note: "web: `el.url = v` no navega un iframe — falta mapeo a src; linux: sin WebView en el host GTK4; windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "doc:v4.1 §6.2.2" },
    },
    draw: {
        web: "exact", android: "exact", linux: "exact",
        windows: "no",
        note: "linux: GtkDrawingArea + Cairo con parser SVG path completo (M/L/H/V/C/S/Q/A/Z, arcos→Bézier) desde 0.6.0 (ADR-0244); windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0177" },
    },
    // ADR-0123: superficie del nodo `canvas` — "custom" elige el backend
    // raster Skia (cap `skia`); "auto"/"native" = Platform Views. Web y
    // Linux tienen una sola superficie: la ignoran.
    renderPolicy: {
        web: "approx", android: "exact", linux: "approx",
        windows: "approx",
        note: "solo `canvas`; web y linux: única superficie (la ignoran); windows: única superficie (la ignora), igual que web/linux",
        divergence: { class: "normativa", adr: "ADR-0123" },
    },
    keyboard: { web: "exact", android: "exact", linux: "exact",
        windows: "approx", note: "linux: input purpose GTK + visibility=false en password (ADR-0179); windows: TextBox.InputScope cableado — efecto de layout IME sin medición on-device",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    autocomplete: {
        web: "exact", android: "exact", linux: "approx",
        windows: "approx",
        note: "linux: GTK4 no tiene framework de autofill — el token se acepta sin efecto; windows: sin autofill de sistema — el token mapea a InputScope (hint más cercano en desktop, ADR-0021)",
        divergence: { class: "aproximacion", adr: "ADR-0178" },
    },
    enterkey: {
        web: "exact", android: "exact", linux: "approx",
        windows: "approx",
        note: "linux: sin teclado virtual con tecla de acción — Enter dispara `submit` (ADR-0179); windows: igual — Enter físico en TextBox dispara submit (KeyDown cableado); sin IME-action que mapear",
        divergence: { class: "aproximacion", adr: "ADR-0178" },
    },
    maxlength: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "linux: enforce en insert-text (entry) y buffer insert-text (multiline) en unidades UTF-16 — verificado AT-SPI: insert de 50 → 'y'×40 en JS (GTK4 X11, 2026-11-19); windows: 'abcdef' trunca a 'abcd' con maxlength=4, leído por ValuePattern (Win10, 2026-11-19)",
    },
    selection: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: TextBox.SelectionStart/Length cableado — posición de caret/rango sin medición on-device",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    label: {
        web: "exact", android: "exact", linux: "approx",
        windows: "exact",
        note: "linux: en `text` el accessible-name de GtkLabel es su propio texto (GTK4 no deja sobrescribirlo); resto de tipos exact; windows: SetName verificado en UIA Win10 22H2 (un `text` con label se promueve a Group con el nombre); en 26H2 el subárbol UIA no se expone (#7321)",
        divergence: { class: "aproximacion", adr: "ADR-0176" },
    },
    accessible: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: verificado en UIA Win10 22H2 (2026-11-19) — Raw en el ElurHost + poda del subárbol vía GetChildrenCore del peer propio (los descendientes conservan su propia vista — el Raw solo no bastaba)",
    },
    // ADR-0108: vocabulario semántico dedicado (op update-semantics).
    role: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: SetLocalizedControlType verificado en UIA Win10 22H2 (lct='rolpersonalizado' en slider)",
    },
    live: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: AutomationProperties.SetLiveSetting cableado; la propiedad no existe en UIA gestionado de Win10 — efecto no medible con ese toolchain",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    // ADR-0117: estado estructurado + hint + foco (v2).
    selected: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: SelectionItemPattern del peer propio (ElurPeer) — IsSelected=True leído en UIA Win10 22H2, 2026-11-19; Select()/RemoveFromSelection() invocan el evento `action` (paridad GTK)",
    },
    disabled: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: IsEnabled=false leído del árbol UIA real (en=False en 'boton deshabilitado', Win10 22H2, 2026-11-19)",
    },
    hint: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: SetHelpText verificado en UIA Win10 22H2 (help= en slider/button/text)",
    },
    focused: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: Focus(Programmatic) inmediato + fallback DispatcherQueue(Low) — el op puede llegar antes del insert/Loaded y Focus() retorna false ahí; foco programático + foco físico por click verificados UIA (Win11 VM, 2026-11-19, uiprops)",
    },
    focusable: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: IsTabStop cableado (solo Control — un `text` no lo es, el flag no aplica ahí); estado en controles sin medición directa",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    // ADR-0152 (SEMANTICS_VERSION 3): estados de formulario real.
    // Android sin flag de expanded <API36 → ACTION_EXPAND/COLLAPSE +
    // invocación al evento `action`/`press` es el mecanismo nativo.
    expanded: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: ExpandCollapsePattern del peer propio — estado Collapsed leído en UIA y Expand() invocado → evento `action`{action:'expand'} al JS (emit action en el run-log, Win10 22H2, 2026-11-19)",
    },
    invalid: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: AutomationProperties.SetIsDataValidForForm cableado; la propiedad no existe en UIA gestionado de Win10 — efecto no medible con ese toolchain",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    required: {
        web: "exact", android: "approx", linux: "exact",
        windows: "exact",
        note: "android: sin flag nativo → stateDescription localizada; web: aria-required + attr required; linux: GTK_ACCESSIBLE_PROPERTY_REQUIRED; windows: SetIsRequiredForForm verificado en UIA Win10 22H2 (req=True en slider)",
        divergence: { class: "aproximacion", adr: "ADR-0152" },
    },
    // Rango para widgets custom — los nativos (SeekBar/input range)
    // ya lo exponen. Android materializa RangeInfo solo con las 3
    // partes presentes.
    valueMin: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: materializa en Slider.Minimum — RangeValuePattern lo reporta (min=0 leído en UIA, Win10 2026-11-19); UIA sin attached-prop de rango para nodos no-slider (gap)",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    valueMax: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: materializa en Slider.Maximum — RangeValuePattern lo reporta (max=10 leído en UIA, Win10 2026-11-19); gap igual que valueMin en no-slider",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    valueNow: { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: materializa en Slider.Value — RangeValuePattern lo reporta (cur=4 leído en UIA, Win10 2026-11-19); gap igual que valueMin en no-slider",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    valueText: {
        web: "exact", android: "approx", linux: "exact",
        windows: "exact",
        note: "android: stateDescription (sin campo de value-text nativo); linux: GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT; windows: IValueProvider del peer propio — Value='cuarenta y dos por ciento' leído en UIA Win10 22H2, 2026-11-19",
        divergence: { class: "aproximacion", adr: "ADR-0152" },
    },
    // Acciones a11y personalizadas — DOM no expone acciones invocables
    // por lector de pantalla; web enlaza el evento `action` vía
    // CustomEvent `elur:action` pero nada las anuncia ni las invoca.
    // Linux: GtkActionMuxer del widget → org.a11y.atspi.Action; el AT
    // anuncia/invoca el id — la etiqueta (id|Label) no tiene canal.
    actions: {
        web: "no", android: "exact", linux: "approx",
        windows: "no",
        note: "web: sin API DOM de acciones SR — CustomEvent programático sí despacha; linux: GAction por instancia vía muxer del widget — AT ve el id, sin canal para la etiqueta (ADR-0190); windows: UIA no tiene patrón de acciones con nombre — las derivadas de `expanded` sí entran por ExpandCollapsePattern → `action` (medido); el resto sin canal (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0190" },
    },
    dir: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: Yoga direction + FlowDirection solo en hojas (en contenedores con hijos posicionados por Yoga, FlowDirection=RTL doble-voltea Canvas.Left — verificado UIA: row rtl ordena hijos primero.x>segundo.x, Win11 VM, 2026-11-19, uiprops)",
    },
    href: {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0133: interna → router.push (sin @press), externa → ElurBridge.openUrl (linux: GtkUriLauncher, windows: ShellExecuteW — verificado on-device 2026-11-17 vía span href → Edge); web: enlace real con as=\"a\"",
        divergence: { class: "aproximacion", adr: "ADR-0133" },
    },
    as: {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "android/linux/windows: solo h1..h6 → heading de accesibilidad (AutomationProperties.HeadingLevel cableado 2026-11-19 — la propiedad no es legible en el UIA gestionado de Win10, wiring sin lectura de vuelta)",
        divergence: { class: "aproximacion", adr: "ADR-0049" },
    },
    shell: {
        web: "exact", android: "exact", linux: "no",
        windows: "no",
        note: "desktop (linux+windows): la barra de tabs (BottomNavigationView) es cromo móvil sin equivalente idiomático — la vía normativa es chrome:\"none\" + barra propia de la app (ADR-0177/ADR-0221); el modelo router/shell sí funciona",
        divergence: { class: "normativa", adr: "ADR-0221" },
    },
    animate: {
        web: "exact", android: "approx", linux: "approx",
        windows: "no",
        note: "android: solo first→last keyframe; sin iterations ni fill; linux: subset de 6 props, easing por iteración (no por intervalo, ADR-0169); windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0023" },
    },
    "animate-exit": {
        web: "approx", android: "approx", linux: "approx",
        windows: "no",
        note: "spec guardada y corrida al delete-node — subset WAAPI en todos; windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0023" },
    },
    // ADR-0131: variantes visuales por estado (ver StateStyleSpec).
    stateStyle: {
        web: "exact", android: "approx", linux: "approx",
        windows: "no",
        note: "android: hovered solo con puntero; corners de borde por lado no mitrados; linux: `selected` solo en widgets con selección propia (ADR-0168); windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0131" },
    },
    // Prop de nodo shell (ADR-0075): screen-host la emite al cambiar el
    // tab activo — restore/deeplink pueden aterrizar en un tab no-default
    // y el widget nativo (BNV) debe reflejar el modelo, no su init.
    "activeTab": {
        web: "approx", android: "exact", linux: "no",
        windows: "no",
        note: "shell tabs: android selecciona el item del BNV; web marca aria-current; linux: sin barra de tabs (ver `shell`); windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0133" },
    },
    // ADR-0122: parámetros del delegado de layout (`layout:` style) —
    // passthrough opaco al backend; cada target decide el objeto.
    "layoutParams": {
        web: "approx", android: "exact", linux: "approx",
        windows: "approx",
        note: "web y linux: recibida e ignorada explícitamente (sin delegados aún); android: objeto al delegado (masonry: columns/gap); windows: recibida e ignorada (sin delegados)",
        divergence: { class: "aproximacion", adr: "ADR-0122" },
    },
    // ADR-0147: tramos inline con estilo/enlace sobre nodos `text`
    // (rangos UTF-16, solapamiento solo por anidación). Otras hojas la
    // ignoran (text-input: conflicto con composición IME).
    "spans": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0147: {start,end,style,href} — web <span>/<a> inline, android SpannableStringBuilder, linux PangoAttrList + hit-test de enlaces (ADR-0167); windows: TextBlock.Inlines con Run/Span/Hyperlink nativos, verificado on-device 2026-11-17 (estilos + Click → __elur_span_href → openUrl → Edge); backgroundColor sin equivalente en Span",
    },
    // ADR-0148: escritura puntual de la posición de scroll (unidades
    // lógicas) en scroll-view/list — el reconciler la emite al remontar
    // un scroller con `id` de autoría que tenía posición persistida.
    // El backend aplica post-layout (web: rAF hasta que el scrollHeight
    // lo admita; android: ScrollView.scrollTo / RecyclerView por
    // posición+offset según rowHeight). El app también puede emitirla
    // programáticamente; no es un binding reactivo.
    "scrollTop": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0148: restore/set puntual del offset vertical (lógicas); android list → posición+offset por rowHeight; linux: vadjustment del GtkScrolledWindow; windows: ScrollViewer.ChangeView → scrollbar nativo v=120 leído por RangeValuePattern tras press (Win11 VM, 2026-11-19, uiprops)",
    },
    // ADR-0150: pin al borde top del scroll-view ancestro (sticky
    // header) — ajuste visual post-layout como `transform`: no entra al
    // vocabulario de Yoga ni mueve siblings. `number` = umbral lógico
    // desde el top; `true` = 0. Solo dentro de scroll-view (las listas
    // rematerializan filas — sticky ahí queda diferido). No compone con
    // `transform.translateY` ni con el style `top` del mismo nodo.
    "sticky": {
        web: "exact", android: "exact", linux: "approx",
        windows: "approx",
        note: "ADR-0150: web position:sticky+top; android translationY por tick de scroll en ElurScrollView con clamp al padre (containing block); linux: re-posición en GtkFixed por value-changed del adjustment ancestro con clamp al padre (mismo modelo), implementado sin medición; windows: translationY por ViewChanged del ScrollViewer ancestro con clamp al padre, cableado sin medición",
        divergence: { class: "aproximacion", adr: "ADR-0178" },
    },
    // ADR-0179: combo del evento `shortcut` ("Mod+S") — el reconciler lo
    // normaliza al payload del attach; nunca viaja como update-props.
    "shortcut": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0179: forma canónica ctrl+alt+shift+meta+tecla (src/ir/shortcut.ts); solo valor estático; windows: registro {id,combo} + PreviewKeyDown en root con guarda de edición (mismo modelo GTK) — modificadores por InputKeyboardSource (CoreWindow.GetForCurrentThread es null en WinUI 3 desktop); ctrl+s → emit shortcut verificado con SendKeys (Win11 VM, 2026-11-19, uiprops)",
    },
    "maxLines": {
        web: "exact", android: "approx", linux: "exact",
        windows: "exact",
        note: "ADR-0201: Linux verificado en host GTK (límite de líneas en medida y pintado); Android pendiente on-device; windows: TextBlock.MaxLines verificado on-device (truncación a 1 línea)",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "textOverflow": {
        web: "exact", android: "approx", linux: "approx",
        windows: "exact",
        note: "ADR-0201: implementado en Android/Linux; verificación on-device/GTK pendiente; windows: TextTrimming.CharacterEllipsis verificado on-device",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "selectable": {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0201: implementado en Android/Linux; verificación on-device/GTK pendiente; windows: TextBlock.IsTextSelectionEnabled cableado, sin medición",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "multiline": {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0201: Android EditText materializa multiline/rows; linux: swap GtkEntry→GtkScrolledWindow+GtkTextView con paths duales de texto — verificado AT-SPI: input con newlines reales llega al JS, Enter=salto (GTK4 X11, 2026-11-19; placeholder no existe en GtkTextView — gap declarado); windows: TextBox.AcceptsReturn cableado, sin medición",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "rows": {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0201: Android EditText materializa multiline/rows; linux: alto rows×(fontSize×1.35) via size_request del scrolled, implementado sin medición; windows: TextBox.MinHeight cableado, sin medición",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "readOnly": {
        web: "exact", android: "approx", linux: "approx",
        windows: "exact",
        note: "ADR-0201: implementado en Android/Linux; verificación on-device/GTK pendiente; windows: TextBox.IsReadOnly → ValuePattern.IsReadOnly=True + valor 'solo lectura' leído en UIA (Win11 VM, 2026-11-19, uiprops)",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "autoCapitalize": {
        web: "exact", android: "approx", linux: "approx",
        windows: "no",
        note: "ADR-0201: implementado en Android/Linux; verificación on-device/GTK pendiente; windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "spellcheck": {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0201: implementado en Android/Linux; verificación on-device/GTK pendiente; windows: TextBox.IsSpellCheckEnabled cableado, sin medición",
        divergence: { class: "aproximacion", adr: "ADR-0201" },
    },
    "variant": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: <switch variant='switch|checkbox|radio'> en web (<input>), Android (Switch/CheckBox/RadioButton) y Linux (GtkSwitch/GtkCheckButton); windows: ToggleSwitch/CheckBox/RadioButton nativos reales (swapVariant), verificado on-device",
    },
    "horizontal": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: eje horizontal en scroll-view/list (web flex/overflow-x, Android ElurListView HORIZONTAL + ElurHorizontalScrollView, Linux GtkScrolledWindow + Yoga row); windows: list horizontal con páginas verificado on-device (grid columns=3); scroll-view horizontal compone por ScrollViewer",
    },
    "scrollLeft": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: posición horizontal lógica en scroll-view/list (espejo de scrollTop); windows: ScrollViewer.ChangeView → scrollbar horizontal v=150 leído por RangeValuePattern tras press (Win11 VM, 2026-11-19, uiprops)",
    },
    "paging": {
        web: "exact", android: "exact", linux: "approx",
        windows: "approx",
        note: "ADR-0216: web scroll-snap-type, Android PagerSnapHelper / page fling, Linux settle al múltiplo de página; windows: list horizontal paginada renderiza (snap sin verificar — requiere input)",
        divergence: { class: "aproximacion", adr: "ADR-0216" },
    },
    "inverted": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: feeds anclados al final (web/Yoga column-reverse|row-reverse, Android reverseLayout+stackFromEnd, Linux ajuste final); windows: render invertido verificado on-device (chat msg 9→1)",
    },
    "refreshing": {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0216: indicador de pull-to-refresh activo en web/Android/Linux; calibración visual on-device pendiente; windows: RefreshContainer monta (pull-to-refresh sin verificar — requiere gesto táctil)",
        divergence: { class: "aproximacion", adr: "ADR-0216" },
    },
    "endReachedThreshold": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: umbral [0..1] evaluado en el reconciliador sobre el payload completo de `scroll`",
    },
    "columns": {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: multi-columna en list (web CSS Grid, Android GridLayoutManager, Linux Yoga row+wrap 100/N%); windows: grid columns=3 verificado on-device",
    },
    "fallbackSrc": {
        web: "exact", android: "approx", linux: "exact",
        windows: "exact",
        note: "ADR-0204: fallback + load/error implementados en web/Linux (probado en host GTK); Android compilado, verificación on-device pendiente; windows: error {fallback:true} verificado on-device",
        divergence: { class: "aproximacion", adr: "ADR-0204" },
    },
    "safeArea": {
        web: "approx", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0196/0197: el reconciliador aplica padding reactivo desde windowInsets (emitidos en Android; 0 por defecto en desktop/web); windows: el host no emite windowInsets — padding 0 (como desktop)",
        divergence: { class: "aproximacion", adr: "ADR-0196" },
    },
    "keyboardAvoiding": {
        web: "approx", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0196/0197: el reconciliador aplica paddingBottom reactivo desde windowInsets.imeBottom (emitido en Android); windows: igual — imeBottom no emitido, 0",
        divergence: { class: "aproximacion", adr: "ADR-0196" },
    },
    "ref": { web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "windows: measureInWindow devuelve rect Yoga relativo al padre (walk-up a ventana pendiente, M1)",
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
};

/**
 * Matriz de capacidades de eventos (F14, ADR-0086) — el vocabulario
 * completo UniversalEvent §3.3 vs. lo que cada backend despacha de
 * verdad (web: mapEvent + addEventListener; android y linux: attachEvent).
 */
export const EVENTS_CAPABILITY: Readonly<Record<string, CapabilityEntry>> = {
    press: { web: "exact", android: "exact", linux: "exact",
        windows: "exact" },
    // ADR-0179: umbral del SO (Android ViewConfiguration, GTK long-press;
    // web 500 ms / 8 px); un long-press consumido no produce press.
    longPress: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0179: {x,y}; también en filas template de lista nativa (android); windows: Holding (touch/pen) + DispatcherTimer 500ms para ratón (Holding no dispara con ratón), cancela >8px/release/exit/capture-loss — 'emit longPress' en vivo y press suprimido por lpFired (Win11, 2026-11-19)",
    },
    hover: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0179: solo la entrada; android: OnHoverListener (mouse/lápiz); windows: PointerEntered — 'emit hover' en vivo por inyección de cursor (Win11, 2026-11-19)",
    },
    focus: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: GotFocus — 'evt: focus' leído del árbol UIA tras SetFocus sobre el TextBox (Win10 22H2 + Win11 empaquetado, 2026-11-19)",
    },
    blur: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: LostFocus — 'emit blur' + 'emit focus' en vivo al alternar foco entre TextBox y botón (Win11, 2026-11-19)",
    },
    contextMenu: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0159: payload {x,y}; android: context click (botón secundario/lápiz); linux: click secundario; windows: RightTapped — 'emit contextMenu' {x:36,y:16} en vivo por click derecho inyectado (Win11, 2026-11-19)",
    },
    // ADR-0179: prop `shortcut` normalizada por el reconciler; ámbito
    // ventana, gana el último adjuntado.
    shortcut: {
        web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "ADR-0179: {combo}; android: Activity.dispatchKeyEvent (teclado físico); linux: key controller en captura sobre la ventana; windows: registro {id,combo} + PreviewKeyDown en root con guarda de edición (mismo modelo GTK), cableado sin medición",
    
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    pan: {
        web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "ADR-0179: {phase,x,y,dx,dy}; un pan iniciado no produce press; windows: ManipulationDelta en el elemento gestual profundo (el recognizer no burbujea deltas) con slop 8px + consumeGesture — sin medición gestual: el input inyectado en VM no produce deltas de manipulación (mouse_event/InjectTouchInput)",
    
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    scroll: { web: "exact", android: "exact", linux: "exact",
        windows: "exact" },
    input: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: TextBox.TextChanged — tecleo real vía SendKeys produce 'value: abc'/'value: win11' en el JS (Win10 22H2 unpackaged + Win11 empaquetado, 2026-11-19)",
    },
    composition: {
        web: "exact", android: "exact", linux: "exact",
        windows: "approx",
        note: "ADR-0109: compositionstart/update/end ↔ transiciones del span SPAN_COMPOSING; linux: GtkIMContext propio en paralelo; windows: TextBox.TextComposition* cableado, sin medición (sin IME asiático en el toolchain de prueba)",
    
        divergence: { class: "aproximacion", adr: "ADR-0220" },
    },
    change: { web: "exact", android: "exact", linux: "exact",
        windows: "exact" },
    select: { web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "windows: SelectionChanged con payload {start,end} real — selección por TextPattern produce sel:{start:0,end:1} en el JS (Win10, 2026-11-19)",
    },
    // ADR-0179: acción principal de un text-input — Enter físico o la
    // acción del IME; nunca durante composición.
    submit: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0179: {text}; android: OnEditorActionListener; web: Enter en `<input>`; linux: GtkEntry::activate; windows: Enter en TextBox → 'evt: submit' verificado en vivo (Win10, 2026-11-19)",
    },
    // ADR-0152: invocación de acción a11y — Android la dispara desde
    // performAccessibilityAction; web despacha el CustomEvent
    // `elur:action` (invocación programática, sin SR nativo); Linux la
    // dispara desde AT-SPI DoAction → GAction del muxer del widget.
    action: {
        web: "exact", android: "exact", linux: "approx",
        windows: "no",
        note: "linux: solo invocable por AT (DoAction) — sin disparo programático equivalente a elur:action (ADR-0190); windows: sin wiring en el aplicador WinUI (warnOnce)",
        divergence: { class: "aproximacion", adr: "ADR-0190" },
    },
    // ADR-0159 — entrada desktop; ADR-0179 la despacha también Android
    // cuando el SO la entrega (mouse/lápiz/teclado físico).
    pointer: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "web: pointerenter/leave/move; android: hover enter/move/exit; linux: GtkEventControllerMotion → {phase,x,y}; windows: PointerEntered/Moved/Exited + AddHandler(handledToo) para down/up sobre controles que marcan handled — 'emit pointer' ×N en vivo por inyección (Win11, 2026-11-19)",
    },
    key: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "{key,ctrl,alt,shift,meta} en vocabulario KeyboardEvent.key; android/linux traducen keycode/keyval (ADR-0179); windows: KeyDown/KeyUp — 'evt key:{key:x}' + 'emit key' en vivo por SendKeys (Win11, 2026-11-19)",
    },
    refresh: {
        web: "exact", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0216: pull-to-refresh (web touch/elur:refresh, Android over-pull en borde superior, Linux GtkScrolledWindow::edge-overshot); windows: RefreshContainer.RefreshRequested cableado — pull sin verificar (requiere gesto táctil)",
        divergence: { class: "aproximacion", adr: "ADR-0216" },
    },
    endReached: {
        web: "exact", android: "exact", linux: "exact",
        windows: "exact",
        note: "ADR-0216: disparo único por tamaño de contenido en el reconciliador sobre `scroll` {y,x,vh,vw,ch,cw}",
    },
    load: {
        web: "exact", android: "approx", linux: "exact",
        windows: "approx",
        note: "ADR-0204: carga de imagen {width,height,fallback?}; web/Linux probados, Android compilado (on-device pendiente); windows: ImageOpened cableado (path de carga OK sin verificar — solo fallos medidos)",
        divergence: { class: "aproximacion", adr: "ADR-0204" },
    },
    error: {
        web: "exact", android: "approx", linux: "exact",
        windows: "exact",
        note: "ADR-0204: fallo definitivo {message,fallback?}; el fallback recuperable no emite error; Android compilado (on-device pendiente); windows: ImageFailed verificado on-device (error + fallback emitidos)",
        divergence: { class: "aproximacion", adr: "ADR-0204" },
    },
    pinch: {
        web: "approx", android: "approx", linux: "approx",
        windows: "approx",
        note: "ADR-0196: web sintetiza por PointerEvents (2 contactos, distancia relativa, punto medio) touch-action:none; android ScaleGestureDetector en NodeGestures, compilado sin on-device; linux GtkGestureZoom scale-changed+foco, compilado sin gesto real; windows ManipulationDelta modo Scale en el elemento gestual profundo, gateado a 2+ contactos activos — sin medición gestual en VM",
        divergence: { class: "aproximacion", adr: "ADR-0196" },
    },
};

/**
 * R4.6/ADR-0086 — portable = la clave está en la matriz y NINGÚN backend
 * la marca `no`. `approx` pasa: la aproximación está documentada en
 * `note` y el comportamiento degradado es explícito, no silencioso.
 */
export function isPortableProp(key: string): boolean {
    const c = PROPS_CAPABILITY[key];
    return c !== undefined && CAPABILITY_PLATFORMS.every((p) => c[p] !== "no");
}

export function isPortableEvent(name: string): boolean {
    const c = EVENTS_CAPABILITY[name];
    return c !== undefined && CAPABILITY_PLATFORMS.every((p) => c[p] !== "no");
}

/**
 * ADR-0146/0178 — una entrada diverge si algún backend no es `exact`,
 * salvo `no` en todos (vocabulario declarado sin implementar). Una sola
 * definición para el gate (check-divergences), doc-data y los tests.
 */
export function isDivergentCapability(e: CapabilityEntry): boolean {
    const levels = CAPABILITY_PLATFORMS.map((p) => e[p]);
    return levels.some((l) => l !== "exact") && !levels.every((l) => l === "no");
}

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
