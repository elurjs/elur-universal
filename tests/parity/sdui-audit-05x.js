// tests/parity/sdui-audit-05x.js — paridad QuickJS-ng / Hermes para 0.5.x
// (SEC-01 action.module grants, SEC-04 intersectGrants permissions,
// SEC-08 verifyA2uiFrames rollback/surfaceId, SEC-09 RFC 9421 created).

var passed = 0, failed = 0;
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; print("FAIL: " + name); }
}

var S = globalThis;

// 1. SEC-01: action.module hacia módulo sensible rechazado por defecto
var r = S.createA2uiRenderer();
r.apply({
    version: "1.0",
    createSurface: {
        surfaceId: "hw",
        catalogId: "https://a2ui.org/specification/v1_0/basic_catalog.json",
        dataModel: { st: "idle" },
        components: [
            { id: "root", component: "Column", children: ["b1"] },
            { id: "t1", component: "Text", text: "X" },
            {
                id: "b1",
                component: "Button",
                child: "t1",
                action: {
                    module: { call: "secure_storage.get", args: { key: "tok" }, statusPath: "/st" },
                },
            },
        ],
    },
});
var env = r.envelope("hw");
var vDefault = S.validateEnvelope(env);
check("action.module sensitive blocked by default", vDefault.ok === false);
var vGranted = S.validateEnvelope(env, {
    grants: { emit: ["a2ui.module"], modules: ["secure_storage.get"] },
});
check("action.module sensitive allowed with explicit grant", vGranted.ok === true);

// 2. SEC-04: intersectGrants conserva/interseca permissions
var inter = S.intersectGrants(
    { permissions: ["location", "camera"], modules: ["camera.*"] },
    { permissions: ["camera", "contacts"] }
);
check("intersectGrants preserves permissions", Array.isArray(inter.permissions) && inter.permissions.length === 1 && inter.permissions[0] === "camera");

// 3. SEC-09: verifyRfc9421Request exige created
S.verifyRfc9421Request(
    {
        method: "GET",
        path: "/actions",
        body: "",
        headers: {
            "content-digest": S.computeContentDigest(""),
            "signature-input": 'sig1=("@method" "@path" "content-digest");keyid="k1";alg="ed25519"',
            signature: "sig1=:AAAA:",
        },
    },
    function () { return true; },
    { k1: "pub1" }
).then(function (res) {
    check("rfc9421 missing created rejected", res.ok === false);
    print("PARITY-END sdui-audit-05x passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("sdui-audit-05x parity failed: " + failed);
});
