// test-sdui-client-quickjs.js
// QuickJS/Hermes parity: cliente SDUI (ADR-0182) — fetchServed con
// transporte inyectable en memoria: etag condicional → 304 →
// notModified; envelopeFresh (ttl en segundos); rechazos tipados.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSdui.js tests/parity/sdui-client.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var PROFILE = { platform: "android", ir: 10, sdui: SDUI_VERSION };
var ENV = {
    sdui: SDUI_VERSION,
    etag: "doc@a41c",
    ttl: 300,
    signals: { n: 1 },
    doc: { root: { type: "text", text: "hola" } },
};

function transport200(body) {
    return function () {
        return Promise.resolve({ status: 200, body: JSON.stringify(body) });
    };
}

var seen = null;
fetchServed({
    url: "http://g", doc: "home", profile: PROFILE, etag: "doc@a41c",
    transport: function (req) {
        seen = req;
        return Promise.resolve({
            status: 200,
            body: JSON.stringify({ mode: "live", envelope: ENV }),
        });
    },
}).then(function (res) {
    assert(res.mode === "live", "live con envelope");
    assert(JSON.parse(seen.body).etag === "doc@a41c",
        "etag viaja en la petición");
    return fetchServed({
        url: "http://g", doc: "home", profile: PROFILE, etag: "doc@a41c",
        transport: function () {
            return Promise.resolve({ status: 304, body: "" });
        },
    });
}).then(function (res) {
    assert(res.mode === "notModified", "304 → notModified");
    var threw = false;
    try { materializeServed(res, {}); } catch (e) { threw = true; }
    assert(threw, "notModified no materializa (throw tipado)");

    var t0 = 1000000;
    assert(envelopeFresh(ENV, t0, t0 + 299000) === true,
        "ttl: fresca dentro de la ventana");
    assert(envelopeFresh(ENV, t0, t0 + 300000) === false,
        "ttl: vencida en el borde");
    var sinTtl = { sdui: SDUI_VERSION, doc: ENV.doc };
    assert(envelopeFresh(sinTtl, t0, t0) === false,
        "sin ttl → nunca fresca");
    var ttl0 = { sdui: SDUI_VERSION, ttl: 0, doc: ENV.doc };
    assert(envelopeFresh(ttl0, t0, t0) === false,
        "ttl 0 → nunca fresca");

    return fetchServed({
        url: "http://g", doc: "home", profile: PROFILE,
        transport: function () {
            return Promise.resolve({
                status: 409,
                body: JSON.stringify({
                    diagnostics: [{
                        rule: "sdui.gateway.version", class: "capability",
                        severity: "error", message: "ir futuro",
                    }],
                }),
            });
        },
    }).then(function () {
        assert(false, "409 debió lanzar");
    }, function (e) {
        var d = (e && e.diagnostics) || [];
        assert(d.length === 1 && d[0].rule === "sdui.gateway.version",
            "409 propaga diagnósticos");
    });
}).then(function () {
    console.log("PARITY-END sdui-client passed=" + passed + " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
}, function (e) {
    failed++;
    console.log("FAIL: cadena rechazada — " + (e && e.message || e));
    console.log("PARITY-END sdui-client passed=" + passed + " failed=" + failed);
    throw e;
});
