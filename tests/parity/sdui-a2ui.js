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

    // fail-loud
    var d = r.apply({
        version: "v0.9",
        updateDataModel: { surfaceId: "ghost", value: {} },
    });
    assert(d.some(function (x) { return x.rule === "sdui.a2ui.surface"; }),
        "update a superficie inexistente → diagnóstico");

    console.log("PARITY-END sdui-a2ui passed=" + passed + " failed=" + failed);
    if (failed > 0) { throw new Error("parity failed"); }
});
