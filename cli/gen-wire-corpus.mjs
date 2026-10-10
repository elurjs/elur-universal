#!/usr/bin/env bun
// cli/gen-wire-corpus.mjs — genera tests/wire/corpus.json: el corpus
// común del wire (ADR-0069, U15). Cada caso lleva las ops autoría
// (DisplayOp), el stream hex producido por encodeDisplayList y la lista
// `expected` en forma canónica decodificada (batch-update expandido,
// defaults materializados). Consumidores: DlDecoderTest (JVM, decode →
// compara con expected), test-wire-corpus.test.ts (re-encode → hex
// idéntico — detecta drift encoder/corpus) y enc-parity on-device.
//
// Uso: bun cli/gen-wire-corpus.mjs   (o `bun run gen:wire-corpus`)

import { encodeDisplayList, DL_ABI_VERSION } from "../src/transport/format.ts";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const transitionCode = (t) =>
    !t || t.kind === "system" ? 0 : t.kind === "none" ? 1 : 2;

// Forma canónica decodificada de una hoja — lo que WireOp→JSON produce.
function canonical(op) {
    switch (op.op) {
        case "attach-event":
            return {
                op: op.op, id: op.id, event: op.event, handler: op.handler,
                continuous: op.class === "continuous",
                payload: op.payload ?? null,
            };
        case "nav-push": case "nav-pop":
            return {
                op: op.op, shellId: op.shellId, entryId: op.entryId,
                transition: transitionCode(op.transition),
                depth: op.depth, v: op.v, stack: op.stack,
            };
        case "nav-replace":
            return {
                op: op.op, shellId: op.shellId, fromId: op.fromId, toId: op.toId,
                transition: transitionCode(op.transition),
                depth: op.depth, v: op.v, stack: op.stack,
            };
        case "create-platform-view":
            return {
                op: op.op, id: op.id, module: op.module, view: op.view,
                props: op.props ? JSON.parse(JSON.stringify(op.props)) : null,
            };
        case "update-props":
            return { op: op.op, id: op.id, changedProps: JSON.parse(JSON.stringify(op.changedProps)) };
        case "update-semantics":
            // ADR-0108: entradas tipadas (str/f64/bool/null) — el decode
            // JVM produce Map<String,Any> con Boolean nativo.
            return { op: op.op, id: op.id, semantics: JSON.parse(JSON.stringify(op.semantics)) };
        case "update-platform-view-props":
            return { op: op.op, id: op.id, changedProps: JSON.parse(JSON.stringify(op.changedProps)) };
        case "set-list-template":
            return {
                op: op.op, id: op.id, rowHeight: op.rowHeight,
                template: JSON.parse(JSON.stringify(op.template)),
            };
        case "set-list-items":
            return { op: op.op, id: op.id, items: JSON.parse(JSON.stringify(op.items)) };
        case "list-splice":
            return {
                op: op.op, id: op.id, index: op.index, removeCount: op.removeCount,
                items: JSON.parse(JSON.stringify(op.items ?? [])),
            };
        case "list-update":
            return {
                op: op.op, id: op.id, key: op.key,
                fields: JSON.parse(JSON.stringify(op.fields)),
                removed: op.removed ?? [],
            };
        default:
            return JSON.parse(JSON.stringify(op));
    }
}

// Expande batch-update a sus hojas — espejo de countExpandedOps
// (format.ts): el contenedor no viaja al wire.
function flatten(ops) {
    const out = [];
    for (const op of ops) {
        if (op.op === "batch-update") out.push(...flatten(op.ops));
        else out.push(canonical(op));
    }
    return out;
}

const rowTemplate = {
    type: "row",
    style: { height: { kind: "const", value: 96 }, padding: { kind: "const", value: 12 } },
    children: [
        {
            type: "text",
            style: { fontSize: { kind: "const", value: 15 } },
            props: {
                text: { kind: "signal", signal: "title" },
                textColor: { kind: "signal", signal: "tint" },
            },
            events: { press: { handler: "like", payload: { key: "" } } },
        },
        {
            type: "image",
            props: { src: { kind: "signal", signal: "img" } },
        },
    ],
};

const CASES = [
    {
        name: "structural",
        frame: 7,
        ops: [
            { op: "create-node", id: 1, type: "column" },
            { op: "create-node", id: 2, type: "text" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            { op: "move-child", parentId: 1, childId: 2, index: 3 },
            { op: "remove-child", parentId: 1, childId: 2 },
            { op: "reset-node", id: 2 },
            { op: "delete-node", id: 1 },
        ],
    },
    {
        name: "text-props-unicode",
        frame: 8,
        ops: [
            { op: "update-text", id: 2, value: "Tárea — acción 你好 🚀" },
            {
                op: "update-props", id: 2,
                changedProps: { placeholder: "Escribe…", maxLength: 80, disabled: false },
            },
        ],
    },
    {
        name: "semantics",
        frame: 9,
        ops: [
            {
                op: "update-semantics", id: 3,
                semantics: { label: "Enviar 送信", accessible: true, role: "button", live: "polite" },
            },
            {
                op: "update-semantics", id: 3,
                semantics: { label: null, accessible: false },
            },
        ],
    },
    {
        name: "style-typed",
        frame: 9,
        ops: [
            {
                op: "update-style", id: 1,
                // tag 0 f64 · tag 1 str16 · tag 2 null (retira clave)
                style: { gap: 12, flexDirection: "row", translateX: null, opacity: 0.5 },
            },
        ],
    },
    {
        name: "events",
        frame: 10,
        ops: [
            { op: "attach-event", id: 2, event: "press", handler: "h:42" },
            { op: "attach-event", id: 3, event: "scroll", handler: "h:7", class: "continuous" },
            { op: "attach-event", id: 4, event: "press", handler: "like", payload: "{\"key\":\"k0\"}" },
            { op: "detach-event", id: 2, event: "press" },
        ],
    },
    {
        name: "nav",
        frame: 11,
        ops: [
            {
                op: "nav-push", shellId: "main", entryId: "e:7",
                transition: { kind: "system" }, depth: 3, v: 1, stack: ["e:5", "e:6", "e:7"],
            },
            {
                op: "nav-pop", shellId: "main", entryId: "e:6",
                transition: { kind: "none" }, depth: 2, v: 1, stack: ["e:5", "e:6"],
            },
            {
                op: "nav-push", shellId: "s", entryId: "e",
                transition: { kind: "custom", name: "slide", duration: 250 },
                depth: 1, v: 1, stack: ["e"],
            },
            {
                // ADR-0165 / ABI v11: custom con def resuelto → str32 JSON.
                op: "nav-pop", shellId: "s", entryId: "e",
                transition: {
                    kind: "custom", name: "zoom",
                    def: {
                        duration: 280, easing: "spring",
                        incoming: { from: { x: "100%", scale: 0.5 }, to: { x: 0, scale: 1 } },
                        outgoing: { from: { opacity: 1 }, to: { opacity: 0.2 } },
                    },
                },
                depth: 1, v: 1, stack: ["e"],
            },
            {
                op: "nav-replace", shellId: "main", fromId: "e:7", toId: "e:8",
                depth: 2, v: 1, stack: ["e:5", "e:8"],
            },
        ],
    },
    {
        name: "platform-views",
        frame: 12,
        ops: [
            {
                op: "create-platform-view", id: 9, module: "web", view: "webview",
                props: { url: "https://x.es", cache: true },
            },
            { op: "create-platform-view", id: 10, module: "m", view: "v" },
            { op: "update-platform-view-props", id: 9, changedProps: { url: "about:blank" } },
            { op: "set-platform-view-visible", id: 9, visible: true },
            { op: "set-platform-view-visible", id: 9, visible: false },
        ],
    },
    {
        name: "layout-f32",
        frame: 13,
        // Valores exactos en f32 (el wire es f32 — comparación sin tolerancia)
        ops: [{ op: "layout", id: 2, x: 1.5, y: -0.25, w: 100.125, h: 0 }],
    },
    {
        name: "native-list",
        frame: 14,
        ops: [
            { op: "set-list-template", id: 5, template: rowTemplate, rowHeight: 96 },
            {
                op: "set-list-items", id: 5,
                items: [
                    { key: "k0", fields: { title: "Café ☕", tint: "#f00", img: "https://x/0.png", likes: 3 } },
                    { key: "k9", fields: { title: "你好 🚀", tint: "#0f0" } },
                ],
            },
            {
                op: "list-splice", id: 5, index: 1, removeCount: 1,
                items: [{ key: "kn", fields: { title: "nuevo — ñ" } }],
            },
            // splice sin items → str32 vacío
            { op: "list-splice", id: 5, index: 0, removeCount: 2 },
            {
                op: "list-update", id: 5, key: "k0",
                fields: { likes: 4 }, removed: ["img"],
            },
            // removed ausente → str32 "[]"
            { op: "list-update", id: 5, key: "k9", fields: { likes: 1 } },
            { op: "list-move", id: 5, from: 0, to: 2 },
        ],
    },
    {
        name: "batch-nested",
        frame: 15,
        // U15: opCount cuenta hojas recursivamente — el batch anidado
        // desalineaba el stream cuando contaba 1 (bug countOps nativo).
        ops: [
            {
                op: "batch-update",
                ops: [
                    { op: "create-node", id: 20, type: "row" },
                    {
                        op: "batch-update",
                        ops: [
                            { op: "create-node", id: 21, type: "text" },
                            { op: "update-text", id: 21, value: "anidado" },
                        ],
                    },
                    { op: "insert-child", parentId: 20, childId: 21, index: 0 },
                ],
            },
            { op: "delete-node", id: 99 },
        ],
    },
    {
        name: "batch-empty",
        frame: 16,
        // Un batch sin hojas aporta 0 al opCount.
        ops: [
            { op: "create-node", id: 30, type: "row" },
            { op: "batch-update", ops: [] },
            { op: "batch-update", ops: [{ op: "batch-update", ops: [] }] },
        ],
    },
    {
        name: "sticky",
        frame: 17,
        // ADR-0150: `sticky` viaja por update-props (bool = umbral 0,
        // number = umbral lógico, null = retira). Es visual post-layout —
        // el corpus wire solo certifica el transporte, la geometría la
        // cubre el oráculo web (tests/layout/corpus-web/sticky.json).
        ops: [
            { op: "create-node", id: 40, type: "scroll-view" },
            { op: "create-node", id: 41, type: "row" },
            { op: "insert-child", parentId: 40, childId: 41, index: 0 },
            { op: "update-props", id: 41, changedProps: { sticky: true } },
            { op: "update-props", id: 41, changedProps: { sticky: 24 } },
            { op: "update-props", id: 41, changedProps: { sticky: null } },
        ],
    },
];

const cases = CASES.map((c) => {
    const hex = Buffer.from(encodeDisplayList({ frame: c.frame, ops: c.ops }))
        .toString("hex");
    return { name: c.name, frame: c.frame, ops: c.ops, expected: flatten(c.ops), hex };
});

const corpus = {
    abi: DL_ABI_VERSION,
    generated: "gen-wire-corpus.mjs — no editar a mano",
    cases,
};

const out = join(root, "tests", "wire", "corpus.json");
writeFileSync(out, JSON.stringify(corpus, null, 2) + "\n");
console.log(`corpus: ${cases.length} casos → ${out}`);
