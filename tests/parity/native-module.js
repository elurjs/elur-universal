// Paridad del plugin SDK (ADR-0043/0051/0076) bajo QuickJS-ng/Hermes —
// module.ts es DOM-free: defineNativeModule valida manifiestos y
// createModuleRuntime gobierna invoke/cancel/eventos + el canal de
// control __elur_module_ctl sobre un CommandBridge — el TestHost aquí
// es un bridge en memoria que simula el ModuleRegistry nativo (misma
// forma de mensaje que el host real).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(NATIVE_ABI_VERSION === 3, "NATIVE_ABI_VERSION=3 (ADR-0076)");
assert(MODULE_CTL === "__elur_module_ctl", "canal de control reservado");

var cameraDef = {
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.camera"],
    commands: {
        capture: { input: { quality: "number?" }, output: { uri: "string" } },
    },
    events: { shutter: { class: "discrete" } },
};

// defineNativeModule — fail-loud
assert(defineNativeModule(cameraDef).name === "elur.camera", "def válido");
var threw = 0;
try { defineNativeModule({ name: "x", abiVersion: 99, capabilities: ["c"], commands: { c: { input: {}, output: {} } } }); }
catch (e) { threw++; }
assert(threw === 1, "abiVersion distinto → throw");
threw = 0;
try { defineNativeModule({ name: "x", abiVersion: 3, capabilities: [], commands: { c: { input: {}, output: {} } } }); }
catch (e) { threw++; }
assert(threw === 1, "capabilities vacío → throw");
threw = 0;
try { defineNativeModule({ name: "x", abiVersion: 3, capabilities: ["c"], platforms: ["amiga"], commands: { c: { input: {}, output: {} } } }); }
catch (e) { threw++; }
assert(threw === 1, "platform fuera del vocabulario → throw");
threw = 0;
try { defineNativeModule({ name: "x", abiVersion: 3, capabilities: ["c"], events: { tick: {} } }); }
catch (e) { threw++; }
assert(threw === 1, "evento sin class → throw");

// TestHost: CommandBridge en memoria — captura callCommand, responde el
// handshake ctl con un hello fijo y auto-ack subscribe/unsubscribe.
var calls = [];
var cancelled = [];
var HELLO = {
    sessionId: 7, platform: "android",
    primitives: ["commands", "events"], modules: ["elur.camera"],
};
var responder = null;
var bridge = {
    callCommand: function (callId, module, command, argsJson) {
        var args = JSON.parse(argsJson);
        calls.push({ callId: callId, module: module, command: command, args: args });
        if (module !== MODULE_CTL || !responder) return;
        if (command === "handshake") responder(callId, true, HELLO);
        else if (command === "subscribe" || command === "unsubscribe") {
            responder(callId, true, {});
        }
    },
    cancelCommand: function (callId) { cancelled.push(callId); },
};
function ctlCalls(cmd) {
    var out = [];
    for (var i = 0; i < calls.length; i++) {
        if (calls[i].module === MODULE_CTL && (!cmd || calls[i].command === cmd)) {
            out.push(calls[i]);
        }
    }
    return out;
}

var rt = createModuleRuntime(bridge);
responder = rt.dispatchResult;
var cam = rt.register(cameraDef);

// invoke → wire; respuesta ok → resolve
var p1 = cam.invoke("capture", { quality: 80 });
assert(calls.length === 1, "callCommand emitido");
assert(calls[0].module === "elur.camera" && calls[0].command === "capture",
    "module+command en el wire");
assert(calls[0].args.quality === 80, "argsJson con args");
rt.dispatchResult(calls[0].callId, true, { uri: "file:///x.jpg" });

// comando no declarado → unknown_command sin tocar el bridge
var p2 = cam.invoke("zoom");
var p2Rejected = null;
p2.then(function () { }, function (e) { p2Rejected = e; });

// cancel → cancelled + notificación al host; respuesta tardía ignorada
var p3 = cam.invoke("capture");
var p3Rejected = null;
p3.then(function () { }, function (e) { p3Rejected = e; });
p3.cancel();
rt.dispatchResult(calls[1].callId, true, { uri: "tardío" });

// on() → subscribe por ctl; eventos a suscriptores; off → unsubscribe
var seen = [];
var off = cam.on("shutter", function (d) { seen.push(d); });
assert(ctlCalls("subscribe").length === 1, "on() emitió subscribe ctl");
assert(ctlCalls("subscribe")[0].args.module === "elur.camera" &&
    ctlCalls("subscribe")[0].args.event === "shutter", "args del subscribe");
rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: { iso: 100 } });
off();
assert(ctlCalls("unsubscribe").length === 1, "off() emitió unsubscribe ctl");
rt.dispatchEvent({ module: "elur.camera", event: "shutter", data: { iso: 200 } });
assert(seen.length === 1 && seen[0].iso === 100, "evento a suscriptor, off corta");

// reset → session_reset en pendientes + unsubscribe best-effort
cam.on("shutter", function () { });
var p4 = cam.invoke("capture");
var p4Rejected = null;
p4.then(function () { }, function (e) { p4Rejected = e; });
rt.reset();
assert(ctlCalls("unsubscribe").length === 2, "reset desuscribe listeners");

// handshake → hello; negociación: presente → handle, ausente → sentinel
var helloValue = null;
var negValue = null;
var negotiationDone = rt.handshake().then(function (h) {
    helloValue = h;
    return rt.negotiate({
        required: [cameraDef],
        optional: [{
            name: "elur.lidar", abiVersion: NATIVE_ABI_VERSION,
            version: "1.0.0", capabilities: ["elur.lidar"],
            commands: { scan: { input: {}, output: {} } },
        }],
    });
}).then(function (n) { negValue = n; });

var p1Value = null;
p1.then(function (v) { p1Value = v; });

Promise.resolve().then(function () {
    return negotiationDone; // encadena tras handshake+negotiate reales
}).then(function () {
    assert(p1Value !== null && p1Value.uri === "file:///x.jpg", "invoke resolvió data");
    assert(p2Rejected !== null && p2Rejected.code === "unknown_command",
        "no declarado → unknown_command");
    assert(p3Rejected !== null && p3Rejected.code === "cancelled",
        "cancel → cancelled");
    assert(cancelled.length === 1, "cancelCommand llegó al host");
    assert(p4Rejected !== null && p4Rejected.code === "session_reset",
        "reset → session_reset");
    assert(helloValue !== null && helloValue.sessionId === 7,
        "handshake entregó hello");
    assert(negValue !== null && negValue.ok === true, "negotiate ok");
    assert(negValue !== null &&
        typeof negValue.handles["elur.camera"].invoke === "function",
        "required presente → handle");
    assert(negValue !== null &&
        negValue.handles["elur.lidar"].status === "unavailable",
        "optional ausente → sentinel");

    // epoch: evento con sessionId ajeno tras handshake se descarta
    var seen2 = [];
    cam.on("shutter", function (d) { seen2.push(d); });
    rt.dispatchEvent({
        module: "elur.camera", event: "shutter", sessionId: 99, data: 1,
    });
    rt.dispatchEvent({
        module: "elur.camera", event: "shutter", sessionId: 7, data: 2,
    });
    assert(seen2.length === 1 && seen2[0] === 2, "epoch filtra eventos ajenos");

    console.log("PARITY-END native-module passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("parity failed");
});
