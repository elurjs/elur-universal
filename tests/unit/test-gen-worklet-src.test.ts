// ADR-0088 — extracción estática del src de worklets en build.
// injectWorkletSrc (cli/gen-worklet-src.mjs) reescribe los call-sites
// `worklet(fnLit, opts)` del bundle emitido inyectando `__src` con el
// literal fuente — el spec queda serializable donde fn.toString() no
// existe (Hermes → "[bytecode]").

import { describe, expect, it, vi } from "vitest";
import { signal } from "@elurjs/core/signals";
// @ts-expect-error — módulo CLI sin tipos (Bun lo corre como mjs+ts)
import { injectWorkletSrc } from "../../cli/gen-worklet-src.mjs";
import { worklet, isWorklet } from "../../src/animations/worklet";
import { toWorkletSpec } from "../../src/animations/runner";

const SRC =
    `var s = signals.signal(0);\n` +
    `var wk = worklet(function (t) { s.value = t * 2; }, { signals: { s: s } });\n`;

describe("injectWorkletSrc (build)", () => {
    it("inyecta __src con el literal de fn", () => {
        const { code, extracted } = injectWorkletSrc(SRC, "t.js");
        expect(extracted).toBe(1);
        expect(code).toContain("__src:");
        expect(code).toContain("s.value = t * 2;");
    });

    it("arrow function también se extrae", () => {
        const src = `var wk = worklet((y) => { h.value = -y * 0.35; }, { signals: { h: h } });`;
        const { code, extracted } = injectWorkletSrc(src, "t.js");
        expect(extracted).toBe(1);
        expect(code).toContain("__src:");
        expect(code).toContain("-y * 0.35");
    });

    it("fn no literal → skip + diagnóstico", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const src = `var f = mk(); var wk = worklet(f, { signals: {} });`;
        const { extracted, skipped } = injectWorkletSrc(src, "t.js");
        expect(extracted).toBe(0);
        expect(skipped).toBe(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("fn no literal"));
        warn.mockRestore();
    });

    it("captura implícita → diagnóstico en build", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const src = `var wk = worklet(function (t) { a.value = t; b.value = t; }, { signals: { a: a } });`;
        injectWorkletSrc(src, "t.js");
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("no declaradas: b"));
        warn.mockRestore();
    });

    it("sin worklet( → no-op", () => {
        const { code, extracted } = injectWorkletSrc("var a = 1;", "t.js");
        expect(extracted).toBe(0);
        expect(code).toBe("var a = 1;");
    });

    it("__src ya presente → idempotente", () => {
        const once = injectWorkletSrc(SRC, "t.js").code;
        const twice = injectWorkletSrc(once, "t.js");
        expect(twice.extracted).toBe(0);
        expect(twice.code.match(/__src:/g)?.length).toBe(1);
    });
});

describe("worklet() con __src (runtime)", () => {
    it("__src tiene precedencia sobre fn.toString()", () => {
        const s = signal(0);
        const wk = worklet(() => {}, {
            signals: { s },
            __src: "(t) => { s.value = t; }",
        });
        expect(wk.src).toBe("(t) => { s.value = t; }");
        expect(toWorkletSpec(wk).src).toBe("(t) => { s.value = t; }");
    });

    it("__src inválido sigue pasando por el validador", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        worklet(() => {}, {
            signals: {},
            __src: "(t) => { g.value = t; }",
        });
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("no declaradas: g"));
        warn.mockRestore();
    });

    it("sin __src → fallback a fn.toString() (v1)", () => {
        const wk = worklet(function (t) { return t; });
        expect(isWorklet(wk)).toBe(true);
        expect(wk.src).toContain("return t");
    });
});
