// tests/parity/native-list.js
// ADR-0054 — lista nativa: `renderPolicy:"native"` + cap "native-list" +
// filas template → ops a nivel ITEM (set-list-template/set-list-items/
// list-splice/list-update/list-move); sin cap o con factory → fallback
// al path JS. Espejo de tests/unit/test-native-list.test.ts bajo
// QuickJS-ng/Hermes — el path es DOM-free.

var results = [];
var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; results.push("  PASS: " + msg); }
    else { failed++; results.push("  FAIL: " + msg); }
}
function assertEq(actual, expected, msg) {
    var cond = actual === expected;
    var detail = cond ? msg : msg + " (expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual) + ")";
    assert(cond, detail);
}

var ROW = {
    type: "row",
    children: [
        {
            type: "text",
            text: { binding: { kind: "signal", signal: "label" }, initial: "" },
        },
        {
            type: "button",
            events: { press: { handler: "onRow" } },
            children: [{ type: "text", text: "Ver" }],
        },
    ],
};

function makeItems(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push({ id: "k" + i, label: "Item " + i });
    return out;
}
function itemKey(item) { return String(item.id); }

function nativeIR(policy) {
    return {
        irVersion: 8,
        root: {
            id: "root",
            type: "column",
            children: [
                {
                    id: "vlist",
                    type: "column",
                    renderPolicy: policy,
                    list: {
                        items: { kind: "signal", signal: "items" },
                        keyFn: "itemKey",
                        renderItem: ROW,
                        virtual: { rowHeight: 10 },
                    },
                },
            ],
        },
        handlers: {},
    };
}

function factoryIR(policy) {
    var doc = nativeIR(policy);
    doc.root.children[0].list.renderItem = "f1";
    return doc;
}

function harness(doc, nativeList, items) {
    var ops = [];
    var itemsSig = signal(items || makeItems(5));
    var handlers = {};
    var warns = [];
    var origWarn = (typeof console !== "undefined" && console.warn) || null;
    if (typeof console !== "undefined") {
        console.warn = function (m) { warns.push(m); };
    }
    try {
        createReconciler({
            ir: doc,
            signals: { items: itemsSig },
            emit: function (op) { ops.push(op); },
            keyFns: { itemKey: itemKey },
            factories: {
                f1: function (it) {
                    return {
                        document: { irVersion: 8, root: ROW, handlers: {} },
                        signals: { label: signal(it.label) },
                        handlers: {},
                    };
                },
            },
            handlers: handlers,
            nativeList: nativeList,
        });
    } finally {
        if (typeof console !== "undefined") console.warn = origWarn;
    }
    function count(name) {
        var n = 0;
        for (var i = 0; i < ops.length; i++) if (ops[i].op === name) n++;
        return n;
    }
    function rowCreates() {
        var n = 0;
        for (var i = 0; i < ops.length; i++) {
            if (ops[i].op === "create-node" && ops[i].type === "row") n++;
        }
        return n;
    }
    return {
        ops: ops, itemsSig: itemsSig, handlers: handlers, warns: warns,
        count: count, rowCreates: rowCreates,
        clear: function () { ops.length = 0; },
    };
}

function test_native_path_emits_item_ops() {
    var h = harness(nativeIR("native"), true);
    assertEq(h.count("set-list-template"), 1, "set-list-template emitido una vez");
    assertEq(h.count("set-list-items"), 1, "set-list-items emitido una vez");
    assertEq(h.rowCreates(), 0, "cero create-node por fila (host posee ventana)");
    var items = null;
    for (var i = 0; i < h.ops.length; i++) {
        if (h.ops[i].op === "set-list-items") items = h.ops[i].items;
    }
    assertEq(items.length, 5, "items iniciales = 5");
    assertEq(items[0].key, "k0", "item[0].key");
    assertEq(items[0].fields.label, "Item 0", "item[0].fields.label desenvuelto");
}

function test_auto_with_cap_takes_native() {
    var h = harness(nativeIR("auto"), true);
    assertEq(h.count("set-list-template"), 1, "auto+cap → path nativo");
    assertEq(h.rowCreates(), 0, "auto+cap → sin create-node de fila");
}

function test_native_without_cap_falls_back() {
    var h = harness(nativeIR("native"), false);
    assertEq(h.count("set-list-template"), 0, "sin cap → sin ops nativas");
    assert(h.rowCreates() > 0, "sin cap → filas por create-node (path JS)");
    assert(h.warns.length === 1 && h.warns[0].indexOf("native") >= 0,
        "sin cap → warning explícito de fallback");
}

function test_factory_rows_fall_back() {
    var h = harness(factoryIR("native"), true);
    assertEq(h.count("set-list-template"), 0, "factory → sin ops nativas");
    assert(h.rowCreates() > 0, "factory → filas por create-node");
    assert(h.warns.length === 1 && h.warns[0].indexOf("factory") >= 0,
        "factory → warning menciona filas factory");
}

function test_splice_insert_remove() {
    var h = harness(nativeIR("native"), true);
    h.clear();
    var cur = h.itemsSig.value;
    h.itemsSig.value = cur.concat([{ id: "k5", label: "Item 5" }]);
    var sp = null;
    for (var i = 0; i < h.ops.length; i++) {
        if (h.ops[i].op === "list-splice") sp = h.ops[i];
    }
    assert(sp !== null, "push → list-splice");
    assertEq(sp.index, 5, "push → index 5");
    assertEq(sp.removeCount, 0, "push → removeCount 0");
    assertEq(sp.items[0].key, "k5", "push → item k5");

    h.clear();
    h.itemsSig.value = h.itemsSig.value.slice(1);
    sp = null;
    for (i = 0; i < h.ops.length; i++) {
        if (h.ops[i].op === "list-splice") sp = h.ops[i];
    }
    assert(sp !== null, "shift → list-splice");
    assertEq(sp.index, 0, "shift → index 0");
    assertEq(sp.removeCount, 1, "shift → removeCount 1");
}

function test_reorder_emits_moves() {
    var h = harness(nativeIR("native"), true);
    h.clear();
    var cur = h.itemsSig.value;
    h.itemsSig.value = [cur[2], cur[0], cur[1], cur[3], cur[4]];
    var keys = ["k0", "k1", "k2", "k3", "k4"];
    var sawMove = false;
    for (var i = 0; i < h.ops.length; i++) {
        var op = h.ops[i];
        if (op.op === "list-move") {
            sawMove = true;
            keys.splice(op.to, 0, keys.splice(op.from, 1)[0]);
        } else if (op.op === "list-splice") {
            var ins = [];
            if (op.items) for (var j = 0; j < op.items.length; j++) ins.push(op.items[j].key);
            keys.splice.apply(keys, [op.index, op.removeCount].concat(ins));
        }
    }
    assert(sawMove, "reordenar → al menos un list-move");
    assertEq(keys.join(","), "k2,k0,k1,k3,k4", "orden final del host correcto");
}

function test_field_signal_emits_update() {
    var like = signal("Item 0");
    var items = [
        { id: "k0", label: like },
        { id: "k1", label: "Item 1" },
    ];
    var h = harness(nativeIR("native"), true, items);
    var init = null;
    for (var i = 0; i < h.ops.length; i++) {
        if (h.ops[i].op === "set-list-items") init = h.ops[i];
    }
    assertEq(init.items[0].fields.label, "Item 0", "signal de campo desenvuelto en items");
    h.clear();
    like.value = "Item 0 ♥";
    var up = null;
    for (i = 0; i < h.ops.length; i++) {
        if (h.ops[i].op === "list-update") up = h.ops[i];
    }
    assert(up !== null, "signal de campo → list-update");
    assertEq(up.key, "k0", "list-update.key");
    assertEq(up.fields.label, "Item 0 ♥", "list-update.fields.label");
}

print("=== ADR-0054 — lista nativa (QuickJS/Hermes) ===");
print("");

test_native_path_emits_item_ops();
test_auto_with_cap_takes_native();
test_native_without_cap_falls_back();
test_factory_rows_fall_back();
test_splice_insert_remove();
test_reorder_emits_moves();
test_field_signal_emits_update();

for (var i = 0; i < results.length; i++) print(results[i]);
print("");
print("PARITY-END native-list passed=" + passed + " failed=" + failed);
if (failed > 0) {
    print("=== STATUS: FAIL ===");
    std.exit(1);
} else {
    print("=== STATUS: PASS ===");
}
