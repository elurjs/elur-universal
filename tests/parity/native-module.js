// Paridad del plugin SDK (ADR-0043/0051) bajo QuickJS-ng/Hermes —
// module.ts es DOM-free: defineNativeModule valida manifiestos y
// createModuleRuntime gobierna invoke/cancel/eventos sobre un
// CommandBridge — el TestHost aquí es un bridge en memoria que simula
// el ModuleRegistry nativo (misma forma de mensaje que el host real).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(NATIVE_ABI_VERSION === 2, "NATIVE_ABI_VERSION=2 (ADR-0055)");

var cameraDef = {
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.camera"],
    commands: {
        capture: { input: { quality: "number?" }, output: { uri: "string" } },
    },
    events: ["shutter"],
};

// defineNativeModule — fail-loud
assert(defineNativeModule(cameraDef).name === "elur.camera", "def válido");
var threw = 0;
try { defineNativeModule({ name: "x", abiVersion: 99, capabilities: ["c"], commands: { c: { input: {}, output: {} } } }); }
catch (e) { threw++; }
assert(threw === 1, "abiVersion distinto → throw");
threw = 0;
try { defineNativeModule({ name: "x", abiVersion: 1, capabilities: [], commands: { c: { input: {}, output: {} } } }); }
catch (e) { threw++; }
assert(threw === 1, "capabilities vacío → throw");

// TestHost: CommandBridge en memoria — captura callCommand y responde
// por dispatchResult, igual que el ModuleRegistry nativo.
var calls = [];
var cancelled = [];
var bridge = {
    callCommand: function (callId, module, command, argsJson) {
        calls.push({ callId: callId, module: module, command: command, args: JSON.parse(argsJson) });
    },
    cancelCommand: function (callId) { cancelled.push(callId); },
};

var rt = createModuleRuntime(bridge);
var cam = rt.register(cameraDef);

// invoke → wire; respuesta ok → resolve
var p1 = cam.invoke("capture", { quality: 80 });
assert(calls.length === 1, "callCommand emitido");
assert(calls[0].module === "elur.camera" && calls[0].command === "capture",
    "module+command en el wire");
assert(calls[0].args.quality === 80, "argsJson con args");
rt.dispatchResult(calls[0].callId, true, { uri: "file:///x.jpg" });

// comando no declarado → ENOENT sin tocar el bridge
var p2 = cam.invoke("zoom");
var p2Rejected = null;
p2.then(function () { }, function (e) { p2Rejected = e; });

// cancel → ECANCEL + notificación al host; respuesta tardía ignorada
var p3 = cam.invoke("capture");
var p3Rejected = null;
p3.then(function () { }, function (e) { p3Rejected = e; });
p3.cancel();
rt.dispatchResult(calls[1].callId, true, { uri: "tardío" });

// eventos de módulo → suscriptores; off corta
var seen = [];
var off = cam.on("shutter", function (d) { seen.push(d); });
rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: { iso: 100 } });
off();
rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: { iso: 200 } });
assert(seen.length === 1 && seen[0].iso === 100, "evento a suscriptor, off corta");

// reset → ERESET en pendientes
var p4 = cam.invoke("capture");
var p4Rejected = null;
p4.then(function () { }, function (e) { p4Rejected = e; });
rt.reset();

var p1Value = null;
p1.then(function (v) { p1Value = v; });

Promise.resolve().then(function () {
    assert(p1Value !== null && p1Value.uri === "file:///x.jpg", "invoke resolvió data");
    assert(p2Rejected !== null && p2Rejected.code === "ENOENT", "no declarado → ENOENT");
    assert(p3Rejected !== null && p3Rejected.code === "ECANCEL", "cancel → ECANCEL");
    assert(cancelled.length === 1, "cancelCommand llegó al host");
    assert(p4Rejected !== null && p4Rejected.code === "ERESET", "reset → ERESET");

    console.log("PARITY-END native-module passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("parity failed");
});
