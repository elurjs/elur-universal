// repro-u01.js — regresión del "handler error: null" on-device (ADR-0059):
// lista nativa + items con campos signal (likes/on como feedstress) +
// appends de 500. DOM-free: corre en QuickJS-ng y Hermes.
var failed = 0;
var passed = 0;
function check(c, m) { if (!c) { failed++; print("FAIL: " + m); } else { passed++; print("ok: " + m); } }

var ROW = {
    type: "row",
    children: [
        { type: "text", text: { binding: { kind: "signal", signal: "label" }, initial: "" } },
        {
            type: "button", events: { press: { handler: "onRow" } },
            children: [{ type: "text", text: "Ver" }]
        },
    ],
};

function mk(i) {
    return {
        id: "k" + i,
        label: "Item " + i,
        likes: signal((i * 37) % 500),
        on: signal(i % 5 === 0),
    };
}
function itemKey(it) { return String(it.id); }

var doc = {
    irVersion: 10,
    root: {
        id: "root", type: "column",
        children: [{
            id: "vlist", type: "column",
            list: {
                items: { kind: "signal", signal: "items" },
                keyFn: "itemKey",
                renderItem: ROW,
                virtual: { rowHeight: 10 },
                materialization: "host",
            },
        }],
    },
    handlers: {},
};

var ops = [];
var items = signal([]);
for (var i = 0; i < 600; i++) items.peek().push(mk(i));

createReconciler({
    ir: doc,
    signals: { items: items },
    emit: function (op) { ops.push(op); },
    keyFns: { itemKey: itemKey },
    handlers: {},
    nativeList: true,
});

var setItems = 0, splices = 0;
for (i = 0; i < ops.length; i++) {
    if (ops[i].op === "set-list-items") setItems++;
    if (ops[i].op === "list-splice") splices++;
}
check(setItems === 1, "init: set-list-items x1");
print("init ops=" + ops.length + " splices=" + splices);

function append500(tag) {
    ops.length = 0;
    var base = items.value.length;
    var more = [];
    for (var i = 0; i < 500; i++) more.push(mk(base + i));
    var threw = "none";
    try {
        items.value = items.value.concat(more);
    } catch (e) {
        threw = (e === null) ? "NULL" : String(e && e.stack || e);
    }
    var sp = 0;
    for (i = 0; i < ops.length; i++) if (ops[i].op === "list-splice") sp++;
    print(tag + ": splices=" + sp + " threw=" + threw);
    return sp;
}

var s1 = append500("tap1");
var s2 = append500("tap2");
check(s1 === 500, "tap1 → 500 splices (got " + s1 + ")");
check(s2 === 500, "tap2 → 500 splices (got " + s2 + ")");

print("");
print("PARITY-END repro-u01 passed=" + passed + " failed=" + failed);
if (failed > 0) {
    print("=== STATUS: FAIL ===");
    std.exit(1);
} else {
    print("=== STATUS: PASS ===");
}
