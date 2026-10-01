// Paridad del protocolo composition-safe (ADR-0109) — DOM-free puro,
// corre idéntico en QuickJS-ng y Hermes (bundle elurBackendAndroid).

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var p = createTextInputProtocol();
assert(p.isComposing() === false, "inicio sin composición");

// start → update → end; write diferido se drena al end
p.onPhase("start", "k");
assert(p.isComposing() === true, "start abre composición");
assert(p.onProgramWrite("v1") === "defer", "write en composición difiere");
p.onPhase("update", "ka");
assert(p.provisional() === "ka", "update refresca provisional");
assert(p.onProgramWrite("v2") === "defer", "última escritura gana slot");
assert(p.onPhase("end", "かな") === "v2", "end devuelve pendiente (última)");
assert(p.isComposing() === false, "end cierra composición");
assert(p.pending() === undefined, "pendiente drenado");

// write fuera de composición aplica directo
var p2 = createTextInputProtocol();
assert(p2.onProgramWrite("x") === "apply", "sin composición → apply");

// host sin evento composition: input con flag=false drena
p2.onPhase("start", "a");
p2.onProgramWrite("late");
assert(p2.onInputFlag(false, "a") === "late", "input flag drena pendiente");

// reset limpia todo
var p3 = createTextInputProtocol();
p3.onPhase("start", "x");
p3.onProgramWrite("y");
p3.reset();
assert(p3.isComposing() === false && p3.pending() === undefined, "reset limpio");

// composición vacía → ningún pendiente aparece de la nada
var p4 = createTextInputProtocol();
p4.onPhase("start", "");
assert(p4.onPhase("end", "") === undefined, "end sin pendiente → undefined");

console.log("PARITY-END text-input-protocol passed=" + passed + " failed=" + failed);
