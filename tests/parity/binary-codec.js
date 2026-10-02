// Codec binario end-to-end (ADR-0106) bajo QuickJS-ng/Hermes —
// createModuleRuntime ↔ host simulado con la semántica de
// ModuleRegistry.kt: args {$bin:region,len} decodificados desde el ring
// CESM y reply binaria escrita en <region>/out. Los rings se modelan
// como FIFOs de bytes (SPSC, fail-on-full parcial). DOM-free.

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// ── CESM ring sim: host y JS comparten `rings` por nombre ────────────
var rings = {};
function ringReadRaw(name, n) {
    var r = rings[name];
    if (!r) return null;
    var k = n < r.buf.length ? n : r.buf.length;
    var out = r.buf.slice(0, k);
    r.buf = r.buf.slice(k);
    return out;
}
function ringWriteRaw(name, bytes) {
    var r = rings[name];
    if (!r) return -1;
    var free = r.cap - r.buf.length;
    var n = free < bytes.length ? free : bytes.length;
    for (var i = 0; i < n; i++) r.buf.push(bytes[i] & 255);
    return n;
}
function makeRingFacade(name) {
    return {
        mode: "ring",
        ringWrite: function (bytes) { return ringWriteRaw(name, bytes); },
        ringRead: function (n) { return ringReadRaw(name, n); },
        ringAvailable: function () { return rings[name].buf.length; },
        ringFree: function () { return rings[name].cap - rings[name].buf.length; },
        ringCapacity: function () { return rings[name].cap; },
    };
}
globalThis.ElurSharedMemory = {
    attach: function (name) { return rings[name] ? makeRingFacade(name) : null; },
};

// ── Host simulado (misma semántica que ModuleRegistry.kt) ────────────
var wireCalls = [];
var hostSaw = {};
var corruptReply = false;
var responder = null;
var HELLO = {
    sessionId: 9, platform: "android",
    primitives: ["commands", "events", "sharedMemory", "binaryCodec"],
    modules: ["elur.codec"],
    moduleAbi: NATIVE_ABI_VERSION,
};

function hostImpl(command, args) {
    if (command === "transfer") {
        return { echoed: args, n: args.items.length };
    }
    return {};
}

var bridge = {
    callCommand: function (callId, module, command, argsJson) {
        var args = JSON.parse(argsJson);
        wireCalls.push({
            callId: callId, module: module, command: command, args: args,
            raw: argsJson,
        });
        if (!responder) return;
        if (module === MODULE_CTL) {
            if (command === "handshake") { responder(callId, true, HELLO); return; }
            if (command === "cesm.create") {
                rings[args.name] = { cap: args.byteLength, buf: [] };
                responder(callId, true, {});
                return;
            }
            responder(callId, true, {});
            return;
        }
        if (isBinMarker(args)) {
            var raw = ringReadRaw(args.$bin, args.len);
            if (!raw || raw.length !== args.len) {
                responder(callId, false, { code: "internal", msg: "bin args ilegibles" });
                return;
            }
            var decoded;
            try { decoded = decodeBin(raw); } catch (e) {
                responder(callId, false, { code: "internal", msg: String(e) });
                return;
            }
            hostSaw[command] = decoded;
            var res = hostImpl(command, decoded);
            var out = corruptReply ? [99, 99] : encodeBin(res);
            var outName = args.$bin + "/out";
            if (out && rings[outName] &&
                ringWriteRaw(outName, out) === out.length) {
                responder(callId, true, { $bin: outName, len: out.length });
            } else {
                // Sin encode o sin hueco en /out → reply textual (el host
                // real hace lo mismo: el caller no sabe qué canal vino).
                responder(callId, true, res);
            }
            return;
        }
        hostSaw[command] = args;
        responder(callId, true, hostImpl(command, args));
    },
    cancelCommand: function () { },
};

// ── Def con binaryCodec (capability + región ring declarada) ─────────
var codecDef = {
    name: "elur.codec",
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: [SHARED_MEMORY_CAPABILITY, BINARY_CODEC_CAPABILITY],
    commands: {
        transfer: {
            input: { items: "string[]", meta: "Payload" },
            output: { echoed: "Payload", n: "number" },
        },
    },
    types: {
        Payload: { s: "string", n: "number", flag: "boolean" },
    },
    sharedMemory: {
        "codec.bin": { byteLength: "number", mode: "'ring'" },
    },
    binaryCodec: { region: "codec.bin", byteLength: 4096 },
};

var PAYLOAD = {
    items: ["uno", "dos", "tres"],
    meta: { s: "áéíóú 🚀 中文", n: 3.14159, flag: true },
};

var rt = createModuleRuntime(bridge);
responder = rt.dispatchResult;
var codec = rt.register(codecDef);

rt.handshake().then(function (h) {
    assert(h !== null && h.primitives.indexOf("binaryCodec") >= 0,
        "hello anuncia binaryCodec");
    return codec.invoke("transfer", PAYLOAD);
}).then(function (res) {
    // Los args NO viajaron por argsJson: el wire lleva solo el marker.
    var call = null;
    for (var i = 0; i < wireCalls.length; i++) {
        if (wireCalls[i].module === "elur.codec" &&
            wireCalls[i].command === "transfer") {
            call = wireCalls[i];
        }
    }
    assert(call !== null, "transfer emitido por el bridge");
    assert(call.args.$bin === "codec.bin" && typeof call.args.len === "number",
        "argsJson lleva solo {$bin,len}");
    assert(call.raw.indexOf("áéíóú") < 0 && call.raw.indexOf("uno") < 0,
        "el payload no está en argsJson");
    // El host decodificó desde el ring — hostSaw es prueba del canal.
    assert(hostSaw.transfer && hostSaw.transfer.items.length === 3 &&
        hostSaw.transfer.meta.s === "áéíóú 🚀 中文",
        "host decodificó args desde el ring CESM");
    assert(res && res.echoed && res.echoed.items.length === 3 &&
        res.echoed.meta.n === 3.14159 && res.n === 3,
        "reply binaria decodificada por el runtime");
    // Medición real del codec vs JSON (cifra, no promesa — §AGENTS.3).
    var binLen = call.args.len;
    var jsonLen = JSON.stringify(PAYLOAD).length;
    console.log("[codec] args bin=" + binLen + "B vs json=" + jsonLen + "B");
    assert(binLen > 0, "bytes binarios escritos al ring");

    // ── Reply corrupta → fail-loud "internal", no dato erróneo ──
    corruptReply = true;
    var rejected = null;
    return codec.invoke("transfer", PAYLOAD).then(function () {
        assert(false, "reply corrupta no debe resolver");
    }, function (e) {
        rejected = e;
        assert(e && e.code === "internal",
            "reply binaria ilegible → error internal");
    }).then(function () {
        corruptReply = false;
        assert(rejected !== null, "reject aterrizó");
        // ── Backpressure: ring lleno → fallback JSON transparente ──
        var junk = [];
        for (var i = 0; i < rings["codec.bin"].cap - 4; i++) junk.push(65);
        ringWriteRaw("codec.bin", junk);
        return codec.invoke("transfer", PAYLOAD);
    });
}).then(function (res) {
    var call = wireCalls[wireCalls.length - 1];
    assert(call.args.$bin === undefined && call.args.items &&
        call.args.items.length === 3,
        "ring sin hueco → args viajan en JSON (fallback)");
    assert(res && res.echoed && res.echoed.items.length === 3,
        "fallback JSON resuelve igual");
    console.log("PARITY-END binary-codec passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("parity failed");
}, function (e) {
    console.log("FAIL: cadena rota — " + (e && e.message ? e.message : e));
    failed++;
    console.log("PARITY-END binary-codec passed=" + passed + " failed=" + failed);
    throw e;
});
