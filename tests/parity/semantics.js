// Parity: vocabulario semántico v3 (ADR-0152) — las claves de
// formularios/rango/acciones viajan EXCLUSIVAMENTE por update-semantics
// (nunca por update-props) y sobreviven el wire intactas. Mismo
// contrato en QuickJS-ng y Hermes V1.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js tests/parity/semantics.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function semOf(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-semantics") return ops[i];
    }
    return null;
}

function propKeys(ops) {
    var keys = [];
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-props") {
            for (var k in ops[i].changedProps) keys.push(k);
        }
    }
    return keys;
}

// --- nodo formulario completo: todas las claves v3 por semantics ---
var ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: {
            type: "row",
            props: {
                expanded: false,
                invalid: true,
                required: true,
                valueMin: 0,
                valueMax: 10,
                valueNow: 4,
                valueText: "4 de 10",
                actions: "expand|Expandir,share",
                checked: "mixed",
                label: "sigue siendo v1",
            },
        },
    },
    signals: {},
    handlers: {},
    emit: function (op) { ops.push(op); },
});

var sem = semOf(ops);
assert(sem !== null, "v3: update-semantics emitido");
assert(sem.semantics.expanded === false, "expanded:false viaja (no se pierde por falsy)");
assert(sem.semantics.invalid === true, "invalid:true");
assert(sem.semantics.required === true, "required:true");
assert(sem.semantics.valueMin === 0, "valueMin:0");
assert(sem.semantics.valueMax === 10, "valueMax:10");
assert(sem.semantics.valueNow === 4, "valueNow:4");
assert(sem.semantics.valueText === "4 de 10", "valueText");
assert(sem.semantics.actions === "expand|Expandir,share", "actions CSV");
assert(sem.semantics.checked === "mixed", "checked:mixed (string tristate)");
assert(sem.semantics.label === "sigue siendo v1", "claves v1 coexisten");

var pk = propKeys(ops);
var leaked = pk.filter(function (k) {
    return ["expanded", "invalid", "required", "valueMin", "valueMax",
        "valueNow", "valueText", "actions", "checked"].indexOf(k) >= 0;
});
assert(leaked.length === 0, "ninguna clave semántica contamina update-props (" + leaked + ")");

// --- null retira la clave (mismo tag 2 del wire) ---
ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: { type: "row", props: { expanded: null, required: null } },
    },
    signals: {},
    handlers: {},
    emit: function (op) { ops.push(op); },
});
sem = semOf(ops);
assert(sem !== null && sem.semantics.expanded === null && sem.semantics.required === null,
    "null retira claves v3");

// --- sobrevive el encode del wire (tag por tipo: bool/num/str) ---
var encoded = encodeDisplayList({
    frame: 1,
    ops: [{
        op: "update-semantics", id: 42,
        semantics: { expanded: true, valueNow: 4.5, valueText: "a", invalid: null },
    }],
});
assert(encoded.byteLength > 12, "wire: encode acepta claves v3");

// --- contrato de eventos: `action` en el envelope tipado ---
assert(EVENT_CONTRACT_VERSION === 4, "EVENT_CONTRACT_VERSION 4 (pointer/key ADR-0159)");

console.log("[parity:semantics] " + passed + " OK, " + failed + " FAIL");
print("PARITY-END semantics passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("semantics parity: " + failed + " asserts fallidos");
