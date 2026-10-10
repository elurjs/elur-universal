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
// ADR-0145 (guard-rail de vocabulario): toda op declara `adr` + `scope`.
// `scope:"component"` = op ligada a un tipo de nodo (hoy solo la lista
// nativa, ops 18–23) — exige `justification` nombrando el canal genérico
// descartado (update-props / platform-view / update-semantics /
// delegados layout). La admisión de una op nueva se evalúa en
// gen-wire-codec.mjs y en test-wire-schema.test.ts.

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
    // u8 kind (system=0, none=1, custom=2) · ABI v11 (ADR-0165): en
    // custom sigue str32 JSON del spec resuelto ({name,duration?,def?}).
    | { k: "transition" }
    // ADR-0032: u16 depth · u8 navV · u8 n · str16 stack[n].
    | { k: "navState" };

/**
 * ADR-0145 — metadata de admisión del vocabulario wire. No viaja por el
 * wire (no cambia el ABI): es el registro enforceable de por qué existe
 * cada op. `adr` referencia el ADR que la introdujo (formato "ADR-NNNN";
 * el checker verifica que `docs/adr/NNNN-*.md` existe). `scope`:
 * - "core": op estructural/parametrizable — sirve a cualquier nodo.
 * - "component": op dedicada a un componente concreto (la lista nativa).
 *   Exige `justification`: qué canal genérico se descartó y por qué.
 *   El set de nombres component-scoped está cerrado (COMPONENT_OPS en
 *   gen-wire-codec.mjs / test-wire-schema.test.ts) — añadir uno sin ADR
 *   que lo justifique rompe el codegen y el test.
 */
export interface WireOpDef {
    code: number;
    name: string;
    fields: readonly WireField[];
    adr: string;
    scope: "core" | "component";
    justification?: string;
}

const i32 = (n: string): WireField => ({ k: "num", n, t: "i32" });
const f32 = (n: string): WireField => ({ k: "num", n, t: "f32" });
const f64 = (n: string): WireField => ({ k: "num", n, t: "f64" });
const str16 = (n: string): WireField => ({ k: "str", n, t: "str16" });
const str32 = (n: string): WireField => ({ k: "str", n, t: "str32" });

const ID = i32("id");

/** ADR-0145: justificación compartida de las ops de la lista nativa —
 *  el adapter del host (RecyclerView) exige granularidad por ítem que
 *  `update-props` (config por nodo) y `platform-view` (vista opaca de
 *  módulo) no pueden expresar: attach de plantilla, splice/move/update
 *  por ítem y reset de holder reciclado son operaciones estructurales
 *  de la ventana, no configuración. */
const LIST_JUSTIFICATION =
    "granularidad por ítem exigida por el adapter host — " +
    "update-props/platform-view no expresan ops estructurales de ítem";

/** Los 24 opcodes del ABI v11 — espejo de los payloads de format.ts. */
export const WIRE_OPS: readonly WireOpDef[] = [
    { code: 1, name: "create-node", fields: [ID, str16("type")], adr: "ADR-0002", scope: "core" },
    { code: 2, name: "update-text", fields: [ID, str32("value")], adr: "ADR-0002", scope: "core" },
    { code: 3, name: "update-style", fields: [ID, { k: "entries", n: "style", sem: false }], adr: "ADR-0050", scope: "core" },
    { code: 4, name: "update-props", fields: [ID, { k: "json", n: "changedProps", shape: "obj" }], adr: "ADR-0002", scope: "core" },
    {
        code: 5, name: "insert-child",
        fields: [i32("parentId"), i32("childId"), i32("index")],
        adr: "ADR-0002", scope: "core",
    },
    { code: 6, name: "remove-child", fields: [i32("parentId"), i32("childId")], adr: "ADR-0002", scope: "core" },
    {
        code: 7, name: "move-child",
        fields: [i32("parentId"), i32("childId"), i32("index")],
        adr: "ADR-0006", scope: "core",
    },
    { code: 8, name: "delete-node", fields: [ID], adr: "ADR-0002", scope: "core" },
    {
        code: 9, name: "attach-event",
        fields: [
            ID, str16("event"), str16("handler"),
            // ADR-0034: clase de entrega (1=continuous, coalescible).
            { k: "enum8", n: "class", on: "continuous" },
            { k: "optStr32", n: "payload" },
        ],
        adr: "ADR-0034", scope: "core",
    },
    { code: 10, name: "detach-event", fields: [ID, str16("event")], adr: "ADR-0034", scope: "core" },
    {
        code: 11, name: "nav-push",
        fields: [str16("shellId"), str16("entryId"), { k: "transition" }, { k: "navState" }],
        adr: "ADR-0012", scope: "core",
    },
    {
        code: 12, name: "nav-pop",
        fields: [str16("shellId"), str16("entryId"), { k: "transition" }, { k: "navState" }],
        adr: "ADR-0012", scope: "core",
    },
    {
        code: 13, name: "nav-replace",
        fields: [
            str16("shellId"), str16("fromId"), str16("toId"),
            { k: "transition" }, { k: "navState" },
        ],
        adr: "ADR-0012", scope: "core",
    },
    {
        code: 14, name: "create-platform-view",
        fields: [
            ID, str16("module"), str16("view"),
            { k: "json", n: "props", shape: "objOrEmpty" },
        ],
        adr: "ADR-0080", scope: "core",
    },
    {
        code: 15, name: "update-platform-view-props",
        fields: [ID, { k: "json", n: "changedProps", shape: "obj" }],
        adr: "ADR-0080", scope: "core",
    },
    { code: 16, name: "set-platform-view-visible", fields: [ID, { k: "bool8", n: "visible" }], adr: "ADR-0080", scope: "core" },
    // ADR-0120: x/y/w/h viajan en unidades LÓGICAS (px/density) — el
    // aplicador convierte a px físicos; era px hasta DL_ABI_VERSION 9.
    { code: 17, name: "layout", fields: [ID, f32("x"), f32("y"), f32("w"), f32("h")], adr: "ADR-0018", scope: "core" },
    {
        code: 18, name: "set-list-template",
        fields: [ID, f64("rowHeight"), { k: "json", n: "template", shape: "obj" }],
        adr: "ADR-0056", scope: "component", justification: LIST_JUSTIFICATION,
    },
    {
        code: 19, name: "set-list-items",
        fields: [ID, { k: "json", n: "items", shape: "arr" }],
        adr: "ADR-0056", scope: "component", justification: LIST_JUSTIFICATION,
    },
    {
        code: 20, name: "list-splice",
        fields: [
            ID, i32("index"), i32("removeCount"),
            { k: "json", n: "items", shape: "arrOrEmpty" },
        ],
        adr: "ADR-0056", scope: "component", justification: LIST_JUSTIFICATION,
    },
    {
        code: 21, name: "list-update",
        fields: [
            ID, str16("key"),
            { k: "json", n: "fields", shape: "obj" },
            { k: "json", n: "removed", shape: "arrDefault" },
        ],
        adr: "ADR-0060", scope: "component", justification: LIST_JUSTIFICATION,
    },
    { code: 22, name: "list-move", fields: [ID, i32("from"), i32("to")], adr: "ADR-0056", scope: "component", justification: LIST_JUSTIFICATION },
    {
        code: 23, name: "reset-node", fields: [ID],
        adr: "ADR-0057", scope: "component",
        justification: "reset de estado efímero del holder reciclado — " +
            "el pool estructural (ADR-0031) exige una señal host-side que " +
            "update-props no puede atomicizar con el rebind del ítem",
    },
    {
        code: 24, name: "update-semantics",
        fields: [ID, { k: "entries", n: "semantics", sem: true }],
        adr: "ADR-0108", scope: "core",
    },
];
