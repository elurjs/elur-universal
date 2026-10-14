// test-sdui-sign-quickjs.js
// QuickJS/Hermes parity: firma del envelope (ADR-0182 §seguridad) —
// canonicalJson determinista, shape del sig, verifyEnvelopeSignature
// con VerifyFn inyectada (en embebidos el crypto va por módulo host;
// la interfaz inyectable ES el contrato certificado aquí). DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// canonicalJson: determinista, claves ordenadas recursivamente
assert(canonicalJson({ b: 1, a: { d: 2, c: 3 } }) ===
    '{"a":{"c":3,"d":2},"b":1}', "canon orden profundo");
assert(canonicalJson([{ b: 1, a: 2 }]) === '[{"a":2,"b":1}]',
    "canon en arrays");
assert(canonicalJson({ x: "a\nb" }) === '{"x":"a\\nb"}',
    "canon strings escapados");

var env = {
    sdui: SDUI_VERSION,
    signals: { on: true },
    doc: { root: { type: "text", text: "hola" } },
};

// sigPayload excluye sig
var signed = JSON.parse(JSON.stringify(env));
signed.sig = { alg: "ed25519", key: "K", sig: "S" };
assert(sigPayload(signed) === canonicalJson(env), "payload sin sig");
assert(sigPayload(signed).indexOf('"sig"') === -1, "sin clave sig");

// checkSigShape
assert(checkSigShape(env, true).length === 1 &&
    checkSigShape(env, true)[0].rule === "sdui.sig.absent",
    "ausente+required → error");
assert(checkSigShape(env, false).length === 0,
    "ausente+no-required → ok");
assert(checkSigShape(signed, true).length === 0, "forma ok");
assert(checkSigShape({ sdui: 1, doc: {}, sig: "x" }, true)
    .some(function (d) { return d.rule === "sdui.sig.shape"; }),
    "sig string → shape error");
assert(checkSigShape({ sdui: 1, doc: {}, sig: { alg: "rsa", key: "k", sig: "s" } }, true)
    .some(function (d) { return d.rule === "sdui.sig.alg"; }),
    "alg desconocido → error");

// verifyEnvelopeSignature con VerifyFn inyectada
var seen;
var results = [];
function check(p) { results.push(p); }

// firma válida (stub que siempre acepta)
verifyEnvelopeSignature(signed, function () { return true; })
    .then(function (r) {
        assert(r.ok === true, "verify acepta");
        assert(r.diagnostics.length === 0, "sin diags en válida");
        // firma inválida (stub que rechaza)
        return verifyEnvelopeSignature(signed, function () { return false; });
    })
    .then(function (r) {
        assert(r.ok === false, "verify rechaza");
        assert(r.diagnostics.some(function (d) {
            return d.rule === "sdui.sig.invalid";
        }), "diagnóstico invalid");
        // VerifyFn que lanza → inválido, no propagación
        return verifyEnvelopeSignature(signed, function () {
            throw new Error("boom");
        });
    })
    .then(function (r) {
        assert(r.ok === false, "verify throw → inválido");
        // sin firma
        return verifyEnvelopeSignature(env, function () { return true; });
    })
    .then(function (r) {
        assert(r.ok === false, "sin firma → inválido");
        // requireSig en validateEnvelope (sync)
        var v = validateEnvelope(env, { requireSig: true });
        assert(v.ok === false && v.diagnostics.some(function (d) {
            return d.rule === "sdui.sig.absent";
        }), "validate requireSig");
        var v2 = validateEnvelope(signed, { requireSig: true });
        assert(v2.ok === true, "signed pasa requireSig");
        // moduleVerifier: VerifyFn sobre handle stub — cableado del
        // comando host crypto.verify (la crypto real vive en el host).
        var v3 = moduleVerifier({
            invoke: function (cmd, args) {
                assert(cmd === "verify", "comando verify");
                seen = args;
                return Promise.resolve({ ok: true });
            },
        });
        assert(v3 !== null, "moduleVerifier con handle → VerifyFn");
        return verifyEnvelopeSignature(signed, v3);
    })
    .then(function (r) {
        assert(r.ok === true, "moduleVerifier acepta ok:true");
        assert(seen.payload === sigPayload(signed),
            "payload canónico al host");
        assert(seen.sig === signed.sig.sig && seen.key === signed.sig.key,
            "sig+key viajan al host");
        // sentinel unavailable → null; invoke fallida → inválida
        assert(moduleVerifier(
            {
                status: "unavailable", reason: "capability",
                name: "crypto"
            }) === null,
            "unavailable → null");
        return verifyEnvelopeSignature(signed, moduleVerifier({
            invoke: function () {
                return Promise.reject(new Error("host caído"));
            },
        }));
    })
    .then(function (r) {
        assert(r.ok === false, "invoke rechazada → inválida");
        return verifyEnvelopeSignature(signed, moduleVerifier({
            invoke: function () { return Promise.resolve({ ok: "yes" }); },
        }));
    })
    .then(function (r) {
        assert(r.ok === false, "ok no-booleano → inválida");
        // cryptoModuleDef: contrato del comando tipado
        assert(cryptoModuleDef.name === "crypto", "def crypto");
        assert(cryptoModuleDef.commands.verify.input.sig === "string",
            "verify input tipado");
        assert(cryptoModuleDef.commands.verify.output.ok === "boolean",
            "verify output tipado");
        // verifyEnvelopeViaModule sin negociación previa → fail-closed
        // (sdui.sig.unavailable), nunca un pase por módulo ausente.
        return verifyEnvelopeViaModule(signed);
    })
    .then(function (r) {
        assert(r.ok === false, "viaModule sin negociar → inválida");
        assert(r.diagnostics.some(function (d) {
            return d.rule === "sdui.sig.unavailable";
        }), "sdui.sig.unavailable tipado");
        console.log("PARITY-END sdui-sign passed=" + passed +
            " failed=" + failed);
    });
