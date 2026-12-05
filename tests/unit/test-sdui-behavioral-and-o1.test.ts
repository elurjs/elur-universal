// tests/unit/test-sdui-behavioral-and-o1.test.ts — verificación de:
// 1) Round-trip conductual eject → promote (events, expresiones Expr, máquinas,
//    orden de intents, fail-closed en handlers imperativos).
// 2) Diff conductual automático en `diffEnvelopes` / `compareBehavior`
//    (atrapa pérdida silenciosa de señales, emits y navegación aun con árbol
//    visual idéntico).
// 3) Parcheo incremental O(|subárbol|) / O(1) en `updateDataModel` para
//    modelos de 100, 1.000 y 10.000 campos (incluyendo borrado v1.0 y
//    contracción de arrays).

import { describe, expect, it } from "vitest";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { signal } from "@elurjs/core/signals";
import { renderIR } from "../../src/backends/web/index";
import { ui } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import {
    A2UI_BASIC_CATALOG_V1,
    createA2uiRenderer,
} from "../../src/sdui/a2ui";
import { createA2uiSurface } from "../../src/sdui/a2uiSurface";
import {
    checkEjectPromoteEquivalence,
    ejectEnvelopeToTs,
    promoteUiSourceToEnvelope,
} from "../../src/sdui/codegen";
import { elurExpr, elurMachine } from "../../src/sdui/codegenRuntime";
import { mountEnvelope, SDUI_VERSION, type SduiEnvelope } from "../../src/sdui/envelope";
import {
    compareBehavior,
    diffEnvelopes,
    simulateEnvelope,
} from "../../src/sdui/feedback";

describe("Equivalencia conductual en eject → promote y sdui_diff", () => {
    const counterEnv: SduiEnvelope = {
        sdui: SDUI_VERSION,
        seq: 1,
        docId: "counter",
        aud: "com.elur.demo",
        signals: { count: 0, active: false },
        doc: {
            machines: {
                flow: {
                    initial: "idle",
                    states: {
                        idle: { on: { submit: "done" } },
                        done: {},
                    },
                },
            },
            root: {
                type: "column",
                id: "root",
                style: { padding: 16, gap: 12 },
                children: [
                    { type: "text", id: "val", text: { expr: { ref: "count" } } },
                    {
                        type: "button",
                        id: "btn-inc",
                        text: "Incrementar",
                        events: {
                            press: {
                                do: [
                                    { set: "count", value: { add: [{ ref: "count" }, 1] } },
                                    { set: "active", value: { not: { ref: "active" } } },
                                    { emit: "contador.cambio", args: { origen: "btn" } },
                                    { send: { machine: "flow", event: "submit" } },
                                    { nav: "/resumen" },
                                ],
                            },
                        },
                    },
                ],
            },
        },
    };

    it("preserva contador + emit + máquina + nav en el round-trip eject → promote → simulateEnvelope", () => {
        const before = simulateEnvelope(counterEnv, [{ kind: "press", nodeId: "btn-inc" }]);
        expect(before.ok).toBe(true);
        expect(before.finalSignals.count).toBe(1);
        expect(before.finalSignals.active).toBe(true);
        expect(before.finalSignals.flow).toBe("done");
        expect(before.emittedIntents).toEqual([{ name: "contador.cambio", args: { origen: "btn" } }]);
        expect(before.navigatedTo).toEqual(["/resumen"]);

        const eq = checkEjectPromoteEquivalence(counterEnv, [{ kind: "press", nodeId: "btn-inc" }]);
        expect(eq.structuralEquivalent).toBe(true);
        expect(eq.behavioralEquivalent).toBe(true);
        expect(eq.equivalent).toBe(true);
        expect(eq.behavior.probesRun).toBeGreaterThanOrEqual(1);
        expect(eq.code).toContain("@press=${() => {");
        expect(eq.code).not.toContain("on:press=");
        expect(eq.code).toContain("count.value = (count.value + 1)");
        expect(eq.code).toContain("contador.cambio");

        const promoted = promoteUiSourceToEnvelope(eq.code, {
            docId: "counter",
            aud: "com.elur.demo",
        });
        expect(promoted.ok).toBe(true);
        const after = simulateEnvelope(promoted.envelope!, [{ kind: "press", nodeId: "btn-inc" }]);
        expect(after.ok).toBe(true);
        expect(after.finalSignals.count).toBe(1);
        expect(after.finalSignals.active).toBe(true);
        expect(after.finalSignals.flow).toBe("done");
        expect(after.emittedIntents).toEqual([{ name: "contador.cambio", args: { origen: "btn" } }]);
        expect(after.navigatedTo).toEqual(["/resumen"]);
    });

    it("diffEnvelopes y compareBehavior detectan pérdida silenciosa de acción aun con árbol visual idéntico", () => {
        // Árbol visual idéntico, pero el botón dejó de incrementar `count` y perdió `contador.cambio`.
        const brokenEnv: SduiEnvelope = {
            ...counterEnv,
            doc: {
                ...counterEnv.doc,
                root: {
                    type: "column",
                    id: "root",
                    style: { padding: 16, gap: 12 },
                    children: [
                        { type: "text", id: "val", text: { expr: { ref: "count" } } },
                        {
                            type: "button",
                            id: "btn-inc",
                            text: "Incrementar",
                            events: {
                                press: {
                                    do: [
                                        { set: "active", value: { not: { ref: "active" } } },
                                        { send: { machine: "flow", event: "submit" } },
                                        { nav: "/resumen" },
                                    ],
                                },
                            },
                        },
                    ],
                },
            },
        };

        const diff = diffEnvelopes(counterEnv, brokenEnv);
        expect(diff.addedNodes).toEqual([]);
        expect(diff.removedNodes).toEqual([]);
        expect(diff.behavior.equivalent).toBe(false);
        expect(diff.behavior.probesRun).toBeGreaterThanOrEqual(1);
        expect(diff.behavior.regressions.some((r) => r.kind === "signal_regression" && r.summary.includes("count"))).toBe(true);
        expect(diff.behavior.regressions.some((r) => r.kind === "emit_lost" && r.summary.includes("contador.cambio"))).toBe(true);
        expect(diff.removedEmits).toContain("contador.cambio");

        const cmp = compareBehavior(counterEnv, brokenEnv);
        expect(cmp.equivalent).toBe(false);
        expect(cmp.regressions.length).toBeGreaterThanOrEqual(2);
    });

    it("promoteUiSourceToEnvelope falla cerrado si una sentencia del handler no es traducible (nunca la descarta en silencio)", () => {
        const tsWithCustomCall = `
            import { signal, ui } from "@elurjs/universal";
            export function Screen(props = {}) {
                const count = signal(0);
                const view = ui\`
                    <button id="b" @press=\${() => { count.value = count.value + 1; doSideEffect(42); }}>Ok</button>
                \`;
                return { view, signals: { count } };
            }
        `;
        const res = promoteUiSourceToEnvelope(tsWithCustomCall);
        expect(res.ok).toBe(false);
        expect(res.diagnostics.some((d) => d.rule === "sdui.promote.unsupported_handler")).toBe(true);
    });

    it("ejectEnvelopeToTs soporta doc.handlers referenciados por nombre desde node.events", () => {
        const withNamedHandler: SduiEnvelope = {
            sdui: SDUI_VERSION,
            seq: 1,
            signals: { n: 0 },
            doc: {
                handlers: {
                    inc: {
                        do: [
                            { set: "n", value: { add: [{ ref: "n" }, 1] } },
                            { emit: "named.ok", args: {} },
                        ],
                    } as never,
                },
                root: {
                    type: "button",
                    id: "b",
                    text: "Go",
                    events: { press: { handler: "inc" } as never },
                },
            },
        };
        const code = ejectEnvelopeToTs(withNamedHandler);
        expect(code).toContain("@press=${() => {");
        expect(code).toContain("n.value = (n.value + 1)");
        expect(code).toContain("named.ok");
    });

    it("ejecuta el TypeScript exportado con `ui` real y backend Web sobre jsdom: 0 disparos al montar y 1 disparo exacto tras clic real", () => {
        const richCounterEnv: SduiEnvelope = {
            ...counterEnv,
            doc: {
                ...counterEnv.doc,
                root: {
                    type: "column",
                    id: "root",
                    style: { padding: 16, gap: 12 },
                    children: [
                        { type: "text", id: "val", text: { expr: { ref: "count" } } },
                        { type: "text", id: "derived", text: { expr: { concat: ["Total: ", { ref: "count" }] } } },
                        { type: "text", id: "state", text: { expr: { ref: "flow" } } },
                        {
                            type: "button",
                            id: "btn-inc",
                            text: "Incrementar",
                            events: {
                                press: {
                                    do: [
                                        { set: "count", value: { add: [{ ref: "count" }, 1] } },
                                        { set: "active", value: { not: { ref: "active" } } },
                                        { emit: "contador.cambio", args: { origen: "btn" } },
                                        { send: { machine: "flow", event: "submit" } },
                                        { nav: "/resumen" },
                                    ],
                                },
                            },
                        },
                    ],
                },
            },
        };

        // 1) Round-trip teórico + guardrail sintáctico `@press`
        const eq = checkEjectPromoteEquivalence(richCounterEnv, [{ kind: "press", nodeId: "btn-inc" }]);
        expect(eq.equivalent).toBe(true);
        expect(eq.code).toContain("@press=${() => {");
        expect(eq.code).toContain("elurMachine");
        expect(eq.code).toContain("elurExpr");

        // 2) Transpilar y ejecutar el archivo TypeScript exportado contra el `ui` real
        const stripped = eq.code
            .replace(/^import\s+\{[^}]+\}\s+from\s+"@elurjs\/universal";\s*$/m, "")
            .replace(/\bexport\s+(?=(?:function|const|interface|type)\b)/g, "");
        const js = transformSync(stripped, { loader: "ts", target: "es2022" }).code;
        const factory = new Function(
            "signal", "ui", "elurMachine", "elurExpr",
            `${js}\nreturn counter;`,
        ) as (
            s: typeof signal,
            u: typeof ui,
            m: typeof elurMachine,
            e: typeof elurExpr,
        ) => (props?: Record<string, unknown>) => {
            view: ReturnType<typeof ui>;
            signals: Record<string, { value: unknown }>;
        };
        const CounterComponent = factory(signal, ui, elurMachine, elurExpr);

        // 3) Montar en DOM real (jsdom) usando el backend Web real (`renderIR`)
        const dom = new JSDOM("<!doctype html><html><body><div id='app'></div></body></html>");
        const prevDoc = globalThis.document;
        const prevWin = globalThis.window;
        const prevHTMLElement = globalThis.HTMLElement;
        const prevHTMLAnchorElement = (globalThis as Record<string, unknown>).HTMLAnchorElement;
        const prevHTMLInputElement = (globalThis as Record<string, unknown>).HTMLInputElement;
        const prevElement = (globalThis as Record<string, unknown>).Element;
        const prevNode = (globalThis as Record<string, unknown>).Node;
        const prevRAF = globalThis.requestAnimationFrame;
        const prevCAF = globalThis.cancelAnimationFrame;
        (globalThis as Record<string, unknown>).document = dom.window.document;
        (globalThis as Record<string, unknown>).window = dom.window;
        (globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
        (globalThis as Record<string, unknown>).HTMLAnchorElement = dom.window.HTMLAnchorElement;
        (globalThis as Record<string, unknown>).HTMLInputElement = dom.window.HTMLInputElement;
        (globalThis as Record<string, unknown>).Element = dom.window.Element;
        (globalThis as Record<string, unknown>).Node = dom.window.Node;
        (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        };
        (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};

        try {
            const emitted: Array<{ name: string; args: Record<string, unknown> }> = [];
            const navs: unknown[] = [];
            const sends: Array<{ machine: string; event: string }> = [];

            const instance = CounterComponent({
                onEmit: (name: string, args: Record<string, unknown>) => emitted.push({ name, args }),
                onNav: (path: unknown) => navs.push(path),
                onSend: (machine: string, event: string) => sends.push({ machine, event }),
            });

            const container = dom.window.document.getElementById("app")!;
            const webHandle = renderIR({
                container,
                ir: instance.view.document,
                signals: instance.view.signals,
                handlers: instance.view.handlers,
            });
            webHandle.batcher.flushSync();

            // INVARIANTE DE MONTAJE: ANTES DE PULSAR EL BOTÓN, 0 EFECTOS
            expect(instance.signals.count.value).toBe(0);
            expect(instance.signals.active.value).toBe(false);
            expect(instance.signals.flow.value).toBe("idle");
            expect(emitted).toHaveLength(0);
            expect(navs).toHaveLength(0);
            expect(sends).toHaveLength(0);
            expect(container.textContent).toContain("Total: 0");
            expect(container.textContent).toContain("idle");

            // INVARIANTE DE GESTO REAL: 1 CLIC REAL EN <button> DISPARA EXACTAMENTE 1 VEZ
            const btn = container.querySelector("button");
            expect(btn).not.toBeNull();
            btn!.click();
            webHandle.batcher.flushSync();

            expect(instance.signals.count.value).toBe(1);
            expect(instance.signals.active.value).toBe(true);
            expect(instance.signals.flow.value).toBe("done");
            expect(emitted).toEqual([{ name: "contador.cambio", args: { origen: "btn" } }]);
            expect(navs).toEqual(["/resumen"]);
            expect(sends).toEqual([{ machine: "flow", event: "submit" }]);
            expect(container.textContent).toContain("Total: 1");
            expect(container.textContent).toContain("done");

            // SEGUNDO CLIC: sigue respondiendo de forma reactiva (count → 2)
            btn!.click();
            webHandle.batcher.flushSync();
            expect(instance.signals.count.value).toBe(2);
            expect(instance.signals.active.value).toBe(false);
            expect(emitted).toHaveLength(2);
            expect(container.textContent).toContain("Total: 2");

            // 4) Comparación contra el carril remoto (SDUI original montado en el mismo backend Web)
            const remoteEmits: Array<{ name: string; args: Record<string, unknown> }> = [];
            const remoteNavs: string[] = [];
            const remoteContainer = dom.window.document.createElement("div");
            dom.window.document.body.appendChild(remoteContainer);
            const remoteMounted = mountEnvelope(richCounterEnv, {
                onEmit: (name, args) => remoteEmits.push({ name, args }),
                nav: (to) => remoteNavs.push(to),
            });
            const remoteHandle = renderIR({
                container: remoteContainer,
                ir: remoteMounted.document,
                signals: remoteMounted.signals,
                handlers: remoteMounted.handlers,
            });
            remoteHandle.batcher.flushSync();
            expect(remoteMounted.signals.count.value).toBe(0);
            expect(remoteEmits).toHaveLength(0);
            const remoteBtn = remoteContainer.querySelector("button");
            expect(remoteBtn).not.toBeNull();
            remoteBtn!.click();
            remoteHandle.batcher.flushSync();
            expect(remoteMounted.signals.count.value).toBe(1);
            expect(remoteMounted.signals.flow.value).toBe("done");
            expect(remoteEmits).toEqual([{ name: "contador.cambio", args: { origen: "btn" } }]);
            expect(remoteNavs).toEqual(["/resumen"]);
            expect(remoteContainer.textContent).toContain("Total: 1");

            webHandle.unmount();
            remoteHandle.unmount();
        } finally {
            (globalThis as Record<string, unknown>).document = prevDoc;
            (globalThis as Record<string, unknown>).window = prevWin;
            (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
            (globalThis as Record<string, unknown>).HTMLAnchorElement = prevHTMLAnchorElement;
            (globalThis as Record<string, unknown>).HTMLInputElement = prevHTMLInputElement;
            (globalThis as Record<string, unknown>).Element = prevElement;
            (globalThis as Record<string, unknown>).Node = prevNode;
            (globalThis as Record<string, unknown>).requestAnimationFrame = prevRAF;
            (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCAF;
        }
    });

    it("formulario con máquina condicionada (`cond` + `do`): los 3 carriles (SDUI original, TS exportado en jsdom, SDUI promovido) se comportan idénticos con borrador incompleto y listo", () => {
        const guardedFormEnv: SduiEnvelope = {
            sdui: SDUI_VERSION,
            seq: 1,
            docId: "form-flujo",
            aud: "com.elur.demo",
            signals: { ready: false },
            doc: {
                machines: {
                    paso: {
                        initial: "borrador",
                        states: {
                            borrador: {
                                on: {
                                    continuar: {
                                        target: "resumen",
                                        cond: { ref: "ready" },
                                        do: [
                                            { emit: "resumen.abierto", args: { origen: "guarda" } },
                                        ],
                                    },
                                },
                            },
                            resumen: {},
                        },
                    },
                },
                root: {
                    type: "column",
                    id: "root",
                    children: [
                        { type: "text", id: "estado", text: { expr: { ref: "paso" } } },
                        {
                            type: "button",
                            id: "btn-ready",
                            text: "Marcar listo",
                            events: { press: { do: [{ set: "ready", value: true }] } },
                        },
                        {
                            type: "button",
                            id: "btn-next",
                            text: "Continuar",
                            events: { press: { do: [{ send: { machine: "paso", event: "continuar" } }] } },
                        },
                    ],
                },
            },
        };

        // 1) Verificador integrado de 3 carriles: auto-deriva las 2 ramas de `cond` (ready=false y ready=true)
        const eq = checkEjectPromoteEquivalence(guardedFormEnv, [
            { kind: "press", nodeId: "btn-next" },
            { kind: "press", nodeId: "btn-ready" },
            { kind: "press", nodeId: "btn-next" },
        ]);
        expect(eq.equivalent).toBe(true);
        expect(eq.structuralEquivalent).toBe(true);
        expect(eq.behavioralEquivalent).toBe(true);
        expect(eq.ejectedRuntimeEquivalent).toBe(true);
        expect(eq.scenariosRun).toBe(2);
        expect(eq.code).toContain("resumen.abierto");
        expect(eq.code).toContain("__elurCtx");

        // 2) Ejecución directa en Web DOM real (`jsdom` + `renderIR`) en los 3 carriles
        const stripped = eq.code
            .replace(/^import\s+\{[^}]+\}\s+from\s+"@elurjs\/universal";\s*$/m, "")
            .replace(/\bexport\s+(?=(?:function|const|interface|type)\b)/g, "");
        const js = transformSync(stripped, { loader: "ts", target: "es2022" }).code;
        const factory = new Function(
            "signal", "ui", "elurMachine", "elurExpr",
            `${js}\nreturn form_flujo;`,
        ) as (
            s: typeof signal,
            u: typeof ui,
            m: typeof elurMachine,
            e: typeof elurExpr,
        ) => (props?: Record<string, unknown>) => {
            view: ReturnType<typeof ui>;
            signals: Record<string, { value: unknown }>;
        };
        const FormComponent = factory(signal, ui, elurMachine, elurExpr);
        const promoted = promoteUiSourceToEnvelope(eq.code, {
            docId: "form-flujo",
            aud: "com.elur.demo",
        });
        expect(promoted.ok).toBe(true);

        const dom = new JSDOM("<!doctype html><html><body></body></html>");
        const prevDoc = globalThis.document;
        const prevWin = globalThis.window;
        const prevHTMLElement = globalThis.HTMLElement;
        const prevHTMLAnchorElement = (globalThis as Record<string, unknown>).HTMLAnchorElement;
        const prevHTMLInputElement = (globalThis as Record<string, unknown>).HTMLInputElement;
        const prevElement = (globalThis as Record<string, unknown>).Element;
        const prevNode = (globalThis as Record<string, unknown>).Node;
        const prevRAF = globalThis.requestAnimationFrame;
        const prevCAF = globalThis.cancelAnimationFrame;
        (globalThis as Record<string, unknown>).document = dom.window.document;
        (globalThis as Record<string, unknown>).window = dom.window;
        (globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
        (globalThis as Record<string, unknown>).HTMLAnchorElement = dom.window.HTMLAnchorElement;
        (globalThis as Record<string, unknown>).HTMLInputElement = dom.window.HTMLInputElement;
        (globalThis as Record<string, unknown>).Element = dom.window.Element;
        (globalThis as Record<string, unknown>).Node = dom.window.Node;
        (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        };
        (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};

        try {
            const runLane = (lane: "orig" | "ejected" | "promoted") => {
                const container = dom.window.document.createElement("div");
                dom.window.document.body.appendChild(container);
                const emits: Array<{ name: string; args: Record<string, unknown> }> = [];
                let handle: ReturnType<typeof renderIR>;
                let getPaso: () => unknown;

                if (lane === "ejected") {
                    const inst = FormComponent({
                        onEmit: (name: string, args: Record<string, unknown>) => emits.push({ name, args }),
                    });
                    handle = renderIR({
                        container,
                        ir: inst.view.document,
                        signals: inst.view.signals,
                        handlers: inst.view.handlers,
                    });
                    getPaso = () => inst.signals.paso.value;
                } else {
                    const env = lane === "orig" ? guardedFormEnv : promoted.envelope!;
                    const m = mountEnvelope(env, {
                        onEmit: (name, args) => emits.push({ name, args }),
                    });
                    handle = renderIR({
                        container,
                        ir: m.document,
                        signals: m.signals,
                        handlers: m.handlers,
                    });
                    getPaso = () => m.signals.paso.value;
                }
                handle.batcher.flushSync();
                const buttons = Array.from(container.querySelectorAll("button"));
                const btnReady = buttons[0]!;
                const btnNext = buttons[1]!;

                // 1) Con borrador incompleto: Continuar NO debe avanzar ni emitir
                btnNext.click();
                handle.batcher.flushSync();
                const afterIncomplete = {
                    paso: getPaso(),
                    text: container.textContent,
                    emits: emits.slice(),
                };

                // 2) Marcar listo y pulsar Continuar: avanza a resumen y emite resumen.abierto
                btnReady.click();
                handle.batcher.flushSync();
                btnNext.click();
                handle.batcher.flushSync();
                const afterReady = {
                    paso: getPaso(),
                    text: container.textContent,
                    emits: emits.slice(),
                };

                handle.unmount();
                return { afterIncomplete, afterReady };
            };

            const orig = runLane("orig");
            const ejected = runLane("ejected");
            const prom = runLane("promoted");

            for (const res of [orig, ejected, prom]) {
                expect(res.afterIncomplete.paso).toBe("borrador");
                expect(res.afterIncomplete.text).toContain("borrador");
                expect(res.afterIncomplete.emits).toEqual([]);

                expect(res.afterReady.paso).toBe("resumen");
                expect(res.afterReady.text).toContain("resumen");
                expect(res.afterReady.emits).toEqual([
                    { name: "resumen.abierto", args: { origen: "guarda" } },
                ]);
            }
        } finally {
            (globalThis as Record<string, unknown>).document = prevDoc;
            (globalThis as Record<string, unknown>).window = prevWin;
            (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
            (globalThis as Record<string, unknown>).HTMLAnchorElement = prevHTMLAnchorElement;
            (globalThis as Record<string, unknown>).HTMLInputElement = prevHTMLInputElement;
            (globalThis as Record<string, unknown>).Element = prevElement;
            (globalThis as Record<string, unknown>).Node = prevNode;
            (globalThis as Record<string, unknown>).requestAnimationFrame = prevRAF;
            (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCAF;
        }
    });
});

describe("Parcheo incremental O(|subárbol|) / O(1) en updateDataModel", () => {
    function buildSizedSurface(fieldCount: number) {
        const dataModel: Record<string, unknown> = { target: "v0" };
        for (let i = 0; i < fieldCount; i++) {
            dataModel[`f${i}`] = i;
        }
        let mounts = 0;
        let opsInLastPatch = 0;
        let rec: ReturnType<typeof createReconciler> | null = null;
        const surface = createA2uiSurface("bench", {
            mount: (m) => {
                mounts++;
                rec = createReconciler({
                    ir: m.document,
                    signals: m.signals,
                    handlers: m.handlers,
                    emit: () => {
                        opsInLastPatch++;
                    },
                });
                return {
                    destroy: () => {
                        rec?.dispose();
                        rec = null;
                    },
                };
            },
        });
        surface.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "bench",
                catalogId: A2UI_BASIC_CATALOG_V1,
                dataModel,
                components: [
                    { id: "root", component: "Column", children: ["t"] },
                    { id: "t", component: "Text", text: { "@path": "/target" } },
                ],
            },
        });
        return {
            surface,
            getMounts: () => mounts,
            patchTarget: (val: string) => {
                opsInLastPatch = 0;
                const t0 = performance.now();
                surface.apply({
                    version: "1.0",
                    updateDataModel: { surfaceId: "bench", path: "/target", value: val },
                });
                const ms = performance.now() - t0;
                return { ms, ops: opsInLastPatch };
            },
        };
    }

    it("mantiene 1 op de render, 1 montaje y tiempo sub-milisegundo constante entre 100, 1.000 y 10.000 campos", () => {
        const s100 = buildSizedSurface(100);
        const s1k = buildSizedSurface(1_000);
        const s10k = buildSizedSurface(10_000);

        // Warm-up
        s100.patchTarget("w");
        s1k.patchTarget("w");
        s10k.patchTarget("w");

        const ITERS = 50;
        const measure = (h: ReturnType<typeof buildSizedSurface>) => {
            let totalMs = 0;
            let lastOps = 0;
            for (let i = 0; i < ITERS; i++) {
                const r = h.patchTarget(`v${i}`);
                totalMs += r.ms;
                lastOps = r.ops;
            }
            return { avgMs: totalMs / ITERS, ops: lastOps, mounts: h.getMounts() };
        };

        const m100 = measure(s100);
        const m1k = measure(s1k);
        const m10k = measure(s10k);

        expect(m100.mounts).toBe(1);
        expect(m1k.mounts).toBe(1);
        expect(m10k.mounts).toBe(1);
        expect(m100.ops).toBe(1);
        expect(m1k.ops).toBe(1);
        expect(m10k.ops).toBe(1);
        // En O(1) por path, 10.000 campos debe permanecer muy por debajo de 1 ms/parche
        // (antes del fix con flattenModel O(N) subía a ~7,36 ms/parche).
        expect(m10k.avgMs).toBeLessThan(0.5);

        s100.surface.destroy();
        s1k.surface.destroy();
        s10k.surface.destroy();
    });

    it("takeDataDelta limpia claves anidadas al borrar objetos (v1.0 null) o acortar arrays", () => {
        const r = createA2uiRenderer();
        r.apply({
            version: "1.0",
            createSurface: {
                surfaceId: "s",
                catalogId: A2UI_BASIC_CATALOG_V1,
                dataModel: {
                    user: { name: "Ana", role: "ops" },
                    items: ["a", "b", "c"],
                    untouched: 999,
                },
                components: [
                    { id: "root", component: "Column", children: ["t"] },
                    { id: "t", component: "Text", text: { "@path": "/user/name" } },
                ],
            },
        });
        r.takeDataDelta("s");

        // Parche en hoja: NO toca `untouched` ni `items`
        r.apply({
            version: "1.0",
            updateDataModel: { surfaceId: "s", path: "/user/name", value: "Eva" },
        });
        const d1 = r.takeDataDelta("s");
        expect(d1?.changed["user.name"]).toBe("Eva");
        expect(d1?.changed["untouched"]).toBeUndefined();
        expect(d1?.removed).toEqual([]);

        // Borrado de objeto completo en v1.0 (`value: null`) limpia hoja + sub-claves
        r.apply({
            version: "1.0",
            updateDataModel: { surfaceId: "s", path: "/user", value: null },
        });
        const d2 = r.takeDataDelta("s");
        expect(d2?.removed.sort()).toEqual(["user", "user.name", "user.role"]);

        // Contracción de array limpia índices desaparecidos
        r.apply({
            version: "1.0",
            updateDataModel: { surfaceId: "s", path: "/items", value: ["x"] },
        });
        const d3 = r.takeDataDelta("s");
        expect(d3?.changed["items.0"]).toBe("x");
        expect(d3?.removed.sort()).toEqual(["items.1", "items.2"]);
    });
});
