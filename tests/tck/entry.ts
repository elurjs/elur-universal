// tests/tck/entry.ts
// TCK (U11) — corpus del contrato de sesión del host embebido. Corre:
//   - on-device: `bun run gen:tck` + `adb push generated/elurTck.js
//     /data/local/tmp/` + `am start -e appAsset elurTck.js
//     -e engine quickjs|hermes` — los checks pasan por el bridge REAL
//     (flushOps C++, JNI, JNI-UTF8→JS).
//   - CLI: `bun run test:tck` (qjs + hermes sobre el bundle generado) —
//     sin ElurBridge el frame source cae al microtask; la sesión se
//     comporta igual.
// Oracle: logcat/stdout — `[tck] <nombre> PASS|FAIL` + línea TCK-END.
// DOM-free: solo globals __elur_* que la propia sesión registra.

import { createEmbeddedHost } from "../../src/backends/android";
import type { DisplayOp } from "../../src/transport/format";
import { EVENT_CONTRACT_VERSION } from "../../src/events";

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
// astral/combinante/RTL — el camino JNI modified-UTF8 → JS no debe
// alterar el string.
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
host.emit({ op: "update-text", id: 900003, value: "x" } as DisplayOp);
check("emit tras close se cuenta", host.metrics().droppedAfterClose === 1);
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

// Microtasks: orden sync→then estable en ambos motores (drenado post-eval).
const order: number[] = [];
order.push(1);
Promise.resolve().then(() => {
    order.push(2);
    check("microtask post-sync", order.join(",") === "1,2");

    console.log(`[tck] TCK-END passed=${passed} failed=${failed}`);
});

// Sans bridge el emit cayó al microtask — la verificación de commits
// espera al drain (los asserts ya corrieron con frame() manual).
