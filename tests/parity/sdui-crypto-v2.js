// tests/parity/sdui-crypto-v2.js
// Paridad QuickJS-ng / Hermes: ADR-0227 (JCS RFC 8785, SHA-256 DOM-free,
// CBOR/COSE_Sign1, Domain Separation, Context Binding y Hash-Chained Frames).

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// 1. JCS RFC 8785 (orden UTF-16, -0 -> 0, undefined omitido, escapes minúscula)
assert(jcsStringify({ b: 1, a: undefined, z: -0 }) === '{"b":1,"z":0}',
    "JCS omit undefined + -0");
assert(jcsStringify([1, undefined, -0]) === "[1,null,0]",
    "JCS array undefined -> null");
assert(jcsStringify({ "\ufb33": 1, "\ud83d\ude00": 2, "\u20ac": 3 }) ===
    '{"€":3,"😀":2,"דּ":1}', "JCS orden UTF-16 code units");
assert(jcsStringify({ c: "\u0000\u0008\u000c\u001f\"\\/" }) ===
    '{"c":"\\u0000\\b\\f\\u001f\\"\\\\/"}', "JCS escapes mínimos");

var threw = false;
try { jcsStringify(NaN); } catch (e) { threw = true; }
assert(threw, "JCS rechaza NaN");

// 2. SHA-256 (FIPS 180-4) + UTF-8 + base64url DOM-free
assert(sha256Hex("") ===
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "SHA-256 vacío");
assert(sha256Hex("abc") ===
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "SHA-256 abc");
var u8 = utf8Encode("Hola \0 🌍");
assert(utf8Decode(u8) === "Hola \0 🌍", "UTF-8 round-trip astral + NUL");
var b64 = base64UrlEncode(u8);
assert(utf8Decode(base64UrlDecode(b64)) === "Hola \0 🌍", "base64url round-trip");

// 3. CBOR determinista (RFC 8949)
var c1 = cborEncode({ z: 1, a: [true, false, null, -5, "ok"] });
var c2 = cborEncode({ a: [true, false, null, -5, "ok"], z: 1 });
assert(base64UrlEncode(c1) === base64UrlEncode(c2), "CBOR determinista");
var dec = cborDecode(c1);
assert(dec.z === 1 && dec.a[3] === -5 && dec.a[4] === "ok", "CBOR decode");

// 4. Domain separation v2 vs v1 legado
var envV2 = {
    sdui: 2,
    aud: "com.elur.parity",
    docId: "home",
    seq: 1,
    doc: { root: { type: "text", text: "v2" } },
};
var p2 = sigPayload(envV2);
assert(p2.indexOf(SIG_DOMAINS.sduiEnvelopeV2) === 0, "v2 domain prefix");

// 5. Hash-chain A2UI v2: verifyA2uiFrames detecta gap en prevHash
var stubVerify = function () { return true; };
var f1 = {
    a2ui: 2,
    surfaceId: "s1",
    aud: "com.elur.parity",
    append: false,
    seq: 1,
    prevHash: null,
    messages: [],
    sig: { alg: "ed25519", kid: "k", key: "PUB", sig: "SIG" },
};
var h1 = a2uiFrameHash(f1);
var f2 = {
    a2ui: 2,
    surfaceId: "s1",
    aud: "com.elur.parity",
    append: true,
    seq: 2,
    prevHash: h1,
    messages: [],
    sig: { alg: "ed25519", kid: "k", key: "PUB", sig: "SIG" },
};
var fBad = {
    a2ui: 2,
    surfaceId: "s1",
    aud: "com.elur.parity",
    append: true,
    seq: 3,
    prevHash: "WRONG_HASH",
    messages: [],
    sig: { alg: "ed25519", kid: "k", key: "PUB", sig: "SIG" },
};

var store = createMemoryEpochSeqStore();
var policy = {
    requireSig: true,
    trustedSigners: { k: "PUB" },
    seqs: store,
    expectedAud: "com.elur.parity",
    minA2uiWireVersion: 2,
    requireHashChain: true,
};

verifyA2uiFrames([f1, f2], { verify: stubVerify, policy: policy })
    .then(function (r) {
        assert(r.lastSeq === 2 && r.lastFrameHash === a2uiFrameHash(f2),
            "hash-chain válida persiste lastFrameHash");
        return verifyA2uiFrames([fBad], { verify: stubVerify, policy: policy })
            .then(function () { assert(false, "prevHash roto debió fallar"); })
            .catch(function (err) {
                assert(err.diagnostics.some(function (d) {
                    return d.rule === "sdui.a2ui.chain_broken";
                }), "prevHash roto → sdui.a2ui.chain_broken");
            });
    })
    .then(function () {
        console.log("PARITY-END sdui-crypto-v2 passed=" + passed + " failed=" + failed);
    });
