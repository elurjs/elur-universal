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
import { isWorklet, type Worklet } from "../animations/worklet";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { collectRefs, evalExpr, type Expr } from "./expr";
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
    /** Alias de comodidad para autores/adaptadores: las claves
     *  semánticas (`label`, `role`, `hint`…) se fusionan en `props`
     *  antes de bajar al IR. El IR solo conoce `props` (el reconciler
     *  separa las claves semánticas con `isSemanticProp`). */
    semantics?: Record<string, RichValue>;
    style?: Record<string, RichValue>;
    text?: string | RichValue;
    children?: RichNode[];
    events?: Record<string, RichEvent | EventBinding>;
    /** ADR-0182 §each — lista data-bound sobre el IR nativo. El dialecto
     *  extiende la forma IR con `fields` (declaración de campos de fila
     *  para validación) y acepta `{expr:{ref}}` en `items`. El template
     *  `renderItem` se baja en modo fila: `{expr:{ref:"campo"}}` →
     *  binding `signal` directo (el host rebinding por campo lo exige,
     *  U06); cualquier expr compuesta, `when`/`switch` o `do` con refs
     *  de campo sería código por fila → diagnóstico, nunca silencio.
     *  `keyFn` ausente/"" → extractor por defecto (`item.id ?? item.key`).
     *  `renderItem` string = id de factory del cliente (registry del
     *  composition root — pasa tal cual, igual que `{handler}`). */
    list?: Omit<NonNullable<IRNode["list"]>,
        "items" | "keyFn" | "scrollFx" | "rowFx"> & {
            items?: Binding | { expr: Expr };
            keyFn?: string;
            fields?: string[];
            /** ADR-0165 — referencia por nombre a `doc.worklets`
             *  (`"w"` | `{worklet:"w"}`); el cliente materializa el spec
             *  a Worklet. También acepta el marcador resuelto (docs que
             *  ya traen un Worklet local). En static se omite con aviso. */
            scrollFx?: string | { worklet: string } |
            NonNullable<IRNode["list"]>["scrollFx"];
            rowFx?: string | { worklet: string } |
            NonNullable<IRNode["list"]>["rowFx"];
        };
    /** ADR-0165 — worklet de gesto por nombre (`doc.worklets`) o
     *  marcador resuelto. */
    dragFx?: string | { worklet: string } | IRNode["dragFx"];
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
    /** Worklets materializados de `doc.worklets` (ADR-0165 — sdui/
     *  worklets.ts). Los marcadores `scrollFx`/`rowFx`/`dragFx` del
     *  dialecto los referencian por nombre; en modo `static` se omiten
     *  con aviso (el servido plano no corre worklets). */
    worklets?: Record<string, Worklet>;
};

const truthy = (v: unknown): boolean =>
    v !== null && v !== undefined && v !== false && v !== 0 && v !== "";

const isExprSlot = (v: unknown): v is { expr: Expr } =>
    v !== null && typeof v === "object" && "expr" in (v as object);

// Campos estructurales del IR que pasan tal cual (no llevan expr).
const PASSTHROUGH = [
    "renderPolicy", "shellKind", "shellId", "activeTab",
    "module", "view",
] as const;

/** Prefijo monótono para montajes live — evita colisiones de nombres de
 *  handlers en el registry compartido de `ScreenHost` cuando una ruta
 *  reemplaza un envelope SDUI/A2UI por otro o coexisten varios overlays.
 *  En `mode:"static"` (gateway) permanece vacío para salida determinista. */
let liveLowerSeq = 0;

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
    const scope = ctx.mode === "static" ? "" : `${liveLowerSeq++}_`;
    const fresh = (p: string): string => `__sdui_${scope}${p}${counter++}`;
    const read = (name: string): unknown => ctx.signals[name]?.value;

    function liftExpr(e: Expr): string {
        const name = fresh("e");
        ctx.signals[name] = computed(() => evalExpr(e, read, ctx.intents.format));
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
                const v = evalExpr(orig.expr, read, ctx.intents.format);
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

    /** ADR-0226 — propaga `flex`/`flexGrow` de las ramas condicionales al
     *  wrapper `<column>` cuando el autor no fijó dimensiones en el wrapper,
     *  evitando que ramas con `flex:1` (`flexBasis:0`) colapsen a 0px. */
    function resolveBranchFlex(
        branch: RichNode | undefined,
    ): number | null {
        const st = branch?.style;
        if (!st) return null;
        const raw = st.flex ?? st.flexGrow;
        if (typeof raw === "number" && raw > 0) return raw;
        if (isExprSlot(raw)) {
            const v = evalExpr(raw.expr, read, ctx.intents.format);
            return typeof v === "number" && v > 0 ? v : null;
        }
        return null;
    }

    function applyWrapperStyle(
        wrapper: IRNode,
        rawStyle: Record<string, RichValue> | undefined,
        branches: Array<{ pred: () => boolean; raw: RichNode }>,
    ): void {
        const lowered: Record<string, unknown> = {};
        if (rawStyle) {
            for (const [k, v] of Object.entries(rawStyle)) {
                const lv = lowerValue(v);
                if (lv !== undefined) lowered[k] = lv;
            }
        }
        const hasOwnSize = lowered.flex !== undefined ||
            lowered.flexGrow !== undefined ||
            lowered.height !== undefined;
        if (!hasOwnSize) {
            const staticFlexes = branches.map((b) => {
                const f = b.raw.style?.flex ?? b.raw.style?.flexGrow;
                return typeof f === "number" && f > 0 ? f : null;
            });
            const anyDynamicOrPositive = branches.some((b) => {
                const f = b.raw.style?.flex ?? b.raw.style?.flexGrow;
                return (typeof f === "number" && f > 0) || isExprSlot(f);
            });
            if (anyDynamicOrPositive) {
                const first = staticFlexes[0];
                const allSameStatic = first !== null &&
                    staticFlexes.every((x) => x === first);
                if (allSameStatic) {
                    lowered.flex = first;
                } else {
                    const gName = fresh("fg");
                    const sName = fresh("fs");
                    const bName = fresh("fb");
                    ctx.signals[gName] = computed(() => {
                        for (const b of branches) {
                            if (b.pred()) return resolveBranchFlex(b.raw) ?? 0;
                        }
                        return 0;
                    });
                    ctx.signals[sName] = computed(() =>
                        (ctx.signals[gName].value as number) > 0 ? 1 : 0);
                    ctx.signals[bName] = computed(() =>
                        (ctx.signals[gName].value as number) > 0 ? 0 : "auto");
                    lowered.flexGrow = { kind: "signal", signal: gName };
                    lowered.flexShrink = { kind: "signal", signal: sName };
                    lowered.flexBasis = { kind: "signal", signal: bName };
                }
            }
        }
        if (Object.keys(lowered).length > 0) {
            wrapper.style = lowered as IRNode["style"];
        }
    }

    /** Referencia desnuda `{ref}` — la única forma expr permitida dentro
     *  de un template de fila: el host rebinding por campo exige que el
     *  binding sea una signal con nombre, no una derivada (U06). */
    const bareRef = (e: Expr): string | null => {
        if (e !== null && typeof e === "object" && "ref" in e &&
            typeof (e as { ref: unknown }).ref === "string") {
            return (e as { ref: string }).ref;
        }
        return null;
    };

    function lowerValue(v: RichValue, rowFields?: Set<string>): unknown {
        if (isExprSlot(v)) {
            if (rowFields !== undefined) {
                const f = bareRef(v.expr);
                if (f === null) {
                    diags.push(diagnostic("sdui.template.expr", "schema",
                        "error",
                        "expr compuesta en template de fila — solo " +
                        "`{expr:{ref:'campo'}}` (el host re-liga por " +
                        "campo; una derivada sería cómputo por fila)"));
                    return undefined;
                }
                if (rowFields.size > 0 && !rowFields.has(f) &&
                    !(f in ctx.signals)) {
                    diags.push(diagnostic("sdui.template.field", "schema",
                        "warn",
                        `ref '${f}' no declarada en list.fields ni en ` +
                        "signals — leerá undefined si el registro no la " +
                        "lleva"));
                }
                return { kind: "signal", signal: f };
            }
            if (ctx.mode === "static") return evalExpr(v.expr, read, ctx.intents.format);
            return { kind: "signal", signal: liftExpr(v.expr) };
        }
        return v;
    }

    /** Marcador worklet del dialecto (`{worklet:"nombre"}` o el nombre
     *  desnudo) → `Worklet` materializado de `doc.worklets`. Modo
     *  `static`: se omite con aviso — el IR plano del gateway no ejecuta
     *  worklets (ADR-0165: spec como dato, resolución en el cliente). */
    function resolveFx(
        v: unknown, where: string, nodeId?: string,
    ): Worklet | undefined {
        if (v === undefined) return undefined;
        if (isWorklet(v)) {
            // Marcador ya resuelto (composición local, no wire) — el
            // modo static lo omite igual que una referencia.
            if (ctx.mode === "static") {
                diags.push(diagnostic("sdui.worklet.static", "capability",
                    "warn",
                    `${where}: worklet omitido — el servido static no ` +
                    "corre worklets", { nodeId }));
                return undefined;
            }
            return v;
        }
        const name = typeof v === "string" ? v
            : v !== null && typeof v === "object" &&
                typeof (v as { worklet?: unknown }).worklet === "string"
                ? (v as { worklet: string }).worklet
                : null;
        if (name === null) {
            diags.push(diagnostic("sdui.worklet.ref", "schema", "error",
                `${where}: marcador worklet exige nombre de ` +
                "`doc.worklets`", { nodeId }));
            return undefined;
        }
        if (ctx.mode === "static") {
            diags.push(diagnostic("sdui.worklet.static", "capability",
                "warn",
                `${where}: worklet "${name}" omitido — el servido ` +
                "static no corre worklets", { nodeId }));
            return undefined;
        }
        const wk = ctx.worklets?.[name];
        if (!wk) {
            diags.push(diagnostic("sdui.worklet.unknown", "schema",
                "error", `${where}: worklet "${name}" no declarado ` +
            "en doc.worklets", { nodeId }));
            return undefined;
        }
        return wk;
    }

    /** `list` del dialecto → forma IR: `items` a Binding, `fields`
     *  consumido por la validación (no cruza al IR — es metadato de
     *  doc), `renderItem` objeto bajado en modo fila. Worklets
     *  (`scrollFx`/`rowFx`) se resuelven por nombre contra
     *  `doc.worklets` (ADR-0165). */
    function lowerList(
        l: NonNullable<RichNode["list"]>, path: string, nodeId?: string,
    ): IRNode["list"] | undefined {
        const { fields, items, keyFn, renderItem, ...rest } = l;
        // ADR-0234: @index disponible en el scope de renderItem de listas.
        const fieldSet = new Set([...(fields ?? []), "@index", "index"]);
        for (const k of ["scrollFx", "rowFx"] as const) {
            if ((rest as Record<string, unknown>)[k] !== undefined) {
                const wk = resolveFx(
                    (rest as Record<string, unknown>)[k],
                    `list.${k}`, nodeId);
                delete (rest as Record<string, unknown>)[k];
                if (wk) (rest as Record<string, unknown>)[k] = wk;
            }
        }
        let itemsB: Binding | undefined;
        if (isExprSlot(items)) {
            const f = bareRef(items.expr);
            if (f !== null) {
                itemsB = { kind: "signal", signal: f };
            } else if (ctx.mode !== "static") {
                itemsB = { kind: "signal", signal: liftExpr(items.expr) };
            } else {
                diags.push(diagnostic("sdui.list.items", "schema", "error",
                    "`items` en modo static exige `{expr:{ref:'signal'}}` " +
                    "o binding signal — una expr compuesta no es signal " +
                    "observable por la lista", { nodeId }));
            }
        } else if (items && typeof items === "object" &&
            "kind" in (items as Binding)) {
            itemsB = items as Binding;
        }
        if (!itemsB) {
            diags.push(diagnostic("sdui.list.items", "schema", "error",
                "list sin `items` — binding a la signal del array " +
                "requerido", { nodeId }));
            return undefined;
        }
        let rt: string | IRNode | undefined;
        if (renderItem !== null && typeof renderItem === "object") {
            const t = lowerNode(renderItem as RichNode, path + "/row",
                fieldSet);
            rt = t === null ? undefined : t;
        } else {
            rt = renderItem;
        }
        if (rt === undefined) {
            diags.push(diagnostic("sdui.list.renderItem", "schema", "error",
                "list sin `renderItem` válido — el template es " +
                "obligatorio (o id de factory del cliente)", { nodeId }));
            return undefined;
        }
        // `keyFn` ausente/"" → extractor por defecto del reconciler
        // (`item.id ?? item.key`) — los registros llevan la key como dato.
        return {
            ...(rest as Omit<NonNullable<IRNode["list"]>,
                "items" | "keyFn">),
            items: itemsB,
            keyFn: keyFn ?? "",
            renderItem: rt,
        };
    }

    function lowerNode(n: RichNode, path: string, rowFields?: Set<string>): IRNode | null {
        if (n === null || typeof n !== "object") {
            diags.push(diagnostic("sdui.node.shape", "schema", "error",
                `nodo inválido en ${path}`));
            return null;
        }
        const isWhen = n.when !== undefined || n.then !== undefined;
        const isSwitch = n.switch !== undefined || n.cases !== undefined;
        if ((isWhen || isSwitch) && rowFields !== undefined) {
            diags.push(diagnostic("sdui.template.wrapper", "schema",
                "error",
                "`when`/`switch` dentro de un template de fila — el " +
                "predicado sería cómputo por fila; usa un campo " +
                "display/visible del registro", { nodeId: n.id }));
            return null;
        }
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
                const on = truthy(evalExpr(n.when, read, ctx.intents.format));
                const picked = on ? n.then : n.else;
                return picked === undefined
                    ? { type: "column", id: n.id } as IRNode
                    : lowerNode(picked, path + (on ? "/then" : "/else"));
            }
            const thenPred = () => truthy(evalExpr(n.when, read, ctx.intents.format));
            const thenN = lowerNode(n.then, path + "/then");
            if (!thenN) return null;
            bindDisplay(thenN, thenPred);
            if (n.else !== undefined) {
                const elsePred = () => !truthy(evalExpr(n.when, read, ctx.intents.format));
                const elseN = lowerNode(n.else, path + "/else");
                if (!elseN) return null;
                bindDisplay(elseN, elsePred);
                // Wrapper `column` transparente: Yoga ignora display:none,
                // solo una rama es visible a la vez (ADR-0182/0226).
                const wrap = {
                    type: "column", id: n.id,
                    children: [thenN, elseN],
                } as IRNode;
                applyWrapperStyle(wrap, n.style, [
                    { pred: thenPred, raw: n.then },
                    { pred: elsePred, raw: n.else },
                ]);
                return wrap;
            }
            return thenN;
        }
        if (isSwitch) {
            const cases = n.cases ?? {};
            const keys = Object.keys(cases);
            if (ctx.mode === "static") {
                const v = String(evalExpr(n.switch, read, ctx.intents.format));
                const picked = keys.includes(v) ? cases[v] : n.default;
                return picked === undefined
                    ? { type: "column", id: n.id } as IRNode
                    : lowerNode(picked, `${path}/case:${v}`);
            }
            const kids: IRNode[] = [];
            const branchSpecs: Array<{ pred: () => boolean; raw: RichNode }> = [];
            for (const key of keys) {
                const c = lowerNode(cases[key], `${path}/case:${key}`);
                if (c) {
                    const pred = () =>
                        String(evalExpr(n.switch, read, ctx.intents.format)) === key;
                    bindDisplay(c, pred);
                    kids.push(c);
                    branchSpecs.push({ pred, raw: cases[key] });
                }
            }
            if (n.default !== undefined) {
                const d = lowerNode(n.default, path + "/default");
                if (d) {
                    const defPred = () =>
                        !keys.includes(String(evalExpr(n.switch, read, ctx.intents.format)));
                    bindDisplay(d, defPred);
                    kids.push(d);
                    branchSpecs.push({ pred: defPred, raw: n.default });
                }
            }
            if (kids.length === 0) {
                diags.push(diagnostic("sdui.switch.cases", "schema", "error",
                    "`switch` sin casos", { nodeId: n.id }));
                return null;
            }
            const wrap = { type: "column", id: n.id, children: kids } as IRNode;
            applyWrapperStyle(wrap, n.style, branchSpecs);
            return wrap;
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
                const lv = lowerValue(v, rowFields);
                if (lv !== undefined) out.props[k] = lv;
            }
        }
        if (n.semantics) {
            // `props` gana ante colisión: el alias nunca pisa un valor
            // explícito del autor.
            out.props = out.props ?? {};
            for (const [k, v] of Object.entries(n.semantics)) {
                if (out.props[k] !== undefined) continue;
                const lv = lowerValue(v, rowFields);
                if (lv !== undefined) out.props[k] = lv;
            }
        }
        if (n.style) {
            out.style = {} as IRNode["style"];
            for (const [k, v] of Object.entries(n.style)) {
                const lv = lowerValue(v, rowFields);
                if (lv !== undefined) {
                    (out.style as Record<string, unknown>)[k] = lv;
                }
            }
        }
        if (typeof n.text === "string") {
            out.text = n.text;
        } else if (isExprSlot(n.text)) {
            if (rowFields !== undefined) {
                const f = bareRef(n.text.expr);
                if (f === null) {
                    diags.push(diagnostic("sdui.template.expr", "schema",
                        "error",
                        "expr compuesta en text de fila — solo " +
                        "`{expr:{ref:'campo'}}`", { nodeId: n.id }));
                } else {
                    if (rowFields.size > 0 && !rowFields.has(f) &&
                        !(f in ctx.signals)) {
                        diags.push(diagnostic("sdui.template.field",
                            "schema", "warn",
                            `ref '${f}' no declarada en list.fields ni ` +
                            "en signals", { nodeId: n.id }));
                    }
                    out.text = {
                        binding: { kind: "signal", signal: f },
                        initial: "",
                    };
                }
            } else if (ctx.mode === "static") {
                out.text = String(evalExpr(n.text.expr, read, ctx.intents.format) ?? "");
            } else {
                const name = liftExpr(n.text.expr);
                out.text = {
                    binding: { kind: "signal", signal: name },
                    initial: String(evalExpr(n.text.expr, read, ctx.intents.format) ?? ""),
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
                    // En fila: refs a campos dentro de args leerían el
                    // entorno del doc (undefined) — aviso honesto.
                    if (rowFields !== undefined && rowFields.size > 0) {
                        for (const it of list) {
                            const args = (it as { args?: Record<string, Expr> })
                                .args;
                            const params = (it as {
                                nav?: { params?: Record<string, Expr> } | string;
                            }).nav;
                            const exprs = [
                                ...Object.values(args ?? {}),
                                ...(typeof params === "object"
                                    ? Object.values(params.params ?? {})
                                    : []),
                                (it as { value?: Expr }).value,
                            ];
                            for (const ex of exprs) {
                                if (ex === undefined) continue;
                                for (const r of collectRefs(ex)) {
                                    if (rowFields.has(r)) {
                                        diags.push(diagnostic(
                                            "sdui.template.field",
                                            "schema", "warn",
                                            `intent referencia campo ` +
                                            `'${r}' — los intents leen ` +
                                            "signals del doc, no la fila",
                                            { nodeId: n.id }));
                                    }
                                }
                            }
                        }
                    }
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
                const l = lowerNode(c, `${path}/c${i}`, rowFields);
                if (l) kids.push(l);
            });
            if (kids.length > 0) out.children = kids;
        }
        if (n.list !== undefined) {
            const ll = lowerList(n.list, path, n.id);
            if (ll) out.list = ll;
        }
        if (n.dragFx !== undefined) {
            if (rowFields !== undefined) {
                diags.push(diagnostic("sdui.template.wrapper", "schema",
                    "error",
                    "`dragFx` en un template de fila — el worklet se " +
                    "evalúa por nodo del doc, no por fila del host",
                    { nodeId: n.id }));
            } else {
                const wk = resolveFx(n.dragFx, "dragFx", n.id);
                if (wk) out.dragFx = wk;
            }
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
