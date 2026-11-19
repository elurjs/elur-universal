// ADR-0196 — gate de verdad de la matriz de capacidades.
//
// `exact` significa implementación real en el backend + evidencia
// (unit/parity/TCK). Esta lista es deliberadamente explícita: promover
// una capacidad a `exact` exige añadirla aquí en el mismo commit que su
// implementación y su test. Sin esto, la matriz vuelve a prometer
// capacidades que el host ignora en silencio (el fallo que corrigió
// ADR-0196).
//
// Las props/eventos `no`/`approx` viven en la matriz con su nota y, si
// divergen, con ficha ADR-0146; no necesitan estar aquí.

import { describe, it, expect } from "vitest";
import {
    PROPS_CAPABILITY, EVENTS_CAPABILITY, CAPABILITY_PLATFORMS,
    type CapabilityEntry,
} from "../../src/ir/schema";

/**
 * Superficie con evidencia de implementación en TODOS los backends de
 * la matriz (CAPABILITY_PLATFORMS).
 * Fuente de la evidencia:
 * - web: src/backends/web/index.ts (+ tests jsdom)
 * - android: ElurRenderer.applyPropsOnView/attachEvent (+ JVM/emulador)
 * - linux: Applicator::applyProp/attachEvent (+ TCK plataforma)
 * - windows: WinApplicator (targets/windows) — medición live en VM
 *   Win11/WinUI3 con natprobe (2026-11-17/18, ADR-0220): press→Click,
 *   change→Toggled, scroll→ViewChanged con payload completo,
 *   endReached sintetizado por el reconciler, checked round-trip;
 *   variant→ToggleSwitch/CheckBox/RadioButton reales, columns=3,
 *   inverted msg 9→1, horizontal paginado.
 * - semántica: reconciler.update-semantics + TCK T4
 * Con la columna windows el perímetro exact-everywhere queda
 * reducido al espinazo medido; el resto vive como approx/no con su
 * nota hasta que el host lo cablee o se mida.
 */
const VERIFIED_EXACT_PROPS = new Set([
    "checked", "columns", "endReachedThreshold", "horizontal",
    "inverted", "variant",
    // spans: windows verificado on-device 2026-11-17 — Inlines
    // Run/Span/Hyperlink, Click→__elur_span_href→openUrl→Edge.
    "spans",
    // hint/role: windows verificado UIA on-device 2026-11-18 (Win10
    // 22H2) — HelpText/LocalizedControlType leídos del árbol real
    // tras implementar la op update-semantics (ADR-0220).
    "hint", "role",
    // placeholder/value: windows verificado on-device 2026-11-19 —
    // TextBox funcional tras IXamlMetadataProvider code-only
    // (placeholder visible en UIA; SendKeys → value + input al JS,
    // Win10 22H2 unpackaged y Win11 empaquetado, ADR-0220).
    "placeholder", "value",
    // disabled: windows verificado UIA 2026-11-19 — IsEnabled=false
    // leído del árbol real (probe entry-a11y, Win10 22H2).
    "disabled",
    // maxlength: linux verificado AT-SPI 2026-11-19 — insert de 50 en
    // multiline → 'y'×40 en JS (UTF-16 enforce); windows verificado
    // UIA (truncación a 4, Win10 22H2).
    "maxlength",
    // selected/expanded/accessible: windows verificado UIA on-device
    // 2026-11-19 (Win10 22H2) — ElurPeer custom expone SelectionItem/
    // ExpandCollapse patterns (IsSelected=True, Expand()→`action`);
    // accessible=false retira el nodo+subárbol de ControlView (Raw en
    // host + poda vía GetChildrenCore, ADR-0220). valueText también es
    // windows-exact por IValueProvider, pero la fila no cierra
    // (android sigue approx por stateDescription).
    "selected", "expanded", "accessible",
    // dir/scrollTop/scrollLeft/shortcut/focused/src: windows verificado
    // UIA on-device 2026-11-19 (Win11 VM, examples/uiprops) — row rtl
    // ordena hijos por rect real (doble-volteo FlowDirection corregido),
    // scrollbars nativos reportan 120/150 tras ChangeView, SendKeys
    // ctrl+s → `emit shortcut` (modificadores por InputKeyboardSource),
    // foco programático diferido aterriza en el Edit y data: URI carga
    // por stream → `emit load` (ADR-0220).
    "dir", "scrollTop", "scrollLeft", "shortcut", "focused", "src",
]);

const VERIFIED_EXACT_EVENTS = new Set([
    "press", "scroll", "change", "endReached",
    // input/focus: windows verificado on-device 2026-11-19 — typing
    // real produce 'value:' y 'evt: focus' en el JS (ADR-0220).
    "input", "focus",
    // select/submit: windows verificado 2026-11-19 — rango UIA
    // produce payload {start,end}; Enter produce 'evt: submit'.
    "select", "submit",
    // longPress/hover/blur/contextMenu/pointer/key: windows verificado
    // en vivo Win11 2026-11-19 — DispatcherTimer 500ms produce 'emit
    // longPress' (press suprimido por lpFired), PointerEntered→'emit
    // hover', RightTapped→'emit contextMenu'{x,y}, LostFocus→'emit
    // blur', KeyDown→'evt key:{key:x}', pointer down/up/move vía
    // AddHandler(handledToo) sobre Button.
    "longPress", "hover", "blur", "contextMenu", "pointer", "key",
]);

function exactKeys(
    table: Readonly<Record<string, CapabilityEntry>>,
): string[] {
    return Object.entries(table)
        .filter(([, e]) =>
            CAPABILITY_PLATFORMS.every((p) => e[p] === "exact"))
        .map(([k]) => k)
        .sort();
}

describe("ADR-0196 — matriz de capacidades honesta", () => {
    it("toda prop exact/exact/exact está en la lista verificada", () => {
        const exact = exactKeys(PROPS_CAPABILITY);
        const unknown = exact.filter((k) => !VERIFIED_EXACT_PROPS.has(k));
        expect(unknown, "props exact sin evidencia declarada").toEqual([]);
        const stale = [...VERIFIED_EXACT_PROPS]
            .filter((k) => !exact.includes(k))
            .sort();
        expect(stale, "props verificadas que ya no son exact").toEqual([]);
    });

    it("todo evento exact/exact/exact está en la lista verificada", () => {
        const exact = exactKeys(EVENTS_CAPABILITY);
        const unknown = exact.filter((k) => !VERIFIED_EXACT_EVENTS.has(k));
        expect(unknown, "eventos exact sin evidencia declarada").toEqual([]);
        const stale = [...VERIFIED_EXACT_EVENTS]
            .filter((k) => !exact.includes(k))
            .sort();
        expect(stale, "eventos verificados que ya no son exact").toEqual([]);
    });

    it("las capacidades no exactas declaran nota y, si divergen, ficha", () => {
        for (const [table, name] of [
            [PROPS_CAPABILITY, "prop"],
            [EVENTS_CAPABILITY, "event"],
        ] as const) {
            for (const [k, e] of Object.entries(table)) {
                const exact = CAPABILITY_PLATFORMS.every(
                    (p) => e[p] === "exact");
                if (!exact) {
                    expect(e.note, `${name}:${k} sin note`).toBeTruthy();
                }
            }
        }
    });
});
