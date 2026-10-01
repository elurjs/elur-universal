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
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        const src = `var f = mk(); var wk = worklet(f, { signals: {} });`;
        const { extracted, skipped } = injectWorkletSrc(src, "t.js");
        expect(extracted).toBe(0);
        expect(skipped).toBe(1);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("fn no literal"));
        warn.mockRestore();
    });

    it("captura implícita → violación de lint (ADR-0025)", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var wk = worklet(function (t) { a.value = t; b.value = t; }, { signals: { a: a } });`;
        const { violations } = injectWorkletSrc(src, "t.js");
        expect(violations.length).toBe(1);
        expect(violations[0]).toContain("b");
        expect(err).toHaveBeenCalledWith(expect.stringContaining("b"));
        err.mockRestore();
    });

    it("captura de closure no-signal → violación (f, now)", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var f = 0; var now = () => 0;\n` +
            `var wk = worklet(() => { f++; m.value = now() - f; }, { signals: { m: m } });`;
        const { violations } = injectWorkletSrc(src, "t.js");
        expect(violations.length).toBe(1);
        expect(violations[0]).toContain("f");
        expect(violations[0]).toContain("now");
        expect(violations[0]).not.toContain("m");
        err.mockRestore();
    });

    it("__mainCaptures marca la captura main-only → limpio", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var f = 0; var now = () => 0;\n` +
            `var wk = worklet(() => { f++; m.value = now() - f; },\n` +
            `  { signals: { m: m }, __mainCaptures: ["f", "now"] });`;
        const { violations, extracted } = injectWorkletSrc(src, "t.js");
        expect(violations).toEqual([]);
        expect(extracted).toBe(1);
        expect(err).not.toHaveBeenCalled();
        err.mockRestore();
    });

    it("miembro.value sobre local no es captura (it.likes.value)", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var wk = worklet(() => {\n` +
            `  var it = s.value[0]; it.likes.value++;\n` +
            `}, { signals: { s: s } });`;
        const { violations } = injectWorkletSrc(src, "t.js");
        expect(violations).toEqual([]);
        expect(err).not.toHaveBeenCalled();
        err.mockRestore();
    });

    it("this/arguments a través de arrow anidado → captura del módulo", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var wk = worklet(() => {\n` +
            `  var g = () => this.x + arguments.length;\n` +
            `  s.value = g();\n` +
            `}, { signals: { s: s } });`;
        const { violations } = injectWorkletSrc(src, "t.js");
        expect(violations.length).toBe(1);
        expect(violations[0]).toContain("this");
        expect(violations[0]).toContain("arguments");
        err.mockRestore();
    });

    it("this/arguments de función anidada → locales, no captura", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var wk = worklet(function (t) {\n` +
            `  function g() { return this.x + arguments.length; }\n` +
            `  s.value = g.call({ x: t });\n` +
            `}, { signals: { s: s } });`;
        const { violations } = injectWorkletSrc(src, "t.js");
        expect(violations).toEqual([]);
        err.mockRestore();
    });

    it("Math/JSON/params no son capturas", () => {
        const err = vi.spyOn(console, "error").mockImplementation(() => { });
        const src = `var wk = worklet((t, R) => {\n` +
            `  var k = Math.floor(JSON.parse(R.bag.get(0)));\n` +
            `  x.value = k * t;\n` +
            `}, { signals: { x: x }, cesm: { bag: "r" } });`;
        const { violations } = injectWorkletSrc(src, "t.js");
        expect(violations).toEqual([]);
        err.mockRestore();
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
        const wk = worklet(() => { }, {
            signals: { s },
            __src: "(t) => { s.value = t; }",
        });
        expect(wk.src).toBe("(t) => { s.value = t; }");
        expect(toWorkletSpec(wk).src).toBe("(t) => { s.value = t; }");
    });

    it("__src inválido sigue pasando por el validador", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => { });
        worklet(() => { }, {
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
