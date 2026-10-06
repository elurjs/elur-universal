// tests/parity/mount-embedded.js
// U16 — mountEmbeddedApp bajo QuickJS-ng/Hermes: composition root
// DOM-free. Espejo de tests/unit/test-mount-app.test.ts — verifica que
// el mount embebido (defineApp → EmbeddedHost → ScreenHost/reconciler +
// handlers __elur_*) corre sin DOM y navega igual que en vitest.
//
// Corre con: qjs --std -I elurSignals.js -I elurRouter.js -I elurMount.js …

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
    console.log("PARITY-END mount-embedded passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("FAILED");
}

// Bridge fake — flushOps recoge las ops por frame; supportsNativeList
// declara la cap (ADR-0054).
var flushedOps = [];
globalThis.ElurBridge = {
    engine: "parity",
    flush: function () { },
    flushOps: function (_frame, ops) { flushedOps.push(ops); },
    supportsNativeList: function () { return true; },
};

function doc(text) {
    return {
        irVersion: 10,
        root: { type: "text", text: text },
    };
}

// App documento — UIResult shape público (document/signals/handlers).
var docApp = defineApp({
    document: doc("hola"),
    signals: {},
    handlers: {},
});

var m1 = mountEmbeddedApp(docApp);
assert(m1.screenHost === null, "documento: screenHost null");
assert(typeof m1.host.flush === "function", "documento: host expuesto");
assertEq(m1.host.versions().caps.nativeList, true, "cap native-list leída del host");
// El mount del documento emite ops al bridge (reconciler → flush).
m1.host.flush();
var allOps = [];
flushedOps.forEach(function (ops) { ops.forEach(function (o) { allOps.push(o); }); });
assert(allOps.some(function (o) { return o.op === "create-node"; }),
    "documento: create-node emitió por el bridge");

// App routed — router expuesto por el bundle elurRouter.
// component es un module loader: () => Promise<{default: factory}>.
var routes = defineRoutes([
    {
        path: "/", component: function () {
            return Promise.resolve({
                default: function () {
                    return { document: doc("home"), signals: {}, handlers: {} };
                }
            });
        }
    },
    {
        path: "/d/:id", component: function () {
            return Promise.resolve({
                default: function () {
                    return { document: doc("d"), signals: {}, handlers: {} };
                }
            });
        }
    },
]);
var routed = defineApp({
    router: createRouter({ routes: routes }),
    routes: routes,
    handlers: {},
});
var m2 = mountEmbeddedApp(routed);
assert(m2.screenHost !== null, "routed: screenHost presente");
["__elur_back", "__elur_swipe_begin", "__elur_swipe_commit",
    "__elur_swipe_cancel", "__elur_deeplink"].forEach(function (n) {
        assertEq(typeof routed.handlers[n], "function", "handler reservado " + n);
    });

function top() {
    var s = routed.router.stack.value;
    return s[s.length - 1];
}

function microtasks(n) {
    var p = Promise.resolve();
    for (var i = 0; i < n; i++) p = p.then(function () { });
    return p;
}

// ready = push inicial commiteado + primera pantalla montada.
m2.ready.then(function () {
    assertEq(top().match.url, "/", "push inicial a /");
    m2.host.flush();
    var allOps = [];
    flushedOps.forEach(function (ops) { ops.forEach(function (o) { allOps.push(o); }); });
    assert(allOps.some(function (o) { return o.op === "nav-replace" || o.op === "nav-push"; }),
        "routed: op nav emitida tras settled");
    assert(m2.screenHost.topEntry !== null, "routed: topEntry montada");
    routed.handlers["__elur_deeplink"]("/d/9");
    // U21: el deeplink se encola tras la negociación restoreGate —
    // microtasks antes de settled para que el push arranque.
    return microtasks(8).then(function () { return m2.screenHost.settled(); });
}).then(function () {
    assertEq(top().match.params.id, "9", "deeplink navega con params");
    routed.handlers["__elur_back"]();
    return m2.screenHost.settled();
}).then(function () {
    assertEq(top().match.url, "/", "__elur_back hace pop");
    end();
}).catch(function (e) {
    console.log("  FAIL: cadena async — " + (e && e.message || e));
    failed++;
    end();
});
