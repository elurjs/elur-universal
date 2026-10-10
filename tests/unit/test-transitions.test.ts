// Registry + resolución de transiciones declarativas (ADR-0165).
// DOM-free: la misma lógica corre en QuickJS/Hermes (tests/parity/transitions.js).

import { describe, it, expect, beforeEach } from "vitest";
import {
    registerTransition,
    resolveTransitionSpec,
    __clearTransitions,
    type TransitionDef,
} from "../../src/router/transitions";

const zoom: TransitionDef = {
    duration: 280,
    easing: "ease-out",
    incoming: { from: { x: "100%" }, to: { x: 0 } },
    outgoing: { from: { x: 0 }, to: { x: "-30%" } },
};

describe("resolveTransitionSpec (ADR-0165)", () => {
    beforeEach(() => __clearTransitions());

    it("sin spec → undefined", () => {
        expect(resolveTransitionSpec(undefined)).toBeUndefined();
    });

    it("system y none pasan tal cual", () => {
        expect(resolveTransitionSpec({ kind: "system" })).toEqual({ kind: "system" });
        expect(resolveTransitionSpec({ kind: "none" })).toEqual({ kind: "none" });
    });

    it("custom registrada → name + def resuelta (duration viaja en def)", () => {
        registerTransition("zoom", zoom);
        const s = resolveTransitionSpec({ kind: "custom", name: "zoom" });
        expect(s).toEqual({ kind: "custom", name: "zoom", duration: undefined, def: zoom });
        if (s?.kind === "custom") expect(s.def?.duration).toBe(280);
    });

    it("duration explícita en el spec gana a la del def", () => {
        registerTransition("zoom", zoom);
        const s = resolveTransitionSpec({ kind: "custom", name: "zoom", duration: 90 });
        expect(s?.kind === "custom" && s.duration).toBe(90);
        expect(s?.kind === "custom" && s.def).toBe(zoom);
    });

    it("nombre desconocido → system + warn una sola vez", () => {
        const warns: string[] = [];
        const orig = console.warn;
        console.warn = (m: string) => warns.push(m);
        try {
            expect(resolveTransitionSpec({ kind: "custom", name: "nope" })).toEqual({ kind: "system" });
            expect(resolveTransitionSpec({ kind: "custom", name: "nope" })).toEqual({ kind: "system" });
        } finally {
            console.warn = orig;
        }
        expect(warns.length).toBe(1);
        expect(warns[0]).toContain("nope");
    });

    it("re-registrar el mismo nombre sobrescribe el def", () => {
        registerTransition("t", { incoming: { from: { opacity: 0 }, to: { opacity: 1 } } });
        const def2: TransitionDef = { incoming: { from: { opacity: 1 }, to: { opacity: 0 } } };
        registerTransition("t", def2);
        const s = resolveTransitionSpec({ kind: "custom", name: "t" });
        expect(s?.kind === "custom" && s.def).toBe(def2);
    });
});
