// Paridad del facade CESM (ADR-0055) bajo QuickJS-ng/Hermes —
// sharedMemory.ts es DOM-free: sin host nativo el global
// ElurSharedMemory no existe y el contrato exige fallback a null
// (§6.4.10: CESM nunca es el único camino).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(NATIVE_ABI_VERSION === 2, "NATIVE_ABI_VERSION=2 (ADR-0055)");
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
    sharedMemory: { anim: { byteLength: 64, workletSafe: true } },
}).name === "elur.anim", "sharedMemory válido");

var threw = 0;
try {
    defineNativeModule({
        name: "x", abiVersion: NATIVE_ABI_VERSION, version: "1",
        capabilities: ["otra"], sharedMemory: { a: { byteLength: 8 } },
    });
} catch (e) { threw++; }
assert(threw === 1, "sharedMemory sin capability → throw");

console.log("PARITY-END shared-memory passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("parity failed");
