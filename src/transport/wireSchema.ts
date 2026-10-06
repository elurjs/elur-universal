// Display List wire schema — ADR-0119.
// Tabla canónica del vocabulario wire: es la única fuente de la
// correspondencia op→opcode→layout de payload. Los consumidores se
// derivan mecánicamente de aquí:
//   - `encodeOp` de format.ts la interpreta en runtime (encoder TS de
//     referencia, DOM-free).
//   - `cli/gen-wire-codec.mjs` la compila a `dlOps.inc` (emit compartido
//     de los encoders qjs/jsi sobre la abstracción Obj) y a
//     `DlOpsDecode.kt` (readOp del decoder JVM/on-device).
// `batch-update` no está: es un contenedor JS-side que se expande a sus
// hojas antes del wire — nunca viaja como opcode.
// Cambios de tabla = cambio de wire: ADR + bump DL_ABI_VERSION.

export type WireNumT = "u8" | "u16" | "i32" | "f32" | "f64";
export type WireStrT = "str16" | "str32";

/**
 * Kinds de campo del payload. Los json* distinguen la guarda del
 * encoder (qué bytes salen cuando el campo falta o no es del tipo
 * esperado) y la forma del decoder Kotlin (objeto/array/opcional).
 */
export type WireField =
    | { k: "num"; n: string; t: WireNumT }
    | { k: "str"; n: string; t: WireStrT }
    | { k: "entries"; n: string; sem: boolean }
    | { k: "enum8"; n: string; on: string }
    | { k: "bool8"; n: string }
    // obj: stringify incondicional; objOrEmpty: objeto?→json sino "";
    // arr: idem array; arrOrEmpty: array?→json sino "";
    // arrDefault: stringify(v ?? []) — "[]" mínimo garantizado.
    | { k: "json"; n: string; shape: "obj" | "objOrEmpty" | "arr" | "arrOrEmpty" | "arrDefault" }
    // u8 flag (1 si el prop es string) · str32 payload — attach-event.
    | { k: "optStr32"; n: string }
    // TransitionSpec.kind → u8 (system=0, none=1, custom=2).
    | { k: "transition" }
    // ADR-0032: u16 depth · u8 navV · u8 n · str16 stack[n].
    | { k: "navState" };

export interface WireOpDef {
    code: number;
    name: string;
    fields: readonly WireField[];
}

const i32 = (n: string): WireField => ({ k: "num", n, t: "i32" });
const f32 = (n: string): WireField => ({ k: "num", n, t: "f32" });
const f64 = (n: string): WireField => ({ k: "num", n, t: "f64" });
const str16 = (n: string): WireField => ({ k: "str", n, t: "str16" });
const str32 = (n: string): WireField => ({ k: "str", n, t: "str32" });

const ID = i32("id");

/** Los 24 opcodes del ABI v10 — espejo de los payloads de format.ts. */
export const WIRE_OPS: readonly WireOpDef[] = [
    { code: 1, name: "create-node", fields: [ID, str16("type")] },
    { code: 2, name: "update-text", fields: [ID, str32("value")] },
    { code: 3, name: "update-style", fields: [ID, { k: "entries", n: "style", sem: false }] },
    { code: 4, name: "update-props", fields: [ID, { k: "json", n: "changedProps", shape: "obj" }] },
    {
        code: 5, name: "insert-child",
        fields: [i32("parentId"), i32("childId"), i32("index")],
    },
    { code: 6, name: "remove-child", fields: [i32("parentId"), i32("childId")] },
    {
        code: 7, name: "move-child",
        fields: [i32("parentId"), i32("childId"), i32("index")],
    },
    { code: 8, name: "delete-node", fields: [ID] },
    {
        code: 9, name: "attach-event",
        fields: [
            ID, str16("event"), str16("handler"),
            // ADR-0034: clase de entrega (1=continuous, coalescible).
            { k: "enum8", n: "class", on: "continuous" },
            { k: "optStr32", n: "payload" },
        ],
    },
    { code: 10, name: "detach-event", fields: [ID, str16("event")] },
    {
        code: 11, name: "nav-push",
        fields: [str16("shellId"), str16("entryId"), { k: "transition" }, { k: "navState" }],
    },
    {
        code: 12, name: "nav-pop",
        fields: [str16("shellId"), str16("entryId"), { k: "transition" }, { k: "navState" }],
    },
    {
        code: 13, name: "nav-replace",
        fields: [
            str16("shellId"), str16("fromId"), str16("toId"),
            { k: "transition" }, { k: "navState" },
        ],
    },
    {
        code: 14, name: "create-platform-view",
        fields: [
            ID, str16("module"), str16("view"),
            { k: "json", n: "props", shape: "objOrEmpty" },
        ],
    },
    {
        code: 15, name: "update-platform-view-props",
        fields: [ID, { k: "json", n: "changedProps", shape: "obj" }],
    },
    { code: 16, name: "set-platform-view-visible", fields: [ID, { k: "bool8", n: "visible" }] },
    // ADR-0120: x/y/w/h viajan en unidades LÓGICAS (px/density) — el
    // aplicador convierte a px físicos; era px hasta DL_ABI_VERSION 9.
    { code: 17, name: "layout", fields: [ID, f32("x"), f32("y"), f32("w"), f32("h")] },
    {
        code: 18, name: "set-list-template",
        fields: [ID, f64("rowHeight"), { k: "json", n: "template", shape: "obj" }],
    },
    {
        code: 19, name: "set-list-items",
        fields: [ID, { k: "json", n: "items", shape: "arr" }],
    },
    {
        code: 20, name: "list-splice",
        fields: [
            ID, i32("index"), i32("removeCount"),
            { k: "json", n: "items", shape: "arrOrEmpty" },
        ],
    },
    {
        code: 21, name: "list-update",
        fields: [
            ID, str16("key"),
            { k: "json", n: "fields", shape: "obj" },
            { k: "json", n: "removed", shape: "arrDefault" },
        ],
    },
    { code: 22, name: "list-move", fields: [ID, i32("from"), i32("to")] },
    { code: 23, name: "reset-node", fields: [ID] },
    {
        code: 24, name: "update-semantics",
        fields: [ID, { k: "entries", n: "semantics", sem: true }],
    },
];
