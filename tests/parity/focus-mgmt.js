// Parity: gestión de foco (ADR-0149) — tracker `__elur_foc` por nodo
// enfocable nombrado, restore vía update-semantics {focused:true} al
// remount, y restoreFocus() para re-attach (pop-back). Mismo contrato
// en QuickJS-ng y Hermes V1.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js tests/parity/focus-mgmt.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function focusAttach(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "attach-event" && ops[i].event === "focus") {
            return ops[i];
        }
    }
    return null;
}

function semOp(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-semantics") return ops[i];
    }
    return null;
}

// --- nodo enfocable nombrado: tracker posee el attach "focus" ---
var focusState = {};
var ops = [];
var handlers = {};
// El tracker resuelve el handler de la app al instalar — debe existir
// antes del createReconciler.
handlers.appFocus = function (e) {
    handlers.appCalls = (handlers.appCalls || 0) + 1;
    handlers.lastEnv = e;
};
createReconciler({
    ir: {
        irVersion: 10,
        root: {
            id: "email", type: "text-input",
            events: { focus: { handler: "appFocus" } },
            props: {},
        },
    },
    signals: {},
    handlers: handlers,
    focusState: focusState,
    emit: function (op) { ops.push(op); },
});
var at = focusAttach(ops);
assert(at !== null && at.handler.indexOf("__elur_foc:") === 0,
    "text-input nombrado: attach __elur_foc");
var focusAttachCount = 0;
for (var i = 0; i < ops.length; i++) {
    if (ops[i].op === "attach-event" && ops[i].event === "focus") focusAttachCount++;
}
assert(focusAttachCount === 1,
    "un solo attach focus — el tracker posee el slot");

// --- focus real: slot escrito + envelope reenviado a la app ---
handlers[at.handler]({ type: "focus", data: {} });
assert(focusState.nodeId === "email",
    "tracker: id de autoría escrito en el slot del entry");
assert(handlers.appCalls === 1,
    "tracker: envelope reenviado al handler de la app");

// --- restore al remount: update-semantics focused + consume de clave ---
focusState = { nodeId: "email" };
ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: { id: "email", type: "text-input", props: {} },
    },
    signals: {},
    handlers: {},
    focusState: focusState,
    emit: function (op) { ops.push(op); },
});
var sem = semOp(ops);
assert(sem !== null && sem.semantics.focused === true,
    "restore: update-semantics focused:true emitido");
assert(focusState.nodeId === undefined, "restore: clave consumida");

// --- nodo enfocable sin id: sin tracker ---
ops = [];
createReconciler({
    ir: { irVersion: 10, root: { type: "button", props: {}, children: [] } },
    signals: {}, handlers: {}, focusState: {},
    emit: function (op) { ops.push(op); },
});
assert(focusAttach(ops) === null, "anónimo: sin attach focus");

// --- restoreFocus(): re-enfoque del último nodo en sesión ---
focusState = {};
ops = [];
var h2 = {};
var handle = createReconciler({
    ir: { irVersion: 10, root: { id: "buscar", type: "button", props: {} } },
    signals: {}, handlers: h2, focusState: focusState,
    emit: function (op) { ops.push(op); },
});
ops.length = 0;
handle.restoreFocus();
assert(semOp(ops) === null, "restoreFocus sin foco previo: no-op");
handlers = h2;
var hname = null;
for (var k in handlers) {
    if (k.indexOf("__elur_foc:") === 0) hname = k;
}
handlers[hname]({});
handle.restoreFocus();
sem = semOp(ops);
assert(sem !== null && sem.semantics.focused === true,
    "restoreFocus: focused:true sobre el último nodo enfocado");

console.log("focus-mgmt parity: " + passed + " passed, " + failed + " failed");
print("PARITY-END focus-mgmt passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("FAILED"); }
