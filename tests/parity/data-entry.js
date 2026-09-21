// test-data-entry-quickjs.js
// QuickJS/Hermes parity: data por entry en screen-host (R3.6) — la data
// SSR se consume una sola vez en la entry servida (dataUrl); el resto
// de rutas con meta.hasLoader fetchea la suya via loadData. DOM-free:
// loadData es un hook inyectado (fetch vive en el backend web).
//
// Corre con: qjs --std -I elurSignals.js -I elurRouter.js -I elurUi.js tests/parity/data-entry.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function topScreen(ctx) {
    return ui`<column><text>top=${ctx.data === undefined ? "none" : "has"}</text></column>`;
}
function itemScreen(ctx) {
    return ui`<column><text>item=${ctx.data === undefined ? "none" : "has"}</text></column>`;
}
function plainScreen(ctx) {
    return ui`<column><text>plain=${ctx.data === undefined ? "none" : "has"}</text></column>`;
}

var routes = defineRoutes([
    {
        path: "/", shell: "main",
        meta: { hasLoader: true, dataPath: "/app/page.data.ts" },
        component: function () { return Promise.resolve({ default: topScreen }); }
    },
    {
        path: "/list/:id", shell: "main",
        meta: { hasLoader: true, dataPath: "/app/list/[id]/page.data.ts" },
        component: function () { return Promise.resolve({ default: itemScreen }); }
    },
    {
        path: "/plain", shell: "main",
        component: function () { return Promise.resolve({ default: plainScreen }); }
    },
]);
var shells = defineShells([{ id: "main", kind: "stack" }]);

var ops = [];
var fetched = [];
var router = createRouter({ routes: routes, shells: shells });
var host = createScreenHost({
    router: router, routes: routes, shells: shells,
    emit: function (op) { ops.push(op); },
    handlers: {},
    data: { from: "ssr" }, dataUrl: "/",
    loadData: function (a) {
        fetched.push(a.url);
        return Promise.resolve({ fetched: a.url });
    },
});

function textHas(s) {
    return ops.some(function (o) { return o.op === "update-text" && o.value.indexOf(s) >= 0; });
}
function flush() {
    return Promise.resolve().then(function () { }).then(function () { })
        .then(function () { }).then(function () { });
}

router.push("/").then(flush).then(function () {
    // "/" consume la data SSR (dataUrl coincide) — sin fetch.
    assert(textHas("top=has"), "entry servida consume la data SSR");
    assert(fetched.length === 0, "entry servida no fetchea");

    ops = [];
    return router.push("/list/42").then(flush);
}).then(function () {
    // Entry con loader distinta de dataUrl → loadData por entry.
    assert(textHas("item=has"), "entry con loader recibe su data fetcheada");
    assert(fetched.length === 1 && fetched[0] === "/list/42",
        "loadData llamado una vez con la url de la entry");

    ops = [];
    return router.push("/plain").then(flush);
}).then(function () {
    // Sin loader → data undefined (la SSR no se hereda).
    assert(textHas("plain=none"), "entry sin loader no hereda data SSR");
    assert(fetched.length === 1, "sin loader no hay fetch extra");

    console.log("PARITY-END data-entry passed=" + passed + " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
});
