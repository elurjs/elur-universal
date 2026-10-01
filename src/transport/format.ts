// Display List — transporte binario · ABI CONGELADO v1
// Spec: documento maestro A.5 + ADR-0008 (binario default, JSON = debug).
// Cambios requieren ADR + bump DL_ABI_VERSION.
//
// Layout del frame (big-endian — ABI v2, ADR-0015):
//
//   u8   magic 'E' (0x45)
//   u8   magic 'L' (0x4C)
//   u8   abiVersion  (== DL_ABI_VERSION — el decoder rechaza mismatch)
//   u8   flags       (reservado; 0)
//   i32  frame       (número de frame monotónico)
//   i32  opCount
//   ops[opCount]     cada op: u8 opcode + payload
//
// v1 (8B, sin magic) quedó reemplazada: el header versionado protege
// contra corrupción silenciosa y version-skew en escenarios OTA.
//
// Payloads por opcode:
//   1  create-node    i32 id · u16 len · utf8 type
//   2  update-text    i32 id · i32 len · utf8 value
//   3  update-style   i32 id · i32 count · entry[count]     (ABI v5, ADR-0050)
//                     entry = str16 key · u8 tag · payload:
//                       tag 0 → f64 (big-endian)   tag 1 → str16
//                       tag 2 → null (retira la clave — transforms)
//   4  update-props   i32 id · i32 len · utf8 json (changedProps)
//   5  insert-child   i32 parentId · i32 childId · i32 index
//   6  remove-child   i32 parentId · i32 childId        (detach: conserva nodo)
//   7  move-child     i32 parentId · i32 childId · i32 index
//   8  delete-node    i32 id                            (destroy: libera todo)
//   9  attach-event   i32 id · u16 event · u16 handler
//                     · u8 class (0=discrete, 1=continuous)          (ADR-0034)
//   10 detach-event   i32 id · u16 event
//   11 nav-push       str16 shellId · str16 entryId · u8 transition
//                     · u16 depth · u8 navV · u8 n · str16 stack[n]  (ADR-0032)
//   12 nav-pop        idem nav-push                                (ADR-0032)
//   13 nav-replace    str16 shellId · str16 fromId · str16 toId · u8 transition
//                     · u16 depth · u8 navV · u8 n · str16 stack[n]  (ADR-0032)
//     Las ops nav-* llevan el estado post-commit del shell de forma
//     autoritativa: depth = profundidad del stack, navV = NAV_STATE_VERSION
//     del emisor, stack = ids de entry ordenados (base→top). El host no
//     infiere la profundidad contando animaciones (ADR-0012 la derivaba
//     por deltas y derivaba en tab-switch/deep link frío).
//   14 create-platform-view        i32 id · u16 module · u16 view · i32 propsJson
//   15 update-platform-view-props  i32 id · i32 changedPropsJson
//   16 set-platform-view-visible   i32 id · u8 visible (0|1)
//   17 layout         i32 id · f32 x · f32 y · f32 w · f32 h   (reservado:
//                     resultados de Yoga; el path Skia los emite nativo-side)
//   18 set-list-template  i32 id · f64 rowHeight · str32 templateJson (ABI v6, ADR-0054)
//   19 set-list-items    i32 id · str32 itemsJson                    (ABI v6, ADR-0054)
//   20 list-splice       i32 id · i32 index · i32 removeCount · str32 itemsJson (ABI v6)
//   21 list-update       i32 id · str16 key · str32 fieldsJson · str32 removedJson (ABI v8, ADR-0060)
//   22 list-move         i32 id · i32 from · i32 to                  (ABI v6, ADR-0054)
//   23 reset-node     i32 id                            (ABI v7, ADR-0057)
//                     Limpia el estado EFÍMERO de la view — foco,
//                     selección, checked no declarado, scroll interno,
//                     pressed/ripple y animaciones en vuelo. Se emite por
//                     cada nodo de una fila reciclada antes de re-emitir
//                     sus bindings: el estado es por item, no por holder
//                     (U03). No toca props/styles/eventos declarados —
//                     los re-emitidos los sobrescriben a continuación.
//   24 update-semantics  i32 id · i32 count · entry[count]  (ABI v9, ADR-0108)
//                     entry = str16 key · u8 tag · payload — mismo esquema
//                     tipado que update-style + tag 3 → u8 bool.
//                     Vocabulario: src/ir/semantics.ts (SEMANTIC_PROPS);
//                     clave null = retirada del árbol semántico.
//
// Notas del ABI:
// - update-style viaja TIPADO desde v5 (ADR-0050): los valores de Style
//   son planos (number|string|null) — un JSON embebido obligaba al host
//   a re-parsear por op en el camino caliente. props/platform-view siguen
//   como JSON: payloads anidados (tabs, draw) no son aplanables sin un
//   mini-formato propio que no se justifica a la escala medida.
// - Strings cortos (type, event, handler, shellId, entryId, module, view)
//   usan u16; payloads largos (value, json) usan i32.
// - JS no tiene TextEncoder en QuickJS/Hermes: el encoder JS de referencia
//   usa la ruta utf8 manual. En Android el camino de producción es el
//   encoder nativo (P1-ENC, ADR-0017: ElurBridge.flushOps/encodeOps) —
//   byte-exacto con esta implementación, verificado en enc-parity.

export const DL_ABI_VERSION = 9;   // ADR-0108: op update-semantics (opcode 24)
export const DL_MAGIC_HI = 0x45;   // 'E'
export const DL_MAGIC_LO = 0x4c;   // 'L'
export const DL_HEADER_SIZE = 12;  // magic(2) + abi(1) + flags(1) + i32 frame + i32 count

export enum OpCode {
    CreateNode = 1,
    UpdateText = 2,
    UpdateStyle = 3,
    UpdateProps = 4,
    InsertChild = 5,
    RemoveChild = 6,                 // detach — conserva nodo y estado (ADR-0002)
    MoveChild = 7,
    DeleteNode = 8,                  // destroy — libera nodo e índices (ADR-0002)
    AttachEvent = 9,
    DetachEvent = 10,
    NavPush = 11,                    // ADR-0012
    NavPop = 12,                     // ADR-0012
    NavReplace = 13,                 // ADR-0012
    CreatePlatformView = 14,
    UpdatePlatformViewProps = 15,
    SetPlatformViewVisible = 16,
    Layout = 17,                   // reservado — Yoga resuelto (path Skia, nativo)
    SetListTemplate = 18,          // ADR-0054: plantilla de fila (nivel item, no view)
    SetListItems = 19,             // ADR-0054: datos [{key, fields}] de la lista nativa
    ListSplice = 20,               // ADR-0054: insert/remove granular por índice
    ListUpdate = 21,               // ADR-0054: refresh de fields de un item por key
    ListMove = 22,                 // ADR-0054: reorden por key (notifyItemMoved)
    ResetNode = 23,                // ADR-0057: reset de estado efímero (rebind pool)
    UpdateSemantics = 24,          // ADR-0108: a11y como op dedicada
}

// Ops (vista TS; el wire es lo de arriba)

import type { Style } from "../ir/schema";

export type DisplayOp =
    | { op: "create-node"; id: number; type: string }
    | { op: "update-text"; id: number; value: string }
    | { op: "update-style"; id: number; style: Style }
    | { op: "update-props"; id: number; changedProps: Record<string, unknown> }
    /** ADR-0108 — props semánticas (a11y) viajan aisladas de
     *  update-props: vocabulario normativo en src/ir/semantics.ts.
     *  `semantics` = { SemanticKey: scalar|null } — null retira la clave. */
    | { op: "update-semantics"; id: number; semantics: Record<string, unknown> }
    | { op: "insert-child"; parentId: number; childId: number; index: number }
    | { op: "remove-child"; parentId: number; childId: number }
    | { op: "move-child"; parentId: number; childId: number; index: number }
    | { op: "delete-node"; id: number }
    | {
        op: "attach-event"; id: number; event: string; handler: string;
        /** ADR-0034: clase de entrega — continuous se coalesca por frame
         *  en el host; discrete garantiza cada invocación. */
        class?: "discrete" | "continuous";
        /** ADR-0054: contexto de la entrega (JSON objeto) mergeado en
         *  `data` del envelope — filas template de lista llevan `{"key"}`
         *  para que el handler compartido identifique el item. */
        payload?: string;
    }
    | { op: "detach-event"; id: number; event: string }
    | {
        op: "nav-push"; shellId: string; entryId: string; transition?: TransitionSpec
        depth: number; v: number; stack: string[]
    }
    | {
        op: "nav-pop"; shellId: string; entryId: string; transition?: TransitionSpec
        depth: number; v: number; stack: string[]
    }
    | {
        op: "nav-replace"; shellId: string; fromId: string; toId: string; transition?: TransitionSpec
        depth: number; v: number; stack: string[]
    }
    | { op: "create-platform-view"; id: number; module: string; view: string; props?: Record<string, unknown> }
    | { op: "update-platform-view-props"; id: number; changedProps: Record<string, unknown> }
    | { op: "set-platform-view-visible"; id: number; visible: boolean }
    | { op: "layout"; id: number; x: number; y: number; w: number; h: number }
    // ADR-0054 — ops de lista nativa (nivel item): el host que declara la
    // cap "native-list" recibe plantilla + datos y posee ventana/recycle/
    // bind; nunca llegan create-node por fila. `fields` es un objeto plano
    // serializable (signals desenvueltos a su valor actual).
    | { op: "set-list-template"; id: number; template: unknown; rowHeight: number }
    | { op: "set-list-items"; id: number; items: NativeListItem[] }
    | { op: "list-splice"; id: number; index: number; removeCount: number; items?: NativeListItem[] }
    /** ADR-0060 (U05) — patch preciso por key: `fields` contiene SOLO los
     *  campos que cambiaron en la transacción (un like no serializa img);
     *  `removed` lista campos retirados del item — el host los elimina del
     *  merge en vez de conservar el valor previo. */
    | { op: "list-update"; id: number; key: string; fields: Record<string, unknown>; removed?: string[] }
    | { op: "list-move"; id: number; from: number; to: number }
    /** ADR-0057 — limpia el estado efímero de una view (foco, selección,
     *  checked no declarado, scroll interno, pressed, animaciones en
     *  vuelo) antes de re-bindear una fila reciclada del pool estructural.
     *  El estado es por item, no por holder. */
    | { op: "reset-node"; id: number }
    | { op: "batch-update"; ops: DisplayOp[] };   // contenedor JS-side; no viaja al wire

/** ADR-0054 — un item de lista nativa: identidad por key + campos que la
 *  plantilla bindea por nombre (`{kind:"signal", signal:"<field>"}`). */
export interface NativeListItem {
    key: string;
    fields: Record<string, unknown>;
}

/** Phase 1: system/none. custom reservado para Capa 6 (ADR-0013, Phase 1.5). */
export type TransitionSpec =
    | { kind: "system" }
    | { kind: "none" }
    | { kind: "custom"; name: string; duration?: number };

export enum TransitionCode { System = 0, None = 1, Custom = 2 }

export interface DisplayList {
    frame: number;
    ops: DisplayOp[];
}

// IdMap: string (IR) → number (Display List) — A.6.3
export type IdMap = Map<string, number>;

export function createIdMap(): IdMap {
    return new Map<string, number>();
}

// CONTRATO R1.4: el id numérico es monotónico por IdMap — nunca se
// reutiliza aunque `map.delete` libere la key del nodo destruido.
// `map.size + 1` reciclaba ids de nodos vivos tras un destroy (F01).
const nextIdByMap = new WeakMap<IdMap, number>();

export function toId(map: IdMap, irId: string): number {
    const existing = map.get(irId);
    if (existing !== undefined) return existing;
    const id = (nextIdByMap.get(map) ?? 0) + 1;
    nextIdByMap.set(map, id);
    map.set(irId, id);
    return id;
}

/**
 * Reserva un id numérico fresco sin key asociada — para nodos sin `id`
 * de autor, cuya key se deriva del propio id (`auto-${id}`).
 */
export function allocId(map: IdMap): number {
    const id = (nextIdByMap.get(map) ?? 0) + 1;
    nextIdByMap.set(map, id);
    return id;
}

// ── Encoder binario (ABI v1) ───────────────────────────────────────
// DOM-free y ES5-safe: utf8 manual (no TextEncoder — no existe en
// QuickJS/Hermes) y escritura big-endian por bytes (sin DataView en
// los paths críticos — arrays de bytes + Uint8Array al final).

/** utf8 encode manual — soporta surrogate pairs. */
function utf8Bytes(s: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) {
            out.push(c);
        } else if (c < 0x800) {
            out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            const c2 = s.charCodeAt(++i);
            const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
            out.push(
                0xf0 | (cp >> 18),
                0x80 | ((cp >> 12) & 63),
                0x80 | ((cp >> 6) & 63),
                0x80 | (cp & 63),
            );
        } else {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        }
    }
    return out;
}

function createWriter() {
    const bytes: number[] = [];
    return {
        bytes,
        u8(v: number) {
            bytes.push(v & 0xff);
        },
        u16(v: number) {
            bytes.push((v >>> 8) & 0xff, v & 0xff);
        },
        i32(v: number) {
            bytes.push(
                (v >>> 24) & 0xff, (v >>> 16) & 0xff,
                (v >>> 8) & 0xff, v & 0xff,
            );
        },
        /** u16 len + utf8 payload */
        str16(s: string) {
            const b = utf8Bytes(s);
            this.u16(b.length);
            for (const byte of b) bytes.push(byte);
        },
        /** i32 len + utf8 payload */
        str32(s: string) {
            const b = utf8Bytes(s);
            this.i32(b.length);
            for (const byte of b) bytes.push(byte);
        },
    };
}

function transitionCode(t?: TransitionSpec): number {
    if (!t || t.kind === "system") return TransitionCode.System;
    if (t.kind === "none") return TransitionCode.None;
    return TransitionCode.Custom;
}

/** Estado post-commit autoritativo de las ops nav-* (ADR-0032). */
function navState(
    w: ReturnType<typeof createWriter>,
    op: { depth: number; v: number; stack: string[] },
) {
    w.u16(op.depth);
    w.u8(op.v);
    w.u8(op.stack.length);
    for (const id of op.stack) w.str16(id);
}

function encodeOp(op: DisplayOp, w: ReturnType<typeof createWriter>) {
    switch (op.op) {
        case "create-node":
            w.u8(OpCode.CreateNode); w.i32(op.id); w.str16(op.type); break;
        case "update-text":
            w.u8(OpCode.UpdateText); w.i32(op.id); w.str32(op.value); break;
        case "update-style": {
            // ABI v5 (ADR-0050): entradas tipadas — sin JSON embebido.
            // tag 0=f64, 1=str16, 2=null (null retira la clave — las
            // transforms la usan para retirar partes, ADR-0038).
            w.u8(OpCode.UpdateStyle); w.i32(op.id);
            const entries = Object.entries(op.style);
            w.i32(entries.length);
            const scratch = new DataView(new ArrayBuffer(8));
            for (const [k, v] of entries) {
                w.str16(k);
                if (v == null) {
                    w.u8(2);
                } else if (typeof v === "number") {
                    w.u8(0);
                    scratch.setFloat64(0, v, false);
                    for (let i = 0; i < 8; i++) w.u8(scratch.getUint8(i));
                } else {
                    w.u8(1); w.str16(String(v));
                }
            }
            break;
        }
        case "update-props":
            w.u8(OpCode.UpdateProps); w.i32(op.id);
            w.str32(JSON.stringify(op.changedProps)); break;
        case "update-semantics": {
            // Entradas tipadas como update-style + tag 3=bool(u8):
            // str16 key · u8 tag · payload (0=f64, 1=str16, 2=null, 3=bool)
            w.u8(OpCode.UpdateSemantics); w.i32(op.id);
            const semEntries = Object.entries(op.semantics);
            w.i32(semEntries.length);
            const semScratch = new DataView(new ArrayBuffer(8));
            for (const [k, v] of semEntries) {
                w.str16(k);
                if (v == null) {
                    w.u8(2);
                } else if (typeof v === "boolean") {
                    w.u8(3); w.u8(v ? 1 : 0);
                } else if (typeof v === "number") {
                    w.u8(0);
                    semScratch.setFloat64(0, v, false);
                    for (let i = 0; i < 8; i++) w.u8(semScratch.getUint8(i));
                } else {
                    w.u8(1); w.str16(String(v));
                }
            }
            break;
        }
        case "insert-child":
            w.u8(OpCode.InsertChild);
            w.i32(op.parentId); w.i32(op.childId); w.i32(op.index); break;
        case "remove-child":
            w.u8(OpCode.RemoveChild); w.i32(op.parentId); w.i32(op.childId); break;
        case "move-child":
            w.u8(OpCode.MoveChild);
            w.i32(op.parentId); w.i32(op.childId); w.i32(op.index); break;
        case "delete-node":
            w.u8(OpCode.DeleteNode); w.i32(op.id); break;
        case "attach-event":
            w.u8(OpCode.AttachEvent); w.i32(op.id);
            w.str16(op.event); w.str16(op.handler);
            w.u8(op.class === "continuous" ? 1 : 0);
            // ABI v6 (ADR-0054): contexto de entrega opcional (JSON objeto).
            w.u8(op.payload !== undefined ? 1 : 0);
            if (op.payload !== undefined) w.str32(op.payload);
            break;
        case "detach-event":
            w.u8(OpCode.DetachEvent); w.i32(op.id); w.str16(op.event); break;
        case "nav-push":
            w.u8(OpCode.NavPush); w.str16(op.shellId); w.str16(op.entryId);
            w.u8(transitionCode(op.transition)); navState(w, op); break;
        case "nav-pop":
            w.u8(OpCode.NavPop); w.str16(op.shellId); w.str16(op.entryId);
            w.u8(transitionCode(op.transition)); navState(w, op); break;
        case "nav-replace":
            w.u8(OpCode.NavReplace); w.str16(op.shellId);
            w.str16(op.fromId); w.str16(op.toId);
            w.u8(transitionCode(op.transition)); navState(w, op); break;
        case "create-platform-view":
            w.u8(OpCode.CreatePlatformView); w.i32(op.id);
            w.str16(op.module); w.str16(op.view);
            w.str32(op.props ? JSON.stringify(op.props) : ""); break;
        case "update-platform-view-props":
            w.u8(OpCode.UpdatePlatformViewProps); w.i32(op.id);
            w.str32(JSON.stringify(op.changedProps)); break;
        case "set-platform-view-visible":
            w.u8(OpCode.SetPlatformViewVisible); w.i32(op.id);
            w.u8(op.visible ? 1 : 0); break;
        case "layout":
            w.u8(OpCode.Layout); w.i32(op.id);
            // f32 big-endian manual via DataView sobre un scratch buffer
            for (const f of [op.x, op.y, op.w, op.h]) {
                const scratch = new DataView(new ArrayBuffer(4));
                scratch.setFloat32(0, f, false);
                for (let i = 0; i < 4; i++) w.u8(scratch.getUint8(i));
            }
            break;
        case "set-list-template": {
            w.u8(OpCode.SetListTemplate); w.i32(op.id);
            // f64 big-endian — mismo patrón que update-style (ABI v5)
            const scratch = new DataView(new ArrayBuffer(8));
            scratch.setFloat64(0, op.rowHeight, false);
            for (let i = 0; i < 8; i++) w.u8(scratch.getUint8(i));
            w.str32(JSON.stringify(op.template)); break;
        }
        case "set-list-items":
            w.u8(OpCode.SetListItems); w.i32(op.id);
            w.str32(JSON.stringify(op.items)); break;
        case "list-splice":
            w.u8(OpCode.ListSplice); w.i32(op.id);
            w.i32(op.index); w.i32(op.removeCount);
            w.str32(op.items ? JSON.stringify(op.items) : ""); break;
        case "list-update":
            w.u8(OpCode.ListUpdate); w.i32(op.id);
            w.str16(op.key); w.str32(JSON.stringify(op.fields));
            w.str32(JSON.stringify(op.removed ?? [])); break;
        case "list-move":
            w.u8(OpCode.ListMove); w.i32(op.id);
            w.i32(op.from); w.i32(op.to); break;
        case "reset-node":
            w.u8(OpCode.ResetNode); w.i32(op.id); break;
        case "batch-update":
            // contenedor JS-side — se expande, no viaja como op al wire
            for (const inner of op.ops) encodeOp(inner, w);
            break;
    }
}

/** Número de ops reales que una op produce al expandirse en el wire. */
function countExpandedOps(op: DisplayOp): number {
    if (op.op !== "batch-update") return 1;
    let n = 0;
    for (const inner of op.ops) n += countExpandedOps(inner);
    return n;
}

/** Encodes un DisplayList al wire ABI v2 (header 12B versionado). */
export function encodeDisplayList(list: DisplayList): ArrayBuffer {
    const w = createWriter();
    w.u8(DL_MAGIC_HI);
    w.u8(DL_MAGIC_LO);
    w.u8(DL_ABI_VERSION);
    w.u8(0);                                    // flags
    w.i32(list.frame);
    // opCount: batch-update se expande — contar ops reales primero.
    // Recursivo: un batch-update anidado ocupa tantas ops como hojas
    // contenga (F12 — contarlo como 1 desalineaba el stream al decodificar).
    let opCount = 0;
    for (const op of list.ops) opCount += countExpandedOps(op);
    w.i32(opCount);
    for (const op of list.ops) encodeOp(op, w);
    return new Uint8Array(w.bytes).buffer;
}

// El envelope de evento es también wire contract host↔JS (ADR-0047) —
// se re-exporta aquí para que el bundle elurTransport lo exponga a los
// motores embebidos junto al resto del ABI.
export { makeEnvelope, parseEnvelope, EVENT_CONTRACT_VERSION } from "../events";
