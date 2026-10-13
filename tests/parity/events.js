// test-events-quickjs.js
// Paridad del contrato EventEnvelope (V14/ADR-0047) bajo QuickJS-ng —
// DOM-free real: makeEnvelope/parseEnvelope son la forma única de
// entrega de eventos en web y Android (el host serializa con
// JSON.stringify; el lado JS parsea con parseEnvelope).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(EVENT_CONTRACT_VERSION === 5, "EVENT_CONTRACT_VERSION=5 (ADR-0179 payloads de gestos/atajos)");

// makeEnvelope produce la forma canónica {v, event, origin, ts, data} —
// ts lo declara el caller (reloj del host, comparable entre eventos).
var ev = makeEnvelope("input", "user",
    { text: "café", progress: 0.4, composing: false }, 12345);
assert(ev.v === 5, "envelope v=5");
assert(ev.ts === 12345, "envelope ts declarado por el caller");
assert(ev.event === "input", "envelope event=input");
assert(ev.origin === "user", "envelope origin=user");
assert(typeof ev.ts === "number", "envelope ts numérico");
assert(ev.data.text === "café", "data.text preserva unicode");
assert(ev.data.progress === 0.4, "data.progress numérico");
assert(typeof ev.ts === "number", "envelope ts numérico");

// Round-trip JSON — el camino real del bridge Android
var parsed = parseEnvelope(JSON.stringify(ev));
assert(parsed !== null, "parseEnvelope round-trip");
assert(parsed.event === "input" && parsed.origin === "user",
    "round-trip conserva event+origin");
assert(parsed.data.text === "café" && parsed.data.composing === false,
    "round-trip conserva data");

// parseEnvelope rechaza lo que no es el contrato (fail-closed V14):
// JSON inválido, versión distinta, campos ausentes → null, nunca throw.
assert(parseEnvelope("not json") === null, "JSON inválido → null");
assert(parseEnvelope("{}") === null, "objeto vacío → null");
assert(parseEnvelope('{"v":1,"event":"input","origin":"user","ts":1,"data":{}}') === null,
    "v=1 → null (version skew explícito)");
assert(parseEnvelope('{"v":2,"event":"input","origin":"user","ts":1,"data":{}}') === null,
    "v=2 (stale, ADR-0152) → null");
assert(parseEnvelope('{"v":4,"event":"input","origin":"user","ts":1,"data":{}}') === null,
    "v=4 (stale, ADR-0179) → null");
assert(parseEnvelope('{"v":5,"event":"input","ts":1,"data":{}}') === null,
    "sin origin → null");
assert(parseEnvelope('{"v":5,"event":"scroll","origin":"user","ts":1,"data":{"y":4,"vh":800}}') !== null,
    "scroll con {y,vh} válido");
assert(parseEnvelope('{"v":5,"event":"action","origin":"user","ts":1,"data":{"action":"expand"}}') !== null,
    "ADR-0152: envelope action con id válido");
assert(parseEnvelope('{"v":5,"event":"pan","origin":"user","ts":1,"data":{"phase":"move","x":1,"y":2,"dx":3,"dy":4}}') !== null,
    "ADR-0179: envelope pan válido");
assert(parseEnvelope('{"v":5,"event":"shortcut","origin":"user","ts":1,"data":{"combo":"ctrl+s"}}') !== null,
    "ADR-0179: envelope shortcut válido");

console.log("PARITY-END events passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("parity failed");
