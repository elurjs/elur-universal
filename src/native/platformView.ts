// Platform Views por contrato — spec §13 · NATIVE_ABI_VERSION 4
// (ADR-0080).
//
// `<platform-view>` en ui`` sigue emitiendo el nodo ad-hoc; esta
// factoría es el camino **contratado**: valida `view`, props y eventos
// contra `def.platformViews` del módulo negociado y produce un
// fragmento UIResult mergeable en ui`` (los handlers comparten el
// registro global `h<N>` de registerUiHandler).
//
// Semántica fija:
//   - entry handle → validación fail-loud: vista/prop/evento no
//     declarados = unknown_command ANTES de emitir nada.
//   - entry sentinel (unavailable) → nodo emitido sin validar: el host
//     rinde placeholder (§15 — un placeholder NO acredita la función
//     nativa); la app decidió montarlo igual.
//   - la clase del evento viaja en el EventBinding (attach-event la
//     lleva en la op — §11.3 aplicado a vistas de instancia).
//
// DOM-free: produce IRNode/UIResult puros — válido en QuickJS/Hermes.

import type { EventBinding, HandlerDescriptor, IRNode } from "../ir/schema";
import { IR_VERSION } from "../ir/schema";
import { registerUiHandler, type UIResult } from "../ir/ui";
import { moduleError } from "./module";
import type { ModuleEntry } from "./module";

export type PlatformViewInit = {
    /** Props declaradas en `platformViews.<view>.props` — con def
     *  presente, una key fuera del spec lanza (fail-loud). */
    props?: Record<string, unknown>;
    /** Eventos declarados en `platformViews.<view>.events` — la clase
     *  discrete/continuous la fija el spec, no la app. */
    events?: Record<string, (e?: unknown) => void>;
    /** Campos de nodo (style/id) — pasan intactos al IRNode. */
    style?: IRNode["style"];
    id?: string;
};

export function platformView(
    entry: ModuleEntry, view: string, init?: PlatformViewInit,
): UIResult {
    const handlers: Record<string, (e?: unknown) => void> = {};
    const docHandlers: Record<string, HandlerDescriptor> = {};
    const events: Record<string, EventBinding> = {};

    const node: IRNode = { type: "platform-view" };
    node.view = view;

    if ("status" in entry) {
        // Sentinel (§8.3.3): sin def no hay qué validar — el nodo sale
        // con el nombre y el host decide el placeholder.
        node.module = entry.name;
    } else {
        const def = entry.def;
        node.module = def.name;
        const decl = def.platformViews && def.platformViews[view];
        if (!decl) {
            throw moduleError(
                "unknown_command",
                "[native] " + def.name + ".platformViews." + view + " no declarado");
        }
        if (init?.props) {
            if (!decl.props) {
                throw moduleError(
                    "unknown_command",
                    "[native] " + def.name + "." + view + " no declara props");
            }
            for (const k in init.props) {
                if (!(k in decl.props)) {
                    throw moduleError(
                        "unknown_command",
                        "[native] " + def.name + "." + view + ".props." + k +
                        " fuera del spec");
                }
            }
        }
        const evs = init?.events;
        for (const ev in evs) {
            const evDecl = decl.events && decl.events[ev];
            if (!evDecl) {
                throw moduleError(
                    "unknown_command",
                    "[native] " + def.name + "." + view + "." + ev +
                    " no declarado en platformViews.events");
            }
            const r = registerUiHandler(evs[ev]);
            handlers[r.name] = r.fn;
            docHandlers[r.name] = r.descriptor;
            events[ev] = { handler: r.name, class: evDecl.class };
        }
    }

    if (init?.props) node.props = { ...init.props };
    if (init?.style) node.style = init.style;
    if (init?.id) node.id = init.id;
    if (Object.keys(events).length) node.events = events;

    return {
        document: {
            irVersion: IR_VERSION,
            root: node,
            handlers: Object.keys(docHandlers).length ? docHandlers : undefined,
        },
        signals: {},
        handlers,
    };
}
