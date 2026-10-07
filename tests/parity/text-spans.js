// Parity: `spans` (ADR-0147) — validación DOM-free en el reconciler y
// serialización SSR del árbol de rangos (spanTree). Mismo contrato en
// QuickJS-ng y Hermes V1.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSsr.js tests/parity/text-spans.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var warns = [];
var origWarn = console.warn;
console.warn = function (m) { warns.push(m); };

function lastPropsOp(ops) {
    var out = null;
    for (var i = 0; i < ops.length; i++) {
        if (ops[i].op === "update-props") out = ops[i];
    }
    return out;
}

// `spans` como única prop descartada → la op ni siquiera se emite
// (bucket vacío). La aserción cubre ambas formas de "no viajó".
function spansDropped(ops) {
    var p = lastPropsOp(ops);
    return p === null || p.changedProps.spans === undefined;
}

function mount(spansProp, ops) {
    createReconciler({
        strictProps: true,
        ir: {
            irVersion: 10,
            root: {
                id: "t", type: "text",
                props: spansProp === undefined ? {} : { spans: spansProp },
            },
            handlers: {},
        },
        signals: {},
        emit: function (op) { ops.push(op); },
    });
}

try {
    // --- acepta rangos válidos y los normaliza (orden start asc, end desc) ---
    var ops = [];
    mount([
        { start: 8, end: 12, style: { color: "#06c" }, href: "/x" },
        { start: 0, end: 5, style: { fontWeight: "bold" } },
        { start: 1, end: 3, style: { fontStyle: "italic" } },
    ], ops);
    var p = lastPropsOp(ops);
    assert(p !== null, "update-props emitido");
    var sp = p.changedProps.spans;
    assert(Array.isArray(sp) && sp.length === 3, "spans viaja por update-props");
    assert(sp[0].start === 0 && sp[1].start === 1 && sp[2].start === 8,
        "orden normalizado por start");
    assert(sp[1].start >= sp[0].start && sp[1].end <= sp[0].end,
        "anidación conservada tras ordenar");
    assert(sp[2].href === "/x", "href conservado");

    // --- rechaza: solape parcial ---
    warns = [];
    ops = [];
    mount([
        { start: 0, end: 5, style: { fontWeight: "bold" } },
        { start: 3, end: 9, style: { fontStyle: "italic" } },
    ], ops);
    assert(spansDropped(ops), "solape parcial descartado");
    assert(warns.some(function (w) { return w.indexOf("spans") >= 0; }),
        "warn por solape parcial");

    // --- rechaza: rango degenerado / fuera de forma ---
    warns = [];
    ops = [];
    mount([{ start: 4, end: 2 }], ops);
    assert(spansDropped(ops), "end<=start descartado");
    ops = [];
    mount("bold", ops);
    assert(spansDropped(ops), "no-array descartado");

    // --- rechaza: clave de estilo fuera del subset ---
    warns = [];
    ops = [];
    mount([{ start: 0, end: 3, style: { position: "absolute" } }], ops);
    assert(spansDropped(ops), "style fuera de TEXT_SPAN_STYLE_KEYS descartado");

    // --- rechaza: href no string ---
    warns = [];
    ops = [];
    mount([{ start: 0, end: 3, href: 42 }], ops);
    assert(spansDropped(ops), "href no-string descartado");

    // --- retirada explícita: null y [] emiten spans:null ---
    ops = [];
    mount(null, ops);
    assert(lastPropsOp(ops).changedProps.spans === null,
        "null retira la prop");
    ops = [];
    mount([], ops);
    assert(lastPropsOp(ops).changedProps.spans === null,
        "[] retira la prop");

    // --- SSR: spanTree → <span>/<a> anidados, escape conservado ---
    var app = createHtmlApplicator();
    var sops = [
        { op: "create-node", id: 1, type: "column" },
        { op: "create-node", id: 2, type: "text" },
        { op: "update-text", id: 2, value: "Alta pleamar <hoy>" },
        {
            op: "update-props", id: 2, changedProps: {
                spans: [
                    { start: 0, end: 12, style: { fontWeight: "bold" } },
                    { start: 5, end: 12, style: { color: "#06c" }, href: "/puerto" },
                ],
            },
        },
        { op: "insert-child", parentId: 1, childId: 2, index: 0 },
    ];
    for (var i = 0; i < sops.length; i++) app.apply(sops[i]);
    var html = app.serialize(1);
    assert(html.indexOf('<span style="font-weight:bold">') !== -1,
        "span de estilo serializado");
    assert(html.indexOf('<a href="/puerto" data-elur-href="" style="color:#06c">') !== -1,
        "link inline serializado");
    assert(html.indexOf('font-weight:bold">Alta <a') !== -1,
        "texto intercalado dentro del span padre");
    assert(html.indexOf("pleamar</a></span> &lt;hoy&gt;") !== -1,
        "escape tras el rango anidado");

    // --- SSR: spans inválidos en update-props se descartan, no rompen ---
    var app2 = createHtmlApplicator();
    app2.apply({ op: "create-node", id: 1, type: "text" });
    app2.apply({ op: "update-text", id: 1, value: "plano" });
    app2.apply({ op: "update-props", id: 1, changedProps: { spans: [{ start: 0, end: 2, href: 9 }] } });
    var html2 = app2.serialize(1);
    assert(html2.indexOf("plano") !== -1 && html2.indexOf("<a ") === -1,
        "spans inválidos no materializan markup");
} finally {
    console.warn = origWarn;
}

console.log("text-spans parity: " + passed + " passed, " + failed + " failed");
print("PARITY-END text-spans passed=" + passed + " failed=" + failed);
if (failed > 0) { throw new Error("FAILED"); }
