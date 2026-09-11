// test-transaction-quickjs.js
// PoC 0.6.1 — Validación del transaction model en QuickJS-ng real.
//
// Corre con:
//   ./quickjs/build/qjs --std -I android/app/src/main/assets/elurSignals.js \
//     scripts/test-transaction-quickjs.js
//
// Valida que batch() y effect() de @elurjs/core se comportan igual en
// QuickJS-ng que en V8 (vitest). Esto es lo que ADR-0002 exige:
// "verify it works end-to-end in QuickJS".
//
// elurSignals.js se carga via -I (include) antes de este script.
// Expone signal, effect, batch, computed, untrack, watch en globalThis.

var results = [];
var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) {
        passed++;
        results.push("  PASS: " + msg);
    } else {
        failed++;
        results.push("  FAIL: " + msg);
    }
}

function assertEq(actual, expected, msg) {
    var cond = actual === expected;
    var detail = cond ? msg : msg + " (expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual) + ")";
    assert(cond, detail);
}

// ─────────────────────────────────────────────────────────────────────
// Batcher de test (síncrono, cuenta flushes)
// ─────────────────────────────────────────────────────────────────────
function createTestBatcher() {
    var applied = [];
    var pending = [];
    var flushCount = 0;
    return {
        emit: function (op) { pending.push(op); },
        flush: function () {
            if (pending.length === 0) return;
            flushCount++;
            for (var i = 0; i < pending.length; i++) applied.push(pending[i]);
            pending = [];
        },
        getApplied: function () { return applied; },
        getFlushCount: function () { return flushCount; },
        getPendingCount: function () { return pending.length; },
    };
}

// ─────────────────────────────────────────────────────────────────────
// Mini-reconciler (mismo que el test de vitest)
// ─────────────────────────────────────────────────────────────────────
function renderNodeSim(node, parentId, index, signals, batcher, idMap) {
    var id = idMap.size + 1;
    idMap.set(node.id, id);

    batcher.emit({ op: "create-node", id: id, type: node.type });

    if (node.text && typeof node.text === "object") {
        var sigName = node.text.binding.signal;
        var sig = signals[sigName];
        if (sig) {
            effect(function () {
                sig.value;
                batcher.emit({ op: "update-text", id: id, value: String(sig.value) });
            });
        }
    }

    if (node.children) {
        for (var i = 0; i < node.children.length; i++) {
            renderNodeSim(node.children[i], id, i, signals, batcher, idMap);
        }
    }

    if (parentId !== undefined) {
        batcher.emit({ op: "insert-child", parentId: parentId, childId: id, index: index });
    }

    return id;
}

// ─────────────────────────────────────────────────────────────────────
// Tests (espejo de test-transaction-model.test.ts)
// ─────────────────────────────────────────────────────────────────────

function test1_renderPass_oneFlush() {
    var count = signal(0);
    var signals = { count: count };
    var batcher = createTestBatcher();
    var idMap = new Map();

    var ir = {
        id: "root",
        type: "column",
        children: [
            { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
        ],
    };

    renderNodeSim(ir, undefined, 0, signals, batcher, idMap);

    // Nada flusheado todavía
    assertEq(batcher.getFlushCount(), 0, "Test 1: 0 flushes durante el walk");
    assertEq(batcher.getPendingCount(), 4, "Test 1: 4 ops en pending (create root, create title, update-text, insert-child)");

    batcher.flush();
    assertEq(batcher.getFlushCount(), 1, "Test 1: 1 flush después del walk (render pass transaccional)");
    assertEq(batcher.getApplied().length, 4, "Test 1: 4 ops aplicadas en 1 flush");

    // Orden: create, create, update-text, insert-child
    var ops = batcher.getApplied();
    assertEq(ops[0].op, "create-node", "Test 1: op[0] = create-node");
    assertEq(ops[1].op, "create-node", "Test 1: op[1] = create-node");
    assertEq(ops[2].op, "update-text", "Test 1: op[2] = update-text (effect síncrono)");
    assertEq(ops[3].op, "insert-child", "Test 1: op[3] = insert-child");
}

function test2_updatePass_oneFlush() {
    var count = signal(0);
    var signals = { count: count };
    var batcher = createTestBatcher();
    var idMap = new Map();

    var ir = {
        id: "root",
        type: "column",
        children: [
            { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
        ],
    };

    renderNodeSim(ir, undefined, 0, signals, batcher, idMap);
    batcher.flush();
    var renderOpsCount = batcher.getApplied().length;

    // Update pass: cambiar signal fuera de batch
    count.value = 42;
    batcher.flush();

    assertEq(batcher.getFlushCount(), 2, "Test 2: 2 flushes (1 render + 1 update)");
    var updateOps = batcher.getApplied().slice(renderOpsCount);
    assertEq(updateOps.length, 1, "Test 2: 1 op en update pass");
    assertEq(updateOps[0].op, "update-text", "Test 2: op = update-text");
    assertEq(updateOps[0].value, "42", "Test 2: value = '42'");
}

function test3_batchGroupsWrites() {
    var a = signal(0);
    var b = signal(0);
    var c = signal(0);
    var batcher = createTestBatcher();

    // Registrar 3 effects (render pass)
    effect(function () { a.value; batcher.emit({ op: "update-text", id: 1, value: String(a.value) }); });
    effect(function () { b.value; batcher.emit({ op: "update-text", id: 2, value: String(b.value) }); });
    effect(function () { c.value; batcher.emit({ op: "update-text", id: 3, value: String(c.value) }); });
    batcher.flush();
    assertEq(batcher.getFlushCount(), 1, "Test 3: 1 flush después de render");

    // Update pass con batch: 3 escrituras → 1 ronda de effects
    batch(function () {
        a.value = 10;
        b.value = 20;
        c.value = 30;
    });
    batcher.flush();

    assertEq(batcher.getFlushCount(), 2, "Test 3: 2 flushes (1 render + 1 update batched)");
    var updateOps = batcher.getApplied().slice(3);
    assertEq(updateOps.length, 3, "Test 3: 3 ops en update pass (1 por effect)");
    assertEq(updateOps[0].value, "10", "Test 3: effect a = '10'");
    assertEq(updateOps[1].value, "20", "Test 3: effect b = '20'");
    assertEq(updateOps[2].value, "30", "Test 3: effect c = '30'");
}

function test4_stress100Changes() {
    var count = signal(0);
    var signals = { count: count };
    var batcher = createTestBatcher();
    var idMap = new Map();

    var ir = {
        id: "root",
        type: "column",
        children: [
            { id: "title", type: "text", text: { binding: { kind: "signal", signal: "count" } } },
        ],
    };

    renderNodeSim(ir, undefined, 0, signals, batcher, idMap);
    batcher.flush();
    var renderFlushCount = batcher.getFlushCount();

    for (var i = 1; i <= 100; i++) {
        count.value = i;
        batcher.flush();
    }

    assertEq(batcher.getFlushCount(), renderFlushCount + 100, "Test 4: 100 flushes de update + 1 de render");
    var lastUpdate = batcher.getApplied()[batcher.getApplied().length - 1];
    assertEq(lastUpdate.value, "100", "Test 4: último valor = '100'");
}

function test5_batchDoesNotDeferFirstEffectRun() {
    var count = signal(0);
    var firstRunEmitted = false;

    batch(function () {
        effect(function () {
            count.value;
            firstRunEmitted = true;
        });
    });

    // batch() NO difiere la primera ejecución del effect
    assert(firstRunEmitted === true, "Test 5: batch() no difiere primera ejecución de effect()");
}

function test6_batchWithoutWritesNoExtraFlush() {
    // batch() vacío o sin cambios no debe disparar effects
    var count = signal(0);
    var runs = 0;
    effect(function () { count.value; runs++; });
    assertEq(runs, 1, "Test 6: effect corre 1 vez al registrarse");

    batch(function () {
        // sin escrituras
    });
    assertEq(runs, 1, "Test 6: batch vacío no dispara effects extra");
}

// ─────────────────────────────────────────────────────────────────────
// Ejecutar
// ─────────────────────────────────────────────────────────────────────

print("=== PoC 0.6.1 — Transaction model en QuickJS-ng ===");
print("");

test1_renderPass_oneFlush();
test2_updatePass_oneFlush();
test3_batchGroupsWrites();
test4_stress100Changes();
test5_batchDoesNotDeferFirstEffectRun();
test6_batchWithoutWritesNoExtraFlush();

for (var i = 0; i < results.length; i++) print(results[i]);
print("");
print("=== Resultado: " + passed + " passed, " + failed + " failed ===");
if (failed > 0) {
    print("=== STATUS: FAIL ===");
    std.exit(1);
} else {
    print("=== STATUS: PASS ===");
}
