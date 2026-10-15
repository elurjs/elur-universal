// Statecharts planos como dato SDUI (ADR-0182 §P3b+): doc.machines
// materializa una signal homónima por máquina, el intent `send` aplica
// la transición (cond Expr como guarda, do encadenado) — fail-closed
// en esquema, warnOnce en runtime.

import { describe, it, expect } from "vitest";
import { signal } from "@elurjs/core/signals";
import { mountEnvelope, validateEnvelope } from "../../src/sdui/envelope";
import { runIntents, type IntentContext } from "../../src/sdui/intents";
import { materializeMachines } from "../../src/sdui/machines";

const doc = (extra: Record<string, unknown>) => ({
    sdui: 1,
    doc: { root: { type: "column" }, ...extra },
});

describe("sdui statecharts — validación estática", () => {
    it("initial fuera de states → sdui.machine.initial", () => {
        const { ok, diagnostics } = validateEnvelope(doc({
            machines: {
                w: { initial: "fantasma", states: { a: {} } },
            },
        }));
        expect(ok).toBe(false);
        expect(diagnostics.some((d) => d.rule === "sdui.machine.initial"))
            .toBe(true);
    });

    it("transición a estado inexistente → sdui.machine.target", () => {
        const { diagnostics } = validateEnvelope(doc({
            machines: {
                w: {
                    initial: "a",
                    states: { a: { on: { go: "inexistente" } } },
                },
            },
        }));
        expect(diagnostics.some((d) => d.rule === "sdui.machine.target"))
            .toBe(true);
    });

    it("colisión máquina↔signal → sdui.machine.collision", () => {
        const env = doc({
            machines: { w: { initial: "a", states: { a: {} } } },
        }) as Record<string, unknown>;
        env.signals = { w: 0 };
        const { diagnostics } = validateEnvelope(env);
        expect(diagnostics.some((d) =>
            d.rule === "sdui.machine.collision")).toBe(true);
    });

    it("send a máquina/evento no declarado → error de esquema", () => {
        const node = {
            type: "button",
            events: { press: { do: [{ send: { machine: "w", event: "go" } }] } },
        };
        const bad1 = validateEnvelope(doc({
            machines: { x: { initial: "a", states: { a: {} } } },
            root: node,
        }));
        expect(bad1.diagnostics.some((d) => d.rule === "sdui.intent.send"))
            .toBe(true);
        const bad2 = validateEnvelope(doc({
            machines: { w: { initial: "a", states: { a: {} } } },
            root: node,
        }));
        expect(bad2.diagnostics.some((d) => d.rule === "sdui.machine.event"))
            .toBe(true);
    });

    it("send fuera del manifiesto → error intent-auth", () => {
        const { diagnostics } = validateEnvelope(
            doc({
                machines: {
                    w: { initial: "a", states: { a: { on: { go: "a" } } } },
                },
                root: {
                    type: "button",
                    events: {
                        press: { do: [{ send: { machine: "w", event: "go" } }] },
                    },
                },
            }),
            { manifest: { machines: ["otra"] } },
        );
        expect(diagnostics.some((d) =>
            d.rule === "sdui.intent.send" &&
            d.class === "intent-auth")).toBe(true);
    });
});

describe("sdui statecharts — runtime", () => {
    const mkMachines = () => materializeMachines({
        wizard: {
            initial: "datos",
            states: {
                datos: {
                    on: {
                        siguiente: "resumen",
                        premium: {
                            target: "vip",
                            cond: { ref: "esPremium" },
                        },
                    },
                },
                resumen: {
                    on: {
                        atras: "datos",
                        enviar: { target: "ok", do: [{ emit: "log" }] },
                    },
                },
                vip: {},
                ok: {},
            },
        },
    }, signals);

    const signals = {
        esPremium: signal<unknown>(false),
    };

    it("materializa la signal homónima con el estado inicial", () => {
        const sigs: Record<string, ReturnType<typeof signal>> = {};
        const inst = materializeMachines({
            m: { initial: "s1", states: { s1: {}, s2: {} } },
        }, sigs as never);
        expect(sigs.m.value).toBe("s1");
        expect(inst.m.state).toBe(sigs.m);
    });

    it("send aplica la transición y el do encadenado", async () => {
        const emitted: unknown[] = [];
        const machines = mkMachines();
        const ctx: IntentContext = {
            signals,
            machines,
            actions: { log: (a) => emitted.push(a) },
            warn: () => { },
        };
        await runIntents([
            { send: { machine: "wizard", event: "siguiente" } },
            { send: { machine: "wizard", event: "enviar" } },
        ], ctx);
        expect(machines.wizard.state.value).toBe("ok");
        expect(emitted.length).toBe(1);
    });

    it("guarda cond — falso bloquea la transición", async () => {
        const warns: string[] = [];
        const machines = mkMachines();
        await runIntents([
            { send: { machine: "wizard", event: "premium" } },
        ], { signals, machines, warn: (m) => warns.push(m) });
        expect(machines.wizard.state.value).toBe("datos");
        expect(warns.some((w) => w.includes("guarda"))).toBe(true);
        signals.esPremium.value = true;
        await runIntents([
            { send: { machine: "wizard", event: "premium" } },
        ], { signals, machines, warn: () => { } });
        expect(machines.wizard.state.value).toBe("vip");
    });

    it("evento sin transición en el estado vigente → warnOnce", async () => {
        const warns: string[] = [];
        const machines = mkMachines();
        await runIntents([
            { send: { machine: "wizard", event: "enviar" } },
        ], { signals, machines, warn: (m) => warns.push(m) });
        expect(machines.wizard.state.value).toBe("datos");
        expect(warns.some((w) => w.includes("enviar"))).toBe(true);
    });
});

describe("sdui statecharts — integración con el documento", () => {
    it("switch sobre la signal de máquina — ramas con display derivado",
        () => {
            const m = mountEnvelope({
                sdui: 1,
                doc: {
                    machines: {
                        w: { initial: "a", states: { a: {}, b: {} } },
                    },
                    root: {
                        switch: { ref: "w" },
                        cases: {
                            a: { type: "text", text: "ESTADO-A" },
                        },
                        default: { type: "text", text: "ESTADO-OTRO" },
                    },
                },
            }, {});
            expect(m.signals.w.value).toBe("a");
            // Modo live: ambas ramas quedan con display ligado a una
            // derivada del estado — el cambio de máquina reconduce sin
            // remontar el documento.
            const s = JSON.stringify(m.document.root);
            expect(s).toContain("ESTADO-A");
            expect(s).toContain("ESTADO-OTRO");
            expect(s).toContain('"kind":"signal"');
        });

    it("modo static elige solo la rama del estado inicial", () => {
        const m = mountEnvelope({
            sdui: 1,
            doc: {
                machines: {
                    w: { initial: "a", states: { a: {}, b: {} } },
                },
                root: {
                    switch: { ref: "w" },
                    cases: { a: { type: "text", text: "ESTADO-A" } },
                    default: { type: "text", text: "ESTADO-OTRO" },
                },
            },
        }, {}, { mode: "static" });
        const s = JSON.stringify(m.document.root);
        expect(s).toContain("ESTADO-A");
        expect(s).not.toContain("ESTADO-OTRO");
    });

    it("evento del doc con send → la signal de máquina transiciona",
        async () => {
            const m = mountEnvelope({
                sdui: 1,
                doc: {
                    machines: {
                        w: {
                            initial: "a",
                            states: { a: { on: { go: "b" } }, b: {} },
                        },
                    },
                    root: {
                        type: "column",
                        events: {
                            press: {
                                do: [
                                    { send: { machine: "w", event: "go" } },
                                ],
                            },
                        },
                    },
                },
            }, {});
            const press = m.handlers[
                Object.keys(m.handlers)[0]];
            expect(press).toBeTypeOf("function");
            await press?.({});
            expect(m.signals.w.value).toBe("b");
        });
});
