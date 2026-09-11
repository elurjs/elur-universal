// PoC 0.8.5 — JSON transport stress test (QuickJS)
// Mide: JSON.stringify + JNI transfer + JSONObject parse + applyOps
// para 200, 500, 1000 ops por frame.

var signal = globalThis.signal;
var effect = globalThis.effect;

// ─────────────────────────────────────────────────────────────────────
// Generar IR con N text nodes todos bound a un signal
// ─────────────────────────────────────────────────────────────────────

function makeIR(n) {
    var children = [];
    for (var i = 0; i < n; i++) {
        children.push({
            id: "text" + i,
            type: "text",
            text: {
                binding: { kind: "signal", signal: "sharedValue" },
                initial: "",
            },
        });
    }
    return {
        irVersion: 1,
        root: {
            id: "root",
            type: "column",
            children: children,
        },
        handlers: {},
    };
}

// ─────────────────────────────────────────────────────────────────────
// Test con N ops
// ─────────────────────────────────────────────────────────────────────

function testN(n) {
    var sharedValue = signal("initial");
    var signals = { sharedValue: sharedValue };

    var ops = [];

    var ir = makeIR(n);
    var reconciler = createReconciler({
        ir: ir,
        signals: signals,
        emit: function (op) { ops.push(op); },
        keyFns: {},
    });

    // Flush inicial
    var initialOps = ops.length;
    ops = [];

    // Cambiar el signal → N update-text ops
    var t0 = Date.now();
    sharedValue.value = "updated";

    // El effect ejecuta síncrono
    var t1 = Date.now();
    var updateOps = ops.length;

    // JSON.stringify
    var json = JSON.stringify({ frame: 2, ops: ops });
    var t2 = Date.now();

    var jsonSize = json.length;

    console.log("[stress] N=" + n +
        " initialOps=" + initialOps +
        " updateOps=" + updateOps +
        " stringifyMs=" + (t2 - t1) +
        " jsonSize=" + jsonSize + " bytes");

    return { n: n, initialOps: initialOps, updateOps: updateOps, stringifyMs: t2 - t1, jsonSize: jsonSize };
}

// ─────────────────────────────────────────────────────────────────────
// Run
// ─────────────────────────────────────────────────────────────────────

console.log("=== PoC 0.8.5 — JSON transport stress test ===");
var results = [];
var sizes = [200, 500, 1000, 2000];
for (var i = 0; i < sizes.length; i++) {
    results.push(testN(sizes[i]));
}

console.log("\n=== Summary ===");
console.log("N\tupdateOps\tstringifyMs\tjsonSize");
for (var r of results) {
    console.log(r.n + "\t" + r.updateOps + "\t\t" + r.stringifyMs + "ms\t\t" + r.jsonSize + "B");
}
