// tests/parity/keyed-list.js
// F04 — diff keyed minimal + texto compuesto + refresh por misma key.
//
// Espejo de tests/unit/test-keyed-list.test.ts corriendo el reconciler
// real (generated/elurReconciler.js expone createReconciler) bajo
// QuickJS-ng y Hermes — el diff y los effects son DOM-free, la paridad
// de ops emitidas es el contrato cross-engine.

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

function createBatcher() {
    var ops = [];
    return {
        ops: ops,
        emit: function (op) { ops.push(op); },
        clear: function () { ops.length = 0; },
        count: function (name) {
            var n = 0;
            for (var i = 0; i < ops.length; i++) if (ops[i].op === name) n++;
            return n;
        },
    };
}

function createListIR() {
    return {
        irVersion: 10,
        root: {
            id: "root",
            type: "column",
            children: [
                {
                    id: "itemList",
                    type: "column",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: {
                            type: "row",
                            children: [
                                {
                                    type: "text",
                                    text: { binding: { kind: "signal", signal: "label" }, initial: "" },
                                },
                            ],
                        },
                    },
                },
            ],
        },
        handlers: {},
    };
}

function itemKey(item) { return String(item.id); }

function makeItems(prefix, n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push({ id: prefix + i, label: "Item " + prefix + i });
    return out;
}

function test_rotation_minimal_move() {
    var items = signal(makeItems("k", 50));
    var batcher = createBatcher();
    createReconciler({ ir: createListIR(), signals: { items: items }, emit: batcher.emit, keyFns: { itemKey: itemKey } });
    batcher.clear();

    var next = makeItems("k", 50);
    var first = next.shift();
    next.push(first);
    items.value = next;

    assertEq(batcher.count("move-child"), 1, "rotación 50 keys → exactamente 1 move-child");
    assertEq(batcher.count("create-node"), 0, "rotación → 0 create-node");
    assertEq(batcher.count("delete-node"), 0, "rotación → 0 delete-node");
}

function test_same_key_new_data_refresh() {
    var items = signal([
        { id: "a", label: "Item A" },
        { id: "b", label: "Item B" },
    ]);
    var batcher = createBatcher();
    createReconciler({ ir: createListIR(), signals: { items: items }, emit: batcher.emit, keyFns: { itemKey: itemKey } });
    batcher.clear();

    items.value = [
        { id: "a", label: "Item A" },
        { id: "b", label: "Item B*" },
    ];

    assertEq(batcher.count("create-node"), 0, "misma key → 0 create-node");
    assertEq(batcher.count("delete-node"), 0, "misma key → 0 delete-node");
    var updates = 0;
    var lastValue = null;
    for (var i = 0; i < batcher.ops.length; i++) {
        if (batcher.ops[i].op === "update-text") { updates++; lastValue = batcher.ops[i].value; }
    }
    assertEq(updates, 1, "misma key + label cambiado → 1 update-text");
    assertEq(lastValue, "Item B*", "update-text lleva el valor nuevo");
}

function test_remove_no_spurious_moves() {
    var items = signal([
        { id: "a", label: "A" },
        { id: "b", label: "B" },
        { id: "c", label: "C" },
    ]);
    var batcher = createBatcher();
    createReconciler({ ir: createListIR(), signals: { items: items }, emit: batcher.emit, keyFns: { itemKey: itemKey } });
    batcher.clear();

    items.value = [
        { id: "a", label: "A" },
        { id: "c", label: "C" },
    ];

    assertEq(batcher.count("remove-child"), 1, "remove → 1 remove-child");
    assertEq(batcher.count("delete-node"), 2, "remove → cascada delete-node (row + text)");
    assertEq(batcher.count("move-child"), 0, "remove → 0 moves espurios");
    assertEq(batcher.count("create-node"), 0, "remove → 0 create-node");
}

function test_composed_text_single_op_per_batch() {
    var first = signal("Ada");
    var last = signal("Lovelace");
    var batcher = createBatcher();
    var ir = {
        irVersion: 10,
        root: {
            id: "root",
            type: "text",
            text: { binding: { kind: "template", parts: ["", " ", ""], expressions: [{ signal: "first" }, { signal: "last" }] }, initial: "" },
        },
        handlers: {},
    };
    createReconciler({ ir: ir, signals: { first: first, last: last }, emit: batcher.emit });
    batcher.clear();

    batch(function () {
        first.value = "Grace";
        last.value = "Hopper";
    });

    assertEq(batcher.count("update-text"), 1, "2 signals en batch → 1 update-text");
    assertEq(batcher.ops[0].value, "Grace Hopper", "update-text lleva el valor compuesto final");
}

function test_no_ops_to_destroyed_ids() {
    var items = signal([
        { id: "a", label: "A" },
        { id: "b", label: "B" },
    ]);
    var batcher = createBatcher();
    createReconciler({ ir: createListIR(), signals: { items: items }, emit: batcher.emit, keyFns: { itemKey: itemKey } });
    batcher.clear();

    items.value = [{ id: "a", label: "A" }];
    var deleted = {};
    for (var i = 0; i < batcher.ops.length; i++) {
        if (batcher.ops[i].op === "delete-node") deleted[batcher.ops[i].id] = true;
    }
    batcher.clear();

    items.value = [];
    var leak = 0;
    for (var j = 0; j < batcher.ops.length; j++) {
        var op = batcher.ops[j];
        var target = op.id !== undefined ? op.id : op.childId;
        if (target !== undefined && deleted[target]) leak++;
    }
    assertEq(leak, 0, "ninguna op apunta a ids ya destruidos");
}

function test_duplicate_keys_first_wins() {
    var items = signal([
        { id: "a", label: "A1" },
        { id: "b", label: "B" },
        { id: "a", label: "A2" },
    ]);
    var batcher = createBatcher();
    createReconciler({ ir: createListIR(), signals: { items: items }, emit: batcher.emit, keyFns: { itemKey: itemKey } });

    var rows = 0;
    for (var i = 0; i < batcher.ops.length; i++) {
        if (batcher.ops[i].op === "create-node" && batcher.ops[i].type === "row") rows++;
    }
    assertEq(rows, 2, "keys duplicadas → primera ocurrencia gana (2 rows, no 3)");
}

print("=== F04 — keyed diff + texto compuesto (QuickJS/Hermes) ===");
print("");

// U10 — rollback de montaje: throw a mitad del render (binding vivo
// antes de una factory de lista ausente) → delete-node por lo creado,
// suscripciones muertas, cero ops al mutar signals después.
function test_mount_rollback() {
    var sig = signal("a");
    var items = signal([{ id: "k0", label: "x" }]);
    var doc = {
        irVersion: 10,
        root: {
            id: "root", type: "column",
            children: [
                {
                    id: "t", type: "text",
                    text: { binding: { kind: "signal", signal: "sig" }, initial: "" },
                },
                {
                    id: "l", type: "column",
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: "missingFactory",
                    },
                },
            ],
        },
        handlers: {},
    };
    var batcher = createBatcher();
    var threw = false;
    try {
        createReconciler({
            ir: doc, signals: { sig: sig, items: items },
            emit: batcher.emit,
            keyFns: { itemKey: itemKey }, factories: {}, handlers: {},
        });
    } catch (e) {
        threw = /sin factory/.test(String(e && e.message || e));
    }
    assert(threw, "render con factory ausente lanza");
    var creates = batcher.count("create-node");
    var deletes = batcher.count("delete-node");
    assert(creates > 0, "render parcial emitió creates");
    assertEq(deletes, creates, "rollback: delete-node por cada create-node");
    batcher.clear();
    sig.value = "b";
    items.value = [{ id: "k9", label: "z" }];
    assertEq(batcher.ops.length, 0, "rollback: cero ops al mutar signals tras el fallo");
}

test_rotation_minimal_move();
test_same_key_new_data_refresh();
test_remove_no_spurious_moves();
test_composed_text_single_op_per_batch();
test_no_ops_to_destroyed_ids();
test_duplicate_keys_first_wins();
test_mount_rollback();

for (var i = 0; i < results.length; i++) print(results[i]);
print("");
print("PARITY-END keyed-list passed=" + passed + " failed=" + failed);
if (failed > 0) {
    print("=== STATUS: FAIL ===");
    std.exit(1);
} else {
    print("=== STATUS: PASS ===");
}
