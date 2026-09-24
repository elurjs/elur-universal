// tests/parity/embedded-host.js
// U09 — lane outbound del host embebido: único punto de admisión de
// commits (flush), backpressure por ack sin escape de overflow, cota
// dura con fallo explícito y fusión de list-update por (id,key).
// Espejo de tests/unit/test-embedded-host.test.ts bajo
// QuickJS-ng/Hermes — el backend es DOM-free.
//
// Corre con: qjs --std -I elurBackendAndroid.js tests/parity/embedded-host.js

// qjs --std solo expone console.log — el host nativo sí provee error().
if (typeof console !== "undefined" && !console.error) console.error = console.log;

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

function makeBridge() {
    var self = {
        flushCalls: [],
        frameRequests: 0,
        requestFrame: function () { self.frameRequests++; },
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

// U09 — emit nunca publica por cuenta: 9000 ops esperan la frontera.
(function () {
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    var i;
    for (i = 0; i < 9000; i++) host.emit(textOp(i + 100, "v" + i));
    assertEq(bridge.flushCalls.length, 0, "sin frame no hay commit pese a 9000 ops");
    assertEq(host.metrics().depth, 9000, "las 9000 quedan pendientes");
    bridge.fireFrame();
    assertEq(bridge.flushCalls.length, 1, "un solo commit en la frontera");
    assertEq(bridge.flushCalls[0].ops.length, 9000, "las 9000 viajan juntas");
    host.close();
})();

// U09 — el overflow ya no elude MAX_IN_FLIGHT: stall sostenido y
// convergencia en un solo commit al liberarse el ack.
(function () {
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    var i;
    host.emit(textOp(1, "a"));
    bridge.fireFrame();
    ack(1);
    for (i = 0; i < 4; i++) {
        host.emit(textOp(1, "b" + i));
        bridge.fireFrame();
    }
    assertEq(host.metrics().pendingAcks, 4, "4 commits en vuelo");
    var sent = bridge.flushCalls.length;
    for (i = 0; i < 9000; i++) host.emit(textOp(i + 1000, "v" + i));
    bridge.fireFrame();
    assertEq(bridge.flushCalls.length, sent, "ráfaga bajo stall no publica");
    assertEq(host.metrics().pendingAcks, 4, "pendingAcks sigue en 4");
    ack(2);
    assertEq(bridge.flushCalls.length, sent + 1, "el ack libera un solo commit");
    assertEq(bridge.flushCalls[bridge.flushCalls.length - 1].ops.length, 9000,
        "las 9000 convergen en ese commit");
    assertEq(host.metrics().depth, 0, "cola drenada");
    host.close();
})();

// U09 — cota dura HARD_PENDING=65536: fallo explícito, no cola ilimitada.
(function () {
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    var i;
    for (i = 0; i < 65536; i++) host.emit(textOp(i + 1000, "v" + i));
    assertEq(host.state(), "closing", "overflow → sesión closing");
    assertEq(host.metrics().overflowFailed, 1, "overflowFailed=1");
    host.emit(textOp(1, "x"));
    assertEq(host.metrics().droppedAfterClose, 1, "trabajo tardío contado");
    bridge.fireFrame();
    assertEq(bridge.flushCalls.length, 0, "nada llega al bridge tras el fallo");
    host.close();
})();

// U09 — list-update se fusiona por (id,key): fields latest-wins,
// removed ∪ menos reañadidos; otra key no se fusiona; splice es barrera.
(function () {
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    host.emit({ op: "list-update", id: 7, key: "k1", fields: { likes: 1, img: "a" }, removed: ["tmp"] });
    host.emit({ op: "list-update", id: 7, key: "k1", fields: { likes: 2, tmp: "b" }, removed: ["img"] });
    host.emit({ op: "list-update", id: 7, key: "k2", fields: { likes: 9 }, removed: [] });
    bridge.fireFrame();
    var ops = bridge.flushCalls[0].ops;
    assertEq(ops.length, 2, "k1 fusionado + k2 aparte");
    assertEq(ops[0].fields.likes, 2, "fields latest-wins por campo");
    assertEq(ops[0].fields.img, "a", "campo no pisado sobrevive");
    assertEq(ops[0].removed.join(","), "img", "removed ∪ menos reañadido (tmp sale)");
    assertEq(host.metrics().coalescedOps, 1, "una fusión contada");

    host.emit({ op: "list-update", id: 7, key: "k1", fields: { likes: 1 }, removed: [] });
    host.emit({ op: "list-splice", id: 7, index: 0, removeCount: 0, items: [] });
    host.emit({ op: "list-update", id: 7, key: "k1", fields: { likes: 2 }, removed: [] });
    bridge.fireFrame();
    assertEq(bridge.flushCalls[1].ops.length, 3, "splice es barrera de merge");
    host.close();
})();

// U11 — suspend real: emit acumula sin programar, un frame tardío se
// consume sin cbs ni flush, resume rearma y un frame commitea.
(function () {
    var bridge = makeBridge();
    var host = createEmbeddedHost({});
    host.suspend();
    assertEq(host.state(), "suspended", "suspend → suspended");
    host.emit(textOp(1, "a"));
    host.emit(textOp(1, "b"));
    assertEq(bridge.frameRequests, 0, "sin frames en background");
    bridge.fireFrame(); // vsync tardío durante suspensión
    assertEq(bridge.flushCalls.length, 0, "frame suspendido no commitea");
    assertEq(host.metrics().depth, 1, "ops pendientes bajo suspensión");
    globalThis.__elurCallHandler("__elur_resume");
    assertEq(bridge.frameRequests, 1, "resume rearma el frame");
    assertEq(bridge.flushCalls.length, 0, "resume no hace bypass");
    bridge.fireFrame();
    assertEq(bridge.flushCalls.length, 1, "commit único tras resume");
    assertEq(bridge.flushCalls[0].ops[0].value, "b", "latest-wins viajó");
    host.close();
})();

console.log("PARITY-END embedded-host passed=" + passed + " failed=" + failed);
for (var r = 0; r < results.length; r++) console.log(results[r]);
if (failed > 0 && typeof std !== "undefined" && std.exit) std.exit(1);
