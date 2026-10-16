// Composition root del consumidor SDUI de referencia (ADR-0184) —
// el ciclo completo sobre el host real, a mano para que cada contrato
// quede visible:
//
//   createEmbeddedHost(sdui=1) → negotiate(módulos auto-declarados por
//   import: http + crypto, ADR-0100) → profile (versions() + digest del
//   manifiesto declarado) → POST {doc,profile} al gateway vía módulo
//   http → verifyEnvelopeSignature vía módulo crypto → mountEnvelope →
//   reconciler → insert-child 0.
//
// El gateway de la demo:
//   bun cli/elur.mjs sdui gateway --dir examples/sdui-demo/docs
// En el emulador el host de la máquina es 10.0.2.2 (cleartext permitido
// por network_security_config). Fallos → documento de error montado,
// nunca una pantalla muda.

import { createEmbeddedHost } from "../../src/backends/native";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { ReconcilerHandle } from "../../src/reconciler/reconciler";
import { createIdMap } from "../../src/transport/format";
import {
    mergeDeclaredModules, resolveModule, type ModuleHandle,
} from "../../src/native/module";
import { manifestFromDefs } from "../../src/sdui/manifest";
import { profileFromRuntime } from "../../src/sdui/profile";
import { SDUI_VERSION } from "../../src/sdui/envelope";
import { fetchServed, materializeServed } from "../../src/sdui/client";
import {
    a2uiActions, createA2uiRenderer,
} from "../../src/sdui/a2ui";
import { mountEnvelope } from "../../src/sdui/envelope";
import { resolveTransitionSpec } from "../../src/sdui/index";
import { HTTP_MODULE, httpTransport } from "../../src/sdui/httpModule";
import { CRYPTO_MODULE, moduleVerifier } from "../../src/sdui/cryptoModule";
import { kvSeqStore } from "../../src/sdui/seqStore";
import { createKvStore } from "@elurjs/kv";
import type { IRDocument } from "../../src/ir/schema";
import type { Signal } from "@elurjs/core/signals";

const GATEWAY = "http://10.0.2.2:8471";
const DOC = "home";

const loading: IRDocument = {
    irVersion: 10,
    root: {
        type: "column",
        style: {
            flex: 1, justifyContent: "center", alignItems: "center",
            backgroundColor: "#0B2239", gap: 8,
        },
        children: [
            {
                type: "text", text: "SDUI",
                style: { color: "#FFFFFF", fontSize: 22, fontWeight: "bold" },
            },
            {
                type: "text", text: "Pidiendo el documento al gateway…",
                style: { color: "#9FD4E8", fontSize: 14 },
            },
        ],
    },
};

function errorDoc(msg: string): IRDocument {
    return {
        irVersion: 10,
        root: {
            type: "column",
            style: {
                flex: 1, justifyContent: "center", alignItems: "center",
                backgroundColor: "#3B0B1E", padding: 24, gap: 8,
            },
            children: [
                {
                    type: "text", text: "SDUI — servicio rechazado",
                    style: {
                        color: "#FFB3C1", fontSize: 20, fontWeight: "bold",
                    },
                },
                { type: "text", text: msg, style: { color: "#FF8FA3", fontSize: 13 } },
            ],
        },
    };
}

// Registry de acciones locales (intent `emit`) — vive en el cliente,
// nunca viaja. `bump` escribe una signal del documento montado.
let liveSignals: Record<string, Signal<unknown>> = {};
const actions: Record<string, (args: Record<string, unknown>) => void> = {
    bump: () => {
        const s = liveSignals["bumps"];
        if (s) s.value = (typeof s.value === "number" ? s.value : 0) + 1;
    },
    // Superficies A2UI: el agente publica `action.event`; el host lo
    // recibe con el contexto ya resuelto (paths → valores del model).
    ...a2uiActions({
        onAction: (a) =>
            console.log("[sdui-demo] a2ui.action → " + JSON.stringify(a)),
        onFunction: (a) =>
            console.log("[sdui-demo] a2ui.function → " + JSON.stringify(a)),
    }),
};

// Registry compartido host↔reconciler (ADR-0002): attach-event emite el
// nombre y dispatchEvent resuelve aquí — los handlers materializados del
// envelope (`mounted.handlers`) se mergean en cada mount.
const registry: Record<string, (e?: unknown) => void> = {};
const host = createEmbeddedHost(registry, { sdui: SDUI_VERSION });
const idMap = createIdMap();
let current: ReconcilerHandle | null = null;
let a2uiRec: ReconcilerHandle | null = null;

// Stream A2UI embebido (JSONL del agente — transport-agnostic por
// spec: aquí viaja en el bundle para la demo). Un surface de agente
// con data model + acción confirmar → a2ui.action al host.
const A2UI_CAT =
    "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
const A2UI_STREAM: unknown[] = [
    {
        version: "v0.9",
        createSurface: { surfaceId: "agente", catalogId: A2UI_CAT },
    },
    {
        version: "v0.9",
        updateComponents: {
            surfaceId: "agente",
            components: [
                { id: "root", component: "Card", child: "col" },
                {
                    id: "col", component: "Column",
                    children: ["hdr", "txt", "btn"],
                },
                {
                    id: "hdr", component: "Text", variant: "h3",
                    text: {
                        call: "formatString",
                        args: { value: "Agente: ${/agente/nombre}" },
                    },
                },
                { id: "txt", component: "Text", text: { path: "/agente/detalle" } },
                {
                    id: "btn", component: "Button", child: "bl",
                    action: {
                        event: {
                            name: "confirmar",
                            context: { cid: { path: "/agente/id" } },
                        },
                    },
                },
                { id: "bl", component: "Text", text: "Confirmar (a2ui)" },
            ],
        },
    },
    {
        version: "v0.9",
        updateDataModel: {
            surfaceId: "agente", path: "/agente",
            value: {
                nombre: "MeteoBot",
                detalle: "Panel servido por stream A2UI v0.9 — el data " +
                    "model es signals y la acción vuelve por emit.",
                id: "a-42",
            },
        },
    },
];

/** Monta la superficie A2UI como segunda raíz del contenedor host. */
function mountA2ui(): void {
    const r = createA2uiRenderer();
    const diags = A2UI_STREAM.flatMap((m) => r.apply(m));
    const env = r.envelope("agente");
    if (!env) {
        console.log("[sdui-demo] a2ui: surface sin root — " +
            JSON.stringify(diags));
        return;
    }
    const mounted = mountEnvelope(env, {
        actions,
        warn: (m) => console.log("[sdui-demo] a2ui warn: " + m),
    });
    const caps = host.versions().caps;
    const rec = createReconciler({
        ir: mounted.document,
        signals: mounted.signals,
        emit: host.emit,
        handlers: registry,
        idMap,
        nativeList: caps.nativeList === true,
    });
    for (const k in mounted.handlers) registry[k] = mounted.handlers[k];
    host.emit({
        op: "insert-child", parentId: 0, childId: rec.rootId, index: 1,
    });
    a2uiRec = rec;
    console.log(`[sdui-demo] a2ui: surface=agente comps=` +
        `${Object.keys(mounted.signals).length} signals ` +
        `diags=${mounted.diagnostics.length + diags.length}`);
}

function mountRoot(doc: IRDocument, signals: Record<string, Signal<unknown>>,
    handlers?: Record<string, (e?: unknown) => void>): void {
    const prev = current;
    if (handlers) for (const k in handlers) registry[k] = handlers[k];
    // Las caps las declara el host (native-list, skia) — nunca por
    // plataforma; el reconciler degrada con aviso si falta.
    const caps = host.versions().caps;
    const rec = createReconciler({
        ir: doc,
        signals,
        emit: host.emit,
        handlers: registry,
        idMap,
        screenRoot: true,
        nativeList: caps.nativeList === true,
        skia: caps.skia === true,
    });
    host.emit({ op: "insert-child", parentId: 0, childId: rec.rootId, index: 0 });
    // Swap de documento: destroy() emite delete-node postorder por cada
    // nodo vivo — un delete de la raíz sola dejaría el subárbol huérfano
    // en el host (mirror Yoga y mapa de Views).
    if (prev) prev.destroy();
    host.flush();
    current = rec;
}

async function boot(): Promise<void> {
    mountRoot(loading, {});
    // Negociación ambient (ADR-0100): los defs auto-declarados por
    // import (http + crypto) entran como optional — ausentes negocian
    // unavailable sin abortar el mount.
    const declared = mergeDeclaredModules();
    let handles: Record<string, ModuleHandle> = {};
    if (declared) {
        const n = await host.modules.negotiate(declared);
        handles = n.handles as Record<string, ModuleHandle>;
    }
    // ADR-0185 §egreso — el transporte solo puede salir al gateway:
    // un doc firmado que intente exfiltrar a otro host rechaza antes
    // de tocar el módulo http (sdui.http.host).
    const transport = httpTransport(resolveModule(HTTP_MODULE), {
        allowHosts: ["10.0.2.2:8471"],
    });
    if (!transport) {
        mountRoot(errorDoc("módulo http no negociado en el host"), {});
        return;
    }
    const defs = [
        ...(declared?.required ?? []), ...(declared?.optional ?? []),
    ];
    const { profile, diagnostics } = profileFromRuntime(host.versions(), {
        manifest: manifestFromDefs(defs),
    });
    if (!profile) {
        mountRoot(errorDoc(
            "perfil no servible: " + JSON.stringify(diagnostics)), {});
        return;
    }
    // ADR-0188 — piso anti-rollback durable: el seq sobrevive al cold
    // start en el kv local. Sin kv negociado la política degrada a
    // piso en sesión (ventana declarada, aviso audible).
    const kvStore = await createKvStore();
    if (!kvStore) {
        console.warn("[sdui-demo] kv no negociado — piso seq solo en " +
            "sesión: un cold start reabre el rollback window");
    }
    // ADR-0185 — política de seguridad del cliente (vive en el
    // composition root, nunca en el wire): firma obligatoria contra
    // el keyring pineado por kid, anti-rollback por seq y mínimo
    // privilegio por firmante para intents y worklets (ADR-0188:
    // clase `worklets` con default-deny).
    const policy = {
        requireSig: true,
        trustedSigners: {
            "demo": "XrZB8lxtUTSwnPXmWKZuxu_s69CwjQztyu0SgiLy95Q",
        },
        seqs: kvStore ? kvSeqStore(kvStore, `sdui.seq.${DOC}:`) : undefined,
        lastSeq: kvStore ? undefined : 0,
        grants: {
            "demo": {
                modules: ["crypto.*", "http.request"],
                emit: ["bump"],
                send: ["flujo"],
                nav: [],
                hosts: ["10.0.2.2:8471"],
                worklets: ["fadeOnScroll"],
            },
        },
    };
    try {
        const res = await fetchServed({
            url: GATEWAY,
            doc: DOC,
            profile,
            transport,
            verify: moduleVerifier(resolveModule(CRYPTO_MODULE)) ??
                undefined,
            policy,
        });
        const mounted = materializeServed(res, {
            invoke: (m, c, a) => handles[m]
                ? handles[m].invoke(c, a)
                : Promise.reject(new Error("módulo ausente: " + m)),
            actions,
        }, undefined, policy);
        liveSignals = mounted.signals;
        mountRoot(mounted.document, mounted.signals, mounted.handlers);
        mountA2ui();
        host.flush();
        // ADR-0165 — doc.transitions se registró en el router al
        // montar; doc.worklets materializó a Worklet y el marcador
        // scrollFx de la lista ya está resuelto (runner según cap
        // uiWorklet del host; sin ella cae al hilo principal).
        const tr = resolveTransitionSpec(
            { kind: "custom", name: "slide" });
        const wk = mounted.document.root.children?.find(
            (n) => n.type === "list")?.list?.scrollFx;
        console.log(`[sdui-demo] servido mode=${res.mode} ` +
            `diags=${mounted.diagnostics.length} ` +
            `transition=${tr?.kind === "custom" && tr.def ? "slide" : "-"}` +
            ` scrollFx=${wk ? "materializado" : "-"}`);
        // Validador condicional: segunda petición con el etag del
        // envelope recibido → 304 notModified (la copia sigue vigente).
        if (res.mode === "live" && res.envelope.etag) {
            const re = await fetchServed({
                url: GATEWAY,
                doc: DOC,
                profile,
                transport,
                etag: res.envelope.etag,
                policy,
            });
            console.log(`[sdui-demo] revalidación etag ` +
                `${res.envelope.etag} → ${re.mode}` +
                (re.mode === "notModified"
                    ? " (304 — copia vigente)" : " (200 — doc nuevo)"));
        }
    } catch (e) {
        const diags = (e as { diagnostics?: unknown }).diagnostics;
        mountRoot(errorDoc(
            (e instanceof Error ? e.message : String(e)) +
            (diags ? "\n" + JSON.stringify(diags).slice(0, 400) : "")), {});
    }
}

void boot();
