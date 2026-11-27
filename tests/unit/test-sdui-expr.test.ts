// Expression-AST del dialecto SDUI (ADR-0182): evalExpr total y
// determinista (nunca lanza), validateExpr estático, collectRefs.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import {
    collectRefs, evalExpr, fallbackFormatNumber,
    validateExpr, EXPR_MAX_DEPTH, EXPR_MAX_NODES,
} from "../../src/sdui/expr";

const sig = (v: unknown) => signal(v);
const ctx = (m: Record<string, unknown>) => {
    const signals = Object.fromEntries(
        Object.entries(m).map(([k, v]) => [k, sig(v)]));
    return (n: string) => signals[n]?.value ?? null;
};

describe("sdui expr (ADR-0182)", () => {
    it("literales y ref", () => {
        const read = ctx({ a: 7, name: "marea" });
        expect(evalExpr(42, read)).toBe(42);
        expect(evalExpr("x", read)).toBe("x");
        expect(evalExpr({ lit: [1, 2] }, read)).toEqual([1, 2]);
        expect(evalExpr({ ref: "a" }, read)).toBe(7);
        expect(evalExpr({ ref: "missing" }, read)).toBe(null);
    });

    it("lógica: not/and/or/if", () => {
        const read = ctx({ on: true, off: false });
        expect(evalExpr({ not: { ref: "on" } }, read)).toBe(false);
        expect(evalExpr({ and: [{ ref: "on" }, { ref: "off" }] }, read))
            .toBe(false);
        expect(evalExpr({ or: [{ ref: "on" }, { ref: "off" }] }, read))
            .toBe(true);
        expect(evalExpr({ if: [{ ref: "on" }, "si", "no"] }, read))
            .toBe("si");
        expect(evalExpr({ if: [{ ref: "off" }, "si", "no"] }, read))
            .toBe("no");
    });

    it("comparaciones: eq/neq/lt/lte/gt/gte", () => {
        const read = ctx({ n: 5, s: "b" });
        expect(evalExpr({ eq: [{ ref: "n" }, 5] }, read)).toBe(true);
        expect(evalExpr({ neq: [{ ref: "n" }, 5] }, read)).toBe(false);
        expect(evalExpr({ lt: [{ ref: "n" }, 6] }, read)).toBe(true);
        expect(evalExpr({ gte: [{ ref: "n" }, 5] }, read)).toBe(true);
        expect(evalExpr({ lt: ["a", { ref: "s" }] }, read)).toBe(true);
        expect(evalExpr({ lt: [{ ref: "n" }, null] }, read)).toBe(null);
    });

    it("aritmética acotada: add/sub/mul/div/mod", () => {
        const read = ctx({ a: 10, b: 3 });
        expect(evalExpr({ add: [{ ref: "a" }, { ref: "b" }, 1] }, read))
            .toBe(14);
        expect(evalExpr({ sub: [{ ref: "a" }, { ref: "b" }] }, read))
            .toBe(7);
        expect(evalExpr({ mul: [{ ref: "a" }, { ref: "b" }] }, read))
            .toBe(30);
        expect(evalExpr({ div: [{ ref: "a" }, { ref: "b" }] }, read))
            .toBeCloseTo(10 / 3);
        expect(evalExpr({ mod: [{ ref: "a" }, { ref: "b" }] }, read))
            .toBe(1);
        // total: división por cero → null, nunca lanza
        expect(evalExpr({ div: [1, 0] }, read)).toBe(null);
        expect(evalExpr({ mod: [1, 0] }, read)).toBe(null);
        expect(evalExpr({ add: [{ ref: "a" }, "str"] }, read)).toBe(null);
    });

    it("interpolación: min/max/abs/clamp/lerp/interpolate (ADR-0188)",
        () => {
            const read = ctx({ s: 150, v: -4 });
            expect(evalExpr({ min: [{ ref: "s" }, 100, 200] }, read))
                .toBe(100);
            expect(evalExpr({ max: [{ ref: "s" }, 100, 200] }, read))
                .toBe(200);
            expect(evalExpr({ min: [] }, read)).toBe(null);
            expect(evalExpr({ min: ["x"] }, read)).toBe(null);
            expect(evalExpr({ abs: { ref: "v" } }, read)).toBe(4);
            expect(evalExpr({ abs: "no" }, read)).toBe(null);
            // el scroll-fx canónico como dato, sin worklet
            const fx = {
                clamp: [{
                    div: [{ sub: [{ ref: "s" }, 0] }, 300],
                }, 0, 1],
            };
            expect(evalExpr(fx, read)).toBe(0.5);
            expect(evalExpr({ clamp: [15, 0, 10] }, read)).toBe(10);
            expect(evalExpr({ clamp: [-5, 0, 10] }, read)).toBe(0);
            expect(evalExpr({ lerp: [0, 100, 0.25] }, read)).toBe(25);
            expect(evalExpr({ lerp: [0, 100, "x"] }, read)).toBe(null);
            expect(evalExpr(
                { interpolate: [{ ref: "s" }, 0, 300, 0, 1] }, read))
                .toBe(0.5);
            // dominio colapsado → null (total, no lanza)
            expect(evalExpr(
                { interpolate: [5, 10, 10, 0, 1] }, read)).toBe(null);
            expect(evalExpr(
                { interpolate: [5, 0, 10, 0] }, read)).toBe(null);
        });

    it("interpolación: validación estática de aridad", () => {
        expect(validateExpr({ clamp: [1, 2, 3] })).toHaveLength(0);
        expect(validateExpr({ clamp: [1, 2] })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ lerp: [1] })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ interpolate: [1, 2, 3, 4, 5] }))
            .toHaveLength(0);
        expect(validateExpr({ interpolate: [1, 2, 3, 4] })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ min: { not: "array" } })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ includes: [1, 2] })).toHaveLength(0);
        expect(validateExpr({ includes: [1] })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ arrayConcat: [{ lit: [] }] })).toHaveLength(0);
        expect(validateExpr({ regex: [1, "x"] })).toHaveLength(0);
        expect(validateExpr({ regex: [1] })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ length: { value: 1 } })).toHaveLength(0);
        expect(validateExpr({ length: 1 })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
    });

    it("concat/get/len", () => {
        const read = ctx({
            name: "marea", obj: { x: 1 }, list: [1, 2, 3],
        });
        expect(evalExpr({ concat: ["hola ", { ref: "name" }] }, read))
            .toBe("hola marea");
        expect(evalExpr({ get: [{ ref: "obj" }, "x"] }, read)).toBe(1);
        expect(evalExpr({ get: [{ ref: "obj" }, "missing"] }, read))
            .toBe(null);
        expect(evalExpr({ get: [{ ref: "list" }, 0] }, read)).toBe(1);
        expect(evalExpr({ get: [{ ref: "list" }, { add: [1, 1] }] }, read))
            .toBe(3);
        expect(evalExpr({ get: [{ ref: "obj" }, { concat: ["x"] }] }, read))
            .toBe(1);
        expect(evalExpr({ get: [{ ref: "obj" }, "constructor"] }, read))
            .toBe(null);
        expect(collectRefs({ get: [{ ref: "list" }, { ref: "idx" }] }))
            .toEqual(["list", "idx"]);
        expect(evalExpr({ get: ["nonobject", "k"] }, read)).toBe(null);
        expect(evalExpr({ len: { ref: "list" } }, read)).toBe(3);
        expect(evalExpr({ len: { ref: "name" } }, read)).toBe(5);
        expect(evalExpr({ len: 42 }, read)).toBe(null);
        // ADR-0206 — pertenencia estricta en arrays y substring en string.
        expect(evalExpr({ includes: [{ ref: "list" }, 2] }, read)).toBe(true);
        expect(evalExpr({ includes: [{ ref: "list" }, 9] }, read)).toBe(false);
        expect(evalExpr({ includes: [{ ref: "name" }, "are"] }, read)).toBe(true);
        expect(evalExpr({ includes: [42, 2] }, read)).toBe(false);
        // ADR-0206 — arrayConcat aplana arrays y anexa escalares.
        expect(evalExpr({
            arrayConcat: [{ ref: "list" }, { lit: [4, 5] }, 6],
        }, read)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it("validación A2UI: required/numeric/email/regex/length", () => {
        const read = ctx({
            text: "  Ada  ", blank: "   ", num: "42", bad: "x",
            mail: "ada@example.com", arr: [1, 2],
            long: "x".repeat(5000),
        });
        expect(evalExpr({ required: { ref: "text" } }, read)).toBe(true);
        expect(evalExpr({ required: { ref: "blank" } }, read)).toBe(false);
        expect(evalExpr({ required: { lit: 0 } }, read)).toBe(true);
        expect(evalExpr({ numeric: { ref: "num" } }, read)).toBe(true);
        expect(evalExpr({ numeric: { ref: "bad" } }, read)).toBe(false);
        expect(evalExpr({ numeric: { ref: "blank" } }, read)).toBe(false);
        expect(evalExpr({ email: { ref: "mail" } }, read)).toBe(true);
        expect(evalExpr({ email: { ref: "bad" } }, read)).toBe(false);
        expect(evalExpr({ regex: [{ ref: "text" }, "^\\s*Ada"] }, read))
            .toBe(true);
        expect(evalExpr({ regex: [{ ref: "text" }, "(?=Ada)"] }, read))
            .toBe(false); // lookaround rechazado (ReDoS)
        expect(evalExpr({ regex: [{ ref: "long" }, "^x+$"] }, read))
            .toBe(false); // entrada sobre el tope
        expect(evalExpr({
            length: { value: { ref: "arr" }, min: 2, max: 3 },
        }, read)).toBe(true);
        expect(evalExpr({
            length: { value: { ref: "arr" }, min: 3 },
        }, read)).toBe(false);
    });

    it("formato A2UI: fallback determinista y formatters inyectados", () => {
        const day = Date.UTC(2026, 0, 15, 12);
        const read = ctx({
            n: 1234.5, one: "1 archivo", other: "archivos", day,
            count: 1,
        });
        expect(fallbackFormatNumber(1234.5, { decimals: 1 }))
            .toBe("1,234.5");
        expect(evalExpr({
            formatNumber: { value: { ref: "n" }, decimals: 1 },
        }, read)).toBe("1,234.5");
        expect(evalExpr({
            formatCurrency: {
                value: { ref: "n" }, currency: "EUR", decimals: 2,
            },
        }, read)).toBe("1,234.50 EUR");
        expect(evalExpr({
            formatDate: { value: { ref: "day" }, format: "yyyy-MM-dd" },
        }, read)).toBe("2026-01-15");
        expect(evalExpr({
            pluralize: {
                value: { ref: "count" },
                forms: { one: { ref: "one" }, other: { ref: "other" } },
            },
        }, read)).toBe("1 archivo");

        const fmt = {
            number: (v: number, o: { decimals?: number }) =>
                `N${v.toFixed(o.decimals ?? 0)}`,
            currency: (v: number, o: { currency: string }) =>
                `${o.currency}${v}`,
            date: () => "FECHA",
            plural: (n: number, forms: Record<string, string>) =>
                n === 1 ? forms.one : forms.other,
        };
        expect(evalExpr({
            formatNumber: { value: { ref: "n" }, decimals: 2 },
        }, read, fmt)).toBe("N1234.50");
        expect(evalExpr({
            formatCurrency: {
                value: { ref: "n" }, currency: "USD",
            },
        }, read, fmt)).toBe("USD1234.5");
        expect(evalExpr({
            formatDate: { value: { ref: "day" }, format: "x" },
        }, read, fmt)).toBe("FECHA");
        expect(evalExpr({
            pluralize: {
                value: { ref: "count" },
                forms: { one: { ref: "one" }, other: { ref: "other" } },
            },
        }, read, fmt)).toBe("1 archivo");
    });

    it("formato: refs en value/forms y validación de config", () => {
        expect(collectRefs({
            pluralize: {
                value: { ref: "n" },
                forms: { one: { ref: "one" }, other: { ref: "other" } },
            },
        }).sort()).toEqual(["n", "one", "other"]);
        expect(validateExpr({ formatNumber: { value: 1 } }))
            .toHaveLength(0);
        expect(validateExpr({ formatCurrency: { value: 1 } })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ formatDate: { value: 1 } })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ pluralize: { value: 1, forms: {} } }))
            .toHaveLength(0);
        expect(validateExpr({ pluralize: { value: 1 } })
            .some((d) => d.rule === "sdui.expr.arity")).toBe(true);
    });

    it("totalidad: formas inválidas → null sin lanzar", () => {
        const read = ctx({});
        expect(evalExpr({ eq: [1] }, read)).toBe(null);
        expect(evalExpr({ div: [1] }, read)).toBe(null);
        expect(evalExpr({ unknownOp: 1 }, read)).toBe(null);
        expect(evalExpr([1, 2], read)).toBe(null);
        expect(evalExpr({ ref: 42 }, read)).toBe(null);
    });

    it("validateExpr: aridad, ops desconocidas, límites", () => {
        expect(validateExpr({ eq: [{ ref: "a" }, 1] })).toHaveLength(0);
        const bad = validateExpr({ eq: [1] });
        expect(bad.some((d) => d.rule === "sdui.expr.arity")).toBe(true);
        expect(validateExpr({ foo: 1 })
            .some((d) => d.rule === "sdui.expr.op")).toBe(true);
        // límite de tamaño
        const big = { and: Array(EXPR_MAX_NODES + 1).fill({ lit: 1 }) };
        expect(validateExpr(big)
            .some((d) => d.rule === "sdui.expr.size")).toBe(true);
        // profundidad: diagnóstico estático + evalExpr corta a null
        let deep: unknown = { lit: 1 };
        for (let i = 0; i < EXPR_MAX_DEPTH + 2; i++) {
            deep = { not: deep };
        }
        expect(validateExpr(deep)
            .some((d) => d.rule === "sdui.expr.depth")).toBe(true);
        expect(evalExpr(deep, ctx({}))).toBe(null);
    });

    it("collectRefs recoge refs (fuera de lit)", () => {
        const e = {
            and: [{ ref: "a" }, { not: { ref: "b" } },
            { lit: { ref: "inside-lit" } }],
        };
        expect(collectRefs(e).sort()).toEqual(["a", "b"]);
    });
});
