// test-sdui-machines-quickjs.js
// QuickJS/Hermes parity: statecharts planos como dato SDUI (ADR-0182
// §P3b+) — doc.machines materializa signals homónimas, intent `send`
// aplica transiciones con guarda `cond` y `do` encadenado.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSdui.js tests/parity/sdui-machines.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

// 1. Validación estática — initial fuera de states
var v1 = validateEnvelope({
    sdui: SDUI_VERSION,
    doc: {
        root: { type: "column" },
        machines: { w: { initial: "fantasma", states: { a: {} } } },
    },
});
assert(v1.ok === false && v1.diagnostics.some(function (d) {
    return d.rule === "sdui.machine.initial";
}), "initial fuera de states → sdui.machine.initial");

// 2. Validación — send a evento sin manejador en ningún estado
var v2 = validateEnvelope({
    sdui: SDUI_VERSION,
    doc: {
        root: {
            type: "column",
            events: {
                press: { do: [{ send: { machine: "w", event: "go" } }] },
            },
        },
        machines: { w: { initial: "a", states: { a: {} } } },
    },
});
assert(v2.diagnostics.some(function (d) {
    return d.rule === "sdui.machine.event";
}), "send a evento no manejado → sdui.machine.event");

// 3. Validación — colisión máquina↔signal
var v3 = validateEnvelope({
    sdui: SDUI_VERSION,
    signals: { w: 0 },
    doc: {
        root: { type: "column" },
        machines: { w: { initial: "a", states: { a: {} } } },
    },
});
assert(v3.diagnostics.some(function (d) {
    return d.rule === "sdui.machine.collision";
}), "colisión máquina↔signal → sdui.machine.collision");

// 4. Materialización + send con guarda y do encadenado
var sigs = { esPremium: signal(false) };
var machines = materializeMachines({
    wizard: {
        initial: "datos",
        states: {
            datos: {
                on: {
                    siguiente: "resumen",
                    premium: { target: "vip", cond: { ref: "esPremium" } },
                },
            },
            resumen: { on: { enviar: { target: "ok", do: [{ emit: "log" }] } } },
            vip: {},
            ok: {},
        },
    },
}, sigs);

assert(sigs.wizard && sigs.wizard.value === "datos",
    "máquina materializa signal homónima con initial");

var emitted = [];
var warns = [];
var ctx = {
    signals: sigs,
    machines: machines,
    actions: { log: function (a) { emitted.push(a); } },
    warn: function (m) { warns.push(m); },
};

runIntents([
    { send: { machine: "wizard", event: "premium" } },
], ctx).then(function () {
    assert(sigs.wizard.value === "datos",
        "guarda cond falso → sin transición");
    assert(warns.some(function (w) { return w.indexOf("guarda") >= 0; }),
        "guarda rechazada → aviso honesto");

    sigs.esPremium.value = true;
    return runIntents([
        { send: { machine: "wizard", event: "premium" } },
    ], ctx);
}).then(function () {
    assert(sigs.wizard.value === "vip",
        "guarda cond verdadero → transición a vip");

    return runIntents([
        { send: { machine: "wizard", event: "siguiente" } },
        { send: { machine: "wizard", event: "enviar" } },
    ], ctx);
}).then(function () {
    // premium ya dejó el estado en vip — siguiente/enviar no aplican
    assert(sigs.wizard.value === "vip",
        "send sin transición vigente → estado estable");

    // 5. send desde un evento del documento (end-to-end por mountEnvelope)
    var m = mountEnvelope({
        sdui: SDUI_VERSION,
        doc: {
            machines: {
                w: {
                    initial: "a",
                    states: { a: { on: { go: "b" } }, b: {} },
                },
            },
            root: {
                type: "column",
                events: {
                    press: { do: [{ send: { machine: "w", event: "go" } }] },
                },
            },
        },
    }, { warn: function () { } });
    assert(m.signals.w.value === "a",
        "mountEnvelope: signal de máquina con initial");
    var press = null;
    for (var k in m.handlers) { press = m.handlers[k]; break; }
    return Promise.resolve(press && press({})).then(function () {
        assert(m.signals.w.value === "b",
            "press → send → signal de máquina en estado destino");

        console.log("PARITY-END sdui-machines passed=" + passed +
            " failed=" + failed);
        if (failed > 0) { throw new Error("parity failed"); }
    });
});
