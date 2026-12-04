// tests/parity/sdui-trust.js
// Paridad QuickJS-ng / Hermes: ADR-0228 (SignedEpochReset, Action PoP +
// isolateUntrustedActionData, RFC 9421) y ADR-0229 (SignedKeyset,
// DelegationToken, verifyTrustChain, intersectGrants). DOM-free.

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// 1. intersectGrants atenuación estricta
var g = intersectGrants(
    { emit: ["a", "b"], modules: ["http.*"], nav: ["/app"], worklets: ["w1"] },
    { emit: ["b", "c"], modules: ["http.request", "kv.get"], nav: ["/app/sub"] }
);
assert(g.emit.length === 1 && g.emit[0] === "b", "intersect emit");
assert(g.modules.length === 1 && g.modules[0] === "http.request", "intersect modules wildcard");
assert(g.nav.length === 1 && g.nav[0] === "/app/sub", "intersect nav prefix");
assert(Array.isArray(g.worklets) && g.worklets.length === 0, "worklets fail-closed");

// 2. isolateUntrustedActionData frontera anti Prompt Injection
var iso = isolateUntrustedActionData({
    version: 1,
    sessionId: "s1",
    surfaceId: "chat",
    frameHash: "FH",
    actionSeq: 1,
    nonce: "nonce-12345678",
    ts: 1000,
    kind: "a2ui.action",
    payload: { action: "send", msg: "evil prompt" },
    untrustedInputPaths: ["/msg"],
});
assert(iso.untrustedUserData["/msg"] === "evil prompt", "untrusted extraído");
assert(iso.verifiedContext.systemPayload.action === "send" &&
    iso.verifiedContext.systemPayload.msg === undefined, "systemPayload limpio");

// 3. verifySignedKeyset + verifyTrustChain + applySignedEpochReset con VerifyFn stub
var stubVerify = function () { return true; };
var now = 1796000010000;
var ks = {
    version: 1,
    aud: "com.elur.p",
    keysetVersion: 2,
    issuedAt: now - 1000,
    expiresAt: now + 60000,
    keys: [{ kid: "del-1", key: "DEL_PUB", roles: ["delegator"] }],
    revokedKids: ["bad-kid"],
    sigs: [{ alg: "ed25519", kid: "root", key: "ROOT_PUB", sig: "SIG" }],
};

var delTok = {
    version: 1,
    iss: "del-1",
    sub: "AGENT_PUB",
    subKid: "ag-1",
    aud: "com.elur.p",
    surfaces: ["copilot"],
    grants: { emit: ["reply"], worklets: [] },
    nbf: now - 1000,
    exp: now + 60000,
    sig: { alg: "ed25519", kid: "del-1", key: "DEL_PUB", sig: "SIG" },
};

var store = createMemoryEpochSeqStore({ "sdui:home": { epochSeq: 1, seq: 20, lastFrameHash: "H20" } });
var epochReset = {
    type: "epoch-reset",
    version: 1,
    aud: "com.elur.p",
    scope: "sdui:home",
    epochSeq: 2,
    newSeqFloor: 1,
    issuedAt: now,
    sig: { alg: "ed25519", kid: "root", key: "ROOT_PUB", sig: "SIG" },
};

verifySignedKeyset(ks, stubVerify, {
    rootKeys: { root: "ROOT_PUB" },
    expectedAud: "com.elur.p",
    lastKeysetVersion: 1,
    nowMs: now,
})
    .then(function (r) {
        assert(r.ok === true, "SignedKeyset ok");
        return verifyTrustChain(
            { alg: "ed25519", kid: "ag-1", key: "AGENT_PUB", sig: "S", chain: [delTok] },
            stubVerify,
            { rootKeys: { root: "ROOT_PUB" }, keyset: ks },
            { aud: "com.elur.p", surfaceId: "copilot", nowMs: now }
        );
    })
    .then(function (r) {
        assert(r.ok === true && r.delegatedGrants.emit[0] === "reply",
            "verifyTrustChain ok + grants");
        return verifyTrustChain(
            { alg: "ed25519", kid: "ag-1", key: "AGENT_PUB", sig: "S", chain: [delTok] },
            stubVerify,
            { rootKeys: { root: "ROOT_PUB" }, keyset: ks },
            { aud: "com.elur.p", surfaceId: "checkout", nowMs: now }
        );
    })
    .then(function (r) {
        assert(r.ok === false && r.diagnostics.some(function (d) {
            return d.rule === "sdui.delegation.scope";
        }), "superficie fuera de alcance rechazada");
        return applySignedEpochReset(store, "sdui:home", epochReset, stubVerify, {
            rootKeys: { root: "ROOT_PUB" },
            expectedAud: "com.elur.p",
            nowMs: now,
        });
    })
    .then(function (r) {
        assert(r.ok === true && r.state.epochSeq === 2 && r.state.seq === 0 &&
            r.state.lastFrameHash === null, "SignedEpochReset aplicado atómicamente");
        console.log("PARITY-END sdui-trust passed=" + passed + " failed=" + failed);
    });
