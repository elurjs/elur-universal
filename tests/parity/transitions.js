// QuickJS-ng parity: registry declarativo de transiciones (ADR-0165) —
// el screen-host resuelve {kind:"custom",name} → {…,def} al emitir
// nav-*; nombre desconocido degrada a system. DOM-free.
//
// Corre con: qjs --std -I elurSignals.js -I elurRouter.js -I elurUi.js tests/parity/transitions.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function navOp(ops) {
    for (var i = 0; i < ops.length; i++) {
        var o = ops[i].op;
        if (o === "nav-push" || o === "nav-pop" || o === "nav-replace") return ops[i];
    }
    return null;
}

function mkScreen(label) {
    return function () { return ui`<column><text>${label}</text></column>`; };
}

var ZOOM = {
    duration: 280, easing: "ease-out",
    incoming: { from: { x: "100%", scale: 0.5 }, to: { x: 0, scale: 1 } },
    outgoing: { from: { opacity: 1 }, to: { opacity: 0.2 } },
};
registerTransition("zoom", ZOOM);

var routes = defineRoutes([
    { path: "/", shell: "main", component: function () { return Promise.resolve({ default: mkScreen("A") }); } },
    { path: "/b", shell: "main", parent: "/", component: function () { return Promise.resolve({ default: mkScreen("B") }); } },
    { path: "/c", shell: "main", parent: "/", component: function () { return Promise.resolve({ default: mkScreen("C") }); } },
]);
var shells = defineShells([{ id: "main", kind: "stack" }]);

var ops = [];
var handlers = {};
var router = createRouter({ routes: routes, shells: shells });
createScreenHost({
    router: router, routes: routes, shells: shells,
    emit: function (op) { ops.push(op); },
    handlers: handlers,
});

function flush() {
    return Promise.resolve().then(function () { }).then(function () { })
        .then(function () { }).then(function () { });
}

router.push("/").then(flush).then(function () {
    // push sin hint → la op nav-replace no lleva spec
    var op0 = navOp(ops);
    assert(op0 && op0.transition === undefined, "push sin hint: spec ausente");

    // push custom registrada → la op nav-push lleva el def adjunto
    ops = [];
    return router.push("/b", { transition: { kind: "custom", name: "zoom" } }).then(flush);
}).then(function () {
    var op = navOp(ops);
    assert(op && op.op === "nav-push", "push con transition emite nav-push");
    var t = op && op.transition;
    assert(t && t.kind === "custom" && t.name === "zoom", "spec conserva kind+name");
    assert(t && t.def === ZOOM, "el def registrado viaja en la op (identidad)");
    assert(t && t.def.incoming.from.x === "100%", "def.incoming.from.x intacto por el wire");

    // spec.duration explícita sobrevive junto al def
    ops = [];
    return router.push("/c", { transition: { kind: "custom", name: "zoom", duration: 90 } }).then(flush);
}).then(function () {
    var t = navOp(ops) && navOp(ops).transition;
    assert(t && t.kind === "custom" && t.duration === 90 && t.def === ZOOM,
        "spec.duration explícita viaja junto al def");

    // nombre desconocido → system (la op no lleva def)
    ops = [];
    return router.pop({ transition: { kind: "custom", name: "fantasma" } }).then(flush);
}).then(function () {
    var op = navOp(ops);
    var t = op && op.transition;
    assert(t && t.kind === "system" && !t.def, "custom desconocida degrada a system sin def");

    console.log("PARITY-END transitions passed=" + passed + " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
});
