// test-sdui-security-quickjs.js
// QuickJS/Hermes parity: modelo de seguridad del envelope SDUI
// (ADR-0185) — keyring del cliente, anti-replay firmado (seq/
// notAfter), grants por firmante, cuota de worklet (tamaño + globals
// ensombrecidos) y allowlist de egreso http. DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function rules(ds) {
    return ds.map(function (d) { return d.rule; });
}

function pressDo(intent) {
    return { type: "button", events: { press: { do: [intent] } } };
}

function env(over) {
    var e = {
        sdui: SDUI_VERSION, ir: 10,
        doc: { root: { type: "column" } },
    };
    if (over) { for (var k in over) { e[k] = over[k]; } }
    return e;
}

// ── keyring ──

var sig = { alg: "ed25519", key: "k1", sig: "abc" };
assert(checkTrustedSigner(sig, ["k1"]).length === 0, "key pineada ok");
assert(rules(checkTrustedSigner(sig, ["kX"]))[0] ===
    "sdui.sig.untrusted", "key fuera de lista");
assert(checkTrustedSigner(
    { alg: "ed25519", key: "k1", sig: "a", kid: "srv" },
    { srv: "k1" }).length === 0, "kid→key pin ok");
assert(rules(checkTrustedSigner(
    { alg: "ed25519", key: "kEvil", sig: "a", kid: "srv" },
    { srv: "k1" }))[0] === "sdui.sig.untrusted", "pin roto");
assert(rules(checkTrustedSigner(
    { alg: "ed25519", key: "k1", sig: "a", kid: "viejo" },
    { srv: "k1" }))[0] === "sdui.sig.untrusted", "kid desconocido");

// ── campos temporales ──

assert(rules(validateEnvelope(env({ seq: 1.5 })).diagnostics)
    .indexOf("sdui.env.shape") >= 0, "seq fracción → shape");
assert(rules(validateEnvelope(env({ seq: -1 })).diagnostics)
    .indexOf("sdui.env.shape") >= 0, "seq negativo → shape");
assert(rules(validateEnvelope(env({ notAfter: "x" })).diagnostics)
    .indexOf("sdui.env.shape") >= 0, "notAfter no-num → shape");
assert(rules(validateEnvelope(env({ notAfter: 100 }),
    { nowMs: 101 }).diagnostics)
    .indexOf("sdui.env.expired") >= 0, "expirado");
assert(validateEnvelope(env({ notAfter: 100 }), { nowMs: 100 }).ok,
    "boundary aún válido");

// ── grants ──

assert(rules(validateEnvelope(env({
    doc: {
        root: pressDo({ module: "audio.play" }),
    }
}), { grants: { modules: ["http.request"] } }).diagnostics)
    .indexOf("sdui.grant.module") >= 0, "module fuera de grants");

assert(validateEnvelope(env({
    doc: {
        root: pressDo({
            module: "http.request",
            args: { url: "https://api.x/d" }
        }),
    }
}), { grants: { modules: ["http.*"], hosts: ["api.x"] } }).ok,
    "module http.* + host concedido");

assert(rules(validateEnvelope(env({
    doc: {
        root: pressDo({
            module: "http.request",
            args: { url: "https://evil.x/x" }
        }),
    }
}), { grants: { modules: ["http.*"], hosts: ["api.x"] } }).diagnostics)
    .indexOf("sdui.grant.hosts") >= 0, "egreso a host no concedido");

assert(rules(validateEnvelope(env({
    doc: {
        root: pressDo({ emit: "nuclear.launch" }),
    }
}), { grants: { emit: ["ui.ok"] } }).diagnostics)
    .indexOf("sdui.grant.emit") >= 0, "emit fuera de grants");

assert(rules(validateEnvelope(env({
    doc: {
        machines: {
            flujo: {
                initial: "a", states: {
                    a: { on: { go: "b" } }, b: {}
                }
            }
        },
        root: pressDo({ send: { machine: "flujo", event: "go" } }),
    }
}), { grants: { send: ["otra"] } }).diagnostics)
    .indexOf("sdui.grant.send") >= 0, "send fuera de grants");

assert(rules(validateEnvelope(env({
    doc: {
        root: pressDo({ nav: "https://evil.x/phish" }),
    }
}), { grants: { nav: ["https://app.x"] } }).diagnostics)
    .indexOf("sdui.grant.nav") >= 0, "nav fuera de prefijos");

// ── worklet quotas ──

var big = "x";
while (big.length <= SDUI_WORKLET_MAX_SRC) { big += big; }
assert(rules(validateEnvelope(env({
    doc: {
        root: { type: "column" },
        worklets: { big: { src: big } },
    }
})).diagnostics).indexOf("sdui.worklet.size") >= 0,
    "src > techo → size");

// ADR-0185 §forma — solo función literal: la evaluación `return (src)`
// de una expresión arbitraria ejecutaría IIFEs/efectos en el
// materializador sin presupuesto. Rechazo estático, nunca se evalúa.
var formDiags = rules(validateEnvelope(env({
    doc: {
        root: { type: "column" },
        worklets: {
            iife: { src: "(function(){ while(true){} })()" },
            seq2: { src: "function(){}; while(true){}" },
            call: { src: "function(){}()" },
            nested: { src: "((a)=>{while(1){}})()" },
        },
    }
})).diagnostics);
var formCount = 0;
for (var fi = 0; fi < formDiags.length; fi++)
    if (formDiags[fi] === "sdui.worklet.form") formCount++;
assert(formCount === 4, "iife/seq/call/nested → form ×4 (" + formCount + ")");

assert(isWorkletSrcLiteral("function(t){ return t }") &&
    isWorkletSrcLiteral("async function f(t){ return t }") &&
    isWorkletSrcLiteral("(t, s) => t") &&
    isWorkletSrcLiteral("t => t") &&
    !isWorkletSrcLiteral("(function(){})()") &&
    !isWorkletSrcLiteral("function(){} , x") &&
    !isWorkletSrcLiteral("function(){}; while(1){}") &&
    !isWorkletSrcLiteral("((a)=>1)(x)"),
    "form literal acepta fn/arrow, rechaza efectos");

// ADR-0188 §2.2 — corpus congelado del doble-oráculo (vs @babel/parser
// en el test unitario): cada fila fija el veredicto acordado.
// Cola coma/semicolon tras `=>` = efecto en el materializador → reject;
// keyword sin frontera (`asyncfunction`, `functionx`) = llamada → reject;
// `,`/`;` dentro de parens/braces/strings/comentarios = parte del cuerpo
// del arrow → accept. Regex literal con `,;` → falso-reject documentado.
var corpus = [
    ["x => x, fetch('e')", false],
    ["x => x; fetch('e')", false],
    ["(a,b) => a+b, (function(){})()", false],
    ["x => x, (0).x", false],
    ["asyncfunction(){}", false],
    ["functionx(){}", false],
    ["asyncfn => 1", true],              // ident arrow — `asyncfn` no es keyword
    ["x => f(a, b)", true],              // coma dentro de parens = args
    ["x => ({a: 1, b: 2})", true],       // coma dentro de objeto
    ["x => 'a,b;c'", true],              // ,; dentro de string
    ["x => { let y = 1; y += x; return y }", true],  // ; dentro del bloque
    ["x => x // comentario ; , ", false], // // a EOL tragaba el wrapper
    ["x => x /* , ; */", true],
    ["x => x /* sin cerrar , ", false],  // comentario sin cerrar
    ["x => /[,;]/.test(x)", true],       // [ ] del regex = profundidad
    ["x => /a,b/", false],               // regex con , a tope → falso-reject
    ["x => {} + f()", false],            // tail-operador tras bloque
    ["x => {} x", false],
    ["return=>x", false],                // keyword como param
    ["x => ({})", true],
    ["x => {}", true],
    ["(a => b) => c", false],            // arrow colada como "param"
    ["x =>", false],                     // body vacío — babel lo rechaza igual
    ["function f(a,b){ return a+b }", true],
    ["function f(){ return ','; }", true],
];
var cFails = 0;
for (var ci = 0; ci < corpus.length; ci++) {
    var got = isWorkletSrcLiteral(corpus[ci][0]);
    if (got !== corpus[ci][1]) {
        cFails++;
        console.log("FAIL corpus[" + ci + "]: " +
            JSON.stringify(corpus[ci][0]) + " → " + got +
            " (esperado " + corpus[ci][1] + ")");
    }
}
assert(cFails === 0, "corpus form-checker: " + cFails + " divergencias");

var mw = materializeWorklets({
    probe: {
        src: "function(){ return typeof fetch + '|' + " +
            "typeof require + '|' + typeof globalThis + '|' + " +
            "typeof navigator + '|' + typeof document + '|' + " +
            "typeof indexedDB + '|' + typeof WebAssembly + '|' + " +
            "typeof addEventListener + '|' + " +
            "typeof __elurInterruptRecovery }"
    },
}, {});
assert(mw.diagnostics.length === 0, "worklet materializa");
assert(mw.worklets.probe.fn() ===
    "undefined|undefined|undefined|undefined|undefined|undefined|" +
    "undefined|undefined|undefined",
    "globals ambiente ensombrecidos");

// ── egreso http (async) ──

var invoked = 0;
var fakeHandle = {
    invoke: function () {
        invoked++;
        return {
            then: function (res) {
                res({ status: 200, body: "{}" });
                return { then: function () { }, catch: function () { } };
            }
        };
    },
};

var t = httpTransport(fakeHandle, { allowHosts: ["api.example.com"] });
t({ method: "GET", url: "https://evil.example.com/doc" }).then(
    function () {
        failed++;
        console.log("FAIL: host fuera de lista pasó");
        finish();
    },
    function (e) {
        assert(String(e.message).indexOf("sdui.http.host") >= 0,
            "egreso rechazado con regla");
        assert(invoked === 0, "módulo no invocado en rechazo");
        return t({
            method: "GET", url: "https://api.example.com/d",
        }).then(function (r) {
            assert(r.status === 200 && invoked === 1,
                "host permitido pasa al módulo");
            finish();
        }, function (e2) {
            failed++;
            console.log("FAIL: host permitido rechazado " + e2);
            finish();
        });
    });

function finish() {
    console.log("PARITY-END sdui-security passed=" + passed +
        " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
}
