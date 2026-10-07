// @vitest-environment jsdom
// ADR-0150 — `sticky`: pin de hijos de scroll-view al borde top.
// La prop viaja por update-props (number|boolean — umbral lógico);
// web aplica position:sticky+top, SSR serializa el mismo par, Android
// traslada por tick de scroll en ElurScrollView con clamp al padre.
import { describe, it, expect, afterEach } from "vitest";
import { ui } from "../../src/ir/ui";
import { PROPS_CAPABILITY } from "../../src/ir/schema";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createWebApplier } from "../../src/backends/web";
import { createHtmlApplicator } from "../../src/ssr/html-applicator";
import type { DisplayOp } from "../../src/transport/format";

afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
});

describe("ADR-0150 — reconciler", () => {
    it("la prop sticky viaja por update-props con el valor declarado", () => {
        const res = ui`
            <scroll-view><column sticky=${8}><text>hdr</text></column></scroll-view>`;
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: res.document, signals: res.signals,
            emit: (op) => ops.push(op), handlers: { ...res.handlers },
        });
        const upd = ops.find((o) => o.op === "update-props") as
            { changedProps: Record<string, unknown> } | undefined;
        expect(upd?.changedProps.sticky).toBe(8);
    });

    it("sticky booleano true viaja como true", () => {
        const res = ui`<scroll-view><column sticky=${true}></column></scroll-view>`;
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: res.document, signals: res.signals,
            emit: (op) => ops.push(op), handlers: { ...res.handlers },
        });
        const upd = ops.find((o) => o.op === "update-props") as
            { changedProps: Record<string, unknown> } | undefined;
        expect(upd?.changedProps.sticky).toBe(true);
    });
});

describe("ADR-0150 — backend web (jsdom)", () => {
    const mount = () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const applier = createWebApplier(container, {});
        applier.emit({ op: "create-node", id: 1, type: "scroll-view" });
        applier.emit({ op: "insert-child", parentId: 0, childId: 1, index: 0 });
        applier.emit({ op: "create-node", id: 2, type: "column" });
        applier.emit({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
        return { container, applier };
    };

    it("sticky numérico aplica position:sticky + top en px", () => {
        const { container, applier } = mount();
        applier.emit({
            op: "update-props", id: 2, changedProps: { sticky: 16 },
        });
        applier.flush();
        const el = container.querySelector("[data-elur-id='2']") as HTMLElement;
        expect(el.style.position).toBe("sticky");
        expect(el.style.top).toBe("16px");
        applier.destroy();
    });

    it("sticky true pinea al borde (top 0)", () => {
        const { container, applier } = mount();
        applier.emit({
            op: "update-props", id: 2, changedProps: { sticky: true },
        });
        applier.flush();
        const el = container.querySelector("[data-elur-id='2']") as HTMLElement;
        expect(el.style.position).toBe("sticky");
        expect(el.style.top).toBe("0px");
        applier.destroy();
    });

    it("retirar sticky restaura el position por defecto", () => {
        const { container, applier } = mount();
        applier.emit({
            op: "update-props", id: 2, changedProps: { sticky: 8 },
        });
        applier.emit({
            op: "update-props", id: 2, changedProps: { sticky: false },
        });
        applier.flush();
        const el = container.querySelector("[data-elur-id='2']") as HTMLElement;
        expect(el.style.position).toBe("relative");
        expect(el.style.top).toBe("");
        applier.destroy();
    });
});

describe("ADR-0150 — SSR", () => {
    it("serializa position:sticky;top en el markup", () => {
        const app = createHtmlApplicator();
        app.apply({ op: "create-node", id: 1, type: "shell" });
        app.apply({ op: "create-node", id: 2, type: "scroll-view" });
        app.apply({ op: "insert-child", parentId: 1, childId: 2, index: 0 });
        app.apply({ op: "create-node", id: 3, type: "column" });
        app.apply({ op: "insert-child", parentId: 2, childId: 3, index: 0 });
        app.apply({
            op: "update-props", id: 3, changedProps: { sticky: 4 },
        });
        const html = app.serialize(1);
        expect(html).toContain("position:sticky");
        expect(html).toContain("top:4px");
    });
});

describe("ADR-0150 — contrato", () => {
    it("sticky declarada exact/exact en PROPS_CAPABILITY", () => {
        const cap = (PROPS_CAPABILITY as Record<string, { web?: string; android?: string }>)
            .sticky;
        expect(cap).toBeDefined();
        expect(cap.web).toBe("exact");
        expect(cap.android).toBe("exact");
    });
});
