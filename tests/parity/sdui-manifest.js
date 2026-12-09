// test-sdui-manifest-quickjs.js
// QuickJS/Hermes parity: manifiestos declarativos + lowering estático
// (ADR-0182) — manifestFromDefs desde NativeModuleDef, intents
// autorizados vs rechazados (intent-auth), perfil de plataforma desde
// PROPS_CAPABILITY, mode:"static" sin señales derivadas. DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var def = {
    name: "location", abiVersion: 1, version: "1.0.0", capabilities: [],
    commands: {
        getCurrentPosition: {
            input: { accuracy: "'high'|'balanced'|'low'?" },
            output: { lat: "number", lon: "number" },
        },
    },
};
var manifest = manifestFromDefs([def], {
    actions: { picked: { args: { id: "string" } } },
    nav: ["/detalle"],
});

function envWith(intents) {
    return {
        sdui: SDUI_VERSION,
        doc: { root: { type: "button", events: { press: { do: intents } } } },
    };
}

// spec types contra el DSL (parseSpecType viene del bundle elurNative)
assert(checkSpecValue(parseSpecType("'a'|'b'"), "a") === true, "union lit ok");
assert(checkSpecValue(parseSpecType("'a'|'b'"), "z") === false, "union lit no");
assert(checkSpecValue(parseSpecType("number[]"), [1, 2]) === true, "array ok");
assert(checkSpecValue(parseSpecType("number[]"), [1, "x"]) === false, "array no");
assert(checkSpecValue(parseSpecType("string|null"), null) === true, "nullable");
assert(checkSpecValue(parseSpecType("boolean"), 0) === false, "no coercion");

// intent autorizado con args válidos
var r = validateEnvelope(envWith([
    { module: "location.getCurrentPosition", args: { accuracy: "low" } },
]), { manifest: manifest });
assert(r.ok === true, "intent manifest ok: " + JSON.stringify(r.diagnostics));

// módulo fuera de manifiesto → intent-auth
r = validateEnvelope(envWith([{ module: "x.y" }]), { manifest: manifest });
assert(r.ok === false && r.diagnostics.some(function (d) {
    return d.class === "intent-auth";
}), "módulo no declarado → intent-auth");

// arg literal incompatible con CommandSpec.input
r = validateEnvelope(envWith([
    { module: "location.getCurrentPosition", args: { accuracy: "max" } },
]), { manifest: manifest });
assert(r.ok === false && r.diagnostics.some(function (d) {
    return d.rule === "sdui.intent.args";
}), "arg inválido → sdui.intent.args");

// emit fuera del manifiesto
r = validateEnvelope(envWith([{ emit: "inventado" }]), { manifest: manifest });
assert(r.ok === false && r.diagnostics.some(function (d) {
    return d.rule === "sdui.intent.emit";
}), "emit no declarado → intent-auth");

// nav dentro del manifiesto
r = validateEnvelope(envWith([{ nav: "/detalle" }]), { manifest: manifest });
assert(r.ok === true, "nav declarada ok");

// sin manifiesto + do-blocks → info manifest.absent
r = validateEnvelope(envWith([{ emit: "x" }]));
assert(r.diagnostics.some(function (d) {
    return d.rule === "sdui.manifest.absent" && d.severity === "info";
}), "sin manifiesto → info manifest.absent");

// platform: canvas sin materialización en windows (linux lo tiene desde 0.6.0)
r = validateEnvelope(
    { sdui: SDUI_VERSION, doc: { root: { type: "canvas" } } },
    { platform: "windows" });
assert(r.ok === false && r.diagnostics.some(function (d) {
    return d.rule === "sdui.node.platform" && d.profile === "windows";
}), "canvas en windows → capability error");

// static lowering: when+else resuelve rama, expr evaluada, sin derivadas
var st = mountEnvelope({
    sdui: SDUI_VERSION,
    signals: { granted: true, name: "marea" },
    doc: {
        root: {
            type: "column",
            children: [
                {
                    when: { not: { ref: "granted" } },
                    then: { type: "button" },
                    else: {
                        type: "text",
                        text: { expr: { concat: ["ok ", { ref: "name" }] } },
                    },
                },
                {
                    switch: { ref: "name" },
                    cases: { marea: { type: "text", text: "rama marea" } },
                    default: { type: "text", text: "def" },
                },
            ],
        },
    },
}, {}, { mode: "static" });
var kids = st.document.root.children;
assert(kids.length === 2, "static: dos hijos");
assert(kids[0].type === "text" && kids[0].text === "ok marea",
    "static: rama else con expr evaluada");
assert(kids[1].text === "rama marea", "static: switch → caso ganador");
var derived = Object.keys(st.signals).filter(function (k) {
    return k.indexOf("__sdui_") === 0;
});
assert(derived.length === 0, "static: sin señales derivadas");

// static: {expr} en props → literal
var st2 = mountEnvelope({
    sdui: SDUI_VERSION,
    signals: { n: 5 },
    doc: {
        root: {
            type: "button",
            props: { disabled: { expr: { gt: [{ ref: "n" }, 3] } } },
        },
    },
}, {}, { mode: "static" });
assert(st2.document.root.props.disabled === true, "static: prop expr→literal");

console.log("PARITY-END sdui-manifest passed=" + passed + " failed=" + failed);
