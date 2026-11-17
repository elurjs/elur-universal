// ADR-0207 — superficie A2UI viva: updateDataModel parchea signals sin
// remount; updateComponents/deleteSurface re-montan/destruyen; con
// sendDataModel el agente recibe dataModel sincronizado.

import { describe, it, expect } from "vitest";
import {
    a2uiActions, createA2uiRenderer, mountA2uiSurface,
} from "../../src/sdui";
import type { MountedSdui } from "../../src/sdui/envelope";
import { createReconciler } from "../../src/reconciler/reconciler";
import type { DisplayOp } from "../../src/transport/format";

const CAT = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

function findNode(
    n: Record<string, unknown> | null | undefined,
    pred: (n: Record<string, unknown>) => boolean,
): Record<string, unknown> | null {
    if (n === null || n === undefined || typeof n !== "object") return null;
    if (pred(n)) return n;
    for (const c of (n.children as Array<Record<string, unknown>>) ?? []) {
        const hit = findNode(c, pred);
        if (hit) return hit;
    }
    return null;
}

function surface(surfaceId: string, sendDataModel = false): unknown {
    return {
        version: "v0.9",
        createSurface: {
            surfaceId, catalogId: CAT,
            ...(sendDataModel ? { sendDataModel: true } : {}),
        },
    };
}

function liveComponents(surfaceId: string): unknown {
    return {
        version: "v0.9",
        updateComponents: {
            surfaceId,
            components: [
                { id: "root", component: "Column", children: ["name", "note"] },
                { id: "name", component: "Text", text: { path: "/user/name" } },
                { id: "note", component: "Text", text: "estable" },
            ],
        },
    };
}

function formComponents(surfaceId: string): unknown {
    return {
        version: "v0.9",
        updateComponents: {
            surfaceId,
            components: [
                { id: "root", component: "Column", children: ["tf", "cb", "btn"] },
                {
                    id: "tf", component: "TextField",
                    label: "Nombre", value: { path: "/form/name" },
                },
                {
                    id: "cb", component: "CheckBox",
                    label: "Acepto", value: { path: "/form/ok" },
                },
                {
                    id: "btn", component: "Button", child: "lbl",
                    action: { event: { name: "submit" } },
                },
                { id: "lbl", component: "Text", text: "Enviar" },
            ],
        },
    };
}

describe("mountA2uiSurface (ADR-0207)", () => {
    it("updateDataModel parchea signals sin remount; estructura re-monta", () => {
        const r = createA2uiRenderer();
        const mounts: MountedSdui[] = [];
        let destroyed = 0;
        const s = mountA2uiSurface(r, "live", {
            mount: (m) => {
                mounts.push(m);
                return { destroy: () => { destroyed++; } };
            },
            warn: () => { },
        });

        s.apply(surface("live"));
        s.apply(liveComponents("live"));
        s.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "live", path: "/user",
                value: { name: "Ada" },
            },
        });
        expect(mounts.length).toBe(1);
        expect(mounts[0].signals["user.name"].value).toBe("Ada");

        // Dato: O(1), sin tocar el árbol.
        s.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "live", path: "/user/name", value: "Grace",
            },
        });
        expect(mounts.length).toBe(1);
        expect(destroyed).toBe(0);
        expect(mounts[0].signals["user.name"].value).toBe("Grace");

        // Borrar una hoja no deja el valor viejo en la signal.
        s.apply({
            version: "v0.9",
            updateDataModel: { surfaceId: "live", path: "/user/name" },
        });
        expect(mounts[0].signals["user.name"].value).toBeNull();
        expect(mounts.length).toBe(1);

        // Estructura: remount explícito.
        s.apply(liveComponents("live"));
        expect(destroyed).toBe(1);
        expect(mounts.length).toBe(2);

        // deleteSurface destruye el mount y libera la superficie.
        s.apply({ version: "v0.9", deleteSurface: { surfaceId: "live" } });
        expect(destroyed).toBe(2);
        expect(s.mounted()).toBeNull();
        expect(r.surfaces()).toEqual([]);
    });

    it("el update de datos emite ops puntuales, nunca create/delete-node", () => {
        const r = createA2uiRenderer();
        const ops: DisplayOp[] = [];
        let rec: ReturnType<typeof createReconciler> | null = null;
        const s = mountA2uiSurface(r, "ops", {
            mount: (m) => {
                rec = createReconciler({
                    ir: m.document,
                    signals: m.signals,
                    handlers: m.handlers,
                    emit: (op) => ops.push(op),
                });
                return {
                    destroy: () => {
                        rec?.destroy();
                        rec = null;
                    },
                };
            },
            warn: () => { },
        });
        s.apply(surface("ops"));
        s.apply(liveComponents("ops"));
        s.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "ops", path: "/user",
                value: { name: "Ada" },
            },
        });
        expect(rec).not.toBeNull();

        ops.length = 0;
        s.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "ops", path: "/user/name", value: "Grace",
            },
        });
        expect(ops.some((o) => o.op === "create-node")).toBe(false);
        expect(ops.some((o) => o.op === "delete-node")).toBe(false);
        expect(ops.some((o) => o.op === "update-text")).toBe(true);
        expect(ops.filter((o) => o.op === "update-text")).toHaveLength(1);
    });

    it("sendDataModel adjunta el model sincronizado a la acción", () => {
        const r = createA2uiRenderer();
        const actions: Record<string, unknown>[] = [];
        const s = mountA2uiSurface(r, "agent", {
            mount: () => { },
            actions: a2uiActions({
                onAction: (a) => actions.push(a),
            }),
            warn: () => { },
        });
        s.apply(surface("agent", true));
        s.apply(formComponents("agent"));
        s.apply({
            version: "v0.9",
            updateDataModel: {
                surfaceId: "agent", path: "/form",
                value: { name: "Ada", ok: false },
            },
        });
        const m = s.mounted()!;
        expect(s.boundPaths()).toEqual({
            "form.name": "/form/name",
            "form.ok": "/form/ok",
        });

        // Simula la escritura del usuario (TextField + CheckBox).
        m.signals["form.name"].value = "Grace";
        m.signals["form.ok"].value = true;
        const button = findNode(
            m.document.root as unknown as Record<string, unknown>,
            (n) => n.type === "button",
        )!;
        const handler = ((button.events as Record<string, {
            handler: string;
        }>).press).handler;
        m.handlers[handler]({});

        expect(actions).toHaveLength(1);
        expect(actions[0]).toMatchObject({
            name: "submit",
            surface: "agent",
            dataModel: { form: { name: "Grace", ok: true } },
        });
        expect(s.model()).toEqual({ form: { name: "Grace", ok: true } });
    });

    it("expone los diagnósticos de traducción del renderer", () => {
        const r = createA2uiRenderer();
        const s = mountA2uiSurface(r, "diag", {
            mount: () => { },
            warn: () => { },
        });
        s.apply(surface("diag"));
        s.apply({
            version: "v0.9",
            updateComponents: {
                surfaceId: "diag",
                components: [
                    { id: "root", component: "Column", children: ["h"] },
                    { id: "h", component: "Hologram" },
                ],
            },
        });
        expect(s.diagnostics().some((d) =>
            d.rule === "sdui.a2ui.component")).toBe(true);
    });

    it("sin sendDataModel no se adjunta dataModel", () => {
        const r = createA2uiRenderer();
        const actions: Record<string, unknown>[] = [];
        const s = mountA2uiSurface(r, "plain", {
            mount: () => { },
            actions: a2uiActions({
                onAction: (a) => actions.push(a),
            }),
            warn: () => { },
        });
        s.apply(surface("plain", false));
        s.apply(formComponents("plain"));
        const m = s.mounted()!;
        m.signals["form.name"].value = "Ada";
        const button = findNode(
            m.document.root as unknown as Record<string, unknown>,
            (n) => n.type === "button",
        )!;
        const handler = ((button.events as Record<string, {
            handler: string;
        }>).press).handler;
        m.handlers[handler]({});
        expect(actions[0]).not.toHaveProperty("dataModel");
    });
});
