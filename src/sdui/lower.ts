// src/sdui/lower.ts — lowering del dialecto rico a IRDocument estándar.
// ADR-0182 — un solo evaluador DOM-free compartido por cliente (monta
// con reactividad conservada: when/switch bajan a bindings `computed`
// sobre `display`, ADR-0024) y gateway (evaluación única a IR estático
// para perfiles sin dialecto). El reconciler nunca ve el dialecto.

import { computed, type Signal } from "@elurjs/core/signals";
import {
    IR_VERSION, type Binding, type EventBinding, type IRDocument,
    type IRNode, type IRNodeType,
} from "../ir/schema";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { evalExpr, type Expr } from "./expr";
import { runIntents, type Intent, type IntentContext } from "./intents";

/** Valor con slot de expresión — `{expr}` baja a `kind:"signal"` (la
 *  derivada vive en el mapa de signals; el reconciler solo suscribe
 *  `kind:"signal"` en props/style, ADR-0024/ADR-0182). */
export type RichValue = unknown | { expr: Expr };
export type RichEvent = { do: Intent[] };

/** Nodo del dialecto rico: IRNode con slots `{expr}` más los wrappers
 *  `when`/`switch` (claves, no `IRNodeType` — `switch` ya es el widget).
 *  Campos estructurales del IR pasan tal cual. */
export type RichNode = {
    when?: Expr; then?: RichNode; else?: RichNode;
    switch?: Expr; cases?: Record<string, RichNode>; default?: RichNode;
    /** Sub-árbol que el gateway sirve cuando `type` no tiene
     *  materialización en la plataforma del perfil (ADR-0182 §P1). */
    fallback?: RichNode;
    id?: string;
    type?: IRNodeType;
    props?: Record<string, RichValue>;
    style?: Record<string, RichValue>;
    text?: string | RichValue;
    children?: RichNode[];
    events?: Record<string, RichEvent | EventBinding>;
    list?: IRNode["list"];
    [k: string]: unknown;
};

export type LoweredDoc = {
    document: IRDocument;
    /** Funciones materializadas en local — nunca viajaron por el wire. */
    handlers: Record<string, (e?: unknown) => void>;
    diagnostics: Diagnostic[];
};

export type LowerCtx = {
    /** Signals materializadas del envelope; el lowering añade las
     *  derivadas (`__sdui_*`) aquí mismo. */
    signals: Record<string, Signal<unknown>>;
    /** Dependencias de los intents (invoke/actions/nav/warn). */
    intents: IntentContext;
    /** `live` (cliente, default): when/switch bajan a display reactivo.
     *  `static` (gateway): when/switch/{expr} se evalúan UNA vez con las
     *  signals iniciales y se emite la rama ganadora / el literal — IR
     *  plano sin derivadas. Los intents `do` materializan handlers igual
     *  (el evaluador de intents va en el runtime del cliente). */
    mode?: "live" | "static";
};

const truthy = (v: unknown): boolean =>
    v !== null && v !== undefined && v !== false && v !== 0 && v !== "";

const isExprSlot = (v: unknown): v is { expr: Expr } =>
    v !== null && typeof v === "object" && "expr" in (v as object);

// Campos estructurales del IR que pasan tal cual (no llevan expr).
const PASSTHROUGH = [
    "list", "renderPolicy", "shellKind", "shellId", "activeTab",
    "module", "view",
] as const;

export function lowerDocument(
    doc: { root?: RichNode; handlers?: Record<string, { kind: string }> },
    ctx: LowerCtx,
): LoweredDoc {
    const diags: Diagnostic[] = [];
    const handlers: Record<string, (e?: unknown) => void> = {};
    const docHandlers: Record<string, { kind: string }> = {
        ...(doc.handlers ?? {}),
    };
    let counter = 0;
    const fresh = (p: string): string => `__sdui_${p}${counter++}`;
    const read = (name: string): unknown => ctx.signals[name]?.value;

    function liftExpr(e: Expr): string {
        const name = fresh("e");
        ctx.signals[name] = computed(() => evalExpr(e, read));
        return name;
    }

    /** Liga `display` del nodo al predicado — montado pero oculto:
     *  conserva estado local y reacciona a patches sin re-enviar el
     *  documento (ADR-0182 §semántica). */
    function bindDisplay(node: IRNode, pred: () => boolean): void {
        const orig = node.style?.display;
        const name = fresh("w");
        ctx.signals[name] = computed(() => {
            if (!pred()) return "none";
            if (orig === undefined || orig === null) return "flex";
            if (typeof orig === "string") return orig;
            if (isExprSlot(orig)) {
                const v = evalExpr(orig.expr, read);
                return typeof v === "string" ? v : "flex";
            }
            const b = orig as Binding;
            if (b.kind === "signal" || b.kind === "computed") {
                const v = ctx.signals[b.signal]?.value;
                return typeof v === "string" ? v : "flex";
            }
            return "flex";
        });
        node.style = {
            ...(node.style ?? {}),
            display: { kind: "signal", signal: name },
        };
    }

    function lowerValue(v: RichValue): unknown {
        if (isExprSlot(v)) {
            if (ctx.mode === "static") return evalExpr(v.expr, read);
            return { kind: "signal", signal: liftExpr(v.expr) };
        }
        return v;
    }

    function lowerNode(n: RichNode, path: string): IRNode | null {
        if (n === null || typeof n !== "object") {
            diags.push(diagnostic("sdui.node.shape", "schema", "error",
                `nodo inválido en ${path}`));
            return null;
        }
        const isWhen = n.when !== undefined || n.then !== undefined;
        const isSwitch = n.switch !== undefined || n.cases !== undefined;
        if (isWhen && isSwitch) {
            diags.push(diagnostic("sdui.node.wrapper", "schema", "error",
                "wrappers `when` y `switch` son excluyentes",
                { nodeId: n.id }));
            return null;
        }
        if ((isWhen || isSwitch) && n.type !== undefined) {
            diags.push(diagnostic("sdui.node.wrapper", "schema", "error",
                "un wrapper no puede llevar `type`",
                { nodeId: n.id }));
            return null;
        }
        if (isWhen) {
            if (n.then === undefined) {
                diags.push(diagnostic("sdui.when.then", "schema", "error",
                    "`when` sin `then`", { nodeId: n.id }));
                return null;
            }
            if (ctx.mode === "static") {
                // Gateway: evalúa una vez, emite la rama ganadora — el
                // cliente recibe IR plano (ADR-0182).
                const on = truthy(evalExpr(n.when, read));
                const picked = on ? n.then : n.else;
                return picked === undefined
                    ? { type: "column", id: n.id } as IRNode
                    : lowerNode(picked, path + (on ? "/then" : "/else"));
            }
            const thenN = lowerNode(n.then, path + "/then");
            if (!thenN) return null;
            bindDisplay(thenN, () => truthy(evalExpr(n.when, read)));
            if (n.else !== undefined) {
                const elseN = lowerNode(n.else, path + "/else");
                if (!elseN) return null;
                bindDisplay(elseN, () => !truthy(evalExpr(n.when, read)));
                // Wrapper `column` transparente: Yoga ignora display:none,
                // solo una rama es visible a la vez (ADR-0182).
                return {
                    type: "column", id: n.id,
                    children: [thenN, elseN],
                } as IRNode;
            }
            return thenN;
        }
        if (isSwitch) {
            const cases = n.cases ?? {};
            const keys = Object.keys(cases);
            if (ctx.mode === "static") {
                const v = String(evalExpr(n.switch, read));
                const picked = keys.includes(v) ? cases[v] : n.default;
                return picked === undefined
                    ? { type: "column", id: n.id } as IRNode
                    : lowerNode(picked, `${path}/case:${v}`);
            }
            const kids: IRNode[] = [];
            for (const key of keys) {
                const c = lowerNode(cases[key], `${path}/case:${key}`);
                if (c) {
                    bindDisplay(c, () =>
                        String(evalExpr(n.switch, read)) === key);
                    kids.push(c);
                }
            }
            if (n.default !== undefined) {
                const d = lowerNode(n.default, path + "/default");
                if (d) {
                    bindDisplay(d, () =>
                        !keys.includes(String(evalExpr(n.switch, read))));
                    kids.push(d);
                }
            }
            if (kids.length === 0) {
                diags.push(diagnostic("sdui.switch.cases", "schema", "error",
                    "`switch` sin casos", { nodeId: n.id }));
                return null;
            }
            return { type: "column", id: n.id, children: kids } as IRNode;
        }
        if (typeof n.type !== "string") {
            diags.push(diagnostic("sdui.node.type", "schema", "error",
                "nodo sin `type` ni wrapper", { nodeId: n.id }));
            return null;
        }
        const out: IRNode = { type: n.type } as IRNode;
        if (n.id !== undefined) out.id = n.id;
        if (n.props) {
            out.props = {};
            for (const [k, v] of Object.entries(n.props)) {
                out.props[k] = lowerValue(v);
            }
        }
        if (n.style) {
            out.style = {} as IRNode["style"];
            for (const [k, v] of Object.entries(n.style)) {
                (out.style as Record<string, unknown>)[k] = lowerValue(v);
            }
        }
        if (typeof n.text === "string") {
            out.text = n.text;
        } else if (isExprSlot(n.text)) {
            if (ctx.mode === "static") {
                out.text = String(evalExpr(n.text.expr, read) ?? "");
            } else {
                const name = liftExpr(n.text.expr);
                out.text = {
                    binding: { kind: "signal", signal: name },
                    initial: String(evalExpr(n.text.expr, read) ?? ""),
                };
            }
        } else if (n.text !== undefined) {
            out.text = n.text as IRNode["text"];
        }
        if (n.events) {
            out.events = {};
            for (const [ev, spec] of Object.entries(n.events)) {
                if (spec && typeof spec === "object" && "do" in spec) {
                    const hn = fresh("h");
                    const list = (spec as RichEvent).do;
                    handlers[hn] = (e?: unknown) => {
                        void runIntents(list, ctx.intents, e);
                    };
                    docHandlers[hn] = { kind: "js" };
                    out.events[ev] = { handler: hn };
                } else if (spec && typeof spec === "object" &&
                    "handler" in spec) {
                    out.events[ev] = spec as EventBinding;
                } else {
                    diags.push(diagnostic("sdui.event.shape", "schema",
                        "error", `evento ${ev} inválido`, { nodeId: n.id }));
                }
            }
        }
        if (n.children) {
            const kids: IRNode[] = [];
            n.children.forEach((c, i) => {
                const l = lowerNode(c, `${path}/c${i}`);
                if (l) kids.push(l);
            });
            if (kids.length > 0) out.children = kids;
        }
        for (const k of PASSTHROUGH) {
            if (n[k] !== undefined) {
                (out as Record<string, unknown>)[k] = n[k];
            }
        }
        return out;
    }

    const root = doc.root ? lowerNode(doc.root, "/root") : null;
    return {
        document: {
            // El lowering siempre emite al IR vigente: el dialecto no
            // altera el contrato del reconciler (ADR-0182).
            irVersion: IR_VERSION,
            root: root as IRNode,
            handlers: docHandlers as IRDocument["handlers"],
        },
        handlers,
        diagnostics: diags,
    };
}
