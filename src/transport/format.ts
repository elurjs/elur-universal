// ─────────────────────────────────────────────────────────────────────
// Display List — transporte binario · ABI CONGELADO v1
// Spec: documento maestro A.5 + ADR-0008 (binario default, JSON = debug).
// Cambios requieren ADR + bump DL_ABI_VERSION.
// ─────────────────────────────────────────────────────────────────────
//
// Layout del frame (big-endian — decisión congelada: ya validado en PoC;
// el decode es nativo, LE no aporta beneficio medible):
//
//   u8   magic 'E' (0x45)
//   u8   magic 'L' (0x4C)
//   u8   abiVersion  (== DL_ABI_VERSION)
//   u8   flags       (reservado; 0)
//   i32  frame       (número de frame monotónico)
//   i32  opCount
//   ops[opCount]     cada op: u8 opcode + payload
//
// Payloads por opcode:
//   1  create-node    i32 id · u16 len · utf8 type
//   2  update-text    i32 id · i32 len · utf8 value
//   3  update-style   i32 id · i32 len · utf8 json (Style)
//   4  update-props   i32 id · i32 len · utf8 json (changedProps)
//   5  insert-child   i32 parentId · i32 childId · i32 index
//   6  remove-child   i32 parentId · i32 childId        (detach: conserva nodo)
//   7  move-child     i32 parentId · i32 childId · i32 index
//   8  delete-node    i32 id                            (destroy: libera todo)
//   9  attach-event   i32 id · u16 event · u16 handler
//   10 detach-event   i32 id · u16 event
//   11 nav-push       u16 shellId · u16 entryId · u8 transition   (ADR-0012)
//   12 nav-pop        u16 shellId · u16 entryId · u8 transition   (ADR-0012)
//   13 nav-replace    u16 shellId · u16 fromId · u16 toId         (ADR-0012)
//   14 create-platform-view        i32 id · u16 module · u16 view · i32 propsJson
//   15 update-platform-view-props  i32 id · i32 changedPropsJson
//   16 set-platform-view-visible   i32 id · u8 visible (0|1)
//   17 layout         i32 id · f32 x · f32 y · f32 w · f32 h   (reservado:
//                     resultados de Yoga; el path Skia los emite nativo-side)
//
// Notas del ABI v1:
// - style/props viajan como JSON embebido (validado; tabla tipada de props
//   es optimización futura — CESM no necesario a la escala medida, §20).
// - Strings cortos (type, event, handler, shellId, entryId, module, view)
//   usan u16; payloads largos (value, json) usan i32.
// - JS no tiene TextEncoder en QuickJS/Hermes: el encoder JS de referencia
//   usa la ruta utf8 manual; Phase 1 lo sustituye por encoder nativo
//   (C++ u Host Object) — deuda medida P1-ENC, no cambia el ABI.
// ─────────────────────────────────────────────────────────────────────

export const DL_ABI_VERSION = 1;
export const DL_MAGIC_HI = 0x45;   // 'E'
export const DL_MAGIC_LO = 0x4c;   // 'L'
export const DL_HEADER_SIZE = 12;  // 2 magic + 1 abi + 1 flags + i32 frame + i32 count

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
}

// ── Ops (vista TS; el wire es lo de arriba) ──

import type { Style } from "../ir/schema";

export type DisplayOp =
    | { op: "create-node"; id: number; type: string }
    | { op: "update-text"; id: number; value: string }
    | { op: "update-style"; id: number; style: Style }
    | { op: "update-props"; id: number; changedProps: Record<string, unknown> }
    | { op: "insert-child"; parentId: number; childId: number; index: number }
    | { op: "remove-child"; parentId: number; childId: number }
    | { op: "move-child"; parentId: number; childId: number; index: number }
    | { op: "delete-node"; id: number }
    | { op: "attach-event"; id: number; event: string; handler: string }
    | { op: "detach-event"; id: number; event: string }
    | { op: "nav-push"; shellId: string; entryId: string; transition?: TransitionSpec }
    | { op: "nav-pop"; shellId: string; entryId: string; transition?: TransitionSpec }
    | { op: "nav-replace"; shellId: string; fromId: string; toId: string }
    | { op: "create-platform-view"; id: number; module: string; view: string; props?: Record<string, unknown> }
    | { op: "update-platform-view-props"; id: number; changedProps: Record<string, unknown> }
    | { op: "set-platform-view-visible"; id: number; visible: boolean }
    | { op: "layout"; id: number; x: number; y: number; w: number; h: number }
    | { op: "batch-update"; ops: DisplayOp[] };   // contenedor JS-side; no viaja al wire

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

// ─────────────────────────────────────────────────────────────────────
// IdMap: string (IR) → number (Display List) — A.6.3
// ─────────────────────────────────────────────────────────────────────
export type IdMap = Map<string, number>;

export function createIdMap(): IdMap {
    return new Map<string, number>();
}

export function toId(map: IdMap, irId: string): number {
    if (!map.has(irId)) {
        map.set(irId, map.size + 1);
    }
    return map.get(irId) as number;
}
