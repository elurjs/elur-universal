// src/sdui/interop.ts — adaptadores de ecosistema agéntico (ADR-0238 §E1):
// - AG-UI → Elur A2UI v1.0 (`createAguiAdapter`)
// - A2A Agent Card (`buildA2aAgentCard`, `verifyA2aAgentCardSupport`)
// 100 % DOM-free (corre en QuickJS-ng, Hermes, Node, Bun, Cloudflare Workers).

import type { A2uiMessage } from "./a2ui";
import { A2UI_BASIC_CATALOG_V1 } from "./a2ui";

export type AguiEvent =
    | { type: "RUN_STARTED"; threadId?: string; runId?: string }
    | { type: "TEXT_MESSAGE_START"; messageId: string; role?: string }
    | { type: "TEXT_MESSAGE_CONTENT"; messageId: string; delta: string }
    | { type: "TEXT_MESSAGE_END"; messageId: string }
    | { type: "TOOL_CALL_START"; toolCallId: string; toolCallName: string }
    | { type: "TOOL_CALL_ARGS"; toolCallId: string; delta: string }
    | { type: "TOOL_CALL_END"; toolCallId: string }
    | { type: "STATE_SNAPSHOT"; snapshot: Record<string, unknown> }
    | { type: "STATE_DELTA"; delta: Array<{ op: "add" | "replace" | "remove"; path: string; value?: unknown }> }
    | { type: "CUSTOM"; name: string; value?: unknown }
    | { type: "RUN_FINISHED"; threadId?: string; runId?: string }
    | { type: "RUN_ERROR"; message: string; code?: string };

export interface AguiAdapter {
    /** Traduce un evento AG-UI a cero o más mensajes A2UI v1.0 listos para
     *  firma y entrega por SSE/WS. */
    handleEvent(ev: AguiEvent): A2uiMessage[];
    /** Estado lógico actual acumulado por el adaptador. */
    state(): {
        surfaceId: string;
        status: "idle" | "running" | "done" | "error";
        messages: Record<string, string>;
        activeTools: string[];
        customState: Record<string, unknown>;
    };
}

/** Adaptador AG-UI → Elur A2UI v1.0: traduce eventos estándar de frameworks
 *  agénticos (LangGraph, CrewAI, ADK, Mastra, OpenAI Agents, Foundry) en
 *  superficies nativas A2UI v1.0 con parches O(1) (`updateDataModel`). */
export function createAguiAdapter(opts: {
    surfaceId: string;
    title?: string;
    catalogId?: string;
}): AguiAdapter {
    const surfaceId = opts.surfaceId;
    const title = opts.title ?? "Agente IA";
    const catalogId = opts.catalogId ?? A2UI_BASIC_CATALOG_V1;

    let initialized = false;
    let status: "idle" | "running" | "done" | "error" = "idle";
    const textBufs: Record<string, string> = {};
    const toolOrder: string[] = [];
    const customState: Record<string, unknown> = {};

    const ensureSurface = (): A2uiMessage[] => {
        if (initialized) return [];
        initialized = true;
        return [
            {
                version: "1.0",
                createSurface: { surfaceId, catalogId },
            },
            {
                version: "1.0",
                updateComponents: {
                    surfaceId,
                    components: [
                        {
                            id: "root",
                            component: "Column",
                            children: ["agui_title", "agui_status", "agui_body", "agui_tool"],
                        },
                        {
                            id: "agui_title",
                            component: "Text",
                            text: title,
                            variant: "h2",
                        },
                        {
                            id: "agui_status",
                            component: "Text",
                            text: { path: "/status" },
                            variant: "caption",
                        },
                        {
                            id: "agui_body",
                            component: "Text",
                            text: { path: "/latestMessage" },
                        },
                        {
                            id: "agui_tool",
                            component: "Text",
                            text: { path: "/activeTool" },
                            variant: "caption",
                        },
                    ],
                },
            },
            {
                version: "1.0",
                updateDataModel: {
                    surfaceId,
                    path: "/",
                    value: {
                        status: "running",
                        latestMessage: "",
                        activeTool: "",
                    },
                },
            },
        ];
    };

    return {
        handleEvent(ev) {
            const out: A2uiMessage[] = [];
            if (!initialized) {
                const init = ensureSurface();
                for (let i = 0; i < init.length; i++) out.push(init[i]);
            }

            switch (ev.type) {
                case "RUN_STARTED":
                    status = "running";
                    out.push({
                        version: "1.0",
                        updateDataModel: { surfaceId, path: "/status", value: "running" },
                    });
                    break;
                case "TEXT_MESSAGE_START":
                    textBufs[ev.messageId] = "";
                    out.push({
                        version: "1.0",
                        updateDataModel: { surfaceId, path: "/latestMessage", value: "" },
                    });
                    break;
                case "TEXT_MESSAGE_CONTENT":
                    textBufs[ev.messageId] = (textBufs[ev.messageId] ?? "") + ev.delta;
                    out.push({
                        version: "1.0",
                        updateDataModel: {
                            surfaceId,
                            path: "/latestMessage",
                            value: textBufs[ev.messageId],
                        },
                    });
                    break;
                case "TEXT_MESSAGE_END":
                    out.push({
                        version: "1.0",
                        updateDataModel: {
                            surfaceId,
                            path: `/messages/${ev.messageId}`,
                            value: textBufs[ev.messageId] ?? "",
                        },
                    });
                    break;
                case "TOOL_CALL_START":
                    toolOrder.push(ev.toolCallName);
                    out.push({
                        version: "1.0",
                        updateDataModel: {
                            surfaceId,
                            path: "/activeTool",
                            value: `Ejecutando herramienta: ${ev.toolCallName}`,
                        },
                    });
                    break;
                case "TOOL_CALL_END":
                    out.push({
                        version: "1.0",
                        updateDataModel: { surfaceId, path: "/activeTool", value: "" },
                    });
                    break;
                case "STATE_SNAPSHOT":
                    Object.assign(customState, ev.snapshot);
                    out.push({
                        version: "1.0",
                        updateDataModel: { surfaceId, path: "/state", value: ev.snapshot },
                    });
                    break;
                case "STATE_DELTA":
                    for (let i = 0; i < ev.delta.length; i++) {
                        const op = ev.delta[i];
                        const p = op.path.startsWith("/") ? op.path : `/${op.path}`;
                        if (op.op === "remove") {
                            delete customState[p.slice(1)];
                            out.push({
                                version: "1.0",
                                updateDataModel: { surfaceId, path: `/state${p}`, value: null },
                            });
                        } else {
                            customState[p.slice(1)] = op.value;
                            out.push({
                                version: "1.0",
                                updateDataModel: { surfaceId, path: `/state${p}`, value: op.value },
                            });
                        }
                    }
                    break;
                case "CUSTOM":
                    if (ev.name === "elur.a2ui.messages" && Array.isArray(ev.value)) {
                        for (let i = 0; i < ev.value.length; i++) {
                            out.push(ev.value[i] as A2uiMessage);
                        }
                    } else {
                        out.push({
                            version: "1.0",
                            updateDataModel: {
                                surfaceId,
                                path: `/custom/${ev.name}`,
                                value: ev.value ?? null,
                            },
                        });
                    }
                    break;
                case "RUN_FINISHED":
                    status = "done";
                    out.push({
                        version: "1.0",
                        updateDataModel: { surfaceId, path: "/status", value: "done" },
                    });
                    break;
                case "RUN_ERROR":
                    status = "error";
                    out.push({
                        version: "1.0",
                        updateDataModel: {
                            surfaceId,
                            path: "/status",
                            value: `error: ${ev.message}`,
                        },
                    });
                    break;
                default:
                    break;
            }
            return out;
        },
        state() {
            return {
                surfaceId,
                status,
                messages: { ...textBufs },
                activeTools: toolOrder.slice(),
                customState: { ...customState },
            };
        },
    };
}

// ---------------------------------------------------------------------------
// A2A Agent Card (`/.well-known/agent.json`, ADR-0238 §E1)
// ---------------------------------------------------------------------------

export type A2aAgentCard = {
    name: string;
    description: string;
    url: string;
    version: string;
    capabilities: {
        streaming: boolean;
        pushNotifications: boolean;
        stateTransitionHistory: boolean;
        extensions: Array<{ uri: string; description?: string; required?: boolean }>;
    };
    ui: {
        extensions: string[];
        catalogs: string[];
        mcpEndpoint: string;
        aguiEndpoint: string;
    };
    skills: Array<{ id: string; name: string; description: string; tags?: string[] }>;
};

export function buildA2aAgentCard(opts: {
    name: string;
    url: string;
    description?: string;
    version?: string;
    catalogs?: string[];
    skills?: Array<{ id: string; name: string; description: string; tags?: string[] }>;
}): A2aAgentCard {
    const base = opts.url.replace(/\/+$/, "");
    return {
        name: opts.name,
        description: opts.description ?? "Agente nativo Elur Universal con UI verificada criptográficamente (SDUI v2 / A2UI v1.0)",
        url: base,
        version: opts.version ?? "1.0.0",
        capabilities: {
            streaming: true,
            pushNotifications: true,
            stateTransitionHistory: true,
            extensions: [
                {
                    uri: "urn:elur:ui:a2ui:1.0",
                    description: "A2UI v1.0 con firma Ed25519 y hash-chain",
                    required: false,
                },
                {
                    uri: "urn:elur:ui:sdui:2.0",
                    description: "Elur SDUI Envelope v2 con RFC 8785 JCS",
                    required: false,
                },
            ],
        },
        ui: {
            extensions: ["a2ui/1.0", "elur-sdui/2.0"],
            catalogs: opts.catalogs ?? [A2UI_BASIC_CATALOG_V1],
            mcpEndpoint: `${base}/mcp`,
            aguiEndpoint: `${base}/interop/ag-ui`,
        },
        skills: opts.skills ?? [
            {
                id: "render-native-ui",
                name: "Render Native UI",
                description: "Emite y actualiza superficies nativas Web/Android/Linux/Windows vía A2UI v1.0",
                tags: ["a2ui", "sdui", "elur"],
            },
        ],
    };
}

/** Comprueba si una A2A Agent Card anuncia compatibilidad con Elur A2UI/SDUI. */
export function verifyA2aAgentCardSupport(card: unknown): {
    supported: boolean;
    extensions: string[];
} {
    if (!card || typeof card !== "object") return { supported: false, extensions: [] };
    const c = card as { ui?: { extensions?: unknown }; capabilities?: { extensions?: Array<{ uri?: string }> } };
    const uiExts = Array.isArray(c.ui?.extensions)
        ? c.ui!.extensions.filter((x): x is string => typeof x === "string")
        : [];
    const capUris = Array.isArray(c.capabilities?.extensions)
        ? c.capabilities!.extensions.map((e) => e?.uri ?? "").filter(Boolean)
        : [];
    const hasA2ui = uiExts.includes("a2ui/1.0") || capUris.includes("urn:elur:ui:a2ui:1.0");
    const hasSdui = uiExts.includes("elur-sdui/2.0") || capUris.includes("urn:elur:ui:sdui:2.0");
    return {
        supported: hasA2ui || hasSdui,
        extensions: [...uiExts],
    };
}
