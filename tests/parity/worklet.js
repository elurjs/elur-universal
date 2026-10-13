// test-worklet-quickjs.js
// QuickJS/Hermes parity: contrato worklet (ADR-0025) — worklet(),
// MainThreadRunner con frame source manual, writes→ops via reconciler,
// @evento.worklet → kind "worklet" + class "continuous".
// DOM-free: la animación no necesita DOM, solo signals + ops.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurUi.js -I elurAnimations.js tests/parity/worklet.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// Frame source manual (no rAF en embebido — el runner la recibe inyectada)
var pendingCb = null;
var now = 0;
function requestFrame(cb) { pendingCb = cb; }
function pump(ms) {
    now += ms;
    var c = pendingCb; pendingCb = null;
    if (c) c(now);
}

// worklet() guarda fn vivo + src + captura explícita
var s = signal(0);
var wk = worklet(function (t) { s.value = t; }, { signals: { s: s } });
assert(isWorklet(wk) === true, "isWorklet detecta el objeto");
assert(typeof wk.src === "string" && wk.src.length > 0, "src serializable es string");
assert(wk.signals.s === s, "captura explícita conserva el Signal");
assert(isWorklet(function () { }) === false, "fn plano no es worklet");

// MainThreadRunner: animate() conduce fn por frame y termina solo
setWorkletRunner(createMainThreadRunner(requestFrame));
var seen = [];
var wk2 = worklet(function (t) { seen.push(t); });
animate(wk2, { duration: 100, easing: "linear" });
pump(0);   // t=0
pump(50);  // t=0.5
pump(50);  // t=1 → fin
assert(seen.length === 3 && seen[0] === 0 && seen[1] === 0.5 && seen[2] === 1,
    "animate conduce t=0→0.5→1 (" + seen.join(",") + ")");
assert(pendingCb === null, "runner para de pedir frames al terminar");

// ADR-0175: nombres → cubic-bezier exacta de CSS Easing L1 + spring
// ADR-0165 — muestreados por el runner real (mismas curvas que web).
var seenEo = [];
animate(worklet(function (t) { seenEo.push(t); }), { duration: 100, easing: "ease-out" });
pump(0); pump(50); pump(50);
assert(Math.abs(seenEo[1] - 0.6846) < 0.001 && seenEo[2] === 1,
    "ease-out(0.5)=0.6846 CSS exacta (" + seenEo.join(",") + ")");
var seenEi = [];
animate(worklet(function (t) { seenEi.push(t); }), { duration: 100, easing: "ease-in" });
pump(0); pump(50); pump(50);
assert(Math.abs(seenEi[1] - 0.3154) < 0.001,
    "ease-in(0.5)=0.3154 CSS exacta (" + seenEi.join(",") + ")");
var seenSp = [];
animate(worklet(function (t) { seenSp.push(t); }), { duration: 100, easing: "spring" });
pump(0); pump(50); pump(50);
assert(seenSp[1] > 1.05, "spring con nombre hace overshoot (" + seenSp.join(",") + ")");
var seenCb = [];
animate(worklet(function (t) { seenCb.push(t); }),
    { duration: 100, easing: "cubic-bezier(.42,0,1,1)" });
pump(0); pump(50); pump(50);
assert(Math.abs(seenCb[1] - 0.3154) < 0.001,
    "literal cubic-bezier resuelve exacto (" + seenCb.join(",") + ")");

// Writes del worklet → reconciler → update-style parcial (e2e DOM-free)
var opacity = signal(0);
var res = ui`<text style=${{ opacity: opacity, fontSize: 14 }}>hola</text>`;
var ops = [];
createReconciler({
    ir: res.document,
    signals: res.signals,
    emit: function (op) { ops.push(op); },
});
var wk3 = worklet(function (t) { opacity.value = t; });
animate(wk3, { duration: 100, easing: "linear" });
pump(0);
pump(50);
var updates = ops.filter(function (o) { return o.op === "update-style"; });
assert(updates.length >= 1, "write del worklet emite update-style");
assert(updates[updates.length - 1].style.opacity === 0.5,
    "update-style lleva el valor del frame (t=0.5)");
assert(updates[updates.length - 1].style.fontSize === undefined,
    "no re-emite claves estáticas");

// @evento.worklet → kind "worklet" + class "continuous" forzada
var res2 = ui`<scroll-view @scroll.worklet=${function (p) { }}/>`;
var ev = res2.document.root.events.scroll;
assert(ev["class"] === "continuous", ".worklet fuerza class continuous");
assert(res2.document.handlers[ev.handler].kind === "worklet",
    "descriptor kind=worklet");
var res3 = ui`<button @press=${function () { }}/>`;
assert(res3.document.handlers[res3.document.root.events.press.handler].kind === "js",
    "@evento sin modificador sigue kind=js");

// withSpring: integración por frame converge al destino con overshoot
var x = signal(0);
withSpring(x, 100, { stiffness: 170, damping: 10 });
var max = 0;
for (var i = 0; i < 400 && pendingCb !== null; i++) {
    pump(16);
    if (x.value > max) max = x.value;
}
assert(x.value === 100, "spring reposa exacto en el destino");
assert(max > 100, "spring hace overshoot (damping sub-crítico)");
assert(pendingCb === null, "spring deja de pedir frames al reposar");

// coalesceContinuous (§6.3.3): eventos del mismo frame → último payload,
// una entrega por frame en el tick del runner
var got = [];
var h = coalesceContinuous(function (p) { got.push(p); });
h(1); h(2); h(3);
assert(got.length === 0, "coalesce: sin entrega hasta el frame");
pump(16);
assert(got.length === 1 && got[0] === 3, "coalesce: una entrega, último gana");
h(4);
pump(16);
assert(got.length === 2 && got[1] === 4, "coalesce: siguiente frame entrega de nuevo");

// animate={worklet,timing}: el reconciler lo conduce local (el driver se
// instala manual — en la app lo hace el import del módulo animations)
setWorkletDriver(function (wk, t) { return animate(wk, t); });
var sx = signal(0);
var wk5 = worklet(function (t) { sx.value = t; }, { signals: { sx: sx } });
var ops5 = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: { type: "box", props: { animate: { worklet: wk5, timing: { duration: 100 } } } },
        handlers: {},
    },
    signals: { sx: sx },
    emit: function (op) { ops5.push(op); },
});
var conAnim = ops5.filter(function (o) { return o.op === "update-props"; })
    .some(function (o) { return o.changedProps && "animate" in o.changedProps; });
assert(!conAnim, "animate worklet NO viaja por update-props");
pump(16); pump(16);
assert(sx.value > 0, "animate prop: worklet conduciendo tras mount");

console.log("PARITY-END worklet passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("parity failed"); }
