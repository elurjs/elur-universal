// tests/parity/state.js — U21/ADR-0075 bajo QuickJS-ng/Hermes:
// serialización y reconstrucción de NavState sin DOM. Espejo de
// tests/unit/test-state.test.ts — snapshotNavStack captura url+state
// del stack, restoreNavStack reconstruye por pushes secuenciales y
// siembra restoredState; el canal "state" viaja por el module runtime
// (save fire-and-forget / getRestore con snapshot del host).
//
// Corre con: qjs --std -I elurSignals.js -I elurRouter.js -I elurNative.js -I elurMount.js …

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
function end() {
    results.forEach(function (r) { console.log(r); });
    console.log("PARITY-END state passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("FAILED");
}

var routes = defineRoutes([
    { path: "/", component: function () { return Promise.resolve({ default: function () { return {}; } }); } },
    { path: "/d/:id", component: function () { return Promise.resolve({ default: function () { return {}; } }); } },
]);

var routerB = null;
var calls = [];
var routerA = createRouter({ routes: routes });
routerA.push("/").then(function () {
    return routerA.push("/d/4");
}).then(function () {
    routerA.saveState({ scroll: 42 });
    var nav = snapshotNavStack(routerA);
    assertEq(nav.stack.length, 2, "snapshot: 2 entries");
    assertEq(nav.stack[0].url, "/", "snapshot: parent url");
    assertEq(nav.stack[1].url, "/d/4", "snapshot: top url concreta");
    assertEq(nav.stack[1].state.scroll, 42, "snapshot: stateSnapshot viaja");

    // Declared app state se fusiona en el snapshot v1.
    var declared = { save: function () { return { flag: "on" }; }, restore: function () { } };
    var snap = snapshotState(routerA, declared);
    assertEq(snap.v, STATE_SNAPSHOT_VERSION, "snapshot: versión v1");
    assertEq(snap.app.flag, "on", "snapshot: app declarado presente");

    // JSON-serializable — el payload cruza callCommand como argsJson.
    var roundtrip = JSON.parse(JSON.stringify(snap));
    assertEq(roundtrip.nav.stack[1].url, "/d/4", "snapshot: round-trip JSON estable");

    // Restore en un router FRESCO — mismo routes, stack vacío.
    routerB = createRouter({ routes: routes });
    return restoreNavStack(routerB, roundtrip.nav);
}).then(function (ok) {
    assertEq(ok, true, "restore: cadena completa commiteó");
    var urls = routerB.stack.value.map(function (e) { return e.match.url; });
    assertEq(urls.join(","), "/,/d/4", "restore: stack reconstruido en orden");
    var top = routerB.stack.value[routerB.stack.value.length - 1];
    assertEq(top.stateSnapshot.scroll, 42, "restore: stateSnapshot re-sembrado en top");
    assertEq(routerB.restoredState.value.scroll, 42, "restore: restoredState expone el estado del top");
    assertEq(top.match.params.id, "4", "restore: params re-parseados desde la url");

    // Canal host: runtime de módulos con bridge fake — save llega como
    // callCommand, getRestore devuelve el snapshot sembrado por el host.
    var runtime = createModuleRuntime({
        callCommand: function (callId, module, command, argsJson) {
            calls.push({ callId: callId, module: module, command: command, args: JSON.parse(argsJson) });
        },
    });
    var savedSnapshot = { v: STATE_SNAPSHOT_VERSION, nav: { stack: [{ url: "/" }] }, app: { x: 1 } };
    var p = loadRestoreSnapshot(runtime);
    // El host responde getRestore con el snapshot que retuvo del Bundle.
    runtime.dispatchResult(calls[0].callId, true, { snapshot: savedSnapshot });
    return p;
}).then(function (snap) {
    assertEq(snap.nav.stack[0].url, "/", "getRestore: snapshot del host parseado");
    // v distinta → null (boot fresco, ignorado).
    var runtime2 = createModuleRuntime({
        callCommand: function (callId, module, command, argsJson) {
            calls.push({ callId: callId, module: module, command: command, args: {} });
        },
    });
    var p2 = loadRestoreSnapshot(runtime2);
    runtime2.dispatchResult(calls[1].callId, true, { snapshot: { v: 99, nav: { stack: [] } } });
    return p2;
}).then(function (snap2) {
    assertEq(snap2, null, "getRestore: versión desconocida → null");
    // save fire-and-forget: persiste sin await; host ausente → sin crash.
    var runtime3 = createModuleRuntime({
        callCommand: function (callId, module, command, argsJson) {
            calls.push({ callId: callId, module: module, command: command, args: JSON.parse(argsJson) });
        },
    });
    runtime3.register(stateModuleDef);
    persistSnapshot(runtime3, { v: 1, nav: { stack: [{ url: "/x" }] } });
    var saveCall = calls[calls.length - 1];
    assertEq(saveCall.command, "save", "persist: comando save emitido");
    assertEq(saveCall.args.nav.stack[0].url, "/x", "persist: payload íntegro en argsJson");
    end();
}).catch(function (e) {
    console.log("  FAIL: cadena async — " + (e && e.message || e));
    failed++;
    end();
});
