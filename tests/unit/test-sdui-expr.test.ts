// Expression-AST del dialecto SDUI (ADR-0182): evalExpr total y
// determinista (nunca lanza), validateExpr estático, collectRefs.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import {
    collectRefs, evalExpr, validateExpr, EXPR_MAX_DEPTH, EXPR_MAX_NODES,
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
        expect(evalExpr({ get: ["nonobject", "k"] }, read)).toBe(null);
        expect(evalExpr({ len: { ref: "list" } }, read)).toBe(3);
        expect(evalExpr({ len: { ref: "name" } }, read)).toBe(5);
        expect(evalExpr({ len: 42 }, read)).toBe(null);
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
