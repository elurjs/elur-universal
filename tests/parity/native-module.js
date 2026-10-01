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

assert(NATIVE_ABI_VERSION === 5, "NATIVE_ABI_VERSION=5 (ADR-0092/0093)");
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

// ADR-0080 §13 — módulo con platformView "map".
var mapDef = {
    name: "elur.map",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.map"],
    platformViews: {
        map: {
            props: { center: "string" },
            events: {
                ready: { class: "discrete" },
                move: { class: "continuous" },
            },
        },
    },
};

// ADR-0079 §7 — módulo con hostObject "session".
var sessionDef = {
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.camera"],
    hostObjects: {
        session: {
            methods: {
                focus: { input: { x: "number", y: "number" }, output: {} },
            },
            events: { photo: { class: "discrete" } },
        },
    },
};

// defineNativeModule — fail-loud
assert(defineNativeModule(cameraDef).name === "elur.camera", "def válido");
threw = 0;
try {
    defineNativeModule({
        name: "x", abiVersion: NATIVE_ABI_VERSION, capabilities: ["c"],
        hostObjects: { "x/y": { methods: { m: { input: {}, output: {} } } } },
    });
} catch (e) { threw++; }
assert(threw === 1, "hostObject con '/' → throw (ADR-0079)");
threw = 0;
try {
    defineNativeModule({
        name: "x", abiVersion: NATIVE_ABI_VERSION, capabilities: ["c"],
        hostObjects: { ok: { methods: { "a/b": { input: {}, output: {} } } } },
    });
} catch (e) { threw++; }
assert(threw === 1, "método con '/' → throw");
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
    moduleAbi: NATIVE_ABI_VERSION,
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

    // Registro ambient (ADR-0099): negotiate publica handles y
    // sentinels; resolveModule los resuelve sin mount.modules.
    assert(typeof resolveModule("elur.camera").invoke === "function",
        "ambient → handle negociado");
    assert(resolveModule("elur.lidar").status === "unavailable",
        "ambient → sentinel de optional ausente");
    assert(resolveModule("elur.nada").reason === "capability",
        "nunca negociado → sentinel capability");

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

    // ABI v5 (ADR-0098): hello sin moduleAbi declarado → host de otro
    // ABI → negotiate marca abi_mismatch, nunca drift silencioso.
    var rtOld = createModuleRuntime({
        callCommand: function (callId, module, command) {
            if (module === MODULE_CTL && command === "handshake") {
                rtOld.dispatchResult(callId, true, {
                    sessionId: 1, platform: "android",
                    primitives: ["commands", "events"],
                    modules: ["elur.camera"],
                });
            }
        },
        cancelCommand: function () { },
    });
    var negOld = null;
    return rtOld.negotiate({ required: [cameraDef] }).then(function (n) {
        negOld = n;
        assert(negOld.ok === false && negOld.missing[0] === "elur.camera",
            "hello sin moduleAbi → required missing");
        assert(negOld.handles["elur.camera"].reason === "abi_mismatch",
            "sentinel abi_mismatch");
    }).then(function () {

        // Handles (ADR-0079 §7): <obj>/create → {handleId,…props}; método
        // <obj>/<método> con handleId; release idempotente; eventos por
        // handleId; reset → release-all cortesía.
        var sess = rt.register(sessionDef);
        var createIdx = calls.length;
        var createP = sess.createObject("session", { mode: "auto" });
        var createCall = calls[createIdx];
        assert(createCall.command === "session/create" &&
            createCall.args.mode === "auto", "<obj>/create emitido");
        rt.dispatchResult(createCall.callId, true, { handleId: "h-1", state: "ready" });
        var hRef = [null];
        var focusRejected = [null];
        createP.then(function (h) {
            hRef[0] = h;
            var f = h.invoke("focus", { x: 1, y: 2 });
            var fc = calls[calls.length - 1];
            assert(fc.command === "session/focus" &&
                fc.args.handleId === h.id && fc.args.x === 1,
                "método <obj>/<m> con handleId");
            rt.dispatchResult(fc.callId, true, {});
            // evento del objeto filtrado por handleId
            var photos = [];
            h.on("photo", function (d) { photos.push(d); });
            rt.dispatchEvent({
                module: "elur.camera", event: "photo",
                data: { handleId: "h-x", uri: "ajena" },
            });
            rt.dispatchEvent({
                module: "elur.camera", event: "photo",
                data: { handleId: h.id, uri: "propia" },
            });
            assert(photos.length === 1 && photos[0].uri === "propia",
                "evento filtrado por handleId");
            return f.then(function () {
                var r = h.release();
                var rc = calls[calls.length - 1];
                assert(rc.command === "release" && rc.args.handleId === h.id,
                    "release con handleId");
                rt.dispatchResult(rc.callId, true, {});
                return r;
            }).then(function () {
                h.invoke("focus").then(function () { }, function (e) {
                    focusRejected[0] = e;
                });
            });
        }).then(function () {
            // Platform Views por contrato (ADR-0080 §13): platformView()
            // valida vista/props/eventos contra el def y emite el fragmento.
            var map = rt.register(mapDef);
            var threw = 0;
            try { platformView(map, "ghost"); } catch (e) { threw++; }
            assert(threw === 1, "vista no declarada → throw");
            threw = 0;
            try {
                platformView(map, "map", { props: { hack: 1 } });
            } catch (e) { threw++; }
            assert(threw === 1, "prop fuera del spec → throw");
            threw = 0;
            try {
                platformView(map, "map", { events: { fly: function () { } } });
            } catch (e) { threw++; }
            assert(threw === 1, "evento no declarado → throw");
            var pv = platformView(map, "map", {
                props: { center: "0,0" },
                events: {
                    ready: function () { },
                    move: function () { },
                },
            });
            var root = pv.document.root;
            assert(root.type === "platform-view" && root.module === "elur.map" &&
                root.view === "map", "nodo platform-view con módulo/vista");
            assert(root.props.center === "0,0", "props validadas al nodo");
            assert(root.events.ready.class === "discrete" &&
                root.events.move.class === "continuous",
                "clase de evento fijada por el spec");
            assert(typeof pv.handlers[root.events.ready.handler] === "function",
                "handler registrado en el fragmento");
            var pv2 = platformView(
                { status: "unavailable", reason: "capability", name: "elur.map" },
                "map", { props: { center: "9,9" } });
            assert(pv2.document.root.module === "elur.map" &&
                pv2.document.root.props.center === "9,9",
                "sentinel → nodo placeholder sin validar");

            assert(hRef[0] !== null, "handle entregado");
            if (hRef[0]) {
                assert(typeof hRef[0].id === "string" && hRef[0].id.length > 0,
                    "handleId opaco");
                assert(hRef[0].props.state === "ready", "props iniciales");
                assert(hRef[0].module === "elur.camera" &&
                    hRef[0].object === "session", "identidad del handle");
            }
            assert(focusRejected[0] !== null &&
                focusRejected[0].code === "unavailable",
                "handle liberado → unavailable (handle_invalid)");
            var raBefore = ctlCalls("release-all").length;
            rt.reset();
            assert(ctlCalls("release-all").length === raBefore + 1,
                "reset emite release-all cortesía");
            assert(resolveModule("elur.camera").status === "unavailable",
                "reset retira la entrada ambient del runtime");

            // permission.request estándar (ADR-0093 §10.2): existe en todo
            // módulo con permissions aunque no figure en commands; id no
            // declarado → unknown_command sin tocar el bridge.
            var permDef = {
                name: "elur.cam2", abiVersion: NATIVE_ABI_VERSION,
                version: "1.0.0", capabilities: ["elur.cam2"],
                permissions: [{
                    id: "camera", required: true,
                    android: "android.permission.CAMERA",
                }],
                commands: { capture: { input: {}, output: {} } },
            };
            var cam2 = rt.register(permDef);
            var permRejected = [null];
            cam2.requestPermission("ghost").then(function () { }, function (e) {
                permRejected[0] = e;
            });
            var pp = cam2.requestPermission("camera");
            var pc = calls[calls.length - 1];
            assert(pc.command === "permission.request" &&
                pc.module === "elur.cam2" && pc.args.id === "camera",
                "permission.request emitido con id declarado");
            rt.dispatchResult(pc.callId, true, { granted: true });
            // invoke directo del comando estándar — misma puerta.
            var callsBefore = calls.length;
            var pBad = cam2.invoke("permission.request", { id: "mic" });
            var badRejected = [null];
            pBad.then(function () { }, function (e) { badRejected[0] = e; });
            // Los asserts van encadenados a pp: requestPermission añade un
            // hop .then (granted→bool) — un tick suelto correría antes de
            // que las reacciones encoladas tras dispatchResult aterricen.
            return pp.then(function (v) {
                assert(permRejected[0] !== null &&
                    permRejected[0].code === "unknown_command",
                    "perm id ajeno → unknown_command sin viajar");
                assert(v === true, "granted:true → true");
                assert(badRejected[0] !== null &&
                    badRejected[0].code === "unknown_command",
                    "invoke permission.request id ajeno → unknown_command");
                assert(calls.length === callsBefore,
                    "id no declarado no tocó el bridge");

                console.log("PARITY-END native-module passed=" + passed + " failed=" + failed);
                if (failed > 0) throw new Error("parity failed");
            });
        });
    });
});
