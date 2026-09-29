// UIThreadRunner JS-side (ADR-0087/R6.2): registry compositor + runner
// sobre un bridge sintético — mismo contrato wire que el host Android
// (specJson / __elur_uiwk). DOM-free salvo el runner fallback, que es
// un MainThreadRunner con frame source manual.

import { describe, expect, it } from "vitest";
import { signal } from "@elurjs/core/signals";
import { worklet } from "../../src/animations/worklet";
import { createMainThreadRunner } from "../../src/animations/runner";
import { createUiThreadRunner, type UiWorkletBridge } from "../../src/animations/uiRunner";
import {
    uiBindAdd,
    uiBindCollect,
    uiBindDrop,
    uiBindDropNode,
    uiBindSize,
} from "../../src/animations/uiBindings";
import { registerSignalName } from "../../src/ir/signal-names";
import { uiScrollAdd, uiScrollDrop } from "../../src/animations/scrollWorklets";
import { uiGestureAdd, uiGestureDrop } from "../../src/animations/gestureWorklets";

function fakeBridge() {
    const started: string[] = [];
    const cancelled: string[] = [];
    const synced: Array<[string, number]> = [];
    let resets = 0;
    const bridge: UiWorkletBridge = {
        uiWorkletStart: (j) => started.push(j),
        uiWorkletCancel: (id) => cancelled.push(id),
        uiWorkletSyncSignal: (n, v) => synced.push([n, v]),
        uiWorkletReset: () => resets++,
    };
    return { bridge, started, cancelled, synced, resets: () => resets };
}

function manualFallback() {
    const cbs: Array<(t: number) => void> = [];
    const runner = createMainThreadRunner((cb) => cbs.push(cb));
    return { runner, fire: (t: number) => { const q = cbs.splice(0); for (const cb of q) cb(t); } };
}

describe("uiBindings registry", () => {
    it("registra signal→[viewId,clave] solo whitelist y limpia", () => {
        uiBindAdd("s0", 7, "opacity");
        uiBindAdd("s0", 7, "translateY");
        uiBindAdd("s0", 9, "opacity");
        uiBindAdd("s1", 7, "rotate");
        expect(uiBindCollect(["s0"])).toEqual({
            s0: [[7, "opacity"], [7, "translateY"], [9, "opacity"]],
        });
        expect(uiBindCollect(["s0", "s1"]).s1).toEqual([[7, "rotate"]]);
        expect(uiBindCollect(["nope"])).toEqual({});
        uiBindDrop("s0", 7, "opacity");
        expect(uiBindCollect(["s0"]).s0).toEqual([[7, "translateY"], [9, "opacity"]]);
        uiBindDropNode(9);
        expect(uiBindCollect(["s0"]).s0).toEqual([[7, "translateY"]]);
        uiBindDropNode(7);
        expect(uiBindSize()).toBe(0);
    });
});

describe("createUiThreadRunner", () => {
    it("worklet sin binds compositor → fallback declarado (MainThreadRunner)", () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        const fb = manualFallback();
        const runner = createUiThreadRunner(bridge, fb.runner);
        runner.animate(wk, { duration: 100 });
        expect(started.length).toBe(0);      // nada cruzó al contexto UI
        fb.fire(0); fb.fire(50);
        expect(s.value).toBeGreaterThan(0);  // corrió en el fallback
    });

    it("worklet elegible: spec serializable con capture/binds/values", () => {
        const s = signal(0.2);
        registerSignalName(s, "sA");
        uiBindAdd("sA", 42, "opacity");
        const wk = worklet((t) => { s.value = 1 - t; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        const fb = manualFallback();
        const runner = createUiThreadRunner(bridge, fb.runner);
        const h = runner.animate(wk, { duration: 200 });
        expect(started.length).toBe(1);
        const spec = JSON.parse(started[0]);
        expect(spec.src).toContain("s.value");
        expect(spec.capture).toEqual({ s: "sA" });
        expect(spec.binds).toEqual({ sA: [[42, "opacity"]] });
        expect(spec.values).toEqual({ sA: 0.2 });
        expect(spec.timing).toEqual({ duration: 200 });
        // done → finals sync back al signal real + resolve
        runner.onResult({ id: spec.id, status: "done", finals: { sA: 0.0 } });
        return expect(h.finished).resolves.toBeUndefined()
            .then(() => expect(s.value).toBe(0.0))
            .finally(() => uiBindDropNode(42));
    });

    it("cancel() → reject + cancel nativo; 'cancelled' tardío aplica finals del corte", async () => {
        const s = signal(0);
        registerSignalName(s, "sB");
        uiBindAdd("sB", 1, "scaleX");
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, started, cancelled } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        const h = runner.animate(wk);
        const id = JSON.parse(started[0]).id as string;
        h.cancel();
        expect(cancelled).toEqual([id]);
        await expect(h.finished).rejects.toThrow("cancelled");
        // El host responde "cancelled" con los finals del punto de
        // corte — el modelo refleja dónde quedó la vista (tombstone).
        runner.onResult({ id, status: "cancelled", finals: { sB: 0.42 } });
        expect(s.value).toBe(0.42);
        // Tras el tombstone consumido, otro result del mismo id es
        // id desconocido → no-op.
        runner.onResult({ id, status: "done", finals: { sB: 9 } });
        expect(s.value).toBe(0.42);
        uiBindDropNode(1);
    });

    it("watch propaga writes main→UI via uiWorkletSyncSignal", async () => {
        const s = signal(1);
        registerSignalName(s, "sC");
        uiBindAdd("sC", 5, "rotate");
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, synced, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        runner.animate(wk);
        const id = JSON.parse(started[0]).id as string;
        s.value = 7;
        await Promise.resolve();
        expect(synced).toEqual([["sC", 7]]);
        runner.onResult({ id, status: "done", finals: { sC: 7 } });
        s.value = 9;
        await Promise.resolve();
        expect(synced.length).toBe(1); // slot cerrado — sin sync tardío
        uiBindDropNode(5);
    });

    it("dispose() → reset nativo + todas las pending rechazan", async () => {
        const s = signal(0);
        registerSignalName(s, "sD");
        uiBindAdd("sD", 3, "translateX");
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, resets } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        const h = runner.animate(wk);
        runner.dispose();
        expect(resets()).toBe(1);
        await expect(h.finished).rejects.toThrow("session reset");
        uiBindDropNode(3);
    });

    it("spring elegible → spec kind:spring con física paramétrica", async () => {
        const s = signal(5);
        registerSignalName(s, "sF");
        uiBindAdd("sF", 8, "translateX");
        const { bridge, started } = fakeBridge();
        const fb = manualFallback();
        const runner = createUiThreadRunner(bridge, fb.runner);
        const h = runner.spring(s, 100, { stiffness: 200, damping: 15, velocity: 3 });
        expect(started.length).toBe(1);
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("spring");
        expect(spec.src).toBeUndefined();          // driver paramétrico — sin src
        expect(spec.capture).toEqual({ s: "sF" });
        expect(spec.binds).toEqual({ sF: [[8, "translateX"]] });
        expect(spec.values).toEqual({ sF: 5 });
        expect(spec.spring).toEqual({
            to: 100, stiffness: 200, damping: 15, mass: 1, velocity: 3, epsilon: 0.01,
        });
        runner.onResult({ id: spec.id, status: "done", finals: { sF: 100 } });
        await expect(h.finished).resolves.toBeUndefined();
        expect(s.value).toBe(100);                 // reposo clava `to`
        uiBindDropNode(8);
    });

    it("spring sin binds → fallback declarado", () => {
        const s = signal(0);
        registerSignalName(s, "sG");               // sin uiBindAdd → no elegible
        const { bridge, started } = fakeBridge();
        const fb = manualFallback();
        const runner = createUiThreadRunner(bridge, fb.runner);
        runner.spring(s, 50);
        expect(started.length).toBe(0);            // nada cruzó al contexto UI
        fb.fire(0); fb.fire(16); fb.fire(32);
        expect(s.value).toBeGreaterThan(0);        // física del MainThreadRunner
    });

    it("spring cancel → tombstone recibe finals del corte", async () => {
        const s = signal(0);
        registerSignalName(s, "sH");
        uiBindAdd("sH", 2, "scaleY");
        const { bridge, started, cancelled } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        const h = runner.spring(s, 80);
        const id = JSON.parse(started[0]).id as string;
        h.cancel();
        expect(cancelled).toEqual([id]);
        await expect(h.finished).rejects.toThrow("cancelled");
        runner.onResult({ id, status: "cancelled", finals: { sH: 37.5 } });
        expect(s.value).toBe(37.5);                // el modelo refleja el punto de corte
        uiBindDropNode(2);
    });

    it("result tardío de sesión muerta no toca worklets del runner nuevo", async () => {
        const s = signal(0);
        registerSignalName(s, "sE");
        uiBindAdd("sE", 4, "opacity");
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        const old = createUiThreadRunner(bridge, manualFallback().runner);
        const hOld = old.animate(wk);
        const oldId = JSON.parse(started[0]).id as string;
        old.dispose();
        hOld.finished.catch(() => { });
        // Nueva sesión: runner nuevo, ids no reciclados (seq global).
        const runner2 = createUiThreadRunner(bridge, manualFallback().runner);
        const hNew = runner2.animate(wk);
        const newId = JSON.parse(started[1]).id as string;
        expect(newId).not.toBe(oldId);
        // El "done" de la sesión vieja llega al runner nuevo — id
        // desconocido → descartado; el worklet nuevo sigue vivo.
        runner2.onResult({ id: oldId, status: "done", finals: { sE: 99 } });
        runner2.onResult({ id: newId, status: "done", finals: { sE: 0.5 } });
        await expect(hNew.finished).resolves.toBeUndefined();
        expect(s.value).toBe(0.5); // el final aplicado es el de la sesión nueva
        uiBindDropNode(4);
    });

    it("conflicto compositor: dos worklets sobre el mismo (viewId,key) → warn una vez por par", () => {
        const s1 = signal(0); registerSignalName(s1, "sW1");
        const s2 = signal(0); registerSignalName(s2, "sW2");
        uiBindAdd("sW1", 42, "translateX");
        uiBindAdd("sW2", 42, "translateX");
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: unknown) => { warns.push(String(m)); };
        try {
            const { bridge, started } = fakeBridge();
            const runner = createUiThreadRunner(bridge, manualFallback().runner);
            const h1 = runner.animate(worklet((t) => { s1.value = t; }, { signals: { s1 } }));
            const h2 = runner.animate(worklet((t) => { s2.value = t; }, { signals: { s2 } }));
            h1.finished.catch(() => { });
            h2.finished.catch(() => { });
            expect(started.length).toBe(2);
            const conflicts = warns.filter((w) => w.includes("conflicto compositor"));
            expect(conflicts.length).toBe(1);
            expect(conflicts[0]).toContain("42:translateX");
            // El done del primero libera su claim — un tercer worklet
            // conflicta con el segundo (aún vivo), no con el muerto.
            const id1 = JSON.parse(started[0]).id as string;
            runner.onResult({ id: id1, status: "done", finals: { sW1: 1 } });
            const s3 = signal(0); registerSignalName(s3, "sW3");
            uiBindAdd("sW3", 42, "translateX");
            runner.animate(worklet((t) => { s3.value = t; }, { signals: { s3 } }))
                .finished.catch(() => { });
            const conflicts2 = warns.filter((w) => w.includes("conflicto compositor"));
            expect(conflicts2.length).toBe(2);
            runner.dispose();
        } finally {
            console.warn = origWarn;
            uiBindDropNode(42);
        }
    });

    it("mismo spec con targets distintos no auto-conflicta", () => {
        const s = signal(0); registerSignalName(s, "sW4");
        uiBindAdd("sW4", 42, "translateX");
        uiBindAdd("sW4", 43, "opacity");
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: unknown) => { warns.push(String(m)); };
        try {
            const { bridge } = fakeBridge();
            const runner = createUiThreadRunner(bridge, manualFallback().runner);
            runner.animate(worklet((t) => { s.value = t; }, { signals: { s } }))
                .finished.catch(() => { });
            expect(warns.filter((w) => w.includes("conflicto")).length).toBe(0);
            runner.dispose();
        } finally {
            console.warn = origWarn;
            uiBindDropNode(42);
            uiBindDropNode(43);
        }
    });
});

describe("scroll-worklets (ADR-0087 §scroll)", () => {
    it("uiScrollAdd → spec kind:scroll con signal __scroll_<nodeId>", () => {
        const s = signal(0);
        registerSignalName(s, "sP");
        uiBindAdd("sP", 3, "translateY");
        const wk = worklet((y) => { s.value = -y * 0.5; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        createUiThreadRunner(bridge, manualFallback().runner);
        uiScrollAdd(12, wk);
        expect(started.length).toBe(1);
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("scroll");
        expect(spec.scroll).toBe("__scroll_12");
        expect(spec.src).toBe(wk.src);
        expect(spec.binds).toEqual({ sP: [[3, "translateY"]] });
        uiScrollDrop(12);
        uiBindDropNode(3);
    });

    it("scrollFx sin binds compositor no cruza al contexto UI", () => {
        const s = signal(0);
        registerSignalName(s, "sQ");           // sin uiBindAdd
        const wk = worklet((y) => { s.value = y; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        createUiThreadRunner(bridge, manualFallback().runner);
        uiScrollAdd(5, wk);
        expect(started.length).toBe(0);        // nada cruzó
        uiScrollDrop(5);
    });

    it("uiScrollDrop → cancel al host; mount previo al install se drena", async () => {
        const s = signal(0);
        registerSignalName(s, "sR");
        uiBindAdd("sR", 8, "opacity");
        const wk = worklet((y) => { s.value = y; }, { signals: { s } });
        uiScrollAdd(20, wk);                    // nodo montado ANTES del runner
        const { bridge, started, cancelled } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        expect(started.length).toBe(1);         // drenado en el install
        const id = JSON.parse(started[0]).id as string;
        uiScrollDrop(20);                       // destroy del nodo lista
        expect(cancelled).toEqual([id]);
        runner.dispose();
        uiBindDropNode(8);
    });

    it("dispose desuscribe — adds posteriores no emiten specs", () => {
        const s = signal(0);
        registerSignalName(s, "sS");
        uiBindAdd("sS", 6, "scaleX");
        const wk = worklet((y) => { s.value = y; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        runner.dispose();
        uiScrollAdd(30, wk);
        expect(started.length).toBe(0);
        uiScrollDrop(30);
        uiBindDropNode(6);
    });
});

describe("gesture-worklets (ADR-0087 §gestures)", () => {
    it("uiGestureAdd → spec kind:drag con drag:nodeId", () => {
        const s = signal(0);
        registerSignalName(s, "sD1");
        uiBindAdd("sD1", 7, "translateX");
        const wk = worklet(
            (dx, dy) => { s.value = dx + dy; },
            { signals: { s } },
        );
        const { bridge, started } = fakeBridge();
        createUiThreadRunner(bridge, manualFallback().runner);
        uiGestureAdd(55, wk);
        expect(started.length).toBe(1);
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("drag");
        expect(spec.drag).toBe(55);
        expect(spec.src).toBe(wk.src);
        expect(spec.binds).toEqual({ sD1: [[7, "translateX"]] });
        uiGestureDrop(55);
        uiBindDropNode(7);
    });

    it("dragFx sin binds compositor no cruza; drop cancela el vivo", () => {
        const s = signal(0);
        registerSignalName(s, "sD2");
        const wk = worklet((dx) => { s.value = dx; }, { signals: { s } });
        const { bridge, started, cancelled } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        uiGestureAdd(60, wk);                      // sin binds → no cruza
        expect(started.length).toBe(0);
        uiBindAdd("sD2", 9, "translateY");
        uiGestureAdd(61, wk);                      // ahora sí
        expect(started.length).toBe(1);
        const id = JSON.parse(started[0]).id as string;
        uiGestureDrop(61);                         // destroy del nodo
        expect(cancelled).toEqual([id]);
        runner.dispose();
        uiGestureDrop(60);
        uiBindDropNode(9);
    });
});

describe("bind-worklets (ADR-0087 §bind)", () => {
    it("uiBindWkAdd → spec kind:bind con list:nodeId aunque no haya binds", async () => {
        const { uiBindWkAdd, uiBindWkDrop } =
            await import("../../src/animations/bindWorklets");
        const wk = worklet(
            (pos: number, row: { translateX: number }) => {
                row.translateX = (pos % 2) * 28;
            },
            {},
        );
        const { bridge, started, cancelled } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        uiBindWkAdd(77, wk);
        expect(started.length).toBe(1);            // cruza SIN binds compositor
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("bind");
        expect(spec.list).toBe(77);
        expect(spec.src).toBe(wk.src);
        uiBindWkDrop(77);                          // destroy de la lista
        expect(cancelled).toEqual([spec.id]);
        runner.dispose();
    });

    it("rowFx previo al install se drena; signals opcionales con binds", async () => {
        const { uiBindWkAdd, uiBindWkDrop } =
            await import("../../src/animations/bindWorklets");
        const s = signal(0);
        registerSignalName(s, "sB1");
        uiBindAdd("sB1", 4, "opacity");
        const wk = worklet(
            (pos: number, row: { opacity: number }) => { s.value = pos; row.opacity = 1; },
            { signals: { s } },
        );
        uiBindWkAdd(88, wk);                       // antes del runner
        const { bridge, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        expect(started.length).toBe(1);            // drenado en install
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("bind");
        expect(spec.binds).toEqual({ sB1: [[4, "opacity"]] });
        runner.dispose();
        uiBindWkDrop(88);
        uiBindDropNode(4);
    });
});

describe("cesm en specs (ADR-0087 §cesm)", () => {
    it("worklet con cesm:{} → spec.cesm alias→región + bag como último arg", () => {
        const s = signal(0);
        registerSignalName(s, "sC1");
        uiBindAdd("sC1", 6, "opacity");
        const wk = worklet(
            (t: number, R?: { pts: { get(i: number): number } }) => {
                s.value = R ? R.pts.get(0) : t;
            },
            { signals: { s }, cesm: { pts: "ui:points" } },
        );
        const { bridge, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        runner.animate(wk, { duration: 100 }).finished.catch(() => { });
        const spec = JSON.parse(started[0]);
        expect(spec.cesm).toEqual({ pts: "ui:points" });
        runner.dispose();
        uiBindDropNode(6);
    });

    it("MainThreadRunner pasa bag de regiones (proyección real o neutra)", () => {
        let seen: number | undefined;
        const wk = worklet(
            (t: number, R?: { missing: { get(i: number): number } }) => {
                // Sin host CESM en jsdom → attachSharedRegion null →
                // región neutra: get() = 0 (misma regla que la UI).
                seen = R ? R.missing.get(0) : -1;
            },
            { cesm: { missing: "nope:region" } },
        );
        const fb = manualFallback();
        fb.runner.animate(wk, { duration: 50 });
        fb.fire(0); fb.fire(25);
        expect(seen).toBe(0);                      // neutra — no crash
    });
});

describe("composición seq (ADR-0089 §sequence)", () => {
    it("sequence() → UN spec kind:seq con steps serializados y unión de binds", async () => {
        const s1 = signal(0);
        registerSignalName(s1, "sQ1");
        const s2 = signal(0);
        registerSignalName(s2, "sQ2");
        uiBindAdd("sQ1", 10, "translateX");
        uiBindAdd("sQ2", 10, "opacity");
        const wk = worklet((t) => { s1.value = t; }, { signals: { s1 } });
        const { bridge, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        const h = runner.sequence!([
            { kind: "animate", wk, timing: { duration: 100 } },
            { kind: "spring", signal: s2, to: 0.5, config: { stiffness: 99 } },
        ], 2);
        expect(started.length).toBe(1);
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("seq");
        expect(spec.iterations).toBe(2);
        expect(spec.steps.length).toBe(2);
        expect(spec.steps[0].kind).toBe("animate");
        expect(spec.steps[0].capture).toEqual({ s1: "sQ1" });
        expect(spec.steps[0].timing).toEqual({ duration: 100 });
        expect(spec.steps[1].kind).toBe("spring");
        expect(spec.steps[1].name).toBe("sQ2");
        expect(spec.steps[1].spring.to).toBe(0.5);
        expect(spec.steps[1].spring.stiffness).toBe(99);
        // La unión de binds viaja en el spec — los claims cubren ambos
        expect(spec.binds).toEqual({
            sQ1: [[10, "translateX"]],
            sQ2: [[10, "opacity"]],
        });
        expect(spec.values.sQ1).toBe(0);
        expect(spec.values.sQ2).toBe(0);
        runner.onResult({
            id: spec.id, status: "done",
            finals: { sQ1: 0.9, sQ2: 0.5 },
        });
        await expect(h.finished).resolves.toBeUndefined();
        expect(s1.value).toBe(0.9);              // finals de TODAS las signals
        expect(s2.value).toBe(0.5);
        uiBindDropNode(10);
    });

    it("sequence() cancela como unidad — un solo uiWorkletCancel", async () => {
        const s = signal(0);
        registerSignalName(s, "sQ3");
        uiBindAdd("sQ3", 11, "translateX");
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, started, cancelled } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        const h = runner.sequence!([
            { kind: "animate", wk, timing: { duration: 100 } },
            { kind: "animate", wk, timing: { duration: 100 } },
        ]);
        const id = JSON.parse(started[0]).id as string;
        h.cancel();
        expect(cancelled).toEqual([id]);
        await expect(h.finished).rejects.toThrow("cancelled");
        runner.onResult({ id, status: "cancelled", finals: { sQ3: 0.3 } });
        expect(s.value).toBe(0.3);
        uiBindDropNode(11);
    });

    it("sequence sin binds compositor → encadenamiento JS en el fallback", async () => {
        const s = signal(0);
        const wk = worklet((t) => { s.value = t; }, { signals: { s } });
        const { bridge, started } = fakeBridge();
        const fb = manualFallback();
        const runner = createUiThreadRunner(bridge, fb.runner);
        const h = runner.sequence!([
            { kind: "animate", wk, timing: { duration: 100, easing: "linear" } },
            { kind: "animate", wk, timing: { duration: 100, easing: "linear" } },
        ]);
        expect(started.length).toBe(0);          // nada cruzó como seq
        fb.fire(0); fb.fire(100);
        await Promise.resolve();
        fb.fire(150); fb.fire(250);
        await expect(h.finished).resolves.toBeUndefined();
    });

    it("un conflicto con un spec vivo lo clama la seq por su unión", () => {
        const s1 = signal(0); registerSignalName(s1, "sQ4");
        const s2 = signal(0); registerSignalName(s2, "sQ5");
        uiBindAdd("sQ4", 20, "translateX");
        uiBindAdd("sQ5", 20, "translateX");
        const wk1 = worklet((t) => { s1.value = t; }, { signals: { s1 } });
        const wk2 = worklet((t) => { s2.value = t; }, { signals: { s2 } });
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (m: unknown) => { warns.push(String(m)); };
        try {
            const { bridge, started } = fakeBridge();
            const runner = createUiThreadRunner(bridge, manualFallback().runner);
            runner.sequence!([{ kind: "animate", wk: wk1 }])
                .finished.catch(() => { });
            // Un animate posterior sobre el mismo (viewId,key) conflicta
            // contra la seq — claim activo de la unión.
            runner.animate(wk2).finished.catch(() => { });
            expect(started.length).toBe(2);
            expect(warns.filter((w) => w.includes("conflicto compositor")).length).toBe(1);
            runner.dispose();
        } finally {
            console.warn = origWarn;
            uiBindDropNode(20);
        }
    });
});

describe("drag release-settle (ADR-0089 §gestures)", () => {
    it("worklet con release → spec.release con nombres locales + spring", () => {
        const pos = signal(0);
        registerSignalName(pos, "sR1");
        uiBindAdd("sR1", 30, "translateX");
        const anch = signal(0);
        const to = signal(0);
        const gone = signal(0);
        const wk = worklet(
            (dx, _dy, p) => {
                if (p === 1) { anch.value = pos.value; return; }
                pos.value = anch.value + dx;
            },
            {
                signals: { pos, anch, gone, to },
                release: {
                    drive: "pos", target: "to", commit: "gone",
                    spring: { stiffness: 140, damping: 16 },
                },
            },
        );
        const { bridge, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        uiGestureAdd(70, wk);
        expect(started.length).toBe(1);
        const spec = JSON.parse(started[0]);
        expect(spec.kind).toBe("drag");
        expect(spec.release).toEqual({
            drive: "pos", target: "to", commit: "gone",
            spring: { stiffness: 140, damping: 16 },
        });
        expect(spec.capture).toEqual({
            pos: "sR1", anch: "anch", gone: "gone", to: "to",
        });
        uiGestureDrop(70);
        runner.dispose();
        uiBindDropNode(30);
    });

    it("swipeDismiss construye el worklet: signals + release + src con umbrales", async () => {
        const { swipeDismiss } =
            await import("../../src/animations/gestureWorklets");
        const pos = signal(0);
        registerSignalName(pos, "sR2");
        uiBindAdd("sR2", 31, "translateX");
        const gone = signal(0);
        let dismissed = 0;
        const wk = swipeDismiss({
            signal: pos, dismissed: gone,
            threshold: 80, offscreen: 300, fling: 500,
            spring: { stiffness: 150 },
            onDismiss: () => { dismissed++; },
        });
        expect(Object.keys(wk.signals).sort())
            .toEqual(["anch", "gone", "pos", "to"]);
        expect(wk.release).toEqual({
            drive: "pos", target: "to", commit: "gone",
            spring: { stiffness: 150 },
        });
        expect(wk.src).toContain("80");
        expect(wk.src).toContain("300");
        expect(wk.src).toContain("500");
        expect(wk.src).toContain("anch.value");
        // El spec drag que emite el runner lleva el release
        const { bridge, started } = fakeBridge();
        const runner = createUiThreadRunner(bridge, manualFallback().runner);
        uiGestureAdd(71, wk);
        const spec = JSON.parse(started[0]);
        expect(spec.release.drive).toBe("pos");
        // finals con gone=1 → applyFinals escribe dismissed → watch → onDismiss
        runner.onResult({
            id: spec.id, status: "done",
            finals: { sR2: 300, gone: 1 },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(dismissed).toBe(1);
        uiGestureDrop(71);
        runner.dispose();
        uiBindDropNode(31);
    });
});
