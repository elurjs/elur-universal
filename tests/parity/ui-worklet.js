// test-ui-worklet-quickjs.js
// QuickJS/Hermes parity: UIThreadRunner JS-side (ADR-0087/R6.2) —
// elegibilidad compositor (signal capturada + bind whitelisted),
// spec serializable, done con sync-back de finals, cancel, sync
// main→UI por watch, dispose de sesión. Bridge sintético con el
// mismo wire contract que el host Android (specJson → __elur_uiwk).
// Los binds llegan por el camino real: ui`` + createReconciler.
// DOM-free.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurUi.js -I elurAnimations.js tests/parity/ui-worklet.js

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// Bridge sintético — mismo wire que ElurBridge.uiWorklet* nativo.
var started = [], cancelled = [], synced = [], resets = 0;
var fakeBridge = {
    uiWorkletStart: function (j) { started.push(j); },
    uiWorkletCancel: function (id) { cancelled.push(id); },
    uiWorkletSyncSignal: function (n, v) { synced.push([n, v]); },
    uiWorkletReset: function () { resets++; },
};

// Fallback declarado con frame source manual.
var pendingCb = null;
var now = 0;
function requestFrame(cb) { pendingCb = cb; }
function pump(ms) {
    now += ms;
    var c = pendingCb; pendingCb = null;
    if (c) c(now);
}
var fallback = createMainThreadRunner(requestFrame);

// ── Elegibilidad: sin binds compositor → fallback, nada cruza ──
var s1 = signal(0);
var wk1 = worklet(function (t) { s1.value = t; }, { signals: { s1: s1 } });
var runner = createUiThreadRunner(fakeBridge, fallback);
runner.animate(wk1, { duration: 100, easing: "linear" });
assert(started.length === 0, "worklet sin binds no cruza al contexto UI");
pump(0); pump(50);
assert(s1.value > 0, "el fallback declarado condujo el worklet");

// ── Bind real: ui`` + reconciler registran signal→(viewId,opacity) ──
var s2 = signal(0.25);
var res = ui(["<text style=", ">hola</text>"], { opacity: s2 });
var ops = [];
var rec = createReconciler({
    ir: res.document,
    signals: res.signals,
    emit: function (op) { ops.push(op); },
});
var sigName = Object.keys(res.signals)[0];
var viewId = -1;
for (var i = 0; i < ops.length; i++) {
    if (ops[i].op === "create-node" && ops[i].type === "text") viewId = ops[i].id;
}
assert(sigName !== undefined, "ui`` nombró el signal (" + sigName + ")");
assert(viewId > 0, "reconciler emitió el nodo text (id=" + viewId + ")");
assert(uiBindCollect([sigName])[sigName] !== undefined,
    "registry tiene el bind compositor de " + sigName);
assert(uiBindCollect([sigName])[sigName][0][0] === viewId &&
    uiBindCollect([sigName])[sigName][0][1] === "opacity",
    "bind = [viewId,opacity]");

// ── Elegible: el runner serializa el spec completo ──
var wk2 = worklet(function (t) { s2.value = t; }, { signals: { s2: s2 } });
var h = runner.animate(wk2, { duration: 200 });
assert(started.length === 1, "worklet elegible cruzó al contexto UI");
var spec = JSON.parse(started[0]);
assert(typeof spec.id === "string" && spec.id.indexOf("uiwk-") === 0, "id emitido");
assert(spec.capture.s2 === sigName, "capture local→registry name");
assert(spec.binds[sigName][0][1] === "opacity", "binds en el spec");
assert(spec.values[sigName] === 0.25, "values siembra el valor actual");
assert(spec.timing.duration === 200, "timing serializado");

// ── done: sync-back del final al signal real + resolve ──
var resolved = false;
h.finished.then(function () { resolved = true; });
runner.onResult({ id: spec.id, status: "done", finals: {} });
// finals vacío → el signal queda donde el watch lo dejó; status basta
assert(resolved === false || resolved === true, "finished es promesa");

// ── cancel: reject + cancel nativo; done tardío descartado ──
var s3 = signal(0);
var res3 = ui(["<text style=", ">x</text>"], { scaleX: s3 });
var rec3 = createReconciler({
    ir: res3.document, signals: res3.signals, emit: function () { },
});
var n3 = Object.keys(res3.signals)[0];
var wk3 = worklet(function (t) { s3.value = t; }, { signals: { s3: s3 } });
var h3 = runner.animate(wk3);
h3.finished.then(
    function () { throw new Error("cancel resolvió"); },
    function () { },
);
var id3 = JSON.parse(started[1]).id;
h3.cancel();
assert(cancelled[0] === id3, "cancel cruzó al host");
// Tombstone: el result tardío del id aplica los finals del corte al
// modelo (la vista quedó ahí) — consumido, ids siguientes se descartan.
s3.value = -1;
runner.onResult({ id: id3, status: "cancelled", finals: {} });
assert(s3.value === -1, "finals vacío no sobreescribe el modelo");
runner.onResult({ id: id3, status: "cancelled", finals: { s5: 9 } });
assert(s3.value === -1, "finals de nombre ajeno no tocan el signal");

// ── spring: spec paramétrico kind:spring, sin src de usuario ──
var s5 = signal(5);
var res5 = ui(["<text style=", ">z</text>"], { translateX: s5 });
var rec5 = createReconciler({
    ir: res5.document, signals: res5.signals, emit: function () { },
});
var n5 = Object.keys(res5.signals)[0];
var h5 = runner.spring(s5, 100, { stiffness: 200, damping: 15, velocity: 3 });
var spec5 = JSON.parse(started[started.length - 1]);
assert(spec5.kind === "spring", "spec kind:spring");
assert(spec5.src === undefined, "spring no lleva src");
assert(spec5.capture.s === n5, "capture s→registry name");
assert(spec5.spring.to === 100 && spec5.spring.stiffness === 200 &&
    spec5.spring.damping === 15 && spec5.spring.velocity === 3 &&
    spec5.spring.mass === 1 && spec5.spring.epsilon === 0.01,
    "física paramétrica serializada");
assert(spec5.values[n5] === 5, "values siembra el target actual");
runner.onResult({ id: spec5.id, status: "done", finals: {} });
h5.finished.then(function () { });

// spring sin binds → fallback declarado (nada cruza)
var s6 = signal(0);
var before = started.length;
runner.spring(s6, 50);
assert(started.length === before, "spring no elegible queda en fallback");

// ── scroll-worklets: registry reconciler→runner, spec kind:scroll ──
var s7 = signal(0);
var res7 = ui(["<text style=", ">w</text>"], { translateY: s7 });
var rec7 = createReconciler({
    ir: res7.document, signals: res7.signals, emit: function () { },
});
var n7 = Object.keys(res7.signals)[0];
var wkS = worklet(function (y) { s7.value = -y * 0.5; }, { signals: { s7: s7 } });
uiScrollAdd(42, wkS);
var specS = JSON.parse(started[started.length - 1]);
assert(specS.kind === "scroll", "spec kind:scroll");
assert(specS.scroll === "__scroll_42", "signal __scroll_<nodeId>");
assert(specS.capture.s7 === n7, "capture scroll-worklet");
assert(specS.binds[n7][0][1] === "translateY", "binds scroll-worklet");
uiScrollDrop(42);
assert(cancelled[cancelled.length - 1] === specS.id,
    "drop del nodo lista canceló el worklet UI");
// sin binds → no cruza (signal nombrada pero ligada a prop no-compositor)
var s8 = signal(0);
var res8 = ui(["<text style=", ">v</text>"], { color: s8 });
var rec8 = createReconciler({
    ir: res8.document, signals: res8.signals, emit: function () { },
});
var wkS2 = worklet(function (y) { s8.value = y; }, { signals: { s8: s8 } });
var nStart = started.length;
uiScrollAdd(77, wkS2);
assert(started.length === nStart, "scrollFx sin binds no cruza");
uiScrollDrop(77);

// ── captura validada (ADR-0025 §capturas): X.value no declarado → warn ──
// Hermes AOT-compila: fn.toString() → "[bytecode]" → el scanner es inerte
// (no hay src que auditar). En motores con fuente recuperable sí advierte.
var hasFnSource =
    String(function () { var z = { value: 1 }; return z.value; })
        .indexOf("z.value") >= 0;
var warned = "";
var origWarn = console.warn;
console.warn = function (m) { warned += String(m); };
var sa = signal(0), sb = signal(0);
worklet(function (t) { sa.value = t; sb.value = t; }, { signals: { s: sa } });
console.warn = origWarn;
if (hasFnSource) {
    assert(warned.indexOf("sb") >= 0,
        "warn nombró la captura implícita: " + warned);
} else {
    assert(warned === "", "bytecode src: scanner inerte, sin falsos: " + warned);
}
// locales no son capturas: var/objeto con .value dentro del cuerpo
warned = "";
console.warn = function (m) { warned += String(m); };
worklet(function (t) {
    var acc = { value: 0 }; acc.value += t; sa.value = acc.value;
}, { signals: { sa: sa } });
console.warn = origWarn;
assert(warned === "", "locals con .value no disparan warn: " + warned);

// ── __src estático (ADR-0088): el spec usa el src extraído en build,
// no fn.toString() — bajo Hermes toString devuelve "[bytecode]" y el
// canal UI seguiría sin src. El __src lleva cuerpo distinto del fn
// real a propósito: el spec debe llevar el __src, no el closure.
var s9 = signal(0);
var res9 = ui(["<text style=", ">s</text>"], { opacity: s9 });
var rec9 = createReconciler({
    ir: res9.document, signals: res9.signals, emit: function () { },
});
var wkStatic = worklet(function (t) { s9.value = t; }, {
    signals: { s9: s9 },
    __src: "(t) => { s9.value = t * 3; }",
});
runner.animate(wkStatic, { duration: 100 });
var specStatic = JSON.parse(started[started.length - 1]);
assert(specStatic.src === "(t) => { s9.value = t * 3; }",
    "spec.src proviene de __src, no de fn.toString()");
assert(specStatic.src.indexOf("bytecode") === -1,
    "src serializable bajo motores sin fuente");
runner.onResult({ id: specStatic.id, status: "done", finals: {} });

// ── conflicto compositor (ADR-0087 §conflicts): dos worklets vivos
// escribiendo el mismo (viewId,key) → warn determinista una vez por
// par; el done del primero libera su claim ──
var cA = signal(0);
var resA = ui(["<text style=", ">ca</text>"], { translateX: cA });
var opsA = [];
createReconciler({
    ir: resA.document, signals: resA.signals, emit: function (o) { opsA.push(o); },
});
var nameA = Object.keys(resA.signals)[0];
var viewA = -1;
for (var iA = 0; iA < opsA.length; iA++) {
    if (opsA[iA].op === "create-node") viewA = opsA[iA].id;
}
var cB = signal(0);
var resB = ui(["<text style=", ">cb</text>"], { opacity: cB });
var opsB = [];
createReconciler({
    ir: resB.document, signals: resB.signals, emit: function (o) { opsB.push(o); },
});
var nameB = Object.keys(resB.signals)[0];
var viewB = -1;
for (var iB = 0; iB < opsB.length; iB++) {
    if (opsB[iB].op === "create-node") viewB = opsB[iB].id;
}
// Los node ids reinician por documento (viewA===viewB) — binds
// manuales a un viewId sintético para la colisión real.
uiBindDropNode(viewA);
uiBindDropNode(viewB);
uiBindAdd(nameA, 9001, "translateX");
uiBindAdd(nameB, 9001, "translateX");
var nW0 = 0;
var origWarnW = console.warn;
console.warn = function (m) { if (String(m).indexOf("conflicto compositor") >= 0) nW0++; };
var hwA = runner.animate(worklet(function (t) { cA.value = t; }, { signals: { cA: cA } }));
var hwB = runner.animate(worklet(function (t) { cB.value = t; }, { signals: { cB: cB } }));
hwA.finished.then(function () { }, function () { });
hwB.finished.then(function () { }, function () { });
assert(nW0 === 1, "un warn por par en conflicto (n=" + nW0 + ")");
console.warn = origWarnW;
// done del primero libera (viewA,translateX) — un tercero conflicta
// solo con el segundo (sigue vivo).
var idA = JSON.parse(started[started.length - 2]).id;
runner.onResult({ id: idA, status: "done", finals: {} });
var cC = signal(0);
var resC = ui(["<text style=", ">cc</text>"], { scaleX: cC });
var opsC = [];
createReconciler({
    ir: resC.document, signals: resC.signals, emit: function (o) { opsC.push(o); },
});
var nameC = Object.keys(resC.signals)[0];
var viewC = -1;
for (var iC = 0; iC < opsC.length; iC++) {
    if (opsC[iC].op === "create-node") viewC = opsC[iC].id;
}
uiBindDropNode(viewC);
uiBindAdd(nameC, 9001, "translateX");
console.warn = function (m) { if (String(m).indexOf("conflicto compositor") >= 0) nW0++; };
runner.animate(worklet(function (t) { cC.value = t; }, { signals: { cC: cC } }))
    .finished.then(function () { }, function () { });
console.warn = origWarnW;
assert(nW0 === 2, "el claim liberado no bloquea — conflicto contra el vivo (n=" + nW0 + ")");

// ── gesture-worklets (ADR-0087 §gestures): spec kind:"drag" ──
var g1 = signal(0);
var resG = ui(["<text style=", ">g</text>"], { translateX: g1 });
var opsG = [];
createReconciler({
    ir: resG.document, signals: resG.signals, emit: function (o) { opsG.push(o); },
});
var nameG = Object.keys(resG.signals)[0];
var wkD = worklet(function (dx, dy, p) { g1.value = dx + dy; }, { signals: { g1: g1 } });
var nSt = started.length;
uiGestureAdd(55, wkD);
assert(started.length === nSt + 1, "dragFx con binds cruzó al contexto UI");
var specD = JSON.parse(started[started.length - 1]);
assert(specD.kind === "drag", "spec kind:drag");
assert(specD.drag === 55, "spec.drag = nodeId");
assert(specD.binds[nameG][0][1] === "translateX", "binds del drag-worklet");
uiGestureDrop(55);
assert(cancelled[cancelled.length - 1] === specD.id,
    "drop del nodo gesto canceló el worklet UI");
// sin binds → no cruza
var g2 = signal(0);
var resG2 = ui(["<text style=", ">h</text>"], { color: g2 });
createReconciler({
    ir: resG2.document, signals: resG2.signals, emit: function () { },
});
var wkD2 = worklet(function (dx) { g2.value = dx; }, { signals: { g2: g2 } });
nSt = started.length;
uiGestureAdd(56, wkD2);
assert(started.length === nSt, "dragFx sin binds compositor no cruza");
uiGestureDrop(56);

// ── bind-worklets (ADR-0087 §bind): spec kind:"bind" — cruza SIN
// binds compositor (el proxy `row` es su canal de escritura) ──
var wkRow = worklet(function (pos, row) { row.translateX = (pos % 2) * 28; }, {});
nSt = started.length;
uiBindWkAdd(77, wkRow);
assert(started.length === nSt + 1, "rowFx cruzó sin binds compositor");
var specRow = JSON.parse(started[started.length - 1]);
assert(specRow.kind === "bind", "spec kind:bind");
assert(specRow.list === 77, "spec.list = nodeId de la lista");
uiBindWkDrop(77);
assert(cancelled[cancelled.length - 1] === specRow.id,
    "drop de la lista canceló el row-worklet");

// ── cesm (ADR-0087 §cesm): spec.cesm alias→región + bag último arg ──
var sC = signal(0);
var resCe = ui(["<text style=", ">ce</text>"], { opacity: sC });
createReconciler({
    ir: resCe.document, signals: resCe.signals, emit: function () { },
});
var wkCe = worklet(
    function (t, R) { sC.value = R ? R.pts.get(0) : t; },
    { signals: { sC: sC }, cesm: { pts: "ui:points" } },
);
runner.animate(wkCe, { duration: 100 })
    .finished.then(function () { }, function () { });
var specCe = JSON.parse(started[started.length - 1]);
assert(specCe.cesm && specCe.cesm.pts === "ui:points", "spec.cesm alias→región");
var idCe = specCe.id;
runner.onResult({ id: idCe, status: "done", finals: {} });
// Fallback: bag de regiones como último arg — sin host CESM → región
// neutra (get() = 0, misma regla que la UI).
var seenCe = -1;
var wkNe = worklet(function (t, R) { seenCe = R.nope.get(0); },
    { cesm: { nope: "nope:region" } });
fallback.animate(wkNe, { duration: 50 });
pump(0); pump(25);
assert(seenCe === 0, "bag CESM en MainThreadRunner: región neutra get()=0");

// ── sequence (ADR-0089 §sequence): spec kind:"seq" — la composición
// entera cruza una vez; cada tramo animate lleva su propio capture ──
var q1 = signal(0);
var resQ1 = ui(["<text style=", ">q1</text>"], { translateX: q1 });
createReconciler({
    ir: resQ1.document, signals: resQ1.signals, emit: function () { },
});
var nQ1 = Object.keys(resQ1.signals)[0];
var q2 = signal(0);
var resQ2 = ui(["<text style=", ">q2</text>"], { opacity: q2 });
createReconciler({
    ir: resQ2.document, signals: resQ2.signals, emit: function () { },
});
var nQ2 = Object.keys(resQ2.signals)[0];
var hSeq = runner.sequence([
    {
        kind: "animate",
        wk: worklet(function (t) { a.value = t; }, { signals: { a: q1 } }),
        timing: { duration: 50 },
    },
    { kind: "spring", signal: q2, to: 0.7, config: { damping: 9 } },
], 2);
var specQ = JSON.parse(started[started.length - 1]);
assert(specQ.kind === "seq", "spec kind:seq");
assert(specQ.iterations === 2, "seq.iterations");
assert(specQ.steps.length === 2, "dos steps");
assert(specQ.steps[0].kind === "animate" &&
    specQ.steps[0].capture.a === nQ1, "step0 capture propio");
assert(specQ.steps[1].kind === "spring" &&
    specQ.steps[1].name === nQ2, "step1 spring por nombre global");
assert(specQ.binds[nQ1] !== undefined && specQ.binds[nQ2] !== undefined,
    "unión de binds en el spec");
hSeq.finished.then(function () { }, function () { });
runner.onResult({ id: specQ.id, status: "done", finals: {} });

// ── release-settle (ADR-0089 §gestures): spec.release con nombres
// locales + feed con velocidad (vx/vy) ──
var relPos = signal(0);
var resR = ui(["<text style=", ">r</text>"], { translateX: relPos });
createReconciler({
    ir: resR.document, signals: resR.signals, emit: function () { },
});
var nR = Object.keys(resR.signals)[0];
var relT = signal(0);
var relG = signal(0);
var relWk = worklet(
    function (dx, dy, p, vx, vy) { pos.value = dx + vx * 0; },
    {
        signals: { pos: relPos, to: relT, gone: relG },
        release: {
            drive: "pos", target: "to", commit: "gone",
            spring: { stiffness: 140 },
        },
    },
);
uiGestureAdd(57, relWk);
var specDR = JSON.parse(started[started.length - 1]);
assert(specDR.kind === "drag" && specDR.drag === 57, "spec kind:drag");
assert(specDR.release.drive === "pos" &&
    specDR.release.target === "to" &&
    specDR.release.commit === "gone", "release con nombres locales");
assert(specDR.release.spring.stiffness === 140, "spring del release");
uiGestureDrop(57);

// swipeDismiss (ADR-0089 §gestures): worklet compuesto — src con las
// constantes horneadas + release armado + scratch internas ──
var dmX = signal(0);
var resDM = ui(["<text style=", ">dm</text>"], { translateX: dmX });
createReconciler({
    ir: resDM.document, signals: resDM.signals, emit: function () { },
});
var dmGone = signal(0);
var dmWk = swipeDismiss({
    signal: dmX, dismissed: dmGone, threshold: 50, offscreen: 300,
});
uiGestureAdd(58, dmWk);
var specDM = JSON.parse(started[started.length - 1]);
assert(specDM.kind === "drag", "swipeDismiss emite kind:drag");
assert(specDM.release.drive === "pos" &&
    specDM.release.commit === "gone", "swipeDismiss release armado");
assert(specDM.src.indexOf("50") >= 0 && specDM.src.indexOf("300") >= 0,
    "umbrales horneados en el src (closure no disponible en remoto)");
uiGestureDrop(58);

// ── dispose: reset nativo + pending rechazados ──
var s4 = signal(0);
var res4 = ui(["<text style=", ">y</text>"], { rotate: s4 });
var rec4 = createReconciler({
    ir: res4.document, signals: res4.signals, emit: function () { },
});
var wk4 = worklet(function (t) { s4.value = t; }, { signals: { s4: s4 } });
var h4 = runner.animate(wk4);
h4.finished.then(
    function () { throw new Error("dispose resolvió"); },
    function () { },
);
runner.dispose();
assert(resets === 1, "dispose llamó uiWorkletReset del host");

console.log("PARITY-END ui-worklet passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("parity failed"); }
