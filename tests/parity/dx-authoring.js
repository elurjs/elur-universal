// Paridad QuickJS-ng/Hermes — autoría DX y paridad de layout
// (ADR-0127/0128/0129/0130/0131/0132/0133/0134/0138). DOM-free:
// ejerce ui``, reconciler, clock() y createTheme() directo.
// NOTA: ui(strings, ...values) — cada ${} es UN arg posicional.

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function stylesOf(ops) {
    var out = {};
    for (var i = 0; i < ops.length; i++) {
        var o = ops[i];
        if (o.op === "update-style") {
            var m = out[o.id] || (out[o.id] = {});
            for (var k in o.style) m[k] = o.style[k];
        }
    }
    return out;
}
function render(res, screenRoot, strictStyles) {
    var ops = [];
    createReconciler({
        ir: res.document, signals: res.signals,
        emit: function (o) { ops.push(o); },
        keyFns: res.keyFns, factories: res.factories,
        handlers: res.handlers, screenRoot: !!screenRoot,
        strictStyles: !!strictStyles,
    });
    return ops;
}

// ── ADR-0130: ${() => expr} en texto/prop/style ────────────────────

var count = signal(0);
var r1 = ui(["<text>total: ", "</text>"], function () { return count.value; });
var ops = render(r1);
var okText = false;
for (var i = 0; i < ops.length; i++) {
    if (ops[i].op === "update-text" && ops[i].value === "total: 0") okText = true;
}
assert(okText, "${() => count} resuelve texto inicial 'total: 0'");

var on = signal(false);
var r2 = ui(["<button selected=", ">x</button>"], function () { return on.value; });
var sel = r2.document.root.props.selected;
assert(sel && sel.kind === "signal",
    "${() => bool} en prop → binding de signal, got " + JSON.stringify(sel));

var r3 = ui(["<text style=", ">x</text>"], function () { return { color: "#123", fontSize: 14 }; });
var st = r3.document.root.style;
assert(st.color && st.color.kind === "signal" && st.fontSize && st.fontSize.kind === "signal",
    "style=${() => obj} → binding por clave, got " + JSON.stringify(st));

// ── ADR-0130: regiones dinámicas ───────────────────────────────────

var cond = signal(false);
var r4 = ui(["<column>", "</column>"], function () {
    return cond.value ? ui(["<text>visible</text>"], "") : null;
});
var regionNode = r4.document.root.children[0];
assert(regionNode && regionNode.type === "list",
    "región ${() => cond ? ui : null} → list keyed, got " +
    (regionNode && regionNode.type));
assert(r4.document.root.children.length === 1,
    "región es UN hijo (no texto interpolado)");

var ops4 = render(r4);
var noText = true;
for (i = 0; i < ops4.length; i++) {
    if (ops4[i].op === "update-text") noText = false;
}
assert(noText, "cond=false → región vacía (sin update-text)");
cond.value = true;
var visible = false;
for (i = 0; i < ops4.length; i++) {
    if (ops4[i].op === "update-text" && ops4[i].value === "visible") visible = true;
}
assert(visible, "cond=true → la región monta el ui`` ('visible')");

// ── ADR-0127: fragmentos disueltos + shorthand flex ────────────────

var frag = ui(["<text>a</text><text>b</text>"], "");
var host = ui(["<column>", "</column>"], frag);
assert(host.document.root.children.length === 2 &&
    host.document.root.children[0].type === "text",
    "fragmento disuelto en el padre (2 hijos text)");

var ops5 = render(ui(["<column style=", "></column>"], { flex: 1 }));
var st5 = stylesOf(ops5)[1];
assert(st5.flexGrow === 1 && st5.flexShrink === 1 && st5.flexBasis === 0 &&
    !("flex" in st5), "flex:1 → grow1/shrink1/basis0, got " + JSON.stringify(st5));

var ops5b = render(ui(["<column style=", "></column>"], { flex: 1, flexShrink: 0 }));
assert(stylesOf(ops5b)[1].flexShrink === 0,
    "longhand explícito gana al shorthand");

// ── ADR-0128: defaults de rol ──────────────────────────────────────

var ops6 = render(ui(["<column></column>"], ""), true);
var st6 = stylesOf(ops6)[1];
assert(st6.flexGrow === 1 && st6.flexShrink === 1 && st6.flexBasis === 0 &&
    st6.minHeight === 0, "screenRoot llena el shell, got " + JSON.stringify(st6));

var ops6b = render(ui(["<column style=", "></column>"], { height: 400 }), true);
var st6b = stylesOf(ops6b)[1];
assert(st6b.height === 400 && st6b.flexShrink === 1 && st6b.minHeight === 0 &&
    !("flexGrow" in st6b), "raíz con height → solo clamp, got " + JSON.stringify(st6b));

var ops6c = render(ui(["<column><scroll-view></scroll-view></column>"], ""));
var st6c = stylesOf(ops6c)[2];
assert(st6c.flexShrink === 1 && st6c.minHeight === 0,
    "scroll-view recibe shrink+min 0, got " + JSON.stringify(st6c));

// ── ADR-0129: herencia de estilos de texto ─────────────────────────

var ops7 = render(ui([
    "<column style=", "><text>hola</text><image src=\"x\" /></column>"],
    { color: "#123", fontSize: 16 }));
var m7 = stylesOf(ops7);
assert(m7[2] && m7[2].color === "#123" && m7[2].fontSize === 16,
    "text hereda color/fontSize del padre, got " + JSON.stringify(m7[2]));
assert(!m7[3] || m7[3].color === undefined,
    "image no hereda (no porta texto)");

// ── ADR-0131: stateStyle — validación strict ───────────────────────

var warns = [];
var origWarn = console.warn;
console.warn = function (m) { warns.push(m); };
var ops8 = render(ui(["<text stateStyle=", ">x</text>"],
    { pressed: { opacity: 0.5, width: 10 } }), false, true);
console.warn = origWarn;
var spec = null;
for (i = 0; i < ops8.length; i++) {
    if (ops8[i].op === "update-props" && ops8[i].changedProps.stateStyle) {
        spec = ops8[i].changedProps.stateStyle;
    }
}
assert(spec && spec.pressed.opacity === 0.5 && !("width" in spec.pressed),
    "strictStyles: stateStyle.pressed.width eliminada, opacity conservada");
assert(warns.join("\n").indexOf("stateStyle.pressed.width") >= 0,
    "warn strict nombra la clave eliminada");

// ── ADR-0133: href sin @press ──────────────────────────────────────

var navCalls = [];
setLinkNavigator(function (h) { navCalls.push(h); });
var link = ui(["<text href=\"/ruta\">ir</text>"], "");
assert(link.document.root.props.as === "a", "href implica as:'a'");
assert(link.document.root.events && link.document.root.events.press,
    "href sin @press → press generado");
link.handlers[link.document.root.events.press.handler]();
assert(navCalls.length === 1 && navCalls[0] === "/ruta",
    "el press navega al href, got " + JSON.stringify(navCalls));
var mine = false;
var link3 = ui(["<text href=\"/x\" @press=", ">y</text>"], function () { mine = true; });
link3.handlers[link3.document.root.events.press.handler]();
assert(mine === true, "@press explícito gana sobre href");
setLinkNavigator(undefined);

// ── ADR-0138: repeat({template}) con row.* ─────────────────────────

var tpl = repeat({
    items: signal([]),
    key: function (it) { return it.id; },
    template: function (row) {
        return ui(["<row style=", "><text>", "</text></row>"],
            { backgroundColor: row.bg }, row.name);
    },
});
var tplNode = tpl.list.renderItem;
assert(tplNode && tplNode.type === "row", "template produce nodo row");
assert(tplNode.style.backgroundColor.signal === "bg",
    "row.bg → binding de campo 'bg'");
assert(JSON.stringify(tplNode).indexOf('"signal":"name"') >= 0,
    "row.name en texto → expresión de campo");
var threw = false;
try {
    ui(["<text>", "</text>"], { __elurField: "x" });
} catch (e) { threw = /repeat/.test(e.message); }
assert(threw, "row.campo fuera de template lanza");
threw = false;
try {
    repeat({
        items: signal([]), key: function () { return "k"; },
        template: function (row) { return ui(["<text>", "</text>"], row.s3); },
    });
} catch (e) { threw = /colisiona/.test(e.message); }
assert(threw, "row.s3 rechazado (colisión con registro de signals)");

// ── ADR-0134: clock() — perezoso en host sin timers ───────────────

var now = clock(50);
assert(typeof now.value === "number" && now.value > 0,
    "clock() entrega la hora como número");
var v0 = now.value;
now.value = v0 + 99999;
assert(now.peek() === v0, "clock() es readonly — set es no-op");
assert(typeof now.peek === "function" && typeof now.update === "function",
    "clock() tiene forma de Signal (peek/update)");

// ── ADR-0132: createTheme — tokens + esquema del SO ───────────────

setSystemColorScheme("light");
var theme = createTheme({
    modes: {
        day: { ink: "#000", paper: "#fff" },
        night: { ink: "#eee", paper: "#111" },
    },
    initial: "system",
    system: { light: "day", dark: "night" },
});
assert(theme.mode.value === "day", "initial:'system' + light → day");
assert(theme.tokens.ink.value === "#000", "token del modo activo");
setSystemColorScheme("dark");
assert(theme.mode.value === "night" && theme.tokens.paper.value === "#111",
    "el sistema oscuro conmuta los tokens");
theme.set("day");
assert(theme.mode.value === "day", "set('day') desconecta del SO");
theme.set("system");
setSystemColorScheme("light");
assert(theme.mode.value === "day", "set('system') vuelve a seguir al SO");

var threwT = false;
try { createTheme({ modes: {} }); } catch (e) { threwT = /vacío/.test(e.message); }
assert(threwT, "createTheme con modes vacío lanza");

console.log("PARITY-END dx-authoring passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("parity failed");
