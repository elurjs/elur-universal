// ADR-0107/0128 — perfil L1 aplicado en ambos motores:
//  - reconciler: `flex` shorthand, defaults de raíz de pantalla y de
//    scroll-view, herencia de estilos de texto (ADR-0127)
//  - web: hoja base con las mismas reglas (sin min-size:auto, shell
//    que llena y recorta en X — fix del bug de transición)
//  - DOM-free → los mismos asserts corren en tests/parity (qjs).
import { describe, it, expect, vi } from "vitest";
import { ui } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import { ELUR_BASE_CSS } from "../../src/backends/web/base-css";
import type { DisplayOp } from "../../src/transport/format";

function stylesOf(ops: DisplayOp[]) {
    const out = new Map<number, Record<string, unknown>>();
    for (const o of ops) {
        if (o.op === "update-style") {
            out.set(o.id, { ...out.get(o.id), ...(o as { style: object }).style });
        }
    }
    return out;
}

function render(res: ReturnType<typeof ui>, screenRoot = false) {
    const ops: DisplayOp[] = [];
    const rec = createReconciler({
        ir: res.document, signals: res.signals, emit: (o) => ops.push(o),
        keyFns: res.keyFns, factories: res.factories,
        handlers: res.handlers, screenRoot,
    });
    return { ops, rec };
}

describe("ADR-0127 — flex shorthand", () => {
    it("flex:1 expande a grow/shrink/basis", () => {
        const res = ui`<column style=${{ flex: 1 }}></column>`;
        const { ops } = render(res);
        const st = stylesOf(ops).get(1)!;
        expect(st.flexGrow).toBe(1);
        expect(st.flexShrink).toBe(1);
        expect(st.flexBasis).toBe(0);
        expect(st).not.toHaveProperty("flex");
    });

    it("longhands explícitos ganan al shorthand", () => {
        const res = ui`<column style=${{ flex: 1, flexShrink: 0 }}></column>`;
        const { ops } = render(res);
        const st = stylesOf(ops).get(1)!;
        expect(st.flexGrow).toBe(1);
        expect(st.flexShrink).toBe(0);
    });
});

describe("ADR-0128 — defaults de rol", () => {
    it("raíz de pantalla (screenRoot) llena el shell", () => {
        const res = ui`<column></column>`;
        const { ops } = render(res, true);
        const st = stylesOf(ops).get(1)!;
        expect(st).toMatchObject({
            flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0,
        });
    });

    it("raíz con height explícito solo recibe el clamp (shrink+min 0)", () => {
        const res = ui`<column style=${{ height: 400 }}></column>`;
        const { ops } = render(res, true);
        const st = stylesOf(ops).get(1)!;
        expect(st).toMatchObject({ height: 400, flexShrink: 1, minHeight: 0 });
        expect(st).not.toHaveProperty("flexGrow");
        expect(st).not.toHaveProperty("flexBasis");
    });

    it("scroll-view recibe shrink+minHeight en cualquier posición", () => {
        const res = ui`<column><scroll-view></scroll-view></column>`;
        const { ops } = render(res);
        const scrollId = 2;
        const st = stylesOf(ops).get(scrollId)!;
        expect(st.flexShrink).toBe(1);
        expect(st.minHeight).toBe(0);
    });

    it("sin screenRoot la raíz no recibe defaults", () => {
        const res = ui`<column></column>`;
        const { ops } = render(res);
        expect(stylesOf(ops).has(1)).toBe(false);
    });
});

describe("ADR-0127 — herencia de estilos de texto", () => {
    it("color/fontSize del padre llegan a text descendiente", () => {
        const res = ui`
            <column style=${{ color: "#123", fontSize: 16 }}>
                <text>hola</text>
            </column>
        `;
        const { ops } = render(res);
        const st = stylesOf(ops).get(2)!;
        expect(st.color).toBe("#123");
        expect(st.fontSize).toBe(16);
    });

    it("el estilo propio gana al heredado y el no-texto no hereda", () => {
        const res = ui`
            <column style=${{ color: "#123" }}>
                <text style=${{ color: "#f00" }}>rojo</text>
                <image src="x" />
            </column>
        `;
        const { ops } = render(res);
        expect(stylesOf(ops).get(2)!.color).toBe("#f00");
        // image no porta texto — no recibe la herencia
        expect(stylesOf(ops).get(3)?.color).toBeUndefined();
    });

    it("la herencia cruza niveles intermedios", () => {
        const res = ui`
            <column style=${{ fontSize: 20 }}>
                <row><text>anidado</text></row>
            </column>
        `;
        const { ops } = render(res);
        expect(stylesOf(ops).get(3)!.fontSize).toBe(20);
    });
});

describe("ADR-0128 — hoja base web", () => {
    it("contiene el perfil L1 y el shell que llena/recorta", () => {
        expect(ELUR_BASE_CSS).toContain("flex-shrink:0");
        expect(ELUR_BASE_CSS).toContain("min-width:0");
        expect(ELUR_BASE_CSS).toContain("min-height:0");
        expect(ELUR_BASE_CSS).toContain('data-elur-type="shell"');
        expect(ELUR_BASE_CSS).toContain("overflow-x:clip");
        expect(ELUR_BASE_CSS).toContain("position:relative");
        // reset de widgets del UA
        expect(ELUR_BASE_CSS).toContain("box-sizing:border-box");
        expect(ELUR_BASE_CSS).toContain("font-size:inherit");
        expect(ELUR_BASE_CSS).toContain("appearance:none");
        expect(ELUR_BASE_CSS).toContain("prefers-reduced-motion");
    });
});

describe("§3.16 — avisos strict de layout", () => {
    function warnsOf(res: ReturnType<typeof ui>) {
        const warns: string[] = [];
        const orig = console.warn;
        console.warn = (m: string) => warns.push(String(m));
        try { render(res); } finally { console.warn = orig; }
        return warns;
    }

    it("flexBasis sin flexShrink bajo row+wrap → warn", () => {
        const res = ui`
            <column style=${{ flexDirection: "row", flexWrap: "wrap" }}>
                <column style=${{ flexBasis: 120 }}></column>
            </column>`;
        expect(warnsOf(res).some(w => w.includes("flexBasis") && w.includes("flexShrink"))).toBe(true);
    });

    it("flexBasis con flexShrink → sin warn", () => {
        const res = ui`
            <column style=${{ flexDirection: "row", flexWrap: "wrap" }}>
                <column style=${{ flexBasis: 120, flexShrink: 1 }}></column>
            </column>`;
        expect(warnsOf(res).some(w => w.includes("flexBasis"))).toBe(false);
    });

    it("texto largo en row sin shrink → warn; en column → no", () => {
        const long = "x".repeat(40);
        const row = ui`<row><text>${long}</text></row>`;
        const col = ui`<column><text>${long}</text></column>`;
        expect(warnsOf(row).some(w => w.includes("texto largo"))).toBe(true);
        expect(warnsOf(col).some(w => w.includes("texto largo"))).toBe(false);
    });
});
