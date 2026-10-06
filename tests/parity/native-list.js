// tests/parity/native-list.js
// ADR-0054/0056 — lista nativa: `list.materialization:"host"`/`"auto"` +
// cap "native-list" + filas template + superficie views → ops a nivel
// ITEM (set-list-template/set-list-items/list-splice/list-update/
// list-move); `renderPolicy` es el eje de superficie (views/Skia), no el
// de la ventana. Sin cap, con factory o materialization:"js" → fallback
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

function nativeIR(policy, materialization) {
    return {
        irVersion: 10,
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
                        materialization: materialization,
                    },
                },
            ],
        },
        handlers: {},
    };
}

function factoryIR(policy, materialization) {
    var doc = nativeIR(policy, materialization);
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
                        document: { irVersion: 10, root: ROW, handlers: {} },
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

function test_host_without_cap_falls_back() {
    var h = harness(nativeIR(undefined, "host"), false);
    assertEq(h.count("set-list-template"), 0, "sin cap → sin ops nativas");
    assert(h.rowCreates() > 0, "sin cap → filas por create-node (path JS)");
    assert(h.warns.length === 1 && h.warns[0].indexOf("native-list") >= 0,
        "sin cap → warning explícito de fallback");
}

function test_factory_rows_fall_back() {
    var h = harness(factoryIR(undefined, "host"), true);
    assertEq(h.count("set-list-template"), 0, "factory → sin ops nativas");
    assert(h.rowCreates() > 0, "factory → filas por create-node");
    assert(h.warns.length === 1 && h.warns[0].indexOf("template") >= 0,
        "factory → warning menciona filas template");
}

// ADR-0056 — los ejes son ortogonales: la superficie no elige la ventana.
function test_axes_are_orthogonal() {
    var h = harness(nativeIR("native", "js"), true);
    assertEq(h.count("set-list-template"), 0,
        "native+js → ventana JS pese a la cap (superficie views)");
    assert(h.rowCreates() > 0, "native+js → filas por create-node");
    assertEq(h.warns.length, 0, "native+js → combinación válida, sin warning");

    var h2 = harness(nativeIR("custom", "host"), true);
    assertEq(h2.count("set-list-template"), 0,
        "custom+host → sin ops nativas (cap canvas-list ausente)");
    assert(h2.warns.length === 2, "custom+host → warnings host y Skia");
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

// U02 — replay del wire contract: cada list-splice/list-move debe ser
// válida sobre el estado previo del modelo y el orden final exacto.
// Mismo corpus en vitest; aquí certifica el treap en qjs/hermes.
function replayCheck(ops, model, tag) {
    for (var i = 0; i < ops.length; i++) {
        var op = ops[i];
        if (op.op === "list-splice") {
            assert(op.index >= 0 && op.index + op.removeCount <= model.length,
                tag + ": splice index=" + op.index + " remove=" + op.removeCount +
                " válido sobre len=" + model.length);
            var ins = [];
            if (op.items) for (var j = 0; j < op.items.length; j++) ins.push(op.items[j].key);
            model.splice.apply(model, [op.index, op.removeCount].concat(ins));
        } else if (op.op === "list-move") {
            assert(op.from >= 0 && op.from < model.length,
                tag + ": move from=" + op.from + " válido sobre len=" + model.length);
            var k = model.splice(op.from, 1)[0];
            assert(op.to >= 0 && op.to <= model.length,
                tag + ": move to=" + op.to + " válido sobre len=" + model.length);
            model.splice(op.to, 0, k);
        }
    }
    return model;
}

// U05 / ADR-0060 — patch preciso por campo: solo campos ligados por la
// plantilla, solo campos cambiados, removals explícitos, cero
// re-extracción de keys por un cambio local.
var ROW2 = {
    type: "row",
    children: [
        { type: "text", text: { binding: { kind: "signal", signal: "label" }, initial: "" } },
        {
            type: "text",
            text: {
                binding: {
                    kind: "template",
                    parts: ["♥ ", ""],
                    expressions: [{ signal: "likes" }],
                },
                initial: "",
            },
        },
        { type: "image", props: { src: { kind: "signal", signal: "img" } } },
    ],
};
function doc2() {
    return {
        irVersion: 10,
        root: {
            id: "root", type: "column",
            children: [{
                id: "vlist", type: "column",
                list: {
                    items: { kind: "signal", signal: "items" },
                    keyFn: "itemKey", renderItem: ROW2,
                    virtual: { rowHeight: 10 }, materialization: "host",
                },
            }],
        },
        handlers: {},
    };
}
function lastUpdate(ops) {
    var up = null, n = 0;
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "list-update") { up = ops[i]; n++; }
    }
    return { op: up, count: n };
}

function test_u05_patch_only_changed_field() {
    var likes = signal(0);
    var h = harness(doc2(), true,
        [{ id: "k0", label: "A", likes: likes, img: "a.png" }]);
    h.clear();
    likes.value = 5;
    var r = lastUpdate(h.ops);
    assertEq(r.count, 1, "U05: un like → un solo list-update");
    assertEq(r.op.key, "k0", "U05: patch.key");
    var ks = [];
    for (var k in r.op.fields) ks.push(k);
    assertEq(ks.join(","), "likes", "U05: patch solo lleva likes (img intacta no viaja)");
    assertEq(r.op.fields.likes, 5, "U05: patch.fields.likes=5");
}

function test_u05_batch_two_fields_one_patch() {
    var likes = signal(0);
    var img = signal("a.png");
    var h = harness(doc2(), true,
        [{ id: "k0", label: "A", likes: likes, img: img }]);
    h.clear();
    batch(function () { likes.value = 7; img.value = "b.png"; });
    var r = lastUpdate(h.ops);
    assertEq(r.count, 1, "U05: 2 campos en batch → UN list-update");
    assertEq(r.op.fields.likes, 7, "U05: patch.likes=7");
    assertEq(r.op.fields.img, "b.png", "U05: patch.img=b.png");
}

function test_u05_field_removal() {
    var h = harness(doc2(), true,
        [{ id: "k0", label: "A", likes: signal(1), img: "a.png" }]);
    h.clear();
    h.itemsSig.value = [{ id: "k0", label: "A", likes: signal(1) }];
    var r = lastUpdate(h.ops);
    assertEq(r.count, 1, "U05: refresh sin img → un list-update");
    assert(r.op.removed && r.op.removed.length === 1 && r.op.removed[0] === "img",
        "U05: removed=['img'] explícito");
    var ks = [];
    for (var k in r.op.fields) ks.push(k);
    assertEq(ks.length, 0, "U05: fields vacío en removal puro");
}

function test_u05_unbound_field_ignored() {
    var secret = signal("x");
    var h = harness(doc2(), true,
        [{ id: "k0", label: "A", likes: signal(1), secret: secret }]);
    var init = null;
    for (var i = 0; i < h.ops.length; i++) {
        if (h.ops[i].op === "set-list-items") init = h.ops[i];
    }
    assert(!("secret" in init.items[0].fields),
        "U05: campo no ligado no se serializa");
    h.clear();
    secret.value = "y";
    assertEq(lastUpdate(h.ops).count, 0,
        "U05: campo no ligado no se observa (cero list-update)");
}

function test_u05_no_key_reextraction() {
    var likes = signal(0);
    var ops = [];
    var itemsSig = signal([{ id: "k0", label: "A", likes: likes }]);
    var keyFnCalls = 0;
    createReconciler({
        ir: doc2(),
        signals: { items: itemsSig },
        emit: function (op) { ops.push(op); },
        keyFns: {
            itemKey: function (it) { keyFnCalls++; return String(it.id); },
        },
        handlers: {},
        nativeList: true,
    });
    // Refresh misma key, objeto nuevo → diff por peek, sin suscribir el
    // diff del array al signal de campo.
    itemsSig.value = [{ id: "k0", label: "A", likes: likes }];
    var afterRefresh = keyFnCalls;
    ops.length = 0;
    likes.value = 9;
    assertEq(keyFnCalls, afterRefresh,
        "U05: escritura de campo no re-extrae keys (diff no suscrito)");
    var r = lastUpdate(ops);
    assertEq(r.count, 1, "U05: el campo sigue emitiendo su patch");
    assertEq(r.op.fields.likes, 9, "U05: patch.fields.likes=9");
}

// U06 / ADR-0061 — elegibilidad de plantilla: fallback con motivo cuando
// el perfil de fila del host no puede expresar la plantilla.
function docTpl(tpl, materialization) {
    return {
        irVersion: 10,
        root: {
            id: "root", type: "column",
            children: [{
                id: "vlist", type: "column",
                list: {
                    items: { kind: "signal", signal: "items" },
                    keyFn: "itemKey", renderItem: tpl,
                    virtual: { rowHeight: 10 },
                    materialization: materialization || "host",
                },
            }],
        },
        handlers: {},
    };
}
function harnessSig(tpl, extraSignals, materialization) {
    var ops = [];
    var warns = [];
    var origWarn = (typeof console !== "undefined" && console.warn) || null;
    if (typeof console !== "undefined") {
        console.warn = function (m) { warns.push(m); };
    }
    try {
        var sigs = { items: signal([{ id: "k0", label: "A" }]) };
        if (extraSignals) for (var k in extraSignals) sigs[k] = extraSignals[k];
        createReconciler({
            ir: docTpl(tpl, materialization),
            signals: sigs,
            emit: function (op) { ops.push(op); },
            keyFns: { itemKey: itemKey },
            handlers: {},
            nativeList: true,
        });
    } finally {
        if (typeof console !== "undefined") console.warn = origWarn;
    }
    var templates = 0, rowCreates = 0;
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "set-list-template") templates++;
        if (ops[i].op === "create-node" && ops[i].type === "row") rowCreates++;
    }
    return { warns: warns, templates: templates, rowCreates: rowCreates };
}
function warnHas(warns, sub) {
    for (var i = 0; i < warns.length; i++) {
        if (warns[i].indexOf(sub) >= 0) return true;
    }
    return false;
}

function test_u06_env_binding_falls_back() {
    var tpl = {
        type: "row",
        children: [{
            type: "text",
            text: { binding: { kind: "signal", signal: "theme" }, initial: "" },
        }],
    };
    var r = harnessSig(tpl, { theme: signal("#fff") });
    assertEq(r.templates, 0, "U06: binding de entorno → sin path nativo");
    assert(r.rowCreates > 0, "U06: fallback JS produce filas");
    assert(warnHas(r.warns, "inelegible") && warnHas(r.warns, "theme"),
        "U06: warning con motivo (entorno 'theme')");
}

function test_u06_nested_list_ineligible() {
    var tpl = { type: "row", children: [{ type: "list", children: [] }] };
    var r = harnessSig(tpl);
    assertEq(r.templates, 0, "U06: lista anidada → sin path nativo");
    assert(warnHas(r.warns, "'list'"), "U06: motivo lista anidada");
}

function test_u06_text_input_ineligible() {
    var tpl = { type: "row", children: [{ type: "text-input" }] };
    var r = harnessSig(tpl);
    assertEq(r.templates, 0, "U06: text-input → sin path nativo");
    assert(warnHas(r.warns, "'text-input'"), "U06: motivo text-input");
}

function test_u06_unsupported_event_ineligible() {
    var tpl = { type: "text", text: "x", events: { input: { handler: "h" } } };
    var r = harnessSig(tpl);
    assertEq(r.templates, 0, "U06: evento input en text → inelegible");
    assert(warnHas(r.warns, "input"), "U06: motivo evento input");
}

function test_u06_unsupported_layout_ineligible() {
    var tpl = {
        type: "row",
        style: { position: "absolute", top: 0 },
        children: [{ type: "text", text: "x" }],
    };
    var r = harnessSig(tpl);
    assertEq(r.templates, 0, "U06: position:absolute → inelegible");
    assert(warnHas(r.warns, "position"), "U06: motivo layout position");
}

function test_u06_auto_ineligible_warns() {
    var r = harnessSig({ type: "canvas" }, null, "auto");
    assertEq(r.templates, 0, "U06: auto+inelegible → fallback JS");
    assert(warnHas(r.warns, "'canvas'"), "U06: auto con motivo, no silencioso");
}

function test_u06_eligible_no_warning() {
    var r = harnessSig(ROW);
    assertEq(r.templates, 1, "U06: plantilla elegible → path nativo");
    assertEq(r.warns.length, 0, "U06: elegible → cero warnings");
}

// U12 / ADR-0066 — perfil de layout declarado: %/auto en dimensiones es
// inelegible (fallback honesto); margin/padding/alignSelf entran al perfil.
function test_u12_percent_dim_ineligible() {
    var tpl = {
        type: "row",
        style: { width: "50%" },
        children: [{ type: "text", text: "x" }],
    };
    var r = harnessSig(tpl);
    assertEq(r.templates, 0, "U12: width '50%' → sin path nativo");
    assert(warnHas(r.warns, "width"), "U12: motivo dimensión no numérica");
}

function test_u12_margin_padding_alignSelf_eligible() {
    var tpl = {
        type: "row",
        style: { padding: 8, paddingLeft: 4, justifyContent: "space-between" },
        children: [{
            type: "text", text: "x",
            style: { margin: 2, marginTop: 6, alignSelf: "center" },
        }],
    };
    var r = harnessSig(tpl);
    assertEq(r.templates, 1, "U12: margin/padding/alignSelf → path nativo");
    assertEq(r.warns.length, 0, "U12: perfil declarado → cero warnings");
}

function test_u02_treap_corpus() {
    var h = harness(nativeIR("native"), true, makeItems(6));
    var model = ["k0", "k1", "k2", "k3", "k4", "k5"];
    function drive(target, tag) {
        h.clear();
        var byKey = {};
        for (var i = 0; i < h.itemsSig.value.length; i++) {
            byKey[h.itemsSig.value[i].id] = h.itemsSig.value[i];
        }
        var next = [];
        for (i = 0; i < target.length; i++) {
            next.push(byKey[target[i]] || { id: target[i], label: target[i] });
        }
        h.itemsSig.value = next;
        model = replayCheck(h.ops, model, tag);
        assertEq(model.join(","), target.join(","),
            tag + ": orden final exacto");
    }
    // Caso mínimo del audit: reverse completo.
    drive(["k5", "k4", "k3", "k2", "k1", "k0"], "reverse");
    // Rotaciones y mezclas deterministas.
    drive(["k2", "k0", "k1", "k3", "k4", "k5"], "rot-mid-front");
    drive(["k5", "k0", "k1", "k2", "k3", "k4"], "last-front");
    drive(["k1", "k2", "k3", "k4", "k5", "k0"], "rot-left");
    drive(["k0", "k2", "k4", "k1", "k3", "k5"], "interleave");
    drive(["k0", "k1", "k2", "k3", "k4", "k5"], "identidad");
    // Add/remove/move combinados (aceptación U02).
    drive(["k1", "k3", "k5", "n0", "k0", "n1"], "combo-mixto");
    drive(["n1", "n0", "k5", "k3", "k1", "k0"], "combo-reverse");
    drive(["k0"], "combo-shrink");
    drive(["k0", "n2", "n3", "k5", "k1"], "combo-regrowth");
    // Corpus aleatorio seeded — LCG sin Math.imul (ES5-safe).
    var s = 0x2f6e2b1;
    var base = ["k0", "k1", "k2", "k3", "k4", "k5"];
    for (var it = 0; it < 300; it++) {
        var p = base.slice();
        for (var j = p.length - 1; j > 0; j--) {
            s = (s * 1103515245 + 12345) % 2147483648;
            var k = Math.floor((s / 2147483648) * (j + 1));
            var tmp = p[j]; p[j] = p[k]; p[k] = tmp;
        }
        drive(p, "rand#" + it);
    }
}

print("=== ADR-0054 — lista nativa (QuickJS/Hermes) ===");
print("");

test_native_path_emits_item_ops();
test_auto_with_cap_takes_native();
test_host_without_cap_falls_back();
test_factory_rows_fall_back();
test_axes_are_orthogonal();
test_splice_insert_remove();
test_reorder_emits_moves();
test_field_signal_emits_update();
test_u05_patch_only_changed_field();
test_u05_batch_two_fields_one_patch();
test_u05_field_removal();
test_u05_unbound_field_ignored();
test_u05_no_key_reextraction();
test_u06_env_binding_falls_back();
test_u06_nested_list_ineligible();
test_u06_text_input_ineligible();
test_u06_unsupported_event_ineligible();
test_u06_unsupported_layout_ineligible();
test_u06_auto_ineligible_warns();
test_u06_eligible_no_warning();
test_u12_percent_dim_ineligible();
test_u12_margin_padding_alignSelf_eligible();
test_u02_treap_corpus();

for (var i = 0; i < results.length; i++) print(results[i]);
print("");
print("PARITY-END native-list passed=" + passed + " failed=" + failed);
if (failed > 0) {
    print("=== STATUS: FAIL ===");
    std.exit(1);
} else {
    print("=== STATUS: PASS ===");
}
