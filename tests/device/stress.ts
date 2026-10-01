// tests/device/stress.ts — suite de estrés on-device (ui`` end-to-end).
// Corre al evaluarse el bundle:
//   am start -e appAsset elurStress.js -e benchmark true
// Reporta por console.log → logcat líneas "[stress] k=v …".
// Sin logging por frame (DoD): en benchmark mode el renderer silencia
// [binary-perf]; el desglose JS/encode/JNI sale de contadores agregados.
//
// IdMap COMPARTIDO entre reconcilers (mismo patrón que ScreenHost:
// idPrefix por sección) — sin él cada raíz pediría id=1 (el container)
// y los ids colisionarían entre escenarios.

import { signal, batch } from "@elurjs/core/signals";
import { ui, repeat } from "../../src/ir/ui";
import type { UIResult } from "../../src/ir/ui";
import { createReconciler } from "../../src/reconciler/reconciler";
import { createEmbeddedHost } from "../../src/backends/android";
import { createRouter, defineRoutes, defineShells } from "../../src/router";
import { createScreenHost } from "../../src/router/screen-host";
import type { ScreenCtx } from "../../src/router/screen-host";
import { worklet, animate, withSpring, getWorkletRunner } from "../../src/animations/index";
import { createIdMap } from "../../src/transport/format";
import type { DisplayOp } from "../../src/transport/format";

declare const ElurBridge: {
    flushOps?(frame: number, ops: DisplayOp[]): void;
    flushBinary?(bytes: ArrayBuffer): void;
    flush(json: string): void;
    requestFrame?(): void;
};

// Wrap del cruce JS→nativo: separa encode+JNI (flushOps) del trabajo JS
// (reconcile/emit). Resolución ms — válido agregado sobre cientos de calls.
let jniMs = 0;
let jniCalls = 0;
let jniOps = 0;
const rawFlushOps = ElurBridge.flushOps?.bind(ElurBridge);
if (rawFlushOps) {
    ElurBridge.flushOps = (f: number, ops: DisplayOp[]) => {
        const t = Date.now();
        rawFlushOps(f, ops);
        jniMs += Date.now() - t;
        jniCalls++;
        jniOps += ops.length;
    };
}

let opsEmitted = 0;
const handlers: Record<string, (e?: unknown) => void> = {};
const host = createEmbeddedHost(handlers);
const emit = (op: DisplayOp) => {
    opsEmitted++;
    host.emit(op);
};

const now = () => Date.now();
const results: string[] = [];
const log = (m: string) => {
    results.push(m);
    console.log(`[stress] ${m}`);
};
const nextFrame = () =>
    new Promise<void>((res) => {
        const r = getWorkletRunner();
        if (r) r.schedule(() => res());
        else res();
    });
const settle = async (frames = 3) => {
    for (let i = 0; i < frames; i++) await nextFrame();
};

// Cada sección monta bajo el container (id=1) con prefijo propio —
// ids únicos en todo el run, igual que las entries de ScreenHost.
const sharedIds = createIdMap();
let attachIndex = 0;
function mountSection(prefix: string, doc: UIResult, rootKey: string) {
    const rec = createReconciler({
        ir: doc.document,
        signals: doc.signals,
        emit,
        handlers: doc.handlers,
        keyFns: doc.keyFns,
        factories: doc.factories,
        idMap: sharedIds,
        idPrefix: prefix,
    });
    const rootId = sharedIds.get(prefix + rootKey);
    if (rootId !== undefined && rootId !== 1) {
        emit({ op: "insert-child", parentId: 1, childId: rootId, index: attachIndex++ });
    }
    return rec;
}

async function scenario(name: string, fn: () => Promise<void> | void) {
    opsEmitted = 0;
    jniMs = 0;
    jniCalls = 0;
    jniOps = 0;
    const t0 = now();
    await fn();
    host.flush();
    log(
        `${name} wall=${now() - t0}ms ops=${opsEmitted} ` +
        `jniCalls=${jniCalls} jniOps=${jniOps} jniMs=${jniMs}`,
    );
}

async function main() {
    log("START — pipeline ui-template→reconcile→DL→JNI (1flush/microtask)");

    // S1 — mount-500: árbol grande vía ui`` + repeat (rows con switch, text
    // ligado y button). Mide build+reconcile y encode+JNI del primer frame.
    const ROWS = 500;
    type Row = { id: number; label: string; on: boolean };
    const rows = signal<Row[]>(
        Array.from({ length: ROWS }, (_, i) => ({ id: i, label: `fila ${i}`, on: i % 3 === 0 })),
    );
    const doc = ui`
        <column id="s1root">
            <text as="h1">Stress</text>
            <scroll-view style=${{ flexGrow: 1 }}>
                ${repeat({
        items: rows,
        key: (r) => String(r.id),
        render: (r) => ui`
                        <row style=${{ gap: 8, padding: 10, alignItems: "center" }}>
                            <switch checked=${r.on}/>
                            <text style=${{ flexGrow: 1, flexShrink: 1 }}>${r.label}</text>
                            <button @press=${() => { }}><text>+</text></button>
                        </row>
                    `,
    })}
            </scroll-view>
        </column>
    `;
    let rec: ReturnType<typeof createReconciler> | undefined;
    await scenario("mount-500", () => {
        const t0 = now();
        rec = mountSection("s1", doc, "s1root");
        const t1 = now();
        host.flush();
        log(`mount-500.build+reconcile=${t1 - t0}ms flush=${now() - t1}ms`);
    });
    await settle();

    // S2 — burst-300: 300 signals independientes → un batch → un flush.
    const N2 = 300;
    const burstSigs = Array.from({ length: N2 }, (_, i) => signal(`b${i}`));
    const burstDoc = ui`<column id="s2root" style=${{ height: 1, opacity: 0 }}></column>`;
    for (const s of burstSigs) {
        const p = ui`<text>${s}</text>`;
        (burstDoc.document.root.children ??= []).push(p.document.root);
        Object.assign(burstDoc.signals, p.signals);
    }
    let burstRec: ReturnType<typeof createReconciler> | undefined;
    await scenario("burst-mount-300", () => {
        burstRec = mountSection("s2", burstDoc, "s2root");
        host.flush();
    });
    await settle();
    await scenario("burst-300x5", async () => {
        for (let round = 0; round < 5; round++) {
            const t0 = now();
            batch(() => {
                for (let i = 0; i < N2; i++) burstSigs[i].value = `b${i}·r${round}`;
            });
            const t1 = now();
            host.flush();
            log(`burst-300.r${round} writes+reconcile=${t1 - t0}ms flush=${now() - t1}ms`);
            await nextFrame();
        }
    });

    // S3 — flush-throughput: 2000 ciclos write+flush sobre 1 text ligado.
    // = coste productor por frame (emit + encode C++ + JNI marshal + post).
    const hot = signal(0);
    const hotDoc = ui`<column id="s3root"><text>${hot}</text></column>`;
    await scenario("hot-mount", () => {
        mountSection("s3", hotDoc, "s3root");
        host.flush();
    });
    await settle();
    await scenario("flush-2000", () => {
        const t0 = now();
        for (let i = 0; i < 2000; i++) {
            hot.value = i;
            host.flush();
        }
        log(`flush-2000.total=${now() - t0}ms → ${((now() - t0) / 2000).toFixed(3)}ms/flush`);
    });
    await settle();

    // S4 — keyed-churn: diff estructural sobre lista de 300 (remove mid +
    // add + rotate) — el algoritmo caliente del reconciler.
    type Ch = { id: number; label: string };
    let churnArr = Array.from({ length: 300 }, (_, i) => ({ id: i, label: `c${i}` }));
    const churn = signal<Ch[]>(churnArr);
    const churnDoc = ui`
        <column id="s4root" style=${{ height: 1, opacity: 0 }}>
            ${repeat({
        items: churn,
        key: (c) => String(c.id),
        render: (c) => ui`<row style=${{ padding: 4 }}><text>${c.label}</text></row>`,
    })}
        </column>
    `;
    await scenario("churn-mount-300", () => {
        mountSection("s4", churnDoc, "s4root");
        host.flush();
    });
    await settle();
    await scenario("churn-300x20", async () => {
        let nextId = 1000;
        for (let round = 0; round < 20; round++) {
            const t0 = now();
            // quita 30 del medio + 30 nuevos al final + rotación de 10
            const cut = churnArr.slice(0, 135).concat(churnArr.slice(165));
            const add = Array.from({ length: 30 }, () => ({ id: nextId, label: `n${nextId++}` }));
            churnArr = cut.concat(add);
            churnArr = churnArr.slice(10).concat(churnArr.slice(0, 10));
            churn.value = churnArr;
            const t1 = now();
            host.flush();
            log(`churn.r${round} diff=${t1 - t0}ms flush=${now() - t1}ms opsEmittedTotal=${opsEmitted}`);
            await nextFrame();
        }
    });

    // S5 — worklet-frames: 24 opacity ligados, un worklet los escribe por
    // frame durante ~2s. Mide fps reales (Choreographer) + ops/frame +
    // jniMs por frame — el loop de Capa 6 en MainThreadRunner.
    const N5 = 24;
    const opSigs = Array.from({ length: N5 }, () => signal(0.5));
    const animDoc = ui`<column id="s5root" style=${{ position: "absolute", top: 80, left: 0, right: 0 }}></column>`;
    for (const s of opSigs) {
        const p = ui`<row style=${{ opacity: s, height: 8, backgroundColor: "#963" }}/>`;
        (animDoc.document.root.children ??= []).push(p.document.root);
        Object.assign(animDoc.signals, p.signals);
    }
    await scenario("worklet-mount-24", () => {
        mountSection("s5", animDoc, "s5root");
        host.flush();
    });
    await settle();
    await scenario("worklet-2s", async () => {
        let frames = 0;
        const wk = worklet(
            (t: number) => {
                frames++;
                for (let i = 0; i < opSigs.length; i++) {
                    opSigs[i].value = 0.3 + 0.7 * Math.abs(Math.sin(t * Math.PI + i * 0.2));
                }
            },
            // opSigs se lee por índice (opSigs[i].value) — no encaja en
            // signals:{} (tabla nombre→signal). Sus binds son de opacity
            // (compositor), pero el spec solo declararía las signals que
            // viajan por nombre; como frames/opSigs/now son capturas de
            // closure main-only, van explícitas por __mainCaptures.
            { signals: {}, __mainCaptures: ["frames", "opSigs", "now"] },
        );
        const t0 = now();
        const h = animate(wk, { duration: 2000 });
        await h?.finished;
        const wall = now() - t0;
        log(
            `worklet-2s.frames=${frames} fps=${(frames / (wall / 1000)).toFixed(1)} ` +
            `opsPerFrame=${frames > 0 ? (opsEmitted / frames).toFixed(1) : "?"}`,
        );
    });
    await settle();

    // S6 — spring-16: 16 springs concurrentes sobre `width` ligado —
    // cada write provoca relayout Yoga (camino caliente real).
    const N6 = 16;
    const txSigs = Array.from({ length: N6 }, () => signal(4));
    const springDoc = ui`<column id="s6root" style=${{ position: "absolute", top: 300, left: 0, right: 0 }}></column>`;
    for (const s of txSigs) {
        const p = ui`<row style=${{ width: s, height: 6, backgroundColor: "#369" }}/>`;
        (springDoc.document.root.children ??= []).push(p.document.root);
        Object.assign(springDoc.signals, p.signals);
    }
    await scenario("spring-mount-16", () => {
        mountSection("s6", springDoc, "s6root");
        host.flush();
    });
    await settle();
    await scenario("spring-16", async () => {
        const t0 = now();
        const handles = txSigs.map((s, i) =>
            withSpring(s, 40 + i * 10, { stiffness: 120, damping: 12 }),
        );
        await Promise.all(handles.map((h) => h?.finished ?? Promise.resolve()));
        log(`spring-16.settle=${now() - t0}ms`);
    });
    await settle();

    // S8 — destroy: detach + delete del subtree de 500 filas (teardown real
    // — dispose() del reconciler no emite ops, solo corre disposes).
    // Antes de nav: s1root es id=1 (container/g_root); al morir g_root
    // queda null y el shell de ScreenHost lo reclama → las screens del
    // storm se lay out de verdad (con parentId=1 huérfano no lo harían).
    await scenario("destroy-500", () => {
        const t0 = now();
        rec?.detachFromParent("s1root");
        rec?.destroyNode("s1root");
        const t1 = now();
        host.flush();
        log(`destroy-500.emitDetachDelete=${t1 - t0}ms flush=${now() - t1}ms`);
    });
    void burstRec;

    // S7 — nav-storm: router + ScreenHost (shell stack); /b es pesada
    // (repeat 80). 20 ciclos push→back con transición por defecto.
    // ScreenHost usa su propio idMap interno — corre al final porque sus
    // ids colisionan con los de las secciones (post-medición, sin efecto).
    const heavyItems = signal(Array.from({ length: 80 }, (_, i) => ({ id: i, t: `nav ${i}` })));
    const screenA = (_ctx: ScreenCtx) =>
        ui`<column><text as="h1">A</text><row style=${{ padding: 8 }}/></column>`;
    const screenB = (_ctx: ScreenCtx) =>
        ui`
        <column>
            <text as="h1">B</text>
            <scroll-view style=${{ flexGrow: 1 }}>
                ${repeat({
            items: heavyItems,
            key: (i) => String(i.id),
            render: (i) => ui`<row style=${{ padding: 6 }}><text>${i.t}</text></row>`,
        })}
            </scroll-view>
        </column>`;
    const navRoutes = defineRoutes([
        { path: "/a", shell: "main", component: async () => ({ default: screenA }) },
        { path: "/b", shell: "main", component: async () => ({ default: screenB }) },
    ]);
    const navShells = defineShells([{ id: "main", kind: "stack" }]);
    const router = createRouter({ routes: navRoutes, shells: navShells });
    const navHandlers: Record<string, (e?: unknown) => void> = {};
    createScreenHost({ router, routes: navRoutes, emit, handlers: navHandlers, shells: navShells });
    await scenario("nav-boot", async () => {
        await router.push("/a");
        host.flush();
    });
    await settle();
    await scenario("nav-storm-20", async () => {
        for (let i = 0; i < 20; i++) {
            const t0 = now();
            await router.push("/b");
            host.flush();
            const t1 = now();
            await router.back();
            host.flush();
            log(`nav.c${i} push=${t1 - t0}ms pop=${now() - t1}ms`);
            await nextFrame();
        }
    });

    // Pantalla de resultados — la suite corre mayormente "a ciegas"
    // (secciones invisibles o destruidas); esto deja el resumen visible
    // en el emulador al terminar. Absolute-fill sobre el shell de nav.
    // Un solo text con \n (sin repeat: listItemCounter arranca en 1000
    // por reconciler → colisiona con ids vivos de secciones previas y
    // sus insert-child caen sobre views ya parentadas → descartados).
    const resultsDoc = ui`
        <scroll-view id="resroot" style=${{
            position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: "#f4f4f8",
        }}>
            <text style=${{ fontSize: 13, padding: 16 }}>${"ELUR STRESS — RESULTADOS\n\n" + results.join("\n")}</text>
        </scroll-view>
    `;
    await scenario("results-mount", () => {
        mountSection("res", resultsDoc, "resroot");
        host.flush();
    });

    log("DONE — dumpsys gfxinfo <pkg> framestats + meminfo para el lado UI");
}

void main();
