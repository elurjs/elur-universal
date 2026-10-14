// test-sdui-gateway-quickjs.js
// QuickJS/Hermes parity: gateway SDUI (ADR-0182 §P1) — negociación
// live/static por perfil, rechazo de intents en static, fallbacks de
// plataforma, manifestDigest estable. DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var ENV = {
    sdui: SDUI_VERSION,
    signals: { name: "marea", granted: false },
    doc: {
        root: {
            type: "column",
            children: [
                {
                    when: { ref: "granted" },
                    then: { type: "text", text: "ok" },
                    else: { type: "text", text: { expr: { concat: ["no ", { ref: "name" }] } } },
                },
                {
                    type: "canvas",
                    fallback: { type: "text", text: "mapa off" },
                },
            ],
        },
    },
};

var liveProfile = { platform: "web", ir: 10, sdui: SDUI_VERSION };
var plainProfile = { platform: "linux", ir: 10 };

// live: el envelope viaja con dialecto intacto
var r = serveEnvelope(ENV, liveProfile);
assert(r.mode === "live", "perfil sdui → live");
assert(r.envelope.doc.root.children[0].when !== undefined,
    "live conserva when");

// static: evalúa una vez, exprs resueltas, canvas → fallback
r = serveEnvelope(ENV, plainProfile);
assert(r.mode === "static", "perfil plano → static");
assert(r.document.irVersion === 10, "static emite IR vigente");
var kids = r.document.root.children;
assert(kids.length === 2, "static: 2 hijos");
assert(kids[0].type === "text" && kids[0].text === "no marea",
    "static: rama else evaluada");
assert(kids[1].type === "text" && kids[1].text === "mapa off",
    "static: fallback sustituye canvas en linux");

// static + do-blocks → rechazo de intents
var threw = false;
try {
    serveEnvelope({
        sdui: SDUI_VERSION,
        doc: {
            root: {
                type: "button",
                events: { press: { do: [{ emit: "x" }] } },
            },
        },
    }, plainProfile);
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.gateway.intents";
    });
}
assert(threw === true, "static+do → rechazo intents");

// static + handler por nombre → servible
r = serveEnvelope({
    sdui: SDUI_VERSION,
    doc: {
        root: {
            type: "button",
            events: { press: { handler: "openMap" } },
        },
    },
}, plainProfile);
assert(r.mode === "static", "handler por nombre → static ok");
assert(r.document.root.events.press.handler === "openMap",
    "handler pasa tal cual");

// ir distinto sin dialecto → rechazo de versión
threw = false;
try {
    serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "text" } } },
        { platform: "web", ir: 9 });
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.gateway.version";
    });
}
assert(threw === true, "ir≠ → rechazo version");

// fallback ausente en plataforma sin materialización → error capability
threw = false;
try {
    serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "canvas" } } },
        { platform: "linux", ir: 10, sdui: SDUI_VERSION });
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.node.platform" && d.profile === "linux";
    });
}
assert(threw === true, "canvas sin fallback en linux → error");

// manifestDigest estable
var d1 = manifestDigest({ modules: { m: { c: { input: {}, output: {} } } }, nav: ["/a"] });
var d2 = manifestDigest({ nav: ["/a"], modules: { m: { c: { output: {}, input: {} } } } });
assert(d1 === d2, "digest ignora orden de claves");
assert(/^[0-9a-f]{8}$/.test(d1), "digest formato hex8");
assert(manifestDigest({ nav: ["/b"] }) !== d1, "digest cambia con contenido");

// applyPlatformFallbacks profundo
var fb = applyPlatformFallbacks({
    type: "column",
    children: [
        { type: "canvas", fallback: { type: "row" } },
        { when: { lit: true }, then: { type: "canvas", fallback: { type: "text" } } },
    ],
}, "linux");
assert(fb.children[0].type === "row", "fallback en children");
assert(fb.children[1].then.type === "text", "fallback dentro de when");

console.log("PARITY-END sdui-gateway passed=" + passed + " failed=" + failed);
