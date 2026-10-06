// @vitest-environment jsdom
// ADR-0131 — `stateStyle`: variantes visuales por estado de vista.
// Contrato: prop serializable en PROPS_CAPABILITY; solo claves de
// STATE_STYLE_KEYS (un estado nunca re-layout); web materializa una
// hoja gestionada `[data-elur-id]<sel>{…!important}`; el SSR emite las
// MISMAS reglas con el MISMO serializador.
import { describe, it, expect, vi, afterEach } from "vitest";
import {
    PROPS_CAPABILITY,
    STATE_STYLE_KEYS,
    STATE_STYLE_ORDER,
} from "../../src/ir/schema";
import {
    stateStyleDecls,
    stateStyleRules,
} from "../../src/backends/web/base-css";
import { ui } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import { renderIR } from "../../src/backends/web";
import { createHtmlApplicator } from "../../src/ssr/html-applicator";
import type { DisplayOp } from "../../src/transport/format";

afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
});

describe("ADR-0131 — stateStyle: contrato", () => {
    it("declarado en PROPS_CAPABILITY para web+android", () => {
        const cap = (PROPS_CAPABILITY as Record<string, { web?: string; android?: string }>)
            .stateStyle;
        expect(cap).toBeDefined();
        expect(cap.web).not.toBe("no");
        expect(cap.android).not.toBe("no");
    });

    it("STATE_STYLE_KEYS son solo visuales — ninguna de layout", () => {
        for (const k of STATE_STYLE_KEYS) {
            expect([
                "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight",
                "margin", "padding", "flexGrow", "flexBasis", "position",
                "display", "gap",
            ]).not.toContain(k);
        }
    });

    it("orden de prioridad: disabled gana (último en CSS)", () => {
        expect(STATE_STYLE_ORDER[STATE_STYLE_ORDER.length - 1]).toBe("disabled");
        expect(STATE_STYLE_ORDER[0]).toBe("selected");
    });
});

describe("ADR-0131 — serialización", () => {
    it("stateStyleDecls: px a claves con unidad, !important, transform compuesto", () => {
        const decls = stateStyleDecls({
            opacity: 0.5, backgroundColor: "#123",
            borderTopWidth: 2, scaleX: 1.1, translateY: -4,
            width: 999, // fuera del vocabulario — descartada
        });
        expect(decls).toContain("opacity:0.5!important");
        expect(decls).toContain("background-color:#123!important");
        expect(decls).toContain("border-top-width:2px!important");
        expect(decls).toContain("transform:translateY(-4px) scale(1.1, 1)!important");
        expect(decls).not.toContain("width:999");
        expect(decls).not.toMatch(/(^|;)width:/);
    });

    it("stateStyleRules: un selector por estado, hover bajo media", () => {
        const css = stateStyleRules(7, {
            pressed: { opacity: 0.7 },
            hovered: { color: "#fff" },
            selected: { backgroundColor: "#000" },
        });
        expect(css).toContain('[data-elur-id="7"]:active{opacity:0.7!important}');
        expect(css).toContain(
            '@media (hover:hover){[data-elur-id="7"]:hover{color:#fff!important}}');
        expect(css).toContain(
            '[data-elur-id="7"][aria-selected="true"]{background-color:#000!important}');
        // Orden: selected (menor) antes que pressed (mayor)
        expect(css.indexOf("aria-selected")).toBeLessThan(css.indexOf(":active"));
    });
});

describe("ADR-0131 — reconciler", () => {
    it("strictStyles elimina claves de layout dentro de stateStyle con warn", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const { document: doc, signals } = ui`
            <text stateStyle=${{
                pressed: { opacity: 0.5, width: 10 },
            }}>x</text>
        `;
        const ops: DisplayOp[] = [];
        createReconciler({
            ir: doc, signals, emit: (op) => ops.push(op), strictStyles: true,
        });
        const upd = ops.find((o) => o.op === "update-props") as
            { changedProps: Record<string, unknown> } | undefined;
        const spec = upd?.changedProps.stateStyle as
            Record<string, Record<string, unknown>>;
        expect(spec.pressed.opacity).toBe(0.5);
        expect("width" in spec.pressed).toBe(false);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("stateStyle.pressed.width"));
        warn.mockRestore();
    });

    it("sin strictStyles pasa el spec tal cual (best-effort)", () => {
        const { document: doc, signals } = ui`
            <text stateStyle=${{ pressed: { width: 10 } }}>x</text>
        `;
        const ops: DisplayOp[] = [];
        createReconciler({ ir: doc, signals, emit: (op) => ops.push(op) });
        const upd = ops.find((o) => o.op === "update-props") as
            { changedProps: Record<string, unknown> };
        expect((upd.changedProps.stateStyle as { pressed: { width: number } })
            .pressed.width).toBe(10);
    });
});

describe("ADR-0131 — backend web", () => {
    it("materializa la hoja gestionada y la limpia al borrar el nodo", () => {
        const { document: doc, signals } = ui`
            <button stateStyle=${{ pressed: { opacity: 0.6 } }}>ok</button>
        `;
        const container = document.createElement("div");
        document.body.appendChild(container);
        const mounted = renderIR({ ir: doc, signals, container, handlers: {} });
        const sheet = document.head.querySelector("style[data-elur-states]");
        expect(sheet).not.toBeNull();
        expect(sheet!.textContent).toMatch(
            /\[data-elur-id="\d+"\]:active\{opacity:0\.6!important\}/);
        // El host web asigna el data-elur-id del nodo
        const el = container.querySelector("[data-elur-id]") as HTMLElement;
        const id = el.getAttribute("data-elur-id");
        expect(sheet!.textContent).toContain(`[data-elur-id="${id}"]`);

        mounted.unmount();
        expect(document.head.querySelector(
            "style[data-elur-states]")!.textContent).not.toContain(id!);
    });
});

describe("ADR-0131 — SSR emite las mismas reglas", () => {
    it("el aplicador HTML colecciona specs y stateCss() usa el mismo serializador", () => {
        const app = createHtmlApplicator();
        const ops: DisplayOp[] = [
            { op: "create-node", id: 1, type: "shell" },
            { op: "create-node", id: 2, type: "text" },
            { op: "insert-child", parentId: 1, childId: 2, index: 0 },
            {
                op: "update-props", id: 2,
                changedProps: { stateStyle: { selected: { color: "#f00" } } },
            },
        ];
        for (const op of ops) app.apply(op);
        const css = app.stateCss();
        expect(css).toBe(stateStyleRules(2, { selected: { color: "#f00" } }));
        expect(css).toContain('[aria-selected="true"]');
    });
});
