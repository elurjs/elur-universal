// tests/parity/virtual-list.js
// R5.4 / ADR-0033 — lista virtual: ventana [start,end) materializada,
// feed {y,vh} por binding o auto-wire al scroll-view ancestro,
// geometría por update-style. Espejo de
// tests/unit/test-virtual-list.test.ts corriendo el reconciler real
// (generated/elurReconciler.js) bajo QuickJS-ng y Hermes — DOM-free.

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
        rowCreates: function () {
            var n = 0;
            for (var i = 0; i < ops.length; i++) {
                if (ops[i].op === "create-node" && ops[i].type === "row") n++;
            }
            return n;
        },
    };
}

var ROW_H = 10;
var OVERSCAN = 2;
var N = 100;

function makeItems(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push({ id: "k" + i, label: "Item " + i });
    return out;
}

function itemKey(item) { return String(item.id); }

function virtIR(withBinding) {
    return {
        irVersion: 10,
        root: {
            id: "root",
            type: "column",
            children: [
                {
                    id: "scroller",
                    type: "scroll-view",
                    children: [
                        {
                            id: "vlist",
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
                                poolSize: 20,
                                virtual: withBinding
                                    ? { rowHeight: ROW_H, overscan: OVERSCAN, scroll: { kind: "signal", signal: "feed" } }
                                    : { rowHeight: ROW_H, overscan: OVERSCAN },
                            },
                        },
                    ],
                },
            ],
        },
        handlers: {},
    };
}

function findAttachScroll(ops) {
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "attach-event" && ops[i].event === "scroll") return ops[i];
    }
    return null;
}

function topsEmitted(ops) {
    var out = [];
    for (var i = 0; i < ops.length; i++) {
        var op = ops[i];
        if (op.op === "update-style" && op.style && typeof op.style.top === "number") {
            out.push(op.style.top);
        }
    }
    return out.sort(function (a, b) { return a - b; });
}

function test_window_math() {
    var w = virtualWindow(100, 0, 0, 10, 2);
    assertEq(w.start, 0, "vh=0 → start 0");
    assertEq(w.end, 2, "vh=0 → end = overscan");
    w = virtualWindow(100, 200, 30, 10, 2);
    assertEq(w.start, 18, "y=200 vh=30 → start 18");
    assertEq(w.end, 25, "y=200 vh=30 → end 25");
    w = virtualWindow(0, 50, 30, 10, 2);
    assertEq(w.start, 0, "lista vacía → start clamp 0");
    assertEq(w.end, 0, "lista vacía → end 0");
}

function test_autowire_bounded_initial() {
    var items = signal(makeItems(N));
    var batcher = createBatcher();
    var handlers = {};
    createReconciler({
        ir: virtIR(false), signals: { items: items },
        emit: batcher.emit, keyFns: { itemKey: itemKey }, handlers: handlers,
    });
    assertEq(batcher.rowCreates(), OVERSCAN, "vh=0 → solo overscan filas materializadas");
    var attach = findAttachScroll(batcher.ops);
    assert(attach !== null, "attach-event scroll emitido sobre el scroller");
    assert(handlers[attach.handler] !== undefined, "handler __elur_vscroll registrado");
    var hFound = false;
    for (var i = 0; i < batcher.ops.length; i++) {
        var op = batcher.ops[i];
        if (op.op === "update-style" && op.style && op.style.height === N * ROW_H) hFound = true;
    }
    assert(hFound, "height del contenedor = N*rowH");
}

function test_scroll_shifts_window() {
    var items = signal(makeItems(N));
    var batcher = createBatcher();
    var handlers = {};
    createReconciler({
        ir: virtIR(false), signals: { items: items },
        emit: batcher.emit, keyFns: { itemKey: itemKey }, handlers: handlers,
    });
    var h = handlers[findAttachScroll(batcher.ops).handler];
    batcher.clear();
    h({ y: 200, vh: 30 });
    assertEq(batcher.count("remove-child"), 2, "scroll a 200 → 2 filas salen");
    // 5 creates + 2 rebinding sobre el pool (ADR-0033 pool estructural:
    // las 2 filas aparcadas se reciclan en vez de recrearse).
    assertEq(batcher.rowCreates(), 5, "scroll a 200 → 5 filas nuevas + 2 recicladas");
    var tops = topsEmitted(batcher.ops);
    assertEq(tops[0], 180, "top mínimo = 18*rowH");
    assertEq(tops[tops.length - 1], 240, "top máximo = 24*rowH");
}

function test_pool_reattach_on_scroll_back() {
    var items = signal(makeItems(N));
    var batcher = createBatcher();
    var handlers = {};
    createReconciler({
        ir: virtIR(false), signals: { items: items },
        emit: batcher.emit, keyFns: { itemKey: itemKey }, handlers: handlers,
    });
    var h = handlers[findAttachScroll(batcher.ops).handler];
    h({ y: 200, vh: 30 });
    batcher.clear();
    h({ y: 0, vh: 30 });
    // Pool estructural: k2..k4 se RECICLAN sobre filas aparcadas — cero
    // create-node, un solo insert-child por raíz de fila (sin hijos).
    assertEq(batcher.rowCreates(), 0, "vuelta: k2..k4 reciclan, 0 creates");
    assertEq(batcher.count("remove-child"), 7, "vuelta: k18..k24 salen");
    assertEq(batcher.count("insert-child"), 5, "vuelta: 2 reattach + 3 rebind");
}

function test_explicit_binding_no_autowire() {
    var items = signal(makeItems(N));
    var feed = signal({ y: 0, vh: 0 });
    var batcher = createBatcher();
    var handlers = {};
    createReconciler({
        ir: virtIR(true), signals: { items: items, feed: feed },
        emit: batcher.emit, keyFns: { itemKey: itemKey }, handlers: handlers,
    });
    assert(findAttachScroll(batcher.ops) === null, "binding explícito → sin auto-wire");
    batcher.clear();
    feed.value = { y: 500, vh: 30 };
    var tops = topsEmitted(batcher.ops);
    assertEq(tops[0], 480, "binding: top mínimo = 48*rowH");
    assertEq(tops[tops.length - 1], 540, "binding: top máximo = 54*rowH");
}

// ADR-0057 (U03) — reset-node + firma de reciclaje por keys aplicadas.

function test_reset_node_on_rebind() {
    var items = signal(makeItems(N));
    var batcher = createBatcher();
    var handlers = {};
    createReconciler({
        ir: virtIR(false), signals: { items: items },
        emit: batcher.emit, keyFns: { itemKey: itemKey }, handlers: handlers,
    });
    var h = handlers[findAttachScroll(batcher.ops).handler];
    batcher.clear();
    h({ y: 200, vh: 30 });
    // 2 filas aparcadas se reciclan (same-shape) — cada rebind emite
    // reset-node por cada nodo del subárbol (row + text = 2).
    assertEq(batcher.count("reset-node"), 4, "rebind: 2 filas × 2 nodos = 4 reset-node");
    // El reset llega ANTES que cualquier update del item nuevo.
    var firstReset = -1;
    var firstUpdate = -1;
    for (var i = 0; i < batcher.ops.length; i++) {
        var op = batcher.ops[i];
        if (firstReset < 0 && op.op === "reset-node") firstReset = i;
        if (firstUpdate < 0 && op.op === "update-text") firstUpdate = i;
    }
    assert(firstReset >= 0 && firstReset < firstUpdate,
        "reset-node precede a los updates del rebind");
}

function factoryRowIR() {
    var doc = virtIR(true);
    doc.root.children[0].children[0].list.renderItem = "f1";
    return doc;
}

function test_pool_probe_shape_keys() {
    // Probe U03: items i<10 renderizan row con bg+press; el resto plano.
    // El salto aparca filas "hot" y los items nuevos piden forma "cold"
    // — keys aplicadas distintas → destroy + create, cero reciclaje.
    var items = [];
    for (var i = 0; i < N; i++) items.push({ id: "k" + i, label: "Item " + i, hot: i < 10 });
    var itemsSig = signal(items);
    var feed = signal({ y: 0, vh: 0 });
    var batcher = createBatcher();
    createReconciler({
        ir: factoryRowIR(),
        signals: { items: itemsSig, feed: feed },
        emit: batcher.emit,
        keyFns: { itemKey: itemKey },
        handlers: {},
        factories: {
            f1: function (it) {
                var row = it.hot
                    ? {
                        type: "row", style: { backgroundColor: "red" }, events: { press: "p1" },
                        children: [{ type: "text", text: { binding: { kind: "signal", signal: "label" }, initial: "" } }]
                    }
                    : {
                        type: "row",
                        children: [{ type: "text", text: { binding: { kind: "signal", signal: "label" }, initial: "" } }]
                    };
                return {
                    document: { irVersion: 10, root: row, handlers: {} },
                    signals: { label: signal(it.label) },
                    handlers: { p1: function () { } },
                };
            },
        },
    });
    batcher.clear();
    feed.value = { y: 400, vh: 30 };
    assertEq(batcher.count("reset-node"), 0, "probe A→B: keys distintas → 0 reset-node (sin rebind)");
    assert(batcher.rowCreates() > 0, "probe A→B: filas nuevas creadas de cero");
    assert(batcher.count("delete-node") > 0, "probe A→B: filas aparcadas incompatibles destruidas");
}

function colorIR() {
    var doc = virtIR(true);
    doc.root.children[0].children[0].list.renderItem = {
        type: "row",
        children: [{
            type: "text",
            style: { color: { kind: "signal", signal: "color" } },
            text: { binding: { kind: "signal", signal: "label" }, initial: "" },
        }],
    };
    return doc;
}

function test_pool_field_absent() {
    // El campo `color` existe en los items iniciales pero no en los del
    // rango destino → keys efectivas distintas → no reciclar.
    var items = [];
    for (var i = 0; i < N; i++) {
        var it = { id: "k" + i, label: "Item " + i };
        if (i < 10) it.color = "red";
        items.push(it);
    }
    var itemsSig = signal(items);
    var feed = signal({ y: 0, vh: 0 });
    var batcher = createBatcher();
    createReconciler({
        ir: colorIR(),
        signals: { items: itemsSig, feed: feed },
        emit: batcher.emit,
        keyFns: { itemKey: itemKey },
        handlers: {},
    });
    batcher.clear();
    feed.value = { y: 400, vh: 30 };
    assertEq(batcher.count("reset-node"), 0, "campo ausente → 0 reset-node");
    assert(batcher.rowCreates() > 0, "campo ausente → filas nuevas creadas");
}

print("=== R5.4 — lista virtual ADR-0033 (QuickJS/Hermes) ===");
print("");

test_window_math();
test_autowire_bounded_initial();
test_scroll_shifts_window();
test_pool_reattach_on_scroll_back();
test_explicit_binding_no_autowire();
test_reset_node_on_rebind();
test_pool_probe_shape_keys();
test_pool_field_absent();

for (var i = 0; i < results.length; i++) print(results[i]);
print("");
print("PARITY-END virtual-list passed=" + passed + " failed=" + failed);
if (failed > 0) {
    print("=== STATUS: FAIL ===");
    std.exit(1);
} else {
    print("=== STATUS: PASS ===");
}
