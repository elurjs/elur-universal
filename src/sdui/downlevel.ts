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
