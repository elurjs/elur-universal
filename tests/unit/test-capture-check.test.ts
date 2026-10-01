// ADR-0025 §capturas — validación de capturas del worklet (B3): el
// scanner DOM-free exige que todo `X.value` del src esté declarado en
// signals:{} o sea local del cuerpo. Diagnóstico por console.warn.

import { describe, expect, it, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
import { worklet } from "../../src/animations/worklet";
import { validateWorkletSrc } from "../../src/animations/captureCheck";
import { toWorkletSpec } from "../../src/animations/runner";
import type { Worklet } from "../../src/animations/worklet";

describe("validateWorkletSrc", () => {
    it("captura declarada → sin violación", () => {
        const src = "(t) => { x.value = t * 2; }";
        expect(validateWorkletSrc(src, ["x"]).missing).toEqual([]);
    });

    it("X.value no declarado → missing", () => {
        const src = "(t) => { x.value = t; y.value = t * 2; }";
        expect(validateWorkletSrc(src, ["x"]).missing).toEqual(["y"]);
    });

    it("locales del cuerpo no cuentan como capturas", () => {
        const src = "(t) => { var acc = { value: t }; acc.value += 1; let z = {value:0}; z.value = t; }";
        expect(validateWorkletSrc(src, []).missing).toEqual([]);
    });

    it("el parámetro t no es captura aunque se lea .value", () => {
        const src = "(t) => { x.value = t.value ?? t; }";
        expect(validateWorkletSrc(src, ["x"]).missing).toEqual([]);
    });

    it("it.likes.value no flaggea `likes` (propiedad de miembro)", () => {
        const src = "() => { var it = s.value[0]; it.likes.value++; }";
        expect(validateWorkletSrc(src, ["s"]).missing).toEqual([]);
    });
});

describe("worklet() diagnóstico", () => {
    it("captura implícita → warn con el nombre", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const s = signal(0);
        const other = signal(0);
        worklet((t) => { s.value = t; other.value = t; }, { signals: { s } });
        expect(warn).toHaveBeenCalledOnce();
        expect(String(warn.mock.calls[0][0])).toContain("other");
        warn.mockRestore();
    });

    it("todas declaradas → sin warn", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const s = signal(0);
        worklet((t) => { s.value = t; }, { signals: { s } });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe("toWorkletSpec re-validación pre-wire", () => {
    it("worklet armado a mano con captura implícita → warn igual", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const s = signal(0);
        const other = signal(0);
        const manual: Worklet = {
            __isWorklet: true,
            src: "(t) => { s.value = t; other.value = t; }",
            signals: { s },
            fn: (t) => { s.value = t; other.value = t; },
        };
        const spec = toWorkletSpec(manual);
        expect(spec.capture).toEqual({ s: "s" });
        expect(warn).toHaveBeenCalledOnce();
        expect(String(warn.mock.calls[0][0])).toContain("other");
        warn.mockRestore();
    });
});
