// tests/parity/embedded-metrics.js
// R4.1/ADR-0084 — instrumentación del host embebido bajo motores
// embebidos (QuickJS-ng / Hermes): contadores post-coalesce, tiempos
// JS-vs-cola, ring de eventos ≤64, push cada 1024 commits y al close,
// gauges del reconciler. Espejo de tests/unit/test-embedded-metrics.test.ts.
//
// Corre con: qjs --std -I elurBackendAndroid.js tests/parity/embedded-metrics.js

var results = [];
var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; results.push("  PASS: " + msg); }
    else { failed++; results.push("  FAIL: " + msg); }
}
function assertEq(actual, expected, msg) {
    var cond = actual === expected;
    var detail = cond ? msg : msg + " (expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual) + ")";
    assert(cond, detail);
}

var savedLog = console.log;
var metricLines = [];
// El boot de sesión también loggea ([elur] runtime:…) — solo se
// captura el canal de métricas.
console.log = function (m) {
    var s = String(m);
    if (s.indexOf("[metrics-js] ") === 0) metricLines.push(s);
};
function resetMetricCapture() { metricLines = []; }

function makeBridge() {
    var self = {
        flushCalls: [],
        requestFrame: function () { },
        flushOps: function (frame, ops) { self.flushCalls.push({ frame: frame, ops: ops }); },
        fireFrame: function () { globalThis.__elurCallHandler("__elur_frame"); },
    };
    globalThis.ElurBridge = self;
    return self;
}
function ack(n) {
    globalThis.__elurCallHandlerWithString("__elur_commit_ack", String(n));
}
function textOp(id, v) { return { op: "update-text", id: id, value: v }; }

// Contadores post-coalesce + tiempos (reloj real — solo se afirma ≥0).
(function () {
    resetMetricCapture();
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    host.emit(textOp(1, "a"));
    host.emit(textOp(1, "b"));
    host.emit({ op: "create-node", id: 2, type: "row" });
    bridge.fireFrame();
    var m = host.metrics();
    assertEq(m.commits, 1, "un commit");
    assertEq(m.emittedOps, 3, "3 ops emitidas");
    assertEq(m.opsSent, 2, "2 ops post-coalesce");
    assertEq(m.bytesSent, 0, "flushOps: JS no serializa bytes");
    assertEq(m.encodeMs, 0, "flushOps: sin encode JS");
    assert(m.jsActiveMs >= 0, "jsActiveMs ≥ 0");
    assert(m.queueWaitMs >= 0, "queueWaitMs ≥ 0");
    host.close();
})();

// Carril JSON: bytesSent/encodeMs medidos en JS.
(function () {
    resetMetricCapture();
    var flushed = [];
    globalThis.ElurBridge = {
        requestFrame: function () { },
        flush: function (json) { flushed.push(json); },
    };
    var host = createEmbeddedHost({});
    host.emit(textOp(1, "hola"));
    globalThis.__elurCallHandler("__elur_frame");
    var m = host.metrics();
    assertEq(flushed.length, 1, "un flush JSON");
    assertEq(m.opsSent, 1, "opsSent=1");
    assertEq(m.bytesSent, flushed[0].length, "bytesSent = longitud del JSON");
    assert(m.encodeMs >= 0, "encodeMs ≥ 0");
    host.close();
})();

// send→ack: latencia medida y purge acumulativo del mapa.
(function () {
    resetMetricCapture();
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    host.emit(textOp(1, "a"));
    bridge.fireFrame();
    host.emit(textOp(1, "b"));
    bridge.fireFrame();
    ack(2);
    var m = host.metrics();
    assertEq(m.ackSamples, 1, "un sample de ack");
    assert(m.ackLatencyAvgMs >= 0, "ackLatencyAvgMs ≥ 0");
    assertEq(m.pendingAcks, 0, "ack acumulativo purga ≤2");
    host.close();
})();

// Ring de eventos ≤64 y exportación acotada (cola ≤16).
(function () {
    resetMetricCapture();
    var host = createEmbeddedHost({});
    for (var i = 0; i < 70; i++) {
        host.suspend();
        host.resume();
    }
    var m = host.metrics();
    assertEq(m.events.length, 16, "snapshot exporta cola ≤16");
    assertEq(m.events[m.events.length - 1].ev, "resume", "último evento = resume");
    host.close();
})();

// Push cadenciado: 1024 commits → una línea; close() → línea final.
(function () {
    resetMetricCapture();
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    for (var i = 0; i < 1024; i++) {
        host.emit(textOp(1, "v" + i));
        bridge.fireFrame();
    }
    assertEq(metricLines.length, 1, "una línea [metrics-js] en 1024 commits");
    assert(metricLines[0].indexOf("[metrics-js] ") === 0, "prefijo del reporte");
    var snap = JSON.parse(metricLines[0].substring(13));
    assertEq(snap.commits, 1024, "snapshot lleva commits=1024");
    host.close();
    assertEq(metricLines.length, 2, "close() emite el reporte final");
    var fin = JSON.parse(metricLines[1].substring(13));
    assertEq(fin.events[fin.events.length - 1].ev, "close", "evento close en la cola");
})();

// handlersInvoked: solo handlers de app — los __elur_* internos no cuentan.
(function () {
    resetMetricCapture();
    var bridge = makeBridge();
    var calls = 0;
    var host = createEmbeddedHost({ h1: function () { calls++; } });
    host.dispatchEvent("h1", "{}");
    host.dispatchEvent("h1", "{}");
    host.emit(textOp(1, "x"));
    bridge.fireFrame();
    ack(1);
    assertEq(calls, 2, "dos invocaciones de handler");
    assertEq(host.metrics().handlersInvoked, 2, "__elur_* no cuentan");
    host.close();
})();

// Gauges del reconciler bajo screen; sin gauges → {}.
(function () {
    resetMetricCapture();
    var host = createEmbeddedHost({}, {
        gauges: function () { return { nodes: 42, effects: 7 }; },
    });
    assertEq(host.metrics().screen.nodes, 42, "gauges llegan a screen");
    host.close();
    var bare = createEmbeddedHost({});
    var s = bare.metrics().screen;
    assertEq(Object.keys(s).length, 0, "sin gauges screen={}");
    bare.close();
})();

console.log = savedLog;
console.log("PARITY-END embedded-metrics passed=" + passed + " failed=" + failed);
for (var r = 0; r < results.length; r++) console.log(results[r]);
if (failed > 0 && typeof std !== "undefined" && std.exit) std.exit(1);
