// test-screen-host-quickjs.js
// QuickJS-ng parity: flujo router → screen-host → Display List (DOM-free).
// Emula al backend: collecta ops en un array y despacha handlers por nombre.
//
// Corre con: qjs --std -I elurSignals.js -I elurRouter.js -I elurUi.js tests/parity/screen-host.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}
function assertOps(ops, opName, msg) {
    assert(ops.some(function (o) { return o.op === opName; }), msg);
}

function homeScreen(ctx) {
    return ui`<column id="root"><text>HOME</text>
        <button @press=${function () { return ctx.router.push("/d/7"); }}><text>go</text></button>
    </column>`;
}
function detailScreen(ctx) {
    var n = signal(0);
    return ui`<column id="root"><text>Detalle ${ctx.params.id}</text>
        <text>n=${n}</text>
        <button @press=${function () { n.value = n.value + 1; }}><text>+</text></button>
        <button @press=${function () { return ctx.router.pop(); }}><text>back</text></button>
    </column>`;
}

var routes = defineRoutes([
    { path: "/", shell: "main", component: function () { return Promise.resolve({ default: homeScreen }); } },
    { path: "/d/:id", shell: "main", parent: "/", component: function () { return Promise.resolve({ default: detailScreen }); } },
]);
var shells = defineShells([{ id: "main", kind: "stack" }]);

var ops = [];
var handlers = {};
var router = createRouter({ routes: routes, shells: shells });
var host = createScreenHost({
    router: router, routes: routes, shells: shells,
    emit: function (op) { ops.push(op); },
    handlers: handlers,
});

function handlerFor(opSeq, label) {
    // última attach-event cuyo subtree contiene un update-text == label
    var idx = -1;
    for (var i = opSeq.length - 1; i >= 0; i--) {
        if (opSeq[i].op === "attach-event") { idx = i; break; }
    }
    return idx >= 0 ? opSeq[idx].handler : null;
}

// Vacía la cola de microtasks (el loader async del screen + effects)
function flush() {
    return Promise.resolve().then(function () { }).then(function () { })
        .then(function () { }).then(function () { });
}

router.push("/").then(flush).then(function () {
    // flush de microtasks ya ocurrió al llegar al then
    assertOps(ops, "nav-replace", "push / emite nav-replace");
    assertOps(ops, "create-node", "push / emite create-node");
    assert(ops.some(function (o) { return o.op === "update-text" && o.value === "HOME"; }),
        "push / renderiza HOME");
    assertOps(ops, "update-props", "shell props emitidas (shell def)");

    // click "go" → push /d/7
    var h = handlerFor(ops);
    assert(h && handlers[h], "handler registrado para go");
    ops = [];
    return Promise.resolve(handlers[h]()).then(flush);
}).then(function () {
    assertOps(ops, "nav-push", "push /d/7 emite nav-push");
    assert(ops.some(function (o) { return o.op === "update-text" && o.value === "Detalle 7"; }),
        "params llegan al screen (Detalle 7)");

    // click "back" → pop → home re-attach
    var h = handlerFor(ops);
    ops = [];
    return Promise.resolve(handlers[h] ? handlers[h]() : null).then(flush);
}).then(function () {
    assertOps(ops, "nav-pop", "pop emite nav-pop");
    assert(ops.some(function (o) { return o.op === "insert-child"; }),
        "pop re-attacha la pantalla previa");
    assert(ops.some(function (o) { return o.op === "delete-node"; }),
        "pop destruye la pantalla saliente");

    console.log("[parity] screen-host: " + passed + " passed, " + failed + " failed");
    if (failed > 0) { throw new Error("parity failed"); }
});
