// src/sdui/downlevel.ts — downlevelers de IR por escalón de versión
// (ADR-0182 §P1): `serveEnvelope` sirve a un perfil con `ir` antiguo
// bajando el documento por la cadena de pasos registrada. DOM-free.
//
// CONTRATO:
// - Cada escalón declara `to` (la versión destino) y transforma un
//   documento del escalón superior — la cadena se aplica
//   IR_VERSION→IR_VERSION−1→…→target; un hueco en la tabla es error
//   `sdui.downlevel.missing`, nunca un pase aproximado.
// - Un escalón es EXACTO o reporta: lo que no puede representarse en
//   la versión destino es diagnóstico, nunca se descarta en silencio.
// - `irVersion` del documento emitido pasa a ser el destino — el
//   lector viejo lo valida contra su propia constante.
//
// Cadena completa IR_VERSION→1 (reconstruida de los ADRs del bump):
// - 10→9 (ADR-0127): bake de herencia tipográfica + `flex`→longhands.
// - 9→8 (ADR-0056): `list.materialization` se retira (host decide).
// - 8→7 (ADR-0038): claves de transform del compositor se retiran.
// - 7→6 (ADR-0037): `renderItem:"f<N>"` es irresoluble → error.
// - 6→5 (ADR-0033): `list.virtual` se retira (materializa entero).
// - 5→4 (ADR-0031): `list.poolSize` se retira (default del lector).
// - 4→3 (ADR-0024): bindings de style → error; claves del vocab v4
//   (display/position/insets/opacity/…) se retiran.
// - 3→2 (ADR-0021): props `keyboard|autocomplete|enterkey|maxlength|
//   selection` y evento `select` de text-input se retiran.
// - 2→1 (ADR-0014): `renderItem` no-IRNode → error (piso).
//
// Escalón 10→9 (ADR-0127): el bump añadió (a) herencia tipográfica
// por árbol y (b) shorthand `flex`→longhands. El bake es exacto:
// - `flex` se expande a longhands con la misma `expandFlex` del
//   reconciler (fuente única).
// - Las claves heredables se copian dentro del style propio de cada
//   nodo TEXT_BEARING — valor literal O binding `{kind:"signal"}`: en
//   v10 la herencia propaga el objeto binding y el descendiente se
//   suscribe a la misma signal; hornearlo como valor propio conserva
//   exactamente esa semántica en v9.
// - `renderItem` template (IRNode) se recorre con el contexto del
//   nodo lista; `renderItem:"f<N>"` es closure de runtime — el warn
//   `sdui.downlevel.factory` deja constancia de que sus filas no
//   pueden hornearse (en docs remotos no deberían aparecer: las
//   factories no serializan).

import {
    expandFlex, TEXT_BEARING, TEXT_INHERITED_KEYS,
} from "../style/textInherit";
import { IR_VERSION } from "../ir/schema";
import type { IRDocument, IRNode } from "../ir/schema";
import { diagnostic, type Diagnostic } from "./diagnostics";

type StepResult = { node: IRNode; diagnostics: Diagnostic[] };

/** 10→9 — hornear herencia tipográfica + expandir `flex` (ADR-0127).
 *  `inherited` = contexto heredable del ancestro (solo claves
 *  TEXT_INHERITED_KEYS); los hijos ven el contexto de salida del padre. */
function bakeInheritance(
    node: IRNode,
    inherited: Record<string, unknown>,
    diagnostics: Diagnostic[],
): IRNode {
    const own = node.style
        ? expandFlex(node.style as Record<string, unknown>)
        : undefined;
    // Contexto de salida: el heredado ∪ las claves heredables del
    // estilo propio (cualquier nodo puede fijarlas para sus hijos).
    let outgoing = inherited;
    if (own) {
        for (const k of TEXT_INHERITED_KEYS) {
            if (k in own) {
                if (outgoing === inherited) outgoing = { ...inherited };
                outgoing[k] = own[k];
            }
        }
    }
    const n: IRNode = { ...node };
    // Bake solo en nodos que portan texto — los demás no heredaban
    // tampoco en v9. El estilo propio (ya expandido) gana por clave.
    if (TEXT_BEARING.has(node.type)) {
        const merged = { ...inherited, ...(own ?? {}) };
        if (Object.keys(merged).length > 0) {
            n.style = merged as IRNode["style"];
        }
    } else if (own !== node.style) {
        if (Object.keys(own!).length > 0) {
            n.style = own as IRNode["style"];
        } else {
            delete (n as Record<string, unknown>).style;
        }
    }
    if (n.children) {
        n.children = n.children.map((c) =>
            bakeInheritance(c, outgoing, diagnostics));
    }
    // List: la plantilla estática hereda el contexto del nodo lista
    // (sus filas montan con parentId = lista → mismo contexto que un
    // hijo). Factory id = closure runtime — no se puede hornear.
    const list = n.list as { renderItem?: IRNode | string } | undefined;
    if (list && typeof list.renderItem === "object" &&
        list.renderItem !== null) {
        n.list = {
            ...list,
            renderItem: bakeInheritance(
                list.renderItem, outgoing, diagnostics),
        } as IRNode["list"];
    } else if (list && typeof list.renderItem === "string") {
        diagnostics.push(diagnostic(
            "sdui.downlevel.factory", "capability", "warn",
            `renderItem "${list.renderItem}" es factory de runtime — ` +
            "sus filas no reciben el bake de herencia (v9 no propaga)",
            { nodeId: node.id }));
    }
    return n;
}

/** Un escalón de la cadena: transforma doc de `to+1` → `to`. */
type DownlevelStep = (doc: IRDocument) => {
    document: IRDocument; diagnostics: Diagnostic[];
};

/** Recorrido estructural del árbol: el nodo, sus hijos y la plantilla
 *  `list.renderItem` (cuando es IRNode inline — los ids de factory son
 *  opacos para el lowering). `f` devuelve el nodo ya transformado; la
 *  recursión baja sobre el resultado. */
function mapNode(n: IRNode, f: (n: IRNode) => IRNode): IRNode {
    const out = f({ ...n });
    if (out.children) out.children = out.children.map((c) => mapNode(c, f));
    const list = out.list as { renderItem?: IRNode | string } | undefined;
    if (list && typeof list.renderItem === "object" &&
        list.renderItem !== null) {
        out.list = {
            ...list,
            renderItem: mapNode(list.renderItem, f),
        } as IRNode["list"];
    }
    return out;
}

function mapDoc(doc: IRDocument, to: number,
    f: (n: IRNode, diags: Diagnostic[]) => IRNode,
): { document: IRDocument; diagnostics: Diagnostic[] } {
    const diagnostics: Diagnostic[] = [];
    return {
        document: {
            ...doc,
            irVersion: to,
            root: mapNode(doc.root, (n) => f(n, diagnostics)),
        },
        diagnostics,
    };
}

/** v8 añadió transform de compositor al vocabulario StyleKey
 *  (ADR-0038): un lector v7 las ignora → no-op visual, nunca silenciar. */
const STYLE_KEYS_V8 = new Set(
    ["translateX", "translateY", "scaleX", "scaleY", "rotate"]);

/** v4 expandió el vocabulario (ADR-0024): posición/insets, display,
 *  overflow, tipografía extendida y visuales. Un lector v3 no las
 *  conoce — strip + warn por clave (best-effort honesto, no silencio). */
const STYLE_KEYS_V4 = new Set([
    "position", "top", "right", "bottom", "left", "display", "overflow",
    "fontFamily", "fontStyle", "textTransform", "textAlign",
    "textDecoration", "lineHeight", "opacity", "boxShadow", "objectFit",
    "zIndex",
]);

/** v3 añadió props/evento de text-input (ADR-0021). */
const TEXTINPUT_PROPS_V3 = new Set(
    ["keyboard", "autocomplete", "enterkey", "maxlength", "selection"]);

function isBindingValue(v: unknown): boolean {
    return typeof v === "object" && v !== null &&
        typeof (v as { kind?: unknown }).kind === "string";
}

const STEPS: Record<number, DownlevelStep> = {
    9: (doc) => {
        const diagnostics: Diagnostic[] = [];
        return {
            document: {
                ...doc,
                irVersion: 9,
                root: bakeInheritance(doc.root, {}, diagnostics),
            },
            diagnostics,
        };
    },
    // 9→8 — v9 añadió `list.materialization` (ADR-0056): la elección
    // explicita de path no existe en v8; el host decide por caps.
    8: (doc) => mapDoc(doc, 8, (n, diags) => {
        const list = n.list as { materialization?: unknown } | undefined;
        if (list && list.materialization !== undefined) {
            diags.push(diagnostic(
                "sdui.downlevel.materialization", "capability", "warn",
                `list.materialization="${String(list.materialization)}" ` +
                "no existe en ir=8 — el path lo decide el host por caps",
                { nodeId: n.id }));
            const { materialization: _m, ...rest } = list;
            n.list = rest as IRNode["list"];
        }
        return n;
    }),
    // 8→7 — v8 amplió StyleKey con transforms de compositor
    // (ADR-0038): strip + warn por clave presente.
    7: (doc) => mapDoc(doc, 7, (n, diags) => {
        if (!n.style || typeof n.style !== "object") return n;
        const s = n.style as Record<string, unknown>;
        const hit = Object.keys(s).filter((k) => STYLE_KEYS_V8.has(k));
        if (hit.length === 0) return n;
        for (const k of hit) {
            diags.push(diagnostic(
                "sdui.downlevel.styleKey", "capability", "warn",
                `style.${k} no existe en ir=7 (compositor, ADR-0038) — ` +
                "la fila/nodo pierde ese transform",
                { nodeId: n.id }));
            delete s[k];
        }
        return n;
    }),
    // 7→6 — v7 admitió `renderItem:"f<N>"` (ADR-0037): un id de factory
    // es irresoluble en v6 — el doc no puede representarse.
    6: (doc) => mapDoc(doc, 6, (n, diags) => {
        const list = n.list as { renderItem?: IRNode | string } | undefined;
        if (list && typeof list.renderItem === "string") {
            diags.push(diagnostic(
                "sdui.downlevel.factory", "capability", "error",
                `renderItem "${list.renderItem}" es id de factory — ` +
                "no existe en ir=6 (ADR-0037)",
                { nodeId: n.id }));
        }
        return n;
    }),
    // 6→5 — v6 añadió `list.virtual` (ADR-0033): sin ventana el
    // contenido materializa entero — misma semántica, coste distinto.
    5: (doc) => mapDoc(doc, 5, (n, diags) => {
        const list = n.list as { virtual?: unknown } | undefined;
        if (list && list.virtual !== undefined) {
            diags.push(diagnostic(
                "sdui.downlevel.virtual", "capability", "warn",
                "list.virtual no existe en ir=5 — la lista materializa " +
                "todas las filas (scroll sigue en el contenedor)",
                { nodeId: n.id }));
            const { virtual: _v, ...rest } = list;
            n.list = rest as IRNode["list"];
        }
        return n;
    }),
    // 5→4 — v5 añadió `list.poolSize` (ADR-0031): destroy-directo era
    // el default v4 — se retira con nota.
    4: (doc) => mapDoc(doc, 4, (n, diags) => {
        const list = n.list as { poolSize?: unknown } | undefined;
        if (list && list.poolSize !== undefined) {
            diags.push(diagnostic(
                "sdui.downlevel.poolSize", "capability", "warn",
                "list.poolSize no existe en ir=4 — el pool queda al " +
                "default del lector (destroy directo)",
                { nodeId: n.id }));
            const { poolSize: _p, ...rest } = list;
            n.list = rest as IRNode["list"];
        }
        return n;
    }),
    // 4→3 — v4 hizo `style` reactivo por clave y amplió el vocabulario
    // (ADR-0024). Un binding de estilo no es representable en v3 (el
    // valor actual vive en la signal, no en el doc) → error; las
    // claves nuevas se retiran con warn.
    3: (doc) => mapDoc(doc, 3, (n, diags) => {
        if (!n.style || typeof n.style !== "object") return n;
        const s = n.style as Record<string, unknown>;
        for (const k of Object.keys(s)) {
            if (isBindingValue(s[k])) {
                diags.push(diagnostic(
                    "sdui.downlevel.styleBinding", "capability", "error",
                    `style.${k} es binding — ir=3 no conoce estilos ` +
                    "reactivos (ADR-0024)",
                    { nodeId: n.id }));
                continue;
            }
            if (STYLE_KEYS_V4.has(k)) {
                diags.push(diagnostic(
                    "sdui.downlevel.styleKey", "capability", "warn",
                    `style.${k} no existe en ir=3 (ADR-0024) — retirada`,
                    { nodeId: n.id }));
                delete s[k];
            }
        }
        return n;
    }),
    // 3→2 — v3 añadió props/evento `select` de text-input (ADR-0021):
    // se retiran con warn (el input funciona con defaults).
    2: (doc) => mapDoc(doc, 2, (n, diags) => {
        if (n.type === "text-input") {
            const props = n.props as Record<string, unknown> | undefined;
            if (props) for (const k of Object.keys(props)) {
                if (TEXTINPUT_PROPS_V3.has(k)) {
                    diags.push(diagnostic(
                        "sdui.downlevel.prop", "capability", "warn",
                        `text-input.${k} no existe en ir=2 (ADR-0021)`,
                        { nodeId: n.id }));
                    delete props[k];
                }
            }
            const ev = n.events as Record<string, unknown> | undefined;
            if (ev && ev.select !== undefined) {
                diags.push(diagnostic(
                    "sdui.downlevel.event", "capability", "warn",
                    "evento `select` no existe en ir=2 (ADR-0021)",
                    { nodeId: n.id }));
                delete ev.select;
            }
        }
        return n;
    }),
    // 2→1 — v2 admitió `renderItem` como factory por item (ADR-0014):
    // en docs serializados ya no puede aparecer (string murió en 7→6)
    // — queda como aserción del piso.
    1: (doc) => mapDoc(doc, 1, (n, diags) => {
        const list = n.list as { renderItem?: unknown } | undefined;
        if (list && list.renderItem !== undefined &&
            (typeof list.renderItem !== "object" ||
                list.renderItem === null)) {
            diags.push(diagnostic(
                "sdui.downlevel.factory", "capability", "error",
                "renderItem no-IRNode no existe en ir=1 (ADR-0014)",
                { nodeId: n.id }));
        }
        return n;
    }),
};

/** Baja `doc` desde `IR_VERSION` hasta `target` por la cadena de
 *  escalones. `target === IR_VERSION` = identidad; `target` mayor o sin
 *  escalón → null + diagnóstico de error (el gateway rechaza el
 *  servicio — nunca un documento a medio bajar). */
export function downlevelDocument(
    doc: IRDocument,
    target: number,
): { document: IRDocument | null; diagnostics: Diagnostic[] } {
    if (target === IR_VERSION) return { document: doc, diagnostics: [] };
    if (target > IR_VERSION) {
        return {
            document: null,
            diagnostics: [diagnostic(
                "sdui.downlevel.version", "capability", "error",
                `target ir=${target} es FUTURO (vigente ${IR_VERSION}) — ` +
                "no se puede bajar hacia delante",
                { expected: String(IR_VERSION), actual: String(target) })],
        };
    }
    if (target < 1) {
        return {
            document: null,
            diagnostics: [diagnostic(
                "sdui.downlevel.version", "capability", "error",
                `target ir=${target} bajo el piso del contrato (ir≥1)`,
                { expected: ">=1", actual: String(target) })],
        };
    }
    const diagnostics: Diagnostic[] = [];
    let current = doc;
    for (let v = IR_VERSION - 1; v >= target; v--) {
        const step = STEPS[v];
        if (!step) {
            diagnostics.push(diagnostic(
                "sdui.downlevel.missing", "capability", "error",
                `sin escalón ${v + 1}→${v} registrado — la cadena ` +
                `llega hasta ${v + 1}; target ${target} inalcanzable`,
                { expected: String(target), actual: String(v) }));
            return { document: null, diagnostics };
        }
        const r = step(current);
        current = r.document;
        diagnostics.push(...r.diagnostics);
    }
    return { document: current, diagnostics };
}
