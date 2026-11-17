// ui`` — authoring API del IR (Capa 0)
// Tagged template que produce IRDocument + registro de signals/handlers.
// DOM-free obligatorio: corre en V8, QuickJS-ng y Hermes.
//
//   ui`<column style=${{gap:12}}>
//        <text as="h1">Contador: ${count}</text>
//        <text>${() => count.value * 2}</text>
//        ${() => count.value > 3 ? ui`<text>¡muchos!</text>` : null}
//        <button @press=${inc}><text>+</text></button>
//      </column>`
//
// - Tags = IRNodeType directo (column, row, text, button, text-input…).
// - Atributos: name="lit" | name=${value} (Signal → Binding) | name → true.
// - style=${{...}} → node.style; valores Signal o `() => v` por clave.
// - @event=${fn} → events + handler registrado (kind "js").
// - Texto → child { type:"text", text: string | TextBinding }.
//   En nodos `text` se hoista a node.text.
// - ADR-0130: `${() => expr}` es una expresión reactiva (computed) en
//   texto, props y estilos; si devuelve UIResult/null/false/array es una
//   región dinámica (lista keyed de 0..n sobre `repeat`).
// - ADR-0128: un UIResult multi-raíz interpolado se disuelve en el padre.
// - ADR-0133: `href` sin `@press` navega vía `setLinkNavigator`.

import type {
    Binding,
    HandlerDescriptor,
    IRDocument,
    IRNode,
    IRNodeType,
    ListItemFactory,
} from "./schema";
import { IR_VERSION, isSignal } from "./schema";
import { EVENT_DEFAULT_CLASS } from "./events";
import type { Worklet } from "../animations/worklet";
import { registerSignalName } from "./signal-names";
import { computed, untrack } from "@elurjs/core/signals";
import type { Signal } from "@elurjs/core/signals";

// Detección estructural de Worklet (Capa 6) sin importarla — Capa 0 es la
// base del grafo de dependencias. Basta {__isWorklet, fn} para despachar.
function isWorkletValue(v: unknown): v is { fn: (e?: unknown) => void } {
    return (
        typeof v === "object" && v !== null &&
        (v as { __isWorklet?: boolean }).__isWorklet === true &&
        typeof (v as { fn?: unknown }).fn === "function"
    );
}

export type UIResult = {
    document: IRDocument;
    /** Signals referenciados por nombre (Binding.signal → este mapa). */
    signals: Record<string, Signal<unknown>>;
    /** Handlers por nombre (el backend/engine despacha eventos por nombre). */
    handlers: Record<string, (e?: unknown) => void>;
    /** Extractores de key para listas `repeat` (reconciler options.keyFns). */
    keyFns?: Record<string, (item: any) => string>;
    /**
     * ADR-0037 — factories de `repeat()` por id (`list.renderItem: "f<N>"`).
     * Los closures son runtime — el IR queda serializable (el documento
     * lleva solo el id; el reconciler resuelve via options.factories).
     */
    factories?: Record<string, ListItemFactory>;
};

// Detección de UIResult (nested ui`` — composición de layouts, SSR)
function isUIResult(v: unknown): v is UIResult {
    return (
        typeof v === "object" && v !== null &&
        "document" in v && "signals" in v && "handlers" in v &&
        typeof (v as UIResult).document?.root === "object"
    );
}



// Contadores GLOBALES: los nombres de signals y handlers deben ser únicos
// entre TODOS los templates — un screen puede mergear results de repeat()
// y el host comparte el registry de handlers entre pantallas.
let globalHN = 0;
let globalSN = 0;
let globalKN = 0;
let globalFN = 0;

/** ADR-0133 — destino de los `href` sin `@press`. Lo instala el host de
 *  pantallas (URL interna → router; externa → apertura del sistema);
 *  sin host (SSR, tests) el press es no-op. */
let linkNavigator: ((href: string) => void) | undefined;
export function setLinkNavigator(fn: ((href: string) => void) | undefined): void {
    linkNavigator = fn;
}

/** ADR-0138 — referencia a un campo del item dentro de una plantilla de
 *  fila (`repeat({ template: (row) => ui`…${row.campo}…` })`): `ui```
 *  la traduce al binding por nombre de campo que consume el host. */
export type FieldRef = { readonly __elurField: string };
export type RowRefs = { readonly [field: string]: FieldRef };

let templateDepth = 0;

function fieldOf(v: unknown): string | undefined {
    if (typeof v !== "object" || v === null) return undefined;
    const f = (v as { __elurField?: unknown }).__elurField;
    if (typeof f !== "string") return undefined;
    if (templateDepth === 0) {
        throw new Error(`[elur] row.${f} solo es válido dentro de repeat({ template })`);
    }
    return f;
}

function rowRefs(): RowRefs {
    return new Proxy({}, {
        get(_t, k) {
            if (typeof k !== "string") return undefined;
            if (/^s\d+$/.test(k)) {
                throw new Error(`[elur] campo de fila '${k}' colisiona con el registro de signals`);
            }
            return { __elurField: k } satisfies FieldRef;
        },
    }) as RowRefs;
}

// Los objetos marcados como opacos (un Worklet lleva sus signals
// capturadas en .signals — son del driver, no data de la prop) son
// hojas: ni se buscan bindings dentro ni se re-escriben.
function isOpaqueValue(v: object): boolean {
    return (v as { __isWorklet?: boolean }).__isWorklet === true;
}

function hasNestedSignal(v: unknown, depth = 0): boolean {
    if (depth > 4 || typeof v !== "object" || v === null || isOpaqueValue(v)) return false;
    if (isSignal(v)) return true;
    for (const k in v as Record<string, unknown>) {
        if (hasNestedSignal((v as Record<string, unknown>)[k], depth + 1)) return true;
    }
    return false;
}

function readNested(v: unknown): unknown {
    if (isSignal(v)) return v.value;
    if (Array.isArray(v)) return v.map(readNested);
    if (typeof v !== "object" || v === null || isOpaqueValue(v)) return v;
    const out: Record<string, unknown> = {};
    for (const k in v as Record<string, unknown>) out[k] = readNested((v as Record<string, unknown>)[k]);
    return out;
}

const regionKeys = new WeakMap<object, string>();
let regionN = 0;

function isRegionValue(v: unknown): boolean {
    return v === null || v === undefined || v === false || Array.isArray(v) || isUIResult(v);
}

/** ADR-0130 — región dinámica: la expresión se re-evalúa y cada UIResult
 *  nuevo (identidad de objeto) es una fila nueva de una lista keyed. La
 *  lista no virtual no genera caja (ADR-0128). */
function region(expr: Signal<unknown>): IRNode {
    const items = computed(() => {
        const r = expr.value;
        if (r === null || r === undefined || r === false) return [];
        return (Array.isArray(r) ? r : [r]).filter(isUIResult);
    });
    return repeat({
        items,
        key: (r: UIResult) => {
            let k = regionKeys.get(r);
            if (k === undefined) { k = `r${regionN++}`; regionKeys.set(r, k); }
            return k;
        },
        render: (r: UIResult) => {
            const root = r.document.root;
            if (root.fragment) root.style = { display: "contents", ...root.style };
            return r;
        },
    });
}

// Envoltura de handlers continuous (§6.3.3): la instala animations/
// (coalesceContinuous) — ir/ no puede importar capas superiores. Si
// nadie la instala, los handlers .worklet se entregan directos.
let continuousWrap: ((fn: (e?: unknown) => void) => (e?: unknown) => void) | undefined;
export function setContinuousWrapper(
    w: ((fn: (e?: unknown) => void) => (e?: unknown) => void) | undefined,
): void {
    continuousWrap = w;
}

/** Registro global de handler — el nombre `h<N>` es único entre todos
 *  los templates/fragmentos (el host comparte el registry por pantalla).
 *  platformView() (ADR-0080) lo usa para que sus fragmentos UIResult se
 *  mergeen en ui`` sin colisión. */
export function registerUiHandler(
    fn: (e?: unknown) => void, kind: "js" | "worklet" = "js",
): { name: string; fn: (e?: unknown) => void; descriptor: HandlerDescriptor } {
    const name = `h${globalHN++}`;
    const real = isWorkletValue(fn) ? fn.fn : fn;
    return {
        name,
        fn: kind === "worklet" && continuousWrap ? continuousWrap(real) : real,
        descriptor: { kind, name: real.name || undefined },
    };
}

export function ui(strings: TemplateStringsArray, ...values: unknown[]): UIResult {
    const signals: Record<string, Signal<unknown>> = {};
    const handlers: Record<string, (e?: unknown) => void> = {};
    const keyFns: Record<string, (item: any) => string> = {};
    const factories: Record<string, ListItemFactory> = {};
    const docHandlers: Record<string, HandlerDescriptor> = {};

    const regSignal = (sig: Signal<unknown>): string => {
        const name = `s${globalSN++}`;
        signals[name] = sig;
        registerSignalName(sig, name);
        return name;
    };
    const regHandler = (fn: (e?: unknown) => void, kind: "js" | "worklet" = "js"): string => {
        const r = registerUiHandler(fn, kind);
        handlers[r.name] = r.fn;
        docHandlers[r.name] = r.descriptor;
        return r.name;
    };

    // Árbol en construcción
    const root: IRNode = { type: "column" };           // raíz sintética
    const stack: IRNode[] = [root];
    const cur = () => stack[stack.length - 1];

    // Texto acumulado en el elemento actual
    // parts[i] = texto entre la interpolación i-1 y la i (convención tagged-template)
    let tParts: string[] = [""];
    let tExprs: Array<{ signal: string }> = [];

    const addTextChunk = (s: string) => {
        tParts[tParts.length - 1] += s;
    };

    const addSignalExpr = (sig: Signal<unknown>) => {
        tExprs.push({ signal: regSignal(sig) });
        tParts.push("");
    };

    const resetText = () => { tParts = [""]; tExprs = []; };

    const flushText = () => {
        const hasDyn = tExprs.length > 0;
        const staticText = tParts.join("").trim();
        if (!hasDyn && staticText === "") { resetText(); return; }

        const node: IRNode = { type: "text" };
        if (hasDyn) {
            const parts = tParts.slice();
            while (parts.length < tExprs.length + 1) parts.push("");
            node.text = {
                binding: { kind: "template", parts, expressions: tExprs },
                initial: staticText,
            };
        } else {
            node.text = staticText;
        }
        (cur().children ??= []).push(node);
        resetText();
    };

    // <text>x</text> con hijo text único → hoist a node.text (shape del IR validado)
    const hoistText = (n: IRNode) => {
        if (n.type === "text" && n.children?.length === 1 && n.children[0].type === "text") {
            n.text = n.children[0].text;
            delete n.children;
        }
    };

    // Escáner
    // mode: "text" | "tag"  (en tag se parsea nombre → attrs → '>' o '/>')
    let mode: "text" | "tag" = "text";
    let closing = false;
    let name = "";              // tag name o attr name en curso
    let node: IRNode | null = null;
    let attrName = "";
    let attrState: "none" | "name" | "eq" | "qval" = "none";
    let quote = "";
    let attrLit = "";

    const setAttr = (v: unknown) => {
        const n = node as IRNode;
        if (attrName === "style") {
            // Per-key signals: style=${{ color: sig }} → binding por
            // clave (update-style reactivo parcial — igual que props).
            // `style=${() => ({...})}`: una binding por clave presente en
            // la primera evaluación (el conjunto de claves debe ser estable).
            if (typeof v === "function") {
                const whole = computed(v as () => Record<string, unknown>);
                const out: Record<string, unknown> = {};
                // Igual que pushInterpolated: .value untracked — peek()
                // no evalúa el computed perezoso.
                for (const k of Object.keys(untrack(() => whole.value) ?? {})) {
                    out[k] = { kind: "signal", signal: regSignal(computed(() => (whole.value ?? {})[k])) } satisfies Binding;
                }
                n.style = out as IRNode["style"];
            } else if (v && typeof v === "object" && !isSignal(v)) {
                const out: Record<string, unknown> = {};
                for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
                    out[k] = bindValue(val);
                }
                n.style = out as IRNode["style"];
            } else {
                n.style = v as IRNode["style"];
            }
        } else if (attrName === "id") {
            n.id = String(v);
        } else if (attrName === "dragFx") {
            // ADR-0087 §gestures: marcador estructural del nodo — el
            // reconciler lo registra en uiGestureAdd; nunca es prop.
            n.dragFx = v as IRNode["dragFx"];
        } else if (attrName === "ref") {
            // ADR-0202 — NodeRef es un objeto con signals internas; no
            // debe pasar por bindValue (lo convertiría en binding y el
            // reconciler nunca vería `_bind`).
            (n.props ??= {}).ref = v;
        } else if (attrName.startsWith("@")) {
            // @evento=${fn} → kind "js"; @evento.worklet=${fn|Worklet} →
            // kind "worklet" + class "continuous" forzada (ADR-0025, §6.3.3:
            // solo eventos continuous pueden consumirse en el contexto UI).
            const raw = attrName.slice(1);
            const dot = raw.indexOf(".");
            const ev = dot === -1 ? raw : raw.slice(0, dot);
            const asWorklet = dot !== -1 && raw.slice(dot + 1) === "worklet";
            const hId = regHandler(
                v as (e?: unknown) => void,
                asWorklet ? "worklet" : "js",
            );
            (n.events ??= {})[ev] = {
                handler: hId,
                class: asWorklet
                    ? "continuous"
                    : (EVENT_DEFAULT_CLASS as Record<string, "discrete" | "continuous">)[ev] ?? "discrete",
            };
        } else {
            (n.props ??= {})[attrName] = typeof v === "object" && v !== null &&
                !isSignal(v) && fieldOf(v) === undefined && hasNestedSignal(v)
                ? { kind: "signal", signal: regSignal(computed(() => readNested(v))) } satisfies Binding
                : bindValue(v);
        }
        attrName = ""; attrState = "none";
    };

    // Valor de atributo/estilo → binding si es reactivo (Signal, `() => v`
    // o campo de fila); estático si no.
    const bindValue = (v: unknown): unknown => {
        const field = fieldOf(v);
        if (field !== undefined) return { kind: "signal", signal: field } satisfies Binding;
        if (isSignal(v)) return { kind: "signal", signal: regSignal(v) } satisfies Binding;
        if (typeof v === "function") {
            return { kind: "signal", signal: regSignal(computed(v as () => unknown)) } satisfies Binding;
        }
        return v;
    };

    // ADR-0133: `href` implica enlace — `<a>` en web y, sin `@press`
    // explícito, un press que delega en el navegador de enlaces.
    const finalizeNode = (n: IRNode) => {
        // ADR-0147: `spans` puede llevar href inline — un handler interno
        // compartido despacha por url (web: click delegado del <a>;
        // android: ClickableSpan → callHandlerWithString). Se registra
        // aunque los spans sean binding: el payload viaja por evento.
        if (n.props?.spans !== undefined &&
            handlers["__elur_span_href"] === undefined) {
            handlers["__elur_span_href"] = (e) => linkNavigator?.(String(e));
        }
        const href = n.props?.href;
        if (href === undefined) return;
        if (n.props!.as === undefined) n.props!.as = "a";
        const b = href as { kind?: string; signal?: string };
        const bound = typeof href === "object" && href !== null && b.kind === "signal";
        if (n.events?.press || (bound && !signals[b.signal!])) return;
        const hId = regHandler(() => {
            linkNavigator?.(bound ? String(signals[b.signal!].value ?? "") : String(href));
        });
        (n.events ??= {}).press = { handler: hId, class: "discrete" };
    };

    const commitTag = () => {
        const n = node as IRNode;
        if (closing) {
            // </name>: cierra el tope del stack (nombre ignorado — MVP)
            flushText();
            const closed = stack.pop();
            if (closed && closed !== root) hoistText(closed);
        } else {
            (cur().children ??= []).push(n);
            if (name.endsWith("/")) n.type = name.slice(0, -1) as IRNodeType;
            finalizeNode(n);
            stack.push(n);
        }
        mode = "text"; name = ""; node = null; closing = false;
    };

    const commitSelfClose = () => {
        const n = node as IRNode;
        (cur().children ??= []).push(n);
        finalizeNode(n);
        hoistText(n);
        mode = "text"; name = ""; node = null;
    };

    const mergeResult = (v: UIResult) => {
        Object.assign(signals, v.signals);
        Object.assign(handlers, v.handlers);
        Object.assign(docHandlers, v.document.handlers ?? {});
        if (v.keyFns) Object.assign(keyFns, v.keyFns);
        if (v.factories) Object.assign(factories, v.factories);
    };

    const pushInterpolated = (v: unknown) => {
        const field = fieldOf(v);
        if (field !== undefined) {
            tExprs.push({ signal: field });
            tParts.push("");
        } else if (typeof v === "function") {
            // ADR-0130: la primera evaluación (sin tracking) clasifica la
            // expresión — texto reactivo o región dinámica. peek() NO
            // evalúa un computed perezoso (devuelve el sentinel interno):
            // la lectura untracked de .value fuerza la evaluación.
            const expr = computed(v as () => unknown);
            if (isRegionValue(untrack(() => expr.value))) {
                pushInterpolated(region(expr));
            } else {
                addSignalExpr(expr);
            }
        } else if (isSignal(v)) {
            addSignalExpr(v);
        } else if (isUIResult(v)) {
            // UIResult anidado (layouts: ${children}): splice del root
            // + merge de registries. Los nombres sN/hN/kN son globales
            // → merge seguro, sin colisiones entre pantalla y layout.
            flushText();
            const r = v.document.root;
            if (r.fragment && r.children) (cur().children ??= []).push(...r.children);
            else (cur().children ??= []).push(r);
            mergeResult(v);
        } else if (
            v && typeof v === "object" &&
            typeof (v as IRNode).type === "string"
        ) {
            // Nodo interpolado como hijo (repeat(), fragmentos)
            flushText();
            const child = v as IRNode & { __repeat?: RepeatMeta };
            if (child.__repeat) {
                const meta = child.__repeat;
                child.list!.items = {
                    kind: "signal",
                    signal: regSignal(meta.items),
                };
                if (meta.scrollSig && child.list!.virtual) {
                    child.list!.virtual.scroll = {
                        kind: "signal",
                        signal: regSignal(meta.scrollSig),
                    };
                }
                keyFns[child.list!.keyFn] = meta.keyFn;
                // ADR-0037: la factory viaja en __repeat hasta la
                // interpolación — el IR queda con solo su id.
                // ADR-0054: en template-mode renderItem ya es IRNode —
                // no hay factory que registrar.
                if (meta.factory) {
                    factories[child.list!.renderItem as string] = meta.factory;
                }
                if (meta.template) mergeResult(meta.template);
                delete child.__repeat;
            }
            (cur().children ??= []).push(child);
        } else {
            addTextChunk(String(v ?? ""));
        }
    };

    for (let i = 0; i < strings.length; i++) {
        const s = strings[i];
        for (let j = 0; j < s.length; j++) {
            const ch = s[j];

            if (mode === "text") {
                if (ch === "<") {
                    flushText();
                    mode = "tag"; closing = false; name = "";
                    // ¿'</name>'?
                    if (s[j + 1] === "/") { closing = true; j++; }
                } else {
                    addTextChunk(ch);
                }
                continue;
            }

            // dentro del tag
            if (attrState === "qval") {
                if (ch === quote) { setAttr(attrLit); attrLit = ""; attrState = "none"; }
                else attrLit += ch;
                continue;
            }

            if (closing) {
                // dentro de '</name>': consumir hasta '>'
                if (ch === ">") commitTag();
                continue;
            }

            if (node === null) {
                // parseando nombre del tag
                if (ch === ">") {
                    node = { type: name as IRNodeType };
                    name = "";
                    commitTag();
                } else if (ch === "/" && s[j + 1] === ">") {
                    node = { type: name as IRNodeType };
                    name = "";
                    commitSelfClose();
                    j++;
                } else if (/\s/.test(ch)) {
                    node = { type: name as IRNodeType };
                    name = "";
                } else {
                    name += ch;
                }
                continue;
            }

            // attrs del tag abierto
            if (ch === ">") {
                if (attrState === "name" && attrName) setAttr(true);
                commitTag();
            } else if (ch === "/" && s[j + 1] === ">") {
                if (attrState === "name" && attrName) setAttr(true);
                commitSelfClose();
                j++;
            } else if (attrState === "none") {
                if (/\s/.test(ch)) continue;
                attrName = String(ch);
                attrState = "name";
            } else if (attrState === "name") {
                if (ch === "=") {
                    attrState = "eq";
                } else if (/\s/.test(ch)) {
                    setAttr(true);          // atributo booleano
                } else {
                    attrName += ch;
                }
            } else if (attrState === "eq") {
                if (/\s/.test(ch)) continue;
                if (ch === '"' || ch === "'") { quote = ch; attrState = "qval"; attrLit = ""; }
                // si no es comilla → interpolación (llega como values[i] al fin del part)
            }
        }

        // Interpolación: values[i] ocurre ENTRE strings[i] y strings[i+1]
        if (i < values.length) {
            const v = values[i];
            if (mode === "text") {
                if (Array.isArray(v)) {
                    // ${items.map(...)} — el patrón estándar de composición:
                    // cada elemento se trata como una interpolación individual.
                    for (const el of v) pushInterpolated(el);
                } else {
                    pushInterpolated(v);
                }
            } else if (attrState === "eq") {
                setAttr(v);
            }
            // interpolaciones en otras posiciones (tag name…) → no soportadas en MVP
        }
    }

    if (stack.length !== 1) {
        throw new Error(`[elur-ui] ${stack.length - 1} tag(s) sin cerrar`);
    }

    if (root.children?.length !== 1) root.fragment = true;
    const doc: IRDocument = {
        irVersion: IR_VERSION,
        // Múltiples hijos raíz → la columna sintética ES el root:
        // quedarse con children[0] descartaba silenciosamente los
        // demás (un `${cond ? ui`a b` : ui`c`}` perdía b).
        root: root.children?.length === 1 ? root.children[0] : root,
        handlers: docHandlers,
    };

    return {
        document: doc,
        signals,
        handlers,
        keyFns: Object.keys(keyFns).length > 0 ? keyFns : undefined,
        factories: Object.keys(factories).length > 0 ? factories : undefined,
    };
}

// ── repeat() — directiva keyed-list (A.6.4, ADR-0014) ──────────────
// Uso:
//   <scroll-view>${repeat({ items: tasks, key: t => String(t.id),
//       render: (t) => ui`<row><text>${t.title}</text>
//           <button @press=${() => del(t)}>…</button></row>` })}
//   </scroll-view>
// render se invoca POR ITEM en tiempo de reconcile — cada fila tiene sus
// propios handlers/signals que cierran sobre el item real.

type RepeatMeta = {
    items: Signal<unknown>;
    keyFn: (item: any) => string;
    /** ADR-0037 — closure de renderItem (runtime); en el IR viaja solo
     *  su id — se registra en UIResult.factories al interpolar. */
    factory: ListItemFactory;
    /** ADR-0033 — feed de scroll {y,vh} de lista virtual; se registra
     *  como signal nombrada al interpolar el nodo en ui``. */
    scrollSig?: Signal<{ y: number; vh: number }>;
    /** ADR-0138 — UIResult de la plantilla de fila: sus registries se
     *  mergean en el UIResult que interpola la lista. */
    template?: UIResult;
};

export function repeat<T>(opts: {
    /** ADR-0148 — id de autoría del nodo lista: lo usa el restore de
     *  scroll (el widget host es el scroller en modo `host`). Sin id la
     *  lista no restaura posición — no hay clave estable tras remount. */
    id?: string;
    /** Signal o computed — basta con leer `.value`. */
    items: Signal<T[]> | { readonly value: T[] };
    key: (item: T) => string;
    /** Fila factory — closure por item (poder total JS, path reconciler). */
    render?: (item: T) => UIResult;
    /** ADR-0054/0138 — fila template, excluyente con `render`. Forma
     *  recomendada: `(row) => ui`…${row.campo}…``, invocada UNA vez — cada
     *  `row.campo` es binding al campo del item (texto, props y estilos);
     *  los valores derivados van precalculados en el modelo del item y
     *  los handlers reciben `e.data.key`. También acepta el IRNode
     *  serializable. Requisito del propietario `host` (RecyclerView &c.) —
     *  la factory no es expresable como datos y degrada a `js`. */
    template?: IRNode | ((row: RowRefs) => UIResult);
    /** ADR-0056 — superficie de render del subárbol (default "auto"):
     *  `native` = vistas del SO, `custom` = renderer Skia (sin Skia debe
     *  degradar con diagnóstico, nunca en silencio). SOLO elige quién
     *  pinta — el propietario de la ventana es `materialization`. */
    policy?: "auto" | "native" | "custom";
    /** ADR-0056 — propietario de la ventana de la lista (default "auto"):
     *  `host` = widget de colección del host (RecyclerView…), exige cap
     *  `native-list` + `template` + superficie de views; `js` = ventana +
     *  pool en el reconciler; `auto` = `host` si se puede, si no `js`.
     *  `host` sin requisitos degrada a `js` con warning + motivo. */
    materialization?: "auto" | "host" | "js";
    /** ADR-0031 — pool LRU acotado de filas removidas. */
    poolSize?: number;
    /** ADR-0033 — ventana virtualizada. Sin `scroll` el reconciler
     *  auto-cablea el evento scroll del scroll-view ancestro. */
    virtual?: {
        rowHeight: number;
        overscan?: number;
        scroll?: Signal<{ y: number; vh: number }>;
    };
    /** ADR-0087 §scroll — worklet conducido por el offset del RecyclerView
     *  (parallax, sticky headers): corre en el contexto UI sin despertar
     *  el JsThread. La fn recibe el offset en unidades lógicas. */
    scrollFx?: Worklet;
    /** ADR-0087 §bind — worklet evaluado dentro del onBindViewHolder
     *  nativo: `fn(position, row)` — `row` escribe props compositor del
     *  itemView siendo bindeado (transform por posición, stagger). Solo
     *  con `materialization:"host"`. */
    rowFx?: Worklet;
}): IRNode {
    if (!opts.render && !opts.template) {
        throw new Error("[elur] repeat() requiere `render` (factory) o `template` (IR)");
    }
    let templateResult: UIResult | undefined;
    if (typeof opts.template === "function") {
        templateDepth++;
        try {
            templateResult = opts.template(rowRefs());
        } finally {
            templateDepth--;
        }
    }
    const templateNode = templateResult
        ? templateResult.document.root
        : opts.template as IRNode | undefined;
    const node: IRNode & { __repeat?: RepeatMeta } = {
        type: "list",
        ...(opts.id ? { id: opts.id } : {}),
        ...(opts.policy ? { renderPolicy: opts.policy } : {}),
        list: {
            items: { kind: "signal", signal: "" },   // se rellena al insertar
            keyFn: `k${globalKN++}`,
            // ADR-0037: id serializable — la función vive en
            // __repeat.factory → UIResult.factories al interpolar.
            // ADR-0054: en template-mode el IRNode viaja directo en el IR.
            renderItem: templateNode ?? `f${globalFN++}`,
            poolSize: opts.poolSize,
            materialization: opts.materialization,
            virtual: opts.virtual
                ? { rowHeight: opts.virtual.rowHeight, overscan: opts.virtual.overscan }
                : undefined,
            scrollFx: opts.scrollFx,
            rowFx: opts.rowFx,
        },
    };
    node.__repeat = {
        items: opts.items as Signal<unknown>,
        keyFn: opts.key,
        factory: opts.render as ListItemFactory,
        scrollSig: opts.virtual?.scroll,
        template: templateResult,
    };
    return node;
}
