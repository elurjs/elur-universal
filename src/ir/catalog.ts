// Catálogos normativos que antes solo vivían en prosa del documento
// (ADR-0178) — DOM-free. Las tablas §4.2 (elementos) y D.4 (StyleKey)
// se generan de aquí (cli/gen-doc-data.mjs → check-doc-sync); el tipo
// los ata al vocabulario: un IRNodeType o StyleKey nuevo sin fila no
// compila, y tests/unit/test-catalog.test.ts verifica que los grupos de
// estilo cubren STRICT_FLEXBOX_KEYS sin huecos ni duplicados.

import type { IRNodeType, StyleKey } from "./schema";

/** Materialización de cada elemento IR por backend (ver mapType en
 *  src/backends/web, el `when (type)` de ElurRenderer.kt,
 *  Applicator::makeWidget en targets/linux y
 *  WinApplicator::createNode en targets/windows). */
export const ELEMENT_CATALOG: Readonly<Record<IRNodeType, {
    web: string; android: string; linux: string; windows: string;
}>> = {
    column: {
        web: "`<div>` flex",
        android: "`FrameLayout` posicionado por Taffy",
        linux: "`GtkFixed` posicionado por Taffy",
        windows: "`Canvas` posicionado por Taffy",
    },
    row: {
        web: "`<div>` flex",
        android: "`FrameLayout` posicionado por Taffy",
        linux: "`GtkFixed` posicionado por Taffy",
        windows: "`Canvas` posicionado por Taffy",
    },
    text: {
        web: "`<span>` (o `as` semántico)",
        android: "`TextView`",
        linux: "`GtkLabel` (wrap word-char)",
        windows: "`TextBlock` (wrap)",
    },
    button: {
        web: "`<button>`",
        android: "`Button` (insets de tema anulados — Taffy manda)",
        linux: "`GtkButton` (hijos absorbidos como label)",
        windows: "`Button`",
    },
    image: {
        web: "`<img>`",
        android: "`ImageView` + Coil 3",
        linux: "`GtkPicture` + ImageService libsoup (ADR-0170)",
        windows: "`Image` + `BitmapImage` (UriSource)",
    },
    "text-input": {
        web: "`<input>` tipado por `keyboard`",
        android: "`ElurEditText` (protocolo IME §8.2)",
        linux: "`GtkEntry` + `GtkIMContext` paralelo (ADR-0109)",
        windows: "`TextBox`",
    },
    switch: {
        web: "`<input type=checkbox>`",
        android: "`Switch`",
        linux: "`GtkSwitch`",
        windows: "`ToggleSwitch`",
    },
    slider: {
        web: "`<input type=range>`",
        android: "`SeekBar`",
        linux: "`GtkScale`",
        windows: "`Slider` (min/max/value verificado UIA)",
    },
    "scroll-view": {
        web: "`<div>` overflow",
        android: "`ElurScrollView`",
        linux: "`GtkScrolledWindow` + `GtkFixed` interno",
        windows: "`ScrollViewer` + `Canvas` interno",
    },
    list: {
        web: "`<div>` marcador `data-elur-type`",
        android: "`ElurListView` → `RecyclerView` (§8.1)",
        linux: "`GtkFixed` — ventana JS (sin cap `native-list`)",
        windows: "`Canvas` — ventana JS (sin widget nativo)",
    },
    "platform-view": {
        web: "vista del módulo registrada",
        android: "vista del módulo registrada",
        linux: "`GtkWidget` del módulo (ElurPlatformViewSource, ADR-0181)",
        windows: "— (sin fuente de platform-view)",
    },
    canvas: {
        web: "`<canvas>` 2D",
        android: "`ElurCanvasView` (draw-list; Skia opt-in)",
        linux: "`GtkDrawingArea` + Cairo (parser SVG path, ADR-0244)",
        windows: "— (sin superficie canvas)",
    },
    shell: {
        web: "estructural (`<div>`)",
        android: "estructural (`FrameLayout`)",
        linux: "`ElurClip` + `GtkFixed` interno (viewport de pantallas + swipe-back)",
        windows: "`Canvas` (viewport; swipe-back sin wiring)",
    },
};

export interface StyleKeyGroup {
    group: string;
    keys: readonly StyleKey[];
    /** Quién la resuelve: Taffy (layout), CSS (web), aplicador o compositor. */
    route: string;
    note?: string;
}

/** Vocabulario de estilo por grupo semántico (Apéndice D.4). */
export const STYLE_KEY_GROUPS: readonly StyleKeyGroup[] = [
    {
        group: "Dimensiones",
        keys: ["width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "boxSizing", "direction"],
        route: "Taffy / CSS",
        note: "`boxSizing` border-box por defecto (W3C); `direction` resuelve bordes lógicos e invierte flex/grid (ADR-0118, ADR-0239)",
    },
    {
        group: "Flexbox",
        keys: ["flexDirection", "flexWrap", "alignItems", "alignSelf", "justifyContent", "alignContent",
            "flexGrow", "flexShrink", "flexBasis", "gap", "rowGap", "columnGap", "flex"],
        route: "Taffy / CSS",
        note: "`flex` es shorthand: el reconciler lo expande a longhands, nunca viaja al wire (ADR-0127)",
    },
    {
        group: "CSS Grid",
        keys: ["gridTemplateColumns", "gridTemplateRows", "gridAutoColumns", "gridAutoRows",
            "gridAutoFlow", "gridColumn", "gridRow", "gridColumnStart", "gridColumnEnd",
            "gridRowStart", "gridRowEnd", "justifyItems", "justifySelf"],
        route: "Taffy / CSS",
        note: "CSS Grid Level 1 nativo (`fr`, `minmax`, `repeat(auto-fit|auto-fill)`, `span`, líneas negativas; `subgrid` Level 2 no soportado y rechazado fail-loud) con `display:\"grid\"` (ADR-0239)",
    },
    {
        group: "Aspecto",
        keys: ["aspectRatio"],
        route: "Taffy / CSS",
        note: "con min/max respetuosos (ADR-0118)",
    },
    {
        group: "Spacing",
        keys: ["padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
            "paddingInline", "paddingInlineStart", "paddingInlineEnd",
            "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
            "margin", "marginTop", "marginRight", "marginBottom", "marginLeft",
            "marginInline", "marginInlineStart", "marginInlineEnd",
            "marginBlock", "marginBlockStart", "marginBlockEnd"],
        route: "Taffy / CSS",
        note: "físicos + lógicos `Inline*`/`Block*` resueltos por `direction`",
    },
    {
        group: "Posición",
        keys: ["position", "top", "right", "bottom", "left", "zIndex",
            "inset", "insetInlineStart", "insetInlineEnd", "insetBlockStart", "insetBlockEnd",
            "display", "overflow"],
        route: "Taffy + aplicador",
        note: "`position:static` = en flujo sin offsets",
    },
    {
        group: "Delegado de layout",
        keys: ["layout"],
        route: "backend",
        note: "delegado por subárbol (p.ej. `masonry`): fija dims auto y sustituye los rects de los hijos; parámetros por la prop `layoutParams` (ADR-0122)",
    },
    {
        group: "Texto/color",
        keys: ["color", "backgroundColor", "fontSize", "fontWeight", "lineHeight", "fontFamily",
            "fontStyle", "textTransform", "textAlign", "textDecoration", "letterSpacing", "fontVariant"],
        route: "aplicador",
        note: "`lineHeight` unitless = caja CSS exacta (ADR-0140); `fontVariant` \"tabular-nums\" = dígitos `tnum` de ancho uniforme — exact en web/android/linux, sin API en WinUI 3 (ADR-0244)",
    },
    {
        group: "Visual",
        keys: ["opacity", "boxShadow", "objectFit", "backgroundGradient", "cursor", "accentColor"],
        route: "aplicador",
        note: "`accentColor` tiñe el control interactivo nativo (slider/checkbox/switch) — CSS accent-color en web, tintList en Android, CSS por nodo en Linux (ADR-0225)",
    },
    {
        group: "Bordes",
        keys: ["borderRadius",
            "borderTopLeftRadius", "borderTopRightRadius",
            "borderBottomRightRadius", "borderBottomLeftRadius",
            "borderWidth", "borderColor", "borderStyle",
            "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
            "borderInlineStartWidth", "borderInlineEndWidth", "borderBlockStartWidth", "borderBlockEndWidth"],
        route: "Taffy + aplicador",
        note: "Taffy reserva el ancho por lado; Android dibuja con `ElurBoxDrawable` (ADR-0131)",
    },
    {
        group: "Transforms",
        keys: ["translateX", "translateY", "scaleX", "scaleY", "rotate"],
        route: "compositor",
        note: "post-layout, no pasan por Taffy; `translateX/Y` en unidades lógicas, `rotate` en grados. R6.1: un valor animado por worklet no debe escribirse también por update-style (último escritor gana; no detectado aún)",
    },
];
