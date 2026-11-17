// Paridad QuickJS-ng / Hermes — Baseline WinterTC (ECMA-429).
// Verifica que URL, URLSearchParams, Event, CustomEvent, EventTarget,
// AbortController, AbortSignal, TextEncoder, TextDecoder, crypto y
// structuredClone están instalados en globalThis en el motor embebido.

let passed = 0;
let failed = 0;

// ADR-0198: en qjs/Hermes CLI no hay host; el test instala una fuente
// determinista para ejercitar el camino `__elurRandom` (en producción
// la pone el host con getrandom/SecureRandom).
var __randState = 0x12345678;
globalThis.__elurRandom = function (len) {
    var b = new Uint8Array(len);
    for (var i = 0; i < len; i++) {
        __randState = (__randState * 1664525 + 1013904223) >>> 0;
        b[i] = __randState & 255;
    }
    return b;
};

function check(cond, msg) {
    if (cond) {
        passed++;
    } else {
        failed++;
        print("FAIL: " + msg);
    }
}

check(typeof URL === "function", "globalThis.URL presente");
check(typeof URLSearchParams === "function", "globalThis.URLSearchParams presente");
check(typeof Event === "function", "globalThis.Event presente");
check(typeof CustomEvent === "function", "globalThis.CustomEvent presente");
check(typeof EventTarget === "function", "globalThis.EventTarget presente");
check(typeof AbortController === "function", "globalThis.AbortController presente");
check(typeof AbortSignal === "function", "globalThis.AbortSignal presente");
check(typeof TextEncoder === "function", "globalThis.TextEncoder presente");
check(typeof TextDecoder === "function", "globalThis.TextDecoder presente");
check(typeof structuredClone === "function", "globalThis.structuredClone presente");
check(typeof crypto === "object" && typeof crypto.randomUUID === "function", "globalThis.crypto.randomUUID presente");

const u = new URL("/v1/../v2/users?role=admin#sec", "https://elur.dev:8080/api/");
check(u.origin === "https://elur.dev:8080", "URL.origin resuelto");
check(u.pathname === "/v2/users", "URL.pathname normalizado");
check(u.searchParams.get("role") === "admin", "URL.searchParams.get");
u.searchParams.set("page", "2");
check(u.href === "https://elur.dev:8080/v2/users?role=admin&page=2#sec", "URL.href tras mutar searchParams");

const ac = new AbortController();
let abortedEvents = 0;
ac.signal.addEventListener("abort", () => { abortedEvents++; });
ac.abort("stop");
check(ac.signal.aborted === true && ac.signal.reason === "stop" && abortedEvents === 1, "AbortController aborta y notifica");

const enc = new TextEncoder();
const dec = new TextDecoder();
const utf8 = enc.encode("Elur Universal — Ñandú 🚀");
check(dec.decode(utf8) === "Elur Universal — Ñandú 🚀", "TextEncoder/TextDecoder round-trip UTF-8");

const uuid = crypto.randomUUID();
check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuid), "crypto.randomUUID formato v4");

// El camino host debe usarse (no el PRNG interno): dos arrays no nulos
// y distintos entre sí.
var rnd1 = new Uint8Array(16);
var rnd2 = new Uint8Array(16);
crypto.getRandomValues(rnd1);
crypto.getRandomValues(rnd2);
check(rnd1.some(function (v) { return v !== 0; }), "getRandomValues produce bytes");
check(rnd1.join(",") !== rnd2.join(","), "getRandomValues no repite el stream");

const original = { a: [1, 2], m: new Map([["k", "v"]]) };
original.self = original;
const cloned = structuredClone(original);
check(cloned !== original && cloned.self === cloned && cloned.m.get("k") === "v", "structuredClone con ciclo y Map");

check(typeof Headers === "function", "globalThis.Headers presente");
check(typeof Request === "function", "globalThis.Request presente");
check(typeof Response === "function", "globalThis.Response presente");
check(typeof fetch === "function", "globalThis.fetch presente");

setHttpBaseUrl("https://api.elur.dev/app/");
setHttpAdapter(async (req) => ({
    status: 200,
    body: JSON.stringify({ url: req.url, method: req.method }),
}));

fetch("perfil?activo=1").then((r) => r.json()).then((data) => {
    check(data.url === "https://api.elur.dev/app/perfil?activo=1", "fetch universal resuelve baseUrl en nativo");
    check(data.method === "GET", "fetch universal usa GET por defecto");
    setHttpBaseUrl(undefined);
    setHttpAdapter(undefined);
    print(`PARITY-END test-wintertc passed=${passed} failed=${failed}`);
    if (failed > 0) throw new Error("test-wintertc failed");
});
