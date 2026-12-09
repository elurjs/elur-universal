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
// windows: perfil plano sin sdui y además sin canvas (linux materializa
// canvas desde 0.6.0 — ADR-0244 — así que el fallback se verifica en windows)
var plainProfile = { platform: "windows", ir: 10 };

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
    "static: fallback sustituye canvas en windows");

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

// ir futuro → rechazo de versión
threw = false;
try {
    serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "text" } } },
        { platform: "web", ir: 11 });
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.gateway.version";
    });
}
assert(threw === true, "ir futuro → rechazo version");
// ir=8 → la cadena completa 10→…→1 lo sirve (el piso es ir<1)
var r8 = serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "text" } } },
    { platform: "web", ir: 8 });
assert(r8.mode === "static" && r8.document.irVersion === 8,
    "ir=8 servible por la cadena completa (irVersion=" +
    (r8.document && r8.document.irVersion) + ")");
// ir=0 → bajo el piso del contrato (ir≥1) → rechazo downlevel.version
threw = false;
try {
    serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "text" } } },
        { platform: "web", ir: 0 });
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.downlevel.version";
    });
}
assert(threw === true, "ir=0 bajo el piso → downlevel.version");

// fallback ausente en plataforma sin materialización → error capability
threw = false;
try {
    serveEnvelope({ sdui: SDUI_VERSION, doc: { root: { type: "canvas" } } },
        { platform: "windows", ir: 10, sdui: SDUI_VERSION });
} catch (e) {
    threw = e.diagnostics && e.diagnostics.some(function (d) {
        return d.rule === "sdui.node.platform" && d.profile === "windows";
    });
}
assert(threw === true, "canvas sin fallback en windows → error");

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
}, "windows");
assert(fb.children[0].type === "row", "fallback en children");
assert(fb.children[1].then.type === "text", "fallback dentro de when");

// profileFromRuntime: descriptor → perfil con digest de manifiesto
var pm = { nav: ["/home"] };
var pr = profileFromRuntime(
    { platform: "android", ir: 10, sdui: SDUI_VERSION },
    { manifest: pm });
assert(pr.profile !== null, "profileFromRuntime android → perfil");
assert(pr.profile.platform === "android" && pr.profile.sdui === SDUI_VERSION,
    "perfil lleva platform+sdui");
assert(pr.profile.manifest === manifestDigest(pm),
    "perfil lleva digest del manifiesto");
assert(pr.diagnostics.length === 0, "profileFromRuntime sin diagnósticos");
var prBad = profileFromRuntime({ platform: "node", ir: 10 });
assert(prBad.profile === null, "node sin columna → null");
assert(prBad.diagnostics[0].rule === "sdui.profile.platform",
    "diagnóstico sdui.profile.platform");

// digest del perfil ≠ manifiesto de autorización → warn en diagnostics
var envWarn = { sdui: SDUI_VERSION, doc: { root: { type: "text", text: "x" } } };
var rW = serveEnvelope(envWarn,
    { platform: "web", ir: 10, sdui: SDUI_VERSION, manifest: "deadbeef" },
    { manifest: pm });
assert(rW.mode === "live", "warn de digest no cambia el modo");
assert(rW.diagnostics.some(function (d) {
    return d.rule === "sdui.gateway.manifest" && d.severity === "warn";
}), "digest ≠ → warn sdui.gateway.manifest");
var rOk = serveEnvelope(envWarn,
    { platform: "web", ir: 10, sdui: SDUI_VERSION, manifest: manifestDigest(pm) },
    { manifest: pm });
assert(!rOk.diagnostics.some(function (d) {
    return d.rule === "sdui.gateway.manifest";
}), "digest = → sin warn");

console.log("PARITY-END sdui-gateway passed=" + passed + " failed=" + failed);
