// test-sdui-a2ui-v1-quickjs.js
// QuickJS/Hermes parity: adaptador A2UI v1.0 (ADR-0222) — dialecto por
// superficie, @path/@call/@index, {path} literal + escape @@, mixins
// @checks/@accessibility/@catalogId, createSurface inline, null-delete,
// userMessage y RPC bidireccional (callRenderer/callAgent).
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSdui.js tests/parity/sdui-a2ui-v1.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var CAT1 = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
var CAT0 = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

var r = createA2uiRenderer({
    rendererFunctions: {
        getTime: function (a) { return "t:" + (a.tz || "utc"); },
        boom: function () { throw new Error("kaput"); },
    },
    nextCallId: function () { return "fix-1"; },
});

// ── Dialecto por superficie ─────────────────────────────────────
r.apply({ createSurface: { surfaceId: "old", catalogId: CAT0 } });
r.apply({
    version: "1.0",
    createSurface: {
        surfaceId: "s1", catalogId: CAT1,
        dataModel: { n: "inline", draft: "hola" },
        components: [
            {
                id: "root", component: "Column",
                children: ["a", "b", "fld", "btn"],
            },
            { id: "a", component: "Text", text: { "@path": "/user/name" } },
            { id: "b", component: "Text", text: { path: "/literal" } },
            {
                id: "fld", component: "TextField", label: "N",
                placeholder: "escribe",
                value: { "@path": "/n" },
                "@checks": [{
                    "@call": "required",
                    args: { value: { "@path": "/n" } },
                    message: "Requerido",
                }],
                "@accessibility": { label: "Campo n", role: "textbox" },
            },
            {
                id: "btn", component: "Button", child: "lbl",
                action: {
                    event: {
                        name: "send",
                        userMessage: { "@path": "/draft" },
                    },
                },
            },
            { id: "lbl", component: "Text", text: "Enviar" },
        ],
    },
});

assert(r.specVersion("old") === "0.9", "old → 0.9");
assert(r.specVersion("s1") === "1.0", "s1 → 1.0");
assert(r.model("s1").n === "inline", "dataModel inline");

var env = r.envelope("s1");
assert(env !== null, "envelope materializa");
assert(env.signals.n === "inline", "signal inline aplanada");
var js = JSON.stringify(env.doc.root);
assert(js.indexOf('"ref":"user.name"') >= 0, "@path → ref");
assert(js.indexOf('"lit":{"path":"/literal"}') >= 0, "{path} → literal");
assert(js.indexOf('"invalid"') >= 0, "@checks → invalid");
assert(js.indexOf("escribe") >= 0, "placeholder v1.0");
assert(js.indexOf("Campo n") >= 0, "@accessibility.label");
assert(js.indexOf('"ref":"draft"') >= 0, "userMessage resuelto");

// Diagnósticos de traducción (theme + directives) — envelope() ya corrió
var diags = r.envelopeDiagnostics("s1");
var hasCatalog = false;
for (var i = 0; i < diags.length; i++) {
    if (diags[i].rule === "sdui.a2ui.catalog") hasCatalog = true;
}

// ── updateDataModel: null borra en 1.0 ──────────────────────────
r.apply({
    updateDataModel: { surfaceId: "s1", path: "/n", value: null },
});
assert(r.model("s1").n === undefined, "null borra en v1.0");
r.apply({
    updateDataModel: { surfaceId: "old", path: "/x", value: "v" },
});
r.apply({
    updateDataModel: { surfaceId: "old", path: "/x", value: null },
});
assert(r.model("old").x === null, "0.9 conserva null literal");

// updateDataModel sin value → esquema error
var udDiags = r.apply({
    updateDataModel: { surfaceId: "s1", path: "/n" },
});
assert(
    udDiags.length === 1 && udDiags[0].rule === "sdui.a2ui.data",
    "value requerido en v1.0"
);

// ── RPC: callRendererFunction ───────────────────────────────────
r.apply({
    callRendererFunction: {
        surfaceId: "s1", callId: "c1",
        functionCall: { call: "getTime", args: { tz: "es" } },
    },
});
r.apply({
    callRendererFunction: {
        callId: "c2", functionCall: { call: "eval", args: {} },
    },
});
r.apply({
    callRendererFunction: {
        callId: "c3", functionCall: { call: "boom" },
    },
});
var out = r.takeOutbound();
assert(out.length === 3, "3 respuestas RPC, got " + out.length);
assert(
    out[0].rendererFunctionResponse.callId === "c1" &&
        out[0].rendererFunctionResponse.value === "t:es",
    "response OK"
);
assert(
    out[1].error.code === "INVALID_FUNCTION_CALL" &&
        out[1].error.functionCallId === "c2",
    "función no registrada → INVALID_FUNCTION_CALL"
);
assert(out[2].error.code === "FUNCTION_ERROR", "throw → FUNCTION_ERROR");

// ── RPC: callAgentFunction + agentFunctionResponse ─────────────
var gotCall = null;
var gotOk = null;
r.onAgentResult(function (id, ok) { gotCall = id; gotOk = ok; });
var cid = r.callAgentFunction("s1", "save", { n: 1 });
assert(cid === "fix-1", "callId determinista");
out = r.takeOutbound();
assert(
    out[0].callAgentFunction.callId === "fix-1" &&
        out[0].callAgentFunction.functionCall.call === "save",
    "callAgentFunction encolado"
);
r.apply({
    agentFunctionResponse: { callId: "fix-1", value: { ok: 1 } },
});
assert(gotCall === "fix-1" && gotOk === true, "respuesta resuelta");

// ── Regresión 0.9: {path} sigue siendo directiva ────────────────
r.apply({
    updateComponents: {
        surfaceId: "old",
        components: [
            { id: "root", component: "Text", text: { path: "/x" } },
        ],
    },
});
var envOld = r.envelope("old");
assert(
    JSON.stringify(envOld.doc.root).indexOf('"ref":"x"') >= 0,
    "0.9 {path} → ref"
);

// ── ADR-0226: metadata.theme dark en v1.0 + surfaceId implícito en mountA2uiSurface ──
r.apply({
    version: "1.0",
    createSurface: {
        surfaceId: "darkSurf",
        catalogId: CAT1,
        metadata: {
            theme: {
                colorScheme: "dark",
                primaryColor: "#38BDF8",
                padding: 16,
            },
        },
        components: [
            { id: "root", component: "Column", children: ["c1"] },
            { id: "c1", component: "Card", child: "b1" },
            { id: "b1", component: "Button", child: "t1" },
            { id: "t1", component: "Text", text: "Buscar" },
        ],
    },
});
var darkEnv = r.envelope("darkSurf");
var darkJson = JSON.stringify(darkEnv.doc.root);
assert(darkJson.indexOf('"#0F172A"') >= 0, "dark theme backgroundColor/contraste");
assert(darkJson.indexOf('"#1E293B"') >= 0, "dark theme Card surface");
assert(darkJson.indexOf('"#38BDF8"') >= 0, "dark theme primaryColor en Button");

var surfHandle = mountA2uiSurface(createA2uiRenderer(), "autoSid", {
    mount: function () { },
});
surfHandle.apply({
    version: "1.0",
    createSurface: {
        surfaceId: "autoSid",
        catalogId: CAT1,
        components: [{ id: "root", component: "Text", text: { "@path": "/vw" } }],
    },
});
var vwDiags = surfHandle.apply({
    updateDataModel: { path: "/vw", value: 920 },
});
assert(vwDiags.length === 0 && surfHandle.mounted().signals.vw.value === 920,
    "mountA2uiSurface.apply inyecta surfaceId+version implícitos (ADR-0226)");

console.log("PARITY-END sdui-a2ui-v1 passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("parity failed"); }
