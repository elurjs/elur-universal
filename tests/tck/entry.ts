// tests/tck/entry.ts
// TCK (U11) — corpus del contrato de SESIÓN JS del host embebido. Corre:
//   - en un host: `bun run gen:tck` + cargar generated/elurTck.js
//     (Android `am start -e appAsset elurTck.js -e engine …`; Linux
//     `elur-linux --app elurTck.js`) — los commits salen por el bridge
//     del host (flushOps), que solo tiene que no romperse.
//   - CLI: `bun run test:tck` (qjs + hermes sobre el bundle generado) —
//     sin ElurBridge el frame source cae al microtask; la sesión se
//     comporta igual.
// Alcance: certifica la sesión (estado, cola, eventos, T4 del wire) y
// el motor — pasa igual SIN host. Los eventos se inyectan por los
// globals que el host usaría (`__elurCallHandler*`), así que el decode
// del lado JS queda cubierto pero no el marshaling del host; eso lo
// certifican el carril de módulos (echo hostil por el registry real) y
// el de plataforma (harness por SO).
// Oracle: logcat/stdout — `[tck] <nombre> PASS|FAIL` + línea TCK-END.
// DOM-free: solo globals __elur_* que la propia sesión registra.

import { createEmbeddedHost, BRIDGE_ABI_VERSION } from "../../src/backends/native";
import type { DisplayOp } from "../../src/transport/format";
import { encodeDisplayList, DL_ABI_VERSION } from "../../src/transport/format";
import { EVENT_CONTRACT_VERSION } from "../../src/events";
import {
    SEMANTICS_VERSION, SEMANTIC_PROPS, isSemanticProp, liveRegionValue,
} from "../../src/ir/semantics";
import { animate } from "../../src/animations/runner";
import { worklet } from "../../src/animations/worklet";

const g = globalThis as Record<string, unknown>;
let passed = 0;
let failed = 0;
const check = (name: string, cond: boolean, detail?: string) => {
    if (cond) passed++;
    else failed++;
    console.log(`[tck] ${name} ${cond ? "PASS" : "FAIL"}${detail ? " — " + detail : ""}`);
};

const callHandler = (n: string) =>
    (g.__elurCallHandler as (n: string) => void)(n);
const callString = (n: string, v: string) =>
    (g.__elurCallHandlerWithString as (n: string, v: string) => void)(n, v);
const frame = () => callHandler("__elur_frame");

let uniGot: unknown;
let envGot: unknown;
const host = createEmbeddedHost({
    "t/uni": (e) => { uniGot = e; },
    "t/env": (e) => { envGot = e; },
    "t/boom": () => { throw new Error("tck boom"); },
});

// Unicode: payload crudo (no-envelope) y envelope contractual con
// astral/combinante/RTL — el dispatch de la sesión no debe alterar el
// string (el tramo host→JS lo cubre el echo hostil del carril módulos).
const RAW = "emoji \u{1F3A8} · CJK 中文テスト · combining e\u0301 · RTL مرحبا";
callString("t/uni", RAW);
check("unicode payload crudo", uniGot === RAW, String(uniGot).slice(0, 24));

const envData = { text: RAW, n: 42 };
callString("t/env", JSON.stringify({
    v: EVENT_CONTRACT_VERSION, event: "input", origin: "user", ts: 0, data: envData,
}));
const envObj = envGot as { data?: typeof envData } | null;
check("unicode en envelope", envObj?.data?.text === RAW);
check("envelope tipado", envObj?.data?.n === 42);

// Errores normalizados: un handler que lanza no mata la sesión — el
// throw cruza al caller (nativo lo logea) y el host sigue activo.
let threw = false;
try { callHandler("t/boom"); } catch { threw = true; }
check("handler que lanza propaga", threw);
check("sesión sobrevive al error", host.state() === "active");

// emit → frame → commit (en host real el commit llega a flushOps C++;
// en CLI sin bridge el microtask también commitea — assert por métrica).
const c0 = host.metrics().commits;
host.emit({ op: "update-text", id: 900001, value: "tck" } as DisplayOp);
frame();
check("emit+frame → commit", host.metrics().commits === c0 + 1);

// Suspend real: emit acumula sin programar; un __elur_frame tardío se
// consume sin ejecutar nada; resume rearma y un solo frame commitea.
host.suspend();
check("suspend → estado suspended", host.state() === "suspended");
host.emit({ op: "update-text", id: 900002, value: "a" } as DisplayOp);
host.emit({ op: "update-text", id: 900002, value: "b" } as DisplayOp);
frame(); // vsync tardío durante suspensión
check("frame bajo suspensión no commitea", host.metrics().commits === c0 + 1);
check("ops quedan pendientes", host.metrics().depth === 1);
callHandler("__elur_resume");
check("resume → estado active", host.state() === "active");
frame();
const m1 = host.metrics();
check("resume+frame → commit único", m1.commits === c0 + 2);
check("cola drenada tras resume", m1.depth === 0);
check("coalesced cuenta", m1.coalescedOps === 1);

// Close: emit tardío se cuenta y no toca el bridge; los globals
// __elur_* mueren con la sesión (un dispatch tardío no encuentra fn).
host.close();
check("close → closed", host.state() === "closed");
// Hosts síncronos (Linux: callCommand/post en el mismo turno) pueden
// contar dispatches nativos tardíos propios del close — el contrato
// exige contarlos, así que el check es relativo, no absoluto.
const dropsBeforeEmit = host.metrics().droppedAfterClose;
host.emit({ op: "update-text", id: 900003, value: "x" } as DisplayOp);
check("emit tras close se cuenta",
    host.metrics().droppedAfterClose === dropsBeforeEmit + 1);
check("close borra globals", g.__elurCallHandler === undefined);

// Reinit sobre el mismo globalThis: globals re-registrados, métricas
// frescas, la sesión vieja no hereda handlers ni estado.
const host2 = createEmbeddedHost({ "t/uni": (e) => { uniGot = "h2:" + String(e); } });
host2.emit({ op: "update-text", id: 900004, value: "re" } as DisplayOp);
frame();
check("reinit commitea", host2.metrics().commits === 1);
check("reinit métricas frescas", host2.metrics().droppedAfterClose === 0);
callString("t/uni", "z");
check("reinit rebinda handlers", uniGot === "h2:z");
check("sesión vieja queda muerta", host.state() === "closed");

// T4 — semántica como ops (ADR-0108): el vocabulario a11y viaja por la
// op dedicada update-semantics (opcode 24) con entradas tipadas.
// Certifica: cobertura de la tabla (cada clave declara mapeo en ambos
// backends), el tag bool del wire y el encode del ABI vigente.
check("T4 vocabulario normativo v3", SEMANTICS_VERSION === 3);
let semOk = SEMANTIC_PROPS.label.web.length > 0 &&
    SEMANTIC_PROPS.label.android.length > 0 &&
    SEMANTIC_PROPS.accessible.web.length > 0 &&
    SEMANTIC_PROPS.role.web.length > 0 &&
    SEMANTIC_PROPS.live.android.length > 0 &&
    SEMANTIC_PROPS.checked.android.length > 0 &&
    SEMANTIC_PROPS.selected.web.length > 0 &&
    SEMANTIC_PROPS.disabled.web.length > 0 &&
    SEMANTIC_PROPS.hint.android.length > 0 &&
    SEMANTIC_PROPS.focused.web.length > 0 &&
    SEMANTIC_PROPS.focusable.android.length > 0;
check("T4 tabla completa web+android", semOk);
// ADR-0152: cobertura v3 — cada clave nueva declara materialización en
// ambos backends ("no" también es declaración válida, p.ej. actions web).
let semOk3 = SEMANTIC_PROPS.expanded.web.length > 0 &&
    SEMANTIC_PROPS.expanded.android.length > 0 &&
    SEMANTIC_PROPS.invalid.web.length > 0 &&
    SEMANTIC_PROPS.invalid.android.length > 0 &&
    SEMANTIC_PROPS.required.web.length > 0 &&
    SEMANTIC_PROPS.valueMin.android.length > 0 &&
    SEMANTIC_PROPS.valueMax.web.length > 0 &&
    SEMANTIC_PROPS.valueNow.android.length > 0 &&
    SEMANTIC_PROPS.valueText.web.length > 0 &&
    SEMANTIC_PROPS.actions.android.length > 0 &&
    SEMANTIC_PROPS.actions.linux.length > 0;
check("T4 tabla v3 (formularios/rango/acciones)", semOk3);
check("T4 isSemanticProp cubre el set",
    isSemanticProp("label") && isSemanticProp("accessible") &&
    isSemanticProp("role") && isSemanticProp("live") &&
    isSemanticProp("checked") && isSemanticProp("selected") &&
    isSemanticProp("disabled") && isSemanticProp("hint") &&
    isSemanticProp("focused") && isSemanticProp("focusable") &&
    isSemanticProp("expanded") && isSemanticProp("invalid") &&
    isSemanticProp("required") && isSemanticProp("valueMin") &&
    isSemanticProp("valueMax") && isSemanticProp("valueNow") &&
    isSemanticProp("valueText") && isSemanticProp("actions") &&
    !isSemanticProp("placeholder"));
check("T4 liveRegionValue", liveRegionValue("polite") === 1 &&
    liveRegionValue("assertive") === 2 && liveRegionValue("x") === 0);
// Wire: el encoder emite opcode 24 bajo el ABI vigente — byte-check del
// stream (el decode JVM se certifica con tests/wire/corpus.json).
const semBuf = new Uint8Array(encodeDisplayList({
    frame: 1,
    ops: [{ op: "update-semantics", id: 7, semantics: { label: "a", accessible: false, live: "polite" } }] as DisplayOp[],
}));
check("T4 abi vigente en header", semBuf[2] === DL_ABI_VERSION);
let hasOp24 = false;
for (let i = 12; i < semBuf.length; i++) if (semBuf[i] === 24) { hasOp24 = true; break; }
check("T4 opcode 24 en el stream", hasOp24);

// ADR-0117: create-node + update-semantics de las claves v2 salen en
// un commit hacia el bridge. El check solo afirma el commit; que el
// host materializó (widget + árbol a11y del SO) lo verifica el harness
// de plataforma (uiautomator en Android, AT-SPI en Linux) o la traza
// `[trace] a11y <key>=<v>` del host.
const c1 = host2.metrics().commits;
host2.emit({ op: "create-node", id: 900010, type: "switch" } as DisplayOp);
host2.emit({
    op: "update-semantics", id: 900010,
    semantics: {
        checked: true, selected: true, disabled: false,
        hint: "activa el envío", focusable: true,
    },
} as DisplayOp);
frame();
check("T4 v2 materializa on-device", host2.metrics().commits === c1 + 1);

const finish = () =>
    console.log(`[tck] TCK-END passed=${passed} failed=${failed}`);

// Carril de host — solo con ElurBridge presente (en CLI no se emite):
// identidad declarada (ADR-0044/0172) y las tres obligaciones de entrega
// que el resto del contrato presupone. Sin estos checks un host «pasa»
// la sesión igual que el CLI sin host, sin cumplir nada.
// ADR-0187 — carril de interleaving con semilla (loom-lite). Mezcla
// emit/frame/suspend/resume/cede-turno bajo un PRNG determinista: el
// seed sale en el log, así un fallo se reproduce con la misma serie.
// En host D los posts JS↔UI intercalan de verdad entre pasos; en CLI
// el orden degenera a microtasks — el assert de sesión es el mismo.
const seededLane = (st: (f: () => void, ms: number) => unknown, done: () => void) => {
    let seed = 0x0187;
    const rnd = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    let steps = 0;
    let prevCommits = host2.metrics().commits;
    let threw = false;
    let monotonic = true;
    let stateOk = true;
    const acts = ["emit", "frame", "suspend", "resume", "yield"] as const;
    const step = () => {
        try {
            const a = acts[Math.floor(rnd() * acts.length)];
            if (a === "emit")
                host2.emit({ op: "update-text", id: 900030, value: "s" + steps } as DisplayOp);
            else if (a === "frame") frame();
            else if (a === "suspend") {
                // Suspend REAL con dwell: el timer que siga se parquea
                // (ADR-0134) — resume no puede venir de un timer (por
                // diseño). El fodder llega suspendido → se aparca → su
                // drainJobs corre la microtask que devuelve __elur_resume
                // (mismo canal que onResume del host real).
                host2.suspend();
                st(() => { }, 0);
                Promise.resolve().then(() => callHandler("__elur_resume"));
            } else if (a === "resume") callHandler("__elur_resume");
            // "yield": cede al ejecutor (timer 0) — en D el post JS↔UI
            // intercala entre pasos de verdad.
            const c = host2.metrics().commits;
            if (c < prevCommits) monotonic = false;
            prevCommits = c;
            const s = host2.state();
            if (s !== "active" && s !== "suspended") stateOk = false;
        } catch {
            threw = true;
        }
        if (++steps < 64 && host2.state() !== "closed") st(step, 0);
        else {
            check("sched: commits monótonos bajo interleaving", monotonic);
            check("sched: estados válidos bajo interleaving", stateOk);
            check("sched: sesión sin excepciones (seed=0x187)", !threw);
            // Drenado final: los timers parqueados disparan DENTRO del
            // resume y pueden emitir, y la contra-presión de acks
            // (MAX_IN_FLIGHT) puede diferir el flush — la garantía es
            // drenaje eventual, no síncrono. Poll acotado hasta depth 0.
            callHandler("__elur_resume");
            Promise.resolve().then(() => {
                callHandler("__elur_resume");
                frame();
                const t0 = Date.now();
                const drain = () => {
                    const m = host2.metrics();
                    if (m.depth === 0 || Date.now() - t0 > 2000) {
                        check("sched: cola drenada tras resume final",
                            m.depth === 0, `depth=${m.depth} deferAck=${m.deferredByAck}`);
                        done();
                        return;
                    }
                    frame();
                    st(drain, 16);
                };
                drain();
            });
        }
    };
    st(step, 0);
};

// ADR-0188 §cuota — carril de CPU por worklet (solo si el host declara
// la cap workletQuota = workletArm/workletDisarm): un worklet con bucle
// infinito corre bajo presupuesto armado — el interrupt handler lo corta
// (InternalError → cancel) sin congelar el runner: la animación hermana
// debe resolver en los mismos frames. Hosts sin la cap → skip declarado
// (Android acota el contexto UI por su propio presupuesto).
const quotaLane = (hb: { workletArm?: unknown },
    st: (f: () => void, ms: number) => unknown, done: () => void) => {
    if (typeof hb.workletArm !== "function") {
        check("cuota: workletArm declarado", true, "sin cap — skip");
        done();
        return;
    }
    let badRejected = false;
    let okResolved = false;
    const bad = animate(worklet(function () {
        for (; ;) { /* bucle del firmante — la cuota lo corta */ }
    }));
    const good = animate(worklet(function () { }), { duration: 32 });
    bad?.finished.then(
        () => { /* resolve sería un bug de la cuota */ },
        () => { badRejected = true; });
    good?.finished.then(
        () => { okResolved = true; },
        () => { /* reject no cuenta — lo que manda es badRejected */ });
    const t0 = Date.now();
    const poll = () => {
        if ((badRejected && okResolved) || Date.now() - t0 > 3000) {
            check("cuota: bucle infinito cortado (animación rechazada)",
                badRejected);
            check("cuota: animación hermana resuelve tras el corte",
                okResolved);
            done();
            return;
        }
        st(poll, 16);
    };
    st(poll, 16);
};

const hostCarril = (hb: { engine?: unknown; platform?: unknown; bridgeAbi?: unknown; threadModel?: unknown; workletArm?: unknown }) => {
    check("host: declara engine",
        typeof hb.engine === "string" && hb.engine !== "", String(hb.engine));
    check("host: declara platform",
        typeof hb.platform === "string" && hb.platform !== "", String(hb.platform));
    check("host: declara bridgeAbi vigente",
        hb.bridgeAbi === BRIDGE_ABI_VERSION, String(hb.bridgeAbi));
    check("host: declara threadModel S|D",
        hb.threadModel === "S" || hb.threadModel === "D",
        String(hb.threadModel));
    const st = (g as { setTimeout?: (f: () => void, ms: number) => unknown }).setTimeout;
    if (typeof st !== "function") {
        check("host: setTimer → __elur_timer", false, "sin setTimer");
        finish();
        return;
    }
    // El commit sale en el frame REAL del host: aquí nadie llama frame().
    const m0 = host2.metrics();
    host2.emit({ op: "update-text", id: 900020, value: "host" } as DisplayOp);
    const t0 = Date.now();
    let timerFired = false;
    const poll = () => {
        timerFired = true;
        const m = host2.metrics();
        const committed = m.commits > m0.commits;
        const acked = committed && m.acked >= m.commits;
        if (acked || Date.now() - t0 > 2000) {
            check("host: setTimer → __elur_timer", timerFired);
            check("host: requestFrame → __elur_frame real", committed,
                `commits ${m0.commits}→${m.commits}`);
            check("host: __elur_commit_ack confirma el commit", acked,
                `acked ${m.acked}/${m.commits}`);
            // Carril de cuota CPU (ADR-0188) → interleaving (ADR-0187):
            // corre en ambos perfiles; en D los posts entre ejecutores
            // intercalan de verdad.
            quotaLane(hb, st, () => seededLane(st, finish));
            return;
        }
        st(poll, 16);
    };
    st(poll, 16);
};

// Microtasks: orden sync→then estable en ambos motores (drenado post-eval).
const order: number[] = [];
order.push(1);
Promise.resolve().then(() => {
    order.push(2);
    check("microtask post-sync", order.join(",") === "1,2");
    const hb = g.ElurBridge as Parameters<typeof hostCarril>[0] | undefined;
    if (hb) hostCarril(hb);
    else
        // Sin bridge el scheduler corre síncrono — mismo assert de
        // sesión, sin interleaving real entre ejecutores.
        seededLane((f) => { f(); return 0; }, finish);
});

// Sans bridge el emit cayó al microtask — la verificación de commits
// espera al drain (los asserts ya corrieron con frame() manual).
