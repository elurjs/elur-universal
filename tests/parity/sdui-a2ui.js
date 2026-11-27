// test-sdui-a2ui-quickjs.js
// QuickJS/Hermes parity: adaptador renderer A2UI v0.9 → envelope SDUI
// (ADR-0182 §P3b+) — stream de mensajes, Dynamic* → Expr, template
// ChildList → list{items,fields,renderItem}, emit + two-way binding.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSdui.js tests/parity/sdui-a2ui.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var CAT = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
var r = createA2uiRenderer();

// Stream: createSurface → updateComponents → updateDataModel ×2
var stream = [
    { version: "v0.9", createSurface: { surfaceId: "s1", catalogId: CAT } },
    {
        version: "v0.9",
        updateComponents: {
            surfaceId: "s1",
            components: [
                {
                    id: "root", component: "Column",
                    children: ["title", "name", "ok"],
                },
                {
                    id: "title", component: "Text", variant: "h2",
                    text: {
                        call: "formatString",
                        args: { value: "Hola ${/user/firstName}!" },
                    },
                },
                {
                    id: "name", component: "TextField",
                    label: "Nombre", value: { path: "/contact/name" },
                },
                {
                    id: "ok", component: "Button", child: "oklbl",
                    action: {
                        event: {
                            name: "submit",
                            context: { email: { path: "/contact/email" } },
                        },
                    },
                },
                { id: "oklbl", component: "Text", text: "Enviar" },
            ],
        },
    },
    {
        version: "v0.9",
        updateDataModel: { surfaceId: "s1", path: "/user", value: { firstName: "Ada" } },
    },
    {
        version: "v0.9",
        updateDataModel: {
            surfaceId: "s1", path: "/contact",
            value: { name: "Ada L.", email: "ada@x.io" },
        },
    },
];

var diags = [];
stream.forEach(function (m) { diags = diags.concat(r.apply(m)); });
assert(diags.every(function (d) { return d.severity !== "error"; }),
    "stream completo sin errores");
assert(r.surfaces().length === 1, "superficie registrada");

var env = r.envelope("s1");
assert(env !== null, "envelope materializado");
assert(env.signals["contact.name"] === "Ada L.",
    "hoja del data model → signal plana");
assert(env.signals["contact"].email === "ada@x.io",
    "prefijo objeto materializado como signal");

// validación estricta del envelope traducido
var v = validateEnvelope(env);
var errs = v.diagnostics.filter(function (d) { return d.severity === "error"; });
assert(errs.length === 0,
    "envelope traducido pasa validación estricta: " + JSON.stringify(errs));

// mount + emit + two-way
var emitted = [];
var m = mountEnvelope(env, {
    actions: a2uiActions({ onAction: function (a) { emitted.push(a); } }),
    warn: function () { },
});
assert(m.signals["contact.name"].value === "Ada L.",
    "mount materializa signals del model");

var fns = [];
for (var k in m.handlers) fns.push(m.handlers[k]);
Promise.all(fns.map(function (fn) { return fn({}); })).then(function () {
    assert(emitted.length === 1 &&
        emitted[0].name === "submit" &&
        emitted[0].surface === "s1" &&
        emitted[0].email === "ada@x.io",
        "press → emit a2ui.action con contexto resuelto: " +
        JSON.stringify(emitted));

    // two-way binding: el handler `input` recibe el EventEnvelope
    // completo — el payload va bajo `data` (src/events.ts).
    var inputHandler = null;
    (function dfs(n) {
        if (!n || typeof n !== "object") return;
        if (n.events && n.events.input && n.events.input.handler) {
            inputHandler = n.events.input.handler;
        }
        (n.children || []).forEach(dfs);
    })(m.document.root);
    assert(inputHandler !== null, "TextField lleva handler input");
    m.handlers[inputHandler]({
        v: 5, event: "input", origin: "user", ts: 0,
        data: { text: "Ada Lovelace" },
    });
    assert(m.signals["contact.name"].value === "Ada Lovelace",
        "input EventEnvelope → set signal vía event.data.text");

    // ChildList template → list nativo
    var r2 = createA2uiRenderer();
    r2.apply({ version: "v0.9", createSurface: { surfaceId: "l", catalogId: CAT } });
    r2.apply({
        version: "v0.9",
        updateComponents: {
            surfaceId: "l",
            components: [
                {
                    id: "root", component: "List",
                    children: { path: "/employees", componentId: "tpl" },
                },
                { id: "tpl", component: "Column", children: ["nm", "co"] },
                { id: "nm", component: "Text", text: { path: "name" } },
                { id: "co", component: "Text", text: { path: "/company" } },
            ],
        },
    });
    r2.apply({
        version: "v0.9",
        updateDataModel: {
            surfaceId: "l", path: "/",
            value: { company: "Acme", employees: [{ name: "A" }, { name: "B" }] },
        },
    });
    var env2 = r2.envelope("l");
    assert(env2.doc.root.type === "list", "List template → type list");
    assert(env2.doc.root.list.fields.indexOf("name") >= 0,
        "fields recoge paths relativos del template");
    var tpl = JSON.stringify(env2.doc.root.list.renderItem);
    assert(tpl.indexOf('"ref":"name"') >= 0 &&
        tpl.indexOf('"ref":"company"') >= 0,
        "template: relativo→campo, absoluto→signal");

    // ADR-0206 — catálogo: Tabs/Modal/ChoicePicker/Icon materializados.
    function findNode(n, pred) {
        if (n === null || typeof n !== "object") return null;
        if (pred(n)) return n;
        var ch = n.children || [];
        for (var i = 0; i < ch.length; i++) {
            var hit = findNode(ch[i], pred);
            if (hit) return hit;
        }
        return null;
    }

    var r3 = createA2uiRenderer();
    r3.apply({ version: "v0.9", createSurface: { surfaceId: "cat", catalogId: CAT } });
    r3.apply({
        version: "v0.9",
        updateComponents: {
            surfaceId: "cat",
            components: [
                { id: "root", component: "Column", children: ["tabs", "many", "ic"] },
                {
                    id: "tabs", component: "Tabs",
                    tabs: [
                        { title: "Uno", child: "p1" },
                        { title: "Dos", child: "p2" },
                    ],
                },
                { id: "p1", component: "Text", text: "Panel A" },
                { id: "p2", component: "Text", text: "Panel B" },
                {
                    id: "many", component: "ChoicePicker",
                    variant: "multipleSelection", label: "Extras",
                    options: [
                        { label: "Uno", value: "a" },
                        { label: "Dos", value: "b" },
                        { label: "Tres", value: "c" },
                    ],
                    value: { path: "/tags" },
                },
                { id: "ic", component: "Icon", name: "search" },
            ],
        },
    });
    r3.apply({
        version: "v0.9",
        updateDataModel: { surfaceId: "cat", path: "/tags", value: ["a"] },
    });
    var env3 = r3.envelope("cat");
    assert(env3 !== null, "catálogo: envelope materializado");
    assert(JSON.stringify(env3.doc).indexOf("no soportado") < 0,
        "catálogo: sin fallback [no soportado]");
    var v3 = validateEnvelope(env3);
    assert(v3.diagnostics.filter(function (d) { return d.severity === "error"; }).length === 0,
        "catálogo: envelope válido (Tabs/ChoicePicker/Icon)");
    var m3 = mountEnvelope(env3, { warn: function () { } });

    var tabDos = findNode(m3.document.root, function (n) {
        return n.props && n.props.role === "tab" && n.props.label === "Dos";
    });
    assert(tabDos !== null, "Tabs: pestaña Dos presente");
    m3.handlers[tabDos.events.press.handler]();
    assert(m3.signals["__a2ui_tab_tabs"].value === 1,
        "Tabs: press escribe el estado local");

    var optTres = findNode(m3.document.root, function (n) {
        return n.props && n.props.role === "checkbox" && n.props.label === "Tres";
    });
    assert(optTres !== null, "ChoicePicker: opción Tres presente");
    m3.handlers[optTres.events.press.handler]();
    assert(JSON.stringify(m3.signals["tags"].value) === '["a","c"]',
        "ChoicePicker múltiple: arrayConcat/includes → [a,c]");

    assert(JSON.stringify(env3.doc).indexOf("\ud83d\udd0d") >= 0 ||
        JSON.stringify(env3.doc).indexOf("🔍") >= 0,
        "Icon: glifo search materializado");

    // ADR-0207 — superficie viva: updateDataModel no remonta; action
    // con sendDataModel adjunta el model sincronizado.
    var liveActions = [];
    var live = createA2uiSurface("live", {
        mount: function () { },
        actions: a2uiActions({
            onAction: function (a) { liveActions.push(a); },
        }),
        warn: function () { },
    });
    live.apply({
        version: "v0.9",
        createSurface: {
            surfaceId: "live", catalogId: CAT, sendDataModel: true,
        },
    });
    live.apply({
        version: "v0.9",
        updateComponents: {
            surfaceId: "live",
            components: [
                { id: "root", component: "Column", children: ["tf", "btn"] },
                {
                    id: "tf", component: "TextField",
                    label: "Nombre", value: { path: "/form/name" },
                },
                {
                    id: "btn", component: "Button", child: "lbl",
                    action: { event: { name: "submit" } },
                },
                { id: "lbl", component: "Text", text: "Enviar" },
            ],
        },
    });
    live.apply({
        version: "v0.9",
        updateDataModel: {
            surfaceId: "live", path: "/form", value: { name: "Ada" },
        },
    });
    var lm = live.mounted();
    assert(lm !== null, "live: superficie montada");
    var before = lm;
    live.apply({
        version: "v0.9",
        updateDataModel: {
            surfaceId: "live", path: "/form/name", value: "Grace",
        },
    });
    assert(live.mounted() === before,
        "live: updateDataModel no remonta el árbol");
    assert(lm.signals["form.name"].value === "Grace",
        "live: signal parcheada O(1)");

    var liveBtn = findNode(lm.document.root, function (n) {
        return n.type === "button";
    });
    lm.signals["form.name"].value = "Grace";
    lm.handlers[liveBtn.events.press.handler]({});
    assert(liveActions.length === 1 &&
        liveActions[0].dataModel &&
        liveActions[0].dataModel.form.name === "Grace",
        "live: sendDataModel adjunta el model: " +
        JSON.stringify(liveActions));

    // ADR-0208 — checks de validación → invalid + mensaje.
    var r4 = createA2uiRenderer();
    r4.apply({ version: "v0.9", createSurface: { surfaceId: "checks", catalogId: CAT } });
    r4.apply({
        version: "v0.9",
        updateComponents: {
            surfaceId: "checks",
            components: [
                { id: "root", component: "Column", children: ["email"] },
                {
                    id: "email", component: "TextField",
                    label: "Correo", value: { path: "/form/email" },
                    checks: [
                        {
                            call: "required",
                            args: { value: { path: "/form/email" } },
                            message: "Obligatorio",
                        },
                        {
                            call: "email",
                            args: { value: { path: "/form/email" } },
                            message: "Email inválido",
                        },
                    ],
                },
            ],
        },
    });
    var env4 = r4.envelope("checks");
    var v4 = validateEnvelope(env4);
    assert(v4.diagnostics.filter(function (d) { return d.severity === "error"; }).length === 0,
        "checks: envelope válido");
    assert(r4.envelopeDiagnostics("checks").filter(function (d) {
        return d.rule === "sdui.a2ui.func";
    }).length === 0, "checks: required/email sin fallback de función");
    var m4 = mountEnvelope(env4, { warn: function () { } });
    var field4 = findNode(env4.doc.root, function (n) {
        return n.type === "text-input";
    });
    assert(field4 !== null && field4.props.invalid &&
        field4.props.invalid.expr, "checks: invalid en el field");
    var read4 = function (name) {
        return m4.signals[name] ? m4.signals[name].value : null;
    };
    m4.signals["form.email"].value = "ada@example.com";
    assert(evalExpr(field4.props.invalid.expr, read4) === false,
        "checks: email válido → invalid false");
    m4.signals["form.email"].value = "no-es-email";
    assert(evalExpr(field4.props.invalid.expr, read4) === true,
        "checks: email inválido → invalid true");

    // ADR-0211 — formato A2UI (fallback determinista sin i18n).
    var r5 = createA2uiRenderer();
    r5.apply({ version: "v0.9", createSurface: { surfaceId: "fmt", catalogId: CAT } });
    r5.apply({
        version: "v0.9",
        updateComponents: {
            surfaceId: "fmt",
            components: [
                { id: "root", component: "Column", children: ["n", "p"] },
                {
                    id: "n", component: "Text",
                    text: {
                        call: "formatNumber",
                        args: { value: { path: "/n" }, decimals: 1 },
                    },
                },
                {
                    id: "p", component: "Text",
                    text: {
                        call: "pluralize",
                        args: {
                            value: { path: "/count" },
                            one: "un elemento",
                            other: "elementos",
                        },
                    },
                },
            ],
        },
    });
    r5.apply({
        version: "v0.9",
        updateDataModel: {
            surfaceId: "fmt", path: "/", value: { n: 1234.5, count: 2 },
        },
    });
    var env5 = r5.envelope("fmt");
    assert(r5.envelopeDiagnostics("fmt").filter(function (d) {
        return d.rule === "sdui.a2ui.func";
    }).length === 0, "formato: sin fallback sdui.a2ui.func");
    var m5 = mountEnvelope(env5, { warn: function () { } });
    var read5 = function (name) {
        return m5.signals[name] ? m5.signals[name].value : null;
    };
    var nNode = findNode(env5.doc.root, function (n) { return n.id === "n"; });
    var pNode = findNode(env5.doc.root, function (n) { return n.id === "p"; });
    assert(nNode !== null && nNode.text && nNode.text.expr,
        "formato: nodo de número presente");
    assert(evalExpr(nNode.text.expr, read5) === "1,234.5",
        "formato: formatNumber fallback agrupa y decimaliza");
    var plural = evalExpr(pNode.text.expr, read5);
    assert(plural === "elementos",
        "formato: pluralize elige other: " + plural);

    // fail-loud
    var d = r.apply({
        version: "v0.9",
        updateDataModel: { surfaceId: "ghost", value: {} },
    });
    assert(d.some(function (x) { return x.rule === "sdui.a2ui.surface"; }),
        "update a superficie inexistente → diagnóstico");

    // Props desconocidas, action malformada y alturas táctiles ≥44pt
    var r6 = createA2uiRenderer();
    r6.apply({ version: "v0.9", createSurface: { surfaceId: "audit", catalogId: CAT } });
    r6.apply({
        version: "v0.9",
        updateComponents: {
            surfaceId: "audit",
            components: [
                { id: "root", component: "Column", gap: 8, children: ["btn", "sl", "tf", "cb"] },
                { id: "btn", component: "Button", child: "bt", style: { width: 10 }, action: { name: "bad" } },
                { id: "bt", component: "Text", text: "Tap" },
                { id: "sl", component: "Slider", label: "Nivel", value: { path: "/lvl" } },
                { id: "tf", component: "TextField", label: "Nota", value: { path: "/nt" } },
                { id: "cb", component: "CheckBox", label: "Ok", value: { path: "/ok" } },
            ],
        },
    });
    var env6 = r6.envelope("audit");
    var diags6 = r6.envelopeDiagnostics("audit");
    assert(diags6.some(function (x) { return x.rule === "sdui.a2ui.prop"; }),
        "prop desconocida A2UI → sdui.a2ui.prop");
    assert(diags6.some(function (x) { return x.rule === "sdui.a2ui.action"; }),
        "action sin event/functionCall → sdui.a2ui.action");
    var slNode = findNode(env6.doc.root, function (n) { return n.id === "sl"; });
    var tfNode = findNode(env6.doc.root, function (n) { return n.id === "tf"; });
    assert(slNode && slNode.style && slNode.style.minHeight >= 44,
        "Slider A2UI tiene minHeight >= 44");
    assert(tfNode && tfNode.style && tfNode.style.minHeight >= 44,
        "TextField A2UI tiene minHeight >= 44");

    var optDiag = validateExpr({ formatNumber: { value: 9.8, maximumFractionDigits: 1 } });
    assert(optDiag.some(function (x) { return x.rule === "sdui.expr.option"; }),
        "formatNumber con opción desconocida → sdui.expr.option");

    console.log("PARITY-END sdui-a2ui passed=" + passed + " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
});
