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
