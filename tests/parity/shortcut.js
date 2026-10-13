// Parity: combos canónicos del evento `shortcut` (ADR-0179) — el parser
// vive solo en JS (src/ir/shortcut.ts): los hosts comparan la forma que
// el reconciler deja en el payload del attach. Mismo resultado en
// QuickJS-ng y Hermes V1. DOM-free.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurTransport.js tests/parity/shortcut.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(normalizeCombo("Mod+S", false) === "ctrl+s", "mod → ctrl fuera de Apple");
assert(normalizeCombo("Mod+S", true) === "meta+s", "mod → meta en Apple");
assert(normalizeCombo("Shift + Ctrl + K", false) === "ctrl+shift+k", "orden canónico de modificadores");
assert(normalizeCombo("cmd+option+Up", false) === "alt+meta+arrowup", "alias cmd/option/up");
assert(normalizeCombo("ctrl++", false) === "ctrl+plus", "token plus");
assert(normalizeCombo("ctrl+shift", false) === null, "sin tecla → null");
assert(normalizeCombo("a+b", false) === null, "dos teclas → null");
assert(comboOfKey({ key: "S", ctrl: true, shift: true }) === "ctrl+shift+s", "comboOfKey con shift");
assert(comboOfKey({ key: " ", alt: true }) === "alt+space", "token space");
assert(firesWhileEditing("a") === false, "tecla desnuda no dispara en edición");
assert(firesWhileEditing("ctrl+s") === true, "ctrl dispara en edición");
assert(firesWhileEditing("escape") === true, "escape dispara en edición");

// El reconciler normaliza la prop y la entrega en el payload del attach;
// la prop no viaja como update-props.
var ops = [];
createReconciler({
    ir: {
        irVersion: 10,
        root: {
            id: "root", type: "button",
            props: { shortcut: "Mod+Shift+P" },
            events: { shortcut: { handler: "h" } },
        },
        handlers: { h: { kind: "js" } },
    },
    signals: {},
    emit: function (op) { ops.push(op); },
});
var attach = null;
var leaked = false;
for (var i = 0; i < ops.length; i++) {
    if (ops[i].op === "attach-event" && ops[i].event === "shortcut") attach = ops[i];
    if (ops[i].op === "update-props" && ops[i].changedProps &&
        "shortcut" in ops[i].changedProps) leaked = true;
}
assert(attach !== null && attach.payload === '{"combo":"ctrl+shift+p"}',
    "payload del attach = combo canónico");
assert(!leaked, "shortcut no viaja como prop");

console.log("PARITY-END shortcut passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("parity failed"); }
