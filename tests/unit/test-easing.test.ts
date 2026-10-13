// ADR-0175: los nombres de easing resuelven a la cubic-bezier exacta
// de CSS Easing L1 (+ `spring` ADR-0165). Los valores esperados son
// los del solver normativo — equivalen a lo que un navegador produce
// para cubic-bezier(a,b,c,d). Si cambia el solver o la tabla, cambian
// estos números → el test lo delata.

import { describe, it, expect } from "vitest";
import { easingFn, cubicBezierY, EASE_CURVES } from "../../src/animations/easing";

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 4);

describe("easing normativo (ADR-0175)", () => {
    it("tabla = constantes CSS Easing L1 + spring ADR-0165", () => {
        expect(EASE_CURVES["linear"]).toEqual([0, 0, 1, 1]);
        expect(EASE_CURVES["ease"]).toEqual([0.25, 0.1, 0.25, 1]);
        expect(EASE_CURVES["ease-in"]).toEqual([0.42, 0, 1, 1]);
        expect(EASE_CURVES["ease-out"]).toEqual([0, 0, 0.58, 1]);
        expect(EASE_CURVES["ease-in-out"]).toEqual([0.42, 0, 0.58, 1]);
        expect(EASE_CURVES["spring"]).toEqual([0.34, 1.56, 0.64, 1]);
    });

    it("muestreo normativo por nombre", () => {
        const ref: Record<string, [number, number, number]> = {
            ease: [0.408511, 0.802403, 0.960459],
            "ease-in": [0.093465, 0.315357, 0.621862],
            "ease-out": [0.378138, 0.684643, 0.906535],
            "ease-in-out": [0.129162, 0.5, 0.870838],
            spring: [0.816289, 1.087401, 1.059647],
        };
        for (const [name, [a, b, c]] of Object.entries(ref)) {
            const f = easingFn(name);
            close(f(0.25), a);
            close(f(0.5), b);
            close(f(0.75), c);
        }
    });

    it("linear es identidad; extremos fijos en todas", () => {
        for (const name of Object.keys(EASE_CURVES)) {
            const f = easingFn(name);
            close(f(0), 0);
            close(f(1), 1);
        }
        close(easingFn("linear")(0.37), 0.37);
    });

    it("spring sobrepasa 1 (overshoot real, no clamp)", () => {
        const f = easingFn("spring");
        expect(Math.max(f(0.4), f(0.5), f(0.6))).toBeGreaterThan(1);
    });

    it("literal cubic-bezier(a,b,c,d) resuelve exacto", () => {
        close(easingFn("cubic-bezier(.42,0,1,1)")(0.5), 0.315357);
        close(easingFn("cubic-bezier(0.25, 0.1, 0.25, 1)")(0.25), 0.408511);
    });

    it("ausente/desconocido → ease-out", () => {
        close(easingFn(undefined)(0.5), 0.684643);
        close(easingFn("bogus")(0.5), 0.684643);
    });

    it("solver: x monótono, continuidad", () => {
        let prev = -1;
        for (let t = 0; t <= 1; t += 0.01) {
            const v = cubicBezierY(0.42, 0, 0.58, 1, t);
            expect(v).toBeGreaterThanOrEqual(prev);
            prev = v;
        }
    });
});
