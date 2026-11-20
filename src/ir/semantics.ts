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
//   - v3 (ADR-0152): vocabulario de formularios reales — `expanded`,
//     `invalid`, `required`, rango (`valueMin`/`valueMax`/`valueNow`/
//     `valueText`), acciones a11y personalizadas (`actions`, invocadas
//     vía evento universal `action`) y `checked:"mixed"` (tristate).
//
// Cambios al vocabulario = ADR + bump SEMANTICS_VERSION; cambios al wire
// de la op = ADR + bump DL_ABI_VERSION.

export const SEMANTICS_VERSION = 3;

export type SemanticKey =
    | "label" | "accessible" | "role" | "live"
    | "checked" | "selected" | "disabled" | "hint" | "focused" | "focusable"
    | "expanded" | "invalid" | "required"
    | "valueMin" | "valueMax" | "valueNow" | "valueText" | "actions";

/** Materialización contractual por clave y plataforma (fuente normativa —
 *  los appliers web/android/linux implementan estas filas; el TCK T4 las
 *  certifica; la tabla §4.3 del documento se genera de aquí, ADR-0178). */
export const SEMANTIC_PROPS: Readonly<Record<SemanticKey, {
    web: string;
    android: string;
    /** Host GTK4 → GtkAccessible / AT-SPI (ADR-0171). */
    linux: string;
    /** Host WinUI 3 → AutomationProperties / peer ElurA11y (ADR-0220). */
    windows: string;
}>> = {
    // Nombre accesible del nodo — TalkBack/VoiceOver/screen reader lo
    // leen en lugar del contenido.
    label: {
        web: "img → alt; resto → aria-label",
        android: "View.contentDescription",
        linux: "GTK_ACCESSIBLE_PROPERTY_LABEL (en `text`, GtkLabel usa su propio texto — aprox)",
        windows: "AutomationProperties.SetName (UIA Name — verificado UIA Win10 22H2 + Win11 empaquetado)",
    },
    // false saca al nodo del árbol de a11y (decorativo); default = true.
    accessible: {
        web: "false → aria-hidden=\"true\"",
        android: "IMPORTANT_FOR_ACCESSIBILITY_NO / YES",
        linux: "false → accessible-role NONE (fuera del árbol AT); true restaura el rol",
        windows: "AutomationProperties.SetAccessibilityView (false → Raw, fuera del árbol UIA; true → Control)",
    },
    // Rol a11y declarado (button, header, img, link…) — distinto del
    // tipo visual del nodo: un <row> con role="button" se anuncia como
    // botón. Valores: vocabulario ARIA sin prefijo.
    role: {
        web: "atributo role",
        android: "AccessibilityNodeInfoCompat.roleDescription",
        linux: "accessible-role por instancia + ROLE_DESCRIPTION con el nombre ARIA",
        windows: "AutomationProperties.SetLocalizedControlType + HeadingLevel en text h1-h6",
    },
    // Región viva: los cambios de texto se anuncian solos.
    // "polite" (espera silencio) | "assertive" (interrumpe).
    live: {
        web: "aria-live",
        android: "View.accessibilityLiveRegion (1=polite, 2=assertive)",
        linux: "gtk_accessible_announce al cambiar el texto (polite/assertive)",
        windows: "AutomationProperties.SetLiveSetting (polite/assertive → evento UIA LiveRegionChanged)",
    },
    // Estado marcado — materializa widget Y a11y (ADR-0117): un
    // CompoundButton marcado se anuncia "checked" sin trabajo extra.
    // "mixed" (ADR-0152) = tristate: web input.indeterminate /
    // aria-checked="mixed"; android sin tristate en nodeInfo →
    // checkable+unchecked + stateDescription "partially checked".
    checked: {
        web: "input → .checked (a11y nativa; \"mixed\" → indeterminate); resto → aria-checked",
        android: "CompoundButton.isChecked + nodeInfo.checkable/checked; \"mixed\" → stateDescription",
        linux: "GtkSwitch.active + GTK_ACCESSIBLE_STATE_CHECKED (\"mixed\" → tristate nativo)",
        windows: "IsOn/IsChecked del control → patrón Toggle UIA (\"mixed\" → indeterminate)",
    },
    selected: {
        web: "aria-selected",
        android: "View.isSelected",
        linux: "GTK_ACCESSIBLE_STATE_SELECTED",
        windows: "peer ElurA11y → patrón SelectionItem",
    },
    // disabled=true también bloquea interacción — es la semántica a11y
    // correcta (un nodo deshabilitado no recibe foco ni eventos).
    disabled: {
        web: "aria-disabled + atributo disabled en form elements",
        android: "View.isEnabled = !v",
        linux: "gtk_widget_set_sensitive + GTK_ACCESSIBLE_STATE_DISABLED",
        windows: "Control.IsEnabled = !v + IsHitTestVisible (UIA lo hereda del control)",
    },
    // Descripción auxiliar anunciada tras el label (placeholder-like).
    hint: {
        web: "input/textarea → aria-placeholder; resto → aria-description",
        android: "nodeInfo.hintText",
        linux: "GTK_ACCESSIBLE_PROPERTY_DESCRIPTION",
        windows: "AutomationProperties.SetHelpText (UIA HelpText)",
    },
    // Foco programático: true toma foco (también a11y en android), false
    // lo libera; null no-op.
    focused: {
        web: "el.focus() / el.blur()",
        android: "requestFocus() / clearFocus()",
        linux: "gtk_widget_grab_focus / gtk_root_set_focus(NULL)",
        windows: "Focus(Programmatic) del control interno (difere a Loaded si el nodo aún no está en el árbol)",
    },
    focusable: {
        web: "tabindex=0 | -1; null retira",
        android: "View.isFocusable",
        linux: "gtk_widget_set_focusable; null → default del widget",
        windows: "IsTabStop del control interno",
    },
    // ADR-0152 — estado expandido/colapsado (acordeón, disclosure).
    // Android no tiene flag de expanded en nodeInfo <API36: el
    // mecanismo nativo es anunciar ACTION_EXPAND/COLLAPSE — TalkBack
    // anuncia "double-tap to expand" y su invocación despacha el evento
    // `action` ("expand"/"collapse"; cae a `press` si no hay handler).
    expanded: {
        web: "aria-expanded",
        android: "nodeInfo.addAction(ACTION_EXPAND|ACTION_COLLAPSE) → evento `action`",
        linux: "GTK_ACCESSIBLE_STATE_EXPANDED",
        windows: "peer ElurA11y → patrón ExpandCollapse",
    },
    // Estado de validación. Android materializa el flag nativo
    // (TalkBack anuncia "invalid"); el texto del error es contenido
    // propio de la app (text + live) — no viaja en la clave.
    invalid: {
        web: "aria-invalid",
        android: "nodeInfo.setContentInvalid(on)",
        linux: "GTK_ACCESSIBLE_STATE_INVALID (true/grammar/spelling)",
        windows: "AutomationProperties.SetIsDataValidForForm(!v) (≡ aria-invalid)",
    },
    // Campo obligatorio. Android no tiene flag → aproximación por
    // stateDescription localizada (elur_a11y_required).
    required: {
        web: "aria-required + atributo required en input/textarea/select",
        android: "nodeInfo.stateDescription (aprox — sin flag nativo)",
        linux: "GTK_ACCESSIBLE_PROPERTY_REQUIRED",
        windows: "AutomationProperties.SetIsRequiredForForm",
    },
    // Rango accesible para widgets CUSTOM (slider de estrellas, etc.) —
    // los nativos (SeekBar/input range) ya lo exponen solos. Android
    // necesita las tres partes para construir RangeInfo; con una o dos
    // no se materializa nada (no hay rango parcial válido).
    valueMin: {
        web: "aria-valuemin",
        android: "nodeInfo.rangeInfo.min (RangeInfoCompat — requiere min+max+now)",
        linux: "GTK_ACCESSIBLE_PROPERTY_VALUE_MIN",
        windows: "peer ElurA11y → patrón RangeValue (min)",
    },
    valueMax: {
        web: "aria-valuemax",
        android: "nodeInfo.rangeInfo.max (RangeInfoCompat — requiere min+max+now)",
        linux: "GTK_ACCESSIBLE_PROPERTY_VALUE_MAX",
        windows: "peer ElurA11y → patrón RangeValue (max)",
    },
    valueNow: {
        web: "aria-valuenow",
        android: "nodeInfo.rangeInfo.current (RangeInfoCompat — requiere min+max+now)",
        linux: "GTK_ACCESSIBLE_PROPERTY_VALUE_NOW",
        windows: "peer ElurA11y → patrón RangeValue (current)",
    },
    // Texto del valor ("3 de 5 estrellas") — para rangos cuyo número
    // crudo no se explica solo. Android lo compone en stateDescription.
    valueText: {
        web: "aria-valuetext",
        android: "nodeInfo.stateDescription (aprox — TalkBack lo lee como estado)",
        linux: "GTK_ACCESSIBLE_PROPERTY_VALUE_TEXT",
        windows: "peer ElurA11y → patrón Value (texto del valor)",
    },
    // Acciones a11y personalizadas: CSV "id|Etiqueta" (label opcional —
    // sin `|` la etiqueta es el id). La app enlaza el handler con el
    // evento universal `action` (@action); TalkBack invoca la acción y
    // el host despacha {action:"id"}. Web no tiene API DOM de acciones
    // invocables por lector de pantalla — la declaración es no-op ahí
    // (el evento `action` sí despacha vía CustomEvent `elur:action`).
    actions: {
        web: "sin equivalente DOM (evento `elur:action` sí enlaza)",
        android: "nodeInfo.addAction(AccessibilityActionCompat) → performAccessibilityAction → `action`",
        linux: "GAction por instancia (muxer del widget, grupo 'elur') → AT-SPI Action.DoAction → `action` — AT anuncia 'elur.<id>', sin canal para la etiqueta (ADR-0190)",
        windows: "sin canal UIA por instancia — gap declarado (acciones custom por peer pendiente)",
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
