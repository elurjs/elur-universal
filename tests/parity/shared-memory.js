// Paridad del facade CESM (ADR-0055) bajo QuickJS-ng/Hermes —
// sharedMemory.ts es DOM-free: sin host nativo el global
// ElurSharedMemory no existe y el contrato exige fallback a null
// (§6.4.10: CESM nunca es el único camino).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(NATIVE_ABI_VERSION === 7, "NATIVE_ABI_VERSION=7 (ADR-0113)");
assert(SHARED_MEMORY_CAPABILITY === "elur.shared-memory", "capability CESM");

// Sin host → null, nunca excepción (fallback serializado).
assert(sharedMemoryAvailable() === false, "sin global → unavailable");
assert(attachSharedRegion("anim") === null, "sin host → null");

// Validación en defineNativeModule.
var base = {
    name: "elur.anim", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
    capabilities: ["elur.shared-memory"],
};
assert(defineNativeModule({
    name: "elur.anim", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
    capabilities: ["elur.shared-memory"],
    sharedMemory: {
        anim: {
            byteLength: "number", mode: "'plain'",
            workletSafe: "boolean",
        },
    },
}).name === "elur.anim", "sharedMemory válido (type-strings DSL)");

var threw = 0;
try {
    defineNativeModule({
        name: "x", abiVersion: NATIVE_ABI_VERSION, version: "1",
        capabilities: ["otra"], sharedMemory: { a: { byteLength: "number" } },
    });
} catch (e) { threw++; }
assert(threw === 1, "sharedMemory sin capability → throw");

// Marcador $cesm (ADR-0055): sin host → fail-loud; datos normales pasan.
var threw = 0;
try { resolveSharedMarker({ "$cesm": "ev:h:scroll", "keys": ["y"] }); }
catch (e) { threw++; }
assert(threw === 1, "marcador sin región → throw");
var plain = { y: 5 };
assert(resolveSharedMarker(plain) === plain, "sin marcador → mismo objeto");
assert(typeof disposeSharedRegions === "function", "disposeSharedRegions existe");

// ADR-0105 — mode "ring" aceptado en el def; attachSharedRing: sin
// host → null; región que no es ring → throw fail-loud.
var ringDef = defineNativeModule({
    name: "elur.cam", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
    capabilities: ["elur.shared-memory"],
    sharedMemory: { frames: { byteLength: "number", mode: "'ring'" } },
});
assert(ringDef.sharedMemory.frames.mode === "'ring'", "ring en el def");
assert(attachSharedRing("frames") === null, "ring sin host → null");

globalThis.ElurSharedMemory = {
    attach: function () {
        return {
            mode: "plain",
            get: function () { return 0; }, set: function () { },
            readAll: function () { return []; },
            writeAll: function () { }, version: function () { return 0; },
            dispose: function () { },
        };
    },
};
var threw = 0;
try { attachSharedRing("frames"); } catch (e) { threw++; }
assert(threw === 1, "ring sobre región plain → throw");
globalThis.ElurSharedMemory = undefined;

console.log("PARITY-END shared-memory passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("parity failed");
