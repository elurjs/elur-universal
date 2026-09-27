// Paridad del runtime de módulos web (ADR-0082, spec §15 D-F) bajo
// QuickJS-ng/Hermes — webModule.ts es DOM-free: registry de impls +
// createWebModuleRuntime sintetiza el host local sobre CommandBridge.

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var echoDef = {
    name: "elur.echo",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["elur.echo"],
    platforms: ["web"],
    fallback: { web: "./echo.web.ts" },
    commands: {
        ping: { input: { msg: "string" }, output: { pong: "string" } },
    },
    events: { tick: { "class": "discrete" } },
    hostObjects: {
        counter: {
            methods: {
                inc: { input: { by: "number?" }, output: { n: "number" } },
            },
        },
    },
};

// Impl de referencia: eco + evento + hostObject contador.
var emitFn = null;
var subs = [];
var sessions = 0;
var n = 0;
var echoImpl = {
    name: "elur.echo",
    attach: function (emit) { emitFn = emit; },
    onEventSubscription: function (event, active) {
        subs.push({ event: event, active: active });
    },
    onSessionEnd: function () { sessions++; n = 0; },
    onCancel: function () { },
    onCommand: function (_id, command, argsJson, reply) {
        var args = argsJson ? JSON.parse(argsJson) : {};
        if (command === "ping") {
            reply.ok(JSON.stringify({ pong: String(args.msg) }));
        } else if (command === "counter/create") {
            reply.ok(JSON.stringify({ handleId: "h-web-1" }));
        } else if (command === "counter/inc") {
            n += typeof args.by === "number" ? args.by : 1;
            reply.ok(JSON.stringify({ n: n }));
        } else if (command === "release") {
            reply.ok("{}");
        } else {
            reply.err("unknown_command", command);
        }
    },
};

// Def inválido / coherencia fallback↔platforms
var errFallback = null;
try {
    defineNativeModule({
        name: "x", abiVersion: NATIVE_ABI_VERSION, version: "1",
        capabilities: ["x"], platforms: ["android"],
        commands: { c: { input: {}, output: {} } },
        fallback: { web: "./x.web.ts" },
    });
} catch (e) { errFallback = e; }
assert(errFallback !== null && /platforms/.test(errFallback.message),
    "fallback.web sin 'web' en platforms → error del def");

// Registry
unregisterWebModule("elur.echo");
assert(registeredWebModules().length === 0, "registry vacío");
registerWebModule(echoImpl);
assert(registeredWebModules()[0] === "elur.echo", "impl registrada");

// Negotiate + invoke + eventos + hostObjects + reset — todo async
var rt = createWebModuleRuntime();
rt.negotiate({ required: [echoDef] }).then(function (neg) {
    assert(neg.ok === true, "negotiate ok con impl registrada");
    assert(neg.hello !== null && neg.hello.platform === "web",
        "hello.platform=web");
    assert(neg.hello.modules[0] === "elur.echo",
        "hello.modules lista la impl");
    var h = neg.handles["elur.echo"];
    assert(typeof h.invoke === "function", "handle real, no sentinel");

    var pingValue = null;
    var tickSeen = null;
    var counter = null;
    var incValue = null;
    var released = false;
    return h.invoke("ping", { msg: "web" }).then(function (v) {
        pingValue = v;
        var off = h.on("tick", function (d) { tickSeen = d.v; });
        emitFn("tick", JSON.stringify({ v: 42 }));
        off();
        emitFn("tick", JSON.stringify({ v: 99 }));
        return h.createObject("counter");
    }).then(function (c) {
        counter = c;
        return counter.invoke("inc", { by: 3 });
    }).then(function (v) {
        incValue = v;
        return counter.release();
    }).then(function () {
        released = true;
    }).then(function () {
        assert(pingValue !== null && pingValue.pong === "web",
            "invoke round-trip por wire JSON");
        assert(tickSeen === 42, "evento emit→listener con data");
        assert(subs.length === 2 && subs[0].active === true &&
            subs[1].active === false,
            "onEventSubscription gatea on/off");
        assert(counter !== null && counter.id === "h-web-1",
            "hostObject create → handleId");
        assert(incValue !== null && incValue.n === 3, "método del objeto");
        assert(released === true, "release resuelve");
        rt.reset();
        assert(sessions === 1, "reset → onSessionEnd en impls");

        // Impl ausente → sentinel / missing
        unregisterWebModule("elur.echo");
        var rt2 = createWebModuleRuntime();
        return rt2.negotiate({ required: [echoDef] });
    }).then(function (neg2) {
        assert(neg2.ok === false && neg2.missing[0] === "elur.echo",
            "sin impl → required missing");
        var e2 = neg2.handles["elur.echo"];
        assert(e2.status === "unavailable" && e2.reason === "capability",
            "sentinel unavailable/capability");

        console.log("PARITY-END web-module passed=" + passed + " failed=" + failed);
        if (failed > 0) throw new Error("parity failed");
    });
});
