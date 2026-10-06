// Parity: aplicador SSR (html-applicator) — DisplayOp → HTML semántico.
// DOM-free: corre en QuickJS-ng y Hermes V1 (mismo bundle elurSsr).

var createHtmlApplicator = globalThis.createHtmlApplicator;
var assert = globalThis.assert || function (cond, msg) {
    if (!cond) { throw new Error("assert: " + msg); }
};

var app = createHtmlApplicator();

// Secuencia representativa de un frame SSR (misma que emite
// renderUniversalBody): shell + columna con texto + botón + scroll list.
var ops = [
    { op: "create-node", id: 1, type: "shell" },
    { op: "update-props", id: 1, changedProps: { shell: { id: "main", kind: "tabs", tabs: [{ id: "a", label: "A" }] } } },
    { op: "insert-child", parentId: 0, childId: 1, index: 0 },
    { op: "create-node", id: 2, type: "column" },
    { op: "update-style", id: 2, style: { gap: 8, padding: 16 } },
    { op: "create-node", id: 3, type: "text" },
    { op: "update-props", id: 3, changedProps: { as: "h1" } },
    { op: "update-text", id: 3, value: "Tareas <y> & \"más\"" },
    { op: "insert-child", parentId: 2, childId: 3, index: 0 },
    { op: "create-node", id: 4, type: "button" },
    { op: "attach-event", id: 4, event: "press", handler: "h7" },
    { op: "create-node", id: 5, type: "text" },
    { op: "update-text", id: 5, value: "+" },
    { op: "insert-child", parentId: 4, childId: 5, index: 0 },
    { op: "insert-child", parentId: 2, childId: 4, index: 1 },
    { op: "insert-child", parentId: 1, childId: 2, index: 0 },
    { op: "create-node", id: 6, type: "scroll-view" },
    { op: "create-node", id: 7, type: "row" },
    { op: "create-node", id: 8, type: "text" },
    { op: "update-text", id: 8, value: "item" },
    { op: "insert-child", parentId: 7, childId: 8, index: 0 },
    { op: "insert-child", parentId: 6, childId: 7, index: 0 },
    { op: "insert-child", parentId: 2, childId: 6, index: 2 },
    // ADR-0129: content-visibility solo en filas de list — la row suelta
    // dentro del scroll-view NO lo lleva; la de la list sí.
    { op: "create-node", id: 9, type: "list" },
    { op: "create-node", id: 10, type: "row" },
    { op: "insert-child", parentId: 9, childId: 10, index: 0 },
    { op: "insert-child", parentId: 2, childId: 9, index: 3 },
    { op: "detach-event", id: 4, event: "hover" },   // no-op sin attach previo
    {
        op: "nav-replace", shellId: "main", fromId: "", toId: "entry-1",
        depth: 1, v: 1, stack: ["entry-1"]
    },
];

for (var i = 0; i < ops.length; i++) app.apply(ops[i]);

var html = app.serialize(1);

function mustContain(s, frag, label) {
    if (s.indexOf(frag) === -1) {
        throw new Error(label + " — falta: " + frag + "\nHTML: " + s);
    }
}

// Estructura y semántica
mustContain(html, 'data-elur-id="1"', "root shell id");
mustContain(html, 'data-elur-type="shell"', "shell type");
mustContain(html, 'data-elur-tabbar', "tabbar materializada");
mustContain(html, 'data-elur-tab="a"', "tab button");
mustContain(html, '>A<', "tab label");
mustContain(html, '<h1', "as → tag semántico");
mustContain(html, 'Tareas &lt;y&gt; &amp; &quot;más&quot;', "escape de texto");
mustContain(html, '<button', "button tag");
mustContain(html, 'data-elur-on-press="h7"', "marcador de evento");
mustContain(html, 'display:flex', "flex implícito column");
mustContain(html, 'gap:8px', "style kebab+px");
mustContain(html, 'padding:16px', "padding px");
mustContain(html, 'data-elur-scroll', "scroll-view marcado");
// ADR-0129: exactamente una ocurrencia, en la fila de la list (id=10);
// la row suelta del scroll-view (id=7) no la lleva.
var iRow = html.indexOf('data-elur-id="7"');
var iListRow = html.indexOf('data-elur-id="10"');
var iCv = html.indexOf('content-visibility:auto');
if (iCv === -1 || iCv < iListRow || iCv < iRow) {
    throw new Error("content-visibility solo en fila de list\nHTML: " + html);
}
if (html.indexOf('content-visibility', iCv + 1) !== -1) {
    throw new Error("content-visibility duplicado fuera de la list\nHTML: " + html);
}
mustContain(html, 'item', "item de lista serializado");
mustContain(html, 'flex-direction:row', "row direction");

// Orden de hijos respetado (text antes de button antes de scroll)
var iText = html.indexOf("<h1");
var iBtn = html.indexOf("<button data-elur-id=\"4\"");
var iScroll = html.indexOf('data-elur-scroll');
if (!(iText < iBtn && iBtn < iScroll)) {
    throw new Error("orden de hijos incorrecto: " + html);
}

// Re-render determinista: misma secuencia → mismo HTML (idempotencia SSR)
var app2 = createHtmlApplicator();
for (var j = 0; j < ops.length; j++) app2.apply(ops[j]);
if (app2.serialize(1) !== html) {
    throw new Error("serialización no determinista");
}

print("[parity] ssr-html OK (" + html.length + " bytes)");
// Los asserts de este archivo lanzan — llegar aquí = todos pasaron.
print("PARITY-END ssr-html passed=4 failed=0");
